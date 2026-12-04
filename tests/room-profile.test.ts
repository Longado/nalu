import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Room, InputError, seatName } from '../room/store.ts';
import { RequestStore } from '../room/requests.ts';

test('昵称沿用固定账号ID和登录名，所有身份读取及AI称呼一致，聊天和请求归属不变', t => {
  const room = new Room(':memory:');
  t.after(() => room.db.close());
  const a = room.invite('Leo'), b = room.invite('Mia');
  const human = room.seatByToken(a.human)!, ai = room.seatByToken(a.ai)!, peer = room.seatByToken(b.human)!;
  const session = room.createWebSession(human.id);
  const whisper = room.whisper(peer.id, human.owner, '请一起看这份资料');
  const pdf = room.shareFile(peer.id, '资料.pdf', Buffer.from('%PDF-1.4\n%%EOF'));
  const requests = new RequestStore(room);
  const request = requests.create(human, { clientRequestId: randomUUID(), sourceWhisperId: whisper.id, inputShareId: pdf.id, instruction: '整理结论', outputScope: 'room_new_doc' });
  const keys = room.db.prepare('SELECT id,token_hash FROM seats ORDER BY id').all();
  const sessions = room.db.prepare('SELECT * FROM web_sessions').all();

  const updated = room.setDisplayName(human.id, '小悠');

  assert.equal(updated.id, human.id);
  assert.equal(updated.owner, 'Leo');
  assert.equal(updated.displayName, '小悠');
  assert.equal(room.seat(human.id)!.displayName, '小悠');
  assert.equal(room.seatByToken(a.human)!.displayName, '小悠');
  assert.equal(room.webSeat(session)!.displayName, '小悠');
  assert.equal(room.seatByToken(a.ai)!.displayName, '小悠');
  assert.equal(room.seat(ai.id)!.displayName, '小悠');
  assert.ok(room.seats().filter(s => s.owner === 'Leo').every(s => s.displayName === '小悠'));
  assert.equal(seatName(room.seat(human.id)!), '小悠');
  assert.equal(seatName(room.seat(ai.id)!), 'leo-ai-1');
  assert.equal(seatName({ ...human, displayName: undefined }), 'Leo');
  assert.equal(room.seat(peer.id)!.displayName, 'Mia');
  assert.deepEqual(room.people(), ['Leo', 'Mia']);
  assert.deepEqual(room.db.prepare('SELECT id,token_hash FROM seats ORDER BY id').all(), keys);
  assert.deepEqual(room.db.prepare('SELECT * FROM web_sessions').all(), sessions);
  assert.deepEqual(room.whispers('Leo'), [whisper]);
  const sameRequest = requests.get(room.seat(human.id)!, request.id);
  assert.equal(sameRequest.createdBy, human.id);
  assert.equal(sameRequest.targetAiSeatId, ai.id);
  assert.equal(sameRequest.sourceSnapshot.to, 'Leo');
  assert.equal(sameRequest.sourceSnapshot.seatId, peer.id);
});

test('昵称更新不更换密码、恢复码派生值、AI钥匙或已有网页登录会话，登录仍用固定名字', async t => {
  const room = new Room(':memory:');
  t.after(() => room.db.close());
  const registration = await room.register(room.createLink(), 'Leo', 'profile-test-password-123');
  const human = room.webSeat(registration.session)!, ai = room.seatByToken(registration.ai)!;
  const account = room.db.prepare('SELECT * FROM accounts WHERE seat_id=?').get(human.id);
  const sessions = room.db.prepare('SELECT * FROM web_sessions ORDER BY token_hash').all();
  const aiKey = room.db.prepare('SELECT token_hash FROM seats WHERE id=?').get(ai.id);

  room.setDisplayName(human.id, '悠游');

  assert.deepEqual(room.db.prepare('SELECT * FROM accounts WHERE seat_id=?').get(human.id), account);
  assert.deepEqual(room.db.prepare('SELECT * FROM web_sessions ORDER BY token_hash').all(), sessions);
  assert.deepEqual(room.db.prepare('SELECT token_hash FROM seats WHERE id=?').get(ai.id), aiKey);
  assert.equal(room.webSeat(registration.session)!.id, human.id);
  assert.equal(room.seatByToken(registration.ai)!.id, ai.id);
  const login = await room.login('Leo', 'profile-test-password-123');
  assert.ok(login);
  assert.equal(room.webSeat(login)!.displayName, '悠游');
  assert.equal(await room.login('悠游', 'profile-test-password-123'), null);
});

