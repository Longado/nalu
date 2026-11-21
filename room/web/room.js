// 双人 IM：消息为默认工作面，AI、资料与房间共用同一身份和真实内容。
// 主导航只切换可见区域，保留聊天与编辑器 DOM；房间中的角色和互动沿用原实现。
// /welcome?c=… 是邀请页：填名字进门，拿到让自己 AI 进来的命令。
// 外部文字一律经过 esc()；Markdown 附件只排版标题、列表、引用与代码，不执行 HTML。
import angleLayout from './island/layout.js';
import angleCharacters from './companions/layout.js';
import frontLayout from './views/front/island/layout.js';
import frontCharacters from './views/front/companions/layout.js';
import closedLayout from './companions/closed-layout.js';
import animalLayout from './companions/animal-layout.js';
import {wardrobeOptions, updateWardrobe, wardrobePatch} from './wardrobe.js';
import { MODELS } from './appearance.js';
import { BallClient } from './ball-client.js';

let L = angleLayout, C = angleCharacters;
let cameraView = 'angle';
let liveIsland;
let liveIslandWorld;
let liveIslandModule;
let liveIslandModuleFailed = false;
let liveIslandRetryId;
let ballClient;
let appearanceBar;
let sceneBar;
let meMenu;
let requestDialog;
let requestResultDialog;
let requestFileDialog;
const requestForms = new Map();
const requestCache = new Map();

const app = document.getElementById('app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const icon = name => `<span class="ui-icon" aria-hidden="true" style="--icon:url('/icons/${name}.svg')"></span>`;
const brandMark = () => `<img class="nalu-mark" src="/icons/nalu-mark.svg" alt="" width="64" height="64" aria-hidden="true">`;
const MAX_DESKS = L.seats.length; // 小屋里两张桌，第三个人起不摆桌
const DOING_FRESH = 12 * 3600e3; // 报到超过 12 小时就不再当成“正在做”
const SLEEP_AFTER = 3 * 86400e3;
const TONES = ['n-doing', 'n-to_verify', 'n-done', 'n-blocked']; // 颜色 = 哪个人
const STATUS = { todo: '要做', doing: '在做', done: '做完了' };
const BOARD_CARDS = 4; // 板上一行挂一张，再多就写「还有几件」

const state = {
  data: null, version: '', fresh: new Set(), tab: 'share',
  section: 'messages', mobileThread: false, messageFilter: 'all',
  away: new Set(), unreadPending: false, // 页面在后台时来的新东西：标题上显示件数，回到页面才算读过
  growOpen: null, growSeen: new Set(), // 岛上点开的那件；这次打开页面已经冒出来过的（只在第一次出现时播长出来的动画）
  digestReplies: new Set(), digest: new Set(), // 「你不在时」那一行要讲的东西：进门时的新东西，加上页面在后台时来的
  taskId: null, taskMode: 'view', taskError: '', // 事项：view | edit | new
  open: null, detail: null, composing: false, // 分享
  filePreview: null,
  docId: null, doc: null, docMode: 'view', docError: '', // 文档：view | edit | history | new
  peer: null, // 悄悄话对象
  drafts: {}, uploading: false, uploads: [], connection: '',
  channel: null, channelMsgs: {}, newProject: false, newChannelFor: null, docProject: null,
  workspaceOpen: false, workspaceExpanded: false, materialTab: 'share',
  reactionSeen: new Map(), companionMotion: new Map(), pokePending: new Set(), pokeErrors: new Map(),
  connect: null, // 连接 AI 面板：null | 'ask' | 命令
  requestSource: null, requestId: null,
};

const api = async (path, init) => {
  const r = await fetch(path, init && { ...init, headers: { 'content-type': 'application/json' } });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(body.error?.message || body.error || `出错了（${r.status}）`), { status: r.status });
  return body;
};
const post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body) });

const day = (iso) => new Date(iso).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' });
const clock = (iso) => new Date(iso).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
const time = (iso) => new Date(iso).toDateString() === new Date().toDateString() ? clock(iso) : `${day(iso)} ${clock(iso)}`;

// ---------- 人、颜色 ----------

const d = () => state.data;
const ownerIndex = (owner) => Math.max(0, d().people.indexOf(owner));
const tone = (owner) => TONES[ownerIndex(owner) % TONES.length];
// 一个人可以连好几个 AI；对外按人算，用最近来过的那个代表他的 AI。
const aisOf = (owner, seats = d().seats) => seats.filter(s => s.kind === 'ai' && s.owner === owner).sort((a, b) => (b.lastSeen ?? '').localeCompare(a.lastSeen ?? ''));
const aiTitle = s => s?.label || 'AI';
// A second AI reads the result and says whether it holds up; the person decides what to do with that.
const reviewerName = r => aiTitle(seatById(r.review?.aiSeatId));
const reviewNote = r => !r.review || r.status !== 'done' ? '' : r.review.state === 'waiting' ? `等 ${reviewerName(r)} 审阅` : r.review.verdict === 'ok' ? `${reviewerName(r)} 审过：可以用` : `${reviewerName(r)} 提了修改意见`;
const reviseButton = (r, label = '按意见再改') => ownRequest(r) && r.status === 'done' && r.review?.state === 'done' ? `<button class="btn sm" type="button" data-request-action="revise" data-request-id="${esc(r.id)}">${label}</button>` : '';
const aiPerOwner = () => [...new Set(d().seats.filter(s => s.kind === 'ai').map(s => s.owner))].map(o => aisOf(o)[0]);
const seatById = (id) => d().seats.find((s) => s.id === id) ?? d().authors?.find((s) => s.id === id);
const ownerName = owner => {
  const person = d().seats.find(s => s.owner === owner && s.kind === 'human') ?? d().authors?.find(s => s.owner === owner && s.kind === 'human');
  return person?.displayName || person?.owner || owner;
};
const byline = (seatId) => { const s = seatById(seatId); return `<i class="tone ${tone(s?.owner)}"></i>${esc(s?.name ?? '?')}`; };
const others = () => d().people.filter((p) => p !== d().me.owner);

function presence(owner) {
  const online = owner === d().me.owner ? true : ballClient?.connected && ballClient.payload ? ballClient.payload.online.includes(owner) : null;
  const lastSeen = d().seats.find(s => s.kind === 'human' && s.owner === owner)?.lastSeen;
  const label = online === true ? '在' : online === false ? `不在${lastSeen ? `，${time(lastSeen)}来过` : ''}` : '';
  return `<span class="presence" data-presence-owner="${esc(owner)}"${online === null ? '' : ` data-online="${online}"`}><i aria-hidden="true"></i><span>${esc(label)}</span></span>`;
}

// ---------- 场景 ----------

let [SW, SH] = L.size;
const pct = (v, of) => `${+(v / of * 100).toFixed(3)}%`;
const at = ([x, y]) => `left:${pct(x, SW)};top:${pct(y, SH)}`;
const box = ([x, y, w, h]) => `${at([x, y])};width:${pct(w, SW)};height:${pct(h, SH)}`;
const REACTION_LABEL = ['', '吓了一跳', '被逗笑了', '气鼓鼓'];
const CLIP_NAMES = ['idle', 'surprised', 'happy', 'angry'];
const reducedCompanionMotion = matchMedia('(prefers-reduced-motion: reduce)');
let companionAnimationStarted = false;

function animateCompanions(now) {
  for (const sprite of app.querySelectorAll('[data-companion]')) {
    if (sprite.classList.contains('companion-static')) continue;
    const owner = sprite.closest('.desk').dataset.owner;
    const motion = state.companionMotion.get(owner);
    if (!motion) continue;
    const clipName = CLIP_NAMES[motion.level], clip = C.clips[clipName];
    const still = reducedCompanionMotion.matches || (motion.level > 0 && !motion.play);
    const elapsed = motion.level === 0 ? (now + Number(sprite.dataset.slot) * 900) % clip.ms : Math.max(0, now - motion.started);
    const offset = still ? (motion.level === 0 ? 0 : clip.frames - 1) : Math.min(clip.frames - 1, Math.floor(elapsed / clip.ms * clip.frames));
    const frame = clip.start + offset;
    if (sprite.dataset.frame !== String(frame)) {
      sprite.style.backgroundPosition = `${(frame % C.columns) / (C.columns - 1) * 100}% ${Math.floor(frame / C.columns) / (C.rows - 1) * 100}%`;
      sprite.dataset.frame = String(frame);
    }
    sprite.dataset.clip = clipName;
    sprite.dataset.still = String(still || (motion.level > 0 && elapsed >= clip.ms));
  }
  requestAnimationFrame(animateCompanions);
}

function startCompanionAnimation() {
  if (companionAnimationStarted) return;
  companionAnimationStarted = true;
  requestAnimationFrame(animateCompanions);
}

function desks() {
  const now = Date.now();
  return aiPerOwner()
    .sort((a, b) => ownerIndex(a.owner) - ownerIndex(b.owner))
    .map((s) => {
      const doing = s.doing && now - Date.parse(s.doingAt) < DOING_FRESH ? s.doing : null;
      const shared = d().items.filter((it) => it.seatId === s.id);
      const mood = doing ? 'running' : !s.lastSeen || now - Date.parse(s.lastSeen) > SLEEP_AFTER ? 'closed' : 'idle';
      return { ...s, doingNow: doing, shared, mood };
    });
}

function deskHtml(s, i) {
  const seat = L.seats[i], originalCharacter = C.seats[i];
  const model = d().appearances?.find(a => a.owner === s.owner)?.model ?? originalCharacter.model;
  const character = model === 'closed-orb' ? closedLayout[cameraView === 'front' ? 'front' : 'angle'].seats[i] : (animalLayout[model] ?? C.models[model]).seats[i];
  const spriteClass = model === 'closed-orb' ? 'companion-static companion-closed' : animalLayout[model] ? `companion-static companion-${model}` : `companion-${MODELS.find(m => m.id === model).sprite}`;
  const reaction = d().reactions?.find(r => r.owner === s.owner);
  const level = reaction?.level ?? 0;
  const reacting = level > 0 && state.reactionSeen.get(s.owner) !== reaction.revision;
  if (reaction) state.reactionSeen.set(s.owner, reaction.revision);
  const motion = state.companionMotion.get(s.owner);
  if (!motion || motion.level !== level || motion.revision !== reaction?.revision) {
    state.companionMotion.set(s.owner, { level, revision: reaction?.revision, play: reacting, started: performance.now() });
  }
  const mine = s.owner === d().me.owner;
  const pokeError = state.pokeErrors.get(s.owner);
  const recent = s.shared[0] && Date.now() - Date.parse(s.shared[0].createdAt) < 86400e3 ? s.shared[0] : null;
  // 头顶一个气泡：谁的 AI，加上它在做什么或刚分享了什么；左边那张桌的气泡往窗户那边开，别盖住事项板
  const what = pokeError ? esc(pokeError) : level ? `${esc(reaction.from === d().me.owner ? '你' : ownerName(reaction.from))}戳了${mine ? '你' : '一下'}，${REACTION_LABEL[level]}` : s.doingNow ? `AI 在做：${esc(s.doingNow)}` : recent ? `AI 分享了 <b>${esc(recent.title)}</b>` : '';
  const bubble = `<button type="button" class="bubble${pokeError ? ' error' : ''} ${i === 0 ? 'b-l' : 'b-r'}" data-desk-info tabindex="-1" aria-haspopup="dialog" aria-label="查看${esc(ownerName(s.owner))}" title="查看${esc(ownerName(s.owner))}" style="${at(character.head)}"><strong>${esc(ownerName(s.owner))}</strong>${presence(s.owner)}<span class="what" id="reaction-note-${i}" role="status">${what}</span></button>`;
  const label = `查看${ownerName(s.owner)}`;
  const shared = d().items.filter(it => seatById(it.seatId)?.owner === s.owner);
  return `<div class="desk${reacting ? ' reacting' : ''}" data-slot="${i}" data-owner="${esc(s.owner)}" data-mood-state="${s.mood}" data-reaction="${level}" data-skin="${d().appearances?.find(a => a.owner === s.owner)?.skin ?? 'original'}">
    <button class="desk-hit" type="button" aria-haspopup="dialog" aria-label="${esc(label)}" style="${box(seat.hit)}"></button>
    ${!mine ? `<button class="poke-hit" data-poke="${esc(s.owner)}" type="button" aria-label="戳一下${esc(ownerName(s.owner))}" aria-describedby="reaction-note-${i}" title="戳一下${esc(ownerName(s.owner))}" style="${at([character.hit[0] + character.hit[2] / 2, character.hit[1] + character.hit[3] / 2])};width:${pct(character.hit[2], SW)};height:${pct(character.hit[3], SH)}"${state.pokePending.has(s.owner) ? ' disabled' : ''}></button>` : ''}
    <span class="who" aria-hidden="true">
      <span class="companion" style="${box(character.box)}"><span class="companion-sprite ${spriteClass}" data-companion data-slot="${i}" data-model="${model}" data-clip="${CLIP_NAMES[level]}" style="background-size:${C.columns * 100}% ${C.rows * 100}%"></span></span>
    </span>
    ${bubble}
    <div class="pop${i % 2 ? ' pop-r' : ''}" role="dialog" aria-label="${esc(ownerName(s.owner))}" style="${at(character.face)}" hidden>
      <div class="pop-h"><span class="companion-thumb" aria-hidden="true"><span class="companion-sprite ${spriteClass}" style="background-size:${C.columns * 100}% ${C.rows * 100}%"></span></span><b>${esc(ownerName(s.owner))}</b>${presence(s.owner)}</div>
      ${shared.length ? `<div class="pop-list">${shared.slice(0, 4).map(it => `<button class="pop-t" type="button" data-open="${esc(it.id)}">${esc(it.title)}${seatById(it.seatId)?.kind === 'ai' ? '<small> AI 分享</small>' : ''}</button>`).join('')}</div>` : '<p class="pop-none">还没分享过东西</p>'}
      <p class="pop-none">${esc(ownerName(s.owner))}的 AI：${esc(s.doingNow || (s.lastSeen ? '空闲' : '还没连上'))}${mine && !s.lastSeen ? ' <button class="btn sm" type="button" data-connect>去连接</button>' : ''}</p>
      ${mine ? '<button class="btn sm" type="button" data-skins>换外观</button>' : ''}
    </div>
  </div>`;
}

/** 物件保留点击区和完整辅助标签，指向时只显示短名。 */
function thing(tab, name, count, anchor, hit) {
  const fresh = unreadIn(tab);
  return `<button class="thing${state.tab === tab ? ' on' : ''}" type="button" data-tab="${tab}" aria-label="${name}${count ? ` ${count}` : ''}${fresh ? '，有新的' : ''}" style="${box(hit)}"></button>
    <span class="sign${state.tab === tab ? ' on' : ''}" data-tab="${tab}" style="${at(anchor)}" aria-hidden="true">${name}</span>`;
}

function sceneHtml() {
  const [TL, TR, BL] = L.board;
  const boardStyle = `${box([TL[0], TL[1], TR[0] - TL[0], BL[1] - TL[1]])};--skew:${+(Math.atan2(TR[1] - TL[1], TR[0] - TL[0]) * 180 / Math.PI).toFixed(2)}deg`;
  const all = desks();
  const open = d().tasks.filter((t) => t.status !== 'done');
  const unreadWhispers = d().whispers.filter((w) => state.fresh.has(w.id)).length;
  return `<section class="office" aria-label="房间" data-view="${cameraView}">
    <p class="live-status" data-live-status role="status"><span data-live-message>正在准备 3D…</span> <button class="btn" type="button" data-retry-live hidden>重试加载</button></p>
    <div class="scene"${(d().scene ?? 'island') === 'island' ? '' : ` data-world="${esc(d().scene)}"`} style="aspect-ratio:${SW}/${SH}">
      ${thing('task', '事项', open.length, [(TL[0] + TR[0]) / 2, Math.min(TL[1], TR[1])], L.boardHit)}
      <div class="board" style="${boardStyle}">
        ${open.slice(0, BOARD_CARDS).map((t, k) => `<button type="button" class="card s-${t.status}" style="--r:${(k % 3) - 1}" data-task="${esc(t.id)}" title="${esc(t.title)}">${state.fresh.has(t.id) ? '<i class="dot"></i>' : ''}<span>${esc(t.title)}</span></button>`).join('')}
        ${open.length > BOARD_CARDS ? `<span class="card more">还有 ${open.length - BOARD_CARDS} 件</span>` : ''}
      </div>
      ${growHtml()}
      ${thing('doc', '文档', d().docs.length, L.book, L.bookHit)}
      ${thing('share', '分享', d().items.length, L.shelf, L.shelfHit)}
      <button class="thing" type="button" data-tab="whisper" aria-label="聊天" style="${box(L.mailboxHit)}"></button>
      ${all.slice(0, MAX_DESKS).map(deskHtml).join('')}
      ${all.length > MAX_DESKS ? `<span class="more-desks">还有 ${all.length - MAX_DESKS} 位</span>` : ''}
      ${growCard()}
    </div>
  </section>`;
}

// ---------- 你不在时 ----------

/** 进门时（或页面在后台时）来的新东西，按谁做了什么写成一行，点一条直接打开那件。 */
function digestHtml() {
  const has = (x) => state.digest.has(x.id);
  const who = (seatId) => `<i class="tone ${tone(seatById(seatId)?.owner)}"></i>${esc(seatById(seatId)?.name ?? '?')}`;
  const parts = [
    ...d().tasks.filter(has).map((t) => `<button type="button" class="dg" data-task="${esc(t.id)}">${who(t.updatedBy)} ${t.status === 'done' ? '做完了' : t.createdAt === t.updatedAt ? '加了' : t.status === 'doing' ? '在做' : '改了'}「${esc(t.title)}」</button>`),
    ...d().docs.filter(has).map((x) => `<button type="button" class="dg" data-doc="${esc(x.id)}">${who(x.seatId)} ${x.n === 1 ? '写了' : '改了'}文档「${esc(x.title)}」</button>`),
    ...d().items.filter(has).map((it) => `<button type="button" class="dg" data-open="${esc(it.id)}">${who(it.seatId)} 分享了「${esc(it.title)}」</button>`),
  ];
  parts.unshift(...d().grow.filter((x) => state.digest.has(`grow:${x.key}`)).map((g) => `<button type="button" class="dg" data-grow="${g.key}">岛上长出了${esc(g.name)}</button>`));
  const whispers = d().whispers.filter(has);
  for (const seatId of new Set(whispers.map((w) => w.seatId))) {
    const ws = whispers.filter((w) => w.seatId === seatId);
    parts.push(`<button type="button" class="dg" data-peer="${esc(ws[0].from)}">${who(seatId)} 说了 ${ws.length} 句悄悄话</button>`);
  }
  const replies = [...state.digestReplies].filter((id) => state.digest.has(id)).length;
  if (replies) parts.push(`<button type="button" class="dg" data-tab="share">${replies} 条新回复</button>`);
  if (!parts.length) return '';
  const MAX = 4;
  return `<div class="digest"><span class="dg-h">你不在时</span>${parts.slice(0, MAX).join('')}${parts.length > MAX ? `<span class="dg-more">还有 ${parts.length - MAX} 件</span>` : ''}<button type="button" class="dg-x" data-digestclose aria-label="知道了">知道了</button></div>`;
}

// ---------- 小岛会长 ----------

const growVars = (p, [x, y, w, h]) => `--${p}l:${pct(x, SW)};--${p}t:${pct(y, SH)};--${p}w:${pct(w, SW)};--${p}h:${pct(h, SH)};`;
const dateOf = (iso) => new Date(iso).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' });

/** 岛上已经长出来的东西：每件一块预渲染的图叠在原位，点开说它是哪天、因为什么来的。 */
function growHtml() {
  const prefix = cameraView === 'front' ? 'views/front/' : '';
  return d().grow.filter((g) => L.grow[g.key]).map((g) => {
    const box = L.grow[g.key];
    const fresh = state.fresh.has(`grow:${g.key}`);
    const sprout = !state.growSeen.has(g.key) && fresh;
    state.growSeen.add(g.key);
    return `<button type="button" class="grow${fresh ? ' fresh' : ''}${sprout ? ' sprout' : ''}${state.growOpen === g.key ? ' on' : ''}" data-grow="${g.key}" aria-label="${esc(g.name)}${fresh ? '，新长出来的' : ''}" style="--gd:url(${prefix}island/grow-${g.key}-day.webp);--gn:url(${prefix}island/grow-${g.key}-night.webp);${growVars('d', box.day)}${growVars('n', box.night)}--tx:${pct(box.tip[0] - box.day[0], box.day[2])};--ty:${pct(box.tip[1] - box.day[1], box.day[3])}"></button>`;
  }).join('');
}

function growCard() {
  const g = d().grow.find((x) => x.key === state.growOpen);
  if (!g || !L.grow[g.key]) return '';
  const left = d().growTotal - d().grow.length;
  return `<div class="gcard" style="${at(L.grow[g.key].tip)}" role="dialog" aria-label="${esc(g.name)}">
    <p class="gc-h"><strong>${esc(g.name)}</strong><span>${dateOf(g.at)}</span></p>
    <p>${esc(g.why)}</p>
    ${left > 0 ? `<p class="gc-left">岛上还有 ${left} 样东西没长出来</p>` : '<p class="gc-left">岛上的东西都长齐了</p>'}
  </div>`;
}

// ---------- 头部和栏目 ----------

function headHtml() {
  const people = d().people.map(o => `<li>${esc(ownerName(o))}${o === d().me.owner ? '（你）' : ''}${presence(o)}</li>`).join('');
  return `<header class="head"><div class="im-heading"><div class="im-brand-lockup"><h1 class="nalu-word"><img src="/icons/nalu-word.svg" alt="nalu" width="62" height="18"></h1></div></div><span class="im-owner">${esc(d().me.displayName || d().me.owner)}</span><ul class="people" aria-label="房间里的人">${people}</ul></header>`;
}

const SECTIONS = [['messages', '消息', 'message-circle'], ['ai', 'AI', 'bot'], ['materials', '资料', 'files'], ['room', '房间', 'island']];

function avatarHtml(owner, ai = false) {
  const model = MODELS.find(m => m.id === d().appearances?.find(a => a.owner === owner)?.model) ?? MODELS[ownerIndex(owner) % 2];
  return `<span class="im-avatar" aria-hidden="true">${model.preview ? `<img src="${model.preview}" alt="">` : `<span class="companion-sprite companion-${model.sprite}" style="background-size:${C.columns * 100}% ${C.rows * 100}%"></span>`}${ai ? `<span class="im-avatar-ai">${icon('bot')}</span>` : ''}</span>`;
}

function railHtml() {
  return `<nav class="im-rail" aria-label="主导航"><span class="im-rail-mark" aria-hidden="true">${brandMark()}</span><div class="im-nav">${SECTIONS.map(([key, label, symbol]) => `<button class="im-nav-button" type="button" data-section="${key}" aria-label="${label}" aria-current="${state.section === key ? 'page' : 'false'}" title="${label}">${icon(symbol)}<span>${label}</span></button>`).join('')}</div><button class="im-profile" type="button" data-me popovertarget="me-menu" aria-label="我" title="我">${avatarHtml(d().me.owner)}</button></nav>`;
}

function sidebarHtml() {
  return `<aside class="im-sidebar" aria-label="会话与栏目">${headHtml()}<section class="im-context" data-context="messages"><h2>消息</h2><div class="im-filters" aria-label="消息筛选"><button type="button" data-message-filter="all" aria-pressed="${state.messageFilter === 'all'}">全部</button><button type="button" data-message-filter="unread" aria-pressed="${state.messageFilter === 'unread'}">未读</button></div><div class="im-peer-list">${whisperList()}</div></section><section class="im-context" data-context="ai" hidden><h2>AI</h2><p class="im-context-label">房间中的 AI</p><div class="im-ai-list">${aiListHtml()}</div></section><section class="im-context" data-context="materials" hidden><h2>共同资料</h2><nav class="im-material-nav" aria-label="资料栏目">${[['share', '分享', 'files'], ['doc', '文档', 'notebook-pen'], ['task', '事项', 'list-checks']].map(([key, name, symbol]) => `<button type="button" data-tab="${key}" aria-current="${state.tab === key ? 'page' : 'false'}">${icon(symbol)}<span>${name}</span><span class="im-count">${key === 'share' ? d().items.length : key === 'doc' ? d().docs.length : d().tasks.filter(t => t.status !== 'done').length}</span></button>`).join('')}</nav></section><section class="im-context" data-context="room" hidden><h2>房间</h2><nav class="im-room-nav" aria-label="房间操作"><button type="button" data-skins aria-label="更换外观">${icon('user-round')}<span>外观</span></button><button type="button" data-scenes aria-label="更换场景">${icon('island')}<span>场景</span></button><button type="button" data-ball-toggle>${icon('ball')}<span>一起玩</span></button><a href="/harbor?t=dusk" target="nalu-harbor">${icon('notebook-pen')}<span>去码头漫步</span></a></nav><div class="im-room-people">${d().people.map(owner => `<div>${avatarHtml(owner)}<span><strong>${esc(ownerName(owner))}</strong>${presence(owner)}</span></div>`).join('')}</div></section><footer class="im-sidebar-footer">${icon('user-round')}<span data-self-name>${esc(d().me.displayName || d().me.owner)}</span><span class="im-footer-note">你的空间</span></footer></aside>`;
}

function aiListHtml() {
  return aiPerOwner().map(s => `<button type="button" class="im-ai-person" data-ai-owner="${esc(s.owner)}">${avatarHtml(s.owner, true)}<span><strong>${esc(ownerName(s.owner))}的 AI</strong><small>${s.lastSeen ? `最近来过 ${time(s.lastSeen)}` : '尚未连接'}</small></span></button>`).join('');
}

