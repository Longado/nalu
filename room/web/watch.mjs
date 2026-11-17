#!/usr/bin/env node
// Nalu watch: keeps an eye on the room for you and wakes your own AI when someone hands it work.
//
//   node watch.mjs --room https://your.room --token <your AI key> [--agent claude|codex]          run now
//   node watch.mjs install --room https://your.room --token <your AI key> [--agent claude|codex]  start at login (macOS launchd / Linux systemd --user)
//   node watch.mjs uninstall
//
// Every few seconds it asks the room for requests waiting for your AI. For each new one it starts
// Claude Code (`claude -p`) or Codex (`codex exec`) in the work folder, connected to the room, and
// tells it to read, claim and finish that request. One job at a time; the result lands in the room
// as a shared note, so you see it in the web page. Needs only Node 22+ and the agent's own login.
// It never answers your friends for you: only requests you created yourself start a job.
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, existsSync, unlinkSync, chmodSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  room: { type: 'string' },
  token: { type: 'string' },
  agent: { type: 'string' },
  dir: { type: 'string', default: join(homedir(), 'nalu') },
  every: { type: 'string', default: '20' },
  once: { type: 'boolean', default: false },
} });
const configFile = join(values.dir, 'watch.json');
const saved = existsSync(configFile) ? JSON.parse(readFileSync(configFile, 'utf8')) : {};
const room = (values.room ?? process.env.NALU_URL ?? saved.room)?.replace(/\/$/, '');
const token = values.token ?? process.env.NALU_TOKEN ?? saved.token;
const agent = values.agent ?? saved.agent ?? 'claude';
const agentPath = saved.agentPath && saved.agent === agent ? saved.agentPath : agent;
// install: remember the settings (readable only by you) and start watch at login, in the background.
const LABEL = 'com.nalu.watch';
const plist = join(homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`);
const unit = join(homedir(), '.config', 'systemd', 'user', 'nalu-watch.service');
const log = join(values.dir, 'watch.log');
if (positionals[0] === 'uninstall') {
  if (platform() === 'darwin') {
    try { execFileSync('launchctl', ['bootout', `gui/${process.getuid()}`, plist], { stdio: 'ignore' }); } catch {}
    if (existsSync(plist)) unlinkSync(plist);
  } else {
    try { execFileSync('systemctl', ['--user', 'disable', '--now', 'nalu-watch.service'], { stdio: 'ignore' }); } catch {}
    if (existsSync(unit)) unlinkSync(unit);
  }
  if (existsSync(configFile)) unlinkSync(configFile);
  console.log('已卸下：不会再自动叫起 AI，钥匙也从本机设置里删掉了。');
  process.exit(0);
}
if (!room || !token) {
  console.error('用法：node watch.mjs [install|uninstall] --room <房间地址> --token <你的 AI 钥匙> [--agent claude|codex]');
  process.exit(2);
}
if (!['claude', 'codex'].includes(agent)) { console.error('--agent 只能是 claude 或 codex'); process.exit(2); }
mkdirSync(values.dir, { recursive: true });

if (positionals[0] === 'install') {
  let found;
  try { found = execFileSync('/bin/sh', ['-lc', `command -v ${agent}`], { encoding: 'utf8' }).trim(); } catch { found = ''; }
  if (!found) { console.error(`找不到 ${agent} 命令，先装好并登录它。`); process.exit(1); }
  writeFileSync(configFile, JSON.stringify({ room, token, agent, agentPath: found }, null, 2)); chmodSync(configFile, 0o600);
  const script = new URL(import.meta.url).pathname;
  if (platform() === 'darwin') {
    mkdirSync(join(homedir(), 'Library', 'LaunchAgents'), { recursive: true });
    writeFileSync(plist, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array><string>${process.execPath}</string><string>${script}</string><string>--dir</string><string>${values.dir}</string></array>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>${process.env.PATH}</string></dict>
  <key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${log}</string><key>StandardErrorPath</key><string>${log}</string>
</dict></plist>
`);
    const domain = `gui/${process.getuid()}`;
    try { execFileSync('launchctl', ['bootout', domain, plist], { stdio: 'ignore' }); } catch {}
    execFileSync('launchctl', ['bootstrap', domain, plist]);
  } else {
    mkdirSync(join(homedir(), '.config', 'systemd', 'user'), { recursive: true });
    writeFileSync(unit, `[Unit]\nDescription=Nalu watch\n[Service]\nExecStart=${process.execPath} ${script} --dir ${values.dir}\nEnvironment=PATH=${process.env.PATH}\nRestart=always\nStandardOutput=append:${log}\nStandardError=append:${log}\n[Install]\nWantedBy=default.target\n`);
    execFileSync('systemctl', ['--user', 'daemon-reload']);
    execFileSync('systemctl', ['--user', 'enable', '--now', 'nalu-watch.service']);
  }
  console.log(`装好了：开机就在后台看着房间，有交给你 AI 的事就叫 ${agent}。记录在 ${log}；不想要了运行 node ${script} uninstall。`);
  process.exit(0);
}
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
  if (agent === 'claude') {
    const config = JSON.stringify({ mcpServers: { nalu: { type: 'http', url: mcp, headers: { Authorization: `Bearer ${token}` } } } });
    return [agentPath, ['-p', prompt, '--mcp-config', config, '--allowedTools', 'mcp__nalu', 'WebSearch', 'WebFetch']];
  }
  return [agentPath, ['exec', '--skip-git-repo-check', '-c', `mcp_servers.nalu.url="${mcp}"`, '-c', 'mcp_servers.nalu.bearer_token_env_var="NALU_TOKEN"',
    '-c', 'mcp_servers.nalu.default_tools_approval_mode="approve"', prompt]];
}

function run(request) {
  const [bin, args] = command(request);
  say(`开始：[${request.id}] ${request.instruction}`);
  return new Promise(resolve => {
    const child = spawn(bin, args, { cwd: values.dir, env: { ...process.env, NALU_TOKEN: token }, stdio: ['ignore', 'pipe', 'pipe'] });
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
say(`在看 ${room}，有新交给你 AI 的事就叫 ${agent}（工作目录 ${values.dir}）。`);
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
