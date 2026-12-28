/**
 * This site's ticket API, /api/tickets/*: the ticket islands call it, and it calls Sane
 * (docs/domains/events/api.md). It is a proxy with a narrow door:
 *
 * - it only knows the site's own organisation: an event is named by its link name, never by an organisation;
 * - a write must come from this site (Origin), passes the honeypot, and is limited per visitor;
 * - who the visitor is (address, verified email) comes from the server, never from the body;
 * - a token travels in the body of a POST, so it is in no access log here, and nothing logs one.
 *
 * Without SANE_ORGANIZATION every action answers 404.
 */
import { ticketState, type SaneRegistrationState } from '@zurichjs/events';
import type { SaneSettings } from '@zurichjs/content/sane-settings';
import { SANE } from '../lib/sane.ts';
import type { Answer, DiscountCheck, LiveEvent, OrderLine, OrderView, Question, Registered, TicketSession, TicketType } from '../lib/tickets.ts';
import { sameOrigin } from './admin-auth.ts';
import { sessionUser, type AuthUser } from './auth.ts';
import { saneLoginConfigured } from './sane-login.ts';
import { fail, isBot, isEmail, json, methodNotAllowed, readJsonObject, type Env } from './http.ts';
import { MembershipUnavailable } from './membership-db.ts';
import { clientKey, rateLimited } from './rateLimit.ts';
import { callSane, visitorAddress, type SaneAnswer, type SaneCall, type SaneDeps, type Visitor } from './sane.ts';
import { refused, type Doing } from './sane-words.ts';

export interface TicketDeps extends SaneDeps {
  session?: (request: Request) => Promise<AuthUser | null>;
  now?: () => number;
}

const NOT_HERE = 'We couldn’t find that. Tickets for this event are not on this site.';

const countries = new Intl.DisplayNames(['en'], { type: 'region' });
/** "Switzerland" for "CH". Anything that is no country code stays as it is. */
const countryName = (code: string | null) => (code && /^[A-Z]{2}$/.test(code) ? (countries.of(code) ?? code) : code);

const settingsOf = (deps: TicketDeps): SaneSettings => deps.settings ?? SANE;
const envOf = (deps: TicketDeps): Env => deps.env ?? process.env;

/** The verified email of whoever is signed in. Null without a session, and on a deploy without sign-in. */
export async function signedInEmail(request: Request, deps: TicketDeps = {}): Promise<string | null> {
  if (!request.headers.get('cookie')) return null;
  try {
    return (await (deps.session ?? ((r: Request) => sessionUser(r, envOf(deps))))(request))?.email ?? null;
  } catch (cause) {
    if (!(cause instanceof MembershipUnavailable)) console.error('[tickets] the session could not be read:', (cause as Error).name);
    return null;
  }
}

const visitorOf = async (request: Request, deps: TicketDeps): Promise<Visitor> => {
  // Sane only hears about either with a key, so without one the session is not read at all.
  if (!envOf(deps).SANE_API_KEY) return {};
  return { address: visitorAddress(request), verifiedEmail: (await signedInEmail(request, deps)) ?? undefined };
};

/* ------------------------------------------------------------------------------------------------ An event, now */

interface PublicEvent {
  organization: { name: string; legalName: string | null; postalAddress: string | null; country: string | null; vatId: string | null; contactEmail: string | null };
  event: { path: string; slug: string; title: string; registrationOpensAt: string | null };
  registration: { state: SaneRegistrationState; waitingListMode: LiveEvent['waitingList']; waitingListHoldHours: number };
  needsAccount?: boolean;
  friendsAllowed: number;
  questions: Question[];
  agencyNotice: string | null;
  vatLine: string | null;
  refundRule: { words: string } | null;
  sellsPaidTickets: boolean;
  promotion?: { code: string; needsCombination: boolean; prices: { ticketTypeId: string; currency: string; listPriceMinor: string; unitPriceMinor: string | null }[] } | null;
  takesDiscountCodes?: boolean;
  checkoutMinutes: number;
  ticketTypes: {
    id: string;
    name: string;
    description: string;
    priceAmountMinor: string;
    priceCurrency: string | null;
    needsApproval: boolean;
    availability: TicketType['availability'];
    remaining: number;
    maxPerOrder: number;
    salesStartsAt: string | null;
    sale: { maxQuantity: number } | null;
  }[];
}

