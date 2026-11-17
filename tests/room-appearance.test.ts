import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { Room } from '../room/store.ts';
import { createRoomServer } from '../room/server.ts';

test('自己的皮肤持久保存、双方可见，不能用请求体改别人的皮肤', async t => {
  const room = new Room(':memory:');
  const a = room.invite('Mia'), b = room.invite('朋友');
  const server = createRoomServer(room, { name: '试用', publicUrl: 'http://localhost', trustProxy: false });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise<void>(r => server.close(() => { room.db.close(); r(); })));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  async function login(token: string) {
    const r = await fetch(`${base}/join?k=${token}`, { redirect: 'manual' });
    return r.headers.get('set-cookie')!.split(';')[0];
  }
  const ca = await login(a.human), cb = await login(b.human);
  const request = (cookie: string, path: string, body?: unknown) => fetch(`${base}${path}`, { method: body ? 'POST' : 'GET', headers: { cookie, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const snapshot = async (cookie: string) => await (await request(cookie, '/api/room')).json() as { version: string; appearances: { owner: string; skin: string }[] };
  const before = (await snapshot(cb)).version;
  const saved = await request(ca, '/api/appearance', { skin: 'mint', owner: '朋友' });
  assert.equal(saved.status, 200);
  const peer = await snapshot(cb);
  assert.deepEqual(peer.appearances.find((x: any) => x.owner === 'Mia'), { owner: 'Mia', skin: 'mint', model: null, outfit: 'none', headwear: 'none', neckwear: 'none', eyewear: 'none', wearColor: 'default' });
  assert.equal(peer.appearances.find((x: any) => x.owner === '朋友')?.skin ?? 'original', 'original');
  assert.notEqual(peer.version, before);
  const newSession = await login(a.human);
  assert.equal((await snapshot(newSession)).appearances.find(x => x.owner === 'Mia')!.skin, 'mint');
  assert.equal((await request(ca, '/api/appearance', { skin: 'not-a-skin' })).status, 400);
  assert.equal((await request('', '/api/appearance', { skin: 'peach' })).status, 401);
  assert.equal((await request(cb, '/api/appearance', { skin: 'peach' })).status, 200);
  assert.equal((await snapshot(ca)).appearances.find(x => x.owner === '朋友')!.skin, 'peach');
});
