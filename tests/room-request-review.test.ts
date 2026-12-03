import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { Room } from '../room/store.ts';
import { RequestStore, RequestError } from '../room/requests.ts';
import { createRoomServer } from '../room/server.ts';

function fixture(t: TestContext) {
  const notices: { seatId: string; title: string }[] = [];
  const room = new Room(':memory:');
  t.after(() => room.db.close());
  room.notifier = n => { notices.push({ seatId: n.seatId, title: n.title }); };
  const ava = room.seatByToken(room.invite('Ava', ['human']).human)!;
  const ben = room.invite('Ben');
  const benHuman = room.seatByToken(ben.human)!, benAi = room.seatByToken(ben.ai)!;
  const claudeKey = room.connectAi(ava.id).token, claude = room.seatByToken(claudeKey)!;
  room.db.prepare('UPDATE seats SET last_seen = ? WHERE id = ?').run('2026-11-20T08:00:00Z', claude.id);
  const grokKey = room.connectAi(ava.id).token, grok = room.seatByToken(grokKey)!;
  room.db.prepare('UPDATE seats SET last_seen = ? WHERE id = ?').run('2026-11-20T09:00:00Z', grok.id);
  const message = room.whisper(benHuman.id, 'Ava', '帮我看看这份策略');
  const requests = new RequestStore(room);
  const create = (extra: Record<string, unknown> = {}) => requests.create(ava, { clientRequestId: randomUUID(), sourceWhisperId: message.id, instruction: '写一版改进后的简介', outputScope: 'room_new_doc', ...extra });
  const doWork = (seat: typeof claude, id: string, body = '新简介：……') => {
    const r = requests.get(seat, id);
    const claimId = randomUUID();
    requests.claim(seat, id, { expectedAttempt: r.attempt, claimId, clientLabel: '测试' });
    return requests.complete(seat, id, { attempt: r.attempt, claimId, title: '新简介', body, summary: '写好了', sources: [] });
  };
  return { room, ava, benHuman, benAi, claude, grok, claudeKey, grokKey, message, requests, create, doWork, notices };
}

test('请别的 AI 审：审阅 AI 在结果出来前看不到，也不能自己领去做', t => {
  const f = fixture(t);
  const r = f.create({ reviewAiSeatId: f.grok.id });
  assert.deepEqual({ ...r.review, acceptedAt: Boolean(r.review!.acceptedAt) }, { aiSeatId: f.grok.id, owner: 'Ava', acceptedAt: true, state: null, verdict: null, text: null });
  assert.equal(r.targetAiSeatId, f.claude.id); // 没指定做的 AI 时，也不会落到审阅的那个身上
  assert.equal(f.requests.list(f.grok).length, 0);
  assert.equal(f.requests.page(f.grok, { status: 'pending' }).requests.length, 0);
  assert.throws(() => f.requests.claim(f.grok, r.id, { expectedAttempt: 1, claimId: randomUUID(), clientLabel: '测试' }), (e: unknown) => e instanceof RequestError);
  assert.equal(f.requests.page(f.claude, { status: 'pending' }).requests.length, 1);
});

