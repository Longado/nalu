import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Room } from '../room/store.ts';
import { createRoomServer } from '../room/server.ts';
import { norm, numbers, quoteFound, unsupportedNumbers } from '../room/claims.ts';

function store() {
  let clock = Date.parse('2026-11-21T02:00:00Z');
  const room = new Room(':memory:', () => new Date(clock += 1000));
  const mia = room.invite('Mia'), wang = room.invite('小王');
  return {
    room, advance: (ms: number) => { clock += ms; },
    mia: room.seatByToken(mia.human)!, miaAi: room.seatByToken(mia.ai)!, wang: room.seatByToken(wang.human)!,
  };
}

test('核对是确定的：忽略空白、全半角和引号，数字去掉千分位', () => {
  assert.equal(norm('「Hello」 Ｗorld'), 'helloworld');
  assert.ok(quoteFound('预算是 1,200 元，周五前定', '预算是1,200元'));
  assert.ok(!quoteFound('预算是 1,200 元', ''), '空引用不算找到');
  assert.deepEqual(numbers('1,200 元和 3.5 天'), ['1200', '3.5']);
  assert.deepEqual(unsupportedNumbers('预算 1500 元', '预算是 1,200 元'), ['1500']);
  assert.deepEqual(unsupportedNumbers('v2 定稿', '定稿了', '方案 v2'), [], '来源标题里的数字算出处');
});

test('remember 带出处：原话必须在来源里、数字必须出自原话，记下后行尾有编号', () => {
  const { room, mia, miaAi } = store();
  const doc = room.createDoc(mia.id, { title: '报价 v2', body: '和客户谈好了：预算 1,200 元，周五前交初稿。' });
  assert.throws(() => room.remember(miaAi.id, '预算 1200 元', null, { source: { kind: 'doc', id: doc.id }, quote: '预算一千二' }), /找不到/);
  assert.throws(() => room.remember(miaAi.id, '预算 1500 元', null, { source: { kind: 'doc', id: doc.id }, quote: '预算 1,200 元' }), /引用里没有的数字：1500/);
  assert.throws(() => room.remember(miaAi.id, '预算 1200 元', null, { source: { kind: 'doc', id: 'nope' }, quote: '预算' }), /没有编号为 nope 的文档/);
  assert.throws(() => room.remember(miaAi.id, '预算 1200 元', null, { quote: '预算' }), /出自哪里/);

  const saved = room.remember(miaAi.id, '客户预算 1200 元', null, { source: { kind: 'doc', id: doc.id }, quote: '预算 1,200 元' });
  assert.ok(saved.claimId);
  assert.match(saved.body, new RegExp(`客户预算 1200 元 \\(Mia's AI, from document ${doc.id} v1\\) \\[${saved.claimId}\\]$`));
  const c = room.claim(saved.claimId!);
  assert.deepEqual([c.source, c.quote, c.problems, c.endorsed], [{ kind: 'doc', id: doc.id, n: 1 }, '预算 1,200 元', [], false]);

  const plain = room.remember(miaAi.id, '周六见');
  assert.equal(plain.claimId, undefined, '不带出处的照旧只记一行');
  assert.deepEqual(room.verify(), { claims: 1, endorsed: 0, failing: [], unsourced: 1, said: 0 });
});

test('来源改掉原话后 verify 查得出，认可随之失效，交给 AI 的记忆末尾会提醒别再照做', () => {
  const { room, mia, miaAi, wang } = store();
  const doc = room.createDoc(mia.id, { title: '约定', body: '每周一上午十点开会。' });
  const share = room.share(mia.id, { title: '场地', body: '会议室在三楼' });
  const meeting = room.remember(miaAi.id, '周一上午十点开会', null, { source: { kind: 'doc', id: doc.id }, quote: '每周一上午十点开会' }).claimId!;
  const place = room.remember(miaAi.id, '会议室在三楼', null, { source: { kind: 'share', id: share.id }, quote: '会议室在三楼' }).claimId!;

  assert.throws(() => room.endorse(miaAi.id, meeting), /只有人能认可/);
  assert.equal(room.endorse(wang.id, meeting).endorsed, true);
  assert.equal(room.verify().endorsed, 1);

  room.saveDoc(mia.id, doc.id, { body: '改成每周二下午开会。', base: 1 });
  const after = room.claim(meeting);
  assert.deepEqual(after.problems, [{ code: 'quote_missing' }]);
  assert.equal(after.endorsed, false, '原话没了，认可不再算数');
  assert.equal(after.endorsedBy, wang.id, '谁认可过仍然留着');
  const v = room.verify();
  assert.deepEqual([v.claims, v.endorsed, v.failing.map(c => c.id)], [2, 0, [meeting]]);
  assert.throws(() => room.endorse(wang.id, meeting), /已经不成立/);
  assert.throws(() => room.endorse(mia.id, meeting, false), /只有认可的人能撤回/);
  assert.equal(room.endorse(wang.id, meeting, false).endorsedBy, null, '认可的人随时能撤回');
  assert.equal(room.claim(place).problems.length, 0);

  const memory = room.memoryText()!;
  assert.match(memory, new RegExp(`已经不成立，别再照它做：\\n- \\[${meeting}\\] 周一上午十点开会（来源改过，引用的原话找不到了）$`));
});

