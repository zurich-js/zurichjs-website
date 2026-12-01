/** `netPerMeetup` in both stores, and the database's own rules (a real local Postgres; skips without one). */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startPg, type Pg } from '../../membership/test/pg.ts';
import {
  FeeTwice,
  memoryFeeStore,
  memoryStore,
  postgresFeeStore,
  postgresStore,
  quoteFigures,
  type FeeStore,
  type NewSponsor,
  type SponsorStore,
  type Tariff,
} from '../src/index.ts';

const migrations = join(import.meta.dirname, '../../../apps/web/database/migrations');
const db = startPg();
const board = { kind: 'board', id: 'admin' } as const;
const once: NewSponsor = {
  companyName: 'Acme',
  legalName: null,
  billingAddress: null,
  vatId: null,
  website: null,
  tier: 'builder',
  cycle: 'once',
  paymentMode: 'card',
  status: 'pending',
  source: 'invited',
  startedAt: null,
  paidUntil: null,
  pricePerMeetup: null,
  notes: null,
};
let n = 0;
const add = async (store: SponsorStore, over: Partial<NewSponsor> = {}) =>
  (await store.create({ ...once, ...over }, { email: `n${++n}@acme.example`, name: 'A', role: 'primary' }, board)).sponsor;

const STRIPE: Tariff = { version: 'stripe', method: 'card', currency: 'chf', ratePpm: 32_500, fixedMinor: 30, note: null, enteredBy: 'board', enteredAt: '' };
const gate = { open: true, tariff: STRIPE, policyVersion: 'p-1' } as const;
const offer = (sponsorId: string, choice: 'absorb' | 'pass_through' = 'pass_through', subject: 'sponsorship' | 'raffle' = 'sponsorship', tariff = STRIPE.version) => ({
  ...quoteFigures(60_000, choice, gate),
  tariffVersion: choice === 'absorb' ? null : tariff,
  sponsorId,
  subject,
  subjectId: subject === 'raffle' ? 'r1' : null,
  purpose: 'x',
  createdBy: 'board',
});

