import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { Room } from '../room/store.ts';
import { createRoomServer } from '../room/server.ts';

test('昵称接口沿用固定账号、会话和AI，密码回执标明登录账号', async t => {
  const room = new Room(':memory:');
  const keys = room.invite('fixed-login'), peer = room.invite('peer-login');
  const human = room.seatByToken(keys.human)!, ai = room.seatByToken(keys.ai)!;
  const server = createRoomServer(room, { name: '身份测试', publicUrl: 'http://localhost', trustProxy: false });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise<void>(r => server.close(() => { room.db.close(); r(); })));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const cookie = `room=${room.createWebSession(human.id)}`;
  const call = (path: string, body?: unknown, auth = cookie) => fetch(base + path, {
    method: body ? 'POST' : 'GET', headers: { cookie: auth, ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const changed = await call('/api/account/profile', { displayName: '新的昵称' });
  assert.equal(changed.status, 200, await changed.clone().text());
  const me = ((await changed.json()) as any).me;
  assert.equal(me.id, human.id); assert.equal(me.owner, 'fixed-login'); assert.equal(me.displayName, '新的昵称');
  assert.equal((await call('/api/account/profile', { owner: 'peer-login', displayName: '越权' })).status, 400);
  assert.equal((await call('/api/account/profile', { displayName: ' ' })).status, 400);
  assert.equal((await call('/api/account/profile', { displayName: '新昵称' }, '')).status, 401);
  const state = (await (await call('/api/room')).json()) as any;
  assert.equal(state.seats.find((s: any) => s.id === ai.id).displayName, '新的昵称');
  assert.equal(state.seats.find((s: any) => s.id === ai.id).owner, 'fixed-login');
  assert.equal(room.seatByToken(keys.ai)!.id, ai.id);
  assert.equal(room.seatByToken(peer.ai)!.owner, 'peer-login');
  const password = await call('/api/account/password', { password: 'synthetic-only-test-passphrase' });
  assert.equal(password.status, 200);
  const passwordResult = (await password.json()) as any;
  assert.equal(passwordResult.me.owner, 'fixed-login');
  assert.equal(passwordResult.me.displayName, '新的昵称');
  assert.match(passwordResult.recoveryCode, /^recover_/);
  const login = await call('/api/login', { name: 'fixed-login', password: 'synthetic-only-test-passphrase' }, '');
  assert.equal(login.status, 200);
  assert.equal(((await login.json()) as any).me.owner, 'fixed-login');
  assert.equal((await call('/api/login', { name: '新的昵称', password: 'synthetic-only-test-passphrase' }, '')).status, 401);
});
