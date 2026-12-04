import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { Room, InputError } from '../room/store.ts';

function fixture(t: TestContext) {
  const room = new Room(':memory:');
  t.after(() => room.db.close());
  const seat = (name: string) => { const k = room.invite(name); return { human: room.seatByToken(k.human)!, ai: room.seatByToken(k.ai)! }; };
  return { room, ava: seat('Ava'), ben: seat('Ben'), mia: seat('Mia') };
}

test('项目自带总览频道，可再开频道；所有人和 AI 都读得到频道消息', t => {
  const { room, ava, ben, mia } = fixture(t);
  const site = room.createProject(ava.human.id, '官网改版');
  assert.deepEqual(site.channels.map(c => c.name), ['总览']);
  room.createChannel(ben.human.id, site.id, '#前端');
  assert.throws(() => room.createChannel(mia.human.id, site.id, '前端'), InputError);
  room.post(ava.human.id, '官网改版#前端', '首页先换成三列');
  room.post(ben.ai.id, '前端', '收到，我先改样式');
  const read = room.channelMessages('官网改版#前端');
  assert.deepEqual(read.map(m => m.body), ['首页先换成三列', '收到，我先改样式']);
  assert.equal(room.project('官网改版').channels.find(c => c.name === '前端')!.messages, 2);
  room.createProject(mia.human.id, '论文');
  room.createChannel(mia.human.id, '论文', '前端');
  assert.throws(() => room.post(ava.human.id, '前端', '这句发到哪？'), /项目名#频道名/);
});

test('项目里的搜索和记忆不串到别的项目', t => {
  const { room, ava, ben } = fixture(t);
  const site = room.createProject(ava.human.id, '官网改版'), paper = room.createProject(ben.human.id, '论文');
  room.post(ava.human.id, '官网改版#总览', '配色定成蓝白');
  room.post(ben.human.id, '论文#总览', '配色用期刊默认');
  room.createDoc(ben.ai.id, { title: '论文配色说明', body: '配色按期刊要求', projectId: paper.id });
  const hits = room.search('Ava', '配色', 20, site.id);
  assert.deepEqual(hits.map(h => h.snippet.includes('蓝白')), [true]);
  assert.equal(room.search('Ava', '配色').length, 3, '不指定项目时整个房间都搜');
  room.remember(ava.ai.id, '官网用蓝白配色', site.id);
  room.remember(ben.ai.id, '每周五同步一次');
  const memory = room.memoryText(site.id)!;
  assert.match(memory, /本项目：[\s\S]*蓝白[\s\S]*房间共用：[\s\S]*每周五/);
  assert.doesNotMatch(room.memoryText(paper.id)!, /蓝白/);
  assert.equal(room.docs().filter(d => d.projectId === site.id).length, 1);
});

test('归档的频道不能再说话，恢复后可以', t => {
  const { room, ava } = fixture(t);
  const p = room.createProject(ava.human.id, '搬家');
  const ch = p.channels[0];
  room.archive('channel', ch.id, true);
  assert.throws(() => room.post(ava.human.id, ch.id, '还在吗'), /已归档/);
  room.archive('channel', ch.id, false);
  assert.equal(room.post(ava.human.id, ch.id, '还在').body, '还在');
  const before = room.version(); room.archive('project', p.id, true);
  assert.notEqual(room.version(), before);
});

test('AI 通过 MCP 看项目、读频道、在频道说话，read_room 提示新消息', async t => {
  const { createRoomServer } = await import('../room/server.ts');
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const room = new Room(':memory:');
  const ava = room.invite('Ava'), ben = room.invite('Ben');
  const server = createRoomServer(room, { name: '测试', publicUrl: 'http://127.0.0.1', trustProxy: false });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.close(); room.db.close(); });
  const port = (server.address() as { port: number }).port;
  const ai = async (token: string) => {
    const client = new Client({ name: 'codex', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    t.after(() => client.close());
    const call = async (name: string, args: Record<string, unknown> = {}) => ((await client.callTool({ name, arguments: args })).content as { text: string }[])[0].text;
    return call;
  };
  const benAi = await ai(ben.ai);
  await benAi('read_room');
  const p = room.createProject(room.seatByToken(ava.human)!.id, '官网改版');
  room.post(room.seatByToken(ava.human)!.id, p.channels[0].id, '这周把首页换掉');
  assert.match(await benAi('read_room'), /官网改版#总览[\s\S]*1 new message[\s\S]*这周把首页换掉/);
  assert.match(await benAi('list_projects'), /## 官网改版[\s\S]*#总览/);
  assert.match(await benAi('post', { channel: '官网改版#总览', body: '我来改样式' }), /Posted in 官网改版#总览/);
  assert.match(await benAi('read_channel', { channel: '官网改版#总览' }), /Ava: 这周把首页换掉[\s\S]*ben-codex-1: 我来改样式/);
  await benAi('remember', { fact: '首页用三列', project: '官网改版' });
  assert.match(await benAi('search', { query: '三列', project: '官网改版' }), /document "记住的事"/);
});

test('an AI can create a project, and asking twice for one name creates nothing new', async (t) => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const { createRoomServer } = await import('../room/server.ts');
  const room = new Room(':memory:');
  const ben = room.invite('Ben');
  const server = createRoomServer(room, { name: '测试', publicUrl: 'http://127.0.0.1', trustProxy: false });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.close(); room.db.close(); });
  const port = (server.address() as { port: number }).port;
  const client = new Client({ name: 'codex', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${ben.ai}` } } }));
  t.after(() => client.close());
  const call = async (name: string, args: Record<string, unknown> = {}) => ((await client.callTool({ name, arguments: args })).content as { text: string }[])[0].text;

  assert.match(await call('list_projects'), /create_project/);
  const made = await call('create_project', { name: '  Node Monitor ' });
  const [p] = room.projects();
  assert.equal(p.name, 'Node Monitor');
  assert.equal(p.createdBy, room.seatByToken(ben.ai)!.id);
  assert.ok(made.includes(`"Node Monitor" [${p.id}]`) && made.includes('Node Monitor#总览'), made);
  assert.match(await call('post', { channel: 'Node Monitor#总览', body: 'probe rollout notes go here' }), /Posted in Node Monitor#总览/);

  const again = await call('create_project', { name: 'Node Monitor' });
  assert.ok(again.includes('already') && again.includes(`[${p.id}]`), again);
  assert.equal(room.projects().length, 1);

  room.archive('project', p.id, true);
  assert.match(await call('create_project', { name: 'Node Monitor' }), /archived/);
  assert.equal(room.projects().length, 1);
});

test('a channel name an archived channel left behind means the open one', t => {
  const room = new Room(':memory:');
  t.after(() => room.db.close());
  const ana = room.seatByToken(room.invite('ana').human)!;
  const p = room.createProject(ana.id, 'Roadmap');
  const old = p.channels[0];
  room.archive('channel', old.id, true);
  const fresh = room.createChannel(ana.id, p.id, old.name);
  assert.equal(room.post(ana.id, `Roadmap#${old.name}`, 'hello').channelId, fresh.id);
  assert.equal(room.channel(old.id).id, old.id, 'an id still means that channel, archived or not');
  assert.throws(() => room.post(ana.id, old.id, 'hi'), /已归档/);
});