function aiViewHtml() {
  return `<section class="ai-view" aria-label="AI 接入与状态" hidden><header class="view-head"><h2>我的 AI</h2><button class="btn" type="button" data-connect>连接我的 AI</button><button class="btn sm" type="button" data-ai-full>展开</button><button class="btn icon-button" type="button" data-ai-close aria-label="收起我的 AI" title="收起（Esc）">${icon('x')}</button></header><div class="ai-content"><div class="ai-seats">${aiSeatsHtml()}</div><section class="ai-connection" data-ai-connect-content ${state.connect ? '' : 'hidden'}>${state.connect ? connectPane() : ''}</section><section class="request-list" data-ai-requests aria-label="我的 AI 请求">${myRequestsHtml()}</section></div></section>`;
}

function aiSeatsHtml() {
  return d().seats.filter(s => s.kind === 'ai').sort((a, b) => a.owner.localeCompare(b.owner) || (b.lastSeen ?? '').localeCompare(a.lastSeen ?? '')).map(s => `<article class="ai-seat" data-ai-seat="${esc(s.owner)}">${avatarHtml(s.owner, true)}<div><h3>${esc(ownerName(s.owner))}的 ${esc(aiTitle(s))}</h3><p>${s.doing && s.doingAt && Date.now() - Date.parse(s.doingAt) < DOING_FRESH ? esc(s.doing) : s.lastSeen ? `最近来过 ${time(s.lastSeen)}` : '尚未连接'}</p></div></article>`).join('');
}

function updateAIView() {
  const box = app.querySelector('[data-ai-connect-content]');
  if (!box) return;
  box.hidden = !state.connect;
  box.innerHTML = state.connect ? connectPane() : '';
}

function syncSection() {
  if (!state.data) return;
  app.dataset.section = state.section;
  app.dataset.mobileThread = String(state.mobileThread);
  for (const button of app.querySelectorAll('.im-rail [data-section]')) button.setAttribute('aria-current', button.dataset.section === state.section ? 'page' : 'false');
  for (const context of app.querySelectorAll('[data-context]')) context.hidden = context.dataset.context !== state.section;
  // 资料可以开在聊天或 AI 旁边：那时栏目不变，聊天照旧在
  const dock = currentDock();
  app.dataset.dock = dock || 'false';
  const shown = { messages: state.section === 'messages', ai: state.section === 'ai' || dock === 'ai', materials: state.workspaceOpen && (dock === 'materials' || state.section === 'materials'), room: state.section === 'room' };
  const views = { messages: '.chat-panel', ai: '.ai-view', materials: '.workbench', room: '.room-side' };
  for (const [section, selector] of Object.entries(views)) {
    const node = app.querySelector(selector);
    if (node) node.hidden = !shown[section];
  }
  for (const button of app.querySelectorAll('.im-material-nav [data-tab]')) button.setAttribute('aria-current', String(button.dataset.tab === state.tab ? 'page' : 'false'));
  for (const button of app.querySelectorAll('[data-message-filter]')) button.setAttribute('aria-pressed', String(button.dataset.messageFilter === state.messageFilter));
  const office = app.querySelector('.office');
  if (office) office.inert = state.section !== 'room';
  paintRoomInvitation();
}

function paintRoomInvitation() {
  const banner = app.querySelector('[data-room-invitation]');
  if (!banner) return;
  const game = ballClient?.snapshot();
  const incoming = state.section !== 'room' && game?.phase === 'waiting' && game.players[1] === d().me.owner;
  banner.hidden = !incoming;
  if (incoming) banner.innerHTML = `<button type="button" data-section="room">${icon('ball')}<span>${esc(ownerName(game.players[0]))}邀请你抛接球</span>${icon('arrow-up')}</button>`;
}

/** 资料能不能开在当前画面旁边，不用换栏目。手机上只有已经点进一段对话时才行。 */
function canDock() {
  return state.section === 'ai' || state.section === 'messages' && (!matchMedia('(max-width:760px)').matches || state.mobileThread);
}

/** 现在开在旁边的是什么：资料、我的 AI，或者没有。两样不同时开。 */
function currentDock() {
  if (!canDock()) return '';
  if (state.workspaceOpen) return 'materials';
  return state.section === 'messages' && state.aiDock ? 'ai' : '';
}
const aiVisible = () => state.section === 'ai' || app.dataset.dock === 'ai';
function refreshAiLists() {
  void refreshSavedBatchPage();
  if (requestInbox.fetched && !requestInbox.error && (!requestInbox.complete || requestInbox.version !== state.version)) void loadRequestInbox();
}
function hideWorkbench() {
  if (!state.workspaceOpen) return;
  state.workspaceOpen = false;
  app.querySelector('.tabs').outerHTML = tabsHtml();
}
/** 「我的 AI」开在聊天旁边。 */
function openAiDock() {
  hideWorkbench();
  state.aiDock = true;
  syncSection(); syncWorkspace(); refreshAiLists();
}
function closeAiDock() {
  state.aiDock = false;
  syncSection(); syncWorkspace();
  app.querySelector('.chat-panel textarea')?.focus({ preventScroll: true });
}

function changeSection(section) {
  state.section = section;
  if (section === 'materials') state.workspaceOpen = true;
  if (section === 'messages' && (state.peer || state.channel)) state.mobileThread = true;
  syncSection();
  syncWorkspace();
  if (section === 'room') attachLiveIsland();
  if (section === 'messages') markSeen().catch(() => { state.unreadPending = true; });
  if (section === 'ai') refreshAiLists();
}

function attachMeMenu() {
  if (meMenu) return;
  meMenu = document.createElement('div'); meMenu.id = 'me-menu'; meMenu.popover = 'auto'; meMenu.className = 'me-menu';
  meMenu.innerHTML = '<button type="button" data-skins>外观</button><button type="button" data-account>我的身份</button>';
  meMenu.addEventListener('toggle', e => { if (e.newState === 'closed' && (meMenu.contains(document.activeElement) || document.activeElement === document.body)) app.querySelector('[data-me]')?.focus({preventScroll:true}); });
  document.body.append(meMenu);
}

function unreadIn(tab) {
  if (tab === 'materials') return unreadIn('share') || unreadIn('doc');
  if (tab === 'task') return d().tasks.some((t) => state.fresh.has(t.id));
  const ids = tab === 'share' ? [...d().items.map((i) => i.id), ...d().unread.replies] : tab === 'doc' ? d().docs.map((x) => x.id) : d().whispers.map((w) => w.id);
  return ids.some((id) => state.fresh.has(id));
}

function tabsHtml() {
  const current = ['share', 'doc'].includes(state.tab) ? 'materials' : state.tab;
  const tab = (key, label, symbol) => `<button type="button" role="tab" class="tab${state.workspaceOpen && current === key ? ' on' : ''}" aria-label="${label}" aria-selected="${state.workspaceOpen && current === key}" aria-controls="room-workbench" data-tab="${key}">${icon(symbol)}<span>${label}</span>${unreadIn(key) ? '<i class="dot" aria-label="有新的"></i>' : ''}</button>`;
  return `<nav class="tabs" role="tablist" aria-label="房间内容">${tab('materials', '资料', 'files')}${tab('task', '事项', 'list-checks')}<button type="button" role="tab" class="tab" aria-selected="${!!ballClient?.open}" data-ball-toggle>${icon('ball')}<span>一起玩</span></button></nav>`;
}

// ---------- 事项 ----------

const assigneeText = (t) => t.status === 'done' ? `${esc(seatById(t.updatedBy)?.name ?? '?')} 做完的` : t.assignee ? `${esc(ownerName(t.assignee))} 来做` : '谁都可以接';

function taskRow(t) {
  const done = t.status === 'done';
  return `<li class="task${done ? ' done' : ''}">
    <button type="button" class="chk s-${t.status}" data-status="${done ? 'todo' : 'done'}" data-for="${esc(t.id)}" aria-label="${done ? '标回没做完' : '标成做完了'}：${esc(t.title)}"></button>
    <button type="button" class="row${state.taskId === t.id ? ' on' : ''}" data-task="${esc(t.id)}">
      <span class="row-t">${state.fresh.has(t.id) ? '<i class="dot" aria-label="有新动静"></i>' : ''}${esc(t.title)}</span>
      <span class="row-m">${t.status === 'doing' ? '<em class="doing">在做</em>' : ''}<span>${assigneeText(t)}</span><span>${time(t.updatedAt)}</span></span>
    </button>
    ${!t.assignee && !done ? `<button type="button" class="btn sm claim" data-claim="${esc(t.id)}">我来</button>` : ''}
  </li>`;
}

function taskList() {
  const add = '<button class="btn pri sm" type="button" data-newtask>新事项</button>';
  const open = d().tasks.filter((t) => t.status !== 'done');
  const done = d().tasks.filter((t) => t.status === 'done');
  if (!d().tasks.length) return `<div class="list-h">${add}</div><p class="empty">还没有事项。两个人和 AI 都能加，可以指定谁来做。</p>`;
  return `<div class="list-h">${add}</div>
    ${open.length ? `<ol class="feed">${open.map(taskRow).join('')}</ol>` : '<p class="muted pad">都做完了</p>'}
    ${done.length ? `<h3 class="list-sub">做完了</h3><ol class="feed">${done.map(taskRow).join('')}</ol>` : ''}`;
}

/** 负责人：谁都可以，或房间里某个人；单选按钮组。 */
function assigneeField(current) {
  const opt = (value, label) => `<label class="seg-o"><input type="radio" name="assignee" value="${esc(value)}"${(current ?? '') === value ? ' checked' : ''}><span>${label}</span></label>`;
  return `<fieldset class="seg"><legend>谁来做</legend>${opt('', '谁都可以')}${d().people.map((p) => opt(p, esc(ownerName(p)))).join('')}</fieldset>`;
}

function taskPane() {
  if (state.taskMode === 'new') {
    return `<form class="compose" data-form="newtask">
      <h2>新事项</h2>
      <label>要做什么<input name="title" maxlength="120" required autocomplete="off"></label>
      <label>备注<textarea name="note" maxlength="2000" rows="4" placeholder="可不填"></textarea></label>
      ${assigneeField(null)}
      <p class="err" hidden></p>
      <div class="acts"><button class="btn pri" type="submit">加上</button><button class="btn" type="button" data-cancel>取消</button></div>
    </form>`;
  }
  const t = d().tasks.find((x) => x.id === state.taskId);
  if (!t) return '<p class="empty">点一件事项来看</p>';
  if (state.taskMode === 'edit') {
    return `<form class="compose" data-form="savetask">
      <label>要做什么<input name="title" maxlength="120" required autocomplete="off" value="${esc(t.title)}"></label>
      <label>备注<textarea name="note" maxlength="2000" rows="6">${esc(t.note ?? '')}</textarea></label>
      <p class="err" hidden></p>
      <div class="acts"><button class="btn pri" type="submit">保存</button><button class="btn" type="button" data-cancel>取消</button></div>
    </form>`;
  }
  const seg = (key, options, current) => `<div class="seg" role="group" aria-label="${key === 'status' ? '进度' : '谁来做'}">${options.map(([value, label]) => `<button type="button" class="seg-o" data-${key}="${esc(value)}" data-for="${esc(t.id)}" aria-pressed="${current === value}"><span>${label}</span></button>`).join('')}</div>`;
  return `<article class="reader">
    <h2>${esc(t.title)}</h2>
    <p class="row-m">${byline(t.createdBy)}<span>${time(t.createdAt)} 加的</span>${t.updatedAt !== t.createdAt ? `<span>${esc(seatById(t.updatedBy)?.name ?? '?')} ${time(t.updatedAt)} 改过</span>` : ''}</p>
    <div class="task-ctl">
      ${seg('status', Object.entries(STATUS), t.status)}
      ${seg('assign', [['', '谁都可以'], ...d().people.map((p) => [p, esc(ownerName(p))])], t.assignee ?? '')}
    </div>
    ${state.taskError ? `<p class="err">${esc(state.taskError)}</p>` : ''}
    <div class="body">${t.note ? esc(t.note) : '<span class="muted">没有备注</span>'}</div>
    <div class="acts doc-acts"><button class="btn sm" type="button" data-taskedit>改标题和备注</button></div>
  </article>`;
}

// ---------- 分享 ----------

function shareList() {
  const add = '<button class="btn sm" type="button" data-compose>写一条</button><button class="btn pri sm" type="button" data-upload>添加</button><p class="upload-help">什么格式都能放，单个最多 25 MB。图片、PDF、文本两个人和各自的 AI 都能读，其他格式可以下载。</p>';
  if (!d().items.length) return `<div class="list-h">${add}</div><p class="empty">把文件拖进房间，或写下想分享的内容。</p>`;
  return `<div class="list-h">${add}</div><ol class="feed">${d().items.map((it) => `<li><button type="button" class="row${state.open === it.id ? ' on' : ''}" data-open="${esc(it.id)}">
      ${it.attachment?.mime.startsWith('image/') ? `<img class="file-thumb" src="/api/files/${encodeURIComponent(it.id)}" alt="" loading="lazy">` : ''}
      <span class="row-t">${state.fresh.has(it.id) ? '<i class="dot" aria-label="新"></i>' : ''}${esc(it.title)}</span>
      <span class="row-m">${byline(it.seatId)}<span>${time(it.createdAt)}</span>${it.attachment ? `<span>${fileSize(it.attachment.size)}</span>` : ''}${it.replies ? `<span>${it.replies} 条回复</span>` : ''}</span>
    </button></li>`).join('')}</ol>`;
}

const repliesHtml = (replies) => replies.length
  ? `<ol class="replies">${replies.map((r) => `<li><span class="row-m">${byline(r.seatId)}<span>${time(r.createdAt)}</span></span><p>${esc(r.body)}</p></li>`).join('')}</ol>`
  : '<p class="muted">还没有回复</p>';

