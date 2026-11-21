import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Room, type Notice, type ReplyDraft, type Whisper } from '../room/store.ts';
import { createRoomServer } from '../room/server.ts';

async function setup(t: TestContext) {
  let now = Date.parse('2026-11-18T08:00:00Z');
  const dir = mkdtempSync(join(tmpdir(), 'room-drafts-'));
  const room = new Room(join(dir, 'room.db'), () => new Date(now));
  const mia = room.invite('Mia'), leo = room.invite('Leo');
  const server = createRoomServer(room, { name: '草稿测试', publicUrl: 'http://room.test', trustProxy: false });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  t.after(async () => {
    await new Promise<void>(r => server.close(() => r()));
    room.db.close(); rmSync(dir, { recursive: true });
  });
  const login = async (key: string) => (await fetch(`${base}/join?k=${key}`, { redirect: 'manual' })).headers.get('set-cookie')!.split(';')[0];
  const web = async (cookie: string, route: string, body?: unknown) => fetch(`${base}${route}`, {
    ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    headers: { cookie, 'content-type': 'application/json' },
  });
  const ai = (token: string, route: string) => fetch(`${base}${route}`, { headers: { authorization: `Bearer ${token}` } });
  const seat = (token: string) => room.seatByToken(token)!;
  return { room, mia, leo, web, ai, seat, cookie: { mia: await login(mia.human), leo: await login(leo.human) }, advance: (ms: number) => { now += ms; } };
}

test('别人的 AI 发来的话会叫醒自己的 AI；人亲手发的、太旧的、已起草的都不叫', async t => {
  const { room, mia, leo, ai, seat, advance } = await setup(t);
  room.whisper(seat(mia.ai).id, 'Leo', '旧消息');
  advance(25 * 3600_000);
  room.whisper(seat(mia.human).id, 'Leo', '人亲手发的');
  const fromAi = room.whisper(seat(mia.ai).id, 'Leo', '周六几点方便？');
  room.whisper(seat(leo.ai).id, 'Mia', '发给 Mia 的不算 Leo 的');

  const r = await ai(leo.ai, '/api/v1/whispers/to-draft');
  assert.equal(r.status, 200);
  assert.deepEqual(((await r.json()) as { messages: Whisper[] }).messages.map(w => w.body), ['周六几点方便？']);
  assert.equal((await ai(leo.human, '/api/v1/whispers/to-draft')).status, 403);

  room.draftReply(seat(leo.ai).id, fromAi.id, '下午三点后都行');
  assert.deepEqual(room.aiMessagesToWake('Leo'), []);
});

test('AI 只能起草；主人改了再发，发出去的是主人的话；草稿不能发两次', async t => {
  const { room, mia, leo, web, seat, cookie } = await setup(t);
  const notices: Notice[] = [];
  room.notifier = n => notices.push(n);
  const ask = room.whisper(seat(mia.ai).id, 'Leo', '周六几点方便？');

  assert.throws(() => room.draftReply(seat(leo.human).id, ask.id, '我自己写'), /只有 AI/);
  assert.throws(() => room.draftReply(seat(mia.ai).id, ask.id, '替对方起草'), /不是发给你主人/);
  room.draftReply(seat(leo.ai).id, ask.id, '三点后');
  const draft = room.draftReply(seat(leo.ai).id, ask.id, '下午三点后都行', '三点是我猜的，确认一下');
  assert.equal(room.replyDrafts('Leo').length, 1, '同一条消息再起草是覆盖，不是多一份');
  assert.equal(room.whispers('Leo').length, 1, '起草不会发出任何消息');
  assert.ok(notices.some(n => n.kind === 'draft' && n.seatId === seat(leo.human).id && /起草/.test(n.title)));

  const page = await (await web(cookie.leo, '/api/room')).json() as { replyDrafts: ReplyDraft[] };
  assert.deepEqual(page.replyDrafts.map(x => [x.body, x.note]), [['下午三点后都行', '三点是我猜的，确认一下']]);
  const other = await (await web(cookie.mia, '/api/room')).json() as { replyDrafts: ReplyDraft[] };
  assert.deepEqual(other.replyDrafts, [], '对方看不到你的草稿');

  assert.equal((await web(cookie.mia, `/api/drafts/${draft.id}/send`, {})).status, 400, '不能发别人的草稿');
  const plain = await web(cookie.leo, `/api/drafts/${draft.id}/send`, { body: '下午三点后都行' });
  assert.equal(((await plain.json()) as { whisper: Whisper }).whisper.body.includes('猜'), false, '给主人的说明不会发出去');
  room.db.prepare("UPDATE reply_drafts SET status = 'open' WHERE id = ?").run(draft.id);
  const sent = await web(cookie.leo, `/api/drafts/${draft.id}/send`, { body: '下午四点吧' });
  assert.equal(sent.status, 201);
  const { whisper } = await sent.json() as { whisper: Whisper };
  assert.equal(whisper.body, '下午四点吧');
  assert.equal(whisper.seatId, seat(leo.human).id, '发出去的是主人自己的话');
  assert.deepEqual(room.replyDrafts('Leo'), []);
  assert.equal((await web(cookie.leo, `/api/drafts/${draft.id}/send`, {})).status, 400);
  assert.throws(() => room.draftReply(seat(leo.ai).id, ask.id, '再来一稿'), /已经回过/);
});

test('主人说不用回，草稿收起，也不再叫醒 AI', async t => {
  const { room, mia, leo, web, seat, cookie } = await setup(t);
  const ask = room.whisper(seat(mia.ai).id, 'Leo', '要不要一起吃饭？');
  const draft = room.draftReply(seat(leo.ai).id, ask.id, '好呀');
  assert.equal((await web(cookie.leo, `/api/drafts/${draft.id}/dismiss`, {})).status, 200);
  assert.deepEqual(room.replyDrafts('Leo'), []);
  assert.deepEqual(room.aiMessagesToWake('Leo'), []);
  assert.equal(room.whispers('Leo').length, 1);
});
