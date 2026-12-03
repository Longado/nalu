import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { Room, PERSON_AVATARS, defaultAvatar } from '../room/store.ts';
import { createRoomServer } from '../room/server.ts';

test('每个人都有像素头像：默认按名字，自己可以换，只认已有的名字', async t => {
  const room = new Room(':memory:');
  const keys = room.invite('avatar-a'), peer = room.invite('avatar-b');
  const human = room.seatByToken(keys.human)!, ai = room.seatByToken(keys.ai)!;
  const server = createRoomServer(room, { name: '头像测试', publicUrl: 'http://localhost', trustProxy: false });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise<void>(r => server.close(() => { room.db.close(); r(); })));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const cookie = `room=${room.createWebSession(human.id)}`;
  const call = (path: string, body?: unknown, headers: Record<string, string> = { cookie }) => fetch(base + path, {
    method: body ? 'POST' : 'GET', headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const roomState = async () => (await (await call('/api/room')).json()) as any;

  // Defaults: from the name, and two people never share one while there are creatures left.
  let state = await roomState();
  assert.deepEqual(state.avatarChoices, [...PERSON_AVATARS]);
  assert.equal(state.avatars['avatar-a'], defaultAvatar('avatar-a'));
  assert.ok(PERSON_AVATARS.includes(state.avatars['avatar-b']));
  assert.notEqual(state.avatars['avatar-a'], state.avatars['avatar-b']);
  assert.equal(state.me.avatar, null);

  const picked = PERSON_AVATARS.find(a => a !== state.avatars['avatar-a'])!;
  const changed = await call('/api/account/avatar', { avatar: picked });
  assert.equal(changed.status, 200, await changed.clone().text());
  const result = (await changed.json()) as any;
  assert.equal(result.me.avatar, picked);
  assert.equal(result.avatars['avatar-a'], picked);

  // Stored server-side; the person's AI seat carries the owner's creature too.
  state = await roomState();
  assert.equal(state.avatars['avatar-a'], picked);
  assert.equal(state.me.avatar, picked);
  assert.equal(state.seats.find((s: any) => s.id === ai.id).avatar, picked);

  assert.equal((await call('/api/account/avatar', { avatar: 'unicorn' })).status, 400);
  assert.equal((await call('/api/account/avatar', { avatar: '../keeper' })).status, 400);
  assert.equal((await call('/api/account/avatar', { avatar: picked, owner: 'avatar-b' })).status, 400);
  assert.equal((await call('/api/account/avatar', { avatar: picked }, {})).status, 401);
  // An AI key can't change anyone's avatar, through HTTP or the store.
  assert.equal((await call('/api/account/avatar', { avatar: picked }, { authorization: `Bearer ${keys.ai}` })).status, 401);
  assert.throws(() => room.setAvatar(ai.id, picked), /只有活动的本人身份/);
  assert.equal(room.seatByToken(peer.human)!.avatar, null);

  // Back to the default.
  const reset = await call('/api/account/avatar', { avatar: null });
  assert.equal(((await reset.json()) as any).avatars['avatar-a'], defaultAvatar('avatar-a'));

  for (const name of PERSON_AVATARS) {
    assert.ok(existsSync(new URL(`../room/web/avatars/${name}.svg`, import.meta.url)), name);
    const svg = await fetch(`${base}/avatars/${name}.svg`);
    assert.equal(svg.status, 200); assert.equal(svg.headers.get('content-type'), 'image/svg+xml');
  }
});
