/** A free ticket: name, email, the event's questions, and friends when the event allows them. */
import { useRef, useState } from 'preact/hooks';
import { track } from '@zurichjs/design/analytics';
import { TextField, isEmail } from '@zurichjs/design/islands/Field';
import { Notice } from '@zurichjs/design/islands/Notice';
import { Button } from '@zurichjs/design/islands/Button';
import { Heading } from '@zurichjs/design/islands/Heading';
import { cardClass } from '@zurichjs/design/recipes';
import { ticketApi, type LiveEvent, type Registered, type TicketSession, type TicketType } from '~/lib/tickets';
import { Appear, Honeypot, honeypotValue, optional, SubmitButton, TextButton, useFocusFirstError, useFocusNext, useFocusWhen, useSubmitOnce } from '../forms/shared.tsx';
import { useAttemptKey } from './attempt.ts';
import { Questions, toAnswers, unanswered, type Draft } from './questions.tsx';
import { SignIn } from './SignIn.tsx';

export interface TicketFormProps {
  event: LiveEvent;
  type: TicketType;
  session: TicketSession;
  contactEmail: string;
  /** Kept by the section around the forms, so nothing has to be typed again when one form replaces another. */
  who: Contact;
  onWho: (change: Partial<Contact>) => void;
}

export interface Contact {
  name: string;
  email: string;
}

interface Friend {
  /** Only for the list on screen. */
  key: number;
  name: string;
  email: string;
  draft: Draft;
}

/** The button that adds a friend: it has the focus after one was taken out. */
const BRING = 'bring-a-friend';

/** Name and email. With an event for people who are signed in, the email is the one they signed in with. */
export function Who({ who: { name, email }, onWho, locked, tried }: Pick<TicketFormProps, 'who' | 'onWho'> & { locked: boolean; tried: boolean }) {
  const badName = tried && !name.trim();
  const badEmail = tried && !isEmail(email);
  return (
    <div class="grid grid-cols-auto-sm gap-3.5">
      <TextField
        label="Name"
        name="name"
        autoComplete="name"
        required
        maxLength={120}
        value={name}
        onInput={(e) => onWho({ name: e.currentTarget.value })}
        invalid={badName}
        error={badName ? 'Add your name.' : ''}
      />
      <TextField
        label="Email"
        name="email"
        type="email"
        inputMode="email"
        autoComplete="email"
        required
        maxLength={254}
        disabled={locked}
        hint={locked ? 'The email you signed in with.' : undefined}
        value={email}
        onInput={(e) => onWho({ email: e.currentTarget.value })}
        invalid={badEmail}
        error={badEmail ? 'Enter an email like name@example.com.' : ''}
      />
    </div>
  );
}

