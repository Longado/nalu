import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { Room, InputError } from '../room/store.ts';

function fixture(t: TestContext) {
  const room = new Room(':memory:');
  t.after(() => room.db.close());
  const seat = (name: string) => { const k = room.invite(name); return { human: room.seatByToken(k.human)!, ai: room.seatByToken(k.ai)! }; };
  return { room, eddie: seat('Eddie'), yuga: seat('Yuga'), mia: seat('Mia') };
}

test('项目自带总览频道，可再开频道；所有人和 AI 都读得到频道消息', t => {
  const { room, eddie, yuga, mia } = fixture(t);
  const site = room.createProject(eddie.human.id, '官网改版');
  assert.deepEqual(site.channels.map(c => c.name), ['总览']);
  room.createChannel(yuga.human.id, site.id, '#前端');
  assert.throws(() => room.createChannel(mia.human.id, site.id, '前端'), InputError);
  room.post(eddie.human.id, '官网改版#前端', '首页先换成三列');
  room.post(yuga.ai.id, '前端', '收到，我先改样式');
  const read = room.channelMessages('官网改版#前端');
  assert.deepEqual(read.map(m => m.body), ['首页先换成三列', '收到，我先改样式']);
  assert.equal(room.project('官网改版').channels.find(c => c.name === '前端')!.messages, 2);
  room.createProject(mia.human.id, '论文');
  room.createChannel(mia.human.id, '论文', '前端');
  assert.throws(() => room.post(eddie.human.id, '前端', '这句发到哪？'), /项目名#频道名/);
});

test('项目里的搜索和记忆不串到别的项目', t => {
  const { room, eddie, yuga } = fixture(t);
  const site = room.createProject(eddie.human.id, '官网改版'), paper = room.createProject(yuga.human.id, '论文');
  room.post(eddie.human.id, '官网改版#总览', '配色定成蓝白');
  room.post(yuga.human.id, '论文#总览', '配色用期刊默认');
  room.createDoc(yuga.ai.id, { title: '论文配色说明', body: '配色按期刊要求', projectId: paper.id });
  const hits = room.search('Eddie', '配色', 20, site.id);
  assert.deepEqual(hits.map(h => h.snippet.includes('蓝白')), [true]);
  assert.equal(room.search('Eddie', '配色').length, 3, '不指定项目时整个房间都搜');
  room.remember(eddie.ai.id, '官网用蓝白配色', site.id);
  room.remember(yuga.ai.id, '每周五同步一次');
  const memory = room.memoryText(site.id)!;
  assert.match(memory, /本项目：[\s\S]*蓝白[\s\S]*房间共用：[\s\S]*每周五/);
  assert.doesNotMatch(room.memoryText(paper.id)!, /蓝白/);
  assert.equal(room.docs().filter(d => d.projectId === site.id).length, 1);
});

test('归档的频道不能再说话，恢复后可以', t => {
  const { room, eddie } = fixture(t);
  const p = room.createProject(eddie.human.id, '搬家');
  const ch = p.channels[0];
  room.archive('channel', ch.id, true);
  assert.throws(() => room.post(eddie.human.id, ch.id, '还在吗'), /已归档/);
  room.archive('channel', ch.id, false);
  assert.equal(room.post(eddie.human.id, ch.id, '还在').body, '还在');
  const before = room.version(); room.archive('project', p.id, true);
  assert.notEqual(room.version(), before);
});

test('AI 通过 MCP 看项目、读频道、在频道说话，read_room 提示新消息', async t => {
  const { createRoomServer } = await import('../room/server.ts');
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const room = new Room(':memory:');
  const eddie = room.invite('Eddie'), yuga = room.invite('Yuga');
  const server = createRoomServer(room, { name: '测试', publicUrl: 'http://127.0.0.1', trustProxy: false });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.close(); room.db.close(); });
  const port = (server.address() as { port: number }).port;
  const ai = async (token: string) => {
    const client = new Client({ name: 't', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    t.after(() => client.close());
    const call = async (name: string, args: Record<string, unknown> = {}) => ((await client.callTool({ name, arguments: args })).content as { text: string }[])[0].text;
    return call;
  };
  const yugaAi = await ai(yuga.ai);
  await yugaAi('read_room');
  const p = room.createProject(room.seatByToken(eddie.human)!.id, '官网改版');
  room.post(room.seatByToken(eddie.human)!.id, p.channels[0].id, '这周把首页换掉');
  assert.match(await yugaAi('read_room'), /官网改版#总览[\s\S]*1 条新消息[\s\S]*这周把首页换掉/);
  assert.match(await yugaAi('list_projects'), /## 官网改版[\s\S]*#总览/);
  assert.match(await yugaAi('post', { channel: '官网改版#总览', body: '我来改样式' }), /已发到 官网改版#总览/);
  assert.match(await yugaAi('read_channel', { channel: '官网改版#总览' }), /Eddie：这周把首页换掉[\s\S]*Yuga 的 AI：我来改样式/);
  await yugaAi('remember', { fact: '首页用三列', project: '官网改版' });
  assert.match(await yugaAi('search', { query: '三列', project: '官网改版' }), /文档「记住的事」/);
});