const isPriced = (t: { priceAmountMinor: string; priceCurrency: string | null }) => t.priceAmountMinor !== '0' && !!t.priceCurrency;
const sellsPriced = (e: PublicEvent) => e.sellsPaidTickets && e.ticketTypes.some(isPriced);

interface Legal {
  versions: { buyerTerms: string; privacyNotice: string };
}

/** Sane's public event, as the ticket section needs it. */
export function liveEvent(body: PublicEvent, legal: Legal | null, webUrl: string): LiveEvent {
  const sells = body.sellsPaidTickets && !!legal;
  const promotion = body.promotion && !body.promotion.needsCombination ? body.promotion : null;
  const ticketTypes = body.ticketTypes.map((t): TicketType => {
    const price = isPriced(t) ? { amountMinor: t.priceAmountMinor, currency: t.priceCurrency! } : null;
    const offer = price && promotion?.prices.find((p) => p.ticketTypeId === t.id && p.currency === price.currency)?.unitPriceMinor;
    return {
      id: t.id,
      name: t.name,
      description: t.description,
      price,
      offer: price && offer && offer !== price.amountMinor ? { amountMinor: offer, currency: price.currency } : null,
      needsApproval: t.needsApproval,
      availability: price && !sells && t.availability === 'on_sale' ? 'paused' : t.availability,
      remaining: t.remaining,
      max: t.sale?.maxQuantity ?? t.maxPerOrder,
      salesStartsAt: t.salesStartsAt,
    };
  });
  const seller = body.organization;
  return {
    slug: body.event.slug,
    title: body.event.title,
    url: `${webUrl}${body.event.path}`,
    privacyUrl: `${webUrl}/legal/privacy`,
    state: ticketState(body.registration.state, body.ticketTypes, sells),
    opensAt: body.event.registrationOpensAt,
    needsAccount: body.needsAccount ?? false,
    friendsAllowed: body.friendsAllowed,
    questions: body.questions,
    waitingList: body.registration.waitingListMode,
    waitingListHoldHours: body.registration.waitingListHoldHours,
    ticketTypes,
    paid: sells
      ? {
          seller: { name: seller.legalName ?? seller.name, address: seller.postalAddress, country: countryName(seller.country), vatId: seller.vatId, email: seller.contactEmail },
          agencyNotice: body.agencyNotice,
          vatLine: body.vatLine,
          refundWords: body.refundRule?.words ?? null,
          checkoutMinutes: body.checkoutMinutes,
          takesDiscountCodes: body.takesDiscountCodes ?? false,
          promotionCode: ticketTypes.some((t) => t.offer) ? promotion!.code : null,
          terms: {
            buyerTerms: legal.versions.buyerTerms,
            privacyNotice: legal.versions.privacyNotice,
            termsUrl: `${webUrl}/legal/terms`,
          },
        }
      : null,
  };
}

/** How long one function instance keeps an answer. Netlify's CDN keeps it as long again. */
const LIVE_MS = 10_000;
const live = new Map<string, { at: number; event: Promise<SaneAnswer<LiveEvent>> }>();

/** For tests. */
export const resetLiveEvents = () => live.clear();

async function readLive(slug: string, organization: string, deps: TicketDeps): Promise<SaneAnswer<LiveEvent>> {
  const read = await callSane<PublicEvent>({ path: ['public', 'events', organization, slug], unkeyed: true }, deps);
  if (!read.ok) return read;
  // The versions of Sane's terms a buyer agrees to; only when there is something to buy. Without them nobody can buy, and
  // that is a failure to load, not a closed registration.
  const legal = sellsPriced(read.data) ? await callSane<Legal>({ path: ['public', 'legal'], unkeyed: true }, deps) : null;
  if (legal && !legal.ok) return { ok: false, status: 0, code: 'tickets_not_loaded' };
  return { ok: true, status: 200, data: liveEvent(read.data, legal?.data ?? null, settingsOf(deps).webUrl) };
}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

