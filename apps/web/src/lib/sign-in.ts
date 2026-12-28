/** Signing in with an emailed link or with Sane, and what became of it. The islands and /tickets share this. */

/** What went wrong with a sign-in, in words. */
export const SIGN_IN_FAILED = {
  invalid: 'That sign-in link has expired or was already used. Ask for a new one below.',
  sane: 'We couldn’t sign you in with Sane. Your email there has to be confirmed. You can ask for a link by email instead.',
  late: 'That took too long. Try again.',
};
export type SignInFailure = keyof typeof SIGN_IN_FAILED;

/** What the address says after a sign-in that did not work: `link` is which way it was (`failedAt`), and Better Auth adds its own `error`. */
export function signInFailure(q: URLSearchParams): SignInFailure | undefined {
  if (q.get('link') === 'sane') return q.get('error') === 'state_mismatch' ? 'late' : 'sane';
  return q.has('link') || q.has('error') ? 'invalid' : undefined;
}

/** The page a failed sign-in comes back to. */
export const failedAt = (returnTo: string, way: 'invalid' | 'sane') => `${returnTo}${returnTo.includes('?') ? '&' : '?'}link=${way}`;

/**
 * Where someone was going when they left to sign in with Sane, for the one case in which Better Auth has forgotten it:
 * making an account on Sane can take longer than a sign-in lasts here (its cookie 5 minutes, the rest 10). It is
 * in localStorage because the link in Sane's email opens another tab.
 */
const KEY = 'zurichjs:sane-sign-in';
const LASTS_MS = 60 * 60_000;

export function rememberAttempt(returnTo: string): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ returnTo, at: Date.now() }));
  } catch {
    // Storage blocked: a late answer asks them to try again.
  }
}

/** Forgets the attempt and answers where it was going. So one attempt is started again once at most, and only where a person began it. */
export function takeAttempt(): string | undefined {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { returnTo?: unknown; at?: unknown } | null;
    localStorage.removeItem(KEY);
    return typeof kept?.returnTo === 'string' && typeof kept.at === 'number' && Date.now() - kept.at < LASTS_MS ? kept.returnTo : undefined;
  } catch {
    return undefined;
  }
}
