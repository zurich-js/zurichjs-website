import { generateKeyPairSync, sign } from 'node:crypto';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authFor, createAuth } from '../src/server/auth.ts';
import { saneLoginConfigured, saneProvider } from '../src/server/sane-login.ts';

const SITE = 'https://zurichjs.test';
const settings = { apiUrl: 'https://api.sane.test', webUrl: 'https://sane.test', organization: 'zurichjs-test' };
const ISSUER = 'https://api.sane.test/api/auth/sites';
const env = { BETTER_AUTH_SECRET: 'a secret of thirty-two characters!', BETTER_AUTH_URL: SITE, SANE_CLIENT_ID: 'client', SANE_CLIENT_SECRET: 'secret' };
const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url');
const jwt = (claims: object) => {
  const text = `${b64({ alg: 'ES256', kid: 'k', typ: 'JWT' })}.${b64(claims)}`;
  return `${text}.${sign('sha256', Buffer.from(text), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
};

let person: Record<string, unknown>;
let idTokenSub: string | undefined;
let nonce: string | null;
let asked: { url: string; body: URLSearchParams | null }[];

beforeEach(() => {
  person = { sub: 'sane-1', email: 'Ada@example.com', email_verified: true, name: 'Ada Muster' };
  idTokenSub = undefined;
  asked = [];
  // Sane, as far as signing in goes: discovery, keys, the token and who it belongs to.
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    asked.push({ url, body: init?.body ? new URLSearchParams(String(init.body)) : null });
    if (url === `${ISSUER}/.well-known/openid-configuration`)
      return Response.json({
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/authorize`,
        token_endpoint: `${ISSUER}/token`,
        userinfo_endpoint: `${ISSUER}/userinfo`,
        jwks_uri: `${ISSUER}/jwks`,
        id_token_signing_alg_values_supported: ['ES256'],
      });
    if (url === `${ISSUER}/jwks`) return Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k', alg: 'ES256', use: 'sig' }] });
    const now = Math.floor(Date.now() / 1000);
    if (url === `${ISSUER}/token`)
      return Response.json({
        access_token: 'at',
        token_type: 'Bearer',
        expires_in: 600,
        id_token: jwt({ iss: ISSUER, aud: 'client', sub: idTokenSub ?? person.sub, iat: now, exp: now + 600, nonce }),
      });
    if (url === `${ISSUER}/userinfo`) return Response.json(person);
    throw new Error(`unexpected ${url}`);
  });
});
afterEach(() => vi.unstubAllGlobals());

type Row = Record<string, unknown>;
function site() {
  const db: Record<string, Row[]> = { user: [], session: [], account: [], verification: [], rateLimit: [] };
  const auth = createAuth(env, { sane: saneProvider(env, settings), database: memoryAdapter(db) });
  const call = (path: string, init: RequestInit = {}) =>
    auth.handler(new Request(`${SITE}${path}`, { ...init, headers: { origin: SITE, 'x-nf-client-connection-ip': '203.0.113.7', ...init.headers } }));
  const cookies = (r: Response) =>
    r.headers
      .getSetCookie()
      .map((c) => c.split(';')[0]!)
      .join('; ');
  const signIn = async () => {
    const start = await call('/api/auth/sign-in/social', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'sane', callbackURL: '/tickets', errorCallbackURL: '/tickets?link=sane' }),
    });
    const to = new URL(((await start.json()) as { url: string }).url);
    nonce = to.searchParams.get('nonce');
    const back = await call(`/api/auth/callback/sane?code=abc&state=${encodeURIComponent(to.searchParams.get('state')!)}`, { headers: { cookie: cookies(start) } });
    const session = await auth.api.getSession({ headers: new Headers({ cookie: cookies(back) }) });
    return { to, location: back.headers.get('location'), user: session?.user };
  };
  /** Someone who has signed in with an emailed link before. */
  const member = (id: string, email: string, emailVerified = true) =>
    db.user!.push({ id, email, emailVerified, name: '', image: null, createdAt: new Date(), updatedAt: new Date() });
  return { db, signIn, member };
}

describe('login with Sane', () => {
  it('asks Sane with PKCE for this site’s own callback, and signs a new person in', async () => {
    const s = site();
    const { to, location, user } = await s.signIn();
    expect(to.origin + to.pathname).toBe(`${ISSUER}/authorize`);
    expect(Object.fromEntries(to.searchParams)).toMatchObject({
      client_id: 'client',
      response_type: 'code',
      code_challenge_method: 'S256',
      scope: 'openid email profile own_tickets:read',
      redirect_uri: `${SITE}/api/auth/callback/sane`,
    });
    expect(location).toBe('/tickets');
    expect(user).toMatchObject({ email: 'ada@example.com', emailVerified: true });
    expect(asked.find((a) => a.url.endsWith('/token'))!.body!.get('code_verifier')).toBeTruthy();
    expect(JSON.stringify(s.db.account)).not.toContain('"at"');
  });

  it('is the same person as the member with that email', async () => {
    const s = site();
    s.member('member-1', 'ada@example.com');
    expect((await s.signIn()).user?.id).toBe('member-1');
    expect((await s.signIn()).user?.id).toBe('member-1');
    expect(s.db.user).toHaveLength(1);
    expect(s.db.account).toHaveLength(1);
  });

  it.each([{ email_verified: false }, { email_verified: 'true' }, { email_verified: undefined }, { email: '' }])('signs nobody in and saves nothing for %o', async (over) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const s = site();
    s.member('member-1', 'ada@example.com');
    Object.assign(person, over);
    const { location, user } = await s.signIn();
    expect(user).toBeUndefined();
    expect(location).toContain('/tickets?link=sane');
    expect(s.db.account).toHaveLength(0);
    expect(s.db.session).toHaveLength(0);
  });

  it('follows the email: a changed one is no longer the old member', async () => {
    const s = site();
    s.member('member-1', 'ada@example.com');
    await s.signIn();
    person.email = 'ada@new.example.com';
    const { user } = await s.signIn();
    expect(user?.email).toBe('ada@new.example.com');
    expect(user?.id).not.toBe('member-1');
  });

  it('refuses an answer about someone other than the token’s owner', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const s = site();
    idTokenSub = 'sane-2';
    expect((await s.signIn()).user).toBeUndefined();
  });

  it('exists only with a client and an organisation', () => {
    expect(saneLoginConfigured(env, settings)).toBe(true);
    expect(saneLoginConfigured({ ...env, SANE_CLIENT_SECRET: '' }, settings)).toBe(false);
    expect(saneLoginConfigured(env, { ...settings, organization: undefined })).toBe(false);
  });

  it('never makes the other ways of signing in wait for Sane', () => {
    const db = { ...env, DATABASE_URL: 'postgres://nobody@localhost/none' };
    const plain = authFor(new Request(`${SITE}/api/auth/sign-in/magic-link`), db, settings);
    expect(authFor(new Request(`${SITE}/api/auth/get-session`), db, settings)).toBe(plain);
    expect(authFor(new Request(`${SITE}/api/auth/sign-in/social`), { ...db, SANE_CLIENT_ID: '' }, settings)).toBe(plain);
    expect(asked).toHaveLength(0);
    expect(authFor(new Request(`${SITE}/api/auth/sign-in/social`), db, settings)).not.toBe(plain);
  });
});
