/**
 * Contacts the board released to this person, read on demand. Each read is narrowed to the
 * entrants whose permission still counts, so someone who withdrew is gone from the list.
 */
import { useState } from 'preact/hooks';
import { Button } from '@zurichjs/design/islands/Button';
import { Notice } from '@zurichjs/design/islands/Notice';
import { longDate } from '../../../server/dates.ts';
import { call, type SponsorRaffle } from './raffles.ts';
import { hint } from './shared.tsx';

interface Shared {
  purpose: string;
  rows: { reference: string; name: string; email: string }[];
  expiresAt: string;
}

export function SharedContacts({ raffleId, share, onSignedOut }: { raffleId: string; share: SponsorRaffle['shares'][number]; onSignedOut: () => void }) {
  const [data, setData] = useState<Shared | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = async () => {
    setBusy(true);
    setError('');
    const r = await call<Shared>(`/api/sponsorship/raffles/${encodeURIComponent(raffleId)}/share?s=${encodeURIComponent(share.id)}`, undefined, onSignedOut);
    setBusy(false);
    if (!r) return;
    if (!r.ok) return setError(r.error);
    setData(r.data);
  };
  const until = longDate(share.expiresAt.slice(0, 10));
  return (
    <div class="flex flex-col gap-3">
      {!data ? (
        <div class="flex flex-col gap-2 md:items-start">
          <p class={hint}>We shared contacts with you. Available until {until}.</p>
          <Button variant="secondary" disabled={busy} onClick={() => void load()}>
            {busy ? 'Loading…' : 'See the contacts'}
          </Button>
        </div>
      ) : (
        <>
          <p class={hint}>
            Use these only to {data.purpose}. Each person agreed and can withdraw at any time: they then drop off this list, and you delete or stop using their data, as the
            recipient policy says. We cannot recall copies you made. Available until {until}.
          </p>
          {data.rows.length ? (
            <ul class="m-0 flex list-none flex-col gap-1 p-0 text-compact">
              {data.rows.map((x) => (
                <li key={x.reference} class="break-words">
                  {[x.name, x.email].filter(Boolean).join(', ')} (reference {x.reference})
                </li>
              ))}
            </ul>
          ) : (
            <p class={hint}>Nobody on this list has a permission that counts now.</p>
          )}
        </>
      )}
      {error && <Notice tone="danger" live title={error} />}
    </div>
  );
}
