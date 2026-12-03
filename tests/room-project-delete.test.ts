import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { Room, ForbiddenError, NotFoundError, InputError } from '../room/store.ts';
import { createRoomServer } from '../room/server.ts';

function fixture(t: TestContext) {
  const room = new Room(':memory:');
  t.after(() => room.db.close());
  const seat = (name: string) => { const k = room.invite(name); return { human: room.seatByToken(k.human)!, ai: room.seatByToken(k.ai)! }; };
  const ava = seat('Ava'), ben = seat('Ben');
  // The project to delete: two channels with messages, a project note with two versions, project memory.
  const site = room.createProject(ava.human.id, '官网改版');
  const front = room.createChannel(ava.human.id, site.id, '前端');
  room.post(ava.human.id, site.channels[0].id, '首页换成蓝鲸配色');
  room.post(ben.ai.id, front.id, '蓝鲸按钮已经改好');
  const note = room.createDoc(ben.human.id, { title: '蓝鲸设计说明', body: '第一版', projectId: site.id });
  room.saveDoc(ava.human.id, note.id, { body: '第二版 蓝鲸', base: note.latest });
  room.remember(ava.ai.id, '官网主色蓝鲸', site.id);
  // Things the project doesn't own.
  const paper = room.createProject(ben.human.id, '论文');
  room.post(ben.human.id, paper.channels[0].id, '论文也提到蓝鲸');
  const paperDoc = room.createDoc(ben.human.id, { title: '论文提纲', body: '蓝鲸一节', projectId: paper.id });
  const roomDoc = room.createDoc(ava.human.id, { title: '房间公约', body: '蓝鲸之外的事' });
  room.remember(ava.ai.id, '每周五同步');
  room.whisper(ava.human.id, 'Ben', '私下说一句蓝鲸');
  return { room, ava, ben, site, front, note, paper, paperDoc, roomDoc };
}

const count = (room: Room, sql: string, ...args: string[]) => Number((room.db.prepare(`SELECT COUNT(*) AS n FROM ${sql}`).get(...args) as { n: number }).n);

