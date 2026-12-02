/**
 * The invoices and the card on the sponsorship page, through the handlers, on the in-memory stores
 * with Stripe faked at fetch. Any call that is not a GET fails the test, except the portal's.
 */
import { memoryFeeStore, memoryStore, type FeeStore, type NewSponsor, type SponsorStore } from '@zurichjs/sponsorship';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { handleSponsorCard } from '../src/pages/api/sponsorship/card.ts';
import { handleSponsorInvoiceFile } from '../src/pages/api/sponsorship/invoices/[id].ts';
import { handleSponsorInvoices } from '../src/pages/api/sponsorship/invoices/index.ts';
import { handleSponsorPayments } from '../src/pages/api/membership/admin/sponsors/[id]/payments.ts';
import { handleSponsorPortal } from '../src/pages/api/sponsorship/portal.ts';
import { resetRateLimits } from '../src/server/rateLimit.ts';
import type { InvoiceList } from '../src/server/sponsor-invoices.ts';
import { processSponsorEvent } from '../src/server/sponsor-webhook.ts';
import { asAdmin, env, newSponsor, NOW, pdf, post, unix, world } from './sponsor-faults.ts';

const SOURCE = 'zurichjs.com/partners';
const RAFFLE = 'zurichjs.com/partners/raffle';
const BOARD = { kind: 'board', id: 'admin' } as const;
const user = { id: 'user-grace', email: 'grace@acme.example' };

/** Stripe's own objects, as GET answers them. */
function stripe() {
  const invoices: Record<string, any>[] = [];
  const sessions = new Map<string, Record<string, any>>();
  const charges: Record<string, any>[] = [];
  const subscriptions = new Map<string, unknown>();
  const files = new Map<string, () => Response>();
  const calls: string[] = [];
  const posts: URLSearchParams[] = [];
  let down: RegExp | null = null;
  /** Invoices Stripe's search does not know yet. */
  const unsearchable = new Set<string>();
  const missing = () => new Response('{"error":{"code":"resource_missing","message":"No such object"}}', { status: 404 });
  const page = (all: Record<string, any>[], q: URLSearchParams, base: object = {}) => {
    const after = q.get('starting_after') ?? q.get('page');
    const from = after ? all.findIndex((x) => x.id === after) + 1 : 0;
    const data = all.slice(from, from + Number(q.get('limit') ?? 10));
    const has_more = from + data.length < all.length;
    return Response.json({ data, has_more, ...base, ...(has_more && 'next_page' in base ? { next_page: data.at(-1)!.id } : {}) });
  };
  const f = (async (url: string, init: RequestInit = {}) => {
    const u = new URL(url);
    if (u.host !== 'api.stripe.com') {
      calls.push(`file ${u.host}`);
      expect([...new Headers(init.headers).keys()], 'neither key nor cookie goes to a file host').toEqual([]);
      expect(init.redirect).toBe('manual');
      return (files.get(url) ?? (() => new Response('gone', { status: 404 })))();
    }
    const path = u.pathname.replace('/v1/', '');
    const q = u.searchParams;
    const method = init.method ?? 'GET';
    calls.push(`${method} ${path}`);
    if (down?.test(path)) return new Response('{"error":{"message":"Stripe is down"}}', { status: 503 });
    if (method === 'POST' && path === 'billing_portal/sessions') {
      posts.push(new URLSearchParams(String(init.body)));
      return Response.json({ url: 'https://billing.stripe.com/p/session/1' });
    }
    if (method !== 'GET') throw new Error(`wrote to Stripe: ${method} ${path}`);
    const [kind, id] = path.split('/');
    if (path === 'invoices')
      return page(
        invoices.filter((i) => i.customer === q.get('customer') && i.status === q.get('status')),
        q,
      );
    if (path === 'invoices/search') {
      const sponsorId = /metadata\['sponsorId'\]:'([^']+)'/.exec(q.get('query')!)![1];
      return page(
        invoices.filter((i) => i.metadata?.sponsorId === sponsorId && i.status === 'paid' && !unsearchable.has(i.id)),
        q,
        { next_page: null },
      );
    }
    if (kind === 'invoices') return Response.json(invoices.find((i) => i.id === id) ?? null, { status: 200 });
    if (path === 'charges')
      return page(
        charges.filter((c) => c.customer === q.get('customer')),
        q,
      );
    if (kind === 'payment_intents') {
      const c = charges.find((x) => x.payment_intent === id);
      return c ? Response.json({ id, latest_charge: c }) : missing();
    }
    if (kind === 'checkout') {
      const s = sessions.get(path.split('/')[2]!);
      return s ? Response.json({ ...s, invoice: invoices.find((i) => i.id === s.invoice) ?? null }) : missing();
    }
    if (kind === 'subscriptions') return subscriptions.has(id!) ? Response.json(subscriptions.get(id!)) : missing();
    throw new Error(`unexpected ${method} ${path}`);
  }) as unknown as typeof fetch;

  let n = 0;
  const invoice = (over: Record<string, any> = {}) => {
    const id = over.id ?? `in_${++n}`;
    const i = {
      id,
      status: 'paid',
      number: `ZJS-000${n}`,
      created: unix('2026-11-18T10:00:00Z'),
      currency: 'chf',
      total: 50000,
      description: 'Sponsorship of one meetup',
      customer: 'cus_a',
      invoice_pdf: `https://pay.stripe.com/invoice/${id}/pdf`,
      metadata: {},
      payments: { data: [{ status: 'paid', payment: { payment_intent: `pi_${id}` } }] },
      ...over,
    };
    invoices.push(i);
    charges.push({
      id: `ch_${id}`,
      status: 'succeeded',
      customer: i.customer,
      payment_intent: `pi_${id}`,
      created: i.created,
      amount: i.total,
      amount_refunded: 0,
      payment_method_details: { type: 'card', card: { brand: 'visa', last4: '4242' } },
    });
    files.set(`https://pay.stripe.com/invoice/${id}/pdf`, () => new Response(pdf(), { headers: { 'content-type': 'application/pdf' } }));
    return i;
  };
  const charge = (i: { id: string }) => charges.find((c) => c.payment_intent === `pi_${i.id}`)!;
  return { f, invoices, sessions, charges, charge, subscriptions, files, calls, posts, invoice, unsearchable, breakOn: (re: RegExp | null) => (down = re) };
}

