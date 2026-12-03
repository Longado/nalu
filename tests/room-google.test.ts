import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { Room } from '../room/store.ts';
import { createRoomServer, privacyHtml } from '../room/server.ts';
import { googleOidc, GOOGLE_JWKS_URL, GOOGLE_TOKEN_URL } from '../room/google.ts';

const CLIENT_ID = 'test-client.apps.googleusercontent.com';
const CLIENT_SECRET = 'test-only-secret';
const PUBLIC = 'https://room.test';
const pass = 'test-only-room-passphrase';
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');

/** A stand-in for Google: one signing key, a JWKS endpoint, and a token endpoint that checks PKCE. */
function fakeGoogle(now: () => number) {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const stranger = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  const codes = new Map<string, { challenge: string; idToken: string }>();
  const calls = { jwks: 0, token: 0 };
  const idToken = (claims: Record<string, unknown>, key: KeyObject = privateKey) => {
    const head = b64({ alg: 'RS256', kid: 'k1', typ: 'JWT' }), body = b64(claims);
    return `${head}.${body}.${sign('RSA-SHA256', Buffer.from(`${head}.${body}`), key).toString('base64url')}`;
  };
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    if (url === GOOGLE_JWKS_URL) {
      calls.jwks++;
      return new Response(JSON.stringify({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }] }), { headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=3600' } });
    }
    if (url === GOOGLE_TOKEN_URL) {
      calls.token++;
      const form = new URLSearchParams(String(init?.body));
      const issued = codes.get(form.get('code') ?? '');
      codes.delete(form.get('code') ?? '');
      const pkceOk = issued && createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url') === issued.challenge;
      if (!issued || !pkceOk || form.get('client_id') !== CLIENT_ID || form.get('client_secret') !== CLIENT_SECRET || form.get('redirect_uri') !== `${PUBLIC}/auth/google/callback` || form.get('grant_type') !== 'authorization_code')
        return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 });
      return new Response(JSON.stringify({ id_token: issued.idToken, access_token: 'unused' }), { headers: { 'content-type': 'application/json' } });
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;
  /** The person picks an account at Google: returns the code Google would send back. */
  const consent = (authUrl: URL, who: { sub: string; email?: string }, change: Record<string, unknown> = {}, key?: KeyObject) => {
    const t = Math.floor(now() / 1000);
    const claims = { iss: 'https://accounts.google.com', aud: CLIENT_ID, azp: CLIENT_ID, sub: who.sub, email: who.email ?? `${who.sub}@example.com`, email_verified: true, nonce: authUrl.searchParams.get('nonce'), iat: t, exp: t + 3600, ...change };
    const code = `code-${randomBytes(8).toString('hex')}`;
    codes.set(code, { challenge: authUrl.searchParams.get('code_challenge')!, idToken: idToken(claims, key) });
    return code;
  };
  return { fetch: fakeFetch, consent, calls, stranger };
}