/** The fee is in the price or on the open offer, never both. */
function feeOnce(get: () => { store: SponsorStore; fees: FeeStore; tariff: string }) {
  const net = { pricePerMeetup: 724, netPerMeetup: 700 };
  it('refuses an offer that adds the fee to a price that covers it', async () => {
    const { store, fees, tariff } = get();
    const s = await add(store, net);
    await expect(fees.createQuote(offer(s.id, 'pass_through', 'sponsorship', tariff))).rejects.toBeInstanceOf(FeeTwice);
    expect(await fees.openQuote(s.id, 'sponsorship', null)).toBeNull();
    await fees.createQuote(offer(s.id, 'absorb'));
  });

  it('refuses a price that covers the fee next to an open offer that adds it, and allows it once that is withdrawn', async () => {
    const { store, fees, tariff } = get();
    const s = await add(store, { pricePerMeetup: 600 });
    const { quote } = await fees.createQuote(offer(s.id, 'pass_through', 'sponsorship', tariff));
    await expect(store.update(s.id, net, board)).rejects.toThrow('Switch off the payment link first');
    expect(await store.get(s.id)).toMatchObject({ pricePerMeetup: 600, netPerMeetup: null });
    expect((await store.events(s.id)).map((e) => e.type)).not.toContain('updated');
    await fees.voidQuote(quote.id);
    expect(await store.update(s.id, net, board)).toMatchObject(net);
  });

  it('leaves raffle offers alone', async () => {
    const { store, fees, tariff } = get();
    const s = await add(store, { pricePerMeetup: 600 });
    await fees.createQuote(offer(s.id, 'pass_through', 'raffle', tariff));
    expect(await store.update(s.id, net, board)).toMatchObject(net);
  });

  it('never ends with both when they are saved at the same moment', async () => {
    const { store, fees, tariff } = get();
    for (let i = 0; i < 20; i++) {
      const s = await add(store, { pricePerMeetup: 600 });
      const tries = [() => store.update(s.id, net, board), () => fees.createQuote(offer(s.id, 'pass_through', 'sponsorship', tariff))];
      if (i % 2) tries.reverse();
      const done = await Promise.allSettled(tries.map((t) => t()));
      expect(done.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
      const inPrice = (await store.get(s.id))!.netPerMeetup !== null;
      expect(inPrice).toBe(!(await fees.openQuote(s.id, 'sponsorship', null)));
    }
  });
}

function contract(store: () => SponsorStore) {
  it('is null unless the board set it, and is kept with the price', async () => {
    expect(await add(store())).toMatchObject({ pricePerMeetup: null, netPerMeetup: null });
    const s = await add(store(), { pricePerMeetup: 724, netPerMeetup: 700 });
    expect(s).toMatchObject({ pricePerMeetup: 724, netPerMeetup: 700 });
    expect(await store().get(s.id)).toMatchObject({ pricePerMeetup: 724, netPerMeetup: 700 });
    expect(await store().update(s.id, { notes: 'x', tier: 'friend', cycle: 'once' }, board)).toMatchObject({ pricePerMeetup: 724, netPerMeetup: 700 });
    expect(await store().update(s.id, { pricePerMeetup: 725, netPerMeetup: 700 }, board)).toMatchObject({ pricePerMeetup: 725, netPerMeetup: 700 });
    expect(await store().update(s.id, { pricePerMeetup: 700, netPerMeetup: null }, board)).toMatchObject({ pricePerMeetup: 700, netPerMeetup: null });
  });

  it('goes when the sponsor sponsors again or moves to a recurring plan', async () => {
    const again = await add(store(), { pricePerMeetup: 724, netPerMeetup: 700 });
    expect(await store().update(again.id, { startedAt: null, paidUntil: null, pricePerMeetup: null }, board)).toMatchObject({ pricePerMeetup: null, netPerMeetup: null });
    const yearly = await add(store(), { pricePerMeetup: 724, netPerMeetup: 700 });
    expect(await store().update(yearly.id, { cycle: 'yearly' }, board)).toMatchObject({ cycle: 'yearly', netPerMeetup: null });
  });

  it('goes when its price changes without it, as older code writes it, and when a bank transfer pays', async () => {
    const lower = await add(store(), { pricePerMeetup: 724, netPerMeetup: 700 });
    expect(await store().update(lower.id, { pricePerMeetup: 600 }, board)).toMatchObject({ pricePerMeetup: 600, netPerMeetup: null });
    const higher = await add(store(), { pricePerMeetup: 724, netPerMeetup: 700 });
    expect(await store().update(higher.id, { pricePerMeetup: 900 }, board)).toMatchObject({ pricePerMeetup: 900, netPerMeetup: null });
    // Back at the old price it is not there again.
    expect(await store().update(higher.id, { pricePerMeetup: 724 }, board)).toMatchObject({ pricePerMeetup: 724, netPerMeetup: null });
    const same = await add(store(), { pricePerMeetup: 724, netPerMeetup: 700 });
    expect(await store().update(same.id, { pricePerMeetup: 724 }, board)).toMatchObject({ pricePerMeetup: 724, netPerMeetup: 700 });
    expect(await store().update(same.id, { paymentMode: 'manual' }, board)).toMatchObject({ pricePerMeetup: 724, netPerMeetup: null });
  });

  it('is refused without a price, above it, and on a recurring plan', async () => {
    await expect(add(store(), { netPerMeetup: 700 })).rejects.toThrow();
    await expect(add(store(), { pricePerMeetup: 699, netPerMeetup: 700 })).rejects.toThrow();
    await expect(add(store(), { pricePerMeetup: 724, netPerMeetup: 0 })).rejects.toThrow();
    await expect(add(store(), { cycle: 'yearly', pricePerMeetup: 724, netPerMeetup: 700 })).rejects.toThrow();
    const s = await add(store(), { pricePerMeetup: 724, netPerMeetup: 700 });
    await expect(store().update(s.id, { pricePerMeetup: 600, netPerMeetup: 700 }, board)).rejects.toThrow();
    await expect(add(store(), { source: 'self_serve', pricePerMeetup: 724, netPerMeetup: 700 })).rejects.toThrow();
    await expect(add(store(), { paymentMode: 'manual', pricePerMeetup: 724, netPerMeetup: 700 })).rejects.toThrow();
    await expect(store().update(s.id, { netPerMeetup: 725 }, board)).rejects.toThrow();
    expect(await store().get(s.id)).toMatchObject({ pricePerMeetup: 724, netPerMeetup: 700 });
  });
}

describe('netPerMeetup in memory', () => {
  const store = memoryStore({ fees: () => fees });
  const fees = memoryFeeStore({ sponsors: () => store });
  beforeAll(() => fees.addTariff(STRIPE));
  contract(() => store);
  feeOnce(() => ({ store, fees, tariff: STRIPE.version }));
});

(db ? describe : describe.skip)('netPerMeetup in Postgres', () => {
  const pgdb = db as Pg;
  let pool: pg.Pool;
  let store: SponsorStore;
  let old: string;
  beforeAll(async () => {
    const files = readdirSync(migrations).sort();
    const at = files.findIndex((f) => f.endsWith('_net_per_meetup.sql'));
    for (const f of files.slice(0, at)) pgdb.sql(readFileSync(join(migrations, f), 'utf8'));
    // A pending sponsorship from before the migration.
    old = '00000000-0000-4000-8000-000000000001';
    pgdb.sql(
      `insert into sponsors (id, company_name, tier, cycle, payment_mode, status, source, price_per_meetup) values ('${old}', 'Old', 'builder', 'once', 'card', 'pending', 'invited', 500)`,
    );
    for (const f of files.slice(at)) pgdb.sql(readFileSync(join(migrations, f), 'utf8'));
    pool = new pg.Pool({ ...pgdb.connection, max: 6 });
    store = postgresStore(pool);
  });
  afterAll(async () => {
    await pool?.end();
    pgdb.stop();
  });
  contract(() => store);
  feeOnce(() => ({ store, fees: postgresFeeStore(pool), tariff: 'stripe-ch-international-2026-11' }));

  /** Runs `first` in an open transaction, starts `second` beside it, and answers what `second` did once `first` committed. */
  async function beside(first: (c: pg.PoolClient) => Promise<unknown>, second: () => Promise<unknown>) {
    const c = await pool.connect();
    try {
      await c.query('begin');
      await first(c);
      const result = second().then(
        () => 'saved',
        (e: unknown) => e,
      );
      // It waits for the sponsor's row, and does not answer from what it saw before.
      const waiting = async () => (await pool.query("select 1 from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()")).rowCount;
      await expect.poll(waiting).toBe(1);
      await c.query('commit');
      return await result;
    } finally {
      c.release();
    }
  }
  const tariff = 'stripe-ch-international-2026-11';

  it('an offer that adds the fee waits for a price being saved, then is refused', async () => {
    const s = await add(store, { pricePerMeetup: 600 });
    const second = await beside(
      (c) => postgresStore(c).update(s.id, { pricePerMeetup: 724, netPerMeetup: 700 }, board),
      () => postgresFeeStore(pool).createQuote(offer(s.id, 'pass_through', 'sponsorship', tariff)),
    );
    expect(second).toBeInstanceOf(FeeTwice);
    expect(await store.get(s.id)).toMatchObject({ netPerMeetup: 700 });
  });

  it('a price that covers the fee waits for an offer being made, then is refused', async () => {
    const s = await add(store, { pricePerMeetup: 600 });
    const second = await beside(
      (c) => postgresFeeStore(c).createQuote(offer(s.id, 'pass_through', 'sponsorship', tariff)),
      () => store.update(s.id, { pricePerMeetup: 724, netPerMeetup: 700 }, board),
    );
    expect(second).toBeInstanceOf(FeeTwice);
    expect(await store.get(s.id)).toMatchObject({ pricePerMeetup: 600, netPerMeetup: null });
  });

  it('leaves what was there before the migration, and lets the board set it there', async () => {
    expect(await store.get(old)).toMatchObject({ pricePerMeetup: 500, netPerMeetup: null });
    expect(await store.update(old, { pricePerMeetup: 518, netPerMeetup: 500 }, board)).toMatchObject({ pricePerMeetup: 518, netPerMeetup: 500 });
  });

  it('refuses a net that does not fit, whoever writes it', () => {
    expect(pgdb.fails(`update sponsors set net_per_meetup = 9000 where id = '${old}'`)).toMatch(/net_within_price/);
    expect(pgdb.fails(`update sponsors set cycle = 'yearly', net_per_meetup = 400 where id = '${old}'`)).toMatch(/net_within_price/);
  });
});