let api: ReturnType<typeof stripe>;
let store: SponsorStore;
let fees: FeeStore;
const deps = (over = {}) => ({ env, store, fees, fetch: api.f, session: async () => user, now: () => NOW, ...over });
const get = (path: string) => new Request(`https://zurichjs.com${path}`);
const list = async (over = {}) => {
  const r = await handleSponsorInvoices(get('/api/sponsorship/invoices'), deps(over));
  return { status: r.status, headers: r.headers, body: (await r.json()) as InvoiceList & { error?: string } };
};
const file = (id: string, over = {}) => handleSponsorInvoiceFile(get(`/api/sponsorship/invoices/${id}`), id, deps(over));
const card = async () => ((await (await handleSponsorCard(get('/api/sponsorship/card'), deps())).json()) as { card: unknown }).card;

const once: Partial<NewSponsor> = { cycle: 'once', status: 'active', startedAt: '2026-11-18', paidUntil: '2026-12-10' };
async function sponsor(over: Partial<NewSponsor> = once, email = user.email) {
  const { sponsor: s, contact } = await store.create(newSponsor(over), { email, name: 'Grace Hopper', role: 'primary', addedBy: 'board' }, BOARD);
  if (email === user.email) await store.linkContact(contact.id, user.id);
  return s.id;
}
const meta = (sponsorId: string, over = {}) => ({ source: SOURCE, sponsorId, ...over });
/** A payment the webhook recorded (quote_payments). */
const recorded = (sponsorId: string, sessionId: string, paymentIntentId: string | null, over = {}) =>
  fees.settlePayment({
    sponsorId,
    sessionId,
    paymentIntentId,
    subject: 'sponsorship',
    subjectId: null,
    quoteId: null,
    currency: 'chf',
    amountMinor: 50000,
    paymentLinkId: 'plink_b',
    ...over,
  });

beforeEach(() => {
  resetRateLimits();
  api = stripe();
  store = memoryStore({ now: () => NOW });
  fees = memoryFeeStore({ now: () => NOW });
});

