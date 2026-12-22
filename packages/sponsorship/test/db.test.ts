/**
 * The sponsorship migration on a real (local) Postgres, after every earlier migration,
 * and the Postgres store against it. Skips when Postgres is not installed.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startPg, type Pg } from '../../membership/test/pg.ts';
import { contactRequestRules } from './contact-requests.ts';
import {
  ContactRequired,
  DuplicateContact,
  DuplicatePartner,
  StalePartner,
  NotFound,
  TransitionError,
  postgresPartners,
  postgresStore,
  type NewPartner,
  type NewSponsor,
  type SponsorStore,
} from '../src/index.ts';

const migrations = join(import.meta.dirname, '../../../apps/web/database/migrations');
const db = startPg();
const d = db ? describe : describe.skip;

const board = { kind: 'board', id: 'admin' } as const;
const stripe = { kind: 'stripe', id: 'evt_1' } as const;
const sponsorActor = { kind: 'sponsor', id: 'u-ada' } as const;

const acme: NewSponsor = {
  companyName: 'Acme',
  legalName: 'Acme Switzerland AG',
  billingAddress: 'Hardstrasse 1\n8005 Zürich',
  vatId: null,
  website: 'https://acme.ch',
  tier: 'friend',
  cycle: 'quarterly',
  paymentMode: 'card',
  status: 'pending',
  source: 'invited',
  startedAt: null,
  paidUntil: null,
  pricePerMeetup: null,
  notes: 'Met at the conference',
};

const SPONSOR = acme;

d('sponsorship database', () => {
  const pgdb = db as Pg;
  let pool: pg.Pool;
  let store: SponsorStore;

  beforeAll(() => {
    for (const f of readdirSync(migrations).sort()) pgdb.sql(readFileSync(join(migrations, f), 'utf8'));
    pool = new pg.Pool({ ...pgdb.connection, max: 2 });
    store = postgresStore(pool);
  });
  afterAll(async () => {
    await pool?.end();
    pgdb.stop();
  });

  it('creates a sponsor and its first contact with an audit row, in one statement', async () => {
    const { sponsor, contact } = await store.create(acme, { email: 'Ada@Acme.ch', name: 'Ada', role: 'primary' }, board);
    expect(sponsor).toMatchObject({ companyName: 'Acme', status: 'pending', paidUntil: null, endsAt: null });
    expect(sponsor).not.toHaveProperty('sponsorRef');
    expect(contact).toMatchObject({ email: 'ada@acme.ch', sponsorId: sponsor.id, role: 'primary' });
    expect((await store.events(sponsor.id)).map((e) => e.type)).toEqual(['created']);
    await expect(store.create(acme, { email: 'ADA@acme.ch', name: 'Ada', role: 'primary' }, board)).rejects.toBeInstanceOf(DuplicateContact);
    // The failed create left no sponsor behind.
    expect(await store.search({ q: 'acme' })).toHaveLength(1);
  });

  it('links a contact to a sign-in user and finds the sponsor by user, email and search', async () => {
    pgdb.sql(`insert into "user" (id, name, email, "emailVerified") values ('u-ada', '', 'ada@acme.ch', true)`);
    const c = (await store.contactByEmail('ada@acme.ch'))!;
    await store.linkContact(c.id, 'u-ada');
    expect((await store.contactByUser('u-ada'))?.id).toBe(c.id);
    expect(await store.search({ q: 'Ada' })).toHaveLength(0);
    expect(await store.search({ q: 'switzerland' })).toHaveLength(1);
    expect(await store.search({ q: 'nobody' })).toHaveLength(0);
    expect(await store.statusCounts()).toEqual({ pending: 1 });
    expect(await store.get('not-a-uuid')).toBeNull();
  });

  it('updates fields and dates, and moves through the statuses with compare-and-set', async () => {
    const s = (await store.search({ q: 'acme' }))[0]!;
    await store.linkStripe(s.id, { customerId: 'cus_acme', subscriptionId: 'sub_acme' }, stripe);
    const updated = await store.update(s.id, { paidUntil: '2027-02-18', startedAt: '2026-11-18' }, stripe);
    expect(updated).toMatchObject({ paidUntil: '2027-02-18', startedAt: '2026-11-18', stripeSubscriptionId: 'sub_acme' });
    await store.transition(s.id, { from: 'pending', to: 'active', actor: stripe });
    await expect(store.transition(s.id, { from: 'pending', to: 'active', actor: stripe })).rejects.toBeInstanceOf(TransitionError);
    const ending = await store.transition(s.id, { to: 'ending', actor: sponsorActor, endsAt: '2027-02-18' });
    expect(ending).toMatchObject({ status: 'ending', endsAt: '2027-02-18' });
    const ended = await store.transition(s.id, { to: 'ended', actor: stripe, reason: 'cancelled' });
    expect(ended).toMatchObject({ status: 'ended', endedReason: 'cancelled', endsAt: '2027-02-18' });
    expect((await store.byStripeSubscription('sub_acme'))?.id).toBe(s.id);
    const types = (await store.events(s.id)).map((e) => e.type);
    expect(types).toEqual(['created', 'stripe_linked', 'updated', 'status_changed', 'status_changed', 'status_changed']);
    const last = (await store.events(s.id)).at(-1)!;
    expect(last).toMatchObject({ fromStatus: 'ending', toStatus: 'ended', actor: stripe, payload: { reason: 'cancelled' } });
  });

  it('replaces a bundle of meetups, and links and clears Stripe ids', async () => {
    const s = (await store.search({ q: 'acme' }))[0]!;
    await store.setMeetups(
      s.id,
      [
        { eventId: 'e1', title: 'December', date: '2026-12-09' },
        { eventId: 'e2', title: 'January', date: '2027-01-13' },
      ],
      board,
    );
    const moved = await store.setMeetups(
      s.id,
      [
        { eventId: 'e2', title: 'January (moved)', date: '2027-01-20' },
        { eventId: 'e3', title: 'February', date: '2027-02-10' },
      ],
      board,
    );
    expect(moved).toEqual([
      { eventId: 'e2', title: 'January (moved)', date: '2027-01-20' },
      { eventId: 'e3', title: 'February', date: '2027-02-10' },
    ]);
    const linked = await store.linkStripe(s.id, { checkoutSessionId: 'cs_test_1', paymentLinkId: 'plink_1', paymentLinkUrl: 'https://buy.stripe.com/x' }, stripe);
    expect(linked).toMatchObject({ checkoutSessionId: 'cs_test_1', stripeSubscriptionId: 'sub_acme', paymentLinkId: 'plink_1' });
    expect((await store.byPaymentLink('plink_1'))?.id).toBe(s.id);
    const cleared = await store.linkStripe(s.id, { subscriptionId: null, checkoutSessionId: null }, stripe);
    expect(cleared).toMatchObject({ stripeSubscriptionId: null, checkoutSessionId: null, stripeCustomerId: 'cus_acme' });
    await store.log(s.id, 'payment_recorded', board, { amount: 840 });
    expect((await store.events(s.id)).at(-1)).toMatchObject({ type: 'payment_recorded', payload: { amount: 840 } });
  });

  it('covers meetups for any cycle and keeps the rows it takes off', async () => {
    const s = (await store.search({ q: 'acme' }))[0]!;
    // The bundle test above left e2 and e3 covered.
    await store.cover(s.id, { eventId: 'e4', title: 'March', date: '2027-03-10' }, board);
    expect((await store.uncover(s.id, 'e2', board)).map((m) => m.eventId)).toEqual(['e3', 'e4']);
    await expect(store.uncover(s.id, 'e2', board)).rejects.toThrow(/No covered meetup/);
    const history = await store.coverage(s.id);
    expect(history.map((r) => [r.eventId, r.confirmedBy, r.removedBy])).toEqual([
      ['e1', 'board', 'board'],
      ['e2', 'board', 'board'],
      ['e3', 'board', null],
      ['e4', 'board', null],
    ]);
    expect(history[0]).toMatchObject({ date: '2026-12-09', removedAt: expect.any(String), confirmedAt: expect.any(String) });
    // Covering a meetup that was taken off confirms it again, by the new actor.
    await store.cover(s.id, { eventId: 'e1', title: 'December', date: '2026-12-09' }, sponsorActor);
    expect((await store.coverage(s.id)).find((r) => r.eventId === 'e1')).toMatchObject({ confirmedBy: 'sponsor', removedAt: null, removedBy: null });
    expect((await store.events(s.id)).slice(-3).map((e) => e.type)).toEqual(['meetup_covered', 'meetup_uncovered', 'meetup_covered']);
    expect(pgdb.fails(`update sponsor_meetups set removed_at = now() where event_id = 'e3'`)).toMatch(/removed_pair/);
  });

  it('creates a running import with its meetups, and moves a contact nobody accepted, in one statement', async () => {
    const { sponsor: globex } = await store.create({ ...acme, companyName: 'Globex' }, { email: 'hank@globex.com', name: 'Hank', role: 'primary' }, board);
    const pat = await store.addContact(globex.id, { email: 'pat@initech.com', name: 'Pat', role: 'other', addedBy: 'sponsor' }, sponsorActor);
    const { sponsor, contact } = await store.create(
      { ...acme, companyName: 'Initech', cycle: 'once', status: 'active', source: 'imported', paymentMode: 'manual', startedAt: '2026-11-01', paidUntil: '2026-12-10' },
      { email: 'pat@initech.com', name: 'Pat Doe', role: 'primary', addedBy: 'board' },
      board,
      { meetups: [{ eventId: 'e1', title: 'December', date: '2026-12-09' }], claimUnconfirmed: true },
    );
    expect(sponsor).toMatchObject({ status: 'active', paidUntil: '2026-12-10' });
    expect(contact).toMatchObject({ id: pat.id, sponsorId: sponsor.id, addedBy: 'board' });
    expect((await store.contacts(globex.id)).map((c) => c.email)).toEqual(['hank@globex.com']);
    expect(await store.meetups(sponsor.id)).toEqual([{ eventId: 'e1', title: 'December', date: '2026-12-09' }]);
    expect((await store.events(sponsor.id)).map((e) => e.type).sort()).toEqual(['created', 'meetups_set']);
    expect((await store.events(globex.id)).at(-1)).toMatchObject({ type: 'contact_removed', payload: { contactId: pat.id, movedTo: sponsor.id } });
    // A contact someone accepted (or the board added) is never moved.
    await expect(
      store.create({ ...acme, companyName: 'Other' }, { email: 'hank@globex.com', name: 'Hank', role: 'primary' }, board, { claimUnconfirmed: true }),
    ).rejects.toBeInstanceOf(DuplicateContact);
    expect(await store.search({ q: 'Other' })).toHaveLength(0);
  });

  it('writes a Stripe link only while the expected value is still there', async () => {
    const s = (await store.search({ q: 'Globex' }))[0]!;
    expect(await store.linkStripeIf(s.id, { paymentLinkId: null }, { paymentLinkId: 'plink_a', paymentLinkUrl: 'https://buy.stripe.com/a' }, stripe)).toMatchObject({
      paymentLinkId: 'plink_a',
    });
    expect(await store.linkStripeIf(s.id, { paymentLinkId: null }, { paymentLinkId: 'plink_b', paymentLinkUrl: 'https://buy.stripe.com/b' }, stripe)).toBeNull();
    expect(await store.linkStripeIf(s.id, { paymentLinkId: 'plink_a' }, { paymentLinkId: null, paymentLinkUrl: null }, stripe)).toMatchObject({ paymentLinkId: null });
    expect(await store.linkStripeIf(s.id, { paymentLinkId: null, status: 'active' }, { paymentLinkId: 'plink_c', paymentLinkUrl: 'https://buy.stripe.com/c' }, stripe)).toBeNull();
    expect(
      await store.linkStripeIf(s.id, { paymentLinkId: null, status: s.status }, { paymentLinkId: 'plink_c', paymentLinkUrl: 'https://buy.stripe.com/c' }, stripe),
    ).toMatchObject({
      paymentLinkId: 'plink_c',
    });
  });

  it('writes notices with a status change, once per key, and hands each to one sender at a time', async () => {
    const { sponsor } = await store.create({ ...acme, companyName: 'Noticed' }, { email: 'n@noticed.ch', name: 'N', role: 'primary' }, board);
    const notice = (key: string) => ({ key, body: { kind: 'slack', text: key } });
    await store.transition(sponsor.id, { from: 'pending', to: 'active', actor: stripe, notices: [notice('welcome'), notice('welcome:slack')] });
    // A refused change writes no notice.
    await expect(store.transition(sponsor.id, { from: 'pending', to: 'active', actor: stripe, notices: [notice('never')] })).rejects.toBeInstanceOf(TransitionError);
    expect(await store.queueNotices(sponsor.id, [notice('welcome'), notice('renewal')])).toBe(1);
    const first = await store.claimNotices({ sponsorId: sponsor.id, limit: 10 });
    expect(first.map((n) => n.key)).toEqual(['welcome', 'welcome:slack', 'renewal']);
    expect(await store.claimNotices({ sponsorId: sponsor.id, limit: 10 })).toEqual([]);
    await store.noticeDone(first[0]!.id);
    await store.noticeDone(first[1]!.id, 'Slack 500');
    const again = await store.claimNotices({ limit: 10 });
    expect(again.map((n) => [n.key, n.attempts, n.lastError])).toEqual([['welcome:slack', 2, 'Slack 500']]);
    expect(pgdb.sql(`select count(*) from sponsor_notices where key = 'never'`)).toBe('0');
  });

  it('writes a signed copy with its agreement and a receipt with its mark, in one step each', async () => {
    const { sponsor } = await store.create({ ...acme, companyName: 'Owed' }, { email: 'o@owed.ch', name: 'O', role: 'primary' }, board);
    const ag = await store.acceptAgreement(
      sponsor.id,
      { version: '2026-11-18', signerName: 'O', signerTitle: 'CEO', signerEmail: 'o@owed.ch', context: 'start', summary: 'Friend' },
      sponsorActor,
      (saved) => [{ key: `copy:${saved.id}`, body: { kind: 'email', at: saved.acceptedAt } }],
    );
    expect(pgdb.sql(`select body->>'at' from sponsor_notices where key = 'copy:${ag.id}'`)).not.toBe('');
    // The notice key is taken already: the whole write fails, the agreement is not saved either.
    await expect(
      store.acceptAgreement(
        sponsor.id,
        { version: '2026-11-18', signerName: 'O', signerTitle: 'CEO', signerEmail: 'o@owed.ch', context: 'start', summary: 'Friend' },
        sponsorActor,
        () => [
          { key: `copy:${ag.id}`, body: { bad: true } },
          { key: 'x'.repeat(301), body: {} },
        ],
      ),
    ).rejects.toThrow();
    expect(await store.agreements(sponsor.id)).toHaveLength(1);
    const finish = () => store.queueNotices(sponsor.id, [{ key: 'receipt:1', body: {} }], { type: 'payment_recorded', actor: board, payload: { paidUntil: '2027-01-01' } });
    expect((await Promise.all([finish(), finish()])).sort()).toEqual([0, 1]);
    await expect(
      store.queueNotices(sponsor.id, [{ key: 'y'.repeat(301), body: {} }], { type: 'payment_recorded', actor: board, payload: { paidUntil: '2027-02-01' } }),
    ).rejects.toThrow();
    expect((await store.events(sponsor.id)).filter((e) => e.type === 'payment_recorded').map((e) => e.payload.paidUntil)).toEqual(['2027-01-01']);
  });

  it('decides a failed and a paid invoice handled at the same moment one after the other: the payment wins', async () => {
    const { sponsor } = await store.create({ ...acme, companyName: 'Crossed', status: 'active' }, { email: 'c@crossed.ch', name: 'C', role: 'primary' }, board);
    await store.linkStripe(sponsor.id, { subscriptionId: 'sub_crossed' }, stripe);
    const notice = [{ key: 'overdue:in_x', body: {} }];
    // Whichever takes the row first, the other sees it: paid first, the failure changes nothing;
    // failed first, the payment clears "payment overdue".
    await Promise.all([
      store.paidInvoice(sponsor.id, { offerId: sponsor.id, subscriptionId: 'sub_crossed', invoice: 'in_x' }, stripe, { clearOverdue: true }),
      store.overdueInvoice(sponsor.id, { invoice: 'in_x', subscriptionId: 'sub_crossed', payload: {} }, stripe, notice),
    ]);
    expect((await store.get(sponsor.id))?.status).toBe('active');
    // A failure for another subscription, or for an invoice already paid, changes nothing.
    expect((await store.overdueInvoice(sponsor.id, { invoice: 'in_y', subscriptionId: 'sub_old', payload: {} }, stripe, [])).outcome).toBe('stale');
    expect((await store.overdueInvoice(sponsor.id, { invoice: 'in_x', subscriptionId: 'sub_crossed', payload: {} }, stripe, [])).outcome).toBe('paid');
    // A genuine failure: overdue, with its notice in the same write; the payment then clears it.
    const r = await store.overdueInvoice(sponsor.id, { invoice: 'in_z', subscriptionId: 'sub_crossed', payload: { event: 'invoice.payment_failed' } }, stripe, [
      { key: 'overdue:in_z', body: {} },
    ]);
    expect(r).toMatchObject({ outcome: 'overdue', sponsor: { status: 'past_due' } });
    expect(pgdb.sql(`select count(*) from sponsor_notices where key = 'overdue:in_z'`)).toBe('1');
    expect((await store.overdueInvoice(sponsor.id, { invoice: 'in_z', subscriptionId: 'sub_crossed', payload: {} }, stripe, [])).outcome).toBe('overdue');
    expect(await store.paidInvoice(sponsor.id, { offerId: sponsor.id, subscriptionId: 'sub_crossed', invoice: 'in_z', created: 1 }, stripe, { clearOverdue: true })).toMatchObject({
      status: 'active',
    });
  });

  it('rejects both a retired subscription and an invoice for a previous offer before recording payment', async () => {
    const { sponsor } = await store.create({ ...acme, status: 'active' }, { email: 'restart@example.test', name: 'Owner', role: 'primary' }, board);
    await store.linkStripe(sponsor.id, { subscriptionId: 'sub_prior' }, stripe);
    await store.transition(sponsor.id, { from: 'active', to: 'ended', reason: 'cancelled', actor: board });
    await store.linkStripe(sponsor.id, { subscriptionId: null }, stripe);
    await store.transition(sponsor.id, { from: 'ended', to: 'pending', actor: sponsorActor });
    const offer = (await store.events(sponsor.id)).at(-1)!.id;
    for (const [subscriptionId, offerId] of [
      ['sub_prior', offer],
      ['sub_unknown', sponsor.id],
    ] as const) {
      await store.paidInvoice(sponsor.id, { invoice: 'in_old_offer', subscriptionId, offerId }, stripe, { clearOverdue: true });
    }
    expect((await store.events(sponsor.id)).some((e) => e.type === 'invoice_paid')).toBe(false);
    expect(await store.get(sponsor.id)).toMatchObject({ status: 'pending', stripeSubscriptionId: null });
  });

  it('keeps a payment link attempt or switches it off, never both, even at the same time', async () => {
    const { sponsor: s } = await store.create({ ...acme, companyName: 'Initech', cycle: 'once' }, { email: 'ada@initech.ch', name: 'Ada', role: 'primary' }, board);
    const keep = (key: string, id: string) =>
      store.linkStripeIf(s.id, { paymentLinkId: null, status: 'pending', attempt: key }, { paymentLinkId: id, paymentLinkUrl: `https://buy.stripe.com/${id}` }, stripe);
    const a = await store.beginLinkAttempt(s.id, 'line_items[0][price]=price_1');
    const b = await store.beginLinkAttempt(s.id, 'line_items[0][price]=price_1');
    expect(a).toMatchObject({ sponsorId: s.id, state: 'open', linkId: null });
    await store.linkAttemptCreated(a.key, 'plink_a');
    await store.linkAttemptCreated(b.key, 'plink_b');
    // Kept and claimed for cleanup at the same moment: exactly one wins.
    const [kept, claimed] = await Promise.all([keep(a.key, 'plink_a'), store.claimLinkCleanup(a.key)]);
    expect([!!kept, claimed].filter(Boolean)).toHaveLength(1);
    const unsettled = await store.unsettledLinkAttempts({ sponsorId: s.id, limit: 10 });
    expect(unsettled.map((x) => x.key).sort()).toEqual((kept ? [b.key] : [a.key, b.key]).sort());
    // A second link is never kept over the first, and a kept one is never claimed.
    if (kept) {
      expect(await keep(b.key, 'plink_b')).toBeNull();
      expect(await store.claimLinkCleanup(a.key)).toBe(false);
    }
    expect(await store.claimLinkCleanup(b.key)).toBe(true);
    await store.linkAttemptClosed(b.key);
    expect(await store.unsettledLinkAttempts({ sponsorId: s.id, limit: 10 })).toHaveLength(kept ? 0 : 1);
    expect(await store.unsettledLinkAttempts({ sponsorId: 'not-a-uuid', limit: 10 })).toEqual([]);
  });

  it('never removes the last confirmed primary contact, even with two removals at once', async () => {
    const { sponsor, contact } = await store.create({ ...acme, companyName: 'Primaries' }, { email: 'p1@primaries.ch', name: 'P1', role: 'primary' }, board);
    const pending = await store.addContact(sponsor.id, { email: 'p0@primaries.ch', name: 'P0', role: 'primary', addedBy: 'sponsor' }, sponsorActor);
    await expect(store.removeContact(contact.id, board)).rejects.toBeInstanceOf(ContactRequired);
    const second = await store.addContact(sponsor.id, { email: 'p2@primaries.ch', name: 'P2', role: 'primary' }, board);
    const results = await Promise.allSettled([store.removeContact(contact.id, board), store.removeContact(second.id, board)]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect((await store.contacts(sponsor.id)).filter((c) => c.role === 'primary' && c.addedBy !== 'sponsor')).toHaveLength(1);
    await store.removeContact(pending.id, board);
    await expect(store.removeContact('not-a-uuid', board)).rejects.toBeInstanceOf(NotFound);
  });

  contactRequestRules(() => store, acme);

  it('answers one request from three places at once without a deadlock, and once', async () => {
    const { sponsor, contact } = await store.create({ ...acme, companyName: 'Race' }, { email: 'ada@race.ch', name: 'Ada', role: 'primary' }, board);
    const wide = new pg.Pool({ ...pgdb.connection, max: 6 });
    const racing = postgresStore(wide);
    try {
      for (let i = 0; i < 15; i++) {
        const email = `p${i}@race.ch`;
        await store.requestContact(sponsor.id, { name: 'P', email, note: null, requestedBy: contact.id }, sponsorActor);
        const [r] = await store.openContactRequests(sponsor.id);
        const results = await Promise.allSettled([
          racing.fulfilContactRequest(sponsor.id, r!.id, 'other', board),
          racing.addContact(sponsor.id, { email, name: 'P', role: 'other' }, board),
          racing.declineContactRequest(sponsor.id, r!.id, board),
          racing.fulfilContactRequest(sponsor.id, r!.id, 'billing', board),
        ]);
        for (const x of results) if (x.status === 'rejected') expect([DuplicateContact, TransitionError].some((e) => x.reason instanceof e)).toBe(true);
        expect(await store.openContactRequests(sponsor.id)).toEqual([]);
        // Declined or not, the board added them by hand.
        expect((await store.contactByEmail(email))?.sponsorId).toBe(sponsor.id);
      }
    } finally {
      await wide.end();
    }
  });

  it('the request table refuses a half-resolved row and a second open one', async () => {
    const { sponsor } = await store.create({ ...acme, companyName: 'Strict' }, { email: 'ada@strict.ch', name: 'Ada', role: 'primary' }, board);
    const insert = (cols: string, values: string) => `insert into sponsor_contact_requests (sponsor_id, name, email${cols}) values ('${sponsor.id}', 'P', 'p@strict.ch'${values})`;
    expect(pgdb.fails(insert(', status', ", 'added'"))).toMatch(/resolved_when_not_open/);
    expect(pgdb.fails(insert(', resolved_at', ', now()'))).toMatch(/resolved_when_not_open/);
    pgdb.sql(insert('', ''));
    expect(pgdb.fails(insert('', ''))).toMatch(/sponsor_contact_requests_one_open/);
  });

  it('keeps the audit log append-only', () => {
    expect(pgdb.fails('delete from sponsor_events')).toMatch(/append-only/);
  });

  it('records agreements, logos and contracts', async () => {
    const s = (await store.get((await store.contactByEmail('ada@acme.ch'))!.sponsorId))!;
    const ag = await store.acceptAgreement(
      s.id,
      { version: '2026-11-18', signerName: 'Ada', signerTitle: 'CTO', signerEmail: 'ada@acme.ch', context: 'start', summary: 'Community Friend, quarterly' },
      sponsorActor,
    );
    expect(ag.acceptedAt).toMatch(/T/);
    expect((await store.agreements(s.id))[0]?.version).toBe('2026-11-18');

    const logo = await store.addLogo(
      s.id,
      { blobKey: `logos/${s.id}/1.svg`, contentType: 'image/svg+xml', bytes: 1200, filename: 'acme.svg', uploadedBy: 'ada@acme.ch' },
      sponsorActor,
    );
    expect((await store.getLogo(logo.id))?.filename).toBe('acme.svg');
    const doc = await store.addDocument(s.id, { blobKey: `contracts/${s.id}/1.pdf`, filename: 'contract.pdf', bytes: 5000, signedOn: '2026-11-10', uploadedBy: 'board' }, board);
    expect(doc).toMatchObject({ kind: 'contract', signedOn: '2026-11-10' });
    expect((await store.documents(s.id)).map((d) => d.id)).toEqual([doc.id]);
    expect(pgdb.fails(`insert into sponsor_logos (sponsor_id, blob_key, content_type, bytes, filename, uploaded_by) values ('${s.id}', 'x', 'text/html', 10, 'x', 'x')`)).toMatch(
      /check/,
    );
  });

  it('summarises many sponsors in four queries, as their own reads do', async () => {
    const acmeId = (await store.contactByEmail('ada@acme.ch'))!.sponsorId;
    const { sponsor: bare } = await store.create({ ...acme, companyName: 'Bare' }, { email: 'b@bare.ch', name: 'B', role: 'primary' }, board);
    let queries = 0;
    const counted = postgresStore({ query: (text, params) => (queries++, pool.query(text, params)) });
    const summaries = await counted.summaries([acmeId, bare.id, 'not-a-uuid']);
    expect(queries).toBe(4);
    for (const id of [acmeId, bare.id])
      expect(summaries.get(id)).toEqual({
        meetups: await store.meetups(id),
        hasContract: (await store.documents(id)).length > 0,
        latestLogo: (await store.logos(id))[0] ?? null,
        openRequests: 0,
      });
    expect(summaries.get(acmeId)).toMatchObject({ hasContract: true, latestLogo: { filename: 'acme.svg' } });
    expect(summaries.get(acmeId)?.meetups.map((m) => m.eventId)).toEqual(['e1', 'e3', 'e4']);
    expect(summaries.get('not-a-uuid')).toEqual({ meetups: [], hasContract: false, latestLogo: null, openRequests: 0 });
    const mixedCase = await counted.summaries([acmeId, acmeId.toUpperCase(), bare.id]);
    expect(mixedCase.get(acmeId.toUpperCase())).toEqual(summaries.get(acmeId));
    expect(mixedCase.get(acmeId)).toEqual(summaries.get(acmeId));
    expect(mixedCase.get(bare.id)).toEqual(summaries.get(bare.id));
  });

  it('says which of many sponsorships ever ran in one query, as their own events do', async () => {
    const add = async (n: number, path: ('active' | 'pending')[], reason: 'withdrawn' | 'completed') => {
      const { sponsor: s } = await store.create({ ...acme, companyName: `Ran ${n}` }, { email: `ran-${n}@x.ch`, name: 'R', role: 'primary' }, board);
      for (const to of path) {
        if (to === 'pending') await store.transition(s.id, { to: 'ended', actor: board, reason: 'completed' });
        await store.transition(s.id, { to, actor: board });
      }
      await store.transition(s.id, { to: 'ended', actor: board, reason });
      return s.id;
    };
    const { sponsor: imported } = await store.create({ ...acme, companyName: 'Ran import', status: 'active' }, { email: 'ran-import@x.ch', name: 'R', role: 'primary' }, board);
    const ids = [await add(1, ['active'], 'completed'), await add(2, [], 'withdrawn'), await add(3, ['active', 'pending'], 'withdrawn'), imported.id];
    let queries = 0;
    const counted = postgresStore({ query: (text, params) => (queries++, pool.query(text, params)) });
    const ran = await counted.everRan([...ids, 'not-a-uuid']);
    expect(queries).toBe(1);
    const each = await Promise.all(ids.map(async (id) => (await store.events(id)).some((e) => e.toStatus === 'active')));
    expect(each).toEqual([true, false, true, true]);
    expect(ids.map((id) => ran.has(id))).toEqual(each);
    expect(ran.has('not-a-uuid')).toBe(false);
    expect(await counted.everRan([ids[0]!.toUpperCase()])).toEqual(new Set([ids[0]!.toUpperCase()]));
    // Nothing to ask about: no query.
    expect(await counted.everRan(['not-a-uuid'])).toEqual(new Set());
    expect(queries).toBe(2);
  });

  it('handles each Stripe event once, separately from memberships', async () => {
    expect(await store.stripeEventSeen('evt_9')).toBe(false);
    await store.markStripeEvent('evt_9', 'invoice.paid');
    await store.markStripeEvent('evt_9', 'invoice.paid');
    expect(await store.stripeEventSeen('evt_9')).toBe(true);
    expect(pgdb.sql(`select count(*) from stripe_events where id = 'evt_9'`)).toBe('0');
  });

  it('keeps partner records with up to two logo files each, replaced by variant', async () => {
    const partners = postgresPartners(pool);
    const acme: NewPartner = {
      id: 'acme',
      name: 'Acme',
      url: 'https://acme.ch',
      kinds: ['sponsor', 'venue'],
      tier: 'friend',
      current: true,
      delisted: false,
      description: null,
      blurb: null,
      allowReferrer: false,
      logoBackground: '#635bff',
      logoKnockout: false,
      venueNames: [],
      supportedEvents: [],
    };
    expect(await partners.create(acme)).toMatchObject({ id: 'acme', kinds: ['sponsor', 'venue'], logoBackground: '#635bff' });
    await expect(partners.create(acme)).rejects.toBeInstanceOf(DuplicatePartner);
    expect(await partners.update('acme', { current: false, tier: null, logoBackground: null })).toMatchObject({ current: false, tier: null, logoBackground: null, name: 'Acme' });

    // A save of what was read before another save is refused; a logo does not count as one.
    const seen = (await partners.get('acme'))!.updatedAt;
    const saved = await partners.update('acme', { description: 'One' }, seen);
    expect(saved.updatedAt > seen).toBe(true);
    await expect(partners.update('acme', { description: 'Two' }, seen)).rejects.toBeInstanceOf(StalePartner);
    await expect(partners.update('nobody', { description: 'Two' }, seen)).rejects.toThrow('No partner');

    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 10"/>');
    const first = await partners.setLogo('acme', 'colour', { contentType: 'image/svg+xml', filename: 'acme.svg', data: svg, ratio: 2, opaque: false });
    const second = await partners.setLogo('acme', 'colour', { contentType: 'image/svg+xml', filename: 'acme-2.svg', data: svg, ratio: 2, opaque: false });
    await partners.setLogo('acme', 'mono', { contentType: 'image/svg+xml', filename: 'acme-black.svg', data: svg, ratio: null, opaque: false });
    // A new upload has a new id (a new address on the site) and the old file is gone.
    expect(second.id).not.toBe(first.id);
    expect(await partners.logoFile(first.id)).toBeNull();
    expect(new TextDecoder().decode((await partners.logoFile(second.id))!.data)).toContain('viewBox');
    const got = (await partners.get('acme'))!;
    expect(got.logos.colour).toMatchObject({ filename: 'acme-2.svg', ratio: 2, bytes: svg.length });
    expect(got.logos.mono?.filename).toBe('acme-black.svg');
    expect((await partners.logoFiles()).map((l) => l.variant).sort()).toEqual(['colour', 'mono']);
    expect((await partners.list()).map((p) => p.id)).toEqual(['acme']);

    const events = [{ event: 'sep-2026', role: 'venue' as const }];
    await partners.update('acme', { description: null }, saved.updatedAt);
    await partners.update('acme', { venueNames: ['Acme Labs', 'Acme'], supportedEvents: events });
    expect(await partners.get('acme')).toMatchObject({ venueNames: ['Acme Labs', 'Acme'], supportedEvents: events });

    // A sponsorship can only be linked to a partner that exists.
    const linked = (partnerId: string, email: string) =>
      postgresStore(pool).create({ ...SPONSOR, companyName: 'Linked' }, { email, name: 'L', role: 'primary' }, board, { partnerId });
    expect((await linked('acme', 'linked@acme.ch')).sponsor.partnerId).toBe('acme');
    await expect(linked('nobody', 'other@acme.ch')).rejects.toThrow('sponsors_partner_fkey');

    await partners.removeLogo('acme', 'mono');
    expect((await partners.get('acme'))!.logos.mono).toBeUndefined();
    await expect(partners.setLogo('nobody', 'colour', { contentType: 'image/png', filename: 'x.png', data: svg, ratio: null, opaque: false })).rejects.toThrow('No partner');
    expect(await partners.get('nobody')).toBeNull();
    expect(pgdb.fails(`insert into partners (id, name) values ('Not An Id', 'x')`)).toMatch(/check/);
    expect(pgdb.fails(`insert into partners (id, name, logo_background) values ('x', 'x', 'purple')`)).toMatch(/check/);
  });

  it('offers raffles to nobody by default; the board’s switch is saved with its history', async () => {
    const { sponsor: s } = await store.create({ ...acme, companyName: 'Raffle GmbH' }, { email: 'r@raffle.example', name: 'R', role: 'primary' }, board);
    expect(s.rafflesEnabled).toBe(false);
    expect(await store.update(s.id, { rafflesEnabled: true }, board)).toMatchObject({ rafflesEnabled: true });
    expect(await store.get(s.id)).toMatchObject({ rafflesEnabled: true });
    expect((await store.events(s.id)).at(-1)).toMatchObject({ type: 'updated', actor: board, payload: { fields: ['rafflesEnabled'], rafflesEnabled: true } });
    await store.update(s.id, { rafflesEnabled: false }, board);
    expect((await store.events(s.id)).at(-1)).toMatchObject({ payload: { rafflesEnabled: false } });
  });
});
