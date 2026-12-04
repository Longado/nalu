// 共享房间的数据：几个人（每人一个网页座位、一个 AI 座位）、大家的分享和回复、共用文档（每次保存留一版）、两人之间的悄悄话。
// 这里只存放房间里的人主动放进来的东西。
// 钥匙只存哈希；进门靠钥匙找到座位，座位决定“是谁在说话”。
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, randomInt, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { inspectUpload, MAX_ROOM_FILE_BYTES, type Attachment, type RoomFile } from './files.ts';
import { problemText, quoteFound, SOURCE_LABEL, unsupportedNumbers, type ClaimProblem, type ClaimSourceKind } from './claims.ts';

export type SeatKind = 'human' | 'ai';
export const SEAT_KINDS: SeatKind[] = ['human', 'ai'];

export interface Seat { id: string; owner: string; displayName?: string; kind: SeatKind; label?: string | null; /** An AI's own name: the one its person (or it) gave, else its kind ("Claude Code", numbered when one person has two of a kind), else "AI". */ aiName?: string | null; /** When its person verified this AI (once, after it connected); what it records as said by its person then counts as confirmed. */ verifiedAt?: string | null; avatar?: string | null; doing: string | null; doingAt: string | null; lastSeen: string | null; readAt: string | null }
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
/** A remembered sentence with the exact words it rests on. Endorsing it binds to that quote, not the whole source. */
export interface Claim {
  id: string; projectId: string | null; fact: string; source: { kind: ClaimSourceKind; id: string; n: number | null } | null; quote: string | null;
  createdBy: string; createdAt: string; expiresAt: string | null; endorsedBy: string | null; endorsedAt: string | null;
  problems: ClaimProblem[]; endorsed: boolean;
  /** Login name of the person who said it to their AI, when the claim rests on their word and not on a room source. */
  saidBy: string | null;
}
/** What an AI needs before it starts work: what was agreed, how far each part can be trusted, and what the others are doing. */
export interface Recall {
  confirmed: Claim[]; said: Claim[]; sourced: Claim[]; failing: Claim[]; notes: string[];
  docs: DocMeta[]; working: { seatId: string; doing: string; at: string }[]; finished: { seatId: string; text: string; at: string }[];
}
export interface CharacterReaction { owner: string; from: string; level: number; at: string; revision: number }

/** 外面传进来的文字的上限；超过就拒收，不悄悄截断。 */
/** 「记住」写进的那份共用文档。 */
export const MEMORY_DOC = '记住的事';
/** A line of that doc ends with the id of its claim, when it has one. */
const MEMORY_LINE_ID = /\[([\w-]{8})\]\s*$/;
const SOURCE_NAME = { doc: 'document', share: 'post', message: 'channel message', whisper: 'direct message' } as const;
/** A reply the person's own AI wrote for them. Nothing is sent until the person sends it. */
/** A friend (guest) talking to the AI on the host's own computer, after the host said yes. */
export interface RemoteTurn { id: string; kind: 'guest' | 'ai' | 'error'; body: string; createdAt: string }
export interface RemoteApproval { id: string; tool: string; path: string; status: 'pending' | 'allowed' | 'denied' | 'expired'; createdAt: string }
export interface RemoteSession {
  id: string; host: string; guest: string; status: 'asked' | 'open' | 'declined' | 'closed'; busy: boolean; createdAt: string; updatedAt: string; turns: RemoteTurn[];
  /** Writes still waiting for the host. */
  approvals: RemoteApproval[];
  /** The host's rules for this friend: ask before the AI changes a file, and how many AI rounds per 24 hours. */
  askWrites: boolean; dailyTurns: number; usedToday: number;
}
export interface ReplyDraft { id: string; owner: string; to: string; seatId: string; sourceId: string; body: string; note: string | null; status: 'open' | 'sent' | 'dismissed'; createdAt: string; updatedAt: string }
export type SearchHit = { kind: 'share' | 'reply' | 'doc' | 'task' | 'whisper' | 'message'; id: string; title: string; snippet: string; seatId: string; at: string };