export default function Register({
  event,
  type,
  session,
  contactEmail,
  who,
  onWho,
  onSoldOut,
  onTaken,
}: TicketFormProps & { onSoldOut: () => void; /** So many seats fewer are left. */ onTaken: (seats: number) => void }) {
  const locked = event.needsAccount && !!session.email;
  const { name, email } = who;
  const [draft, setDraft] = useState<Draft>({});
  const [friends, setFriends] = useState<Friend[]>([]);
  const [tried, setTried] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState<Registered | null>(null);
  const { busy, run } = useSubmitOnce();
  const { keyFor } = useAttemptKey();
  const formRef = useRef<HTMLFormElement>(null);
  const nextFriend = useRef(1);
  const focusError = useFocusFirstError(formRef);
  const focusNext = useFocusNext(formRef);
  const doneRef = useFocusWhen<HTMLDivElement>(!!done);
  const mayBring = Math.min(event.friendsAllowed, type.remaining - 1);

  const valid =
    !!name.trim() &&
    isEmail(email) &&
    !unanswered(event.questions, draft).length &&
    friends.every((f) => f.name.trim() && (!f.email.trim() || isEmail(f.email)) && !unanswered(event.questions, f.draft).length);
  const change = (key: number, over: Partial<Friend>) => setFriends((all) => all.map((f) => (f.key === key ? { ...f, ...over } : f)));

  const submit = (e: Event) => {
    e.preventDefault();
    setError('');
    if (!valid) {
      setTried(true);
      return focusError();
    }
    void run(async () => {
      const request = {
        event: event.slug,
        ticketTypeId: type.id,
        name: name.trim(),
        email: email.trim(),
        answers: toAnswers(event.questions, draft),
        friends: friends.map((f) => ({ name: f.name.trim(), email: f.email.trim() || undefined, answers: toAnswers(event.questions, f.draft) })),
      };
      const r = await ticketApi<{ registration: Registered }>(
        'register',
        { ...request, website_url: honeypotValue(formRef.current) },
        { headers: { 'idempotency-key': keyFor(request) } },
      );
      if (r.ok) {
        track('form_submit', { form: 'ticket' });
        onTaken(1 + friends.length);
        return setDone(r.registration);
      }
      // With friends along, a few seats can still be left: then the group is too big, and the form stays.
      if ((r.code === 'sold_out' || r.code === 'ticket_type_sold_out') && !friends.length) return onSoldOut();
      setError(friends.length && r.code === 'sold_out' ? 'There are not enough seats left for all of you. Take a friend out and try again.' : r.error);
      focusNext('[type="submit"]');
    });
  };

  if (done) return <Done registration={done} email={email.trim()} session={session} contactEmail={contactEmail} focusRef={doneRef} />;

  return (
    <form ref={formRef} onSubmit={submit} noValidate class="relative flex flex-col gap-4">
      <Honeypot />
      <Who who={who} onWho={onWho} locked={locked} tried={tried} />
      <Questions questions={event.questions} draft={draft} onChange={setDraft} tried={tried} prefix="me" />
      {friends.map((f, i) => {
        const badName = tried && !f.name.trim();
        const badEmail = tried && !!f.email.trim() && !isEmail(f.email);
        return (
          <fieldset key={f.key} class={cardClass('outline', 'md', 'm-0 gap-4')}>
            <legend class="sr-only">Friend {i + 1}</legend>
            <div class="flex items-baseline justify-between gap-4">
              <Heading as="h3" size="card">
                Friend {i + 1}
              </Heading>
              <TextButton
                onClick={() => {
                  setFriends((all) => all.filter((x) => x.key !== f.key));
                  focusNext(`#${BRING}`);
                }}
              >
                Take out<span class="sr-only"> friend {i + 1}</span>
              </TextButton>
            </div>
            <div class="grid grid-cols-auto-sm gap-3.5">
              <TextField
                label="Their name"
                name={`friend-${f.key}-name`}
                required
                maxLength={120}
                value={f.name}
                onInput={(e) => change(f.key, { name: e.currentTarget.value })}
                invalid={badName}
                error={badName ? 'Add your friend’s name.' : ''}
              />
              <TextField
                label={optional('Their email')}
                name={`friend-${f.key}-email`}
                type="email"
                inputMode="email"
                maxLength={254}
                value={f.email}
                onInput={(e) => change(f.key, { email: e.currentTarget.value })}
                invalid={badEmail}
                error={badEmail ? 'Enter an email like name@example.com, or leave it empty.' : ''}
              />
            </div>
            <Questions questions={event.questions} draft={f.draft} onChange={(d) => change(f.key, { draft: d })} tried={tried} prefix={`friend-${f.key}`} />
          </fieldset>
        );
      })}
      {friends.length > 0 && <p class="m-0 text-compact text-ink-2">Without an email of their own, a friend’s ticket goes to yours.</p>}
      {friends.length < mayBring && (
        <Button id={BRING} variant="secondary" class="self-start" onClick={() => setFriends((all) => [...all, { key: nextFriend.current++, name: '', email: '', draft: {} }])}>
          {friends.length ? 'Bring another friend' : 'Bring a friend'}
        </Button>
      )}
      <div class="flex flex-wrap items-center gap-3">
        <SubmitButton variant="cta" grow busy={busy}>
          {busy ? 'Getting your ticket…' : friends.length ? `Get ${friends.length + 1} free tickets` : 'Get a free ticket'}
        </SubmitButton>
        <span role="alert" class="text-meta text-danger">
          <Appear text={tried && !valid ? 'Fix the highlighted fields.' : error} />
        </span>
      </div>
    </form>
  );
}

function Done({
  registration,
  email,
  session,
  contactEmail,
  focusRef,
}: {
  registration: Registered;
  email: string;
  session: TicketSession;
  contactEmail: string;
  focusRef: preact.RefObject<HTMLDivElement>;
}) {
  return (
    <div class="flex flex-col gap-5">
      <Notice tone="success" live as="h3" focusRef={focusRef} title={registration.token ? 'You have a ticket.' : 'Check your email.'}>
        <p class="m-0 text-body">{registration.token ? `We also emailed it to ${email}.` : `Your ticket is on its way to ${email}.`}</p>
        {registration.friends.map((f) => (
          <p key={f.name + f.sentTo} class="m-0 text-body">
            {f.name}’s ticket went to {f.sentTo}.
          </p>
        ))}
        {registration.token && (
          <Button href={`/tickets/${encodeURIComponent(registration.token)}`} class="mt-1.5 self-start">
            See your ticket
          </Button>
        )}
      </Notice>
      {session.email ? (
        <a href="/tickets" class="self-start text-body font-bold text-black underline">
          See all your tickets
        </a>
      ) : (
        session.signIn && (
          <div class={cardClass('outline', 'md')}>
            <Heading as="h3" size="card">
              Keep all your tickets in one place
            </Heading>
            <p class="m-0 text-body text-ink-2 text-pretty">Sign in with {email} to see every ticket this email has. We send you a link, so there is no password to remember.</p>
            <SignIn returnTo="/tickets" email={email} withSane={session.withSane} contactEmail={contactEmail} />
          </div>
        )
      )}
    </div>
  );
}
