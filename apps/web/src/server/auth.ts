/**
 * Sign-in for the member portal: Better Auth with an emailed link (no
 * passwords), on the membership database (tables in
 * database/migrations/20261110120000_auth.sql). The link email is the
 * ZurichJS `login-link` template, sent through Resend.
 *
 * "Continue with Sane" (sane-login.ts) is a second way to the same session. Only its own two routes run on
 * an instance that knows Sane, because that instance asks Sane where to go when it starts: sign-in by link and
 * every session check work the same with Sane down, or with the login not set up.
 *
 * Sessions are httpOnly, secure cookies (7 days, renewed daily). Rate limits are
 * stored in the database (the in-memory default does not work across
 * serverless instances), keyed on Netlify's client IP header.
 *
 * Environment:
 *   BETTER_AUTH_SECRET  32+ random characters; signs cookies and tokens (secret)
 *   BETTER_AUTH_URL     optional; defaults to Netlify's URL (production) or the deploy URL (previews)
 *   DATABASE_URL        Neon (server/membership-db.ts)
 */
import { renderEmail } from '@zurichjs/emails';
import { sendMemberEmail } from '@zurichjs/integrations';
import { betterAuth, type BetterAuthOptions } from 'better-auth';
import { genericOAuth, magicLink } from 'better-auth/plugins';
import type { SaneSettings } from '@zurichjs/content/sane-settings';
import { SANE } from '../lib/sane.ts';
import type { Env } from './http.ts';
import { MembershipUnavailable, membershipDb } from './membership-db.ts';
import { SANE_PROVIDER, saneProvider } from './sane-login.ts';

/** How long a sign-in link works (seconds). Stated in the email. */
export const LINK_SECONDS = 15 * 60;

declare const __PREVIEW_ORIGIN__: string | undefined;
/** A deploy preview's own address, written into the bundle (astro.config.mjs): a Netlify function only knows URL, the production site. */
const PREVIEW_ORIGIN = typeof __PREVIEW_ORIGIN__ === 'undefined' ? undefined : __PREVIEW_ORIGIN__;

/** This deploy's origin: BETTER_AUTH_URL, else the deploy's own address (previews) or the site URL. */
export const siteOrigin = (env: Env) =>
  env.BETTER_AUTH_URL || PREVIEW_ORIGIN || (env.CONTEXT === 'production' ? env.URL : env.DEPLOY_PRIME_URL || env.URL) || 'http://localhost:4321';

type Provider = ReturnType<typeof saneProvider>;

/** `sane` is the login with Sane; without it nobody can sign in that way. `database` is for tests. */
export function createAuth(env: Env, { sane, database }: { sane?: Provider; database?: BetterAuthOptions['database'] } = {}) {
  if (!env.BETTER_AUTH_SECRET || env.BETTER_AUTH_SECRET.length < 32) throw new MembershipUnavailable('BETTER_AUTH_SECRET (32+ characters) is not set');
  const origin = siteOrigin(env);
  return betterAuth({
    appName: 'ZurichJS',
    baseURL: origin,
    basePath: '/api/auth',
    secret: env.BETTER_AUTH_SECRET,
    database: database ?? (membershipDb(env) as never),
    trustedOrigins: [origin, ...(env.URL && env.URL !== origin ? [env.URL] : [])],
    emailAndPassword: { enabled: false },
    session: { expiresIn: 7 * 86_400, updateAge: 86_400 },
    rateLimit: {
      enabled: true,
      storage: 'database',
      window: 60,
      max: 60,
      // At most 3 sign-in emails per address and IP in 10 minutes.
      customRules: { '/sign-in/magic-link': { window: 600, max: 3 } },
    },
    // Nothing here reads Sane's tokens again; Better Auth keeps them, so not in the clear.
    account: { encryptOAuthTokens: true },
    advanced: {
      useSecureCookies: origin.startsWith('https://'),
      ipAddress: { ipAddressHeaders: ['x-nf-client-connection-ip'] },
    },
    plugins: [
      magicLink({
        expiresIn: LINK_SECONDS,
        storeToken: 'hashed',
        sendMagicLink: async ({ email, url }) => {
          // Local development without Resend: print the link so you can sign in. Never in production.
          if (!env.RESEND_API_KEY && env.CONTEXT !== 'production' && !env.NETLIFY) console.log(`[auth] sign-in link for ${email}: ${url}`);
          const message = renderEmail('login-link', { url, validMinutes: LINK_SECONDS / 60, firstTime: false });
          await sendMemberEmail(env, { to: email, ...message }, { timeoutMs: 8_000 });
        },
      }),
      ...(sane ? [genericOAuth({ config: [sane] })] : []),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
let instance: Auth | undefined;
let withSane: Auth | undefined;

/** The Better Auth instance for this function (created on first use). Throws MembershipUnavailable without its configuration. */
export function auth(env: Env = process.env): Auth {
  instance ??= createAuth(env);
  return instance;
}

/** The instance that answers a request to /api/auth: the one that knows Sane only for signing in with Sane. */
export function authFor(request: Request, env: Env = process.env, settings: SaneSettings = SANE): Auth {
  const path = new URL(request.url).pathname;
  const viaSane = path === '/api/auth/sign-in/social' || path === `/api/auth/callback/${SANE_PROVIDER}`;
  const sane = viaSane ? saneProvider(env, settings) : undefined;
  if (!sane) return auth(env);
  withSane ??= createAuth(env, { sane }) as Auth;
  return withSane;
}

export interface AuthUser {
  id: string;
  email: string;
}

/** The signed-in user from the session cookie, or null. Only users who opened their sign-in link (verified email) count. */
export async function sessionUser(request: Request, env: Env = process.env): Promise<AuthUser | null> {
  const session = await auth(env).api.getSession({ headers: request.headers });
  if (!session?.user?.email || !session.user.emailVerified) return null;
  return { id: session.user.id, email: session.user.email.toLowerCase() };
}
