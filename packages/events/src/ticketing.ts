import { eventHref } from './state.ts';
import type { Event, EventState, SaneOnSite, SaneRegistrationState } from './types.ts';

/**
 * Seam for where people get a place at an event: tickets on this site with Sane behind
 * them, the event page on Sane, or Meetup RSVP links (docs/domains/events/overview.md).
 * Pages never branch on the provider; they render the action.
 */
export interface TicketingAction {
  kind: 'rsvp' | 'waitlist' | 'buy' | 'follow' | 'none';
  label: string;
  href?: string;
  /** One sentence under the button: what happens when it is pressed. */
  note: string;
  /** True when the action leaves zurichjs.com. */
  external?: boolean;
}

export interface TicketingProvider {
  id: string;
  /** Pure: called at build time and again on the client by the state island. */
  actionFor(ev: Event, state: EventState): TicketingAction | undefined;
}

/** Free meetups: RSVP, waitlist and announcements all live on Meetup. */
export const meetupTicketing = (groupUrl: string): TicketingProvider => ({
  id: 'meetup',
  actionFor(ev, state) {
    switch (state) {
      case 'open':
        return {
          kind: 'rsvp',
          label: 'RSVP on Meetup',
          href: ev.meetupUrl ?? groupUrl,
          external: true,
          note: '',
        };
      case 'full':
        return {
          kind: 'waitlist',
          label: 'Join the waitlist on Meetup',
          href: ev.meetupUrl ?? groupUrl,
          external: true,
          note: 'This meetup is full. Meetup runs the waitlist, and places often open up on the day.',
        };
      case 'notopen':
        return {
          kind: 'follow',
          label: 'Follow the group on Meetup',
          href: groupUrl,
          external: true,
          note: 'RSVP opens on Meetup soon. Follow the group to get the announcement.',
        };
      case 'tbc':
        return { kind: 'follow', label: 'Follow the group on Meetup', href: groupUrl, external: true, note: 'Date and venue are still being arranged.' };
      case 'postponed':
        return { kind: 'follow', label: 'Follow the group on Meetup', href: groupUrl, external: true, note: '' };
      default:
        return undefined;
    }
  },
});

/**
 * Free tickets on Sane, side by side with Meetup (owner decision): Sane takes
 * the main button only while its registration is open; in every other Sane
 * state, Meetup's action applies (a meetup full on Sane points to the Meetup waitlist).
 */
export const saneTicketing: TicketingProvider = {
  id: 'sane',
  actionFor(ev, state) {
    if (state !== 'open' || ev.sane?.state !== 'open' || ev.sane.onSite) return undefined;
    return {
      kind: 'rsvp',
      label: 'Get a free ticket',
      href: ev.sane.url,
      external: true,
      note: 'Opens Sane in a new tab. Your ticket arrives by email, and an RSVP on Meetup still counts.',
    };
  },
};

/** What Sane says about a ticket type (`availability`). */
export interface SaneTicketType {
  priceAmountMinor?: string;
  needsApproval?: boolean;
  availability?: string;
}

/**
 * Whether anyone can get a ticket on this site now, and if not, why. Sane's `registration.state` speaks
 * for free tickets only: with nothing but priced ones it says `closed` while they are on sale, so
 * those are read from the ticket types.
 */
export function ticketState(registration: SaneRegistrationState, types: SaneTicketType[], sellsPaidTickets: boolean): SaneRegistrationState {
  if (registration === 'cancelled' || registration === 'ended' || registration === 'open') return registration;
  const priced = types.filter((t) => t.priceAmountMinor !== undefined && t.priceAmountMinor !== '0');
  if (!priced.length || !sellsPaidTickets) return registration;
  const all = (...a: string[]) => priced.every((t) => a.includes(t.availability ?? ''));
  if (priced.some((t) => t.availability === 'on_sale' || t.availability === 'held_out')) return 'open';
  // A free ticket people can wait for says more than a priced one that is not for sale.
  if (priced.length < types.length) return registration;
  if (all('sold_out')) return 'sold_out';
  if (all('not_started')) return 'not_open_yet';
  return registration;
}

/** What someone needs for a free ticket, in one sentence. */
function whatItTakes({ needsAccount, hasQuestions }: SaneOnSite): string {
  if (needsAccount) return hasQuestions ? 'You sign in first, and answer the organisers’ questions.' : 'You sign in first.';
  return hasQuestions ? 'You need a name, an email and answers to the organisers’ questions.' : 'You need a name and an email.';
}

/** The id of the ticket section on an event page. */
export const TICKETS_ANCHOR = 'tickets';

/**
 * Tickets on this site, for events of the site's own organisation on Sane. The button leads to the
 * ticket section of the event page, which asks Sane for the seats at that moment: what is said here
 * is only as fresh as the build. Sane is the truth about registration, so there is no Meetup
 * fallback: when registration is closed there is no button.
 */
export const onSiteTicketing: TicketingProvider = {
  id: 'on-site',
  actionFor(ev, state) {
    const sane = ev.sane;
    if (!sane?.onSite || !(state === 'open' || state === 'full' || state === 'notopen')) return undefined;
    const href = `${eventHref(ev)}#${TICKETS_ANCHOR}`;
    switch (sane.state) {
      case 'closed':
      case 'ended':
        return { kind: 'none', label: 'Registration closed', note: 'Registration is closed.' };
      case 'cancelled':
        return { kind: 'none', label: 'Registration closed', note: 'No tickets are given out for this date.' };
      case 'not_open_yet':
        return { kind: 'follow', label: 'See when tickets open', href, note: '' };
      case 'sold_out':
        // Sane has a waiting list for free tickets only.
        if (sane.onSite.price) return { kind: 'none', label: 'Sold out', note: 'Every ticket is sold.' };
        return { kind: 'waitlist', label: 'Join the waiting list', href, note: 'Every seat is taken. We email you when one opens up.' };
      default:
        if (state === 'full') return { kind: 'waitlist', label: 'Join the waiting list', href, note: '' };
        return sane.onSite.price
          ? {
              kind: 'buy',
              label: 'Get tickets',
              href,
              note: `${sane.onSite.needsAccount ? 'You sign in first, then pay.' : 'You pay on this site.'} Your ticket arrives by email.`,
            }
          : { kind: 'rsvp', label: 'Get a free ticket', href, note: `${whatItTakes(sane.onSite)} Your ticket arrives by email.` };
    }
  },
};

/** First provider with an answer wins. */
export const chainTicketing = (...providers: TicketingProvider[]): TicketingProvider => ({
  id: providers.map((p) => p.id).join('+'),
  actionFor: (ev, state) => {
    for (const p of providers) {
      const a = p.actionFor(ev, state);
      if (a) return a;
    }
    return undefined;
  },
});
