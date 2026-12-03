// "Continue with Google" for people (never for AIs): OpenID Connect, Authorization Code + PKCE, a server-side
// "Web application" client. No extra dependency: node:crypto checks the ID token against Google's published keys.
// fetch is injectable so tests talk to a fake Google instead of the network.
import { createHash, createPublicKey, timingSafeEqual, verify, type JsonWebKey, type KeyObject } from 'node:crypto';

export interface GoogleConfig { clientId: string; clientSecret: string }
export interface GoogleIdentity { sub: string; email: string }

export const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const ISSUERS = new Set(['accounts.google.com', 'https://accounts.google.com']);
const SKEW_S = 60;

/** Why a Google sign-in didn't finish. Messages never contain tokens, codes or email addresses. */
export class GoogleError extends Error {}

export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const sameHex = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const b64json = (part: string): Record<string, unknown> => {
  try {
    const value = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch { /* fall through */ }
  throw new GoogleError('ID token is not readable');
};

/** The PKCE verifier is derived from the flow's browser-bound secret, so the server never stores it. */
export const pkceVerifier = (binding: string) => createHash('sha256').update(`nalu-pkce\0${binding}`).digest('base64url');
export const pkceChallenge = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');

export interface GoogleOidc {
  readonly clientId: string;
  authorizationUrl(input: { redirectUri: string; state: string; nonce: string; codeChallenge: string }): string;
  /** Exchanges the code (with the PKCE verifier) and returns the verified identity. nonceHash is sha256 hex of the nonce sent. */
  identify(input: { code: string; verifier: string; redirectUri: string; nonceHash: string }): Promise<GoogleIdentity>;
}

export function googleOidc(config: GoogleConfig, deps: { fetch?: typeof fetch; now?: () => number } = {}): GoogleOidc {
  const get = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now;
  let keys = new Map<string, KeyObject>();
  let keysUntil = 0, lastFetch = 0;

  async function loadKeys(force: boolean) {
    if (!force && now() < keysUntil) return;
    // An unknown kid forces a refresh (Google rotates keys), at most once a minute.
    if (force && now() - lastFetch < 60_000) return;
    lastFetch = now();
    const res = await get(GOOGLE_JWKS_URL, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new GoogleError(`Google keys returned ${res.status}`);
    const body = await res.json() as { keys?: (JsonWebKey & { kid?: string })[] };
    const next = new Map<string, KeyObject>();
    for (const jwk of body.keys ?? []) if (jwk.kid && jwk.kty === 'RSA') next.set(jwk.kid, createPublicKey({ key: jwk, format: 'jwk' }));
    keys = next;
    const maxAge = Number(/max-age=(\d+)/.exec(res.headers.get('cache-control') ?? '')?.[1] ?? 3600);
    keysUntil = now() + Math.min(Math.max(maxAge, 60), 86_400) * 1000;
  }

  async function keyFor(kid: string): Promise<KeyObject> {
    await loadKeys(false);
    if (!keys.has(kid)) await loadKeys(true);
    const key = keys.get(kid);
    if (!key) throw new GoogleError('ID token signed with an unknown key');
    return key;
  }

  async function verifyIdToken(token: string, nonceHash: string): Promise<GoogleIdentity> {
    const parts = token.split('.');
    if (parts.length !== 3) throw new GoogleError('ID token is malformed');
    const header = b64json(parts[0]);
    if (header.alg !== 'RS256' || typeof header.kid !== 'string') throw new GoogleError('ID token uses an unexpected algorithm');
    const key = await keyFor(header.kid);
    if (!verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], 'base64url'))) throw new GoogleError('ID token signature is wrong');
    const claims = b64json(parts[1]);
    const t = now() / 1000;
    if (typeof claims.iss !== 'string' || !ISSUERS.has(claims.iss)) throw new GoogleError('ID token issuer is wrong');
    const aud = claims.aud;
    if (Array.isArray(aud) ? !aud.includes(config.clientId) || claims.azp !== config.clientId : aud !== config.clientId) throw new GoogleError('ID token audience is wrong');
    if (typeof claims.exp !== 'number' || claims.exp + SKEW_S < t) throw new GoogleError('ID token expired');
    if (typeof claims.iat === 'number' && claims.iat - SKEW_S > t) throw new GoogleError('ID token issued in the future');
    if (typeof claims.nonce !== 'string' || !sameHex(sha256(claims.nonce), nonceHash)) throw new GoogleError('ID token nonce is wrong');
    if (claims.email_verified !== true) throw new GoogleError('Google email is not verified');
    if (typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 255) throw new GoogleError('ID token has no subject');
    if (typeof claims.email !== 'string' || !claims.email || claims.email.length > 320) throw new GoogleError('ID token has no email');
    return { sub: claims.sub, email: claims.email };
  }

  return {
    clientId: config.clientId,
    authorizationUrl({ redirectUri, state, nonce, codeChallenge }) {
      const url = new URL(GOOGLE_AUTH_URL);
      url.search = new URLSearchParams({
        client_id: config.clientId, redirect_uri: redirectUri, response_type: 'code', scope: 'openid email',
        state, nonce, code_challenge: codeChallenge, code_challenge_method: 'S256', prompt: 'select_account',
      }).toString();
      return url.toString();
    },
    async identify({ code, verifier, redirectUri, nonceHash }) {
      const res = await get(GOOGLE_TOKEN_URL, {
        method: 'POST', signal: AbortSignal.timeout(10_000),
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: new URLSearchParams({ code, client_id: config.clientId, client_secret: config.clientSecret, redirect_uri: redirectUri, grant_type: 'authorization_code', code_verifier: verifier }).toString(),
      });
      // Don't echo Google's error body: it can quote the code.
      if (!res.ok) throw new GoogleError(`Google token exchange returned ${res.status}`);
      const body = await res.json().catch(() => ({})) as { id_token?: unknown };
      if (typeof body.id_token !== 'string') throw new GoogleError('Google returned no ID token');
      return verifyIdToken(body.id_token, nonceHash);
    },
  };
}

export function googleFromEnv(env: NodeJS.ProcessEnv): GoogleConfig | undefined {
  const clientId = env.NALU_GOOGLE_CLIENT_ID?.trim(), clientSecret = env.NALU_GOOGLE_CLIENT_SECRET?.trim();
  return clientId && clientSecret ? { clientId, clientSecret } : undefined;
}
