import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Room } from '../room/store.ts';
import { RequestStore, RequestError } from '../room/requests.ts';

function fixture(t: TestContext, path = ':memory:') {
  const now = () => new Date('2026-11-13T01:00:00Z');
  const room = new Room(path, now);
  t.after(() => room.db.close());
  const a = room.invite('Mia'), b = room.invite('朋友'), c = room.invite('第三人');
  const human = room.seatByToken(a.human)!, ai = room.seatByToken(a.ai)!;
  const peer = room.seatByToken(b.human)!, peerAi = room.seatByToken(b.ai)!;
  const outsider = room.seatByToken(c.human)!;
  const message = room.whisper(peer.id, human.owner, '请一起看这份PDF。');
  const file = room.shareFile(peer.id, '共同资料.pdf', Buffer.from('%PDF-1.4\nshared test input\n%%EOF'));
  const requests = new RequestStore(room, now);
  const input = { clientRequestId: randomUUID(), sourceWhisperId: message.id, inputShareId: file.id, instruction: '整理三条结论并标页码', outputScope: 'room_new_doc' as const };
  const create = () => requests.create(human, input);
  const claim = (id: string, attempt = 1, claimId: string = randomUUID()) => {
    const result = requests.claim(ai, id, { expectedAttempt: attempt, claimId, clientLabel: '测试客户端' });
    return { attempt: result.attempt, claimId: result.claimId! };
  };
  const result = { title: '共同笔记', body: '第一条结论来自第1页。', summary: '已整理结论', sources: [{ shareId: file.id, pages: [1] }] };
  return { room, requests, human, ai, peer, peerAi, outsider, message, file, input, create, claim, result };
}

function error(code: string) { return (e: unknown) => e instanceof RequestError && e.code === code; }

test('请求绑定本人AI、原消息与共享PDF，创建幂等且按原会话过滤', t => {
  const f = fixture(t), request = f.create();
  assert.equal(request.targetAiSeatId, f.ai.id);
  assert.equal(request.sourceSnapshot.body, f.message.body);
  assert.equal(request.inputSnapshot!.name, f.file.attachment!.name);
  assert.match(request.inputSnapshot!.sha256, /^[a-f0-9]{64}$/);
  assert.equal(f.create().id, request.id);
  assert.throws(() => f.requests.create(f.human, { ...f.input, instruction: '换目标' }), error('STATE_CONFLICT'));
  assert.equal(f.requests.get(f.peer, request.id).id, request.id);
  assert.equal(f.requests.list(f.peer).length, 1);
  assert.equal(f.requests.list(f.outsider).length, 0);
  assert.equal(f.requests.list(f.peerAi).length, 0);
  assert.throws(() => f.requests.get(f.outsider, request.id), error('NOT_FOUND'));
  assert.throws(() => f.requests.context(f.peerAi, request.id), error('NOT_FOUND'));
  assert.throws(() => f.requests.create(f.ai, { ...f.input, clientRequestId: randomUUID() }), error('FORBIDDEN'));
  const hidden = f.room.whisper(f.outsider.id, f.peer.owner, '其他私聊');
  assert.throws(() => f.requests.create(f.human, { ...f.input, clientRequestId: randomUUID(), sourceWhisperId: hidden.id }), error('NOT_FOUND'));
  const text = f.room.shareFile(f.human.id, '材料.txt', Buffer.from('not a PDF'));
  assert.throws(() => f.requests.create(f.human, { ...f.input, clientRequestId: randomUUID(), inputShareId: text.id }), error('BAD_INPUT'));
});

test('同席位客户端只能一个领取，重复领取可恢复且claim不向human公开', t => {
  const f = fixture(t), request = f.create(), claimed = f.claim(request.id);
  assert.equal(f.requests.claim(f.ai, request.id, { expectedAttempt: 1, claimId: claimed.claimId, clientLabel: '重新连接' }).claimId, claimed.claimId);
  assert.throws(() => f.claim(request.id), error('STATE_CONFLICT'));
  assert.throws(() => f.requests.claim(f.ai, request.id, { expectedAttempt: 2, claimId: randomUUID(), clientLabel: '错误尝试' }), error('ATTEMPT_CONFLICT'));
  assert.equal('claimId' in f.requests.get(f.human, request.id), false);
  assert.equal('claimId' in f.requests.get(f.peer, request.id), false);
  assert.equal(JSON.stringify(f.requests.get(f.peer, request.id)).includes(claimed.claimId), false);
  assert.throws(() => f.requests.claim(f.peerAi, request.id, { expectedAttempt: 1, claimId: randomUUID(), clientLabel: '其他AI' }), error('NOT_FOUND'));
});

