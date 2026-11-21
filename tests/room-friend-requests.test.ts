import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Room, type Notice } from '../room/store.ts';
import { RequestStore, RequestError } from '../room/requests.ts';

function fixture(t: TestContext) {
  const now = () => new Date('2026-11-18T08:00:00Z');
  const room = new Room(':memory:', now);
  t.after(() => room.db.close());
  const a = room.invite('Mia'), b = room.invite('Leo'), c = room.invite('Ann');
  const mia = room.seatByToken(a.human)!, miaAi = room.seatByToken(a.ai)!;
  const leo = room.seatByToken(b.human)!, leoAi = room.seatByToken(b.ai)!;
  const ann = room.seatByToken(c.human)!;
  const notices: Notice[] = [];
  room.notifier = n => notices.push(n);
  const message = room.whisper(mia.id, 'Leo', '周六去哪家书店？');
  const requests = new RequestStore(room, now);
  const ask = (target?: 'mine' | 'peer') => requests.create(mia, { clientRequestId: randomUUID(), sourceWhisperId: message.id, instruction: '列三家附近的书店', outputScope: 'room_new_doc', target });
  return { room, requests, mia, miaAi, leo, leoAi, ann, notices, ask };
}
const code = (c: string) => (e: unknown) => e instanceof RequestError && e.code === c;

test('交给朋友的 AI：先等朋友接，接之前他的 AI 看不到也领不了', t => {
  const f = fixture(t);
  const r = f.ask('peer');
  assert.equal(r.targetOwner, 'Leo');
  assert.equal(r.requestedBy, 'Mia');
  assert.equal(r.acceptedAt, null);
  assert.ok(f.notices.some(n => n.seatId === f.leo.id && /Mia想请你的 AI 帮忙/.test(n.title)));
  assert.deepEqual(f.requests.page(f.leoAi, { status: 'pending' }).requests, []);
  assert.throws(() => f.requests.claim(f.leoAi, r.id, { expectedAttempt: 1, claimId: randomUUID(), clientLabel: 'x' }), code('NOT_FOUND'));
  assert.equal(f.requests.get(f.leo, r.id).id, r.id, '朋友本人看得到，才能决定接不接');

  assert.throws(() => f.requests.accept(f.mia, r.id, { expectedAttempt: 1 }), code('FORBIDDEN'), '发起人不能替朋友接');
  assert.throws(() => f.requests.accept(f.leoAi, r.id, { expectedAttempt: 1 }), code('NOT_FOUND'), 'AI 不能替主人接');
  const accepted = f.requests.accept(f.leo, r.id, { expectedAttempt: 1 });
  assert.ok(accepted.acceptedAt);
  assert.ok(f.notices.some(n => n.seatId === f.mia.id && /Leo接了/.test(n.title)));
  assert.deepEqual(f.requests.page(f.leoAi, { status: 'pending' }).requests.map(x => x.id), [r.id]);
  assert.throws(() => f.requests.accept(f.leo, r.id, { expectedAttempt: 1 }), code('STATE_CONFLICT'));

  const claimed = f.requests.claim(f.leoAi, r.id, { expectedAttempt: 1, claimId: randomUUID(), clientLabel: 'Claude Code' });
  assert.equal(claimed.status, 'working');
  assert.throws(() => f.requests.claim(f.miaAi, r.id, { expectedAttempt: 1, claimId: randomUUID(), clientLabel: 'x' }), code('NOT_FOUND'), '发起人自己的 AI 不能抢');
  const asked = f.requests.ask(f.leoAi, r.id, { attempt: 1, claimId: claimed.claimId!, operationId: randomUUID(), question: '要走路能到的吗？' });
  assert.equal(asked.status, 'needs_input');
  assert.ok(f.notices.some(n => n.seatId === f.mia.id && n.title === '你的 AI 在问你'), '问题由发起人回答');
  assert.throws(() => f.requests.input(f.leo, r.id, { expectedAttempt: 1, operationId: randomUUID(), answer: '是' }), code('FORBIDDEN'));
});

test('朋友可以不接并写原因；发起人在对方接之前可以撤回；没连 AI 的朋友交不了', t => {
  const f = fixture(t);
  const r = f.ask('peer');
  const declined = f.requests.decline(f.leo, r.id, { expectedAttempt: 1, reason: '这周没空' });
  assert.equal(declined.status, 'cancelled');
  assert.equal(declined.history.at(-1)!.kind, 'declined');
  assert.equal(declined.history.at(-1)!.message, '这周没空');
  assert.ok(f.notices.some(n => n.seatId === f.mia.id && /Leo没接/.test(n.title) && n.body === '这周没空'));

  const again = f.ask('peer');
  assert.equal(f.requests.withdraw(f.mia, again.id, { expectedAttempt: 1 }).status, 'cancelled');

  f.room.disconnectAi(f.leo.id, f.leoAi.id);
  assert.throws(() => f.ask('peer'), /Leo还没连接 AI/);
  assert.throws(() => f.requests.accept(f.ann, r.id, { expectedAttempt: 1 }), code('NOT_FOUND'), '房间里的第三个人看不到这件事');
});

test('交给自己的 AI 跟以前一样：不用谁同意，直接能领', t => {
  const f = fixture(t);
  const r = f.ask();
  assert.equal(r.targetOwner, 'Mia');
  assert.ok(r.acceptedAt);
  assert.deepEqual(f.requests.page(f.miaAi, { status: 'pending' }).requests.map(x => x.id), [r.id]);
  assert.throws(() => f.requests.accept(f.mia, r.id, { expectedAttempt: 1 }), code('STATE_CONFLICT'));
});

test('旧房间升级：以前的请求都算已接，AI 照常领', t => {
  const dir = mkdtempSync(join(tmpdir(), 'room-accept-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const path = join(dir, 'room.db');
  const first = new Room(path, () => new Date('2026-11-17T08:00:00Z'));
  const a = first.invite('Mia'); first.invite('Leo');
  const mia = first.seatByToken(a.human)!;
  const m = first.whisper(mia.id, 'Leo', '旧消息');
  const old = new RequestStore(first).create(mia, { clientRequestId: randomUUID(), sourceWhisperId: m.id, instruction: '旧请求', outputScope: 'room_new_doc' });
  first.db.close();
  const raw = new DatabaseSync(path);
  raw.exec('ALTER TABLE agent_requests DROP COLUMN accepted_at');
  raw.close();
  const upgraded = new Room(path);
  t.after(() => upgraded.db.close());
  const ai = upgraded.seatByToken(a.ai)!;
  assert.deepEqual(new RequestStore(upgraded).page(ai, { status: 'pending' }).requests.map(x => x.id), [old.id]);
});