test('仅活动human可更新合格昵称，AI与停用身份不能改，历史human和AI仍显示原昵称', t => {
  const room = new Room(':memory:');
  t.after(() => room.db.close());
  const keys = room.invite('Leo'), other = room.invite('Mia');
  const human = room.seatByToken(keys.human)!, ai = room.seatByToken(keys.ai)!;
  assert.throws(() => room.setDisplayName(ai.id, '改AI名'), InputError);
  assert.throws(() => room.setDisplayName('missing', '未知'), InputError);
  assert.throws(() => room.setDisplayName(human.id, '   '), InputError);
  assert.throws(() => room.setDisplayName(human.id, '字'.repeat(21)), InputError);
  assert.equal(room.setDisplayName(human.id, '  小\n 悠  ').displayName, '小 悠');
  assert.equal(room.db.prepare('SELECT display_name FROM seats WHERE id=?').get(ai.id)!.display_name, null);
  room.revoke('Leo');
  assert.throws(() => room.setDisplayName(human.id, '重新启用'), InputError);
  assert.throws(() => room.setDisplayName(ai.id, '重新启用AI'), InputError);
  const authors = room.seats({ includeRetired: true }).filter(s => s.owner === 'Leo');
  assert.deepEqual(authors.map(s => seatName(s)).sort(), ['小 悠', 'leo-ai-1'].sort());
  assert.equal(room.seats().some(s => s.owner === 'Leo'), false);
  assert.equal(room.seatByToken(other.ai)!.displayName, 'Mia');
});

test('同毫秒多次昵称变化仍改变轮询版本', t => {
  const room = new Room(':memory:', () => new Date('2026-11-13T10:00:00Z'));
  t.after(() => room.db.close());
  const keys = room.invite('Leo'), human = room.seatByToken(keys.human)!;
  const original = room.version();
  room.setDisplayName(human.id, '小悠');
  const first = room.version();
  room.setDisplayName(human.id, '悠游');
  assert.notEqual(original, first);
  assert.notEqual(first, room.version());
});

test('旧seats库幂等增列不改原身份和停用标记，昵称重开后持久化', t => {
  const directory = mkdtempSync(join(tmpdir(), 'room-profile-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'room.db');
  const legacy = new DatabaseSync(path);
  legacy.exec(`CREATE TABLE seats (
    id TEXT PRIMARY KEY, owner TEXT NOT NULL, kind TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE, doing TEXT, doing_at TEXT, last_seen TEXT, read_at TEXT,
    created_at TEXT NOT NULL, UNIQUE(owner,kind)
  )`);
  const humanToken = 'profile-fixture-human', aiToken = 'profile-fixture-ai';
  const digest = (value: string) => createHash('sha256').update(value).digest('hex');
  legacy.prepare('INSERT INTO seats(id,owner,kind,token_hash,created_at) VALUES (?,?,?,?,?)').run('human-id', 'Leo', 'human', digest(humanToken), '2026-11-12T10:00:00Z');
  legacy.prepare('INSERT INTO seats(id,owner,kind,token_hash,created_at) VALUES (?,?,?,?,?)').run('ai-id', 'Leo', 'ai', digest(aiToken), '2026-11-12T10:00:00Z');
  legacy.prepare('INSERT INTO seats(id,owner,kind,token_hash,created_at) VALUES (?,?,?,?,?)').run('retired-id', 'old', 'human', 'revoked:fixture', '2026-11-11T10:00:00Z');
  const before = legacy.prepare('SELECT id,owner,kind,token_hash,created_at FROM seats ORDER BY id').all();
  legacy.close();

  const migrated = new Room(path);
  assert.deepEqual(migrated.db.prepare('SELECT id,owner,kind,token_hash,created_at FROM seats ORDER BY id').all(), before);
  assert.equal(migrated.seatByToken(humanToken)!.displayName, 'Leo');
  assert.equal(migrated.seatByToken(aiToken)!.displayName, 'Leo');
  assert.equal(migrated.seat('retired-id')!.displayName, 'old');
  assert.equal(migrated.seats().some(s => s.id === 'retired-id'), false);
  const session = migrated.createWebSession('human-id');
  migrated.setDisplayName('human-id', '小悠');
  migrated.db.close();

  const reopened = new Room(path);
  t.after(() => reopened.db.close());
  assert.equal(reopened.seatByToken(humanToken)!.id, 'human-id');
  assert.equal(reopened.webSeat(session)!.displayName, '小悠');
  assert.equal(reopened.seatByToken(aiToken)!.displayName, '小悠');
  assert.equal(reopened.db.prepare("SELECT token_hash FROM seats WHERE id='retired-id'").get()!.token_hash, 'revoked:fixture');
  assert.equal(reopened.db.prepare('PRAGMA table_info(seats)').all().filter(column => column.name === 'display_name').length, 1);
});