test('完成一次原子创建固定版本，响应重发不再写文档，公共来源不泄漏私聊', t => {
  const f = fixture(t), request = f.create(), claim = f.claim(request.id);
  const done = f.requests.complete(f.ai, request.id, { ...claim, ...f.result });
  assert.equal(done.status, 'done');
  assert.equal(done.resultVersion, 1);
  assert.equal(f.room.doc(done.resultDocId!, 1)!.seatId, f.ai.id);
  const again = f.requests.complete(f.ai, request.id, { ...claim, ...f.result, body: '重发不同正文也不能覆盖' });
  assert.equal(again.resultDocId, done.resultDocId);
  assert.equal(f.room.docs().length, 1);
  assert.equal(f.room.doc(done.resultDocId!, 1)!.body, f.result.body);
  assert.equal(f.requests.docOrigin(f.human, done.resultDocId!)!.requestId, request.id);
  const publicOrigin = f.requests.docOrigin(f.outsider, done.resultDocId!)!;
  assert.equal(publicOrigin.inputShareId, f.file.id);
  assert.equal(publicOrigin.requestId, undefined);
  assert.equal(publicOrigin.sourceWhisperId, undefined);
  assert.equal(JSON.stringify(publicOrigin).includes(f.message.body), false);
});

test('完成事务写回失败会回滚文档及版本，保留请求处理中', t => {
  const f = fixture(t), request = f.create(), claim = f.claim(request.id);
  f.room.db.exec("CREATE TRIGGER fail_request_done BEFORE UPDATE ON agent_requests WHEN NEW.status='done' BEGIN SELECT RAISE(ABORT, 'test completion failure'); END");
  assert.throws(() => f.requests.complete(f.ai, request.id, { ...claim, ...f.result }), /test completion failure/);
  assert.equal(f.room.docs().length, 0);
  assert.equal(f.room.db.prepare('SELECT COUNT(*) AS n FROM doc_versions').get()!.n, 0);
  assert.equal(f.requests.get(f.human, request.id).status, 'working');
  f.room.db.exec("DROP TRIGGER fail_request_done; CREATE TRIGGER ignore_request_done BEFORE UPDATE ON agent_requests WHEN NEW.status='done' BEGIN SELECT RAISE(IGNORE); END");
  assert.throws(() => f.requests.complete(f.ai, request.id, { ...claim, ...f.result }), error('STATE_CONFLICT'));
  assert.equal(f.room.docs().length, 0, 'zero changed request rows also rolls back the newly created document');
  assert.equal(f.room.db.prepare('SELECT COUNT(*) AS n FROM doc_versions').get()!.n, 0);
});

test('失败回报去重且重试生成新attempt，复用旧claim也不能回传旧结果', t => {
  const f = fixture(t), request = f.create(), claim = f.claim(request.id);
  const report = { ...claim, operationId: randomUUID(), kind: 'failed' as const, message: '无法处理指定页', stage: 'read' as const };
  const failed = f.requests.report(f.ai, request.id, report);
  assert.equal(f.requests.report(f.ai, request.id, report).revision, failed.revision);
  assert.throws(() => f.requests.report(f.ai, request.id, { ...report, message: '另一个错误' }), error('STATE_CONFLICT'));
  assert.throws(() => f.requests.retry(f.peer, request.id, { expectedAttempt: 1 }), error('FORBIDDEN'));
  const retry = f.requests.retry(f.human, request.id, { expectedAttempt: 1 });
  assert.equal(retry.attempt, 2);
  assert.equal(retry.status, 'pending');
  const next = f.claim(request.id, 2, claim.claimId);
  assert.throws(() => f.requests.complete(f.ai, request.id, { ...claim, ...f.result }), error('ATTEMPT_CONFLICT'));
  assert.equal(f.requests.complete(f.ai, request.id, { ...next, ...f.result }).status, 'done');
  assert.ok(f.requests.get(f.human, request.id).history.some(e => e.kind === 'failed' && e.attempt === 1));
});

