import type { DatabaseSync } from 'node:sqlite';
import { InputError } from './store.ts';

export const BALL_FLIGHT_MS = 2200;
export const BALL_CATCH_OPEN_MS = 1400;
export const BALL_CATCH_CLOSE_MS = 2850;
export interface BallState {
  phase: 'idle' | 'waiting' | 'holding' | 'flying' | 'won' | 'ended';
  players: string[]; holder: string | null; from: string | null; to: string | null;
  launchedAt: number; streak: number; revision: number;
  result: 'miss' | 'offline' | null;
}
const empty = (): BallState => ({ phase: 'idle', players: [], holder: null, from: null, to: null, launchedAt: 0, streak: 0, revision: 0, result: null });

/** One cooperative game in the room. The server owns turns and catch timing. */
export class BallGame {
  private current: BallState;
  private db: DatabaseSync;
  private now: () => number;
  constructor(db: DatabaseSync, now: () => number = Date.now) {
    this.db = db; this.now = now;
    db.exec('CREATE TABLE IF NOT EXISTS ball_game (id INTEGER PRIMARY KEY CHECK(id=1), state TEXT NOT NULL)');
    const row = db.prepare('SELECT state FROM ball_game WHERE id=1').get() as { state: string } | undefined;
    this.current = row ? JSON.parse(row.state) as BallState : empty();
    this.expire();
  }
  state(): BallState { return { ...this.current, players: [...this.current.players] }; }
  private save() {
    this.current.revision++;
    this.db.prepare('INSERT INTO ball_game(id,state) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state').run(JSON.stringify(this.current));
  }
  private participant(owner: string) { if (!this.current.players.includes(owner)) throw new InputError('你不在这一局里'); }
  start(owner: string, peer: string) {
    if (owner === peer) throw new InputError('需要另一位伙伴一起玩');
    if (this.current.phase !== 'idle') {
      this.participant(owner);
      if (!['won', 'ended'].includes(this.current.phase)) throw new InputError('这一局还没结束');
    }
    this.current = { ...empty(), revision: this.current.revision, phase: 'waiting', players: [owner, peer], holder: owner };
    this.save();
  }
  join(owner: string) {
    if (this.current.phase !== 'waiting' || owner !== this.current.players[1]) throw new InputError('等待受邀的伙伴加入');
    this.current.phase = 'holding'; this.save();
  }
  throw(owner: string) {
    this.participant(owner);
    if (this.current.phase !== 'holding' || this.current.holder !== owner) throw new InputError('现在还没轮到你抛球');
    this.current.phase = 'flying'; this.current.from = owner;
    this.current.to = this.current.players.find(p => p !== owner)!;
    this.current.launchedAt = this.now(); this.save();
  }
  catch(owner: string) {
    this.participant(owner);
    if (this.current.phase !== 'flying' || this.current.to !== owner) throw new InputError('这颗球不是抛给你的');
    if (this.now() < this.current.launchedAt + BALL_CATCH_OPEN_MS) throw new InputError('球还在路上，再等一下');
    if (this.expire()) throw new InputError('这次没接住，再来一局');
    this.current.streak++;
    this.current.phase = this.current.streak >= 5 ? 'won' : 'holding';
    this.current.holder = owner; this.save();
  }
  expire(): boolean {
    if (this.current.phase !== 'flying' || this.now() <= this.current.launchedAt + BALL_CATCH_CLOSE_MS) return false;
    this.current.phase = 'ended'; this.current.result = 'miss'; this.save(); return true;
  }
  disconnect(owner: string) {
    if (!this.current.players.includes(owner) || !['waiting', 'holding', 'flying'].includes(this.current.phase)) return;
    this.current.phase = 'ended'; this.current.result = 'offline'; this.save();
  }
  leave(owner: string) { this.participant(owner); this.current = { ...empty(), revision: this.current.revision }; this.save(); }
}
