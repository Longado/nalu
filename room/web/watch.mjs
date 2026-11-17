#!/usr/bin/env node
// Nalu watch: keeps an eye on the room for you and wakes your own AI when someone hands it work.
//
//   node watch.mjs --room https://your.room --token <your AI key> [--agent claude|codex]          run now
//   node watch.mjs install --room https://your.room --token <your AI key> [--agent claude|codex]  start at login (macOS launchd / Linux systemd --user)
//   node watch.mjs uninstall
//
// Every few seconds it asks the room for requests waiting for your AI, and for questions your AI asked that you have answered. For each new one it starts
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

const api = async (path, body) => {
  const res = await fetch(`${room}${path}`, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  if (!res.ok) throw new Error(`房间返回 ${res.status}`);
  return (await res.json()).request;
};

async function list(status) {
  const res = await fetch(`${room}/api/v1/requests?status=${status}&limit=50`, { headers: { authorization: `Bearer ${token}` } });
  if (res.status === 401) { console.error('AI 钥匙不对或已收回。'); process.exit(1); }
  if (!res.ok) throw new Error(`房间返回 ${res.status}`);
  return (await res.json()).requests;
}

// A job is a new request, or one where your AI asked a question and you have since answered it.
async function jobs() {
  const fresh = (await list('pending')).map(request => ({ request, key: `${request.id}:${request.attempt}` }));
  const answered = (await list('needs_input')).flatMap(request => {
    const events = request.history.filter(e => e.attempt === request.attempt);
    const asked = events.findLastIndex(e => e.kind === 'question'), replied = events.findLastIndex(e => e.kind === 'input_reply');
    return replied > asked ? [{ request, key: `${request.id}:${request.attempt}:reply${replied}`, question: events[asked]?.message, answer: events[replied].message }] : [];
  });
  return [...fresh, ...answered].reverse();
}

function command({ request, answer, question }) {
  const prompt = answer === undefined
    ? `房间里有一件你主人新交给你的事 [${request.id}]：「${request.instruction}」。用 nalu 的工具读它的上下文、领取并做完，结果用 complete_request 写成共同笔记；做不了就用 report_request 说明原因。最后用一句话说结果。`
    : `你之前在请求 [${request.id}]「${request.instruction}」里问了主人：「${question ?? ''}」，主人回答：「${answer}」。先用 get_request 读这项请求（claim_id 在里面），用 resume_request 继续，再做完并用 complete_request 写成共同笔记；做不了就用 report_request 说明原因。最后用一句话说结果。`;
  if (agent === 'claude') {
    const config = JSON.stringify({ mcpServers: { nalu: { type: 'http', url: mcp, headers: { Authorization: `Bearer ${token}` } } } });
    return [agentPath, ['-p', prompt, '--mcp-config', config, '--allowedTools', 'mcp__nalu', 'WebSearch', 'WebFetch']];
  }
  return [agentPath, ['exec', '--skip-git-repo-check', '-c', `mcp_servers.nalu.url="${mcp}"`, '-c', 'mcp_servers.nalu.bearer_token_env_var="NALU_TOKEN"',
    '-c', 'mcp_servers.nalu.default_tools_approval_mode="approve"', prompt]];
}

// Runs one job. While it runs, stops the AI if you ask to cancel on the web page. When the AI exits
// without finishing, tells the room it failed (so the page offers "retry"), or lets the next round
// try again if it never even claimed the request.
function run(job) {
  const { request } = job;
  const [bin, args] = command(job);
  say(`${job.answer === undefined ? '开始' : '收到回答，接着做'}：[${request.id}] ${request.instruction}`);
  return new Promise(resolve => {
    const child = spawn(bin, args, { cwd: values.dir, env: { ...process.env, NALU_TOKEN: token }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', cancelled = false;
    child.stdout.on('data', chunk => { out += chunk; });
    child.stderr.on('data', chunk => { out += chunk; });
    const timer = setTimeout(() => child.kill('SIGTERM'), 20 * 60_000);
    const check = setInterval(async () => {
      try {
        const now = await api(`/api/v1/requests/${request.id}`);
        if (now.status === 'cancel_requested' && !cancelled) { cancelled = true; say(`你在网页上取消了：[${request.id}]，停下 ${agent}`); child.kill('SIGTERM'); }
      } catch {}
    }, 10_000);
    let ended = false;
    const finish = async (code, why) => {
      if (ended) return; ended = true;
      clearTimeout(timer); clearInterval(check);
      const tail = out.trim().split('\n').slice(-3).join(' ').slice(0, 300);
      say(`${code === 0 ? '做完' : `结束（${why ?? `退出码 ${code}`}）`}：[${request.id}] ${tail}`);
      try {
        const now = await api(`/api/v1/requests/${request.id}`);
        const ref = { attempt: now.attempt, claimId: now.claimId, operationId: crypto.randomUUID() };
        if (now.status === 'cancel_requested' && now.claimId) {
          await api(`/api/v1/requests/${request.id}/cancel-ack`, ref); say(`已告诉房间：[${request.id}] 停下了`);
        } else if (now.status === 'working' && now.claimId) {
          await api(`/api/v1/requests/${request.id}/report`, { ...ref, kind: 'failed', stage: 'client', message: `${agent} 结束了但没交结果${why ? `（${why}）` : ''}：${tail || '没有输出'}`.slice(0, 2000) });
          say(`已告诉房间：[${request.id}] 没做成，网页上可以重试`);
        } else if (now.status === 'pending') {
          const tries = (failures.get(job.key) ?? 0) + 1; failures.set(job.key, tries);
          if (tries < 3) { started.delete(job.key); say(`[${request.id}] 还没领取，下一轮再试（第 ${tries} 次）`); }
          else {
            const claimId = crypto.randomUUID();
            await api(`/api/v1/requests/${request.id}/claim`, { expectedAttempt: now.attempt, claimId, clientLabel: 'nalu watch' });
            await api(`/api/v1/requests/${request.id}/report`, { attempt: now.attempt, claimId, operationId: crypto.randomUUID(), kind: 'failed', stage: 'client', message: `试了 3 次都没叫起 ${agent}${why ? `（${why}）` : ''}：${tail || '没有输出'}。看看它是否装好、登录了。`.slice(0, 2000) });
            say(`已告诉房间：[${request.id}] 叫不起 ${agent}，网页上可以重试`);
          }
        }
      } catch (error) { say(`没能把结果告诉房间：${error.message}`); }
      resolve();
    };
    child.on('error', error => finish(-1, `没能启动 ${bin}：${error.message}`));
    child.on('close', code => finish(code, code === 0 ? undefined : cancelled ? '已取消' : undefined));
  });
}

const started = new Set(), failures = new Map();
say(`在看 ${room}，有新交给你 AI 的事就叫 ${agent}（工作目录 ${values.dir}）。`);
for (;;) {
  try {
    for (const job of await jobs()) {
      if (started.has(job.key)) continue;
      started.add(job.key);
      await run(job);
    }
  } catch (error) { say(`这次没连上房间：${error.message}`); }
  if (values.once) break;
  await new Promise(r => setTimeout(r, Math.max(5, Number(values.every)) * 1000));
}
