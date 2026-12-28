/** Taking the seat held for someone on the waiting list, or leaving the list. */
import { useState } from 'preact/hooks';
import { Button } from '@zurichjs/design/islands/Button';
import { ticketApi, type Registered } from '~/lib/tickets';
import { Appear, useSubmitOnce } from '../forms/shared.tsx';

export default function PlaceActions({ token, offered }: { token: string; offered: boolean }) {
  const [error, setError] = useState('');
  const { busy, run } = useSubmitOnce();
  const act = (action: 'take' | 'leave') =>
    run(async () => {
      setError('');
      const r = await ticketApi<{ registration?: Registered }>(`waiting-list-${action}`, { token });
      if (!r.ok) return setError(r.error);
      const ticket = r.registration?.token;
      if (ticket) location.assign(`/tickets/${encodeURIComponent(ticket)}`);
      else location.reload();
    });
  return (
    <div class="flex flex-col gap-3">
      <div class="flex flex-wrap gap-3">
        {offered && (
          <Button variant="cta" disabled={busy} onClick={() => void act('take')}>
            Take the seat
          </Button>
        )}
        <Button variant="secondary" disabled={busy} onClick={() => void act('leave')}>
          Leave the waiting list
        </Button>
      </div>
      <span role="alert" class="text-meta text-danger empty:hidden">
        <Appear text={error} />
      </span>
    </div>
  );
}
