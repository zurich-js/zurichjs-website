/** Taking the seat held for someone on the waiting list, or leaving the list. */
import { useState } from 'preact/hooks';
import { Button } from '@zurichjs/design/islands/Button';
import { ticketApi, type Registered } from '~/lib/tickets';
import { Appear, useSubmitOnce } from '../forms/shared.tsx';
import { Confirm } from './Confirm.tsx';

export default function PlaceActions({ token, offered }: { token: string; offered: boolean }) {
  const [error, setError] = useState('');
  const [leaving, setLeaving] = useState(false);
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
  const ask = (open: boolean) => {
    setError('');
    setLeaving(open);
  };
  return (
    <div class="flex flex-col gap-3">
      <div class="flex flex-wrap gap-3">
        {offered && (
          <Button variant="cta" disabled={busy} onClick={() => void act('take')}>
            Take the seat
          </Button>
        )}
        <Button variant="secondary" disabled={busy} onClick={() => ask(true)}>
          Leave the waiting list
        </Button>
      </div>
      <span role="alert" class="text-meta text-danger empty:hidden">
        <Appear text={!leaving && error} />
      </span>
      <Confirm
        open={leaving}
        title="Leave the waiting list?"
        keep="Keep my place"
        act="Yes, leave the list"
        acting="Leaving…"
        busy={busy}
        error={error}
        onAct={() => void act('leave')}
        onClose={() => ask(false)}
      >
        {offered ? 'The seat held for you goes to the next person.' : 'You lose your place in line.'} If you change your mind, you start again at the end.
      </Confirm>
    </div>
  );
}
