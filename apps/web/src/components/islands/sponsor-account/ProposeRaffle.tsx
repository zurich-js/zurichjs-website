/** The form a sponsor proposes a raffle with. Nothing is charged: the board answers with an offer. */
import { useEffect, useRef, useState } from 'preact/hooks';
import { Button } from '@zurichjs/design/islands/Button';
import { ChipGroup, SelectField, TextField } from '@zurichjs/design/islands/Field';
import { Heading } from '@zurichjs/design/islands/Heading';
import { Notice } from '@zurichjs/design/islands/Notice';
import { cardClass } from '@zurichjs/design/recipes';
import { longDate } from '../../../server/dates.ts';
import { useFocusWhen } from '../forms/shared.tsx';
import { call } from './raffles.ts';
import { hint } from './shared.tsx';

interface Meetup {
  id: string;
  title: string;
  date: string;
}

/** The fields that show their own error; the meetup too, when it is chosen here. */
const FIELDS = ['prize', 'quantity', 'budgetChf'];

export function ProposeRaffle({
  meetup,
  onSignedOut,
  onCancel,
  onDone,
}: {
  /** Proposed for this meetup; without one, the sponsor chooses an upcoming meetup. */
  meetup?: Meetup;
  onSignedOut: () => void;
  onCancel: () => void;
  onDone: () => void;
}) {
  const heading = useFocusWhen<HTMLHeadingElement>(true);
  const [meetups, setMeetups] = useState<Meetup[] | null>(null);
  const [meetupError, setMeetupError] = useState('');
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [f, setF] = useState({ eventId: meetup?.id ?? '', prize: '', quantity: '1', budgetChf: '', fulfilment: 'zurichjs' as 'zurichjs' | 'in_kind' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ field?: string; message: string } | null>(null);
  const signedOut = useRef(onSignedOut);
  signedOut.current = onSignedOut;
  const err = (k: string) => (error?.field === k ? error.message : undefined);

  const fixed = !!meetup;
  useEffect(() => {
    if (fixed) return;
    let active = true;
    void call<{ meetups: Meetup[] }>('/api/sponsorship/meetups', undefined, () => signedOut.current()).then((r) => {
      if (!active || !r) return;
      if (!r.ok) return setMeetupError(r.error);
      setMeetups(r.data.meetups);
    });
    return () => {
      active = false;
    };
  }, [fixed, loadAttempt]);

  const submit = async (e: Event) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    const r = await call('/api/sponsorship/raffles', { ...f, quantity: Number(f.quantity), budgetChf: f.fulfilment === 'zurichjs' ? Number(f.budgetChf) : undefined }, onSignedOut);
    setBusy(false);
    if (!r) return;
    if (!r.ok) return setError({ field: r.field, message: r.error });
    onDone();
  };

  return (
    <form class={cardClass('filled', 'md')} noValidate onSubmit={submit}>
      <Heading as={meetup ? 'h4' : 'h3'} size="card" focus={heading}>
        {meetup ? `Propose a raffle for ${meetup.title}` : 'Propose a raffle'}
      </Heading>
      {!meetup && (
        <SelectField
          label="Meetup"
          value={f.eventId}
          error={meetupError || err('eventId')}
          invalid={!!(meetupError || err('eventId'))}
          onChange={(e) => setF({ ...f, eventId: (e.target as HTMLSelectElement).value })}
        >
          <option value="">
            {!meetups && !meetupError
              ? 'Loading the meetups…'
              : meetups?.length || meetupError || err('eventId')
                ? 'Choose an upcoming meetup'
                : 'No upcoming meetup is published yet'}
          </option>
          {(meetups ?? []).map((m) => (
            <option key={m.id} value={m.id}>
              {m.title}, {longDate(m.date)}
            </option>
          ))}
        </SelectField>
      )}
      {meetupError && (
        <div>
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              setMeetupError('');
              setLoadAttempt((n) => n + 1);
            }}
          >
            Try again
          </Button>
        </div>
      )}
      <TextField
        label="Prize"
        hint="What the winner gets, for example a mechanical keyboard"
        value={f.prize}
        error={err('prize')}
        invalid={!!err('prize')}
        onInput={(e) => setF({ ...f, prize: (e.target as HTMLInputElement).value })}
      />
      <TextField
        label="How many"
        inputMode="numeric"
        value={f.quantity}
        error={err('quantity')}
        invalid={!!err('quantity')}
        onInput={(e) => setF({ ...f, quantity: (e.target as HTMLInputElement).value })}
      />
      <ChipGroup
        label="Who provides the prize"
        value={f.fulfilment}
        onChange={(v) => setF({ ...f, fulfilment: v })}
        options={[
          { value: 'zurichjs', label: 'ZurichJS buys it with your payment' },
          { value: 'in_kind', label: 'You send it to us' },
        ]}
      />
      {f.fulfilment === 'zurichjs' && (
        <TextField
          label="Budget (CHF)"
          inputMode="numeric"
          value={f.budgetChf}
          error={err('budgetChf')}
          invalid={!!err('budgetChf')}
          onInput={(e) => setF({ ...f, budgetChf: (e.target as HTMLInputElement).value })}
        />
      )}
      <p class={hint}>Nothing is charged now. We confirm the meetup and send you an offer with the amount and the raffle terms.</p>
      {error && !(meetup ? FIELDS : ['eventId', ...FIELDS]).includes(error.field ?? '') && <Notice tone="danger" live title={error.message} />}
      <div class="flex flex-col gap-3 md:flex-row md:items-center">
        <Button type="submit" variant="primary" disabled={busy || (!meetup && !meetups?.length)}>
          {busy ? 'Sending…' : 'Send the proposal'}
        </Button>
        <Button variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