test('未接收可撤回；人工结束不接受迟到结果且不撤销原席位工具', t => {
  const f = fixture(t), request = f.create();
  assert.equal(f.requests.withdraw(f.human, request.id, { expectedAttempt: 1 }).status, 'cancelled');
  assert.throws(() => f.claim(request.id), error('STATE_CONFLICT'));
  const other = f.requests.create(f.human, { ...f.input, clientRequestId: randomUUID() }), claim = f.claim(other.id);
  assert.equal(f.requests.abandon(f.human, other.id, { expectedAttempt: 1 }).status, 'failed');
  assert.throws(() => f.requests.complete(f.ai, other.id, { ...claim, ...f.result }), error('STATE_CONFLICT'));
  assert.equal(f.room.createDoc(f.ai.id, { title: '独立普通文档', body: '旧席位工具权限未撤销' }).n, 1);
});

test('补充回答保留同一尝试，只有本人可回答，AI明确resume后才继续', t => {
  const f = fixture(t), request = f.create(), claim = f.claim(request.id);
  const question = { ...claim, operationId: randomUUID(), question: '请明确需要几条结论？' };
  const waiting = f.requests.ask(f.ai, request.id, question);
  assert.equal(waiting.status, 'needs_input');
  assert.equal(f.requests.claim(f.ai, request.id, { expectedAttempt: 1, claimId: claim.claimId, clientLabel: '接续客户端' }).status, 'needs_input');
  assert.equal(f.requests.ask(f.ai, request.id, question).revision, waiting.revision);
  assert.throws(() => f.requests.input(f.peer, request.id, { expectedAttempt: 1, operationId: randomUUID(), answer: '三条' }), error('FORBIDDEN'));
  assert.throws(() => f.requests.resume(f.ai, request.id, { ...claim, operationId: randomUUID() }), error('STATE_CONFLICT'));
  const input = { expectedAttempt: 1, operationId: randomUUID(), answer: '需要三条结论' };
  const answered = f.requests.input(f.human, request.id, input);
  assert.equal(answered.status, 'needs_input');
  assert.equal(f.requests.input(f.human, request.id, input).revision, answered.revision);
  const resumed = f.requests.resume(f.ai, request.id, { ...claim, operationId: randomUUID() });
  assert.equal(resumed.status, 'working');
  assert.equal(resumed.attempt, 1);
  assert.equal(f.requests.complete(f.ai, request.id, { ...claim, ...f.result }).status, 'done');
  assert.throws(() => f.requests.cancel(f.human, request.id, { expectedAttempt: 1 }), error('STATE_CONFLICT'));
});

test('取消先到立即阻止发布，执行方确认才停止；无确认可人工结束', t => {
  const f = fixture(t), request = f.create(), claim = f.claim(request.id);
  assert.equal(f.requests.cancel(f.human, request.id, { expectedAttempt: 1 }).status, 'cancel_requested');
  assert.throws(() => f.requests.complete(f.ai, request.id, { ...claim, ...f.result }), error('STATE_CONFLICT'));
  assert.equal(f.room.docs().length, 0);
  const ack = { ...claim, operationId: randomUUID() };
  assert.equal(f.requests.cancelAck(f.ai, request.id, ack).status, 'cancelled');
  assert.equal(f.requests.cancelAck(f.ai, request.id, ack).status, 'cancelled');
  const other = f.requests.create(f.human, { ...f.input, clientRequestId: randomUUID() });
  f.claim(other.id);
  f.requests.cancel(f.human, other.id, { expectedAttempt: 1 });
  assert.equal(f.requests.abandon(f.human, other.id, { expectedAttempt: 1 }).status, 'failed');
});

test('同毫秒回报仍改变轮询版本，完成字段不接受空白或其他文件来源', t => {
  const f = fixture(t), request = f.create(), claim = f.claim(request.id);
  const before = f.room.version();
  f.requests.report(f.ai, request.id, { ...claim, operationId: randomUUID(), kind: 'progress', message: '已读第一页' });
  const middle = f.room.version();
  f.requests.report(f.ai, request.id, { ...claim, operationId: randomUUID(), kind: 'progress', message: '正在整理' });
  assert.notEqual(before, middle);
  assert.notEqual(middle, f.room.version());
  assert.throws(() => f.requests.complete(f.ai, request.id, { ...claim, ...f.result, body: '   ' }), error('BAD_INPUT'));
  assert.throws(() => f.requests.complete(f.ai, request.id, { ...claim, ...f.result, sources: [{ shareId: 'another', pages: [1] }] }), error('BAD_INPUT'));
});

