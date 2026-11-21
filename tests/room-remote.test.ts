import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { Room, type Notice, type RemoteSession } from '../room/store.ts';
import { createRoomServer } from '../room/server.ts';

async function setup(t: TestContext) {
  const room = new Room(':memory:');
  const mia = room.invite('Mia'), leo = room.invite('Leo'), ann = room.invite('Ann');
  const server = createRoomServer(room, { name: '远程测试', publicUrl: 'http://room.test', trustProxy: false });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  t.after(async () => { await new Promise<void>(r => server.close(() => r())); room.db.close(); });
  const login = async (key: string) => (await fetch(`${base}/join?k=${key}`, { redirect: 'manual' })).headers.get('set-cookie')!.split(';')[0];
  const web = (cookie: string, route: string, body: unknown = {}) => fetch(`${base}${route}`, { method: 'POST', body: JSON.stringify(body), headers: { cookie, 'content-type': 'application/json' } });
  const ai = (token: string, route: string, body?: unknown) => fetch(`${base}${route}`, { ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }), headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' } });
  const notices: Notice[] = [];
  room.notifier = n => notices.push(n);
  return { room, mia, leo, ann, web, ai, notices, cookie: { mia: await login(mia.human), leo: await login(leo.human), ann: await login(ann.human) } };
}
const session = async (r: Response) => ((await r.json()) as { session: RemoteSession }).session;

test('朋友用我电脑上的 AI：我同意前什么都不跑，同意后它回话，朋友接着说', async t => {
  const f = await setup(t);
  const before = f.room.version();
  const asked = await session(await f.web(f.cookie.mia, '/api/remote', { host: 'Leo', body: '帮我写一份读书会通知' }));
  assert.notEqual(f.room.version(), before, '房间还没有项目时，页面也要知道有新会话');
  assert.equal(asked.status, 'asked');
  assert.ok(f.notices.some(n => n.kind === 'remote' && /Mia想用你电脑上的 AI/.test(n.title)));
  const idle = await (await f.ai(f.leo.ai, '/api/v1/remote/work')).json() as { sessions: unknown[] };
  assert.deepEqual(idle.sessions, [], '同意之前，Leo 的电脑不会收到任何活');
  assert.equal((await f.web(f.cookie.mia, `/api/remote/${asked.id}/accept`)).status, 400, '发起人不能替主人同意');
  assert.equal((await f.web(f.cookie.mia, `/api/remote/${asked.id}/say`, { body: '先说一句' })).status, 400, '没同意前不能接着说');

  assert.equal((await session(await f.web(f.cookie.leo, `/api/remote/${asked.id}/accept`))).status, 'open');
  const work = await (await f.ai(f.leo.ai, '/api/v1/remote/work')).json() as { sessions: { id: string; guest: string; messages: string[]; agentSession: string | null }[] };
  assert.deepEqual(work.sessions.map(s => [s.id, s.guest, s.messages, s.agentSession]), [[asked.id, 'Mia', ['帮我写一份读书会通知'], null]]);
  assert.equal((await f.ai(f.mia.ai, `/api/v1/remote/${asked.id}/reply`, { body: '冒充' })).status, 400, '别人的 AI 不能替这台电脑回话');
  assert.equal((await f.ai(f.leo.human, '/api/v1/remote/work')).status, 403);

  const replied = await session(await f.ai(f.leo.ai, `/api/v1/remote/${asked.id}/reply`, { body: '写好了，放在 通知.md', agentSession: 'sess-1' }));
  assert.deepEqual(replied.turns.map(x => x.kind), ['guest', 'ai']);
  assert.equal(replied.busy, false);
  assert.ok(f.notices.some(n => n.kind === 'remote' && /Leo电脑上的 AI 回了/.test(n.title)));

  await f.web(f.cookie.mia, `/api/remote/${asked.id}/say`, { body: '再加上地点' });
  await f.web(f.cookie.mia, `/api/remote/${asked.id}/say`, { body: '和时间' });
  const next = await (await f.ai(f.leo.ai, '/api/v1/remote/work')).json() as { sessions: { messages: string[]; agentSession: string | null }[] };
  assert.deepEqual(next.sessions.map(s => [s.messages, s.agentSession]), [[['再加上地点', '和时间'], 'sess-1']], '新说的几句一起交给同一个会话');
  assert.equal((await f.web(f.cookie.leo, `/api/remote/${asked.id}/say`, { body: '主人插话' })).status, 400, '只有发起的朋友在这里说话');
});