async function setup(t: TestContext, enabled = true) {
  let now = Date.parse('2026-11-09T12:00:00Z');
  const clock = () => now;
  const room = new Room(':memory:', () => new Date(now));
  const g = fakeGoogle(clock);
  const server = createRoomServer(room, { name: 'Google 测试', publicUrl: PUBLIC, trustProxy: false },
    undefined, { google: enabled ? googleOidc({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET }, { fetch: g.fetch, now: clock }) : null });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  t.after(async () => { await new Promise<void>(r => server.close(() => r())); room.db.close(); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const request = (path: string, body?: unknown, cookie = '') => fetch(base + path, {
    redirect: 'manual', ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    headers: { cookie, 'content-type': 'application/json' },
  });
  const cookies = (r: Response) => r.headers.getSetCookie();
  const roomCookie = (r: Response) => cookies(r).find(c => c.startsWith('room='))?.split(';')[0];
  const data = async (cookie: string) => await (await request('/api/room', undefined, cookie)).json() as any;
  /** /auth/google/start → (Google) → /auth/google/callback. Returns the callback response. */
  /** Linking starts with a same-origin POST carrying the current password; it answers with Google's address. */
  const startLink = (cookie: string, currentPassword: string | null = pass) => request('/auth/google/start', { intent: 'link', ...(currentPassword === null ? {} : { currentPassword }) }, cookie);
  async function signIn(query: string, who: { sub: string; email?: string }, opts: { cookie?: string; claims?: Record<string, unknown>; key?: KeyObject; callback?: (p: URLSearchParams) => void; binding?: string } = {}) {
    const started = query === 'intent=link' ? await startLink(opts.cookie ?? '') : await request(`/auth/google/start?${query}`, undefined, opts.cookie ?? '');
    assert.equal(started.status, query === 'intent=link' ? 200 : 303);
    const authUrl = new URL(query === 'intent=link' ? (await started.clone().json() as any).url : started.headers.get('location')!);
    if (authUrl.origin !== 'https://accounts.google.com') return { started, authUrl, done: started };
    const binding = cookies(started).find(c => c.startsWith('nalu_google='))!.split(';')[0];
    const params = new URLSearchParams({ state: authUrl.searchParams.get('state')!, code: g.consent(authUrl, who, opts.claims, opts.key) });
    opts.callback?.(params);
    const done = await request(`/auth/google/callback?${params}`, undefined, [opts.binding ?? binding, opts.cookie].filter(Boolean).join('; '));
    return { started, authUrl, done, params, binding };
  }
  const passwordAccount = async (name: string) => {
    const r = await request('/api/redeem', { code: room.createLink(), name, password: pass });
    assert.equal(r.status, 201);
    return roomCookie(r)!;
  };
  return { room, g, request, cookies, roomCookie, data, signIn, startLink, passwordAccount, advance: (ms: number) => { now += ms; } };
}

test('Google 没配置时：入口全部隐藏，原有登录不变；隐私说明不用登录也能打开', async t => {
  const { request, passwordAccount, data } = await setup(t, false);
  assert.equal((await request('/auth/google/start?intent=login')).status, 404);
  assert.equal((await request('/auth/google/callback?state=x&code=y')).status, 404);
  assert.equal((await (await request('/api/invite')).json() as any).google, false);
  const cookie = await passwordAccount('Mia');
  const snapshot = await data(cookie);
  assert.equal(snapshot.googleSignIn, false);
  assert.equal(snapshot.account.google, null);
  assert.equal((await request('/api/account/google/unlink', {}, cookie)).status, 404);
  assert.equal((await request('/api/google-link/dismiss', {})).status, 404);
  assert.equal((await (await request('/api/invite', undefined, 'nalu_google_link=x')).json() as any).googleLink, null);
  const privacy = await request('/privacy');
  assert.equal(privacy.status, 200);
  assert.match(privacy.headers.get('content-type')!, /text\/html/);
  const html = await privacy.text();
  for (const fact of ['openid', 'scrypt', 'Privacy', '找邀请你进来的人', 'ask the person who invited you']) assert.ok(html.includes(fact), fact);
  assert.ok(!html.includes('{{'), 'no placeholder is left on the page');
  const named = privacyHtml('{{OPERATOR_EN}}|{{CONTACT_EN}}|{{HOSTING_ZH}}|{{CONTACT_ZH}}', { operator: 'Mia <b>', contact: 'mia@example.com', hosting: '东京的一台服务器上' });
  assert.equal(named, 'Mia &#60;b&#62;|email <a href="mailto:mia@example.com">mia@example.com</a>|东京的一台服务器上|写信到 <a href="mailto:mia@example.com">mia@example.com</a>');
});

test('跳到 Google 的地址：openid email、PKCE S256、选择账号；状态 Cookie 只发给 /auth/google 且 HttpOnly', async t => {
  const { request, cookies } = await setup(t);
  assert.equal((await (await request('/api/invite')).json() as any).google, true);
  const started = await request('/auth/google/start?intent=login');
  assert.equal(started.status, 303);
  const url = new URL(started.headers.get('location')!);
  assert.equal(url.origin + url.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  const q = url.searchParams;
  assert.equal(q.get('scope'), 'openid email');
  assert.equal(q.get('response_type'), 'code');
  assert.equal(q.get('prompt'), 'select_account');
  assert.equal(q.get('code_challenge_method'), 'S256');
  assert.equal(q.get('client_id'), CLIENT_ID);
  assert.equal(q.get('redirect_uri'), `${PUBLIC}/auth/google/callback`);
  assert.ok(q.get('state')!.length >= 40 && q.get('nonce')!.length >= 40 && q.get('code_challenge')!.length === 43);
  const binding = cookies(started).find(c => c.startsWith('nalu_google='))!;
  assert.match(binding, /Path=\/auth\/google; HttpOnly; SameSite=Lax; Max-Age=600; Secure/);
  assert.ok(!binding.includes(q.get('state')!), 'the browser binding is not the state');
  assert.equal((await request('/auth/google/start?intent=nope')).headers.get('location'), '/?google=failed');
});

test('不认识的 Google 账号登录：不建账号，留一个只给这个浏览器的待连接（Cookie 只发给 /api，HttpOnly）', async t => {
  const { room, signIn, roomCookie, cookies, request } = await setup(t);
  const before = room.seats().length;
  const { done } = await signIn('intent=login', { sub: 'g-stranger', email: 'stranger@example.com' });
  assert.equal(done.status, 303);
  assert.equal(done.headers.get('location'), '/?google=link_pending', 'no email or token in the address');
  assert.equal(roomCookie(done), undefined);
  assert.equal(room.seats().length, before);
  const link = cookies(done).find(c => c.startsWith('nalu_google_link='))!;
  assert.match(link, /^nalu_google_link=[\w-]{40,}; Path=\/api; HttpOnly; SameSite=Lax; Max-Age=600; Secure$/);
  const token = link.split(';')[0].split('=')[1];
  const row = room.db.prepare('SELECT * FROM google_link_pending').get() as any;
  assert.equal(row.sub, 'g-stranger');
  assert.notEqual(row.token_hash, token, 'only the hash is stored');
  assert.equal(row.token_hash, createHash('sha256').update(token).digest('hex'));
  // Only the browser holding the cookie sees the email.
  assert.deepEqual((await (await request('/api/invite', undefined, link.split(';')[0])).json() as any).googleLink, { email: 'stranger@example.com' });
  assert.equal((await (await request('/api/invite')).json() as any).googleLink, null);
  assert.equal((await (await request('/api/invite', undefined, 'nalu_google_link=guessed')).json() as any).googleLink, null);
});

test('用邀请链接 + Google 加入：不设密码也有身份，之后能补设密码；同一个 Google 再来只登录不花邀请', async t => {
  const { room, request, signIn, roomCookie, cookies, data, g } = await setup(t);
  const code = room.createLink();
  const { done, authUrl } = await signIn(`intent=join&c=${encodeURIComponent(code)}&name=${encodeURIComponent('小海')}`, { sub: 'g-sea', email: 'sea@example.com' });
  assert.ok(!authUrl.toString().includes(code), 'the invite never goes to Google');
  assert.equal(done.headers.get('location'), '/');
  const cookie = roomCookie(done)!;
  assert.match(cookies(done).find(c => c.startsWith('room='))!, /Path=\/; HttpOnly; SameSite=Lax; Max-Age=31536000; Secure/);
  assert.match(cookies(done).find(c => c.startsWith('nalu_google='))!, /Max-Age=0/);
  const me = await data(cookie);
  assert.equal(me.me.owner, '小海');
  assert.deepEqual(me.account.google, { email: 'sea@example.com' });
  assert.equal(me.account.hasPassword, false);
  assert.equal(me.googleSignIn, true);
  assert.equal(room.linkUsable(code), false);
  assert.ok(room.seats().some(s => s.owner === '小海' && s.kind === 'ai'), 'an AI seat comes with the person, as with a password join');
  assert.equal(g.calls.token, 1);
  // No password: password login and recovery don't work, unlinking is refused.
  assert.equal((await request('/api/login', { name: '小海', password: pass })).status, 401);
  assert.equal((await request('/api/recover', { name: '小海', recoveryCode: 'recover_x', password: pass })).status, 401);
  const refused = await request('/api/account/google/unlink', {}, cookie);
  assert.equal(refused.status, 400);
  assert.match((await refused.json() as any).error, /先设置密码/);
  // Google login comes back to the same person.
  const again = await signIn('intent=login', { sub: 'g-sea', email: 'sea@example.com' });
  assert.equal(again.done.headers.get('location'), '/');
  assert.equal((await data(roomCookie(again.done)!)).me.id, me.me.id);
  // Setting a first password needs no current one and hands out a recovery code.
  const set = await request('/api/account/password', { password: pass }, cookie);
  assert.equal(set.status, 200);
  assert.ok((await set.json() as any).recoveryCode.startsWith('recover_'));
  assert.equal((await request('/api/login', { name: '小海', password: pass })).status, 200);
  // A second invite with the same Google account: signs in, says so, leaves the invite unused.
  const second = room.createLink();
  const existing = await signIn(`intent=join&c=${second}&name=${encodeURIComponent('另一个名字')}`, { sub: 'g-sea' });
  assert.equal(existing.done.headers.get('location'), '/?google=existing');
  assert.equal((await data(roomCookie(existing.done)!)).me.id, me.me.id);
  assert.equal(room.linkUsable(second), true);
  assert.ok(!room.people().includes('另一个名字'));
});

test('加入前就检查名字和邀请：重名、用过的邀请、空名字都退回邀请页，不去 Google', async t => {
  const { room, request, passwordAccount } = await setup(t);
  await passwordAccount('Mia');
  const code = room.createLink();
  const go = async (c: string, name: string) => (await request(`/auth/google/start?intent=join&c=${encodeURIComponent(c)}&name=${encodeURIComponent(name)}`)).headers.get('location');
  assert.equal(await go(code, 'Mia'), `/welcome?c=${encodeURIComponent(code)}&google=name_taken`);
  assert.equal(await go(code, '   '), `/welcome?c=${encodeURIComponent(code)}&google=bad_name`);
  assert.equal(await go(code, 'x'.repeat(21)), `/welcome?c=${encodeURIComponent(code)}&google=bad_name`);
  assert.equal(await go('join_not-a-real-code', 'Lea'), `/welcome?c=join_not-a-real-code&google=invite_used`);
  assert.equal(room.linkUsable(code), true);
});

test('同一个邀请开了两次 Google 加入：只有先回来的那个用掉邀请，另一个什么都不建', async t => {
  const { room, request, cookies, g, roomCookie } = await setup(t);
  const code = room.createLink();
  const start = async (name: string) => {
    const r = await request(`/auth/google/start?intent=join&c=${code}&name=${encodeURIComponent(name)}`);
    return { url: new URL(r.headers.get('location')!), binding: cookies(r).find(c => c.startsWith('nalu_google='))!.split(';')[0] };
  };
  const a = await start('甲'), b = await start('乙');
  const back = (f: { url: URL; binding: string }, sub: string) => request(`/auth/google/callback?${new URLSearchParams({ state: f.url.searchParams.get('state')!, code: g.consent(f.url, { sub }) })}`, undefined, f.binding);
  const first = await back(a, 'g-a');
  assert.equal(first.headers.get('location'), '/');
  const second = await back(b, 'g-b');
  assert.equal(second.headers.get('location'), '/?google=invite_used');
  assert.equal(roomCookie(second), undefined);
  assert.ok(room.people().includes('甲'));
  assert.ok(!room.people().includes('乙'));
  assert.equal(room.seatByGoogle('g-b'), null);
});

test('已有密码账号在设置里连 Google：能用 Google 登录；别人的 Google 连不上；有密码才能解除', async t => {
  const { room, request, signIn, roomCookie, data, passwordAccount } = await setup(t);
  const mia = await passwordAccount('Mia');
  const linked = await signIn('intent=link', { sub: 'g-mia', email: 'mia@example.com' }, { cookie: mia });
  assert.equal(linked.done.headers.get('location'), '/?google=linked');
  assert.equal(roomCookie(linked.done), undefined, 'linking keeps the current session');
  assert.deepEqual((await data(mia)).account.google, { email: 'mia@example.com' });
  const viaGoogle = await signIn('intent=login', { sub: 'g-mia' });
  assert.equal((await data(roomCookie(viaGoogle.done)!)).me.owner, 'Mia');
  // Someone else can't take Mia's Google account, and Mia can't stack a second one.
  const lea = await passwordAccount('Lea');
  assert.equal((await signIn('intent=link', { sub: 'g-mia' }, { cookie: lea })).done.headers.get('location'), '/?google=linked_elsewhere');
  assert.equal((await signIn('intent=link', { sub: 'g-other' }, { cookie: mia })).done.headers.get('location'), '/?google=has_google');
  assert.equal(room.seatByGoogle('g-mia')!.owner, 'Mia');
  // Linking needs to be signed in, at start and still at the callback.
  assert.equal((await request('/auth/google/start?intent=link', undefined, mia)).headers.get('location'), '/?google=failed', 'no linking by plain link');
  assert.equal((await request('/auth/google/start', { intent: 'link', currentPassword: pass })).status, 401);
  // Unlink: allowed with a password; Google then no longer signs in.
  assert.equal((await request('/api/account/google/unlink', {}, mia)).status, 200);
  assert.equal((await data(mia)).account.google, null);
  assert.equal((await signIn('intent=login', { sub: 'g-mia' })).done.headers.get('location'), '/?google=link_pending');
  assert.equal((await request('/api/account/google/unlink', {}, mia)).status, 400);
});

test('连 Google 的回调必须还是发起时那个人登录着', async t => {
  const { cookies, g, passwordAccount, room, request, startLink } = await setup(t);
  const mia = await passwordAccount('Mia'), lea = await passwordAccount('Lea');
  const started = await startLink(mia);
  const url = new URL((await started.json() as any).url);
  const binding = cookies(started).find(c => c.startsWith('nalu_google='))!.split(';')[0];
  const done = await request(`/auth/google/callback?${new URLSearchParams({ state: url.searchParams.get('state')!, code: g.consent(url, { sub: 'g-x' }) })}`, undefined, `${binding}; ${lea}`);
  assert.equal(done.headers.get('location'), '/?google=signed_out');
  assert.equal(room.seatByGoogle('g-x'), null);
});

test('state 不对、重复使用、没有浏览器绑定、过期、在 Google 取消：都不登录', async t => {
  const { room, request, signIn, roomCookie, advance, g } = await setup(t);
  room.invite('Mia');
  room.linkGoogle(room.seats().find(s => s.owner === 'Mia' && s.kind === 'human')!.id, 'g-mia', 'mia@example.com');
  // Unknown state.
  const bogus = await signIn('intent=login', { sub: 'g-mia' }, { callback: p => p.set('state', 'not-the-state') });
  assert.equal(bogus.done.headers.get('location'), '/?google=expired');
  assert.equal(roomCookie(bogus.done), undefined);
  // Reusing a state that already worked.
  const ok = await signIn('intent=login', { sub: 'g-mia' });
  assert.equal(ok.done.headers.get('location'), '/');
  const replay = await request(`/auth/google/callback?${new URLSearchParams({ state: ok.params!.get('state')!, code: g.consent(ok.authUrl, { sub: 'g-mia' }) })}`, undefined, ok.binding);
  assert.equal(replay.headers.get('location'), '/?google=expired');
  assert.equal(roomCookie(replay), undefined);
  // A callback in a browser that didn't start it (no or wrong binding cookie) also uses the flow up.
  const foreign = await signIn('intent=login', { sub: 'g-mia' }, { binding: 'nalu_google=someone-elses' });
  assert.equal(foreign.done.headers.get('location'), '/?google=expired');
  const retried = await request(`/auth/google/callback?${foreign.params}`, undefined, foreign.binding);
  assert.equal(retried.headers.get('location'), '/?google=expired');
  // Older than 10 minutes.
  const started = await request('/auth/google/start?intent=login');
  advance(10 * 60_000 + 1);
  const url = new URL(started.headers.get('location')!);
  const late = await request(`/auth/google/callback?${new URLSearchParams({ state: url.searchParams.get('state')!, code: g.consent(url, { sub: 'g-mia' }) })}`, undefined, started.headers.getSetCookie()[0].split(';')[0]);
  assert.equal(late.headers.get('location'), '/?google=expired');
  // Cancelled at Google.
  const cancelled = await signIn('intent=login', { sub: 'g-mia' }, { callback: p => { p.delete('code'); p.set('error', 'access_denied'); } });
  assert.equal(cancelled.done.headers.get('location'), '/?google=cancelled');
  assert.equal(room.db.prepare('SELECT COUNT(*) AS n FROM google_flows').get()!.n, 0, 'every finished flow is gone');
});

test('ID token 校验：nonce、邮箱未验证、aud、iss、过期、签名不对都拒绝', async t => {
  const { room, signIn, roomCookie, g } = await setup(t);
  room.invite('Mia');
  room.linkGoogle(room.seats().find(s => s.owner === 'Mia' && s.kind === 'human')!.id, 'g-mia', 'mia@example.com');
  const errors: string[] = [];
  const original = console.error;
  console.error = (...a: unknown[]) => { errors.push(a.join(' ')); };
  t.after(() => { console.error = original; });
  const cases: [string, Record<string, unknown>, unknown?][] = [
    ['nonce', { nonce: 'some-other-nonce' }],
    ['email_verified', { email_verified: false }],
    ['email_verified string', { email_verified: 'true' }],
    ['aud', { aud: 'someone-else.apps.googleusercontent.com' }],
    ['iss', { iss: 'https://evil.example' }],
    ['exp', { exp: Math.floor(Date.parse('2026-11-09T11:00:00Z') / 1000) }],
    ['signature', {}, g.stranger],
  ];
  for (const [what, claims, key] of cases) {
    const { done } = await signIn('intent=login', { sub: 'g-mia' }, { claims, key: key as any });
    assert.equal(done.headers.get('location'), '/?google=failed', what);
    assert.equal(roomCookie(done), undefined, what);
  }
  // The same account with a good token still gets in.
  const { done } = await signIn('intent=login', { sub: 'g-mia' });
  assert.equal(done.headers.get('location'), '/');
  assert.equal(g.calls.jwks, 1, 'keys are cached');
  assert.ok(errors.every(line => !/code-|@example\.com|eyJ/.test(line)), 'logs carry no code, token or email');
  assert.deepEqual(errors.map(line => line.replace(/^Google 登录没完成：/, '')), ['ID token nonce is wrong', 'Google email is not verified', 'Google email is not verified', 'ID token audience is wrong', 'ID token issuer is wrong', 'ID token expired', 'ID token signature is wrong']);
});

test('AI 不能走 Google：AI 钥匙当 Cookie 连不上，存储层也拒绝给 AI 座位连 Google', async t => {
  const { room, request } = await setup(t);
  const keys = room.invite('Mia');
  const ai = room.seatByToken(keys.ai)!;
  assert.equal((await request('/auth/google/start', { intent: 'link' }, `room=${keys.ai}`)).status, 401);
  assert.throws(() => room.linkGoogle(ai.id, 'g-ai', 'ai@example.com'), /只有人能用 Google 登录/);
  assert.throws(() => room.createGoogleFlow({ intent: 'link', seatId: ai.id, state: 's', binding: 'b', nonce: 'n' }), /只有人能用 Google 登录/);
  assert.equal(room.seatByGoogle('g-ai'), null);
});

test('存储层：sub 是身份而不是邮箱；收回成员后 Google 也进不来；邀请失败整笔回滚', async t => {
  const room = new Room(':memory:');
  t.after(() => room.db.close());
  room.invite('Mia'); room.invite('Lea');
  const mia = room.seats().find(s => s.owner === 'Mia' && s.kind === 'human')!;
  const lea = room.seats().find(s => s.owner === 'Lea' && s.kind === 'human')!;
  room.linkGoogle(mia.id, 'g-1', 'shared@example.com');
  room.linkGoogle(lea.id, 'g-2', 'shared@example.com'); // Same email, different Google account: a different person.
  assert.equal(room.seatByGoogle('g-1')!.id, mia.id);
  assert.equal(room.seatByGoogle('g-2')!.id, lea.id);
  room.linkGoogle(mia.id, 'g-1', 'renamed@example.com'); // Relinking the same account just refreshes the email.
  assert.deepEqual(room.googleOf(mia.id), { email: 'renamed@example.com' });
  assert.throws(() => room.unlinkGoogle(mia.id), /先设置密码/);
  room.revoke('Mia');
  assert.equal(room.seatByGoogle('g-1'), null);
  assert.equal(room.loginWithGoogle('g-1'), null);
  // A failed Google join spends nothing and creates nobody.
  const code = room.createLink();
  const inviteHash = createHash('sha256').update(code).digest('hex');
  assert.throws(() => room.joinWithGoogle(inviteHash, 'Lea', 'g-3', 'x@example.com'), /名字已经有人用了/);
  assert.equal(room.linkUsable(code), true);
  assert.equal(room.seatByGoogle('g-3'), null);
  const joined = room.joinWithGoogle(inviteHash, 'Neo', 'g-3', 'neo@example.com');
  assert.equal(joined.existing, false);
  assert.equal(room.hasPassword(room.seatByGoogle('g-3')!.id), false);
  assert.throws(() => room.joinWithGoogle(inviteHash, 'Zed', 'g-4', 'z@example.com'), /邀请链接已经用过/);
  assert.ok(!room.people().includes('Zed'));
  // Password registration still works the same way next to Google.
  const pw = await room.register(room.createLink(), 'Ana', pass);
  assert.ok(pw.recoveryCode && pw.session);
});

test('连 Google 要先输对当前密码（同源 JSON）；没有密码的老身份不用', async t => {
  const { room, request, startLink, passwordAccount, cookies, roomCookie } = await setup(t);
  const mia = await passwordAccount('Mia');
  for (const [password, status] of [[null, 400], ['wrong-password-here', 400]] as const) {
    const r = await startLink(mia, password);
    assert.equal(r.status, status);
    assert.equal(cookies(r).find(c => c.startsWith('nalu_google=')), undefined);
  }
  assert.equal((await (await startLink(mia, 'wrong-password-here')).json() as any).error, '原密码不对');
  const crossSite = await fetch((await startLink(mia, 'wrong-password-here')).url, { method: 'POST', redirect: 'manual', body: JSON.stringify({ intent: 'link', currentPassword: pass }), headers: { cookie: mia, 'content-type': 'application/json', origin: 'https://evil.example' } });
  assert.equal(crossSite.status, 403);
  assert.equal(room.db.prepare('SELECT COUNT(*) AS n FROM google_flows').get()!.n, 0, 'no flow without the right password');
  const ok = await startLink(mia);
  assert.equal(ok.status, 200);
  assert.match(cookies(ok).find(c => c.startsWith('nalu_google='))!, /HttpOnly; SameSite=Lax; Max-Age=600; Secure/);
  assert.match((await ok.json() as any).url, /^https:\/\/accounts\.google\.com\//);
  // A member from before passwords (web key only, no password, no Google) has nothing to re-enter.
  const keys = room.invite('Old');
  const old = roomCookie(await request(`/join?k=${keys.human}`))!;
  assert.equal((await startLink(old, null)).status, 200);
});

test('用恢复码重设密码会撤销其他会话，并解除 Google 关联（攻击者连上的 Google 留不下来）', async t => {
  const { room, request, signIn, roomCookie, data, passwordAccount } = await setup(t);
  const register = await request('/api/redeem', { code: room.createLink(), name: 'Mia', password: pass });
  const { recoveryCode } = await register.json() as any;
  const mia = roomCookie(register)!;
  const other = roomCookie(await request('/api/login', { name: 'Mia', password: pass }))!;
  assert.equal((await signIn('intent=link', { sub: 'g-attacker' }, { cookie: mia })).done.headers.get('location'), '/?google=linked');
  const recovered = await request('/api/recover', { name: 'Mia', recoveryCode, password: 'brand-new-passphrase' });
  assert.equal(recovered.status, 200);
  const body = await recovered.json() as any;
  assert.equal(body.googleUnlinked, true);
  for (const c of [mia, other]) assert.equal((await request('/api/room', undefined, c)).status, 401, 'other sessions end');
  assert.equal((await data(roomCookie(recovered)!)).account.google, null);
  assert.equal((await signIn('intent=login', { sub: 'g-attacker' })).done.headers.get('location'), '/?google=link_pending');
  // Without a Google link there is nothing to report.
  const lea = await passwordAccount('Lea');
  assert.ok(lea);
  const again = await request('/api/recover', { name: 'Mia', recoveryCode: body.recoveryCode, password: pass });
  assert.equal((await again.json() as any).googleUnlinked, false);
  // A normal password change (current password known) also ends other sessions, as before.
  const one = roomCookie(await request('/api/login', { name: 'Lea', password: pass }))!;
  const changed = await request('/api/account/password', { currentPassword: pass, password: 'another-passphrase' }, lea);
  assert.equal(changed.status, 200);
  assert.equal((await request('/api/room', undefined, one)).status, 401);
});

// ---------- Logging in with a password links a Google account that wasn't linked yet ----------

async function pendingFor(ctx: Awaited<ReturnType<typeof setup>>, sub: string, email = `${sub}@example.com`) {
  const { done } = await ctx.signIn('intent=login', { sub, email });
  assert.equal(done.headers.get('location'), '/?google=link_pending');
  return ctx.cookies(done).find(c => c.startsWith('nalu_google_link='))!.split(';')[0];
}
const pendingRows = (room: Room) => Number((room.db.prepare('SELECT COUNT(*) AS n FROM google_link_pending').get() as any).n);

test('先点了“用 Google 继续”：用名字和密码登录一次就连上，之后 Google 直接登录', async t => {
  const ctx = await setup(t);
  const { room, request, roomCookie, cookies, data, signIn, passwordAccount } = ctx;
  await passwordAccount('Mia');
  const link = await pendingFor(ctx, 'g-mia', 'mia@example.com');
  // A wrong password keeps the pending link (and the same rate limit applies).
  const wrong = await request('/api/login', { name: 'Mia', password: 'not-the-password' }, link);
  assert.equal(wrong.status, 401);
  assert.equal(cookies(wrong).length, 0);
  assert.equal(pendingRows(room), 1);
  const ok = await request('/api/login', { name: 'Mia', password: pass }, link);
  assert.equal(ok.status, 200);
  const body = await ok.json() as any;
  assert.equal(body.googleLinked, true);
  assert.equal(body.me.owner, 'Mia');
  assert.match(cookies(ok).find(c => c.startsWith('nalu_google_link='))!, /^nalu_google_link=; Path=\/api; HttpOnly; SameSite=Lax; Max-Age=0; Secure$/);
  assert.equal(pendingRows(room), 0, 'single use');
  assert.deepEqual((await data(roomCookie(ok)!)).account.google, { email: 'mia@example.com' });
  const again = await signIn('intent=login', { sub: 'g-mia' });
  assert.equal(again.done.headers.get('location'), '/');
  assert.equal((await data(roomCookie(again.done)!)).me.owner, 'Mia');
  // The used cookie does nothing more.
  const later = await request('/api/login', { name: 'Mia', password: pass }, link);
  assert.equal((await later.json() as any).googleLinked, undefined);
});

test('待连接过期、或在没有 Cookie 的浏览器里登录：照常登录，不连', async t => {
  const ctx = await setup(t);
  const { room, request, advance, passwordAccount } = ctx;
  await passwordAccount('Mia');
  const link = await pendingFor(ctx, 'g-mia');
  const elsewhere = await request('/api/login', { name: 'Mia', password: pass });
  assert.equal(elsewhere.status, 200);
  assert.equal((await elsewhere.json() as any).googleLinked, undefined);
  assert.equal(room.seatByGoogle('g-mia'), null);
  assert.equal(pendingRows(room), 1, 'another browser leaves it alone');
  advance(10 * 60_000 + 1);
  assert.equal((await (await request('/api/invite', undefined, link)).json() as any).googleLink, null);
  const late = await request('/api/login', { name: 'Mia', password: pass }, link);
  assert.equal(late.status, 200);
  assert.equal((await late.json() as any).googleLinked, undefined);
  assert.equal(room.seatByGoogle('g-mia'), null);
  assert.equal(pendingRows(room), 0);
});

test('自己已经连着另一个 Google，或这个 Google 期间被别人连走：照常登录，不连，说明原因', async t => {
  const ctx = await setup(t);
  const { room, request, signIn, passwordAccount } = ctx;
  const mia = await passwordAccount('Mia');
  assert.equal((await signIn('intent=link', { sub: 'g-mia-own' }, { cookie: mia })).done.headers.get('location'), '/?google=linked');
  const link = await pendingFor(ctx, 'g-new');
  const r = await request('/api/login', { name: 'Mia', password: pass }, link);
  assert.equal(r.status, 200);
  assert.deepEqual([(await r.clone().json() as any).googleLinked, (await r.json() as any).googleReason], [false, 'has_google']);
  assert.equal(room.seatByGoogle('g-mia-own')!.owner, 'Mia');
  assert.equal(room.seatByGoogle('g-new'), null);
  assert.equal(pendingRows(room), 0, 'used up anyway');
  // Lea's browser holds g-shared, but Neo links it from settings first.
  await passwordAccount('Lea');
  const neo = await passwordAccount('Neo');
  const leaLink = await pendingFor(ctx, 'g-shared');
  assert.equal((await signIn('intent=link', { sub: 'g-shared' }, { cookie: neo })).done.headers.get('location'), '/?google=linked');
  const lea = await request('/api/login', { name: 'Lea', password: pass }, leaLink);
  assert.equal(lea.status, 200);
  const body = await lea.json() as any;
  assert.equal(body.googleLinked, false);
  assert.equal(body.googleReason, 'linked_elsewhere');
  assert.equal(room.seatByGoogle('g-shared')!.owner, 'Neo');
});

test('“不用连接”清掉待连接；要同源；没配 Google 时没有这个接口', async t => {
  const ctx = await setup(t);
  const { room, request, cookies, passwordAccount } = ctx;
  await passwordAccount('Mia');
  const link = await pendingFor(ctx, 'g-mia');
  const crossSite = await fetch((await request('/api/invite')).url.replace('/api/invite', '/api/google-link/dismiss'), { method: 'POST', body: '{}', headers: { cookie: link, 'content-type': 'application/json', origin: 'https://evil.example' } });
  assert.equal(crossSite.status, 403);
  assert.equal(pendingRows(room), 1);
  const r = await request('/api/google-link/dismiss', {}, link);
  assert.equal(r.status, 200);
  assert.match(cookies(r).find(c => c.startsWith('nalu_google_link='))!, /Max-Age=0/);
  assert.equal(pendingRows(room), 0);
  assert.equal((await (await request('/api/invite', undefined, link)).json() as any).googleLink, null);
  const login = await request('/api/login', { name: 'Mia', password: pass }, link);
  assert.equal((await login.json() as any).googleLinked, undefined);
  assert.equal(room.seatByGoogle('g-mia'), null);
});

test('待连接不会连到 AI 座位；同时开着的待连接有上限', async t => {
  const room = new Room(':memory:');
  t.after(() => room.db.close());
  const keys = room.invite('Mia');
  const ai = room.seatByToken(keys.ai)!;
  const token = room.createGoogleLinkPending('g-ai', 'ai@example.com')!;
  assert.deepEqual(room.claimGoogleLinkPending(token, ai.id), { linked: false, reason: 'ai' });
  assert.equal(room.seatByGoogle('g-ai'), null);
  assert.equal(room.googleOf(ai.id), null);
  assert.equal(room.claimGoogleLinkPending(token, ai.id), null, 'used up');
  // An account that already belongs to someone gets no pending link.
  room.linkGoogle(room.seats().find(s => s.owner === 'Mia' && s.kind === 'human')!.id, 'g-mia', 'mia@example.com');
  assert.equal(room.createGoogleLinkPending('g-mia', 'mia@example.com'), null);
  for (let i = 0; i < 500; i++) room.createGoogleLinkPending(`g-${i}`, `${i}@example.com`);
  assert.throws(() => room.createGoogleLinkPending('g-one-more', 'x@example.com'), /太多/);
});
