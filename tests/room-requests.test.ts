import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Room } from '../room/store.ts';
import { createRoomServer } from '../room/server.ts';

async function setup(t: TestContext) {
  const room = new Room(':memory:');
  const a = room.invite('本人'), b = room.invite('朋友'), c = room.invite('第三人');
  const seat = room.seatByToken(a.human)!;
  const message = room.whisper(room.seatByToken(b.human)!.id, '本人', '请一起看看文件，私聊正文不对第三人开放。');
  const pdf = room.shareFile(seat.id, '共同.pdf', Buffer.from('%PDF-1.4\nfixture for byte reading\n%%EOF'));
  const server = createRoomServer(room, { name: '请求测试', publicUrl: 'http://localhost', trustProxy: false });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const agents: Client[] = [];
  t.after(async () => { await Promise.all(agents.map(client => client.close())); await new Promise<void>(r => server.close(() => { room.db.close(); r(); })); });
  const cookies = new Map<string, string>();
  for (const keys of [a, b, c]) cookies.set(keys.human, `room=${room.createWebSession(room.seatByToken(keys.human)!.id)}`);
  const call = (token: string, path: string, body?: unknown, headers: Record<string, string> = {}) => fetch(`${base}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...(cookies.has(token) ? { cookie: cookies.get(token)! } : { authorization: `Bearer ${token}` }), ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const create = async () => {
    const input = { clientRequestId: randomUUID(), sourceWhisperId: message.id, inputShareId: pdf.id, instruction: '整理这份PDF，列出结论和页码。', outputScope: 'room_new_doc' };
    const response = await call(a.human, '/api/v1/requests', input);
    assert.equal(response.status, 201, await response.clone().text());
    return { request: ((await response.json()) as any).request, input };
  };
  const agent = async (token: string) => {
    const client = new Client({ name: 'request-fixture', version: '1' }); agents.push(client);
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
    return (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args }) as Promise<any>;
  };
  return { room, base, a, b, c, message, pdf, call, create, agent };
}

test('HTTP请求由本人明确创建，重发去重，原会话可读而第三人及错AI不可读', async t => {
  const { a, b, c, call, create } = await setup(t);
  const { request, input } = await create();
  assert.equal(request.status, 'pending');
  assert.equal(request.claimId, undefined);
  const again = await call(a.human, '/api/v1/requests', input);
  assert.equal(((await again.json()) as any).request.id, request.id);
  assert.equal((await call(a.human, '/api/v1/requests', { ...input, instruction: '同键改目标' })).status, 409);
  const path = `/api/v1/requests/${request.id}`;
  assert.equal((await call(b.human, path)).status, 200);
  assert.equal((await call(c.human, path)).status, 404);
  assert.equal((await call(b.ai, path)).status, 404);
  assert.equal((await call(a.ai, '/api/v1/requests', input)).status, 403);
  assert.equal((await call(a.human, '/api/v1/requests', { ...input, clientRequestId: randomUUID() }, { origin: 'https://elsewhere.test' })).status, 403);
  assert.equal((await call(a.ai, path, undefined, { cookie: 'room=ambiguous' })).status, 400);
  const state = (await (await call(c.human, '/api/room')).json()) as any;
  assert.deepEqual(state.requests, []);
});

test('HTTP普通消息无附件也可委托，返回可用网页来源并保留私聊回链权限', async t => {
  const { room, a, b, c, message, call } = await setup(t);
  const input = { clientRequestId: randomUUID(), sourceWhisperId: message.id, instruction: '查找这本书的出版社与下载入口。', outputScope: 'room_new_doc' };
  const created = await call(a.human, '/api/v1/requests', input);
  assert.equal(created.status, 201, await created.clone().text());
  const request = ((await created.json()) as any).request;
  assert.equal(request.inputShareId, null); assert.equal(request.inputSnapshot, null);
  const again = await call(a.human, '/api/v1/requests', { ...input, inputShareId: null });
  assert.equal(((await again.json()) as any).request.id, request.id);
  const path = `/api/v1/requests/${request.id}`, claimId = randomUUID();
  assert.equal((await call(a.ai, `${path}/claim`, { expectedAttempt: 1, claimId, clientLabel: '本地客户端' })).status, 200);
  const result = { attempt: 1, claimId, title: '书籍入口', body: '找到出版社的书籍页面。', summary: '已找到网页入口。', sources: [{ url: 'javascript:alert(1)', title: '不可执行链接' }] };
  assert.equal((await call(a.ai, `${path}/complete`, result)).status, 400);
  assert.equal(room.docs().length, 0);
  const done = await call(a.ai, `${path}/complete`, { ...result, sources: [{ url: 'https://example.org/book', title: '出版社书籍页' }] });
  assert.equal(done.status, 200, await done.clone().text());
  const returned = ((await done.json()) as any).request;
  assert.equal(returned.status, 'done');
  const peer = ((await (await call(b.human, `/api/docs/${returned.resultDocId}?v=1`)).json()) as any).doc;
  assert.equal(peer.origin.inputShareId, null); assert.equal(peer.origin.inputName, null);
  assert.equal(peer.origin.requestId, request.id);
  assert.equal(peer.origin.sources[0].url, 'https://example.org/book');
  const third = ((await (await call(c.human, `/api/docs/${returned.resultDocId}?v=1`)).json()) as any).doc;
  assert.equal(third.origin.requestId, undefined);
  assert.doesNotMatch(JSON.stringify(third), /私聊正文不对第三人开放/);
});

test('MCP普通委托上下文不要求PDF，纯文本结果可以没有外部来源', async t => {
  const { a, message, call, agent } = await setup(t);
  const created = await call(a.human, '/api/v1/requests', { clientRequestId: randomUUID(), sourceWhisperId: message.id, inputShareId: null, instruction: '将原消息改写成简短回复。', outputScope: 'room_new_doc' });
  assert.equal(created.status, 201, await created.clone().text());
  const request = ((await created.json()) as any).request, ai = await agent(a.ai);
  const context = await ai('read_request_context', { request_id: request.id });
  assert.equal(context.structuredContent.request.inputShareId, null);
  assert.match(context.content[0].text, /No attachment this time/);
  assert.doesNotMatch(context.content[0].text, /share_id=null|share_id=undefined/);
  const claimId = randomUUID();
  await ai('claim_request', { request_id: request.id, expected_attempt: 1, claim_id: claimId, client_label: '本地MCP客户端' });
  const result = await ai('complete_request', { request_id: request.id, attempt: 1, claim_id: claimId, title: '回复草稿', body: '好的，我们一起看看。', summary: '已拟好简短回复。', sources: [] });
  assert.equal(result.isError, undefined);
  assert.equal(result.structuredContent.request.status, 'done');
  assert.deepEqual(result.structuredContent.request.resultSources, []);
});

test('HTTP竞争领取与完成重发生成唯一版本，公共文档不暴露私聊回链', async t => {
  const { room, a, b, c, pdf, call, create } = await setup(t);
  const { request } = await create();
  const path = `/api/v1/requests/${request.id}`;
  const claims = [randomUUID(), randomUUID()];
  const results = await Promise.all(claims.map(claimId => call(a.ai, `${path}/claim`, { expectedAttempt: 1, claimId, clientLabel: '测试客户端' })));
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  const claimId = claims[results.findIndex(r => r.status === 200)];
  assert.equal((await call(a.ai, `${path}/claim`, { expectedAttempt: 1, claimId, clientLabel: '测试客户端' })).status, 200);
  const pendingView = (await (await call(b.human, path)).json()) as any;
  assert.equal(pendingView.request.claimId, undefined);
  const download = await call(a.ai, `/api/v1/files/${pdf.id}`);
  assert.equal(download.status, 200);
  assert.match(await download.text(), /^%PDF/);
  const complete = { attempt: 1, claimId, title: '返回笔记', body: '文件结论及来源。', summary: '已整理文件。', sources: [{ shareId: pdf.id, pages: [1] }] };
  const done = await call(a.ai, `${path}/complete`, complete);
  assert.equal(done.status, 200, await done.clone().text());
  const doc = ((await done.json()) as any).request;
  assert.equal(doc.status, 'done');
  assert.equal(doc.resultVersion, 1);
  assert.equal((await call(a.ai, `${path}/complete`, { ...complete, body: '重发的新正文不得覆盖原结果' })).status, 200);
  assert.equal(room.docs().length, 1);
  assert.equal(room.doc(doc.resultDocId)!.body, complete.body);
  const third = (await (await call(c.human, `/api/docs/${doc.resultDocId}?v=1`)).json()) as any;
  assert.equal(third.doc.body, complete.body);
  assert.equal(third.doc.origin.inputShareId, pdf.id);
  assert.equal(third.doc.origin.requestId, undefined);
  assert.doesNotMatch(JSON.stringify(third), /私聊正文不对第三人开放/);
  const owner = (await (await call(a.ai, `/api/v1/docs/${doc.resultDocId}?version=1`)).json()) as any;
  assert.equal(owner.doc.origin.requestId, request.id);
});

test('MCP真实传输能接续补充并完成，其他AI与旧attempt不能回报', async t => {
  const { a, b, pdf, call, create, agent } = await setup(t);
  const { request } = await create();
  const ai = await agent(a.ai), wrong = await agent(b.ai);
  assert.equal((await wrong('get_request', { request_id: request.id })).isError, true);
  const context = await ai('read_request_context', { request_id: request.id });
  assert.equal(context.structuredContent.request.inputShareId, pdf.id);
  assert.match(context.content[0].text, /information only/);
  const claim = randomUUID();
  const common = { request_id: request.id, attempt: 1, claim_id: claim };
  await ai('claim_request', { request_id: request.id, expected_attempt: 1, claim_id: claim, client_label: 'MCP测试' });
  const asked = await ai('ask_request', { ...common, operation_id: randomUUID(), question: '需要简版还是详细版？' });
  assert.equal(asked.structuredContent.request.status, 'needs_input');
  assert.equal((await call(b.human, `/api/v1/requests/${request.id}/input`, { expectedAttempt: 1, operationId: randomUUID(), answer: '我不能代答' })).status, 403);
  const answered = await call(a.human, `/api/v1/requests/${request.id}/input`, { expectedAttempt: 1, operationId: randomUUID(), answer: '简版' });
  assert.equal(((await answered.json()) as any).request.status, 'needs_input');
  const updatedContext = await ai('read_request_context', { request_id: request.id });
  assert.match(updatedContext.content[0].text, /status=needs_input/);
  assert.match(updatedContext.content[0].text, /The owner's answer to the question: 简版/);
  await ai('resume_request', { ...common, operation_id: randomUUID() });
  const result = await ai('complete_request', { ...common, title: '简版笔记', body: '阅读结果。', summary: '简版已返回。', sources: [{ share_id: pdf.id, pages: [1] }] });
  assert.equal(result.isError, undefined);
  assert.equal(result.structuredContent.request.status, 'done');
  const second = (await create()).request;
  await ai('claim_request', { request_id: second.id, expected_attempt: 1, claim_id: claim, client_label: 'MCP测试' });
  await call(a.human, `/api/v1/requests/${second.id}/abandon`, { expectedAttempt: 1 });
  await call(a.human, `/api/v1/requests/${second.id}/retry`, { expectedAttempt: 1 });
  await ai('claim_request', { request_id: second.id, expected_attempt: 2, claim_id: claim, client_label: 'MCP测试' });
  const stale = await ai('report_request', { request_id: second.id, attempt: 1, claim_id: claim, operation_id: randomUUID(), kind: 'progress', message: '迟到回报' });
  assert.equal(stale.isError, true);
});

test('取消请求立即挡住完成，执行方明确确认后才显示已撤回', async t => {
  const { room, a, pdf, call, create, agent } = await setup(t);
  const { request } = await create(); const ai = await agent(a.ai), claimId = randomUUID();
  const path = `/api/v1/requests/${request.id}`;
  await ai('claim_request', { request_id: request.id, expected_attempt: 1, claim_id: claimId, client_label: '客户端' });
  const cancelled = await call(a.human, `${path}/cancel`, { expectedAttempt: 1 });
  assert.equal(((await cancelled.json()) as any).request.status, 'cancel_requested');
  const late = await call(a.ai, `${path}/complete`, { attempt: 1, claimId, title: '迟到', body: '禁止发布', summary: '禁止发布', sources: [{ shareId: pdf.id, pages: [1] }] });
  assert.equal(late.status, 409);
  assert.equal(room.docs().length, 0);
  const ack = await ai('acknowledge_request_cancel', { request_id: request.id, attempt: 1, claim_id: claimId, operation_id: randomUUID() });
  assert.equal(ack.structuredContent.request.status, 'cancelled');
});

test('停用身份退出活动名单，既有内容的作者名称仍可查且不含凭据', async t => {
  const { room, a, b, call } = await setup(t);
  const formerAi = room.seatByToken(b.ai)!;
  const doc = room.createDoc(formerAi.id, { title: '历史笔记', body: '停用后仍保留原作者。' });
  room.revoke('朋友');
  const state = (await (await call(a.human, '/api/room')).json()) as any;
  assert.equal(state.seats.some((s: any) => s.owner === '朋友'), false);
  assert.equal(state.people.includes('朋友'), false);
  const author = state.authors.find((s: any) => s.id === formerAi.id);
  assert.equal(author.kind, 'ai');
  assert.match(author.name, /朋友-ai-1/);
  for (const key of ['token', 'tokenHash', 'token_hash', 'password_hash', 'recovery_hash']) assert.equal(author[key], undefined);
  assert.equal(((await (await call(a.human, `/api/docs/${doc.id}`)).json()) as any).doc.seatId, formerAi.id);
});
