import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeSane, KEY, ORG, type EventSeed } from '../../../e2e/fixtures/fake-sane.ts';
import type { LiveEvent, OrderView, Registered, TicketSession } from '../src/lib/tickets.ts';
import { pollDelay } from '../src/lib/poll.ts';
import { resetRateLimits } from '../src/server/rateLimit.ts';
import { loadCalendar, loadMyTickets, loadOrderOf, loadPlace, loadTicket, PRIVATE_HEADERS } from '../src/server/ticket-pages.ts';
import { resetLiveEvents, ticketsApi, type TicketDeps } from '../src/server/tickets.ts';

const SITE = 'https://zurichjs.test';
const settings = { apiUrl: 'https://api.sane.test', webUrl: 'https://sane.test', organization: ORG };
const starts = '2027-02-04T17:00:00.000Z';
const seed = (over: Partial<EventSeed> = {}): EventSeed => ({ slug: 'feb', title: 'February meetup', startsAt: starts, ...over });

beforeEach(() => {
  resetRateLimits();
  resetLiveEvents();
});

function site(seeds: EventSeed[], { opts, ...over }: TicketDeps & { opts?: Parameters<typeof fakeSane>[1] } = {}) {
  const sane = fakeSane(seeds, opts);
  const deps: TicketDeps = { settings, env: {}, fetch: sane.fetch, session: async () => null, ...over };
  const get = (path: string) => ticketsApi(new Request(`${SITE}/api/tickets/${path}`, { headers: { cookie: 'x=1' } }), path, deps);
  const post = (action: string, body: object, headers: Record<string, string> = {}) =>
    ticketsApi(
      new Request(`${SITE}/api/tickets/${action}`, {
        method: 'POST',
        headers: {
          origin: SITE,
          'content-type': 'application/json',
          'idempotency-key': crypto.randomUUID(),
          'x-nf-client-connection-ip': '203.0.113.7',
          cookie: 'x=1',
          ...headers,
        },
        body: JSON.stringify(body),
      }),
      action,
      deps,
    );
  const live = async (slug = 'feb') => ((await (await get(`events/${slug}`)).json()) as { event: LiveEvent }).event;
  return { sane, deps, get, post, live };
}
const body = async <T = { registration: Registered }>(res: Response) => (await res.json()) as T & { ok: boolean; error?: string; code?: string };
const ada = { event: 'feb', name: 'Ada Muster', email: 'ada@example.com' };
const page = (ip = '203.0.113.7') => new Request(`${SITE}/x`, { headers: { 'x-nf-client-connection-ip': ip } });

describe('the event, now', () => {
  it('answers seats and state, and keeps the answer for a moment', async () => {
    const s = site([seed({ types: [{ seats: 2 }] })]);
    const res = await s.get('events/feb');
    expect(res.headers.get('netlify-cdn-cache-control')).toContain('s-maxage=10');
    const { event } = await body<{ event: LiveEvent }>(res);
    expect(event).toMatchObject({
      slug: 'feb',
      state: 'open',
      needsAccount: false,
      paid: null,
      url: `https://sane.test/events/${ORG}/feb`,
      ticketTypes: [{ price: null, remaining: 2 }],
    });
    await s.get('events/feb');
    expect(s.sane.calls).toHaveLength(1);
  });

  it('says a priced event is open, with everything a buyer must read', async () => {
    const s = site([seed({ kind: 'workshop', types: [{ price: '4950', seats: 5 }] })]);
    const event = await s.live();
    expect(event).toMatchObject({ state: 'open', ticketTypes: [{ price: { amountMinor: '4950', currency: 'CHF' }, max: 5, availability: 'on_sale' }] });
    expect(event.paid).toMatchObject({
      seller: { name: 'Test Association', country: 'Switzerland' },
      terms: { buyerTerms: '2026-12-01', termsUrl: 'https://sane.test/legal/terms' },
      refundWords: expect.stringContaining('No refunds'),
    });
  });

  it('is not cached when Sane fails, and says so in words', async () => {
    const s = site([], { fetch: async () => Promise.reject(new TypeError('down')) });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await s.get('events/feb');
    expect(res.status).toBe(502);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect((await body(res)).error).toBe('We couldn’t reach the ticket service. Try again in a moment.');
  });

  it('says that the tickets cannot be loaded, never that registration is closed, when the terms cannot be read', async () => {
    const s = site([seed({ types: [{ price: '4950', seats: 5 }] })]);
    const ok = s.deps.fetch!;
    let down = true;
    s.deps.fetch = async (url, init) => (down && String(url).endsWith('/public/legal') ? new Response('no', { status: 503 }) : ok(url, init));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await s.get('events/feb');
    expect(res.status).toBe(502);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect((await body(res)).error).toBe('We can’t load the tickets for this event right now. Try again in a moment.');
    down = false;
    expect(await s.live()).toMatchObject({ state: 'open' });
  });

  it('only knows link names, and nothing at all without an organisation', async () => {
    const s = site([seed()]);
    for (const slug of ['..%2F..%2Forganizations', 'UPPER', 'x'.repeat(65)]) expect((await s.get(`events/${slug}`)).status).toBe(404);
    expect(s.sane.calls).toHaveLength(0);
    const off = site([seed()], { settings: { ...settings, organization: undefined } });
    expect((await off.get('events/feb')).status).toBe(404);
    expect((await off.post('register', ada)).status).toBe(404);
  });
});

