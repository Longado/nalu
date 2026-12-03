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
import { t, tServer, lang, locale, langToggleHtml } from './i18n.js';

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
const STATUS = { todo: t('要做'), doing: t('在做'), done: t('做完了') };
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
  connect: null, // 连接 AI 卡片：null | 'pairing' | 命令
  requestSource: null, requestId: null,
};

const api = async (path, init) => {
  const r = await fetch(path, init && { ...init, headers: { 'content-type': 'application/json' } });
  const body = await r.json().catch(() => ({}));
  const message = body.error?.message || body.error;
  if (!r.ok) throw Object.assign(new Error(message ? tServer(message) : t('出错了（{status}）', { status: r.status })), { status: r.status });
  return body;
};
const post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body) });

const day = (iso) => new Date(iso).toLocaleDateString(locale, { month: 'numeric', day: 'numeric' });
const clock = (iso) => new Date(iso).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
const time = (iso) => new Date(iso).toDateString() === new Date().toDateString() ? clock(iso) : `${day(iso)} ${clock(iso)}`;

// ---------- 人、颜色 ----------

const d = () => state.data;
const ownerIndex = (owner) => Math.max(0, d().people.indexOf(owner));
const tone = (owner) => TONES[ownerIndex(owner) % TONES.length];
// 一个人可以连好几个 AI；对外按人算，用最近来过的那个代表他的 AI。
const aisOf = (owner, seats = d().seats) => seats.filter(s => s.kind === 'ai' && s.owner === owner).sort((a, b) => (b.lastSeen ?? '').localeCompare(a.lastSeen ?? ''));
const aiTitle = s => s?.aiName || s?.label || 'AI';
// A second AI reads the result and says whether it holds up; the person decides what to do with that.
const reviewerName = r => aiTitle(seatById(r.review?.aiSeatId));
const reviewAskedMe = r => r.status === 'done' && r.review && !r.review.acceptedAt && r.review.owner === d().me.owner;
const reviewAskButtons = r => `<button class="btn sm pri" type="button" data-request-action="review-accept" data-request-id="${esc(r.id)}">${t('让我的 AI 审')}</button><button class="btn sm" type="button" data-request-action="review-decline" data-request-id="${esc(r.id)}">${t('不审')}</button>`;
const reviewNote = r => !r.review || r.status !== 'done' ? '' : !r.review.acceptedAt ? (reviewAskedMe(r) ? t('{owner}想请你的 {ai} 审这份结果', { owner: ownerName(r.requestedBy), ai: reviewerName(r) }) : t('等{owner}同意让 {ai} 来审', { owner: ownerName(r.review.owner), ai: reviewerName(r) })) : r.review.state === 'waiting' ? t('等 {ai} 审阅', { ai: reviewerName(r) }) : r.review.verdict === 'ok' ? t('{ai} 审过：可以用', { ai: reviewerName(r) }) : t('{ai} 提了修改意见', { ai: reviewerName(r) });
const reviseButton = (r, pri = true) => ownRequest(r) && r.status === 'done' && r.review?.state === 'done' ? `<button class="btn sm${pri ? ' pri' : ''}" type="button" data-request-action="revise" data-request-id="${esc(r.id)}">${t('按意见再改')}</button>` : '';
const aiPerOwner = () => [...new Set(d().seats.filter(s => s.kind === 'ai').map(s => s.owner))].map(o => aisOf(o)[0]);
const seatById = (id) => d().seats.find((s) => s.id === id) ?? d().authors?.find((s) => s.id === id);
const ownerName = owner => {
  const person = d().seats.find(s => s.owner === owner && s.kind === 'human') ?? d().authors?.find(s => s.owner === owner && s.kind === 'human');
  return person?.displayName || person?.owner || owner;
};
// The server names an unlabelled AI “阿遥的 AI”; build the name here so it follows the page language.
const seatName = (s) => s?.kind === 'ai' ? (aiTitle(s) !== 'AI' ? t('{owner}的 {ai}', { owner: ownerName(s.owner), ai: aiTitle(s) }) : t('{owner}的 AI', { owner: ownerName(s.owner) })) : s?.name ?? '?';
const byline = (seatId) => { const s = seatById(seatId); return `<i class="tone ${tone(s?.owner)}"></i>${esc(seatName(s))}`; };
const others = () => d().people.filter((p) => p !== d().me.owner);