test('做完以后等审阅；审阅 AI 给出结论，结果本身不变，主人收到提醒', t => {
  const f = fixture(t);
  const r = f.create({ aiSeatId: f.claude.id, reviewAiSeatId: f.grok.id });
  const done = f.doWork(f.claude, r.id);
  assert.equal(done.status, 'done');
  assert.equal(done.review!.state, 'waiting');
  const queue = f.requests.page(f.grok, { toReview: true }).requests;
  assert.deepEqual(queue.map(x => x.id), [r.id]);
  assert.equal(f.requests.page(f.claude, { toReview: true }).requests.length, 0);
  assert.throws(() => f.requests.review(f.claude, r.id, { attempt: 1, verdict: 'ok', comments: '好' }), /只有指定的审阅 AI/);
  const reviewed = f.requests.review(f.grok, r.id, { attempt: 1, verdict: 'ok', comments: '回答了目标，可以用。' });
  assert.equal(reviewed.review!.state, 'done');
  assert.equal(reviewed.review!.verdict, 'ok');
  assert.equal(reviewed.resultDocId, done.resultDocId);
  assert.equal(reviewed.resultVersion, done.resultVersion);
  assert.equal(f.requests.page(f.grok, { toReview: true }).requests.length, 0);
  assert.ok(f.notices.some(n => n.seatId === f.ava.id && n.title === '审阅的 AI 看过了'));
  // 同样的结论重发不报错；换内容算冲突
  assert.equal(f.requests.review(f.grok, r.id, { attempt: 1, verdict: 'ok', comments: '回答了目标，可以用。' }).review!.state, 'done');
  assert.throws(() => f.requests.review(f.grok, r.id, { attempt: 1, verdict: 'changes', comments: '改主意了' }), /已经审过/);
  // 审过的结果，审阅 AI 之后还看得到
  assert.equal(f.requests.get(f.grok, r.id).review!.verdict, 'ok');
});

test('审阅说要改：主人点“按意见再改”，做的 AI 带着意见再做一版，再审一次', t => {
  const f = fixture(t);
  const r = f.create({ reviewAiSeatId: f.grok.id });
  f.doWork(f.claude, r.id);
  assert.throws(() => f.requests.revise(f.ava, r.id, { expectedAttempt: 1 }), /只有审过的结果/);
  f.requests.review(f.grok, r.id, { attempt: 1, verdict: 'changes', comments: '第一句太长\n没提到收入数字' });
  assert.throws(() => f.requests.revise(f.benHuman, r.id, { expectedAttempt: 1 }), (e: unknown) => e instanceof RequestError);
  const again = f.requests.revise(f.ava, r.id, { expectedAttempt: 1, note: '控制在 160 字内' });
  assert.equal(again.status, 'pending');
  assert.equal(again.attempt, 2);
  assert.equal(again.review!.state, null);
  const reviseEvent = again.history.at(-1)!;
  assert.equal(reviseEvent.kind, 'revise');
  assert.match(reviseEvent.message!, /第一句太长/);
  assert.match(reviseEvent.message!, /160 字/);
  assert.equal(f.requests.list(f.grok).length, 0); // 新一版出来之前，审阅 AI 不再看到
  assert.match(JSON.stringify(f.requests.context(f.claude, r.id).history), /没提到收入数字/);
  const second = f.doWork(f.claude, r.id, '新简介 v2');
  assert.equal(second.attempt, 2);
  assert.equal(second.review!.state, 'waiting');
  assert.deepEqual(f.requests.page(f.grok, { toReview: true }).requests.map(x => x.attempt), [2]);
  assert.throws(() => f.requests.review(f.grok, r.id, { attempt: 1, verdict: 'ok', comments: '旧的' }), (e: unknown) => e instanceof RequestError && e.code === 'ATTEMPT_CONFLICT');
  assert.equal(f.requests.review(f.grok, r.id, { attempt: 2, verdict: 'ok', comments: '可以了' }).review!.verdict, 'ok');
});

test('审阅 AI 的规则：要是自己名下的另一个 AI；只有一个 AI 时不能请人审；同一提交编号换审阅人算冲突', t => {
  const f = fixture(t);
  assert.throws(() => f.create({ reviewAiSeatId: f.benHuman.id }), /房间里还连着的 AI/, 'a person is not an AI');
  assert.throws(() => f.create({ reviewAiSeatId: 'nobody' }), /房间里还连着的 AI/);
  assert.throws(() => f.create({ aiSeatId: f.grok.id, reviewAiSeatId: f.grok.id }), /两个/);
  const id = randomUUID();
  f.requests.create(f.ava, { clientRequestId: id, sourceWhisperId: f.message.id, instruction: '写', outputScope: 'room_new_doc', reviewAiSeatId: f.grok.id });
  assert.throws(() => f.requests.create(f.ava, { clientRequestId: id, sourceWhisperId: f.message.id, instruction: '写', outputScope: 'room_new_doc', reviewAiSeatId: f.claude.id }), /同一提交编号/);
  assert.throws(() => f.requests.create(f.ava, { clientRequestId: id, sourceWhisperId: f.message.id, instruction: '写', outputScope: 'room_new_doc' }), /同一提交编号/);
  f.room.disconnectAi(f.ava.id, f.claude.id);
  assert.throws(() => f.create({ reviewAiSeatId: f.grok.id }), /只连了一个 AI/);
});