async function getEvent(slug: string, organization: string, deps: TicketDeps): Promise<Response> {
  if (slug.length > 64 || !SLUG.test(slug)) return fail(404, NOT_HERE);
  const now = (deps.now ?? Date.now)();
  let entry = live.get(slug);
  if (!entry || now - entry.at >= LIVE_MS) {
    entry = { at: now, event: readLive(slug, organization, deps) };
    if (live.size > 200) live.clear();
    live.set(slug, entry);
  }
  const r = await entry.event;
  if (!r.ok) {
    live.delete(slug);
    return refused(r, 'register');
  }
  return json(200, { ok: true, event: r.data }, { 'cache-control': 'public, max-age=0, must-revalidate', 'netlify-cdn-cache-control': `public, s-maxage=${LIVE_MS / 1000}` });
}

/* ------------------------------------------------------------------------------------------------ Reading a body */

type Body = Record<string, unknown>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A signed token or a reference: opaque to us, so only what could never be one is refused. */
const TOKEN = /^[\w.~-]{8,2000}$/;

export const isToken = (v: unknown): v is string => typeof v === 'string' && TOKEN.test(v);

/** Something the visitor can put right, as a 422 with a sentence. */
class BadInput extends Error {}

const str = (v: unknown, max: number, missing: string): string => {
  const t = typeof v === 'string' ? v.trim() : '';
  if (!t || t.length > max) throw new BadInput(missing);
  return t;
};
const email = (v: unknown, wrong = 'Enter an email like name@example.com.') => {
  const t = str(v, 254, wrong);
  if (!isEmail(t)) throw new BadInput(wrong);
  return t;
};
const uuid = (v: unknown) => {
  if (typeof v !== 'string' || !UUID.test(v)) throw new BadInput('Pick a ticket.');
  return v;
};
const slugOf = (v: unknown) => {
  if (typeof v !== 'string' || v.length > 64 || !SLUG.test(v)) throw new BadInput('Reload the page and try again.');
  return v;
};
const tokenOf = (v: unknown) => {
  if (!isToken(v)) throw new BadInput('This link is not complete. Open it from your email again.');
  return v;
};
/** One per attempt, made by the browser: the same one again gets the same ticket back instead of a second. */
const keyOf = (request: Request) => {
  const key = request.headers.get('idempotency-key') ?? '';
  if (!UUID.test(key)) throw new BadInput('Reload the page and try again.');
  return key;
};

function answers(v: unknown): Answer[] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > 100) throw new BadInput('Reload the page and try again.');
  return v.map((a: Partial<Answer> | null) => {
    if (typeof a?.questionId !== 'string' || !UUID.test(a.questionId) || !(typeof a.value === 'boolean' || (typeof a.value === 'string' && a.value.length <= 1000)))
      throw new BadInput('Reload the page and try again.');
    return { questionId: a.questionId, value: a.value };
  });
}

function friends(v: unknown): { name: string; email: string | null; answers: Answer[] }[] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > 20) throw new BadInput('You can’t bring that many friends to this event. Take fewer.');
  return v.map((f: Body | null) => ({
    name: str(f?.name, 120, 'Add the name of each friend.'),
    email: typeof f?.email === 'string' && f.email.trim() ? email(f.email, 'Enter each friend’s email like name@example.com, or leave it empty.') : null,
    answers: answers(f?.answers),
  }));
}

function lines(v: unknown): OrderLine[] {
  if (!Array.isArray(v) || !v.length || v.length > 10) throw new BadInput('Pick a ticket.');
  return v.map((l: Partial<OrderLine> | null) => {
    if (!Number.isInteger(l?.quantity) || l!.quantity! < 1 || l!.quantity! > 10) throw new BadInput('Pick how many tickets you want.');
    if (typeof l?.unitPriceMinor !== 'string' || !/^[1-9]\d{0,11}$/.test(l.unitPriceMinor) || typeof l.currency !== 'string' || !/^[A-Z]{3}$/.test(l.currency))
      throw new BadInput('Reload the page and try again.');
    return { ticketTypeId: uuid(l.ticketTypeId), quantity: l.quantity!, unitPriceMinor: l.unitPriceMinor, currency: l.currency };
  });
}

const code = (v: unknown) => str(v, 64, 'Enter a discount code.');

/* ------------------------------------------------------------------------------------------------ The actions */

