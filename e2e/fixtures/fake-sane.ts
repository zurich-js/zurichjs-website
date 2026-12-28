/**
 * A Sane for tests: the parts of its public API this site uses, in memory, answering as Sane's OpenAPI
 * document describes them (docs/systems/testing.md). Nothing here ever reaches the real Sane, so tests can
 * register, wait, cancel and buy without emailing anyone.
 *
 * `fakeSane()` gives a `fetch` for unit tests; `serve(port)` is the same thing behind a port, for e2e.
 */
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';

export const ORG = 'zurichjs-test';
export const KEY = 'sane_test_key';
/** Not a real code: a valid SVG document, which is all the page needs. */
const QR = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><path d="M0 0h1v1H0z"/></svg>';

interface Question {
  id: string;
  label: string;
  kind: 'text' | 'yes_no' | 'choice';
  required: boolean;
  maxLength: number | null;
  options: string[] | null;
}
interface Type {
  id: string;
  name: string;
  /** Minor units; "0" is free. */
  price: string;
  seats: number;
  needsApproval: boolean;
}
interface FakeEvent {
  slug: string;
  title: string;
  startsAt: string;
  endsAt: string;
  kind: 'meetup' | 'workshop' | 'hackathon' | 'conference';
  description: string;
  venueName: string;
  venueAddress: string;
  types: Type[];
  questions: Question[];
  friendsAllowed: number;
  needsAccount: boolean;
  waitingListMode: 'automatic' | 'timed' | 'by_hand';
  state: 'open' | 'not_open_yet' | 'closed' | 'ended' | 'cancelled';
  past: boolean;
}
export type EventSeed = Pick<FakeEvent, 'slug' | 'title' | 'startsAt'> &
  Partial<Omit<FakeEvent, 'types' | 'questions'>> & { types?: Partial<Type>[]; questions?: Partial<Question>[] };

type Answers = { questionId: string; value: string | boolean }[];
interface Ticket {
  id: string;
  token: string;
  event: string;
  type: string;
  name: string;
  email: string;
  status: 'issued' | 'cancelled';
  answers: Answers;
  friends: string[];
  orderToken: string | null;
}
interface Place {
  token: string;
  event: string;
  type: string;
  name: string;
  email: string;
  status: 'waiting' | 'offered' | 'took' | 'left';
  ticketToken: string | null;
}
interface Line {
  ticketTypeId: string;
  quantity: number;
  unitPriceMinor: string;
  currency: string;
}
interface Order {
  token: string;
  reference: string;
  event: string;
  buyer: { name: string; email: string };
  lines: Line[];
  off: number;
  code: string | null;
  status: 'pending_payment' | 'paid' | 'expired' | 'refunded';
  state: 'open' | 'completed' | 'in_review' | 'ended';
  /** TWINT is offered: the buyer can come back without having paid. */
  twint?: true;
  endedBecause: 'timed_out' | 'closed' | null;
  /** The buyer stopped: the provider's checkout ends in the background, after the answer. */
  givenUp?: true;
}
/** A request body: any of the fields the routes read. */
interface Body {
  organizationSlug: string;
  eventSlug: string;
  ticketTypeId: string;
  name: string;
  email: string;
  code: string;
  answers?: Answers;
  friends?: { name: string; email?: string | null; answers?: Answers }[];
  buyer: { name: string; email: string };
  lineItems: Line[];
  discountCode?: string;
  terms?: { buyerTerms: string; privacyNotice: string };
}

class Refusal extends Error {
  readonly status: number;
  readonly code: string;
  readonly detail: string;
  readonly extra: object;
  constructor(status: number, code: string, detail: string, extra: object = {}) {
    super(code);
    this.status = status;
    this.code = code;
    this.detail = detail;
    this.extra = extra;
  }
}
const no = (status: number, code: string, detail = `Refused: ${code}.`, extra?: object): never => {
  throw new Refusal(status, code, detail, extra);
};
/** As Sane does: a field nobody knows is refused, so a wrong name can't pass a test. */
const only = (body: object, ...allowed: string[]) => {
  const extra = Object.keys(body).filter((k) => !allowed.includes(k));
  if (extra.length) no(422, 'validation_failed', `Unknown: ${extra.join(', ')}.`);
};

export interface SeenCall {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: Record<string, unknown> | null;
}

