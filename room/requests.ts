import { createHash, randomUUID } from 'node:crypto';
import { Room, type Seat, type Whisper } from './store.ts';

export const REQUEST_STATUSES = ['pending', 'working', 'done', 'failed', 'cancelled', 'needs_input', 'cancel_requested'] as const;
export type RequestStatus = typeof REQUEST_STATUSES[number];
export interface RequestPageFilter { peer?: string; status?: RequestStatus; mine?: boolean; cursor?: string; limit?: number }
export interface RequestPage { requests: AgentRequest[]; nextCursor: string | null }
export interface BatchItem { requestId: string; attempt: number }
export interface CreateBatchInput { clientBatchId: string; title?: string; items: BatchItem[] }
export interface BatchSummary { id: string; title: string; createdAt: string; itemCount: number }
export interface RequestBatch {
  id: string; createdBy: string; title: string; createdAt: string; items: BatchItem[];
  entries: { requestId: string; attempt: number; request: AgentRequest | null }[];
}
export interface BatchPageFilter { cursor?: string; limit?: number }
export interface BatchPage { batches: BatchSummary[]; nextCursor: string | null }
export type RequestErrorCode = 'BAD_INPUT' | 'UNAUTHENTICATED' | 'FORBIDDEN' | 'NOT_FOUND' | 'STATE_CONFLICT' | 'ATTEMPT_CONFLICT';
export class RequestError extends Error {
  readonly status: number;
  readonly code: RequestErrorCode;
  constructor(status: number, code: RequestErrorCode, message: string) { super(message); this.status = status; this.code = code; }
}

export type RequestEventKind = 'created' | 'claimed' | 'progress' | 'failed' | 'retried' | 'withdrawn' | 'abandoned' | 'completed' | 'question' | 'input_reply' | 'resume' | 'cancel_request' | 'cancel_ack';
export interface RequestEvent {
  kind: RequestEventKind; attempt: number; actorId: string; at: string; operationId?: string;
  message?: string; question?: string; answer?: string; resultDocId?: string; resultVersion?: number;
}
type StoredEvent = RequestEvent & { fingerprint?: string };
export interface RequestInputSnapshot { name: string; mime: string; size: number; sha256: string }
export interface RequestPdfSource { shareId: string; pages: number[] }
export interface RequestWebSource { url: string; title?: string }
export type RequestSource = RequestPdfSource | RequestWebSource;
export interface AgentRequest {
  id: string; createdBy: string; targetAiSeatId: string; sourceWhisperId: string;
  sourceSnapshot: Whisper; inputShareId: string | null; inputSnapshot: RequestInputSnapshot | null;
  instruction: string; outputScope: 'room_new_doc'; status: RequestStatus; attempt: number; revision: number;
  claimId?: string; clientLabel: string | null; progress: string | null; errorStage: string | null; errorMessage: string | null;
  resultDocId: string | null; resultVersion: number | null; resultSummary: string | null; resultSources: RequestSource[];
  history: RequestEvent[]; createdAt: string; updatedAt: string; claimedAt: string | null; finishedAt: string | null;
}
export interface CreateInput { clientRequestId: string; sourceWhisperId: string; inputShareId?: string | null; instruction: string; outputScope: 'room_new_doc' }
export interface ClaimInput { expectedAttempt: number; claimId: string; clientLabel: string }
export interface ClaimRef { attempt: number; claimId: string }
export interface ReportInput extends ClaimRef { operationId: string; kind: 'progress' | 'failed'; message: string; stage?: 'read' | 'process' | 'publish' | 'client' }
export interface CompleteInput extends ClaimRef { title: string; body: string; summary: string; sources: RequestSource[] }
export interface AttemptInput { expectedAttempt: number }
export interface AskInput extends ClaimRef { operationId: string; question: string }
export interface AnswerInput extends AttemptInput { operationId: string; answer: string }
export interface OperationInput extends ClaimRef { operationId: string }
export interface DocOrigin {
  inputShareId: string | null; inputName: string | null; aiSeatId: string; resultVersion: number;
  sources: ((RequestPdfSource & { name: string }) | RequestWebSource)[]; requestId?: string; sourceWhisperId?: string;
}

