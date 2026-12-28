/**
 * Signing in for tickets: the site's own emailed link (Better Auth, the same accounts as the member
 * area), and "Continue with Sane" when it is set up. The person lands on `returnTo` afterwards: a path,
 * maybe with a query, never with a #fragment (Better Auth refuses one).
 */
import { useState } from 'preact/hooks';
import { Button } from '@zurichjs/design/islands/Button';
import { TextField, isEmail } from '@zurichjs/design/islands/Field';
import { Notice } from '@zurichjs/design/islands/Notice';
import { SubmitButton, TextButton, useFocusWhen, useSubmitOnce } from '../forms/shared.tsx';

const post = (path: string, body: object) =>
  fetch(`/api/auth/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);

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
  const bad = tried && !isEmail(email);
  const failed = `${returnTo}${returnTo.includes('?') ? '&' : '?'}link=invalid`;

  const askForLink = (e: Event) => {
    e.preventDefault();
    if (!isEmail(email)) return setTried(true);
    void run(async () => {
      setError('');
      const res = await post('sign-in/magic-link', { email: email.trim().toLowerCase(), callbackURL: returnTo, errorCallbackURL: failed });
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
      setError('');
      const res = await post('sign-in/social', { provider: 'sane', callbackURL: returnTo, errorCallbackURL: failed });
      const { url } = ((await res?.json().catch(() => null)) ?? {}) as { url?: string };
      if (res?.ok && url) return location.assign(url);
      setError('We couldn’t reach Sane. Try again, or ask for a link by email.');
    });

  if (sent)
    return (
      <Notice tone="success" live focusRef={sentRef} title="Check your email">
        <p class="m-0">We sent a sign-in link to {email.trim()}. It works once, for 15 minutes, and brings you back here.</p>
        {!fixed && <TextButton onClick={() => setSent(false)}>Use another email</TextButton>}
      </Notice>
    );

  return (
    <form onSubmit={askForLink} noValidate class="flex flex-col gap-4">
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