interface Act {
  body: Body;
  request: Request;
  organization: string;
  deps: TicketDeps;
  /** Calls Sane for this visitor. */
  sane: <T>(call: SaneCall) => Promise<SaneAnswer<T>>;
}
interface Action {
  doing: Doing;
  /** Tries per visitor in 10 minutes. */
  limit: number;
  run: (act: Act) => Promise<Response>;
}

const TEN_MINUTES = 10 * 60_000;
const done = (body: object = {}) => json(200, { ok: true, ...body });

const answer = async <T>(r: Promise<SaneAnswer<T>>, doing: Doing, then: (data: T) => object = () => ({})): Promise<Response> => {
  const got = await r;
  return got.ok ? done(then(got.data)) : refused(got, doing);
};

/** The other ways a registration's answer can look: SANE-151 will leave the ticket out for a call without a key. */
interface Registration {
  ticketToken?: string;
  friends?: { name?: string; sentTo?: string }[];
}
export const registered = (r: Registration | null): Registered => ({
  ...(isToken(r?.ticketToken) ? { token: r.ticketToken } : {}),
  friends: (r?.friends ?? []).flatMap((f) => (f.name && f.sentTo ? [{ name: f.name, sentTo: f.sentTo }] : [])),
});

export interface SaneOrder {
  token: string;
  organizationSlug: string;
  status: OrderView['status'];
  totalAmountMinor: string;
  refundedAmountMinor: string;
  currency: string;
  lineItems: { name: string; ticketTypeName: string; quantity: number; unitPriceMinor: string; currency: string }[];
  seller: { legalName: string; postalAddress: string; country: string; vatId: string | null; contactEmail: string | null };
  agencyNotice: string | null;
  vatLine: string | null;
  refundRule: { words: string } | null;
  event: { slug: string; title: string; startsAt: string };
  buyer: { email: string };
  tickets: { id: string; ticketTypeName: string; status: string; attendeeName: string; attendeeEmail: string; token: string | null }[];
  checkout: {
    state: OrderView['checkout']['state'];
    clientSecret: string | null;
    provider: { name: string; publicKey: string; accountId: string } | null;
    returnReference?: string | null;
    canReturnUnpaid?: true;
    expiresAt: string | null;
    endedBecause?: OrderView['checkout']['endedBecause'];
  };
  handled?: { outcome: NonNullable<OrderView['handled']> } | null;
}

export const orderView = (o: SaneOrder, webUrl: string): OrderView => ({
  status: o.status,
  total: { amountMinor: o.totalAmountMinor, currency: o.currency },
  refundedMinor: o.refundedAmountMinor,
  eventTitle: o.event.title,
  eventSlug: o.event.slug,
  startsAt: o.event.startsAt,
  buyerEmail: o.buyer.email,
  seller: { name: o.seller.legalName, address: o.seller.postalAddress || null, country: countryName(o.seller.country), vatId: o.seller.vatId, email: o.seller.contactEmail },
  agencyNotice: o.agencyNotice,
  vatLine: o.vatLine,
  refundWords: o.refundRule?.words ?? null,
  lines: o.lineItems.map((l) => ({ name: l.ticketTypeName, quantity: l.quantity, unitPriceMinor: l.unitPriceMinor, currency: l.currency })),
  tickets: o.tickets.map((t) => ({ id: t.id, type: t.ticketTypeName, name: t.attendeeName, email: t.attendeeEmail, cancelled: t.status !== 'issued', token: t.token })),
  checkout: {
    state: o.checkout.state,
    clientSecret: o.checkout.clientSecret,
    provider: o.checkout.provider?.name === 'stripe' ? { publicKey: o.checkout.provider.publicKey, accountId: o.checkout.provider.accountId } : null,
    returnReference: o.checkout.returnReference ?? null,
    expiresAt: o.checkout.expiresAt,
    canReturnUnpaid: !!o.checkout.canReturnUnpaid,
    endedBecause: o.checkout.endedBecause ?? null,
  },
  handled: o.handled?.outcome ?? null,
  saneUrl: `${webUrl}/orders/${encodeURIComponent(o.token)}`,
});

