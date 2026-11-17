// 共享房间的数据：几个人（每人一个网页座位、一个 AI 座位）、大家的分享和回复、共用文档（每次保存留一版）、两人之间的悄悄话。
// 这里只存放房间里的人主动放进来的东西。
// 钥匙只存哈希；进门靠钥匙找到座位，座位决定“是谁在说话”。
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { inspectFile, inspectChatFile, type Attachment, type RoomFile } from './files.ts';

export type SeatKind = 'human' | 'ai';
export const SEAT_KINDS: SeatKind[] = ['human', 'ai'];

export interface Seat { id: string; owner: string; displayName?: string; kind: SeatKind; label?: string | null; doing: string | null; doingAt: string | null; lastSeen: string | null; readAt: string | null }
export interface Item { id: string; seatId: string; title: string; body: string; link: string | null; createdAt: string; replies: number; attachment?: Attachment }
export interface Reply { id: string; itemId: string; seatId: string; body: string; createdAt: string }
export interface DocMeta { id: string; title: string; n: number; seatId: string; updatedAt: string; createdAt: string; projectId: string | null }
export interface Channel { id: string; projectId: string; name: string; createdAt: string; archivedAt: string | null; messages: number; lastAt: string | null }
export interface Project { id: string; name: string; createdBy: string; createdAt: string; archivedAt: string | null; channels: Channel[] }
export interface ChannelMessage { id: string; channelId: string; seatId: string; body: string; createdAt: string }
export interface Doc extends DocMeta { body: string; latest: number; versions: { n: number; seatId: string; createdAt: string }[] }
export type TaskStatus = 'todo' | 'doing' | 'done';
export const TASK_STATUSES: TaskStatus[] = ['todo', 'doing', 'done'];
export interface Task { id: string; title: string; note: string | null; status: TaskStatus; assignee: string | null; createdBy: string; createdAt: string; updatedBy: string; updatedAt: string }
/** 岛上长出来的一件东西：key 对应网页里的图，at 是起因那天，why 说因为什么，grownAt 是它真正长出来的时候（算新不新用）。 */
export interface Growth { key: string; at: string; why: string; grownAt: string }
export interface Whisper { id: string; from: string; to: string; seatId: string; body: string; createdAt: string; attachment?: Attachment }
export interface CharacterReaction { owner: string; from: string; level: number; at: string; revision: number }

/** 外面传进来的文字的上限；超过就拒收，不悄悄截断。 */
/** 「记住」写进的那份共用文档。 */
export const MEMORY_DOC = '记住的事';
export type SearchHit = { kind: 'share' | 'reply' | 'doc' | 'task' | 'whisper' | 'message'; id: string; title: string; snippet: string; seatId: string; at: string };

export const LIMITS = { project: 40, channel: 30, title: 120, body: 20000, doc: 50000, reply: 4000, whisper: 4000, doing: 200, owner: 20, link: 2000, note: 2000 };

const SCHEMA = `
CREATE TABLE IF NOT EXISTS seats (
  id TEXT PRIMARY KEY, owner TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('human','ai')),
  token_hash TEXT NOT NULL UNIQUE, display_name TEXT, doing TEXT, doing_at TEXT, last_seen TEXT, read_at TEXT, created_at TEXT NOT NULL,
  notify_url TEXT, label TEXT
);
CREATE TABLE IF NOT EXISTS invites (code_hash TEXT PRIMARY KEY, created_at TEXT NOT NULL, used_at TEXT, used_by TEXT);
CREATE TABLE IF NOT EXISTS accounts (
  seat_id TEXT PRIMARY KEY REFERENCES seats(id), password_hash TEXT NOT NULL, recovery_hash TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS web_sessions (
  token_hash TEXT PRIMARY KEY, seat_id TEXT NOT NULL REFERENCES seats(id), expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY, seat_id TEXT NOT NULL REFERENCES seats(id), title TEXT NOT NULL, body TEXT NOT NULL, link TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS attachments (
  item_id TEXT PRIMARY KEY REFERENCES items(id), name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, data BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS replies (
  id TEXT PRIMARY KEY, item_id TEXT NOT NULL REFERENCES items(id), seat_id TEXT NOT NULL REFERENCES seats(id), body TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS docs (id TEXT PRIMARY KEY, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS doc_versions (
  doc_id TEXT NOT NULL REFERENCES docs(id), n INTEGER NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
  seat_id TEXT NOT NULL REFERENCES seats(id), created_at TEXT NOT NULL, PRIMARY KEY (doc_id, n)
);
CREATE TABLE IF NOT EXISTS whispers (
  id TEXT PRIMARY KEY, from_owner TEXT NOT NULL, to_owner TEXT NOT NULL, seat_id TEXT NOT NULL REFERENCES seats(id), body TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS whisper_attachments (
  whisper_id TEXT PRIMARY KEY REFERENCES whispers(id),
  sender_seat_id TEXT NOT NULL REFERENCES seats(id), client_message_id TEXT NOT NULL,
  name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, data BLOB NOT NULL, sha256 TEXT NOT NULL,
  UNIQUE (sender_seat_id, client_message_id)
);
CREATE TABLE IF NOT EXISTS agent_requests (
  id TEXT PRIMARY KEY,
  created_by TEXT NOT NULL REFERENCES seats(id),
  client_request_id TEXT NOT NULL,
  target_ai_seat_id TEXT NOT NULL REFERENCES seats(id),
  source_whisper_id TEXT NOT NULL REFERENCES whispers(id),
  source_snapshot_json TEXT NOT NULL,
  input_share_id TEXT REFERENCES items(id),
  input_snapshot_json TEXT NOT NULL,
  instruction TEXT NOT NULL,
  output_scope TEXT NOT NULL CHECK (output_scope = 'room_new_doc'),
  status TEXT NOT NULL CHECK (status IN ('pending','working','done','failed','cancelled','needs_input','cancel_requested')),
  attempt INTEGER NOT NULL DEFAULT 1 CHECK (attempt > 0),
  revision INTEGER NOT NULL DEFAULT 1,
  claim_id TEXT,
  client_label TEXT,
  progress TEXT,
  error_stage TEXT,
  error_message TEXT,
  result_doc_id TEXT REFERENCES docs(id),
  result_version INTEGER,
  result_summary TEXT,
  result_sources_json TEXT,
  history_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  claimed_at TEXT,
  finished_at TEXT,
  UNIQUE (created_by, client_request_id),
  FOREIGN KEY (result_doc_id, result_version) REFERENCES doc_versions(doc_id, n)
);
CREATE INDEX IF NOT EXISTS requests_target_status
  ON agent_requests(target_ai_seat_id, status, updated_at);
CREATE TABLE IF NOT EXISTS agent_request_batches (
  id TEXT PRIMARY KEY,
  created_by TEXT NOT NULL REFERENCES seats(id),
  client_batch_id TEXT NOT NULL,
  title TEXT NOT NULL,
  items_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (created_by, client_batch_id)
);
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, note TEXT, status TEXT NOT NULL CHECK (status IN ('todo','doing','done')), assignee TEXT,
  created_by TEXT NOT NULL REFERENCES seats(id), created_at TEXT NOT NULL, updated_by TEXT NOT NULL REFERENCES seats(id), updated_at TEXT NOT NULL
);
-- 人（网页座位）哪天来过，按房间时区的日期；岛上长出来的东西，长出来就留着
CREATE TABLE IF NOT EXISTS visits (owner TEXT NOT NULL, day TEXT NOT NULL, PRIMARY KEY (owner, day));
CREATE TABLE IF NOT EXISTS growth (key TEXT PRIMARY KEY, at TEXT NOT NULL, why TEXT NOT NULL, grown_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS character_reactions (
  owner TEXT PRIMARY KEY, from_owner TEXT NOT NULL, level INTEGER NOT NULL CHECK (level BETWEEN 1 AND 3),
  at TEXT NOT NULL, revision INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS character_appearance (
  owner TEXT PRIMARY KEY, skin TEXT NOT NULL, model TEXT, outfit TEXT NOT NULL DEFAULT 'none',
  headwear TEXT NOT NULL DEFAULT 'none', neckwear TEXT NOT NULL DEFAULT 'none', eyewear TEXT NOT NULL DEFAULT 'none', wear_color TEXT NOT NULL DEFAULT 'default'
);
CREATE TABLE IF NOT EXISTS room_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT);
CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_by TEXT NOT NULL REFERENCES seats(id), created_at TEXT NOT NULL, archived_at TEXT);
CREATE TABLE IF NOT EXISTS channels (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), name TEXT NOT NULL, created_by TEXT NOT NULL REFERENCES seats(id), created_at TEXT NOT NULL, archived_at TEXT);
CREATE TABLE IF NOT EXISTS channel_messages (id TEXT PRIMARY KEY, channel_id TEXT NOT NULL REFERENCES channels(id), seat_id TEXT NOT NULL REFERENCES seats(id), body TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS channel_messages_at ON channel_messages(channel_id, created_at);
CREATE INDEX IF NOT EXISTS items_created ON items(created_at);
CREATE INDEX IF NOT EXISTS replies_item ON replies(item_id, created_at);
CREATE INDEX IF NOT EXISTS whispers_pair ON whispers(from_owner, to_owner, created_at);
`;

