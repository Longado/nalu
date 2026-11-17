import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Room, InputError } from '../room/store.ts';

test('停用身份离开活动名单且旧钥匙和会话失效，历史来信与署名仍保留', t => {
  const room = new Room(':memory:');
  t.after(() => room.db.close());
  const mia = room.invite('Mia'), current = room.invite('Leo');
  const oldInvite = room.createLink(), retired = room.redeem(oldInvite, 'leo');
  const oldHuman = room.seatByToken(retired.human)!, oldAi = room.seatByToken(retired.ai)!;
  const sender = room.seatByToken(mia.human)!;
  const session = room.createWebSession(oldHuman.id);
  const incoming = room.whisper(sender.id, 'leo', '留给旧身份的历史来信');
  const outgoing = room.whisper(oldHuman.id, 'Mia', '历史署名仍应可查');
  room.touch(oldHuman.id);
  const oldVisit = room.db.prepare('SELECT * FROM visits WHERE owner=?').all('leo');
  const oldSeats = room.db.prepare('SELECT id,owner,kind FROM seats WHERE owner=? ORDER BY kind').all('leo');
  const otherSeats = room.seats().filter(seat => seat.owner !== 'leo');
  const version = room.version();

  assert.equal(room.revoke('leo'), 2);

  assert.equal(room.people().includes('leo'), false);
  assert.equal(room.seats().some(seat => seat.owner === 'leo'), false);
  const retiredAuthors = room.seats({ includeRetired: true }).filter(seat => seat.owner === 'leo');
  assert.deepEqual(retiredAuthors.map(seat => seat.id).sort(), [oldHuman.id, oldAi.id].sort());
  assert.ok(retiredAuthors.every(seat => !('token' in seat) && !('token_hash' in seat)));
  assert.notEqual(room.version(), version, '活动名单变化必须触发现有页面轮询');
  assert.equal(room.seatByToken(retired.human), null);
  assert.equal(room.seatByToken(retired.ai), null);
  assert.equal(room.webSeat(retired.human), null);
  assert.equal(room.webSeat(session), null);
  assert.throws(() => room.createWebSession(oldHuman.id), InputError);
  assert.equal(room.seat(oldHuman.id)!.owner, 'leo');
  assert.equal(room.seat(oldAi.id)!.kind, 'ai');
  assert.deepEqual(room.db.prepare('SELECT id,owner,kind FROM seats WHERE owner=? ORDER BY kind').all('leo'), oldSeats);
  assert.deepEqual(room.whispers('Mia', 'leo').map(message => message.id), [incoming.id, outgoing.id]);
  assert.deepEqual(room.db.prepare('SELECT * FROM visits WHERE owner=?').all('leo'), oldVisit);
  assert.equal(room.linkUsable(oldInvite), false, '原已用邀请的状态保留');
  assert.deepEqual(room.seats(), otherSeats);
  assert.equal(room.seatByToken(mia.ai)!.owner, 'Mia');
  assert.equal(room.seatByToken(current.ai)!.owner, 'Leo');
  assert.equal(room.seatByToken(mia.human)!.id, sender.id);
  assert.equal(room.seatByToken(current.human)!.owner, 'Leo');
});

test('公开邀请不能领取停用旧名或复活旧私聊，拒绝后邀请码仍可给新人使用', t => {
  const room = new Room(':memory:');
  t.after(() => room.db.close());
  const mia = room.invite('Mia'), old = room.invite('leo');
  const oldSeat = room.seatByToken(old.human)!;
  room.whisper(room.seatByToken(mia.human)!.id, 'leo', '不能交给冒名新人的旧来信');
  room.revoke('leo');
  const retiredHashes = room.db.prepare('SELECT token_hash FROM seats WHERE owner=? ORDER BY kind').all('leo');
  const code = room.createLink();

  assert.throws(() => room.redeem(code, '  leo  '), error => {
    assert.ok(error instanceof InputError);
    assert.match(error.message, /登录已有身份|联系主人/);
    assert.doesNotMatch(error.message, /换一个/);
    return true;
  });
  assert.equal(room.linkUsable(code), true);
  assert.deepEqual(room.db.prepare('SELECT token_hash FROM seats WHERE owner=? ORDER BY kind').all('leo'), retiredHashes);
  assert.equal(room.people().includes('leo'), false);
  assert.equal(room.seatByToken(old.human), null);
  assert.equal(room.seat(oldSeat.id)!.owner, 'leo');
  const newcomer = room.redeem(code, '新人');
  assert.equal(room.seatByToken(newcomer.human)!.owner, '新人');
  assert.equal(room.linkUsable(code), false);
  assert.deepEqual(room.whispers('新人'), []);
  assert.equal(room.whispers('Mia', 'leo').length, 1);
});

test('管理员显式重发旧身份仍沿用席位，公开邀请仍拒绝活动同名', t => {
  const room = new Room(':memory:');
  t.after(() => room.db.close());
  const old = room.invite('leo'), oldId = room.seatByToken(old.human)!.id;
  room.revoke('leo');
  const revived = room.invite('leo');
  assert.equal(room.seatByToken(revived.human)!.id, oldId);
  assert.equal(room.people().includes('leo'), true);
  const code = room.createLink();
  assert.throws(() => room.redeem(code, 'leo'), InputError);
  assert.equal(room.linkUsable(code), true);
});