describe('registering', () => {
  it('gives a ticket, and the same one again for the same attempt', async () => {
    const s = site([seed()]);
    const ticketTypeId = (await s.live()).ticketTypes[0]!.id;
    const key = { 'idempotency-key': crypto.randomUUID() };
    const first = await body(await s.post('register', { ...ada, ticketTypeId }, key));
    const again = await body(await s.post('register', { ...ada, ticketTypeId }, key));
    expect(first.registration.token).toMatch(/^ticket\./);
    expect(again.registration.token).toBe(first.registration.token);
    expect(s.sane.tickets.size).toBe(1);
  });

  it('brings friends and sends the answers', async () => {
    const s = site([seed({ friendsAllowed: 2, questions: [{ label: 'Diet', required: true }] })]);
    const { ticketTypes, questions } = await s.live();
    const answers = [{ questionId: questions[0]!.id, value: 'Vegan' }];
    const r = await body(await s.post('register', { ...ada, ticketTypeId: ticketTypes[0]!.id, answers, friends: [{ name: 'Bo', email: ' ', answers }] }));
    expect(r.registration.friends).toEqual([{ name: 'Bo', sentTo: 'ada@example.com' }]);
    const missing = await s.post('register', { ...ada, email: 'c@example.com', ticketTypeId: ticketTypes[0]!.id });
    expect(missing.status).toBe(422);
    expect((await body(missing)).error).toBe('Answer “Diet”.');
  });

  it('copes with a Sane that only says "check your email"', async () => {
    const s = site([seed()], { opts: { emailsOnly: true } });
    const ticketTypeId = (await s.live()).ticketTypes[0]!.id;
    expect((await body(await s.post('register', { ...ada, ticketTypeId }))).registration).toEqual({ friends: [] });
  });

  it.each([
    [{ state: 'closed' as const }, 'registration_closed', 'Registration is closed.'],
    [{ state: 'not_open_yet' as const }, 'registration_not_open', 'Registration is not open yet.'],
    [{ types: [{ seats: 0 }] }, 'sold_out', 'Every seat is taken now.'],
    [{ needsAccount: true }, 'account_needed', 'Sign in to get a ticket for this event.'],
  ])('says why not, in plain words: %o', async (over, code, error) => {
    const s = site([seed(over)]);
    const ticketTypeId = (await s.live()).ticketTypes[0]!.id;
    const got = await body(await s.post('register', { ...ada, ticketTypeId }));
    expect(got).toMatchObject({ ok: false, code, error });
  });

  it('tells someone who has a ticket already where it is', async () => {
    const s = site([seed()]);
    const ticketTypeId = (await s.live()).ticketTypes[0]!.id;
    await s.post('register', { ...ada, ticketTypeId });
    const res = await s.post('register', { ...ada, ticketTypeId });
    expect(res.status).toBe(409);
    expect((await body(res)).error).toBe('This email already has a ticket for this event. Look in your inbox, we’ve sent it to you.');
  });
});

