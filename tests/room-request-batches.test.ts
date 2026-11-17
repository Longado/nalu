import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Room, type Seat } from '../room/store.ts';
import { RequestStore, RequestError, type BatchItem } from '../room/requests.ts';

function fixture(t: TestContext) {
  const now = () => new Date('2026-11-16T01:00:00Z');
  const room = new Room(':memory:', now);
  t.after(() => room.db.close());
  const members = ['本人', '伙伴', '第三人'].map(owner => {
    const keys = room.invite(owner);
    return { human: room.seatByToken(keys.human)!, ai: room.seatByToken(keys.ai)! };
  });
  const [a, b, c] = members;
  const message = room.whisper(a.human.id, b.human.owner, '原消息和会话保持不变');
  const requests = new RequestStore(room, now);
  const create = (actor: Seat = a.human, instruction = '整理一次普通任务') => requests.create(actor, {
    clientRequestId: randomUUID(), sourceWhisperId: message.id, instruction, outputScope: 'room_new_doc',
  });
  const item = (request: { id: string; attempt: number }): BatchItem => ({ requestId: request.id, attempt: request.attempt });
  const claim = (requestId: string) => {
    const claimed = requests.claim(a.ai, requestId, { expectedAttempt: 1, claimId: randomUUID(), clientLabel: '测试客户端' });
    return { attempt: 1, claimId: claimed.claimId! };
  };
  return { room, requests, a, b, c, message, create, item, claim };
}
const fails = (code: string) => (error: unknown) => error instanceof RequestError && error.code === code;

test('保存批次保留选择顺序和attempt快照，不领取或改变请求，默认标题可读', t => {
  const f = fixture(t), first = f.create(), second = f.create();
  const items = [f.item(second), f.item(first)];
  const before = f.room.db.prepare('SELECT rowid,* FROM agent_requests ORDER BY rowid').all();
  const batch = f.requests.saveBatch(f.a.human, { clientBatchId: randomUUID(), items });
  assert.equal(batch.createdBy, f.a.human.id);
  assert.deepEqual(batch.items, items);
  assert.deepEqual(batch.entries.map(entry => ({ requestId: entry.requestId, attempt: entry.attempt })), items);
  assert.ok(batch.entries.every(entry => entry.request?.status === 'pending'));
  assert.match(batch.title, /整理一次普通任务.*等2项/);
  assert.deepEqual(f.room.db.prepare('SELECT rowid,* FROM agent_requests ORDER BY rowid').all(), before);
  const summary = f.requests.listBatches(f.a.human).batches[0];
  assert.deepEqual(Object.keys(summary).sort(), ['id', 'title', 'createdAt', 'itemCount'].sort());
  assert.equal(summary.itemCount, 2);
  assert.equal(f.requests.listBatches(f.a.human).nextCursor, null);
});

test('批次幂等先于后来状态校验，明确改变标题、顺序或attempt则冲突', t => {
  const f = fixture(t), first = f.create(), second = f.create();
  const input = { clientBatchId: randomUUID(), title: '  我的\n批次  ', items: [f.item(first), f.item(second)] };
  const batch = f.requests.saveBatch(f.a.human, input);
  assert.equal(batch.title, '我的 批次');
  const claim = f.claim(first.id);
  f.requests.complete(f.a.ai, first.id, { ...claim, title: '结果', body: '已完成正文', summary: '完成', sources: [] });
  const next = f.claim(second.id);
  f.requests.report(f.a.ai, second.id, { ...next, operationId: randomUUID(), kind: 'failed', stage: 'process', message: '重试一次' });
  f.requests.retry(f.a.human, second.id, { expectedAttempt: 1 });
  const same = f.requests.saveBatch(f.a.human, { ...input, title: '我的 批次' });
  assert.equal(same.id, batch.id);
  assert.equal(same.entries[0].request!.status, 'done');
  assert.equal(same.entries[1].attempt, 1);
  assert.equal(same.entries[1].request!.attempt, 2);
  assert.deepEqual(same.items, input.items);
  assert.throws(() => f.requests.saveBatch(f.a.human, { ...input, title: '另一批次' }), fails('STATE_CONFLICT'));
  assert.throws(() => f.requests.saveBatch(f.a.human, { ...input, items: [...input.items].reverse() }), fails('STATE_CONFLICT'));
  assert.throws(() => f.requests.saveBatch(f.a.human, { ...input, items: [f.item(first), { requestId: second.id, attempt: 2 }] }), fails('STATE_CONFLICT'));
  assert.equal(f.requests.listBatches(f.a.human).batches.length, 1);
});

