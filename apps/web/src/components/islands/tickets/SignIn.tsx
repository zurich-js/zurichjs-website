/**
 * Signing in for tickets: the site's own emailed link (Better Auth, the same accounts as the member
 * area), and "Continue with Sane" when it is set up. The person lands on `returnTo` afterwards: a path,
 * maybe with a query, never with a #fragment (Better Auth refuses one).
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { Button } from '@zurichjs/design/islands/Button';
import { TextField, isEmail } from '@zurichjs/design/islands/Field';
import { Notice } from '@zurichjs/design/islands/Notice';
import { ticketGet, type TicketSession } from '~/lib/tickets';
import { SubmitButton, TextButton, useFocusFirstError, useFocusWhen, useSubmitOnce } from '../forms/shared.tsx';

const post = (path: string, body: object) =>
  fetch(`/api/auth/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);

/** Leaves for Sane, or answers why not. */
async function signInWithSane(returnTo: string, failedAt: string): Promise<string | undefined> {
  const res = await post('sign-in/social', { provider: 'sane', callbackURL: returnTo, errorCallbackURL: failedAt });
  const { url } = ((await res?.json().catch(() => null)) ?? {}) as { url?: string };
  if (!res?.ok || !url) return 'We couldn’t reach Sane. Try again, or ask for a link by email.';
  location.assign(url);
}

/** What the address says after a sign-in that did not work (`?link=`), in words. */
const signInFailed = {
  invalid: 'That sign-in link has expired or was already used. Ask for a new one below.',
  sane: 'We couldn’t sign you in with Sane. Your email there has to be confirmed. You can ask for a link by email instead.',
};
type SignInFailure = keyof typeof signInFailed;
export const signInFailure = (link: string | null | undefined): string | undefined => (link ? (signInFailed[link as SignInFailure] ?? signInFailed.invalid) : undefined);

export function SignIn({
  returnTo,
  email: fixed,
  withSane,
  contactEmail,
}: {
  returnTo: string;
  /** Sign in with this email, and no other. */ email?: string;
  withSane: boolean;
  contactEmail: string;
}) {
  const [email, setEmail] = useState(fixed ?? '');
  const [tried, setTried] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  const { busy, run } = useSubmitOnce();
  const sentRef = useFocusWhen<HTMLDivElement>(sent);
  const formRef = useRef<HTMLFormElement>(null);
  const focusError = useFocusFirstError(formRef);
  const bad = tried && !isEmail(email);
  const failed = (why: SignInFailure) => `${returnTo}${returnTo.includes('?') ? '&' : '?'}link=${why}`;

  const askForLink = (e: Event) => {
    e.preventDefault();
    if (!isEmail(email)) {
      setTried(true);
      return focusError();
    }
    void run(async () => {
      setError('');
      const res = await post('sign-in/magic-link', { email: email.trim().toLowerCase(), callbackURL: returnTo, errorCallbackURL: failed('invalid') });
      if (res?.ok) return setSent(true);
      setError(
        res?.status === 429
          ? 'Too many sign-in emails. Wait a few minutes, then try again.'
          : res?.status === 503
            ? `Signing in is not available right now. Write to ${contactEmail}.`
            : `We couldn’t send the sign-in email. Try again, or write to ${contactEmail}.`,
      );
    });
  };

  const viaSane = () =>
    run(async () => {
      setError((await signInWithSane(returnTo, failed('sane'))) ?? '');
    });

  if (sent)
    return (
      <Notice tone="success" live focusRef={sentRef} title="Check your email">
        <p class="m-0">We sent a sign-in link to {email.trim()}. It works once, for 15 minutes, and brings you back here.</p>
        {!fixed && <TextButton onClick={() => setSent(false)}>Use another email</TextButton>}
      </Notice>
    );

  return (
    <form ref={formRef} onSubmit={askForLink} noValidate class="flex flex-col gap-4">
      {!fixed && (
        <TextField
          label="Email"
          type="email"
          name="signin-email"
          autoComplete="email"
          value={email}
          onInput={(e) => setEmail(e.currentTarget.value)}
          invalid={bad}
          error={bad ? 'Enter an email like name@example.com.' : ''}
        />
      )}
      <div class="flex flex-wrap items-center gap-3">
        <SubmitButton variant={fixed ? 'secondary' : 'primary'} grow busy={busy}>
          {busy ? 'One moment…' : 'Email me a sign-in link'}
        </SubmitButton>
        {withSane && (
          <Button variant="secondary" grow disabled={busy} onClick={() => void viaSane()}>
            Continue with Sane
          </Button>
        )}
      </div>
      <span role="alert" class="text-meta text-danger empty:hidden">
        {error}
      </span>
    </form>
  );
}

/** The way in with Sane beside another sign-in form (the member area's). Nothing until the server says it is set up. */
export function ContinueWithSane({ returnTo }: { returnTo: string }) {
  const [offered, setOffered] = useState(false);
  const [error, setError] = useState('');
  const { busy, run } = useSubmitOnce();
  useEffect(() => {
    void ticketGet<{ session: TicketSession }>('session').then((r) => setOffered(r.ok && r.session.withSane));
  }, []);
  if (!offered) return null;
  return (
    <div class="flex flex-col items-start gap-3">
      <Button variant="secondary" disabled={busy} onClick={() => void run(async () => setError((await signInWithSane(returnTo, `${returnTo}?link=sane`)) ?? ''))}>
        Continue with Sane
      </Button>
      <span role="alert" class="text-meta text-danger empty:hidden">
        {error}
      </span>
    </div>
  );
}