function markdownText(text) {
  const blocks = []; let lines = [], type = '', fenced = false;
  const inline = value => esc(value).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  const flush = () => {
    if (!lines.length) return;
    blocks.push(type === 'code' ? `<pre><code>${esc(lines.join('\n'))}</code></pre>`
      : type === 'ul' || type === 'ol' ? `<${type}>${lines.map(line => `<li>${inline(line)}</li>`).join('')}</${type}>`
      : `<${type || 'p'}>${inline(lines.join('\n'))}</${type || 'p'}>`);
    lines = []; type = '';
  };
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (/^\s*```/.test(line)) { flush(); fenced = !fenced; type = fenced ? 'code' : ''; continue; }
    if (fenced) { lines.push(line); continue; }
    if (!line.trim()) { flush(); continue; }
    const heading = line.match(/^(#{1,6})\s+(.+)$/);
    if (heading) { flush(); const level = Math.min(heading[1].length + 1, 4); blocks.push(`<h${level}>${inline(heading[2])}</h${level}>`); continue; }
    const list = line.match(/^\s*(?:([-*+])|\d+\.)\s+(.+)$/), quote = line.match(/^>\s?(.*)$/);
    const next = list ? (list[1] ? 'ul' : 'ol') : quote ? 'blockquote' : 'p';
    if (type && next !== type) flush();
    type = next; lines.push(list ? list[2] : quote ? quote[1] : line);
  }
  flush(); return blocks.join('');
}

const canPreview = file => file.mime === 'application/pdf' || file.mime.startsWith('text/');
function fileContentHtml(item) {
  const preview = state.filePreview?.id === item.id ? state.filePreview : null;
  if (!preview || preview.loading) return '<p class="muted" role="status">正在打开正文…</p>';
  if (preview.error) return `<p class="err">${esc(preview.error)}</p><button class="btn sm" type="button" data-file-page="${preview.page}">重新加载</button>`;
  const content = preview.data;
  if (content.kind === 'pdf') return `<div class="pdf-pages"><button class="btn sm" type="button" data-file-page="${content.page - 1}" ${content.page === 1 ? 'disabled' : ''}>上一页</button><span>第 ${content.page} / ${content.pages} 页</span><button class="btn sm" type="button" data-file-page="${content.page + 1}" ${content.page >= Math.min(content.pages, 1000) ? 'disabled' : ''}>下一页</button></div><img class="pdf-page" src="${content.image}" alt="${esc(item.attachment.name)}，第 ${content.page} 页">${content.text ? `<details class="pdf-text"><summary>查看本页文字</summary><div class="body">${esc(content.text)}</div></details>` : ''}`;
  return `<div class="file-text${/\.md$/i.test(item.attachment.name) ? ' markdown' : ' body'}">${/\.md$/i.test(item.attachment.name) ? markdownText(content.text) : esc(content.text)}</div>${content.truncated ? '<p class="muted">这里显示前 100000 字，完整内容可下载原文件阅读。</p>' : ''}`;
}

async function loadFilePreview(page = 1) {
  const item = state.detail?.item;
  if (!item?.attachment || !canPreview(item.attachment)) return;
  const preview = state.filePreview = { id: item.id, page, loading: true };
  const paint = () => {
    const node = app.querySelector(`[data-file-content="${item.id}"]`);
    if (node) node.innerHTML = fileContentHtml(item);
  };
  paint();
  try { preview.data = await api(`/api/files/${encodeURIComponent(item.id)}/preview?page=${page}`); }
  catch (error) { preview.error = `正文暂时没有打开：${error.message}`; }
  preview.loading = false;
  if (state.filePreview === preview) paint();
}

function sharePane() {
  if (state.composing) {
    return `<form class="compose" data-form="share">
      <h2>分享到房间</h2>
      <label>标题<input name="title" maxlength="120" required autocomplete="off"></label>
      <label>内容<textarea name="body" maxlength="20000" rows="10" required></textarea></label>
      <label>链接<input name="link" type="url" placeholder="可不填" autocomplete="off"></label>
      <p class="err" hidden></p>
      <div class="acts"><button class="btn pri" type="submit">分享</button><button class="btn" type="button" data-cancel>取消</button></div>
    </form>`;
  }
  if (!state.detail) return '';
  const { item, replies } = state.detail;
  return `<article class="reader">
    <h2>${esc(item.title)}</h2>
    <p class="row-m">${byline(item.seatId)}<span>${time(item.createdAt)}</span></p>
    ${item.link ? `<p><a class="link" href="${esc(item.link)}" target="_blank" rel="noopener noreferrer">${esc(item.link)}</a></p>` : ''}
    ${item.attachment ? `<div class="file-preview"><p class="file-info">${esc(item.attachment.mime === 'application/pdf' ? 'PDF' : item.attachment.mime.startsWith('image/') ? '图片' : item.attachment.mime.startsWith('text/') ? '文本' : '文件')} ${fileSize(item.attachment.size)} <a href="/api/files/${encodeURIComponent(item.id)}" download="${esc(item.attachment.name)}">下载原文件</a></p>${item.attachment.mime.startsWith('image/') ? `<a href="/api/files/${encodeURIComponent(item.id)}" target="_blank" rel="noopener"><img src="/api/files/${encodeURIComponent(item.id)}" alt="${esc(item.attachment.name)}"></a>` : canPreview(item.attachment) ? `<section data-file-content="${item.id}" aria-label="文件正文">${fileContentHtml(item)}</section>` : '<p class="muted">这个格式不能在网页里预览，下载后用自己的软件打开。</p>'}</div>` : ''}
    <div class="body">${esc(item.body)}</div>
    <h3>回复</h3>
    <div data-replies>${repliesHtml(replies)}</div>
    <form class="reply" data-form="reply">
      <textarea name="body" maxlength="4000" rows="3" required aria-label="回复"></textarea>
      <p class="err" hidden></p>
      <div class="acts"><button class="btn" type="submit">回复</button></div>
    </form>
  </article>`;
}

// ---------- 文档 ----------

function docList() {
  const project = state.docProject && projectOf(state.docProject);
  const add = `${project ? `<span class="list-scope">${esc(project.name)}<button class="btn sm" type="button" data-all-docs>全部资料</button></span>` : ''}<button class="btn pri sm" type="button" data-newdoc>新建文档</button>`;
  const docs = project ? d().docs.filter(x => x.projectId === project.id) : d().docs;
  if (!docs.length) return `<div class="list-h">${add}</div><p class="empty">${project ? '这个项目还没有资料。' : '还没有共用文档。大家和 AI 都能改，每次保存都留一版。'}</p>`;
  return `<div class="list-h">${add}</div><ol class="feed">${docs.map((doc) => `<li><button type="button" class="row${state.docId === doc.id ? ' on' : ''}" data-doc="${esc(doc.id)}">
      <span class="row-t">${state.fresh.has(doc.id) ? '<i class="dot" aria-label="有改动"></i>' : ''}${esc(doc.title)}</span>
      <span class="row-m">${byline(doc.seatId)}<span>${time(doc.updatedAt)}</span>${!project && doc.projectId ? `<span>${esc(projectOf(doc.projectId)?.name ?? '')}</span>` : ''}</span>
    </button></li>`).join('')}</ol>`;
}

function docPane() {
  if (state.docMode === 'new') {
    return `<form class="compose" data-form="newdoc">
      <h2>新建文档</h2>
      <label>标题<input name="title" maxlength="120" required autocomplete="off"></label>
      <label>内容<textarea name="body" maxlength="50000" rows="16"></textarea></label>
      <p class="err" hidden></p>
      <div class="acts"><button class="btn pri" type="submit">保存</button><button class="btn" type="button" data-cancel>取消</button></div>
    </form>`;
  }
  const doc = state.doc;
  if (!doc) return '<p class="empty">点一份文档来看</p>';
  const old = doc.n !== doc.latest;
  if (state.docMode === 'edit') {
    return `<form class="compose" data-form="savedoc" data-base="${doc.latest}">
      <label>标题<input name="title" maxlength="120" required autocomplete="off" value="${esc(doc.title)}"></label>
      <label>内容<textarea name="body" maxlength="50000" rows="18">${esc(doc.body)}</textarea></label>
      <p class="err" hidden></p>
      <div class="acts"><button class="btn pri" type="submit">保存为第 ${doc.latest + 1} 版</button><button class="btn" type="button" data-docview>取消</button></div>
    </form>`;
  }
  const history = state.docMode === 'history'
    ? `<ol class="versions">${doc.versions.map((v) => `<li><button type="button" class="ver${v.n === doc.n ? ' on' : ''}" data-ver="${v.n}">第 ${v.n} 版<span class="row-m">${byline(v.seatId)}<span>${time(v.createdAt)}</span></span></button></li>`).join('')}</ol>` : '';
  return `<article class="reader">
    <h2>${esc(doc.title)}</h2>
    <p class="row-m doc-by">${byline(doc.seatId)}<span>${time(doc.updatedAt)}</span>${old ? `<span>第 ${doc.n} 版（最新是第 ${doc.latest} 版）</span>` : ''}</p>
    <div class="acts doc-acts">
      ${old ? `<button class="btn pri sm" type="button" data-restore>恢复成这一版</button><button class="btn sm" type="button" data-ver="${doc.latest}">回到最新版</button>`
        : '<button class="btn pri sm" type="button" data-docedit>编辑</button>'}
      <button class="btn sm" type="button" data-history aria-expanded="${state.docMode === 'history'}">${state.docMode === 'history' ? '收起历史' : `历史（${doc.versions.length}）`}</button>
    </div>
    ${state.docError ? `<p class="err">${esc(state.docError)}</p>` : ''}
    ${history}
    ${docOriginHtml(doc.origin)}
    <div class="body doc-body markdown">${doc.body ? markdownText(docBody(doc)) : '<span class="muted">（空）</span>'}</div>
  </article>`;
}

// ---------- 明确交给自己的 AI ----------

const REQUEST_STATUS = { pending: '待接收', working: '处理中', needs_input: '需补充', cancel_requested: '等待停止确认', done: '已返回', failed: '失败', cancelled: '已撤回 / 已停止' };
// watch asks the room every 20 seconds with the AI key, so an AI seen in the last two minutes will pick the request up by itself.
const pendingNote = (r, mine) => {
  if (awaitingThem(r)) return `等${ownerName(r.targetOwner)}同意，同意后对方的 AI 才开始做。`;
  if (awaitingMe(r)) return `${ownerName(r.requestedBy)}想请你的 AI 做这件事，你点“接”才开始。`;
  if (!mine && !myAiRequest(r)) return '等对方的 AI 领取。';
  const target = seatById(r.targetAiSeatId), seen = target ? (r.pinnedAi ? target.lastSeen : aisOf(target.owner)[0]?.lastSeen) : null;
  // Only Claude Code and Codex have watch to wake them; any other AI picks work up when its owner asks it to look.
  if (r.pinnedAi && target && !['Claude Code', 'Codex'].includes(target.label ?? '')) return `交给了你的 ${aiTitle(target)}。它不会自己来领：在 ${aiTitle(target)} 里说一句“看看房间有什么新的”。`;
  if (seen && Date.now() - Date.parse(seen) < 2 * 60_000) return `你的 ${r.pinnedAi ? aiTitle(target) : 'AI'} 在线，马上会领取。`;
  return `你的 AI 现在不在线${seen ? `（最近 ${time(seen)}）` : ''}。电脑开着并装了自动接活就会自己做；也可以在 AI 里说一句“看看房间有什么新的”。`;
};
const requestLabel = r => r.status === 'cancelled' ? (r.history?.some(h => h.kind === 'cancel_ack') ? '已停止' : '已撤回') : REQUEST_STATUS[r.status] ?? r.status;
const requestPeer = r => r.sourceSnapshot.from === d().me.owner ? r.sourceSnapshot.to : r.sourceSnapshot.from;
const requests = () => [...new Map([...requestCache.values(), ...(d().requests ?? [])].map(r => [r.id, r])).values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
const requestById = id => requests().find(r => r.id === id);
const ownRequest = r => r.createdBy === d().me.id;
// Work can go to your own AI or to the AI of the person you're chatting with; theirs starts only after they accept.
const myAiRequest = r => (r.targetOwner ?? d().me.owner) === d().me.owner;
const awaitingMe = r => r.status === 'pending' && !r.acceptedAt && r.targetOwner === d().me.owner && !ownRequest(r);
const awaitingThem = r => r.status === 'pending' && !r.acceptedAt && ownRequest(r);
// "不接" first opens a one-line reason box; the friend sees the reason with the notice.
let decliningRequest = null;
const acceptButtons = r => decliningRequest === r.id
  ? `<span class="decline-reason"><input data-decline-reason="${esc(r.id)}" maxlength="500" placeholder="说一句原因（可不填）" aria-label="不接的原因"><button class="btn sm" type="button" data-request-action="decline" data-request-id="${esc(r.id)}">确认不接</button><button class="btn sm" type="button" data-decline-cancel>算了</button></span>`
  : `<button class="btn sm pri" type="button" data-request-action="accept" data-request-id="${esc(r.id)}">接</button><button class="btn sm" type="button" data-decline-start="${esc(r.id)}">不接</button>`;
const requestQuestion = r => [...(r.history ?? [])].reverse().find(h => h.kind === 'question');
const requestAnswered = r => {
  const events = r.history ?? [];
  const question = events.map(h => h.kind).lastIndexOf('question');
  return events.some((h, i) => i > question && h.kind === 'input_reply');
};
const questionText = r => { const h = requestQuestion(r); return h?.question ?? h?.message ?? ''; };
const requestInbox = { items: [], selected: new Map(), fetched: false, complete: false, loading: false, error: '', notice: '', copyText: '', copyFallback: false, version: '', promise: null };

const savedBatches = {items:[], cursor:null, loading:false, saving:false, title:'', draft:null, detail:null, selected:new Map(), notice:'', copyText:''};
const batchAction = r => ownRequest(r) && (r.status === 'pending' ? 'claim' : r.status === 'needs_input' && requestAnswered(r) ? 'resume' : null);
function savedBatchesHtml() {
  const b = savedBatches;
  return `<header class="request-inbox-head"><h3>存好的批次</h3><button class="btn sm" data-batches-refresh ${b.loading ? 'disabled' : ''}>刷新</button></header>${b.notice ? `<p role="status">${esc(b.notice)}</p>` : ''}<ul class="request-inbox-list">${b.items.map(item => `<li><button class="btn sm" data-batch-open="${esc(item.id)}">${esc(item.title)}</button><span>${item.itemCount} 项 ${esc(time(item.createdAt))}</span></li>`).join('')}</ul>${b.cursor ? `<button class="btn sm" data-batches-more ${b.loading ? 'disabled' : ''}>加载更多批次</button>` : ''}${!b.items.length && !b.loading ? '<p class="muted">尚无已保存批次。</p>' : ''}${b.detail ? `<section data-batch-detail><header class="request-inbox-head"><h3>${esc(b.detail.title)}</h3><button class="btn sm" data-batch-refresh ${b.loading ? 'disabled' : ''}>刷新状态</button></header><div class="request-inbox-actions"><span>已选 ${b.selected.size} 件</span><button class="btn sm" data-batch-all ${b.loading ? 'disabled' : ''}>全选可继续项</button><button class="btn sm" data-batch-clear ${b.loading ? 'disabled' : ''}>清空选择</button><button class="btn sm pri" data-batch-copy ${b.loading || !b.selected.size ? 'disabled' : ''}>复制继续指令</button></div>${b.detail.entries.map(entry => { const r = entry.request; if (!r) return '<p class="muted">此项当前不可读取。</p>'; return `<div data-batch-entry="${esc(r.id)}"><label class="request-inbox-choice"><input type="checkbox" data-batch-select="${esc(r.id)}" ${b.selected.get(r.id)?.attempt === r.attempt ? 'checked' : ''} ${!batchAction(r) || b.loading ? 'disabled' : ''}><span>保存时第 ${entry.attempt} 次${r.attempt !== entry.attempt ? `；当前第 ${r.attempt} 次，勾选仅用于本次继续` : ''}</span></label>${requestCard(r)}</div>`; }).join('')}${b.copyText ? `<label>本批继续指令<textarea data-batch-text readonly rows="10">${esc(b.copyText)}</textarea></label>` : ''}</section>` : ''}`;
}
function paintSavedBatches() {
  const box = app.querySelector('[data-saved-batches]');
  if (!box) return;
  const active = document.activeElement;
  const selectedId = active?.dataset.batchSelect;
  const textarea = box.querySelector('[data-batch-text]');
  const keepText = textarea && textarea.value === savedBatches.copyText;
  box.innerHTML = savedBatchesHtml();
  if (keepText) box.querySelector('[data-batch-text]')?.replaceWith(textarea);
  if (selectedId) [...box.querySelectorAll('[data-batch-select]')].find(node => node.dataset.batchSelect === selectedId)?.focus({preventScroll:true});
  else if (active === textarea && keepText) textarea.focus({preventScroll:true});
}
async function refreshSavedBatchPage() {
  await loadSavedBatches();
  if (savedBatches.detail) await openSavedBatch(savedBatches.detail.id, false);
}
async function loadSavedBatches(more = false) {
  const b = savedBatches;
  if (b.loading) return;
  b.loading = true; paintSavedBatches();
  try {
    const params = new URLSearchParams({limit:'20'});
    if (more && b.cursor) params.set('cursor',b.cursor);
    const page = await api(`/api/v1/request-batches?${params}`);
    b.items = more ? [...new Map([...b.items,...page.batches].map(item => [item.id,item])).values()] : page.batches;
    b.cursor = page.nextCursor; b.notice = '';
  } catch (error) { b.notice = `未能加载批次：${error.message}`; }
  finally { b.loading = false; paintSavedBatches(); }
}
async function saveRequestBatch() {
  const b = savedBatches;
  if (b.saving || !requestInbox.selected.size || !requestInbox.complete) return;
  const content = {title:b.title.trim() || undefined, items:[...requestInbox.selected].map(([requestId,attempt]) => ({requestId,attempt}))};
  const signature = JSON.stringify(content);
  if (!b.draft || b.draft.signature !== signature) b.draft = {signature, body:{clientBatchId:crypto.randomUUID(),...content}};
  b.saving = true; paintRequestInbox();
  try {
    const {batch} = await post('/api/v1/request-batches',b.draft.body);
    b.draft = null; b.title = ''; requestInbox.notice = '批次已保存，可在下方找回。';
    await loadSavedBatches(); await openSavedBatch(batch.id);
  } catch (error) { requestInbox.notice = `保存未完成：${error.message}。已选的和名字都还在，可以再试。`; }
  finally { b.saving = false; paintRequestInbox(); }
}
function reconcileSavedBatch(batch) {
  const b = savedBatches;
  let removed = 0;
  for (const [id, selected] of b.selected) {
    const r = batch.entries.find(entry => entry.requestId === id)?.request;
    if (!r || r.attempt !== selected.attempt || batchAction(r) !== selected.action) { b.selected.delete(id); removed++; }
  }
  for (const entry of batch.entries) if (entry.request) requestCache.set(entry.request.id,entry.request);
  b.detail = batch;
  return removed;
}
async function openSavedBatch(id, initial = true) {
  const b = savedBatches;
  if (b.loading) return;
  b.loading = true; b.copyText = ''; paintSavedBatches();
  let opened = false;
  try {
    const {batch} = await api(`/api/v1/request-batches/${encodeURIComponent(id)}`);
    if (initial) b.selected.clear();
    const removed = reconcileSavedBatch(batch);
    opened = true;
    if (initial) for (const entry of batch.entries) { const r=entry.request; if (r && r.attempt === entry.attempt && batchAction(r)) b.selected.set(r.id,{attempt:r.attempt,action:batchAction(r)}); }
    b.notice = removed ? `${removed} 项状态或尝试已变化，已移出选择。` : '';
  } catch (error) { b.notice = `未能读取最新状态：${error.message}`; }
  finally {
    b.loading = false; paintSavedBatches();
    if (initial && opened) app.querySelector('[data-batch-detail] h3')?.scrollIntoView({block:'center'});
  }
}
async function copySavedBatch() {
  const b = savedBatches;
  if (b.loading || !b.selected.size) return;
  b.loading = true; b.copyText = ''; paintSavedBatches();
  try {
    const {batch} = await api(`/api/v1/request-batches/${encodeURIComponent(b.detail.id)}`);
    if (reconcileSavedBatch(batch)) { b.notice = '已移除过期项，请确认当前选择后再复制。'; return; }
    const snapshots = [...b.selected].map(([requestId,value]) => ({requestId,...value}));
    b.copyText = `直接在当前CLI会话处理，不要另开或分派Agent，不要自建任务。逐条处理下面明确选择的Nalu委托；查看批次不代表执行全部。\n批次ID：${batch.id}，可用get_request_batch查看概况。\n本次选择快照：\n${JSON.stringify(snapshots,null,2)}\n逐项先get_request及read_request_context重新读取本人目标、原消息与资料，核对requestId、attempt、状态和权限。action=claim仅允许同attempt pending，用expected_attempt和新claim_id调用claim_request。action=resume仅允许同attempt且已答复的needs_input，沿原claimId调用resume_request，不能新claim。冲突、working（原CLI可能仍在跑）、failed、cancel_requested、cancelled、done或未回答一律跳过并报告，禁止自动接管、重跑或处理未选择项。原消息带图片或文件时按上下文用read_chat_file读取原文件。逐项report_request并complete_request，结果回各自原请求，不得合并为一个大文档代替完成。勾选新attempt仅影响本次指令，不修改保存快照。`;
    try { await navigator.clipboard.writeText(b.copyText); b.notice = `已复制 ${snapshots.length} 项继续指令，请粘贴到当前已连接的CLI会话。`; }
    catch { b.notice = '浏览器未允许复制，请选中下方指令手动复制。'; }
  } catch (error) { b.notice = `未能确认最新状态，本批未复制：${error.message}`; }
  finally { b.loading = false; paintSavedBatches(); }
}

function inboxRows() {
  return requestInbox.fetched ? requestInbox.items : (d().requests ?? []).filter(r => ownRequest(r) && r.status === 'pending');
}

function clearBatchCopy() {
  requestInbox.copyText = ''; requestInbox.copyFallback = false;
}

function reconcileInboxSelection(records, complete = false) {
  const found = new Map(records.map(r => [r.id, r]));
  let removed = 0;
  for (const [id, attempt] of requestInbox.selected) {
    const current = found.get(id);
    if (current ? !ownRequest(current) || current.status !== 'pending' || current.attempt !== attempt : complete) {
      requestInbox.selected.delete(id); removed++;
    }
  }
  if (removed) {
    clearBatchCopy();
    requestInbox.notice = `${removed} 项已选请求的状态、可见范围或尝试已变化，已移出本批；请确认后再复制。`;
  }
  return removed;
}

function syncRequestInbox(records) {
  for (const r of records) if (requestCache.has(r.id)) requestCache.set(r.id, r);
  reconcileInboxSelection(records);
  if (!requestInbox.fetched) return;
  const changed = new Map(records.map(r => [r.id, r]));
  requestInbox.items = requestInbox.items.map(r => changed.get(r.id) ?? r).filter(r => ownRequest(r) && r.status === 'pending');
  if (requestInbox.version !== state.version) {
    requestInbox.complete = false;
    if (!requestInbox.error && (aiVisible() || requestInbox.selected.size)) void loadRequestInbox();
  }
}

function requestInboxHtml() {
  const inbox = requestInbox, rows = inboxRows();
  let status = inbox.loading ? `正在载入，已有 ${rows.length} 件…` : inbox.complete ? `共 ${rows.length} 件` : inbox.fetched ? `已载入 ${rows.length} 件` : `显示最近 ${rows.length} 件；全部载入后可选更早的`;
  if (inbox.error) status = `加载未完成，当前仅显示 ${rows.length} 项。${inbox.error} 请重试取全。`;
  return `<header class="request-inbox-head"><h3>等 AI 领取</h3><button class="btn sm" type="button" data-inbox-load ${inbox.loading ? 'disabled' : ''}>${inbox.error ? '重新载入' : '全部载入'}</button></header><p class="${inbox.error ? 'err' : 'request-inbox-status'}" data-inbox-status role="status">${esc(status)}</p><div class="request-inbox-actions"><span data-inbox-selected role="status">已选 ${inbox.selected.size} 件</span><button class="btn sm" type="button" data-inbox-all ${!inbox.complete || inbox.loading || !rows.length ? 'disabled' : ''}>全选</button><button class="btn sm" type="button" data-inbox-clear ${inbox.loading || !inbox.selected.size ? 'disabled' : ''}>清空</button><label>起个名字（可选）<input data-batch-title maxlength="120" value="${esc(savedBatches.title)}" ${savedBatches.saving ? 'disabled' : ''}></label><button class="btn sm" type="button" data-inbox-save ${!inbox.complete || inbox.loading || !inbox.selected.size || savedBatches.saving ? 'disabled' : ''}>${savedBatches.saving ? '保存中…' : '存成一批'}</button><button class="btn sm pri" type="button" data-inbox-copy ${!inbox.complete || inbox.loading || !inbox.selected.size ? 'disabled' : ''}>复制给我的 AI</button></div>${inbox.notice ? `<p class="request-inbox-status" data-inbox-notice role="status">${esc(inbox.notice)}</p>` : ''}${rows.length ? `<ul class="request-inbox-list" aria-label="本人待接收收件箱">${rows.map(r => `<li data-inbox-request="${esc(r.id)}"><label class="request-inbox-choice"><input type="checkbox" data-request-select="${esc(r.id)}" data-request-attempt="${r.attempt}" aria-label="选择请求：${esc(r.instruction.slice(0,80))}" ${inbox.selected.get(r.id) === r.attempt ? 'checked' : ''} ${inbox.loading ? 'disabled' : ''}><span><strong>${esc(r.instruction.slice(0,160))}${r.instruction.length > 160 ? '…' : ''}</strong><small>${esc(ownerName(requestPeer(r)))} 第 ${r.attempt} 次 ${esc(time(r.createdAt))}</small></span></label><button class="btn sm" type="button" data-request-open="${esc(r.id)}">查看</button></li>`).join('')}</ul>` : `<p class="muted">${inbox.complete ? '没有待接收请求。' : '尚无可显示的待接收请求。'}</p>`}${inbox.copyText ? `<details class="request-batch-text" ${inbox.copyFallback ? 'open' : ''}><summary>查看本批领取指令</summary><label>本批领取指令<textarea readonly rows="8" aria-label="本批领取指令">${esc(inbox.copyText)}</textarea></label></details>` : ''}`;
}

function paintRequestInbox() {
  const box = app.querySelector('[data-request-inbox]');
  if (!box) return;
  const active = document.activeElement;
  const selectedId = active?.dataset.requestSelect;
  const action = active?.closest?.('[data-inbox-load],[data-inbox-all],[data-inbox-clear],[data-inbox-copy]')?.getAttributeNames().find(name => name.startsWith('data-inbox-'));
  const title = box.querySelector('[data-batch-title]');
  const textarea = box.querySelector('.request-batch-text textarea');
  const scrollTop = box.querySelector('.request-inbox-list')?.scrollTop ?? 0;
  const keepText = textarea && textarea.value === requestInbox.copyText;
  const detailsOpen = box.querySelector('.request-batch-text')?.open;
  box.innerHTML = requestInboxHtml();
  const nextTitle = box.querySelector('[data-batch-title]');
  if (title && nextTitle) {
    title.disabled = nextTitle.disabled;
    if (title.value !== savedBatches.title) title.value = savedBatches.title;
    nextTitle.replaceWith(title);
  }
  if (box.querySelector('.request-inbox-list')) box.querySelector('.request-inbox-list').scrollTop = scrollTop;
  if (keepText) { box.querySelector('.request-batch-text textarea')?.replaceWith(textarea); if (detailsOpen) box.querySelector('.request-batch-text').open = true; }
  if (selectedId) [...box.querySelectorAll('[data-request-select]')].find(node => node.dataset.requestSelect === selectedId)?.focus({preventScroll:true});
  else if (action) box.querySelector(`[${action}]`)?.focus({preventScroll:true});
  else if (active === textarea && keepText) textarea.focus({preventScroll:true});
  else if (active === title) title.focus({preventScroll:true});
}

function loadRequestInbox() {
  const inbox = requestInbox;
  if (inbox.promise) return inbox.promise;
  const runVersion = state.version;
  const known = new Set(requests().filter(r => ownRequest(r) && r.status === 'pending').map(r => r.id));
  inbox.fetched = true; inbox.loading = true; inbox.complete = false; inbox.error = '';
  paintRequestInbox();
  let succeeded = false;
  inbox.promise = (async () => {
    const collected = new Map(), cursors = new Set();
    let cursor = null;
    try {
      do {
        const params = new URLSearchParams({status:'pending', mine:'true', limit:'100'});
        if (cursor) params.set('cursor', cursor);
        const page = await api(`/api/v1/requests?${params}`);
        for (const r of page.requests) {
          if (ownRequest(r) && r.status === 'pending') collected.set(r.id, r);
        }
        inbox.items = [...collected.values()];
        reconcileInboxSelection(page.requests);
        paintRequestInbox();
        if (page.nextCursor !== null && (typeof page.nextCursor !== 'string' || !page.nextCursor || cursors.has(page.nextCursor))) throw new Error('分页信息未能继续。');
        cursor = page.nextCursor;
        if (cursor) cursors.add(cursor);
      } while (cursor !== null);
      inbox.complete = true; inbox.version = runVersion;
      reconcileInboxSelection(inbox.items, true);
      const ids = new Set(inbox.items.map(r => r.id));
      for (const id of known) if (!ids.has(id)) requestCache.delete(id);
      d().requests = (d().requests ?? []).filter(r => !(ownRequest(r) && r.status === 'pending' && known.has(r.id) && !ids.has(r.id))).map(r => collected.get(r.id) ?? r);
      for (const r of inbox.items) if (requestCache.has(r.id)) requestCache.set(r.id, r);
      succeeded = true;
      return true;
    } catch (error) {
      inbox.complete = false; inbox.error = error.message;
      return false;
    } finally {
      inbox.loading = false; inbox.promise = null;
      paintRequests();
      if (succeeded && state.version !== runVersion && (aiVisible() || inbox.selected.size)) void loadRequestInbox();
    }
  })();
  return inbox.promise;
}

async function copyRequestBatch() {
  const inbox = requestInbox;
  const before = JSON.stringify([...inbox.selected]);
  if (!inbox.selected.size) return;
  const loaded = await loadRequestInbox();
  if (!loaded || !inbox.complete || inbox.loading) {
    inbox.notice = '未能确认最新待办，本批未复制。请取全后重试。'; paintRequestInbox(); return;
  }
  if (before !== JSON.stringify([...inbox.selected])) {
    inbox.notice = '已选请求已有变化，已移除过期项；请确认当前选择后再复制。'; paintRequestInbox(); return;
  }
  const snapshots = [...inbox.selected].map(([requestId, attempt]) => ({requestId, attempt}));
  inbox.copyText = `请直接在当前本地 Agent 会话中，逐条处理以下 ${snapshots.length} 项 Nalu 委托。当前会话就是本批的执行任务，不要另开或分派 Agent。网页仅保存了选择，尚未领取任何请求。\n\n选定的 requestId 与 attempt 快照：\n${JSON.stringify(snapshots, null, 2)}\n\n每项先调用 get_request 与 read_request_context，确认仍为本人待接收（pending）且 attempt 与快照相同，再用对应 expected_attempt 和新的 claim_id 逐条 claim_request。状态、权限或尝试已变化的项跳过并报告，不领取列表外请求。\n读取该项本人目标、原消息和所选资料；原消息带图片或文件时按上下文用 read_chat_file 读取原文件。逐条回报进展并 complete_request 回到各自原 request。每项保留独立结果，不得合成一个大文档代替多个请求完成。同一委托的补充与追问继续在此任务中处理。`;
  try { await navigator.clipboard.writeText(inbox.copyText); inbox.copyFallback = false; inbox.notice = `已复制 ${snapshots.length} 项领取指令。请手动粘贴到当前已连接的 CLI 会话。`; }
  catch { inbox.copyFallback = true; inbox.notice = '浏览器未允许复制；请在下方选中本批指令，手动复制。'; }
  paintRequestInbox();
  if (inbox.copyFallback) { const text = app.querySelector('.request-batch-text textarea'); text?.focus(); text?.select(); }
}

// The original chat file belongs to the private message; inputShareId is only an extra shared PDF.
function requestMessageSourceHtml(source, preview = false) {
  const file = source.attachment;
  const body = preview && source.body && (!file || source.body !== file.name) ? `<blockquote>${esc(source.body)}</blockquote>` : '';
  if (!file) return body;
  const image = file.mime.startsWith('image/');
  const url = `/api/whispers/${encodeURIComponent(source.id)}/file`;
  const label = image ? '原消息图片' : '原消息文件';
  const link = `<a class="request-source" data-request-chat-source="${esc(source.id)}" href="${url}" ${image ? 'target="_blank" rel="noopener noreferrer"' : `download="${esc(file.name)}"`}>${icon('files')}<span>${label}：${esc(file.name)}</span></a>`;
  const thumb = preview && image ? `<a class="request-source-thumbnail" href="${url}" target="_blank" rel="noopener noreferrer" aria-label="打开原图：${esc(file.name)}"><img src="${url}" alt="${esc(file.name)}" loading="lazy"></a>` : '';
  return body + (thumb ? `<div class="request-source-preview">${thumb}${link}</div>` : link);
}
const requestInputOption = source => source.attachment ? `不补充 PDF，已包含原消息${source.attachment.mime.startsWith('image/') ? '图片' : '文件'}` : '不补充 PDF，仅使用原消息';
const requestBackLabel = r => r.sourceSnapshot.attachment ? (r.sourceSnapshot.attachment.mime.startsWith('image/') ? '返回原图消息' : '返回原文件消息') : '返回原讨论';

// One line per request in chat and lists: who, what happened, one action. Everything else lives in the request dialog.
function requestLine(r, withGoal = false) {
  const who = r.pinnedAi || r.status !== 'pending' ? aiTitle(seatById(r.targetAiSeatId)) : 'AI';
  const mine = ownRequest(r), ai = myAiRequest(r) ? `你的 ${who} ` : `${ownerName(r.targetOwner)}的 ${who} `;
  const docTitle = r.resultDocId ? d().docs.find(doc => doc.id === r.resultDocId)?.title : null;
  const [text, action] = {
    pending: awaitingMe(r) ? [`${ownerName(r.requestedBy)}想请你的 AI 做：${r.instruction.slice(0, 30)}`, acceptButtons(r)]
      : [mine || myAiRequest(r) ? pendingNote(r, mine).split(/[。，]/)[0] : `等${ai.trim()}领取`, null],
    working: [`${ai}正在做`, null],
    needs_input: [requestAnswered(r) ? `已回答，${ai}正在接着做` : `${ai}在问${mine ? '你' : ownerName(r.requestedBy)}：${questionText(r)}`, requestAnswered(r) || !mine ? null : `<button class="btn sm pri" type="button" data-request-open="${esc(r.id)}">回答</button>`],
    cancel_requested: ['正在停下', null],
    done: [`${ai}整理好了${(t => t.startsWith('《') ? t : `《${t}》`)(docTitle ?? r.resultSummary ?? '共同笔记')}${reviewNote(r) ? `，${reviewNote(r)}` : ''}`, `<button class="btn sm" type="button" data-request-result="${esc(r.id)}">打开</button>${r.review?.verdict === 'changes' ? reviseButton(r) : ''}`],
    failed: [`没做成：${(r.errorMessage || '这次没完成').split(/[：:。]/)[0]}`, mine ? `<button class="btn sm" type="button" data-request-action="retry" data-request-id="${esc(r.id)}">重试</button>` : null],
    cancelled: [requestLabel(r), null],
  }[r.status] ?? [requestLabel(r), null];
  return `<div class="request-line" data-request-card="${esc(r.id)}" data-request-state="${esc(r.status)}"><button type="button" class="request-line-text" data-request-open="${esc(r.id)}" title="${esc(r.instruction)}">${withGoal ? `<span class="request-line-goal">${esc(r.instruction)}</span>` : ''}${esc(text)}</button>${action ?? ''}${state.requestNotice?.id === r.id ? `<span class="${state.requestNotice.error ? 'err' : 'muted'}" role="status">${esc(state.requestNotice.message)}</span>` : ''}</div>`;
}

function requestCard(r, detailed = false) {
  const mine = ownRequest(r);
  const fileName = r.inputSnapshot?.name ?? '共享 PDF';
  const original = detailed ? '' : requestMessageSourceHtml(r.sourceSnapshot);
  const extra = r.inputShareId ? `<button type="button" class="request-source" data-request-file="${esc(r.inputShareId)}">${icon('files')}${esc(fileName)}</button>` : '';
  const input = original + extra || (r.sourceSnapshot.attachment ? '' : '<p class="request-note">无附件</p>');
  const controls = [];
  if (awaitingMe(r)) controls.push(acceptButtons(r));
  else if (awaitingThem(r)) controls.push(`<button class="btn sm" type="button" data-request-action="withdraw" data-request-id="${esc(r.id)}">撤回</button>`);
  else if (r.status === 'pending') {
    if (mine) controls.push(`<button class="btn sm" type="button" data-request-copy="${esc(r.id)}">复制领取指令</button><button class="btn sm" type="button" data-request-connect>连接我的 AI</button><button class="btn sm" type="button" data-request-action="withdraw" data-request-id="${esc(r.id)}">撤回</button>`);
  }
  if (r.status === 'failed' && mine) controls.push(`<button class="btn sm" type="button" data-request-action="retry" data-request-id="${esc(r.id)}">重试此请求</button>`);
  if (r.status === 'needs_input' && mine && !requestAnswered(r) && !detailed) controls.push(`<button class="btn sm" type="button" data-request-open="${esc(r.id)}">补充回答</button>`);
  if (['working', 'needs_input'].includes(r.status) && mine) controls.push(`<button class="btn sm" type="button" data-request-action="cancel" data-request-id="${esc(r.id)}">请求取消</button>`);
  if (['working', 'needs_input', 'cancel_requested'].includes(r.status) && mine) controls.push(`<button class="btn sm" type="button" data-request-action="abandon" data-request-id="${esc(r.id)}">人工结束此尝试</button>`);
  if (r.status === 'done') controls.push(`<button class="btn sm pri" type="button" data-request-result="${esc(r.id)}">打开共同笔记 第 ${Number(r.resultVersion)} 版</button>`);
  if (reviseButton(r)) controls.push(reviseButton(r));
  if (!detailed) controls.push(`<button class="btn sm" type="button" data-request-open="${esc(r.id)}">查看请求</button>`);
  const stage = { read: '读取资料', process: '处理', publish: '保存结果', client: '客户端' }[r.errorStage] ?? '';
  return `<article class="request-card" data-request-card="${esc(r.id)}" data-request-state="${esc(r.status)}"><header><strong><i class="request-ripple" aria-hidden="true"></i>${esc(requestLabel(r))}</strong><span>${esc(`${myAiRequest(r) ? '你的' : `${ownerName(r.targetOwner)}的`} ${r.pinnedAi || r.status !== 'pending' ? aiTitle(seatById(r.targetAiSeatId)) : 'AI'}`)}<span class="request-attempt">第 ${Number(r.attempt)} 次</span></span></header><p class="request-goal">${esc(r.instruction)}</p>${input}${r.progress && r.status !== 'failed' ? `<p class="request-note">${esc(r.progress)}</p>` : ''}${r.status === 'pending' ? `<p class="request-note">${esc(pendingNote(r, mine))}</p>` : ''}${r.status === 'needs_input' ? `<p class="request-note"><strong>AI 提问</strong> ${esc(questionText(r))}</p>${requestAnswered(r) ? '<p class="request-note">已回答，待 AI 继续。</p>' : ''}` : ''}${r.status === 'cancel_requested' ? '<p class="request-note">已请求取消，尚未收到执行方停止确认。</p>' : ''}${r.status === 'failed' ? `<p class="err">${stage ? `${esc(stage)}：` : ''}${esc(r.errorMessage || '此次尝试未完成')}</p>` : ''}${r.status === 'done' && r.resultSummary ? `<p class="request-note">${esc(r.resultSummary)}</p>` : ''}${reviewNote(r) ? `<section class="request-review" data-verdict="${esc(r.review.verdict ?? 'waiting')}"><strong>${esc(reviewNote(r))}</strong>${r.review.text ? `<p>${esc(r.review.text).replace(/\n/g, '<br>')}</p>` : ''}</section>` : ''}${r.status === 'done' ? webSourceLinks(r.resultSources) : ''}${['working', 'needs_input', 'cancel_requested'].includes(r.status) ? `<p class="request-note">上次回报 ${esc(time(r.updatedAt))}。人工结束会拒收本次结果，外部进程可能仍在运行。</p>` : ''}<div class="acts">${controls.join('')}</div>${state.requestNotice?.id === r.id ? `<p class="${state.requestNotice.error ? 'err' : 'request-note'}" role="status">${esc(state.requestNotice.message)}</p>` : ''}${detailed ? `<details class="request-history"><summary>执行记录</summary><ol>${(r.history ?? []).map(h => `<li><time>${esc(h.at ? time(h.at) : '')}</time> ${esc(({ created: '已提交', accepted: '对方接了', declined: '对方没接', claimed: '已领取', progress: '进展', failed: '失败', completed: '已返回', retried: '重试', withdrawn: '撤回', abandoned: '人工结束', question: 'AI 提问', input_reply: '本人补充', resume: '继续处理', cancel_request: '请求取消', cancel_ack: '执行方确认停止', reviewed: '审阅', revise: '按意见再改' })[h.kind] ?? h.kind)}${h.message || h.question || h.answer ? `：${esc(h.message ?? h.question ?? h.answer)}` : ''}</li>`).join('')}</ol></details>` : ''}</article>`;
}

function myRequestsHtml() {
  // With watch installed nobody copies requests by hand any more; keep those tools folded away.
  return `<section data-request-recent>${recentRequestsHtml()}</section><details class="manual-requests"${state.manualOpen ? ' open' : ''}><summary>没装自动接活时：手动复制给 AI</summary><section data-request-inbox aria-label="本人待接收请求">${requestInboxHtml()}</section><section data-saved-batches aria-label="已保存批次">${savedBatchesHtml()}</section></details>`;
}

// What a request is about, in a few words: the note it produced, or the start of what was asked.
const requestTopic = r => {
  const doc = r.status === 'done' && r.resultDocId ? d().docs.find(x => x.id === r.resultDocId)?.title : null;
  if (doc) return doc;
  const first = r.instruction.split(/[。！？\n]/)[0];
  return first.length > 36 ? `${first.slice(0, 34)}…` : first;
};
const requestState = r => ({
  pending: awaitingMe(r) ? `${ownerName(r.requestedBy)}想请你的 AI 做` : pendingNote(r, true).split(/[。，]/)[0], working: '正在做', cancel_requested: '正在停下',
  needs_input: requestAnswered(r) ? '已回答，正在接着做' : `在问你：${questionText(r)}`,
  done: '做好了', failed: (r.errorMessage || '这次没完成').split(/[：:。]/)[0], cancelled: requestLabel(r),
})[r.status] ?? requestLabel(r);
const rowAction = r => awaitingMe(r) ? acceptButtons(r) : r.status === 'failed' && ownRequest(r) ? `<button class="btn sm" type="button" data-request-action="retry" data-request-id="${esc(r.id)}">重试</button>`
  : r.status === 'needs_input' && !requestAnswered(r) && ownRequest(r) ? `<button class="btn sm pri" type="button" data-request-open="${esc(r.id)}">回答</button>` : '';
const requestRow = (r, sub) => `<li class="req-row" data-request-state="${esc(r.status)}"><button type="button" class="req-main" ${r.status === 'done' ? 'data-request-result' : 'data-request-open'}="${esc(r.id)}"><span class="req-topic">${esc(requestTopic(r))}</span><span class="req-sub">${esc(sub)}</span></button>${rowAction(r)}</li>`;
function recentRequestsHtml() {
  const recent = requests().filter(r => ownRequest(r) || r.targetOwner === d().me.owner);
  if (!recent.length) return '<p class="muted">在聊天里点一条消息，选“交给 AI”。</p>';
  const needsYou = r => awaitingMe(r) || (ownRequest(r) && (r.status === 'failed' || (r.status === 'needs_input' && !requestAnswered(r))));
  const moving = r => (['pending', 'working', 'cancel_requested'].includes(r.status) && !awaitingMe(r)) || (r.status === 'needs_input' && requestAnswered(r));
  // Three columns by what the person has to do: act now, wait, or read. Stopped ones sit under the finished ones.
  const columns = [['要你处理', recent.filter(needsYou)], ['进行中', recent.filter(moving)], ['做好了', [...recent.filter(r => r.status === 'done'), ...recent.filter(r => r.status === 'cancelled')]]];
  return `<div class="req-columns">${columns.map(([title, list]) => `<section class="req-col"><h3 class="req-h">${title}<span>${list.length || ''}</span></h3>${list.length ? `<ul class="req-list">${list.map(r => requestRow(r, r.status === 'done' ? time(r.finishedAt ?? r.updatedAt) : requestState(r))).join('')}</ul>` : '<p class="req-empty">没有</p>'}</section>`).join('')}</div>`;
}

function conversationRequestsHtml() {
  const list = requests().filter(r => requestPeer(r) === state.peer);
  if (!list.length) return '';
  return `<details class="conversation-requests"><summary>交给 AI 的事（${list.length}）</summary><div>${list.length ? list.map(r => `<button class="request-list-row" type="button" data-request-open="${esc(r.id)}"><span>${esc(r.instruction)}</span><small>${esc(requestLabel(r))}</small></button>`).join('') : '<p class="muted">尚无请求。</p>'}</div></details>`;
}

function attachRequestForm() {
  const panel = app.querySelector('.chat-panel');
  const form = requestForms.get(state.requestSource);
  if (!panel || !form) return;
  const source = form.requestSource;
  const peer = source.from === d().me.owner ? source.to : source.from;
  form.hidden = peer !== state.peer;
  const pdfs = d().items.filter(it => it.attachment?.mime === 'application/pdf');
  const signature = pdfs.map(it => it.id).join(',');
  if (form.dataset.pdfs !== signature) {
    const select = form.elements.inputShareId, selected = select.value;
    select.innerHTML = `<option value="">${requestInputOption(source)}</option>` + pdfs.map(it => `<option value="${esc(it.id)}">${esc(it.attachment.name)}</option>`).join('');
    if (pdfs.some(it => it.id === selected)) select.value = selected;
    select.disabled = false;
    form.querySelector('[type=submit]').disabled = !!form.dataset.sending;
    form.dataset.pdfs = signature;
  }
  const composer = panel.querySelector('.chat-compose');
  // Re-inserting an already mounted form makes the browser drop its focused field.
  if (form.parentElement !== panel || form.nextElementSibling !== composer) panel.insertBefore(form, composer);
}

// Whose AI does it: yours, or the other person's in this conversation (only if they've connected one; they accept first).
function requestTargetHtml(source) {
  const peer = source.from === d().me.owner ? source.to : source.from, ready = aisOf(peer).length > 0;
  return `<fieldset class="request-target"><legend>交给谁的 AI</legend><label><input type="radio" name="target" value="mine" checked> 我的 AI</label><label${ready ? '' : ' class="muted"'}><input type="radio" name="target" value="peer"${ready ? '' : ' disabled'}> ${esc(ownerName(peer))}的 AI<small>${ready ? '对方点“接”才开始' : '对方还没连 AI'}</small></label></fieldset>${requestAiPicker('mine', d().me.owner, false)}${requestAiPicker('peer', peer, true)}${requestReviewPicker()}`;
}
function requestReviewPicker() {
  const ais = aisOf(d().me.owner);
  if (ais.length < 2) return '';
  return `<label class="request-ai">请谁审（可选）<span class="request-select"><select name="reviewAiSeatId" aria-label="请哪个 AI 审阅结果"><option value="">不用审</option>${ais.map(s => `<option value="${esc(s.id)}">${esc(aiTitle(s))}</option>`).join('')}</select></span></label>`;
}
// Someone with more than one AI can name the one that should do it; only that AI then sees and claims it.
function requestAiPicker(target, owner, off) {
  const ais = aisOf(owner);
  if (ais.length < 2) return '';
  return `<label class="request-ai" data-request-ai="${target}"${off ? ' hidden' : ''}>交给哪一个<span class="request-select"><select name="aiSeatId"${off ? ' disabled' : ''} aria-label="交给哪一个 AI"><option value="">谁先领谁做</option>${ais.map(s => `<option value="${esc(s.id)}">${esc(aiTitle(s))}${s.lastSeen ? `（最近 ${esc(time(s.lastSeen))}）` : '（还没连上）'}</option>`).join('')}</select></span></label>`;
}

function startRequest(sourceId) {
  const source = d().whispers.find(w => w.id === sourceId);
  if (!source) return;
  state.requestSource = sourceId;
  let form = requestForms.get(sourceId);
  if (!form) {
    const pdfs = d().items.filter(it => it.attachment?.mime === 'application/pdf');
    form = document.createElement('form');
    form.className = 'request-compose'; form.dataset.form = 'requestcreate'; form.dataset.source = sourceId;
    form.requestSource = source;
    form.innerHTML = `<header><h3>交给 AI</h3><button class="btn icon-button" type="button" data-request-compose-close aria-label="收起委托">${icon('x')}</button></header><div class="request-original-message">${requestMessageSourceHtml(source, true)}</div><label>补充共享 PDF（可选）<span class="request-select"><select name="inputShareId" aria-label="补充共享 PDF"><option value="">${requestInputOption(source)}</option>${pdfs.map(it => `<option value="${esc(it.id)}">${esc(it.attachment.name)}</option>`).join('')}</select></span></label>${requestTargetHtml(source)}<label>希望 AI 做什么<textarea name="instruction" aria-label="希望 AI 做什么" maxlength="4000" rows="2" required></textarea></label><p class="request-scope">结果：新共同文档<br>结果对 <span data-request-audience>${d().people.map(owner => esc(ownerName(owner))).join('、')}</span> 及各自 AI 可见；原会话与请求详情仍按权限开放。</p><p class="err" role="alert" hidden></p><div class="acts"><button class="btn pri" type="submit">提交请求</button><button class="btn" type="button" data-request-compose-close>收起</button></div>`;
    requestForms.set(sourceId, form);
  }
  for (const node of requestForms.values()) if (node !== form) node.remove();
  attachRequestForm();
  form.elements.instruction.focus({preventScroll:true});
}

function acceptRequest(r) {
  requestCache.set(r.id, r);
  const index = (d().requests ?? []).findIndex(x => x.id === r.id);
  if (index >= 0) d().requests[index] = r; else (d().requests ??= []).unshift(r);
  syncRequestInbox([r]);
  paintRequests();
}

function paintRequests() {
  const list = app.querySelector('[data-ai-requests]');
  if (list) {
    const recent = list.querySelector('[data-request-recent]');
    if (recent) recent.innerHTML = recentRequestsHtml(); else list.innerHTML = myRequestsHtml();
    paintRequestInbox();
  }
  const conversation = app.querySelector('[data-conversation-requests]');
  if (conversation) {
    const wasOpen = conversation.querySelector('details')?.open;
    conversation.innerHTML = conversationRequestsHtml();
    if (wasOpen) conversation.querySelector('details').open = true;
  }
  updateChat();
  if (requestDialog?.open && state.requestId) paintRequestDetail();
}

function ensureRequestDialog() {
  if (requestDialog) return;
  requestDialog = document.createElement('dialog'); requestDialog.className = 'request-dialog'; requestDialog.setAttribute('aria-label', 'AI 请求详情');
  requestDialog.innerHTML = `<header class="request-dialog-head"><h2>AI 请求</h2><button class="btn icon-button" type="button" data-request-close aria-label="关闭请求">${icon('x')}</button></header><div data-request-detail></div><form class="request-answer" data-form="requestinput" hidden><label>补充回答<textarea name="answer" maxlength="4000" rows="3" required></textarea></label><p class="err" role="alert" hidden></p><button class="btn pri" type="submit">提交补充</button></form><p class="err" data-request-dialog-error role="alert" hidden></p>`;
  requestDialog.addEventListener('submit', async e => {
    e.preventDefault(); const form = e.target; if (form.dataset.sending) return;
    const r = requestById(state.requestId), answer = form.elements.answer.value;
    const signature = `${r.id}:${r.attempt}:${answer}`;
    if (form.dataset.signature !== signature) { form.dataset.signature = signature; form.dataset.operation = crypto.randomUUID(); }
    form.dataset.sending = 'true'; const button = form.querySelector('[type=submit]'); button.disabled = true;
    const err = form.querySelector('.err'); err.hidden = true;
    try { const result = await post(`/api/v1/requests/${encodeURIComponent(r.id)}/input`, {expectedAttempt:r.attempt, operationId:form.dataset.operation, answer}); form.reset(); acceptRequest(result.request); await load(); }
    catch (error) { err.textContent = error.message; err.hidden = false; }
    finally { delete form.dataset.sending; button.disabled = false; }
  });
  document.body.append(requestDialog);
}

function paintRequestDetail() {
  const r = requestById(state.requestId); if (!r || !requestDialog) return;
  requestDialog.querySelector('[data-request-detail]').innerHTML = `<div class="request-discussion${r.sourceSnapshot.attachment ? ' has-source-file' : ''}"><strong>原消息</strong><div class="request-original-message">${requestMessageSourceHtml(r.sourceSnapshot, true)}</div></div>${requestCard(r, true)}<button class="btn sm" type="button" data-request-discussion="${esc(r.id)}">${requestBackLabel(r)}</button>`;
  requestDialog.querySelector('.request-answer').hidden = !(r.status === 'needs_input' && ownRequest(r) && !requestAnswered(r));
}

async function openRequest(id) {
  ensureRequestDialog();
  try {
    const {request} = await api(`/api/v1/requests/${encodeURIComponent(id)}`);
    if (state.requestId !== id) { requestDialog.querySelector('.request-answer').reset(); requestDialog.querySelector('.request-answer').querySelector('.err').hidden = true; }
    state.requestId = id; acceptRequest(request); paintRequestDetail();
    requestDialog.querySelector('[data-request-dialog-error]').hidden = true;
    if (!requestDialog.open) requestDialog.showModal();
  } catch (error) { state.requestNotice = {id, error:true, message:error.message}; paintRequests(); }
}

async function requestAction(id, action, button) {
  const r = requestById(id); if (!r) return;
  button.disabled = true;
  const reason = action === 'decline' ? button.closest('.decline-reason')?.querySelector('[data-decline-reason]')?.value.trim() : '';
  try { const result = await post(`/api/v1/requests/${encodeURIComponent(id)}/${action}`, {expectedAttempt:r.attempt, ...(reason ? {reason} : {})}); state.requestNotice = null; if (action === 'decline') decliningRequest = null; acceptRequest(result.request); await load(); }
  catch (error) { state.requestNotice = {id, error:true, message:error.message}; paintRequests(); }
  finally { button.disabled = false; }
}

async function openRequestResult(id) {
  const r = requestById(id); if (!r?.resultDocId) return;
  try {
    const {doc} = await api(`/api/docs/${encodeURIComponent(r.resultDocId)}?v=${Number(r.resultVersion)}`);
    if (!requestResultDialog) { requestResultDialog = document.createElement('dialog'); requestResultDialog.className = 'request-dialog request-result-dialog'; requestResultDialog.setAttribute('aria-label','AI 返回的共同笔记'); document.body.append(requestResultDialog); }
    requestDialog?.close();
    requestResultDialog.innerHTML = `<header class="request-dialog-head"><h2>${esc(doc.title)}</h2><button class="btn icon-button" type="button" data-request-result-close aria-label="关闭结果">${icon('x')}</button></header><p class="row-m doc-by">${byline(doc.seatId)}</p><div class="body doc-body markdown">${markdownText(docBody(doc))}</div>${r.sourceSnapshot.attachment ? `<div class="request-result-source">${requestMessageSourceHtml(r.sourceSnapshot)}</div>` : ''}${docOriginHtml(doc.origin ?? {inputShareId:r.inputShareId,inputName:r.inputSnapshot?.name ?? null,sources:r.resultSources,requestId:r.id})}<button class="btn sm" type="button" data-request-return="${esc(id)}">回到聊天</button>`;
    requestResultDialog.showModal();
  } catch (error) { state.requestNotice = {id,error:true,message:error.message}; paintRequests(); }
}

async function openRequestFile(id, page = 1) {
  if (!requestFileDialog) { requestFileDialog = document.createElement('dialog'); requestFileDialog.className = 'request-dialog'; requestFileDialog.setAttribute('aria-label','请求来源 PDF'); document.body.append(requestFileDialog); }
  requestDialog?.close(); requestResultDialog?.close();
  const name = d().items.find(it => it.id === id)?.attachment?.name ?? requests().find(r => r.inputShareId === id)?.inputSnapshot?.name ?? '共享 PDF';
  requestFileDialog.innerHTML = `<header class="request-dialog-head"><h2>${esc(name)}</h2><button class="btn icon-button" type="button" data-request-file-close aria-label="关闭来源">${icon('x')}</button></header><div data-request-pdf role="status">正在打开 PDF…</div>`;
  if (!requestFileDialog.open) requestFileDialog.showModal();
  try {
    const content = await api(`/api/files/${encodeURIComponent(id)}/preview?page=${page}`);
    requestFileDialog.querySelector('[data-request-pdf]').innerHTML = `<div class="pdf-pages"><button class="btn sm" type="button" data-request-file="${esc(id)}" data-request-page="${content.page - 1}" ${content.page === 1 ? 'disabled' : ''}>上一页</button><span>第 ${content.page} / ${content.pages} 页</span><button class="btn sm" type="button" data-request-file="${esc(id)}" data-request-page="${content.page + 1}" ${content.page >= Math.min(content.pages,1000) ? 'disabled' : ''}>下一页</button></div><img class="pdf-page" src="${esc(content.image)}" alt="${esc(name)} 第 ${content.page} 页">${content.text ? `<details><summary>查看本页文字</summary><div class="body">${esc(content.text)}</div></details>` : ''}`;
  } catch (error) { requestFileDialog.querySelector('[data-request-pdf]').innerHTML = `<p class="err">${esc(error.message)}</p><button class="btn" type="button" data-request-file="${esc(id)}" data-request-page="${page}">重试读取</button>`; }
}

function webSourceLinks(sources = []) {
  return (sources ?? []).map(source => {
    if (!source.url) return '';
    let url;
    try { url = new URL(source.url); } catch { return ''; }
    if (!['http:', 'https:'].includes(url.protocol)) return '';
    return `<a class="request-source" href="${esc(url.href)}" target="_blank" rel="noopener noreferrer">${esc(source.title || url.hostname)}</a>`;
  }).join('');
}

// AIs often repeat the title as the first heading of the body; show it once.
const docBody = doc => String(doc.body ?? '').replace(new RegExp(`^\\s*#{1,3}\\s*${doc.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\n`), '');

function docOriginHtml(origin) {
  if (!origin) return '';
  const pdfSources = (origin.sources ?? []).filter(source => source.shareId);
  const fileId = origin.inputShareId ?? pdfSources[0]?.shareId;
  const pages = pdfSources.flatMap(source => source.pages ?? []);
  const file = fileId ? `<button class="request-source" type="button" data-request-file="${esc(fileId)}">${esc(origin.inputName ?? pdfSources[0]?.name ?? '共享 PDF')}${pages.length ? ` 第 ${pages.map(Number).join('、')} 页` : ''}</button>` : '';
  const links = webSourceLinks(origin.sources);
  return file || links ? `<div class="doc-origin"><strong>来源</strong>${file}${links}</div>` : '';
}

function returnToDiscussion(id) {
  const r = requestById(id); if (!r) return;
  requestDialog?.close(); requestResultDialog?.close();
  openPeer(requestPeer(r));
  const source = [...app.querySelectorAll('[data-whisper-id]')].find(el => el.dataset.whisperId === r.sourceWhisperId);
  if (source) { source.scrollIntoView({block:'center'}); source.querySelector('[data-request-start]')?.focus({preventScroll:true}); }
  else void openRequest(id);
}

// ---------- 悄悄话 ----------

// ---------- 项目和频道 ----------

const channelSeen = id => localStorage.getItem(`nalu-ch-${id}`) ?? '';
const projectOf = id => (d().projects ?? []).find(p => p.id === id);
const channelById = id => (d().projects ?? []).flatMap(p => p.channels).find(c => c.id === id);

function projectsListHtml() {
  const projects = d().projects ?? [];
  const active = projects.filter(p => !p.archivedAt), archived = projects.filter(p => p.archivedAt);
  const channelRow = c => `<li><button type="button" class="row im-channel${state.channel === c.id ? ' on' : ''}" data-channel="${esc(c.id)}"><span class="row-t${c.lastAt && c.lastAt > channelSeen(c.id) && state.channel !== c.id ? ' unread' : ''}">${esc(c.name)}</span></button></li>`;
  const project = p => `<section class="im-project" data-project="${esc(p.id)}"><header><h3>${esc(p.name)}</h3><button class="btn icon-button sm" type="button" data-new-channel="${esc(p.id)}" aria-label="在「${esc(p.name)}」里开频道" title="开频道">${icon('plus')}</button></header><ol class="feed">${p.channels.filter(c => !c.archivedAt).map(channelRow).join('')}</ol>${state.newChannelFor === p.id ? `<form class="im-inline-form" data-form="new-channel" data-project="${esc(p.id)}"><input name="name" maxlength="30" required placeholder="频道名，比如 前端" aria-label="频道名" autocomplete="off"><button type="submit" hidden>开频道</button><p class="err" role="alert" hidden></p></form>` : ''}</section>`;
  return `<header class="im-list-h"><h3>项目</h3><button class="btn icon-button sm" type="button" data-new-project aria-label="新项目" title="新项目">${icon('plus')}</button></header>${state.newProject ? `<form class="im-inline-form" data-form="new-project"><input name="name" maxlength="40" required placeholder="项目名，比如 官网改版" aria-label="项目名" autocomplete="off"><button type="submit" hidden>新建</button><p class="err" role="alert" hidden></p></form>` : ''}${active.length ? active.map(project).join('') : state.newProject ? '' : '<p class="empty">点 + 建一个共同项目</p>'}${archived.length ? `<details class="im-archived"><summary>已归档（${archived.length}）</summary>${archived.map(p => `<p><span>${esc(p.name)}</span><button class="btn sm" type="button" data-unarchive-project="${esc(p.id)}">恢复</button></p>`).join('')}</details>` : ''}<header class="im-list-h"><h3>私聊</h3></header>`;
}

function channelThreadHtml(id) {
  const list = state.channelMsgs[id];
  if (!list) return '<p class="chat-empty">正在打开…</p>';
  if (!list.length) return '<p class="chat-empty">这里还没有消息</p>';
  const joined = (a, b) => a && b && a.seatId === b.seatId && Math.abs(Date.parse(b.createdAt) - Date.parse(a.createdAt)) < 5 * 60_000;
  return `<ol class="thread">${list.map((m, i) => {
    const seat = seatById(m.seatId), mine = m.seatId === d().me.id, first = !joined(list[i - 1], m);
    const head = !first ? '' : mine ? `<span class="row-m"><span>${time(m.createdAt)}</span></span>` : `${avatarHtml(seat?.owner ?? '?', seat?.kind === 'ai')}<span class="row-m">${byline(m.seatId)}<span>${time(m.createdAt)}</span></span>`;
    return `<li class="${[mine && 'mine', first ? 'first' : 'cont', !joined(m, list[i + 1]) && 'last'].filter(Boolean).join(' ')}">${head}<p>${esc(m.body)}</p></li>`;
  }).join('')}</ol>`;
}

function channelPane() {
  const c = channelById(state.channel), p = c && projectOf(c.projectId);
  if (!c || !p) return '<aside class="chat-panel" data-peer-name="#none"><p class="chat-empty">这个频道不在了。</p></aside>';
  const key = `#${c.id}`;
  return `<aside class="chat-panel channel-panel" data-peer-name="${esc(key)}" aria-label="频道：${esc(c.name)}">
    <header class="chat-head"><button class="btn icon-button" type="button" data-chat-back aria-label="返回会话">${icon('chevron-left')}</button><div class="chat-person"><h2>${esc(c.name)}</h2><p class="row-m"><span>${esc(p.name)}</span></p></div><button class="btn sm" type="button" data-project-docs="${esc(p.id)}">项目资料</button><button class="btn sm" type="button" data-archive-channel="${esc(c.id)}">归档频道</button>${p.channels.filter(x => !x.archivedAt).length === 1 ? `<button class="btn sm" type="button" data-archive-project="${esc(p.id)}">归档项目</button>` : ''}</header>
    <p class="chat-connection" role="status" ${state.connection ? '' : 'hidden'}>${esc(state.connection)}</p>
    <div data-thread role="log" aria-label="频道消息" aria-live="polite" aria-relevant="additions">${channelThreadHtml(c.id)}</div>
    <button class="btn sm chat-new" type="button" data-new-messages hidden>查看新消息</button>
    <form class="chat-compose" data-form="channel" data-channel="${esc(c.id)}">
      <span></span>
      <textarea name="body" maxlength="4000" rows="1" required aria-label="消息" placeholder="说点什么…">${esc(state.drafts[key] ?? '')}</textarea>
      <p class="err" role="alert" hidden></p>
      <div class="chat-send"><button class="btn pri send-button" type="submit" aria-label="发送" title="发送（Enter）" ${state.drafts[key]?.trim() ? '' : 'disabled'}>${icon('arrow-up')}</button></div>
    </form>
  </aside>`;
}

async function loadChannel(id) {
  const { messages } = await api(`/api/channels/${encodeURIComponent(id)}/messages`);
  state.channelMsgs[id] = messages;
  if (messages.length) localStorage.setItem(`nalu-ch-${id}`, messages.at(-1).createdAt);
}

async function openChannel(id) {
  Object.assign(state, { channel: id, newChannelFor: null });
  app.querySelector('.im-peer-list').innerHTML = whisperList();
  focusChat(); updateChat(true);
  try { await loadChannel(id); } catch (error) { state.connection = error.message; }
  if (state.channel === id) { updateChat(true); app.querySelector('.im-peer-list').innerHTML = whisperList(); }
}

function whisperList() {
  const peers = others();
  if (!peers.length) return `${projectsListHtml()}<p class="empty">房间里还没有别人</p>`;
  return `${projectsListHtml()}<ol class="feed">${peers.map((p) => {
    const thread = d().whispers.filter((w) => w.from === p || w.to === p);
    const last = thread.at(-1);
    const fresh = thread.some((w) => state.fresh.has(w.id));
    const drafted = (d().replyDrafts ?? []).some(x => x.to === p);
    return `<li ${state.messageFilter === 'unread' && !fresh ? 'hidden' : ''}><button type="button" class="row im-peer${state.peer === p && !state.channel ? ' on' : ''}" data-peer="${esc(p)}">
      ${avatarHtml(p)}<span class="im-peer-copy"><span class="row-t"><span class="im-peer-name">${esc(ownerName(p))}</span>${fresh ? '<i class="dot" aria-label="新"></i>' : ''}${last ? `<time>${time(last.createdAt)}</time>` : ''}</span>
      <span class="row-m">${drafted ? '<b class="im-draft-flag">AI 起草了回复，等你确认</b>' : last ? esc(last.body.slice(0, 56)) : '从一句话开始'}</span></span>
    </button></li>`;
  }).join('')}</ol>${state.messageFilter === 'unread' && !peers.some(p => d().whispers.some(w => (w.from === p || w.to === p) && state.fresh.has(w.id))) ? '<p class="empty">没有未读消息</p>' : ''}`;
}

function chatAttachmentHtml(w) {
  const file = w.attachment;
  const url = `/api/whispers/${encodeURIComponent(w.id)}/file`;
  const image = ['image/png','image/jpeg','image/webp','image/gif'].includes(file.mime);
  return `<div class="chat-attachment">${image ? `<a class="chat-image" href="${url}" target="_blank" rel="noopener noreferrer" aria-label="打开原图：${esc(file.name)}"><img src="${url}" alt="${esc(file.name)}" loading="lazy"></a>` : ''}<a class="chat-file" href="${url}" download="${esc(file.name)}"><span>${esc(file.name)}</span><small>${esc(fileSize(file.size))} 下载${image ? '原图' : '文件'}</small></a></div>`;
}

// Typed messages show at once; the network to the server can take many seconds.
const sendingWhispers = [];
function threadHtml(peer) {
  const thread = [...d().whispers.filter((w) => w.from === peer || w.to === peer), ...sendingWhispers.filter(w => w.to === peer)];
  if (!thread.length) return '<p class="chat-empty">从一句话开始。</p>';
  // Messages from the same seat within five minutes form one group: avatar, name and time once, at the top.
  const joined = (a, b) => a && b && a.seatId === b.seatId && Math.abs(Date.parse(b.createdAt) - Date.parse(a.createdAt)) < 5 * 60_000;
  return `<ol class="thread">${thread.map((w, i) => {
    const mine = w.from === d().me.owner, first = !joined(thread[i - 1], w), byAi = seatById(w.seatId)?.kind === 'ai';
    const head = !first ? '' : mine ? `<span class="row-m">${byAi ? '<b class="by-ai">你的 AI 发的</b>' : ''}<span>${time(w.createdAt)}</span></span>` : `${avatarHtml(w.from, seatById(w.seatId)?.kind === 'ai')}<span class="row-m">${byline(w.seatId)}<span>${time(w.createdAt)}</span></span>`;
    if (w.sending) return `<li class="${['mine', 'sending', first ? 'first' : 'cont', !joined(w, thread[i + 1]) && 'last'].filter(Boolean).join(' ')}">${head}<p>${esc(w.body)}</p><small class="send-state" role="status">发送中…</small></li>`;
    return `<li class="${[mine && 'mine', mine && byAi && 'by-ai', first ? 'first' : 'cont', !joined(w, thread[i + 1]) && 'last'].filter(Boolean).join(' ')}" data-whisper-id="${esc(w.id)}">${head}${w.attachment ? chatAttachmentHtml(w) : `<p>${esc(w.body)}</p>`}<div class="message-request-action"><button class="btn sm" type="button" data-request-start="${esc(w.id)}">交给 AI</button></div><div class="message-requests">${requests().filter(r => r.sourceWhisperId === w.id).map(r => requestLine(r)).join('')}</div></li>`;
  }).join('')}</ol>`;
}

// ---------- 朋友用我电脑上的 AI ----------
// One live session per pair. The host sees everything and can end it; only the guest talks to the AI.
const remoteWith = peer => (d().remoteSessions ?? []).filter(s => (s.host === peer || s.guest === peer) && ['asked', 'open'].includes(s.status));
const hasAi = owner => aisOf(owner).length > 0;
const remoteDrafts = {};
const remoteTurnsHtml = s => `${s.turns.map(x => x.kind === 'guest'
  ? `<li class="remote-guest"><small>${esc(s.guest === d().me.owner ? '你' : ownerName(s.guest))}</small><p>${esc(x.body)}</p></li>`
  : `<li class="remote-${x.kind}"><small>${esc(ownerName(s.host))}电脑上的 AI${x.kind === 'error' ? '（没做完）' : ''}</small><div class="body markdown">${markdownText(x.body)}</div></li>`).join('')}${s.busy && s.status === 'open' ? '<li class="remote-busy" role="status">对方电脑上的 AI 正在做…</li>' : ''}`;
// Files the AI wants to create or change: the host decides, the friend sees what it's waiting on.
function remoteApprovalsHtml(s, guest) {
  if (!s.approvals?.length) return '';
  const button = (a, act, label, cls = '') => `<button class="btn sm${cls}" type="button" data-remote-approval="${act}" data-remote-id="${esc(s.id)}" data-approval-id="${esc(a.id)}">${label}</button>`;
  return `<ul class="remote-approvals">${s.approvals.map(a => guest
    ? `<li role="status"><p>等${esc(ownerName(s.host))}同意改 <code>${esc(a.path)}</code>…</p></li>`
    : `<li><p>AI 想${a.tool === 'Edit' ? '修改' : '新建或覆盖'} <code>${esc(a.path)}</code></p><div class="acts">${button(a, 'allow', '允许', ' pri')}${button(a, 'deny', '不允许')}${button(a, 'always', `允许，以后${esc(ownerName(s.guest))}改文件不用问`)}</div></li>`).join('')}</ul>`;
}
const remoteUsage = s => `过去 24 小时用了 ${s.usedToday} / ${s.dailyTurns} 轮`;
const remoteRulesHtml = s => `<details class="remote-rules"><summary>你给${esc(ownerName(s.guest))}的规则：${s.askWrites ? '改文件前问你' : '改文件不用问'}，每 24 小时最多 ${s.dailyTurns} 轮</summary><form data-form="remote-settings" data-remote-id="${esc(s.id)}"><label><input type="checkbox" name="askWrites"${s.askWrites ? ' checked' : ''}> AI 新建或修改文件前先问我</label><label>每 24 小时最多 <input type="number" name="dailyTurns" min="1" max="100" step="1" value="${s.dailyTurns}" required> 轮（AI 每回一次算一轮）</label><p class="err" role="alert" hidden></p><div class="acts"><button class="btn sm" type="submit">保存</button></div></form></details>`;
function remoteSessionHtml(s) {
  const guest = s.guest === d().me.owner, other = ownerName(guest ? s.host : s.guest);
  const title = guest ? `你在用${esc(other)}电脑上的 AI` : `${esc(other)}在用你电脑上的 AI`;
  const scope = guest ? `它只在${esc(other)}电脑上一个专门给你的文件夹里读文件、上网查资料，新建或改文件可能要等${esc(other)}同意；不能跑命令，碰不到别的文件。` : `它只能读你电脑 nalu/朋友/${esc(s.guest)}-… 文件夹里的文件、上网查资料；新建或改那里的文件${s.askWrites ? '前会先问你' : '不再问你'}。不能跑命令，碰不到别的文件，也不能以你的身份在房间里说话。要开着自动接活（watch）才会做。`;
  const usage = `<p class="remote-note" data-remote-usage="${esc(s.id)}">${remoteUsage(s)}</p>`;
  let body;
  if (s.status === 'asked') body = guest
    ? `<p class="remote-note">等${esc(other)}同意。${scope}</p><div class="acts"><button class="btn sm" type="button" data-remote-action="close" data-remote-id="${esc(s.id)}">撤回</button></div>`
    : `<blockquote>${esc(s.turns[0]?.body ?? '')}</blockquote><p class="remote-note">${scope}</p>${remoteRulesHtml(s)}<div class="acts"><button class="btn sm pri" type="button" data-remote-action="accept" data-remote-id="${esc(s.id)}">同意</button><button class="btn sm" type="button" data-remote-action="decline" data-remote-id="${esc(s.id)}">不同意</button></div>`;
  else body = `<ol class="remote-turns" data-remote-turns="${esc(s.id)}">${remoteTurnsHtml(s)}</ol>${remoteApprovalsHtml(s, guest)}${guest ? `${usage}<form class="remote-say" data-form="remote-say" data-remote-id="${esc(s.id)}"><textarea name="body" rows="2" maxlength="4000" required aria-label="接着跟对方电脑上的 AI 说" placeholder="接着说…">${esc(remoteDrafts[s.id] ?? '')}</textarea><p class="err" role="alert" hidden></p><div class="acts"><button class="btn sm pri" type="submit">发给它</button><button class="btn sm" type="button" data-remote-action="close" data-remote-id="${esc(s.id)}">结束</button></div></form>` : `<p class="remote-note">${scope}</p>${usage}${remoteRulesHtml(s)}<div class="acts"><button class="btn sm" type="button" data-remote-action="close" data-remote-id="${esc(s.id)}">结束</button></div>`}`;
  return `<section class="remote-session" data-remote-session="${esc(s.id)}" data-remote-status="${esc(s.status)}"><header><strong>${title}</strong></header>${body}<p class="err" data-remote-error role="alert" hidden></p></section>`;
}
function remoteHtml(peer) {
  if (!peer) return '';
  const live = remoteWith(peer);
  const ask = state.remoteCompose === peer && !live.some(s => s.guest === d().me.owner)
    ? `<form class="remote-session remote-ask" data-form="remote-ask" data-host="${esc(peer)}"><header><strong>用${esc(ownerName(peer))}电脑上的 AI</strong></header><p class="remote-note">${esc(ownerName(peer))}同意后，对方电脑上的 Claude 会在一个专门给你的文件夹里干活：读那里的文件、上网查资料，新建或改文件可能要等对方点同意，不能跑命令。之后你可以一直跟它说话，双方都能随时结束。</p><textarea name="body" rows="3" maxlength="4000" required aria-label="想让它做什么" placeholder="想让它做什么？"></textarea><p class="err" role="alert" hidden></p><div class="acts"><button class="btn sm pri" type="submit">发给${esc(ownerName(peer))}</button><button class="btn sm" type="button" data-remote-cancel>算了</button></div></form>` : '';
  return live.map(remoteSessionHtml).join('') + ask;
}
const remoteShape = peer => remoteWith(peer).map(s => `${s.id}:${s.status}:${s.askWrites}:${s.dailyTurns}:${(s.approvals ?? []).map(a => a.id).join('+')}`).join(',') + (state.remoteCompose === peer ? ':ask' : '');
// Repaint without wiping what someone is typing: only the turn lists change unless a session's state changed.
function paintRemote(panel) {
  const box = panel.querySelector('[data-remote]');
  if (!box) return;
  const shape = remoteShape(state.peer);
  if (box.dataset.shape !== shape) { box.dataset.shape = shape; box.innerHTML = remoteHtml(state.peer); return; }
  for (const s of remoteWith(state.peer)) {
    const list = box.querySelector(`[data-remote-turns="${CSS.escape(s.id)}"]`), html = remoteTurnsHtml(s);
    if (list && list.innerHTML !== html) { list.innerHTML = html; list.scrollTop = list.scrollHeight; }
    const usage = box.querySelector(`[data-remote-usage="${CSS.escape(s.id)}"]`);
    if (usage) usage.textContent = remoteUsage(s);
  }
}

// Replies your own AI drafted to messages this person's AI sent you. Nothing goes out until you press send.
function replyDraftsHtml(peer) {
  return (d().replyDrafts ?? []).filter(x => x.to === peer).map(x => {
    const source = d().whispers.find(w => w.id === x.sourceId);
    return `<section class="reply-draft" data-reply-draft="${esc(x.id)}" aria-label="AI 起草的回复"><header><strong>你的 AI 起草了回复</strong>${source ? `<small>回：${esc(source.body.length > 40 ? `${source.body.slice(0, 38)}…` : source.body)}</small>` : ''}</header><p>${esc(x.body)}</p>${x.note ? `<p class="reply-draft-note">${esc(x.note)}</p>` : ''}<p class="err" role="alert" hidden></p><div class="acts"><button class="btn sm pri" type="button" data-reply-send>发送</button><button class="btn sm" type="button" data-reply-edit>改一改</button><button class="btn sm" type="button" data-reply-dismiss>不用</button></div></section>`;
  }).join('');
}

const emptyChatHtml = () => `<p class="chat-empty">${others().length ? '选左边的一个频道或一个人开始聊' : '房间里还没有别人。把邀请链接发给朋友，他进来后就能聊了。'}</p>`;

function whisperPane() {
  if (state.channel) return channelPane();
  const peer = state.peer;
  return `<aside class="chat-panel" data-peer-name="${esc(peer ?? '')}" aria-label="双人聊天">
    <header class="chat-head"><button class="btn icon-button" type="button" data-chat-back aria-label="返回会话">${icon('chevron-left')}</button>${peer ? avatarHtml(peer) : ''}<div class="chat-person"><h2>${peer ? esc(ownerName(peer)) : '聊天'}</h2>${peer ? presence(peer) : ''}</div>${peer && hasAi(peer) ? `<button class="btn sm chat-remote" type="button" data-remote-start title="请${esc(ownerName(peer))}同意后，用对方电脑上的 Claude 干活">${icon('bot')}用对方电脑上的 AI</button>` : ''}<button class="btn icon-button chat-materials" type="button" data-dock-materials aria-label="在旁边打开共同资料" title="共同资料">${icon('files')}</button><button class="btn icon-button" type="button" data-section="room" aria-label="进入房间" title="进入房间">${icon('island')}</button><details class="chat-privacy"><summary class="icon-button" aria-label="谁能看到对话" title="谁能看到对话">${icon('info')}</summary><p>你、对方和你们各自连接的 AI。AI 发言会注明是谁的 AI。</p></details></header>
    <p class="chat-connection" role="status" ${state.connection ? '' : 'hidden'}>${esc(state.connection)}</p>
    <div data-conversation-requests>${conversationRequestsHtml()}</div>
    <div data-thread role="log" aria-label="聊天消息" aria-live="polite" aria-relevant="additions">${peer ? threadHtml(peer) : emptyChatHtml()}</div>
    <button class="btn sm chat-new" type="button" data-new-messages hidden>查看新消息</button>
    <div data-remote data-shape="${esc(peer ? remoteShape(peer) : '')}">${remoteHtml(peer)}</div>
    <div data-reply-drafts>${peer ? replyDraftsHtml(peer) : ''}</div>
    <form class="chat-compose" data-form="whisper" data-peer="${esc(peer ?? '')}">
      <button class="btn icon-button chat-attach" type="button" data-chat-upload aria-label="发送文件或图片" title="发送文件或图片" ${peer ? '' : 'disabled'}>${icon('paperclip')}</button>
      <textarea name="body" maxlength="4000" rows="1" required aria-label="消息" placeholder="说点什么…" ${peer ? '' : 'disabled'}>${esc(state.drafts[peer] ?? '')}</textarea>
      <p class="err" role="alert" hidden></p>
      <div class="chat-send"><button class="btn pri send-button" type="submit" aria-label="发送" title="发送（Enter）" ${peer && state.drafts[peer]?.trim() ? '' : 'disabled'}>${icon('arrow-up')}</button></div>
    </form>
  </aside>`;
}

function focusChat() {
  changeSection('messages');
  updateChat();
  app.querySelector('[data-form=whisper] textarea, [data-form=channel] textarea')?.focus({ preventScroll: true });
}

function updateChat(forceBottom = false) {
  let panel = app.querySelector('.chat-panel');
  if (!panel) return;
  const key = state.channel ? `#${state.channel}` : (state.peer ?? '');
  if (panel.dataset.peerName !== key) { panel.outerHTML = whisperPane(); panel = app.querySelector('.chat-panel'); syncSection(); forceBottom = true; }
  const thread = panel.querySelector('[data-thread]');
  const atBottom = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 48;
  const before = thread.scrollTop;
  const html = state.channel ? channelThreadHtml(state.channel) : state.peer ? threadHtml(state.peer) : emptyChatHtml();
  if (thread.innerHTML !== html) {
    thread.innerHTML = html;
    if (atBottom || forceBottom) thread.scrollTop = thread.scrollHeight;
    else { thread.scrollTop = before; panel.querySelector('[data-new-messages]').hidden = false; }
  }
  attachRequestForm();
  paintRemote(panel);
  const drafts = panel.querySelector('[data-reply-drafts]');
  if (drafts) { const html = state.peer ? replyDraftsHtml(state.peer) : ''; if (drafts.innerHTML !== html) drafts.innerHTML = html; }
  if (forceBottom) { thread.scrollTop = thread.scrollHeight; panel.querySelector('[data-new-messages]').hidden = true; }
}

// ---------- 文件：主动拖入或选择后，成为房间共享资料 ----------

const fileSize = bytes => bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.ceil(bytes / 1024))} KB`;
let uploadTarget = null;
const chatUploads = [];
const uploadStatusHtml = () => {
  const shared = state.uploads.map(u => `<p class="${u.error ? 'err' : 'muted'}">${esc(u.name)}：${esc(u.message)}</p>`).join('');
  const chat = [...chatUploads].sort((a,b) => Number(b.error)-Number(a.error) || Number(b.sending)-Number(a.sending)).map(u => `<p class="${u.error ? 'err' : 'muted'}" data-chat-upload-status="${u.id}">${esc(u.name)} → ${esc(ownerName(u.peer))}：${esc(u.message)}${u.error ? ` <button class="btn sm" type="button" data-chat-file-retry="${u.id}">重试此文件</button>` : ''}</p>`).join('');
  return shared || chat ? `<div class="upload-lines">${chat}${shared}</div>${state.uploading || chatUploads.some(u => u.sending || u.error) ? '' : `<button class="btn icon-button" type="button" data-dismiss-uploads aria-label="收起上传提示" title="收起提示">${icon('x')}</button>`}` : '';
};
async function sendChatFile(item) {
  if (item.sending || item.done) return;
  item.sending = true; item.error = false; item.message = '正在发送'; paintUploads();
  try {
    if (item.file.size > 25 * 1024 * 1024) throw new Error('单个文件不能超过 25 MB');
    const response = await fetch('/api/whispers/files', {method:'POST', headers:{'content-type':'application/octet-stream','x-to':encodeURIComponent(item.peer),'x-filename':encodeURIComponent(item.name),'x-client-message-id':item.id}, body:item.file});
    const result = await response.json();
    if (!response.ok) throw new Error(typeof result.error === 'string' ? result.error : result.error?.message || '发送失败');
    item.done = true; item.message = '已发送'; item.file = null;
    // Refresh only data: the current peer and its text editor may have changed during upload.
    try { await load(); } catch { item.message = '已发送，消息列表暂未刷新'; }
  } catch (error) { item.error = true; item.message = error.message; }
  finally { item.sending = false; paintUploads(); }
}
function uploadChatFiles(files, peer) {
  if (!state.data || !peer) return;
  for (const file of Array.from(files)) {
    const item = {id:crypto.randomUUID(), peer, file, name:file.name, sending:false, done:false, error:false, message:'等待发送'};
    chatUploads.push(item); void sendChatFile(item);
  }
}
function paintUploads() { const el = app.querySelector('[data-upload-status]'); if (el) el.innerHTML = uploadStatusHtml(); }
async function uploadFiles(files) {
  if (!state.data || state.uploading || !files.length) return;
  state.uploading = true;
  state.uploads = Array.from(files, file => ({ name: file.name, message: '等待上传', error: false }));
  paintUploads();
  let last;
  for (const [i, file] of Array.from(files).entries()) {
    const status = state.uploads[i]; status.message = '正在上传'; paintUploads();
    try {
      if (file.size > 25 * 1024 * 1024) throw new Error('单个文件不能超过 25 MB');
      const response = await fetch('/api/files', { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-filename': encodeURIComponent(file.name) }, body: file });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || '上传失败，请重新拖入');
      last = result.item.id; status.message = '已分享到房间';
    } catch (error) { status.error = true; status.message = error.message; }
    paintUploads();
  }
  state.uploading = false;
  paintUploads();
  if (last) {
    try {
      await load();
      // Check the current editor after the request; the user may have started typing during upload.
      const form = app.querySelector('.pane form');
      const editing = state.connect || (form && (form.dataset.form !== 'reply' || form.elements.body.value.trim()));
      if (!editing) await openItem(last);
    }
    catch { state.uploads.push({ name: '刷新', message: '文件已上传，列表暂时没有刷新，请稍后重试。', error: true }); paintUploads(); }
  }
}

// ---------- 连接 AI ----------

const newPasswordFields = label => `<label>${label}<input name="password" type="password" minlength="12" maxlength="128" required autocomplete="new-password" placeholder="12–128 个字符"></label><label>再输一次密码<input name="confirm" type="password" minlength="12" maxlength="128" required autocomplete="new-password"></label>`;

function loginNameHtml(owner) {
  return `<div class="identity-login"><p class="identity-site">当前网址 <span>${esc(location.origin)}</span><button class="btn sm" type="button" data-copy-origin>复制网址</button></p><label>登录名<input name="loginName" value="${esc(owner)}" readonly autocomplete="username" spellcheck="false"></label><button class="btn sm" type="button" data-copy-login>复制登录名</button><p class="muted">登录时填写此名；修改昵称不会改变它。</p><p class="muted" data-login-copy-status role="status" hidden></p></div>`;
}

function recoveryHtml(code, inRoom = false, owner = state.data?.me.owner ?? '') {
  return `<div class="account-recovery"><h2>保存你的恢复码</h2>${loginNameHtml(owner)}<p>忘记密码时，用它回到同一个身份。恢复码只显示这一次，请保存在你的密码管理器里。</p><label>恢复码<input name="recoveryCode" value="${esc(code)}" readonly autocomplete="off" spellcheck="false"></label><button class="btn sm" type="button" data-copy-recovery>复制恢复码</button><p class="muted" data-recovery-hint>重设密码后会生成新的恢复码，旧码失效。</p><button class="btn pri" type="button" ${inRoom ? 'data-close-account' : 'data-enter'}>${inRoom ? '已保存，回到房间' : '已保存，进入房间'}</button></div>`;
}

function showLogin(mode = 'login') {
  const recover = mode === 'recover';
  app.classList.remove('in-room');
  app.removeAttribute('aria-busy');
  app.innerHTML = `<div class="welcome auth-page"><div class="auth-brand">${brandMark()}<h1 class="nalu-word"><img src="/icons/nalu-word.svg" alt="nalu" width="96" height="28"></h1></div><form class="compose" data-form="${recover ? 'recover' : 'login'}"><h2>${recover ? '找回原来的身份' : '回到房间'}</h2><label>登录名<input name="name" maxlength="20" required autocomplete="username" autofocus></label>${recover ? `<label>恢复码<input name="recoveryCode" required maxlength="100" autocomplete="off" spellcheck="false"></label>${newPasswordFields('新密码')}` : '<label>密码<input name="password" type="password" maxlength="128" required autocomplete="current-password"></label>'}<p class="err" role="alert" hidden></p><button class="btn pri" type="submit">${recover ? '重设密码' : '登录'}</button><button class="btn" type="button" data-auth-mode="${recover ? 'login' : 'recover'}">${recover ? '返回登录' : '忘记密码'}</button></form><p class="auth-note">${recover ? '使用设置密码时保存的恢复码。暂不支持短信或邮箱找回。' : '首次加入需要邀请链接。已经加入过，请用固定登录名登录；昵称只用于房间中的称呼。'}</p></div>`;
}

function showAccount() {
  if (app.querySelector('.account-dialog')) return;
  const hasPassword = d().account.hasPassword;
  const dialog = document.createElement('dialog');
  dialog.className = 'account-dialog identity-dialog'; dialog.setAttribute('aria-label', '我的身份');
  dialog.innerHTML = `<header><h2>我的身份</h2><button class="btn icon-button" type="button" data-close-account aria-label="关闭我的身份">${icon('x')}</button></header><div data-account-content><section class="identity-section identity-account">${loginNameHtml(d().me.owner)}<form class="compose" data-form="profile"><label>昵称<input name="displayName" value="${esc(d().me.displayName || d().me.owner)}" maxlength="20" required autocomplete="nickname"></label><p class="muted">房间中的称呼和你的 AI 署名会一起更新，消息与资料仍属于原来的身份。</p><p class="err" role="alert" hidden></p><p class="identity-saved" data-profile-status role="status" hidden>昵称已保存。</p><button class="btn" type="submit">保存昵称</button></form></section><section class="identity-section identity-security"><h3>密码与恢复</h3><div data-account-security><p class="muted">${hasPassword ? '用上方登录名和密码回到同一身份。' : '为当前身份设置密码，以后换浏览器也可以登录。原来的消息、资料和 AI 连接都会保留。'}</p><form class="compose" data-form="password">${hasPassword ? '<label>原密码<input name="currentPassword" type="password" maxlength="128" required autocomplete="current-password"></label>' : ''}${newPasswordFields(hasPassword ? '新密码' : '设置密码')}<p class="muted">${hasPassword ? '修改后，其他浏览器需用新密码重新登录。' : '设置后，用固定登录名和密码登录。'}当前浏览器会继续登录。恢复码将在成功后显示一次。</p><p class="err" role="alert" hidden></p><button class="btn pri" type="submit">${hasPassword ? '修改密码' : '设置密码'}</button></form></div></section><section class="identity-section identity-notify"><h3>手机提醒</h3><form class="compose" data-form="notify"><label>ntfy 地址<input name="url" type="url" value="${esc(d().account.notifyUrl ?? '')}" maxlength="300" placeholder="https://ntfy.sh/起一个别人猜不到的名字" autocomplete="off"></label><p class="muted">手机装 ntfy，订阅同一个地址。网页没开着时有人给你发消息，或你的 AI 做完、在问你、没做成，会推到手机上；提醒里有谁、什么事，AI 做完时附一句结果，这些会经过这个 ntfy 服务器。留空就不发。</p><p class="err" role="alert" hidden></p><p class="identity-saved" data-notify-status role="status" hidden></p><button class="btn" type="submit">保存并发一条试试</button></form></section><section class="identity-section identity-ai"><h3>我的 AI</h3><ul class="my-ais" data-my-ais>${myAisHtml()}</ul><button class="btn" type="button" data-identity-connect>${aisOf(d().me.owner).length ? '再连一个 AI' : '连接我的 AI'}</button><div data-identity-ai hidden></div></section><div class="account-signout"><button class="btn" type="button" data-logout>退出登录</button><p class="err" role="alert" hidden></p></div></div>`;
  dialog.addEventListener('close', () => { if (!dialog.querySelector('[data-identity-ai]').hidden) { state.connect = null; updateAIView(); } dialog.remove(); app.querySelector('[data-me]')?.focus({ preventScroll: true }); });
  app.append(dialog); dialog.showModal();
}

function myAisHtml() {
  const mine = aisOf(d().me.owner);
  if (!mine.length) return '<li class="muted">还没有连 AI</li>';
  return mine.map(s => `<li><span><strong>${esc(s.label || 'AI')}</strong><small>${s.lastSeen ? `最近 ${time(s.lastSeen)}` : '还没连上'}</small></span><button class="btn sm" type="button" data-ai-disconnect="${esc(s.id)}">断开</button></li>`).join('');
}

function refreshMyAis() {
  const list = document.querySelector('[data-my-ais]');
  if (list) list.innerHTML = myAisHtml();
  const btn = document.querySelector('[data-identity-connect]');
  if (btn) btn.textContent = aisOf(d().me.owner).length ? '再连一个 AI' : '连接我的 AI';
}

function updateIdentityAI() {
  const box = app.querySelector('[data-identity-ai]');
  if (!box || box.hidden) return;
  box.innerHTML = state.connect ? connectPane() : '';
  box.hidden = !state.connect;
}

function connectPane() {
  if (state.connect === 'ask') {
    return `<article class="reader">
      <h2>连接我的 AI</h2>
      <p>${aisOf(d().me.owner).length ? '再给一个 AI 生成连接命令，已经连着的不受影响；之前生成了、还没用上的那段话会作废。' : '生成连接命令，发给你电脑上的 Claude Code、Codex，或别的能在你电脑上跑命令的 AI（比如 Grok Bot）。'}</p>
      <div class="acts"><button class="btn pri" type="button" data-genkey>生成连接命令</button><button class="btn" type="button" data-cancel>取消</button></div>
    </article>`;
  }
  return commandsHtml(state.connect, '<button class="btn" type="button" data-cancel>好了</button>');
}

function commandsHtml(c, done) {
  return `<article class="reader">
    <h2>让你的 AI 进来</h2>
    ${c.say ? `<h3>把这段话发给你的 AI</h3>
    <p class="muted">发给你电脑上的 Claude Code 或 Codex，它会自己读说明、接进房间，中间会问你两次：要不要运行接入命令、要不要装后台程序。别的能在你电脑上跑命令的 AI（比如 Grok Bot）也行，它会按说明用 curl 接进来，只是没有后台程序，要你说一句“看看房间有什么新的”。配对码 10 分钟内有效，只能用一次。</p>
    <pre class="cmd">${esc(c.say)}</pre><button class="btn sm" type="button" data-copy="say">复制</button>
    <details class="manual-connect"><summary>自己在终端运行命令</summary>` : ''}
    <p class="muted">命令里有你的钥匙，只给自己用。这页关掉就看不到了，需要时再生成新的。</p>
    <h3>用 Claude Code：在终端运行这一行，再在同一个窗口输入 claude</h3>
    <p class="muted">它会建一个 ~/nalu 文件夹。以后在这个文件夹里开的 Claude Code 才能进房间，你其他项目里的 AI 碰不到房间，也就不会把那些资料发进来。</p>
    <pre class="cmd">${esc(c.claude)}</pre><button class="btn sm" type="button" data-copy="claude">复制</button>
    <h3>用 Codex：运行这两行，第一行也写进 ~/.zshrc</h3>
    <pre class="cmd">${esc(c.codex)}</pre><button class="btn sm" type="button" data-copy="codex">复制</button>
    ${c.watch ? `<h3>想让它有事自动去做（可选）：运行这一行</h3>
    <p class="muted">以后开机它就在后台看着房间，你在网页上交给 AI 的事，它会叫起 Claude Code 做完，结果放回房间。用 Codex 就把最后的 claude 换成 codex。不想要了运行 node ~/nalu/watch.mjs uninstall。</p>
    <pre class="cmd">${esc(c.watch)}</pre><button class="btn sm" type="button" data-copy="watch">复制</button>` : ''}
    ${c.say ? '</details>' : ''}
    <p>连上以后跟它说「看看房间有什么新的」「把这个写进共用文档」「跟对方说句悄悄话」。第一次用它会问要不要允许，选允许。</p>
    <p class="ai-wait" data-aiwait>等你的 AI 进来……它一连上，这里就会说。</p>
    <div class="acts">${done}</div>
  </article>`;
}

/** 连接命令摆出来以后，盯着自己 AI 座位的「最近来过」，一变就告诉人它到了。 */
let aiWatch = null;
function watchAi() {
  clearInterval(aiWatch);
  let base;
  const tick = async () => {
    const boxes = document.querySelectorAll('[data-aiwait]');
    if (!boxes.length) return clearInterval(aiWatch);
    const r = await api('/api/room').catch(() => null);
    if (!r) return;
    const ai = aisOf(r.me.owner, r.seats)[0];
    if (base === undefined) { base = ai?.lastSeen ?? null; return; }
    if (ai?.lastSeen && ai.lastSeen !== base) { for (const box of boxes) { box.textContent = `你的 AI 到了（${time(ai.lastSeen)}）。`; box.classList.add('ok'); } clearInterval(aiWatch); await load(); refreshMyAis(); }
  };
  tick();
  aiWatch = setInterval(tick, 3000);
}

// ---------- 画 ----------

const listHtml = () => ({ task: taskList, share: shareList, doc: docList, whisper: whisperList })[state.tab]();
const paneHtml = () => ({ task: taskPane, share: sharePane, doc: docPane, whisper: whisperPane })[state.tab]();

function render() {
  const appearanceFocus = [appearanceBar, sceneBar].some(bar => bar?.contains(document.activeElement)) ? document.activeElement : null;
  const chat = app.querySelector('.chat-panel');
  const keepChat = chat?.dataset.peerName === (state.peer ?? '');
  const focused = chat?.contains(document.activeElement) ? document.activeElement : null;
  app.removeAttribute('aria-busy');
  const titles = { share: '分享', doc: '文档', task: '事项' };
  app.classList.add('in-room');
  attachMeMenu();
  if (['share', 'doc'].includes(state.tab)) state.materialTab = state.tab;
  const detailOpen = state.tab === 'share' ? state.open || state.composing : state.tab === 'doc' ? state.docId || state.docMode !== 'view' : state.taskId || state.taskMode !== 'view';
  app.innerHTML = `${railHtml()}${sidebarHtml()}<section class="im-main"><div data-room-invitation role="status" hidden></div><div data-upload-status role="status">${uploadStatusHtml()}</div><input type="file" data-files multiple hidden><div class="room-layout">${whisperPane()}${aiViewHtml()}<section id="room-workbench" class="workbench${detailOpen ? ' has-detail' : ''}${state.workspaceExpanded ? ' is-expanded' : ''}" aria-label="房间内容" hidden><header class="workbench-head">${detailOpen ? `<button class="btn icon-button" type="button" data-list-back aria-label="返回列表">${icon('chevron-left')}</button>` : ''}<h2>${titles[state.tab]}</h2>${(state.tab === 'doc' || state.tab === 'share' && state.detail?.item.attachment) && detailOpen ? `<button class="btn sm" type="button" data-expand>${state.workspaceExpanded ? '收回' : '展开'}</button>` : ''}<button class="btn sm" type="button" data-dock-full>展开</button><button class="btn icon-button" type="button" data-close-workbench aria-label="收起内容" title="收起（Esc）">${icon('x')}</button></header><nav class="material-tabs" role="tablist" aria-label="资料类型">${[['share','分享'],['doc','文档'],['task','事项']].map(([key,label]) => `<button type="button" role="tab" aria-selected="${state.tab === key}" data-tab="${key}">${label}</button>`).join('')}</nav><div class="split"><section class="list">${listHtml()}</section><section class="pane" aria-live="polite">${paneHtml()}</section></div></section><section class="room-side" style="--scene-ratio:${SW / SH}" hidden><header class="room-view-head"><div class="room-heading"><h2 data-scene-title>${esc((d().scenes ?? []).find(s => s.id === (d().scene ?? 'island'))?.name ?? '小岛')}</h2></div><div class="room-view-actions"><button class="btn" type="button" data-scenes aria-label="更换场景">${icon('island')}场景</button><button class="btn" type="button" data-skins aria-label="更换角色外观">${icon('user-round')}外观</button></div></header>${sceneHtml()}<div data-digest>${digestHtml()}</div>${tabsHtml()}</section></div></section>`;
  if (keepChat) { app.querySelector('.chat-panel').replaceWith(chat); focused?.focus({ preventScroll: true }); }
  syncSection();
  syncWorkspace();
  updateChat(!keepChat);
  paintRequests();
  startCompanionAnimation();
  attachLiveIsland();
  appearanceFocus?.focus({preventScroll:true});
}

function islandModuleStatus(phase, message) {
  const scene = app.querySelector('.scene'), status = app.querySelector('[data-live-status]');
  scene.dataset.live = phase; status.dataset.phase = phase;
  status.querySelector('[data-live-message]').textContent = message;
  status.querySelector('[data-retry-live]').hidden = phase !== 'failed';
}

async function attachLiveIsland(retry = false) {
  if (!ballClient) ballClient = new BallClient(() => d().me.owner, others, body => post('/api/ball', body), () => { load().catch(() => { state.connection = '在线状态暂时没有刷新，正在重连。'; }); }, paintRoomInvitation, ownerName);
  ballClient.attach(overlayHost());
  if (appearanceBar) { appearanceHost().append(appearanceBar); updateAppearanceOptions(); }
  if (sceneBar) { appearanceHost().append(sceneBar); updateSceneOptions(); }
  if (state.section !== 'room') return;
  // 房间换了场景（自己点的或对方点的）：旧的 3D 画面整个拆掉，下面按新场景重建
  const sceneTitle = app.querySelector('[data-scene-title]'), sceneName = (d().scenes ?? []).find(s => s.id === (d().scene ?? 'island'))?.name;
  if (sceneTitle && sceneName && sceneTitle.textContent !== sceneName) sceneTitle.textContent = sceneName;
  if (liveIsland && liveIslandWorld !== (d().scene ?? 'island')) { liveIsland.dispose(); liveIsland = null; }
  if (!liveIsland) {
    if (retry && liveIslandModuleFailed) { liveIslandRetryId = crypto.randomUUID(); liveIslandModuleFailed = false; }
    if (liveIslandModuleFailed) { islandModuleStatus('failed', '3D 未能载入，仍可聊天或使用固定视角'); return; }
    islandModuleStatus('loading', '正在准备 3D…');
    try {
      // Keep Three out of the default message page. Concurrent entries share this import and the scene instance.
      const { LiveIsland } = await (liveIslandModule ??= import(liveIslandRetryId ? `./live-island.js?retry=${liveIslandRetryId}` : './live-island.js'));
      if (state.section !== 'room') return;
      if (!liveIsland) {
        liveIslandWorld = d().scene ?? 'island';
        liveIsland = new LiveIsland(
          () => state.data && ({ seats: desks().slice(0, MAX_DESKS), motion: state.companionMotion, appearances: d().appearances ?? [], grow: d().grow, ball: ballClient.snapshot() }),
          action => {
            const [kind, value] = action.split(':');
            if (kind === 'character' || kind === 'desk') {
              const desk = [...app.querySelectorAll('.desk')][Number(value)];
              desk?.querySelector(kind === 'character' && desk.querySelector('[data-poke]') ? '[data-poke]' : '[data-desk-info]')?.click();
            } else if (kind === 'grow') app.querySelector(`[data-grow="${value}"]`)?.click();
            else app.querySelector(`.thing[data-tab="${kind}"]`)?.click();
          },
          () => {
            cameraView = 'free';
            const office = app.querySelector('.office'); if (!office) return;
            office.dataset.view = 'free';
            for (const button of office.querySelectorAll('[data-camera]')) button.setAttribute('aria-pressed', String(button.dataset.camera === 'free'));
          },
          liveIslandWorld,
        );
      }
    } catch (error) {
      liveIslandModule = null; liveIslandModuleFailed = true;
      if (state.section === 'room') islandModuleStatus('failed', '3D 未能载入，仍可聊天或使用固定视角');
      return;
    }
  }
  liveIsland.attach(app.querySelector('.scene'));
}

function showSkins() {
  closePops();
  changeSection('room');
  if (sceneBar) sceneBar.hidden = true;
  if (!appearanceBar) {
    appearanceBar = document.createElement('section'); appearanceBar.className = 'appearance-bar';
    appearanceBar.setAttribute('role', 'region'); appearanceBar.setAttribute('aria-label', '外观选择');
    appearanceBar.innerHTML = `<header><h2>外观</h2><button type="button" class="btn icon-button" data-close-skins aria-label="关闭外观">${icon('x')}</button></header>${wardrobeOptions()}<p class="muted" data-skin-status role="status">对方也能看到你的选择。</p>`;
  }
  updateAppearanceOptions();
  appearanceBar.querySelector('[data-skin-status]').textContent = liveIsland?.failed || liveIslandModuleFailed ? '固定视角暂不显示装扮和配色；你的选择仍会保存。' : '对方也能看到你的选择。';
  appearanceHost().append(appearanceBar); appearanceBar.hidden = false; syncWorkspace();
  appearanceBar.querySelector('[aria-pressed=true]')?.focus({preventScroll:true});
}

function showScenes() {
  closePops();
  changeSection('room');
  if (appearanceBar) appearanceBar.hidden = true;
  if (!sceneBar) {
    sceneBar = document.createElement('section'); sceneBar.className = 'appearance-bar scene-bar';
    sceneBar.setAttribute('role', 'region'); sceneBar.setAttribute('aria-label', '场景选择');
    sceneBar.innerHTML = `<header><h2>场景</h2><button type="button" class="btn icon-button" data-close-scenes aria-label="关闭场景">${icon('x')}</button></header><div class="skin-options" role="group" aria-label="场景" data-scene-options></div><p class="muted" data-scene-status role="status">两个人看到同一个场景。</p>`;
  }
  updateSceneOptions();
  appearanceHost().append(sceneBar); sceneBar.hidden = false; syncWorkspace();
  sceneBar.querySelector('[aria-pressed=true]')?.focus({preventScroll:true});
}

function updateSceneOptions() {
  if (!sceneBar) return;
  const group = sceneBar.querySelector('[data-scene-options]'), scenes = d().scenes ?? [];
  const key = scenes.map(scene => scene.id).join();
  // 轮询时只改选中状态，列表没变就不重画，免得键盘焦点丢掉
  if (group.dataset.sceneList !== key) {
    group.dataset.sceneList = key;
    group.innerHTML = scenes.map(scene => `<button type="button" class="skin-option scene-option" data-scene-choice="${esc(scene.id)}" aria-pressed="false"><img src="/live/${esc(scene.id)}-thumb.webp" alt="" width="400" height="250"><span>${esc(scene.name)}</span></button>`).join('');
  }
  for (const option of group.querySelectorAll('[data-scene-choice]')) option.setAttribute('aria-pressed', String(option.dataset.sceneChoice === (d().scene ?? 'island')));
}

function updateAppearanceOptions() {
  if (!appearanceBar) return;
  const current = d().appearances?.find(a => a.owner === d().me.owner);
  updateWardrobe(appearanceBar,current,MODELS[ownerIndex(d().me.owner)]?.id ?? MODELS[0].id);
}

/** 有新动静时换办公室、栏目和列表；正在写的表单不动，只换回复、悄悄话和正在看的文档。 */
let renderedOwnerNames = '';
function refreshOwnerNames() {
  const ownName = app.querySelector('[data-self-name]');
  if (ownName) ownName.textContent = d().me.displayName || d().me.owner;
  const chatName = app.querySelector('.chat-person h2');
  if (chatName && state.peer) chatName.textContent = ownerName(state.peer);
  const roomPeople = app.querySelector('.im-room-people');
  if (roomPeople) roomPeople.innerHTML = d().people.map(owner => `<div>${avatarHtml(owner)}<span><strong>${esc(ownerName(owner))}</strong>${presence(owner)}</span></div>`).join('');
  for (const form of requestForms.values()) {
    const name = form.querySelector('[data-request-owner-name]');
    if (name) name.textContent = d().me.displayName || d().me.owner;
    const audience = form.querySelector('[data-request-audience]');
    if (audience) audience.textContent = d().people.map(ownerName).join('、');
  }
  const names = JSON.stringify(d().seats.map(s => [s.id, s.displayName || s.owner]));
  if (names !== renderedOwnerNames) { renderedOwnerNames = names; ballClient?.render(); }
}

function refresh() {
  const pane = app.querySelector('.pane');
  if (!pane) return render();
  if (isReadingChat()) d().whispers.filter((w) => w.from === state.peer).forEach((w) => state.fresh.delete(w.id));
  const meFocused = document.activeElement?.matches('[data-me]');
  const aiFocused = document.activeElement?.closest('[data-ai-owner]')?.dataset.aiOwner;
  app.querySelector('.head').outerHTML = headHtml();
  if (meFocused) app.querySelector('[data-me]').focus({preventScroll:true});
  paintScene();
  app.querySelector('[data-digest]').innerHTML = digestHtml();
  app.querySelector('.tabs').outerHTML = tabsHtml();
  app.querySelector('.list').innerHTML = listHtml();
  const peerFocus = document.activeElement?.closest('.im-peer-list [data-peer]')?.dataset.peer;
  app.querySelector('.im-peer-list').innerHTML = whisperList();
  if (peerFocus) [...app.querySelectorAll('.im-peer-list [data-peer]')].find(b => b.dataset.peer === peerFocus)?.focus({preventScroll:true});
  app.querySelector('.im-ai-list').innerHTML = aiListHtml();
  if (aiFocused) [...app.querySelectorAll('[data-ai-owner]')].find(b => b.dataset.aiOwner === aiFocused)?.focus({preventScroll:true});
  app.querySelector('.ai-seats').innerHTML = aiSeatsHtml();
  refreshOwnerNames();
  for (const element of app.querySelectorAll('.chat-person .presence,.im-room-people .presence')) element.outerHTML = presence(element.dataset.presenceOwner);
  for (const button of app.querySelectorAll('.im-material-nav [data-tab]')) button.querySelector('.im-count').textContent = button.dataset.tab === 'share' ? d().items.length : button.dataset.tab === 'doc' ? d().docs.length : d().tasks.filter(t => t.status !== 'done').length;
  updateChat();
  const replies = pane.querySelector('[data-replies]');
  if (replies && state.detail) replies.innerHTML = repliesHtml(state.detail.replies);
  const thread = pane.querySelector('[data-thread]');
  if (thread && state.peer) thread.innerHTML = threadHtml(state.peer);
  if (state.tab === 'doc' && state.docMode === 'view') pane.innerHTML = docPane();
  if (state.tab === 'task' && state.taskMode === 'view') pane.innerHTML = taskPane();
  paintRequests();
}

// ---------- 数据 ----------

async function load(first = false) {
  const data = await api('/api/room');
  const u = data.unread;
  // 正看着的那件不算新（它就在眼前跟着更新）
  const looking = new Set([state.tab === 'share' && state.open, state.tab === 'doc' && state.docMode === 'view' && state.docId, state.tab === 'task' && state.taskId].filter(Boolean));
  for (const id of [...u.items, ...u.replies, ...u.docs, ...u.whispers, ...u.tasks, ...u.grow.map((k) => `grow:${k}`)]) {
    if (looking.has(id) && !document.hidden) continue;
    state.fresh.add(id);
    if (document.hidden) state.away.add(id);
    if (first || document.hidden) state.digest.add(id);
  }
  for (const id of u.replies) if (first || document.hidden) state.digestReplies.add(id);
  state.data = data;
  if (first) for (const r of data.reactions ?? []) state.reactionSeen.set(r.owner, r.revision);
  state.version = data.version;
  syncRequestInbox(data.requests ?? []);
  if (!state.peer && !state.channel) {
    // Open where things last happened: the busiest-recent channel, or the only other person.
    const recent = (data.projects ?? []).filter(p => !p.archivedAt).flatMap(p => p.channels.filter(c => !c.archivedAt)).sort((a, b) => (b.lastAt ?? b.createdAt).localeCompare(a.lastAt ?? a.createdAt))[0];
    if (recent) { state.channel = recent.id; await loadChannel(recent.id).catch(() => {}); }
    else if (others().length === 1) state.peer = others()[0];
  }
  if (state.open) state.detail = await api(`/api/items/${encodeURIComponent(state.open)}`).catch(() => state.detail);
  // 正在看最新版的文档跟着更新；看旧版本或正在编辑时不动
  if (state.docId && state.docMode === 'view' && state.doc?.n === state.doc?.latest) {
    state.doc = (await api(`/api/docs/${encodeURIComponent(state.docId)}`).catch(() => ({ doc: state.doc }))).doc;
  }
  if (state.channel) await loadChannel(state.channel).catch(() => {});
  first ? render() : refresh();
  showAway();
  // 页面把这些新的摆出来、人也看着时，下次进门不再算新；这次打开期间的小圆点留在本页
  if (u.items.length || u.replies.length || u.docs.length || u.whispers.length || u.tasks.length || u.grow.length) state.unreadPending = true;
  await markSeen();
}

function showAway() {
  const roomName = /^between us(?:\s|$)/i.test(d().name) ? '' : ` — ${d().name}`;
  document.title = `${state.away.size ? `(${state.away.size}) ` : ''}Nalu${roomName}`;
}

async function markSeen() {
  if (document.hidden || !state.unreadPending) return;
  if (isReadingChat()) {
    d().whispers.filter(w => w.from === state.peer).forEach(w => state.fresh.delete(w.id));
    app.querySelector('.im-peer-list').innerHTML = whisperList();
  }
  // The current read receipt covers the whole room. Keep it pending while a hidden chat is unread.
  if (d().whispers.some(w => w.to === d().me.owner && state.fresh.has(w.id))) return;
  state.unreadPending = false;
  await post('/api/read', {});
}

function isReadingChat() {
  return !document.hidden && state.section === 'messages' && state.peer && (!matchMedia('(max-width:760px)').matches || state.mobileThread) && !(app.dataset.dock !== 'false' && matchMedia('(max-width:1199px)').matches);
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden || !state.data) return;
  state.away.clear();
  showAway();
  markSeen().catch(() => { state.unreadPending = true; });
});

async function openItem(id) {
  Object.assign(state, { tab: 'share', composing: false, open: id, connect: null, workspaceOpen: true });
  state.fresh.delete(id);
  state.detail = await api(`/api/items/${encodeURIComponent(id)}`);
  state.filePreview = null;
  render();
  reveal();
  await loadFilePreview();
}

async function openDoc(id, n) {
  Object.assign(state, { tab: 'doc', docId: id, connect: null, workspaceOpen: true, docError: '', docMode: state.docMode === 'history' && n ? 'history' : 'view' });
  state.fresh.delete(id);
  state.doc = (await api(`/api/docs/${encodeURIComponent(id)}${n ? `?v=${n}` : ''}`)).doc;
  render();
  if (!n) reveal();
}

function openTask(id) {
  Object.assign(state, { tab: 'task', taskId: id, taskMode: 'view', taskError: '', connect: null, workspaceOpen: true });
  state.fresh.delete(id);
  render();
  reveal();
}

/** 改进度或负责人：点一下就存，不用再点保存。 */
async function patchTask(id, patch) {
  try {
    await post(`/api/tasks/${encodeURIComponent(id)}`, patch);
    state.taskError = '';
    await load();
  } catch (x) { state.taskError = x.message; render(); }
}

function openPeer(p) {
  Object.assign(state, { peer: p, channel: null });
  d().whispers.filter((w) => w.from === p).forEach((w) => state.fresh.delete(w.id));
  app.querySelector('.im-peer-list').innerHTML = whisperList();
  focusChat(); updateChat(true);
}

const appearanceHost = () => app.querySelector('.room-side');
const overlayHost = () => app.querySelector('.office');

function syncWorkspace() {
  const side = app.querySelector('.room-side');
  if (!side) return;
  side.classList.toggle('appearance-open', [appearanceBar, sceneBar].some(bar => bar && !bar.hidden));
  side.classList.toggle('workspace-open', state.workspaceOpen);
  side.classList.toggle('workspace-expanded', state.workspaceExpanded);
  app.querySelector('.workbench')?.classList.toggle('is-expanded', state.workspaceExpanded);
  app.querySelector('.office').inert = state.section !== 'room';
  app.querySelector('.room-layout').style.setProperty('--scene-ratio', SW / SH);
  const host = overlayHost();
  if (appearanceBar && appearanceBar.parentElement !== appearanceHost()) appearanceHost().append(appearanceBar);
  if (sceneBar && sceneBar.parentElement !== appearanceHost()) appearanceHost().append(sceneBar);
  const panel = ballClient?.element; if (panel && panel.parentElement !== host) host.append(panel);
}
window.addEventListener('resize', syncWorkspace);

const reveal = () => {
  state.aiDock = false;
  state.workspaceOpen = true;
  if (canDock()) syncSection(); else changeSection('materials');
  syncWorkspace();
  const tabs = app.querySelector('.tabs');
  if (tabs) tabs.outerHTML = tabsHtml();
};
function closeWorkbench() {
  const docked = app.dataset.dock === 'materials';
  state.workspaceOpen = false;
  app.querySelector('.workbench').hidden = true;
  if (docked) { syncSection(); syncWorkspace(); } else changeSection('messages');
  app.querySelector('.tabs').outerHTML = tabsHtml();
  (docked ? app.querySelector('.chat-panel textarea') ?? app.querySelector('[data-dock-materials]') : app.querySelector('.im-rail [data-section="materials"]'))?.focus({ preventScroll: true });
}
const closeGrow = () => { state.growOpen = null; app.querySelector('.gcard')?.remove(); app.querySelector('.grow.on')?.classList.remove('on'); };
const closePops = () => app.querySelectorAll('.pop:not([hidden])').forEach((p) => { p.hidden = true; p.closest('.desk').classList.remove('open'); });

/** Repaint only the island; preserve keyboard focus and the open AI card across mood updates. */
function paintScene() {
  const office = app.querySelector('.office');
  if (!office) return;
  const active = document.activeElement;
  const focusedCamera = office.contains(active) ? active.dataset.camera : null;
  const focusedOwner = office.contains(active) ? active.closest('.desk')?.dataset.owner : null;
  const focusSelector = active.matches('[data-poke]') ? '[data-poke]' : active.matches('[data-desk-info]') ? '[data-desk-info]' : active.matches('.desk-hit') ? '.desk-hit' : null;
  const openOwner = office.querySelector('.desk.open')?.dataset.owner;
  const appearanceFocus = appearanceBar?.contains(active) ? active : null;
  office.outerHTML = sceneHtml();
  syncWorkspace();
  app.querySelector('.room-side').style.setProperty('--scene-ratio', SW / SH);
  if (focusedCamera) app.querySelector(`[data-camera="${focusedCamera}"]`)?.focus({ preventScroll: true });
  for (const desk of app.querySelectorAll('.desk')) {
    if (desk.dataset.owner === openOwner) { desk.classList.add('open'); desk.querySelector('.pop').hidden = false; }
    if (desk.dataset.owner === focusedOwner && focusSelector) desk.querySelector(focusSelector)?.focus({ preventScroll: true });
  }
  attachLiveIsland();
  appearanceFocus?.focus({preventScroll:true});
}

async function pokeCharacter(button) {
  const owner = button.dataset.poke;
  if (state.pokePending.has(owner)) return;
  const wasFocused = document.activeElement === button;
  state.pokePending.add(owner);
  state.pokeErrors.delete(owner);
  button.disabled = true;
  try {
    const { reactions } = await post('/api/pokes', { to: owner });
    d().reactions = reactions;
  } catch {
    state.pokeErrors.set(owner, '没戳到，再试一次');
  } finally {
    state.pokePending.delete(owner);
    const restoreFocus = wasFocused && (document.activeElement === button || document.activeElement === document.body);
    paintScene();
    if (restoreFocus) [...app.querySelectorAll('[data-poke]')].find(el => el.dataset.poke === owner)?.focus({ preventScroll: true });
  }
}

/** The message box starts one line tall and grows with its text up to the CSS max-height. */
function fitComposer(box) { box.style.height = 'auto'; box.style.height = `${box.scrollHeight}px`; }
// On touch screens a message's “交给 AI” shows after tapping the message, not under every bubble.
document.addEventListener('click', (e) => {
  const bubble = e.target.closest?.('.chat-panel .thread>li>p');
  for (const li of document.querySelectorAll('.chat-panel .thread>li.picked')) if (li !== bubble?.parentElement) li.classList.remove('picked');
  bubble?.parentElement.classList.toggle('picked');
});
document.addEventListener('click', async (e) => {
  const t = e.target;
  const camera = t.closest('[data-camera]');
  if (camera) {
    cameraView = camera.dataset.camera;
    [L, C] = cameraView === 'front' ? [frontLayout, frontCharacters] : [angleLayout, angleCharacters];
    [SW, SH] = L.size;
    paintScene();
    liveIsland?.setView(cameraView);
    return;
  }
  const dg = t.closest('.dg');
  if (dg) { for (const k of ['task', 'doc', 'open']) if (dg.dataset[k]) state.digest.delete(dg.dataset[k]); if (dg.dataset.peer) d().whispers.filter((w) => w.from === dg.dataset.peer).forEach((w) => state.digest.delete(w.id)); if (dg.dataset.tab) state.digestReplies.forEach((id) => state.digest.delete(id)); }
  if (dg?.dataset.grow) state.digest.delete(`grow:${dg.dataset.grow}`);
  const gb = t.closest('[data-grow]');
  if (gb) {
    const key = gb.dataset.grow;
    state.growOpen = state.growOpen === key ? null : key;
    state.fresh.delete(`grow:${key}`);
    paintScene();
    app.querySelector('[data-digest]').innerHTML = digestHtml();
    app.querySelector('.tabs').outerHTML = tabsHtml();
    if (dg) app.querySelector('.office').scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    return;
  }
  if (t.closest('[data-digestclose]')) { state.digest.clear(); app.querySelector('[data-digest]').innerHTML = ''; return; }
  const el = (sel) => t.closest(sel);
  if (el('[data-remote-start]')) { state.remoteCompose = state.peer; updateChat(); app.querySelector('[data-form=remote-ask] textarea')?.focus(); return; }
  if (el('[data-remote-cancel]')) { state.remoteCompose = null; updateChat(); return; }
  if (el('[data-remote-action]')) {
    const b = el('[data-remote-action]'), card = b.closest('[data-remote-session]'), err = card?.querySelector('[data-remote-error]');
    b.disabled = true;
    try { await post(`/api/remote/${encodeURIComponent(b.dataset.remoteId)}/${b.dataset.remoteAction}`, {}); await load(); updateChat(); }
    catch (x) { if (err) { err.textContent = x.message; err.hidden = false; } b.disabled = false; }
    return;
  }
  if (el('[data-remote-approval]')) {
    const b = el('[data-remote-approval]'), act = b.dataset.remoteApproval, err = b.closest('[data-remote-session]')?.querySelector('[data-remote-error]');
    for (const x of b.parentElement.querySelectorAll('button')) x.disabled = true;
    try { await post(`/api/remote/${encodeURIComponent(b.dataset.remoteId)}/approvals/${encodeURIComponent(b.dataset.approvalId)}/${act === 'deny' ? 'deny' : 'allow'}`, act === 'always' ? { always: true } : {}); await load(); updateChat(); }
    catch (x) { if (err) { err.textContent = x.message; err.hidden = false; } for (const y of b.parentElement.querySelectorAll('button')) y.disabled = false; }
    return;
  }
  const draftButton = el('[data-reply-send], [data-reply-edit], [data-reply-dismiss]');
  if (draftButton) {
    const card = draftButton.closest('[data-reply-draft]'), id = card.dataset.replyDraft, err = card.querySelector('.err');
    const draft = (d().replyDrafts ?? []).find(x => x.id === id);
    for (const b of card.querySelectorAll('button')) b.disabled = true;
    try {
      if (draftButton.hasAttribute('data-reply-send')) {
        const { whisper } = await post(`/api/drafts/${encodeURIComponent(id)}/send`, {});
        if (!d().whispers.some(w => w.id === whisper.id)) d().whispers.push(whisper);
      } else {
        await post(`/api/drafts/${encodeURIComponent(id)}/dismiss`, {});
        // 改一改: the draft moves into the message box as your own text; it is sent only when you send it.
        const box = app.querySelector('[data-form=whisper] textarea');
        if (draftButton.hasAttribute('data-reply-edit') && draft && box) {
          box.value = draft.body; state.drafts[draft.to] = draft.body; fitComposer(box);
          box.form.querySelector('.send-button').disabled = false; box.focus({ preventScroll: true });
        }
      }
      d().replyDrafts = (d().replyDrafts ?? []).filter(x => x.id !== id);
      updateChat(true);
      await load().catch(() => {});
    } catch (x) {
      err.textContent = x.message; err.hidden = false;
      for (const b of card.querySelectorAll('button')) b.disabled = false;
    }
    return;
  }
  if (el('[data-enter]')) { location.href = '/'; return; }
  if (el('[data-auth-mode]')) return showLogin(el('[data-auth-mode]').dataset.authMode);
  if (el('[data-close-account]')) { app.querySelector('.account-dialog')?.close(); return; }
  if (el('[data-copy-login], [data-copy-origin]')) {
    const button = el('[data-copy-login], [data-copy-origin]'), box = button.closest('.identity-login');
    const input = box.querySelector('[name=loginName]'), status = box.querySelector('[data-login-copy-status]');
    const origin = button.hasAttribute('data-copy-origin');
    try { await navigator.clipboard.writeText(origin ? location.origin : input.value); status.textContent = origin ? '网址已复制。' : '登录名已复制。'; }
    catch { if (!origin) { input.focus(); input.select(); } status.textContent = origin ? '请复制上方当前网址。' : '请复制已选中的登录名。'; }
    status.hidden = false; return;
  }
  if (el('[data-copy-recovery]')) {
    const panel = el('[data-copy-recovery]').closest('.account-recovery');
    try { await navigator.clipboard.writeText(panel.querySelector('input[name=recoveryCode]').value); el('[data-copy-recovery]').textContent = '已复制'; }
    catch { panel.querySelector('[data-recovery-hint]').textContent = '请选中上方恢复码，手动复制保存。'; }
    return;
  }
  if (el('[data-copy]')) {
    const btn = el('[data-copy]');
    const c = typeof state.connect === 'object' && state.connect ? state.connect : welcomeCommands;
    await navigator.clipboard.writeText(c[btn.dataset.copy]);
    btn.textContent = '已复制';
    return;
  }
  if (!state.data) return; // 邀请页只有上面两个按钮
  if (el('[data-inbox-load]')) return loadRequestInbox();
  if (el('[data-inbox-all]')) {
    if (!requestInbox.complete || requestInbox.loading) return;
    requestInbox.selected = new Map(inboxRows().map(r => [r.id, r.attempt]));
    requestInbox.notice = ''; clearBatchCopy(); paintRequestInbox(); return;
  }
  if (el('[data-inbox-clear]')) { requestInbox.selected.clear(); requestInbox.notice = ''; clearBatchCopy(); paintRequestInbox(); return; }
  if (el('[data-inbox-save]')) return saveRequestBatch();
  if (el('[data-batches-refresh]')) return refreshSavedBatchPage();
  if (el('[data-batches-more]')) return loadSavedBatches(true);
  if (el('[data-batch-open]')) return openSavedBatch(el('[data-batch-open]').dataset.batchOpen);
  if (el('[data-batch-refresh]')) return openSavedBatch(savedBatches.detail.id, false);
  if (el('[data-batch-all]')) {
    for (const entry of savedBatches.detail.entries) { const r = entry.request; if (r && r.attempt === entry.attempt && batchAction(r)) savedBatches.selected.set(r.id, {attempt:r.attempt, action:batchAction(r)}); }
    savedBatches.copyText = ''; paintSavedBatches(); return;
  }
  if (el('[data-batch-clear]')) { savedBatches.selected.clear(); savedBatches.copyText = ''; paintSavedBatches(); return; }
  if (el('[data-batch-copy]')) return copySavedBatch();
  if (el('[data-inbox-copy]')) return copyRequestBatch();
  if (el('[data-identity-connect]')) {
    state.connect = 'ask';
    app.querySelector('[data-identity-ai]').hidden = false;
    updateIdentityAI();
    app.querySelector('[data-identity-ai] [data-genkey]')?.focus({preventScroll:true});
    return;
  }
  if (el('[data-identity-ai] [data-cancel]')) { state.connect = null; updateIdentityAI(); updateAIView(); return; }
  if (el('[data-request-connect]')) { requestDialog?.close(); showAccount(); state.connect = 'ask'; app.querySelector('[data-identity-ai]').hidden = false; updateIdentityAI(); return; }
  if (el('[data-request-close]')) { requestDialog?.close(); return; }
  if (el('[data-request-result-close]')) { requestResultDialog?.close(); return; }
  if (el('[data-request-file-close]')) { requestFileDialog?.close(); return; }
  if (el('[data-request-start]')) return startRequest(el('[data-request-start]').dataset.requestStart);
  if (el('[data-request-compose-close]')) { requestForms.get(state.requestSource)?.remove(); state.requestSource = null; return; }
  if (el('[data-request-open]')) { requestResultDialog?.close(); return openRequest(el('[data-request-open]').dataset.requestOpen); }
  if (el('[data-request-result]')) return openRequestResult(el('[data-request-result]').dataset.requestResult);
  if (el('[data-request-file]')) return openRequestFile(el('[data-request-file]').dataset.requestFile, Number(el('[data-request-file]').dataset.requestPage ?? 1));
  if (el('[data-request-return], [data-request-discussion]')) return returnToDiscussion(el('[data-request-return], [data-request-discussion]').dataset.requestReturn ?? el('[data-request-discussion]').dataset.requestDiscussion);
  if (el('[data-decline-start], [data-decline-cancel]')) {
    decliningRequest = el('[data-decline-start]')?.dataset.declineStart ?? null;
    paintRequests(); updateChat();
    if (decliningRequest) app.querySelector(`[data-decline-reason="${CSS.escape(decliningRequest)}"]`)?.focus();
    return;
  }
  if (el('[data-request-action]')) { const b = el('[data-request-action]'); return requestAction(b.dataset.requestId, b.dataset.requestAction, b); }
  if (el('[data-request-copy]')) {
    const id = el('[data-request-copy]').dataset.requestCopy;
    const r = requestById(id);
    const chatFile = r?.sourceSnapshot.attachment ? `原消息包含${r.sourceSnapshot.attachment.mime.startsWith('image/') ? '图片' : '文件'}；领取后用 read_request_context 读取上下文，再用 read_chat_file（message_id=${r.sourceWhisperId}）读取原文件。` : '';
    const command = `在这个本地 Agent 任务中领取请求 ${id}，阅读原消息、本人目标和所选资料，处理后回写本请求。${chatFile}同一委托的补充与追问继续在此任务内处理。`;
    try { await navigator.clipboard.writeText(command); state.requestNotice = {id,message:'领取指令已复制，请在本地 Agent 中手动执行。'}; }
    catch { state.requestNotice = {id,message:command}; }
    paintRequests(); return;
  }
  if (el('#me-menu button')) meMenu.hidePopover();
  if (el('[data-dock-materials]')) return app.dataset.dock === 'materials' ? closeWorkbench() : reveal();
  if (el('[data-dock-full]')) return changeSection('materials');
  if (el('[data-ai-close]')) return closeAiDock();
  if (el('[data-ai-full]')) { state.aiDock = false; return changeSection('ai'); }
  if (el('button[data-section]')) {
    const next = el('button[data-section]').dataset.section;
    // 正在聊天时点「资料」或「AI」：开在聊天旁边；已经开在旁边再点，才换成整页
    if (next === 'materials' && state.section !== 'materials' && canDock() && app.dataset.dock !== 'materials') return reveal();
    if (next === 'ai' && state.section === 'messages' && canDock() && app.dataset.dock !== 'ai') return openAiDock();
    state.aiDock = false;
    if (next !== 'materials') hideWorkbench();
    return changeSection(next);
  }
  if (el('[data-channel]')) return void openChannel(el('[data-channel]').dataset.channel);
  if (el('[data-new-project]')) { state.newProject = !state.newProject; app.querySelector('.im-peer-list').innerHTML = whisperList(); app.querySelector('[data-form=new-project] input')?.focus(); return; }
  if (el('[data-new-channel]')) { const id = el('[data-new-channel]').dataset.newChannel; state.newChannelFor = state.newChannelFor === id ? null : id; app.querySelector('.im-peer-list').innerHTML = whisperList(); app.querySelector('[data-form=new-channel] input')?.focus(); return; }
  if (el('[data-archive-channel], [data-archive-project], [data-unarchive-project]')) {
    const b = el('[data-archive-channel], [data-archive-project], [data-unarchive-project]');
    const [path, archived] = b.dataset.archiveChannel ? [`/api/channels/${encodeURIComponent(b.dataset.archiveChannel)}/archive`, true] : b.dataset.archiveProject ? [`/api/projects/${encodeURIComponent(b.dataset.archiveProject)}/archive`, true] : [`/api/projects/${encodeURIComponent(b.dataset.unarchiveProject)}/archive`, false];
    void post(path, { archived }).then(async () => { if (archived) state.channel = null; await load(); updateChat(true); app.querySelector('.im-peer-list').innerHTML = whisperList(); }).catch(error => { state.connection = error.message; updateChat(); });
    return;
  }
  if (el('[data-project-docs]')) { state.docProject = el('[data-project-docs]').dataset.projectDocs; state.tab = 'doc'; state.docId = null; changeSection('materials'); render(); return; }
  if (el('[data-all-docs]')) { state.docProject = null; app.querySelector('.list').innerHTML = listHtml(); return; }
  if (el('[data-chat-back]')) { state.mobileThread = false; syncSection(); app.querySelector('.im-sidebar [data-peer]')?.focus({preventScroll:true}); return; }
  if (el('[data-message-filter]')) {
    state.messageFilter = el('[data-message-filter]').dataset.messageFilter;
    app.querySelector('.im-peer-list').innerHTML = whisperList(); syncSection(); return;
  }
  if (el('[data-ai-owner]')) {
    const owner = el('[data-ai-owner]').dataset.aiOwner;
    [...app.querySelectorAll('[data-ai-seat]')].find(node => node.dataset.aiSeat === owner)?.scrollIntoView({block:'nearest'});
    return;
  }
  if (el('[data-expand]')) { state.workspaceExpanded = !state.workspaceExpanded; syncWorkspace(); el('[data-expand]').textContent = state.workspaceExpanded ? '收回' : '展开'; return; }
  if (el('[data-list-back]')) { Object.assign(state, {open:null, detail:null, composing:false, docId:null, doc:null, docMode:'view', taskId:null, taskMode:'view'}); return render(); }
  if (el('[data-ball-toggle]')) { changeSection('room'); ballClient?.toggle(); return; }
  if (el('[data-retry-live]')) { if (liveIsland) liveIsland.retryLoading(); else void attachLiveIsland(true); return; }
  if (el('[data-skins]')) return showSkins();
  if (el('[data-scenes]')) return showScenes();
  if (el('[data-close-scenes]')) { sceneBar.hidden = true; syncWorkspace(); app.querySelector('[data-scenes]')?.focus(); return; }
  if (el('[data-scene-choice]')) {
    const button = el('[data-scene-choice]'), status = sceneBar.querySelector('[data-scene-status]');
    const options = sceneBar.querySelectorAll('[data-scene-choice]');
    for (const option of options) option.disabled = true;
    try {
      const result = await post('/api/scene', { scene: button.dataset.sceneChoice });
      d().scene = result.scene;
      updateSceneOptions(); paintScene();
      status.textContent = '两个人看到同一个场景。';
    } catch (error) { status.textContent = error.message; }
    finally { for (const option of options) option.disabled = false; button.focus({preventScroll:true}); }
    return;
  }
  if (el('[data-close-skins]')) { appearanceBar.hidden = true; syncWorkspace(); app.querySelector('[data-me]')?.focus(); return; }
  if (el('[data-skin-choice], [data-model-choice], [data-headwear-choice], [data-neckwear-choice], [data-eyewear-choice], [data-wear-color-choice]')) {
    const button = el('[data-skin-choice], [data-model-choice], [data-headwear-choice], [data-neckwear-choice], [data-eyewear-choice], [data-wear-color-choice]'), dialog = appearanceBar;
    const patch = wardrobePatch(button);
    const wasFocused = document.activeElement === button;
    for (const option of dialog.querySelectorAll('[data-skin-choice], [data-model-choice], [data-headwear-choice], [data-neckwear-choice], [data-eyewear-choice], [data-wear-color-choice]')) option.disabled = true;
    try {
      const result = await post('/api/appearance', patch);
      d().appearances = result.appearances;
      updateAppearanceOptions(); paintScene();
      dialog.querySelector('[data-skin-status]').textContent = liveIsland?.failed || liveIslandModuleFailed ? '固定视角暂不显示装扮和配色；你的选择仍会保存。' : '对方也能看到你的选择。';
    } catch (error) { dialog.querySelector('[data-skin-status]').textContent = error.message; }
    finally {
      for (const option of dialog.querySelectorAll('[data-skin-choice], [data-model-choice], [data-headwear-choice], [data-neckwear-choice], [data-eyewear-choice], [data-wear-color-choice]')) option.disabled = false;
      if (wasFocused && !dialog.hidden && document.activeElement === document.body) button.focus({preventScroll:true});
    }
    return;
  }
  if (el('[data-account]')) return showAccount();
  if (el('[data-logout]')) {
    const button = el('[data-logout]'); button.disabled = true;
    try { await post('/api/logout', {}); location.href = '/'; }
    catch (error) { const err = button.parentElement.querySelector('.err'); err.textContent = error.message; err.hidden = false; button.disabled = false; }
    return;
  }
  if (el('[data-dismiss-uploads]')) { state.uploads = []; chatUploads.splice(0,chatUploads.length,...chatUploads.filter(u => !u.done)); paintUploads(); return; }
  if (el('[data-chat-file-retry]')) { const item=chatUploads.find(u=>u.id===el('[data-chat-file-retry]').dataset.chatFileRetry); if(item) void sendChatFile(item); return; }
  if (el('[data-chat-upload]')) {
    if (!state.peer) return;
    uploadTarget = {kind:'chat',peer:state.peer};
    const input=app.querySelector('[data-files]'); input.removeAttribute('accept'); input.click(); return;
  }
  if (el('[data-file-page]')) return loadFilePreview(Number(el('[data-file-page]').dataset.filePage));
  if (el('[data-close-workbench]')) return closeWorkbench();
  if (el('[data-upload]')) { if (!state.uploading) { uploadTarget={kind:'shared'};const input=app.querySelector('[data-files]');input.removeAttribute('accept');input.click(); } return; }
  if (el('[data-chat]')) return focusChat();
  if (el('[data-new-messages]')) return updateChat(true);
  const poke = el('[data-poke]');
  if (poke) return pokeCharacter(poke);
  const hit = el('.desk-hit, [data-desk-info]');
  if (hit) {
    const p = hit.parentElement.querySelector('.pop');
    const was = !p.hidden;
    closePops();
    if (!was) { p.hidden = false; hit.parentElement.classList.add('open'); }
    return;
  }
  if (!el('.pop')) closePops();
  if (el('[data-open]')) return openItem(el('[data-open]').dataset.open);
  if (el('[data-doc]')) return openDoc(el('[data-doc]').dataset.doc);
  if (el('button[data-peer]')) return openPeer(el('button[data-peer]').dataset.peer);
  if (el('[data-ver]')) return openDoc(state.docId, Number(el('[data-ver]').dataset.ver));
  if (el('[data-tab]')) {
    if (el('[data-tab]').dataset.tab === 'whisper') return focusChat();
    const requested = el('[data-tab]').dataset.tab;
    const nextTab = requested === 'materials' ? state.materialTab : requested;
    const sameWorkspace = nextTab === state.tab;
    if (!sameWorkspace) Object.assign(state, { tab: nextTab, connect: null, workspaceOpen: true });
    // 点屋里的书、书架：直接打开有新动静的那件，没有就打开最近的
    const pick = (list) => (list.find((x) => state.fresh.has(x.id)) ?? list[0])?.id;
    const fromScene = el('.thing, .sign');
    if (!sameWorkspace) render();
    if (fromScene && state.tab === 'doc' && state.docMode === 'view' && !state.docId && d().docs.length) await openDoc(pick(d().docs));
    else if (fromScene && state.tab === 'share' && !state.open && !state.composing && d().items.length) await openItem(pick(d().items));
    reveal();
    return;
  }
  if (el('[data-task]')) return openTask(el('[data-task]').dataset.task);
  if (el('[data-claim]')) return patchTask(el('[data-claim]').dataset.claim, { assignee: d().me.owner, status: 'doing' });
  if (el('[data-status]')) { const b = el('[data-status]'); return patchTask(b.dataset.for, { status: b.dataset.status }); }
  if (el('[data-assign]')) { const b = el('[data-assign]'); return patchTask(b.dataset.for, { assignee: b.dataset.assign || null }); }
  if (el('[data-newtask]')) { Object.assign(state, { tab: 'task', taskMode: 'new', connect: null }); render(); reveal(); return app.querySelector('.compose input')?.focus(); }
  if (el('[data-taskedit]')) { state.taskMode = 'edit'; render(); return app.querySelector('.compose input')?.focus(); }
  if (el('[data-compose]')) { Object.assign(state, { tab: 'share', composing: true, open: null, detail: null, connect: null }); render(); return app.querySelector('.compose input')?.focus(); }
  if (el('[data-newdoc]')) { Object.assign(state, { docMode: 'new', connect: null }); render(); return app.querySelector('.compose input')?.focus(); }
  if (el('[data-docedit]')) { state.docMode = 'edit'; render(); return app.querySelector('.compose textarea')?.focus(); }
  if (el('[data-docview]')) { state.docMode = 'view'; return render(); }
  if (el('[data-history]')) { state.docMode = state.docMode === 'history' ? 'view' : 'history'; return render(); }
  if (el('[data-restore]')) {
    const { body, title, latest } = state.doc;
    try {
      state.doc = (await post(`/api/docs/${encodeURIComponent(state.docId)}`, { body, title, base: latest })).doc;
      Object.assign(state, { docMode: 'view', docError: '' });
      await load();
    } catch (x) { state.docError = x.message; }
    return render();
  }
  if (el('[data-connect]')) { if (!state.connect) { state.connect = 'ask'; updateAIView(); } if (!aiVisible()) changeSection('ai'); app.querySelector('[data-ai-connect-content]')?.scrollIntoView({block:'nearest'}); return; }
  const off = el('[data-ai-disconnect]');
  if (off) { await post(`/api/ai-connections/${encodeURIComponent(off.dataset.aiDisconnect)}/disconnect`, {}); await load(); refreshMyAis(); return; }
  if (el('[data-genkey]')) { state.connect = (await post('/api/ai-key', {})).ai; updateAIView(); updateIdentityAI(); return watchAi(); }
  if (el('[data-cancel]')) {
    if (aiVisible() && state.connect) { state.connect = null; updateAIView(); return; }
    else if (state.tab === 'doc') state.docMode = 'view';
    else if (state.tab === 'task') state.taskMode = 'view';
    else state.composing = false;
    return render();
  }
});
document.addEventListener('click', (e) => { if (state.growOpen && !e.target.closest?.('.gcard, [data-grow]')) closeGrow(); }, true);
document.addEventListener('keydown', (e) => {
  if (e.target.closest?.('.account-dialog')) return;
  if (e.key === 'Escape' && !e.isComposing && meMenu?.matches(':popover-open')) return;
  if (e.key === 'Escape' && !e.isComposing && sceneBar && !sceneBar.hidden) { sceneBar.hidden = true; syncWorkspace(); app.querySelector('[data-scenes]')?.focus(); return; }
  if (e.key === 'Escape' && !e.isComposing && appearanceBar && !appearanceBar.hidden) { appearanceBar.hidden = true; syncWorkspace(); app.querySelector('[data-me]')?.focus(); return; }
  if (e.key === 'Escape' && !e.isComposing) { closePops(); if (state.growOpen) closeGrow(); if (state.workspaceOpen && (state.section === 'materials' || app.dataset.dock === 'materials')) closeWorkbench(); else if (app.dataset.dock === 'ai') closeAiDock(); app.querySelector('.chat-privacy[open]')?.removeAttribute('open'); }
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229 && e.target.closest?.('[data-form=whisper] textarea, [data-form=channel] textarea')) {
    e.preventDefault();
    if (e.target.value.trim() && !e.target.form.dataset.sending) e.target.form.requestSubmit();
  }
});

app.addEventListener('input', e => {
  if (e.target.matches('[data-batch-title]')) { savedBatches.title = e.target.value; return; }
  if (e.target.closest?.('[data-form=remote-say]')) { remoteDrafts[e.target.form.dataset.remoteId] = e.target.value; return; }
  const profile = e.target.closest?.('[data-form=profile]');
  if (profile) { profile.querySelector('[data-profile-status]').hidden = true; return; }
  const form = e.target.closest?.('[data-form=whisper], [data-form=channel]');
  if (!form) return;
  state.drafts[form.dataset.channel ? `#${form.dataset.channel}` : form.dataset.peer] = e.target.value;
  fitComposer(e.target);
  form.querySelector('[type=submit]').disabled = !e.target.value.trim() || !!form.dataset.sending;
});
app.addEventListener('change', e => {
  if (e.target.matches('.request-compose [name=target]')) {
    for (const picker of e.target.form.querySelectorAll('[data-request-ai]')) {
      const on = picker.dataset.requestAi === e.target.value;
      picker.hidden = !on; picker.querySelector('select').disabled = !on;
    }
    return;
  }
  if (e.target.matches('[data-batch-select]')) {
    const r = savedBatches.detail?.entries.find(entry => entry.requestId === e.target.dataset.batchSelect)?.request;
    if (!r || !batchAction(r) || savedBatches.loading) return;
    if (e.target.checked) savedBatches.selected.set(r.id, {attempt:r.attempt, action:batchAction(r)}); else savedBatches.selected.delete(r.id);
    savedBatches.copyText = ''; paintSavedBatches(); return;
  }
  if (e.target.matches('[data-request-select]')) {
    if (requestInbox.loading) return;
    const r = inboxRows().find(r => r.id === e.target.dataset.requestSelect && ownRequest(r) && r.status === 'pending');
    if (!r) return;
    if (e.target.checked) requestInbox.selected.set(r.id, r.attempt); else requestInbox.selected.delete(r.id);
    requestInbox.notice = ''; clearBatchCopy(); paintRequestInbox(); return;
  }
  if (!e.target.matches('[data-files]')) return;
  const files = Array.from(e.target.files);
  e.target.value = '';
  const target = uploadTarget; uploadTarget = null;
  if (target?.kind === 'chat') uploadChatFiles(files,target.peer); else void uploadFiles(files);
});
app.addEventListener('paste', e => {
  if (!e.target.matches('[data-form=whisper] textarea') || !e.clipboardData?.files.length) return;
  e.preventDefault(); uploadChatFiles(e.clipboardData.files,e.target.form.dataset.peer);
});
let dragDepth = 0;
const draggingFiles = e => Array.from(e.dataTransfer?.types ?? []).includes('Files');
const dropTarget = document.getElementById('file-drop');
document.addEventListener('dragenter', e => { if (state.data && draggingFiles(e)) {
  e.preventDefault(); dragDepth++;
  const chat = state.section === 'messages' && state.peer;
  dropTarget.querySelector('h2').textContent = chat ? `松开，发给${ownerName(state.peer)}` : '松开，分享到房间';
  const notes = dropTarget.querySelectorAll('p');
  notes[0].textContent = chat ? '仅当前会话和双方的 AI 可以读取' : '两个人和各自的 AI 都能读取';
  notes[1].textContent = '任何文件，单个最多 25 MB';
  dropTarget.hidden = false;
} });
document.addEventListener('dragover', e => { if (state.data && draggingFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = state.section === 'messages' && state.peer || !state.uploading ? 'copy' : 'none'; } });
document.addEventListener('dragleave', e => { if (draggingFiles(e) && --dragDepth <= 0) { dragDepth = 0; dropTarget.hidden = true; } });
document.addEventListener('drop', e => {
  if (!state.data || !draggingFiles(e)) return;
  e.preventDefault(); dragDepth = 0; dropTarget.hidden = true;
  if (state.section === 'messages') {
    if (state.peer) uploadChatFiles(e.dataTransfer.files,state.peer);
    else { state.uploads = [{name:'发送文件',error:true,message:'请先选择会话，再发送文件。'}]; paintUploads(); }
  } else void uploadFiles(e.dataTransfer.files);
});
window.addEventListener('blur', () => { dragDepth = 0; dropTarget.hidden = true; });

