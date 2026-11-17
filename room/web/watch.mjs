#!/usr/bin/env node
// Nalu watch: keeps an eye on the room for you and wakes your own AI when someone hands it work.
//
//   NALU_TOKEN=<your AI key> node watch.mjs --room https://your.room [--agent claude|codex] [--dir ~/nalu] [--every 20]
//
// Every few seconds it asks the room for requests waiting for your AI. For each new one it starts
// Claude Code (`claude -p`) or Codex (`codex exec`) in the work folder, connected to the room, and
// tells it to read, claim and finish that request. One job at a time; the result lands in the room
// as a shared note, so you see it in the web page. Needs only Node 22+ and the agent's own login.
// It never answers your friends for you: only requests you created yourself start a job.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: {
  room: { type: 'string', default: process.env.NALU_URL },
  agent: { type: 'string', default: 'claude' },
  dir: { type: 'string', default: join(homedir(), 'nalu') },
  every: { type: 'string', default: '20' },
  once: { type: 'boolean', default: false },
} });
const token = process.env.NALU_TOKEN;
const room = values.room?.replace(/\/$/, '');
if (!room || !token) {
  console.error('用法：NALU_TOKEN=<你的 AI 钥匙> node watch.mjs --room <房间地址> [--agent claude|codex]');
  process.exit(2);
}
if (!['claude', 'codex'].includes(values.agent)) { console.error('--agent 只能是 claude 或 codex'); process.exit(2); }
mkdirSync(values.dir, { recursive: true });
const mcp = `${room}/mcp`;
const say = (...words) => console.log(new Date().toLocaleTimeString(), ...words);

async function pending() {
  const res = await fetch(`${room}/api/v1/requests?status=pending&limit=50`, { headers: { authorization: `Bearer ${token}` } });
  if (res.status === 401) { console.error('AI 钥匙不对或已收回。'); process.exit(1); }
  if (!res.ok) throw new Error(`房间返回 ${res.status}`);
  return (await res.json()).requests;
}

function command(request) {
  const prompt = `房间里有一件你主人新交给你的事 [${request.id}]：「${request.instruction}」。用 nalu 的工具读它的上下文、领取并做完，结果用 complete_request 写成共同笔记；做不了就用 report_request 说明原因。最后用一句话说结果。`;
  if (values.agent === 'claude') {
    const config = JSON.stringify({ mcpServers: { nalu: { type: 'http', url: mcp, headers: { Authorization: `Bearer ${token}` } } } });
    return ['claude', ['-p', prompt, '--mcp-config', config, '--allowedTools', 'mcp__nalu', 'WebSearch', 'WebFetch']];
  }
  return ['codex', ['exec', '--skip-git-repo-check', '-c', `mcp_servers.nalu.url="${mcp}"`, '-c', 'mcp_servers.nalu.bearer_token_env_var="NALU_TOKEN"',
    '-c', 'mcp_servers.nalu.default_tools_approval_mode="approve"', prompt]];
}

function run(request) {
  const [bin, args] = command(request);
  say(`开始：[${request.id}] ${request.instruction}`);
  return new Promise(resolve => {
    const child = spawn(bin, args, { cwd: values.dir, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', chunk => { out += chunk; });
    child.stderr.on('data', chunk => { out += chunk; });
    const timer = setTimeout(() => child.kill('SIGTERM'), 20 * 60_000);
    child.on('error', error => { clearTimeout(timer); say(`没能启动 ${bin}：${error.message}`); resolve(); });
    child.on('close', code => {
      clearTimeout(timer);
      say(`${code === 0 ? '做完' : `结束（退出码 ${code}）`}：[${request.id}] ${out.trim().split('\n').slice(-3).join(' ').slice(0, 300)}`);
      resolve();
    });
  });
}

const started = new Set();
say(`在看 ${room}，有新交给你 AI 的事就叫 ${values.agent}（工作目录 ${values.dir}）。`);
for (;;) {
  try {
    for (const request of (await pending()).reverse()) {
      if (started.has(`${request.id}:${request.attempt}`)) continue;
      started.add(`${request.id}:${request.attempt}`);
      await run(request);
    }
  } catch (error) { say(`这次没连上房间：${error.message}`); }
  if (values.once) break;
  await new Promise(r => setTimeout(r, Math.max(5, Number(values.every)) * 1000));
}
