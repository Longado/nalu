import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { Room } from '../room/store.ts';
import { createRoomServer } from '../room/server.ts';

const pass = 'test-only-room-passphrase';
async function setup(t: TestContext) {
  let now = Date.parse('2026-11-09T12:00:00Z');
  const room = new Room(':memory:', () => new Date(now));
  const server = createRoomServer(room, { name: '账号测试', publicUrl: 'https://room.test', trustProxy: false });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  t.after(async () => { await new Promise<void>(r => server.close(() => r())); room.db.close(); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const request = (path: string, body?: unknown, cookie = '', extra: Record<string, string> = {}) => fetch(base + path, {
    redirect: 'manual', ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    headers: { cookie, 'content-type': 'application/json', ...extra },
  });
  const cookieOf = (r: Response) => r.headers.get('set-cookie')!.split(';')[0];
  const data = async (cookie: string) => await (await request('/api/room', undefined, cookie)).json() as any;
  return { room, request, cookieOf, data, advance: (ms: number) => { now += ms; } };
}

test('邀请注册密码后，两个浏览器用固定名字登录同一身份，退出仅撤销当前会话', async t => {
  const { room, request, cookieOf, data } = await setup(t);
  room.invite('Mia');
  const code = room.createLink();
  const registered = await request('/api/redeem', { code, name: '朋友', password: pass });
  assert.equal(registered.status, 201);
  const first = cookieOf(registered);
  const created = await registered.json() as any;
  assert.ok(created.recoveryCode);
  assert.match(registered.headers.get('set-cookie')!, /HttpOnly; SameSite=Lax/);
  assert.match(registered.headers.get('set-cookie')!, /Secure/);
  assert.equal(room.linkUsable(code), false);
  const original = await data(first);
  assert.equal(original.account.hasPassword, true);
  room.createDoc(original.me.id, { title: '一直留着的文档', body: '同一身份的资料' });

  const login = await request('/api/login', { name: '朋友', password: pass });
  assert.equal(login.status, 200);
  const second = cookieOf(login);
  assert.notEqual(first, second);
  assert.equal((await data(second)).me.id, original.me.id);
  assert.equal((await data(second)).docs[0].title, '一直留着的文档');
  assert.equal(room.people().filter(n => n === '朋友').length, 1);
  const logout = await request('/api/logout', {}, second);
  assert.equal(logout.status, 200);
  assert.match(logout.headers.get('set-cookie')!, /Max-Age=0/);
  assert.equal((await request('/api/room', undefined, second)).status, 401);
  assert.equal((await request('/api/room', undefined, first)).status, 200);
  assert.equal((await request('/api/login', { name: '朋友', password: 'wrong' })).status, 401);
  assert.equal((await request('/api/login', { name: '不存在', password: pass })).status, 401);
  assert.ok(!JSON.stringify(await data(first)).includes(created.recoveryCode));
});

test('已有成员补设密码保留内容与AI，改密码要求旧密码并撤销旧会话和旧网页钥匙', async t => {
  const { room, request, cookieOf, data } = await setup(t);
  const keys = room.invite('Mia');
  const seat = room.seatByToken(keys.human)!;
  room.createDoc(seat.id, { title: '已有文档', body: '不能丢' });
  const joined = await request(`/join?k=${keys.human}`);
  const legacy = cookieOf(joined);
  assert.equal((await data(legacy)).account.hasPassword, false);
  assert.equal((await request('/api/room', undefined, `room=${keys.human}`)).status, 200);
  const set = await request('/api/account/password', { password: pass }, legacy);
  assert.equal(set.status, 200);
  const current = cookieOf(set);
  assert.equal((await data(current)).me.id, seat.id);
  assert.equal((await data(current)).docs[0].body, undefined); // Snapshot is metadata only.
  assert.equal(room.doc((await data(current)).docs[0].id)!.body, '不能丢');
  assert.equal(room.seatByToken(keys.ai)!.kind, 'ai');
  assert.equal((await request(`/join?k=${keys.human}`)).status, 403);
  assert.equal((await request(`/join?k=${keys.human}`, undefined, current)).status, 303, '已有登录的人打开旧网页钥匙也应回房间');
  assert.equal((await request('/api/room', undefined, legacy)).status, 401);
  assert.equal((await request('/api/account/password', { password: 'new-test-passphrase' }, current)).status, 400);
  const changed = await request('/api/account/password', { currentPassword: pass, password: 'new-test-passphrase' }, current);
  assert.equal(changed.status, 200);
  assert.equal((await request('/api/room', undefined, current)).status, 401);
  assert.equal((await request('/api/login', { name: 'Mia', password: pass })).status, 401);
  assert.equal((await request('/api/login', { name: 'Mia', password: 'new-test-passphrase' })).status, 200);
  assert.equal(room.seatByToken(keys.ai)!.kind, 'ai');
});

test('恢复码只能重设一次，旧密码和旧会话作废，恢复回到原身份；收回成员后不能再登录', async t => {
  const { room, request, cookieOf, data, advance } = await setup(t);
  const code = room.createLink();
  const registered = await request('/api/redeem', { code, name: '朋友', password: pass });
  assert.equal(registered.status, 201);
  const oldCookie = cookieOf(registered);
  const { recoveryCode } = await registered.json() as any;
  assert.ok(recoveryCode);
  const id = (await data(oldCookie)).me.id;
  const recovered = await request('/api/recover', { name: '朋友', recoveryCode, password: 'replacement-test-pass' });
  assert.equal(recovered.status, 200);
  const next = cookieOf(recovered);
  assert.equal((await data(next)).me.id, id);
  assert.equal((await request('/api/room', undefined, oldCookie)).status, 401);
  const replay = await request('/api/recover', { name: '朋友', recoveryCode, password: 'another-test-passphrase' });
  assert.equal(replay.status, 401);
  const renewed = await recovered.json() as any;
  assert.notEqual(renewed.recoveryCode, recoveryCode);
  assert.equal((await request('/api/login', { name: '朋友', password: pass })).status, 401);
  advance(366 * 86400_000);
  assert.equal((await request('/api/room', undefined, next)).status, 401);
  const login = await request('/api/login', { name: '朋友', password: 'replacement-test-pass' });
  assert.equal(login.status, 200);
  room.revoke('朋友');
  assert.equal((await request('/api/room', undefined, cookieOf(login))).status, 401);
  assert.equal((await request('/api/login', { name: '朋友', password: 'replacement-test-pass' })).status, 401);
  assert.equal((await request('/api/recover', { name: '朋友', recoveryCode: renewed.recoveryCode, password: pass })).status, 401);
});

test('密码不合格不消费邀请，拒绝跨站/匿名改密码，数据库不存明文密码或恢复码', async t => {
  const { room, request, cookieOf } = await setup(t);
  const code = room.createLink();
  assert.equal((await request('/api/redeem', { code, name: '朋友', password: 'short' })).status, 400);
  assert.equal(room.linkUsable(code), true);
  assert.equal(room.people().length, 0);
  assert.equal((await request('/api/account/password', { password: pass })).status, 401);
  assert.equal((await request('/api/login', { name: '朋友', password: pass }, '', { origin: 'https://other.test' })).status, 403);
  const registered = await request('/api/redeem', { code, name: '朋友', password: pass });
  assert.equal(registered.status, 201);
  const cookie = cookieOf(registered);
  const { recoveryCode } = await registered.json() as any;
  const accounts = JSON.stringify(room.db.prepare('SELECT * FROM accounts').all());
  const sessions = JSON.stringify(room.db.prepare('SELECT * FROM web_sessions').all());
  assert.ok(!accounts.includes(pass)); assert.ok(!accounts.includes(recoveryCode));
  assert.ok(!sessions.includes(cookie.split('=')[1]));
});

test('连续失败登录被限流', async t => {
  const { request } = await setup(t);
  let status = 0;
  for (let i = 0; i < 11; i++) status = (await request('/api/login', { name: '不存在', password: pass })).status;
  assert.equal(status, 429);
});

test('成员被收回时，尚在计算的首次密码设置不能让旧身份重新获得登录权限', async t => {
  const { room } = await setup(t);
  const keys = room.invite('朋友');
  const id = room.seatByToken(keys.human)!.id;
  const setting = room.setPassword(id, pass);
  room.revoke('朋友');
  await assert.rejects(setting, /收回|登录|变化/);
  assert.equal(await room.login('朋友', pass), null);
});