describe('an invoice of a payment link: the sponsor has Stripe customer A, the link made customer B', () => {
  /** A is on the row, from a Checkout that was never paid. The invoice is B's. */
  async function linkPaid(over: Partial<NewSponsor> = once) {
    const id = await sponsor(over);
    await store.linkStripe(id, { customerId: 'cus_a' }, BOARD);
    const i = api.invoice({ customer: 'cus_b', metadata: meta(id) });
    api.sessions.set('cs_link', {
      id: 'cs_link',
      created: i.created,
      payment_status: 'paid',
      payment_intent: `pi_${i.id}`,
      metadata: meta(id),
      invoice: i.id,
      amount_total: 50000,
      currency: 'chf',
    });
    return { id, i };
  }
  const listedAndDownloads = async (i: { id: string; number: string }) => {
    expect((await list()).body.invoices).toMatchObject([
      { id: i.id, number: i.number, kind: 'invoice', file: 'pdf', amount: 'CHF 500.00', date: '2026-11-18', what: 'Sponsorship of one meetup', refunded: null },
    ]);
    const r = await file(i.id);
    expect(r.status).toBe(200);
    expect(Object.fromEntries(r.headers)).toMatchObject({
      'content-type': 'application/pdf',
      'content-disposition': `attachment; filename="ZurichJS-invoice-${i.number}.pdf"`,
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
    });
    expect(new Uint8Array(await r.arrayBuffer())).toEqual(pdf());
    expect(await card()).toEqual({ kind: 'paid', brand: 'Visa', last4: '4242', on: '18th November 2026' });
    expect(JSON.stringify((await list()).body)).not.toMatch(/cus_|pi_|stripe\.com/);
  };

  it('found by the metadata our payment link put on it', async () => {
    const { i } = await linkPaid();
    await listedAndDownloads(i);
    expect(api.calls).not.toContain('GET checkout/sessions/cs_link');
  });

  it('downloads what the list showed although search misses it again, and never someone else’s', async () => {
    const { i } = await linkPaid();
    expect((await list()).body.invoices).toHaveLength(1);
    const theirs = api.invoice({ customer: 'cus_c', metadata: meta('another-sponsor') });
    for (const x of [i, theirs]) api.unsearchable.add(x.id);
    expect((await file(i.id)).status).toBe(200);
    expect((await file(theirs.id)).status).toBe(404);
  });

  it('found through the session recorded with the payment, while search is behind', async () => {
    const { id, i } = await linkPaid();
    api.unsearchable.add(i.id);
    await recorded(id, 'cs_link', `pi_${i.id}`);
    await listedAndDownloads(i);
  });

  it('a payment from before quotes: found through the session of the activation', async () => {
    const { id, i } = await linkPaid({ ...once, status: 'pending' });
    api.unsearchable.add(i.id);
    await store.transition(id, { from: 'pending', to: 'active', actor: { kind: 'stripe', id: 'evt_1' }, payload: { session: 'cs_link', invoice: i.id } });
    await listedAndDownloads(i);
  });

  it('an activation that kept nothing: found by metadata alone', async () => {
    const { id, i } = await linkPaid({ ...once, status: 'pending' });
    await store.transition(id, { from: 'pending', to: 'active', actor: { kind: 'stripe', id: 'evt_1' } });
    await listedAndDownloads(i);
  });

  it('activated by the webhook, then by hand: each finds it', async () => {
    for (const by of ['webhook', 'board'] as const) {
      api = stripe();
      store = memoryStore({ now: () => NOW });
      fees = memoryFeeStore({ now: () => NOW });
      const { id, i } = await linkPaid({ ...once, status: 'pending', startedAt: null, paidUntil: null });
      await store.setMeetups(id, [{ eventId: 'dec', title: 'December meetup', date: '2026-12-09' }], BOARD);
      api.unsearchable.add(i.id);
      const w = world();
      const rest = { env, fetch: w.f, slack: w.slack, now: NOW.getTime(), log: () => undefined };
      // By hand: the payment waits for review (it names an offer that does not exist), and the board accepts it.
      const object = {
        id: 'cs_link',
        mode: 'payment',
        payment_status: 'paid',
        payment_intent: `pi_${i.id}`,
        payment_link: 'plink_b',
        invoice: i.id,
        customer: 'cus_b',
        currency: 'chf',
        amount_total: 50000,
        metadata: meta(id, by === 'board' ? { quoteId: 'gone' } : {}),
      };
      const event = { id: 'evt_1', type: 'checkout.session.completed', created: unix('2026-11-18T10:00:00Z'), data: { object } };
      const hook = await processSponsorEvent(event as never, { ...rest, store, fees });
      if (by === 'webhook') expect([hook.status, (await store.get(id))!.status]).toEqual([200, 'active']);
      else {
        expect((await store.get(id))!.status).toBe('pending');
        const r = await handleSponsorPayments(asAdmin('/x', { action: 'accept', sessionId: 'cs_link' }), id, { ...rest, store, fees });
        expect([r.status, (await store.get(id))!.status]).toEqual([200, 'active']);
      }
      expect((await store.get(id))!.stripeCustomerId).toBe('cus_a');
      await listedAndDownloads(i);
    }
  });

  it('a transfer the board recorded by hand for a payment that came by card: the card and the invoice still show', async () => {
    const { i } = await linkPaid({ ...once, paymentMode: 'manual' });
    await listedAndDownloads(i);
  });
});

