import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Room } from '../room/store.ts';
import { RequestStore } from '../room/requests.ts';
import { createRoomServer } from '../room/server.ts';

async function fixture(t: TestContext) {
  const room = new Room(':memory:');
  const own = room.invite('本人'), peer = room.invite('朋友');
  const human = room.seatByToken(own.human)!, ai = room.seatByToken(own.ai)!;
  const friend = room.seatByToken(peer.human)!;
  const source = room.whisper(friend.id, human.owner, '积累后再手动选择一批处理。');
  const store = new RequestStore(room);
  const create = (instruction: string) => store.create(human, {
    clientRequestId: randomUUID(), sourceWhisperId: source.id, instruction, outputScope: 'room_new_doc',
  });
  const server = createRoomServer(room, { name: '批次接口测试', publicUrl: 'http://localhost', trustProxy: false });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const clients: Client[] = [];
  t.after(async () => {
    await Promise.all(clients.map(client => client.close()));
    await new Promise<void>(resolve => server.close(() => { room.db.close(); resolve(); }));
  });
  const cookies = new Map([own, peer].map(keys => [keys.human, `room=${room.createWebSession(room.seatByToken(keys.human)!.id)}`]));
  const call = (token: string | null, path: string, body?: unknown, headers: Record<string, string> = {}) => fetch(`${base}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(token ? cookies.has(token) ? { cookie: cookies.get(token)! } : { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const connect = async (token: string) => {
    const client = new Client({ name: 'saved-batch-fixture', version: '1' }); clients.push(client);
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
    return client;
  };
  return { room, store, own, peer, human, ai, create, call, connect };
}

test('HTTP保存与响应丢失重发保留顺序，详情返回新状态而不改变快照', async t => {
  const { room, store, own, human, ai, create, call } = await fixture(t);
  const first = create('第一个目标'), second = create('第二个目标');
  const input = { clientBatchId: randomUUID(), title: ' 手动处理的一批 ', items: [second, first].map(({ id, attempt }) => ({ requestId: id, attempt })) };
  const saved = await call(own.human, '/api/v1/request-batches', input);
  assert.equal(saved.status, 201, await saved.clone().text());
  const { batch } = await saved.json() as any;
  assert.equal(batch.createdBy, human.id);
  assert.equal(batch.title, '手动处理的一批');
  assert.deepEqual(batch.items, input.items);
  assert.ok(batch.entries.every((entry: any) => entry.request.status === 'pending' && entry.request.claimId === undefined));
  const claimId = randomUUID();
  store.claim(ai, second.id, { expectedAttempt: 1, claimId, clientLabel: '另一个正在运行的客户端' });
  const repeated = await call(own.human, '/api/v1/request-batches', input);
  assert.equal(repeated.status, 201);
  assert.equal(((await repeated.json()) as any).batch.id, batch.id);
  assert.equal(room.db.prepare('SELECT COUNT(*) AS n FROM agent_request_batches').get()!.n, 1);
  assert.equal((await call(own.human, '/api/v1/request-batches', { ...input, items: [...input.items].reverse() })).status, 409);
  assert.equal((await call(own.human, '/api/v1/request-batches', { ...input, title: '另一标题' })).status, 409);
  const detail = ((await (await call(own.human, `/api/v1/request-batches/${batch.id}`)).json()) as any).batch;
  assert.deepEqual(detail.items, input.items);
  assert.equal(detail.entries[0].request.status, 'working');
  assert.equal(detail.entries[0].request.claimId, undefined);
  assert.equal(detail.entries[1].request.status, 'pending');
  assert.equal(store.get(ai, second.id).claimId, claimId);
});

test('HTTP批次入口拒绝无效选择、错身份和跨站写入，私人批次不随原会话共享', async t => {
  const { room, store, own, peer, ai, create, call } = await fixture(t);
  const request = create('只由本人决定的一批');
  const input = { clientBatchId: randomUUID(), items: [{ requestId: request.id, attempt: 1 }] };
  for (const body of [
    { ...input, clientBatchId: 'not-a-uuid' }, { ...input, items: [] },
    { ...input, items: [...input.items, ...input.items] },
    { ...input, items: [{ requestId: request.id, attempt: 0 }] },
    { ...input, items: [{ requestId: request.id, attempt: 1, status: 'pending' }] },
    { ...input, title: '  ' }, { ...input, targetAiSeatId: ai.id },
    { ...input, items: Array.from({ length: 1001 }, () => input.items[0]) },
  ]) assert.equal((await call(own.human, '/api/v1/request-batches', body)).status, 400);
  assert.equal((await call(null, '/api/v1/request-batches')).status, 401);
  assert.equal((await call(own.ai, '/api/v1/request-batches', input)).status, 403);
  assert.equal((await call(peer.human, '/api/v1/request-batches', input)).status, 404);
  assert.equal((await call(own.human, '/api/v1/request-batches', input, { origin: 'https://elsewhere.test' })).status, 403);
  const batch = ((await (await call(own.human, '/api/v1/request-batches', input)).json()) as any).batch;
  assert.equal((await call(peer.human, `/api/v1/request-batches/${batch.id}`)).status, 404);
  assert.equal((await call(peer.ai, `/api/v1/request-batches/${batch.id}`)).status, 404);
  assert.deepEqual(await (await call(peer.human, '/api/v1/request-batches')).json(), { batches: [], nextCursor: null });
  assert.equal((await call(peer.human, `/api/v1/request-batches?cursor=${batch.id}`)).status, 404);
  for (const query of ['limit=0', 'limit=101', 'limit=1.5', 'limit=oops', 'cursor=']) {
    assert.equal((await call(own.human, `/api/v1/request-batches?${query}`)).status, 400, query);
  }
  store.claim(ai, request.id, { expectedAttempt: 1, claimId: randomUUID(), clientLabel: '手动开工' });
  assert.equal((await call(own.human, '/api/v1/request-batches', { ...input, clientBatchId: randomUUID() })).status, 409);
  assert.equal(room.db.prepare('SELECT COUNT(*) AS n FROM agent_request_batches').get()!.n, 1);
});

test('MCP分页找回批次，已答复请求沿原claim继续，读取不接管working或执行pending', async t => {
  const { room, store, own, peer, human, ai, create, call, connect } = await fixture(t);
  const pending = create('等主人选择'), waiting = create('补充后继续'), running = create('原客户端正在处理');
  const items = [waiting, running, pending].map(({ id, attempt }) => ({ requestId: id, attempt }));
  const batches = Array.from({ length: 21 }, () => store.saveBatch(human, { clientBatchId: randomUUID(), items }));
  const waitingClaim = randomUUID(), runningClaim = randomUUID();
  store.claim(ai, waiting.id, { expectedAttempt: 1, claimId: waitingClaim, clientLabel: '已退出的客户端' });
  store.ask(ai, waiting.id, { attempt: 1, claimId: waitingClaim, operationId: randomUUID(), question: '请补充目标' });
  store.input(human, waiting.id, { expectedAttempt: 1, operationId: randomUUID(), answer: '写成三句话' });
  store.claim(ai, running.id, { expectedAttempt: 1, claimId: runningClaim, clientLabel: '原客户端' });
  const client = await connect(own.ai);
  const tool = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args }) as Promise<any>;
  const names = (await client.listTools()).tools.map(tool => tool.name);
  assert.ok(names.includes('list_request_batches') && names.includes('get_request_batch'));
  assert.ok(!names.includes('save_request_batch'));
  const first = await tool('list_request_batches', {});
  assert.equal(first.isError, undefined);
  assert.equal(first.structuredContent.batches.length, 20);
  assert.ok(first.structuredContent.nextCursor);
  assert.equal(first.structuredContent.request, undefined);
  const second = await tool('list_request_batches', { cursor: first.structuredContent.nextCursor });
  assert.equal(second.structuredContent.batches.length, 1);
  assert.equal(second.structuredContent.nextCursor, null);
  assert.deepEqual([...first.structuredContent.batches, ...second.structuredContent.batches].map(batch => batch.id), batches.map(batch => batch.id).reverse());
  const read = await tool('get_request_batch', { batch_id: batches[0].id });
  assert.match(read.content[0].text, /"batch"/);
  const batch = read.structuredContent.batch;
  assert.deepEqual(batch.items, items);
  assert.equal(batch.entries[0].request.claimId, waitingClaim);
  assert.equal(batch.entries[0].request.status, 'needs_input');
  assert.ok(batch.entries[0].request.history.some((event: any) => event.kind === 'input_reply' && event.answer === '写成三句话'));
  assert.equal(batch.entries[1].request.status, 'working');
  assert.equal(batch.entries[2].request.status, 'pending');
  assert.equal(room.docs().length, 0);
  const other = await connect(peer.ai);
  const denied = await other.callTool({ name: 'get_request_batch', arguments: { batch_id: batch.id } }) as any;
  assert.equal(denied.isError, true);
  assert.equal(denied.structuredContent.error.code, 'NOT_FOUND');
  const resumed = await tool('resume_request', { request_id: waiting.id, attempt: 1, claim_id: waitingClaim, operation_id: randomUUID() });
  assert.equal(resumed.structuredContent.request.status, 'working');
  const completed = await tool('complete_request', { request_id: waiting.id, attempt: 1, claim_id: waitingClaim, title: '补充后结果', body: '第一句。第二句。第三句。', summary: '已按回答写成三句话', sources: [] });
  assert.equal(completed.structuredContent.request.status, 'done');
  const result = completed.structuredContent.request;
  assert.equal((await call(peer.human, `/api/v1/docs/${result.resultDocId}?version=${result.resultVersion}`)).status, 200);
  const fresh = await tool('get_request_batch', { batch_id: batch.id });
  assert.equal(fresh.structuredContent.batch.entries[0].request.status, 'done');
  assert.equal(store.get(ai, running.id).claimId, runningClaim);
  assert.equal(store.get(ai, pending.id).status, 'pending');
});
