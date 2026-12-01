/**
 * Who sees raffle add-ons once the board's switch is off (raffle.ts, rafflesShown), on the in-memory
 * raffle store and on a real Postgres: a raffle still on, money, or a deletion a contact still owes.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { memoryRaffleStore, postgresRaffleStore, type RaffleStore } from '@zurichjs/raffle';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startPg, type Pg } from '../../../packages/membership/test/pg.ts';
import { rafflesShown } from '../src/server/raffle.ts';

const board = { kind: 'board', id: 'admin' } as const;
const ana = { kind: 'sponsor', id: 'u-ana' } as const;
/** The database checks expiry against its own clock, so the dates follow the real one. */
const T0 = Math.floor(Date.now() / 60_000) * 60_000;
const MEETUP = new Date(T0 + 8 * 86_400_000);
const at = (min: number) => new Date(T0 + min * 60_000);

async function rules(store: RaffleStore, sponsorId: string, contactId: string) {
  const shown = (rafflesEnabled = false) => rafflesShown({ id: sponsorId, rafflesEnabled }, store);
  const propose = () =>
    store.create(
      {
        sponsorId,
        eventId: 'event-dec',
        eventTitle: 'December',
        eventDate: MEETUP.toISOString().slice(0, 10),
        prize: 'Keyboard',
        quantity: 1,
        budgetMinor: 50_000,
        fulfilment: 'in_kind',
      },
      ana,
    );
  expect(await shown()).toBe(false);
  expect(await shown(true)).toBe(true);

  const declined = await propose();
  expect(await shown()).toBe(true);
  await store.moveStage(declined.id, { from: 'proposed', to: 'declined', actor: board, reason: 'No' });
  expect(await shown()).toBe(false);

  // A contact who read entrant contacts must delete one, although the raffle itself was cancelled unpaid.
  const r = await propose();
  await store.offer(r.id, { from: 'proposed', amountMinor: null, quoteId: null, termsVersion: 't-1', actor: board });
  await store.accept(r.id, { version: 't-1', contactId, actor: ana });
  await store.setFunding(r.id, { from: 'unpaid', to: 'in_kind', actor: board });
  await store.moveStage(r.id, { from: 'offered', to: 'ready', actor: board });
  await store.openEntries(r.id, {
    rulesVersion: 'rules-1',
    rulesUrl: 'https://zurichjs.com/raffle-rules',
    closesAt: MEETUP.toISOString(),
    actor: board,
    sharing: { purpose: 'invite you to a workshop', privacyUrl: 'https://acme.example/privacy', version: 'share-1', noticeUrl: 'https://example.test/policy' },
  });
  const { entry } = await store.addEntry(r.id, { name: 'Kim', email: 'kim@x.ch', claimCode: 'ABCDE2', tokenHash: '1'.padStart(64, '0') }, at(1));
  await store.giveConsent(entry.id, { verified: true, at: at(2) });
  const share = await store.createShare(r.id, { recipientContactId: contactId, fields: ['email'], entryIds: [entry.id], expiresAt: at(60).toISOString(), actor: board });
  await store.readShare(share.id, ana, at(3));
  await store.moveStage(r.id, { from: 'open', to: 'cancelled', actor: board, reason: 'Meetup cancelled' });
  // In kind: the prize reached ZurichJS.
  expect(await shown()).toBe(true);
  return { raffle: r, entry, shown };
}

describe('who sees raffles in memory', () => {
  it('a raffle that is on, was paid or sent; not a declined proposal', async () => {
    const store = memoryRaffleStore({ now: () => at(0) });
    const { raffle, entry } = await rules(store, 's_1', 'c_1');
    await store.withdrawConsent(entry.id, at(4));
    const [task] = await store.deletionTasks(raffle.id);
    const unpaid: RaffleStore = { ...store, bySponsor: async (id) => (await store.bySponsor(id)).map((r) => ({ ...r, funding: 'unpaid' })) };
    expect(await rafflesShown({ id: 's_1', rafflesEnabled: false }, unpaid)).toBe(true);
    await store.acknowledgeDeletion(raffle.id, 'c_1', task!.shareId, task!.consentId);
    expect(await rafflesShown({ id: 's_1', rafflesEnabled: false }, unpaid)).toBe(false);
  });
});

const db = startPg();
const d = db ? describe : describe.skip;

d('who sees raffles on Postgres', () => {
  const pgdb = db as Pg;
  let pool: pg.Pool;
  beforeAll(() => {
    const migrations = join(import.meta.dirname, '../database/migrations');
    for (const f of readdirSync(migrations).sort()) pgdb.sql(readFileSync(join(migrations, f), 'utf8'));
    pool = new pg.Pool({ ...pgdb.connection, max: 2 });
  });
  afterAll(async () => {
    await pool?.end();
    pgdb.stop();
  });

  it('the same, and a deletion a contact owes keeps it shown until it is acknowledged', async () => {
    const id = pgdb.sql(
      "insert into sponsors (company_name, tier, cycle, payment_mode, status, source) values ('Acme', 'builder', 'yearly', 'card', 'active', 'invited') returning id",
    );
    pgdb.sql(`insert into "user"(id,name,email,"emailVerified") values ('u-ana','Ana','ana@acme.ch',true)`);
    const contact = pgdb.sql(`insert into sponsor_contacts (sponsor_id, email, name, role, user_id) values ('${id}', 'ana@acme.ch', 'Ana', 'primary', 'u-ana') returning id`);
    const store = postgresRaffleStore(pool);
    const { raffle, entry } = await rules(store, id, contact);
    await store.withdrawConsent(entry.id, at(4));
    const [task] = await store.deletionTasks(raffle.id);
    const unpaid: RaffleStore = { ...store, bySponsor: async (sid) => (await store.bySponsor(sid)).map((r) => ({ ...r, funding: 'unpaid' })) };
    expect(await rafflesShown({ id, rafflesEnabled: false }, unpaid)).toBe(true);
    expect(await store.acknowledgeDeletion(raffle.id, contact, task!.shareId, task!.consentId)).toBe(true);
    expect(await rafflesShown({ id, rafflesEnabled: false }, unpaid)).toBe(false);
  });
});