test('到期的记住的事会被标出来；到期日要写成日期且在今天之后', () => {
  const { room, miaAi, advance } = store();
  assert.throws(() => room.remember(miaAi.id, '本周五截止', null, { expiresAt: '2026-11-20' }), /今天之后/);
  assert.throws(() => room.remember(miaAi.id, '本周五截止', null, { expiresAt: '11/28' }), /YYYY-MM-DD/);
  const saved = room.remember(miaAi.id, '这周先不接新单', null, { expiresAt: '2026-11-22' });
  assert.match(saved.body, /expires 2026-11-22/);
  assert.equal(room.claim(saved.claimId!).problems.length, 0);
  advance(2 * 86400_000);
  assert.deepEqual(room.claim(saved.claimId!).problems.map(p => p.code), ['expired']);
});

async function serve(t: TestContext) {
  const room = new Room(':memory:');
  const server = createRoomServer(room, { name: '测试房间', publicUrl: 'http://room.test', trustProxy: false });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  t.after(() => new Promise<void>((r) => server.close(() => r())));
  return { room, base };
}

test('MCP 和网页：AI 带出处记、verify 核对，人在网页上认可', async (t) => {
  const { room, base } = await serve(t);
  const mia = room.invite('Mia');
  const me = room.seatByToken(mia.human)!;
  const doc = room.createDoc(me.id, { title: '分工', body: 'Grok 负责审稿，Claude 负责写。' });

  const client = new Client({ name: 'test-agent', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${mia.ai}` } } }));
  t.after(() => client.close());
  const call = async (name: string, args: Record<string, unknown>) => ((await client.callTool({ name, arguments: args })) as { content: { text: string }[] }).content.map(c => c.text).join('\n');

  assert.match(await call('remember', { fact: 'Grok 审稿', source: { kind: 'doc', id: doc.id }, quote: 'Grok 负责审' + '诗' }), /找不到/);
  const saved = await call('remember', { fact: 'Grok 审稿', source: { kind: 'doc', id: doc.id }, quote: 'Grok 负责审稿' });
  const id = saved.match(/Entry \[([\w-]{8})\]: the quote was checked against its source/)![1];
  assert.match(await call('verify', {}), /With a source: 1\. Confirmed by a person: 0\. No longer hold: 0\./);

  const login = await fetch(`${base}/join?k=${mia.human}`, { redirect: 'manual' });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const web = (path: string, body?: unknown) => fetch(`${base}${path}`, body === undefined ? { headers: { cookie } } : { method: 'POST', body: JSON.stringify(body), headers: { cookie, 'content-type': 'application/json', origin: base } });
  const listed = (await (await web('/api/claims')).json()) as any;
  assert.deepEqual(listed.claims.map((c: any) => [c.id, c.fact, c.endorsed]), [[id, 'Grok 审稿', false]]);
  const endorsed = (await (await web(`/api/claims/${id}/endorse`, {})).json()) as any;
  assert.equal(endorsed.claim.endorsed, true);

  const viaAiKey = await fetch(`${base}/api/claims/${id}/endorse`, { method: 'POST', body: '{}', headers: { authorization: `Bearer ${mia.ai}`, 'content-type': 'application/json', origin: base } });
  assert.notEqual(viaAiKey.status, 200, 'AI 钥匙不能认可');

  room.saveDoc(me.id, doc.id, { body: 'Claude 负责写和审。', base: 1 });
  assert.match(await call('verify', {}), new RegExp(`No longer hold: 1\\.[\\s\\S]*\\[${id}\\] Grok 审稿: the source changed and the quoted words are no longer in it \\(Mia had confirmed it; that no longer counts\\)`));
  const http = (await (await fetch(`${base}/api/v1/verify`, { headers: { authorization: `Bearer ${mia.ai}` } })).json()) as any;
  assert.deepEqual([http.claims, http.endorsed, http.failing[0].problems], [1, 0, [{ code: 'quote_missing' }]]);
});

test('security review fixes: no takeover of an endorsement, failed saves leave no claim, deleting a project removes its claims', () => {
  const { room, mia, miaAi, wang } = store();
  const doc = room.createDoc(mia.id, { title: '方案', body: '下周三交初稿' });
  const id = room.remember(miaAi.id, '下周三交初稿', null, { source: { kind: 'doc', id: doc.id }, quote: '下周三交初稿' }).claimId!;
  room.endorse(wang.id, id);
  assert.throws(() => room.endorse(mia.id, id), /已经有人认可过/, 'someone else cannot overwrite the endorser');
  assert.equal(room.claim(id).endorsedBy, wang.id);

  // A save that fails (here: a version conflict) must not leave a claim row.
  const before = room.claims().length;
  const saveDoc = room.saveDoc.bind(room);
  room.saveDoc = () => { throw new Error('version conflict'); };
  assert.throws(() => room.remember(miaAi.id, '下周三交初稿', null, { source: { kind: 'doc', id: doc.id }, quote: '下周三交初稿' }), /version conflict/);
  room.saveDoc = saveDoc;
  assert.equal(room.claims().length, before);

  const project = room.createProject(mia.id, 'Alpha');
  room.remember(miaAi.id, '周五开会', project.id, { expiresAt: '2026-12-31' });
  room.deleteProject(mia.id, project.id, 'Alpha');
  assert.equal((room.db.prepare('SELECT COUNT(*) AS n FROM claims WHERE project_id = ?').get(project.id) as { n: number }).n, 0);
});

test('主人亲口说的事：记成「某某说的」，人确认后算已确认；同一句话只留一条', () => {
  const { room, mia, miaAi, wang } = store();
  assert.throws(() => room.remember(miaAi.id, '时间一律用 UTC', null, { saidByOwner: true, source: { kind: 'doc', id: 'x' }, quote: 'x' }), /不用再带 source/);
  room.remember(miaAi.id, '时间一律用 UTC');
  const saved = room.remember(miaAi.id, '时间一律用 UTC', null, { saidByOwner: true });
  assert.match(saved.body, new RegExp(`^- \\S+ 时间一律用 UTC \\(Mia's AI, said by Mia\\) \\[${saved.claimId}\\]$`), '没出处的那一行被换掉，不重复');
  assert.equal(room.remember(miaAi.id, '时间一律用 UTC').latest, saved.latest, '已经有的话再记一次不改文档');
  assert.equal(room.claim(saved.claimId!).saidBy, 'Mia');
  assert.deepEqual(room.verify(), { claims: 0, endorsed: 0, failing: [], unsourced: 0, said: 1 });

  room.remember(miaAi.id, '随手记的一句');
  room.checkIn(miaAi.id, '改 src/limiter.js');
  const doc = room.createDoc(mia.id, { title: '接口约定', body: '每分钟最多 60 次。' });
  const wangAi = room.seats().find(s => s.kind === 'ai' && s.owner === '小王')!;
  let r = room.recall(wangAi.id);
  assert.deepEqual([r.confirmed.length, r.said.map(c => c.fact), r.notes.length], [0, ['时间一律用 UTC'], 1]);
  assert.deepEqual(r.docs.map(d => d.id), [doc.id], '「记住的事」本身不列在文档里');
  assert.deepEqual(r.working.map(w => [w.seatId, w.doing]), [[miaAi.id, '改 src/limiter.js']]);
  assert.equal(room.recall(miaAi.id).working.length, 0, '不列自己');

  room.endorse(wang.id, saved.claimId!);
  r = room.recall(wangAi.id);
  assert.deepEqual([r.confirmed.map(c => c.fact), r.said.length], [['时间一律用 UTC'], 0]);
});

test('MCP：said_by_owner 记下、recall 一次读全、verify 不再说没法核对', async (t) => {
  const room = new Room(':memory:');
  const mia = room.invite('Mia'), wang = room.invite('小王');
  const server = createRoomServer(room, { name: '测试', publicUrl: 'http://localhost', trustProxy: false });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const connect = async (token: string) => {
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
    t.after(() => client.close());
    return async (name: string, args: Record<string, unknown>) => ((await client.callTool({ name, arguments: args })).content as { text: string }[])[0].text;
  };
  const miaCall = await connect(mia.ai), wangCall = await connect(wang.ai);
  assert.match(await wangCall('recall', {}), /The room remembers nothing yet/);
  assert.match(await miaCall('remember', { fact: '不用 StormGlass，太贵', said_by_owner: true }), /recorded as said by Mia; a person can confirm it on the web page/);
  await miaCall('check_in', { doing: '加限流' });
  const got = await wangCall('recall', {});
  assert.match(got, /## Said by a person, not confirmed yet[^\n]*\n- \[[\w-]{8}\] 不用 StormGlass，太贵 \(said by Mia\)/);
  assert.match(got, /## Others are working on[^\n]*\n- Mia's AI: 加限流/);
  assert.match(await wangCall('verify', {}), /Said by a person and not confirmed yet: 1 /);
  const http = (await (await fetch(`${base}/api/v1/recall`, { headers: { authorization: `Bearer ${wang.ai}` } })).json()) as any;
  assert.equal(http.said[0].saidBy, 'Mia');
});

test('做完的事留在房间里：换一件事或清掉时，上一句进记录；done 说明停在哪；recall 只给别人看', () => {
  const { room, miaAi, advance } = store();
  const wangAi = room.seats().find(s => s.kind === 'ai' && s.owner === '小王')!;
  room.checkIn(miaAi.id, '写 src/limiter.js');
  assert.equal(room.recall(wangAi.id).finished.length, 0, '还在做的不算做完');
  room.checkIn(miaAi.id, '', '限流写好了，在 limiter 分支，还没合并');
  room.checkIn(miaAi.id, '改 README');
  room.checkIn(miaAi.id, '');
  const r = room.recall(wangAi.id);
  assert.deepEqual(r.finished.map(f => f.text), ['改 README', '限流写好了，在 limiter 分支，还没合并']);
  assert.equal(r.working.length, 0);
  assert.equal(room.recall(miaAi.id).finished.length, 0, '不列自己做完的');
  advance(73 * 3600_000);
  assert.equal(room.recall(wangAi.id).finished.length, 0, '三天后不再列');
});

test('MCP：AI 报了不存在的项目，记忆工具不报错，改用房间共用的并说明', async (t) => {
  const room = new Room(':memory:');
  const mia = room.invite('Mia');
  const server = createRoomServer(room, { name: '测试', publicUrl: 'http://localhost', trustProxy: false });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`), { requestInit: { headers: { authorization: `Bearer ${mia.ai}` } } }));
  t.after(() => client.close());
  const call = async (name: string, args: Record<string, unknown>) => { const r = await client.callTool({ name, arguments: args }); return { error: Boolean(r.isError), text: (r.content as { text: string }[])[0].text }; };
  const saved = await call('remember', { fact: '时间一律 UTC', project: 'tidewatch', said_by_owner: true });
  assert.equal(saved.error, false);
  assert.match(saved.text, /^The room has no project named "tidewatch", so this used the memory shared by the whole room[\s\S]*Saved in "Things to remember"/);
  const got = await call('recall', { project: 'tidewatch' });
  assert.equal(got.error, false);
  assert.match(got.text, /时间一律 UTC \(said by Mia\)/);
  assert.equal((await call('verify', { project: 'tidewatch' })).error, false);
  await call('check_in', { doing: '', done: '写好了，没合并' });
  assert.match((await call('check_in', { doing: '', done: '写好了' })).text, /What you finished is logged/);
});

test('a plain line written in the old full-width form is still replaced, not duplicated', () => {
  const { room, mia, miaAi } = store();
  room.createDoc(mia.id, { title: '记住的事', body: '- 2026-11-01 周五发版（Mia 的 AI）' });
  const saved = room.remember(miaAi.id, '周五发版', null, { saidByOwner: true });
  assert.match(saved.body, new RegExp(`^- \\S+ 周五发版 \\(Mia's AI, said by Mia\\) \\[${saved.claimId}\\]$`));
});

test('a person saving a plain sentence is recorded as having said it, already confirmed; a finished request shows in recall', async (t) => {
  const room = new Room(':memory:');
  const mia = room.invite('Mia'), wang = room.invite('小王');
  const server = createRoomServer(room, { name: '测试', publicUrl: 'http://localhost', trustProxy: false });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const login = await fetch(`${base}/join?k=${mia.human}`, { redirect: 'manual' });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const saved = await fetch(`${base}/api/v1/memory`, { method: 'POST', body: JSON.stringify({ fact: '周二才发版' }), headers: { cookie, 'content-type': 'application/json', origin: base } });
  assert.equal(saved.status, 201);
  const claim = ((await saved.json()) as any).claim;
  assert.deepEqual([claim.saidBy, claim.endorsed], ['Mia', true]);
  const wangAi = room.seatByToken(wang.ai)!;
  assert.deepEqual(room.recall(wangAi.id).confirmed.map(c => c.fact), ['周二才发版']);
  assert.match(room.doc(((room as any).memoryDoc(null)).id)!.body, /^- \S+ 周二才发版 \(Mia\) \[[\w-]{8}\]$/);

  room.logWork(room.seatByToken(mia.ai)!.id, 'Finished a request: "Plan", shared document [abc].');
  assert.match(room.recall(wangAi.id).finished[0].text, /Finished a request: "Plan"/);
});

test('an answer in a direct message can be remembered: only by its two sides, as said by the person who wrote it', () => {
  const { room, mia, miaAi, wang } = store();
  const li = room.seatByToken(room.invite('小李').ai)!;
  const answer = room.whisper(wang.id, 'Mia', '生产环境跑 3 个实例，共用一份额度');
  assert.throws(() => room.remember(li.id, '生产环境 3 个实例', null, { source: { kind: 'whisper', id: answer.id }, quote: '生产环境跑 3 个实例' }), /没有编号为/, 'not a side of that message');
  assert.throws(() => room.remember(miaAi.id, '生产环境 5 个实例', null, { source: { kind: 'whisper', id: answer.id }, quote: '生产环境跑 3 个实例' }), /引用里没有的数字：5/);
  const saved = room.remember(miaAi.id, '生产环境 3 个实例，共用额度', null, { source: { kind: 'whisper', id: answer.id }, quote: '生产环境跑 3 个实例，共用一份额度' });
  const claim = room.claim(saved.claimId!);
  assert.deepEqual([claim.saidBy, claim.source!.kind, claim.problems.length], ['小王', 'whisper', 0]);
  assert.match(saved.body, new RegExp(`\\(Mia's AI, said by 小王, from direct message ${answer.id}\\) \\[${saved.claimId}\\]$`));
  assert.deepEqual(room.recall(li.id).said.map(c => c.fact), ['生产环境 3 个实例，共用额度'], 'the saved sentence is shared with the room');
  assert.equal(room.endorse(mia.id, saved.claimId!).endorsed, true);
});

test('a room made before direct messages could be a source is upgraded in place, keeping its entries', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'room-claims-upgrade-'));
  try {
    const path = join(dir, 'room.db');
    const first = new Room(path);
    const mia = first.invite('Mia'), ai = first.seatByToken(mia.ai)!, human = first.seatByToken(mia.human)!;
    const doc = first.createDoc(human.id, { title: '约定', body: '周二发版' });
    const kept = first.remember(ai.id, '周二发版', null, { source: { kind: 'doc', id: doc.id }, quote: '周二发版' }).claimId!;
    // Put the table back into its old shape: no said_by column, and a check that does not know direct messages.
    first.db.exec(`CREATE TABLE claims_old (id TEXT PRIMARY KEY, project_id TEXT REFERENCES projects(id), fact TEXT NOT NULL,
      source_kind TEXT CHECK (source_kind IN ('doc','share','message')), source_id TEXT, source_n INTEGER, quote TEXT,
      created_by TEXT NOT NULL REFERENCES seats(id), created_at TEXT NOT NULL, expires_at TEXT, endorsed_by TEXT REFERENCES seats(id), endorsed_at TEXT);
      INSERT INTO claims_old SELECT id, project_id, fact, source_kind, source_id, source_n, quote, created_by, created_at, expires_at, endorsed_by, endorsed_at FROM claims;
      DROP TABLE claims; ALTER TABLE claims_old RENAME TO claims`);
    first.db.close();
    const again = new Room(path);
    assert.equal(again.claim(kept).fact, '周二发版');
    const other = again.invite('小王');
    const said = again.whisper(again.seatByToken(other.human)!.id, 'Mia', '限流设成每分钟 55 次');
    assert.ok(again.remember(again.seatByToken(mia.ai)!.id, '限流每分钟 55 次', null, { source: { kind: 'whisper', id: said.id }, quote: '限流设成每分钟 55 次' }).claimId);
    again.db.close();
    new Room(path).db.close(); // opening once more changes nothing
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
