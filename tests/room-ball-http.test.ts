import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { Room } from '../room/store.ts';
import { createRoomServer } from '../room/server.ts';

test('球局通过认证事件流同步，参与者加入后才能抛球', { timeout: 8000 }, async t => {
  const room = new Room(':memory:'); const a = room.invite('A'), b = room.invite('B');
  const server = createRoomServer(room, { name: '球局', publicUrl: 'http://localhost', trustProxy: false });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const stop = new AbortController();
  t.after(async () => { stop.abort(); await new Promise<void>(r => server.close(() => r())); room.db.close(); });
  const login = async (key: string) => (await fetch(`${base}/join?k=${key}`, { redirect: 'manual' })).headers.get('set-cookie')!.split(';')[0];
  const ca = await login(a.human), cb = await login(b.human);
  const action = (cookie: string, body: unknown) => fetch(`${base}/api/ball`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await fetch(`${base}/api/ball/events`)).status, 401);
  assert.equal((await action(ca, { action: 'start', peer: 'B' })).status, 400, 'Both players must be online');
  const sa = await fetch(`${base}/api/ball/events`, { headers: { cookie: ca }, signal: stop.signal });
  assert.equal(sa.status, 200);
  const sb = await fetch(`${base}/api/ball/events`, { headers: { cookie: cb }, signal: stop.signal });
  const reader = sb.body!.getReader(); let buffer = '';
  const phase = async (expected: string) => {
    for (;;) {
      let boundary;
      while ((boundary = buffer.indexOf('\n\n')) >= 0) {
        const line = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2);
        if (line.startsWith('data:')) { const value = JSON.parse(line.slice(5)); if (value.game.phase === expected) return value; }
      }
      const chunk = await reader.read(); if (chunk.done) throw Error('Event stream ended');
      buffer += new TextDecoder().decode(chunk.value);
    }
  };
  assert.equal((await action(ca, { action: 'start', peer: 'B' })).status, 200);
  assert.deepEqual((await phase('waiting')).game.players, ['A', 'B']);
  assert.equal((await action(ca, { action: 'join' })).status, 400);
  assert.equal((await action(cb, { action: 'join' })).status, 200);
  await phase('holding');
  assert.equal((await action(ca, { action: 'throw' })).status, 200);
  assert.equal((await phase('flying')).game.to, 'B');
  assert.equal((await action(cb, { action: 'catch' })).status, 400);
  assert.equal((await action(ca, { action: 'leave' })).status, 200);
  await phase('idle');
});