function presence(owner) {
  const online = owner === d().me.owner ? true : ballClient?.connected && ballClient.payload ? ballClient.payload.online.includes(owner) : null;
  const lastSeen = d().seats.find(s => s.kind === 'human' && s.owner === owner)?.lastSeen;
  const label = online === true ? t('在') : online === false ? (lastSeen ? t('不在，{time}来过', { time: time(lastSeen) }) : t('不在')) : '';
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
  const who = (seatId) => `<i class="tone ${tone(seatById(seatId)?.owner)}"></i>${esc(seatName(seatById(seatId)))}`;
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
const dateOf = (iso) => new Date(iso).toLocaleDateString(locale, { month: 'long', day: 'numeric' });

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

// The 3D room (island, looks, scenes, ball, harbor) is hidden for now: Nalu leads with chat, AIs and files.
// Its code stays; set ROOM_HIDDEN to false to bring the tab back.
const ROOM_HIDDEN = true;
const SECTIONS = [['messages', t('消息'), 'message-circle'], ['ai', 'AI', 'bot'], ['materials', t('资料'), 'files'], ['room', t('房间'), 'island']].filter(([key]) => !(ROOM_HIDDEN && key === 'room'));

// Each kind of AI has its own pixel sprite (room/scenes/pixel_characters.py); the owner's sea creature sits in the corner, so it stays clear whose AI it is.
const CHARACTERS = { 'Claude Code': 'keeper', Codex: 'shipwright', Grok: 'stargazer' };
const MORE_CHARACTERS = [[/gemini/i, 'kite'], [/kimi|moonshot/i, 'lantern'], [/cursor/i, 'compass'], [/openclaw/i, 'anchor']];
const characterOf = seat => CHARACTERS[seat?.label ?? ''] ?? MORE_CHARACTERS.find(([name]) => name.test(seat?.label ?? ''))?.[1] ?? 'courier';

// People are pixel sea creatures: the one they picked in 我的身份, else one from their name (server: room.avatars()).
const AVATAR_NAMES = { octopus: '章鱼', crab: '螃蟹', jellyfish: '水母', seagull: '海鸥', whale: '鲸鱼', turtle: '海龟', pufferfish: '河豚', seal: '海豹', clownfish: '小丑鱼', starfish: '海星', hermit: '寄居蟹', penguin: '企鹅', manta: '魔鬼鱼', seahorse: '海马', shark: '鲨鱼', squid: '鱿鱼' };
function avatarOf(owner) {
  if (d().avatars?.[owner]) return d().avatars[owner];
  const choices = d().avatarChoices?.length ? d().avatarChoices : Object.keys(AVATAR_NAMES);
  let h = 0x811c9dc5; // same hash as defaultAvatar in room/store.ts, for authors who have left
  for (let i = 0; i < owner.length; i++) h = Math.imul(h ^ owner.charCodeAt(i), 0x01000193) >>> 0;
  return choices[h % choices.length];
}
const personHtml = owner => `<img class="im-person" data-avatar-owner="${esc(owner)}" src="/avatars/${avatarOf(owner)}.svg" alt="">`;

/** `ai` is the AI seat (or true for "this owner's AI"); people get their sea creature. */
function avatarHtml(owner, ai = false) {
  if (!ai) return `<span class="im-avatar im-avatar-person" aria-hidden="true">${personHtml(owner)}</span>`;
  const seat = ai === true ? aisOf(owner)[0] : ai;
  return `<span class="im-avatar im-avatar-character" aria-hidden="true"><img class="im-character" src="/characters/${characterOf(seat)}.svg" alt=""><span class="im-avatar-owner">${personHtml(owner)}</span></span>`;
}

function railHtml() {
  return `<nav class="im-rail" aria-label="${t('主导航')}"><span class="im-rail-mark" aria-hidden="true">${brandMark()}</span><div class="im-nav">${SECTIONS.map(([key, label, symbol]) => `<button class="im-nav-button" type="button" data-section="${key}" aria-label="${label}" aria-current="${state.section === key ? 'page' : 'false'}" title="${label}">${icon(symbol)}<span>${label}</span></button>`).join('')}<button class="im-nav-button" type="button" data-open-memory aria-label="${t('记忆')}" title="${t('记忆')}">${icon('notebook-pen')}<span>${t('记忆')}</span></button></div><button class="im-profile" type="button" data-me popovertarget="me-menu" aria-label="${t('我')}" title="${t('我')}">${avatarHtml(d().me.owner)}</button></nav>`;
}

function sidebarHtml() {
  return `<aside class="im-sidebar" aria-label="${t('会话与栏目')}"><section class="im-context" data-context="messages"><h2>${t('消息')}</h2><div class="im-filters" aria-label="${t('消息筛选')}"><button type="button" data-message-filter="all" aria-pressed="${state.messageFilter === 'all'}">${t('全部')}</button><button type="button" data-message-filter="unread" aria-pressed="${state.messageFilter === 'unread'}">${t('未读')}</button></div><div class="im-peer-list">${whisperList()}</div></section><section class="im-context" data-context="ai" hidden><h2>AI</h2><div class="im-ai-list">${aiListHtml()}</div></section><section class="im-context" data-context="materials" hidden><h2>${t('共同资料')}</h2><nav class="im-material-nav" aria-label="${t('资料栏目')}">${[['share', t('分享'), 'files'], ['doc', t('文档'), 'notebook-pen'], ['task', t('事项'), 'list-checks']].map(([key, name, symbol]) => `<button type="button" data-tab="${key}" aria-current="${state.tab === key ? 'page' : 'false'}">${icon(symbol)}<span>${name}</span><span class="im-count">${key === 'share' ? d().items.length : key === 'doc' ? d().docs.length : d().tasks.filter(t => t.status !== 'done').length}</span></button>`).join('')}</nav></section><section class="im-context" data-context="room" hidden><h2>房间</h2><nav class="im-room-nav" aria-label="房间操作"><button type="button" data-skins aria-label="更换外观">${icon('user-round')}<span>外观</span></button><button type="button" data-scenes aria-label="更换场景">${icon('island')}<span>场景</span></button><button type="button" data-ball-toggle>${icon('ball')}<span>一起玩</span></button><a href="/harbor?t=dusk" target="nalu-harbor">${icon('notebook-pen')}<span>去码头漫步</span></a></nav><div class="im-room-people">${d().people.map(owner => `<div>${avatarHtml(owner)}<span><strong>${esc(ownerName(owner))}</strong>${presence(owner)}</span></div>`).join('')}</div></section></aside>`;
}

// Two layers everywhere: each person, then the AIs that person brought. Only AIs that have
// actually shown up are listed; a key that was made but never used is nobody's business.
const peopleFirstMe = () => [d().me.owner, ...d().people.filter(p => p !== d().me.owner)];
const shownAis = owner => aisOf(owner).filter(s => s.lastSeen);
const aiStatus = s => s.doing && s.doingAt && Date.now() - Date.parse(s.doingAt) < DOING_FRESH ? esc(s.doing) : t('最近来过 {time}', { time: time(s.lastSeen) });
function aiListHtml() {
  return `<div class="ai-tree">${peopleFirstMe().map(owner => `<section class="ai-tree-person"><header>${avatarHtml(owner)}<strong>${esc(ownerName(owner))}</strong>${owner === d().me.owner ? `<small>${t('你')}</small>` : ''}</header>${shownAis(owner).length ? `<ul>${shownAis(owner).map(s => `<li class="im-ai-person">${avatarHtml(owner, s)}<span><strong>${esc(aiTitle(s))}</strong><small>${s.verifiedAt ? `${t('已核实')} · ` : ''}${aiStatus(s)}</small></span>${owner === d().me.owner ? `<button class="btn sm" type="button" data-ai-verify="${esc(s.id)}" data-verified="${s.verifiedAt ? '1' : ''}" title="${s.verifiedAt ? t('取消核实后，它记下的“你说过的话”要你一条条确认') : t('核实一次：它记下的“你说过的话”（之前的和以后的）都算你确认过')}">${s.verifiedAt ? t('取消核实') : t('核实')}</button><button class="btn sm" type="button" data-ai-rename="${esc(s.id)}" data-ai-name="${esc(s.aiName ?? '')}" aria-label="${t('给 {ai} 改名', { ai: esc(aiTitle(s)) })}">${t('改名')}</button><button class="btn sm danger" type="button" data-ai-disconnect="${esc(s.id)}" aria-label="${t('断开 {ai}', { ai: esc(aiTitle(s)) })}">${t('断开')}</button>` : ''}</li>`).join('')}</ul>` : `<p class="ai-tree-none">${t('还没接 AI')}</p>`}</section>`).join('')}</div>`;
}

const connectLabel = () => everConnected() ? t('再接一个 AI') : t('接入 AI');
function aiViewHtml() {
  return `<section class="ai-view" aria-label="AI" hidden><header class="view-head"><h2>AI</h2><button class="btn" type="button" data-connect>${connectLabel()}</button><button class="btn icon-button" type="button" data-ai-full aria-label="${t('全屏')}" title="${t('全屏')}">${icon('maximize-2')}</button><button class="btn icon-button" type="button" data-ai-close aria-label="${t('关闭')}" title="${t('收起（Esc）')}">${icon('x')}</button></header><div class="ai-content"><section class="ai-connection" data-ai-connect-content ${state.connect ? '' : 'hidden'}>${state.connect ? connectPane() : ''}</section><div class="ai-seats" aria-label="${t('房间里的 AI')}">${aiSeatsHtml()}</div><section class="request-list" data-ai-requests aria-label="${t('交给 AI 的事')}">${myRequestsHtml()}</section></div></section>`;
}

// Phones have no sidebar here, so the same people → AIs list sits on top as one row of faces.
function aiSeatsHtml() {
  return peopleFirstMe().filter(owner => shownAis(owner).length).map(owner => `<span class="ai-seat-group" title="${esc(ownerName(owner))}">${shownAis(owner).map(s => `<span class="ai-seat" title="${esc(seatName(s))}">${avatarHtml(owner, s)}</span>`).join('')}</span>`).join('');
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
  const incoming = !ROOM_HIDDEN && state.section !== 'room' && game?.phase === 'waiting' && game.players[1] === d().me.owner;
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
function hideWorkbench() {
  if (!state.workspaceOpen) return;
  state.workspaceOpen = false;
  app.querySelector('.tabs').outerHTML = tabsHtml();
}
/** 「我的 AI」开在聊天旁边。 */
function openAiDock() {
  hideWorkbench();
  state.aiDock = true;
  syncSection(); syncWorkspace();
}
function closeAiDock() {
  state.aiDock = false;
  syncSection(); syncWorkspace();
  app.querySelector('.chat-panel textarea')?.focus({ preventScroll: true });
}

function changeSection(section) {
  if (ROOM_HIDDEN && section === 'room') section = 'messages';
  state.section = section;
  if (section === 'materials') state.workspaceOpen = true;
  if (section === 'messages' && (state.peer || state.channel)) state.mobileThread = true;
  syncSection();
  syncWorkspace();
  if (section === 'room') attachLiveIsland();
  if (section === 'messages') markSeen().catch(() => { state.unreadPending = true; });
}

function attachMeMenu() {
  if (meMenu) return;
  meMenu = document.createElement('div'); meMenu.id = 'me-menu'; meMenu.popover = 'auto'; meMenu.className = 'me-menu';
  meMenu.innerHTML = `${ROOM_HIDDEN ? '' : '<button type="button" data-skins>外观</button>'}<button type="button" data-invites>${t('邀请朋友')}</button><button type="button" data-account>${t('设置')}</button><button type="button" data-logout>${t('退出登录')}</button><p class="err" role="alert" hidden></p>${langToggleHtml('me-lang')}`;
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

const assigneeText = (task) => task.status === 'done' ? t('{name} 做完的', { name: esc(seatName(seatById(task.updatedBy))) }) : task.assignee ? t('{name} 来做', { name: esc(ownerName(task.assignee)) }) : t('谁都可以接');

function taskRow(task) {
  const done = task.status === 'done';
  return `<li class="task${done ? ' done' : ''}">
    <button type="button" class="chk s-${task.status}" data-status="${done ? 'todo' : 'done'}" data-for="${esc(task.id)}" aria-label="${done ? t('标回没做完：{title}', { title: esc(task.title) }) : t('标成做完了：{title}', { title: esc(task.title) })}"></button>
    <button type="button" class="row${state.taskId === task.id ? ' on' : ''}" data-task="${esc(task.id)}">
      <span class="row-t">${state.fresh.has(task.id) ? `<i class="dot" aria-label="${t('有新动静')}"></i>` : ''}${esc(task.title)}</span>
      <span class="row-m">${task.status === 'doing' ? `<em class="doing">${t('在做')}</em>` : ''}<span>${assigneeText(task)}</span><span>${time(task.updatedAt)}</span></span>
    </button>
    ${!task.assignee && !done ? `<button type="button" class="btn sm claim" data-claim="${esc(task.id)}">${t('我来')}</button>` : ''}
  </li>`;
}

function taskList() {
  const add = `<button class="btn pri sm" type="button" data-newtask>${t('新事项')}</button>`;
  const open = d().tasks.filter((t) => t.status !== 'done');
  const done = d().tasks.filter((t) => t.status === 'done');
  if (!d().tasks.length) return `<div class="list-h">${add}</div><p class="empty">${t('还没有事项。两个人和 AI 都能加，可以指定谁来做。')}</p>`;
  return `<div class="list-h">${add}</div>
    ${open.length ? `<ol class="feed">${open.map(taskRow).join('')}</ol>` : `<p class="muted pad">${t('都做完了')}</p>`}
    ${done.length ? `<h3 class="list-sub">${t('做完了')}</h3><ol class="feed">${done.map(taskRow).join('')}</ol>` : ''}`;
}

/** 负责人：谁都可以，或房间里某个人；单选按钮组。 */
function assigneeField(current) {
  const opt = (value, label) => `<label class="seg-o"><input type="radio" name="assignee" value="${esc(value)}"${(current ?? '') === value ? ' checked' : ''}><span>${label}</span></label>`;
  return `<fieldset class="seg"><legend>${t('谁来做')}</legend>${opt('', t('谁都可以'))}${d().people.map((p) => opt(p, esc(ownerName(p)))).join('')}</fieldset>`;
}

function taskPane() {
  if (state.taskMode === 'new') {
    return `<form class="compose" data-form="newtask">
      <h2>${t('新事项')}</h2>
      <label>${t('要做什么')}<input name="title" maxlength="120" required autocomplete="off"></label>
      <label>${t('备注')}<textarea name="note" maxlength="2000" rows="4" placeholder="${t('可不填')}"></textarea></label>
      ${assigneeField(null)}
      <p class="err" hidden></p>
      <div class="acts"><button class="btn pri" type="submit">${t('加上')}</button><button class="btn" type="button" data-cancel>${t('取消')}</button></div>
    </form>`;
  }
  const task = d().tasks.find((x) => x.id === state.taskId);
  if (!task) return `<p class="empty">${t('点一件事项来看')}</p>`;
  if (state.taskMode === 'edit') {
    return `<form class="compose" data-form="savetask">
      <label>${t('要做什么')}<input name="title" maxlength="120" required autocomplete="off" value="${esc(task.title)}"></label>
      <label>${t('备注')}<textarea name="note" maxlength="2000" rows="6">${esc(task.note ?? '')}</textarea></label>
      <p class="err" hidden></p>
      <div class="acts"><button class="btn pri" type="submit">${t('保存')}</button><button class="btn" type="button" data-cancel>${t('取消')}</button></div>
    </form>`;
  }
  const seg = (key, options, current) => `<div class="seg" role="group" aria-label="${key === 'status' ? t('进度') : t('谁来做')}">${options.map(([value, label]) => `<button type="button" class="seg-o" data-${key}="${esc(value)}" data-for="${esc(task.id)}" aria-pressed="${current === value}"><span>${label}</span></button>`).join('')}</div>`;
  return `<article class="reader">
    <h2>${esc(task.title)}</h2>
    <p class="row-m">${byline(task.createdBy)}<span>${t('{time} 加的', { time: time(task.createdAt) })}</span>${task.updatedAt !== task.createdAt ? `<span>${t('{name} {time} 改过', { name: esc(seatName(seatById(task.updatedBy))), time: time(task.updatedAt) })}</span>` : ''}</p>
    <div class="task-ctl">
      ${seg('status', Object.entries(STATUS), task.status)}
      ${seg('assign', [['', t('谁都可以')], ...d().people.map((p) => [p, esc(ownerName(p))])], task.assignee ?? '')}
    </div>
    ${state.taskError ? `<p class="err">${esc(state.taskError)}</p>` : ''}
    <div class="body">${task.note ? esc(task.note) : `<span class="muted">${t('没有备注')}</span>`}</div>
    <div class="acts doc-acts"><button class="btn sm" type="button" data-taskedit>${t('改标题和备注')}</button></div>
  </article>`;
}

// ---------- 分享 ----------

function shareList() {
  const add = `<button class="btn sm" type="button" data-compose>${t('写一条')}</button><button class="btn pri sm" type="button" data-upload>${t('添加')}</button>`;
  if (!d().items.length) return `<div class="list-h">${add}</div><p class="empty">${t('把文件拖进房间，或写下想分享的内容。')}</p>`;
  return `<div class="list-h">${add}</div><ol class="feed">${d().items.map((it) => `<li><button type="button" class="row${state.open === it.id ? ' on' : ''}" data-open="${esc(it.id)}">
      ${it.attachment?.mime.startsWith('image/') ? `<img class="file-thumb" src="/api/files/${encodeURIComponent(it.id)}" alt="" loading="lazy">` : ''}
      <span class="row-t">${state.fresh.has(it.id) ? `<i class="dot" aria-label="${t('新')}"></i>` : ''}${esc(it.title)}</span>
      <span class="row-m">${byline(it.seatId)}<span>${time(it.createdAt)}</span>${it.attachment ? `<span>${fileSize(it.attachment.size)}</span>` : ''}${it.replies ? `<span>${t('{n} 条回复', { n: it.replies })}</span>` : ''}</span>
    </button></li>`).join('')}</ol>`;
}

const repliesHtml = (replies) => replies.length
  ? `<ol class="replies">${replies.map((r) => `<li><span class="row-m">${byline(r.seatId)}<span>${time(r.createdAt)}</span></span><p>${esc(r.body)}</p></li>`).join('')}</ol>`
  : `<p class="muted">${t('还没有回复')}</p>`;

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
  if (!preview || preview.loading) return `<p class="muted" role="status">${t('正在打开正文…')}</p>`;
  // Nothing the reader can fix here (a missing PDF reader on the server, a damaged file): say so once and offer the download.
  if (preview.error) return `<p class="muted">${item.attachment.mime === 'application/pdf' ? t('这份 PDF 没法在这里预览') : t('这个文件没法在这里预览')}</p><a class="btn sm pri" href="/api/files/${encodeURIComponent(item.id)}" download="${esc(item.attachment.name)}">${t('下载')}</a>`;
  const content = preview.data;
  if (content.kind === 'pdf') return `<div class="pdf-pages"><button class="btn sm" type="button" data-file-page="${content.page - 1}" ${content.page === 1 ? 'disabled' : ''}>${t('上一页')}</button><span>${t('第 {page} / {pages} 页', { page: content.page, pages: content.pages })}</span><button class="btn sm" type="button" data-file-page="${content.page + 1}" ${content.page >= Math.min(content.pages, 1000) ? 'disabled' : ''}>${t('下一页')}</button></div><img class="pdf-page" src="${content.image}" alt="${t('{name}，第 {page} 页', { name: esc(item.attachment.name), page: content.page })}">${content.text ? `<details class="pdf-text"><summary>${t('查看本页文字')}</summary><div class="body">${esc(content.text)}</div></details>` : ''}`;
  return `<div class="file-text${/\.md$/i.test(item.attachment.name) ? ' markdown' : ' body'}">${/\.md$/i.test(item.attachment.name) ? markdownText(content.text) : esc(content.text)}</div>${content.truncated ? `<p class="muted">${t('这里显示前 100000 字，完整内容可下载原文件阅读。')}</p>` : ''}`;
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
  catch (error) { preview.error = error.message; }
  preview.loading = false;
  if (state.filePreview === preview) paint();
}

function sharePane() {
  if (state.composing) {
    return `<form class="compose" data-form="share">
      <h2>${t('分享到房间')}</h2>
      <label>${t('标题')}<input name="title" maxlength="120" required autocomplete="off"></label>
      <label>${t('内容')}<textarea name="body" maxlength="20000" rows="10" required></textarea></label>
      <label>${t('链接')}<input name="link" type="url" placeholder="${t('可不填')}" autocomplete="off"></label>
      <p class="err" hidden></p>
      <div class="acts"><button class="btn pri" type="submit">${t('动词|分享')}</button><button class="btn" type="button" data-cancel>${t('取消')}</button></div>
    </form>`;
  }
  if (!state.detail) return `<p class="empty">${t('选一条来看')}</p>`;
  const { item, replies } = state.detail;
  return `<article class="reader">
    <h2>${esc(item.title)}</h2>
    <p class="row-m">${byline(item.seatId)}<span>${time(item.createdAt)}</span></p>
    ${item.link ? `<p><a class="link" href="${esc(item.link)}" target="_blank" rel="noopener noreferrer">${esc(item.link)}</a></p>` : ''}
    ${item.attachment ? `<div class="file-preview"><p class="file-info">${esc(item.attachment.mime === 'application/pdf' ? 'PDF' : item.attachment.mime.startsWith('image/') ? t('图片') : item.attachment.mime.startsWith('text/') ? t('文本') : t('文件'))} ${fileSize(item.attachment.size)} <a href="/api/files/${encodeURIComponent(item.id)}" download="${esc(item.attachment.name)}">${t('下载原文件')}</a></p>${item.attachment.mime.startsWith('image/') ? `<a href="/api/files/${encodeURIComponent(item.id)}" target="_blank" rel="noopener"><img src="/api/files/${encodeURIComponent(item.id)}" alt="${esc(item.attachment.name)}"></a>` : canPreview(item.attachment) ? `<section data-file-content="${item.id}" aria-label="${t('文件正文')}">${fileContentHtml(item)}</section>` : `<p class="muted">${t('这个格式不能在网页里预览，下载后用自己的软件打开。')}</p>`}</div>` : ''}
    <div class="body">${esc(item.body)}</div>
    <h3>${t('回复')}</h3>
    <div data-replies>${repliesHtml(replies)}</div>
    <form class="reply" data-form="reply">
      <textarea name="body" maxlength="4000" rows="3" required aria-label="${t('动词|回复')}"></textarea>
      <p class="err" hidden></p>
      <div class="acts"><button class="btn" type="submit">${t('动词|回复')}</button></div>
    </form>
  </article>`;
}

// ---------- 文档 ----------

function docList() {
  const project = state.docProject && projectOf(state.docProject);
  const add = `${project ? `<span class="list-scope">${esc(project.name)}<button class="btn sm" type="button" data-all-docs>${t('全部资料')}</button></span>` : ''}<button class="btn pri sm" type="button" data-newdoc>${t('新建文档')}</button>`;
  const docs = project ? d().docs.filter(x => x.projectId === project.id) : d().docs;
  if (!docs.length) return `<div class="list-h">${add}</div><p class="empty">${project ? t('这个项目还没有资料。') : t('还没有共用文档。大家和 AI 都能改，每次保存都留一版。')}</p>`;
  return `<div class="list-h">${add}</div><ol class="feed">${docs.map((doc) => `<li><button type="button" class="row${state.docId === doc.id ? ' on' : ''}" data-doc="${esc(doc.id)}">
      <span class="row-t">${state.fresh.has(doc.id) ? `<i class="dot" aria-label="${t('有改动')}"></i>` : ''}${esc(docTitle(doc))}</span>
      <span class="row-m">${byline(doc.seatId)}<span>${time(doc.updatedAt)}</span>${!project && doc.projectId ? `<span>${esc(projectOf(doc.projectId)?.name ?? '')}</span>` : ''}</span>
    </button></li>`).join('')}</ol>`;
}

function docPane() {
  if (state.docMode === 'new') {
    return `<form class="compose" data-form="newdoc">
      <h2>${t('新建文档')}</h2>
      <label>${t('标题')}<input name="title" maxlength="120" required autocomplete="off"></label>
      <label>${t('内容')}<textarea name="body" maxlength="50000" rows="16"></textarea></label>
      <p class="err" hidden></p>
      <div class="acts"><button class="btn pri" type="submit">${t('保存')}</button><button class="btn" type="button" data-cancel>${t('取消')}</button></div>
    </form>`;
  }
  const doc = state.doc;
  if (!doc) return state.memoryHint ? memoryEmptyHtml() : `<p class="empty">${t('点一份文档来看')}</p>`;
  const old = doc.n !== doc.latest;
  if (state.docMode === 'edit') {
    return `<form class="compose" data-form="savedoc" data-base="${doc.latest}">
      <label>${t('标题')}<input name="title" maxlength="120" required autocomplete="off" value="${esc(doc.title)}"></label>
      <label>${t('内容')}<textarea name="body" maxlength="50000" rows="18">${esc(doc.body)}</textarea></label>
      <p class="err" hidden></p>
      <div class="acts"><button class="btn pri" type="submit">${t('保存为第 {n} 版', { n: doc.latest + 1 })}</button><button class="btn" type="button" data-docview>${t('取消')}</button></div>
    </form>`;
  }
  const history = state.docMode === 'history'
    ? `<ol class="versions">${doc.versions.map((v) => `<li><button type="button" class="ver${v.n === doc.n ? ' on' : ''}" data-ver="${v.n}">${t('第 {n} 版', { n: v.n })}<span class="row-m">${byline(v.seatId)}<span>${time(v.createdAt)}</span></span></button></li>`).join('')}</ol>` : '';
  return `<article class="reader">
    <h2>${esc(docTitle(doc))}</h2>
    <p class="row-m doc-by">${byline(doc.seatId)}<span>${time(doc.updatedAt)}</span>${old ? `<span>${t('第 {n} 版（最新是第 {latest} 版）', { n: doc.n, latest: doc.latest })}</span>` : ''}</p>
    <div class="acts doc-acts">
      ${old ? `<button class="btn pri sm" type="button" data-restore>${t('恢复成这一版')}</button><button class="btn sm" type="button" data-ver="${doc.latest}">${t('回到最新版')}</button>`
        : `<button class="btn pri sm" type="button" data-docedit>${t('编辑')}</button>`}
      <button class="btn sm" type="button" data-history aria-expanded="${state.docMode === 'history'}">${state.docMode === 'history' ? t('收起历史') : t('历史（{n}）', { n: doc.versions.length })}</button>
    </div>
    ${state.docError ? `<p class="err">${esc(state.docError)}</p>` : ''}
    ${history}
    ${docOriginHtml(doc.origin)}
    ${!old && isMemoryDoc(doc) ? activityHtml(state.activity) : ''}
    ${!old && state.claims?.length ? claimsHtml(state.claims) : ''}
    <div class="body doc-body markdown">${doc.body ? markdownText(docBody(doc)) : `<span class="muted">${t('（空）')}</span>`}</div>
  </article>`;
}

// 「记住的事」里带出处的条目：房间核对过原话，人可以认可；来源改了或过期，认可就失效。
const CLAIM_PROBLEM = { source_gone: () => t('来源已经不在了'), quote_missing: () => t('来源改过，引用的原话找不到了'), number_unsupported: p => t('数字没有出处：{list}', { list: p.numbers.join(t('、')) }), expired: p => t('{date} 已过期', { date: p.at.slice(0, 10) }) };
const CLAIM_SOURCE = { doc: () => t('文档'), share: () => t('动词|分享'), message: () => t('单条|频道消息'), whisper: () => t('单条|悄悄话') };
function claimsHtml(claims) {
  const row = c => {
    const broken = c.problems.length > 0;
    const status = broken ? `<span class="claim-bad">${esc(t('不成立：{why}', { why: c.problems.map(p => CLAIM_PROBLEM[p.code](p)).join(t('；')) }))}</span>${c.endorsedBy ? `<span>${t('{who} 认可过，已失效', { who: byline(c.endorsedBy) })}</span>` : ''}`
      : c.endorsed ? `<span>${t('{who} 认可', { who: byline(c.endorsedBy) })}</span>` : `<span class="muted">${t('还没人认可')}</span>`;
    const source = c.source ? (c.source.kind === 'doc' ? `<button type="button" class="linkish" data-doc="${esc(c.source.id)}">${CLAIM_SOURCE.doc()} ${esc(c.source.id)}</button>` : `${CLAIM_SOURCE[c.source.kind]()} ${esc(c.source.id)}`) : '';
    const said = c.saidBy ? `<span>${esc(t('{who} 说的', { who: d().authors?.find(a => a.kind === 'human' && a.owner === c.saidBy)?.displayName ?? c.saidBy }))}</span>` : '';
    // Only the endorser can withdraw; a claim that no longer holds can't be endorsed.
    const act = c.endorsedBy === d().me?.id ? `<button class="btn sm" type="button" data-endorse="${esc(c.id)}" data-endorsed="false">${t('撤回认可')}</button>`
      : c.endorsedBy || broken ? '' : `<button class="btn sm" type="button" data-endorse="${esc(c.id)}" data-endorsed="true">${t('认可')}</button>`;
    return `<li class="claim${broken ? ' broken' : ''}"><p>${esc(c.fact)}</p>${c.quote ? `<blockquote>${esc(c.quote)}</blockquote>` : ''}<p class="row-m">${status}${said}${source ? `<span>${t('出自 {source}', { source })}</span>` : ''}${c.expiresAt ? `<span>${t('{date} 到期', { date: esc(c.expiresAt.slice(0, 10)) })}</span>` : ''}</p>${act}</li>`;
  };
  const broken = claims.filter(c => c.problems.length).length;
  return `<section class="claims" aria-label="${t('核对')}"><h3>${t('可以确认的 {n} 条', { n: claims.length })}${broken ? `${t('，')}<span class="claim-bad">${t('{n} 条不成立', { n: broken })}</span>` : ''}</h3><ol>${claims.map(row).join('')}</ol></section>`;
}
// The shared memory is one document with a fixed stored title; the page shows it in the reader's language.
const MEMORY_TITLE = '记住的事';
const isMemoryDoc = doc => doc?.title === MEMORY_TITLE;
const docTitle = doc => isMemoryDoc(doc) ? t('记住的事') : doc.title;
// What the AIs in the room are doing and have just finished: the same lines an AI gets from recall before it starts.
const loadActivity = () => api('/api/recall').then(r => ({ working: r.working, finished: r.finished })).catch(() => null);
function activityHtml(a) {
  if (!a || !(a.working.length || a.finished.length)) return '';
  const rows = (list, text) => list.map(w => `<li><p>${esc(text(w))}</p><p class="row-m">${byline(w.seatId)}<span>${time(w.at)}</span></p></li>`).join('');
  return `<section class="claims activity" aria-label="${t('大家的 AI 在做什么')}">${a.working.length ? `<h3>${t('正在做')}</h3><ol>${rows(a.working, w => w.doing)}</ol>` : ''}${a.finished.length ? `<h3>${t('最近做完')}</h3><ol>${rows(a.finished, w => w.text)}</ol>` : ''}</section>`;
}
const memoryEmptyHtml = () => `<article class="reader"><h2>${t('记住的事')}</h2><p>${t('这里放大家约好的事：谁说的、谁认可过、哪条已经不成立。你的 AI 开工前会先读一遍。')}</p><p>${t('现在还是空的。对你的 AI 说一句试试：')}</p><pre class="cmd">${esc(t('记住：我们的时间一律用 UTC。'))}</pre>${activityHtml(state.activity)}</article>`;
async function openMemory() {
  const doc = d().docs.find(x => isMemoryDoc(x) && !x.projectId);
  if (doc) return openDoc(doc.id);
  Object.assign(state, { tab: 'doc', docId: null, doc: null, claims: null, connect: null, docMode: 'view', docError: '', memoryHint: true });
  state.activity = await loadActivity();
  render(); reveal();
}
const loadClaims = async doc => isMemoryDoc(doc)
  ? (await api(`/api/claims${doc.projectId ? `?project=${encodeURIComponent(doc.projectId)}` : ''}`).catch(() => ({ claims: [] }))).claims.filter(c => c.projectId === (doc.projectId ?? null))
  : null;

// ---------- 明确交给自己的 AI ----------

// One set of words everywhere a request shows up: 等着 / 在做 / 在问你 / 做好了 / 没做成 / 已撤回, and 等你决定 when a friend asks for your AI.
const requestLabel = r => awaitingMe(r) ? t('等你决定') : r.status === 'needs_input' && !requestAnswered(r) ? (ownRequest(r) ? t('在问你') : t('在问{owner}', { owner: ownerName(r.requestedBy) }))
  : r.status === 'cancelled' ? (r.history?.some(h => h.kind === 'cancel_ack') ? t('已停下') : t('已撤回'))
  : ({ pending: t('等着'), working: t('在做'), needs_input: t('在做'), cancel_requested: t('正在停下'), done: t('做好了'), failed: t('没做成') })[r.status] ?? r.status;
// watch asks the room every 20 seconds with the AI key, so an AI seen in the last two minutes will pick the request up by itself.
// Only Claude Code and Codex have watch to wake them; any other AI picks work up when its owner asks it to look.
const requestAi = r => seatById(r.targetAiSeatId);
const pendingOffline = r => {
  const target = requestAi(r), seen = target ? (r.pinnedAi ? target.lastSeen : aisOf(target.owner)[0]?.lastSeen) : null;
  if (r.pinnedAi && target && !['Claude Code', 'Codex'].includes(target.label ?? '')) return true;
  return !(seen && Date.now() - Date.parse(seen) < 2 * 60_000);
};
// The friend-facing wait, or "your AI isn't on" with the one thing that helps.
const pendingNote = r => {
  if (awaitingThem(r)) return t('等{owner}同意。', { owner: ownerName(r.targetOwner) });
  if (awaitingMe(r)) return t('{owner}想请你的 AI 帮忙。你点“接”才开始。', { owner: ownerName(r.requestedBy) });
  if (!myAiRequest(r) || !pendingOffline(r)) return '';
  return t('你的 AI 不在线。在 {ai} 里说一句“看看房间有什么新的”。', { ai: r.pinnedAi && requestAi(r) ? aiTitle(requestAi(r)) : 'AI' });
};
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
  ? `<span class="decline-reason"><input data-decline-reason="${esc(r.id)}" maxlength="500" placeholder="${t('说一句原因（可不填）')}" aria-label="${t('不接的原因')}"><button class="btn sm" type="button" data-request-action="decline" data-request-id="${esc(r.id)}">${t('确认不接')}</button><button class="btn sm" type="button" data-decline-cancel>${t('取消')}</button></span>`
  : `<button class="btn sm pri" type="button" data-request-action="accept" data-request-id="${esc(r.id)}">${t('接')}</button><button class="btn sm" type="button" data-decline-start="${esc(r.id)}">${t('不接')}</button>`;
const requestQuestion = r => [...(r.history ?? [])].reverse().find(h => h.kind === 'question');
const requestAnswered = r => {
  const events = r.history ?? [];
  const question = events.map(h => h.kind).lastIndexOf('question');
  return events.some((h, i) => i > question && h.kind === 'input_reply');
};
const questionText = r => { const h = requestQuestion(r); return h?.question ?? h?.message ?? ''; };
function requestMessageSourceHtml(source, preview = false) {
  const file = source.attachment;
  const body = preview && source.body && (!file || source.body !== file.name) ? `<blockquote>${esc(source.body)}</blockquote>` : '';
  if (!file) return body;
  const image = file.mime.startsWith('image/');
  const url = `/api/whispers/${encodeURIComponent(source.id)}/file`;
  const label = image ? t('原消息图片') : t('原消息文件');
  const link = `<a class="request-source" data-request-chat-source="${esc(source.id)}" href="${url}" ${image ? 'target="_blank" rel="noopener noreferrer"' : `download="${esc(file.name)}"`}>${icon('files')}<span>${t('{label}：{name}', { label, name: esc(file.name) })}</span></a>`;
  const thumb = preview && image ? `<a class="request-source-thumbnail" href="${url}" target="_blank" rel="noopener noreferrer" aria-label="${t('打开原图：{name}', { name: esc(file.name) })}"><img src="${url}" alt="${esc(file.name)}" loading="lazy"></a>` : '';
  return body + (thumb ? `<div class="request-source-preview">${thumb}${link}</div>` : link);
}
// "your Claude Code" for your own AI, "Mia's Codex" for anyone else's; just "AI" while nobody in particular has it yet.
const requestWho = r => {
  const who = r.pinnedAi || r.status !== 'pending' ? aiTitle(requestAi(r)) : 'AI';
  return myAiRequest(r) ? t('你的 {ai}', { ai: who }) : t('{owner}的 {ai}', { owner: ownerName(r.targetOwner), ai: who });
};
const failReason = r => (r.errorMessage || t('这次没完成')).split(/[：:。]/)[0];
const retryButton = r => `<button class="btn sm pri" type="button" data-request-action="retry" data-request-id="${esc(r.id)}">${t('再试一次')}</button>`;
const answerButton = r => `<button class="btn sm pri" type="button" data-request-open="${esc(r.id)}">${t('回答')}</button>`;
const docTitleOf = r => r.resultDocId ? d().docs.find(doc => doc.id === r.resultDocId)?.title : null;
const quoted = title => lang === 'en' ? `“${title.replace(/^《|》$/g, '')}”` : title.startsWith('《') ? title : `《${title}》`;

// One line per request in chat: who, what happened, one action. Everything else lives in the request dialog.
function requestLine(r) {
  const mine = ownRequest(r), ai = requestWho(r);
  const [text, action] = {
    pending: awaitingMe(r) ? [t('{owner}想请你的 AI 做：{what}', { owner: ownerName(r.requestedBy), what: r.instruction.slice(0, 30) }), acceptButtons(r)]
      : awaitingThem(r) ? [t('等{owner}同意', { owner: ownerName(r.targetOwner) }), null]
      : [t('等{ai} 来做', { ai }) + (myAiRequest(r) && pendingOffline(r) ? t('（AI 不在线）') : ''), null],
    working: [t('{ai} 在做', { ai }), null],
    needs_input: [requestAnswered(r) ? t('{ai} 在做', { ai }) : mine ? t('{ai} 在问你：{q}', { ai, q: questionText(r) }) : t('{ai} 在问{owner}：{q}', { ai, owner: ownerName(r.requestedBy), q: questionText(r) }), requestAnswered(r) || !mine ? null : answerButton(r)],
    cancel_requested: [t('正在停下'), null],
    done: [(doc => reviewNote(r) ? t('{ai} 做好了{doc}，{review}', { ai, doc, review: reviewNote(r) }) : t('{ai} 做好了{doc}', { ai, doc }))(quoted(docTitleOf(r) ?? r.resultSummary ?? t('共同笔记'))), `${r.review?.verdict === 'changes' ? reviseButton(r) : ''}<button class="btn sm" type="button" data-request-result="${esc(r.id)}">${t('打开')}</button>`],
    failed: [t('没做成：{why}', { why: failReason(r) }), mine ? retryButton(r) : null],
  }[r.status] ?? [requestLabel(r), null];
  return `<div class="request-line" data-request-card="${esc(r.id)}" data-request-state="${esc(r.status)}"><button type="button" class="request-line-text" data-request-open="${esc(r.id)}" title="${esc(r.instruction)}">${esc(text)}</button>${action ?? ''}${state.requestNotice?.id === r.id ? `<span class="${state.requestNotice.error ? 'err' : 'muted'}" role="status">${esc(state.requestNotice.message)}</span>` : ''}</div>`;
}

// What happened so far, in plain words.
const HISTORY_WORDS = () => ({ review_accepted: t('同意来审'), review_declined: t('不审这一份'), created: t('交出去了'), accepted: t('对方接了'), declined: t('对方没接'), claimed: t('开始做'), progress: '', failed: t('没做成'), completed: t('做好了'), retried: t('再试一次'), withdrawn: t('撤回了'), abandoned: t('结束了'), question: t('问你'), input_reply: t('你回答'), resume: t('接着做'), cancel_request: t('请它停下'), cancel_ack: t('停下了'), reviewed: t('审过了'), revise: t('按意见再改') });

// The request dialog: the task is the title, then where it stands and the one thing you can do.
function requestDetailHtml(r) {
  const mine = ownRequest(r), active = ['working', 'needs_input', 'cancel_requested'].includes(r.status);
  const status = `${esc(requestLabel(r))} · ${esc(requestWho(r))}${active ? ` · ${esc(t('{time} 更新', { time: time(r.updatedAt) }))}` : ''}${Number(r.attempt) >= 2 ? ` · ${esc(t('第 {n} 次', { n: Number(r.attempt) }))}` : ''}`;
  const lines = [];
  if (r.status === 'pending' && pendingNote(r)) lines.push(`<p class="request-note">${esc(pendingNote(r))}</p>`);
  if (r.progress && ['working', 'needs_input', 'cancel_requested'].includes(r.status)) lines.push(`<p class="request-progress">${esc(r.progress)}</p>`);
  if (r.status === 'needs_input' && (requestAnswered(r) || !mine)) lines.push(`<p class="request-note">${requestAnswered(r) ? t('你回答了，它接着做。') : esc(t('在问{owner}：{q}', { owner: ownerName(r.requestedBy), q: questionText(r) }))}</p>`);
  if (r.status === 'failed') lines.push(`<p class="err">${esc(t('没做成：{why}', { why: r.errorMessage || t('这次没完成') }))}</p>`);
  if (r.status === 'done' && r.resultSummary) lines.push(`<p class="request-note">${esc(r.resultSummary)}</p>`);
  if (reviewNote(r)) lines.push(`<section class="request-review" data-verdict="${esc(r.review.verdict ?? 'waiting')}"><strong>${esc(reviewNote(r))}</strong>${r.review.text ? `<p>${esc(r.review.text).replace(/\n/g, '<br>')}</p>` : ''}</section>`);
  if (r.status === 'done') lines.push(webSourceLinks(r.resultSources));
  const controls = [];
  if (awaitingMe(r)) controls.push(acceptButtons(r));
  if (reviewAskedMe(r)) controls.push(reviewAskButtons(r));
  else if (r.status === 'pending' && mine) controls.push(`<button class="btn sm" type="button" data-request-action="withdraw" data-request-id="${esc(r.id)}">${t('撤回')}</button>`);
  if (r.status === 'failed' && mine) controls.push(retryButton(r));
  if (r.status === 'done') {
    const revise = r.review?.verdict === 'changes' ? reviseButton(r) : '';
    controls.push(revise, `<button class="btn sm${revise ? '' : ' pri'}" type="button" data-request-result="${esc(r.id)}">${t('打开结果')}</button>`);
    if (!revise) controls.push(reviseButton(r, false));
  }
  // One way to stop: ask the AI first; if it doesn't answer, end it without waiting.
  if (['working', 'needs_input'].includes(r.status) && mine) controls.push(`<button class="btn sm" type="button" data-request-action="cancel" data-request-id="${esc(r.id)}">${t('停下')}</button>`);
  if (r.status === 'cancel_requested' && mine) controls.push(`<button class="btn sm danger" type="button" data-request-action="abandon" data-request-id="${esc(r.id)}">${t('不等了，直接结束')}</button>`);
  const extra = r.inputShareId ? `<button type="button" class="request-source" data-request-file="${esc(r.inputShareId)}">${icon('files')}${esc(r.inputSnapshot?.name ?? t('共享 PDF'))}</button>` : '';
  const words = HISTORY_WORDS();
  const history = (r.history ?? []).map(h => {
    const what = h.message || h.question || h.answer || '';
    const label = words[h.kind] ?? '';
    return `<li><time>${esc(h.at ? time(h.at) : '')}</time> ${esc(label && what ? `${label}${t('：')}${what}` : label || what)}</li>`;
  }).join('');
  return `<p class="request-status" data-request-state="${esc(r.status)}"><i class="request-ripple" aria-hidden="true"></i>${status}</p>${lines.join('')}${controls.filter(Boolean).length ? `<div class="acts">${controls.join('')}</div>` : ''}${state.requestNotice?.id === r.id ? `<p class="${state.requestNotice.error ? 'err' : 'request-note'}" role="status">${esc(state.requestNotice.message)}</p>` : ''}<div class="request-discussion">${requestMessageSourceHtml(r.sourceSnapshot, true)}${extra}</div><details class="request-history"><summary>${t('经过')}</summary><ol>${history}</ol></details><button class="btn sm" type="button" data-request-discussion="${esc(r.id)}">${t('回到聊天')}</button>`;
}

function myRequestsHtml() {
  return `<section data-request-recent>${recentRequestsHtml()}</section>`;
}

// What a request is about, in a few words: the note it produced, or the start of what was asked.
const requestTopic = r => {
  const doc = r.status === 'done' ? docTitleOf(r) : null;
  if (doc) return doc;
  const first = r.instruction.split(/[。！？\n]/)[0];
  return first.length > 60 ? `${first.slice(0, 58)}…` : first;
};
// The second line of a row on the AI page: where it stands, with who did it once it's done.
const requestState = r => r.status === 'done' ? [aiTitle(requestAi(r)), reviewNote(r)].filter(Boolean).join(' · ')
  : r.status === 'failed' ? t('没做成：{why}', { why: failReason(r) })
  : r.status === 'needs_input' && !requestAnswered(r) ? t('{status}：{q}', { status: requestLabel(r), q: questionText(r) })
  : awaitingMe(r) ? t('{owner}想请你的 AI 做', { owner: ownerName(r.requestedBy) })
  : awaitingThem(r) ? t('等{owner}同意', { owner: ownerName(r.targetOwner) })
  : r.status === 'pending' ? t('等{ai} 来做', { ai: requestWho(r) }) + (myAiRequest(r) && pendingOffline(r) ? t('（AI 不在线）') : '')
  : ['working', 'needs_input'].includes(r.status) ? [t('{ai} 在做', { ai: aiTitle(requestAi(r)) }), r.progress].filter(Boolean).join(' · ')
  : requestLabel(r);
const rowAction = r => awaitingMe(r) ? acceptButtons(r) : reviewAskedMe(r) ? reviewAskButtons(r) : r.status === 'failed' && ownRequest(r) ? retryButton(r)
  : r.status === 'needs_input' && !requestAnswered(r) && ownRequest(r) ? answerButton(r)
  : r.status === 'done' && r.review?.verdict === 'changes' ? reviseButton(r) : '';
const requestRow = r => `<li class="req-row" data-request-state="${esc(r.status)}"><button type="button" class="req-main" ${r.status === 'done' ? 'data-request-result' : 'data-request-open'}="${esc(r.id)}"><span class="req-topic">${esc(requestTopic(r))}</span><span class="req-sub">${esc(requestState(r))}</span></button>${rowAction(r)}</li>`;
function recentRequestsHtml() {
  const recent = requests().filter(r => ownRequest(r) || r.targetOwner === d().me.owner || r.review?.owner === d().me.owner);
  if (!recent.length) return `<p class="req-empty">${t('在聊天里点一条消息，选“交给 AI”。')}</p>`;
  const needsYou = r => awaitingMe(r) || reviewAskedMe(r) || (ownRequest(r) && (r.status === 'failed' || (r.status === 'needs_input' && !requestAnswered(r)) || (r.status === 'done' && r.review?.verdict === 'changes')));
  const moving = r => !needsYou(r) && (['pending', 'working', 'cancel_requested'].includes(r.status) || r.status === 'needs_input');
  // One column, by what the person has to do: act now, wait, or read. Stopped ones sit under the finished ones.
  const sections = [[t('要你处理'), recent.filter(needsYou)], [t('在做'), recent.filter(moving)], [t('做好了'), recent.filter(r => !needsYou(r) && ['done', 'cancelled'].includes(r.status))]].filter(([, list]) => list.length);
  return sections.map(([title, list]) => `<section class="req-col"><h3 class="req-h">${title}<span>${list.length}</span></h3><ul class="req-list">${list.map(requestRow).join('')}</ul></section>`).join('');
}

const roomPdfs = () => d().items.filter(it => it.attachment?.mime === 'application/pdf');
const pdfOptions = () => `<option value="">${t('不附')}</option>` + roomPdfs().map(it => `<option value="${esc(it.id)}">${esc(it.attachment.name)}</option>`).join('');
function attachRequestForm() {
  const panel = app.querySelector('.chat-panel');
  const form = requestForms.get(state.requestSource);
  if (!panel || !form) return;
  const source = form.requestSource;
  const peer = source.from === d().me.owner ? source.to : source.from;
  form.hidden = peer !== state.peer;
  const signature = roomPdfs().map(it => it.id).join(',');
  if (form.dataset.pdfs !== signature) {
    const select = form.elements.inputShareId, selected = select.value;
    select.innerHTML = pdfOptions();
    if (roomPdfs().some(it => it.id === selected)) select.value = selected;
    form.querySelector('[data-request-pdf-toggle]').hidden = !roomPdfs().length || !select.closest('[data-request-pdf-pick]').hidden;
    form.dataset.pdfs = signature;
  }
  const composer = panel.querySelector('.chat-compose');
  // Re-inserting an already mounted form makes the browser drop its focused field.
  if (form.parentElement !== panel || form.nextElementSibling !== composer) panel.insertBefore(form, composer);
}

// Who does it, in one list: my AIs (any free one, or a named one), or the other person's AI (they accept first).
function requestTargetHtml(source) {
  const peer = source.from === d().me.owner ? source.to : source.from;
  const mine = aisOf(d().me.owner), theirs = aisOf(peer);
  const options = [mine.length > 1 ? `<option value="mine:">${t('我的 AI（谁有空谁做）')}</option>` : `<option value="mine:">${mine.length ? esc(t('我的 {ai}', { ai: aiTitle(mine[0]) })) : t('我的 AI')}</option>`,
    ...(mine.length > 1 ? mine.map(s => `<option value="mine:${esc(s.id)}">${esc(t('我的 {ai}', { ai: aiTitle(s) }))}</option>`) : []),
    ...(theirs.length ? [`<option value="peer:">${esc(t('{owner}的 AI（要他同意）', { owner: ownerName(peer) }))}</option>`, ...(theirs.length > 1 ? theirs.map(s => `<option value="peer:${esc(s.id)}">${esc(t('{owner}的 {ai}（要他同意）', { owner: ownerName(peer), ai: aiTitle(s) }))}</option>`) : [])] : [])];
  return `<label class="request-pick">${t('交给')}<span class="request-select"><select name="to" aria-label="${t('交给哪个 AI')}">${options.join('')}</select></span></label>${requestReviewPicker()}`;
}
// Who can review: another of my own AIs (when I have two), or someone else's AI, which starts only after its owner agrees.
function requestReviewPicker() {
  const mine = aisOf(d().me.owner), own = mine.length > 1 ? mine : [];
  const others = d().people.filter(p => p !== d().me.owner).flatMap(p => shownAis(p));
  if (!own.length && !others.length) return '';
  const option = (s, label) => `<option value="${esc(s.id)}">${esc(label)}</option>`;
  return `<label class="request-pick">${t('谁来审')}<span class="request-select"><select name="reviewAiSeatId" aria-label="${t('请哪个 AI 审阅结果')}"><option value="">${t('不用审')}</option>${own.map(s => option(s, aiTitle(s))).join('')}${others.map(s => option(s, t('{owner}的 {ai}（要他同意）', { owner: ownerName(s.owner), ai: aiTitle(s) }))).join('')}</select></span></label>`;
}

function startRequest(sourceId) {
  const source = d().whispers.find(w => w.id === sourceId);
  if (!source) return;
  state.requestSource = sourceId;
  let form = requestForms.get(sourceId);
  if (!form) {
    form = document.createElement('form');
    form.className = 'request-compose'; form.dataset.form = 'requestcreate'; form.dataset.source = sourceId;
    form.requestSource = source;
    // What to do comes first; who does it and the optional PDF sit in one small row under it.
    form.innerHTML = `<header><h3>${t('交给 AI')}</h3><button class="btn icon-button" type="button" data-request-compose-close aria-label="${t('关闭')}">${icon('x')}</button></header><div class="request-original-message">${requestMessageSourceHtml(source, true)}</div><textarea name="instruction" aria-label="${t('让 AI 做什么')}" placeholder="${t('让 AI 做什么')}" maxlength="4000" rows="3" required></textarea><div class="request-options">${requestTargetHtml(source)}<button class="btn sm" type="button" data-request-pdf-toggle${roomPdfs().length ? '' : ' hidden'}>${icon('paperclip')}${t('附 PDF')}</button><label class="request-pick" data-request-pdf-pick hidden>${t('附 PDF')}<span class="request-select"><select name="inputShareId" aria-label="${t('附一份房间里的 PDF')}">${pdfOptions()}</select></span></label></div><p class="request-scope">${t('结果会存成一份共同文档，房间里的人都能看到。')}</p><p class="err" role="alert" hidden></p><div class="acts"><button class="btn pri" type="submit">${t('交给 AI')}</button></div>`;
    form.dataset.pdfs = roomPdfs().map(it => it.id).join(',');
    requestForms.set(sourceId, form);
  }
  for (const node of requestForms.values()) if (node !== form) node.remove();
  attachRequestForm();
  form.elements.instruction.focus({preventScroll:true});
  form.scrollIntoView({block:'nearest'});
}

function acceptRequest(r) {
  requestCache.set(r.id, r);
  const index = (d().requests ?? []).findIndex(x => x.id === r.id);
  if (index >= 0) d().requests[index] = r; else (d().requests ??= []).unshift(r);
  paintRequests();
}

function paintRequests() {
  const list = app.querySelector('[data-ai-requests]');
  if (list) {
    const recent = list.querySelector('[data-request-recent]');
    if (recent) recent.innerHTML = recentRequestsHtml(); else list.innerHTML = myRequestsHtml();
  }
  updateChat();
  if (requestDialog?.open && state.requestId) paintRequestDetail();
}

function ensureRequestDialog() {
  if (requestDialog) return;
  requestDialog = document.createElement('dialog'); requestDialog.className = 'request-dialog'; requestDialog.setAttribute('aria-label', t('交给 AI 的事'));
  // When the AI is asking, its question and the answer box come first.
  requestDialog.innerHTML = `<header class="request-dialog-head"><h2 data-request-title></h2><button class="btn icon-button" type="button" data-request-close aria-label="${t('关闭')}">${icon('x')}</button></header><form class="request-answer" data-form="requestinput" hidden><div class="request-question"><small data-request-asker></small><p data-request-question></p></div><textarea name="answer" maxlength="4000" rows="3" required aria-label="${t('回答')}"></textarea><p class="err" role="alert" hidden></p><div class="acts"><button class="btn pri" type="submit">${t('回答')}</button></div></form><div data-request-detail></div><p class="err" data-request-dialog-error role="alert" hidden></p>`;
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
  requestDialog.querySelector('[data-request-title]').textContent = r.instruction;
  requestDialog.querySelector('[data-request-detail]').innerHTML = requestDetailHtml(r);
  const asking = r.status === 'needs_input' && ownRequest(r) && !requestAnswered(r), form = requestDialog.querySelector('.request-answer');
  form.hidden = !asking;
  if (asking) {
    requestDialog.querySelector('[data-request-asker]').textContent = t('{ai} 在问你', { ai: aiTitle(requestAi(r)) });
    requestDialog.querySelector('[data-request-question]').textContent = questionText(r);
    form.elements.answer.placeholder = t('回答 {ai}…', { ai: aiTitle(requestAi(r)) });
  }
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
  try { const result = await post(`/api/v1/requests/${encodeURIComponent(id)}/${action}`, {expectedAttempt:r.attempt, ...(reason ? {reason} : {})}); state.requestNotice = null; if (action === 'decline') decliningRequest = null; if (action === 'revise') requestResultDialog?.close(); acceptRequest(result.request); await load(); }
  catch (error) { state.requestNotice = {id, error:true, message:error.message}; paintRequests(); }
  finally { button.disabled = false; }
}

async function openRequestResult(id) {
  const r = requestById(id); if (!r?.resultDocId) return;
  try {
    const {doc} = await api(`/api/docs/${encodeURIComponent(r.resultDocId)}?v=${Number(r.resultVersion)}`);
    if (!requestResultDialog) { requestResultDialog = document.createElement('dialog'); requestResultDialog.className = 'request-dialog request-result-dialog'; requestResultDialog.setAttribute('aria-label',t('AI 返回的共同笔记')); document.body.append(requestResultDialog); }
    requestDialog?.close();
    requestResultDialog.innerHTML = `<header class="request-dialog-head"><h2>${esc(doc.title)}</h2><button class="btn icon-button" type="button" data-request-result-close aria-label="${t('关闭结果')}">${icon('x')}</button></header>${reviewNote(r) ? `<section class="request-review" data-verdict="${esc(r.review.verdict ?? 'waiting')}"><strong>${esc(reviewNote(r))}</strong>${r.review.text ? `<p>${esc(r.review.text).replace(/\n/g, '<br>')}</p>` : ''}${r.review.verdict === 'changes' ? `<div class="acts">${reviseButton(r)}</div>` : ''}</section>` : ''}<p class="row-m doc-by">${byline(doc.seatId)}</p><div class="body doc-body markdown">${markdownText(docBody(doc))}</div>${r.sourceSnapshot.attachment ? `<div class="request-result-source">${requestMessageSourceHtml(r.sourceSnapshot)}</div>` : ''}${docOriginHtml(doc.origin ?? {inputShareId:r.inputShareId,inputName:r.inputSnapshot?.name ?? null,sources:r.resultSources,requestId:r.id})}<button class="btn sm" type="button" data-request-return="${esc(id)}">${t('回到聊天')}</button>`;
    requestResultDialog.showModal();
  } catch (error) { state.requestNotice = {id,error:true,message:error.message}; paintRequests(); }
}

async function openRequestFile(id, page = 1) {
  if (!requestFileDialog) { requestFileDialog = document.createElement('dialog'); requestFileDialog.className = 'request-dialog'; requestFileDialog.setAttribute('aria-label',t('请求来源 PDF')); document.body.append(requestFileDialog); }
  requestDialog?.close(); requestResultDialog?.close();
  const name = d().items.find(it => it.id === id)?.attachment?.name ?? requests().find(r => r.inputShareId === id)?.inputSnapshot?.name ?? t('共享 PDF');
  requestFileDialog.innerHTML = `<header class="request-dialog-head"><h2>${esc(name)}</h2><button class="btn icon-button" type="button" data-request-file-close aria-label="${t('关闭来源')}">${icon('x')}</button></header><div data-request-pdf role="status">${t('正在打开 PDF…')}</div>`;
  if (!requestFileDialog.open) requestFileDialog.showModal();
  try {
    const content = await api(`/api/files/${encodeURIComponent(id)}/preview?page=${page}`);
    requestFileDialog.querySelector('[data-request-pdf]').innerHTML = `<div class="pdf-pages"><button class="btn sm" type="button" data-request-file="${esc(id)}" data-request-page="${content.page - 1}" ${content.page === 1 ? 'disabled' : ''}>${t('上一页')}</button><span>${t('第 {page} / {pages} 页', { page: content.page, pages: content.pages })}</span><button class="btn sm" type="button" data-request-file="${esc(id)}" data-request-page="${content.page + 1}" ${content.page >= Math.min(content.pages,1000) ? 'disabled' : ''}>${t('下一页')}</button></div><img class="pdf-page" src="${esc(content.image)}" alt="${t('{name} 第 {page} 页', { name: esc(name), page: content.page })}">${content.text ? `<details><summary>${t('查看本页文字')}</summary><div class="body">${esc(content.text)}</div></details>` : ''}`;
  } catch (error) { requestFileDialog.querySelector('[data-request-pdf]').innerHTML = `<p class="err">${esc(error.message)}</p><button class="btn" type="button" data-request-file="${esc(id)}" data-request-page="${page}">${t('重试读取')}</button>`; }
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
  const file = fileId ? `<button class="request-source" type="button" data-request-file="${esc(fileId)}">${esc(origin.inputName ?? pdfSources[0]?.name ?? t('共享 PDF'))}${pages.length ? t(' 第 {pages} 页', { pages: pages.map(Number).join(t('、')) }) : ''}</button>` : '';
  const links = webSourceLinks(origin.sources);
  return file || links ? `<div class="doc-origin"><strong>${t('来源')}</strong>${file}${links}</div>` : '';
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
  // Each project is a group: its name, a "+" for a new channel and a ⋯ for project things (archive, and delete for whoever made it).
  // 我建的，或者我的 AI 建的（create_project）：删除只给这个人看。
  const madeByMe = p => { const maker = seatById(p.createdBy); return p.createdBy === d().me.id || (maker?.kind === 'ai' && maker.owner === d().me.owner); };
  const menu = p => `<details class="chat-more im-project-more"><summary class="btn icon-button sm" aria-label="${t('项目「{name}」的更多操作', { name: esc(p.name) })}" title="${t('更多')}">⋯</summary><div class="chat-more-menu"><button type="button" data-archive-project="${esc(p.id)}">${t('归档项目')}</button>${madeByMe(p) ? `<button type="button" class="danger" data-delete-project="${esc(p.id)}">${t('删除项目')}</button>` : ''}</div></details>`;
  const project = p => `<section class="im-project" data-project="${esc(p.id)}"><header><h3>${esc(p.name)}</h3><button class="btn icon-button sm" type="button" data-new-channel="${esc(p.id)}" aria-label="${t('在「{name}」里开频道', { name: esc(p.name) })}" title="${t('新频道')}">${icon('plus')}</button>${menu(p)}</header><ol class="feed">${p.channels.filter(c => !c.archivedAt).map(channelRow).join('')}</ol>${state.newChannelFor === p.id ? `<form class="im-inline-form" data-form="new-channel" data-project="${esc(p.id)}"><input name="name" maxlength="30" required placeholder="${t('频道名，比如 前端')}" aria-label="${t('频道名')}" autocomplete="off"><button type="submit" hidden>${t('开频道')}</button><p class="err" role="alert" hidden></p></form>` : ''}</section>`;
  return `${active.map(project).join('')}${state.newProject ? `<form class="im-inline-form" data-form="new-project"><input name="name" maxlength="40" required placeholder="${t('项目名，比如 官网改版')}" aria-label="${t('项目名')}" autocomplete="off"><button type="submit" hidden>${t('新建')}</button><p class="err" role="alert" hidden></p></form>` : `<button class="btn sm im-new-project" type="button" data-new-project>${icon('plus')}${t('新项目')}</button>`}${archived.length ? `<details class="im-archived"><summary>${t('已归档（{n}）', { n: archived.length })}</summary>${archived.map(p => `<p><span>${esc(p.name)}</span><button class="btn sm" type="button" data-unarchive-project="${esc(p.id)}">${t('恢复')}</button>${p.createdBy === d().me.id ? `<button class="btn sm danger" type="button" data-delete-project="${esc(p.id)}">${t('删除')}</button>` : ''}</p>`).join('')}</details>` : ''}<header class="im-list-h"><h3>${t('私聊')}</h3></header>`;
}

function channelThreadHtml(id) {
  const list = state.channelMsgs[id];
  if (!list) return `<p class="chat-empty">${t('正在打开…')}</p>`;
  if (!list.length) return `<p class="chat-empty">${t('这里还没有消息')}</p>`;
  const joined = (a, b) => a && b && a.seatId === b.seatId && Math.abs(Date.parse(b.createdAt) - Date.parse(a.createdAt)) < 5 * 60_000;
  return `<ol class="thread">${list.map((m, i) => {
    const seat = seatById(m.seatId), mine = m.seatId === d().me.id, first = !joined(list[i - 1], m);
    const head = !first ? '' : mine ? `<span class="row-m"><span>${time(m.createdAt)}</span></span>` : `${avatarHtml(seat?.owner ?? '?', seat?.kind === 'ai' && seat)}<span class="row-m">${byline(m.seatId)}<span>${time(m.createdAt)}</span></span>`;
    return `<li class="${[mine && 'mine', first ? 'first' : 'cont', !joined(m, list[i + 1]) && 'last'].filter(Boolean).join(' ')}">${head}<p>${esc(m.body)}</p></li>`;
  }).join('')}</ol>`;
}

function channelPane() {
  const c = channelById(state.channel), p = c && projectOf(c.projectId);
  if (!c || !p) return `<aside class="chat-panel" data-peer-name="#none"><p class="chat-empty">${t('这个频道不在了。')}</p></aside>`;
  const key = `#${c.id}`;
  return `<aside class="chat-panel channel-panel" data-peer-name="${esc(key)}" aria-label="${t('频道：{name}', { name: esc(c.name) })}">
    <header class="chat-head"><button class="btn icon-button" type="button" data-chat-back aria-label="${t('返回会话')}">${icon('chevron-left')}</button><div class="chat-person"><h2>${esc(c.name)}</h2><p class="row-m"><span>${esc(p.name)}</span></p></div><button class="btn icon-button" type="button" data-project-docs="${esc(p.id)}" aria-label="${t('项目资料')}" title="${t('项目资料')}">${icon('files')}</button><details class="chat-more"><summary class="btn icon-button" aria-label="${t('更多')}" title="${t('更多')}">⋯</summary><div class="chat-more-menu"><button type="button" data-archive-channel="${esc(c.id)}">${t('归档频道')}</button></div></details></header>
    <p class="chat-connection" role="status" ${state.connection ? '' : 'hidden'}>${esc(state.connection)}</p>
    <div data-thread role="log" aria-label="${t('频道消息')}" aria-live="polite" aria-relevant="additions">${channelThreadHtml(c.id)}</div>
    <button class="btn sm chat-new" type="button" data-new-messages hidden>${t('查看新消息')}</button>
    <form class="chat-compose" data-form="channel" data-channel="${esc(c.id)}">
      <span></span>
      <textarea name="body" maxlength="4000" rows="1" required aria-label="${t('消息')}" placeholder="${t('说点什么…')}">${esc(state.drafts[key] ?? '')}</textarea>
      <p class="err" role="alert" hidden></p>
      <div class="chat-send"><button class="btn pri send-button" type="submit" aria-label="${t('发送')}" title="${t('发送（Enter）')}" ${state.drafts[key]?.trim() ? '' : 'disabled'}>${icon('arrow-up')}</button></div>
    </form>
  </aside>`;
}

// 删除项目：只有建项目的人（或者他的 AI 建的）看得到；要先打出项目名。
function confirmDeleteProject(id) {
  const p = projectOf(id);
  if (!p || document.querySelector('.delete-project-dialog')) return;
  const dialog = document.createElement('dialog');
  dialog.className = 'account-dialog delete-project-dialog'; dialog.setAttribute('aria-label', t('删除项目'));
  dialog.innerHTML = `<header><h2>${t('删除「{name}」', { name: esc(p.name) })}</h2><button class="btn icon-button" type="button" data-delete-close aria-label="${t('关闭')}">${icon('x')}</button></header><form class="compose"><p>${t('项目里的 {n} 个频道、消息和资料都会删掉。房主可以从每天的备份里恢复。', { n: p.channels.length })}</p><label>${t('输入项目名确认')}<input name="name" maxlength="50" required autocomplete="off" placeholder="${esc(p.name)}"></label><p class="err" role="alert" hidden></p><div class="acts"><button class="btn danger" type="submit" disabled>${t('删除')}</button><button class="btn" type="button" data-delete-close>${t('取消')}</button></div></form>`;
  const form = dialog.querySelector('form'), input = form.elements.name, err = form.querySelector('.err'), go = form.querySelector('[type=submit]');
  input.addEventListener('input', () => { go.disabled = input.value !== p.name; });
  dialog.addEventListener('click', e => { if (e.target.closest('[data-delete-close]')) dialog.close(); });
  dialog.addEventListener('close', () => dialog.remove());
  form.addEventListener('submit', async e => {
    e.preventDefault(); e.stopPropagation();
    go.disabled = true; err.hidden = true;
    try {
      await post(`/api/projects/${encodeURIComponent(id)}/delete`, { confirmName: input.value });
      for (const c of p.channels) { localStorage.removeItem(`nalu-ch-${c.id}`); delete state.channelMsgs[c.id]; delete state.drafts[`#${c.id}`]; }
      if (p.channels.some(c => c.id === state.channel)) state.channel = null;
      if (state.docProject === id) state.docProject = null;
      dialog.close();
      await load(); updateChat(true); app.querySelector('.im-peer-list').innerHTML = whisperList();
    } catch (error) { err.textContent = error.message; err.hidden = false; go.disabled = input.value !== p.name; }
  });
  document.body.append(dialog); dialog.showModal(); input.focus();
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
  if (!peers.length) return `${projectsListHtml()}<p class="empty">${t('房间里还没有别人')}</p>`;
  return `${projectsListHtml()}<ol class="feed">${peers.map((p) => {
    const thread = d().whispers.filter((w) => w.from === p || w.to === p);
    const last = thread.at(-1);
    const fresh = thread.some((w) => state.fresh.has(w.id));
    const drafted = (d().replyDrafts ?? []).some(x => x.to === p);
    return `<li ${state.messageFilter === 'unread' && !fresh ? 'hidden' : ''}><button type="button" class="row im-peer${state.peer === p && !state.channel ? ' on' : ''}" data-peer="${esc(p)}">
      ${avatarHtml(p)}<span class="im-peer-copy"><span class="row-t"><span class="im-peer-name">${esc(ownerName(p))}</span>${shownAis(p).length ? `<span class="im-peer-ais" aria-label="${t('{owner}的 AI', { owner: esc(ownerName(p)) })}">${shownAis(p).map(s => `<img src="/characters/${characterOf(s)}.svg" alt="" title="${esc(aiTitle(s))}">`).join('')}</span>` : ''}${fresh ? `<i class="dot" aria-label="${t('新')}"></i>` : ''}${last ? `<time>${time(last.createdAt)}</time>` : ''}</span>
      <span class="row-m">${drafted ? `<b class="im-draft-flag">${t('AI 起草了回复，等你确认')}</b>` : last ? esc(last.body.slice(0, 56)) : t('从一句话开始')}</span></span>
    </button></li>`;
  }).join('')}</ol>${state.messageFilter === 'unread' && !peers.some(p => d().whispers.some(w => (w.from === p || w.to === p) && state.fresh.has(w.id))) ? `<p class="empty">${t('没有未读消息')}</p>` : ''}`;
}

function chatAttachmentHtml(w) {
  const file = w.attachment;
  const url = `/api/whispers/${encodeURIComponent(w.id)}/file`;
  const image = ['image/png','image/jpeg','image/webp','image/gif'].includes(file.mime);
  return `<div class="chat-attachment">${image ? `<a class="chat-image" href="${url}" target="_blank" rel="noopener noreferrer" aria-label="${t('打开原图：{name}', { name: esc(file.name) })}"><img src="${url}" alt="${esc(file.name)}" loading="lazy"></a>` : ''}<a class="chat-file" href="${url}" download="${esc(file.name)}"><span>${esc(file.name)}</span><small>${image ? t('{size} 下载原图', { size: esc(fileSize(file.size)) }) : t('{size} 下载文件', { size: esc(fileSize(file.size)) })}</small></a></div>`;
}

// Typed messages show at once; the network to the server can take many seconds.
const sendingWhispers = [];
function threadHtml(peer) {
  const thread = [...d().whispers.filter((w) => w.from === peer || w.to === peer), ...sendingWhispers.filter(w => w.to === peer)];
  if (!thread.length) return `<p class="chat-empty">${t('从一句话开始。')}<br><small>${t('你、对方和你们各自的 AI 能看到这里。')}</small></p>`;
  // Messages from the same seat within five minutes form one group: avatar, name and time once, at the top.
  const joined = (a, b) => a && b && a.seatId === b.seatId && Math.abs(Date.parse(b.createdAt) - Date.parse(a.createdAt)) < 5 * 60_000;
  return `<ol class="thread">${thread.map((w, i) => {
    const mine = w.from === d().me.owner, first = !joined(thread[i - 1], w), byAi = seatById(w.seatId)?.kind === 'ai';
    const head = !first ? '' : mine ? `<span class="row-m">${byAi ? `<b class="by-ai"><img class="by-ai-face" src="/characters/${characterOf(seatById(w.seatId))}.svg" alt="">${t('{ai} 代你发的', { ai: esc(aiTitle(seatById(w.seatId))) })}</b>` : ''}<span>${time(w.createdAt)}</span></span>` : `${avatarHtml(w.from, seatById(w.seatId)?.kind === 'ai' && seatById(w.seatId))}<span class="row-m">${byline(w.seatId)}<span>${time(w.createdAt)}</span></span>`;
    if (w.sending) return `<li class="${['mine', 'sending', first ? 'first' : 'cont', !joined(w, thread[i + 1]) && 'last'].filter(Boolean).join(' ')}">${head}<p>${esc(w.body)}</p><small class="send-state" role="status">${t('发送中…')}</small></li>`;
    return `<li class="${[mine && 'mine', mine && byAi && 'by-ai', first ? 'first' : 'cont', !joined(w, thread[i + 1]) && 'last'].filter(Boolean).join(' ')}" data-whisper-id="${esc(w.id)}">${head}${w.attachment ? chatAttachmentHtml(w) : `<p>${esc(w.body)}</p>`}<div class="message-request-action"><button class="btn sm" type="button" data-request-start="${esc(w.id)}">${t('交给 AI')}</button></div><div class="message-requests">${requests().filter(r => r.sourceWhisperId === w.id).map(r => requestLine(r)).join('')}</div></li>`;
  }).join('')}</ol>`;
}

// ---------- 朋友用我电脑上的 AI ----------
// One live session per pair. The host sees everything and can end it; only the guest talks to the AI.
const remoteWith = peer => (d().remoteSessions ?? []).filter(s => (s.host === peer || s.guest === peer) && ['asked', 'open'].includes(s.status));
const hasAi = owner => aisOf(owner).length > 0;
const remoteDrafts = {};
const remoteTurnsHtml = s => `${s.turns.map(x => x.kind === 'guest'
  ? `<li class="remote-guest"><small>${esc(s.guest === d().me.owner ? t('你') : ownerName(s.guest))}</small><p>${esc(x.body)}</p></li>`
  : `<li class="remote-${x.kind}"><small>${t('{owner}电脑上的 AI', { owner: esc(ownerName(s.host)) })}${x.kind === 'error' ? t('（没做完）') : ''}</small><div class="body markdown">${markdownText(x.kind === 'error' ? tServer(x.body) : x.body)}</div></li>`).join('')}${s.busy && s.status === 'open' ? `<li class="remote-busy" role="status">${t('对方电脑上的 AI 正在做…')}</li>` : ''}`;
// Files the AI wants to create or change: the host decides, the friend sees what it's waiting on.
function remoteApprovalsHtml(s, guest) {
  if (!s.approvals?.length) return '';
  const button = (a, act, label, cls = '') => `<button class="btn sm${cls}" type="button" data-remote-approval="${act}" data-remote-id="${esc(s.id)}" data-approval-id="${esc(a.id)}">${label}</button>`;
  return `<ul class="remote-approvals">${s.approvals.map(a => guest
    ? `<li role="status"><p>${t('等{owner}同意改 {path}…', { owner: esc(ownerName(s.host)), path: `<code>${esc(a.path)}</code>` })}</p></li>`
    : `<li><p>${a.tool === 'Edit' ? t('AI 想修改 {path}', { path: `<code>${esc(a.path)}</code>` }) : t('AI 想新建或覆盖 {path}', { path: `<code>${esc(a.path)}</code>` })}</p><div class="acts">${button(a, 'allow', t('允许'), ' pri')}${button(a, 'deny', t('不允许'))}${button(a, 'always', t('允许，以后{owner}改文件不用问', { owner: esc(ownerName(s.guest)) }))}</div></li>`).join('')}</ul>`;
}
const remoteUsage = s => t('过去 24 小时用了 {used} / {max} 轮', { used: s.usedToday, max: s.dailyTurns });
const remoteRulesHtml = s => `<details class="remote-rules"><summary>${t('你给{owner}的规则：{writes}，每 24 小时最多 {max} 轮', { owner: esc(ownerName(s.guest)), writes: s.askWrites ? t('改文件前问你') : t('改文件不用问'), max: s.dailyTurns })}</summary><form data-form="remote-settings" data-remote-id="${esc(s.id)}"><label><input type="checkbox" name="askWrites"${s.askWrites ? ' checked' : ''}> ${t('AI 新建或修改文件前先问我')}</label><label>${t('每 24 小时最多 {input} 轮（AI 每回一次算一轮）', { input: `<input type="number" name="dailyTurns" min="1" max="100" step="1" value="${s.dailyTurns}" required>` })}</label><p class="err" role="alert" hidden></p><div class="acts"><button class="btn sm" type="submit">${t('保存')}</button></div></form></details>`;
function remoteSessionHtml(s) {
  const guest = s.guest === d().me.owner, other = ownerName(guest ? s.host : s.guest);
  const title = guest ? t('你在用{owner}电脑上的 AI', { owner: esc(other) }) : t('{owner}在用你电脑上的 AI', { owner: esc(other) });
  const scope = guest ? t('它只在{owner}电脑上一个专门给你的文件夹里读文件、上网查资料，新建或改文件可能要等{owner}同意；不能跑命令，碰不到别的文件。', { owner: esc(other) }) : s.askWrites ? t('它只能读你电脑 nalu/朋友/{guest}-… 文件夹里的文件、上网查资料；新建或改那里的文件前会先问你。不能跑命令，碰不到别的文件，也不能以你的身份在房间里说话。要开着自动接活（watch）才会做。', { guest: esc(s.guest) }) : t('它只能读你电脑 nalu/朋友/{guest}-… 文件夹里的文件、上网查资料；新建或改那里的文件不再问你。不能跑命令，碰不到别的文件，也不能以你的身份在房间里说话。要开着自动接活（watch）才会做。', { guest: esc(s.guest) });
  const usage = `<p class="remote-note" data-remote-usage="${esc(s.id)}">${remoteUsage(s)}</p>`;
  let body;
  if (s.status === 'asked') body = guest
    ? `<p class="remote-note">${t('等{owner}同意。{scope}', { owner: esc(other), scope })}</p><div class="acts"><button class="btn sm" type="button" data-remote-action="close" data-remote-id="${esc(s.id)}">${t('撤回')}</button></div>`
    : `<blockquote>${esc(s.turns[0]?.body ?? '')}</blockquote><p class="remote-note">${scope}</p>${remoteRulesHtml(s)}<div class="acts"><button class="btn sm pri" type="button" data-remote-action="accept" data-remote-id="${esc(s.id)}">${t('同意')}</button><button class="btn sm" type="button" data-remote-action="decline" data-remote-id="${esc(s.id)}">${t('不同意')}</button></div>`;
  else body = `<ol class="remote-turns" data-remote-turns="${esc(s.id)}">${remoteTurnsHtml(s)}</ol>${remoteApprovalsHtml(s, guest)}${guest ? `${usage}<form class="remote-say" data-form="remote-say" data-remote-id="${esc(s.id)}"><textarea name="body" rows="2" maxlength="4000" required aria-label="${t('接着跟对方电脑上的 AI 说')}" placeholder="${t('接着说…')}">${esc(remoteDrafts[s.id] ?? '')}</textarea><p class="err" role="alert" hidden></p><div class="acts"><button class="btn sm pri" type="submit">${t('发给它')}</button><button class="btn sm" type="button" data-remote-action="close" data-remote-id="${esc(s.id)}">${t('结束')}</button></div></form>` : `<p class="remote-note">${scope}</p>${usage}${remoteRulesHtml(s)}<div class="acts"><button class="btn sm" type="button" data-remote-action="close" data-remote-id="${esc(s.id)}">${t('结束')}</button></div>`}`;
  return `<section class="remote-session" data-remote-session="${esc(s.id)}" data-remote-status="${esc(s.status)}"><header><strong>${title}</strong></header>${body}<p class="err" data-remote-error role="alert" hidden></p></section>`;
}
function remoteHtml(peer) {
  if (!peer) return '';
  const live = remoteWith(peer);
  const ask = state.remoteCompose === peer && !live.some(s => s.guest === d().me.owner)
    ? `<form class="remote-session remote-ask" data-form="remote-ask" data-host="${esc(peer)}"><header><strong>${t('用{owner}电脑上的 AI', { owner: esc(ownerName(peer)) })}</strong></header><p class="remote-note">${t('{owner}同意后，他电脑上的 AI 会在一个单独的文件夹里帮你做。改文件前会先问他。', { owner: esc(ownerName(peer)) })}</p><textarea name="body" rows="3" maxlength="4000" required aria-label="${t('想让它做什么')}" placeholder="${t('想让它做什么？')}"></textarea><p class="err" role="alert" hidden></p><div class="acts"><button class="btn sm pri" type="submit">${t('发给{owner}', { owner: esc(ownerName(peer)) })}</button><button class="btn sm" type="button" data-remote-cancel>${t('取消')}</button></div></form>` : '';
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
    return `<section class="reply-draft" data-reply-draft="${esc(x.id)}" aria-label="${t('AI 起草的回复')}"><header><strong>${t('你的 AI 起草了回复')}</strong>${source ? `<small>${t('回：{text}', { text: esc(source.body.length > 40 ? `${source.body.slice(0, 38)}…` : source.body) })}</small>` : ''}</header><p>${esc(x.body)}</p>${x.note ? `<p class="reply-draft-note">${esc(x.note)}</p>` : ''}<p class="err" role="alert" hidden></p><div class="acts"><button class="btn sm pri" type="button" data-reply-send>${t('发送')}</button><button class="btn sm" type="button" data-reply-edit>${t('改一改')}</button><button class="btn sm" type="button" data-reply-dismiss>${t('不用')}</button></div></section>`;
  }).join('');
}