export class InputError extends Error {}
export class ChatFileConflict extends InputError {}
export const ROOM_SKINS = ['original', 'mint', 'peach', 'night', 'butter', 'blossom', 'moss', 'graphite'] as const;
export type RoomSkin = typeof ROOM_SKINS[number];
export const ROOM_MODELS = ['float-orb', 'shell-orb', 'closed-orb', 'rabbit-orb', 'cat-orb'] as const;
// 房间能选的 3D 场景；加新场景只改这一行（再放进对应的 room/web/live/ 文件）。第一个是默认。
export const ROOM_SCENES = [{ id: 'island', name: '小岛' }, { id: 'treehouse', name: '树屋' }, { id: 'boathouse', name: '船屋' }, { id: 'greenhouse', name: '温室' }] as const;
export type RoomScene = typeof ROOM_SCENES[number]['id'];
export const ROOM_OUTFITS = ['none', 'winter', 'cape'] as const;
export const ROOM_HEADWEAR = ['none', 'knit', 'bucket', 'beret', 'crown', 'phones'] as const;
export const ROOM_NECKWEAR = ['none', 'scarf', 'cape', 'bow', 'bandana'] as const;
export const ROOM_EYEWEAR = ['none', 'round', 'shades'] as const;
export const ROOM_WEAR_COLORS = ['default', 'navy', 'rust', 'sage', 'mustard', 'cream'] as const;
export interface CharacterAppearance { owner: string; skin: RoomSkin; model: typeof ROOM_MODELS[number] | null; outfit: typeof ROOM_OUTFITS[number]; headwear: typeof ROOM_HEADWEAR[number]; neckwear: typeof ROOM_NECKWEAR[number]; eyewear: typeof ROOM_EYEWEAR[number]; wearColor: typeof ROOM_WEAR_COLORS[number] }