type Row = Record<string, string | number | null>;
type Patch = Record<string, string | number | null>;
function bad(message: string): never { throw new RequestError(400, 'BAD_INPUT', message); }
function conflict(message: string): never { throw new RequestError(409, 'STATE_CONFLICT', message); }
function missing(): never { throw new RequestError(404, 'NOT_FOUND', '没有这项请求，或你无权查看'); }
function missingBatch(): never { throw new RequestError(404, 'NOT_FOUND', '没有这个批次，或你无权查看'); }
const text = (value: string, max: number, label: string) => {
  const result = value.trim();
  if (!result || result.length > max) bad(`${label}请填写1–${max}个字符`);
  return result;
};
const decode = <T>(value: string | number | null): T => JSON.parse(String(value)) as T;
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const defaultBatchTitle = (instruction: string, count: number) => `${Array.from(instruction.replace(/\s+/g, ' ').trim()).slice(0, 50).join('')}${count > 1 ? `等${count}项` : ''}`;

/** Requests own execution eligibility; ordinary room tools retain their existing seat permissions. */
const NOTICES: Partial<Record<RequestEventKind, string>> = { completed: '你的 AI 做完了', question: '你的 AI 在问你', failed: '交给 AI 的事没做成' };

export class RequestStore {
  private room: Room;
  private now: () => Date;
  constructor(room: Room, now: () => Date = () => new Date()) { this.room = room; this.now = now; }
  private stamp() { return this.now().toISOString(); }
  private row(id: string) { return this.room.db.prepare('SELECT * FROM agent_requests WHERE id=?').get(id) as Row | undefined; }
  private events(row: Row) { return decode<StoredEvent[]>(row.history_json); }
  private source(row: Row) { return decode<Whisper>(row.source_snapshot_json); }
  /** 交给某人 AI 的事，本人名下哪个 AI 都算；谁领了，之后就由谁回报。 */
  private ownersAi(actor: Seat, row: Row) {
    return actor.kind === 'ai' && this.room.seat(String(row.target_ai_seat_id))?.owner === actor.owner;
  }
  private visible(actor: Seat, row: Row) {
    if (actor.kind === 'ai') return this.ownersAi(actor, row);
    const source = this.source(row);
    return source.from === actor.owner || source.to === actor.owner;
  }
  private readable(actor: Seat, id: string) {
    const row = this.row(id);
    if (!row || !this.visible(actor, row)) missing();
    return row;
  }
  private owner(actor: Seat, row: Row, attempt: number) {
    if (actor.kind !== 'human' || actor.id !== row.created_by) throw new RequestError(403, 'FORBIDDEN', '只有发起人能操作这项请求');
    this.attempt(row, attempt);
  }
  private attempt(row: Row, attempt: number) {
    if (Number(row.attempt) !== attempt) throw new RequestError(409, 'ATTEMPT_CONFLICT', '请求已进入另一尝试，请重新读取');
  }
  private agent(actor: Seat, row: Row, input: ClaimRef) {
    if (actor.kind !== 'ai' || actor.id !== row.target_ai_seat_id) throw new RequestError(403, 'FORBIDDEN', '只有指定AI能回报这项请求');
    this.attempt(row, input.attempt);
    if (!row.claim_id || row.claim_id !== input.claimId) conflict('当前领取资格已失效，请重新读取请求');
  }
  private out(actor: Seat, row: Row): AgentRequest {
    return {
      id: String(row.id), createdBy: String(row.created_by), targetAiSeatId: String(row.target_ai_seat_id),
      sourceWhisperId: String(row.source_whisper_id), sourceSnapshot: this.source(row),
      inputShareId: row.input_share_id as string | null, inputSnapshot: decode<RequestInputSnapshot | null>(row.input_snapshot_json),
      instruction: String(row.instruction), outputScope: 'room_new_doc', status: row.status as RequestStatus,
      attempt: Number(row.attempt), revision: Number(row.revision),
      ...(actor.kind === 'ai' && actor.id === row.target_ai_seat_id && row.claim_id ? { claimId: String(row.claim_id) } : {}),
      clientLabel: row.client_label as string | null, progress: row.progress as string | null,
      errorStage: row.error_stage as string | null, errorMessage: row.error_message as string | null,
      resultDocId: row.result_doc_id as string | null, resultVersion: row.result_version === null ? null : Number(row.result_version),
      resultSummary: row.result_summary as string | null, resultSources: row.result_sources_json ? decode<RequestSource[]>(row.result_sources_json) : [],
      history: this.events(row).map(({ fingerprint: _fingerprint, ...event }) => event),
      createdAt: String(row.created_at), updatedAt: String(row.updated_at), claimedAt: row.claimed_at as string | null, finishedAt: row.finished_at as string | null,
    };
  }
  private event(actor: Seat, row: Row, kind: RequestEventKind, details: Partial<StoredEvent> = {}): StoredEvent {
    return { kind, attempt: Number(row.attempt), actorId: actor.id, at: this.stamp(), ...details };
  }
  private change(actor: Seat, row: Row, kind: RequestEventKind, patch: Patch, details: Partial<StoredEvent> = {}) {
    const event = this.event(actor, row, kind, details);
    const update: Patch = { ...patch, updated_at: event.at, revision: Number(row.revision) + 1, history_json: JSON.stringify([...this.events(row), event]) };
    const keys = Object.keys(update);
    const result = this.room.db.prepare(`UPDATE agent_requests SET ${keys.map(k => `${k}=?`).join(',')} WHERE id=? AND status=? AND attempt=? AND revision=? AND claim_id IS ?`)
      .run(...Object.values(update), row.id, row.status, row.attempt, row.revision, row.claim_id);
    if (result.changes !== 1) conflict('请求刚刚发生变化，请重新读取');
    const after = this.row(String(row.id))!;
    const notice = NOTICES[kind];
    if (notice && actor.kind === 'ai') this.room.notifier?.({ seatId: String(row.created_by), kind: 'request', title: notice, body: kind === 'completed' ? String(after.result_summary ?? row.instruction).slice(0, 120) : kind === 'question' ? '打开房间回答它' : `「${row.instruction}」`.slice(0, 120) });
    return this.out(actor, after);
  }
  private replay(row: Row, operationId: string, payload: unknown) {
    const prior = this.events(row).find(e => e.attempt === Number(row.attempt) && e.operationId === operationId);
    if (!prior) return false;
    if (prior.fingerprint !== hash(payload)) conflict('同一操作编号不能用于不同内容');
    return true;
  }
  create(actor: Seat, input: CreateInput): AgentRequest {
    if (actor.kind !== 'human') throw new RequestError(403, 'FORBIDDEN', '请由本人明确提交委托');
    const instruction = text(input.instruction, 4000, '目标');
    const inputShareId = input.inputShareId ?? null;
    if (input.outputScope !== 'room_new_doc') bad('首轮结果位置必须为新共同文档');
    const old = this.room.db.prepare('SELECT * FROM agent_requests WHERE created_by=? AND client_request_id=?').get(actor.id, input.clientRequestId) as Row | undefined;
    if (old) {
      if (old.source_whisper_id !== input.sourceWhisperId || old.input_share_id !== inputShareId || old.instruction !== instruction || old.output_scope !== input.outputScope) conflict('同一提交编号不能用于不同内容');
      return this.out(actor, old);
    }
    const source = this.room.whisperMessage(actor, input.sourceWhisperId);
    if (!source) missing();
    const target = this.room.aiSeats(actor.owner)[0];
    if (!target) bad('请先在AI页面建立自己的AI接入');
    let snapshot: RequestInputSnapshot | null = null;
    if (inputShareId !== null) {
      const file = this.room.file(inputShareId);
      if (!file || file.mime !== 'application/pdf') bad('所选附件必须是一份已有的共享PDF');
      snapshot = { name: file.name, mime: file.mime, size: file.size, sha256: createHash('sha256').update(file.data).digest('hex') };
    }
    const id = randomUUID(), at = this.stamp();
    const event: RequestEvent = { kind: 'created', attempt: 1, actorId: actor.id, at };
    this.room.db.prepare(`INSERT INTO agent_requests (id,created_by,client_request_id,target_ai_seat_id,source_whisper_id,source_snapshot_json,input_share_id,input_snapshot_json,instruction,output_scope,status,history_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,'pending',?,?,?)`)
      .run(id, actor.id, input.clientRequestId, target.id, source.id, JSON.stringify(source), inputShareId, JSON.stringify(snapshot), instruction, input.outputScope, JSON.stringify([event]), at, at);
    return this.out(actor, this.row(id)!);
  }
  list(actor: Seat, filter: { peer?: string; status?: RequestStatus } = {}): AgentRequest[] {
    const rows = this.room.db.prepare('SELECT * FROM agent_requests ORDER BY updated_at DESC, rowid DESC').all() as Row[];
    return rows.filter(row => this.visible(actor, row) && (!filter.status || row.status === filter.status) && (!filter.peer || [this.source(row).from, this.source(row).to].includes(filter.peer))).slice(0, 50).map(row => this.out(actor, row));
  }
  page(actor: Seat, filter: RequestPageFilter = {}): RequestPage {
    const clauses: string[] = [], values: (string | number)[] = [];
    if (actor.kind === 'ai') {
      clauses.push("target_ai_seat_id IN (SELECT id FROM seats WHERE owner=? AND kind='ai')"); values.push(actor.owner);
    } else {
      clauses.push("(json_extract(source_snapshot_json,'$.from')=? OR json_extract(source_snapshot_json,'$.to')=?)");
      values.push(actor.owner, actor.owner);
      if (filter.mine) { clauses.push('created_by=?'); values.push(actor.id); }
    }
    if (filter.peer) {
      clauses.push("(json_extract(source_snapshot_json,'$.from')=? OR json_extract(source_snapshot_json,'$.to')=?)");
      values.push(filter.peer, filter.peer);
    }
    if (filter.status) { clauses.push('status=?'); values.push(filter.status); }
    if (filter.cursor !== undefined) {
      const cursor = this.room.db.prepare('SELECT rowid AS cursor_rowid,* FROM agent_requests WHERE id=?').get(filter.cursor) as Row | undefined;
      if (!cursor || !this.visible(actor, cursor)) missing();
      clauses.push('rowid<?'); values.push(Number(cursor.cursor_rowid));
    }
    const limit = Math.min(filter.limit ?? 50, 100);
    // Creation order stays stable when progress or status changes between page reads.
    const rows = this.room.db.prepare(`SELECT * FROM agent_requests WHERE ${clauses.join(' AND ')} ORDER BY rowid DESC LIMIT ?`).all(...values, limit + 1) as Row[];
    const selected = rows.slice(0, limit);
    return { requests: selected.map(row => this.out(actor, row)), nextCursor: rows.length > limit ? String(selected.at(-1)!.id) : null };
  }
  private batchOwner(actor: Seat): string {
    if (actor.kind === 'human') return actor.id;
    const human = this.room.seats().find(seat => seat.kind === 'human' && seat.owner === actor.owner);
    if (!human) missingBatch();
    return human.id;
  }
  saveBatch(actor: Seat, input: CreateBatchInput): RequestBatch {
    if (actor.kind !== 'human') throw new RequestError(403, 'FORBIDDEN', '请由本人明确保存所选批次');
    const items = input.items.map(({ requestId, attempt }) => ({ requestId, attempt }));
    if (new Set(items.map(item => item.requestId)).size !== items.length) bad('同一批次不能重复选择同一请求');
    // Adapters validate count and shape; current eligibility is checked under one write transaction.
    this.room.db.exec('BEGIN IMMEDIATE');
    try {
      const old = this.room.db.prepare('SELECT * FROM agent_request_batches WHERE created_by=? AND client_batch_id=?').get(actor.id, input.clientBatchId) as Row | undefined;
      if (old && JSON.stringify(decode<BatchItem[]>(old.items_json)) !== JSON.stringify(items)) conflict('同一批次提交编号不能用于不同条目或顺序');
      let first: Row | undefined;
      if (old) first = this.row(items[0].requestId);
      else {
        for (const item of items) {
          const row = this.row(item.requestId);
          if (!row || row.created_by !== actor.id || !this.visible(actor, row)) missing();
          this.attempt(row, item.attempt);
          if (row.status !== 'pending') conflict('只能保存尚未接收的本人请求，请刷新后重新选择');
          first ??= row;
        }
      }
      const title = input.title === undefined
        ? first ? defaultBatchTitle(String(first.instruction), items.length) : String(old!.title)
        : text(input.title.replace(/\s+/g, ' '), 120, '批次标题');
      if (old && old.title !== title) conflict('同一批次提交编号不能用于不同标题');
      const id = old ? String(old.id) : randomUUID();
      if (!old) this.room.db.prepare('INSERT INTO agent_request_batches (id,created_by,client_batch_id,title,items_json,created_at) VALUES (?,?,?,?,?,?)')
        .run(id, actor.id, input.clientBatchId, title, JSON.stringify(items), this.stamp());
      const batch = this.getBatch(actor, id);
      this.room.db.exec('COMMIT');
      return batch;
    } catch (error) { this.room.db.exec('ROLLBACK'); throw error; }
  }
  listBatches(actor: Seat, filter: BatchPageFilter = {}): BatchPage {
    const ownerId = this.batchOwner(actor);
    const values: (string | number)[] = [ownerId];
    let boundary = '';
    if (filter.cursor !== undefined) {
      const cursor = this.room.db.prepare('SELECT rowid AS cursor_rowid,created_by FROM agent_request_batches WHERE id=?').get(filter.cursor) as Row | undefined;
      if (!cursor || cursor.created_by !== ownerId) missingBatch();
      boundary = ' AND rowid<?'; values.push(Number(cursor.cursor_rowid));
    }
    const limit = Math.min(filter.limit ?? 20, 100);
    const rows = this.room.db.prepare(`SELECT * FROM agent_request_batches WHERE created_by=?${boundary} ORDER BY rowid DESC LIMIT ?`).all(...values, limit + 1) as Row[];
    const selected = rows.slice(0, limit);
    return {
      batches: selected.map(row => ({ id: String(row.id), title: String(row.title), createdAt: String(row.created_at), itemCount: decode<BatchItem[]>(row.items_json).length })),
      nextCursor: rows.length > limit ? String(selected.at(-1)!.id) : null,
    };
  }
  getBatch(actor: Seat, id: string): RequestBatch {
    const row = this.room.db.prepare('SELECT * FROM agent_request_batches WHERE id=?').get(id) as Row | undefined;
    if (!row || row.created_by !== this.batchOwner(actor)) missingBatch();
    const items = decode<BatchItem[]>(row.items_json);
    return {
      id: String(row.id), createdBy: String(row.created_by), title: String(row.title), createdAt: String(row.created_at), items,
      entries: items.map(item => {
        const request = this.row(item.requestId);
        return { ...item, request: request && this.visible(actor, request) ? this.out(actor, request) : null };
      }),
    };
  }
  get(actor: Seat, id: string) { return this.out(actor, this.readable(actor, id)); }
  context(actor: Seat, id: string): AgentRequest & { memory?: string } {
    const request = this.get(actor, id), memory = this.room.memoryText();
    return memory ? { ...request, memory } : request;
  }
  claim(actor: Seat, id: string, input: ClaimInput) {
    const row = this.readable(actor, id);
    if (!this.ownersAi(actor, row)) throw new RequestError(403, 'FORBIDDEN', '只有指定AI能领取请求');
    this.attempt(row, input.expectedAttempt);
    if (row.claim_id === input.claimId) return this.out(actor, row);
    if (row.status !== 'pending') conflict('这项请求已被领取或已结束');
    return this.change(actor, row, 'claimed', { status: 'working', target_ai_seat_id: actor.id, claim_id: input.claimId, client_label: text(input.clientLabel, 120, '客户端名称'), claimed_at: this.stamp() });
  }
  report(actor: Seat, id: string, input: ReportInput) {
    const row = this.readable(actor, id); this.agent(actor, row, input);
    const message = text(input.message, input.kind === 'progress' ? 500 : 2000, '回报');
    const payload = { kind: input.kind, message, stage: input.stage ?? null };
    if (this.replay(row, input.operationId, payload)) return this.out(actor, row);
    if (row.status !== 'working' && !(input.kind === 'failed' && row.status === 'needs_input')) conflict('当前状态不能接收执行回报');
    if (input.kind === 'failed' && !input.stage) bad('失败回报需要说明环节');
    return this.change(actor, row, input.kind, input.kind === 'failed'
      ? { status: 'failed', error_stage: input.stage!, error_message: message, finished_at: this.stamp() }
      : { progress: message }, { operationId: input.operationId, fingerprint: hash(payload), message });
  }
  complete(actor: Seat, id: string, input: CompleteInput): AgentRequest {
    this.room.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.readable(actor, id); this.agent(actor, row, input);
      let result: AgentRequest;
      if (row.status === 'done') result = this.out(actor, row);
      else {
        if (row.status !== 'working') conflict('只有正在处理的请求可以发布结果');
        const title = text(input.title, 120, '标题'), body = text(input.body, 50000, '笔记正文'), summary = text(input.summary, 500, '摘要');
        const sources = this.resultSources(row, input.sources);
        const doc = this.room.createDoc(actor.id, { title, body });
        result = this.change(actor, row, 'completed', { status: 'done', result_doc_id: doc.id, result_version: doc.n, result_summary: summary, result_sources_json: JSON.stringify(sources), finished_at: this.stamp() }, { resultDocId: doc.id, resultVersion: doc.n });
      }
      this.room.db.exec('COMMIT');
      return result;
    } catch (error) { this.room.db.exec('ROLLBACK'); throw error; }
  }
  private resultSources(row: Row, sources: RequestSource[]): RequestSource[] {
    const pdfSources = sources.filter((source): source is RequestPdfSource => 'shareId' in source);
    if (row.input_share_id === null ? pdfSources.length !== 0 : pdfSources.length !== 1) bad('PDF来源必须且只能引用本请求选定的那份PDF');
    return sources.map(source => {
      if ('shareId' in source) {
        if (source.shareId !== row.input_share_id) bad('PDF来源必须是本请求选定的那份PDF');
        if (!source.pages.length || source.pages.some(n => !Number.isInteger(n) || n < 1 || n > 1000)) bad('来源页码须为1–1000的正整数');
        return { shareId: source.shareId, pages: [...new Set(source.pages)] };
      }
      // URL syntax and protocol are owned here; HTTP/MCP schemas only validate the shape.
      const value = text(source.url, 2000, '网页来源');
      let url: URL;
      try { url = new URL(value); } catch { bad('网页来源格式不正确'); }
      if (url.protocol !== 'https:' && url.protocol !== 'http:') bad('网页来源仅支持http或https');
      if (url.toString().length > 2000) bad('网页来源规范化后最多2000个字符');
      const title = source.title === undefined ? undefined : text(source.title, 120, '网页标题');
      return { url: url.toString(), ...(title === undefined ? {} : { title }) };
    });
  }
  retry(actor: Seat, id: string, input: AttemptInput) {
    const row = this.readable(actor, id); this.owner(actor, row, input.expectedAttempt);
    if (row.status !== 'failed') conflict('只有失败的请求可以重试');
    return this.change(actor, row, 'retried', { status: 'pending', attempt: Number(row.attempt) + 1, claim_id: null, client_label: null, progress: null, error_stage: null, error_message: null, claimed_at: null, finished_at: null }, { message: '发起人明确重试' });
  }
  withdraw(actor: Seat, id: string, input: AttemptInput) {
    const row = this.readable(actor, id); this.owner(actor, row, input.expectedAttempt);
    if (row.status !== 'pending') conflict('只能撤回尚未领取的请求');
    return this.change(actor, row, 'withdrawn', { status: 'cancelled', finished_at: this.stamp() });
  }
  abandon(actor: Seat, id: string, input: AttemptInput) {
    const row = this.readable(actor, id); this.owner(actor, row, input.expectedAttempt);
    if (!['working', 'needs_input', 'cancel_requested'].includes(String(row.status))) conflict('当前没有可人工结束的执行尝试');
    const message = '发起人人工结束此尝试；外部进程可能仍在运行';
    return this.change(actor, row, 'abandoned', { status: 'failed', claim_id: null, error_stage: 'client', error_message: message, finished_at: this.stamp() }, { message });
  }
  ask(actor: Seat, id: string, input: AskInput) {
    const row = this.readable(actor, id); this.agent(actor, row, input);
    const question = text(input.question, 2000, '补充问题'), payload = { kind: 'question', question };
    if (this.replay(row, input.operationId, payload)) return this.out(actor, row);
    if (row.status !== 'working') conflict('当前状态不能提出补充问题');
    return this.change(actor, row, 'question', { status: 'needs_input', progress: null }, { operationId: input.operationId, fingerprint: hash(payload), question, message: question });
  }
  input(actor: Seat, id: string, input: AnswerInput) {
    const row = this.readable(actor, id); this.owner(actor, row, input.expectedAttempt);
    const answer = text(input.answer, 4000, '补充回答'), payload = { kind: 'input_reply', answer };
    if (this.replay(row, input.operationId, payload)) return this.out(actor, row);
    if (row.status !== 'needs_input') conflict('当前没有待补充的问题');
    const events = this.events(row).filter(e => e.attempt === Number(row.attempt));
    if (events.findLastIndex(e => e.kind === 'input_reply') > events.findLastIndex(e => e.kind === 'question')) conflict('问题已回答，正在等AI继续');
    return this.change(actor, row, 'input_reply', {}, { operationId: input.operationId, fingerprint: hash(payload), answer, message: answer });
  }
  resume(actor: Seat, id: string, input: OperationInput) {
    const row = this.readable(actor, id); this.agent(actor, row, input);
    const payload = { kind: 'resume' };
    if (this.replay(row, input.operationId, payload)) return this.out(actor, row);
    if (row.status !== 'needs_input') conflict('当前状态不需要继续接收');
    const events = this.events(row).filter(e => e.attempt === Number(row.attempt));
    if (events.findLastIndex(e => e.kind === 'input_reply') <= events.findLastIndex(e => e.kind === 'question')) conflict('发起人尚未回答补充问题');
    return this.change(actor, row, 'resume', { status: 'working' }, { operationId: input.operationId, fingerprint: hash(payload) });
  }
  cancel(actor: Seat, id: string, input: AttemptInput) {
    const row = this.readable(actor, id); this.owner(actor, row, input.expectedAttempt);
    if (row.status === 'cancel_requested') return this.out(actor, row);
    if (!['working', 'needs_input'].includes(String(row.status))) conflict('只有已领取且未结束的请求可以请求取消');
    return this.change(actor, row, 'cancel_request', { status: 'cancel_requested' }, { message: '等待执行方确认停止；外部进程尚未证实停止' });
  }
  cancelAck(actor: Seat, id: string, input: OperationInput) {
    const row = this.readable(actor, id); this.agent(actor, row, input);
    const payload = { kind: 'cancel_ack' };
    if (this.replay(row, input.operationId, payload)) return this.out(actor, row);
    if (row.status !== 'cancel_requested') conflict('当前没有等待确认的取消请求');
    return this.change(actor, row, 'cancel_ack', { status: 'cancelled', finished_at: this.stamp() }, { operationId: input.operationId, fingerprint: hash(payload), message: '执行方已确认停止' });
  }
  docOrigin(actor: Seat, docId: string): DocOrigin | null {
    const row = this.room.db.prepare("SELECT * FROM agent_requests WHERE result_doc_id=? AND status='done'").get(docId) as Row | undefined;
    if (!row) return null;
    const file = decode<RequestInputSnapshot | null>(row.input_snapshot_json);
    return {
      inputShareId: row.input_share_id as string | null, inputName: file?.name ?? null, aiSeatId: String(row.target_ai_seat_id), resultVersion: Number(row.result_version),
      sources: decode<RequestSource[]>(row.result_sources_json).map(source => 'shareId' in source ? { ...source, name: file?.name ?? source.shareId } : source),
      ...(this.visible(actor, row) ? { requestId: String(row.id), sourceWhisperId: String(row.source_whisper_id) } : {}),
    };
  }
}