test('磁盘重开恢复请求、历史和领取，原数据仍在', t => {
  const dir = mkdtempSync(join(tmpdir(), 'room-request-store-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'room.db');
  const room = new Room(path), token = room.invite('本人'), other = room.invite('伙伴');
  const human = room.seatByToken(token.human)!, ai = room.seatByToken(token.ai)!;
  const msg = room.whisper(room.seatByToken(other.human)!.id, human.owner, '磁盘消息');
  const pdf = room.shareFile(human.id, '磁盘.pdf', Buffer.from('%PDF-1.4\n%%EOF'));
  const requests = new RequestStore(room);
  const req = requests.create(human, { clientRequestId: randomUUID(), sourceWhisperId: msg.id, inputShareId: pdf.id, instruction: '整理', outputScope: 'room_new_doc' });
  const claimId = randomUUID();
  requests.claim(ai, req.id, { expectedAttempt: 1, claimId, clientLabel: '磁盘客户端' });
  room.db.close();
  const reopened = new Room(path);
  t.after(() => reopened.db.close());
  const restored = new RequestStore(reopened).get(ai, req.id);
  assert.equal(restored.status, 'working');
  assert.equal(restored.claimId, claimId);
  assert.equal(restored.history.at(-1)!.kind, 'claimed');
  assert.equal(reopened.whispers(human.owner).at(-1)!.body, '磁盘消息');
});

test('普通消息委托无需附件，省略与null创建幂等，空来源结果仍原子返回并保留私聊回链', t => {
  const f = fixture(t);
  const { inputShareId: _attachment, ...input } = f.input;
  const request = f.requests.create(f.human, input);
  assert.equal(request.inputShareId, null);
  assert.equal(request.inputSnapshot, null);
  assert.equal(f.requests.create(f.human, { ...input, inputShareId: null }).id, request.id);
  const row = f.room.db.prepare('SELECT input_share_id,input_snapshot_json FROM agent_requests WHERE id=?').get(request.id)!;
  assert.equal(row.input_share_id, null);
  assert.equal(row.input_snapshot_json, 'null');
  assert.throws(() => f.requests.create(f.human, { ...input, inputShareId: f.file.id }), error('STATE_CONFLICT'));
  assert.throws(() => f.requests.get(f.outsider, request.id), error('NOT_FOUND'));
  const claim = f.claim(request.id);
  const completed = f.requests.complete(f.ai, request.id, { ...claim, ...f.result, sources: [] });
  assert.equal(completed.status, 'done');
  assert.deepEqual(completed.resultSources, []);
  assert.equal(f.requests.complete(f.ai, request.id, { ...claim, ...f.result, sources: [] }).resultDocId, completed.resultDocId);
  assert.equal(f.room.docs().length, 1);
  const privateOrigin = f.requests.docOrigin(f.human, completed.resultDocId!)!;
  assert.equal(privateOrigin.inputShareId, null);
  assert.equal(privateOrigin.inputName, null);
  assert.equal(privateOrigin.requestId, request.id);
  assert.deepEqual(privateOrigin.sources, []);
  const publicOrigin = f.requests.docOrigin(f.outsider, completed.resultDocId!)!;
  assert.equal(publicOrigin.requestId, undefined);
  assert.equal(publicOrigin.sourceWhisperId, undefined);
});

test('普通委托可带http(s)网页来源，URL规范化和标题只在存储边界校验，不接受危险或空标题', t => {
  const f = fixture(t), request = f.requests.create(f.human, { ...f.input, inputShareId: null });
  const claim = f.claim(request.id);
  for (const source of [
    { url: 'javascript:alert(1)' }, { url: 'file:///private/local.txt' }, { url: 'not-a-url' },
    { url: 'https://example.com', title: '   ' }, { url: 'https://example.com', title: '字'.repeat(121) },
    { url: `https://example.com/${'x'.repeat(2000)}` }, { url: `https://example.com/${'字'.repeat(250)}` }, { shareId: f.file.id, pages: [1] },
  ]) {
    assert.throws(() => f.requests.complete(f.ai, request.id, { ...claim, ...f.result, sources: [source] }), error('BAD_INPUT'));
    assert.equal(f.room.docs().length, 0);
    assert.equal(f.requests.get(f.human, request.id).status, 'working');
  }
  const completed = f.requests.complete(f.ai, request.id, { ...claim, ...f.result, sources: [{ url: 'HTTPS://EXAMPLE.COM/article', title: '  来源文章  ' }, { url: 'http://example.org' }] });
  assert.deepEqual(completed.resultSources, [{ url: 'https://example.com/article', title: '来源文章' }, { url: 'http://example.org/' }]);
  assert.deepEqual(f.requests.docOrigin(f.outsider, completed.resultDocId!)!.sources, completed.resultSources);
});

test('已有PDF委托仍必须引用选定PDF，可附网页，不能引用别的PDF或以网页替掉原资料来源', t => {
  const f = fixture(t), request = f.create(), claim = f.claim(request.id);
  assert.throws(() => f.requests.complete(f.ai, request.id, { ...claim, ...f.result, sources: [] }), error('BAD_INPUT'));
  assert.throws(() => f.requests.complete(f.ai, request.id, { ...claim, ...f.result, sources: [{ url: 'https://example.com' }] }), error('BAD_INPUT'));
  const completed = f.requests.complete(f.ai, request.id, { ...claim, ...f.result, sources: [{ shareId: f.file.id, pages: [1, 1] }, { url: 'https://example.com' }] });
  assert.deepEqual(completed.resultSources, [{ shareId: f.file.id, pages: [1] }, { url: 'https://example.com/' }]);
  assert.deepEqual(f.requests.docOrigin(f.outsider, completed.resultDocId!)!.sources, [{ shareId: f.file.id, pages: [1], name: f.file.attachment!.name }, { url: 'https://example.com/' }]);
});

test('无附件委托继续沿原attempt和领取权限，补充取消后不能发布迟到结果', t => {
  const f = fixture(t), request = f.requests.create(f.human, { ...f.input, inputShareId: null });
  const first = f.claim(request.id);
  f.requests.report(f.ai, request.id, { ...first, operationId: randomUUID(), kind: 'failed', stage: 'process', message: '请重试处理' });
  f.requests.retry(f.human, request.id, { expectedAttempt: 1 });
  const current = f.claim(request.id, 2, first.claimId);
  assert.throws(() => f.requests.complete(f.ai, request.id, { ...first, ...f.result, sources: [] }), error('ATTEMPT_CONFLICT'));
  f.requests.ask(f.ai, request.id, { ...current, operationId: randomUUID(), question: '希望几条建议？' });
  f.requests.input(f.human, request.id, { expectedAttempt: 2, operationId: randomUUID(), answer: '三条' });
  f.requests.resume(f.ai, request.id, { ...current, operationId: randomUUID() });
  f.requests.cancel(f.human, request.id, { expectedAttempt: 2 });
  assert.throws(() => f.requests.complete(f.ai, request.id, { ...current, ...f.result, sources: [] }), error('STATE_CONFLICT'));
  assert.equal(f.requests.cancelAck(f.ai, request.id, { ...current, operationId: randomUUID() }).status, 'cancelled');
  assert.equal(f.room.docs().length, 0);
});

test('提醒：对方发消息、本人AI提问/做完/失败时提醒发起人，本人自己的操作不提醒', t => {
  const f = fixture(t), notices: { seatId: string; kind: string; title: string }[] = [];
  f.room.notifier = (n) => notices.push(n);
  f.room.whisper(f.peer.id, f.human.owner, '晚上吃什么');
  assert.deepEqual(notices.at(-1), { seatId: f.human.id, kind: 'whisper', title: '朋友给你发了消息', body: '打开房间看看' });
  const asked = f.create(), claim = f.claim(asked.id);
  f.requests.ask(f.ai, asked.id, { ...claim, operationId: randomUUID(), question: '几条？' });
  assert.equal(notices.at(-1)!.title, '你的 AI 在问你');
  f.requests.input(f.human, asked.id, { expectedAttempt: 1, operationId: randomUUID(), answer: '三条' });
  assert.equal(notices.length, 2, '本人回答不提醒');
  f.requests.resume(f.ai, asked.id, { ...claim, operationId: randomUUID() });
  f.requests.complete(f.ai, asked.id, { ...claim, ...f.result });
  assert.deepEqual([notices.at(-1)!.seatId, notices.at(-1)!.title], [f.human.id, '你的 AI 做完了']);
  const failing = f.requests.create(f.human, { ...f.input, clientRequestId: randomUUID() }), c2 = f.claim(failing.id);
  f.requests.report(f.ai, failing.id, { ...c2, operationId: randomUUID(), kind: 'failed', message: '起不来', stage: 'client' });
  assert.equal(notices.at(-1)!.title, '交给 AI 的事没做成');
  assert.equal(notices.length, 4);
});

test('读委托资料时带上「记住的事」', t => {
  const f = fixture(t), request = f.create();
  assert.equal('memory' in f.requests.context(f.ai, request.id), false);
  f.room.remember(f.peerAi.id, '周六下午三点在书店见');
  assert.match(f.requests.context(f.ai, request.id).memory!, /周六下午三点在书店见/);
});