/**
 * The pages that wait for a payment ask about 50 times in 10 minutes (lib/poll.ts). A limit is per address, and an office
 * or a venue is one address: this lets 30 people there pay at the same time.
 */
const POLLS = 1_500;

/** Reads an order by its token, after ending its checkout with `end`. */
async function orderAction({ body, organization, deps, sane }: Act, { end = false }): Promise<Response> {
  const token = tokenOf(body.token);
  const r = await sane<SaneOrder>(end ? { method: 'POST', path: ['public', 'orders', token, 'end'] } : { path: ['public', 'orders', token] });
  if (!r.ok) return refused(r, 'pay');
  return r.data.organizationSlug === organization ? done({ order: orderView(r.data, settingsOf(deps).webUrl) }) : fail(404, 'We couldn’t find that order.');
}

const ACTIONS: Record<string, Action> = {
  register: {
    doing: 'register',
    limit: 20,
    run: ({ body, request, organization, sane }) =>
      answer(
        sane<Registration>({
          method: 'POST',
          path: ['public', 'events', organization, slugOf(body.event), 'registrations'],
          idempotencyKey: keyOf(request),
          body: {
            ticketTypeId: uuid(body.ticketTypeId),
            name: str(body.name, 120, 'Add your name.'),
            email: email(body.email),
            answers: answers(body.answers),
            friends: friends(body.friends),
            source: 'website',
          },
        }),
        'register',
        (r) => ({ registration: registered(r) }),
      ),
  },
  resend: {
    doing: 'ticket',
    limit: 5,
    run: ({ body, organization, sane }) =>
      answer(sane({ method: 'POST', path: ['public', 'events', organization, slugOf(body.event), 'ticket-resends'], body: { email: email(body.email) } }), 'ticket'),
  },
  'waiting-list': {
    doing: 'wait',
    limit: 20,
    run: ({ body, organization, sane }) =>
      answer(
        sane({
          method: 'POST',
          path: ['public', 'events', organization, slugOf(body.event), 'waiting-list'],
          body: { ticketTypeId: uuid(body.ticketTypeId), name: str(body.name, 120, 'Add your name.'), email: email(body.email), source: 'website' },
        }),
        'wait',
      ),
  },
  'waiting-list-take': {
    doing: 'place',
    limit: 20,
    run: ({ body, sane }) =>
      answer(sane<Registration>({ method: 'POST', path: ['public', 'waiting-list', tokenOf(body.token), 'take'] }), 'place', (r) => ({ registration: registered(r) })),
  },
  'waiting-list-leave': {
    doing: 'place',
    limit: 20,
    run: ({ body, sane }) => answer(sane({ method: 'POST', path: ['public', 'waiting-list', tokenOf(body.token), 'leave'] }), 'place'),
  },
  cancel: {
    doing: 'ticket',
    limit: 20,
    run: ({ body, sane }) => answer(sane({ method: 'POST', path: ['public', 'tickets', tokenOf(body.token), 'cancel'] }), 'ticket'),
  },
  answers: {
    doing: 'ticket',
    limit: 30,
    run: ({ body, sane }) => answer(sane({ method: 'PUT', path: ['public', 'tickets', tokenOf(body.token), 'answers'], body: { answers: answers(body.answers) } }), 'ticket'),
  },
  discount: {
    doing: 'order',
    limit: 60,
    run: ({ body, organization, sane }) => {
      const items = lines(body.lines);
      return answer(
        sane<{
          code: string;
          currency: string;
          totalAmountMinor: string;
          discountAmountMinor: string;
          lineItems: { ticketTypeId: string; unitPriceMinor: string; listPriceMinor: string }[];
        }>({
          method: 'POST',
          path: ['public', 'discount-code-checks'],
          body: {
            organizationSlug: organization,
            eventSlug: slugOf(body.event),
            code: code(body.code),
            currency: items[0]!.currency,
            lineItems: items.map(({ ticketTypeId, quantity }) => ({ ticketTypeId, quantity })),
          },
        }),
        'order',
        (d): { discount: DiscountCheck } => ({
          discount: {
            code: d.code,
            currency: d.currency,
            totalMinor: d.totalAmountMinor,
            discountMinor: d.discountAmountMinor,
            lines: d.lineItems.map(({ ticketTypeId, unitPriceMinor, listPriceMinor }) => ({ ticketTypeId, unitPriceMinor, listPriceMinor })),
          },
        }),
      );
    },
  },
  order: {
    doing: 'order',
    limit: 30,
    run: ({ body, request, organization, deps, sane }) => {
      const terms = body.terms as { buyerTerms?: unknown; privacyNotice?: unknown } | undefined;
      const version = (v: unknown) => str(v, 40, 'Reload the page and try again.');
      return answer(
        sane<SaneOrder>({
          method: 'POST',
          path: ['public', 'orders'],
          idempotencyKey: keyOf(request),
          body: {
            organizationSlug: organization,
            eventSlug: slugOf(body.event),
            buyer: { name: str(body.name, 120, 'Add your name.'), email: email(body.email) },
            lineItems: lines(body.lines),
            ...(body.code === undefined ? {} : { discountCode: code(body.code) }),
            terms: { buyerTerms: version(terms?.buyerTerms), privacyNotice: version(terms?.privacyNotice), agreedBy: 'reserving' },
            answers: answers(body.answers),
            source: 'website',
          },
        }),
        'order',
        (o) => ({ token: o.token, order: orderView(o, settingsOf(deps).webUrl) }),
      );
    },
  },
  'order-state': { doing: 'pay', limit: POLLS, run: (act) => orderAction(act, {}) },
  // Sane ends the checkout in the background, and leaves an order alone that is paid or being paid: the answer says how it stands now.
  'order-end': { doing: 'pay', limit: 30, run: (act) => orderAction(act, { end: true }) },
  checkout: {
    doing: 'pay',
    limit: POLLS,
    run: ({ body, sane }) =>
      answer(sane<{ status: string; state: string }>({ path: ['public', 'checkouts', tokenOf(body.reference)] }), 'pay', ({ status, state }) => ({
        checkout: { status, state },
      })),
  },
};