describe('the door', () => {
  const type = '00000000-0000-4000-8000-000000000000';

  it('refuses a write from another site, a bot, and a visitor in a hurry', async () => {
    const s = site([seed()]);
    expect((await s.post('register', { ...ada, ticketTypeId: type }, { origin: 'https://evil.test' })).status).toBe(403);
    expect((await s.post('register', { ...ada, ticketTypeId: type, website_url: 'spam' })).status).toBe(200);
    expect(s.sane.calls).toHaveLength(0);
    for (let i = 0; i < 5; i++) await s.post('resend', ada);
    expect((await s.post('resend', ada)).status).toBe(429);
    expect((await s.post('resend', ada, { 'x-nf-client-connection-ip': '203.0.113.8' })).status).toBe(200);
  });

  it('checks a body before Sane sees it', async () => {
    const s = site([seed()]);
    for (const bad of [{ name: '' }, { email: 'nope' }, { ticketTypeId: 'x' }, { event: '../x' }, { friends: 'me' }, { answers: [{ questionId: 'x', value: 1 }] }])
      expect((await s.post('register', { ...ada, ticketTypeId: type, ...bad })).status).toBe(422);
    expect((await s.post('cancel', { token: '../../organizations' })).status).toBe(422);
    expect((await s.post('register', { ...ada, ticketTypeId: type }, { 'idempotency-key': 'short' })).status).toBe(422);
    expect(s.sane.calls).toHaveLength(0);
    expect((await s.post('constructor', {})).status).toBe(404);
  });

  it('says who the visitor is only with a key, and only from what the server knows', async () => {
    const ask = { ...ada, ticketTypeId: type, verifiedEmail: 'evil@example.com' };
    const spoof = { 'sane-visitor-address': '198.51.100.1', 'sane-verified-email': 'evil@example.com', authorization: 'Bearer stolen' };
    const session = async () => ({ id: '1', email: 'ada@example.com' });

    const without = site([seed()], { session });
    await without.post('register', ask, spoof);
    expect(without.sane.calls[0]!.headers).not.toHaveProperty('authorization');
    expect(without.sane.calls[0]!.headers).not.toHaveProperty('sane-visitor-address');
    expect(without.sane.calls[0]!.headers).not.toHaveProperty('sane-verified-email');

    const keyed = site([seed()], { session, env: { SANE_API_KEY: KEY } });
    await keyed.post('register', ask, spoof);
    expect(keyed.sane.calls[0]!.headers).toMatchObject({ authorization: `Bearer ${KEY}`, 'sane-visitor-address': '203.0.113.7', 'sane-verified-email': 'ada@example.com' });
    expect(keyed.sane.calls[0]!.body).not.toHaveProperty('verifiedEmail');

    const signedOut = site([seed()], { env: { SANE_API_KEY: KEY } });
    await signedOut.post('register', ask, { ...spoof, 'x-nf-client-connection-ip': 'not an address' });
    expect(signedOut.sane.calls[0]!.headers).not.toHaveProperty('sane-verified-email');
    expect(signedOut.sane.calls[0]!.headers).not.toHaveProperty('sane-visitor-address');
  });

  it('lets only the signed-in email through when an event needs an account', async () => {
    const s = site([seed({ needsAccount: true })], { env: { SANE_API_KEY: KEY }, session: async () => ({ id: '1', email: 'ada@example.com' }) });
    const ticketTypeId = (await s.live()).ticketTypes[0]!.id;
    expect((await body(await s.post('register', { ...ada, ticketTypeId, email: 'bo@example.com' }))).code).toBe('email_not_yours');
    expect((await s.post('register', { ...ada, ticketTypeId })).status).toBe(200);
  });

  it('never writes a token or an email to the log', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    log.mockClear();
    const s = site([], { env: { SANE_API_KEY: KEY }, fetch: async () => Promise.reject(new TypeError('https://api.sane.test/v1/public/tickets/secret-token')) });
    await s.post('cancel', { token: 'secret-token' });
    await loadTicket(page(), 'secret-token', s.deps);
    await loadMyTickets(page(), 'ada@example.com', s.deps);
    expect(log).toHaveBeenCalled();
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/secret-token|ada@/);
  });
});

