/**
 * What the private pages show (/tickets, /tickets/<token>, /waiting-list/<token>, /orders/…). Their
 * address is a secret, so each answer carries PRIVATE_HEADERS: kept by no cache, named to no other
 * site, found by no search engine. The pages render without the site's content (BaseLayout `secret`).
 */
import type { Answer, OrderView, Question } from '../lib/tickets.ts';
import { SANE } from '../lib/sane.ts';
import { callSane, saneOrganization, visitorAddress, type SaneAnswer, type SaneDeps } from './sane.ts';
import { isToken, orderView, signedInEmail, type SaneOrder, type TicketDeps } from './tickets.ts';

/** Netlify's own headers (netlify.toml) cover files, not a function's answer, so the site-wide ones are here too. */
export const PRIVATE_HEADERS: Record<string, string> = {
  'cache-control': 'private, no-store',
  'netlify-cdn-cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-robots-tag': 'noindex, nofollow',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
};

export function setPrivate(headers: Headers): void {
  for (const [k, v] of Object.entries(PRIVATE_HEADERS)) headers.set(k, v);
}

/** Found, not there (404), or Sane did not answer (502). */
export type Found<T> = { kind: 'found'; data: T } | { kind: 'missing' } | { kind: 'down' };
export const pageStatus = (f: Found<unknown>) => (f.kind === 'found' ? 200 : f.kind === 'missing' ? 404 : 502);

const found = <T, V>(r: SaneAnswer<T>, view: (data: T) => V | undefined): Found<V> => {
  if (r.ok) {
    const data = view(r.data);
    return data === undefined ? { kind: 'missing' } : { kind: 'found', data };
  }
  return r.status === 0 || r.status >= 500 || r.status === 429 ? { kind: 'down' } : { kind: 'missing' };
};

/** Reads something by its token, for the visitor who opened the page. */
const read = async <T>(request: Request, path: string[], deps: SaneDeps, as?: 'text') =>
  callSane<T>({ path: ['public', ...path], visitor: { address: visitorAddress(request) }, as }, deps);

/* ------------------------------------------------------------------------------------------------ A ticket */

export interface EventFacts {
  slug: string;
  title: string;
  startsAt: string;
  endsAt: string;
  venueName: string;
  status: string;
}

interface SaneTicket {
  organization: { slug: string };
  ticket: {
    code: string;
    status: 'issued' | 'cancelled';
    attendeeName: string;
    attendeeEmail: string;
    ticketTypeName: string;
    paid: boolean;
    boughtBy: string | null;
    refundRule: { words: string } | null;
    event: EventFacts & { venueAddress: string; beforeTheDay: string };
    online: { joinsAt: string; joinUrl: string | null; hasLink: boolean } | null;
    friends: { name: string; status: 'issued' | 'cancelled'; ticketUrl: string; sentTo: string }[];
  };
}

export interface TicketPage {
  code: string;
  cancelled: boolean;
  name: string;
  email: string;
  type: string;
  paid: boolean;
  boughtBy: string | null;
  /** The refund rule it was sold under, in Sane's words. */
  refundWords: string | null;
  event: SaneTicket['ticket']['event'];
  online: SaneTicket['ticket']['online'];
  /** The QR code as an SVG document. Missing for a cancelled ticket. */
  qr?: string;
  friends: { name: string; sentTo: string; cancelled: boolean; token?: string }[];
  questions: Question[];
  answers: Answer[];
}

export async function loadTicket(request: Request, token: string | undefined, deps: SaneDeps = {}): Promise<Found<TicketPage>> {
  const organization = saneOrganization(deps);
  if (!organization || !isToken(token)) return { kind: 'missing' };
  const [ticket, answers, qr] = await Promise.all([
    read<SaneTicket>(request, ['tickets', token], deps),
    read<{ questions: Question[]; answers: Answer[] }>(request, ['tickets', token, 'answers'], deps),
    read<string>(request, ['tickets', token, 'qr.svg'], deps, 'text'),
  ]);
  return found(ticket, ({ organization: { slug }, ticket: t }) => {
    if (slug !== organization) return undefined;
    return {
      code: t.code,
      cancelled: t.status === 'cancelled',
      name: t.attendeeName,
      email: t.attendeeEmail,
      type: t.ticketTypeName,
      paid: t.paid,
      boughtBy: t.boughtBy,
      refundWords: t.refundRule?.words ?? null,
      event: t.event,
      online: t.online,
      ...(qr.ok && t.status === 'issued' ? { qr: qr.data } : {}),
      friends: t.friends.map((f) => {
        // The link may lead to Sane or here (the organisation's own addresses); the token is its last part.
        const last = decodeURIComponent(new URL(f.ticketUrl).pathname.split('/').at(-1) ?? '');
        return { name: f.name, sentTo: f.sentTo, cancelled: f.status === 'cancelled', ...(isToken(last) ? { token: last } : {}) };
      }),
      questions: answers.ok ? answers.data.questions : [],
      answers: answers.ok ? answers.data.answers : [],
    };
  });
}

