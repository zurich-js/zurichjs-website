/**
 * Stripe's fee inside the price of a one-time sponsorship (docs/domains/sponsorship/fees.md, "The fee in
 * the price"), through the API handlers, in memory and on Postgres (skips without one). Stripe and
 * Resend are faked at fetch (sponsor-faults.ts).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AGREEMENT,
  fee,
  memoryFeeStore,
  memoryStore,
  postgresFeeStore,
  postgresStore,
  quoteFigures,
  type FeeStore,
  type NewSponsor,
  type SponsorStore,
} from '@zurichjs/sponsorship';
import { memoryRaffleStore } from '@zurichjs/raffle';
import { startPg, type Pg } from '../../../packages/membership/test/pg.ts';
import { handleAddSponsor } from '../src/pages/api/membership/admin/sponsors/index.ts';
import { handleAdminSponsor } from '../src/pages/api/membership/admin/sponsors/[id]/index.ts';
import { handleBundle } from '../src/pages/api/membership/admin/sponsors/[id]/bundle.ts';
import { handlePaymentLink } from '../src/pages/api/membership/admin/sponsors/[id]/payment-link.ts';
import { handleRecordPayment } from '../src/pages/api/membership/admin/sponsors/[id]/payment.ts';
import { handleResendInvite } from '../src/pages/api/membership/admin/sponsors/[id]/invite.ts';
import { handleSponsorMe } from '../src/pages/api/sponsorship/me.ts';
import { handleStart } from '../src/pages/api/sponsorship/start.ts';
import { resetRateLimits } from '../src/server/rateLimit.ts';
import { SPONSOR_POLICY, type SponsorPolicy } from '../src/server/sponsor-policy.ts';
import { OFF } from './policy.ts';
import { MEETUPS, NOW, answer, asAdmin, env, newSponsor, post, world } from './sponsor-faults.ts';

const BOARD = { kind: 'board', id: 'admin' } as const;
const STRIPE = { version: 'stripe-ch', method: 'card', currency: 'chf', ratePpm: 32_500, fixedMinor: 30, note: null, enteredBy: 'migration' } as const;
const BOTH = ['event-dec', 'event-jan'];
const signature = { signerName: 'Grace Hopper', signerTitle: 'Head of DevRel', agreementVersion: AGREEMENT.version };
const migrations = join(import.meta.dirname, '../database/migrations');
const db = startPg();

function suite(stores: () => Promise<{ store: SponsorStore; fees: FeeStore; user: (id: string, email: string) => void }>) {
  let store: SponsorStore;
  let fees: FeeStore;
  let addUser: (id: string, email: string) => void;
  let w: ReturnType<typeof world>;
  let n = 0;
  let tests = 0;

  beforeEach(async () => {
    ({ store, fees, user: addUser } = await stores());
    w = world((tests += 100));
    resetRateLimits();
  });

  const admin = (policy: SponsorPolicy = SPONSOR_POLICY) => ({
    env,
    policy,
    store,
    fees,
    fetch: w.f,
    slack: w.slack,
    logos: w.logos,
    meetups: async () => MEETUPS,
    now: NOW.getTime(),
  });
  const bundle = async (id: string, body: Record<string, unknown>, policy?: SponsorPolicy) => answer(await handleBundle(asAdmin('/x', body), id, admin(policy)));
  const link = async (id: string, body: Record<string, unknown>) => answer(await handlePaymentLink(asAdmin('/x', { requestId: crypto.randomUUID(), ...body }), id, admin()));

  /** A pending one-time sponsorship as they are today, with its contact signed in. */
  async function pending(over: Partial<NewSponsor> = {}, eventIds = ['event-dec']) {
    const email = `grace${++n}-${Date.now()}@acme.example`;
    const who = { id: `user-${email}`, email };
    addUser(who.id, email);
    const { sponsor } = await store.create(newSponsor({ tier: 'builder', cycle: 'once', ...over }), { email, name: 'Grace Hopper', role: 'primary', addedBy: 'board' }, BOARD, {
      meetups: MEETUPS.filter((m) => eventIds.includes(m.id)).map((m) => ({ eventId: m.id, title: m.title, date: m.date })),
    });
    await store.linkStripe(sponsor.id, { customerId: `cus_${n}` }, BOARD);
    const site = {
      env,
      policy: SPONSOR_POLICY,
      store,
      fees,
      raffles: memoryRaffleStore(),
      fetch: w.f,
      slack: w.slack,
      logos: w.logos,
      meetups: async () => MEETUPS,
      session: async () => who,
      now: () => NOW,
    };
    return { id: sponsor.id, site, email };
  }
  const start = async (site: Awaited<ReturnType<typeof pending>>['site'], body: Record<string, unknown> = {}) => {
    resetRateLimits();
    return answer(await handleStart(post('/api/sponsorship/start', { ...signature, ...body }), site));
  };
  /** The line items Stripe was asked to charge at Checkout. */
  const checkout = () => {
    const p = w.calls.findLast((c) => c.path === 'checkout/sessions')!.params;
    return {
      items: [...p.keys()].filter((k) => k.startsWith('line_items')).map((k) => `${k}=${p.get(k)}`),
      unit: Number(p.get('line_items[0][price_data][unit_amount]')),
      quantity: p.get('line_items[0][quantity]'),
    };
  };

  it('is set on an existing pending sponsorship, and is told by email, on their page, in Slack and with the signature', async () => {
    const { id, site } = await pending({ pricePerMeetup: 600 });
    const r = await bundle(id, { eventIds: ['event-dec'], feePayer: 'sponsor', netPerMeetup: 700, pricePerMeetup: 724 });
    const label = 'CHF 724 for one meetup (CHF 700 + CHF 24 payment processing fee)';
    expect(r).toMatchObject({ status: 200, body: { sponsor: { pricePerMeetup: 724, netPerMeetup: 700, feeLabel: label } } });
    expect(await store.get(id)).toMatchObject({ pricePerMeetup: 724, netPerMeetup: 700 });
    expect(w.slackPosts.at(-1)).toContain(`at ${label}.`);
    expect((await answer(await handleAdminSponsor(asAdmin('/x'), id, admin()))).body.sponsor).toMatchObject({ pricePerMeetup: 724, netPerMeetup: 700, feeLabel: label });

    await handleResendInvite(asAdmin('/x', { requestId: crypto.randomUUID() }), id, admin());
    const invitation = w.emails.at(-1)!.text;
    expect(invitation).toContain('Price: CHF 700\nPayment processing fee: CHF 24\nTotal: CHF 724');
    expect(invitation).toContain('The total covers our payment provider’s fee.');

    const me = (await (await handleSponsorMe(new Request('https://zurichjs.com/api/sponsorship/me'), site)).json()) as Record<string, any>;
    expect(me.sponsor).toMatchObject({ feeLabel: label, pricePerMeetup: 724, netPerMeetup: 700 });

    expect((await start(site)).status).toBe(200);
    expect((await store.agreements(id))[0]!.summary).toBe(`Community Builder, ${label}, by card`);
    expect(w.emails.at(-1)).toMatchObject({ subject: expect.stringContaining('Your copy') });
    expect(w.emails.at(-1)!.text).toContain('Payment processing fee: CHF 24');
  });

  it('charges exactly the price times the meetups, with and without the fee in it, on one line', async () => {
    for (const [body, price] of [
      [{ feePayer: 'sponsor', netPerMeetup: 700, pricePerMeetup: 724 }, 724],
      [{ feePayer: 'absorb', pricePerMeetup: 724 }, 724],
      [{ pricePerMeetup: 700 }, 700],
    ] as const)
      for (const eventIds of [['event-dec'], BOTH]) {
        const { id, site } = await pending();
        expect((await bundle(id, { eventIds, ...body })).status).toBe(200);
        expect((await start(site)).status).toBe(200);
        const c = checkout();
        expect(c.items).toEqual([
          'line_items[0][price_data][currency]=chf',
          'line_items[0][price_data][product]=prod_builder',
          `line_items[0][price_data][unit_amount]=${price * 100}`,
          `line_items[0][quantity]=${eventIds.length}`,
        ]);

        const linked = await pending({}, eventIds);
        await store.addDocument(linked.id, { blobKey: crypto.randomUUID(), filename: 'c.pdf', bytes: 10, signedOn: null, uploadedBy: 'board' }, BOARD);
        expect((await bundle(linked.id, { eventIds, ...body })).status).toBe(200);
        const total = price * eventIds.length * 100;
        expect(await link(linked.id, { feeChoice: 'absorb', expectTotalMinor: total })).toMatchObject({ status: 200, body: { quote: { totalMinor: total, surcharge: null } } });
        const made = w.calls.findLast((x) => x.method === 'POST' && x.path === 'prices')!.params;
        const asked = w.calls.findLast((x) => x.path === 'payment_links')!.params;
        expect(Number(made.get('unit_amount')) * Number(asked.get('line_items[0][quantity]'))).toBe(total);
        expect(asked.has('line_items[1][quantity]')).toBe(false);
      }
    // The list price is Stripe's own.
    const { id, site } = await pending();
    expect((await bundle(id, { eventIds: BOTH, pricePerMeetup: null })).status).toBe(200);
    await start(site);
    expect(checkout().items).toEqual(['line_items[0][price]=price_sponsor_builder_once', 'line_items[0][quantity]=2']);
  });

  it('takes the list price for an empty amount, and refuses a price the board did not see', async () => {
    const { id } = await pending();
    expect(fee('builder', 'once')).toBe(700);
    expect((await bundle(id, { eventIds: BOTH, feePayer: 'sponsor', netPerMeetup: null, pricePerMeetup: 724 })).body.sponsor).toMatchObject({
      pricePerMeetup: 724,
      netPerMeetup: 700,
      feeLabel: 'CHF 1’448 for 2 meetups (CHF 724 each: CHF 700 + CHF 24 payment processing fee)',
    });
    for (const [body, status] of [
      [{ netPerMeetup: 700, pricePerMeetup: 723 }, 409],
      [{ netPerMeetup: 700 }, 400],
      [{ netPerMeetup: 0, pricePerMeetup: 1 }, 400],
      [{ netPerMeetup: 99_000, pricePerMeetup: 102_326 }, 400],
    ] as const)
      expect(await bundle(id, { eventIds: BOTH, feePayer: 'sponsor', ...body }), JSON.stringify(body)).toMatchObject({ status, body: { field: 'pricePerMeetup' } });
    expect((await bundle(id, { eventIds: BOTH, feePayer: 'maybe' })).status).toBe(400);
    // Passing the fee on is the owner's policy.
    expect((await bundle(id, { eventIds: BOTH, feePayer: 'sponsor', netPerMeetup: 700, pricePerMeetup: 724 }, OFF)).status).toBe(409);
    expect(await store.get(id)).toMatchObject({ pricePerMeetup: 724, netPerMeetup: 700 });
    expect(await store.meetups(id)).toHaveLength(2);
  });

  it('does not depend on how many meetups there are, and goes when ZurichJS absorbs the fee', async () => {
    const { id } = await pending();
    const set = (eventIds: string[], pricePerMeetup: number) => bundle(id, { eventIds, feePayer: 'sponsor', netPerMeetup: 21, pricePerMeetup });
    expect((await set(['event-dec'], 23)).body.sponsor).toMatchObject({ pricePerMeetup: 23, netPerMeetup: 21 });
    expect((await set(BOTH, 22)).status).toBe(409);
    expect(await store.meetups(id)).toHaveLength(1);
    // Whichever of the price and the meetups is written alone, ZurichJS receives its amount.
    expect((await set(BOTH, 23)).body.sponsor).toMatchObject({ pricePerMeetup: 23, netPerMeetup: 21 });
    expect((await bundle(id, { eventIds: ['event-dec'] })).body.sponsor).toMatchObject({ pricePerMeetup: 23, netPerMeetup: 21 });
    expect((await bundle(id, { eventIds: BOTH })).body.sponsor).toMatchObject({ pricePerMeetup: 23, netPerMeetup: 21 });
    // A page from before the fee in the price sends the price alone: refused, so the split is not dropped.
    const old = await bundle(id, { eventIds: BOTH, pricePerMeetup: 23 });
    expect(old).toMatchObject({ status: 409, body: { field: 'pricePerMeetup' } });
    expect(await store.get(id)).toMatchObject({ pricePerMeetup: 23, netPerMeetup: 21 });
    expect((await bundle(id, { eventIds: BOTH, feePayer: 'absorb', pricePerMeetup: 700 })).body.sponsor).toMatchObject({ pricePerMeetup: 700, netPerMeetup: null });
  });

  it('never adds the fee again on a payment link, and closes the open payment page when it is set', async () => {
    const { id, site } = await pending({ pricePerMeetup: 600 });
    await store.addDocument(id, { blobKey: crypto.randomUUID(), filename: 'c.pdf', bytes: 10, signedOn: null, uploadedBy: 'board' }, BOARD);
    const open = await link(id, { feeChoice: 'pass_through', expectTotalMinor: 62_047 });
    expect(open.status).toBe(200);
    expect(w.activeLinks.size).toBe(1);
    expect((await bundle(id, { eventIds: ['event-dec'], feePayer: 'sponsor', netPerMeetup: 700, pricePerMeetup: 724 })).status).toBe(200);
    expect(w.activeLinks.size).toBe(0);
    expect(await fees.openQuote(id, 'sponsorship', null)).toBeNull();

    const twice = await link(id, { feeChoice: 'pass_through', expectTotalMinor: 74_863 });
    expect(twice).toMatchObject({ status: 409, body: { field: 'feeChoice', error: expect.stringContaining('already covers') } });
    expect((await handlePaymentLink(asAdmin('/x?feeChoice=pass_through'), id, admin())).status).toBe(409);
    expect((await answer(await handlePaymentLink(asAdmin('/x?feeChoice=absorb'), id, admin()))).body.preview).toMatchObject({ total: 'CHF 724.00', surcharge: null });
    expect((await link(id, { feeChoice: 'absorb', expectTotalMinor: 72_400 })).status).toBe(200);
    expect(w.slackPosts.at(-1)).toContain('CHF 724.00 (CHF 700 + CHF 24 payment processing fee)');
    const me = (await (await handleSponsorMe(new Request('https://zurichjs.com/api/sponsorship/me'), site)).json()) as Record<string, any>;
    expect(me).toMatchObject({ offer: { quote: { total: 'CHF 724.00', surcharge: null } }, sponsor: { netPerMeetup: 700 } });
  });

  it('is frozen once paid: the meetups move, the price and what it covers do not', async () => {
    const { id } = await pending({ pricePerMeetup: 724, netPerMeetup: 700 });
    await store.transition(id, { from: 'pending', to: 'active', actor: BOARD });
    expect((await bundle(id, { eventIds: ['event-jan'] })).status).toBe(200);
    expect(await store.get(id)).toMatchObject({ pricePerMeetup: 724, netPerMeetup: 700 });
    for (const body of [{ feePayer: 'absorb', pricePerMeetup: 724 }, { pricePerMeetup: 700 }, { feePayer: 'sponsor', netPerMeetup: 600, pricePerMeetup: 621 }])
      expect((await bundle(id, { eventIds: ['event-jan'], ...body })).status, JSON.stringify(body)).toBe(409);
    expect((await bundle(id, { eventIds: BOTH })).status).toBe(409);
    expect(await store.get(id)).toMatchObject({ pricePerMeetup: 724, netPerMeetup: 700 });
  });

  it('is refused while an offer that adds the fee is made at the same moment, and then saves nothing', async () => {
    const { id } = await pending({ pricePerMeetup: 600 });
    const tariff = (await fees.latestTariff())!;
    const figures = quoteFigures(60_000, 'pass_through', { open: true, tariff, policyVersion: 'p-1' });
    const inner = store;
    // The other organiser's offer lands after this request withdrew the open one, before the price is written.
    store = new Proxy(inner, {
      get: (t, k, r) =>
        k === 'update'
          ? async (...args: Parameters<SponsorStore['update']>) => {
              await fees.createQuote({ ...figures, sponsorId: id, subject: 'sponsorship', subjectId: null, purpose: 'x', createdBy: 'board' });
              return inner.update(...args);
            }
          : Reflect.get(t, k, r),
    });
    const r = await bundle(id, { eventIds: BOTH, feePayer: 'sponsor', netPerMeetup: 700, pricePerMeetup: 724 });
    expect(r).toMatchObject({ status: 409, body: { field: 'pricePerMeetup', error: expect.stringContaining('Switch off the payment link first') } });
    expect(await inner.get(id)).toMatchObject({ pricePerMeetup: 600, netPerMeetup: null });
    expect(await inner.meetups(id)).toHaveLength(1);
    // Saving again withdraws that offer first.
    store = inner;
    expect((await bundle(id, { eventIds: BOTH, feePayer: 'sponsor', netPerMeetup: 700, pricePerMeetup: 724 })).status).toBe(200);
  });

  it('is refused on a link by a server that read the sponsorship before the price was saved', async () => {
    const { id } = await pending({ pricePerMeetup: 600 });
    await store.addDocument(id, { blobKey: crypto.randomUUID(), filename: 'c.pdf', bytes: 10, signedOn: null, uploadedBy: 'board' }, BOARD);
    const before = (await store.get(id))!;
    expect((await bundle(id, { eventIds: ['event-dec'], feePayer: 'sponsor', netPerMeetup: 700, pricePerMeetup: 724 })).status).toBe(200);
    const inner = store;
    store = new Proxy(inner, { get: (t, k, r) => (k === 'get' ? async () => before : Reflect.get(t, k, r)) });
    expect(await link(id, { feeChoice: 'pass_through', expectTotalMinor: 62_047 })).toMatchObject({
      status: 409,
      body: { field: 'feeChoice', error: expect.stringContaining('already covers') },
    });
    expect(w.calls.some((c) => c.path === 'payment_links')).toBe(false);
  });

  it('is not for a sponsorship the sponsor started, whose meetup and tier they choose when they pay', async () => {
    const { id } = await pending({ source: 'self_serve' });
    const r = await bundle(id, { eventIds: BOTH, feePayer: 'sponsor', netPerMeetup: 700, pricePerMeetup: 724 });
    expect(r).toMatchObject({ status: 409, body: { field: 'pricePerMeetup', error: expect.stringContaining('started this sponsorship themselves') } });
    expect(await store.meetups(id)).toHaveLength(1);
    expect((await bundle(id, { eventIds: BOTH, pricePerMeetup: 600 })).body.sponsor).toMatchObject({ pricePerMeetup: 600, netPerMeetup: null });
  });

  it('is gone once a bank transfer pays it: no confirmation, note, page or later invitation says a card fee', async () => {
    const { id, site } = await pending({ pricePerMeetup: 724, netPerMeetup: 700 });
    const r = await answer(await handleRecordPayment(asAdmin('/x', { paidUntil: '2026-12-10', amount: 724 }), id, admin()));
    expect(r.status).toBe(200);
    expect(await store.get(id)).toMatchObject({ status: 'active', paymentMode: 'manual', pricePerMeetup: 724, netPerMeetup: null });
    expect(w.emails.map((e) => e.subject)).toContainEqual(expect.stringContaining('Payment received'));
    await handleResendInvite(asAdmin('/x', { requestId: crypto.randomUUID() }), id, admin());
    const me = (await (await handleSponsorMe(new Request('https://zurichjs.com/api/sponsorship/me'), site)).json()) as Record<string, any>;
    expect(me.sponsor).toMatchObject({ feeLabel: 'CHF 724 for one meetup', netPerMeetup: null });
    const board = (await answer(await handleAdminSponsor(asAdmin('/x'), id, admin()))).body.sponsor;
    expect(board).toMatchObject({ feeLabel: 'CHF 724 for one meetup', netPerMeetup: null });
    expect(w.emails).toHaveLength(2);
    expect(w.emails.map((e) => e.text).join() + w.slackPosts.join()).not.toMatch(/processing fee|payment provider/);
    // The meetups can still move.
    expect((await bundle(id, { eventIds: ['event-jan'] })).status).toBe(200);
  });

  it('is refused above the most one payment can be, with and without the fee in it', async () => {
    const many = Array.from({ length: 11 }, (_, i) => ({ id: `event-${i}`, title: `Meetup ${i}`, date: '2027-02-10' }));
    const { id } = await pending();
    const save = async (body: Record<string, unknown>) =>
      answer(await handleBundle(asAdmin('/x', { eventIds: many.map((m) => m.id), ...body }), id, { ...admin(), meetups: async () => many }));
    for (const body of [{ feePayer: 'sponsor', netPerMeetup: 95_000, pricePerMeetup: 98_192 }, { pricePerMeetup: 95_000 }])
      expect(await save(body), JSON.stringify(body)).toMatchObject({ status: 400, body: { field: 'pricePerMeetup', error: expect.stringContaining('1’000’000') } });
    expect(await store.meetups(id)).toHaveLength(1);
    // 11 × 90'909 is CHF 999'999.
    expect((await save({ pricePerMeetup: 90_909 })).status).toBe(200);
    const total = 90_909 * 11 * 100;
    await store.addDocument(id, { blobKey: crypto.randomUUID(), filename: 'c.pdf', bytes: 10, signedOn: null, uploadedBy: 'board' }, BOARD);
    expect(await link(id, { feeChoice: 'absorb', expectTotalMinor: total })).toMatchObject({ status: 200 });
  });

  it('is gone when they sponsor again, at the list price', async () => {
    const { id, site } = await pending({ pricePerMeetup: 724, netPerMeetup: 700 });
    await store.transition(id, { from: 'pending', to: 'active', actor: BOARD });
    await store.transition(id, { to: 'ended', actor: BOARD, reason: 'completed' });
    expect((await start(site, { companyName: 'Acme', tier: 'builder', cycle: 'once', eventId: 'event-jan' })).status).toBe(200);
    expect(await store.get(id)).toMatchObject({ status: 'pending', pricePerMeetup: null, netPerMeetup: null });
    expect(checkout().items).toEqual(['line_items[0][price]=price_sponsor_builder_once', 'line_items[0][quantity]=1']);
  });

  it('is invited with the fee in the price, only for a one-time sponsorship paid online', async () => {
    const invite = (over: Record<string, unknown> = {}) => ({
      mode: 'invite',
      companyName: 'Globex',
      contactName: 'Hank Scorpio',
      contactEmail: `hank${++n}-${Date.now()}@globex.example`,
      tier: 'builder',
      cycle: 'once',
      eventIds: BOTH,
      feePayer: 'sponsor',
      netPerMeetup: 700,
      pricePerMeetup: 724,
      ...over,
    });
    const add = async (over?: Record<string, unknown>) => answer(await handleAddSponsor(asAdmin('/x', invite(over)), admin()));
    expect(await add({ pricePerMeetup: 700 })).toMatchObject({ status: 409, body: { field: 'pricePerMeetup' } });
    expect((await add({ mode: 'import', startedAt: '2026-11-01' })).status).toBe(400);
    expect((await add({ cycle: 'yearly', eventIds: undefined })).status).toBe(400);
    expect(w.emails).toHaveLength(0);
    const r = await add();
    expect(r).toMatchObject({ status: 200, body: { emailed: 1, sponsor: { pricePerMeetup: 724, netPerMeetup: 700 } } });
    expect(w.emails.at(-1)!.text).toContain('Price: CHF 1’400\nPayment processing fee: CHF 48\nTotal: CHF 1’448');
    expect(w.slackPosts.at(-1)).toContain('CHF 1’448 for 2 meetups (CHF 724 each: CHF 700 + CHF 24 payment processing fee)');
    // The default is today's: ZurichJS absorbs the fee.
    const plain = await add({ feePayer: undefined, netPerMeetup: undefined, pricePerMeetup: 500 });
    expect(plain.body.sponsor).toMatchObject({ pricePerMeetup: 500, netPerMeetup: null, feeLabel: 'CHF 1’000 for 2 meetups (CHF 500 each)' });
    expect(w.emails.at(-1)!.text).not.toContain('processing fee');
  });
}

describe('the fee in the price, in memory', () => {
  suite(async () => {
    const store = memoryStore({ now: () => NOW, fees: () => fees });
    const fees = memoryFeeStore({ now: () => NOW, sponsors: () => store });
    await fees.addTariff(STRIPE);
    return { store, fees, user: () => undefined };
  });
});

(db ? describe : describe.skip)('the fee in the price, on Postgres', () => {
  const pgdb = db as Pg;
  let pool: pg.Pool;
  beforeAll(() => {
    for (const f of readdirSync(migrations).sort()) pgdb.sql(readFileSync(join(migrations, f), 'utf8'));
    pool = new pg.Pool({ ...pgdb.connection, max: 3 });
  });
  afterAll(async () => {
    await pool?.end();
    pgdb.stop();
  });
  // The tariff is the one the migrations enter.
  suite(async () => ({
    store: postgresStore(pool),
    fees: postgresFeeStore(pool),
    user: (id, email) => pgdb.sql(`insert into "user" (id, name, email, "emailVerified") values ('${id}', '', '${email}', true)`),
  }));
});
