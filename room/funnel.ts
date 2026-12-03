import type { DatabaseSync } from 'node:sqlite';

/**
 * The growth funnel (docs/GROWTH-FUNNEL-2026-11-22.md), read from the room's own tables.
 * Nothing here leaves the server: `node room/server.ts funnel` prints it for whoever runs the room.
 */

type Row = Record<string, unknown>;
const DAY = 86_400_000;

export interface FunnelPerson {
  owner: string; joinedAt: string; aiAt: string | null; firstDoneAt: string | null;
  /** null: their first done request is less than 14 days old, so week 2 is not over yet. */
  week2: boolean | null; invitesUsed: number;
}
export interface FunnelWeek {
  week: string; joined: number; aiConnected: number; requests: number; done: number;
  /** North star: done by an agent with no human step after the request was made. */
  doneUntouched: number; reviewedByAi: number; invitesUsed: number;
}
export interface Funnel { people: FunnelPerson[]; weeks: FunnelWeek[] }

/** A request counts as touched when a person did anything to it after creating or accepting it (answered a question, retried, asked for a revision, cancelled). */
export function intervened(history: { kind: string; actorId: string }[], humans: Set<string>): boolean {
  return history.some(e => humans.has(e.actorId) && e.kind !== 'created' && e.kind !== 'accepted');
}

/** Monday of the week `iso` falls in, as YYYY-MM-DD in the room's time zone. */
export function weekOf(iso: string, tz: string): string {
  const day = new Date(iso).toLocaleDateString('sv-SE', { timeZone: tz });
  const d = new Date(`${day}T00:00:00Z`);
  return new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * DAY).toISOString().slice(0, 10);
}

export function funnel(db: DatabaseSync, opts: { now: Date; tz: string; weeks?: number; exclude?: string[] }): Funnel {
  const skip = new Set((opts.exclude ?? []).map(s => s.toLowerCase()));
  // first_seen is newer than some rooms; read them without migrating anything.
  const hasFirstSeen = (db.prepare('PRAGMA table_info(seats)').all() as Row[]).some(c => c.name === 'first_seen');
  const seats = (db.prepare(`SELECT id, owner, kind, created_at, ${hasFirstSeen ? 'first_seen' : 'NULL AS first_seen'}, last_seen FROM seats`).all() as Row[])
    .filter(s => !skip.has(String(s.owner).toLowerCase()));
  const humans = new Set(seats.filter(s => s.kind === 'human').map(s => String(s.id)));
  const ownerOf = new Map(seats.map(s => [String(s.id), String(s.owner)]));
  const min = (xs: (string | null)[]) => xs.filter((x): x is string => !!x).sort()[0] ?? null;

  const requests = (db.prepare('SELECT created_by, status, review_state, history_json, created_at, finished_at FROM agent_requests').all() as Row[])
    .filter(r => humans.has(String(r.created_by)))
    .map(r => ({
      owner: ownerOf.get(String(r.created_by))!, createdAt: String(r.created_at),
      doneAt: r.status === 'done' && r.finished_at ? String(r.finished_at) : null,
      reviewed: r.review_state === 'done',
      touched: intervened(JSON.parse(String(r.history_json ?? '[]')), humans),
    }));
  const invites = (db.prepare('SELECT created_by, used_at FROM invites WHERE used_at IS NOT NULL AND created_by IS NOT NULL').all() as Row[])
    .filter(i => humans.has(String(i.created_by)))
    .map(i => ({ owner: ownerOf.get(String(i.created_by))!, usedAt: String(i.used_at) }));
  // An AI seat's first call; rooms from before first_seen existed only know the last one.
  const aiSeen = seats.filter(s => s.kind === 'ai' && (s.first_seen || s.last_seen))
    .map(s => ({ owner: String(s.owner), at: String(s.first_seen ?? s.last_seen) }));

  const owners = [...new Set(seats.filter(s => s.kind === 'human').map(s => String(s.owner)))];
  const people = owners.map((owner): FunnelPerson => {
    const joinedAt = min(seats.filter(s => s.owner === owner && s.kind === 'human').map(s => String(s.created_at)))!;
    const done = requests.filter(r => r.owner === owner && r.doneAt).map(r => r.doneAt!).sort();
    const firstDoneAt = done[0] ?? null;
    let week2: boolean | null = null;
    if (firstDoneAt) {
      const start = Date.parse(firstDoneAt) + 7 * DAY, end = start + 7 * DAY;
      week2 = end > opts.now.getTime() ? null : done.some(at => Date.parse(at) >= start && Date.parse(at) < end);
    }
    return {
      owner, joinedAt, firstDoneAt, week2,
      aiAt: min(aiSeen.filter(a => a.owner === owner).map(a => a.at)),
      invitesUsed: invites.filter(i => i.owner === owner).length,
    };
  }).sort((a, b) => a.joinedAt.localeCompare(b.joinedAt));

  const count = opts.weeks ?? 8;
  const latest = weekOf(opts.now.toISOString(), opts.tz);
  const weeks: FunnelWeek[] = Array.from({ length: count }, (_, i) => {
    const week = new Date(Date.parse(`${latest}T00:00:00Z`) - (count - 1 - i) * 7 * DAY).toISOString().slice(0, 10);
    const inWeek = (at: string | null) => !!at && weekOf(at, opts.tz) === week;
    const done = requests.filter(r => inWeek(r.doneAt));
    return {
      week,
      joined: people.filter(p => inWeek(p.joinedAt)).length,
      aiConnected: people.filter(p => inWeek(p.aiAt)).length,
      requests: requests.filter(r => inWeek(r.createdAt)).length,
      done: done.length,
      doneUntouched: done.filter(r => !r.touched).length,
      reviewedByAi: done.filter(r => r.reviewed).length,
      invitesUsed: invites.filter(i => inWeek(i.usedAt)).length,
    };
  });
  return { people, weeks };
}