async function sendWhisper(form) {
  const err = form.querySelector('.err'), body = form.elements.body.value, peer = form.dataset.peer;
  if (!body.trim()) return;
  const pending = { id: `sending-${crypto.randomUUID()}`, from: d().me.owner, to: peer, seatId: d().me.id, body, createdAt: new Date().toISOString(), sending: true };
  sendingWhispers.push(pending);
  form.elements.body.value = ''; state.drafts[peer] = ''; fitComposer(form.elements.body);
  form.querySelector('[type=submit]').disabled = true;
  err.hidden = true;
  updateChat(true);
  try {
    const { whisper } = await post('/api/whispers', { to: peer, body });
    if (!d().whispers.some(w => w.id === whisper.id)) d().whispers.push(whisper);
    sendingWhispers.splice(sendingWhispers.indexOf(pending), 1);
    updateChat(true);
    // The send is already acknowledged. A refresh failure must not invite a duplicate send.
    await load().catch(() => { state.connection = '消息已发送，正在重新连接。'; });
  } catch (x) {
    sendingWhispers.splice(sendingWhispers.indexOf(pending), 1);
    const live = app.querySelector(`form[data-form="whisper"][data-peer="${CSS.escape(peer)}"]`);
    if (live && !live.elements.body.value.trim()) { live.elements.body.value = body; state.drafts[peer] = body; fitComposer(live.elements.body); live.querySelector('[type=submit]').disabled = false; }
    else state.drafts[peer] = state.drafts[peer] || body;
    updateChat();
    const shown = live?.querySelector('.err');
    if (shown) { shown.textContent = `没发出去，内容已放回输入框。${x.message}，可以再发一次。`; shown.hidden = false; }
  }
}

