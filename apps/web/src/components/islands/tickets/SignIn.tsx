/**
 * Signing in for tickets: the site's own emailed link (Better Auth, the same accounts as the member
 * area), and "Continue with Sane" when it is set up. The person lands on `returnTo` afterwards: a path,
 * maybe with a query, never with a #fragment (Better Auth refuses one).
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { Button } from '@zurichjs/design/islands/Button';
import { TextField, isEmail } from '@zurichjs/design/islands/Field';
import { Loading } from '@zurichjs/design/islands/Loading';
import { Notice } from '@zurichjs/design/islands/Notice';
import { failedAt, rememberAttempt, SIGN_IN_FAILED, takeAttempt, type SignInFailure } from '~/lib/sign-in';
import { ticketGet, type TicketSession } from '~/lib/tickets';
import { SubmitButton, TextButton, useFocusFirstError, useFocusWhen, useSubmitOnce } from '../forms/shared.tsx';

const post = (path: string, body: object) =>
  fetch(`/api/auth/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);

/** Leaves for Sane, or answers why not. */
async function signInWithSane(returnTo: string): Promise<string | undefined> {
  const res = await post('sign-in/social', { provider: 'sane', callbackURL: returnTo, errorCallbackURL: failedAt(returnTo, 'sane') });
  const { url } = ((await res?.json().catch(() => null)) ?? {}) as { url?: string };
  if (!res?.ok || !url) return 'We couldn’t reach Sane. Try again, or ask for a link by email.';
  location.assign(url);
}

/**
 * Signing in with Sane. Someone who comes back too late has said yes there already, so the same sign-in starts again by
 * itself and leads straight back. Only once (`takeAttempt`): after that, `failure` stands and they press the button.
 */
function useSane(offered: boolean, returnTo: string, failure: SignInFailure | undefined) {
  const [error, setError] = useState('');
  const [again, setAgain] = useState(false);
  const { busy, run } = useSubmitOnce();
  useEffect(() => {
    if (!offered || failure !== 'late') return;
    const to = takeAttempt();
    if (!to) return;
    setAgain(true);
    void signInWithSane(to).then((why) => {
      if (!why) return;
      setAgain(false);
      setError(why);
    });
  }, [offered, failure]);
  const leave = () =>
    run(async () => {
      rememberAttempt(returnTo);
      const why = await signInWithSane(returnTo);
      // Still here, so there is nothing to come back from.
      if (why) takeAttempt();
      setError(why ?? '');
    });
  return { error, again, busy, leave };
}

export function SignIn({
  returnTo,
  email: fixed,
  withSane,
  contactEmail,
  failure,
}: {
  returnTo: string;
  /** Sign in with this email, and no other. */ email?: string;
  withSane: boolean;
  contactEmail: string;
  /** Why the last try did not work. */
  failure?: SignInFailure;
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
  const sane = useSane(withSane, returnTo, failure);

  const askForLink = (e: Event) => {
    e.preventDefault();
    if (!isEmail(email)) {
      setTried(true);
      return focusError();
    }
    void run(async () => {
      setError('');
      const res = await post('sign-in/magic-link', { email: email.trim().toLowerCase(), callbackURL: returnTo, errorCallbackURL: failedAt(returnTo, 'invalid') });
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

  if (sent)
    return (
      <Notice tone="success" live focusRef={sentRef} title="Check your email">
        <p class="m-0">We sent a sign-in link to {email.trim()}. It works once, for 15 minutes, and brings you back here.</p>
        {!fixed && <TextButton onClick={() => setSent(false)}>Use another email</TextButton>}
      </Notice>
    );

  if (sane.again) return <Loading>Signing you in with Sane…</Loading>;

  return (
    <form ref={formRef} onSubmit={askForLink} noValidate class="flex flex-col gap-4">
      {failure && <Notice tone="danger" live title={SIGN_IN_FAILED[failure]} />}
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
          <Button variant="secondary" grow disabled={busy || sane.busy} onClick={() => void sane.leave()}>
            Continue with Sane
          </Button>
        )}
      </div>
      <span role="alert" class="text-meta text-danger empty:hidden">
        {error || sane.error}
      </span>
    </form>
  );
}

/** The way in with Sane beside another sign-in form (the member area's). Nothing until the server says it is set up. */
export function ContinueWithSane({ returnTo, failure }: { returnTo: string; failure?: SignInFailure }) {
  const [offered, setOffered] = useState(false);
  const sane = useSane(offered, returnTo, failure);
  useEffect(() => {
    void ticketGet<{ session: TicketSession }>('session').then((r) => setOffered(r.ok && r.session.withSane));
  }, []);
  if (!offered) return null;
  if (sane.again) return <Loading>Signing you in with Sane…</Loading>;
  return (
    <div class="flex flex-col items-start gap-3">
      <Button variant="secondary" disabled={sane.busy} onClick={() => void sane.leave()}>
        Continue with Sane
      </Button>
      <span role="alert" class="text-meta text-danger empty:hidden">
        {sane.error}
      </span>
    </div>
  );
}