const pct = (n: number, d: number) => d ? `${Math.round(100 * n / d)}%` : '-';

export function funnelText(f: Funnel): string {
  const p = f.people;
  const ai = p.filter(x => x.aiAt), done = p.filter(x => x.firstDoneAt);
  const matured = done.filter(x => x.week2 !== null), kept = matured.filter(x => x.week2);
  const lines = [
    'Funnel (everyone who ever joined)',
    `  joined            ${p.length}`,
    `  AI connected      ${ai.length}  (${pct(ai.length, p.length)} of joined, bar 60%)`,
    `  first done        ${done.length}  (${pct(done.length, ai.length)} of AI connected, bar 50%)`,
    `  week 2 retained   ${kept.length} of ${matured.length} whose week 2 is over  (${pct(kept.length, matured.length)}, bar 40%)`,
    `  invited someone   ${p.filter(x => x.invitesUsed > 0).length}  (invites used: ${p.reduce((n, x) => n + x.invitesUsed, 0)})`,
    '',
    'Weekly (week starts Monday; north star = done with no human step)',
    '  week        joined  ai  requests  done  north-star  ai-reviewed  invites',
    ...f.weeks.map(w => `  ${w.week}  ${String(w.joined).padStart(6)}  ${String(w.aiConnected).padStart(2)}  ${String(w.requests).padStart(8)}  ${String(w.done).padStart(4)}  ${String(w.doneUntouched).padStart(10)}  ${String(w.reviewedByAi).padStart(11)}  ${String(w.invitesUsed).padStart(7)}`),
    '',
    'People',
    ...p.map(x => `  ${x.owner.padEnd(20)} joined ${x.joinedAt.slice(0, 10)}  ai ${x.aiAt?.slice(0, 10) ?? '-'.padEnd(10)}  first done ${x.firstDoneAt?.slice(0, 10) ?? '-'.padEnd(10)}  week 2 ${x.week2 === null ? '-' : x.week2 ? 'yes' : 'no'}`),
  ];
  return lines.join('\n');
}