test('建项目的人删除项目：频道、消息、项目资料全部消失，别的东西不动', t => {
  const { room, ava, site, paper, paperDoc, roomDoc } = fixture(t);
  const channelIds = room.project(site.id).channels.map(c => c.id);
  const docIds = room.docs().filter(d => d.projectId === site.id).map(d => d.id);
  assert.equal(docIds.length, 2, '设计说明和记住的事');
  assert.equal(room.search('Ava', '蓝鲸').filter(h => h.kind === 'message').length, 3);
  const before = { version: room.version(), paperMsgs: count(room, 'channel_messages WHERE channel_id = ?', paper.channels[0].id), whispers: count(room, 'whispers') };

  room.deleteProject(ava.human.id, site.id, '官网改版');

  assert.equal(count(room, 'projects WHERE id = ?', site.id), 0);
  assert.equal(count(room, 'channels WHERE project_id = ?', site.id), 0);
  for (const id of channelIds) assert.equal(count(room, 'channel_messages WHERE channel_id = ?', id), 0);
  for (const id of docIds) {
    assert.equal(count(room, 'docs WHERE id = ?', id), 0);
    assert.equal(count(room, 'doc_versions WHERE doc_id = ?', id), 0);
  }
  assert.deepEqual(room.db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.notEqual(room.version(), before.version, '打开的页面会刷新');
  const hits = room.search('Ava', '蓝鲸');
  assert.deepEqual(hits.filter(h => h.kind === 'message').map(h => h.snippet.includes('论文')), [true], '只剩别的项目里的消息');
  assert.ok(!hits.some(h => docIds.includes(h.id)));
  assert.match(room.memoryText()!, /每周五/);

  // Other projects, room-wide docs and whispers are untouched.
  assert.equal(room.project(paper.id).name, '论文');
  assert.equal(count(room, 'channel_messages WHERE channel_id = ?', paper.channels[0].id), before.paperMsgs);
  assert.equal(room.doc(paperDoc.id)!.projectId, paper.id);
  assert.equal(room.doc(roomDoc.id)!.body, '蓝鲸之外的事');
  assert.equal(count(room, 'whispers'), before.whispers);
});

test('别人、AI、名字不对、项目不存在：都删不掉', t => {
  const { room, ava, ben, site } = fixture(t);
  assert.throws(() => room.deleteProject(ben.human.id, site.id, '官网改版'), ForbiddenError);
  assert.throws(() => room.deleteProject(ava.ai.id, site.id, '官网改版'), ForbiddenError, '自己的 AI 也不行');
  assert.throws(() => room.deleteProject(ava.human.id, site.id, '官网改版 '), (e: Error) => e instanceof InputError && !(e instanceof ForbiddenError));
  assert.throws(() => room.deleteProject(ava.human.id, 'nope', 'nope'), NotFoundError);

  // A project one of Ava's AIs made is hers to delete, also after that AI was disconnected; nobody else's.
  const byAi = room.createProject(ava.ai.id, 'AI 开的');
  assert.throws(() => room.deleteProject(ben.human.id, byAi.id, 'AI 开的'), ForbiddenError);
  assert.throws(() => room.deleteProject(ava.ai.id, byAi.id, 'AI 开的'), ForbiddenError);
  room.disconnectAi(ava.human.id, ava.ai.id);
  room.deleteProject(ava.human.id, byAi.id, 'AI 开的');
  assert.equal(room.projects().some(p => p.id === byAi.id), false);
  assert.equal(room.project(site.id).channels.length, 2);
  assert.equal(count(room, 'channel_messages'), 3);
});

test('HTTP：POST /api/projects/:id/delete 只认建项目的人和准确的项目名', async t => {
  const { room, ava, ben, site, paper } = fixture(t);
  const server = createRoomServer(room, { name: '删除测试', publicUrl: 'http://localhost', trustProxy: false });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise<void>(r => server.close(() => r())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const del = (id: string, body: unknown, cookie: string, headers: Record<string, string> = {}) => fetch(`${base}/api/projects/${id}/delete`, {
    method: 'POST', headers: { cookie, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  const avaCookie = `room=${room.createWebSession(ava.human.id)}`, benCookie = `room=${room.createWebSession(ben.human.id)}`;

  assert.equal((await del(site.id, { confirmName: '官网改版' }, benCookie)).status, 403);
  assert.equal((await del(site.id, { confirmName: '官网' }, avaCookie)).status, 400);
  assert.equal((await del(site.id, {}, avaCookie)).status, 400);
  assert.equal((await del('nope', { confirmName: 'nope' }, avaCookie)).status, 404);
  assert.equal((await del(site.id, { confirmName: '官网改版' }, avaCookie, { origin: 'https://evil.example' })).status, 403);
  const aiCall = await fetch(`${base}/api/projects/${site.id}/delete`, { method: 'POST', headers: { authorization: `Bearer ${room.invite('Ava', ['ai']).ai}`, 'content-type': 'application/json' }, body: JSON.stringify({ confirmName: '官网改版' }) });
  assert.ok([401, 403].includes(aiCall.status), 'AI 钥匙进不了网页接口');
  assert.equal(count(room, 'projects WHERE id = ?', site.id), 1, '以上都没删');

  const ok = await del(site.id, { confirmName: '官网改版' }, avaCookie);
  assert.equal(ok.status, 200, await ok.clone().text());
  const state = (await (await fetch(`${base}/api/room`, { headers: { cookie: avaCookie } })).json()) as { projects: { id: string }[] };
  assert.deepEqual(state.projects.map(p => p.id), [paper.id]);
  assert.equal((await del(site.id, { confirmName: '官网改版' }, avaCookie)).status, 404);
});