test('只有human本人能保存自己的pending同attempt条目，重复项或任一项失败不留部分批次', t => {
  const f = fixture(t), first = f.create(), peer = f.create(f.b.human), working = f.create();
  f.claim(working.id);
  const save = (items: BatchItem[]) => f.requests.saveBatch(f.a.human, { clientBatchId: randomUUID(), items });
  assert.throws(() => f.requests.saveBatch(f.a.ai, { clientBatchId: randomUUID(), items: [f.item(first)] }), fails('FORBIDDEN'));
  assert.throws(() => save([f.item(first), f.item(first)]), fails('BAD_INPUT'));
  assert.throws(() => save([f.item(first), f.item(peer)]), fails('NOT_FOUND'));
  assert.throws(() => save([f.item(first), { requestId: randomUUID(), attempt: 1 }]), fails('NOT_FOUND'));
  assert.throws(() => save([f.item(first), { requestId: first.id, attempt: 2 }]), fails('BAD_INPUT'));
  assert.throws(() => save([{ requestId: first.id, attempt: 2 }]), fails('ATTEMPT_CONFLICT'));
  assert.throws(() => save([f.item(first), f.item(working)]), fails('STATE_CONFLICT'));
  assert.equal(f.room.db.prepare('SELECT COUNT(*) AS n FROM agent_request_batches').get()!.n, 0);
  f.room.db.exec("CREATE TRIGGER fail_batch_save AFTER INSERT ON agent_request_batches BEGIN SELECT RAISE(ABORT,'test batch save failure'); END");
  assert.throws(() => save([f.item(first)]), /test batch save failure/);
  assert.equal(f.room.db.prepare('SELECT COUNT(*) AS n FROM agent_request_batches').get()!.n, 0);
  assert.equal(f.requests.get(f.a.human, first.id).status, 'pending');
});

test('保存默认标题的同一批次在条目完成后仍可重发恢复', t => {
  const f = fixture(t), request = f.create(f.a.human, '😀'.repeat(80));
  const input = { clientBatchId: randomUUID(), items: [f.item(request)] };
  const batch = f.requests.saveBatch(f.a.human, input);
  assert.ok(batch.title.length <= 120);
  assert.equal(batch.title.includes('\uFFFD'), false);
  const claim = f.claim(request.id);
  f.requests.complete(f.a.ai, request.id, { ...claim, title: '完成', body: '正文', summary: '完成', sources: [] });
  assert.equal(f.requests.saveBatch(f.a.human, input).id, batch.id);
});

test('批次仅本人及所属AI可读，human不见claim，读取只反映当前状态不自动执行', t => {
  const f = fixture(t), request = f.create();
  const batch = f.requests.saveBatch(f.a.human, { clientBatchId: randomUUID(), items: [f.item(request)] });
  const claim = f.claim(request.id);
  const before = f.room.db.prepare('SELECT * FROM agent_requests WHERE id=?').get(request.id);
  const human = f.requests.getBatch(f.a.human, batch.id);
  assert.equal(human.entries[0].request!.status, 'working');
  assert.equal('claimId' in human.entries[0].request!, false);
  assert.equal(JSON.stringify(human).includes(claim.claimId), false);
  assert.equal(f.requests.getBatch(f.a.ai, batch.id).entries[0].request!.claimId, claim.claimId);
  for (const actor of [f.b.human, f.b.ai, f.c.human, f.c.ai]) {
    assert.throws(() => f.requests.getBatch(actor, batch.id), fails('NOT_FOUND'));
    assert.deepEqual(f.requests.listBatches(actor), { batches: [], nextCursor: null });
    assert.throws(() => f.requests.listBatches(actor, { cursor: batch.id }), fails('NOT_FOUND'));
  }
  assert.deepEqual(f.room.db.prepare('SELECT * FROM agent_requests WHERE id=?').get(request.id), before);
});

test('缺失或当前不可读条目以null保留原位置及attempt，不把剩余条目重排', t => {
  const f = fixture(t), first = f.create(), second = f.create(), third = f.create();
  const items = [f.item(first), f.item(second), f.item(third)];
  const batch = f.requests.saveBatch(f.a.human, { clientBatchId: randomUUID(), items });
  f.room.db.prepare('DELETE FROM agent_requests WHERE id=?').run(second.id);
  f.room.db.prepare('UPDATE agent_requests SET target_ai_seat_id=? WHERE id=?').run(f.b.ai.id, third.id);
  const restored = f.requests.getBatch(f.a.ai, batch.id);
  assert.deepEqual(restored.items, items);
  assert.equal(restored.entries.length, 3);
  assert.equal(restored.entries[0].request!.id, first.id);
  assert.equal(restored.entries[1].request, null);
  assert.equal(restored.entries[2].request, null);
  assert.deepEqual(restored.entries.map(entry => ({ requestId: entry.requestId, attempt: entry.attempt })), items);
  assert.equal(f.requests.getBatch(f.a.human, batch.id).entries[1].request, null);
});

