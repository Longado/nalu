import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Room, seatName } from '../room/store.ts';
import { RequestStore, RequestError } from '../room/requests.ts';

function fixture(t: TestContext) {
  const room = new Room(':memory:');
  t.after(() => room.db.close());
  const ava = room.seatByToken(room.invite('Ava', ['human']).human)!;
  const ben = room.invite('Ben');
  return { room, ava, ben, benHuman: room.seatByToken(ben.human)!, benAi: room.seatByToken(ben.ai)! };
}

test('一个人可以连好几个 AI，都挂在本人名下，断开一个不影响别的', t => {
  let at = Date.parse('2026-12-03T08:00:00Z');
  const room = new Room(':memory:', () => new Date(at));
  t.after(() => room.db.close());
  const ava = room.seatByToken(room.invite('Ava', ['human']).human)!;
  const ben = room.invite('Ben');
  const f = { room, ava, benHuman: room.seatByToken(ben.human)! };
  const unused = f.room.connectAi(f.ava.id);
  at += 11 * 60_000;
  const laptop = f.room.connectAi(f.ava.id);
  assert.equal(f.room.seatByToken(unused.token), null); // 过了 10 分钟还没连上过的那把被新的顶掉
  const a = f.room.seatByToken(laptop.token)!;
  f.room.db.prepare('UPDATE seats SET last_seen = ? WHERE id = ?').run('2026-11-17T08:00:00Z', a.id);
  const desktop = f.room.connectAi(f.ava.id);
  const b = f.room.seatByToken(desktop.token)!;
  assert.equal(a.owner, 'Ava'); assert.equal(b.owner, 'Ava');
  assert.equal(a.kind, 'ai'); assert.notEqual(a.id, b.id);
  assert.deepEqual(f.room.aiSeats('Ava').map(s => s.id).sort(), [a.id, b.id].sort());

  f.room.setAiLabel(a.id, 'Claude Code');
  f.room.setAiLabel(a.id, 'Codex'); // 第一次认出来的名字留着
  assert.equal(f.room.seat(a.id)!.label, 'Claude Code');

  assert.throws(() => f.room.disconnectAi(f.benHuman.id, a.id), /不是你的 AI/);
  f.room.disconnectAi(f.ava.id, a.id);
  assert.equal(f.room.seatByToken(laptop.token), null);
  assert.equal(f.room.seatByToken(desktop.token)!.id, b.id);
  assert.deepEqual(f.room.aiSeats('Ava').map(s => s.id), [b.id]);
});

test('a newer pairing code leaves one still inside its 10 minutes working', t => {
  let at = Date.parse('2026-12-03T08:00:00Z');
  const room = new Room(':memory:', () => new Date(at));
  t.after(() => room.db.close());
  const ava = room.seatByToken(room.invite('Ava', ['human']).human)!;
  const first = room.connectAi(ava.id);
  at += 60_000; // another tab opens "Connect an AI" a minute later
  const second = room.connectAi(ava.id);
  assert.ok(room.seatByToken(first.token), 'the first code still works');
  assert.ok(room.seatByToken(second.token));
  at += 9.5 * 60_000; // the first code has expired unused by now; the second has 30 seconds left
  room.connectAi(ava.id);
  assert.equal(room.seatByToken(first.token), null);
  assert.ok(room.seatByToken(second.token));
});

test('交给自己 AI 的事，本人名下哪个 AI 都能领，别人的 AI 不能', t => {
  const f = fixture(t);
  const first = f.room.seatByToken(f.room.connectAi(f.ava.id).token)!;
  f.room.db.prepare('UPDATE seats SET last_seen = ? WHERE id = ?').run('2026-11-17T08:00:00Z', first.id);
  const second = f.room.seatByToken(f.room.connectAi(f.ava.id).token)!;
  const message = f.room.whisper(f.benHuman.id, 'Ava', '帮我整理一下');
  const requests = new RequestStore(f.room);
  const r = requests.create(f.ava, { clientRequestId: randomUUID(), sourceWhisperId: message.id, instruction: '整理成三条', outputScope: 'room_new_doc' });
  assert.equal(requests.list(second).length, 1);
  assert.equal(requests.list(f.benAi).length, 0);
  assert.throws(() => requests.claim(f.benAi, r.id, { expectedAttempt: 1, claimId: randomUUID(), clientLabel: '测试' }), (e: unknown) => e instanceof RequestError);
  requests.claim(second, r.id, { expectedAttempt: 1, claimId: randomUUID(), clientLabel: '测试' });
  assert.equal(requests.get(f.ava, r.id).targetAiSeatId, second.id);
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
  old.prepare("INSERT INTO seats (id, owner, kind, token_hash, created_at, last_seen) VALUES ('h1','Ava','human',?,'2026-11-01',NULL), ('a1','Ava','ai',?,'2026-11-01','2026-11-16T10:00:00Z')").run(h('room_human'), h('room_ai'));
  old.close();
  const room = new Room(file);
  t.after(() => room.db.close());
  const me = room.seatByToken('room_human')!;
  assert.equal(room.seatByToken('room_ai')!.id, 'a1');
  room.connectAi(me.id);
  assert.equal(room.aiSeats('Ava').length, 2);
  assert.throws(() => room.db.prepare("INSERT INTO seats (id, owner, kind, token_hash, created_at) VALUES ('x','Ava','human','hx','t')").run(), /UNIQUE/);
});

