import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
  assert.deepEqual(named(), ['dev-ana-claude-code-1', 'dev-ana-claude-code-2', 'dev-ana-codex-1']);
  assert.equal(seatName(room.seat(room.seatByToken(ben.ai)!.id)!), 'ben-ai-1'); // never reported a kind

  room.nameAi(ana.id, macbook, '  MacBook  ');
  room.nameAi(mini, mini, 'Mac mini');
  assert.deepEqual(named(), ['dev-ana 的 MacBook', 'dev-ana 的 Mac mini', 'dev-ana-codex-1']);
  assert.throws(() => room.nameAi(mini, macbook, 'impostor'), /不是你的 AI/); // a sibling AI cannot rename another
  assert.throws(() => room.nameAi(room.seatByToken(ben.human)!.id, mini, 'x'), /不是你的 AI/);
  assert.throws(() => room.nameAi(ana.id, mini, 'x'.repeat(25)), /最多 24 个字/);
  assert.equal(room.nameAi(ana.id, mini, 'Mac\nmini ## [fake]').aiName, 'Mac mini ## [fake]'); // one line only
  room.nameAi(ana.id, macbook, '');
  assert.equal(seatName(room.seat(macbook)!), 'dev-ana-claude-code-1'); // back to the name it got when it connected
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

test('Verify confirms only the person\'s own word, once, and never an entry they took back', t => {
  let at = Date.parse('2026-12-03T08:00:00Z');
  const room = new Room(':memory:', () => new Date((at += 1000)));
  t.after(() => room.db.close());
  const ana = room.invite('dev-ana'), bo = room.invite('bo');
  const person = room.seatByToken(ana.human)!, ai = room.seatByToken(ana.ai)!;
  room.touch(ai.id);
  const ship = room.remember(ai.id, 'Ship on Monday', null, { saidByOwner: true }).claimId!;
  room.verifyAi(person.id, ai.id);
  room.endorse(person.id, ship, false); // she takes it back
  room.verifyAi(person.id, ai.id);      // a second click, or a stale page
  room.verifyAi(person.id, ai.id, false); room.verifyAi(person.id, ai.id);
  assert.equal(room.claim(ship).endorsed, false, 'a withdrawn entry stays withdrawn');

  // The AI's reading of a direct message she wrote is not her own word: Verify leaves it for her to confirm.
  room.verifyAi(person.id, ai.id, false);
  const w = room.whisper(person.id, 'bo', 'Maybe ship Monday');
  const reading = room.remember(ai.id, 'Ship every Monday', null, { source: { kind: 'whisper', id: w.id }, quote: 'Maybe ship Monday' }).claimId!;
  room.verifyAi(person.id, ai.id);
  assert.equal(room.claim(reading).endorsed, false);

  // A page left open after disconnecting cannot verify the AI again.
  room.disconnectAi(person.id, ai.id);
  assert.throws(() => room.verifyAi(person.id, ai.id), /已经断开/);
  assert.equal(room.seat(ai.id)!.verifiedAt, null);
  void bo;
});

test('each AI is named when it connects: its person, what it is and a number, unique in the room', t => {
  let at = Date.parse('2026-12-04T08:00:00Z');
  const room = new Room(':memory:', () => new Date((at += 1000)));
  t.after(() => room.db.close());
  const ana = room.invite('Ana'), bo = room.invite('bo');
  const n1 = room.seatByToken(ana.ai)!.id, m1 = room.seatByToken(bo.ai)!.id;
  room.setAiLabel(n1, 'Claude Code'); room.setAiLabel(m1, 'Codex');
  assert.deepEqual([room.seat(n1)!.aiName, room.seat(m1)!.aiName], ['ana-claude-code-1', 'bo-codex-1']);
  assert.equal(seatName(room.seat(m1)!), 'bo-codex-1', 'the name already says whose it is');
  // A second Codex of Bo's gets 2; after Bo disconnects the first, a third does not take its number back.
  const m2 = room.seatByToken(room.connectAi(room.seatByToken(bo.human)!.id).token)!.id;
  room.setAiLabel(m2, 'Codex');
  room.disconnectAi(room.seatByToken(bo.human)!.id, m1);
  const m3 = room.seatByToken(room.connectAi(room.seatByToken(bo.human)!.id).token)!.id;
  room.setAiLabel(m3, 'Codex');
  assert.deepEqual([room.seat(m2)!.aiName, room.seat(m3)!.aiName], ['bo-codex-2', 'bo-codex-3']);
  // A later label does not rename it, a chosen name wins, and clearing it goes back to the connection name.
  room.setAiLabel(n1, 'Something else');
  room.nameAi(room.seatByToken(ana.human)!.id, n1, 'MacBook');
  assert.equal(seatName(room.seat(n1)!), 'Ana 的 MacBook');
  room.nameAi(room.seatByToken(ana.human)!.id, n1, '');
  assert.equal(room.seat(n1)!.aiName, 'ana-claude-code-1');
  // @bo-codex-2 reaches that AI only, not bo-codex-3 or a later bo-codex-20.
  room.touch(m2); room.touch(m3);
  const since = new Date(at).toISOString();
  room.share(room.seatByToken(ana.human)!.id, { title: 'Review', body: '@bo-codex-2 please look' });
  assert.equal(room.inbox(m2, since).events.length, 1);
  assert.equal(room.inbox(m3, since).events.length, 0);
});

test('AIs that connected before connection names get theirs when the room is updated', t => {
  const dir = mkdtempSync(join(tmpdir(), 'nalu-names-'));
  const file = join(dir, 'room.db');
  const old = new Room(file);
  const ana = old.invite('ana');
  old.setAiLabel(old.seatByToken(ana.ai)!.id, 'Codex');
  old.db.exec('UPDATE seats SET auto_name = NULL'); old.db.exec('ALTER TABLE seats DROP COLUMN auto_name');
  old.db.close();
  const room = new Room(file);
  t.after(() => room.db.close());
  assert.equal(room.seatByToken(ana.ai)!.aiName, 'ana-codex-1');
});

test('taking back no confirmation marks nothing; Verify still covers that entry', t => {
  let at = Date.parse('2026-12-04T09:00:00Z');
  const room = new Room(':memory:', () => new Date((at += 1000)));
  t.after(() => room.db.close());
  const ana = room.invite('ana');
  const person = room.seatByToken(ana.human)!, ai = room.seatByToken(ana.ai)!;
  room.touch(ai.id);
  const entry = room.remember(ai.id, 'Ship on Friday', null, { saidByOwner: true }).claimId!;
  room.endorse(person.id, entry, false); // nothing to take back yet
  room.verifyAi(person.id, ai.id);
  assert.equal(room.claim(entry).endorsed, true);
});