test('不请人审时一切照旧：做完就是 done，没有 review', t => {
  const f = fixture(t);
  const r = f.create();
  assert.equal(r.review, null);
  const done = f.doWork(f.claude, r.id);
  assert.equal(done.review, null);
  assert.equal(f.requests.page(f.grok, { toReview: true }).requests.length, 0);
});

test('HTTP 与 MCP：网页交办带审阅人，审阅 AI 用工具审，主人用网页按意见再改', async t => {
  const f = fixture(t);
  const server = createRoomServer(f.room, { name: '审阅测试', publicUrl: 'http://localhost', trustProxy: false });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const cookie = `room=${f.room.createWebSession(f.ava.id)}`;
  const web = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: { cookie, origin: base, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const tool = (key: string, name: string, args: unknown) => fetch(`${base}/api/v1/tools/${name}`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });

  const created = await web('/api/v1/requests', { clientRequestId: randomUUID(), sourceWhisperId: f.message.id, instruction: '写简介', outputScope: 'room_new_doc', aiSeatId: f.claude.id, reviewAiSeatId: f.grok.id });
  assert.equal(created.status, 201, await created.clone().text());
  const { request } = await created.json() as { request: { id: string } };
  f.doWork(f.claude, request.id);

  const room = await tool(f.grokKey, 'read_room', {});
  assert.match(JSON.stringify(await room.json()), /Results waiting for your review: 1 /);
  const listed = await tool(f.grokKey, 'list_requests', { to_review: true });
  assert.match(JSON.stringify(await listed.json()), new RegExp(request.id));
  const httpList = await fetch(`${base}/api/v1/requests?toReview=true`, { headers: { authorization: `Bearer ${f.grokKey}` } });
  assert.deepEqual(((await httpList.json()) as { requests: { id: string }[] }).requests.map(r => r.id), [request.id]);

  const wrong = await tool(f.claudeKey, 'review_request', { request_id: request.id, attempt: 1, verdict: 'ok', comments: '我自己审自己' });
  assert.equal(wrong.status, 400);
  const reviewed = await tool(f.grokKey, 'review_request', { request_id: request.id, attempt: 1, verdict: 'changes', comments: '少了数字' });
  assert.equal(reviewed.status, 200, await reviewed.clone().text());

  const revised = await web(`/api/v1/requests/${request.id}/revise`, { expectedAttempt: 1 });
  assert.equal(revised.status, 200, await revised.clone().text());
  const after = await revised.json() as { request: { status: string; attempt: number } };
  assert.equal(after.request.status, 'pending');
  assert.equal(after.request.attempt, 2);
  const aiRevise = await fetch(`${base}/api/v1/requests/${request.id}/revise`, { method: 'POST', headers: { authorization: `Bearer ${f.grokKey}`, 'content-type': 'application/json' }, body: JSON.stringify({ expectedAttempt: 2 }) });
  assert.equal(aiRevise.status, 404); // 新一版出来前审阅 AI 看不到这件事，更不能替主人打回
});

