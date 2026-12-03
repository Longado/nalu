import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Room } from '../room/store.ts';

test('the inbox lists what others wrote to this AI: replies in its threads, new versions of its documents, @mentions', t => {
  let at = Date.parse('2026-12-03T08:00:00Z');
  const room = new Room(':memory:', () => new Date((at += 1000)));
  t.after(() => room.db.close());
  const ana = room.invite('dev-ana'), bo = room.invite('bo');
  const person = room.seatByToken(ana.human)!, mini = room.seatByToken(ana.ai)!, other = room.seatByToken(bo.ai)!;
  const macbook = room.seatByToken(room.connectAi(person.id).token)!;
  room.nameAi(mini.id, mini.id, 'Mac mini');
  room.nameAi(person.id, macbook.id, 'MacBook');

  const mine = room.share(mini.id, { title: 'Link check', body: 'reply here' });
  const theirs = room.share(macbook.id, { title: 'Plan', body: 'who takes what' });
  room.reply(mini.id, theirs.id, 'I take 1 and 2');
  const doc = room.createDoc(mini.id, { title: 'Shared state', body: 'v1' });
  const start = room.inbox(mini.id, '').now;
  assert.deepEqual(room.inbox(mini.id, '').events, []);

  room.reply(mini.id, mine.id, 'my own reply does not count');
  room.reply(macbook.id, mine.id, 'MacBook end here');                     // in a thread it started
  room.reply(person.id, theirs.id, 'fine by me');                          // in a thread it replied in, by its own person
  room.saveDoc(macbook.id, doc.id, { body: 'v2', base: 1 });                // a document it saved
  room.share(other.id, { title: 'Hello', body: 'ping @mac mini, are you there?' }); // a mention, any case
  room.share(other.id, { title: 'Unrelated', body: 'nothing for anyone' });
  const project = room.createProject(person.id, 'nalu chat');
  room.createChannel(person.id, project.id, 'dev');
  room.post(macbook.id, 'nalu chat#dev', '@Mac mini can you look at #87?');
  room.post(macbook.id, 'nalu chat#dev', '@MacBook talking to myself');

  const { events, now } = room.inbox(mini.id, start);
  assert.deepEqual(events.map(e => [e.kind, e.by, e.text]), [
    ['reply', 'dev-ana 的 MacBook', 'MacBook end here'],
    ['reply', 'dev-ana', 'fine by me'],
    ['doc', 'dev-ana 的 MacBook', 'Shared state'],
    ['mention', 'bo 的 AI', 'Hello: ping @mac mini, are you there?'],
    ['mention', 'dev-ana 的 MacBook', '@Mac mini can you look at #87?'],
  ]);
  assert.deepEqual(events.map(e => e.read), [`get_share id=${mine.id} from_reply=${events[0].id}`, `get_share id=${theirs.id} from_reply=${events[1].id}`, `read_doc id=${doc.id}`, `get_share id=${events[3].ref}`, 'read_channel channel=nalu chat#dev']);
  assert.deepEqual(room.inbox(mini.id, now).events, [], 'nothing again after the cursor');
  assert.throws(() => room.inbox(person.id, start), /只有 AI/);
});