test('两边都能随时结束；结束后电脑不再接活；房间里第三个人看不到', async t => {
  const f = await setup(t);
  const s = await session(await f.web(f.cookie.mia, '/api/remote', { host: 'Leo', body: '整理一下文件夹' }));
  assert.equal((await f.web(f.cookie.mia, '/api/remote', { host: 'Leo', body: '再开一个' })).status, 400, '同一对人只开一个');
  assert.equal((await f.web(f.cookie.ann, `/api/remote/${s.id}/close`)).status, 400);
  assert.deepEqual(f.room.remoteSessions('Ann'), []);
  await f.web(f.cookie.leo, `/api/remote/${s.id}/accept`);
  assert.equal((await session(await f.web(f.cookie.leo, `/api/remote/${s.id}/close`))).status, 'closed');
  assert.ok(f.notices.some(n => n.kind === 'remote' && /Leo结束了/.test(n.title)));
  assert.deepEqual(((await (await f.ai(f.leo.ai, '/api/v1/remote/work')).json()) as { sessions: unknown[] }).sessions, []);
  assert.equal((await f.ai(f.leo.ai, `/api/v1/remote/${s.id}/reply`, { body: '晚到的回答' })).status, 400);

  const declined = await session(await f.web(f.cookie.mia, '/api/remote', { host: 'Leo', body: '又来了' }));
  assert.equal((await session(await f.web(f.cookie.leo, `/api/remote/${declined.id}/decline`))).status, 'declined');
  assert.ok(f.notices.some(n => /Leo没同意/.test(n.title)));
});

test('对方没连 AI、找自己、AI 发起，都开不了', async t => {
  const f = await setup(t);
  f.room.disconnectAi(f.room.seatByToken(f.leo.human)!.id, f.room.seatByToken(f.leo.ai)!.id);
  assert.equal((await f.web(f.cookie.mia, '/api/remote', { host: 'Leo', body: 'x' })).status, 400);
  assert.equal((await f.web(f.cookie.mia, '/api/remote', { host: 'Mia', body: 'x' })).status, 400);
  assert.throws(() => f.room.remoteAsk(f.room.seatByToken(f.mia.ai)!.id, 'Ann', 'x'), /只有人能发起/);
});

type Approval = { id: string; tool: string; path: string; status: string };
const approval = async (r: Response) => ((await r.json()) as { approval: Approval }).approval;