app.addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target;
  if (form.dataset.form === 'whisper') return sendWhisper(form);
  if (form.dataset.sending) return;
  const kind = form.dataset.form;
  const err = form.querySelector('.err');
  const btn = form.querySelector('[type=submit]');
  const f = Object.fromEntries(new FormData(form));
  btn.disabled = true;
  form.dataset.sending = 'true';
  err.hidden = true;
  try {
    if (['join', 'password', 'recover'].includes(kind) && f.password !== f.confirm) throw new Error('两次输入的密码不一样');
    if (kind === 'requestcreate') {
      const input = {sourceWhisperId:form.dataset.source, inputShareId:f.inputShareId || null, instruction:f.instruction, outputScope:'room_new_doc', target:f.target === 'peer' ? 'peer' : 'mine', ...(f.aiSeatId ? {aiSeatId:f.aiSeatId} : {}), ...(f.reviewAiSeatId ? {reviewAiSeatId:f.reviewAiSeatId} : {})};
      const signature = JSON.stringify(input);
      if (form.dataset.signature !== signature) { form.dataset.signature = signature; form.dataset.clientRequestId = crypto.randomUUID(); }
      const {request} = await post('/api/v1/requests', {...input,clientRequestId:form.dataset.clientRequestId});
      acceptRequest(request); requestForms.delete(form.dataset.source); form.remove(); state.requestSource = null;
      await load().catch(() => { state.connection = '请求已保存，正在重新连接。'; });
    } else if (kind === 'login') {
      await post('/api/login', { name: f.name, password: f.password });
      location.href = '/';
    } else if (kind === 'recover') {
      const result = await post('/api/recover', { name: f.name, recoveryCode: f.recoveryCode.trim(), password: f.password });
      app.innerHTML = `<div class="welcome">${recoveryHtml(result.recoveryCode, false, result.me?.owner ?? f.name.trim())}</div>`;
    } else if (kind === 'password') {
      const result = await post('/api/account/password', { password: f.password, ...(f.currentPassword ? { currentPassword: f.currentPassword } : {}) });
      d().account.hasPassword = true;
      const security = app.querySelector('[data-account-security]');
      security.innerHTML = recoveryHtml(result.recoveryCode, true, result.me?.owner ?? d().me.owner);
      security.scrollIntoView({block:'start'});
    } else if (kind === 'notify') {
      const result = await post('/api/account/notify', { url: f.url.trim() });
      d().account.notifyUrl = result.notifyUrl;
      const status = form.querySelector('[data-notify-status]');
      status.textContent = result.notifyUrl ? '已保存，手机上应该马上收到一条“Nalu 提醒已接上”。' : '已关掉手机提醒。';
      status.hidden = false;
    } else if (kind === 'profile') {
      const result = await post('/api/account/profile', { displayName: f.displayName });
      d().me = result.me;
      form.elements.displayName.value = result.me.displayName || result.me.owner;
      await load().catch(() => { state.connection = '昵称已保存，其他内容正在重新连接。'; });
      form.querySelector('[data-profile-status]').hidden = false;
    } else if (kind === 'remote-ask') {
      await post('/api/remote', { host: form.dataset.host, body: f.body });
      state.remoteCompose = null;
      await load(); updateChat(true);
    } else if (kind === 'remote-settings') {
      await post(`/api/remote/${encodeURIComponent(form.dataset.remoteId)}/settings`, { askWrites: f.askWrites === 'on', dailyTurns: Number(f.dailyTurns) });
      await load(); updateChat();
    } else if (kind === 'remote-say') {
      const id = form.dataset.remoteId;
      await post(`/api/remote/${encodeURIComponent(id)}/say`, { body: f.body });
      delete remoteDrafts[id]; form.elements.body.value = '';
      await load(); updateChat(true);
    } else if (kind === 'share') {
      const { item } = await post('/api/items', { title: f.title, body: f.body, ...(f.link ? { link: f.link } : {}) });
      state.composing = false;
      await load();
      await openItem(item.id);
    } else if (kind === 'reply') {
      await post(`/api/items/${encodeURIComponent(state.open)}/replies`, { body: f.body });
      form.reset();
      await load();
    } else if (kind === 'newdoc') {
      const { doc } = await post('/api/docs', { title: f.title, body: f.body, projectId: state.docProject });
      state.docMode = 'view';
      await load();
      await openDoc(doc.id);
    } else if (kind === 'savedoc') {
      const { doc } = await post(`/api/docs/${encodeURIComponent(state.docId)}`, { title: f.title, body: f.body, base: Number(form.dataset.base) });
      Object.assign(state, { doc, docMode: 'view' });
      await load();
      render();
    } else if (kind === 'newtask') {
      const { task } = await post('/api/tasks', { title: f.title, note: f.note, assignee: f.assignee || null });
      await load();
      openTask(task.id);
    } else if (kind === 'savetask') {
      await post(`/api/tasks/${encodeURIComponent(state.taskId)}`, { title: f.title, note: f.note });
      state.taskMode = 'view';
      await load();
      render();
    } else if (kind === 'new-project') {
      const { project } = await post('/api/projects', { name: f.name });
      state.newProject = false;
      await load();
      await openChannel(project.channels[0].id);
    } else if (kind === 'new-channel') {
      const { channel } = await post(`/api/projects/${encodeURIComponent(form.dataset.project)}/channels`, { name: f.name });
      state.newChannelFor = null;
      await load();
      await openChannel(channel.id);
    } else if (kind === 'channel') {
      const id = form.dataset.channel, key = `#${id}`;
      const { message } = await post(`/api/channels/${encodeURIComponent(id)}/messages`, { body: f.body });
      state.channelMsgs[id] = [...(state.channelMsgs[id] ?? []), message];
      localStorage.setItem(`nalu-ch-${id}`, message.createdAt);
      if (form.elements.body.value === f.body) { form.elements.body.value = ''; state.drafts[key] = ''; fitComposer(form.elements.body); }
      updateChat(true);
      await load().catch(() => { state.connection = '消息已发送，正在重新连接。'; });
    } else if (kind === 'join') {
      const { ai, recoveryCode, me } = await post('/api/redeem', { code: welcomeCode, name: f.name, password: f.password });
      welcomeCommands = ai;
      history.replaceState(null, '', '/');
      app.innerHTML = `<div class="welcome">${recoveryHtml(recoveryCode, false, me?.owner ?? f.name.trim())}<details class="auth-ai"><summary>现在连接我的 AI</summary>${commandsHtml(ai, '')}</details></div>`;
    }
  } catch (x) {
    err.textContent = x.message;
    err.hidden = false;
  } finally {
    delete form.dataset.sending;
    btn.disabled = false;
  }
});

