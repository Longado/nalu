const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]);

export class BallClient {
  constructor(owner, peers, send, onPresence = () => {}, onGame = () => {}, displayName = owner => owner) {
    this.onPresence = onPresence;
    this.onGame = onGame;
    this.displayName = displayName;
    this.owner = owner; this.peers = peers; this.send = send;
    this.element = document.createElement('section'); this.element.className = 'ball-panel'; this.element.hidden = true;
    this.element.setAttribute('aria-label', '抛接球'); this.open = false; this.connected = false;
    this.source = new EventSource('/api/ball/events');
    this.source.onmessage = event => { const restored = !this.connected; this.connected = true; this.apply(JSON.parse(event.data), restored); };
    this.source.onerror = () => { const changed = this.connected; this.connected = false; this.render(); if (changed) this.onPresence(); };
    this.element.addEventListener('click', event => {
      if (event.target.closest('[data-harbor]')) {
        event.preventDefault(); window.open('/harbor?t=dusk', 'nalu-harbor')?.focus(); return;
      }
      if (event.target.closest('[data-ball-close]')) { this.open = false; this.element.hidden = true; return; }
      const button = event.target.closest('[data-ball-action]');
      if (button && !button.disabled) void this.action(button.dataset.ballAction);
    });
    document.addEventListener('keydown', event => {
      if (event.code !== 'Space' || event.repeat || !this.open) return;
      const target = event.target;
      if (target !== document.body && target.tagName !== 'CANVAS' && !target.closest('[data-ball-action="throw"],[data-ball-action="catch"]')) return;
      const game = this.snapshot();
      const action = game?.phase === 'holding' && game.holder === this.owner() ? 'throw' : game?.phase === 'flying' && game.to === this.owner() ? 'catch' : null;
      if (action) { event.preventDefault(); void this.action(action); }
    });
    this.timer = setInterval(() => this.timing(), 50);
    window.addEventListener('pagehide', () => { clearInterval(this.timer); this.source.close(); });
  }

  attach(office) { office.append(this.element); }
  toggle() { this.open = !this.open; this.render(); }
  snapshot() { return this.payload ? { ...this.payload.game, now: Date.now() + this.offset, flightMs: this.payload.flightMs, catchOpenMs: this.payload.catchOpenMs, catchCloseMs: this.payload.catchCloseMs } : null; }

  apply(payload, restored = false) {
    if (this.payload && (payload.game.revision < this.payload.game.revision || payload.serverTime < this.payload.serverTime)) return;
    const changed = !this.payload || payload.game.revision !== this.payload.game.revision;
    const presenceChanged = JSON.stringify(payload.online) !== JSON.stringify(this.payload?.online);
    if (changed && payload.game.phase !== 'idle' && payload.game.players.includes(this.owner())) this.open = true;
    this.payload = payload;
    // Delayed event delivery must not move the visible catch window further into the past.
    this.offset = Math.max(this.offset ?? -Infinity, payload.serverTime - Date.now());
    if (changed) this.error = '';
    if (changed || presenceChanged || !this.element.childElementCount) this.render();
    this.timing();
    if (changed) this.onGame();
    if (presenceChanged || restored) this.onPresence();
  }