test('改文件先问主人：主人可以允许、不允许，或这位朋友以后不用问', async t => {
  const f = await setup(t);
  const s = await session(await f.web(f.cookie.mia, '/api/remote', { host: 'Leo', body: '写个通知' }));
  await f.web(f.cookie.leo, `/api/remote/${s.id}/accept`);
  const ask = (path: string) => f.ai(f.leo.ai, `/api/v1/remote/${s.id}/approvals`, { tool: 'Write', path });
  const check = async (id: string) => (await approval(await f.ai(f.leo.ai, `/api/v1/remote/${s.id}/approvals/${id}`))).status;

  const first = await approval(await ask('通知.md'));
  assert.equal(first.status, 'pending');
  assert.ok(f.notices.some(n => n.kind === 'remote' && /想改 通知\.md/.test(n.title)), '主人收到提醒');
  const seen = f.room.remoteSessions('Mia')[0];
  assert.deepEqual(seen.approvals.map(a => [a.path, a.status]), [['通知.md', 'pending']], '朋友也看到在等主人同意');
  assert.equal((await f.web(f.cookie.mia, `/api/remote/${s.id}/approvals/${first.id}/allow`)).status, 400, '朋友不能替主人批');
  assert.equal((await f.ai(f.mia.ai, `/api/v1/remote/${s.id}/approvals`, { tool: 'Write', path: 'x.md' })).status, 400, '别人的 AI 不能替这台电脑请示');
  await f.web(f.cookie.leo, `/api/remote/${s.id}/approvals/${first.id}/allow`);
  assert.equal(await check(first.id), 'allowed');

  const second = await approval(await ask('删掉.md'));
  await f.web(f.cookie.leo, `/api/remote/${s.id}/approvals/${second.id}/deny`);
  assert.equal(await check(second.id), 'denied');
  assert.equal((await f.web(f.cookie.leo, `/api/remote/${s.id}/approvals/${second.id}/allow`)).status, 400, '批过的不能再改');

  const third = await approval(await ask('计划.md'));
  const after = await session(await f.web(f.cookie.leo, `/api/remote/${s.id}/approvals/${third.id}/allow`, { always: true }));
  assert.equal(after.askWrites, false);
  assert.equal(await check(third.id), 'allowed');
  assert.equal((await approval(await ask('再改.md'))).status, 'allowed', '以后不用问：直接放行');

  await f.web(f.cookie.leo, `/api/remote/${s.id}/settings`, { askWrites: true });
  const pending = await approval(await ask('最后.md'));
  assert.equal(pending.status, 'pending');
  await f.ai(f.leo.ai, `/api/v1/remote/${s.id}/reply`, { body: '这轮做完了' });
  assert.equal(await check(pending.id), 'expired', 'AI 这轮结束，还没批的就作废');

  await f.web(f.cookie.mia, `/api/remote/${s.id}/say`, { body: '再来' });
  for (let i = 0; i < 10; i++) assert.equal((await ask(`第${i}个.md`)).status, 201);
  assert.equal((await ask('第11个.md')).status, 400, '一轮最多请示 10 次，免得主人手机被刷屏');
});

test('每位朋友每天有轮数上限，只有主人能调', async t => {
  const f = await setup(t);
  const s = await session(await f.web(f.cookie.mia, '/api/remote', { host: 'Leo', body: '第一轮' }));
  assert.equal(s.dailyTurns, 20, '默认每天 20 轮');
  assert.equal((await f.web(f.cookie.mia, `/api/remote/${s.id}/settings`, { dailyTurns: 99 })).status, 400, '朋友不能给自己加');
  for (const bad of [0, 101, 2.5]) assert.equal((await f.web(f.cookie.leo, `/api/remote/${s.id}/settings`, { dailyTurns: bad })).status, 400);
  await f.web(f.cookie.leo, `/api/remote/${s.id}/settings`, { dailyTurns: 2 });
  await f.web(f.cookie.leo, `/api/remote/${s.id}/accept`);
  await f.ai(f.leo.ai, `/api/v1/remote/${s.id}/reply`, { body: '一' });
  await f.web(f.cookie.mia, `/api/remote/${s.id}/say`, { body: '第二轮' });
  const two = await session(await f.ai(f.leo.ai, `/api/v1/remote/${s.id}/reply`, { body: '二' }));
  assert.deepEqual([two.usedToday, two.dailyTurns], [2, 2]);
  const full = await f.web(f.cookie.mia, `/api/remote/${s.id}/say`, { body: '第三轮' });
  assert.equal(full.status, 400);
  assert.match(((await full.json()) as { error: string }).error, /用满/);

  const raised = await session(await f.web(f.cookie.leo, `/api/remote/${s.id}/settings`, { dailyTurns: 3 }));
  assert.equal(raised.dailyTurns, 3);
  assert.equal((await f.web(f.cookie.mia, `/api/remote/${s.id}/say`, { body: '第三轮' })).status, 200);
  await f.ai(f.leo.ai, `/api/v1/remote/${s.id}/reply`, { body: '三' });
  await f.web(f.cookie.mia, `/api/remote/${s.id}/close`);
  assert.equal((await f.web(f.cookie.mia, '/api/remote', { host: 'Leo', body: '再开一个' })).status, 400, '换个新会话也绕不过上限');
});
