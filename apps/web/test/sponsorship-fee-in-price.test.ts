/**
 * Stripe's fee inside the price of a one-time sponsorship (docs/domains/sponsorship/fees.md, "The fee in
 * the price"), through the API handlers, in memory and on Postgres (skips without one). Stripe and
 * Resend are faked at fetch (sponsor-faults.ts).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AGREEMENT, fee, memoryFeeStore, memoryStore, postgresFeeStore, postgresStore, type FeeStore, type NewSponsor, type SponsorStore } from '@zurichjs/sponsorship';
import { memoryRaffleStore } from '@zurichjs/raffle';
import { startPg, type Pg } from '../../../packages/membership/test/pg.ts';
import { handleAddSponsor } from '../src/pages/api/membership/admin/sponsors/index.ts';
import { handleAdminSponsor } from '../src/pages/api/membership/admin/sponsors/[id]/index.ts';
import { handleBundle } from '../src/pages/api/membership/admin/sponsors/[id]/bundle.ts';
import { handlePaymentLink } from '../src/pages/api/membership/admin/sponsors/[id]/payment-link.ts';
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
    const r = await bundle(id, { eventIds: ['event-dec'], feePayer: 'sponsor', netPerMeetup: 700, expectPricePerMeetup: 724 });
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
      [{ feePayer: 'sponsor', netPerMeetup: 700, expectPricePerMeetup: 724 }, 724],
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
    expect((await bundle(id, { eventIds: BOTH, feePayer: 'sponsor', netPerMeetup: null, expectPricePerMeetup: 724 })).body.sponsor).toMatchObject({
      pricePerMeetup: 724,
      netPerMeetup: 700,
      feeLabel: 'CHF 1’448 for 2 meetups (CHF 724 each: CHF 700 + CHF 24 payment processing fee)',
    });
    for (const [body, status] of [
      [{ netPerMeetup: 700, expectPricePerMeetup: 723 }, 409],
      [{ netPerMeetup: 700 }, 400],
      [{ netPerMeetup: 0, expectPricePerMeetup: 1 }, 400],
      [{ netPerMeetup: 99_000, expectPricePerMeetup: 102_326 }, 400],
    ] as const)
      expect(await bundle(id, { eventIds: BOTH, feePayer: 'sponsor', ...body }), JSON.stringify(body)).toMatchObject({ status, body: { field: 'pricePerMeetup' } });
    expect((await bundle(id, { eventIds: BOTH, feePayer: 'maybe' })).status).toBe(400);
    // Passing the fee on is the owner's policy.
    expect((await bundle(id, { eventIds: BOTH, feePayer: 'sponsor', netPerMeetup: 700, expectPricePerMeetup: 724 }, OFF)).status).toBe(409);
    expect(await store.get(id)).toMatchObject({ pricePerMeetup: 724, netPerMeetup: 700 });
    expect(await store.meetups(id)).toHaveLength(2);
  });

  it('is worked out again from the amount when the meetups change, and goes when ZurichJS absorbs the fee', async () => {
    // The fixed CHF 0.30 counts once per payment, so two meetups cost CHF 22 each where one costs CHF 23.
    const { id } = await pending();
    const set = (eventIds: string[], expectPricePerMeetup: number) => bundle(id, { eventIds, feePayer: 'sponsor', netPerMeetup: 21, expectPricePerMeetup });
    expect((await set(['event-dec'], 23)).body.sponsor).toMatchObject({ pricePerMeetup: 23, netPerMeetup: 21 });
    // Two meetups at the price of one is not what it works out to, with or without saying so.
    expect((await set(BOTH, 23)).status).toBe(409);
    expect((await bundle(id, { eventIds: BOTH })).status).toBe(409);
    expect(await store.meetups(id)).toHaveLength(1);
    expect((await set(BOTH, 22)).body.sponsor).toMatchObject({ pricePerMeetup: 22, netPerMeetup: 21 });
    expect((await bundle(id, { eventIds: BOTH })).body.sponsor).toMatchObject({ pricePerMeetup: 22, netPerMeetup: 21 });
    expect((await bundle(id, { eventIds: BOTH, feePayer: 'absorb', pricePerMeetup: 700 })).body.sponsor).toMatchObject({ pricePerMeetup: 700, netPerMeetup: null });
  });

  it('never adds the fee again on a payment link, and closes the open payment page when it is set', async () => {
    const { id, site } = await pending({ pricePerMeetup: 600 });
    await store.addDocument(id, { blobKey: crypto.randomUUID(), filename: 'c.pdf', bytes: 10, signedOn: null, uploadedBy: 'board' }, BOARD);
    const open = await link(id, { feeChoice: 'pass_through', expectTotalMinor: 62_047 });
    expect(open.status).toBe(200);
    expect(w.activeLinks.size).toBe(1);
    expect((await bundle(id, { eventIds: ['event-dec'], feePayer: 'sponsor', netPerMeetup: 700, expectPricePerMeetup: 724 })).status).toBe(200);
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
    for (const body of [{ feePayer: 'absorb', pricePerMeetup: 724 }, { pricePerMeetup: 700 }, { feePayer: 'sponsor', netPerMeetup: 600, expectPricePerMeetup: 621 }])
      expect((await bundle(id, { eventIds: ['event-jan'], ...body })).status, JSON.stringify(body)).toBe(409);
    expect((await bundle(id, { eventIds: BOTH })).status).toBe(409);
    expect(await store.get(id)).toMatchObject({ pricePerMeetup: 724, netPerMeetup: 700 });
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
      expectPricePerMeetup: 724,
      ...over,
    });
    const add = async (over?: Record<string, unknown>) => answer(await handleAddSponsor(asAdmin('/x', invite(over)), admin()));
    expect(await add({ expectPricePerMeetup: 700 })).toMatchObject({ status: 409, body: { field: 'pricePerMeetup' } });
    expect((await add({ mode: 'import', startedAt: '2026-11-01' })).status).toBe(400);
    expect((await add({ cycle: 'yearly', eventIds: undefined })).status).toBe(400);
    expect(w.emails).toHaveLength(0);
    const r = await add();
    expect(r).toMatchObject({ status: 200, body: { emailed: 1, sponsor: { pricePerMeetup: 724, netPerMeetup: 700 } } });
    expect(w.emails.at(-1)!.text).toContain('Price: CHF 1’400\nPayment processing fee: CHF 48\nTotal: CHF 1’448');
    expect(w.slackPosts.at(-1)).toContain('CHF 1’448 for 2 meetups (CHF 724 each: CHF 700 + CHF 24 payment processing fee)');
    // The default is today's: ZurichJS absorbs the fee.
    const plain = await add({ feePayer: undefined, netPerMeetup: undefined, expectPricePerMeetup: undefined, pricePerMeetup: 500 });
    expect(plain.body.sponsor).toMatchObject({ pricePerMeetup: 500, netPerMeetup: null, feeLabel: 'CHF 1’000 for 2 meetups (CHF 500 each)' });
    expect(w.emails.at(-1)!.text).not.toContain('processing fee');
  });
}

describe('the fee in the price, in memory', () => {
  suite(async () => {
    const fees = memoryFeeStore({ now: () => NOW });
    await fees.addTariff(STRIPE);
    return { store: memoryStore({ now: () => NOW }), fees, user: () => undefined };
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
