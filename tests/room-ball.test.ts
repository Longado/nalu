import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { BallGame, BALL_FLIGHT_MS, BALL_CATCH_OPEN_MS, BALL_CATCH_CLOSE_MS } from '../room/ball-game.ts';

test('抛接球必须由两人加入，轮流抛接，接住五次完成一局', () => {
  const db = new DatabaseSync(':memory:'); let now = 10000;
  const game = new BallGame(db, () => now);
  game.start('Mia', '朋友');
  assert.throws(() => game.join('陌生人'));
  assert.throws(() => game.throw('Mia'));
  game.join('朋友');
  assert.throws(() => game.throw('朋友'));
  for (let i = 0; i < 5; i++) {
    const holder = game.state().holder!; const receiver = holder === 'Mia' ? '朋友' : 'Mia';
    game.throw(holder);
    assert.throws(() => game.catch(holder));
    assert.throws(() => game.catch(receiver), /还在路上/);
    now += BALL_FLIGHT_MS;
    game.catch(receiver);
    assert.equal(game.state().streak, i + 1);
    if (i < 4) assert.equal(game.state().holder, receiver);
  }
  assert.equal(game.state().phase, 'won');
  assert.throws(() => game.catch('朋友'));
  db.close();
});

test('接球时限、离线结束、无旁人改局与状态恢复', () => {
  const db = new DatabaseSync(':memory:'); let now = 10000;
  const game = new BallGame(db, () => now);
  game.start('A', 'B'); game.join('B'); game.throw('A');
  now += BALL_CATCH_OPEN_MS;
  game.catch('B'); assert.equal(game.state().streak, 1);
  game.throw('B'); now += BALL_CATCH_CLOSE_MS + 1;
  assert.equal(game.expire(), true); assert.equal(game.state().result, 'miss');
  assert.throws(() => game.start('C', 'D'));
  game.start('A', 'B'); game.join('B');
  game.disconnect('C'); assert.equal(game.state().phase, 'holding');
  game.disconnect('B'); assert.equal(game.state().result, 'offline');
  const restored = new BallGame(db, () => now);
  assert.equal(restored.state().result, 'offline');
  game.leave('A'); assert.equal(game.state().phase, 'idle');
  game.start('C', 'D'); assert.equal(game.state().phase, 'waiting');
  db.close();
});