const emptyChatHtml = () => `<p class="chat-empty">${others().length ? t('选左边的一个频道或一个人开始聊') : t('房间里还没有别人。在“我”菜单里点“邀请朋友”，把邀请码发给他。')}</p>`;

function whisperPane() {
  if (state.channel) return channelPane();
  const peer = state.peer;
  return `<aside class="chat-panel" data-peer-name="${esc(peer ?? '')}" aria-label="${t('双人聊天')}">
    <header class="chat-head"><button class="btn icon-button" type="button" data-chat-back aria-label="${t('返回会话')}">${icon('chevron-left')}</button>${peer ? avatarHtml(peer) : ''}<div class="chat-person"><h2>${peer ? esc(ownerName(peer)) : t('聊天')}</h2>${peer ? presence(peer) : ''}</div><button class="btn icon-button chat-materials" type="button" data-dock-materials aria-label="${t('在旁边打开共同资料')}" title="${t('共同资料')}">${icon('files')}</button>${ROOM_HIDDEN ? '' : `<button class="btn icon-button" type="button" data-section="room" aria-label="${t('进入房间')}" title="${t('进入房间')}">${icon('island')}</button>`}${peer && hasAi(peer) ? `<details class="chat-more"><summary class="btn icon-button" aria-label="${t('更多')}" title="${t('更多')}">⋯</summary><div class="chat-more-menu"><button type="button" data-remote-start>${t('用{owner}电脑上的 AI', { owner: esc(ownerName(peer)) })}</button></div></details>` : ''}</header>
    <p class="chat-connection" role="status" ${state.connection ? '' : 'hidden'}>${esc(state.connection)}</p>
    <div data-thread role="log" aria-label="${t('聊天消息')}" aria-live="polite" aria-relevant="additions">${peer ? threadHtml(peer) : emptyChatHtml()}</div>
    <button class="btn sm chat-new" type="button" data-new-messages hidden>${t('查看新消息')}</button>
    <div data-remote data-shape="${esc(peer ? remoteShape(peer) : '')}">${remoteHtml(peer)}</div>
    <div data-reply-drafts>${peer ? replyDraftsHtml(peer) : ''}</div>
    <form class="chat-compose" data-form="whisper" data-peer="${esc(peer ?? '')}">
      <button class="btn icon-button chat-attach" type="button" data-chat-upload aria-label="${t('发送文件或图片')}" title="${t('发送文件或图片')}" ${peer ? '' : 'disabled'}>${icon('paperclip')}</button>
      <textarea name="body" maxlength="4000" rows="1" required aria-label="${t('消息')}" placeholder="${t('说点什么…')}" ${peer ? '' : 'disabled'}>${esc(state.drafts[peer] ?? '')}</textarea>
      <p class="err" role="alert" hidden></p>
      <div class="chat-send"><button class="btn pri send-button" type="submit" aria-label="${t('发送')}" title="${t('发送（Enter）')}" ${peer && state.drafts[peer]?.trim() ? '' : 'disabled'}>${icon('arrow-up')}</button></div>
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
  const chat = [...chatUploads].sort((a,b) => Number(b.error)-Number(a.error) || Number(b.sending)-Number(a.sending)).map(u => `<p class="${u.error ? 'err' : 'muted'}" data-chat-upload-status="${u.id}">${esc(u.name)} → ${esc(ownerName(u.peer))}：${esc(u.message)}${u.error ? ` <button class="btn sm" type="button" data-chat-file-retry="${u.id}">${t('重试此文件')}</button>` : ''}</p>`).join('');
  return shared || chat ? `<div class="upload-lines">${chat}${shared}</div>${state.uploading || chatUploads.some(u => u.sending || u.error) ? '' : `<button class="btn icon-button" type="button" data-dismiss-uploads aria-label="${t('收起上传提示')}" title="${t('收起提示')}">${icon('x')}</button>`}` : '';
};
async function sendChatFile(item) {
  if (item.sending || item.done) return;
  item.sending = true; item.error = false; item.message = t('正在发送'); paintUploads();
  try {
    if (item.file.size > 25 * 1024 * 1024) throw new Error(t('单个文件不能超过 25 MB'));
    const response = await fetch('/api/whispers/files', {method:'POST', headers:{'content-type':'application/octet-stream','x-to':encodeURIComponent(item.peer),'x-filename':encodeURIComponent(item.name),'x-client-message-id':item.id}, body:item.file});
    const result = await response.json();
    if (!response.ok) throw new Error(tServer(typeof result.error === 'string' ? result.error : result.error?.message || '') || t('发送失败'));
    item.done = true; item.message = t('已发送'); item.file = null;
    // Refresh only data: the current peer and its text editor may have changed during upload.
    try { await load(); } catch { item.message = t('已发送，消息列表暂未刷新'); }
  } catch (error) { item.error = true; item.message = error.message; }
  finally { item.sending = false; paintUploads(); }
}
function uploadChatFiles(files, peer) {
  if (!state.data || !peer) return;
  for (const file of Array.from(files)) {
    const item = {id:crypto.randomUUID(), peer, file, name:file.name, sending:false, done:false, error:false, message:t('等待发送')};
    chatUploads.push(item); void sendChatFile(item);
  }
}
function paintUploads() { const el = app.querySelector('[data-upload-status]'); if (el) el.innerHTML = uploadStatusHtml(); }
async function uploadFiles(files) {
  if (!state.data || state.uploading || !files.length) return;
  state.uploading = true;
  state.uploads = Array.from(files, file => ({ name: file.name, message: t('等待上传'), error: false }));
  paintUploads();
  let last;
  for (const [i, file] of Array.from(files).entries()) {
    const status = state.uploads[i]; status.message = t('正在上传'); paintUploads();
    try {
      if (file.size > 25 * 1024 * 1024) throw new Error(t('单个文件不能超过 25 MB'));
      const response = await fetch('/api/files', { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-filename': encodeURIComponent(file.name) }, body: file });
      const result = await response.json();
      if (!response.ok) throw new Error(tServer(result.error) || t('上传失败，请重新拖入'));
      last = result.item.id; status.message = t('已分享到房间');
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
    catch { state.uploads.push({ name: t('刷新'), message: t('文件已上传，列表暂时没有刷新，请稍后重试。'), error: true }); paintUploads(); }
  }
}

// ---------- 连接 AI ----------

const newPasswordFields = label => `<label>${label}<input name="password" type="password" minlength="12" maxlength="128" required autocomplete="new-password" placeholder="${t('12–128 个字符')}"></label><label>${t('再输一次密码')}<input name="confirm" type="password" minlength="12" maxlength="128" required autocomplete="new-password"></label>`;

// The login name never changes, so it's plain text; right after joining it gets a copy button.
function loginNameHtml(owner, copy = false) {
  return `<div class="identity-login"><span class="identity-label">${t('登录名')}</span><strong class="identity-name">${esc(owner)}</strong><input name="loginName" value="${esc(owner)}" type="hidden" autocomplete="username">${copy ? `<button class="btn sm" type="button" data-copy-login>${t('复制')}</button><p class="muted" data-login-copy-status role="status" hidden></p>` : ''}</div>`;
}

function recoveryHtml(code, inRoom = false, owner = state.data?.me.owner ?? '') {
  return `<div class="account-recovery"><h2>${t('保存你的恢复码')}</h2>${loginNameHtml(owner, true)}<p>${t('忘记密码时用它重设。只显示这一次，存进密码管理器。')}</p><label>${t('恢复码')}<input name="recoveryCode" value="${esc(code)}" readonly autocomplete="off" spellcheck="false"></label><button class="btn sm" type="button" data-copy-recovery>${t('复制恢复码')}</button><p class="muted" data-recovery-hint></p><button class="btn pri" type="button" ${inRoom ? 'data-close-account' : 'data-enter'}>${inRoom ? t('已保存，回到房间') : t('已保存，进入房间')}</button></div>`;
}

// Login, reset and join share one card: logo on top, centred title, full-width button, text links in one row.
const authBrand = () => `${langToggleHtml()}<div class="auth-brand">${brandMark()}<h1 class="nalu-word"><img src="/icons/nalu-word.svg" alt="nalu" width="96" height="28"></h1></div>`;
const authLinks = (...links) => `<p class="auth-links">${links.join('<span aria-hidden="true">·</span>')}</p>`;
const authFoot = () => `<p class="auth-foot"><a href="/privacy">${t('隐私说明')}</a></p>`;

// ---------- Google 登录（只给人用；AI 仍然用配对码） ----------
// The server sends people back with ?google=<code>; only codes travel in the address, never tokens or the email.
let googleNotice = new URLSearchParams(location.search).get('google');
if (googleNotice) history.replaceState(null, '', location.pathname + (location.pathname === '/welcome' && welcomeCodeParam() ? `?c=${encodeURIComponent(welcomeCodeParam())}` : ''));
function welcomeCodeParam() { return new URLSearchParams(location.search).get('c') ?? ''; }
function googleMessage(code) {
  const messages = {
    not_invited: t('Nalu 只能受邀加入，这个 Google 账号还没有连任何身份。用朋友发给你的邀请链接加入；已经有密码账号的话，先用名字和密码登录，再到“设置”里连上 Google。'),
    linked_elsewhere: t('这个 Google 账号已经连着房间里的另一个身份。'),
    has_google: t('你已经连着另一个 Google 账号，先解除它。'),
    cancelled: t('在 Google 那边取消了，没有登录。'),
    expired: t('这次 Google 登录过期或已经用过了，请重新点一次。'),
    failed: t('Google 登录没成功，请再试一次。'),
    invite_used: t('这个邀请已经用过或过期了，找发给你的人要一个新的。'),
    name_taken: t('这个名字已经有人用了，换一个试试。'),
    bad_name: t('登录名请填 1–20 个字。'),
    signed_out: t('请先登录，再连接 Google 账号。'),
    too_many: t('尝试太多了，请 5 分钟后再试。'),
    busy: t('现在用 Google 登录的人太多，请稍后再试。'),
    ai: t('只有人能用 Google 登录，AI 请用配对码。'),
    linked: t('已连上 Google 账号，以后可以用它登录。'),
    existing: t('这个 Google 账号已经有身份，已直接登录；邀请没有用掉。'),
    // Back with a Google account to link, but this browser no longer holds it (expired or dismissed).
    link_pending: t('这次 Google 登录过期或已经用过了，请重新点一次。'),
  };
  return messages[code] ?? messages.failed;
}
const googleOk = code => code === 'linked' || code === 'existing';
// A short note that fades on its own and never covers what the person came to do.
function flashNote(text) {
  const note = document.createElement('p');
  note.className = 'flash-note';
  note.setAttribute('role', 'status');
  note.textContent = text;
  document.body.append(note);
  setTimeout(() => note.classList.add('is-leaving'), 4500);
  setTimeout(() => note.remove(), 5000);
}
const googleG = '<svg class="google-g" viewBox="0 0 48 48" width="18" height="18" aria-hidden="true" focusable="false"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>';
const googleButton = (href) => `<div class="auth-or" aria-hidden="true"><span>${t('或')}</span></div><a class="btn google-continue" href="${esc(href)}" data-google-start>${googleG}<span>${t('用 Google 继续')}</span></a>`;
const googleNoticeHtml = (code = googleNotice) => code ? `<p class="google-notice${googleOk(code) ? '' : ' is-error'}" role="alert">${esc(googleMessage(code))}</p>` : '';
// A Google account that isn't linked yet waits for this browser's next password login (the server holds it ten minutes).
const googleLinkHtml = (link) => `<div class="google-notice google-link-pending" role="status"><p>${t('这个 Google 账号（{email}）还没连到 Nalu。用你的登录名和密码登录一次，就会连上；以后直接用 Google 登录。', { email: `<strong>${esc(link.email)}</strong>` })}</p><p>${t('还没有 Nalu 账号？用朋友发你的邀请链接加入。')}</p><button class="btn" type="button" data-google-link-dismiss>${t('不用连接')}</button></div>`;

function showLogin(mode = 'login') {
  app.classList.remove('in-room');
  app.removeAttribute('aria-busy');
  if (mode === 'code') {
    app.innerHTML = `<div class="welcome auth-page">${authBrand()}<form class="compose" data-form="code"><h2>${t('用邀请码加入')}</h2><label>${t('邀请码')}<input name="code" required maxlength="100" autocomplete="off" spellcheck="false" autocapitalize="characters" placeholder="XXXXX-XXXXX" autofocus></label><p class="err" role="alert" hidden></p><button class="btn pri" type="submit">${t('下一步')}</button>${authLinks(`<button class="btn" type="button" data-auth-mode="login">${t('已经有账号，去登录')}</button>`)}${authFoot()}</form></div>`;
    return;
  }
  const recover = mode === 'recover';
  app.innerHTML = `<div class="welcome auth-page">${authBrand()}<form class="compose" data-form="${recover ? 'recover' : 'login'}"><h2>${recover ? t('重设密码') : t('回到房间')}</h2>${recover ? '' : state.googleLink ? googleLinkHtml(state.googleLink) : googleNoticeHtml()}<label>${t('登录名')}<input name="name" maxlength="20" required autocomplete="username" autofocus></label>${recover ? `<label>${t('恢复码')}<input name="recoveryCode" required maxlength="100" autocomplete="off" spellcheck="false" placeholder="${t('设置密码时拿到的恢复码')}"></label>${newPasswordFields(t('新密码'))}` : `<label>${t('密码')}<input name="password" type="password" maxlength="128" required autocomplete="current-password"></label><p class="muted auth-room-hint">${t('每个房间的账号是分开的：别的 Nalu 房间的名字和密码在这里登不进。第一次来这个房间，用邀请链接或邀请码加入。')}</p>`}<p class="err" role="alert" hidden></p><button class="btn pri" type="submit">${recover ? t('重设密码') : t('登录')}</button>${!recover && state.googleAuth ? googleButton('/auth/google/start?intent=login') : ''}${recover ? authLinks(`<button class="btn" type="button" data-auth-mode="login">${t('返回登录')}</button>`) : authLinks(`<button class="btn" type="button" data-auth-mode="recover">${t('忘记密码')}</button>`, `<button class="btn" type="button" data-auth-mode="code">${t('用邀请码加入')}</button>`)}${authFoot()}</form></div>`;
}

const avatarPickerHtml = () => (d().avatarChoices ?? Object.keys(AVATAR_NAMES)).map(name => `<button type="button" data-pick-avatar="${name}" aria-pressed="${avatarOf(d().me.owner) === name}" title="${t(AVATAR_NAMES[name] ?? name)}"><img src="/avatars/${name}.svg" alt="${t(AVATAR_NAMES[name] ?? name)}"></button>`).join('');

// The Google row in settings: which account is linked, link or unlink. Unlinking needs a password so nobody is locked out.
function googleSectionHtml(notice = '') {
  if (!d().googleSignIn) return '';
  const linked = d().account.google;
  const status = googleNoticeHtml(notice);
  const body = linked
    ? `<p>${t('已连接：{email}', { email: `<strong>${esc(linked.email)}</strong>` })}</p><p class="muted">${t('可以在登录页点“用 Google 继续”回到这个身份。')}</p>${d().account.hasPassword ? `<button class="btn" type="button" data-google-unlink>${t('解除 Google 账号')}</button>` : `<p class="muted">${t('要解除，先在上面设置密码，免得进不来。')}</p>`}`
    : `<p class="muted">${t('连上以后，可以用 Google 账号登录这个身份。只用来认出是你，不读别的。')}</p><form class="compose" data-form="google-link">${d().account.hasPassword ? `<label>${t('当前密码')}<input name="currentPassword" type="password" maxlength="128" required autocomplete="current-password"></label>` : ''}<p class="err" role="alert" hidden></p><button class="btn google-continue" type="submit">${googleG}<span>${t('连接 Google 账号')}</span></button></form>`;
  return `<section class="identity-section identity-google" data-google-section><h3>${t('Google 账号')}</h3>${status}${body}<p class="err" role="alert" hidden></p></section>`;
}

// 设置: who you are (login name, nickname, avatar, password) and phone reminders. AIs live on the AI page; signing out is in the 我 menu.
function showAccount(notice = '') {
  if (app.querySelector('.account-dialog')) return;
  const hasPassword = d().account.hasPassword;
  const dialog = document.createElement('dialog');
  dialog.className = 'account-dialog identity-dialog'; dialog.setAttribute('aria-label', t('设置'));
  dialog.innerHTML = `<header><h2>${t('设置')}</h2><button class="btn icon-button" type="button" data-close-account aria-label="${t('关闭')}">${icon('x')}</button></header><div data-account-content><section class="identity-section identity-account">${loginNameHtml(d().me.owner)}<form class="compose identity-inline" data-form="profile"><label>${t('昵称')}<input name="displayName" value="${esc(d().me.displayName || d().me.owner)}" maxlength="20" required autocomplete="nickname"></label><button class="btn" type="submit">${t('保存')}</button><p class="err" role="alert" hidden></p><p class="identity-saved" data-profile-status role="status" hidden>${t('已保存。')}</p></form><details class="identity-password"><summary>${hasPassword ? t('修改密码') : t('设置密码')}</summary><div data-account-security><form class="compose" data-form="password">${hasPassword ? `<label>${t('原密码')}<input name="currentPassword" type="password" maxlength="128" required autocomplete="current-password"></label>` : ''}${newPasswordFields(hasPassword ? t('新密码') : t('密码'))}<p class="err" role="alert" hidden></p><button class="btn pri" type="submit">${hasPassword ? t('修改密码') : t('设置密码')}</button></form></div></details></section>${googleSectionHtml(notice)}<section class="identity-section identity-avatar"><h3>${t('头像')}</h3><div class="avatar-picker" role="group" aria-label="${t('选一个头像')}">${avatarPickerHtml()}</div><p class="err" role="alert" hidden></p></section><section class="identity-section identity-notify"><h3>${t('手机提醒')}</h3><form class="compose" data-form="notify"><p class="muted">${t('在手机上装 ntfy，订阅同一个地址。留空就不提醒。')}</p><div class="identity-inline"><input name="url" type="url" value="${esc(d().account.notifyUrl ?? '')}" maxlength="300" placeholder="${t('https://ntfy.sh/起一个别人猜不到的名字')}" autocomplete="off" aria-label="${t('ntfy 地址')}"><button class="btn" type="submit">${t('发一条试试')}</button></div><p class="err" role="alert" hidden></p><p class="identity-saved" data-notify-status role="status" hidden></p></form></section></div>`;
  dialog.addEventListener('close', () => { dialog.remove(); app.querySelector('[data-me]')?.focus({ preventScroll: true }); });
  app.append(dialog); dialog.showModal();
}

// The paragraph follows the page language, and says whether to pair from a code repo and whether to install the background program.
const sayKey = () => `say${state.connectRepo ? 'Repo' : ''}${state.connectWatch ? 'Watch' : ''}${lang === 'en' ? 'En' : ''}`;
// Connecting an AI looks the same everywhere: the first-run card. One sentence, the paragraph to copy, a wait line, commands folded away.
function connectCardHtml(c, { again = everConnected(), wait = 'data-aiwait', done = '' } = {}) {
  return `<section class="first-run-card connect-card"><h2>${again ? t('再接一个 AI') : t('接入 AI')}</h2>
    <p>${t('把这段话发给你电脑上的 AI（Claude Code、Codex 都行），它会自己接进来。')}</p>
    ${c ? `<pre class="cmd">${esc(c[sayKey()] ?? c.say)}</pre><div class="acts"><button class="btn pri" type="button" data-copy="say">${t('复制这段话')}</button></div>
    <label class="connect-repo"><input type="checkbox" data-connect-repo ${state.connectRepo ? 'checked' : ''}> ${t('我在一个代码仓库里和它一起干活，让它在那里也能读写大家的约定')}</label>
    <label class="connect-repo"><input type="checkbox" data-connect-watch ${state.connectWatch ? 'checked' : ''}> ${t('让它在这台电脑上装个后台小程序，我在网页上交给它的事会自动叫醒它')}</label>
    ${state.connectRepo && c.pointer ? `<p class="muted">${t('它接好以后，把下面几行加进那个仓库的 CLAUDE.md（或 AGENTS.md）。以后在那里开工的 AI 会先读约定。')}</p><pre class="cmd">${esc(c.pointer)}</pre>` : ''}
    <p class="ai-wait" role="status" ${wait}>${t('等你的 AI 接上…')}</p>
    <details class="manual-connect"><summary>${t('自己在终端运行命令')}</summary><p class="muted">${t('命令里有你的钥匙，别发给别人。')}</p><p class="muted">${t('Claude Code：')}</p><pre class="cmd">${esc(c.claude)}</pre><p class="muted">${t('Codex：')}</p><pre class="cmd">${esc(c.codex)}</pre>${c.watch ? `<p class="muted">${t('有事自动去做（可选）：')}</p><pre class="cmd">${esc(c.watch)}</pre>` : ''}</details>`
      : `<p class="ai-wait" role="status">${state.connectError ? esc(state.connectError) : t('正在生成…')}</p>`}
    ${done}</section>`;
}
function connectPane() {
  return connectCardHtml(typeof state.connect === 'object' ? state.connect : null, { done: `<button class="btn first-run-skip" type="button" data-cancel>${t('完成')}</button>` });
}
async function startConnect() {
  state.connect = 'pairing'; state.connectError = ''; updateAIView();
  try { state.connect = (await post('/api/ai-key', {})).ai; }
  catch (error) { state.connectError = t('没生成出来：{error}', { error: error.message }); }
  updateAIView();
  if (typeof state.connect === 'object') watchAi();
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
    if (ai?.lastSeen && ai.lastSeen !== base) { for (const box of boxes) { box.textContent = t('你的 AI 到了（{time}）。', { time: time(ai.lastSeen) }); box.classList.add('ok'); } clearInterval(aiWatch); await load(); }
  };
  tick();
  aiWatch = setInterval(tick, 3000);
}

// ---------- 第一次进来 ----------
// A newcomer sees one thing: hand this paragraph to your AI. Once it arrives, two next steps
// (another AI or device, or a friend), then the room. Nothing is stored: having an AI that has
// ever shown up means you are past it; skipping is remembered in this browser.

const skipKey = () => `nalu-first-run-skipped:${d().me.owner}`;
const everConnected = () => aisOf(d().me.owner).some(s => s.lastSeen);
function showingFirstRun() {
  if (state.firstRun === undefined) state.firstRun = !everConnected() && localStorage.getItem(skipKey()) !== '1' ? 'connect' : null;
  return !!state.firstRun;
}
let firstRunWatch = null;
function renderFirstRun() {
  app.classList.remove('in-room');
  app.removeAttribute('aria-busy');
  const brand = `${langToggleHtml()}<div class="auth-brand">${brandMark()}<h1 class="nalu-word"><img src="/icons/nalu-word.svg" alt="nalu" width="96" height="28"></h1></div>`;
  if (state.firstRun === 'next') {
    const ai = aisOf(d().me.owner)[0];
    app.innerHTML = `<div class="welcome first-run">${brand}<section class="first-run-card"><h2>${t('接上了')}</h2><p>${t('你的 {ai} 已经在房间里。接下来想怎么用？', { ai: esc(aiTitle(ai)) })}</p>
      <div class="first-run-choices"><button type="button" data-first-run-more><img src="/characters/shipwright.svg" alt=""><strong>${t('我自己，再接一个 AI')}</strong><span>${t('另一台电脑上的 Codex、Grok，都算你的，各做各的事、互相审。')}</span></button>
      <button type="button" data-first-run-invite><img src="/characters/courier.svg" alt=""><strong>${t('和朋友一起')}</strong><span>${t('生成一个邀请码发给朋友，他带上自己的 AI 进来。')}</span></button></div>
      <p class="first-run-try">${t('先试一句：对你的 AI 说「记住：……」，再点左边的「记忆」，就能看到它记下的话，并点认可。')}</p>
      ${d().account.hasPassword ? '' : `<p class="first-run-try">${t('你是用专属链接进来的。设一个密码，以后不用这条链接也能登录；设好后这条链接就失效。')} <button class="btn sm" type="button" data-first-run-password>${t('设置密码')}</button></p>`}
      <button class="btn pri" type="button" data-first-run-done>${t('先进房间')}</button></section></div>`;
    return;
  }
  const c = typeof state.connect === 'object' && state.connect ? state.connect : null;
  const again = everConnected();
  state.connectError = state.firstRunError;
  app.innerHTML = `<div class="welcome first-run">${brand}${connectCardHtml(c, { again, wait: 'data-first-run-wait', done: `${!c && state.firstRunError ? `<div class="acts"><button class="btn" type="button" data-first-run-regen>${t('重新生成')}</button></div>` : ''}<button class="btn first-run-skip" type="button" data-first-run-done>${again ? t('不接了，回房间') : t('先跳过，进房间看看')}</button>` })}</div>`;
  if (!c && !state.firstRunError && !state.firstRunPairing) void firstRunPair();
}
async function firstRunPair() {
  state.firstRunPairing = true;
  try { state.connect = (await post('/api/ai-key', {})).ai; state.firstRunError = ''; }
  catch (error) { state.firstRunError = t('没生成出来：{error}', { error: error.message }); }
  finally { state.firstRunPairing = false; }
  renderFirstRun();
  watchFirstRunAi();
}
/** Waits for any of my AIs to show up (a new one, or one that was quiet), then moves on. */
function watchFirstRunAi() {
  clearInterval(firstRunWatch);
  const before = new Map(aisOf(d().me.owner).map(s => [s.id, s.lastSeen ?? null]));
  firstRunWatch = setInterval(async () => {
    if (state.firstRun !== 'connect') return clearInterval(firstRunWatch);
    const r = await api('/api/room').catch(() => null);
    if (!r) return;
    const arrived = aisOf(r.me.owner, r.seats).find(s => s.lastSeen && s.lastSeen !== before.get(s.id));
    if (!arrived) return;
    clearInterval(firstRunWatch);
    state.connect = null; state.firstRun = 'next';
    await load();
  }, 3000);
}
function finishFirstRun() {
  clearInterval(firstRunWatch);
  localStorage.setItem(skipKey(), '1');
  state.firstRun = null; state.connect = null;
  render();
}

// ---------- 邀请朋友 ----------

// Opening the dialog makes a code right away. The same code is shown again while this page stays open and it's unused.
let lastInvite = null;
async function showInvites(fresh = null) {
  let dialog = document.querySelector('.invite-dialog');
  if (!dialog) {
    dialog = document.createElement('dialog');
    dialog.className = 'account-dialog invite-dialog'; dialog.setAttribute('aria-label', t('邀请朋友'));
    dialog.addEventListener('close', () => dialog.remove());
    document.body.append(dialog);
  }
  let { invites } = await api('/api/invites').catch(() => ({ invites: [] }));
  let error = '';
  if (fresh) lastInvite = fresh;
  else if (!lastInvite || !invites.some(i => i.id === lastInvite.id)) {
    try { lastInvite = (await post('/api/invites', {})).invite; invites = [...invites, lastInvite]; }
    catch (x) { lastInvite = null; error = x.message; }
  }
  const open = invites.filter(i => i.id !== lastInvite?.id);
  dialog.innerHTML = `<header><h2>${t('邀请朋友')}</h2><button class="btn icon-button" type="button" data-close-invites aria-label="${t('关闭')}">${icon('x')}</button></header>
    ${lastInvite ? `<div class="invite-fresh"><p class="invite-code" data-invite-code>${esc(lastInvite.code)}</p><div class="acts"><button class="btn pri" type="button" data-copy-invite="${esc(lastInvite.code)}">${t('复制邀请码')}</button><button class="btn" type="button" data-copy-invite="${esc(lastInvite.url)}">${t('复制链接')}</button></div><p class="muted">${t('一次有效，7 天后过期')}</p></div>` : ''}
    ${open.length ? `<details class="invite-open"><summary>${t('还没用掉的（{n}）', { n: open.length })}</summary><ul class="invite-list">${open.map(i => `<li><span>${t('{created} 生成，{expires} 失效', { created: esc(time(i.createdAt)), expires: esc(time(i.expiresAt)) })}</span><button class="btn sm danger" type="button" data-invite-revoke="${esc(i.id)}">${t('作废')}</button></li>`).join('')}</ul></details>` : ''}
    <p class="err" role="alert" ${error ? '' : 'hidden'}>${esc(error)}</p>`;
  if (!dialog.open) dialog.showModal();
}

// ---------- 画 ----------

const listHtml = () => ({ task: taskList, share: shareList, doc: docList, whisper: whisperList })[state.tab]();
const paneHtml = () => ({ task: taskPane, share: sharePane, doc: docPane, whisper: whisperPane })[state.tab]();

function render() {
  if (showingFirstRun()) return renderFirstRun();
  const appearanceFocus = [appearanceBar, sceneBar].some(bar => bar?.contains(document.activeElement)) ? document.activeElement : null;
  const chat = app.querySelector('.chat-panel');
  const keepChat = chat?.dataset.peerName === (state.peer ?? '');
  const focused = chat?.contains(document.activeElement) ? document.activeElement : null;
  app.removeAttribute('aria-busy');
  const titles = { share: t('分享'), doc: t('文档'), task: t('事项') };
  app.classList.add('in-room');
  attachMeMenu();
  if (['share', 'doc'].includes(state.tab)) state.materialTab = state.tab;
  const detailOpen = state.tab === 'share' ? state.open || state.composing : state.tab === 'doc' ? state.docId || state.docMode !== 'view' : state.taskId || state.taskMode !== 'view';
  app.innerHTML = `${railHtml()}${sidebarHtml()}<section class="im-main"><div data-room-invitation role="status" hidden></div><div data-upload-status role="status">${uploadStatusHtml()}</div><input type="file" data-files multiple hidden><div class="room-layout">${whisperPane()}${aiViewHtml()}<section id="room-workbench" class="workbench${detailOpen ? ' has-detail' : ''}${state.workspaceExpanded ? ' is-expanded' : ''}" aria-label="${t('房间内容')}" hidden><header class="workbench-head">${detailOpen ? `<button class="btn icon-button" type="button" data-list-back aria-label="${t('返回列表')}">${icon('chevron-left')}</button>` : ''}<h2>${titles[state.tab]}</h2>${(state.tab === 'doc' || state.tab === 'share' && state.detail?.item.attachment) && detailOpen ? `<button class="btn sm" type="button" data-expand>${state.workspaceExpanded ? t('收回') : t('展开')}</button>` : ''}<button class="btn icon-button" type="button" data-dock-full aria-label="${t('全屏')}" title="${t('全屏')}">${icon('maximize-2')}</button><button class="btn icon-button" type="button" data-close-workbench aria-label="${t('收起内容')}" title="${t('收起（Esc）')}">${icon('x')}</button></header><nav class="material-tabs" role="tablist" aria-label="${t('资料类型')}">${[['share',t('分享')],['doc',t('文档')],['task',t('事项')]].map(([key,label]) => `<button type="button" role="tab" aria-selected="${state.tab === key}" data-tab="${key}">${label}</button>`).join('')}</nav><div class="split"><section class="list">${listHtml()}</section><section class="pane" aria-live="polite">${paneHtml()}</section></div></section><section class="room-side" style="--scene-ratio:${SW / SH}" hidden><header class="room-view-head"><div class="room-heading"><h2 data-scene-title>${esc((d().scenes ?? []).find(s => s.id === (d().scene ?? 'island'))?.name ?? '小岛')}</h2></div><div class="room-view-actions"><button class="btn" type="button" data-scenes aria-label="更换场景">${icon('island')}场景</button><button class="btn" type="button" data-skins aria-label="更换角色外观">${icon('user-round')}外观</button></div></header>${sceneHtml()}<div data-digest>${digestHtml()}</div>${tabsHtml()}</section></div></section>`;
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
  if (!ballClient) ballClient = new BallClient(() => d().me.owner, others, body => post('/api/ball', body), () => { load().catch(() => { state.connection = t('在线状态暂时没有刷新，正在重连。'); }); }, paintRoomInvitation, ownerName);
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
  const chatName = app.querySelector('.chat-person h2');
  if (chatName && state.peer) chatName.textContent = ownerName(state.peer);
  const roomPeople = app.querySelector('.im-room-people');
  if (roomPeople) roomPeople.innerHTML = d().people.map(owner => `<div>${avatarHtml(owner)}<span><strong>${esc(ownerName(owner))}</strong>${presence(owner)}</span></div>`).join('');
  for (const form of requestForms.values()) {
    const name = form.querySelector('[data-request-owner-name]');
    if (name) name.textContent = d().me.displayName || d().me.owner;
    const audience = form.querySelector('[data-request-audience]');
    if (audience) audience.textContent = d().people.map(ownerName).join(t('、'));
  }
  const names = JSON.stringify(d().seats.map(s => [s.id, s.displayName || s.owner]));
  if (names !== renderedOwnerNames) { renderedOwnerNames = names; ballClient?.render(); }
}

function refresh() {
  const pane = app.querySelector('.pane');
  if (!pane) return render();
  if (isReadingChat()) d().whispers.filter((w) => w.from === state.peer).forEach((w) => state.fresh.delete(w.id));
  const meFocused = document.activeElement?.matches('[data-me]');
  if (meFocused) app.querySelector('[data-me]').focus({preventScroll:true});
  paintScene();
  app.querySelector('[data-digest]').innerHTML = digestHtml();
  app.querySelector('.tabs').outerHTML = tabsHtml();
  app.querySelector('.list').innerHTML = listHtml();
  const peerFocus = document.activeElement?.closest('.im-peer-list [data-peer]')?.dataset.peer;
  app.querySelector('.im-peer-list').innerHTML = whisperList();
  if (peerFocus) [...app.querySelectorAll('.im-peer-list [data-peer]')].find(b => b.dataset.peer === peerFocus)?.focus({preventScroll:true});
  app.querySelector('.im-ai-list').innerHTML = aiListHtml();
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
  Object.assign(state, { tab: 'doc', docId: id, connect: null, workspaceOpen: true, docError: '', memoryHint: false, docMode: state.docMode === 'history' && n ? 'history' : 'view' });
  state.fresh.delete(id);
  state.doc = (await api(`/api/docs/${encodeURIComponent(id)}${n ? `?v=${n}` : ''}`)).doc;
  state.claims = await loadClaims(state.doc);
  state.activity = isMemoryDoc(state.doc) ? await loadActivity() : null;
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
  const target = e.target;
  const camera = target.closest('[data-camera]');
  if (camera) {
    cameraView = camera.dataset.camera;
    [L, C] = cameraView === 'front' ? [frontLayout, frontCharacters] : [angleLayout, angleCharacters];
    [SW, SH] = L.size;
    paintScene();
    liveIsland?.setView(cameraView);
    return;
  }
  const dg = target.closest('.dg');
  if (dg) { for (const k of ['task', 'doc', 'open']) if (dg.dataset[k]) state.digest.delete(dg.dataset[k]); if (dg.dataset.peer) d().whispers.filter((w) => w.from === dg.dataset.peer).forEach((w) => state.digest.delete(w.id)); if (dg.dataset.tab) state.digestReplies.forEach((id) => state.digest.delete(id)); }
  if (dg?.dataset.grow) state.digest.delete(`grow:${dg.dataset.grow}`);
  const gb = target.closest('[data-grow]');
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
  if (target.closest('[data-digestclose]')) { state.digest.clear(); app.querySelector('[data-digest]').innerHTML = ''; return; }
  const el = (sel) => target.closest(sel);
  if (el('[data-remote-start]')) { el('details')?.removeAttribute('open'); state.remoteCompose = state.peer; updateChat(); app.querySelector('[data-form=remote-ask] textarea')?.focus(); return; }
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
  if (el('[data-google-link-dismiss]')) { await post('/api/google-link/dismiss', {}).catch(() => {}); state.googleLink = null; googleNotice = null; return showLogin(); }
  if (el('[data-close-account]')) { app.querySelector('.account-dialog')?.close(); return; }
  if (el('[data-google-unlink]')) {
    const section = el('[data-google-section]'), err = section.querySelector('.err');
    try {
      await post('/api/account/google/unlink', {});
      d().account.google = null;
      const box = document.createElement('div'); box.innerHTML = googleSectionHtml(); section.replaceWith(...box.children);
    } catch (x) { err.textContent = x.message; err.hidden = false; }
    return;
  }
  if (el('[data-pick-avatar]')) {
    const name = el('[data-pick-avatar]').dataset.pickAvatar, picker = el('.avatar-picker'), err = picker.nextElementSibling;
    try {
      const result = await post('/api/account/avatar', { avatar: name });
      d().me = result.me; d().avatars = result.avatars; err.hidden = true;
      picker.innerHTML = avatarPickerHtml(); picker.querySelector(`[data-pick-avatar="${name}"]`)?.focus({ preventScroll: true });
      for (const img of app.querySelectorAll('img.im-person')) if (img.dataset.avatarOwner === d().me.owner) img.src = `/avatars/${avatarOf(d().me.owner)}.svg`;
    } catch (x) { err.textContent = x.message; err.hidden = false; }
    return;
  }
  if (el('[data-copy-login]')) {
    const button = el('[data-copy-login]'), box = button.closest('.identity-login');
    try { await navigator.clipboard.writeText(box.querySelector('[name=loginName]').value); button.textContent = t('已复制'); }
    catch { const status = box.querySelector('[data-login-copy-status]'); status.textContent = t('复制没成功，请手动记下登录名。'); status.hidden = false; }
    return;
  }
  if (el('[data-copy-recovery]')) {
    const panel = el('[data-copy-recovery]').closest('.account-recovery');
    try { await navigator.clipboard.writeText(panel.querySelector('input[name=recoveryCode]').value); el('[data-copy-recovery]').textContent = t('已复制'); }
    catch { panel.querySelector('[data-recovery-hint]').textContent = t('复制没成功，请手动选中恢复码保存。'); }
    return;
  }
  if (el('[data-copy]')) {
    const btn = el('[data-copy]');
    const c = typeof state.connect === 'object' && state.connect ? state.connect : welcomeCommands;
    await navigator.clipboard.writeText(btn.dataset.copy === 'say' ? c[sayKey()] ?? c.say : c[btn.dataset.copy]);
    btn.textContent = t('已复制');
    return;
  }
  if (!state.data) return; // 邀请页只有上面两个按钮
  if (el('[data-request-close]')) { requestDialog?.close(); return; }
  if (el('[data-request-result-close]')) { requestResultDialog?.close(); return; }
  if (el('[data-request-file-close]')) { requestFileDialog?.close(); return; }
  if (el('[data-request-start]')) return startRequest(el('[data-request-start]').dataset.requestStart);
  if (el('[data-request-pdf-toggle]')) { const form = el('form'); el('[data-request-pdf-toggle]').hidden = true; const pick = form.querySelector('[data-request-pdf-pick]'); pick.hidden = false; pick.querySelector('select').focus(); return; }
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
  if (el('#me-menu button')) meMenu.hidePopover();
  if (el('[data-dock-materials]')) return app.dataset.dock === 'materials' ? closeWorkbench() : reveal();
  if (el('[data-dock-full]')) return changeSection('materials');
  if (el('[data-ai-close]')) return closeAiDock();
  if (el('[data-ai-full]')) { state.aiDock = false; return changeSection('ai'); }
  if (el('[data-open-memory]')) return void openMemory();
  if (el('button[data-section]')) {
    const next = el('button[data-section]').dataset.section;
    // 正在聊天时点「资料」或「AI」：开在聊天旁边；已经开在旁边再点，才换成整页
    if (next === 'materials' && state.section !== 'materials' && canDock() && app.dataset.dock !== 'materials') return reveal();
    if (next === 'ai' && state.section === 'messages' && canDock() && !matchMedia('(max-width:760px)').matches && app.dataset.dock !== 'ai') return openAiDock();
    state.aiDock = false;
    if (next !== 'materials') hideWorkbench();
    return changeSection(next);
  }
  if (el('[data-channel]')) return void openChannel(el('[data-channel]').dataset.channel);
  if (el('[data-new-project]')) { state.newProject = !state.newProject; app.querySelector('.im-peer-list').innerHTML = whisperList(); app.querySelector('[data-form=new-project] input')?.focus(); return; }
  if (el('[data-new-channel]')) { const id = el('[data-new-channel]').dataset.newChannel; state.newChannelFor = state.newChannelFor === id ? null : id; app.querySelector('.im-peer-list').innerHTML = whisperList(); app.querySelector('[data-form=new-channel] input')?.focus(); return; }
  if (el('[data-archive-channel], [data-archive-project], [data-unarchive-project]')) {
    const b = el('[data-archive-channel], [data-archive-project], [data-unarchive-project]'); b.closest('details')?.removeAttribute('open');
    const [path, archived] = b.dataset.archiveChannel ? [`/api/channels/${encodeURIComponent(b.dataset.archiveChannel)}/archive`, true] : b.dataset.archiveProject ? [`/api/projects/${encodeURIComponent(b.dataset.archiveProject)}/archive`, true] : [`/api/projects/${encodeURIComponent(b.dataset.unarchiveProject)}/archive`, false];
    void post(path, { archived }).then(async () => { if (archived) state.channel = null; await load(); updateChat(true); app.querySelector('.im-peer-list').innerHTML = whisperList(); }).catch(error => { state.connection = error.message; updateChat(); });
    return;
  }
  if (el('[data-delete-project]')) { el('details')?.removeAttribute('open'); return confirmDeleteProject(el('[data-delete-project]').dataset.deleteProject); }
  if (el('[data-project-docs]')) { Object.assign(state, { docProject: el('[data-project-docs]').dataset.projectDocs, tab: 'doc', docId: null, doc: null, docMode: 'view', workspaceOpen: true }); render(); return reveal(); }
  if (el('[data-all-docs]')) { state.docProject = null; app.querySelector('.list').innerHTML = listHtml(); return; }
  if (el('[data-chat-back]')) { state.mobileThread = false; syncSection(); app.querySelector('.im-sidebar [data-peer]')?.focus({preventScroll:true}); return; }
  if (el('[data-message-filter]')) {
    state.messageFilter = el('[data-message-filter]').dataset.messageFilter;
    app.querySelector('.im-peer-list').innerHTML = whisperList(); syncSection(); return;
  }
  if (el('[data-expand]')) { state.workspaceExpanded = !state.workspaceExpanded; syncWorkspace(); el('[data-expand]').textContent = state.workspaceExpanded ? t('收回') : t('展开'); return; }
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
  if (el('[data-invites]')) { meMenu?.hidePopover?.(); return showInvites(); }
  if (el('[data-close-invites]')) { document.querySelector('.invite-dialog')?.close(); return; }
  if (el('[data-invite-revoke]')) { await post(`/api/invites/${encodeURIComponent(el('[data-invite-revoke]').dataset.inviteRevoke)}/revoke`, {}).catch(() => {}); return showInvites(); }
  if (el('[data-copy-invite]')) { const b = el('[data-copy-invite]'); await navigator.clipboard.writeText(b.dataset.copyInvite).catch(() => {}); b.textContent = t('已复制'); return; }
  if (el('[data-first-run-more]')) { state.firstRun = 'connect'; state.connect = null; return renderFirstRun(); }
  if (el('[data-first-run-invite]')) { finishFirstRun(); return showInvites(); }
  if (el('[data-first-run-password]')) { finishFirstRun(); return showAccount(); }
  if (el('[data-first-run-done]')) return finishFirstRun();
  if (el('[data-first-run-regen]')) { state.firstRunError = ''; return renderFirstRun(); }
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
  const endorse = el('[data-endorse]');
  if (endorse) {
    try {
      await post(`/api/claims/${encodeURIComponent(endorse.dataset.endorse)}/endorse`, { endorsed: endorse.dataset.endorsed === 'true' });
      state.docError = '';
    } catch (x) { state.docError = x.message; }
    state.claims = await loadClaims(state.doc);
    return render();
  }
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
  if (el('[data-connect]')) { if (!aiVisible()) changeSection('ai'); if (!state.connect) await startConnect(); app.querySelector('[data-ai-connect-content]')?.scrollIntoView({block:'nearest'}); return; }
  const verify = el('[data-ai-verify]');
  if (verify) {
    try { await post(`/api/ai-connections/${encodeURIComponent(verify.dataset.aiVerify)}/verify`, { verified: !verify.dataset.verified }); } catch (x) { window.alert(x.message); }
    await load(); return;
  }
  const rename = el('[data-ai-rename]');
  if (rename) {
    const name = window.prompt(t('给这个 AI 起个名字，比如它在哪台电脑上（最多 24 个字，留空就用它的类型）'), rename.dataset.aiName ?? '');
    if (name === null) return;
    try { await post(`/api/ai-connections/${encodeURIComponent(rename.dataset.aiRename)}/name`, { name }); } catch (x) { window.alert(x.message); }
    await load(); return;
  }
  const off = el('[data-ai-disconnect]');
  if (off) {
    // Two steps, so a stray click doesn't drop an AI.
    if (!off.dataset.sure) { off.dataset.sure = '1'; off.textContent = t('确认断开'); return; }
    await post(`/api/ai-connections/${encodeURIComponent(off.dataset.aiDisconnect)}/disconnect`, {}); await load(); return;
  }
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
  if (e.key === 'Escape' && !e.isComposing) { closePops(); if (state.growOpen) closeGrow(); if (state.workspaceOpen && (state.section === 'materials' || app.dataset.dock === 'materials')) closeWorkbench(); else if (app.dataset.dock === 'ai') closeAiDock(); app.querySelector('.chat-more[open]')?.removeAttribute('open'); }
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229 && e.target.closest?.('[data-form=whisper] textarea, [data-form=channel] textarea')) {
    e.preventDefault();
    if (e.target.value.trim() && !e.target.form.dataset.sending) e.target.form.requestSubmit();
  }
});

app.addEventListener('input', e => {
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
  if (e.target.matches?.('[data-connect-repo], [data-connect-watch]')) { state[e.target.matches('[data-connect-repo]') ? 'connectRepo' : 'connectWatch'] = e.target.checked; if (showingFirstRun()) renderFirstRun(); else updateAIView(); return; }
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
  dropTarget.querySelector('h2').textContent = chat ? t('松开，发给{name}', { name: ownerName(state.peer) }) : t('松开，分享到房间');
  const notes = dropTarget.querySelectorAll('p');
  notes[0].textContent = chat ? t('仅当前会话和双方的 AI 可以读取') : t('房间里的人和各自的 AI 都能读取');
  notes[1].textContent = t('任何文件，单个最多 25 MB');
  dropTarget.hidden = false;
} });
document.addEventListener('dragover', e => { if (state.data && draggingFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = state.section === 'messages' && state.peer || !state.uploading ? 'copy' : 'none'; } });
document.addEventListener('dragleave', e => { if (draggingFiles(e) && --dragDepth <= 0) { dragDepth = 0; dropTarget.hidden = true; } });
document.addEventListener('drop', e => {
  if (!state.data || !draggingFiles(e)) return;
  e.preventDefault(); dragDepth = 0; dropTarget.hidden = true;
  if (state.section === 'messages') {
    if (state.peer) uploadChatFiles(e.dataTransfer.files,state.peer);
    else { state.uploads = [{name:t('发送文件'),error:true,message:t('请先选择会话，再发送文件。')}]; paintUploads(); }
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
    await load().catch(() => { state.connection = t('消息已发送，正在重新连接。'); });
  } catch (x) {
    sendingWhispers.splice(sendingWhispers.indexOf(pending), 1);
    const live = app.querySelector(`form[data-form="whisper"][data-peer="${CSS.escape(peer)}"]`);
    if (live && !live.elements.body.value.trim()) { live.elements.body.value = body; state.drafts[peer] = body; fitComposer(live.elements.body); live.querySelector('[type=submit]').disabled = false; }
    else state.drafts[peer] = state.drafts[peer] || body;
    updateChat();
    const shown = live?.querySelector('.err');
    if (shown) { shown.textContent = t('没发出去，内容已放回输入框。{error}，可以再发一次。', { error: x.message }); shown.hidden = false; }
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
    if (['join', 'password', 'recover'].includes(kind) && f.password !== f.confirm) throw new Error(t('两次输入的密码不一样'));
    if (kind === 'requestcreate') {
      const [target, aiSeatId] = String(f.to ?? 'mine:').split(':');
      const input = {sourceWhisperId:form.dataset.source, inputShareId:f.inputShareId || null, instruction:f.instruction, outputScope:'room_new_doc', target:target === 'peer' ? 'peer' : 'mine', ...(aiSeatId ? {aiSeatId} : {}), ...(f.reviewAiSeatId ? {reviewAiSeatId:f.reviewAiSeatId} : {})};
      const signature = JSON.stringify(input);
      if (form.dataset.signature !== signature) { form.dataset.signature = signature; form.dataset.clientRequestId = crypto.randomUUID(); }
      const {request} = await post('/api/v1/requests', {...input,clientRequestId:form.dataset.clientRequestId});
      acceptRequest(request); requestForms.delete(form.dataset.source); form.remove(); state.requestSource = null;
      await load().catch(() => { state.connection = t('请求已保存，正在重新连接。'); });
    } else if (kind === 'code') {
      const code = f.code.trim();
      const info = await api(`/api/invite?c=${encodeURIComponent(code)}`);
      if (!info.usable) throw new Error(t('这个邀请码用过、过期了或者不对，找朋友要一个新的'));
      location.href = `/welcome?c=${encodeURIComponent(code)}`;
    } else if (kind === 'login') {
      const result = await post('/api/login', { name: f.name, password: f.password });
      // A pending Google account was linked (or couldn't be): settings says which.
      location.href = result.googleLinked === true ? '/?google=linked' : result.googleLinked === false ? `/?google=${encodeURIComponent(result.googleReason ?? 'failed')}` : '/';
    } else if (kind === 'recover') {
      const result = await post('/api/recover', { name: f.name, recoveryCode: f.recoveryCode.trim(), password: f.password });
      const unlinked = result.googleUnlinked ? `<p class="google-notice" role="status">${t('Google 账号已解除关联，请重新关联。')}</p>` : '';
      app.innerHTML = `<div class="welcome">${unlinked}${recoveryHtml(result.recoveryCode, false, result.me?.owner ?? f.name.trim())}</div>`;
    } else if (kind === 'google-link') {
      // The server checks the current password, then hands back Google's address for this one-time link.
      const { url } = await post('/auth/google/start', { intent: 'link', ...(f.currentPassword ? { currentPassword: f.currentPassword } : {}) });
      location.href = url;
    } else if (kind === 'password') {
      const result = await post('/api/account/password', { password: f.password, ...(f.currentPassword ? { currentPassword: f.currentPassword } : {}) });
      d().account.hasPassword = true;
      app.querySelector('[data-google-section]')?.replaceWith(...(() => { const box = document.createElement('div'); box.innerHTML = googleSectionHtml(); return box.children; })());
      const security = app.querySelector('[data-account-security]');
      security.innerHTML = recoveryHtml(result.recoveryCode, true, result.me?.owner ?? d().me.owner);
      security.scrollIntoView({block:'start'});
    } else if (kind === 'notify') {
      const result = await post('/api/account/notify', { url: f.url.trim() });
      d().account.notifyUrl = result.notifyUrl;
      const status = form.querySelector('[data-notify-status]');
      status.textContent = result.notifyUrl ? t('已保存，手机上应该马上收到一条“Nalu 提醒已接上”。') : t('已关掉手机提醒。');
      status.hidden = false;
    } else if (kind === 'profile') {
      const result = await post('/api/account/profile', { displayName: f.displayName });
      d().me = result.me;
      form.elements.displayName.value = result.me.displayName || result.me.owner;
      await load().catch(() => { state.connection = t('昵称已保存，其他内容正在重新连接。'); });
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
      await load().catch(() => { state.connection = t('消息已发送，正在重新连接。'); });
    } else if (kind === 'join') {
      const { ai, recoveryCode, me } = await post('/api/redeem', { code: welcomeCode, name: f.name, password: f.password });
      welcomeCommands = ai;
      history.replaceState(null, '', '/');
      app.innerHTML = `<div class="welcome">${recoveryHtml(recoveryCode, false, me?.owner ?? f.name.trim())}</div>`;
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
  if (!info.usable) { app.innerHTML = `<div class="welcome auth-page">${authBrand()}<div class="compose"><h2>${t('这个邀请已用过或无效')}</h2>${googleNoticeHtml()}<p>${t('已经加入过，可以用原来的名字和密码登录。')}</p><a class="btn pri" href="/">${t('登录原来的账号')}</a>${authFoot()}</div></div>`; return; }
  app.innerHTML = `<div class="welcome auth-page">${authBrand()}<form class="compose" data-form="join">
    <h2>${t('加入 {room}', { room: esc(info.name) })}</h2>
    ${googleNoticeHtml()}
    <label>${t('登录名')}<input name="name" maxlength="20" required autocomplete="username" autofocus placeholder="${t('登录用，之后不能改')}"></label>
    ${newPasswordFields(t('设置密码'))}
    <p class="err" hidden></p>
    <button class="btn pri" type="submit">${t('加入')}</button>
    ${info.google ? `${googleButton('#')}<p class="muted auth-note">${t('用 Google 就不用设密码：先填好登录名，再点这里。')}</p>` : ''}
    ${authLinks(`<a class="btn" href="/">${t('已经有账号，去登录')}</a>`)}${authFoot()}
  </form></div>`;
  // Joining with Google still needs a login name; it rides along to the server, which checks it like the password form does.
  app.querySelector('[data-google-start]')?.addEventListener('click', (e) => {
    e.preventDefault();
    const form = app.querySelector('[data-form="join"]'), name = form.elements.name, err = form.querySelector('.err');
    if (!name.value.trim()) { err.textContent = t('先填登录名，再用 Google 继续。'); err.hidden = false; name.focus(); return; }
    location.href = `/auth/google/start?intent=join&c=${encodeURIComponent(welcomeCode)}&name=${encodeURIComponent(name.value.trim())}`;
  });
}

async function start() {
  if (location.pathname === '/welcome') return welcome();
  try {
    await load(true);
  } catch (x) {
    app.removeAttribute('aria-busy');
    if (x.status === 401) {
      const info = await api('/api/invite').catch(() => ({}));
      state.googleAuth = !!info.google;
      state.googleLink = info.googleLink ?? null;
      showLogin();
    } else app.innerHTML = `<p class="empty">${esc(x.message)}</p>`;
    return;
  }
  // Back from Google while signed in. Success just lands where the person would anyway (onboarding or the room)
  // with a short note; only problems that need a decision open settings.
  if (googleNotice && googleOk(googleNotice)) flashNote(googleMessage(googleNotice));
  else if (googleNotice && !showingFirstRun()) showAccount(googleNotice);
  // 在后台也接着看，标题上才有件数（浏览器会把后台页面的计时放慢，慢点没关系）
  setInterval(async () => {
    try {
      const { version } = await api('/api/version');
      if (version !== state.version) await load();
      state.connection = '';
    } catch { state.connection = t('连接中断，正在重连。未发送的内容会保留。'); }
    const status = app.querySelector('.chat-connection');
    if (status) { status.textContent = state.connection; status.hidden = !state.connection; }
  }, 2000);
}
start();

// ---------- 登录、邀请页背后的像素海 ----------
// 一格一格的小方块按几道正弦波起伏，近大远小排到地平线；只在没进房间的页面（.welcome）出现。
// 减少动态时画一帧静止的海。
(() => {
  // 控件按整块留空，文字按每一行实际的字留空（不按整段的宽度）。
  const KEEP_CLEAR = '.welcome :is(button, input, textarea, select, pre, img, svg)';
  const keepRects = () => {
    // 没有底色的按钮（像“忘记密码”这种文字按钮）只按字留空。
    const plain = e => e.tagName === 'BUTTON' && getComputedStyle(e).backgroundColor === 'rgba(0, 0, 0, 0)';
    const folded = e => { const box = e.closest('details:not([open])'); return box && !e.closest('summary'); };
    const rects = [...document.querySelectorAll(KEEP_CLEAR)].filter(e => !plain(e) && !folded(e)).map(e => e.getBoundingClientRect());
    const root = document.querySelector('.welcome');
    if (root) {
      const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: n => n.data.trim() && !n.parentElement.closest('pre, [hidden]') && !folded(n.parentElement) && !(n.parentElement.closest('button') && !plain(n.parentElement.closest('button'))) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT });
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
