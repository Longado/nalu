import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Room, type Seat } from '../room/store.ts';
import { RequestStore } from '../room/requests.ts';
import { createRoomServer } from '../room/server.ts';

async function fixture(t: TestContext, count: number) {
  const room = new Room(':memory:');
  const own = room.invite('本人'), peer = room.invite('朋友'), third = room.invite('第三人');
  const human = room.seatByToken(own.human)!, ai = room.seatByToken(own.ai)!;
  const friend = room.seatByToken(peer.human)!;
  const source = room.whisper(friend.id, human.owner, '先积累这些待办，之后由本人选择处理。');
  const store = new RequestStore(room);
  const create = (actor: Seat, instruction: string) => store.create(actor, {
    clientRequestId: randomUUID(), sourceWhisperId: source.id, instruction, outputScope: 'room_new_doc',
  });
  const seeded = Array.from({ length: count }, (_, index) => create(human, `待办 ${index + 1}`));
  const peerRequest = create(friend, '这是朋友自己的待办');
  const server = createRoomServer(room, { name: '分页测试', publicUrl: 'http://localhost', trustProxy: false });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const clients: Client[] = [];
  t.after(async () => { await Promise.all(clients.map(client => client.close())); await new Promise<void>(resolve => server.close(() => { room.db.close(); resolve(); })); });
  const cookie = `room=${room.createWebSession(human.id)}`;
  const get = (query: string, token?: string) => fetch(`${base}/api/v1/requests?${query}`, {
    headers: token ? { authorization: `Bearer ${token}` } : { cookie },
  });
  const connect = async () => {
    const client = new Client({ name: 'pagination-fixture', version: '1' }); clients.push(client);
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${own.ai}` } } }));
    return (args: Record<string, unknown>) => client.callTool({ name: 'list_requests', arguments: args }) as Promise<any>;
  };
  return { room, store, own, peer, third, human, ai, seeded, peerRequest, create, get, connect };
}

test('HTTP能取全超过100项本人的待办，游标项变状态及新增头项不影响后页', async t => {
  const { store, own, peer, third, human, ai, seeded, peerRequest, create, get } = await fixture(t, 121);
  const response = await get('status=pending&mine=true&limit=100');
  assert.equal(response.status, 200);
  const first = await response.json() as any;
  assert.equal(first.requests.length, 100);
  assert.equal(first.nextCursor, first.requests.at(-1).id);
  assert.ok(first.requests.every((request: any) => request.createdBy === human.id && request.claimId === undefined));
  store.claim(ai, first.nextCursor, { expectedAttempt: 1, claimId: randomUUID(), clientLabel: '分页期间正常接单' });
  const incoming = create(human, '翻页期间新加入的待办');
  const secondResponse = await get(`status=pending&mine=true&limit=100&cursor=${first.nextCursor}`);
  assert.equal(secondResponse.status, 200);
  const second = await secondResponse.json() as any;
  assert.equal(second.requests.length, 21);
  assert.equal(second.nextCursor, null);
  const ids = [...first.requests, ...second.requests].map(request => request.id);
  assert.deepEqual(ids, seeded.map(request => request.id).reverse());
  assert.equal(new Set(ids).size, 121);
  assert.equal(((await (await get('status=pending&mine=true&limit=1')).json()) as any).requests[0].id, incoming.id);
  const visible = ((await (await get('status=pending&mine=false&limit=100')).json()) as any).requests;
  assert.ok(visible.some((request: any) => request.id === peerRequest.id), 'mine=false does not become true through boolean coercion');
  const ownAi = ((await (await get('status=pending&mine=true&limit=100', own.ai)).json()) as any).requests;
  assert.ok(ownAi.every((request: any) => request.targetAiSeatId === ai.id));
  const otherAi = ((await (await get('status=pending&limit=100', peer.ai)).json()) as any).requests;
  assert.deepEqual(otherAi.map((request: any) => request.id), [peerRequest.id]);
  assert.equal((await get(`cursor=${first.nextCursor}`, third.ai)).status, 404);
});

test('HTTP分页参数在入口拒绝无效范围、布尔值和不可读游标', async t => {
  const { get } = await fixture(t, 1);
  for (const query of ['limit=0', 'limit=101', 'limit=1.5', 'limit=no', 'mine=yes', 'cursor=']) {
    assert.equal((await get(query)).status, 400, query);
  }
  assert.equal((await get(`cursor=${randomUUID()}`)).status, 404);
});

test('MCP返回nextCursor并能继续读取旧待办，列表读取不代替领取', async t => {
  const { room, seeded, connect } = await fixture(t, 57);
  const list = await connect();
  const first = await list({ status: 'pending' });
  assert.equal(first.isError, undefined);
  assert.equal(first.structuredContent.request, undefined);
  assert.equal(first.structuredContent.requests.length, 50);
  assert.ok(first.structuredContent.nextCursor);
  const second = await list({ status: 'pending', cursor: first.structuredContent.nextCursor, limit: 100 });
  assert.equal(second.structuredContent.requests.length, 7);
  assert.equal(second.structuredContent.nextCursor, null);
  assert.deepEqual([...first.structuredContent.requests, ...second.structuredContent.requests].map(request => request.id), seeded.map(request => request.id).reverse());
  assert.match(first.content[0].text, /nextCursor/);
  assert.equal(room.db.prepare("SELECT COUNT(*) AS n FROM agent_requests WHERE status!='pending'").get()!.n, 0);
});