test('批次以创建rowid分页，默认20最多100，仅返回本人或所属AI批次且游标鉴权', t => {
  const f = fixture(t), request = f.create(), items = [f.item(request)];
  const created = Array.from({ length: 121 }, () => f.requests.saveBatch(f.a.human, { clientBatchId: randomUUID(), items }));
  const peerRequest = f.create(f.b.human);
  const peerBatch = f.requests.saveBatch(f.b.human, { clientBatchId: randomUUID(), items: [f.item(peerRequest)] });
  assert.equal(f.requests.listBatches(f.a.human).batches.length, 20);
  assert.equal(f.requests.listBatches(f.a.ai, { limit: 200 }).batches.length, 100);
  const ids: string[] = [];
  let cursor: string | undefined;
  do {
    const page = f.requests.listBatches(f.a.ai, { cursor, limit: 25 });
    ids.push(...page.batches.map(batch => batch.id));
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
  assert.deepEqual(ids, created.map(batch => batch.id).reverse());
  assert.equal(new Set(ids).size, 121);
  assert.throws(() => f.requests.listBatches(f.a.human, { cursor: peerBatch.id }), fails('NOT_FOUND'));
  assert.throws(() => f.requests.listBatches(f.a.human, { cursor: randomUUID() }), fails('NOT_FOUND'));
  const first = f.requests.listBatches(f.a.human, { limit: 2 });
  const newBatch = f.requests.saveBatch(f.a.human, { clientBatchId: randomUUID(), items });
  assert.equal(f.requests.listBatches(f.a.human, { cursor: first.nextCursor!, limit: 1 }).batches[0].id, created[118].id);
  assert.equal(f.requests.listBatches(f.a.human, { limit: 1 }).batches[0].id, newBatch.id);
});

test('1000项可完整保存为一个有序批次', t => {
  const f = fixture(t), items = Array.from({ length: 1000 }, () => f.item(f.create()));
  const saved = f.requests.saveBatch(f.a.human, { clientBatchId: randomUUID(), items });
  assert.deepEqual(saved.items, items);
  assert.equal(saved.entries.length, 1000);
  assert.ok(saved.entries.every(entry => entry.request!.status === 'pending'));
  assert.equal(f.requests.listBatches(f.a.human).batches[0].itemCount, 1000);
});

test('旧库仅加批次表，保存和重开不改变旧请求、身份、昵称、凭据及会话', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'room-request-batches-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'room.db');
  const original = new Room(path);
  original.db.exec('DROP TABLE IF EXISTS agent_request_batches');
  const registration = await original.register(original.createLink(), '本人', 'batch-fixture-password-123');
  const human = original.webSeat(registration.session)!, ai = original.seatByToken(registration.ai)!;
  const peer = original.invite('伙伴');
  original.setDisplayName(human.id, '昵称不改');
  const message = original.whisper(human.id, original.seatByToken(peer.human)!.owner, '旧聊天保持');
  const request = new RequestStore(original).create(human, { clientRequestId: randomUUID(), sourceWhisperId: message.id, instruction: '未领取的旧请求', outputScope: 'room_new_doc' });
  const snapshots = ['seats', 'accounts', 'web_sessions', 'agent_requests', 'whispers'].map(table => ({ table, rows: original.db.prepare(`SELECT rowid,* FROM ${table} ORDER BY rowid`).all() }));
  const requestSchema = original.db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='agent_requests'").get()!.sql;
  original.db.close();

  const upgraded = new Room(path);
  for (const snapshot of snapshots) assert.deepEqual(upgraded.db.prepare(`SELECT rowid,* FROM ${snapshot.table} ORDER BY rowid`).all(), snapshot.rows);
  const saved = new RequestStore(upgraded).saveBatch(human, { clientBatchId: randomUUID(), items: [{ requestId: request.id, attempt: 1 }] });
  for (const snapshot of snapshots) assert.deepEqual(upgraded.db.prepare(`SELECT rowid,* FROM ${snapshot.table} ORDER BY rowid`).all(), snapshot.rows);
  assert.equal(upgraded.db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='agent_requests'").get()!.sql, requestSchema);
  upgraded.db.close();

  const reopened = new Room(path);
  t.after(() => reopened.db.close());
  const batch = new RequestStore(reopened).getBatch(reopened.seatByToken(registration.ai)!, saved.id);
  assert.deepEqual(batch.items, [{ requestId: request.id, attempt: 1 }]);
  assert.equal(batch.entries[0].request!.status, 'pending');
  assert.equal(reopened.webSeat(registration.session)!.displayName, '昵称不改');
  assert.equal(reopened.seatByToken(registration.ai)!.id, ai.id);
  for (const snapshot of snapshots) assert.deepEqual(reopened.db.prepare(`SELECT rowid,* FROM ${snapshot.table} ORDER BY rowid`).all(), snapshot.rows);
  assert.deepEqual(reopened.db.prepare('PRAGMA foreign_key_check').all(), []);
});
