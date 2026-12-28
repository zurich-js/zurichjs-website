/**
 * Tickets on the event page, for events of the site's own organisation on Sane. The page is
 * prerendered, so the seats, the price and whether registration is open are asked for here, when the
 * section comes into view. What it offers follows the answer: a free ticket (Register), buying (Buy),
 * the waiting list, or a line that says why there is none.
 *
 * `ph-no-capture` on the section keeps names, emails and ticket links out of analytics.
 */
import { dateTime, price, TICKETS_ANCHOR, type Event, type EventState } from '@zurichjs/events';
import { useEffect, useRef, useState } from 'preact/hooks';
import { ChoiceCard } from '@zurichjs/design/islands/ChoiceCard';
import { Heading } from '@zurichjs/design/islands/Heading';
import { Loading, LoadFailed } from '@zurichjs/design/islands/Loading';
import { Notice } from '@zurichjs/design/islands/Notice';
import { cardClass } from '@zurichjs/design/recipes';
import { Button } from '@zurichjs/design/islands/Button';
import { ticketGet, type LiveEvent, type TicketSession, type TicketType } from '~/lib/tickets';
import { useEventState } from '../useEventState.ts';
import Buy from './Buy.tsx';
import Register, { type Contact } from './Register.tsx';
import { SignIn, signInFailure } from './SignIn.tsx';
import WaitingList from './WaitingList.tsx';

type Load = { kind: 'loading' } | { kind: 'failed'; error: string } | { kind: 'ready'; event: LiveEvent; session: TicketSession };

/** What happened when a form went away while someone filled it in. */
const TURNED = {
  full: { title: 'The last seat was just taken.', text: 'You have no ticket yet. You can join the waiting list below: we kept your name and email.' },
  seats: { title: 'There are seats again.', text: 'You can get your ticket below: we kept your name and email.' },
  priced: { title: 'The last ticket was just taken.', text: 'Nothing was charged. A ticket can come back when someone does not finish paying, so try again later.' },
};

const NOBODY: TicketSession = { email: null, signIn: false, withSane: false, tellsSane: false };

const seats = (t: TicketType) => {
  if (t.needsApproval) return 'The organisers confirm people for this ticket.';
  if (t.availability === 'sold_out' || (t.availability === 'on_sale' && t.remaining <= 0)) return 'Every seat is taken.';
  if (t.availability === 'held_out') return 'Every seat left is in someone’s checkout.';
  if (t.availability === 'not_started') return t.salesStartsAt ? `Available from ${dateTime(t.salesStartsAt)}.` : 'Not available yet.';
  if (t.availability === 'ended') return 'Not available any more.';
  if (t.availability === 'paused') return 'Not on sale right now.';
  return `${t.remaining} ${t.remaining === 1 ? 'seat' : 'seats'} left.`;
};
export const costOf = (t: TicketType) => (t.price ? price((t.offer ?? t.price).amountMinor, t.price.currency) : 'Free');