describe('a ticket', () => {
  async function withTicket(over: Partial<EventSeed> = {}) {
    const s = site([seed({ friendsAllowed: 1, ...over })]);
    const { ticketTypes, questions } = await s.live();
    const answers = questions.map((q) => ({ questionId: q.id, value: 'Vegan' }));
    const r = await body(await s.post('register', { ...ada, ticketTypeId: ticketTypes[0]!.id, answers, friends: [{ name: 'Bo', email: 'bo@example.com', answers }] }));
    return { ...s, questions, token: r.registration.token! };
  }

  it('shows the ticket, its code and the friends, whose links stay on this site', async () => {
    const s = await withTicket({ questions: [{ label: 'Diet' }] });
    const t = await loadTicket(page(), s.token, s.deps);
    if (t.kind !== 'found') throw new Error(t.kind);
    expect(t.data).toMatchObject({ name: 'Ada Muster', cancelled: false, qr: expect.stringContaining('<svg'), answers: [{ value: 'Vegan' }], event: { slug: 'feb' } });
    expect(s.sane.tickets.get(t.data.friends[0]!.token!)?.name).toBe('Bo');
    expect(await loadCalendar(page(), s.token, s.deps)).toMatchObject({ kind: 'found', data: expect.stringContaining('BEGIN:VCALENDAR') });
  });

  it('changes answers and cancels', async () => {
    const s = await withTicket({ questions: [{ label: 'Diet' }] });
    expect((await s.post('answers', { token: s.token, answers: [{ questionId: s.questions[0]!.id, value: 'None' }] })).status).toBe(200);
    expect(s.sane.tickets.get(s.token)!.answers[0]!.value).toBe('None');
    expect((await s.post('cancel', { token: s.token })).status).toBe(200);
    const t = await loadTicket(page(), s.token, s.deps);
    expect(t).toMatchObject({ kind: 'found', data: { cancelled: true } });
    expect(t.kind === 'found' && t.data.qr).toBeUndefined();
  });

  it('is not there for a wrong link, another organisation, or a site without one; a broken Sane is something else', async () => {
    const s = await withTicket();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await loadTicket(page(), 'ticket.unknown', s.deps)).kind).toBe('missing');
    expect((await loadTicket(page(), s.token, { ...s.deps, settings: { ...settings, organization: 'other' } })).kind).toBe('missing');
    expect((await loadTicket(page(), s.token, { ...s.deps, settings: { ...settings, organization: undefined } })).kind).toBe('missing');
    expect((await loadTicket(page(), s.token, { ...s.deps, fetch: async () => new Response('no', { status: 503 }) })).kind).toBe('down');
  });

  it('is private wherever it is kept', () => {
    expect(PRIVATE_HEADERS).toMatchObject({
      'cache-control': 'private, no-store',
      'referrer-policy': 'no-referrer',
      'x-robots-tag': 'noindex, nofollow',
      'x-frame-options': 'DENY',
    });
  });
});

describe('the waiting list', () => {
  it('joins, takes the seat, and leaves', async () => {
    const s = site([seed({ types: [{ seats: 0 }], waitingListMode: 'timed' })]);
    const event = await s.live();
    expect(event).toMatchObject({ state: 'sold_out', waitingList: 'timed' });
    expect((await s.post('waiting-list', { ...ada, ticketTypeId: event.ticketTypes[0]!.id })).status).toBe(200);
    const token = [...s.sane.places.keys()][0]!;
    expect(await loadPlace(page(), token, s.deps)).toMatchObject({ kind: 'found', data: { entry: { status: 'waiting', place: 1 } } });
    expect((await body(await s.post('waiting-list-take', { token }))).code).toBe('no_seat_held');
    s.sane.offer(token);
    expect((await body(await s.post('waiting-list-take', { token }))).registration.token).toMatch(/^ticket\./);
    await s.post('waiting-list', { ...ada, email: 'c@example.com', ticketTypeId: event.ticketTypes[0]!.id });
    const other = [...s.sane.places.keys()][1]!;
    expect((await s.post('waiting-list-leave', { token: other })).status).toBe(200);
    expect(s.sane.places.get(other)!.status).toBe('left');
  });

  it('sends people to the seats when there are some', async () => {
    const s = site([seed()]);
    const ticketTypeId = (await s.live()).ticketTypes[0]!.id;
    expect((await body(await s.post('waiting-list', { ...ada, ticketTypeId }))).error).toContain('There are seats again');
  });
});