describe('ownership', () => {
  it('another sponsor’s invoice, a guessed id and an address in the id are all a 404, and fetch no file', async () => {
    const mine = await sponsor();
    const other = await sponsor(once, 'bob@bolt.example');
    await store.linkStripe(mine, { customerId: 'cus_a' }, BOARD);
    await store.linkStripe(other, { customerId: 'cus_o' }, BOARD);
    const theirs = api.invoice({ customer: 'cus_o', metadata: meta(other) });
    const plain = api.invoice({ customer: 'cus_o' });
    expect((await list()).body.invoices).toEqual([]);
    for (const id of [theirs.id, plain.id, 'in_guess', 'cs_guess', 'https://evil.example/x.pdf', '../charges', '']) expect((await file(id)).status).toBe(404);
    expect(api.calls.filter((c) => c.startsWith('file'))).toEqual([]);
  });

  it('a recorded session, an activation or a customer whose metadata names someone else is not listed', async () => {
    const mine = await sponsor({ ...once, status: 'pending' });
    await store.linkStripe(mine, { customerId: 'cus_a' }, BOARD);
    const foreign = api.invoice({ customer: 'cus_x', metadata: meta('someone-else') });
    const bare = api.invoice({ customer: 'cus_y' });
    const session = (id: string, invoice: string, metadata: object) =>
      api.sessions.set(id, { id, created: 1, payment_status: 'paid', payment_intent: `pi_${invoice}`, metadata, invoice });
    session('cs_foreign', foreign.id, meta('someone-else'));
    session('cs_mixed', foreign.id, meta(mine));
    session('cs_bare', bare.id, {});
    session('cs_member', bare.id, { source: 'zurichjs.com/membership', sponsorId: mine });
    for (const id of ['cs_foreign', 'cs_mixed', 'cs_bare', 'cs_member', 'cs_unknown']) await recorded(mine, id, null);
    await store.transition(mine, { from: 'pending', to: 'active', actor: { kind: 'stripe', id: 'evt_1' }, payload: { session: 'cs_foreign', invoice: foreign.id } });
    api.invoice({ customer: 'cus_a', metadata: meta('someone-else') });
    api.invoice({ customer: 'cus_a', metadata: { source: 'zurichjs.com/donate' } });
    api.invoice({ customer: 'cus_z', metadata: { source: 'zurichjs.com/donate', sponsorId: mine } });
    expect((await list()).body.invoices).toEqual([]);
  });

  it('signed out, on no sponsorship, and invited but not joined see nothing; a colleague and an ended sponsorship keep access', async () => {
    expect((await handleSponsorInvoices(get('/x'), deps({ session: async () => null }))).status).toBe(401);
    expect(await list()).toMatchObject({ status: 403, body: { error: 'Only the people on a sponsorship can see this. Ask a colleague, or write to us.' } });
    const id = await sponsor();
    await store.linkStripe(id, { customerId: 'cus_a' }, BOARD);
    const i = api.invoice();
    await store.addContact(id, { email: 'pat@acme.example', name: 'Pat', role: 'other', addedBy: 'sponsor' }, BOARD);
    const pat = { session: async () => ({ id: 'user-pat', email: 'pat@acme.example' }) };
    expect([(await list(pat)).status, (await file(i.id, pat)).status]).toEqual([403, 403]);
    await store.addContact(id, { email: 'bob@acme.example', name: 'Bob', role: 'other' }, BOARD);
    const bob = { session: async () => ({ id: 'user-bob', email: 'bob@acme.example' }) };
    await store.transition(id, { from: 'active', to: 'ended', actor: BOARD, reason: 'terminated' });
    for (const who of [bob, {}]) expect([(await list(who)).body.invoices.length, (await file(i.id, who)).status]).toEqual([1, 200]);
  });
});

