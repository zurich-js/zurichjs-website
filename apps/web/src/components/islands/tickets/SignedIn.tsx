import { setSignedIn } from '@zurichjs/design/session';
import { useEffect } from 'preact/hooks';
import { Button } from '@zurichjs/design/islands/Button';

/** Who is signed in on /tickets, and signing out. It is the member area's session, so the header follows. */
export default function SignedIn({ email }: { email: string }) {
  useEffect(() => setSignedIn(true), []);
  const signOut = async () => {
    await fetch('/api/auth/sign-out', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => null);
    setSignedIn(false);
    location.reload();
  };
  return (
    <div class="flex flex-wrap items-center justify-between gap-4">
      <p class="m-0 text-body text-ink-2">
        Signed in as <strong class="text-black">{email}</strong>
      </p>
      <Button variant="secondary" onClick={() => void signOut()}>
        Sign out
      </Button>
    </div>
  );
}