export default function Tickets({ ev, initial, contactEmail }: { ev: Event; initial: EventState; contactEmail: string }) {
  const slug = ev.sane!.onSite!.event;
  const state = useEventState(ev, initial);
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [picked, setPicked] = useState('');
  const [failure, setFailure] = useState<string>();
  const [who, setWho] = useState<{ name: string; email: string | null }>({ name: '', email: null });
  /** The seats of this ticket type went, or came back, while someone filled in its form: another form took its place. */
  const [turned, setTurned] = useState<{ type: string; to: keyof typeof TURNED }>();
  const turnedRef = useRef<HTMLDivElement>(null);
  useEffect(() => turnedRef.current?.focus(), [turned]);

  const read = async () => {
    setLoad({ kind: 'loading' });
    const [event, session] = await Promise.all([ticketGet<{ event: LiveEvent }>(`events/${slug}`), ticketGet<{ session: TicketSession }>('session')]);
    setLoad(event.ok ? { kind: 'ready', event: event.event, session: session.ok ? session.session : NOBODY } : { kind: 'failed', error: event.error });
  };
  useEffect(() => {
    const q = new URLSearchParams(location.search);
    // Back from signing in (SignIn): the page's script brought the reader here, and the address is cleaned up.
    setFailure(signInFailure(q.get('link')));
    if (q.has('signed-in')) history.replaceState(history.state, '', `${location.pathname}#${TICKETS_ANCHOR}`);
    void read();
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- once, when the section comes into view
  }, []);

  // Doors are open, or the evening is over: the page is about something else now.
  if (!(state === 'open' || state === 'full' || state === 'notopen')) return null;

  /** Seats went (or came back) after the page was read: show it at once, whatever a cache still says. */
  const correct = (id: string, change: (t: TicketType) => Partial<TicketType>) =>
    setLoad((l) => (l.kind === 'ready' ? { ...l, event: { ...l.event, ticketTypes: l.event.ticketTypes.map((t) => (t.id === id ? { ...t, ...change(t) } : t)) } } : l));

  const body = () => {
    if (load.kind === 'loading') return <Loading>Loading the tickets…</Loading>;
    if (load.kind === 'failed')
      return (
        <LoadFailed title={load.error} onRetry={() => void read()}>
          You can also get your ticket on{' '}
          <a href={ev.sane!.url} class="font-bold text-black underline">
            the event’s page on Sane
          </a>
          .
        </LoadFailed>
      );
    const { event, session } = load;
    const plain = (text: string) => <p class="m-0 text-body text-ink-2 text-pretty">{text}</p>;
    if (event.state === 'cancelled') return plain('No tickets are given out for this date.');
    if (event.state === 'ended' || event.state === 'closed') return plain('Registration is closed.');
    if (event.state === 'not_open_yet')
      return plain(event.opensAt ? `Tickets open on ${dateTime(event.opensAt)}. Come back then to get yours here.` : 'Tickets are not open yet. Come back soon.');

    const types = event.ticketTypes;
    const type = types.find((t) => t.id === picked) ?? types.find((t) => t.availability === 'on_sale') ?? types[0];
    if (!type) return plain('There are no tickets for this event right now.');

    const form = () => {
      if (type.needsApproval)
        return (
          <div class="flex flex-col items-start gap-3">
            {plain('The organisers confirm people for this ticket one by one. You apply for it on Sane, where our tickets run.')}
            <Button href={event.url} variant="cta" external>
              Apply on Sane
            </Button>
          </div>
        );
      // Sane only gives this ticket to someone it knows is signed in, which this deploy may not be able to tell it.
      if (event.needsAccount && !(session.tellsSane && (session.email || session.signIn)))
        return (
          <div class="flex flex-col items-start gap-3">
            {plain('Tickets for this event go to people who are signed in. You sign in and get yours on Sane, where our tickets run.')}
            <Button href={event.url} variant="cta" external>
              Get your ticket on Sane
            </Button>
          </div>
        );
      if (event.needsAccount && !session.email)
        return (
          <div class={cardClass('outline', 'lg')}>
            <Heading as="h3" size="card">
              Sign in to get your ticket
            </Heading>
            {failure && <Notice tone="danger" live title={failure} />}
            {plain('Tickets for this event go to people who are signed in. We email you a link, so there is no password to remember.')}
            <SignIn returnTo={`${location.pathname}?signed-in=1`} withSane={session.withSane} contactEmail={contactEmail} />
          </div>
        );
      const contact: Contact = { name: who.name, email: (event.needsAccount && session.email) || (who.email ?? session.email ?? '') };
      const shared = { event, type, session, contactEmail, who: contact, onWho: (change: Partial<Contact>) => setWho((w) => ({ ...w, ...change })) };
      const turn = (to: keyof typeof TURNED, change: Partial<TicketType>) => () => {
        correct(type.id, () => change);
        setTurned({ type: type.id, to });
      };
      if (type.availability === 'sold_out') {
        if (type.price) return plain('This ticket is sold out.');
        return <WaitingList key={type.id} {...shared} onSeats={turn('seats', { availability: 'on_sale', remaining: Math.max(1, type.remaining) })} />;
      }
      if (type.availability !== 'on_sale') return plain(seats(type));
      const seatsMove = {
        onSoldOut: turn(type.price ? 'priced' : 'full', { availability: 'sold_out', remaining: 0 }),
        onTaken: (n: number) => {
          setTurned(undefined);
          correct(type.id, (t) => ({ remaining: Math.max(0, t.remaining - n) }));
        },
      };
      return type.price ? <Buy key={type.id} {...shared} {...seatsMove} /> : <Register key={type.id} {...shared} {...seatsMove} />;
    };

    return (
      <>
        {types.length > 1 ? (
          <fieldset class="m-0 grid min-w-0 grid-cols-auto-sm gap-4 border-0 p-0">
            <legend class="mb-3 p-0 text-body font-bold">Pick a ticket</legend>
            {types.map((t) => (
              <ChoiceCard key={t.id} name="ticket" value={t.id} title={t.name} label={`${t.name}, ${costOf(t)}`} checked={t.id === type.id} onChange={() => setPicked(t.id)}>
                <span class="text-body font-bold">{costOf(t)}</span>
                {t.description && <span class="text-compact text-ink-2 whitespace-pre-line">{t.description}</span>}
                <span class="text-compact text-ink-2">{seats(t)}</span>
              </ChoiceCard>
            ))}
          </fieldset>
        ) : (
          plain([`${costOf(type)}.`, seats(type)].join(' '))
        )}
        {turned?.type === type.id && (
          <Notice live focusRef={turnedRef} title={TURNED[turned.to].title}>
            <p class="m-0">{TURNED[turned.to].text}</p>
          </Notice>
        )}
        {form()}
        <p class="m-0 text-meta text-ink-2">
          Our tickets run on Sane, which gets what you enter here.{' '}
          <a href={event.privacyUrl} class="font-bold text-black underline" target="_blank" rel="noopener">
            Sane’s privacy notice (opens in a new tab)
          </a>
        </p>
      </>
    );
  };

  return (
    <section id={TICKETS_ANCHOR} aria-labelledby="h-tickets" class="ph-no-capture flex scroll-mt-6 flex-col gap-5">
      <Heading id="h-tickets" size="subsection">
        Tickets
      </Heading>
      {body()}
      <p class="m-0 text-compact text-ink-2">
        Got a ticket already? Find it in{' '}
        <a href="/tickets" class="font-bold text-black underline">
          Your tickets
        </a>
        .
      </p>
    </section>
  );
}