describe('what is listed', () => {
  it('paid ones only: draft, open, void and uncollectible invoices and a trial’s empty one are neither listed nor downloaded', async () => {
    const id = await sponsor();
    await store.linkStripe(id, { customerId: 'cus_a' }, BOARD);
    const hidden = ['draft', 'open', 'void', 'uncollectible'].map((status) => api.invoice({ status, metadata: meta(id) }));
    hidden.push(api.invoice({ total: 0 }));
    api.sessions.set('cs_void', { id: 'cs_void', created: 1, payment_status: 'paid', payment_intent: 'pi_v', metadata: meta(id), invoice: hidden[2]!.id });
    await recorded(id, 'cs_void', 'pi_v');
    const shown = api.invoice();
    expect((await list()).body.invoices.map((x) => x.id)).toEqual([shown.id]);
    for (const i of hidden) expect((await file(i.id)).status).toBe(404);
  });

  it('newest first, each once, with raffles; a subscription says its plan and term', async () => {
    const id = await sponsor({ status: 'active', startedAt: '2026-11-18', paidUntil: '2027-02-18' });
    await store.linkStripe(id, { customerId: 'cus_a', subscriptionId: 'sub_a' }, BOARD);
    api.invoice({
      id: 'in_sub',
      description: null,
      parent: { subscription_details: { metadata: meta(id) } },
      lines: {
        data: [
          {
            amount: 2000,
            description: '1 × Payment processing fee (at CHF 20.00 / every 3 months)',
            period: { start: unix('2026-11-18T00:00:00Z'), end: unix('2027-02-18T00:00:00Z') },
          },
          {
            amount: 84000,
            description: '1 × ZurichJS sponsorship: Community Friend (at CHF 840.00 / every 3 months)',
            period: { start: unix('2026-11-18T12:00:00Z'), end: unix('2027-02-18T12:00:00Z') },
          },
        ],
      },
    });
    const raffle = api.invoice({
      id: 'in_raffle',
      customer: 'cus_r',
      created: unix('2026-11-20T10:00:00Z'),
      description: 'Raffle add-on: Keyboard, December meetup',
      metadata: { source: RAFFLE, sponsorId: id, raffleId: 'r-1' },
    });
    api.sessions.set('cs_raffle', { id: 'cs_raffle', created: 1, payment_status: 'paid', payment_intent: 'pi_in_raffle', metadata: raffle.metadata, invoice: raffle.id });
    await recorded(id, 'cs_raffle', null, { subject: 'raffle', subjectId: 'r-1' });
    expect((await list()).body.invoices.map((x) => [x.id, x.what])).toEqual([
      ['in_raffle', 'Raffle add-on: Keyboard, December meetup'],
      ['in_sub', 'Community Friend, 18th November 2026 to 17th February 2027'],
    ]);
  });

  it('refunds and credit notes show, on the customer and on a payment link', async () => {
    const id = await sponsor();
    await store.linkStripe(id, { customerId: 'cus_a' }, BOARD);
    api.charge(api.invoice({ id: 'in_part', created: 3 })).amount_refunded = 12000;
    api.charge(api.invoice({ id: 'in_full', created: 2, customer: 'cus_b', metadata: meta(id) })).amount_refunded = 50000;
    api.invoice({ id: 'in_credit', created: 1, post_payment_credit_notes_amount: 10000 });
    expect((await list()).body.invoices).toMatchObject([
      { id: 'in_part', refunded: 'CHF 120.00', fullyRefunded: false, credited: null },
      { id: 'in_full', refunded: 'CHF 500.00', fullyRefunded: true },
      { id: 'in_credit', refunded: null, credited: 'CHF 100.00' },
    ]);
  });

  it('reads every page, up to a limit it says', async () => {
    const id = await sponsor();
    await store.linkStripe(id, { customerId: 'cus_a' }, BOARD);
    for (let i = 0; i < 230; i++) api.invoice();
    expect((await list()).body).toMatchObject({ more: false, invoices: { length: 230 } });
    for (let i = 0; i < 400; i++) api.invoice();
    api.calls.length = 0;
    expect((await list()).body).toMatchObject({ more: true, invoices: { length: 500 } });
    expect(api.calls.filter((c) => c === 'GET invoices').length).toBe(5);
    expect(api.calls.length).toBeLessThan(60);
  });

  it('a sponsor with nothing in Stripe needs no Stripe', async () => {
    await sponsor({ ...once, paymentMode: 'manual' });
    api.breakOn(/./);
    expect((await list()).body).toMatchObject({ invoices: [], more: false });
    expect(await card()).toEqual({ kind: 'transfer' });
    expect(api.calls).toEqual([]);
  });
});

