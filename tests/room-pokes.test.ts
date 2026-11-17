import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Room, type CharacterReaction } from '../room/store.ts';
import { createRoomServer } from '../room/server.ts';

type Payload = { version: string; reactions: CharacterReaction[] };

async function setup(t: TestContext) {
  let now = Date.parse('2026-11-09T12:00:00Z');
  const dir = mkdtempSync(join(tmpdir(), 'room-pokes-'));
  const path = join(dir, 'room.db');
  const room = new Room(path, () => new Date(now));
  const a = room.invite('Mia'), b = room.invite('朋友');
  const server = createRoomServer(room, { name: '互动测试', publicUrl: 'http://room.test', trustProxy: false });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  t.after(async () => {
    await new Promise<void>(r => server.close(() => r()));
    room.db.close(); rmSync(dir, { recursive: true });
  });
  const login = async (key: string) => {
    const r = await fetch(`${base}/join?k=${key}`, { redirect: 'manual' });
    return r.headers.get('set-cookie')!.split(';')[0];
  };
  const ca = await login(a.human), cb = await login(b.human);
  const request = (cookie: string, route: string, body?: unknown, headers = {}) => fetch(`${base}${route}`, {
    ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    headers: { cookie, 'content-type': 'application/json', ...headers },
  });
  return { room, path, a, b, ca, cb, request, advance: (ms: number) => { now += ms; }, now: () => new Date(now) };
}

test('戳对方产生共享表情、三次到冒火，最多三档；缓和不写消息且不改变 AI 工作状态', async t => {
  const { room, a, ca, cb, request, advance } = await setup(t);
  room.checkIn(room.seatByToken(a.ai)!.id, '正在写文档');
  const before = await (await request(ca, '/api/room')).json() as Payload;
  let version = before.version;
  for (const level of [1, 2, 3, 3]) {
    const r = await request(ca, '/api/pokes', { to: '朋友', from: '伪造身份', level: 99 });
    assert.equal(r.status, 200);
    const { reactions } = await r.json() as Payload;
    assert.equal(reactions[0].level, level);
    assert.equal(reactions[0].from, 'Mia');
    const peer = await (await request(cb, '/api/room')).json() as Payload;
    assert.deepEqual(peer.reactions, reactions);
    assert.notEqual(peer.version, version);
    version = peer.version;
  }
  for (const level of [2, 1, 0]) {
    advance(8000);
    const peer = await (await request(cb, '/api/room')).json() as Payload;
    assert.equal(peer.reactions[0].level, level);
    assert.notEqual(peer.version, version, '降温也应触发版本同步');
    version = peer.version;
  }
  advance(8000);
  assert.equal((await (await request(cb, '/api/version')).json() as Payload).version, version);
  const next = await (await request(cb, '/api/pokes', { to: 'Mia' })).json() as Payload;
  assert.equal(next.reactions.find(x => x.owner === 'Mia')!.level, 1);
  assert.equal(room.seatByToken(a.ai)!.doing, '正在写文档');
  assert.equal(room.whispers('Mia').length, 0);
  assert.equal(room.tasks().length, 0);
});

test('互动权限沿用网页登录和同源检查，只能戳其他现有成员', async t => {
  const { ca, a, request } = await setup(t);
  assert.equal((await request('', '/api/pokes', { to: '朋友' })).status, 401);
  assert.equal((await request(ca, '/api/pokes', { to: 'Mia' })).status, 400);
  assert.equal((await request(ca, '/api/pokes', { to: '不存在' })).status, 400);
  assert.equal((await request(ca, '/api/pokes', { to: 7 })).status, 400);
  assert.equal((await request(ca, '/api/pokes', { to: '朋友' }, { origin: 'https://elsewhere.test' })).status, 403);
  assert.equal((await request(`room=${a.ai}`, '/api/pokes', { to: '朋友' })).status, 401);
});

test('重开数据库保留互动，已经缓和的状态不会因刷新或服务重启重新生气', async t => {
  const { path, ca, request, advance, now } = await setup(t);
  assert.equal((await request(ca, '/api/pokes', { to: '朋友' })).status, 200);
  const copy = new Room(path, now);
  t.after(() => copy.db.close());
  assert.equal(copy.reactions()[0].level, 1);
  advance(8000);
  assert.equal(copy.reactions()[0].level, 0);
  assert.equal((await (await request(ca, '/api/room')).json() as Payload).reactions[0].level, 0);
});
