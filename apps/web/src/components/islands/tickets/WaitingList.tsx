/** The waiting list of a free ticket whose seats are all taken. Taking a seat and leaving happen on /waiting-list/<token>. */
import { useRef, useState } from 'preact/hooks';
import { track } from '@zurichjs/design/analytics';
import { isEmail } from '@zurichjs/design/islands/Field';
import { Notice } from '@zurichjs/design/islands/Notice';
import { ticketApi } from '~/lib/tickets';
import { Appear, Honeypot, honeypotValue, SubmitButton, useFocusFirstError, useFocusWhen, useSubmitOnce } from '../forms/shared.tsx';
import { Who, type TicketFormProps } from './Register.tsx';

const HOW = {
  automatic: () => 'When a seat opens, the next person in line gets a ticket by email.',
  timed: (hours: number) => `When a seat opens, we email the next person in line and hold it for ${hours} ${hours === 1 ? 'hour' : 'hours'}.`,
  by_hand: () => 'When a seat opens, the organisers choose who gets it and email them.',
};

export default function WaitingList({ event, type, session, onSeats }: TicketFormProps & { onSeats: () => void }) {
  const locked = event.needsAccount && !!session.email;
  const [name, setName] = useState('');
  const [email, setEmail] = useState(session.email ?? '');
  const [tried, setTried] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const { busy, run } = useSubmitOnce();
  const formRef = useRef<HTMLFormElement>(null);
  const focusError = useFocusFirstError(formRef);
  const doneRef = useFocusWhen<HTMLDivElement>(done);
  const valid = !!name.trim() && isEmail(email);

  const submit = (e: Event) => {
    e.preventDefault();
    setError('');
    if (!valid) {
      setTried(true);
      return focusError();
    }
    void run(async () => {
      const r = await ticketApi('waiting-list', { event: event.slug, ticketTypeId: type.id, name: name.trim(), email: email.trim(), website_url: honeypotValue(formRef.current) });
      if (r.ok) {
        track('form_submit', { form: 'waiting-list' });
        return setDone(true);
      }
      if (r.code === 'seats_available') return onSeats();
      setError(r.error);
    });
  };

  if (done)
    return (
      <Notice tone="success" live as="h3" focusRef={doneRef} title="Check your email.">
        <p class="m-0 text-body">
          We sent {email.trim()} a link to your place in line. You can see where you stand there, and leave the list. If you have a ticket already, we sent that instead.
        </p>
      </Notice>
    );

  return (
    <form ref={formRef} onSubmit={submit} noValidate class="relative flex flex-col gap-4">
      <Honeypot />
      <p class="m-0 text-body text-ink-2 text-pretty">{HOW[event.waitingList](event.waitingListHoldHours)}</p>
      <Who name={name} email={email} locked={locked} tried={tried} onName={setName} onEmail={setEmail} />
      <div class="flex flex-wrap items-center gap-3">
        <SubmitButton variant="cta" grow busy={busy}>
          {busy ? 'Adding you…' : 'Join the waiting list'}
        </SubmitButton>
        <span role="alert" class="text-meta text-danger">
          <Appear text={tried && !valid ? 'Fix the highlighted fields.' : error} />
        </span>
      </div>
    </form>
  );
}