/** The ticket's calendar file, as Sane writes it. */
export async function loadCalendar(request: Request, token: string | undefined, deps: SaneDeps = {}): Promise<Found<string>> {
  if (!saneOrganization(deps) || !isToken(token)) return { kind: 'missing' };
  return found(await read<string>(request, ['tickets', token, 'calendar.ics'], deps, 'text'), (ics) => ics);
}

/* ------------------------------------------------------------------------------------------------ A place in line */

interface SanePlace {
  organization: { slug: string };
  event: EventFacts & { waitingListMode: 'automatic' | 'timed' | 'by_hand' };
  entry: {
    name: string;
    email: string;
    status: 'waiting' | 'offered' | 'took' | 'left';
    place: number | null;
    holdUntil: string | null;
    lastHoldUntil: string | null;
    ticketToken: string | null;
  };
}
export type PlacePage = Pick<SanePlace, 'event' | 'entry'>;

export async function loadPlace(request: Request, token: string | undefined, deps: SaneDeps = {}): Promise<Found<PlacePage>> {
  const organization = saneOrganization(deps);
  if (!organization || !isToken(token)) return { kind: 'missing' };
  return found(await read<SanePlace>(request, ['waiting-list', token], deps), ({ organization: { slug }, event, entry }) => (slug === organization ? { event, entry } : undefined));
}

/* ------------------------------------------------------------------------------------------------ An order */

export async function loadOrder(request: Request, token: string | undefined, deps: SaneDeps = {}): Promise<Found<OrderView>> {
  const organization = saneOrganization(deps);
  if (!organization || !isToken(token)) return { kind: 'missing' };
  const { webUrl } = deps.settings ?? SANE;
  return found(await read<SaneOrder>(request, ['orders', token], deps), (o) => (o.organizationSlug === organization ? orderView(o, webUrl) : undefined));
}

/* ------------------------------------------------------------------------------------------------ My tickets */

/** One of the organisation's tickets, as Sane lists them for its own website (role `site`). */
export interface MyTicket {
  ticketToken: string;
  code: string;
  status: 'issued' | 'cancelled';
  attendeeName: string;
  ticketTypeName: string;
  orderToken: string | null;
  eventSlug: string;
  event: { title: string; startsAt: string; endsAt: string; venueName: string; status: string; attendance: 'in_person' | 'online' | 'both' };
}

/**
 * Every ticket held with an email. The caller has checked that the signed-in person owns it. `unavailable` is not "no tickets": there
 * is no key, or this Sane does not have the list yet.
 */
export async function loadMyTickets(request: Request, email: string, deps: SaneDeps = {}): Promise<{ kind: 'list'; tickets: MyTicket[] } | { kind: 'unavailable' }> {
  const organization = saneOrganization(deps);
  if (!organization || !(deps.env ?? process.env).SANE_API_KEY) return { kind: 'unavailable' };
  const r = await callSane<MyTicket[]>(
    { path: ['organizations', organization, 'tickets'], query: { email }, visitor: { address: visitorAddress(request), verifiedEmail: email } },
    deps,
  );
  if (r.ok && Array.isArray(r.data)) return { kind: 'list', tickets: r.data };
  console.error(`[tickets] the tickets of a signed-in person could not be listed (${r.ok ? 'not a list' : `${r.status} ${r.code}`})`);
  return { kind: 'unavailable' };
}

/**
 * The order a ticket came from, when whoever opened the ticket is signed in with the email that holds it. The
 * ticket itself does not name its order: only the receipt's email and this list do.
 */
export async function loadOrderOf(request: Request, ticket: Pick<TicketPage, 'code' | 'event'>, deps: TicketDeps = {}): Promise<string | null> {
  if (!(deps.env ?? process.env).SANE_API_KEY) return null;
  const email = await signedInEmail(request, deps);
  if (!email) return null;
  const mine = await loadMyTickets(request, email, deps);
  return (mine.kind === 'list' && mine.tickets.find((t) => t.code === ticket.code && t.eventSlug === ticket.event.slug)?.orderToken) || null;
}