describe('my tickets', () => {
  const me = 'ada@example.com';

  it('lists what the verified email holds', async () => {
    const s = site([seed()], { env: { SANE_API_KEY: KEY } });
    const ticketTypeId = (await s.live()).ticketTypes[0]!.id;
    await s.post('register', { ...ada, ticketTypeId });
    await s.post('register', { ...ada, email: 'someone@example.com', ticketTypeId });
    const mine = await loadMyTickets(page(), me, s.deps);
    expect(mine).toMatchObject({ kind: 'list', tickets: [{ attendeeName: 'Ada Muster', eventSlug: 'feb' }] });
    expect(await loadMyTickets(page(), 'new@example.com', s.deps)).toEqual({ kind: 'list', tickets: [] });
  });

  it('finds the order of a bought ticket for whoever is signed in with its email, and for nobody else', async () => {
    const env = { SANE_API_KEY: KEY };
    const s = site([seed({ types: [{ price: '4950', seats: 5 }] })], { env, session: async () => ({ id: '1', email: me }) });
    const event = await s.live();
    const lines = [{ ticketTypeId: event.ticketTypes[0]!.id, quantity: 1, unitPriceMinor: '4950', currency: 'CHF' }];
    const { token } = await body<{ token: string }>(await s.post('order', { ...ada, lines, terms: event.paid!.terms }));
    s.sane.pay(token);
    const signedIn = new Request(`${SITE}/x`, { headers: { cookie: 'x=1' } });
    const t = await loadTicket(signedIn, [...s.sane.tickets.keys()][0]!, s.deps);
    if (t.kind !== 'found') throw new Error(t.kind);
    expect(t.data).toMatchObject({ paid: true, refundWords: expect.stringContaining('No refunds') });
    expect(await loadOrderOf(signedIn, t.data, s.deps)).toBe(token);
    expect(await loadOrderOf(page(), t.data, s.deps)).toBeNull();
    expect(await loadOrderOf(signedIn, t.data, { ...s.deps, session: async () => ({ id: '2', email: 'bo@example.com' }) })).toBeNull();
  });

  it('is "not available", never "no tickets", without a key or on a Sane that has no such list', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await loadMyTickets(page(), me, site([seed()]).deps)).kind).toBe('unavailable');
    expect((await loadMyTickets(page(), me, site([seed()], { env: { SANE_API_KEY: KEY }, opts: { noTicketList: true } }).deps)).kind).toBe('unavailable');
  });
});