describe('a payment without an invoice', () => {
  async function noInvoice(receipt_url: string | null) {
    const id = await sponsor();
    api.sessions.set('cs_old', {
      id: 'cs_old',
      created: unix('2026-11-18T10:00:00Z'),
      payment_status: 'paid',
      payment_intent: 'pi_old',
      metadata: meta(id),
      invoice: null,
      amount_total: 50000,
      currency: 'chf',
    });
    api.charges.push({ id: 'ch_old', status: 'succeeded', customer: 'cus_b', payment_intent: 'pi_old', created: 1, amount: 50000, amount_refunded: 0, receipt_url });
    await recorded(id, 'cs_old', 'pi_old');
  }

  it('offers Stripe’s receipt', async () => {
    await noInvoice('https://pay.stripe.com/receipts/payment/1');
    const { body } = await list();
    expect(body.invoices).toMatchObject([{ id: 'cs_old', kind: 'receipt', file: 'receipt', number: null, what: 'ZurichJS sponsorship', amount: 'CHF 500.00' }]);
    expect(JSON.stringify(body)).not.toContain('stripe.com');
    const r = await file('cs_old');
    expect([r.status, await r.json()]).toEqual([200, { ok: true, receiptUrl: 'https://pay.stripe.com/receipts/payment/1' }]);
  });

  it('says so when there is none, and never sends anyone off Stripe', async () => {
    await noInvoice(null);
    expect((await list()).body.invoices).toMatchObject([{ kind: 'receipt', file: null }]);
    expect((await file('cs_old')).status).toBe(404);
    api.charges[0]!.receipt_url = 'https://stripe.com.evil.example/r';
    vi.spyOn(console, 'error').mockImplementationOnce(() => undefined);
    expect((await file('cs_old')).status).toBe(502);
  });
});