/** Who is signed in, and what this deploy offers to whoever is not. */
export async function ticketSession(request: Request, deps: TicketDeps = {}): Promise<TicketSession> {
  const env = envOf(deps);
  const signIn = !!env.BETTER_AUTH_SECRET && !!(env.DATABASE_URL || env.MEMBERSHIP_DB_URL);
  return { email: await signedInEmail(request, deps), signIn, withSane: signIn && saneLoginConfigured(env, settingsOf(deps)), tellsSane: !!env.SANE_API_KEY };
}

/** /api/tickets/<action> */
export async function ticketsApi(request: Request, action: string, deps: TicketDeps = {}): Promise<Response> {
  const { organization } = settingsOf(deps);
  if (!organization) return fail(404, NOT_HERE);
  if (action === 'session') return request.method === 'GET' ? done({ session: await ticketSession(request, deps) }) : methodNotAllowed('GET');
  const slug = action.match(/^events\/([^/]+)$/)?.[1];
  if (slug) return request.method === 'GET' ? getEvent(slug, organization, deps) : methodNotAllowed('GET');

  const act = Object.hasOwn(ACTIONS, action) ? ACTIONS[action] : undefined;
  if (!act) return fail(404, NOT_HERE);
  if (request.method !== 'POST') return methodNotAllowed('POST');
  if (!(request.headers.get('origin') && sameOrigin(request))) return fail(403, 'Refused: the request did not come from this site.');
  if (rateLimited(`tickets:${action}`, clientKey(request), act.limit, TEN_MINUTES))
    return fail(429, 'Too many tries from your connection. Wait a few minutes, then try again.', { code: 'rate_limited' });
  const body = await readJsonObject(request);
  if (!body) return fail(400, 'Reload the page and try again.');
  // As the other forms do: a bot reads success, and nothing is sent.
  if (isBot(body)) return done({ registration: { friends: [] } satisfies Registered });
  try {
    const visitor = await visitorOf(request, deps);
    return await act.run({ body, request, organization, deps, sane: (call) => callSane({ ...call, visitor }, deps) });
  } catch (cause) {
    if (cause instanceof BadInput) return fail(422, cause.message);
    console.error(`[tickets] ${action} failed:`, (cause as Error).name);
    return refused({ ok: false, status: 0, code: 'failed' }, act.doing);
  }
}