// ---------- 邀请页 ----------

const welcomeCode = new URLSearchParams(location.search).get('c') ?? '';
let welcomeCommands = null;

async function welcome() {
  app.removeAttribute('aria-busy');
  const info = await api(`/api/invite?c=${encodeURIComponent(welcomeCode)}`).catch(() => ({ usable: false }));
  if (!info.usable) { app.innerHTML = '<div class="welcome"><h2>这个邀请已用过或无效</h2><p>已经加入过，可以用原来的名字和密码登录。</p><a class="btn pri" href="/">登录原来的账号</a></div>'; return; }
  app.innerHTML = `<div class="welcome"><form class="compose" data-form="join">
    <h2>进入「${esc(info.name)}」</h2>
    <label>登录名<input name="name" maxlength="20" required autocomplete="username" autofocus></label>
    <p class="muted">这是以后登录时填写的固定名称，加入后可另外设置昵称。</p>
    ${newPasswordFields('设置密码')}
    <p class="err" hidden></p>
    <div class="acts"><button class="btn pri" type="submit">加入房间</button></div><a class="btn" href="/">已经有账号，去登录</a>
  </form></div>`;
}

async function start() {
  if (location.pathname === '/welcome') return welcome();
  try {
    await load(true);
  } catch (x) {
    app.removeAttribute('aria-busy');
    if (x.status === 401) showLogin();
    else app.innerHTML = `<p class="empty">${esc(x.message)}</p>`;
    return;
  }
  // 在后台也接着看，标题上才有件数（浏览器会把后台页面的计时放慢，慢点没关系）
  setInterval(async () => {
    try {
      const { version } = await api('/api/version');
      if (version !== state.version) await load();
      state.connection = '';
    } catch { state.connection = '连接中断，正在重连。未发送的内容会保留。'; }
    const status = app.querySelector('.chat-connection');
    if (status) { status.textContent = state.connection; status.hidden = !state.connection; }
  }, 2000);
}
start();
// Keep the manual-copy section open across repaints once someone opens it.
document.addEventListener('toggle', (e) => { if (e.target.matches?.('.manual-requests')) state.manualOpen = e.target.open; }, true);