describe('when the file or Stripe fails', () => {
  const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => undefined);

  it('Stripe down: the list and the card say so and can be tried again', async () => {
    const id = await sponsor();
    await store.linkStripe(id, { customerId: 'cus_a' }, BOARD);
    const i = api.invoice();
    const error = quiet();
    for (const part of [/^invoices$/, /search/, /^charges/]) {
      api.breakOn(part);
      expect(await list()).toMatchObject({ status: 502, body: { error: expect.stringMatching(/^We couldn’t load your invoices right now\. Try again/) } });
    }
    api.breakOn(/./);
    expect((await file(i.id)).status).toBe(502);
    expect((await handleSponsorCard(get('/x'), deps())).status).toBe(502);
    expect((await list({ env: { ...env, STRIPE_SECRET_KEY: '' } })).status).toBe(503);
    // The log of a failure holds no card.
    expect(JSON.stringify(error.mock.calls)).not.toContain('4242');
    error.mockRestore();
    api.breakOn(null);
    expect((await list()).body.invoices).toHaveLength(1);
  });

  it('an invoice whose PDF is not ready is listed without a download', async () => {
    const id = await sponsor();
    await store.linkStripe(id, { customerId: 'cus_a' }, BOARD);
    const i = api.invoice({ invoice_pdf: null });
    expect((await list()).body.invoices).toMatchObject([{ id: i.id, file: null }]);
    const r = await file(i.id);
    expect([r.status, ((await r.json()) as { error: string }).error]).toEqual([409, 'The PDF of this invoice is not ready yet. Try again in a few minutes.']);
  });

  it('only a PDF from Stripe is ever sent on', async () => {
    const id = await sponsor();
    await store.linkStripe(id, { customerId: 'cus_a' }, BOARD);
    const i = api.invoice();
    const at = i.invoice_pdf as string;
    const error = quiet();
    const answers: [string, () => Response][] = [
      ['an error', () => new Response('no', { status: 500 })],
      ['a page', () => new Response('<html>expired</html>')],
      ['too much', () => new Response(new Uint8Array(6 * 1024 * 1024))],
      ...[
        'http://files.example/x.pdf',
        'https://files.example:8443/x.pdf',
        'https://u:p@files.example/x.pdf',
        'https://10.0.0.1/x.pdf',
        'https://2130706433/x.pdf',
        'https://0x7f.1/x.pdf',
        'https://169.254.169.254./x.pdf',
        'https://[::1]/x.pdf',
        'https://localhost/x.pdf',
        'https://localhost./x.pdf',
        'https://a.localhost/x.pdf',
        'file:///etc/passwd',
      ].map((location): [string, () => Response] => [location, () => new Response(null, { status: 302, headers: { location } })]),
      ['a loop', () => new Response(null, { status: 302, headers: { location: at } })],
    ];
    for (const [what, answer] of answers) {
      api.files.set(at, answer);
      expect((await file(i.id)).status, what).toBe(502);
    }
    expect(api.calls.filter((c) => c.startsWith('file') && c !== 'file pay.stripe.com')).toEqual([]);
    for (const url of [
      'https://evil.example/x.pdf',
      'http://pay.stripe.com/x',
      'https://pay.stripe.com:8443/x',
      'https://u:p@pay.stripe.com/x',
      'https://evilstripe.com/x',
      'nonsense',
    ]) {
      i.invoice_pdf = url;
      expect((await file(i.id)).status, url).toBe(502);
    }
    error.mockRestore();
    i.invoice_pdf = at;
    // A call that fails names its address; ours opens without a sign-in, so the log does not.
    const logged = quiet();
    api.files.set(at, () => {
      throw new Error(`time budget ran out during ${at}`);
    });
    expect((await file(i.id)).status).toBe(502);
    expect(JSON.stringify(logged.mock.calls.map((c) => c.map(String)))).not.toContain(`/invoice/${i.id}`);
    expect(logged.mock.calls.flat().map(String).join(' ')).toContain('could not be read');
    logged.mockRestore();
    // As Stripe answers it: a redirect to its storage, which names no PDF type.
    const storage = 'https://stripe-upload-api.s3.us-west-1.amazonaws.com/x?sig=1';
    api.files.set(at, () => new Response(null, { status: 302, headers: { location: storage } }));
    api.files.set(storage, () => new Response(pdf(), { headers: { 'content-type': 'application/octet-stream' } }));
    api.calls.length = 0;
    const r = await file(i.id);
    expect([r.status, r.headers.get('content-type')]).toEqual([200, 'application/pdf']);
    expect(new Uint8Array(await r.arrayBuffer())).toEqual(pdf());
    expect(api.calls.filter((c) => c.startsWith('file'))).toEqual(['file pay.stripe.com', 'file stripe-upload-api.s3.us-west-1.amazonaws.com']);
    api.files.set(storage, () => new Response('<Error>AccessDenied</Error>'));
    const again = quiet();
    expect((await file(i.id)).status).toBe(502);
    again.mockRestore();
    // Four addresses at most.
    const hop = (n: number) => `https://hop-${n}.example/x`;
    const chain = (length: number) => {
      api.files.set(at, () => new Response(null, { status: 302, headers: { location: hop(1) } }));
      for (let n = 1; n < length; n++)
        api.files.set(hop(n), () => (n === length - 1 ? new Response(pdf()) : new Response(null, { status: 302, headers: { location: hop(n + 1) } })));
    };
    chain(4);
    expect((await file(i.id)).status).toBe(200);
    chain(5);
    const last = quiet();
    expect((await file(i.id)).status).toBe(502);
    last.mockRestore();
  });

  it('is rate limited per person', async () => {
    const id = await sponsor();
    await store.linkStripe(id, { customerId: 'cus_a' }, BOARD);
    for (let i = 0; i < 60; i++) await list();
    expect((await list()).status).toBe(429);
    for (let i = 0; i < 60; i++) await file('in_x');
    expect((await file('in_x')).status).toBe(429);
  });
});