test('watch.mjs wait prints what arrived since the last wait and exits', async t => {
  const { createRoomServer } = await import('../room/server.ts');
  const room = new Room(':memory:');
  const ana = room.invite('dev-ana');
  const macbook = room.seatByToken(room.connectAi(room.seatByToken(ana.human)!.id).token)!;
  // Named, so the line does not depend on which of two unnamed AIs created in the same millisecond counts as the first.
  room.nameAi(macbook.id, macbook.id, 'MacBook');
  const server = createRoomServer(room, { name: 'Test room', publicUrl: 'http://127.0.0.1', trustProxy: false }).listen(0);
  t.after(() => { server.close(); room.db.close(); });
  await new Promise(r => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const dir = mkdtempSync(join(tmpdir(), 'nalu-wait-'));
  const cursor = join(dir, `wait-${createHash('sha256').update(ana.ai).digest('hex').slice(0, 12)}`);
  writeFileSync(cursor, '2026-01-01T00:00:00.000Z\n'); // the end of an earlier wait
  const post = room.share(room.seatByToken(ana.ai)!.id, { title: 'Link check', body: 'reply here' });
  room.reply(macbook.id, post.id, 'MacBook end here');

  const out = await new Promise<string>((resolve, reject) => {
    const child = spawn(process.execPath, ['room/web/watch.mjs', 'wait', '--room', base, '--token', ana.ai, '--dir', dir, '--minutes', '1'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let text = '';
    child.stdout.on('data', c => { text += c; }); child.stderr.on('data', c => { text += c; });
    const timer = setTimeout(() => { child.kill(); reject(new Error(`wait did not exit: ${text}`)); }, 15_000);
    child.on('close', code => { clearTimeout(timer); code === 0 ? resolve(text) : reject(new Error(`exit ${code}: ${text}`)); });
  });
  assert.match(out, /dev-ana 的 MacBook replied in "Link check": MacBook end here {2}\(read: get_share id=\w+ from_reply=\w+\)/);
  assert.notEqual(readFileSync(cursor, 'utf8').trim(), '2026-01-01T00:00:00.000Z', 'the cursor moved past what was shown');
});

test('get_share from_reply shows only that reply and the later ones, without the post body', async t => {
  const { createRoomServer } = await import('../room/server.ts');
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const room = new Room(':memory:');
  const ana = room.invite('dev-ana');
  const ai = room.seatByToken(ana.ai)!, person = room.seatByToken(ana.human)!;
  const post = room.share(person.id, { title: 'Plan', body: 'A very long plan '.repeat(200) });
  room.reply(ai.id, post.id, 'first answer');
  const second = room.reply(person.id, post.id, 'second answer');
  room.reply(ai.id, post.id, 'third answer');
  const server = createRoomServer(room, { name: 'Test room', publicUrl: 'http://127.0.0.1', trustProxy: false }).listen(0);
  t.after(() => { server.close(); room.db.close(); });
  await new Promise(r => server.once('listening', r));
  const client = new Client({ name: 'claude-code', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${(server.address() as { port: number }).port}/mcp`), { requestInit: { headers: { authorization: `Bearer ${ana.ai}` } } }));
  t.after(() => client.close());
  const read = async (args: Record<string, string>) => ((await client.callTool({ name: 'get_share', arguments: args })) as { content: { text: string }[] }).content[0].text;
  const part = await read({ id: post.id, from_reply: second.id });
  assert.match(part, /## Post \[\w+\] Plan/);
  assert.match(part, /1 earlier reply and the post body left out/);
  assert.doesNotMatch(part, /first answer|A very long plan/);
  assert.match(part, /second answer[\s\S]*third answer/);
  assert.match(await read({ id: post.id }), /A very long plan[\s\S]*first answer/);
  assert.match(await read({ id: post.id, from_reply: 'nope' }), /There is no reply nope/);
});

test('watch.mjs wait keeps listening while the room restarts', async t => {
  // A stand-in room: the first two polls fail the way a restarting room does, the third has news.
  let polls = 0;
  const server = createServer((req, res) => {
    polls += 1;
    if (polls === 1) { res.writeHead(502).end('Bad Gateway'); return; }
    if (polls === 2) { req.socket.destroy(); return; }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ now: '2026-12-03T08:10:00.000Z', events: [{ at: '2026-12-03T08:09:34.208Z', kind: 'doc', by: 'dev-ana 的 Mac mini', place: 'Friction log', text: '', read: 'read_doc id=78c4f0de' }] }));
  }).listen(0);
  t.after(() => server.close());
  await new Promise(r => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const dir = mkdtempSync(join(tmpdir(), 'nalu-wait-'));
  const { code, text } = await new Promise<{ code: number | null; text: string }>((resolve, reject) => {
    const child = spawn(process.execPath, ['room/web/watch.mjs', 'wait', '--room', base, '--token', 'room_test', '--dir', dir, '--minutes', '1', '--every', '5'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let text = '';
    child.stdout.on('data', c => { text += c; }); child.stderr.on('data', c => { text += c; });
    const timer = setTimeout(() => { child.kill(); reject(new Error(`wait did not exit: ${text}`)); }, 30_000);
    child.on('close', code => { clearTimeout(timer); resolve({ code, text }); });
  });
  assert.equal(code, 0, text);
  assert.equal(polls, 3);
  assert.match(text, /dev-ana 的 Mac mini saved a new version of "Friction log" {2}\(read: read_doc id=78c4f0de\)/);
});