  render() {
    this.element.hidden = !this.open;
    const game = this.payload?.game;
    if (!game) { this.element.innerHTML = '<p>正在连接球局…</p>'; return; }
    const me = this.owner(), participant = game.players.includes(me);
    const other = game.players.find(p => p !== me);
    const peers = this.peers();
    this.element.dataset.phase = game.phase; this.element.dataset.streak = game.streak;
    let message = '', controls = '';
    const button = (action, label, disabled = false) => `<button type="button" class="btn pri ball-action" data-ball-action="${action}"${disabled || !this.connected || this.pending ? ' disabled' : ''}>${esc(label)}</button>`;
    if (game.phase === 'idle') {
      const onlinePeer = peers.find(p => this.payload.online.includes(p));
      this.peer = onlinePeer ?? peers[0];
      message = onlinePeer ? '抛接球：连传 5 次就成功。' : '抛接球需要两个人同时在房间。';
      controls = peers.length > 1 ? `<label class="ball-peer">和谁玩<span class="ball-peer-select"><select data-ball-peer>${peers.map(p=>`<option value="${esc(p)}"${p===this.peer?' selected':''}>${esc(this.displayName(p))}</option>`).join('')}</select></span></label>` : '';
      if (onlinePeer) controls += button('start', `邀请${this.displayName(this.peer)}抛球`);
      controls += '<a class="btn harbor-link" href="/harbor?t=dusk" target="nalu-harbor" data-harbor>去码头漫步</a>';
    } else if (!participant) {
      message = `${game.players.map(p => esc(this.displayName(p))).join(' 和 ')}正在玩，已连传 ${game.streak} 次。`;
    } else if (game.phase === 'waiting') {
      message = me === game.players[0] ? `等${esc(this.displayName(other))}加入。` : `${esc(this.displayName(other))}邀请你一起抛接球。`;
      if (me === game.players[1]) controls = button('join', '加入抛接球');
    } else if (game.phase === 'holding') {
      message = game.holder === me ? '球在你手里，抛给对方吧。' : `等${esc(this.displayName(game.holder))}抛球。`;
      if (game.holder === me) controls = button('throw', '抛球');
    } else if (game.phase === 'flying') {
      message = game.to === me ? '看球，准备接住。' : `球正飞向${esc(this.displayName(game.to))}。`;
      controls = '<progress class="ball-progress" data-ball-progress max="1" value="0" aria-label="球飞行进度"></progress>';
      if (game.to === me) controls += button('catch', '接球', true);
    } else {
      message = game.phase === 'won' ? '连传 5 次，配合成功！' : game.result === 'offline' ? '一位伙伴暂时离开了，这局结束。' : `球落地了，这局连传 ${game.streak} 次。`;
      this.peer = other;
      controls = button('start', '再来一局', !this.payload.online.includes(other));
    }
    this.element.innerHTML = `<header><strong>${game.phase === 'idle' ? '一起玩' : '抛接球'}</strong>${game.phase === 'idle' ? '' : `<span>连传 ${game.streak} / 5</span>`}<button class="btn icon-button" type="button" data-ball-close aria-label="收起球局">×</button></header><p data-ball-hint role="status">${message}</p><div class="ball-controls">${controls}</div>${this.error ? `<p class="err" role="alert">${esc(this.error)}</p>` : ''}${participant && game.phase !== 'idle' ? '<footer class="ball-footer"><span>也可按空格抛球 / 接球</span><button type="button" class="btn sm ball-leave" data-ball-action="leave">退出球局</button></footer>' : ''}${!this.connected ? '<p class="err">连接中，稍等一下…</p>' : ''}`;
    this.timing();
  }

  timing() {
    if (!this.open || !this.payload || this.payload.game.phase !== 'flying') return;
    const game = this.snapshot(), elapsed = game.now - game.launchedAt;
    const progress = this.element.querySelector('[data-ball-progress]');
    if (progress) progress.value = Math.max(0, Math.min(1, elapsed / game.flightMs));
    const catchButton = this.element.querySelector('[data-ball-action="catch"]');
    if (!catchButton) return;
    const open = elapsed >= game.catchOpenMs && elapsed <= game.catchCloseMs;
    catchButton.disabled = !open || !this.connected || this.pending;
    this.element.dataset.window = open ? 'open' : 'waiting';
    const hint = this.element.querySelector('[data-ball-hint]'), text = open ? '现在接球！' : elapsed < game.catchOpenMs ? '看球，准备接住。' : '球落下去了…';
    if (hint.textContent !== text) hint.textContent = text;
  }

  async action(action) {
    if (this.pending || !this.connected) return;
    const peer = this.element.querySelector('[data-ball-peer]')?.value ?? this.peer;
    this.pending = true; this.error = '';
    for (const button of this.element.querySelectorAll('[data-ball-action]')) button.disabled = true;
    try { this.apply(await this.send({ action, ...(action === 'start' ? { peer } : {}) })); }
    catch (error) { this.error = error.message; }
    finally { this.pending = false; this.render(); }
  }
}