describe('buying', () => {
  async function shop() {
    const s = site([seed({ kind: 'workshop', types: [{ price: '4950', seats: 5 }] })]);
    const event = await s.live();
    const line = { ticketTypeId: event.ticketTypes[0]!.id, quantity: 2, unitPriceMinor: '4950', currency: 'CHF' };
    const terms = { buyerTerms: event.paid!.terms.buyerTerms, privacyNotice: event.paid!.terms.privacyNotice };
    return { ...s, line, order: { ...ada, lines: [line], terms } };
  }

  it('places an order, opens the checkout, and has tickets once it is paid', async () => {
    const s = await shop();
    const { token, order } = await body<{ token: string; order: OrderView }>(await s.post('order', s.order));
    expect(order).toMatchObject({
      status: 'pending_payment',
      total: { amountMinor: '9900', currency: 'CHF' },
      checkout: { state: 'open', clientSecret: 'cs_test_secret', provider: { accountId: 'acct_fake' } },
    });
    const reference = order.checkout!.returnReference!;
    expect((await body<{ checkout: object }>(await s.post('checkout', { reference }))).checkout).toEqual({ status: 'pending_payment', state: 'open' });
    s.sane.pay(token);
    const paid = await body<{ order: OrderView }>(await s.post('order-state', { token }));
    expect(paid.order).toMatchObject({ status: 'paid', tickets: [{ name: 'Ada Muster' }, { name: 'Ada Muster' }] });
  });

  it('takes a discount code, and says when it knows none', async () => {
    const s = await shop();
    expect((await body<{ discount: object }>(await s.post('discount', { event: 'feb', code: 'FRIENDS', lines: [s.line] }))).discount).toMatchObject({
      totalMinor: '8900',
      discountMinor: '1000',
    });
    expect((await body(await s.post('discount', { event: 'feb', code: 'NOPE', lines: [s.line] }))).error).toBe('We don’t know this code. Check it and try again.');
    expect((await body<{ order: OrderView }>(await s.post('order', { ...s.order, code: 'FRIENDS' }))).order.total.amountMinor).toBe('8900');
  });

  it('names the new price when it changed, and gives the seats back when someone stops', async () => {
    const s = await shop();
    const changed = await body(await s.post('order', { ...s.order, lines: [{ ...s.line, unitPriceMinor: '3950' }] }));
    expect(changed.error).toBe('The price changed to CHF 49.50 while you were choosing. Nothing was charged.');
    const { token } = await body<{ token: string }>(await s.post('order', s.order));
    // Sane closes the checkout in the background: its answer is the order as it is, and the next one says it ended.
    const stopped = await body<{ order: OrderView }>(await s.post('order-end', { token }));
    expect(stopped.order).toMatchObject({ status: 'pending_payment', checkout: { state: 'open' } });
    const ended = await body<{ order: OrderView }>(await s.post('order-state', { token }));
    expect(ended.order).toMatchObject({ status: 'expired', checkout: { state: 'ended', endedBecause: 'closed' } });
  });

  it('answers the paid order when someone stops after paying', async () => {
    const s = await shop();
    const { token } = await body<{ token: string }>(await s.post('order', s.order));
    s.sane.pay(token);
    const stopped = await body<{ order: OrderView }>(await s.post('order-end', { token }));
    expect(stopped.order).toMatchObject({ status: 'paid', tickets: [{}, {}] });
  });

  it('claims nothing about money when an order cannot be read', async () => {
    const s = await shop();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    s.deps.fetch = async () => new Response('no', { status: 500 });
    for (const action of ['order-state', 'order-end'])
      expect((await body(await s.post(action, { token: 'order.some-token' }))).error).toMatch(/^We couldn’t reach your order right now/);
  });

  it('lets a room full of people behind one address wait for their payments', async () => {
    // What one page asks in 10 minutes, twice as many people as an office usually has buying at once.
    let questions = 0;
    for (let at = 0; at < 10 * 60_000; at += pollDelay(questions++));
    const buyers = 20;
    const s = await shop();
    const { token } = await body<{ token: string }>(await s.post('order', s.order));
    let refusals = 0;
    for (let i = 0; i < questions * buyers; i++) if ((await s.post('order-state', { token })).status === 429) refusals++;
    expect(refusals).toBe(0);
  });
});

describe('the session', () => {
  it('says who is signed in and what the deploy offers', async () => {
    const env = { BETTER_AUTH_SECRET: 'x'.repeat(32), DATABASE_URL: 'postgres://x', SANE_CLIENT_ID: 'id', SANE_CLIENT_SECRET: 'secret' };
    const s = site([], { env, session: async () => ({ id: '1', email: 'ada@example.com' }) });
    expect((await body<{ session: TicketSession }>(await s.get('session'))).session).toEqual({ email: 'ada@example.com', signIn: true, withSane: true, tellsSane: false });
    expect((await body<{ session: TicketSession }>(await site([]).get('session'))).session).toEqual({ email: null, signIn: false, withSane: false, tellsSane: false });
    expect((await body<{ session: TicketSession }>(await site([], { env: { SANE_API_KEY: KEY } }).get('session'))).session.tellsSane).toBe(true);
  });
});
