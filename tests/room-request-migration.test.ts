import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Room } from '../room/store.ts';
import { RequestStore } from '../room/requests.ts';

// The deployed PDF-only schema, plus one retained extension column and index.
const LEGACY_REQUEST_SCHEMA = `CREATE TABLE agent_requests (
  id TEXT PRIMARY KEY,
  created_by TEXT NOT NULL REFERENCES seats(id), client_request_id TEXT NOT NULL,
  target_ai_seat_id TEXT NOT NULL REFERENCES seats(id), source_whisper_id TEXT NOT NULL REFERENCES whispers(id),
  source_snapshot_json TEXT NOT NULL, input_share_id TEXT NOT NULL REFERENCES items(id),
  input_snapshot_json TEXT NOT NULL, instruction TEXT NOT NULL,
  output_scope TEXT NOT NULL CHECK(output_scope='room_new_doc'),
  status TEXT NOT NULL CHECK(status IN ('pending','working','done','failed','cancelled','needs_input','cancel_requested')),
  attempt INTEGER NOT NULL DEFAULT 1 CHECK(attempt>0), revision INTEGER NOT NULL DEFAULT 1,
  claim_id TEXT, client_label TEXT, progress TEXT, error_stage TEXT, error_message TEXT,
  result_doc_id TEXT REFERENCES docs(id), result_version INTEGER, result_summary TEXT, result_sources_json TEXT,
  history_json TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  claimed_at TEXT, finished_at TEXT, extra_note TEXT NOT NULL DEFAULT 'retained extension',
  UNIQUE(created_by,client_request_id),
  FOREIGN KEY(result_doc_id,result_version) REFERENCES doc_versions(doc_id,n)
);
CREATE INDEX requests_target_status ON agent_requests(target_ai_seat_id,status,updated_at);
CREATE INDEX legacy_extra_note ON agent_requests(extra_note);
CREATE TRIGGER legacy_progress AFTER UPDATE OF progress ON agent_requests BEGIN SELECT 1; END;`;

