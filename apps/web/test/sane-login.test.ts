import { createHmac } from 'node:crypto';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signInFailure } from '../src/lib/sign-in.ts';
import { authFor, createAuth } from '../src/server/auth.ts';
import { saneLoginConfigured, saneProvider } from '../src/server/sane-login.ts';

const SITE = 'https://zurichjs.test';
const settings = { apiUrl: 'https://api.sane.test', webUrl: 'https://sane.test', organization: 'zurichjs-test' };
/** Sane serves its sign-in on its own address, not on its API's (as staging answered on 28th December 2026). */
const ISSUER = 'https://sane.test/api/auth/sites';
const env = { BETTER_AUTH_SECRET: 'a secret of thirty-two characters!', BETTER_AUTH_URL: SITE, SANE_CLIENT_ID: 'client', SANE_CLIENT_SECRET: 'secret' };
const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url');
const jwt = (claims: object) => {
  const text = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(claims)}`;
  return `${text}.${createHmac('sha256', env.SANE_CLIENT_SECRET).update(text).digest('base64url')}`;
};

/** As Sane makes them: 44 characters of base64, another one for each organisation. */
const SUB = 'Mp/7mUUOlC68lhQA9pxnIdJsbnoVRIYnW4H7MOb+FcA=';

let person: Record<string, unknown>;
let idTokenSub: string | undefined;
let asked: { url: string; body: URLSearchParams | null }[];

beforeEach(() => {
  person = { sub: SUB, email: 'Ada@example.com', email_verified: true, name: 'Ada Muster' };
  idTokenSub = undefined;
  asked = [];
  // Sane, as far as signing in goes: discovery (it publishes no keys), the token and who it belongs to.
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    asked.push({ url, body: init?.body ? new URLSearchParams(String(init.body)) : null });
    if (url === `${ISSUER}/.well-known/openid-configuration`)
      return Response.json({
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/oauth2/authorize`,
        token_endpoint: `${ISSUER}/oauth2/token`,
        userinfo_endpoint: `${ISSUER}/oauth2/userinfo`,
        id_token_signing_alg_values_supported: ['HS256'],
      });
    const now = Math.floor(Date.now() / 1000);
    if (url === `${ISSUER}/oauth2/token`)
      return Response.json({
        access_token: 'at',
        token_type: 'Bearer',
        expires_in: 3600,
        id_token: jwt({ iss: ISSUER, aud: 'client', sub: idTokenSub ?? person.sub, iat: now, exp: now + 3600 }),
      });
    if (url === `${ISSUER}/oauth2/userinfo`) return Response.json(person);
    throw new Error(`unexpected ${url}`);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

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
  /** `minutes` on Sane before they come back: a browser has dropped the cookies whose time was up. */
  const signIn = async (minutes = 0, meanwhile = async (): Promise<unknown> => undefined) => {
    const start = await call('/api/auth/sign-in/social', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'sane', callbackURL: '/tickets', errorCallbackURL: '/tickets?link=sane' }),
    });
    const to = new URL(((await start.json()) as { url: string }).url);
    const kept = minutes * 60;
    if (kept) vi.setSystemTime(Date.now() + kept * 1000);
    await meanwhile();
    const alive = start.headers.getSetCookie().filter((c) => Number(/max-age=(\d+)/i.exec(c)?.[1] ?? Infinity) > kept);
    const cookie = alive.map((c) => c.split(';')[0]!).join('; ');
    const back = await call(`/api/auth/callback/sane?code=abc&state=${encodeURIComponent(to.searchParams.get('state')!)}&iss=${encodeURIComponent(ISSUER)}`, {
      headers: { cookie },
    });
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
    expect(to.origin + to.pathname).toBe(`${ISSUER}/oauth2/authorize`);
    expect(Object.fromEntries(to.searchParams)).toMatchObject({
      client_id: 'client',
      response_type: 'code',
      code_challenge_method: 'S256',
      scope: 'openid email profile',
      redirect_uri: `${SITE}/api/auth/callback/sane`,
    });
    expect(location).toBe('/tickets');
    expect(user).toMatchObject({ email: 'ada@example.com', emailVerified: true });
    expect(asked.find((a) => a.url.endsWith('/token'))!.body!.get('code_verifier')).toBeTruthy();
    expect(JSON.stringify(s.db.account)).not.toContain('"at"');
  });

  it('keeps Sane’s ID for the person letter by letter, with the email', async () => {
    const s = site();
    await s.signIn();
    expect(s.db.account![0]!.accountId).toBe(`${SUB} ada@example.com`);
  });

  it.each([
    ['6 minutes, when only the cookie is gone', 6, false],
    ['11 minutes, when someone else’s sign-in made Better Auth clear away the rest', 11, true],
  ])('says that someone came back too late after %s', async (_, minutes, cleared) => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-10T12:00:00Z') });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const s = site();
    const { location, user } = await s.signIn(minutes, async () => cleared && (await s.signIn()));
    expect(user).toBeUndefined();
    // The page can tell this from every other failure, and start again (SignIn).
    const to = new URL(location!, SITE);
    expect(to.pathname).toBe('/tickets');
    expect(signInFailure(to.searchParams)).toBe('late');
    // Straight back this time: Sane does not ask twice.
    expect((await s.signIn()).user?.email).toBe('ada@example.com');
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
    idTokenSub = SUB.toLowerCase();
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