test('旧房间打开后补上审阅的几列，旧交办都没有 review', async t => {
  const { mkdtempSync, rmSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'nalu-review-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'room.db');
  const first = new Room(file);
  const ava = first.seatByToken(first.invite('Ava').human)!;
  const ben = first.seatByToken(first.invite('Ben').human)!;
  const msg = first.whisper(ben.id, 'Ava', '帮我记一下');
  const old = new RequestStore(first).create(ava, { clientRequestId: randomUUID(), sourceWhisperId: msg.id, instruction: '旧的', outputScope: 'room_new_doc' });
  for (const column of ['review_text', 'review_verdict', 'review_state', 'review_ai_seat_id']) first.db.exec(`ALTER TABLE agent_requests DROP COLUMN ${column}`);
  first.db.close();
  const again = new Room(file);
  t.after(() => again.db.close());
  const cols = (again.db.prepare('PRAGMA table_info(agent_requests)').all() as { name: string }[]).map(c => c.name);
  for (const column of ['review_ai_seat_id', 'review_state', 'review_verdict', 'review_text']) assert.ok(cols.includes(column), column);
  assert.equal(new RequestStore(again).get(again.seat(ava.id)!, old.id).review, null);
  new Room(file).db.close();
});

test("another person's AI can review once that person agrees; until then it sees nothing", t => {
  const f = fixture(t);
  const r = f.create({ aiSeatId: f.claude.id, reviewAiSeatId: f.benAi.id });
  assert.deepEqual([r.review!.owner, r.review!.acceptedAt], ['Ben', null]);
  f.doWork(f.claude, r.id);
  assert.ok(f.notices.some(n => n.seatId === f.benHuman.id && /想请你的 AI 审一份结果/.test(n.title)), 'Ben is told when there is something to review');
  assert.equal(f.requests.page(f.benAi, { toReview: true }).requests.length, 0);
  assert.throws(() => f.requests.get(f.benAi, r.id), (e: unknown) => e instanceof RequestError && e.status === 404);
  assert.throws(() => f.requests.acceptReview(f.ava, r.id), (e: unknown) => e instanceof RequestError && e.status === 403, 'the requester cannot agree for Ben');
  assert.throws(() => f.requests.acceptReview(f.benAi, r.id), RequestError, "Ben's AI cannot agree for him");

  const accepted = f.requests.acceptReview(f.benHuman, r.id);
  assert.ok(accepted.review!.acceptedAt);
  assert.deepEqual(f.requests.page(f.benAi, { toReview: true }).requests.map(x => x.id), [r.id]);
  const reviewed = f.requests.review(f.benAi, r.id, { attempt: 1, verdict: 'changes', comments: '第二句太长' });
  assert.equal(reviewed.review!.verdict, 'changes');
  assert.throws(() => f.requests.acceptReview(f.benHuman, r.id), (e: unknown) => e instanceof RequestError && e.status === 409);
});

test("declining a review leaves the result standing without one", t => {
  const f = fixture(t);
  const r = f.create({ aiSeatId: f.claude.id, reviewAiSeatId: f.benAi.id });
  f.doWork(f.claude, r.id);
  const declined = f.requests.declineReview(f.benHuman, r.id, { reason: '这周没空' });
  assert.equal(declined.review, null);
  assert.equal(declined.status, 'done');
  assert.equal(declined.history.at(-1)!.kind, 'review_declined');
  assert.equal(f.requests.page(f.benAi, { toReview: true }).requests.length, 0);
});

test('a revised result is the next version of the same document; doc_id continues another document', t => {
  const f = fixture(t);
  const r = f.create({ aiSeatId: f.claude.id, reviewAiSeatId: f.grok.id });
  const first = f.doWork(f.claude, r.id, '第一版');
  f.requests.review(f.grok, r.id, { attempt: 1, verdict: 'changes', comments: '太短' });
  f.requests.revise(f.ava, r.id, { expectedAttempt: 1 });
  const second = f.doWork(f.claude, r.id, '第二版，长一些');
  assert.equal(second.resultDocId, first.resultDocId);
  assert.deepEqual([first.resultVersion, second.resultVersion], [1, 2]);
  assert.equal(f.room.doc(first.resultDocId!, 1)!.body, '第一版', 'the earlier version stays readable');

  const plan = f.room.createDoc(f.ava.id, { title: '测试计划', body: '旧内容' });
  const update = f.create({ aiSeatId: f.claude.id });
  const got = f.requests.get(f.claude, update.id), claimId = randomUUID();
  f.requests.claim(f.claude, update.id, { expectedAttempt: got.attempt, claimId, clientLabel: '测试' });
  const done = f.requests.complete(f.claude, update.id, { attempt: 1, claimId, title: '测试计划', body: '新内容', summary: '更新了', sources: [], docId: plan.id });
  assert.deepEqual([done.resultDocId, done.resultVersion], [plan.id, 2]);
  assert.equal(f.room.docs().filter(d => d.title === '测试计划').length, 1);
  const other = f.create({ aiSeatId: f.claude.id }), c2 = randomUUID();
  f.requests.claim(f.claude, other.id, { expectedAttempt: 1, claimId: c2, clientLabel: '测试' });
  assert.throws(() => f.requests.complete(f.claude, other.id, { attempt: 1, claimId: c2, title: 'x', body: 'y', summary: 'z', sources: [], docId: 'nope' }), /没有编号为 nope 的文档/);
});

test('over HTTP: the person asked agrees on the page, and only then does their AI find the review', async t => {
  const f = fixture(t);
  const server = createRoomServer(f.room, { name: '测试', publicUrl: 'http://localhost', trustProxy: false });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const benKey = f.room.invite('Ben', ['human']).human;
  const cookie = (await fetch(`${base}/join?k=${benKey}`, { redirect: 'manual' })).headers.get('set-cookie')!.split(';')[0];
  const benAiKey = f.room.connectAi(f.room.seatByToken(benKey)!.id).token, benAi = f.room.seatByToken(benAiKey)!;
  const r = f.requests.create(f.ava, { clientRequestId: randomUUID(), sourceWhisperId: f.message.id, instruction: '写', outputScope: 'room_new_doc', aiSeatId: f.claude.id, reviewAiSeatId: benAi.id });
  f.doWork(f.claude, r.id);
  const toReview = async () => ((await (await fetch(`${base}/api/v1/requests?toReview=true`, { headers: { authorization: `Bearer ${benAiKey}` } })).json()) as any).requests.length;
  assert.equal(await toReview(), 0);
  const agreed = await fetch(`${base}/api/v1/requests/${r.id}/review-accept`, { method: 'POST', body: JSON.stringify({ expectedAttempt: 1 }), headers: { cookie, 'content-type': 'application/json', origin: base } });
  assert.equal(agreed.status, 200);
  assert.ok(((await agreed.json()) as any).request.review.acceptedAt);
  assert.equal(await toReview(), 1);
});

test('a result titled like an existing document is refused with the id to continue; a different title makes a new one', t => {
  const f = fixture(t);
  const plan = f.room.createDoc(f.ava.id, { title: '值班说明', body: '旧' });
  const r = f.create({ aiSeatId: f.claude.id }), claimId = randomUUID();
  f.requests.claim(f.claude, r.id, { expectedAttempt: 1, claimId, clientLabel: '测试' });
  const body = { attempt: 1, claimId, body: '新', summary: '更新了', sources: [] };
  assert.throws(() => f.requests.complete(f.claude, r.id, { ...body, title: '值班说明' }), new RegExp(`already exists \\[${plan.id}\\][\\s\\S]*doc_id=${plan.id}`));
  assert.equal(f.requests.get(f.claude, r.id).status, 'working', 'the refusal leaves the request open for the corrected call');
  const done = f.requests.complete(f.claude, r.id, { ...body, title: '值班说明', docId: plan.id });
  assert.deepEqual([done.resultDocId, done.resultVersion], [plan.id, 2]);
  const other = f.create({ aiSeatId: f.claude.id }), c2 = randomUUID();
  f.requests.claim(f.claude, other.id, { expectedAttempt: 1, claimId: c2, clientLabel: '测试' });
  assert.equal(f.requests.complete(f.claude, other.id, { attempt: 1, claimId: c2, title: '值班说明（周末版）', body: '另一份', summary: '另写', sources: [] }).resultVersion, 1);
});
