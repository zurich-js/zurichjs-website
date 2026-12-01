/** `netPerMeetup` in both stores, and the database's own rules (a real local Postgres; skips without one). */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startPg, type Pg } from '../../membership/test/pg.ts';
import { memoryStore, postgresStore, type NewSponsor, type SponsorStore } from '../src/index.ts';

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

  it('is refused without a price, above it, and on a recurring plan', async () => {
    await expect(add(store(), { netPerMeetup: 700 })).rejects.toThrow();
    await expect(add(store(), { pricePerMeetup: 699, netPerMeetup: 700 })).rejects.toThrow();
    await expect(add(store(), { pricePerMeetup: 724, netPerMeetup: 0 })).rejects.toThrow();
    await expect(add(store(), { cycle: 'yearly', pricePerMeetup: 724, netPerMeetup: 700 })).rejects.toThrow();
    const s = await add(store(), { pricePerMeetup: 724, netPerMeetup: 700 });
    await expect(store().update(s.id, { pricePerMeetup: 600 }, board)).rejects.toThrow();
    await expect(store().update(s.id, { netPerMeetup: 725 }, board)).rejects.toThrow();
    expect(await store().get(s.id)).toMatchObject({ pricePerMeetup: 724, netPerMeetup: 700 });
  });
}

describe('netPerMeetup in memory', () => {
  const store = memoryStore();
  contract(() => store);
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
    pool = new pg.Pool({ ...pgdb.connection, max: 2 });
    store = postgresStore(pool);
  });
  afterAll(async () => {
    await pool?.end();
    pgdb.stop();
  });
  contract(() => store);

  it('leaves what was there before the migration, and lets the board set it there', async () => {
    expect(await store.get(old)).toMatchObject({ pricePerMeetup: 500, netPerMeetup: null });
    expect(await store.update(old, { pricePerMeetup: 518, netPerMeetup: 500 }, board)).toMatchObject({ pricePerMeetup: 518, netPerMeetup: 500 });
  });

  it('refuses a net that does not fit, whoever writes it', () => {
    expect(pgdb.fails(`update sponsors set net_per_meetup = 9000 where id = '${old}'`)).toMatch(/net_within_price/);
    expect(pgdb.fails(`update sponsors set cycle = 'yearly', net_per_meetup = 400 where id = '${old}'`)).toMatch(/net_within_price/);
  });
});