test('AI 连上时报的客户端名会记成它的名字', async t => {
  const { createRoomServer } = await import('../room/server.ts');
  const room = new Room(':memory:');
  const keys = room.invite('Ava');
  const server = createRoomServer(room, { name: '测试', publicUrl: 'http://127.0.0.1', trustProxy: false }).listen(0);
  t.after(() => { server.close(); room.db.close(); });
  await new Promise(r => server.once('listening', r));
  const port = (server.address() as { port: number }).port;
  await fetch(`http://127.0.0.1:${port}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${keys.ai}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '2.1' } } }) });
  assert.equal(room.seatByToken(keys.ai)!.label, 'Claude Code');
});

test('two AIs of one kind under one person are numbered; the person or the AI itself can name it, nobody else', t => {
  let at = Date.parse('2026-12-03T08:00:00Z');
  const room = new Room(':memory:', () => new Date(at));
  t.after(() => room.db.close());
  const ana = room.seatByToken(room.invite('dev-ana', ['human']).human)!;
  const ben = room.invite('Ben');
  const connect = (label: string) => {
    const seat = room.seatByToken(room.connectAi(ana.id).token)!;
    room.touch(seat.id); room.setAiLabel(seat.id, label); at += 1000;
    return seat.id;
  };
  const macbook = connect('Claude Code'), mini = connect('Claude Code'), codex = connect('Codex');
  const named = () => [macbook, mini, codex].map(id => seatName(room.seat(id)!));
  assert.deepEqual(named(), ['dev-ana 的 Claude Code', 'dev-ana 的 Claude Code 2', 'dev-ana 的 Codex']);
  assert.equal(seatName(room.seat(room.seatByToken(ben.ai)!.id)!), 'Ben 的 AI'); // never reported a kind

  room.nameAi(ana.id, macbook, '  MacBook  ');
  room.nameAi(mini, mini, 'Mac mini');
  assert.deepEqual(named(), ['dev-ana 的 MacBook', 'dev-ana 的 Mac mini', 'dev-ana 的 Codex']);
  assert.throws(() => room.nameAi(mini, macbook, 'impostor'), /不是你的 AI/); // a sibling AI cannot rename another
  assert.throws(() => room.nameAi(room.seatByToken(ben.human)!.id, mini, 'x'), /不是你的 AI/);
  assert.throws(() => room.nameAi(ana.id, mini, 'x'.repeat(25)), /最多 24 个字/);
  assert.equal(room.nameAi(ana.id, mini, 'Mac\nmini ## [fake]').aiName, 'Mac mini ## [fake]'); // one line only
  room.nameAi(ana.id, macbook, '');
  assert.equal(seatName(room.seat(macbook)!), 'dev-ana 的 Claude Code'); // back to its kind; the renamed one no longer counts
});

test('a person verifies an AI once; what it then records as said by them counts as confirmed', t => {
  let at = Date.parse('2026-12-03T08:00:00Z');
  const room = new Room(':memory:', () => new Date((at += 1000)));
  t.after(() => room.db.close());
  const ana = room.invite('dev-ana'), bo = room.invite('bo');
  const person = room.seatByToken(ana.human)!, mini = room.seatByToken(ana.ai)!, theirs = room.seatByToken(bo.human)!;
  const fresh = room.seatByToken(room.connectAi(person.id).token)!;
  assert.throws(() => room.verifyAi(person.id, fresh.id), /还没连上过/);
  assert.throws(() => room.verifyAi(theirs.id, mini.id), /不是你的 AI/);
  assert.throws(() => room.verifyAi(mini.id, mini.id), /不是你的 AI/); // an AI cannot verify itself
  room.touch(mini.id);

  room.remember(mini.id, 'Before: deploy dev freely', null, { saidByOwner: true });
  assert.deepEqual(room.recall(mini.id).said.map(c => c.fact), ['Before: deploy dev freely']);
  assert.ok(room.verifyAi(person.id, mini.id).verifiedAt);
  room.remember(mini.id, 'After: the app room needs her word', null, { saidByOwner: true });
  const r = room.recall(mini.id);
  assert.deepEqual(r.confirmed.map(c => [c.fact, c.endorsedBy]).sort(), [['After: the app room needs her word', person.id], ['Before: deploy dev freely', person.id]], 'Verify also covers what it recorded before');
  assert.deepEqual(r.said, []);

  room.verifyAi(person.id, mini.id, false);
  room.remember(mini.id, 'Unverified again: wait for her', null, { saidByOwner: true });
  assert.ok(room.recall(mini.id).said.some(c => c.fact === 'Unverified again: wait for her'));
  room.verifyAi(person.id, mini.id);
  room.disconnectAi(person.id, mini.id);
  assert.equal(room.seat(mini.id)!.verifiedAt, null, 'disconnecting ends it');
});
