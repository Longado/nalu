import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Room } from '../room/store.ts';
import { RequestStore, RequestError } from '../room/requests.ts';

function fixture(t: TestContext) {
  const room = new Room(':memory:');
  t.after(() => room.db.close());
  const eddie = room.seatByToken(room.invite('Eddie', ['human']).human)!;
  const yuga = room.invite('Yuga');
  return { room, eddie, yuga, yugaHuman: room.seatByToken(yuga.human)!, yugaAi: room.seatByToken(yuga.ai)! };
}

test('一个人可以连好几个 AI，都挂在本人名下，断开一个不影响别的', t => {
  const f = fixture(t);
  const unused = f.room.connectAi(f.eddie.id);
  const laptop = f.room.connectAi(f.eddie.id);
  assert.equal(f.room.seatByToken(unused.token), null); // 没连上过的那把被新的顶掉
  const a = f.room.seatByToken(laptop.token)!;
  f.room.db.prepare('UPDATE seats SET last_seen = ? WHERE id = ?').run('2026-11-17T08:00:00Z', a.id);
  const desktop = f.room.connectAi(f.eddie.id);
  const b = f.room.seatByToken(desktop.token)!;
  assert.equal(a.owner, 'Eddie'); assert.equal(b.owner, 'Eddie');
  assert.equal(a.kind, 'ai'); assert.notEqual(a.id, b.id);
  assert.deepEqual(f.room.aiSeats('Eddie').map(s => s.id).sort(), [a.id, b.id].sort());

  f.room.setAiLabel(a.id, 'Claude Code');
  f.room.setAiLabel(a.id, 'Codex'); // 第一次认出来的名字留着
  assert.equal(f.room.seat(a.id)!.label, 'Claude Code');

  assert.throws(() => f.room.disconnectAi(f.yugaHuman.id, a.id), /不是你的 AI/);
  f.room.disconnectAi(f.eddie.id, a.id);
  assert.equal(f.room.seatByToken(laptop.token), null);
  assert.equal(f.room.seatByToken(desktop.token)!.id, b.id);
  assert.deepEqual(f.room.aiSeats('Eddie').map(s => s.id), [b.id]);
});

test('交给自己 AI 的事，本人名下哪个 AI 都能领，别人的 AI 不能', t => {
  const f = fixture(t);
  const first = f.room.seatByToken(f.room.connectAi(f.eddie.id).token)!;
  f.room.db.prepare('UPDATE seats SET last_seen = ? WHERE id = ?').run('2026-11-17T08:00:00Z', first.id);
  const second = f.room.seatByToken(f.room.connectAi(f.eddie.id).token)!;
  const message = f.room.whisper(f.yugaHuman.id, 'Eddie', '帮我整理一下');
  const requests = new RequestStore(f.room);
  const r = requests.create(f.eddie, { clientRequestId: randomUUID(), sourceWhisperId: message.id, instruction: '整理成三条', outputScope: 'room_new_doc' });
  assert.equal(requests.list(second).length, 1);
  assert.equal(requests.list(f.yugaAi).length, 0);
  assert.throws(() => requests.claim(f.yugaAi, r.id, { expectedAttempt: 1, claimId: randomUUID(), clientLabel: '测试' }), (e: unknown) => e instanceof RequestError);
  requests.claim(second, r.id, { expectedAttempt: 1, claimId: randomUUID(), clientLabel: '测试' });
  assert.equal(requests.get(f.eddie, r.id).targetAiSeatId, second.id);
  assert.throws(() => requests.claim(first, r.id, { expectedAttempt: 1, claimId: randomUUID(), clientLabel: '测试' }), (e: unknown) => e instanceof RequestError);
});

test('旧房间（一人只能一个 AI 的表）打开后自动升级，原来的钥匙照常能用', async t => {
  const { mkdtempSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  const { DatabaseSync } = await import('node:sqlite'); const { createHash } = await import('node:crypto');
  const file = join(mkdtempSync(join(tmpdir(), 'nalu-mig-')), 'room.db');
  const h = (x: string) => createHash('sha256').update(x).digest('hex');
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE seats (
  id TEXT PRIMARY KEY, owner TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('human','ai')),
  token_hash TEXT NOT NULL UNIQUE, display_name TEXT, doing TEXT, doing_at TEXT, last_seen TEXT, read_at TEXT, created_at TEXT NOT NULL,
  UNIQUE (owner, kind)
);`);
  old.prepare("INSERT INTO seats (id, owner, kind, token_hash, created_at, last_seen) VALUES ('h1','Eddie','human',?,'2026-11-01',NULL), ('a1','Eddie','ai',?,'2026-11-01','2026-11-16T10:00:00Z')").run(h('room_human'), h('room_ai'));
  old.close();
  const room = new Room(file);
  t.after(() => room.db.close());
  const me = room.seatByToken('room_human')!;
  assert.equal(room.seatByToken('room_ai')!.id, 'a1');
  room.connectAi(me.id);
  assert.equal(room.aiSeats('Eddie').length, 2);
  assert.throws(() => room.db.prepare("INSERT INTO seats (id, owner, kind, token_hash, created_at) VALUES ('x','Eddie','human','hx','t')").run(), /UNIQUE/);
});

test('AI 连上时报的客户端名会记成它的名字', async t => {
  const { createRoomServer } = await import('../room/server.ts');
  const room = new Room(':memory:');
  const keys = room.invite('Eddie');
  const server = createRoomServer(room, { name: '测试', publicUrl: 'http://127.0.0.1', trustProxy: false }).listen(0);
  t.after(() => { server.close(); room.db.close(); });
  await new Promise(r => server.once('listening', r));
  const port = (server.address() as { port: number }).port;
  await fetch(`http://127.0.0.1:${port}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${keys.ai}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '2.1' } } }) });
  assert.equal(room.seatByToken(keys.ai)!.label, 'Claude Code');
});