export function fakeSane(seeds: EventSeed[] = [], opts: { emailsOnly?: boolean; noTicketList?: boolean } = {}) {
  const events = new Map<string, FakeEvent>();
  const tickets = new Map<string, Ticket>();
  const places = new Map<string, Place>();
  const orders = new Map<string, Order>();
  const byKey = new Map<string, { request: string; answer: unknown }>();
  const calls: SeenCall[] = [];

  const add = (s: EventSeed) =>
    events.set(s.slug, {
      endsAt: new Date(Date.parse(s.startsAt) + 3 * 3_600_000).toISOString(),
      kind: 'meetup',
      description: '',
      venueName: '',
      venueAddress: '',
      friendsAllowed: 0,
      needsAccount: false,
      waitingListMode: 'automatic',
      state: 'open',
      past: false,
      ...s,
      types: (s.types ?? [{}]).map((t) => ({ id: randomUUID(), name: 'Standard', seats: 35, price: '0', needsApproval: false, ...t })),
      questions: (s.questions ?? []).map((q) => ({
        id: randomUUID(),
        label: 'Question',
        kind: 'text',
        required: false,
        maxLength: q.kind && q.kind !== 'text' ? null : 200,
        options: null,
        ...q,
      })),
    });
  for (const s of seeds) add(s);

  const event = (slug: string) => events.get(slug) ?? no(404, 'not_found');
  const order = (token: string) => orders.get(token) ?? no(404, 'not_found');
  const ticket = (token: string) => tickets.get(token) ?? no(404, 'not_found');
  const place = (token: string) => places.get(token) ?? no(404, 'not_found');

  const taken = (e: FakeEvent, type: string) => [...tickets.values()].filter((t) => t.event === e.slug && t.type === type && t.status === 'issued').length;
  const held = (e: FakeEvent, type: string) =>
    [...orders.values()]
      .filter((o) => o.event === e.slug && o.status === 'pending_payment')
      .flatMap((o) => o.lines)
      .reduce((n, l) => n + (l.ticketTypeId === type ? l.quantity : 0), 0);
  const left = (e: FakeEvent, t: Type) => Math.max(0, t.seats - taken(e, t.id) - held(e, t.id));
  const free = (e: FakeEvent) => e.types.filter((t) => t.price === '0');
  const priced = (e: FakeEvent) => free(e).length < e.types.length;
  const state = (e: FakeEvent) => (e.state !== 'open' ? e.state : !free(e).length ? 'closed' : free(e).some((t) => left(e, t)) ? 'open' : 'sold_out');
  const path = (e: FakeEvent) => `/events/${ORG}/${e.slug}`;
  const organization = {
    slug: ORG,
    name: 'ZurichJS Test',
    legalName: 'Test Association',
    postalAddress: 'Teststrasse 1, 8001 Zürich',
    country: 'CH',
    vatId: null,
    contactEmail: 'seller@example.com',
  };
  const host = { name: 'ZurichJS Test', color: null, coverUrl: null, series: null };
  const refundRule = { refundUntil: null, words: 'No refunds. If you can’t come, give your ticket to someone else.' };
  const agencyNotice = 'Sane sells these tickets in the name of the seller.';

  const facts = (e: FakeEvent) => ({
    slug: e.slug,
    title: e.title,
    startsAt: e.startsAt,
    endsAt: e.endsAt,
    timezone: 'Europe/Zurich',
    venueName: e.venueName,
    venueAddress: e.venueAddress,
    beforeTheDay: '',
    status: e.state === 'cancelled' ? 'cancelled' : 'published',
  });

  const publicEvent = (e: FakeEvent) => ({
    organization,
    host,
    event: {
      ...facts(e),
      path: path(e),
      kind: e.kind,
      description: e.description,
      attendance: 'in_person',
      registrationOpensAt: e.state === 'not_open_yet' ? new Date(Date.parse(e.startsAt) - 7 * 86_400_000).toISOString() : null,
      registrationClosesAt: null,
      cancelledAt: null,
      currency: 'CHF',
      otherCurrencies: [],
      countryCurrencies: [],
    },
    setup: e.kind === 'workshop' ? { kind: 'workshop', prerequisites: '', whatToBring: '' } : { kind: 'meetup', runOfShow: [] },
    registration: {
      state: state(e),
      capacity: e.types.reduce((n, t) => n + t.seats, 0),
      issued: e.types.reduce((n, t) => n + taken(e, t.id), 0),
      waitingListMode: e.waitingListMode,
      waitingListHoldHours: 12,
    },
    needsAccount: e.needsAccount,
    friendsAllowed: e.friendsAllowed,
    questions: e.questions,
    agencyNotice: priced(e) ? agencyNotice : null,
    vat: null,
    vatLine: null,
    refundRule: priced(e) ? refundRule : null,
    sellsPaidTickets: priced(e),
    promotion: null,
    takesDiscountCodes: priced(e),
    checkoutMinutes: 30,
    ticketTypes: e.types.map((t) => ({
      id: t.id,
      name: t.name,
      description: '',
      priceAmountMinor: t.price,
      priceCurrency: t.price === '0' ? null : 'CHF',
      needsApproval: t.needsApproval,
      approvalPrompt: null,
      availability: left(e, t) ? 'on_sale' : 'sold_out',
      remaining: left(e, t),
      maxPerOrder: 10,
      salesStartsAt: null,
      salesEndsAt: null,
      sale:
        t.price === '0'
          ? null
          : {
              stage: 'Standard',
              vatIncludedAmountMinor: null,
              prices: [{ currency: 'CHF', amountMinor: t.price, vatIncludedAmountMinor: null }],
              endsAt: null,
              left: null,
              next: null,
              heldOut: null,
              maxQuantity: Math.min(10, left(e, t)),
            },
    })),
  });

  const listed = (e: FakeEvent) => ({
    slug: e.slug,
    title: e.title,
    startsAt: e.startsAt,
    endsAt: e.endsAt,
    timezone: 'Europe/Zurich',
    venueName: e.venueName,
    attendance: 'in_person',
    status: facts(e).status,
    registrationOpensAt: null,
    ticketState: state(e),
    path: path(e),
  });

  const checkAnswers = (e: FakeEvent, answers: Answers = []) => {
    for (const q of e.questions) if (q.required && !answers.some((a) => a.questionId === q.id && a.value !== '')) no(422, 'answer_missing', `Answer “${q.label}”.`);
    for (const a of answers) if (!e.questions.some((q) => q.id === a.questionId)) no(422, 'question_unknown', 'A question changed. Reload the page.');
  };
  const holds = (e: FakeEvent, email: string) => [...tickets.values()].some((t) => t.event === e.slug && t.email.toLowerCase() === email.toLowerCase() && t.status === 'issued');
  const issue = (e: FakeEvent, type: string, name: string, email: string, more: Partial<Ticket> = {}) => {
    const t: Ticket = {
      id: randomUUID(),
      token: `ticket.${randomUUID()}`,
      event: e.slug,
      type,
      name,
      email,
      status: 'issued',
      answers: [],
      friends: [],
      orderToken: null,
      ...more,
    };
    tickets.set(t.token, t);
    return t;
  };
  const issued = (t: Ticket) => ({ ticketId: t.id, ticketToken: t.token, ticketUrl: `https://sane.test/tickets/${t.token}` });
  const codeOf = (t: Ticket) => t.id.slice(0, 8).toUpperCase();
  const typeName = (e: FakeEvent, id: string) => e.types.find((x) => x.id === id)!.name;
  const mayRegister = (e: FakeEvent, email: string, verified: string | undefined) => {
    if (e.state === 'not_open_yet') no(409, 'registration_not_open');
    if (e.state !== 'open') no(409, e.state === 'cancelled' ? 'event_cancelled' : e.state === 'ended' ? 'event_over' : 'registration_closed');
    if (e.needsAccount && !verified) no(403, 'account_needed');
    if (e.needsAccount && verified !== email.toLowerCase()) no(403, 'email_not_yours');
  };

  const ticketView = (t: Ticket) => {
    const e = event(t.event);
    return {
      organization,
      host,
      ticket: {
        id: t.id,
        code: codeOf(t),
        status: t.status,
        attendeeName: t.name,
        attendeeEmail: t.email,
        ticketTypeName: typeName(e, t.type),
        paid: !!t.orderToken,
        boughtBy: null,
        refundRule: t.orderToken ? refundRule : null,
        createdAt: '2026-11-01T11:00:00.000Z',
        event: facts(e),
        online: null,
        friends: t.friends.map((token) => {
          const f = ticket(token);
          return { name: f.name, code: codeOf(f), status: f.status, ticketUrl: issued(f).ticketUrl, sentTo: f.email };
        }),
      },
    };
  };

  const orderTotal = (o: Order) => String(o.lines.reduce((n, l) => n + l.quantity * (Number(l.unitPriceMinor) - o.off), 0));
  const orderView = (o: Order) => {
    const e = event(o.event);
    const open = o.state === 'open';
    const { beforeTheDay: _, ...shown } = facts(e);
    return {
      id: o.token.slice(6),
      token: o.token,
      status: o.status,
      totalAmountMinor: orderTotal(o),
      refundedAmountMinor: o.status === 'refunded' ? orderTotal(o) : '0',
      currency: 'CHF',
      discountCode: o.code,
      lineItems: o.lines.map((l) => ({
        ticketTypeId: l.ticketTypeId,
        ticketTypeName: typeName(e, l.ticketTypeId),
        name: `${e.title}: ${typeName(e, l.ticketTypeId)}`,
        stage: 'Standard',
        quantity: l.quantity,
        unitPriceMinor: String(Number(l.unitPriceMinor) - o.off),
        listPriceMinor: l.unitPriceMinor,
        currency: 'CHF',
      })),
      seller: { legalName: organization.legalName, postalAddress: organization.postalAddress, country: 'CH', vatId: null, contactEmail: organization.contactEmail },
      agencyNotice,
      handled: null,
      termsAccepted: null,
      vatLine: null,
      organizationSlug: ORG,
      host,
      event: shown,
      buyer: o.buyer,
      billingDetails: null,
      paidAt: o.status === 'paid' || o.status === 'refunded' ? '2026-11-01T11:05:00.000Z' : null,
      receipt: null,
      refundRule,
      tickets: [...tickets.values()]
        .filter((t) => t.orderToken === o.token)
        .map((t) => ({
          id: t.id,
          ticketTypeId: t.type,
          ticketTypeName: typeName(e, t.type),
          status: t.status,
          attendeeName: t.name,
          attendeeEmail: t.email,
          namedAt: null,
          canBeNamed: true,
          token: t.token,
          code: codeOf(t),
          refund: { option: 'none', appeal: null },
        })),
      checkout: {
        state: o.state,
        clientSecret: open ? 'cs_test_secret' : null,
        provider: open ? { name: 'stripe', publicKey: 'pk_test_fake', accountId: 'acct_fake' } : null,
        returnReference: open ? o.reference : null,
        ...(open && o.twint ? { canReturnUnpaid: true } : {}),
        expiresAt: '2026-11-01T11:30:00.000Z',
        seatsHeldUntil: null,
        endedBecause: o.state === 'ended' ? o.endedBecause : null,
      },
    };
  };

  /** Answers the first call with this key, and the same again for the same request. */
  const once = (headers: SeenCall['headers'], body: object, make: () => unknown, again: (kept: unknown) => unknown = (x) => x): [number, unknown] => {
    const key = headers['idempotency-key'] ?? no(422, 'validation_failed', 'idempotency-key is missing.');
    const request = JSON.stringify(body);
    const seen = byKey.get(key);
    if (seen) return seen.request === request ? [200, again(seen.answer)] : no(409, 'idempotency_key_used');
    const answer = make();
    byKey.set(key, { request, answer });
    return [201, again(answer)];
  };

  const end = (o: Order, endedBecause: Order['endedBecause']) => {
    delete o.givenUp;
    if (o.status === 'pending_payment' && o.state === 'open') Object.assign(o, { status: 'expired', state: 'ended', endedBecause });
  };

  /** One call. Answers [status, body, content type]. */
  function route({ method, path: target, body, headers }: SeenCall): [number, unknown, string?] {
    const url = new URL(target, 'http://sane.test');
    const p = url.pathname
      .replace(/^\/v1\//, '')
      .split('/')
      .map(decodeURIComponent);
    const at = (pattern: string) => {
      const want = pattern.split('/');
      return want.length === p.length && want.every((w, i) => w === '*' || w === p[i]);
    };
    const is = (m: string, pattern: string) => method === m && at(pattern);
    const keyed = headers.authorization === `Bearer ${KEY}`;
    if (headers.authorization && !keyed) no(401, 'api_key_refused');
    const verified = keyed ? headers['sane-verified-email']?.toLowerCase() : undefined;
    const b = (body ?? {}) as unknown as Body;

    if (is('GET', 'public/organizations/*')) {
      if (p[2] !== ORG) no(404, 'not_found');
      const all = [...events.values()];
      const past = all.filter((e) => e.past).sort((a, b) => b.startsAt.localeCompare(a.startsAt));
      const page = Number(url.searchParams.get('pastPage') ?? 1);
      return [
        200,
        {
          organization,
          host,
          description: '',
          series: [],
          upcoming: all.filter((e) => !e.past).map(listed),
          past: past.slice((page - 1) * 10, page * 10).map(listed),
          hasMorePast: past.length > page * 10,
        },
      ];
    }
    if (is('GET', 'public/legal')) return [200, { company: null, versions: { buyerTerms: '2026-12-01', privacyNotice: '2026-12-28', organizerTerms: '2026-12-25' } }];
    if (p[0] === 'public' && p[1] === 'events' && p[2] !== ORG) no(404, 'not_found');
    if (is('GET', 'public/events/*/*')) return [200, publicEvent(event(p[3]!))];

    if (is('POST', 'public/events/*/*/registrations')) {
      only(b, 'ticketTypeId', 'name', 'email', 'answers', 'friends', 'source');
      return once(headers, b, () => {
        const e = event(p[3]!);
        const type = e.types.find((t) => t.id === b.ticketTypeId) ?? no(409, 'ticket_type_unavailable');
        const friends = b.friends ?? [];
        mayRegister(e, b.email, verified);
        if (type.price !== '0') no(409, 'not_free');
        if (type.needsApproval) no(409, 'approval_required');
        if (friends.length > e.friendsAllowed) no(409, 'too_many_friends');
        if (holds(e, b.email)) no(409, 'already_registered');
        if (friends.some((f) => f.email && holds(e, f.email))) no(409, 'friend_already_registered');
        if (left(e, type) < 1 + friends.length) no(409, 'sold_out');
        checkAnswers(e, b.answers);
        for (const f of friends) checkAnswers(e, f.answers);
        const theirs = friends.map((f) => issue(e, type.id, f.name, f.email || b.email, { answers: f.answers ?? [] }));
        const mine = issue(e, type.id, b.name, b.email, { answers: b.answers ?? [], friends: theirs.map((t) => t.token) });
        // SANE-151: without a key, Sane will say only that the ticket is on its way.
        if (opts.emailsOnly && !keyed) return {};
        return { orderId: randomUUID(), ...issued(mine), friends: theirs.map((t) => ({ ...issued(t), name: t.name, sentTo: t.email })) };
      });
    }
    if (is('POST', 'public/events/*/*/ticket-resends')) {
      only(b, 'email');
      event(p[3]!);
      return [202, null];
    }
    if (is('POST', 'public/events/*/*/waiting-list')) {
      only(b, 'ticketTypeId', 'name', 'email', 'source');
      const e = event(p[3]!);
      const type = e.types.find((t) => t.id === b.ticketTypeId) ?? no(409, 'ticket_type_unavailable');
      mayRegister(e, b.email, verified);
      if (left(e, type)) no(409, 'seats_available');
      const token = `place.${randomUUID()}`;
      places.set(token, { token, event: e.slug, type: type.id, name: b.name, email: b.email, status: 'waiting', ticketToken: null });
      return [202, null];
    }

    if (is('GET', 'public/waiting-list/*')) {
      const w = place(p[2]!);
      const e = event(w.event);
      const { venueAddress: _a, beforeTheDay: _b, ...lineFacts } = facts(e);
      const line = [...places.values()].filter((x) => x.event === w.event && x.status === 'waiting');
      return [
        200,
        {
          organization,
          host: { name: host.name, color: null },
          event: { ...lineFacts, waitingListMode: e.waitingListMode },
          entry: {
            name: w.name,
            email: w.email,
            status: w.status,
            place: w.status === 'waiting' ? line.indexOf(w) + 1 : null,
            holdUntil: w.status === 'offered' ? '2026-11-02T11:00:00.000Z' : null,
            lastHoldUntil: null,
            ticketToken: w.ticketToken,
            seatsGivenBack: 0,
          },
        },
      ];
    }
    if (is('POST', 'public/waiting-list/*/take')) {
      const w = place(p[2]!);
      if (w.status !== 'offered') no(409, 'no_seat_held');
      w.ticketToken = issue(event(w.event), w.type, w.name, w.email).token;
      w.status = 'took';
      return [200, { ticketToken: w.ticketToken }];
    }
    if (is('POST', 'public/waiting-list/*/leave')) {
      const w = place(p[2]!);
      if (w.status !== 'took') w.status = 'left';
      return [204, null];
    }

    if (is('GET', 'public/tickets/*')) return [200, ticketView(ticket(p[2]!))];
    if (is('POST', 'public/tickets/*/cancel')) {
      const t = ticket(p[2]!);
      if (t.orderToken) no(409, 'ticket_paid');
      t.status = 'cancelled';
      return [200, ticketView(t)];
    }
    if (at('public/tickets/*/answers')) {
      const t = ticket(p[2]!);
      const e = event(t.event);
      if (method === 'PUT') {
        only(b, 'answers');
        if (t.status === 'cancelled') no(409, 'ticket_cancelled');
        checkAnswers(e, b.answers);
        t.answers = b.answers ?? [];
      }
      return [200, { questions: t.status === 'cancelled' ? [] : e.questions, answers: t.answers }];
    }
    if (is('GET', 'public/tickets/*/qr.svg')) return ticket(p[2]!).status === 'cancelled' ? no(404, 'not_found') : [200, QR, 'image/svg+xml'];
    if (is('GET', 'public/tickets/*/calendar.ics')) {
      ticket(p[2]!);
      return [200, 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n', 'text/calendar; charset=utf-8'];
    }

    if (is('POST', 'public/discount-code-checks')) {
      only(b, 'organizationSlug', 'eventSlug', 'code', 'currency', 'lineItems');
      const e = event(b.eventSlug);
      const code = b.code.toUpperCase();
      if (code !== 'FRIENDS') no(409, 'discount_code_unknown', 'We don’t know this code. Check it and try again.');
      const lineItems = b.lineItems.map((l) => {
        only(l, 'ticketTypeId', 'quantity');
        const list = e.types.find((t) => t.id === l.ticketTypeId)!.price;
        return { ticketTypeId: l.ticketTypeId, quantity: l.quantity, listPriceMinor: list, unitPriceMinor: String(Number(list) - 500) };
      });
      const total = lineItems.reduce((n, l) => n + l.quantity * Number(l.unitPriceMinor), 0);
      const off = lineItems.reduce((n, l) => n + l.quantity * 500, 0);
      return [200, { code, currency: 'CHF', lineItems, totalAmountMinor: String(total), discountAmountMinor: String(off) }];
    }
    if (is('POST', 'public/orders')) {
      only(b, 'organizationSlug', 'eventSlug', 'buyer', 'billingDetails', 'lineItems', 'discountCode', 'terms', 'answers', 'source');
      if (b.organizationSlug !== ORG) no(404, 'not_found');
      return once(
        headers,
        b,
        () => {
          const e = event(b.eventSlug);
          if (b.terms?.buyerTerms !== '2026-12-01' || b.terms.privacyNotice !== '2026-12-28') no(422, 'terms_not_current');
          mayRegister(e, b.buyer.email, verified);
          for (const l of b.lineItems) {
            const t = e.types.find((x) => x.id === l.ticketTypeId) ?? no(409, 'ticket_type_unavailable');
            if (t.price === '0') no(409, 'ticket_type_free');
            if (t.price !== l.unitPriceMinor) no(409, 'price_changed', 'The price changed.', { price: { stage: 'Standard', priceAmountMinor: t.price, priceCurrency: 'CHF' } });
            if (left(e, t) < l.quantity) no(409, 'ticket_type_sold_out');
          }
          checkAnswers(e, b.answers);
          const o: Order = {
            token: `order.${randomUUID()}`,
            reference: `ref-${randomUUID()}`,
            event: e.slug,
            buyer: b.buyer,
            lines: b.lineItems,
            off: b.discountCode === 'FRIENDS' ? 500 : 0,
            code: b.discountCode ?? null,
            status: 'pending_payment',
            state: 'open',
            endedBecause: null,
          };
          orders.set(o.token, o);
          return o.token;
        },
        (token) => orderView(order(token as string)),
      );
    }
    if (is('GET', 'public/orders/*')) {
      const o = order(p[2]!);
      if (o.givenUp) end(o, 'closed');
      return [200, orderView(o)];
    }
    if (is('POST', 'public/orders/*/end')) {
      const o = order(p[2]!);
      // As Sane does: the answer can still say it is open, and one that is paid or being paid stays as it is.
      if (o.status === 'pending_payment' && o.state === 'open') o.givenUp = true;
      return [200, orderView(o)];
    }
    if (is('GET', 'public/checkouts/*')) {
      const o = [...orders.values()].find((x) => x.reference === p[2]) ?? no(404, 'not_found');
      return [200, { status: o.status, state: o.state }];
    }

    if (is('GET', 'organizations/*/tickets')) {
      if (opts.noTicketList) no(404, 'not_found');
      if (!keyed) no(401, 'unauthorized');
      const email = url.searchParams.get('email')?.toLowerCase();
      return [
        200,
        [...tickets.values()]
          .filter((t) => t.email.toLowerCase() === email)
          .map((t) => {
            const e = event(t.event);
            return {
              ticketId: t.id,
              ticketToken: t.token,
              code: codeOf(t),
              status: t.status,
              attendeeName: t.name,
              attendeeEmail: t.email,
              ticketTypeName: typeName(e, t.type),
              checkedInAt: null,
              orderToken: t.orderToken,
              eventId: e.slug,
              eventSlug: e.slug,
              host: { name: host.name, color: null },
              event: {
                title: e.title,
                startsAt: e.startsAt,
                endsAt: e.endsAt,
                timezone: 'Europe/Zurich',
                venueName: e.venueName,
                status: facts(e).status,
                attendance: 'in_person',
              },
            };
          }),
      ];
    }
    return no(404, 'not_found');
  }

  const respond = (call: SeenCall): Response => {
    calls.push(call);
    try {
      const [status, body, type] = route(call);
      return new Response(body === null ? null : type ? String(body) : JSON.stringify(body), { status, headers: { 'content-type': type ?? 'application/json' } });
    } catch (cause) {
      if (!(cause instanceof Refusal)) throw cause;
      const { status, code, detail, extra } = cause;
      return new Response(JSON.stringify({ type: 'about:blank', title: code, status, code, detail, requestId: 'test', ...extra }), {
        status,
        headers: { 'content-type': 'application/problem+json' },
      });
    }
  };

  const fake = {
    events,
    tickets,
    places,
    orders,
    /** Every call it got, in order. */
    calls,
    add,
    /** The provider says an order is paid: its tickets exist from now on. */
    pay(token: string) {
      const o = order(token);
      Object.assign(o, { status: 'paid', state: 'ended', endedBecause: null });
      for (const l of o.lines) for (let i = 0; i < l.quantity; i++) issue(event(o.event), l.ticketTypeId, o.buyer.name, o.buyer.email, { orderToken: token });
    },
    /** What else happens to an order inside Sane, by the word for it (`__test/<word>/<token>`). */
    happens(token: string, what: string) {
      const o = order(token);
      if (what === 'complete') o.state = 'completed';
      if (what === 'review') Object.assign(o, { status: 'expired', state: 'in_review' });
      if (what === 'expire') end(o, 'timed_out');
      if (what === 'twint') o.twint = true;
    },
    /** A seat opened, and it is held for this place. */
    offer(token: string) {
      place(token).status = 'offered';
    },
    fetch: (async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      return respond({
        method: init.method ?? 'GET',
        path: url.pathname + url.search,
        headers: Object.fromEntries(new Headers(init.headers)),
        body: typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null,
      });
    }) as typeof fetch,
    /**
     * The same behind a port. `/__test/<pay|offer|complete|review|expire|twint>/<token>` does what happens inside Sane, and
     * `/__test/state` shows what it holds, for tests that run in another process.
     */
    async serve(port: number) {
      const server = createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          const raw = Buffer.concat(chunks).toString();
          const [, test, act, token] = req.url!.split('/');
          if (test === '__test') {
            if (act === 'pay') fake.pay(token!);
            if (act === 'offer') fake.offer(token!);
            if (act && ['complete', 'review', 'expire', 'twint'].includes(act)) fake.happens(token!, act);
            return res.end(JSON.stringify({ tickets: [...tickets.values()], places: [...places.values()], orders: [...orders.values()] }));
          }
          const answer = respond({
            method: req.method!,
            path: req.url!,
            headers: req.headers as Record<string, string>,
            body: raw ? (JSON.parse(raw) as Record<string, unknown>) : null,
          });
          void answer.text().then((text) => res.writeHead(answer.status, Object.fromEntries(answer.headers)).end(text));
        });
      });
      await new Promise<void>((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve));
      return server;
    },
  };
  return fake;
}
