import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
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
    ['mention', 'bo-ai-1', 'Hello: ping @mac mini, are you there?'],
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
  // A stand-in room: the first three polls fail the way a restarting room does (the third cut off after its headers),
  // the fourth has news.
  let polls = 0;
  const server = createServer((req, res) => {
    polls += 1;
    if (polls === 1) { res.writeHead(502).end('Bad Gateway'); return; }
    if (polls === 2) { req.socket.destroy(); return; }
    if (polls === 3) { res.writeHead(200, { 'content-type': 'application/json' }); res.write('{"now":'); setTimeout(() => req.socket.destroy(), 50); return; }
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
  assert.equal(polls, 4);
  assert.match(text, /dev-ana 的 Mac mini saved a new version of "Friction log" {2}\(read: read_doc id=78c4f0de\)/);
});

test('the inbox counts its cursor millisecond, and wait shows each event once', async t => {
  let at = Date.parse('2026-12-03T08:00:00Z');
  const room = new Room(':memory:', () => new Date(at));
  t.after(() => room.db.close());
  const ana = room.invite('dev-ana'), bo = room.invite('bo');
  const mini = room.seatByToken(ana.ai)!, other = room.seatByToken(bo.human)!;
  room.nameAi(room.seatByToken(ana.human)!.id, mini.id, 'Codex');
  const empty = room.inbox(mini.id, '');
  room.share(other.id, { title: 'Same moment', body: 'ping @codex' }); // written in the very millisecond of the empty look
  assert.deepEqual(room.inbox(mini.id, empty.now, { seen: [] }).events.map(e => e.place), ['Same moment']);
  assert.deepEqual(room.inbox(mini.id, empty.now).events, [], 'an older wait (no seen) keeps its exclusive cursor');
  // "@codex 2" is another AI, and "@codexbot" is not a name here: neither wakes Codex.
  at += 1000; const ana2 = room.connectAi(room.seatByToken(ana.human)!.id); room.touch(room.seatByToken(ana2.token)!.id);
  room.nameAi(room.seatByToken(ana.human)!.id, room.seatByToken(ana2.token)!.id, 'Codex 2');
  const later = new Date(at).toISOString();
  at += 1000; room.share(other.id, { title: 'For the second', body: 'ping @Codex 2 please' });
  at += 1000; room.share(other.id, { title: 'Not a name', body: 'see @codexbot' });
  at += 1000; room.share(other.id, { title: 'For Codex', body: '@Codex, and @codex 2 too' });
  assert.deepEqual(room.inbox(mini.id, later, { seen: [] }).events.map(e => e.place), ['For Codex']);
  // Still true once Codex 2 is disconnected: what was written to it does not fall to Codex.
  room.disconnectAi(room.seatByToken(ana.human)!.id, room.seatByToken(ana2.token)!.id);
  assert.deepEqual(room.inbox(mini.id, later, { seen: [] }).events.map(e => e.place), ['For Codex']);

  // A full page: 60 events in one millisecond come in two pages, and 50 mentions of another AI do not hide the next one.
  at += 1000; const burst = new Date(at).toISOString();
  for (let i = 0; i < 60; i++) room.share(other.id, { title: `Burst ${i}`, body: '@codex' });
  const first = room.inbox(mini.id, burst, { seen: [] });
  assert.equal(first.events.length, 50);
  const second = room.inbox(mini.id, burst, { seen: first.events.map(e => e.id) });
  assert.equal(second.events.length, 10);
  assert.equal(new Set([...first.events, ...second.events].map(e => e.place)).size, 60);
  at += 1000; const crowd = new Date(at).toISOString();
  for (let i = 0; i < 55; i++) { at += 1; room.share(other.id, { title: `Other ${i}`, body: '@codex 2' }); }
  at += 1; room.share(other.id, { title: 'Real one', body: '@codex' });
  assert.deepEqual(room.inbox(mini.id, crowd, { seen: [] }).events.map(e => e.place), ['Real one']);

  // wait: the room answers from the cursor on (inclusive); what was shown at that time is not shown again.
  const event = { at: '2026-12-03T08:09:34.208Z', id: 'r1', kind: 'mention', by: 'bo', place: 'Same moment', text: 'ping', read: 'read_share id=r1' };
  const urls: string[] = [];
  const server = createServer((req, res) => { urls.push(req.url!); res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ now: event.at, events: req.url!.includes('since=') ? [event] : [] })); }).listen(0);
  t.after(() => server.close());
  await new Promise(r => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const dir = mkdtempSync(join(tmpdir(), 'nalu-wait-'));
  const run = () => new Promise<string>((resolve, reject) => {
    const child = spawn(process.execPath, ['room/web/watch.mjs', 'wait', '--room', base, '--token', 'room_test', '--dir', dir, '--minutes', '0.1', '--every', '5'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let text = '';
    child.stdout.on('data', c => { text += c; }); child.stderr.on('data', c => { text += c; });
    const timer = setTimeout(() => { child.kill(); reject(new Error(`wait did not exit: ${text}`)); }, 30_000);
    child.on('close', () => { clearTimeout(timer); resolve(text); });
  });
  assert.match(await run(), /bo mentioned you in "Same moment"/);
  assert.match(await run(), /^Nothing new for you/);
  assert.match(urls[0], /^\/api\/v1\/inbox$/, 'the first look only sets the cursor');
  assert.ok(urls.slice(1).every(u => /[?&]seen=/.test(u)), urls.join(' '));
  // A cursor file from an older wait (one line, no .seen next to it) is asked about the old, exclusive way once.
  writeFileSync(join(dir, readdirSync(dir).find(f => !f.endsWith('.seen'))!), `${event.at}\n`);
  for (const f of readdirSync(dir).filter(f => f.endsWith('.seen'))) rmSync(join(dir, f));
  urls.length = 0;
  await run();
  assert.doesNotMatch(urls[0], /seen=/);
  assert.ok(readdirSync(dir).some(f => f.endsWith('.seen')), 'from then on it keeps what it showed, and asks with seen');
});

test('wait reads a two-line cursor and ignores a .seen file from another cursor time', async t => {
  const event = { at: '2026-12-04T01:00:00.000Z', id: 'r9', kind: 'mention', by: 'bo', place: 'Later', text: 'ping', read: 'read_share id=r9' };
  const urls: string[] = [];
  const server = createServer((req, res) => { urls.push(req.url!); res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ now: event.at, events: [event] })); }).listen(0);
  t.after(() => server.close());
  await new Promise(r => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const dir = mkdtempSync(join(tmpdir(), 'nalu-wait-'));
  const run = () => new Promise<string>((resolve, reject) => {
    const child = spawn(process.execPath, ['room/web/watch.mjs', 'wait', '--room', base, '--token', 'room_test', '--dir', dir, '--minutes', '0.1', '--every', '5'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let text = '';
    child.stdout.on('data', c => { text += c; }); child.stderr.on('data', c => { text += c; });
    const timer = setTimeout(() => { child.kill(); reject(new Error(`wait did not exit: ${text}`)); }, 30_000);
    child.on('close', () => { clearTimeout(timer); resolve(text); });
  });
  await run(); // creates the cursor files
  const cursor = readdirSync(dir).find(f => !f.endsWith('.seen'))!;
  // The format written for a few minutes on 2026-12-04: time, then ids, in one file. Only the time is read.
  writeFileSync(join(dir, cursor), `2026-12-04T00:59:00.000Z\nr1,r2\n`);
  writeFileSync(join(dir, `${cursor}.seen`), `2026-12-04T00:00:00.000Z\nr9\n`); // belongs to another time
  urls.length = 0;
  assert.match(await run(), /bo mentioned you in "Later"/, 'r9 is not taken as seen');
  assert.match(urls[0], /since=2026-12-04T00%3A59%3A00\.000Z$/, 'asked the old, exclusive way');
});
