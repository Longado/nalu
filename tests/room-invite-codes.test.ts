import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { Room } from '../room/store.ts';
import { createRoomServer } from '../room/server.ts';

const pass = 'test-only-invite-passphrase';
async function setup(t: TestContext) {
  let now = Date.parse('2026-11-22T12:00:00Z');
  const room = new Room(':memory:', () => new Date(now));
  const server = createRoomServer(room, { name: '邀请测试', publicUrl: 'https://room.test', trustProxy: false });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  t.after(async () => { await new Promise<void>(r => server.close(() => r())); room.db.close(); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const request = (path: string, body?: unknown, cookie = '') => fetch(base + path, {
    redirect: 'manual', ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    headers: { cookie, 'content-type': 'application/json' },
  });
  const cookieOf = (r: Response) => r.headers.get('set-cookie')!.split(';')[0];
  const registered = await request('/api/redeem', { code: room.createLink(), name: 'Kai', password: pass });
  return { room, request, cookieOf, kai: cookieOf(registered), advance: (ms: number) => { now += ms; } };
}

test('网页生成的邀请码：朋友输入（大小写、空格、横线都行）注册一次，再用就失败', async t => {
  const { room, request, cookieOf, kai } = await setup(t);
  const made = await request('/api/invites', {}, kai);
  assert.equal(made.status, 201);
  const { invite } = await made.json() as any;
  assert.match(invite.code, /^[A-HJKMNP-Z2-9]{5}-[A-HJKMNP-Z2-9]{5}$/);
  assert.equal(invite.url, `https://room.test/welcome?c=${invite.code}`);
  assert.equal((await (await request('/api/invites', undefined, kai)).json() as any).invites.length, 1);

  const typed = ` ${invite.code.toLowerCase().replace('-', ' ')} `;
  assert.equal((await (await request(`/api/invite?c=${encodeURIComponent(typed)}`)).json() as any).usable, true);
  const joined = await request('/api/redeem', { code: typed, name: 'Mika', password: pass });
  assert.equal(joined.status, 201);
  assert.ok(cookieOf(joined));
  assert.equal(room.linkUsable(invite.code), false);
  assert.equal((await request('/api/redeem', { code: invite.code, name: 'Other', password: pass })).status, 400);
  assert.equal((await (await request('/api/invites', undefined, kai)).json() as any).invites.length, 0);
});

test('邀请码一周后过期；作废后不能用；别人作废不了；没登录不能生成', async t => {
  const { room, request, kai, advance } = await setup(t);
  const first = (await (await request('/api/invites', {}, kai)).json() as any).invite;
  const second = (await (await request('/api/invites', {}, kai)).json() as any).invite;
  assert.equal((await request(`/api/invites/${second.id}/revoke`, {}, kai)).status, 200);
  assert.equal(room.linkUsable(second.code), false);
  assert.equal((await request(`/api/invites/${second.id}/revoke`, {}, kai)).status, 400);
  assert.equal((await request('/api/invites', {})).status, 401);

  const friend = await request('/api/redeem', { code: first.code, name: 'Mika', password: pass });
  const friendCookie = friend.headers.get('set-cookie')!.split(';')[0];
  const third = (await (await request('/api/invites', {}, kai)).json() as any).invite;
  assert.equal((await request(`/api/invites/${third.id}/revoke`, {}, friendCookie)).status, 400);
  advance(7 * 86_400_000 + 1000);
  assert.equal(room.linkUsable(third.code), false);
  assert.equal((await (await request('/api/invites', undefined, kai)).json() as any).invites.length, 0);
});

test('一个人最多同时有 10 个没用掉的邀请码；服务器上生成的长链接照旧能用、不过期', async t => {
  const { room, request, kai, advance } = await setup(t);
  for (let i = 0; i < 10; i++) assert.equal((await request('/api/invites', {}, kai)).status, 201);
  assert.equal((await request('/api/invites', {}, kai)).status, 400);
  const link = room.createLink();
  advance(30 * 86_400_000);
  assert.equal(room.linkUsable(link), true);
});
