/**
 * Login with Sane: a person signs in here with their Sane account (OAuth code flow with PKCE), next to
 * the emailed link (docs/domains/membership/overview.md). Everything about Sane's side is in this file.
 *
 * It opens nothing the emailed link does not: the session is the same one, and the person is whoever
 * owns the email. So an email counts only when Sane says it is verified; anything else signs nobody in and
 * saves nothing. The link is to the person and that email together: when their email on Sane changes, the
 * next sign-in is as the new email, and the old one's membership stays with whoever reads its mail.
 * It is off until SANE_CLIENT_ID and SANE_CLIENT_SECRET are set.
 */
import type { SaneSettings } from '@zurichjs/content/sane-settings';
import type { GenericOAuthConfig } from 'better-auth/plugins';
import type { Env } from './http.ts';

export const SANE_PROVIDER = 'sane';

/** Offered only when its client is set up and the site has an organisation on Sane. */
export const saneLoginConfigured = (env: Env, settings: SaneSettings) => !!(settings.organization && env.SANE_CLIENT_ID && env.SANE_CLIENT_SECRET);

interface Person {
  sub?: unknown;
  email?: unknown;
  email_verified?: unknown;
  name?: unknown;
}

/** Whose ID token this is. It came from Sane's token endpoint with our secret, so its signature says nothing more. */
const subjectOf = (idToken: string | undefined): unknown => {
  try {
    return (JSON.parse(Buffer.from(idToken!.split('.')[1]!, 'base64url').toString()) as Person).sub;
  } catch {
    return undefined;
  }
};

/** Whoever Sane says signed in, or null when they may not: no address, or one that nobody verified. */
export function verifiedPerson(p: Person | null): { sub: string; email: string; emailVerified: true; name: string } | null {
  if (typeof p?.sub !== 'string' || !p.sub || typeof p.email !== 'string' || !p.email || p.email_verified !== true) return null;
  return { sub: p.sub, email: p.email.toLowerCase(), emailVerified: true, name: typeof p.name === 'string' ? p.name : '' };
}

export function saneProvider(env: Env, settings: SaneSettings, fetchImpl: typeof fetch = fetch): GenericOAuthConfig | undefined {
  if (!saneLoginConfigured(env, settings)) return undefined;
  // On Sane’s own address, where people sign in: its API’s host does not answer for it.
  const issuer = `${settings.webUrl}/api/auth/sites`;
  return {
    providerId: SANE_PROVIDER,
    discoveryUrl: `${issuer}/.well-known/openid-configuration`,
    clientId: env.SANE_CLIENT_ID!,
    clientSecret: env.SANE_CLIENT_SECRET!,
    scopes: ['openid', 'email', 'profile'],
    pkce: true,
    accountSubject: ({ profile }) => `${String(profile.sub)} ${String(profile.email)}`,
    // The ID token never has the email, so the person is read from userinfo, and has to be the one the token is for.
    // Better Auth compares the two only for an issuer that publishes keys, which Sane does not.
    async getUserInfo(tokens) {
      const discovery = (await (await fetchImpl(`${issuer}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(8_000) })).json()) as { userinfo_endpoint?: string };
      if (!discovery.userinfo_endpoint) return null;
      const res = await fetchImpl(discovery.userinfo_endpoint, { headers: { authorization: `Bearer ${tokens.accessToken}` }, signal: AbortSignal.timeout(8_000) });
      const person = res.ok ? verifiedPerson((await res.json()) as Person) : null;
      return person && person.sub === subjectOf(tokens.idToken) ? person : null;
    },
  };
}