describe('the card', () => {
  const pm = (last4: string) => ({ type: 'card', card: { brand: 'mastercard', last4, exp_month: 8, exp_year: 2028 } });
  async function recurring() {
    const id = await sponsor({ status: 'active', startedAt: '2026-11-18', paidUntil: '2027-02-18' });
    await store.linkStripe(id, { customerId: 'cus_a', subscriptionId: 'sub_a' }, BOARD);
    return id;
  }

  it('the next renewal’s: the subscription’s own, then the customer’s, then unknown', async () => {
    await recurring();
    const customer = { invoice_settings: { default_payment_method: pm('1111') } };
    api.subscriptions.set('sub_a', { default_payment_method: pm('2222'), customer });
    expect(await card()).toEqual({ kind: 'renewal', brand: 'Mastercard', last4: '2222', expires: '08/2028' });
    api.subscriptions.set('sub_a', { default_payment_method: null, customer });
    expect(await card()).toMatchObject({ last4: '1111' });
    api.subscriptions.set('sub_a', { default_payment_method: null, customer: { invoice_settings: {} } });
    expect(await card()).toEqual({ kind: 'unknown' });
  });

  it('“Change your card” opens Stripe’s page for a new card, or the portal when the subscription holds its own', async () => {
    await recurring();
    const open = async (body: object) => {
      api.posts.length = 0;
      const r = await handleSponsorPortal(post('/api/sponsorship/portal', body), deps());
      expect(r.status).toBe(200);
      return api.posts[0]!.get('flow_data[type]');
    };
    api.subscriptions.set('sub_a', { default_payment_method: null });
    expect(await open({ cardOnly: true })).toBe('payment_method_update');
    expect(api.posts[0]!.get('flow_data[after_completion][redirect][return_url]')).toBe('https://zurichjs.com/partners/account');
    api.subscriptions.set('sub_a', { default_payment_method: pm('2222') });
    expect(await open({ cardOnly: true })).toBeNull();
    expect(await open({})).toBeNull();
    // Stripe refuses to say: the whole portal, which changes either.
    api.breakOn(/^subscriptions/);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await open({ cardOnly: true })).toBeNull();
    warn.mockRestore();
  });

  it('a one-time sponsorship never opens Stripe’s portal', async () => {
    const id = await sponsor();
    await store.linkStripe(id, { customerId: 'cus_a' }, BOARD);
    expect((await handleSponsorPortal(post('/api/sponsorship/portal', { cardOnly: true }), deps())).status).toBe(404);
    expect(api.posts).toEqual([]);
  });

  it('a bank transfer, with a mistaken card payment that was refunded', async () => {
    const id = await sponsor({ ...once, paymentMode: 'manual' });
    api.charge(api.invoice({ customer: 'cus_b', metadata: meta(id) })).amount_refunded = 50000;
    expect(await card()).toEqual({ kind: 'transfer' });
  });

  it('is not asked for before the payment or after a recurring sponsorship ended', async () => {
    const id = await sponsor({ status: 'pending' });
    expect(await card()).toEqual({ kind: 'none' });
    await store.transition(id, { from: 'pending', to: 'active', actor: BOARD });
    await store.linkStripe(id, { customerId: 'cus_a', subscriptionId: 'sub_a' }, BOARD);
    api.subscriptions.set('sub_a', { default_payment_method: pm('2222') });
    await store.transition(id, { from: 'active', to: 'ended', actor: BOARD, reason: 'terminated' });
    expect(await card()).toEqual({ kind: 'none' });
  });
});
