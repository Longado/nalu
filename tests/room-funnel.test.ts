import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Room } from '../room/store.ts';
import { RequestStore } from '../room/requests.ts';
import { funnel, funnelText, weekOf, intervened } from '../room/funnel.ts';

function fixture(t: TestContext) {
  let now = Date.parse('2026-11-02T01:00:00Z'); // a Monday
  const clock = () => new Date(now);
  const room = new Room(':memory:', clock);
  t.after(() => room.db.close());
  const requests = new RequestStore(room, clock);
  const sender = room.seatByToken(room.invite('test1').human)!; // a test account, left out of the funnel below
  const advanceDays = (d: number) => { now += d * 86_400_000; };
  const done = (owner: { human: string; ai: string }, ask = false) => {
    const human = room.seatByToken(owner.human)!, ai = room.seatByToken(owner.ai)!;
    const source = room.whisper(sender.id, human.owner, '有件事');
    const r = requests.create(human, { clientRequestId: randomUUID(), sourceWhisperId: source.id, instruction: '总结三句话', outputScope: 'room_new_doc' });
    const claim = requests.claim(ai, r.id, { expectedAttempt: 1, claimId: randomUUID(), clientLabel: 't' });
    const c = { attempt: claim.attempt, claimId: claim.claimId! };
    if (ask) {
      requests.ask(ai, r.id, { ...c, operationId: randomUUID(), question: '几句？' });
      requests.input(human, r.id, { expectedAttempt: 1, operationId: randomUUID(), answer: '三句' });
      requests.resume(ai, r.id, { ...c, operationId: randomUUID() });
    }
    return requests.complete(ai, r.id, { ...c, title: `结果 ${r.id.slice(0, 8)}`, body: '一。二。三。', summary: '好了', sources: [] }); // each result its own title: a repeated title means an update
  };
  return { room, clock, advanceDays, done };
}

test('weekOf puts a date in the Monday-started week of the room time zone', () => {
  assert.equal(weekOf('2026-11-08T15:00:00Z', 'UTC'), '2026-11-02'); // Sunday in UTC
  assert.equal(weekOf('2026-11-08T17:00:00Z', 'Asia/Shanghai'), '2026-11-09'); // already Monday there
});

test('only steps a person takes after creating the request count as intervening', () => {
  const humans = new Set(['h']);
  assert.equal(intervened([{ kind: 'created', actorId: 'h' }, { kind: 'completed', actorId: 'a' }], humans), false);
  assert.equal(intervened([{ kind: 'created', actorId: 'h' }, { kind: 'input_reply', actorId: 'h' }], humans), true);
});

test('first_seen keeps the first call while last_seen moves on', t => {
  const f = fixture(t), kai = f.room.invite('Kai'), ai = f.room.seatByToken(kai.ai)!;
  f.room.touch(ai.id);
  const first = (f.room.db.prepare('SELECT first_seen FROM seats WHERE id=?').get(ai.id) as { first_seen: string }).first_seen;
  f.advanceDays(1);
  f.room.touch(ai.id);
  const row = f.room.db.prepare('SELECT first_seen, last_seen FROM seats WHERE id=?').get(ai.id) as { first_seen: string; last_seen: string };
  assert.equal(row.first_seen, first);
  assert.notEqual(row.last_seen, first);
});

test('funnel follows each person from joining to week 2, and the north star skips touched requests', t => {
  const f = fixture(t);
  const kai = f.room.invite('Kai'), mia = f.room.invite('Mia'); f.room.invite('Lurker');
  f.room.touch(f.room.seatByToken(kai.ai)!.id);
  f.room.touch(f.room.seatByToken(mia.ai)!.id);
  f.done(kai);
  f.done(mia, true); // Mia answered the AI's question: done, but not hands-off
  f.advanceDays(8);
  f.done(kai); // inside Kai's week 2
  f.advanceDays(7);

  const result = funnel(f.room.db, { now: f.clock(), tz: 'UTC', weeks: 3, exclude: ['TEST1'] });
  const by = Object.fromEntries(result.people.map(p => [p.owner, p]));
  assert.deepEqual(Object.keys(by).sort(), ['Kai', 'Lurker', 'Mia']);
  assert.equal(by.Lurker.aiAt, null);
  assert.equal(by.Kai.week2, true);
  assert.equal(by.Mia.week2, false);
  assert.deepEqual(result.weeks.map(w => [w.week, w.joined, w.aiConnected, w.done, w.doneUntouched]), [
    ['2026-11-02', 3, 2, 2, 1],
    ['2026-11-09', 0, 0, 1, 1],
    ['2026-11-16', 0, 0, 0, 0],
  ]);
  const text = funnelText(result);
  assert.match(text, /AI connected {6}2 {2}\(67% of joined/);
  assert.match(text, /week 2 retained {3}1 of 2/);
});

test('week 2 is unknown until it is over', t => {
  const f = fixture(t), kai = f.room.invite('Kai');
  f.room.touch(f.room.seatByToken(kai.ai)!.id);
  f.done(kai);
  f.advanceDays(10);
  assert.equal(funnel(f.room.db, { now: f.clock(), tz: 'UTC', exclude: ['test1'] }).people[0].week2, null);
});