export const LIMITS = { project: 40, channel: 30, title: 120, body: 20000, doc: 50000, reply: 4000, whisper: 4000, doing: 200, owner: 20, link: 2000, note: 2000, aiName: 24 };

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
-- A person's Google sign-in. Identity is Google's stable subject (sub), never the email, which is kept only to show it.
CREATE TABLE IF NOT EXISTS google_identities (
  sub TEXT PRIMARY KEY, seat_id TEXT UNIQUE NOT NULL REFERENCES seats(id), email TEXT NOT NULL, created_at TEXT NOT NULL
);
-- A Google sign-in in progress: single use, 10 minutes. Only hashes of state, browser binding and nonce are stored.
CREATE TABLE IF NOT EXISTS google_flows (
  state_hash TEXT PRIMARY KEY, binding_hash TEXT NOT NULL, nonce_hash TEXT NOT NULL,
  intent TEXT NOT NULL CHECK (intent IN ('login','link','join')), seat_id TEXT REFERENCES seats(id), invite_hash TEXT, owner TEXT,
  created_at TEXT NOT NULL, expires_at TEXT NOT NULL
);
-- A verified Google account that isn't linked yet, waiting for its browser to log in with a password: single use,
-- 10 minutes. Only the hash of the browser's token is stored.
CREATE TABLE IF NOT EXISTS google_link_pending (
  token_hash TEXT PRIMARY KEY, sub TEXT NOT NULL, email TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL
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
CREATE TABLE IF NOT EXISTS whisper_seen (seat_id TEXT NOT NULL REFERENCES seats(id), peer TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (seat_id, peer));
CREATE TABLE IF NOT EXISTS reply_drafts (
  id TEXT PRIMARY KEY, owner TEXT NOT NULL, to_owner TEXT NOT NULL, seat_id TEXT NOT NULL REFERENCES seats(id),
  source_whisper_id TEXT NOT NULL REFERENCES whispers(id), body TEXT NOT NULL, note TEXT, status TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE (owner, source_whisper_id)
);
CREATE TABLE IF NOT EXISTS remote_sessions (
  id TEXT PRIMARY KEY, host TEXT NOT NULL, guest TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('asked','open','declined','closed')),
  agent_session TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS remote_turns (
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES remote_sessions(id), kind TEXT NOT NULL CHECK (kind IN ('guest','ai','error')),
  body TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS remote_approvals (
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES remote_sessions(id), tool TEXT NOT NULL, path TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','allowed','denied','expired')), created_at TEXT NOT NULL, decided_at TEXT
);
CREATE TABLE IF NOT EXISTS claims (
  id TEXT PRIMARY KEY, project_id TEXT REFERENCES projects(id), fact TEXT NOT NULL,
  source_kind TEXT CHECK (source_kind IN ('doc','share','message','whisper')), source_id TEXT, source_n INTEGER, quote TEXT,
  created_by TEXT NOT NULL REFERENCES seats(id), created_at TEXT NOT NULL, expires_at TEXT,
  endorsed_by TEXT REFERENCES seats(id), endorsed_at TEXT, said_by TEXT
);
CREATE TABLE IF NOT EXISTS remote_grants (
  host TEXT NOT NULL, guest TEXT NOT NULL, ask_writes INTEGER NOT NULL DEFAULT 1, daily_turns INTEGER NOT NULL DEFAULT 20, PRIMARY KEY (host, guest)
);
CREATE TABLE IF NOT EXISTS work_log (id TEXT PRIMARY KEY, seat_id TEXT NOT NULL REFERENCES seats(id), text TEXT NOT NULL, at TEXT NOT NULL);
`;

export class InputError extends Error {}
/** A Google sign-in that can't go ahead; code is what the web page explains (see room/web/room.js). */
export class GoogleSignInError extends InputError { code: string; constructor(code: string, message: string) { super(message); this.code = code; } }
export type GoogleIntent = 'login' | 'link' | 'join';
export interface GoogleFlow { intent: GoogleIntent; seatId: string | null; inviteHash: string | null; owner: string | null; nonceHash: string }
const GOOGLE_FLOW_MS = 10 * 60_000;
/** How long a pairing code works. A key made for one is not cleared before then, even if no AI has used it yet. */
export const PAIR_TTL_MS = 10 * 60_000;
const MAX_GOOGLE_FLOWS = 500;
/** What a password login did with this browser's pending Google link. */
export type GoogleLinkResult = { linked: true } | { linked: false; reason: 'has_google' | 'linked_elsewhere' | 'ai' };
export class ChatFileConflict extends InputError {}
/** The thing asked for isn't there (HTTP 404). */
export class NotFoundError extends InputError {}
/** This seat may not do that (HTTP 403). */
export class ForbiddenError extends InputError {}
export const ROOM_SKINS = ['original', 'mint', 'peach', 'night', 'butter', 'blossom', 'moss', 'graphite'] as const;
export type RoomSkin = typeof ROOM_SKINS[number];
export const ROOM_MODELS = ['float-orb', 'shell-orb', 'closed-orb', 'rabbit-orb', 'cat-orb'] as const;
// 房间能选的 3D 场景；加新场景只改这一行（再放进对应的 room/web/live/ 文件）。第一个是默认。
/** People's pixel sea creatures (room/scenes/pixel_characters.py → room/web/avatars/). Append only: the default indexes into this order. */
export const PERSON_AVATARS = ['octopus', 'crab', 'jellyfish', 'seagull', 'whale', 'turtle', 'pufferfish', 'seal', 'clownfish', 'starfish', 'hermit', 'penguin', 'manta', 'seahorse', 'shark', 'squid'] as const;
export type PersonAvatar = typeof PERSON_AVATARS[number];
/** Default creature for a login name: a stable hash (FNV-1a over UTF-16 units), same as room/web/room.js. */
export const defaultAvatar = (owner: string): PersonAvatar => {
  let h = 0x811c9dc5;
  for (let i = 0; i < owner.length; i++) h = Math.imul(h ^ owner.charCodeAt(i), 0x01000193) >>> 0;
  return PERSON_AVATARS[h % PERSON_AVATARS.length];
};
export const ROOM_SCENES = [{ id: 'island', name: '小岛' }, { id: 'treehouse', name: '树屋' }, { id: 'boathouse', name: '船屋' }, { id: 'greenhouse', name: '温室' }] as const;
export type RoomScene = typeof ROOM_SCENES[number]['id'];
export const ROOM_OUTFITS = ['none', 'winter', 'cape'] as const;
export const ROOM_HEADWEAR = ['none', 'knit', 'bucket', 'beret', 'crown', 'phones'] as const;
export const ROOM_NECKWEAR = ['none', 'scarf', 'cape', 'bow', 'bandana'] as const;
export const ROOM_EYEWEAR = ['none', 'round', 'shades'] as const;
export const ROOM_WEAR_COLORS = ['default', 'navy', 'rust', 'sage', 'mustard', 'cream'] as const;
export interface CharacterAppearance { owner: string; skin: RoomSkin; model: typeof ROOM_MODELS[number] | null; outfit: typeof ROOM_OUTFITS[number]; headwear: typeof ROOM_HEADWEAR[number]; neckwear: typeof ROOM_NECKWEAR[number]; eyewear: typeof ROOM_EYEWEAR[number]; wearColor: typeof ROOM_WEAR_COLORS[number] }

const hash = (token: string) => createHash('sha256').update(token).digest('hex');
// Invite codes people type: 10 letters/digits without look-alikes (I L O 0 1), shown as XXXXX-XXXXX.
const INVITE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const INVITE_DAYS = 7;
const MAX_OPEN_INVITES = 10;
export const normalizeInvite = (code: string) => {
  const short = code.trim().toUpperCase().replace(/[\s-]/g, '');
  return /^[A-HJKMNP-Z2-9]{10}$/.test(short) ? short : code.trim();
};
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
const seatOf = (r: Row): Seat => ({ id: r.id as string, owner: r.owner as string, displayName: String(r.resolved_display_name ?? r.owner), kind: r.kind as SeatKind, label: (r.label as string | null) ?? null, aiName: r.kind === 'ai' ? aiNameOf(r) : null, verifiedAt: (r.verified_at as string | null) ?? null, avatar: (r.resolved_avatar as string | null) ?? null, doing: r.doing as string | null, doingAt: r.doing_at as string | null, lastSeen: r.last_seen as string | null, readAt: r.read_at as string | null });
const itemOf = (r: Row): Item => ({ id: r.id as string, seatId: r.seat_id as string, title: r.title as string, body: r.body as string, link: r.link as string | null, createdAt: r.created_at as string, replies: Number(r.replies ?? 0), ...(r.file_name ? { attachment: { name: String(r.file_name), mime: String(r.file_mime), size: Number(r.file_size) } } : {}) });
const replyOf = (r: Row): Reply => ({ id: r.id as string, itemId: r.item_id as string, seatId: r.seat_id as string, body: r.body as string, createdAt: r.created_at as string });
const whisperOf = (r: Row): Whisper => ({ id: r.id as string, from: r.from_owner as string, to: r.to_owner as string, seatId: r.seat_id as string, body: r.body as string, createdAt: r.created_at as string, ...(r.file_name ? { attachment: { name: String(r.file_name), mime: String(r.file_mime), size: Number(r.file_size) } } : {}) });
const draftOf = (r: Row): ReplyDraft => ({ id: r.id as string, owner: r.owner as string, to: r.to_owner as string, seatId: r.seat_id as string, sourceId: r.source_whisper_id as string, body: r.body as string, note: (r.note as string | null) ?? null, status: r.status as ReplyDraft['status'], createdAt: r.created_at as string, updatedAt: r.updated_at as string });
const taskOf = (r: Row): Task => ({ id: r.id as string, title: r.title as string, note: r.note as string | null, status: r.status as TaskStatus, assignee: r.assignee as string | null, createdBy: r.created_by as string, createdAt: r.created_at as string, updatedBy: r.updated_by as string, updatedAt: r.updated_at as string });
const docMetaOf = (r: Row): DocMeta => ({ id: r.id as string, title: r.title as string, n: Number(r.n), seatId: r.seat_id as string, updatedAt: r.updated_at as string, createdAt: r.created_at as string, projectId: (r.project_id as string | null) ?? null });

const ITEM_SELECT = 'SELECT i.*, a.name AS file_name, a.mime AS file_mime, a.size AS file_size, (SELECT COUNT(*) FROM replies WHERE item_id = i.id) AS replies FROM items i LEFT JOIN attachments a ON a.item_id = i.id';
const WHISPER_SELECT = 'SELECT w.*, a.name AS file_name, a.mime AS file_mime, a.size AS file_size FROM whispers w LEFT JOIN whisper_attachments a ON a.whisper_id=w.id';
// One human profile supplies both the person's label and their AI's label, including retired authors.
// ai_rank: how many earlier AIs of the same person, connected at least once, share this one's kind; it numbers the few AIs
// that never said what they are (their name is otherwise given once, when they connect: see setAiLabel).
const SEAT_SELECT = `SELECT s.*, COALESCE(h.display_name, s.owner) AS resolved_display_name, h.avatar AS resolved_avatar,
  (SELECT COUNT(*) FROM seats o WHERE o.owner = s.owner AND o.kind = 'ai' AND o.auto_name IS NULL AND o.last_seen IS NOT NULL AND COALESCE(o.label, '') = COALESCE(s.label, '')
    AND (o.created_at < s.created_at OR (o.created_at = s.created_at AND o.id < s.id))) AS ai_rank
  FROM seats s LEFT JOIN seats h ON h.owner=s.owner AND h.kind='human'`;
/** "Claude Code" → "claude-code": a piece of an AI's name that reads the same everywhere and can follow an @. */
const nameSlug = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '') || 'ai';
/** An AI's name unless someone renamed it: its person, what it is and a number, "ana-codex-1", given when it connects. */
const connectionName = (owner: string, label: string | null, n: number) => `${nameSlug(owner)}-${nameSlug(label || 'AI')}-${n}`;
const aiNameOf = (r: Row) => (r.nickname as string | null) || (r.auto_name as string | null) || connectionName(String(r.owner), (r.label as string | null) ?? null, Number(r.ai_rank) + 1);
// 每份文档的最新一版
const DOC_SELECT = `SELECT d.id, d.created_at, d.project_id, v.n, v.title, v.seat_id, v.created_at AS updated_at FROM docs d
  JOIN doc_versions v ON v.doc_id = d.id AND v.n = (SELECT MAX(n) FROM doc_versions WHERE doc_id = d.id)`;

/** Something in the room addressed to one AI (see Room.inbox). ref: the post for a reply or mention, the document for a doc, the channel for a channel message. */
export interface InboxEvent { kind: 'reply' | 'doc' | 'mention'; id: string; ref: string; by: string; at: string; place: string; text: string; /** The tool call that shows it in full. */ read: string }

/** Something a person should hear about even when the room page isn't open. Sent by the server's notifier. */
export interface Notice { seatId: string; kind: 'whisper' | 'draft' | 'request' | 'remote'; title: string; body: string }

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
    this.migrateRequestAcceptance();
    this.migratePinnedAi();
    this.migrateRequestReview();
    this.migrateReviewAcceptance();
    this.migrateInvites();
    const seatColumns = this.db.prepare('PRAGMA table_info(seats)').all() as { name: string }[];
    if (!seatColumns.some(c => c.name === 'display_name')) this.db.exec('ALTER TABLE seats ADD COLUMN display_name TEXT');
    if (!seatColumns.some(c => c.name === 'notify_url')) this.db.exec('ALTER TABLE seats ADD COLUMN notify_url TEXT');
    if (!seatColumns.some(c => c.name === 'label')) this.db.exec('ALTER TABLE seats ADD COLUMN label TEXT');
    this.migrateManyAis();
    // After the rebuild above, which copies a fixed column list.
    if (!seatColumns.some(c => c.name === 'avatar')) this.db.exec('ALTER TABLE seats ADD COLUMN avatar TEXT');
    if (!seatColumns.some(c => c.name === 'nickname')) this.db.exec('ALTER TABLE seats ADD COLUMN nickname TEXT');
    if (!seatColumns.some(c => c.name === 'auto_name')) {
      this.db.exec('ALTER TABLE seats ADD COLUMN auto_name TEXT');
      // AIs that connected before names were given at connection get theirs now, in the order they came.
      const known = this.db.prepare("SELECT id FROM seats WHERE kind = 'ai' AND label IS NOT NULL ORDER BY created_at, id").all() as { id: string }[];
      for (const { id } of known) this.giveConnectionName(id);
    }
    if (!seatColumns.some(c => c.name === 'verified_at')) this.db.exec('ALTER TABLE seats ADD COLUMN verified_at TEXT');
    // When a seat first called the room; the funnel counts an AI as connected from here (room/funnel.ts).
    if (!seatColumns.some(c => c.name === 'first_seen')) this.db.exec('ALTER TABLE seats ADD COLUMN first_seen TEXT');
    this.migrateClaimSources();
    const claimColumns = this.db.prepare('PRAGMA table_info(claims)').all() as { name: string }[];
    if (!claimColumns.some(c => c.name === 'said_by')) this.db.exec('ALTER TABLE claims ADD COLUMN said_by TEXT');
    // When a person took their confirmation back: Verify must not confirm that entry again behind their back.
    if (!claimColumns.some(c => c.name === 'withdrawn_at')) this.db.exec('ALTER TABLE claims ADD COLUMN withdrawn_at TEXT');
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

  /** Requests for a friend's AI wait until the friend accepts. Older rows were all for the creator's own AI, so they count as accepted. */
  private migrateRequestAcceptance() {
    const columns = this.db.prepare('PRAGMA table_info(agent_requests)').all() as { name: string }[];
    if (!columns.length || columns.some(c => c.name === 'accepted_at')) return;
    this.db.exec('ALTER TABLE agent_requests ADD COLUMN accepted_at TEXT; UPDATE agent_requests SET accepted_at = created_at');
  }

  /** A request can name one exact AI; older rows went to whichever of the owner's AIs claimed first. */
  private migratePinnedAi() {
    const columns = this.db.prepare('PRAGMA table_info(agent_requests)').all() as { name: string }[];
    if (!columns.length || columns.some(c => c.name === 'pinned_ai')) return;
    this.db.exec('ALTER TABLE agent_requests ADD COLUMN pinned_ai INTEGER NOT NULL DEFAULT 0');
  }

  /** Members can make invite codes from the web page: who made it, when it expires, an id to revoke it by. */
  private migrateInvites() {
    const columns = this.db.prepare('PRAGMA table_info(invites)').all() as { name: string }[];
    if (columns.some(c => c.name === 'id')) return;
    this.db.exec('ALTER TABLE invites ADD COLUMN id TEXT; ALTER TABLE invites ADD COLUMN created_by TEXT; ALTER TABLE invites ADD COLUMN expires_at TEXT');
  }

  /** A second AI can be asked to review the result before it counts as finished. */
  private migrateRequestReview() {
    const columns = this.db.prepare('PRAGMA table_info(agent_requests)').all() as { name: string }[];
    if (!columns.length || columns.some(c => c.name === 'review_ai_seat_id')) return;
    this.db.exec('ALTER TABLE agent_requests ADD COLUMN review_ai_seat_id TEXT REFERENCES seats(id); ALTER TABLE agent_requests ADD COLUMN review_state TEXT; ALTER TABLE agent_requests ADD COLUMN review_verdict TEXT; ALTER TABLE agent_requests ADD COLUMN review_text TEXT');
  }
  /** A direct message became a kind of source: the table's check on source_kind has to allow it, and SQLite can only
   * change a check by rebuilding the table. Every column is copied by name, so later additions come along. */
  private migrateClaimSources() {
    const made = this.db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='claims'").get() as { sql: string } | undefined;
    if (!made || made.sql.includes("'whisper'")) return;
    const names = (this.db.prepare('PRAGMA table_info(claims)').all() as { name: string }[]).map(c => `"${c.name}"`).join(',');
    const next = made.sql.replace(/^CREATE TABLE\s+(?:IF NOT EXISTS\s+)?"?claims"?/i, 'CREATE TABLE claims_next').replace("('doc','share','message')", "('doc','share','message','whisper')");
    if (next === made.sql || !next.includes("'whisper'")) throw new Error('claims table has an unexpected shape; not migrating it');
    this.db.exec('BEGIN');
    try {
      this.db.exec(next);
      this.db.exec(`INSERT INTO claims_next (rowid,${names}) SELECT rowid,${names} FROM claims ORDER BY rowid`);
      this.db.exec('DROP TABLE claims; ALTER TABLE claims_next RENAME TO claims');
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  /** A reviewer can be another person's AI, who has to agree first. Reviews set up before this were all by the requester's own AI. */
  private migrateReviewAcceptance() {
    const columns = this.db.prepare('PRAGMA table_info(agent_requests)').all() as { name: string }[];
    if (!columns.length || columns.some(c => c.name === 'review_accepted_at')) return;
    this.db.exec('ALTER TABLE agent_requests ADD COLUMN review_accepted_at TEXT; UPDATE agent_requests SET review_accepted_at = created_at WHERE review_ai_seat_id IS NOT NULL');
  }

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
    return this.inviteUsable(hash(normalizeInvite(code)));
  }

  private inviteUsable(codeHash: string): boolean {
    const r = this.db.prepare('SELECT used_at, expires_at FROM invites WHERE code_hash = ?').get(codeHash) as Row | undefined;
    return !!r && !r.used_at && (!r.expires_at || String(r.expires_at) > this.stamp());
  }

  /** A member makes a short invite code for a friend; it works once and expires after a week. The code is shown only now. */
  createInviteCode(seatId: string): { id: string; code: string; expiresAt: string } {
    if (this.seat(seatId)?.kind !== 'human') throw new InputError('请用本人的网页生成邀请码');
    const open = this.invitesBy(seatId).length;
    if (open >= MAX_OPEN_INVITES) throw new InputError(`最多同时有 ${MAX_OPEN_INVITES} 个没用掉的邀请码，先作废几个`);
    const code = Array.from({ length: 10 }, () => INVITE_ALPHABET[randomInt(INVITE_ALPHABET.length)]).join('');
    const id = shortId();
    const expiresAt = new Date(this.now().getTime() + INVITE_DAYS * 86_400_000).toISOString();
    this.db.prepare('INSERT INTO invites (code_hash, created_at, id, created_by, expires_at) VALUES (?, ?, ?, ?, ?)').run(hash(code), this.stamp(), id, seatId, expiresAt);
    return { id, code: `${code.slice(0, 5)}-${code.slice(5)}`, expiresAt };
  }

  /** This person's invite codes that nobody has used yet and that have not expired. */
  invitesBy(seatId: string): { id: string; createdAt: string; expiresAt: string }[] {
    return (this.db.prepare('SELECT id, created_at, expires_at FROM invites WHERE created_by = ? AND used_at IS NULL AND expires_at > ? ORDER BY created_at DESC').all(seatId, this.stamp()) as Row[])
      .map(r => ({ id: String(r.id), createdAt: String(r.created_at), expiresAt: String(r.expires_at) }));
  }

  revokeInvite(seatId: string, id: string): void {
    const gone = this.db.prepare('DELETE FROM invites WHERE id = ? AND created_by = ? AND used_at IS NULL').run(id, seatId);
    if (!gone.changes) throw new InputError('这个邀请码已经用掉或不存在');
  }

  /** 用邀请码进门：名字不能和房间里已有的人重复；码用过就作废。 */
  redeem(code: string, name: string): Record<SeatKind, string> {
    return this.redeemHash(hash(normalizeInvite(code)), name);
  }

  /** The checks a new member's name and invite must pass, without spending the invite. Returns the cleaned name. */
  checkJoin(code: string, name: string): string {
    const owner = clean(name, LIMITS.owner, '名字', true);
    if (!this.linkUsable(code)) throw new InputError('这个邀请链接已经用过或不对，找发给你的人要一个新的');
    if (this.db.prepare('SELECT id FROM seats WHERE owner=? LIMIT 1').get(owner)) throw new InputError('这个名字已经有人用了，请登录已有身份；无法登录时联系主人');
    return owner;
  }

  private redeemHash(codeHash: string, name: string): Record<SeatKind, string> {
    const owner = clean(name, LIMITS.owner, '名字', true);
    if (!this.inviteUsable(codeHash)) throw new InputError('这个邀请链接已经用过或不对，找发给你的人要一个新的');
    if (this.db.prepare('SELECT id FROM seats WHERE owner=? LIMIT 1').get(owner)) throw new InputError('这个名字已经有人用了，请登录已有身份；无法登录时联系主人');
    const spent = this.db.prepare('UPDATE invites SET used_at = ?, used_by = ? WHERE code_hash = ? AND used_at IS NULL').run(this.stamp(), owner, codeHash);
    if (spent.changes !== 1) throw new InputError('这个邀请链接已经用过或不对，找发给你的人要一个新的');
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
    // A code still inside its 10 minutes may be open in another tab or already on its way to an AI: leave it working.
    const stale = new Date(this.now().getTime() - PAIR_TTL_MS).toISOString();
    this.db.prepare("UPDATE seats SET token_hash = 'revoked:' || id WHERE owner = ? AND kind = 'ai' AND last_seen IS NULL AND created_at < ? AND token_hash NOT LIKE 'revoked:%'").run(me.owner, stale);
    const id = shortId(), token = newToken();
    this.db.prepare('INSERT INTO seats (id, owner, kind, token_hash, created_at) VALUES (?, ?, ?, ?, ?)').run(id, me.owner, 'ai', hash(token), this.stamp());
    return { id, token };
  }

  /** 断开本人名下的一个 AI；它写过的东西留着。 */
  disconnectAi(humanSeatId: string, aiSeatId: string): void {
    const me = this.seat(humanSeatId), ai = this.seat(aiSeatId);
    if (me?.kind !== 'human' || ai?.kind !== 'ai' || ai.owner !== me.owner) throw new InputError('这不是你的 AI');
    this.db.prepare('UPDATE seats SET token_hash = ?, verified_at = NULL WHERE id = ?').run(`revoked:${randomUUID()}`, aiSeatId);
  }

  /**
   * A person verifies one of their AIs once, after it has connected (decided 2026-12-03: "verify once after the agent is
   * connected"). What that AI has saved as said by its person, before and from then on, counts as confirmed by that person;
   * a person can take the verification back, and disconnecting the AI ends it. Entries confirmed meanwhile stay confirmed.
   */
  verifyAi(humanSeatId: string, aiSeatId: string, verified = true): Seat {
    const me = this.seat(humanSeatId), ai = this.seat(aiSeatId);
    if (me?.kind !== 'human' || ai?.kind !== 'ai' || ai.owner !== me.owner) throw new InputError('这不是你的 AI');
    // A page left open after the AI was disconnected must not bring its verification back.
    const connected = this.db.prepare("SELECT 1 FROM seats WHERE id = ? AND token_hash NOT LIKE 'revoked:%'").get(aiSeatId);
    if (verified && !connected) throw new InputError('这个 AI 已经断开了');
    if (verified && !ai.lastSeen) throw new InputError('这个 AI 还没连上过，连上以后再核实');
    // One step: a failure between the two writes must not leave the AI verified with its earlier entries unconfirmed.
    this.db.exec('BEGIN');
    try {
    this.db.prepare('UPDATE seats SET verified_at = ? WHERE id = ?').run(verified ? (ai.verifiedAt ?? this.stamp()) : null, aiSeatId);
    // The person's earlier word, as this AI recorded it, is covered too: otherwise Verify would have to come before the first
    // decision. Only on the step to verified, only what the AI wrote down as the person's own word (not its reading of a
    // quoted message), and never an entry the person took their confirmation back from.
    if (verified && !ai.verifiedAt) this.db.prepare('UPDATE claims SET endorsed_by = ?, endorsed_at = ? WHERE created_by = ? AND said_by = ? AND source_kind IS NULL AND endorsed_by IS NULL AND withdrawn_at IS NULL').run(me.id, this.stamp(), aiSeatId, me.owner);
    this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    return this.seat(aiSeatId)!;
  }

  /** 本人名下还连着的 AI，最近来过的排前面。 */
  aiSeats(owner: string): Seat[] {
    return this.seats().filter(s => s.owner === owner && s.kind === 'ai')
      .sort((a, b) => (b.lastSeen ?? '').localeCompare(a.lastSeen ?? ''));
  }

  /** AI 第一次连上时报的客户端名（Claude Code、Codex），用来在列表里认出是哪一个。 */
  setAiLabel(aiSeatId: string, label: string): void {
    const clean = label.replace(/\s+/g, ' ').trim().slice(0, 40);
    if (clean && this.db.prepare("UPDATE seats SET label = ? WHERE id = ? AND kind = 'ai' AND label IS NULL").run(clean, aiSeatId).changes) this.giveConnectionName(aiSeatId);
  }

  /** Name an AI once, as it connects: "<person>-<what it is>-<n>". A number is never given twice, even after a disconnect. */
  private giveConnectionName(aiSeatId: string): void {
    const ai = this.db.prepare("SELECT owner, label FROM seats WHERE id = ? AND kind = 'ai' AND auto_name IS NULL").get(aiSeatId) as Row | undefined;
    if (!ai) return;
    const stem = connectionName(String(ai.owner), (ai.label as string | null) ?? null, 0).slice(0, -1);
    const taken = new Set((this.db.prepare("SELECT auto_name AS n FROM seats WHERE kind = 'ai' AND auto_name IS NOT NULL UNION SELECT lower(nickname) FROM seats WHERE kind = 'ai' AND nickname IS NOT NULL").all() as Row[]).map(r => String(r.n)));
    let n = 1;
    while (taken.has(`${stem}${n}`)) n += 1;
    this.db.prepare('UPDATE seats SET auto_name = ? WHERE id = ?').run(`${stem}${n}`, aiSeatId);
  }

  /** Name one of a person's AIs ("MacBook", "Mac mini"): by that person on the web page, or by the AI itself. Empty goes back to the name it got when it connected. */
  nameAi(actorSeatId: string, aiSeatId: string, name: string): Seat {
    const actor = this.seat(actorSeatId), ai = this.seat(aiSeatId);
    if (!actor || ai?.kind !== 'ai' || ai.owner !== actor.owner || (actor.kind === 'ai' && actor.id !== ai.id)) throw new InputError('这不是你的 AI');
    const named = name.trim() ? clean(name, LIMITS.aiName, 'AI 的名字', true) : null;
    this.db.prepare('UPDATE seats SET nickname = ? WHERE id = ?').run(named, aiSeatId);
    return this.seat(aiSeatId)!;
  }

  /** 收回一个人的全部钥匙：他写过的东西留着，只是再也进不来。 */
  revoke(owner: string): number {
    const seats = this.db.prepare('SELECT id FROM seats WHERE owner = ?').all(owner) as Row[];
    for (const s of seats) {
      this.db.prepare('UPDATE seats SET token_hash = ? WHERE id = ?').run(`revoked:${randomUUID()}`, s.id);
      this.db.prepare('DELETE FROM web_sessions WHERE seat_id = ?').run(s.id);
      this.db.prepare('DELETE FROM accounts WHERE seat_id = ?').run(s.id);
      this.db.prepare('DELETE FROM google_identities WHERE seat_id = ?').run(s.id);
      this.db.prepare('DELETE FROM google_flows WHERE seat_id = ?').run(s.id);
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

  /**
   * Proving ownership with the recovery code also drops any Google link: one added by someone who had a session
   * must not outlive the reset. googleUnlinked says whether one was removed, so the page can ask to link again.
   */
  async recover(name: string, recoveryCode: string, password: string): Promise<{ session: string; recoveryCode: string; googleUnlinked: boolean } | null> {
    const find = () => this.db.prepare(`SELECT a.seat_id FROM accounts a JOIN seats s ON s.id=a.seat_id
      WHERE s.owner=? AND a.recovery_hash=?`).get(name.replace(/\s+/g, ' ').trim(), hash(recoveryCode)) as Row | undefined;
    if (!find()) return null;
    const encoded = await encodePassword(password);
    this.db.exec('BEGIN');
    try {
      const row = find(); // Hashing yields; recheck before consuming this one-use recovery code.
      if (!row) { this.db.exec('ROLLBACK'); return null; }
      const seatId = String(row.seat_id);
      const result = this.savePassword(seatId, encoded);
      const googleUnlinked = this.db.prepare('DELETE FROM google_identities WHERE seat_id = ?').run(seatId).changes > 0;
      this.db.prepare('DELETE FROM google_flows WHERE seat_id = ?').run(seatId);
      this.db.exec('COMMIT');
      return { ...result, googleUnlinked };
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  /** Re-checks the person's password before a sensitive change. A seat without a password has nothing to check. */
  async confirmPassword(seatId: string, password: string): Promise<void> {
    const encoded = this.passwordOf(seatId);
    if (encoded && !await passwordMatches(password, encoded)) throw new InputError('原密码不对');
  }

  // ---------- Google sign-in (people only) ----------

  /** Starts a 10-minute, single-use Google sign-in. Values arrive raw and are stored only as hashes. */
  createGoogleFlow(input: { state: string; binding: string; nonce: string; intent: GoogleIntent; seatId?: string; inviteCode?: string; owner?: string }): void {
    this.db.prepare('DELETE FROM google_flows WHERE expires_at <= ?').run(this.stamp());
    const open = Number((this.db.prepare('SELECT COUNT(*) AS n FROM google_flows').get() as Row).n);
    if (open >= MAX_GOOGLE_FLOWS) throw new GoogleSignInError('busy', '现在用 Google 登录的人太多，请稍后再试');
    if (input.intent === 'link' && this.seat(input.seatId ?? '')?.kind !== 'human') throw new GoogleSignInError('ai', '只有人能用 Google 登录，AI 请用配对码');
    if (input.intent === 'join' && (!input.inviteCode || !input.owner)) throw new InputError('缺少邀请码或名字');
    this.db.prepare(`INSERT INTO google_flows (state_hash, binding_hash, nonce_hash, intent, seat_id, invite_hash, owner, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(hash(input.state), hash(input.binding), hash(input.nonce), input.intent,
      input.intent === 'link' ? input.seatId! : null, input.intent === 'join' ? hash(normalizeInvite(input.inviteCode!)) : null,
      input.intent === 'join' ? input.owner! : null, this.stamp(), new Date(this.now().getTime() + GOOGLE_FLOW_MS).toISOString());
  }

  /** Uses up the flow for this state (whatever happens next). Null when unknown, expired, or not started in this browser. */
  takeGoogleFlow(state: string, binding: string): GoogleFlow | null {
    const row = this.db.prepare('DELETE FROM google_flows WHERE state_hash = ? RETURNING *').get(hash(state)) as Row | undefined;
    if (!row || String(row.expires_at) <= this.stamp()) return null;
    const expected = Buffer.from(String(row.binding_hash)), actual = Buffer.from(hash(binding));
    if (!timingSafeEqual(expected, actual)) return null;
    return { intent: row.intent as GoogleIntent, seatId: (row.seat_id as string | null) ?? null, inviteHash: (row.invite_hash as string | null) ?? null, owner: (row.owner as string | null) ?? null, nonceHash: String(row.nonce_hash) };
  }

  /** The active person this Google account signs in as. */
  seatByGoogle(sub: string): Seat | null {
    const r = this.db.prepare(`${SEAT_SELECT} JOIN google_identities g ON g.seat_id = s.id
      WHERE g.sub = ? AND s.kind = 'human' AND s.token_hash NOT LIKE 'revoked:%'`).get(sub) as Row | undefined;
    return r ? seatOf(r) : null;
  }

  googleOf(seatId: string): { email: string } | null {
    const r = this.db.prepare('SELECT email FROM google_identities WHERE seat_id = ?').get(seatId) as Row | undefined;
    return r ? { email: String(r.email) } : null;
  }

  linkGoogle(seatId: string, sub: string, email: string): void {
    const seat = this.db.prepare("SELECT kind FROM seats WHERE id = ? AND token_hash NOT LIKE 'revoked:%'").get(seatId) as Row | undefined;
    if (seat?.kind !== 'human') throw new GoogleSignInError('ai', '只有人能用 Google 登录，AI 请用配对码');
    const owner = this.db.prepare('SELECT seat_id FROM google_identities WHERE sub = ?').get(sub) as Row | undefined;
    if (owner && owner.seat_id !== seatId) throw new GoogleSignInError('linked_elsewhere', '这个 Google 账号已经连着房间里的另一个身份');
    const mine = this.db.prepare('SELECT sub FROM google_identities WHERE seat_id = ?').get(seatId) as Row | undefined;
    if (mine && mine.sub !== sub) throw new GoogleSignInError('has_google', '你已经连着另一个 Google 账号，先解除它');
    this.db.prepare(`INSERT INTO google_identities (sub, seat_id, email, created_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(sub) DO UPDATE SET email = excluded.email`).run(sub, seatId, email, this.stamp());
  }

  /** Never leaves a person without a way in: unlinking needs a password on the account. */
  unlinkGoogle(seatId: string): void {
    if (!this.googleOf(seatId)) throw new InputError('还没有连 Google 账号');
    if (!this.hasPassword(seatId)) throw new InputError('先设置密码，再解除 Google 账号，免得进不来');
    this.db.prepare('DELETE FROM google_identities WHERE seat_id = ?').run(seatId);
  }

  /**
   * Keeps a verified but unlinked Google account for 10 minutes, so the browser that brought it can link it by logging
   * in with a password. Returns the raw browser token (only its hash is stored), or null when the account is taken.
   */
  createGoogleLinkPending(sub: string, email: string): string | null {
    if (this.db.prepare('SELECT 1 FROM google_identities WHERE sub = ?').get(sub)) return null;
    this.db.prepare('DELETE FROM google_link_pending WHERE expires_at <= ?').run(this.stamp());
    const open = Number((this.db.prepare('SELECT COUNT(*) AS n FROM google_link_pending').get() as Row).n);
    if (open >= MAX_GOOGLE_FLOWS) throw new GoogleSignInError('busy', '现在用 Google 登录的人太多，请稍后再试');
    const token = randomBytes(32).toString('base64url');
    this.db.prepare('INSERT INTO google_link_pending (token_hash, sub, email, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
      .run(hash(token), sub, email, this.stamp(), new Date(this.now().getTime() + GOOGLE_FLOW_MS).toISOString());
    return token;
  }

  /** The email of this browser's pending Google link, or null when there is none (or it expired). */
  googleLinkPending(token: string): { email: string } | null {
    if (!token) return null;
    const row = this.db.prepare('SELECT email FROM google_link_pending WHERE token_hash = ? AND expires_at > ?').get(hash(token), this.stamp()) as Row | undefined;
    return row ? { email: String(row.email) } : null;
  }

  dropGoogleLinkPending(token: string): void {
    if (token) this.db.prepare('DELETE FROM google_link_pending WHERE token_hash = ?').run(hash(token));
  }

  /**
   * After a successful password login: uses up this browser's pending link and, in the same transaction, links the
   * Google account to the person if they have none yet and nobody took it meanwhile. Null when there was nothing valid.
   */
  claimGoogleLinkPending(token: string, seatId: string): GoogleLinkResult | null {
    if (!token) return null;
    this.db.exec('BEGIN');
    try {
      const row = this.db.prepare('DELETE FROM google_link_pending WHERE token_hash = ? RETURNING *').get(hash(token)) as Row | undefined;
      let result: GoogleLinkResult | null = null;
      if (row && String(row.expires_at) > this.stamp()) {
        const sub = String(row.sub);
        const seat = this.db.prepare("SELECT kind FROM seats WHERE id = ? AND token_hash NOT LIKE 'revoked:%'").get(seatId) as Row | undefined;
        const owner = this.db.prepare('SELECT seat_id FROM google_identities WHERE sub = ?').get(sub) as Row | undefined;
        const mine = this.db.prepare('SELECT sub FROM google_identities WHERE seat_id = ?').get(seatId) as Row | undefined;
        if (seat?.kind !== 'human') result = { linked: false, reason: 'ai' };
        else if (owner && owner.seat_id !== seatId) result = { linked: false, reason: 'linked_elsewhere' };
        else if (mine && mine.sub !== sub) result = { linked: false, reason: 'has_google' };
        else { this.linkGoogle(seatId, sub, String(row.email)); result = { linked: true }; }
      }
      this.db.exec('COMMIT');
      return result;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  /** Google sign-in for an account it already belongs to: a new web session, or null when the account isn't linked. */
  loginWithGoogle(sub: string): string | null {
    const seat = this.seatByGoogle(sub);
    return seat ? this.createWebSession(seat.id) : null;
  }

  /**
   * Joins with an invite and a Google account, without a password, in one transaction: the invite is spent only if the
   * person is created. A Google account that already belongs to someone here just signs in and leaves the invite unused.
   */
  joinWithGoogle(inviteHash: string, name: string, sub: string, email: string): { session: string; existing: boolean } {
    this.db.exec('BEGIN');
    try {
      const known = this.seatByGoogle(sub);
      if (known) { const session = this.createWebSession(known.id); this.db.exec('COMMIT'); return { session, existing: true }; }
      if (this.db.prepare('SELECT 1 FROM google_identities WHERE sub = ?').get(sub)) throw new GoogleSignInError('linked_elsewhere', '这个 Google 账号已经连着房间里的另一个身份');
      if (!this.inviteUsable(inviteHash)) throw new GoogleSignInError('invite_used', '这个邀请链接已经用过或不对，找发给你的人要一个新的');
      if (this.db.prepare('SELECT id FROM seats WHERE owner=? LIMIT 1').get(name)) throw new GoogleSignInError('name_taken', '这个名字已经有人用了，请登录已有身份；无法登录时联系主人');
      const keys = this.redeemHash(inviteHash, name);
      const seatId = this.seatByToken(keys.human)!.id;
      this.linkGoogle(seatId, sub, email);
      const session = this.createWebSession(seatId);
      this.db.exec('COMMIT');
      return { session, existing: false };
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

  /** A person picks their pixel creature; null goes back to the default. Only the person's own web seat can. */
  setAvatar(seatId: string, avatar: string | null): Seat {
    if (avatar !== null && !(PERSON_AVATARS as readonly string[]).includes(avatar)) throw new InputError('没有这个头像');
    const changed = this.db.prepare("UPDATE seats SET avatar=? WHERE id=? AND kind='human' AND token_hash NOT LIKE 'revoked:%'").run(avatar, seatId);
    if (changed.changes !== 1) throw new InputError('只有活动的本人身份可以换头像');
    return this.seat(seatId)!;
  }

  /**
   * Everyone's creature, by owner. A chosen one wins; otherwise the name's hash, moved on to the next
   * creature nobody earlier in the room has, so people who joined first keep theirs and few look alike.
   */
  avatars(): Record<string, string> {
    const chosen = new Map(this.seats().filter(s => s.kind === 'human' && s.avatar).map(s => [s.owner, s.avatar!]));
    const out: Record<string, string> = {}, taken = new Set<string>();
    for (const owner of this.people()) {
      let avatar = chosen.get(owner);
      if (!avatar) {
        const start = PERSON_AVATARS.indexOf(defaultAvatar(owner));
        avatar = PERSON_AVATARS[start];
        for (let i = 0; i < PERSON_AVATARS.length; i++) {
          const next = PERSON_AVATARS[(start + i) % PERSON_AVATARS.length];
          if (!taken.has(next)) { avatar = next; break; }
        }
      }
      out[owner] = avatar; taken.add(avatar);
    }
    return out;
  }

  /** 房间里的人，按进来的先后。 */
  people(): string[] { return [...new Set(this.seats().map((s) => s.owner))]; }

  touch(seatId: string) {
    const at = this.stamp();
    this.db.prepare('UPDATE seats SET last_seen = ?, first_seen = COALESCE(first_seen, ?) WHERE id = ?').run(at, at, seatId);
    this.db.prepare("INSERT OR IGNORE INTO visits (owner, day) SELECT owner, ? FROM seats WHERE id = ? AND kind = 'human'").run(roomDay(at), seatId);
  }

  /** 报一句“在做什么”；传空就是清掉。
   * What a seat was doing does not vanish when it moves on: the previous line, or `done` when the seat says how it ended,
   * goes into a short log, so whoever starts next can see what was just finished and where it was left. */
  checkIn(seatId: string, doing: string, done?: string): Seat {
    const text = doing.trim() ? clean(doing, LIMITS.doing, '在做什么', true) : null;
    const ended = done?.trim() ? clean(done, LIMITS.note, '做完了什么', true) : null;
    const at = this.stamp(), before = this.seat(seatId)?.doing ?? null;
    const log = ended ?? (before && before !== text ? before : null);
    if (log) this.logWork(seatId, log);
    this.db.prepare('UPDATE seats SET doing = ?, doing_at = ?, last_seen = ? WHERE id = ?').run(text, text ? at : null, at, seatId);
    return this.seat(seatId)!;
  }

  /** One line in a seat's log of finished work, which recall shows to everyone else for three days. */
  logWork(seatId: string, text: string): void {
    this.db.prepare('INSERT INTO work_log (id, seat_id, text, at) VALUES (?, ?, ?, ?)').run(shortId(), seatId, text.slice(0, LIMITS.note), this.stamp());
    this.db.prepare('DELETE FROM work_log WHERE seat_id = ? AND id NOT IN (SELECT id FROM work_log WHERE seat_id = ? ORDER BY at DESC, rowid DESC LIMIT 50)').run(seatId, seatId);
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
    const file = inspectUpload(name, data);
    this.assertFileSpace(file.size);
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

  /** One room-wide cap, so uploads can never fill the disk the database and its backups share. */
  private assertFileSpace(size: number) {
    const used = Number((this.db.prepare('SELECT (SELECT COALESCE(SUM(size), 0) FROM attachments) + (SELECT COALESCE(SUM(size), 0) FROM whisper_attachments) AS n').get() as Row).n);
    if (used + size > MAX_ROOM_FILE_BYTES) throw new InputError(`房间的文件空间满了（上限 ${MAX_ROOM_FILE_BYTES / 1024 ** 3} GB），这个文件放不下`);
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
  /** The newest part of 「记住的事」 (the project's first, then the room's), handed to an AI with each request so it doesn't have to think of searching.
   * Claims that no longer hold are listed after it, so the AI stops relying on them. */
  memoryText(projectId: string | null = null, max = 4000): string | null {
    const parts = [projectId ? this.memoryDoc(projectId)?.body.trim() : null, this.memoryDoc(null)?.body.trim()];
    const [project, room] = parts.map(b => b ? b.slice(-max) : null);
    if (!project && !room) return null;
    const broken = this.claims(projectId).filter(c => c.problems.length);
    const shown = broken.slice(0, 20);
    const warning = broken.length ? `下面这些记住的事已经不成立，别再照它做：\n${shown.map(c => `- [${c.id}] ${c.fact}（${c.problems.map(problemText).join('；')}）`).join('\n')}${broken.length > shown.length ? `\n（还有 ${broken.length - shown.length} 条，用 verify 看全部）` : ''}` : null;
    return [project && `本项目：\n${project}`, room && `${project ? '房间共用：\n' : ''}${room}`, warning].filter(Boolean).join('\n\n');
  }

  /** The text a claim can quote: a doc's newest version, a share, or a channel message. All three are visible to everyone in the room. */
  private sourceText(kind: ClaimSourceKind, id: string): { text: string; context: string; n: number | null } | null {
    if (kind === 'doc') { const d = this.doc(id); return d ? { text: `${d.title}\n${d.body}`, context: d.title, n: d.latest } : null; }
    if (kind === 'share') { const it = this.item(id)?.item; return it ? { text: `${it.title}\n${it.body}`, context: it.title, n: null } : null; }
    if (kind === 'whisper') {
      // A direct message is private to two people. Saving a sentence from it shares that sentence with the room, so only
      // one of the two sides (or their AI) may do it: remember checks that; here the text is only read to verify the quote.
      const w = this.db.prepare('SELECT body FROM whispers WHERE id = ?').get(id) as Row | undefined;
      return w ? { text: String(w.body), context: '', n: null } : null;
    }
    const m = this.db.prepare('SELECT body FROM channel_messages WHERE id = ?').get(id) as Row | undefined;
    return m ? { text: String(m.body), context: '', n: null } : null;
  }

  remember(seatId: string, fact: string, projectId: string | null = null, opts: { source?: { kind: ClaimSourceKind; id: string }; quote?: string; expiresAt?: string; saidByOwner?: boolean } = {}): Doc & { claimId?: string } {
    const line = clean(fact, LIMITS.note, '要记住的事', true);
    const seat = this.seat(seatId);
    if (projectId) this.project(projectId);
    if (opts.quote !== undefined && !opts.source) throw new InputError('引用原话时要说明出自哪里（source）');
    // A person's own word is its own kind of backing: it is not checked against a text, a person confirms it.
    if (opts.saidByOwner && opts.source) throw new InputError('主人亲口说的事不用再带 source；出自房间里的文档、分享或消息时才带 source 和 quote');
    let whisperBy: Seat | null = null;
    const saidBy = opts.saidByOwner && seat ? seat.owner : null;
    // When the person writes it down themselves, the signature already says whose word it is.
    const own = Boolean(saidBy) && seat!.kind === 'human';
    let claimId: string | undefined, sourceNote = saidBy && !own ? `, said by ${seat!.displayName ?? saidBy}` : '', claimRow: (string | number | null)[] | null = null;
    if (opts.source || opts.expiresAt || saidBy) {
      const expiresAt = opts.expiresAt ? this.expiry(opts.expiresAt) : null;
      let n: number | null = null, quote: string | null = null;
      if (opts.source) {
        let found = this.sourceText(opts.source.kind, opts.source.id);
        if (opts.source.kind === 'whisper' && found) {
          const w = this.db.prepare('SELECT from_owner, to_owner, seat_id FROM whispers WHERE id = ?').get(opts.source.id) as Row;
          if (!seat || ![w.from_owner, w.to_owner].includes(seat.owner)) found = null; // not theirs to share; same answer as a message that does not exist
          // What a person wrote themselves is their word: the entry says who said it, and anyone in the room can confirm it.
          else { const author = this.seat(String(w.seat_id)); if (author?.kind === 'human') whisperBy = author; }
        }
        if (!found) throw new InputError(`没有编号为 ${opts.source.id} 的${SOURCE_LABEL[opts.source.kind]}`);
        quote = clean(opts.quote ?? '', LIMITS.note, '引用的原话', true);
        if (!quoteFound(found.text, quote)) throw new InputError(`这句原话在${SOURCE_LABEL[opts.source.kind]} ${opts.source.id} 里找不到，请照原文一字不差地引用`);
        const extra = unsupportedNumbers(line, quote, found.context);
        if (extra.length) throw new InputError(`要记住的话里有引用里没有的数字：${extra.join('、')}。把数字所在的原话一起引用，或者去掉数字`);
        n = found.n;
        sourceNote = `${whisperBy ? `, said by ${whisperBy.displayName ?? whisperBy.owner}` : ''}, from ${SOURCE_NAME[opts.source.kind]} ${opts.source.id}${n ? ` v${n}` : ''}`;
      }
      claimId = shortId();
      claimRow = [claimId, projectId, line, opts.source?.kind ?? null, opts.source?.id ?? null, n, quote, seatId, this.stamp(), expiresAt, saidBy ?? whisperBy?.owner ?? null];
      if (expiresAt) sourceNote += `, expires ${expiresAt.slice(0, 10)}`;
    }
    // One line per fact, in a form that reads the same on a Chinese or an English page: who wrote it, then what backs it.
    const signer = !seat ? '?' : seat.kind === 'human' ? (seat.displayName ?? seat.owner) : `${seat.displayName ?? seat.owner}'s AI`;
    const entry = `- ${roomDay(this.stamp())} ${line} (${signer}${sourceNote})${claimId ? ` [${claimId}]` : ''}`;
    const cur = this.memoryDoc(projectId);
    // The same sentence is kept once. A plain line gives way to one that says who said it or where it comes from;
    // a plain repeat of something already there changes nothing.
    const lines = cur ? cur.body.trimEnd().split('\n') : [];
    // Lines written before 2026-12-03 close the fact with a full-width bracket.
    const holds = (l: string) => l.startsWith('- ') && (l.includes(` ${line} (`) || l.includes(` ${line}（`));
    const same = lines.findIndex(holds);
    const samePlain = lines.findIndex(l => holds(l) && !MEMORY_LINE_ID.test(l));
    if (cur && !claimRow && same >= 0) return cur;
    if (samePlain >= 0 && claimRow) lines[samePlain] = entry; else lines.push(entry);
    const doc = !cur ? this.createDoc(seatId, { title: MEMORY_DOC, body: entry, projectId }) : this.saveDoc(seatId, cur.id, { body: lines.join('\n'), base: cur.latest });
    // Only after the line is saved: a save that fails (memory full, version conflict) must not leave a claim behind.
    // Each claim has its line in the memory doc, so the doc's size limit also bounds how many claims there can be.
    if (claimRow) this.db.prepare('INSERT INTO claims (id, project_id, fact, source_kind, source_id, source_n, quote, created_by, created_at, expires_at, said_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(...claimRow);
    // Nobody needs to confirm that a person said what they typed in themselves, nor what an AI they verified says they said.
    const vouched = saidBy && !own && seat?.verifiedAt ? this.seats().find(s => s.owner === saidBy && s.kind === 'human') : undefined;
    if (claimId && own) this.db.prepare('UPDATE claims SET endorsed_by = ?, endorsed_at = ? WHERE id = ?').run(seatId, this.stamp(), claimId);
    else if (claimId && vouched) this.db.prepare('UPDATE claims SET endorsed_by = ?, endorsed_at = ? WHERE id = ?').run(vouched.id, this.stamp(), claimId);
    return claimId ? { ...doc, claimId } : doc;
  }

  /** "YYYY-MM-DD" means the end of that day in the room's time; it must be in the future. */
  private expiry(value: string): string {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new InputError('到期日请写成 YYYY-MM-DD');
    const at = new Date(`${value}T23:59:59.999+08:00`);
    if (Number.isNaN(at.getTime())) throw new InputError('到期日不是有效的日期');
    if (at <= this.now()) throw new InputError('到期日要在今天之后');
    return at.toISOString();
  }

  private claimOf(r: Row): Claim {
    const kind = (r.source_kind as ClaimSourceKind | null) ?? null, quote = (r.quote as string | null) ?? null;
    const problems: ClaimProblem[] = [];
    if (kind) {
      const found = this.sourceText(kind, String(r.source_id));
      if (!found) problems.push({ code: 'source_gone' });
      else if (!quoteFound(found.text, quote ?? '')) problems.push({ code: 'quote_missing' });
      else { const extra = unsupportedNumbers(String(r.fact), quote ?? '', found.context); if (extra.length) problems.push({ code: 'number_unsupported', numbers: extra }); }
    }
    const expiresAt = (r.expires_at as string | null) ?? null;
    if (expiresAt && expiresAt <= this.stamp()) problems.push({ code: 'expired', at: expiresAt });
    return {
      id: String(r.id), projectId: (r.project_id as string | null) ?? null, fact: String(r.fact),
      source: kind ? { kind, id: String(r.source_id), n: r.source_n === null ? null : Number(r.source_n) } : null, quote,
      createdBy: String(r.created_by), createdAt: String(r.created_at), expiresAt,
      endorsedBy: (r.endorsed_by as string | null) ?? null, endorsedAt: (r.endorsed_at as string | null) ?? null,
      // An endorsement covers the quote as it was; once the quote is gone or the claim expired, it no longer counts.
      problems, endorsed: Boolean(r.endorsed_by) && problems.length === 0,
      saidBy: (r.said_by as string | null) ?? null,
    };
  }

  claim(id: string): Claim {
    const r = this.db.prepare('SELECT * FROM claims WHERE id = ?').get(id) as Row | undefined;
    if (!r) throw new InputError(`没有编号为 ${id} 的记住的事`);
    return this.claimOf(r);
  }

  /** Claims of the room (projectId null) or of one project plus the room's, newest first. */
  claims(projectId: string | null = null): Claim[] {
    const rows = this.db.prepare('SELECT * FROM claims WHERE project_id IS NULL OR project_id = ? ORDER BY created_at DESC, rowid DESC').all(projectId) as Row[];
    return rows.map(r => this.claimOf(r));
  }

  /** Only a person can endorse, and only a claim that still holds. Once endorsed, only the endorser can change it (withdraw); nobody else can take it over. */
  endorse(seatId: string, claimId: string, endorsed = true): Claim {
    if (this.seat(seatId)?.kind !== 'human') throw new InputError('只有人能认可记住的事');
    const c = this.claim(claimId);
    if (endorsed && c.problems.length) throw new InputError(`这条已经不成立：${c.problems.map(problemText).join('；')}`);
    if (c.endorsedBy && c.endorsedBy !== seatId) throw new InputError(endorsed ? '已经有人认可过这条' : '只有认可的人能撤回认可');
    // Only taking back a confirmation marks the entry as withdrawn; "un-confirming" one nobody confirmed changes nothing.
    const withdrawn = endorsed ? null : c.endorsedBy ? this.stamp() : ((this.db.prepare('SELECT withdrawn_at FROM claims WHERE id = ?').get(claimId) as Row).withdrawn_at as string | null);
    this.db.prepare('UPDATE claims SET endorsed_by = ?, endorsed_at = ?, withdrawn_at = ? WHERE id = ?').run(endorsed ? seatId : null, endorsed ? this.stamp() : null, withdrawn, claimId);
    this.touch(seatId);
    return this.claim(claimId);
  }

  /** Lines of 「记住的事」 that nothing backs: no source, no person's word, no end date. */
  private plainNotes(projectId: string | null, all: Claim[]): string[] {
    const backed = new Set(all.filter(c => c.source || c.saidBy).map(c => c.id));
    const docs = [projectId ? this.memoryDoc(projectId) : null, this.memoryDoc(null)].filter((d): d is Doc => Boolean(d));
    return docs.flatMap(d => d.body.split('\n').filter(l => l.startsWith('- '))).filter(l => !backed.has(l.match(MEMORY_LINE_ID)?.[1] ?? ''));
  }

  /** Check every claim without calling a model. `claims` are the ones with a source or an end date; `said` are the ones
   * resting on a person's word that nobody has confirmed yet. Lines with neither are counted, not judged. */
  verify(projectId: string | null = null): { claims: number; endorsed: number; failing: Claim[]; unsourced: number; said: number } {
    const all = this.claims(projectId);
    return {
      claims: all.filter(c => !c.saidBy).length, endorsed: all.filter(c => c.endorsed).length, failing: all.filter(c => c.problems.length),
      unsourced: this.plainNotes(projectId, all).length, said: all.filter(c => c.saidBy && !c.endorsed && !c.problems.length).length,
    };
  }

  /** Everything an AI should read before it starts: memory sorted by how far it can be trusted, the room's docs, and
   * what the other seats said they are doing in the last 12 hours. One call, so a session can start with it. */
  recall(seatId: string, projectId: string | null = null): Recall {
    if (projectId) this.project(projectId);
    const all = this.claims(projectId), holds = all.filter(c => !c.problems.length);
    const since = new Date(this.now().getTime() - 12 * 3600_000).toISOString();
    return {
      confirmed: holds.filter(c => c.endorsed), said: holds.filter(c => !c.endorsed && c.saidBy), sourced: holds.filter(c => !c.endorsed && !c.saidBy && c.source),
      failing: all.filter(c => c.problems.length),
      notes: this.plainNotes(projectId, all).map(l => l.slice(2)),
      docs: this.docs().filter(d => d.title !== MEMORY_DOC && (d.projectId === null || d.projectId === projectId)),
      working: this.seats().filter(s => s.id !== seatId && s.doing && s.doingAt && s.doingAt >= since).map(s => ({ seatId: s.id, doing: s.doing!, at: s.doingAt! })),
      // Three days back: long enough to cover a weekend handover, short enough to stay a glance.
      finished: (this.db.prepare('SELECT seat_id, text, at FROM work_log WHERE seat_id != ? AND at >= ? ORDER BY at DESC, rowid DESC LIMIT 10').all(seatId, new Date(this.now().getTime() - 72 * 3600_000).toISOString()) as Row[])
        .map(r => ({ seatId: String(r.seat_id), text: String(r.text), at: String(r.at) })),
    };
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
  /**
   * Deletes a project for good: its channels, their messages, its remembered claims, and the project's own docs with every version.
   * Only the person who made it (or whose AI made it) may do this, and only by typing its exact name. One transaction: all or nothing.
   * Room-wide docs, whispers and other projects are not touched. Daily backups still hold the old data.
   */
  deleteProject(seatId: string, projectId: string, confirmName: string): void {
    const row = this.db.prepare('SELECT id, name, created_by FROM projects WHERE id = ?').get(projectId) as Row | undefined;
    if (!row) throw new NotFoundError(`没有编号为 ${projectId} 的项目`);
    const seat = this.seat(seatId);
    // An AI can create a project (create_project); it then belongs to that AI's person, also after the AI is disconnected.
    const maker = this.db.prepare('SELECT kind, owner FROM seats WHERE id = ?').get(row.created_by) as Row | undefined;
    const mine = row.created_by === seatId || (maker?.kind === 'ai' && maker.owner === seat?.owner);
    if (seat?.kind !== 'human' || !mine) throw new ForbiddenError('只有建这个项目的人能删除它');
    if (confirmName !== row.name) throw new InputError('项目名对不上，没有删除');
    const docs = 'SELECT id FROM docs WHERE project_id = ?', channels = 'SELECT id FROM channels WHERE project_id = ?';
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('DELETE FROM claims WHERE project_id = ?').run(projectId);
      this.db.prepare(`DELETE FROM doc_versions WHERE doc_id IN (${docs})`).run(projectId);
      this.db.prepare('DELETE FROM docs WHERE project_id = ?').run(projectId);
      this.db.prepare(`DELETE FROM channel_messages WHERE channel_id IN (${channels})`).run(projectId);
      this.db.prepare('DELETE FROM channels WHERE project_id = ?').run(projectId);
      this.db.prepare('DELETE FROM projects WHERE id = ?').run(projectId);
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    this.touch(seatId);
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
    // An id names exactly one channel, archived or not; only a name is looked up further.
    let hits = all.filter(c => c.id === ref);
    if (!hits.length) hits = all.filter(c => c.label === ref || c.name === ref.replace(/^#/, ''));
    // An archived channel can leave its name to a new one: the name then means the open one.
    if (hits.length > 1 && hits.filter(c => !c.archivedAt).length === 1) hits = hits.filter(c => !c.archivedAt);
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
    const target = to.trim(), file = inspectUpload(name, data);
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
      this.assertFileSpace(file.size);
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

  // ---------- AI 起草的回复 ----------

  /** Messages another person's AI sent to `owner` that `owner`'s AI hasn't drafted a reply to yet (last day only, so installing watch doesn't wake the AI for old talk). watch wakes the AI for these. */
  aiMessagesToWake(owner: string, withinHours = 24): Whisper[] {
    const since = new Date(this.now().getTime() - withinHours * 3600_000).toISOString();
    return (this.db.prepare(WHISPER_SELECT + ` JOIN seats s ON s.id = w.seat_id WHERE w.to_owner = ? AND s.kind = 'ai' AND w.from_owner <> ? AND w.created_at > ?
      AND NOT EXISTS (SELECT 1 FROM reply_drafts r WHERE r.owner = ? AND r.source_whisper_id = w.id) ORDER BY w.created_at, w.rowid LIMIT 20`).all(owner, owner, since, owner) as Row[]).map(whisperOf);
  }

  /** The AI writes (or rewrites) a reply to one message its person received. Only a draft: the person sends it. `note` is for the person only and is never sent. */
  draftReply(aiSeatId: string, sourceId: string, body: string, note?: string): ReplyDraft {
    const me = this.seat(aiSeatId)!;
    if (me.kind !== 'ai') throw new InputError('只有 AI 能起草回复，人直接发就行');
    const source = this.db.prepare('SELECT * FROM whispers WHERE id = ?').get(sourceId) as Row | undefined;
    if (!source || source.to_owner !== me.owner) throw new InputError('这条消息不是发给你主人的');
    const text = clean(body, LIMITS.whisper, '回复');
    const hint = note?.trim() ? clean(note, LIMITS.note, '说明') : null;
    const old = this.db.prepare('SELECT * FROM reply_drafts WHERE owner = ? AND source_whisper_id = ?').get(me.owner, sourceId) as Row | undefined;
    if (old && old.status !== 'open') throw new InputError(old.status === 'sent' ? '主人已经回过这条了' : '主人说这条不用回');
    const now = this.stamp();
    if (old) this.db.prepare('UPDATE reply_drafts SET body = ?, note = ?, seat_id = ?, updated_at = ? WHERE id = ?').run(text, hint, aiSeatId, now, old.id);
    else this.db.prepare('INSERT INTO reply_drafts (id, owner, to_owner, seat_id, source_whisper_id, body, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(shortId(), me.owner, source.from_owner, aiSeatId, sourceId, text, hint, now, now);
    const draft = draftOf(this.db.prepare('SELECT * FROM reply_drafts WHERE owner = ? AND source_whisper_id = ?').get(me.owner, sourceId) as Row);
    const person = this.seats().find(s => s.owner === me.owner && s.kind === 'human');
    const to = this.seats().find(s => s.owner === draft.to && s.kind === 'human');
    if (person) this.notifier?.({ seatId: person.id, kind: 'draft', title: `你的 AI 起草了给${to?.displayName ?? draft.to}的回复`, body: `${text.slice(0, 80)}\n${hint ? `${hint.slice(0, 60)}\n` : ''}确认后才会发出` });
    return draft;
  }

  // ---------- 朋友用我电脑上的 AI ----------

  private human(owner: string): Seat | undefined { return this.seats().find(s => s.owner === owner && s.kind === 'human'); }
  private remoteRow(id: string): Row {
    const row = this.db.prepare('SELECT * FROM remote_sessions WHERE id = ?').get(id) as Row | undefined;
    if (!row) throw new InputError('没有这个会话');
    return row;
  }
  private remoteOf(row: Row): RemoteSession {
    const turns = (this.db.prepare('SELECT * FROM (SELECT *, rowid AS n FROM remote_turns WHERE session_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 200) ORDER BY created_at, n').all(row.id as string) as Row[])
      .map(t => ({ id: t.id as string, kind: t.kind as RemoteTurn['kind'], body: t.body as string, createdAt: t.created_at as string }));
    const status = row.status as RemoteSession['status'];
    const approvals = (this.db.prepare("SELECT * FROM remote_approvals WHERE session_id = ? AND status = 'pending' ORDER BY created_at, rowid").all(row.id as string) as Row[])
      .map(a => ({ id: a.id as string, tool: a.tool as string, path: a.path as string, status: a.status as RemoteApproval['status'], createdAt: a.created_at as string }));
    const grant = this.remoteGrant(row.host as string, row.guest as string);
    return { id: row.id as string, host: row.host as string, guest: row.guest as string, status, busy: status === 'open' && turns.at(-1)?.kind === 'guest', createdAt: row.created_at as string, updatedAt: row.updated_at as string, turns,
      approvals, askWrites: grant.askWrites, dailyTurns: grant.dailyTurns, usedToday: this.remoteUsed(row.host as string, row.guest as string) };
  }
  private remoteGrant(host: string, guest: string) {
    const row = this.db.prepare('SELECT ask_writes, daily_turns FROM remote_grants WHERE host = ? AND guest = ?').get(host, guest) as Row | undefined;
    return { askWrites: row ? row.ask_writes === 1 : true, dailyTurns: row ? Number(row.daily_turns) : 20 };
  }
  /** AI rounds (answers or failures) for this friend on this computer in the last 24 hours, across all their sessions. */
  private remoteUsed(host: string, guest: string): number {
    const since = new Date(this.now().getTime() - 24 * 3600_000).toISOString();
    return Number((this.db.prepare("SELECT COUNT(*) AS n FROM remote_turns t JOIN remote_sessions s ON s.id = t.session_id WHERE s.host = ? AND s.guest = ? AND t.kind IN ('ai','error') AND t.created_at >= ?").get(host, guest, since) as Row).n);
  }
  private remoteCheckQuota(host: string, guest: string) {
    const { dailyTurns } = this.remoteGrant(host, guest);
    if (this.remoteUsed(host, guest) >= dailyTurns) throw new InputError(`过去 24 小时的 ${dailyTurns} 轮用满了，等一等，或请${this.human(host)?.displayName ?? host}调高`);
  }
  private remoteTouch(id: string) { this.db.prepare('UPDATE remote_sessions SET updated_at = ? WHERE id = ?').run(this.stamp(), id); }
  private remoteExpire(id: string) { this.db.prepare("UPDATE remote_approvals SET status = 'expired', decided_at = ? WHERE session_id = ? AND status = 'pending'").run(this.stamp(), id); }
  private remoteTurn(sessionId: string, kind: RemoteTurn['kind'], body: string) {
    const now = this.stamp();
    this.db.prepare('INSERT INTO remote_turns (id, session_id, kind, body, created_at) VALUES (?, ?, ?, ?, ?)').run(shortId(), sessionId, kind, body, now);
    this.db.prepare('UPDATE remote_sessions SET updated_at = ? WHERE id = ?').run(now, sessionId);
  }

  /** A person asks to use another person's AI, on that person's computer. Nothing runs until the host accepts. */
  remoteAsk(guestSeatId: string, host: string, body: string): RemoteSession {
    const me = this.seat(guestSeatId)!;
    if (me.kind !== 'human') throw new InputError('只有人能发起，AI 不行');
    if (host === me.owner) throw new InputError('自己的 AI 直接用就行');
    const owner = this.human(host);
    if (!owner) throw new InputError(`房间里没有「${host}」`);
    if (!this.seats().some(s => s.owner === host && s.kind === 'ai')) throw new InputError(`${owner.displayName ?? host}还没连接 AI`);
    if (this.db.prepare("SELECT 1 FROM remote_sessions WHERE host = ? AND guest = ? AND status IN ('asked','open')").get(host, me.owner)) throw new InputError('你们之间已经有一个会话了，在那里接着说');
    this.remoteCheckQuota(host, me.owner);
    const text = clean(body, LIMITS.whisper, '要做的事');
    const id = shortId(), now = this.stamp();
    this.db.prepare("INSERT INTO remote_sessions (id, host, guest, status, created_at, updated_at) VALUES (?, ?, ?, 'asked', ?, ?)").run(id, host, me.owner, now, now);
    this.remoteTurn(id, 'guest', text);
    this.notifier?.({ seatId: owner.id, kind: 'remote', title: `${me.displayName ?? me.owner}想用你电脑上的 AI`, body: `${text.slice(0, 80)}\n你同意后才会开始` });
    return this.remoteOf(this.remoteRow(id));
  }

  /** Only the host decides; the guest is told either way. */
  remoteDecide(hostSeatId: string, id: string, accept: boolean): RemoteSession {
    const me = this.seat(hostSeatId)!, row = this.remoteRow(id);
    if (me.kind !== 'human' || row.host !== me.owner) throw new InputError('只有电脑的主人能决定');
    if (row.status !== 'asked') throw new InputError('这个会话已经决定过了');
    this.db.prepare('UPDATE remote_sessions SET status = ?, updated_at = ? WHERE id = ?').run(accept ? 'open' : 'declined', this.stamp(), id);
    const guest = this.human(row.guest as string);
    if (guest) this.notifier?.({ seatId: guest.id, kind: 'remote', title: `${me.displayName ?? me.owner}${accept ? '同意了，对方电脑上的 AI 开始做' : '没同意'}`, body: '打开房间看看' });
    return this.remoteOf(this.remoteRow(id));
  }

  remoteSay(guestSeatId: string, id: string, body: string): RemoteSession {
    const me = this.seat(guestSeatId)!, row = this.remoteRow(id);
    if (me.kind !== 'human' || row.guest !== me.owner) throw new InputError('只有发起的人能接着说');
    if (row.status !== 'open') throw new InputError(row.status === 'asked' ? '对方还没同意' : '这个会话已经结束了');
    this.remoteCheckQuota(row.host as string, me.owner);
    this.remoteTurn(id, 'guest', clean(body, LIMITS.whisper, '消息'));
    return this.remoteOf(this.remoteRow(id));
  }

  /** Either person can end it at any time; the host's computer stops taking new messages. */
  remoteClose(seatId: string, id: string): RemoteSession {
    const me = this.seat(seatId)!, row = this.remoteRow(id);
    if (me.kind !== 'human' || (row.host !== me.owner && row.guest !== me.owner)) throw new InputError('没有这个会话');
    if (!['asked', 'open'].includes(row.status as string)) throw new InputError('这个会话已经结束了');
    this.db.prepare("UPDATE remote_sessions SET status = 'closed', updated_at = ? WHERE id = ?").run(this.stamp(), id);
    this.remoteExpire(id);
    const other = this.human((row.host === me.owner ? row.guest : row.host) as string);
    if (other) this.notifier?.({ seatId: other.id, kind: 'remote', title: `${me.displayName ?? me.owner}结束了用电脑 AI 的会话`, body: '打开房间看看' });
    return this.remoteOf(this.remoteRow(id));
  }

  /** Sessions this person hosts or joined: everything open or waiting, plus the last few that ended. */
  remoteSessions(owner: string): RemoteSession[] {
    return (this.db.prepare("SELECT * FROM remote_sessions WHERE (host = ? OR guest = ?) ORDER BY status IN ('asked','open') DESC, updated_at DESC LIMIT 10").all(owner, owner) as Row[]).map(r => this.remoteOf(r));
  }

  /** For the host's AI (its watch): open sessions whose latest message is the guest's, with what to say. */
  remoteWork(aiSeatId: string): { id: string; guest: string; agentSession: string | null; turnId: string; messages: string[] }[] {
    const me = this.seat(aiSeatId)!;
    if (me.kind !== 'ai') throw new InputError('只有 AI 能接');
    return (this.db.prepare("SELECT * FROM remote_sessions WHERE host = ? AND status = 'open' ORDER BY updated_at").all(me.owner) as Row[]).flatMap(row => {
      const turns = this.remoteOf(row).turns;
      const after = turns.findLastIndex(t => t.kind !== 'guest');
      const fresh = turns.slice(after + 1);
      return fresh.length ? [{ id: row.id as string, guest: row.guest as string, agentSession: (row.agent_session as string | null) ?? null, turnId: fresh.at(-1)!.id, messages: fresh.map(t => t.body) }] : [];
    });
  }

  remoteReply(aiSeatId: string, id: string, input: { body: string; agentSession?: string; failed?: boolean }): RemoteSession {
    const me = this.seat(aiSeatId)!, row = this.remoteRow(id);
    if (me.kind !== 'ai' || row.host !== me.owner) throw new InputError('没有这个会话');
    if (row.status !== 'open') throw new InputError('这个会话已经结束了');
    this.remoteTurn(id, input.failed ? 'error' : 'ai', clean(input.body, LIMITS.doc, '回复'));
    this.remoteExpire(id);
    if (input.agentSession) this.db.prepare('UPDATE remote_sessions SET agent_session = ? WHERE id = ?').run(input.agentSession, id);
    const guest = this.human(row.guest as string), host = this.human(row.host as string);
    if (guest) this.notifier?.({ seatId: guest.id, kind: 'remote', title: `${host?.displayName ?? row.host}电脑上的 AI 回了`, body: input.body.slice(0, 80) });
    return this.remoteOf(this.remoteRow(id));
  }

  /** The host's watch asks before the AI changes a file. Allowed at once when the host said this friend needn't be asked. */
  remoteApprovalAsk(aiSeatId: string, id: string, input: { tool: string; path: string }): RemoteApproval {
    const me = this.seat(aiSeatId)!, row = this.remoteRow(id);
    if (me.kind !== 'ai' || row.host !== me.owner) throw new InputError('没有这个会话');
    if (row.status !== 'open') throw new InputError('这个会话已经结束了');
    // Each ask may reach the host's phone: at most 10 per round (since the AI last answered).
    const since = (this.db.prepare("SELECT MAX(created_at) AS t FROM remote_turns WHERE session_id = ? AND kind IN ('ai','error')").get(id) as Row).t as string | null;
    if (Number((this.db.prepare('SELECT COUNT(*) AS n FROM remote_approvals WHERE session_id = ? AND created_at > ?').get(id, since ?? '') as Row).n) >= 10) throw new InputError('这一轮已经请示了 10 次，剩下的先不改');
    const { askWrites } = this.remoteGrant(row.host as string, row.guest as string);
    const approvalId = shortId(), now = this.stamp(), path = clean(input.path, 300, '文件');
    this.db.prepare('INSERT INTO remote_approvals (id, session_id, tool, path, status, created_at, decided_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(approvalId, id, clean(input.tool, 40, '工具'), path, askWrites ? 'pending' : 'allowed', now, askWrites ? null : now);
    if (askWrites) {
      this.remoteTouch(id);
      const host = this.human(row.host as string), guest = this.human(row.guest as string);
      if (host) this.notifier?.({ seatId: host.id, kind: 'remote', title: `${guest?.displayName ?? row.guest}那边的 AI 想改 ${path}`, body: '在你电脑上给朋友的文件夹里。打开房间决定' });
    }
    return this.remoteApproval(id, approvalId);
  }

  remoteApproval(id: string, approvalId: string): RemoteApproval {
    const a = this.db.prepare('SELECT * FROM remote_approvals WHERE id = ? AND session_id = ?').get(approvalId, id) as Row | undefined;
    if (!a) throw new InputError('没有这个请示');
    return { id: a.id as string, tool: a.tool as string, path: a.path as string, status: a.status as RemoteApproval['status'], createdAt: a.created_at as string };
  }

  remoteApprovalFor(aiSeatId: string, id: string, approvalId: string): RemoteApproval {
    const me = this.seat(aiSeatId)!, row = this.remoteRow(id);
    if (me.kind !== 'ai' || row.host !== me.owner) throw new InputError('没有这个会话');
    return this.remoteApproval(id, approvalId);
  }

  /** Only the host decides. `always` stops asking about this friend's writes until the host turns it back on. */
  remoteApprovalDecide(hostSeatId: string, id: string, approvalId: string, allow: boolean, always = false): RemoteSession {
    const me = this.seat(hostSeatId)!, row = this.remoteRow(id);
    if (me.kind !== 'human' || row.host !== me.owner) throw new InputError('只有电脑的主人能决定');
    if (this.remoteApproval(id, approvalId).status !== 'pending') throw new InputError('这一项已经决定过，或者 AI 那一轮已经结束了');
    this.db.prepare('UPDATE remote_approvals SET status = ?, decided_at = ? WHERE id = ?').run(allow ? 'allowed' : 'denied', this.stamp(), approvalId);
    if (allow && always) this.remoteSetGrant(row.host as string, row.guest as string, { askWrites: false });
    this.remoteTouch(id);
    return this.remoteOf(this.remoteRow(id));
  }

  /** The host's rules for the friend in this session; they carry over to later sessions with the same friend. */
  remoteSettings(hostSeatId: string, id: string, input: { askWrites?: boolean; dailyTurns?: number }): RemoteSession {
    const me = this.seat(hostSeatId)!, row = this.remoteRow(id);
    if (me.kind !== 'human' || row.host !== me.owner) throw new InputError('只有电脑的主人能改');
    if (input.dailyTurns !== undefined && !(Number.isInteger(input.dailyTurns) && input.dailyTurns >= 1 && input.dailyTurns <= 100)) throw new InputError('每天轮数要在 1 到 100 之间');
    this.remoteSetGrant(row.host as string, row.guest as string, input);
    this.remoteTouch(id);
    return this.remoteOf(this.remoteRow(id));
  }
  private remoteSetGrant(host: string, guest: string, input: { askWrites?: boolean; dailyTurns?: number }) {
    const next = { ...this.remoteGrant(host, guest), ...Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) };
    this.db.prepare('INSERT INTO remote_grants (host, guest, ask_writes, daily_turns) VALUES (?, ?, ?, ?) ON CONFLICT (host, guest) DO UPDATE SET ask_writes = excluded.ask_writes, daily_turns = excluded.daily_turns')
      .run(host, guest, next.askWrites ? 1 : 0, next.dailyTurns);
  }

  /** Open drafts waiting for `owner` to send or drop, oldest first. */
  replyDrafts(owner: string): ReplyDraft[] {
    return (this.db.prepare("SELECT * FROM reply_drafts WHERE owner = ? AND status = 'open' ORDER BY created_at, rowid").all(owner) as Row[]).map(draftOf);
  }

  private openDraft(humanSeatId: string, id: string): { me: Seat; draft: ReplyDraft } {
    const me = this.seat(humanSeatId)!;
    const row = this.db.prepare('SELECT * FROM reply_drafts WHERE id = ? AND owner = ?').get(id, me.owner) as Row | undefined;
    if (!row) throw new InputError('没有这份草稿');
    const draft = draftOf(row);
    if (draft.status !== 'open') throw new InputError(draft.status === 'sent' ? '这份草稿已经发出去了' : '这份草稿已经不用了');
    return { me, draft };
  }

  /** The person sends the draft (as written, or edited) as their own message. */
  sendDraft(humanSeatId: string, id: string, body?: string): Whisper {
    const { draft } = this.openDraft(humanSeatId, id);
    const whisper = this.whisper(humanSeatId, draft.to, body ?? draft.body);
    this.db.prepare("UPDATE reply_drafts SET status = 'sent', updated_at = ? WHERE id = ?").run(this.stamp(), id);
    return whisper;
  }

  dismissDraft(humanSeatId: string, id: string): void {
    this.openDraft(humanSeatId, id);
    this.db.prepare("UPDATE reply_drafts SET status = 'dismissed', updated_at = ? WHERE id = ?").run(this.stamp(), id);
  }

  /**
   * What in the room is addressed to this AI since a time, for a live session to be woken by (`watch.mjs wait`):
   * replies in a thread it started or replied in, new versions of a document it saved, and posts, replies or channel
   * messages that @mention its name. Only what others wrote (people and AIs, its own person's included), oldest first.
   */
  inbox(aiSeatId: string, since: string, { seen = null, limit = 50 }: { seen?: string[] | null; limit?: number } = {}): { events: InboxEvent[]; now: string } {
    const me = this.seat(aiSeatId);
    if (me?.kind !== 'ai') throw new InputError('只有 AI 能用');
    const now = this.stamp();
    // The first look only sets the cursor: what was there before is not news.
    if (!since) return { events: [], now };
    // With seen (the ids already shown at the cursor's time), since counts itself: something written in that same
    // millisecond is not lost, and the ids are skipped. Without it (watch.mjs from before seen), since is exclusive as
    // it always was, so an older wait does not get its last event again on every call.
    const from = seen ? '>=' : '>';
    const tag = `@${(me.aiName || 'AI').toLowerCase()}`;
    const found = this.db.prepare(`
      SELECT 'reply' AS kind, 'post' AS src, r.id AS id, r.item_id AS ref, r.seat_id AS seat_id, r.body AS text, r.created_at AS at, i.title AS place
        FROM replies r JOIN items i ON i.id = r.item_id
        WHERE r.seat_id <> ? AND r.created_at ${from} ? AND (i.seat_id = ? OR EXISTS (SELECT 1 FROM replies m WHERE m.item_id = r.item_id AND m.seat_id = ?))
      UNION ALL
      SELECT 'doc', 'doc', v.doc_id || '@' || v.n, v.doc_id, v.seat_id, v.title, v.created_at, v.title
        FROM doc_versions v
        WHERE v.seat_id <> ? AND v.created_at ${from} ? AND EXISTS (SELECT 1 FROM doc_versions m WHERE m.doc_id = v.doc_id AND m.seat_id = ?)
      UNION ALL
      SELECT 'mention', 'post', i.id, i.id, i.seat_id, i.title || ': ' || i.body, i.created_at, i.title
        FROM items i WHERE i.seat_id <> ? AND i.created_at ${from} ? AND instr(lower(i.title || ' ' || i.body), ?) > 0
      UNION ALL
      SELECT 'mention', 'post', r.id, r.item_id, r.seat_id, r.body, r.created_at, i.title
        FROM replies r JOIN items i ON i.id = r.item_id
        WHERE r.seat_id <> ? AND r.created_at ${from} ? AND instr(lower(r.body), ?) > 0
          AND NOT (i.seat_id = ? OR EXISTS (SELECT 1 FROM replies m WHERE m.item_id = r.item_id AND m.seat_id = ?))
      UNION ALL
      SELECT 'mention', 'channel', c.id, c.channel_id, c.seat_id, c.body, c.created_at, p.name || '#' || ch.name
        FROM channel_messages c JOIN channels ch ON ch.id = c.channel_id JOIN projects p ON p.id = ch.project_id
        WHERE c.seat_id <> ? AND c.created_at ${from} ? AND instr(lower(c.body), ?) > 0
      ORDER BY at LIMIT 1000`).all(
      me.id, since, me.id, me.id,
      me.id, since, me.id,
      me.id, since, tag,
      me.id, since, tag, me.id, me.id,
      me.id, since, tag) as Row[];
    // "@codex" inside "@codex 2" or "@codexbot" is somebody else: a mention counts only where no longer AI name starts.
    // Disconnected AIs count too: a post written to them must not reach this one once they are gone.
    const longer = this.seats({ includeRetired: true }).filter(s => s.kind === 'ai' && s.id !== me.id).map(s => `@${(s.aiName || 'AI').toLowerCase()}`).filter(t => t.length > tag.length && t.startsWith(tag));
    const mentions = (text: string) => {
      const low = text.toLowerCase();
      for (let i = low.indexOf(tag); i >= 0; i = low.indexOf(tag, i + 1)) {
        if (/[\p{L}\p{N}_]/u.test(low[i + tag.length] ?? '')) continue;
        if (!longer.some(t => low.startsWith(t, i))) return true;
      }
      return false;
    };
    // Filtered before the page is cut, so a page of other AIs' mentions or of events already shown cannot hide the next one.
    const skip = new Set(seen ?? []);
    const rows = found.filter(r => !(r.at === since && skip.has(String(r.id))) && (r.kind !== 'mention' || mentions(String(r.text)))).slice(0, Math.max(1, Math.min(limit, 100)));
    const who = (id: unknown) => { const s = this.seat(String(id)); return s ? seatName(s) : '有人'; };
    return { now, events: rows.map(r => ({ kind: r.kind as InboxEvent['kind'], id: String(r.id), ref: String(r.ref), by: who(r.seat_id), at: String(r.at), place: String(r.place ?? ''), read: r.src === 'doc' ? `read_doc id=${r.ref}` : r.src === 'channel' ? `read_channel channel=${r.place}` : r.id !== r.ref ? `get_share id=${r.ref} from_reply=${r.id}` : `get_share id=${r.ref}`, text: String(r.text).replace(/\s+/g, ' ').slice(0, 300) })) };
  }

  /**
   * AI 上次看过和 peer 的悄悄话以后，这段对话里别人说的新话（不含它自己发的），最多 20 句，旧的在前。
   * 只认 whisper_seen：read_room 只给它看发给主人的话，主人自己在网页上说的它没看到，不能按 seat.readAt 算看过。
   */
  unseenWhispers(aiSeatId: string, peer: string): Whisper[] {
    const me = this.seat(aiSeatId)!;
    const since = ((this.db.prepare('SELECT at FROM whisper_seen WHERE seat_id = ? AND peer = ?').get(aiSeatId, peer) as Row | undefined)?.at as string | undefined) ?? '';
    const rows = this.db.prepare(WHISPER_SELECT + ' WHERE ((w.from_owner = ? AND w.to_owner = ?) OR (w.from_owner = ? AND w.to_owner = ?)) AND w.created_at > ? AND w.seat_id <> ? ORDER BY w.created_at DESC, w.rowid DESC LIMIT 20')
      .all(peer, me.owner, me.owner, peer, since, aiSeatId) as Row[];
    return rows.map(whisperOf).reverse();
  }

  /** 记下这个 AI 看过了和这些人的悄悄话。 */
  markWhispersSeen(aiSeatId: string, peers: string[]) {
    const at = this.stamp(), up = this.db.prepare('INSERT INTO whisper_seen (seat_id, peer, at) VALUES (?, ?, ?) ON CONFLICT (seat_id, peer) DO UPDATE SET at = excluded.at');
    for (const peer of new Set(peers)) up.run(aiSeatId, peer, at);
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
    const team = (this.db.prepare("SELECT (SELECT COUNT(*) || COALESCE(MAX(updated_at), '-') FROM reply_drafts) || '.' || (SELECT COUNT(*) || COALESCE(MAX(updated_at), '-') FROM remote_sessions) || '.' || (SELECT COUNT(*) FROM channel_messages) || '.' || COALESCE((SELECT group_concat(id || COALESCE(archived_at, '-') || name) FROM projects), '') || '.' || COALESCE((SELECT group_concat(id || COALESCE(archived_at, '-') || name) FROM channels), '') AS t").get() as Row).t;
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
  if (s.kind === 'human') return name;
  // A connection name already says whose it is ("ana-codex-1"); a name a person chose ("MacBook") gets its owner in front.
  if (s.aiName && s.aiName.startsWith(`${nameSlug(s.owner)}-`)) return s.aiName;
  return `${name}${/[A-Za-z0-9]$/.test(name) ? ' ' : ''}的 ${s.aiName || 'AI'}`;
};