test('旧PDF请求表单事务迁移保留全列rowid/状态/结果/约束/索引，身份凭据不变且重开幂等', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'room-general-request-migration-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'room.db');
  const legacy = new Room(path);
  legacy.db.exec('DROP TABLE agent_requests');
  legacy.db.exec(LEGACY_REQUEST_SCHEMA);
  // Rows below are written by today's RequestStore, which records acceptance; that column has its own upgrade test.
  legacy.db.exec('ALTER TABLE agent_requests ADD COLUMN accepted_at TEXT');
  legacy.db.exec('ALTER TABLE agent_requests ADD COLUMN pinned_ai INTEGER NOT NULL DEFAULT 0');
  legacy.db.exec('ALTER TABLE agent_requests ADD COLUMN review_ai_seat_id TEXT; ALTER TABLE agent_requests ADD COLUMN review_state TEXT; ALTER TABLE agent_requests ADD COLUMN review_verdict TEXT; ALTER TABLE agent_requests ADD COLUMN review_text TEXT; ALTER TABLE agent_requests ADD COLUMN review_accepted_at TEXT');
  const registered = await legacy.register(legacy.createLink(), 'Mia', 'migration-test-password-123');
  const human = legacy.webSeat(registered.session)!, ai = legacy.seatByToken(registered.ai)!;
  const other = legacy.invite('朋友');
  legacy.invite('停用旧身份');
  legacy.revoke('停用旧身份');
  legacy.setDisplayName(human.id, '昵称保留');
  const message = legacy.whisper(legacy.seatByToken(other.human)!.id, human.owner, '保留旧请求来源');
  const pdf = legacy.shareFile(human.id, '旧PDF.pdf', Buffer.from('%PDF-1.4\n%%EOF'));
  const store = new RequestStore(legacy);
  const inputs = Array.from({ length: 5 }, () => ({ clientRequestId: randomUUID(), sourceWhisperId: message.id, inputShareId: pdf.id, instruction: '整理旧PDF', outputScope: 'room_new_doc' as const }));
  const [pending, working, done, waiting, failed] = inputs.map(input => store.create(human, input));
  const claimId = randomUUID();
  for (const request of [working, done, waiting, failed]) store.claim(ai, request.id, { expectedAttempt: 1, claimId, clientLabel: '旧客户端' });
  store.complete(ai, done.id, { attempt: 1, claimId, title: '旧结果', body: '不可丢失的原结果', summary: '旧摘要', sources: [{ shareId: pdf.id, pages: [1] }] });
  store.ask(ai, waiting.id, { attempt: 1, claimId, operationId: randomUUID(), question: '保留旧问题' });
  store.report(ai, failed.id, { attempt: 1, claimId, operationId: randomUUID(), kind: 'failed', stage: 'read', message: '保留旧失败' });
  legacy.db.exec('UPDATE agent_requests SET rowid=rowid*10');
  const rows = legacy.db.prepare('SELECT rowid,* FROM agent_requests ORDER BY rowid').all();
  const objects = legacy.db.prepare("SELECT type,name,sql FROM sqlite_master WHERE tbl_name='agent_requests' AND type IN ('index','trigger') AND sql IS NOT NULL ORDER BY type,name").all();
  const foreignKeys = legacy.db.prepare('PRAGMA foreign_key_list(agent_requests)').all();
  const seats = legacy.db.prepare('SELECT * FROM seats ORDER BY id').all();
  const accounts = legacy.db.prepare('SELECT * FROM accounts ORDER BY seat_id').all();
  const sessions = legacy.db.prepare('SELECT * FROM web_sessions ORDER BY token_hash').all();
  const oldVersion = legacy.version();
  legacy.db.close();

  const migrated = new Room(path);
  assert.equal(migrated.db.prepare('PRAGMA foreign_keys').get()!.foreign_keys, 1);
  assert.deepEqual(migrated.db.prepare('SELECT rowid,* FROM agent_requests ORDER BY rowid').all(), rows);
  assert.deepEqual(migrated.db.prepare("SELECT type,name,sql FROM sqlite_master WHERE tbl_name='agent_requests' AND type IN ('index','trigger') AND sql IS NOT NULL ORDER BY type,name").all(), objects);
  assert.deepEqual(migrated.db.prepare('PRAGMA foreign_key_list(agent_requests)').all(), foreignKeys);
  assert.deepEqual(migrated.db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal(migrated.db.prepare('PRAGMA table_info(agent_requests)').all().find(column => column.name === 'input_share_id')!.notnull, 0);
  assert.equal(migrated.db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='agent_requests_optional_input'").get()!.n, 0);
  assert.deepEqual(migrated.db.prepare('SELECT * FROM seats ORDER BY id').all(), seats);
  assert.deepEqual(migrated.db.prepare('SELECT * FROM accounts ORDER BY seat_id').all(), accounts);
  assert.deepEqual(migrated.db.prepare('SELECT * FROM web_sessions ORDER BY token_hash').all(), sessions);
  assert.equal(migrated.webSeat(registered.session)!.id, human.id);
  assert.equal(migrated.seatByToken(registered.ai)!.id, ai.id);
  assert.equal(migrated.version(), oldVersion);
  assert.throws(() => migrated.db.prepare('UPDATE agent_requests SET attempt=0 WHERE id=?').run(pending.id), /CHECK/);
  assert.throws(() => migrated.db.prepare("UPDATE agent_requests SET status='unknown' WHERE id=?").run(pending.id), /CHECK/);
  assert.throws(() => migrated.db.prepare("UPDATE agent_requests SET input_share_id='missing' WHERE id=?").run(pending.id), /FOREIGN KEY/);
  assert.throws(() => migrated.db.prepare('UPDATE agent_requests SET client_request_id=? WHERE id=?').run(inputs[0].clientRequestId, working.id), /UNIQUE/);
  assert.throws(() => migrated.db.prepare('UPDATE agent_requests SET id=? WHERE id=?').run(pending.id, working.id), /UNIQUE/);
  const restored = new RequestStore(migrated);
  assert.equal(restored.get(ai, working.id).claimId, claimId);
  const fixedResult = restored.get(ai, done.id);
  assert.equal(migrated.doc(fixedResult.resultDocId!, fixedResult.resultVersion!)!.body, '不可丢失的原结果');
  const plain = restored.create(human, { clientRequestId: randomUUID(), sourceWhisperId: message.id, instruction: '普通任务', outputScope: 'room_new_doc' });
  assert.equal(plain.inputShareId, null);
  restored.claim(ai, plain.id, { expectedAttempt: 1, claimId, clientLabel: '新客户端' });
  assert.equal(restored.complete(ai, plain.id, { attempt: 1, claimId, title: '普通结果', body: '没有假PDF的结果', summary: '完成', sources: [] }).status, 'done');
  const finalRows = migrated.db.prepare('SELECT rowid,* FROM agent_requests ORDER BY rowid').all();
  migrated.db.close();

  const reopened = new Room(path);
  t.after(() => reopened.db.close());
  assert.deepEqual(reopened.db.prepare('SELECT rowid,* FROM agent_requests ORDER BY rowid').all(), finalRows);
  assert.equal(reopened.webSeat(registered.session)!.displayName, '昵称保留');
  assert.equal(reopened.seatByToken(registered.ai)!.owner, 'Mia');
  assert.deepEqual(reopened.db.prepare('PRAGMA foreign_key_check').all(), []);
});