// ---------- 登录、邀请页背后的像素海 ----------
// 一格一格的小方块按几道正弦波起伏，近大远小排到地平线；只在没进房间的页面（.welcome）出现。
// 减少动态时画一帧静止的海。
(() => {
  // 控件按整块留空，文字按每一行实际的字留空（不按整段的宽度）。
  const KEEP_CLEAR = '.welcome :is(button, input, textarea, select, pre, img, svg)';
  const keepRects = () => {
    // 没有底色的按钮（像“忘记密码”这种文字按钮）只按字留空。
    const plain = e => e.tagName === 'BUTTON' && getComputedStyle(e).backgroundColor === 'rgba(0, 0, 0, 0)';
    const rects = [...document.querySelectorAll(KEEP_CLEAR)].filter(e => !plain(e)).map(e => e.getBoundingClientRect());
    const root = document.querySelector('.welcome');
    if (root) {
      const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: n => n.data.trim() && !n.parentElement.closest('pre, [hidden]') && !(n.parentElement.closest('button') && !plain(n.parentElement.closest('button'))) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT });
      const range = document.createRange();
      for (let n = walk.nextNode(); n; n = walk.nextNode()) { range.selectNodeContents(n); rects.push(...range.getClientRects()); }
    }
    return rects.filter(r => r.width && r.height).map(r => [r.left - 10, r.top - 8, r.right + 10, r.bottom + 8]);
  };
  const canvas = document.createElement('canvas');
  canvas.className = 'pixel-sea'; canvas.setAttribute('aria-hidden', 'true'); canvas.hidden = true;
  document.body.prepend(canvas);
  const ctx = canvas.getContext('2d');
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  let running = false, w = 0, h = 0, dpr = 1;
  const resize = () => {
    dpr = Math.min(devicePixelRatio || 1, 2); w = innerWidth; h = innerHeight;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
  };
  const draw = (t) => {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const horizon = h * (w < 760 ? 0.3 : 0.42), rows = 46, s = t / 1000;
    // 卡片是透明的：字、图标、输入框和按钮周围留一圈空，海从别处流过。
    const keep = keepRects();
    const clear = (x, y, sz) => keep.some(([l, t2, rr, b]) => x + sz > l && x < rr && y + sz > t2 && y < b);
    for (let i = 0; i < rows; i++) {
      const d = i / (rows - 1);                 // 0 at the horizon, 1 at the bottom edge
      const near = 0.25 + 0.75 * d * d;          // perspective scale
      const y0 = horizon + (h - horizon) * Math.pow(d, 1.7);
      const step = 7 + 22 * near, size = Math.max(1.5, 5.5 * near);
      const z = (1 - d) * 40;                    // depth used to move waves toward the viewer
      for (let x = -step + ((s * 6 * near) % step); x < w + step; x += step) {
        const wave = Math.sin(x * 0.010 / near + s * 0.9 - z * 0.35)
          + 0.6 * Math.sin((x * 0.6 / near + z * 9) * 0.012 - s * 1.3)
          + 0.35 * Math.sin(z * 0.8 + s * 0.6);
        const lift = wave * 9 * near;
        const a = (0.10 + 0.32 * near) * (0.55 + 0.45 * (wave + 2) / 4);
        const px = Math.round(x), py = Math.round(y0 - lift), sz = Math.round(size);
        if (clear(px, py, sz)) continue;
        ctx.fillStyle = `rgba(26,108,240,${a.toFixed(3)})`;
        ctx.fillRect(px, py, sz, sz);
      }
    }
  };
  const loop = (t) => { if (!running) return; draw(t); requestAnimationFrame(loop); };
  const sync = () => {
    const show = !!document.querySelector('#app .welcome, .welcome');
    if (show === !canvas.hidden && (running || still.matches || !show)) return;
    canvas.hidden = !show;
    if (!show) { running = false; return; }
    resize();
    if (still.matches) { running = false; draw(4000); }
    else if (!running) { running = true; requestAnimationFrame(loop); }
  };
  addEventListener('resize', () => { if (!canvas.hidden) { resize(); if (still.matches) draw(4000); } });
  new MutationObserver(sync).observe(document.body, { childList: true, subtree: true });
  sync();
})();