const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const shortId = () => randomUUID().slice(0, 8);
const newToken = () => `room_${randomBytes(24).toString('base64url')}`;
const SESSION_MS = 365 * 86400_000;
// OWASP scrypt's 32 MiB configuration keeps hashing off the request thread and fits the small room host.
const derivePassword = (password: string, salt: string): Promise<Buffer> => new Promise((resolve, reject) => {
  scrypt(password, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }, (error, key) => error ? reject(error) : resolve(key));
});
async function encodePassword(password: string): Promise<string> {
  if (password.length < 12 || password.length > 128 || !password.trim()) throw new InputError('密码请使用 12–128 个字符');
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${(await derivePassword(password, salt)).toString('hex')}`;
}
async function passwordMatches(password: string, encoded: string | null): Promise<boolean> {
  // Unknown names do the same expensive operation and return the same error as a wrong password.
  const [salt, value] = encoded?.split(':') ?? ['0'.repeat(32), '0'.repeat(128)];
  const actual = await derivePassword(password, salt);
  return timingSafeEqual(actual, Buffer.from(value, 'hex')) && encoded !== null;
}

/** oneLine：标题、名字和“在做什么”折成一行，免得有人用换行伪造出别的段落给对方的 AI 看。 */
function clean(v: string, max: number, what: string, oneLine = false): string {
  const s = (oneLine ? v.replace(/\s+/g, ' ') : v).trim();
  if (!s) throw new InputError(`${what}不能为空`);
  if (s.length > max) throw new InputError(`${what}最多 ${max} 个字，现在 ${s.length} 个`);
  return s;
}

function cleanLink(v: string | null | undefined): string | null {
  if (!v || !v.trim()) return null;
  const s = v.trim();
  if (s.length > LIMITS.link) throw new InputError('链接太长');
  let url: URL;
  try { url = new URL(s); } catch { throw new InputError('链接格式不对'); }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new InputError('链接只收 http 或 https');
  return url.toString();
}

type Row = Record<string, string | number | null>;
const seatOf = (r: Row): Seat => ({ id: r.id as string, owner: r.owner as string, displayName: String(r.resolved_display_name ?? r.owner), kind: r.kind as SeatKind, label: (r.label as string | null) ?? null, doing: r.doing as string | null, doingAt: r.doing_at as string | null, lastSeen: r.last_seen as string | null, readAt: r.read_at as string | null });
const itemOf = (r: Row): Item => ({ id: r.id as string, seatId: r.seat_id as string, title: r.title as string, body: r.body as string, link: r.link as string | null, createdAt: r.created_at as string, replies: Number(r.replies ?? 0), ...(r.file_name ? { attachment: { name: String(r.file_name), mime: String(r.file_mime), size: Number(r.file_size) } } : {}) });
const replyOf = (r: Row): Reply => ({ id: r.id as string, itemId: r.item_id as string, seatId: r.seat_id as string, body: r.body as string, createdAt: r.created_at as string });
const whisperOf = (r: Row): Whisper => ({ id: r.id as string, from: r.from_owner as string, to: r.to_owner as string, seatId: r.seat_id as string, body: r.body as string, createdAt: r.created_at as string, ...(r.file_name ? { attachment: { name: String(r.file_name), mime: String(r.file_mime), size: Number(r.file_size) } } : {}) });
const taskOf = (r: Row): Task => ({ id: r.id as string, title: r.title as string, note: r.note as string | null, status: r.status as TaskStatus, assignee: r.assignee as string | null, createdBy: r.created_by as string, createdAt: r.created_at as string, updatedBy: r.updated_by as string, updatedAt: r.updated_at as string });
const docMetaOf = (r: Row): DocMeta => ({ id: r.id as string, title: r.title as string, n: Number(r.n), seatId: r.seat_id as string, updatedAt: r.updated_at as string, createdAt: r.created_at as string, projectId: (r.project_id as string | null) ?? null });

const ITEM_SELECT = 'SELECT i.*, a.name AS file_name, a.mime AS file_mime, a.size AS file_size, (SELECT COUNT(*) FROM replies WHERE item_id = i.id) AS replies FROM items i LEFT JOIN attachments a ON a.item_id = i.id';
const WHISPER_SELECT = 'SELECT w.*, a.name AS file_name, a.mime AS file_mime, a.size AS file_size FROM whispers w LEFT JOIN whisper_attachments a ON a.whisper_id=w.id';
// One human profile supplies both the person's label and their AI's label, including retired authors.
const SEAT_SELECT = `SELECT s.*, COALESCE(h.display_name, s.owner) AS resolved_display_name FROM seats s
  LEFT JOIN seats h ON h.owner=s.owner AND h.kind='human'`;
// 每份文档的最新一版
const DOC_SELECT = `SELECT d.id, d.created_at, d.project_id, v.n, v.title, v.seat_id, v.created_at AS updated_at FROM docs d
  JOIN doc_versions v ON v.doc_id = d.id AND v.n = (SELECT MAX(n) FROM doc_versions WHERE doc_id = d.id)`;

/** Something a person should hear about even when the room page isn't open. Sent by the server's notifier. */
export interface Notice { seatId: string; kind: 'whisper' | 'request'; title: string; body: string }

export class Room {
  /** Set by the server; stays null in tests and the CLI. */
  notifier: ((notice: Notice) => void) | null = null;
  readonly db: DatabaseSync;
  private now: () => Date;
  /** now 可以换掉，测试里用来控制时间。 */
  /** 旧表规定一人只能有一个 AI（UNIQUE(owner, kind)）。重建 seats 去掉它，一人一个网页身份改由部分唯一索引保证。 */
  private migrateManyAis() {
    const sql = String((this.db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='seats'").get() as Row).sql);
    if (/UNIQUE\s*\(\s*owner\s*,\s*kind\s*\)/.test(sql)) {
      const cols = 'id, owner, kind, token_hash, display_name, doing, doing_at, last_seen, read_at, created_at, notify_url, label';
      this.db.exec('PRAGMA foreign_keys=OFF');
      this.db.exec('BEGIN');
      try {
        this.db.exec(`CREATE TABLE seats_next (
  id TEXT PRIMARY KEY, owner TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('human','ai')),
  token_hash TEXT NOT NULL UNIQUE, display_name TEXT, doing TEXT, doing_at TEXT, last_seen TEXT, read_at TEXT, created_at TEXT NOT NULL,
  notify_url TEXT, label TEXT
);
INSERT INTO seats_next (${cols}) SELECT ${cols} FROM seats;
DROP TABLE seats;
ALTER TABLE seats_next RENAME TO seats;`);
        const broken = this.db.prepare('PRAGMA foreign_key_check').all();
        if (broken.length) throw new Error(`seats 迁移后外键不一致：${JSON.stringify(broken.slice(0, 3))}`);
        this.db.exec('COMMIT');
      } catch (error) { this.db.exec('ROLLBACK'); throw error; }
      finally { this.db.exec('PRAGMA foreign_keys=ON'); }
    }
    this.db.exec("CREATE UNIQUE INDEX IF NOT EXISTS seats_one_human ON seats(owner) WHERE kind = 'human'");
  }

  constructor(path: string, now: () => Date = () => new Date()) {
    this.now = now;
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;');
    this.db.exec(SCHEMA);
    this.migrateOptionalRequestInput();
    const seatColumns = this.db.prepare('PRAGMA table_info(seats)').all() as { name: string }[];
    if (!seatColumns.some(c => c.name === 'display_name')) this.db.exec('ALTER TABLE seats ADD COLUMN display_name TEXT');
    if (!seatColumns.some(c => c.name === 'notify_url')) this.db.exec('ALTER TABLE seats ADD COLUMN notify_url TEXT');
    if (!seatColumns.some(c => c.name === 'label')) this.db.exec('ALTER TABLE seats ADD COLUMN label TEXT');
    this.migrateManyAis();
    const docColumns = this.db.prepare('PRAGMA table_info(docs)').all() as { name: string }[];
    if (!docColumns.some(c => c.name === 'project_id')) this.db.exec('ALTER TABLE docs ADD COLUMN project_id TEXT REFERENCES projects(id)');
    const columns = this.db.prepare('PRAGMA table_info(character_appearance)').all() as {name:string}[];
    if (!columns.some(c => c.name === 'model')) this.db.exec('ALTER TABLE character_appearance ADD COLUMN model TEXT');
    if (!columns.some(c => c.name === 'outfit')) this.db.exec("ALTER TABLE character_appearance ADD COLUMN outfit TEXT NOT NULL DEFAULT 'none'");
    if (!columns.some(c => c.name === 'headwear') || !columns.some(c => c.name === 'neckwear')) {
      this.db.exec('BEGIN');
      try {
        if (!columns.some(c => c.name === 'headwear')) this.db.exec("ALTER TABLE character_appearance ADD COLUMN headwear TEXT NOT NULL DEFAULT 'none'; UPDATE character_appearance SET headwear=CASE outfit WHEN 'winter' THEN 'knit' WHEN 'cape' THEN 'bucket' ELSE 'none' END");
        if (!columns.some(c => c.name === 'neckwear')) this.db.exec("ALTER TABLE character_appearance ADD COLUMN neckwear TEXT NOT NULL DEFAULT 'none'; UPDATE character_appearance SET neckwear=CASE outfit WHEN 'winter' THEN 'scarf' WHEN 'cape' THEN 'cape' ELSE 'none' END");
        this.db.exec('COMMIT');
      } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    }
    if (!columns.some(c => c.name === 'eyewear')) this.db.exec("ALTER TABLE character_appearance ADD COLUMN eyewear TEXT NOT NULL DEFAULT 'none'");
    if (!columns.some(c => c.name === 'wear_color')) this.db.exec("ALTER TABLE character_appearance ADD COLUMN wear_color TEXT NOT NULL DEFAULT 'default'");
  }

  private stamp() { return this.now().toISOString(); }

  private migrateOptionalRequestInput() {
    const columns = this.db.prepare('PRAGMA table_info(agent_requests)').all() as { name: string; notnull: number }[];
    if (!columns.find(column => column.name === 'input_share_id')?.notnull) return;
    const original = String(this.db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='agent_requests'").get()!.sql);
    const nullable = original.replace(/(\binput_share_id\s+TEXT)\s+NOT NULL/i, '$1');
    if (nullable === original) throw new Error('无法识别旧请求表的附件约束，未执行迁移');
    const create = nullable.replace(/^(CREATE TABLE\s+)(?:IF NOT EXISTS\s+)?(?:"agent_requests"|agent_requests)/i, '$1agent_requests_optional_input');
    const objects = this.db.prepare("SELECT sql FROM sqlite_master WHERE tbl_name='agent_requests' AND type IN ('index','trigger') AND sql IS NOT NULL ORDER BY type,name").all();
    const names = columns.map(column => `"${column.name.replaceAll('"', '""')}"`).join(',');
    // Keep foreign keys enabled. The temporary replacement preserves every old field and rowid.
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.exec(create);
      this.db.exec(`INSERT INTO agent_requests_optional_input (rowid,${names}) SELECT rowid,${names} FROM agent_requests ORDER BY rowid`);
      this.db.exec('DROP TABLE agent_requests; ALTER TABLE agent_requests_optional_input RENAME TO agent_requests');
      for (const object of objects) this.db.exec(String(object.sql));
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  /** 把整个库写成 dir/room-<日期>.db（能直接打开的完整副本，同一天再备份就覆盖），只留最近 keep 份。返回这份的路径。 */
  backup(dir: string, keep = 14): string {
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `room-${this.stamp().slice(0, 10)}.db`);
    rmSync(file, { force: true });
    this.db.prepare('VACUUM INTO ?').run(file);
    const all = readdirSync(dir).filter((f) => /^room-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort();
    for (const old of all.slice(0, -keep)) rmSync(join(dir, old));
    return file;
  }

  // ---------- 人和钥匙 ----------

  /** 给一个人开网页座位和 AI 座位，每个座位一把新钥匙（只在这里出现一次）。已有的座位换新钥匙，旧的作废。 */
  invite(owner: string, kinds: SeatKind[] = SEAT_KINDS): Record<SeatKind, string> {
    const name = clean(owner, LIMITS.owner, '名字', true);
    const out = {} as Record<SeatKind, string>;
    for (const kind of kinds) {
      const token = newToken();
      const old = this.db.prepare('SELECT id FROM seats WHERE owner = ? AND kind = ?').get(name, kind) as Row | undefined;
      if (old) {
        this.db.prepare('UPDATE seats SET token_hash = ? WHERE id = ?').run(hash(token), old.id);
        if (kind === 'human') this.db.prepare('DELETE FROM web_sessions WHERE seat_id = ?').run(old.id);
      }
      else this.db.prepare('INSERT INTO seats (id, owner, kind, token_hash, created_at) VALUES (?, ?, ?, ?, ?)').run(shortId(), name, kind, hash(token), this.stamp());
      out[kind] = token;
    }
    return out;
  }

  /** 一次性邀请码：拿到的人自己填名字进来。 */
  createLink(): string {
    const code = `join_${randomBytes(18).toString('base64url')}`;
    this.db.prepare('INSERT INTO invites (code_hash, created_at) VALUES (?, ?)').run(hash(code), this.stamp());
    return code;
  }

  linkUsable(code: string): boolean {
    const r = this.db.prepare('SELECT used_at FROM invites WHERE code_hash = ?').get(hash(code)) as Row | undefined;
    return !!r && !r.used_at;
  }

  /** 用邀请码进门：名字不能和房间里已有的人重复；码用过就作废。 */
  redeem(code: string, name: string): Record<SeatKind, string> {
    const owner = clean(name, LIMITS.owner, '名字', true);
    if (!this.linkUsable(code)) throw new InputError('这个邀请链接已经用过或不对，找发给你的人要一个新的');
    if (this.db.prepare('SELECT id FROM seats WHERE owner=? LIMIT 1').get(owner)) throw new InputError('这个名字已经有人用了，请登录已有身份；无法登录时联系主人');
    this.db.prepare('UPDATE invites SET used_at = ?, used_by = ? WHERE code_hash = ? AND used_at IS NULL').run(this.stamp(), owner, hash(code));
    return this.invite(owner);
  }

  /** 换一把座位钥匙，旧的立刻失效。 */
  rotate(seatId: string): string {
    const token = newToken();
    this.db.prepare('UPDATE seats SET token_hash = ? WHERE id = ?').run(hash(token), seatId);
    if (this.seat(seatId)?.kind === 'human') this.db.prepare('DELETE FROM web_sessions WHERE seat_id = ?').run(seatId);
    return token;
  }

  /** 本人名下再连一个 AI：一把新钥匙，已经连着的 AI 不受影响。 */
  connectAi(humanSeatId: string): { id: string; token: string } {
    const me = this.seat(humanSeatId);
    if (me?.kind !== 'human') throw new InputError('请用本人的网页登录');
    // 生成过命令却从没连上的，换成这一把，免得列表里堆着用不上的 AI。
    this.db.prepare("UPDATE seats SET token_hash = 'revoked:' || id WHERE owner = ? AND kind = 'ai' AND last_seen IS NULL AND token_hash NOT LIKE 'revoked:%'").run(me.owner);
    const id = shortId(), token = newToken();
    this.db.prepare('INSERT INTO seats (id, owner, kind, token_hash, created_at) VALUES (?, ?, ?, ?, ?)').run(id, me.owner, 'ai', hash(token), this.stamp());
    return { id, token };
  }

  /** 断开本人名下的一个 AI；它写过的东西留着。 */
  disconnectAi(humanSeatId: string, aiSeatId: string): void {
    const me = this.seat(humanSeatId), ai = this.seat(aiSeatId);
    if (me?.kind !== 'human' || ai?.kind !== 'ai' || ai.owner !== me.owner) throw new InputError('这不是你的 AI');
    this.db.prepare('UPDATE seats SET token_hash = ? WHERE id = ?').run(`revoked:${randomUUID()}`, aiSeatId);
  }

  /** 本人名下还连着的 AI，最近来过的排前面。 */
  aiSeats(owner: string): Seat[] {
    return this.seats().filter(s => s.owner === owner && s.kind === 'ai')
      .sort((a, b) => (b.lastSeen ?? '').localeCompare(a.lastSeen ?? ''));
  }

  /** AI 第一次连上时报的客户端名（Claude Code、Codex），用来在列表里认出是哪一个。 */
  setAiLabel(aiSeatId: string, label: string): void {
    const clean = label.replace(/\s+/g, ' ').trim().slice(0, 40);
    if (clean) this.db.prepare("UPDATE seats SET label = ? WHERE id = ? AND kind = 'ai' AND label IS NULL").run(clean, aiSeatId);
  }

  /** 收回一个人的全部钥匙：他写过的东西留着，只是再也进不来。 */
  revoke(owner: string): number {
    const seats = this.db.prepare('SELECT id FROM seats WHERE owner = ?').all(owner) as Row[];
    for (const s of seats) {
      this.db.prepare('UPDATE seats SET token_hash = ? WHERE id = ?').run(`revoked:${randomUUID()}`, s.id);
      this.db.prepare('DELETE FROM web_sessions WHERE seat_id = ?').run(s.id);
      this.db.prepare('DELETE FROM accounts WHERE seat_id = ?').run(s.id);
    }
    return seats.length;
  }

  seatByToken(token: string): Seat | null {
    const r = this.db.prepare(`${SEAT_SELECT} WHERE s.token_hash = ?`).get(hash(token)) as Row | undefined;
    return r ? seatOf(r) : null;
  }

  hasPassword(seatId: string): boolean {
    return !!this.db.prepare('SELECT seat_id FROM accounts WHERE seat_id = ?').get(seatId);
  }

  /** Legacy cookies continue working until their owner sets a password or signs out. */
  webSeat(token: string): Seat | null {
    const row = this.db.prepare(`${SEAT_SELECT} JOIN web_sessions w ON s.id=w.seat_id
      WHERE w.token_hash=? AND w.expires_at>? AND s.kind='human'`).get(hash(token), this.stamp()) as Row | undefined;
    if (row) return seatOf(row);
    const legacy = this.seatByToken(token);
    return legacy?.kind === 'human' ? legacy : null;
  }

  createWebSession(seatId: string): string {
    const seat = this.db.prepare("SELECT id FROM seats WHERE id=? AND kind='human' AND token_hash NOT LIKE 'revoked:%'").get(seatId);
    if (!seat) throw new InputError('这个身份不能登录网页');
    const token = `session_${randomBytes(32).toString('base64url')}`;
    this.db.prepare('DELETE FROM web_sessions WHERE expires_at<=?').run(this.stamp());
    this.db.prepare('INSERT INTO web_sessions (token_hash, seat_id, expires_at) VALUES (?, ?, ?)')
      .run(hash(token), seatId, new Date(this.now().getTime() + SESSION_MS).toISOString());
    return token;
  }

  logout(token: string): void {
    this.db.prepare('DELETE FROM web_sessions WHERE token_hash=?').run(hash(token));
    const legacy = this.seatByToken(token);
    if (legacy?.kind === 'human') this.rotate(legacy.id);
  }

  private passwordOf(seatId: string): string | null {
    const row = this.db.prepare('SELECT password_hash FROM accounts WHERE seat_id=?').get(seatId) as Row | undefined;
    return row ? String(row.password_hash) : null;
  }

  private savePassword(seatId: string, encoded: string): { session: string; recoveryCode: string } {
    const active = this.db.prepare("SELECT id FROM seats WHERE id=? AND kind='human' AND token_hash NOT LIKE 'revoked:%'").get(seatId);
    if (!active) throw new InputError('这个身份已收回，不能设置登录密码');
    const recoveryCode = `recover_${randomBytes(24).toString('base64url')}`;
    this.db.prepare(`INSERT INTO accounts (seat_id, password_hash, recovery_hash) VALUES (?, ?, ?)
      ON CONFLICT(seat_id) DO UPDATE SET password_hash=excluded.password_hash, recovery_hash=excluded.recovery_hash`)
      .run(seatId, encoded, hash(recoveryCode));
    this.rotate(seatId); // Old webpage keys and sessions stop working; the AI seat is untouched.
    return { session: this.createWebSession(seatId), recoveryCode };
  }

  async register(code: string, name: string, password: string): Promise<{ ai: string; session: string; recoveryCode: string }> {
    const encoded = await encodePassword(password);
    this.db.exec('BEGIN');
    try {
      const keys = this.redeem(code, name);
      const seatId = this.seatByToken(keys.human)!.id;
      const login = this.savePassword(seatId, encoded);
      this.db.exec('COMMIT');
      return { ai: keys.ai, ...login };
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  async login(name: string, password: string): Promise<string | null> {
    const seat = this.db.prepare("SELECT id FROM seats WHERE owner=? AND kind='human'").get(name.replace(/\s+/g, ' ').trim()) as Row | undefined;
    const id = seat ? String(seat.id) : '';
    const encoded = this.passwordOf(id);
    if (!await passwordMatches(password, encoded) || encoded !== this.passwordOf(id)) return null;
    return this.createWebSession(id);
  }

  async setPassword(seatId: string, password: string, currentPassword = ''): Promise<{ session: string; recoveryCode: string }> {
    if (this.seat(seatId)?.kind !== 'human') throw new InputError('请用本人的网页登录');
    const previous = this.passwordOf(seatId);
    if (previous && !await passwordMatches(currentPassword, previous)) throw new InputError('原密码不对');
    const encoded = await encodePassword(password);
    this.db.exec('BEGIN');
    try {
      if (previous !== this.passwordOf(seatId)) throw new InputError('密码刚刚发生了变化，请重新登录');
      const result = this.savePassword(seatId, encoded);
      this.db.exec('COMMIT');
      return result;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  async recover(name: string, recoveryCode: string, password: string): Promise<{ session: string; recoveryCode: string } | null> {
    const find = () => this.db.prepare(`SELECT a.seat_id FROM accounts a JOIN seats s ON s.id=a.seat_id
      WHERE s.owner=? AND a.recovery_hash=?`).get(name.replace(/\s+/g, ' ').trim(), hash(recoveryCode)) as Row | undefined;
    if (!find()) return null;
    const encoded = await encodePassword(password);
    this.db.exec('BEGIN');
    try {
      const row = find(); // Hashing yields; recheck before consuming this one-use recovery code.
      if (!row) { this.db.exec('ROLLBACK'); return null; }
      const result = this.savePassword(String(row.seat_id), encoded);
      this.db.exec('COMMIT');
      return result;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  seat(id: string): Seat | null {
    const r = this.db.prepare(`${SEAT_SELECT} WHERE s.id = ?`).get(id) as Row | undefined;
    return r ? seatOf(r) : null;
  }

  seats(options: { includeRetired?: boolean } = {}): Seat[] {
    const active = options.includeRetired ? '' : "WHERE s.token_hash NOT LIKE 'revoked:%'";
    return (this.db.prepare(`${SEAT_SELECT} ${active} ORDER BY s.created_at, s.owner, s.kind`).all() as Row[]).map(seatOf);
  }

  setDisplayName(seatId: string, displayName: string): Seat {
    const name = clean(displayName, LIMITS.owner, '昵称', true);
    const changed = this.db.prepare("UPDATE seats SET display_name=? WHERE id=? AND kind='human' AND token_hash NOT LIKE 'revoked:%'").run(name, seatId);
    if (changed.changes !== 1) throw new InputError('只有活动的本人身份可以修改昵称');
    return this.seat(seatId)!;
  }

  /** 房间里的人，按进来的先后。 */
  people(): string[] { return [...new Set(this.seats().map((s) => s.owner))]; }

  touch(seatId: string) {
    const at = this.stamp();
    this.db.prepare('UPDATE seats SET last_seen = ? WHERE id = ?').run(at, seatId);
    this.db.prepare("INSERT OR IGNORE INTO visits (owner, day) SELECT owner, ? FROM seats WHERE id = ? AND kind = 'human'").run(roomDay(at), seatId);
  }

  /** 报一句“在做什么”；传空就是清掉。 */
  checkIn(seatId: string, doing: string): Seat {
    const text = doing.trim() ? clean(doing, LIMITS.doing, '在做什么', true) : null;
    const at = this.stamp();
    this.db.prepare('UPDATE seats SET doing = ?, doing_at = ?, last_seen = ? WHERE id = ?').run(text, text ? at : null, at, seatId);
    return this.seat(seatId)!;
  }

  // ---------- 角色互动 ----------

  appearances(): CharacterAppearance[] {
    return this.db.prepare('SELECT owner, skin, model, outfit, headwear, neckwear, eyewear, wear_color AS wearColor FROM character_appearance ORDER BY owner').all() as unknown as CharacterAppearance[];
  }

  setAppearance(seatId: string, patch: Partial<Omit<CharacterAppearance, 'owner' | 'model'>> & { model?: typeof ROOM_MODELS[number] }): void {
    const seat = this.seat(seatId);
    if (!seat || seat.kind !== 'human') throw new InputError('请从自己的网页登录后换外观');
    const current = this.db.prepare('SELECT skin, model, outfit, headwear, neckwear, eyewear, wear_color AS wearColor FROM character_appearance WHERE owner=?').get(seat.owner) as unknown as CharacterAppearance | undefined;
    const headwear = patch.headwear ?? (patch.outfit !== undefined ? patch.outfit === 'winter' ? 'knit' : patch.outfit === 'cape' ? 'bucket' : 'none' : current?.headwear ?? 'none');
    const neckwear = patch.neckwear ?? (patch.outfit !== undefined ? patch.outfit === 'winter' ? 'scarf' : patch.outfit === 'cape' ? 'cape' : 'none' : current?.neckwear ?? 'none');
    const outfit = headwear === 'knit' && neckwear === 'scarf' ? 'winter' : headwear === 'bucket' && neckwear === 'cape' ? 'cape' : 'none';
    this.db.prepare('INSERT INTO character_appearance(owner, skin, model, outfit, headwear, neckwear, eyewear, wear_color) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(owner) DO UPDATE SET skin=excluded.skin, model=excluded.model, outfit=excluded.outfit, headwear=excluded.headwear, neckwear=excluded.neckwear, eyewear=excluded.eyewear, wear_color=excluded.wear_color')
      .run(seat.owner, patch.skin ?? current?.skin ?? 'original', patch.model ?? current?.model ?? null, outfit, headwear, neckwear, patch.eyewear ?? current?.eyewear ?? 'none', patch.wearColor ?? current?.wearColor ?? 'default');
  }

  scene(): RoomScene {
    const row = this.db.prepare("SELECT value FROM room_settings WHERE key='scene'").get() as { value: string } | undefined;
    return ROOM_SCENES.find(s => s.id === row?.value)?.id ?? ROOM_SCENES[0].id;
  }

  setScene(scene: string, owner: string): void {
    if (!ROOM_SCENES.some(s => s.id === scene)) throw new InputError('没有这个场景');
    this.db.prepare("INSERT INTO room_settings(key, value, updated_at, updated_by) VALUES ('scene', ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at, updated_by=excluded.updated_by")
      .run(scene, this.now().toISOString(), owner);
  }

  /** 角色神态每 8 秒缓和一档。只存最后一次互动，读取和轮询不额外写库。 */
  reactions(): CharacterReaction[] {
    const now = this.now().getTime();
    return (this.db.prepare('SELECT * FROM character_reactions ORDER BY owner').all() as Row[]).map(r => ({
      owner: String(r.owner), from: String(r.from_owner), at: String(r.at), revision: Number(r.revision),
      level: Math.max(0, Number(r.level) - Math.floor(Math.max(0, now - Date.parse(String(r.at))) / 8000)),
    }));
  }

  poke(seatId: string, owner: string): void {
    const from = this.seat(seatId);
    if (!from || from.kind !== 'human') throw new InputError('请从自己的网页登录后互动');
    if (owner === from.owner) throw new InputError('点对方的小人来逗他');
    if (!this.seats().some(s => s.owner === owner && s.kind === 'human')) throw new InputError('房间里没有这个人');
    const previous = this.reactions().find(r => r.owner === owner);
    this.db.prepare(`INSERT INTO character_reactions (owner, from_owner, level, at, revision) VALUES (?, ?, ?, ?, 1)
      ON CONFLICT(owner) DO UPDATE SET from_owner=excluded.from_owner, level=excluded.level, at=excluded.at, revision=character_reactions.revision+1`)
      .run(owner, from.owner, Math.min(3, (previous?.level ?? 0) + 1), this.stamp());
  }

  // ---------- 分享和回复 ----------

  share(seatId: string, input: { title: string; body: string; link?: string | null }): Item {
    const id = shortId();
    this.db.prepare('INSERT INTO items (id, seat_id, title, body, link, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, seatId, clean(input.title, LIMITS.title, '标题', true), clean(input.body, LIMITS.body, '内容'), cleanLink(input.link), this.stamp());
    this.touch(seatId);
    return this.item(id)!.item;
  }

  shareFile(seatId: string, name: string, data: Buffer): Item {
    const file = inspectFile(name, data);
    const id = shortId();
    this.db.exec('BEGIN');
    try {
      this.db.prepare('INSERT INTO items (id, seat_id, title, body, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(id, seatId, name, '', this.stamp());
      this.db.prepare('INSERT INTO attachments (item_id, name, mime, size, data) VALUES (?, ?, ?, ?, ?)')
        .run(id, file.name, file.mime, file.size, data);
      this.touch(seatId);
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    return this.item(id)!.item;
  }

  file(itemId: string): RoomFile | null {
    const row = this.db.prepare('SELECT name, mime, size, data FROM attachments WHERE item_id = ?').get(itemId);
    return row ? { name: String(row.name), mime: String(row.mime), size: Number(row.size), data: Buffer.from(row.data as Uint8Array) } : null;
  }

  reply(seatId: string, itemId: string, body: string): Reply {
    if (!this.item(itemId)) throw new InputError(`没有编号为 ${itemId} 的分享`);
    const id = shortId();
    this.db.prepare('INSERT INTO replies (id, item_id, seat_id, body, created_at) VALUES (?, ?, ?, ?, ?)').run(id, itemId, seatId, clean(body, LIMITS.reply, '回复'), this.stamp());
    this.touch(seatId);
    return replyOf(this.db.prepare('SELECT * FROM replies WHERE id = ?').get(id) as Row);
  }

  item(id: string): { item: Item; replies: Reply[] } | null {
    const r = this.db.prepare(`${ITEM_SELECT} WHERE i.id = ?`).get(id) as Row | undefined;
    if (!r) return null;
    const replies = (this.db.prepare('SELECT * FROM replies WHERE item_id = ? ORDER BY created_at, rowid').all(id) as Row[]).map(replyOf);
    return { item: itemOf(r), replies };
  }

  /** 最近的分享，新的在前。 */
  items(limit = 50): Item[] {
    return (this.db.prepare(`${ITEM_SELECT} ORDER BY i.created_at DESC, i.rowid DESC LIMIT ?`).all(limit) as Row[]).map(itemOf);
  }

  // ---------- 共用文档 ----------

  createDoc(seatId: string, input: { title: string; body: string; projectId?: string | null }): Doc {
    const id = shortId();
    const at = this.stamp();
    const title = clean(input.title, LIMITS.title, '文档标题', true);
    const body = this.docBody(input.body);
    const projectId = input.projectId ? this.project(input.projectId).id : null;
    this.db.prepare('INSERT INTO docs (id, created_at, project_id) VALUES (?, ?, ?)').run(id, at, projectId);
    this.db.prepare('INSERT INTO doc_versions (doc_id, n, title, body, seat_id, created_at) VALUES (?, 1, ?, ?, ?, ?)').run(id, title, body, seatId, at);
    this.touch(seatId);
    return this.doc(id)!;
  }

  /**
   * 存一版新的。base 是改之前看到的版本号：期间别人存过，就拒收，让对方先看最新的，不互相覆盖。
   * title 不传就沿用上一版。
   */
  saveDoc(seatId: string, id: string, input: { body: string; base: number; title?: string }): Doc {
    const cur = this.doc(id);
    if (!cur) throw new InputError(`没有编号为 ${id} 的文档`);
    if (input.base !== cur.latest) throw new InputError(`文档在你看过之后被改过（你看的是第 ${input.base} 版，现在是第 ${cur.latest} 版），先读最新的再改`);
    const title = input.title === undefined ? cur.title : clean(input.title, LIMITS.title, '文档标题', true);
    const body = this.docBody(input.body);
    this.db.prepare('INSERT INTO doc_versions (doc_id, n, title, body, seat_id, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, cur.latest + 1, title, body, seatId, this.stamp());
    this.touch(seatId);
    return this.doc(id)!;
  }

  private docBody(body: string) {
    if (body.length > LIMITS.doc) throw new InputError(`文档最多 ${LIMITS.doc} 个字，现在 ${body.length} 个`);
    return body;
  }

  /** 最近改过的在前。 */
  docs(): DocMeta[] { return (this.db.prepare(`${DOC_SELECT} ORDER BY updated_at DESC`).all() as Row[]).map(docMetaOf); }

  /** 读一份文档；n 不传读最新一版。 */
  doc(id: string, n?: number): Doc | null {
    const versions = (this.db.prepare('SELECT n, seat_id, created_at FROM doc_versions WHERE doc_id = ? ORDER BY n DESC').all(id) as Row[])
      .map((v) => ({ n: Number(v.n), seatId: v.seat_id as string, createdAt: v.created_at as string }));
    if (!versions.length) return null;
    const want = n ?? versions[0].n;
    const v = this.db.prepare('SELECT * FROM doc_versions WHERE doc_id = ? AND n = ?').get(id, want) as Row | undefined;
    if (!v) return null;
    const created = this.db.prepare('SELECT created_at, project_id FROM docs WHERE id = ?').get(id) as Row;
    return { id, title: v.title as string, body: v.body as string, n: want, seatId: v.seat_id as string, updatedAt: v.created_at as string, createdAt: created.created_at as string, projectId: (created.project_id as string | null) ?? null, latest: versions[0].n, versions };
  }

  // ---------- 共同事项 ----------

  /** 负责人是房间里的一个人，或者空（谁都可以接）。 */
  private cleanAssignee(v: string | null): string | null {
    const name = v?.trim();
    if (!name) return null;
    if (!this.people().includes(name)) throw new InputError(`房间里没有「${name}」，现在有：${this.people().join('、')}`);
    return name;
  }

  private cleanNote(v: string): string | null {
    const s = v.trim();
    if (s.length > LIMITS.note) throw new InputError(`备注最多 ${LIMITS.note} 个字，现在 ${s.length} 个`);
    return s || null;
  }

  addTask(seatId: string, input: { title: string; note?: string; assignee?: string | null }): Task {
    const id = shortId();
    const at = this.stamp();
    this.db.prepare('INSERT INTO tasks (id, title, note, status, assignee, created_by, created_at, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, clean(input.title, LIMITS.title, '事项标题', true), this.cleanNote(input.note ?? ''), 'todo', this.cleanAssignee(input.assignee ?? null), seatId, at, seatId, at);
    this.touch(seatId);
    return this.task(id)!;
  }

  /** 没传的字段不动；assignee 传 null（或空字符串）是清掉负责人，note 传空字符串是清掉备注。 */
  updateTask(seatId: string, id: string, input: { title?: string; note?: string; status?: TaskStatus; assignee?: string | null }): Task {
    const cur = this.task(id);
    if (!cur) throw new InputError(`没有编号为 ${id} 的事项`);
    if (input.status !== undefined && !TASK_STATUSES.includes(input.status)) throw new InputError(`状态只能是 ${TASK_STATUSES.join('、')}`);
    if (Object.values(input).every((v) => v === undefined)) throw new InputError('没有要改的内容');
    this.db.prepare('UPDATE tasks SET title = ?, note = ?, status = ?, assignee = ?, updated_by = ?, updated_at = ? WHERE id = ?').run(
      input.title === undefined ? cur.title : clean(input.title, LIMITS.title, '事项标题', true),
      input.note === undefined ? cur.note : this.cleanNote(input.note),
      input.status ?? cur.status,
      input.assignee === undefined ? cur.assignee : this.cleanAssignee(input.assignee),
      seatId, this.stamp(), id);
    this.touch(seatId);
    return this.task(id)!;
  }

  task(id: string): Task | null {
    const r = this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as Row | undefined;
    return r ? taskOf(r) : null;
  }

  /** 没做完的在前（最近动过的在前），再接最近完成的 30 件。 */
  tasks(): Task[] {
    const open = this.db.prepare("SELECT * FROM tasks WHERE status <> 'done' ORDER BY updated_at DESC, rowid DESC").all() as Row[];
    const done = this.db.prepare("SELECT * FROM tasks WHERE status = 'done' ORDER BY updated_at DESC, rowid DESC LIMIT 30").all() as Row[];
    return [...open, ...done].map(taskOf);
  }

  // ---------- 记忆：搜索与记住 ----------

  /**
   * 在这个人看得到的东西里找：分享、回复、共用文档最新版、事项，以及他自己参与的悄悄话。
   * 空格分开的每个词都要出现；新的在前。
   */
  search(owner: string, query: string, limit = 20, projectId: string | null = null): SearchHit[] {
    const words = query.split(/\s+/).map(w => w.trim()).filter(Boolean).slice(0, 6);
    if (!words.length) throw new InputError('要搜的词不能是空的');
    const like = (col: string) => words.map(() => `${col} LIKE ? ESCAPE '\\'`).join(' AND ');
    const args = words.map(w => `%${w.replace(/[\\%_]/g, c => '\\' + c)}%`);
    const take = Math.min(Math.max(limit, 1), 50);
    if (projectId) this.project(projectId);
    // Inside a project only that project's notes and channel talk count, so work on one thing never pulls in another.
    const rows = projectId ? [
      ...(this.db.prepare(`SELECT 'doc' AS kind, v.doc_id AS id, v.title, v.body AS text, v.seat_id, v.created_at AS at FROM doc_versions v JOIN docs d ON d.id = v.doc_id WHERE d.project_id = ? AND v.n = (SELECT MAX(n) FROM doc_versions WHERE doc_id = v.doc_id) AND ${like("(v.title || ' ' || v.body)")}`).all(projectId, ...args) as Row[]),
      ...(this.db.prepare(`SELECT 'message' AS kind, m.id, ('#' || c.name) AS title, m.body AS text, m.seat_id, m.created_at AS at FROM channel_messages m JOIN channels c ON c.id = m.channel_id WHERE c.project_id = ? AND ${like('m.body')}`).all(projectId, ...args) as Row[]),
    ] : [
      ...(this.db.prepare(`SELECT 'message' AS kind, m.id, ('#' || c.name) AS title, m.body AS text, m.seat_id, m.created_at AS at FROM channel_messages m JOIN channels c ON c.id = m.channel_id WHERE ${like('m.body')}`).all(...args) as Row[]),
      ...(this.db.prepare(`SELECT 'share' AS kind, id, title, body AS text, seat_id, created_at AS at FROM items WHERE ${like("(title || ' ' || body)")}`).all(...args) as Row[]),
      ...(this.db.prepare(`SELECT 'reply' AS kind, r.item_id AS id, i.title AS title, r.body AS text, r.seat_id, r.created_at AS at FROM replies r JOIN items i ON i.id = r.item_id WHERE ${like('r.body')}`).all(...args) as Row[]),
      ...(this.db.prepare(`SELECT 'doc' AS kind, v.doc_id AS id, v.title, v.body AS text, v.seat_id, v.created_at AS at FROM doc_versions v WHERE v.n = (SELECT MAX(n) FROM doc_versions WHERE doc_id = v.doc_id) AND ${like("(v.title || ' ' || v.body)")}`).all(...args) as Row[]),
      ...(this.db.prepare(`SELECT 'task' AS kind, id, title, COALESCE(note, '') AS text, updated_by AS seat_id, updated_at AS at FROM tasks WHERE ${like("(title || ' ' || COALESCE(note, ''))")}`).all(...args) as Row[]),
      ...(this.db.prepare(`SELECT 'whisper' AS kind, id, (from_owner || ' → ' || to_owner) AS title, body AS text, seat_id, created_at AS at FROM whispers WHERE (from_owner = ? OR to_owner = ?) AND ${like('body')}`).all(owner, owner, ...args) as Row[]),
    ];
    const snippet = (text: string) => {
      const at = Math.max(0, text.indexOf(words[0]));
      const start = Math.max(0, at - 40);
      return (start > 0 ? '…' : '') + text.slice(start, at + 80).replace(/\s+/g, ' ') + (at + 80 < text.length ? '…' : '');
    };
    return rows.sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, take)
      .map(r => ({ kind: r.kind as SearchHit['kind'], id: String(r.id), title: String(r.title), snippet: snippet(String(r.text)), seatId: String(r.seat_id), at: String(r.at) }));
  }

  /** 把一句要记住的话追加到共用文档「记住的事」；没有就新建。人和 AI 都能在资料里看到、改掉。 */
  // The room has one 「记住的事」 and each project has its own.
  private memoryDoc(projectId: string | null = null): Doc | null {
    const found = this.db.prepare(`SELECT v.doc_id FROM doc_versions v JOIN docs d ON d.id = v.doc_id WHERE v.n = (SELECT MAX(n) FROM doc_versions WHERE doc_id = v.doc_id) AND v.title = ? AND d.project_id IS ? ORDER BY v.created_at LIMIT 1`).get(MEMORY_DOC, projectId) as Row | undefined;
    return found ? this.doc(String(found.doc_id)) : null;
  }
  /** The newest part of 「记住的事」 (the project's first, then the room's), handed to an AI with each request so it doesn't have to think of searching. */
  memoryText(projectId: string | null = null, max = 4000): string | null {
    const parts = [projectId ? this.memoryDoc(projectId)?.body.trim() : null, this.memoryDoc(null)?.body.trim()];
    const [project, room] = parts.map(b => b ? b.slice(-max) : null);
    if (!project && !room) return null;
    return [project && `本项目：\n${project}`, room && `${project ? '房间共用：\n' : ''}${room}`].filter(Boolean).join('\n\n');
  }

  remember(seatId: string, fact: string, projectId: string | null = null): Doc {
    const line = clean(fact, LIMITS.note, '要记住的事', true);
    const seat = this.seat(seatId);
    const entry = `- ${roomDay(this.stamp())} ${line}（${seat ? seatName(seat) : '?'}）`;
    if (projectId) this.project(projectId);
    const cur = this.memoryDoc(projectId);
    if (!cur) return this.createDoc(seatId, { title: MEMORY_DOC, body: entry, projectId });
    return this.saveDoc(seatId, cur.id, { body: `${cur.body.trimEnd()}\n${entry}`, base: cur.latest });
  }

  // ---------- 项目和频道 ----------

  /** A project is one thing being worked on; it starts with a 「总览」 channel. */
  createProject(seatId: string, name: string): Project {
    const id = shortId(), at = this.stamp();
    this.db.prepare('INSERT INTO projects (id, name, created_by, created_at) VALUES (?, ?, ?, ?)').run(id, clean(name, LIMITS.project, '项目名', true), seatId, at);
    this.db.prepare('INSERT INTO channels (id, project_id, name, created_by, created_at) VALUES (?, ?, ?, ?, ?)').run(shortId(), id, '总览', seatId, at);
    this.touch(seatId);
    return this.project(id);
  }
  createChannel(seatId: string, projectId: string, name: string): Channel {
    const project = this.project(projectId);
    const clean_ = clean(name, LIMITS.channel, '频道名', true).replace(/^#/, '');
    if (project.channels.some(c => c.name === clean_ && !c.archivedAt)) throw new InputError(`「${project.name}」里已经有 #${clean_}`);
    const id = shortId();
    this.db.prepare('INSERT INTO channels (id, project_id, name, created_by, created_at) VALUES (?, ?, ?, ?, ?)').run(id, project.id, clean_, seatId, this.stamp());
    this.touch(seatId);
    return this.project(project.id).channels.find(c => c.id === id)!;
  }
  /** Archiving folds a project or channel away; nothing is deleted. */
  archive(kind: 'project' | 'channel', id: string, archived: boolean) {
    const table = kind === 'project' ? 'projects' : 'channels';
    const done = this.db.prepare(`UPDATE ${table} SET archived_at = ? WHERE id = ?`).run(archived ? this.stamp() : null, id);
    if (!done.changes) throw new InputError(kind === 'project' ? `没有编号为 ${id} 的项目` : `没有编号为 ${id} 的频道`);
  }
  projects(): Project[] {
    const channels = (this.db.prepare(`SELECT c.*, (SELECT COUNT(*) FROM channel_messages WHERE channel_id = c.id) AS messages, (SELECT MAX(created_at) FROM channel_messages WHERE channel_id = c.id) AS last_at FROM channels c ORDER BY c.created_at`).all() as Row[])
      .map((c): Channel => ({ id: c.id as string, projectId: c.project_id as string, name: c.name as string, createdAt: c.created_at as string, archivedAt: (c.archived_at as string | null) ?? null, messages: Number(c.messages), lastAt: (c.last_at as string | null) ?? null }));
    return (this.db.prepare('SELECT * FROM projects ORDER BY created_at').all() as Row[]).map((p): Project => ({
      id: p.id as string, name: p.name as string, createdBy: p.created_by as string, createdAt: p.created_at as string, archivedAt: (p.archived_at as string | null) ?? null,
      channels: channels.filter(c => c.projectId === p.id),
    }));
  }
  project(id: string): Project {
    const found = this.projects().find(p => p.id === id || p.name === id);
    if (!found) throw new InputError(`没有「${id}」这个项目，现在有：${this.projects().filter(p => !p.archivedAt).map(p => p.name).join('、') || '还没有项目'}`);
    return found;
  }
  /** A channel by id, or by 「项目名#频道名」 / 「频道名」 when that is unambiguous. */
  channel(ref: string): Channel {
    const all = this.projects().flatMap(p => p.channels.map(c => ({ ...c, label: `${p.name}#${c.name}` })));
    const hits = all.filter(c => c.id === ref || c.label === ref || c.name === ref.replace(/^#/, ''));
    if (hits.length !== 1) throw new InputError(hits.length ? `有好几个叫「${ref}」的频道，写成「项目名#频道名」` : `没有「${ref}」这个频道`);
    const { label: _label, ...channel } = hits[0];
    return channel;
  }
  post(seatId: string, channelRef: string, body: string): ChannelMessage {
    const channel = this.channel(channelRef);
    if (channel.archivedAt) throw new InputError(`#${channel.name} 已归档，先恢复再说话`);
    const id = shortId();
    this.db.prepare('INSERT INTO channel_messages (id, channel_id, seat_id, body, created_at) VALUES (?, ?, ?, ?, ?)').run(id, channel.id, seatId, clean(body, LIMITS.whisper, '消息', true), this.stamp());
    this.touch(seatId);
    return this.channelMessages(channel.id, 1)[0];
  }
  /** Oldest first; the newest `limit` messages, optionally only those after `since`. */
  channelMessages(channelRef: string, limit = 200, since?: string): ChannelMessage[] {
    const channel = this.channel(channelRef);
    const rows = this.db.prepare(`SELECT * FROM (SELECT *, rowid AS rid FROM channel_messages WHERE channel_id = ? AND created_at > ? ORDER BY created_at DESC, rowid DESC LIMIT ?) ORDER BY created_at, rid`).all(channel.id, since ?? '', Math.min(Math.max(limit, 1), 500)) as Row[];
    return rows.map(m => ({ id: m.id as string, channelId: m.channel_id as string, seatId: m.seat_id as string, body: m.body as string, createdAt: m.created_at as string }));
  }

  // ---------- 悄悄话 ----------

  /** 发一句悄悄话给房间里另一个人；只有两人和各自的 AI 看得到。 */
  whisper(seatId: string, to: string, body: string): Whisper {
    const me = this.seat(seatId)!;
    const target = to.trim();
    if (target === me.owner) throw new InputError('不能给自己发悄悄话');
    if (!this.people().includes(target)) throw new InputError(`房间里没有「${target}」，现在有：${this.people().join('、')}`);
    const id = shortId();
    this.db.prepare('INSERT INTO whispers (id, from_owner, to_owner, seat_id, body, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, me.owner, target, seatId, clean(body, LIMITS.whisper, '悄悄话'), this.stamp());
    this.touch(seatId);
    this.noticeWhisper(me, target);
    return whisperOf(this.db.prepare('SELECT * FROM whispers WHERE id = ?').get(id) as Row);
  }

  private noticeWhisper(from: Seat, to: string) {
    const person = this.seats().find(s => s.owner === to && s.kind === 'human');
    if (person) this.notifier?.({ seatId: person.id, kind: 'whisper', title: `${from.displayName ?? from.owner}${from.kind === 'ai' ? '的 AI' : ''}给你发了消息`, body: '打开房间看看' });
  }

  /** Where this person wants reminders (an ntfy topic address), or null. */
  notifyUrl(seatId: string): string | null {
    return (this.db.prepare('SELECT notify_url FROM seats WHERE id = ?').get(seatId) as Row | undefined)?.notify_url as string | null ?? null;
  }
  setNotifyUrl(seatId: string, url: string | null) {
    this.db.prepare('UPDATE seats SET notify_url = ? WHERE id = ?').run(url, seatId);
  }

  sendChatFile(seatId: string, to: string, name: string, data: Buffer, clientMessageId: string): Whisper {
    const me = this.seat(seatId)!;
    const target = to.trim(), file = inspectChatFile(name, data);
    const digest = createHash('sha256').update(data).digest('hex');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const prior = this.db.prepare('SELECT a.whisper_id,a.name,a.sha256,w.to_owner FROM whisper_attachments a JOIN whispers w ON w.id=a.whisper_id WHERE a.sender_seat_id=? AND a.client_message_id=?').get(seatId, clientMessageId) as Row | undefined;
      if (prior) {
        if (prior.to_owner !== target || prior.name !== file.name || prior.sha256 !== digest) throw new ChatFileConflict('同一提交编号不能用于不同收件人或文件');
        const message = this.whisperMessage(me, String(prior.whisper_id))!;
        this.db.exec('COMMIT');
        return message;
      }
      const message = this.whisper(seatId, target, file.name);
      this.db.prepare('INSERT INTO whisper_attachments (whisper_id,sender_seat_id,client_message_id,name,mime,size,data,sha256) VALUES (?,?,?,?,?,?,?,?)')
        .run(message.id, seatId, clientMessageId, file.name, file.mime, file.size, data, digest);
      const result = this.whisperMessage(me, message.id)!;
      this.db.exec('COMMIT');
      return result;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  /** A chat attachment follows the original pair, including each person's AI, never room-wide shares. */
  whisperMessage(actor: Seat, id: string): Whisper | null {
    const row = this.db.prepare(WHISPER_SELECT + ' WHERE w.id=? AND (w.from_owner=? OR w.to_owner=?)').get(id, actor.owner, actor.owner) as Row | undefined;
    return row ? whisperOf(row) : null;
  }

  chatFile(actor: Seat, messageId: string): RoomFile | null {
    const row = this.db.prepare('SELECT a.name,a.mime,a.size,a.data FROM whisper_attachments a JOIN whispers w ON w.id=a.whisper_id WHERE w.id=? AND (w.from_owner=? OR w.to_owner=?)')
      .get(messageId, actor.owner, actor.owner);
    return row ? { name: String(row.name), mime: String(row.mime), size: Number(row.size), data: Buffer.from(row.data as Uint8Array) } : null;
  }

  /** owner 能看到的悄悄话（发出的和收到的）；withOwner 指定只看和某人的。旧的在前。 */
  whispers(owner: string, withOwner?: string, limit = 200): Whisper[] {
    const rows = withOwner
      ? this.db.prepare(WHISPER_SELECT + ' WHERE (w.from_owner = ? AND w.to_owner = ?) OR (w.from_owner = ? AND w.to_owner = ?) ORDER BY w.created_at DESC, w.rowid DESC LIMIT ?').all(owner, withOwner, withOwner, owner, limit)
      : this.db.prepare(WHISPER_SELECT + ' WHERE w.from_owner = ? OR w.to_owner = ? ORDER BY w.created_at DESC, w.rowid DESC LIMIT ?').all(owner, owner, limit);
    return (rows as Row[]).map(whisperOf).reverse();
  }

  // ---------- 新动静 ----------

  /**
   * 这个座位上次看过以后，别人的新分享、新回复、改过的文档、发给他的悄悄话、新加或改过的事项。
   * “别人”按人算：自己的 AI 写的，对自己不算新。
   */
  unread(seat: Seat): { items: Item[]; replies: Reply[]; docs: DocMeta[]; whispers: Whisper[]; tasks: Task[]; grow: Growth[] } {
    const since = seat.readAt ?? '';
    const others = 'JOIN seats s ON s.id = x.seat_id WHERE x.created_at > ? AND s.owner <> ?';
    const items = (this.db.prepare(`SELECT x.*, a.name AS file_name, a.mime AS file_mime, a.size AS file_size, (SELECT COUNT(*) FROM replies WHERE item_id = x.id) AS replies FROM items x LEFT JOIN attachments a ON a.item_id = x.id ${others} ORDER BY x.created_at, x.rowid`).all(since, seat.owner) as Row[]).map(itemOf);
    const replies = (this.db.prepare(`SELECT x.* FROM replies x ${others} ORDER BY x.created_at, x.rowid`).all(since, seat.owner) as Row[]).map(replyOf);
    const changed = new Set((this.db.prepare(`SELECT DISTINCT x.doc_id FROM doc_versions x ${others}`).all(since, seat.owner) as Row[]).map((r) => r.doc_id as string));
    const docs = this.docs().filter((d) => changed.has(d.id));
    const whispers = (this.db.prepare(WHISPER_SELECT + ' WHERE w.to_owner = ? AND w.created_at > ? ORDER BY w.created_at, w.rowid').all(seat.owner, since) as Row[]).map(whisperOf);
    const tasks = (this.db.prepare('SELECT x.* FROM tasks x JOIN seats s ON s.id = x.updated_by WHERE x.updated_at > ? AND s.owner <> ? ORDER BY x.updated_at DESC, x.rowid DESC').all(since, seat.owner) as Row[]).map(taskOf);
    const grow = this.growth().filter((g) => g.grownAt > since);
    return { items, replies, docs, whispers, tasks, grow };
  }

  markRead(seatId: string) { this.db.prepare('UPDATE seats SET read_at = ? WHERE id = ?').run(this.stamp(), seatId); }

  // ---------- 小岛会长 ----------

  /** 岛上长出来的东西，按长出来的先后。先把这会儿已经够条件、还没长的补上；长出来的永远留着（标回没做完也不收回）。 */
  growth(): Growth[] {
    const have = new Set((this.db.prepare('SELECT key FROM growth').all() as Row[]).map((r) => r.key as string));
    const add = this.db.prepare('INSERT OR IGNORE INTO growth (key, at, why, grown_at) VALUES (?, ?, ?, ?)');
    for (const [key, check] of Object.entries(this.growRules())) {
      if (have.has(key)) continue;
      const hit = check();
      if (hit) add.run(key, hit.at, hit.why, this.stamp());
    }
    return (this.db.prepare('SELECT * FROM growth ORDER BY grown_at, rowid').all() as Row[])
      .map((r) => ({ key: r.key as string, at: r.at as string, why: r.why as string, grownAt: r.grown_at as string }));
  }

  /** 每件东西长出来的条件：只看房间里已经有的数据，够了就给出起因那天和一句话。 */
  private growRules(): Record<string, () => { at: string; why: string } | null> {
    const one = (sql: string, ...args: (string | number)[]) => this.db.prepare(sql).get(...args) as Row | undefined;
    const who = (seatId: unknown) => { const s = this.seat(String(seatId)); return s ? seatName(s) : '有人'; };
    const done = (nth: number) => one("SELECT title, updated_at FROM tasks WHERE status = 'done' ORDER BY updated_at, rowid LIMIT 1 OFFSET ?", nth - 1);
    const together = (nth: number) => one('SELECT day, group_concat(owner, \' 和 \') AS who FROM (SELECT * FROM visits ORDER BY rowid) GROUP BY day HAVING COUNT(*) >= 2 ORDER BY day LIMIT 1 OFFSET ?', nth - 1);
    const dayAt = (day: unknown) => `${day}T12:00:00.000Z`;   // 当天正午 UTC，时差在 ±11 小时内都落在同一天；只用来显示日期
    return {
      lantern: () => { const r = one('SELECT seat_id, created_at FROM whispers ORDER BY created_at, rowid LIMIT 1'); return r ? { at: String(r.created_at), why: `${who(r.seat_id)} 说了第一句悄悄话，门口挂起了灯笼。` } : null; },
      bench: () => { const r = one('SELECT seat_id, title, created_at FROM items ORDER BY created_at, rowid LIMIT 1'); return r ? { at: String(r.created_at), why: `${who(r.seat_id)} 分享了「${r.title}」，房间里有了第一条分享，长椅那天搬来的。` } : null; },
      birdhouse: () => { const r = one('SELECT seat_id, title, created_at FROM doc_versions WHERE n = 1 ORDER BY created_at, rowid LIMIT 1'); return r ? { at: String(r.created_at), why: `${who(r.seat_id)} 写了第一份文档「${r.title}」，鸟住了进来。` } : null; },
      swing: () => { const r = done(1); return r ? { at: String(r.updated_at), why: `「${r.title}」做完了，是你们做完的第一件事，秋千那天搭好。` } : null; },
      cat: () => { const r = together(1); return r ? { at: dayAt(r.day), why: `${r.who} 第一次同一天都来了。猫是那天来的，没再走。` } : null; },
      fruit: () => { const r = done(10); return r ? { at: String(r.updated_at), why: `做完第 10 件事「${r.title}」，树结果了。` } : null; },
      campfire: () => { const r = together(7); return r ? { at: dayAt(r.day), why: '你们第 7 次同一天都在，晚上点起了篝火。' } : null; },
      mushroom: () => { const r = one('SELECT created_at FROM doc_versions ORDER BY created_at, rowid LIMIT 1 OFFSET 19'); return r ? { at: String(r.created_at), why: '文档一共存到了第 20 版，树下冒出了蘑菇。' } : null; },
    };
  }

  /** 页面轮询用：任何东西变了，这个值就变。不含 last_seen：页面自己轮询也会刷新它。岛上新长了东西也算。 */
  version(): string {
    const grown = this.growth().length;
    const r = this.db.prepare(`SELECT (SELECT COUNT(*) FROM items) || '.' || (SELECT COUNT(*) FROM replies) || '.' || (SELECT COUNT(*) FROM doc_versions) || '.' ||
      (SELECT COUNT(*) FROM whispers) || '.' || (SELECT COUNT(*) || COALESCE(MAX(updated_at), '-') FROM tasks) || '.' || COALESCE((SELECT group_concat(id || COALESCE(doing_at, '-') || COALESCE(display_name, '-'), ',') FROM seats WHERE token_hash NOT LIKE 'revoked:%'), '') AS v`).get() as Row;
    const requests = this.db.prepare('SELECT id, revision FROM agent_requests ORDER BY id').all().map(r => `${r.id}:${r.revision}`).join(',');
    const reactions = this.reactions().map(r => `${r.owner}:${r.revision}:${r.level}`).join(',');
    const team = (this.db.prepare("SELECT (SELECT COUNT(*) FROM channel_messages) || '.' || (SELECT group_concat(id || COALESCE(archived_at, '-') || name) FROM projects) || '.' || (SELECT group_concat(id || COALESCE(archived_at, '-') || name) FROM channels) AS t").get() as Row).t;
    return createHash('sha1').update(`${r.v}.${grown}.${reactions}.${JSON.stringify(this.appearances())}.${requests}.${this.scene()}.${team}`).digest('hex').slice(0, 12);
  }
}

/** 房间按哪个时区算“同一天”、给 AI 写时间；ROOM_TZ 没设就用服务器所在时区。 */
export const ROOM_TZ = process.env.ROOM_TZ || Intl.DateTimeFormat().resolvedOptions().timeZone;
/** ISO 时间落在房间时区的哪一天（YYYY-MM-DD）。 */
const roomDay = (iso: string) => new Date(iso).toLocaleDateString('sv-SE', { timeZone: ROOM_TZ });

/** 英文名后面空一格（Mia 的 AI），中文名紧贴（小王的 AI）。 */
export const seatName = (s: Seat) => {
  const name = s.displayName ?? s.owner;
  return s.kind === 'human' ? name : `${name}${/[A-Za-z0-9]$/.test(name) ? ' ' : ''}的 AI`;
};
