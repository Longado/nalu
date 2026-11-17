import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Room, type Seat } from '../room/store.ts';
import { RequestStore, RequestError, type RequestPageFilter } from '../room/requests.ts';

function fixture(t: TestContext) {
  let time = Date.parse('2026-11-15T01:00:00Z');
  const now = () => new Date(time);
  const room = new Room(':memory:', now);
  t.after(() => room.db.close());
  const people = ['本人', '伙伴', '第三人'].map(name => {
    const tokens = room.invite(name);
    return { human: room.seatByToken(tokens.human)!, ai: room.seatByToken(tokens.ai)! };
  });
  const [a, b, c] = people;
  const ab = room.whisper(a.human.id, b.human.owner, '同一会话的委托');
  const ac = room.whisper(a.human.id, c.human.owner, '另一个会话的委托');
  const bc = room.whisper(b.human.id, c.human.owner, '本人不能读取的私聊');
  const requests = new RequestStore(room, now);
  const create = (actor: Seat = a.human, messageId = ab.id) => requests.create(actor, {
    clientRequestId: randomUUID(), sourceWhisperId: messageId, instruction: '处理普通任务', outputScope: 'room_new_doc',
  });
  const claim = (actor: Seat, id: string) => requests.claim(actor, id, { expectedAttempt: 1, claimId: randomUUID(), clientLabel: '分页测试' });
  const all = (actor: Seat, filter: RequestPageFilter = {}) => {
    const result = [];
    let cursor: string | undefined;
    do {
      const page = requests.page(actor, { ...filter, cursor });
      result.push(...page.requests);
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    return result;
  };
  return { room, requests, a, b, c, ab, ac, bc, create, claim, all, advance: () => { time += 60_000; } };
}

test('相同时间创建超过100项可翻到末页，无遗漏无重复，分页不领取且human不获得claim', t => {
  const f = fixture(t);
  const created = Array.from({ length: 157 }, () => f.create());
  const claim = f.claim(f.a.ai, created[0].id);
  const before = f.room.db.prepare('SELECT id,status,attempt,claim_id,revision,history_json FROM agent_requests ORDER BY rowid').all();
  const first = f.requests.page(f.a.human);
  assert.equal(first.requests.length, 50);
  assert.equal(first.nextCursor, created[107].id);
  assert.equal(f.requests.page(f.a.human, { limit: 100 }).requests.length, 100);
  assert.equal(f.requests.page(f.a.human, { limit: 150 }).requests.length, 100, '存储仍不超过最大100项');
  const result = f.all(f.a.human);
  assert.deepEqual(result.map(request => request.id), created.map(request => request.id).reverse());
  assert.equal(new Set(result.map(request => request.id)).size, 157);
  assert.ok(result.every(request => !('claimId' in request)));
  assert.equal(JSON.stringify(result).includes(claim.claimId!), false);
  const agentResult = f.all(f.a.ai, { limit: 100 });
  assert.equal(agentResult.length, 157);
  assert.equal(agentResult.at(-1)!.claimId, claim.claimId);
  assert.deepEqual(f.room.db.prepare('SELECT id,status,attempt,claim_id,revision,history_json FROM agent_requests ORDER BY rowid').all(), before);
  assert.equal(f.requests.list(f.a.human).length, 50, '旧list保留最近50展示');
  const final = f.requests.page(f.a.human, { cursor: created[7].id, limit: 100 });
  assert.equal(final.requests.length, 7);
  assert.equal(final.nextCursor, null);
});

test('页间新增和更新不移动rowid边界，游标请求状态改变后仍能继续', t => {
  const f = fixture(t), created = Array.from({ length: 6 }, () => f.create());
  const first = f.requests.page(f.a.human, { limit: 2, status: 'pending' });
  assert.deepEqual(first.requests.map(request => request.id), [created[5].id, created[4].id]);
  f.advance();
  f.claim(f.a.ai, created[4].id);
  const older = f.claim(f.a.ai, created[2].id);
  f.requests.report(f.a.ai, created[2].id, { attempt: 1, claimId: older.claimId!, operationId: randomUUID(), kind: 'progress', message: '旧项更新到最新时间' });
  const inserted = f.create();
  const second = f.requests.page(f.a.human, { cursor: first.nextCursor!, limit: 2 });
  assert.deepEqual(second.requests.map(request => request.id), [created[3].id, created[2].id]);
  const third = f.requests.page(f.a.human, { cursor: second.nextCursor!, limit: 2 });
  assert.deepEqual(third.requests.map(request => request.id), [created[1].id, created[0].id]);
  assert.equal(third.nextCursor, null);
  assert.equal(new Set([...first.requests, ...second.requests, ...third.requests].map(request => request.id)).size, 6);
  const remainingPending = f.requests.page(f.a.human, { cursor: first.nextCursor!, status: 'pending', limit: 100 });
  assert.deepEqual(remainingPending.requests.map(request => request.id), [created[3].id, created[1].id, created[0].id]);
  assert.equal(f.requests.page(f.a.human, { limit: 1 }).requests[0].id, inserted.id, '新建项在重新从首页拉取时出现');
});

test('actor、会话、状态与mine在截页前过滤，AI只列指定给自己的请求', t => {
  const f = fixture(t);
  const ownAB = Array.from({ length: 3 }, () => f.create());
  const peerAB = Array.from({ length: 2 }, () => f.create(f.b.human));
  const ownAC = Array.from({ length: 4 }, () => f.create(f.a.human, f.ac.id));
  Array.from({ length: 120 }, () => f.create(f.c.human, f.bc.id));
  assert.deepEqual(f.all(f.a.human, { peer: f.b.human.owner, mine: true, limit: 2 }).map(request => request.id), ownAB.map(request => request.id).reverse());
  assert.deepEqual(f.all(f.a.human, { peer: f.b.human.owner, limit: 2 }).map(request => request.id), [...ownAB, ...peerAB].map(request => request.id).reverse());
  assert.deepEqual(f.all(f.a.human, { mine: true, limit: 2 }).map(request => request.id), [...ownAB, ...ownAC].map(request => request.id).reverse());
  assert.deepEqual(f.all(f.a.ai, { mine: false, limit: 2 }).map(request => request.id), [...ownAB, ...ownAC].map(request => request.id).reverse());
  assert.deepEqual(f.all(f.b.ai, { mine: true, limit: 1 }).map(request => request.id), peerAB.map(request => request.id).reverse());
  assert.deepEqual(f.requests.page(f.a.ai, { peer: '不存在的人' }), { requests: [], nextCursor: null });
  f.claim(f.a.ai, ownAB[0].id);
  assert.deepEqual(f.all(f.a.human, { peer: f.b.human.owner, mine: true, status: 'pending', limit: 1 }).map(request => request.id), ownAB.slice(1).map(request => request.id).reverse());
});

test('坏或不可读游标拒绝，不泄漏其他会话；同一actor可读的旧状态游标仍可使用', t => {
  const f = fixture(t), own = f.create();
  const hidden = f.create(f.c.human, f.bc.id);
  const notFound = (error: unknown) => error instanceof RequestError && error.code === 'NOT_FOUND';
  assert.throws(() => f.requests.page(f.a.human, { cursor: hidden.id }), notFound);
  assert.throws(() => f.requests.page(f.a.ai, { cursor: hidden.id }), notFound);
  assert.throws(() => f.requests.page(f.b.ai, { cursor: own.id }), notFound);
  assert.throws(() => f.requests.page(f.a.human, { cursor: randomUUID() }), notFound);
  assert.throws(() => f.requests.page(f.a.human, { cursor: 'not-a-request' }), notFound);
  assert.throws(() => f.requests.page(f.a.human, { cursor: '' }), notFound);
  f.requests.withdraw(f.a.human, own.id, { expectedAttempt: 1 });
  assert.deepEqual(f.requests.page(f.a.human, { cursor: own.id, status: 'pending' }), { requests: [], nextCursor: null });
});
