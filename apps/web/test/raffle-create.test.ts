/**
 * The board adds a raffle for a sponsor (POST /api/membership/admin/raffles), on the in-memory stores
 * and on a real Postgres: drafts the sponsor never sees, offering at once, double clicks and retries,
 * the email an offer owes (queued in its commit, sent once, retried, and only while the offer is open)
 * and the rules an offer keeps (the raffle terms, a paid sponsorship, the host meetup, the total seen).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { memoryRaffleStore, type Raffle, type RaffleStore } from '@zurichjs/raffle';
import { memoryFeeStore, memoryStore, postgresStore, type FeeStore, type NewSponsor, type SponsorStore } from '@zurichjs/sponsorship';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startPg } from '../../../packages/membership/test/pg.ts';
import { handleAdminRaffle } from '../src/pages/api/membership/admin/raffles/[id]/index.ts';
import { handleAddRaffle, handleAdminRaffles } from '../src/pages/api/membership/admin/raffles/index.ts';
import { handleRafflePreview } from '../src/pages/api/membership/admin/raffles/preview.ts';
import { handleCoverage } from '../src/pages/api/sponsorship/coverage.ts';
import { handleSponsorMe } from '../src/pages/api/sponsorship/me.ts';
import { handleRaffleAnswer } from '../src/pages/api/sponsorship/raffles/[id]/index.ts';
import { handleShareRead } from '../src/pages/api/sponsorship/raffles/[id]/share.ts';
import { handleRaffles } from '../src/pages/api/sponsorship/raffles/index.ts';
import { membershipDb } from '../src/server/membership-db.ts';
import { raffleStore } from '../src/server/raffle.ts';
import { resetRateLimits } from '../src/server/rateLimit.ts';
import { feeStore } from '../src/server/sponsor-fees.ts';
import { sendNotices } from '../src/server/sponsor-notices.ts';
import type { SponsorPolicy } from '../src/server/sponsor-policy.ts';
import { OFF } from './policy.ts';

const ADMIN = 'admin-password-for-tests';
const NOW = new Date('2026-11-30T10:00:00Z');
const POLICY: SponsorPolicy = { ...OFF, raffleTerms: { version: '2026-12-01', url: 'https://zurichjs.com/partners/raffle-terms' }, feePassThrough: { version: '2026-11-30' } };
const MEETUPS = [{ id: 'event-dec', title: 'ZurichJS Meetup December', date: '2026-12-09' }];
const PRIZE = 'Keyboard nobody saw';
const board = { kind: 'board', id: 'admin' } as const;

const db = startPg();
const pgEnv = { MEMBERSHIP_DB_URL: db ? `postgresql://postgres@localhost/postgres?host=${encodeURIComponent(db.connection.host)}` : undefined };
beforeAll(() => {
  if (!db) return;
  const migrations = join(import.meta.dirname, '../database/migrations');
  for (const f of readdirSync(migrations).sort()) db.sql(readFileSync(join(migrations, f), 'utf8'));
});
afterAll(async () => {
  if (!db) return;
  await membershipDb(pgEnv).end();
  db.stop();
});

const row = (over: Partial<NewSponsor>): NewSponsor => ({
  companyName: 'Acme',
  legalName: null,
  billingAddress: null,
  vatId: null,
  website: null,
  tier: 'builder',
  cycle: 'yearly',
  paymentMode: 'card',
  status: 'active',
  source: 'invited',
  startedAt: '2026-11-01',
  paidUntil: '2027-11-01',
  pricePerMeetup: null,
  notes: null,
  ...over,
});

const post = (body: unknown, headers: Record<string, string> = { authorization: `Bearer ${ADMIN}` }) =>
  new Request('https://zurichjs.com/x', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://zurichjs.com', ...headers },
    body: JSON.stringify(body),
  });
const get = (query = '') => new Request(`https://zurichjs.com/x${query}`, { headers: { authorization: `Bearer ${ADMIN}` } });
const read = async (r: Response | Promise<Response>) => {
  const res = await r;
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};

const kinds = [
  {
    name: 'in memory',
    skip: false,
    open: () => ({ env: {}, raffles: memoryRaffleStore({ now: () => NOW }), fees: memoryFeeStore({ now: () => NOW }), store: memoryStore({ now: () => NOW }), inject: true }),
  },
  { name: 'on Postgres', skip: !db, open: () => ({ env: pgEnv, raffles: raffleStore(pgEnv), fees: feeStore(pgEnv), store: postgresStore(membershipDb(pgEnv)), inject: false }) },
];

describe.each(kinds)('adding a raffle $name', ({ name, skip, open }) => {
  if (skip) return it.skip('needs Postgres', () => undefined);
  let raffles: RaffleStore;
  let fees: FeeStore;
  let store: SponsorStore;
  let deps: Record<string, unknown>;
  let stripe: { path: string; params: URLSearchParams }[];
  let emails: { to: string; subject: string; text: string; key: string }[];
  let notes: string[];
  let resendDown: boolean;
  let n = 0;

  beforeEach(() => {
    const s = open();
    ({ raffles, fees, store } = s);
    stripe = [];
    emails = [];
    notes = [];
    resendDown = false;
    resetRateLimits();
    const fetchFake = (async (url: string, init: RequestInit = {}) => {
      const path = new URL(url).pathname.replace('/v1/', '');
      if (url.startsWith('https://api.resend.com')) {
        if (resendDown) return new Response('', { status: 500 });
        const m = JSON.parse(String(init.body)) as { to: string[]; subject: string; text: string };
        emails.push({ to: m.to[0]!, subject: m.subject, text: m.text, key: new Headers(init.headers).get('idempotency-key') ?? '' });
        return Response.json({ id: 'email' });
      }
      stripe.push({ path, params: new URLSearchParams(String(init.body ?? '')) });
      if (path === 'prices') return Response.json({ id: `price_${stripe.length}` });
      if (path === 'payment_links') return Response.json({ id: `plink_${name.replace(/\W/g, '')}${++n}`, url: `https://buy.stripe.com/raffle_${n}` });
      throw new Error(`unexpected ${url}`);
    }) as unknown as typeof fetch;
    deps = {
      env: { ...s.env, ADMIN_PASSWORD: ADMIN, STRIPE_SECRET_KEY: 'sk_test_x', RESEND_API_KEY: 're_test', BETTER_AUTH_URL: 'https://zurichjs.com' },
      policy: POLICY,
      store,
      ...(s.inject ? { raffles, fees } : {}),
      fetch: fetchFake,
      slack: { post: async (t: string) => (notes.push(t), '1'), update: async () => undefined, reply: async () => undefined, ephemeral: async () => undefined },
      meetups: async () => MEETUPS,
      log: () => undefined,
    };
  });

  /** A sponsor with a signed-in contact. */
  const sponsor = async (over: Partial<NewSponsor> = {}) => {
    const user = { id: `u-${name}-${++n}`, email: `ana${n}-${name.length}@acme.ch` };
    if (name === 'on Postgres') db!.sql(`insert into "user"(id,name,email,"emailVerified") values ('${user.id}','Ana','${user.email}',true)`);
    const { sponsor: s } = await store.create(row(over), { email: user.email, name: 'Ana', role: 'primary' }, board);
    return { s, user };
  };
  const tariff = (version = `stripe-${name.length}-${++n}`, ratePpm = 29_000) =>
    fees.addTariff({ version, method: 'card', currency: 'chf', ratePpm, fixedMinor: 30, note: null, enteredBy: 'board' });
  const form = (sponsorId: string, over: Record<string, unknown> = {}) => ({
    requestId: crypto.randomUUID(),
    sponsorId,
    action: 'offer',
    eventId: 'event-dec',
    prize: PRIZE,
    quantity: 2,
    fulfilment: 'zurichjs',
    amountChf: '400',
    feeChoice: 'absorb',
    expectTotalMinor: 40_000,
    ...over,
  });
  const add = (body: unknown, over: object = {}) => read(handleAddRaffle(post(body), { ...deps, now: NOW.getTime(), ...over }));
  const act = (id: string, body: unknown, over: object = {}) => read(handleAdminRaffle(post(body), id, { ...deps, now: NOW.getTime(), ...over }));
  const all = (sponsorId: string) => raffles.bySponsor(sponsorId, { drafts: true });
  const openQuotes = async (list: Raffle[]) => (await Promise.all(list.map((r) => (r.quoteId ? fees.quote(r.quoteId) : null)))).filter((q) => q?.status === 'open');
  const switchedOn = async (id: string) => (await store.events(id)).filter((e) => e.type === 'updated' && JSON.stringify(e.payload).includes('affles')).length;
  /** Every answer of the sponsor's API that could name a raffle. */
  const sponsorSees = async (user: { id: string; email: string }, raffleId: string) => {
    const d = {
      ...deps,
      session: async () => user,
      now: () => NOW,
      live: async () => [{ id: 'event-dec', title: 'December', datetime: '2026-12-09T17:30:00Z', status: 'published' }],
    } as never;
    const answers = [
      await read(handleSponsorMe(get(), d)),
      await read(handleRaffles(get(), d)),
      await read(handleCoverage(get(), d)),
      await read(handleRaffleAnswer(post({ action: 'accept', confirm: true, termsVersion: '2026-12-01', quoteId: null }), raffleId, d)),
      await read(handleRaffleAnswer(post({ action: 'withdraw' }), raffleId, d)),
      await read(handleRaffleAnswer(post({ action: 'acknowledge_deletion', shareId: 'x', consentId: 'x' }), raffleId, d)),
      await read(handleShareRead(get('?s=x'), raffleId, d)),
    ];
    return { answers, text: JSON.stringify(answers), statuses: answers.map((a) => a.status) };
  };

  it('keeps a draft from every sponsor answer, refuses to offer it before the sponsorship is paid, and offers it after', async () => {
    const { s, user } = await sponsor({ status: 'pending', startedAt: null, paidUntil: null });
    await store.setMeetups(s.id, [{ eventId: 'event-dec', title: 'ZurichJS Meetup December', date: '2026-12-09' }], board);
    const blocks = await read(handleAdminRaffles(get(`?sponsorId=${s.id}`), { ...deps, now: NOW.getTime() }));
    expect(blocks.body.add).toEqual({ draft: null, offer: 'You can offer it once their sponsorship is paid.' });

    const refused = await add(form(s.id));
    expect(refused).toMatchObject({ status: 409, body: { error: 'You can offer it once their sponsorship is paid.' } });
    expect(await all(s.id)).toEqual([]);
    expect((await store.get(s.id))!.rafflesEnabled).toBe(false);

    const draft = await add(form(s.id, { action: 'draft', expectTotalMinor: undefined }));
    expect(draft).toMatchObject({
      status: 200,
      body: { raffle: { stage: 'draft', stageLabel: 'Draft', prize: PRIZE, quantity: 2, added: { amountChf: '400', feeChoice: 'absorb' }, quote: null } },
    });
    expect((await store.get(s.id))!.rafflesEnabled).toBe(true);
    const id = draft.body.raffle.id as string;
    const seen = await sponsorSees(user, id);
    expect(seen.statuses).toEqual([200, 200, 200, 404, 404, 404, 404]);
    expect(seen.text).not.toContain(PRIZE);
    expect(seen.text).not.toContain(id);
    expect(seen.answers[2]!.body.meetups).toMatchObject([{ eventId: 'event-dec', raffles: [] }]);
    // With the switch off again, the draft alone does not show raffles either.
    await store.update(s.id, { rafflesEnabled: false }, board);
    expect((await sponsorSees(user, id)).answers[0]!.body.rafflesShown).toBe(false);
    expect((await raffles.get(id))!.stage).toBe('draft');

    expect(await act(id, { action: 'offer', amountChf: '400', feeChoice: 'absorb', expectTotalMinor: 40_000 })).toMatchObject({ status: 409 });
    for (const action of ['cancel', 'hold', 'decline', 'in_kind', 'ledger', 'ready', 'open', 'resume', 'refund'])
      expect(await act(id, { action, reason: 'x', note: 'x' })).toMatchObject({ status: 409, body: { error: 'Offer the draft first.' } });

    await store.transition(s.id, { to: 'active', actor: { kind: 'stripe', id: 'evt' } });
    expect((await sponsorSees(user, id)).text).not.toContain(PRIZE);
    expect(await act(id, { action: 'offer', amountChf: '400', feeChoice: 'absorb' })).toMatchObject({ status: 409, body: { error: expect.stringMatching(/amounts changed/) } });
    const offered = await act(id, { action: 'offer', amountChf: '400', feeChoice: 'absorb', expectTotalMinor: 40_000 });
    expect(offered).toMatchObject({
      status: 200,
      body: { raffle: { id, stage: 'offered', termsVersion: '2026-12-01', quote: { base: 'CHF 400.00', surcharge: null, total: 'CHF 400.00' } } },
    });
    const d = { ...deps, session: async () => user, now: () => NOW } as never;
    const mine = await read(handleRaffles(get(), d));
    expect(mine.body.raffles).toMatchObject([{ id, stage: 'offered', prize: PRIZE, payUrl: null }]);
    // The sponsor accepts and pays as for a proposal of their own.
    const accepted = await read(handleRaffleAnswer(post({ action: 'accept', confirm: true, termsVersion: '2026-12-01', quoteId: offered.body.raffle.quote.id }), id, d));
    expect(accepted).toMatchObject({ status: 200, body: { raffle: { accepted: true, payUrl: expect.stringContaining('https://buy.stripe.com/') } } });
    expect(stripe.filter((c) => c.path === 'prices').map((c) => c.params.get('unit_amount'))).toEqual(['40000']);
    expect((await raffles.events(id)).map((e) => [e.type, e.actor.kind])).toEqual([
      ['draft_saved', 'board'],
      ['offered', 'board'],
      ['terms_accepted', 'sponsor'],
      ['payment_link_created', 'sponsor'],
    ]);
  });

  it('adds and offers once, whatever is clicked or retried', async () => {
    const { s, user } = await sponsor();
    const body = form(s.id);
    const [a, b] = await Promise.all([add(body), add(body)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(a.body.raffle).toMatchObject({ stage: 'offered', quantity: 2 });
    expect(b.body.raffle.id).toBe(a.body.raffle.id);
    // The answer was lost, and the board tries again, even after the meetup is over or the terms changed.
    expect((await add(body, { meetups: async () => [], policy: OFF })).body.raffle.id).toBe(a.body.raffle.id);
    expect((await add({ ...body, requestId: body.requestId.toUpperCase() })).body.raffle.id).toBe(a.body.raffle.id);
    // "Save as draft" from the same form does not take the offer back.
    expect((await add({ ...body, action: 'draft' })).body.raffle).toMatchObject({ id: a.body.raffle.id, stage: 'offered' });
    for (const changed of [{ prize: 'Another' }, { amountChf: '500', expectTotalMinor: 50_000 }, { quantity: 1 }, { eventId: 'event-jan' }, { fulfilment: 'in_kind' }])
      expect(await add({ ...body, ...changed })).toMatchObject({ status: 409, body: { error: expect.stringMatching(/already added a raffle/) } });
    const other = await sponsor();
    expect((await add({ ...body, sponsorId: other.s.id })).status).toBe(409);
    expect(await all(other.s.id)).toEqual([]);

    const list = await all(s.id);
    expect(list).toHaveLength(1);
    expect(await openQuotes(list)).toHaveLength(1);
    expect((await raffles.events(list[0]!.id)).map((e) => e.type)).toEqual(['draft_saved', 'offered']);
    expect(await switchedOn(s.id)).toBe(1);
    expect((await sponsorSees(user, 'none')).answers[1]!.body.raffles).toHaveLength(1);
    // A new use of the form is another raffle.
    expect((await add(form(s.id))).body.raffle.id).not.toBe(a.body.raffle.id);
  });

  it('ends offered when a draft and an offer of the same form arrive together', async () => {
    const { s } = await sponsor();
    const body = form(s.id);
    const both = await Promise.all([add({ ...body, action: 'draft' }), add(body)]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    const list = await all(s.id);
    expect(list).toMatchObject([{ stage: 'offered', amountMinor: 40_000 }]);
    expect(await openQuotes(list)).toHaveLength(1);
  });

  it('offers a draft once, and never one that was discarded', async () => {
    const { s, user } = await sponsor();
    const one = (await add(form(s.id, { action: 'draft' }))).body.raffle.id as string;
    const offer = { action: 'offer', amountChf: '400', feeChoice: 'absorb', expectTotalMinor: 40_000 };
    const clicks = await Promise.all([act(one, offer), act(one, offer)]);
    expect(clicks.map((c) => c.status).sort()).toEqual([200, 409]);
    expect(await openQuotes(await all(s.id))).toHaveLength(1);
    expect((await raffles.events(one)).filter((e) => e.type === 'offered')).toHaveLength(1);
    expect((await act(one, { action: 'discard' })).status).toBe(409);

    const two = (await add(form(s.id, { action: 'draft', prize: 'Discarded prize' }))).body.raffle.id as string;
    expect(await act(two, { action: 'discard' })).toMatchObject({ status: 200, body: { raffle: { stage: 'discarded' } } });
    expect((await act(two, { action: 'discard' })).status).toBe(409);
    expect((await act(two, offer)).status).toBe(409);
    const seen = await sponsorSees(user, two);
    expect(seen.text).not.toContain('Discarded prize');
    expect(seen.statuses.slice(3)).toEqual([404, 404, 404, 404]);

    const three = (await add(form(s.id, { action: 'draft' }))).body.raffle.id as string;
    const race = await Promise.all([act(three, offer), act(three, { action: 'discard' })]);
    expect(race.map((c) => c.status).sort()).toEqual([200, 409]);
    const after = (await raffles.get(three))!;
    expect(after.stage === 'offered' ? after.quoteId : after.stage === 'discarded' && after.quoteId === null).toBeTruthy();
  });

  it('keeps the terms gate, the host meetup and the sponsorship rule on the server', async () => {
    const { s } = await sponsor();
    expect(await add(form(s.id), { policy: OFF })).toMatchObject({ status: 409, body: { error: expect.stringMatching(/raffle terms are not approved/) } });
    expect(await add(form(s.id, { eventId: 'event-past' }))).toMatchObject({ status: 400, body: { field: 'eventId' } });
    expect(await add(form(s.id), { meetups: async () => [] })).toMatchObject({ status: 400, body: { field: 'eventId' } });
    expect(await all(s.id)).toEqual([]);
    expect((await store.get(s.id))!.rafflesEnabled).toBe(false);

    // Without approved terms a draft can wait; its meetup is checked again when it is offered.
    const draft = (await add(form(s.id, { action: 'draft' }), { policy: OFF })).body.raffle.id as string;
    const offer = { action: 'offer', amountChf: '400', feeChoice: 'absorb', expectTotalMinor: 40_000 };
    expect((await act(draft, offer, { policy: OFF })).status).toBe(409);
    expect(await act(draft, offer, { meetups: async () => [] })).toMatchObject({ status: 409, body: { error: 'The host meetup is no longer available.' } });
    expect((await raffles.get(draft))!.stage).toBe('draft');

    for (const [over, draftStatus, reason] of [
      [{ status: 'past_due' }, 200, /overdue/],
      [{ status: 'pending' }, 200, /once their sponsorship is paid/],
    ] as const) {
      const x = await sponsor(over);
      expect(await add(form(x.s.id))).toMatchObject({ status: 409, body: { error: expect.stringMatching(reason) } });
      expect((await add(form(x.s.id, { action: 'draft' }))).status).toBe(draftStatus);
    }
    const ended = await sponsor();
    await store.transition(ended.s.id, { to: 'ended', actor: board, reason: 'terminated' });
    for (const action of ['draft', 'offer']) expect(await add(form(ended.s.id, { action }))).toMatchObject({ status: 409, body: { error: 'The sponsorship has ended.' } });
    const ending = await sponsor();
    await store.transition(ending.s.id, { to: 'ending', actor: board, endsAt: '2026-12-31' });
    expect((await add(form(ending.s.id))).status).toBe(200);
  });

  it('passes the fee on only with a tariff, for the total the board saw', async () => {
    const { s, user } = await sponsor();
    const preview = (q: string) => read(handleRafflePreview(get(q), { ...deps, now: NOW.getTime() }));
    if (name === 'in memory') {
      expect(await preview('?amountChf=400&feeChoice=pass_through')).toMatchObject({ status: 409, body: { field: 'feeChoice' } });
      for (const action of ['offer', 'draft'])
        expect(await add(form(s.id, { action, feeChoice: 'pass_through', expectTotalMinor: 41_227 }))).toMatchObject({ status: 409, body: { field: 'feeChoice' } });
      expect((await preview('?amountChf=400&feeChoice=absorb')).body.preview).toMatchObject({ base: 'CHF 400.00', surcharge: null, total: 'CHF 400.00', estimate: null });
      expect(await all(s.id)).toEqual([]);
    }
    await tariff();
    expect(await preview('?amountChf=0&feeChoice=absorb')).toMatchObject({ status: 400, body: { field: 'amountChf' } });
    expect(await preview('?amountChf=10000.01&feeChoice=absorb')).toMatchObject({ status: 400 });
    // (40'000 + 30) / 0.971 = 41'225.5… → 41'226
    const p = (await preview('?amountChf=400&feeChoice=pass_through')).body.preview;
    expect(p).toMatchObject({ base: 'CHF 400.00', surcharge: 'CHF 12.26', total: 'CHF 412.26', totalMinor: 41_226 });
    for (const wrong of [40_000, '41226', undefined])
      expect(await add(form(s.id, { feeChoice: 'pass_through', expectTotalMinor: wrong }))).toMatchObject({
        status: 409,
        body: { error: expect.stringMatching(/amounts changed/) },
      });
    // A new tariff between the preview and the click.
    await tariff(undefined, 32_000);
    expect((await add(form(s.id, { feeChoice: 'pass_through', expectTotalMinor: p.totalMinor }))).status).toBe(409);
    expect(await all(s.id)).toEqual([]);
    const next = (await preview('?amountChf=400&feeChoice=pass_through')).body.preview;
    const made = await add(form(s.id, { feeChoice: 'pass_through', expectTotalMinor: next.totalMinor }));
    expect(made.body.raffle.quote).toMatchObject({ base: 'CHF 400.00', surcharge: next.surcharge, total: next.total, feeChoice: 'pass_through', policyVersion: '2026-11-30' });
    const d = { ...deps, session: async () => user, now: () => NOW } as never;
    await handleRaffleAnswer(post({ action: 'accept', confirm: true, termsVersion: '2026-12-01', quoteId: made.body.raffle.quote.id }), made.body.raffle.id, d);
    expect(stripe.filter((c) => c.path === 'prices').map((c) => [c.params.get('unit_amount'), c.params.get('product_data[name]')])).toEqual([
      ['40000', expect.stringContaining(`2 × ${PRIZE}`)],
      [String(next.totalMinor - 40_000), 'Payment processing fee'],
    ]);
    // ZurichJS covers the fee: the sponsor pays the amount, tariff or not.
    expect((await add(form(s.id))).body.raffle.quote).toMatchObject({ surcharge: null, total: 'CHF 400.00' });
  });

  it('adds a prize the sponsor sends without an amount or a quote', async () => {
    const { s } = await sponsor();
    const made = await add(form(s.id, { fulfilment: 'in_kind', amountChf: undefined, feeChoice: undefined, expectTotalMinor: undefined }));
    expect(made.body.raffle).toMatchObject({ stage: 'offered', fulfilment: 'in_kind', quote: null, amount: null, added: { feeChoice: null } });
    const draft = await add(form(s.id, { action: 'draft', fulfilment: 'in_kind' }));
    expect(await act(draft.body.raffle.id, { action: 'offer' })).toMatchObject({ status: 200, body: { raffle: { stage: 'offered', quote: null } } });
  });

  const daily = (now = NOW) =>
    sendNotices(
      {
        env: deps.env as never,
        store,
        origin: 'https://zurichjs.com',
        fetch: deps.fetch as typeof fetch,
        slack: deps.slack as never,
        log: () => undefined,
        raffles,
        now: () => now,
      },
      { limit: 200 },
    );
  const colleague = (sponsorId: string, email: string) => store.addContact(sponsorId, { name: 'Ben Added', email, role: 'other', addedBy: 'sponsor' } as never, board);

  it('emails the confirmed contacts once per offer, with the figures of the frozen quote', async () => {
    const { s, user } = await sponsor();
    const invited = await colleague(s.id, `ben-${++n}-${name.length}@acme.ch`);
    await tariff();
    const preview = (await read(handleRafflePreview(get('?amountChf=400&feeChoice=pass_through'), { ...deps, now: NOW.getTime() }))).body.preview;
    const body = form(s.id, { feeChoice: 'pass_through', expectTotalMinor: preview.totalMinor });
    const [a, b] = await Promise.all([add(body), add(body)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    const again = await add(body);
    expect(again.body.email).toEqual({ sent: true, contacts: 1 });
    await daily();

    const id = a.body.raffle.id as string;
    expect(emails).toHaveLength(1);
    expect(emails[0]).toMatchObject({ to: user.email, subject: `Raffle offer for Acme: 2 × ${PRIZE} at ZurichJS Meetup December` });
    expect(emails[0]!.to).not.toBe(invited.email);
    expect(emails[0]!.key).toContain(`raffle-offer:${id}:${a.body.raffle.quote.id}:`);
    expect(emails[0]!.text).toContain(
      `Prize: ${PRIZE}\nHow many: 2\nWho provides the prize: ZurichJS buys it with your payment\nAmount: CHF 400.00\nPayment processing fee: ${preview.surcharge}\nTotal: ${preview.total}\n`,
    );
    expect(emails[0]!.text).toContain('(version 2026-12-01):\nhttps://zurichjs.com/partners/raffle-terms');
    expect(emails[0]!.text).toContain(`See the offer: https://zurichjs.com/partners/account?raffle=${id}`);
    expect(notes.filter((t) => t.includes('Raffle offered'))).toEqual([
      `:gift: Raffle offered to *Acme* (Community Builder, yearly) for ZurichJS Meetup December (${preview.total}). https://zurichjs.com/admin/sponsors?id=${s.id}`,
    ]);

    // Another raffle is another offer, at the price ZurichJS absorbs the fee for.
    expect((await add(form(s.id))).body.email).toEqual({ sent: true, contacts: 1 });
    expect(emails).toHaveLength(2);
    expect(emails[1]!.text).toContain('Total: CHF 400.00\n\nZurichJS covers the payment fee.');
    expect(emails[1]!.text).not.toContain('Amount:');
  });

  it('emails nothing for a draft, a discard, a hold or a cancellation, and again for a new offer', async () => {
    const { s } = await sponsor();
    const draft = await add(form(s.id, { action: 'draft' }));
    expect(draft.body.email).toBeNull();
    expect(emails).toEqual([]);
    const id = draft.body.raffle.id as string;
    const offer = { action: 'offer', amountChf: '400', feeChoice: 'absorb', expectTotalMinor: 40_000 };
    const clicks = await Promise.all([act(id, offer), act(id, offer)]);
    expect(clicks.find((c) => c.status === 200)!.body.email).toEqual({ sent: true, contacts: 1 });
    expect(emails).toHaveLength(1);
    const held = await act(id, { action: 'hold', reason: 'Checking the prize' });
    expect(held.body).not.toHaveProperty('email');
    expect(emails).toHaveLength(1);
    expect((await act(id, { ...offer, amountChf: '450', expectTotalMinor: 45_000 })).body.email).toEqual({ sent: true, contacts: 1 });
    expect(emails.map((e) => e.text.match(/Total: (.*)/)![1])).toEqual(['CHF 400.00', 'CHF 450.00']);
    await act(id, { action: 'cancel', reason: 'No prize' });

    const kind = (await add(form(s.id, { fulfilment: 'in_kind', amountChf: undefined, feeChoice: undefined, expectTotalMinor: undefined }))).body;
    expect(kind.email).toEqual({ sent: true, contacts: 1 });
    await act(kind.raffle.id, { action: 'hold', reason: 'Checking' });
    const twice = await Promise.all([act(kind.raffle.id, { action: 'offer' }), act(kind.raffle.id, { action: 'offer' })]);
    expect(twice.map((c) => c.status).sort()).toEqual([200, 409]);
    expect(emails.slice(2).map((e) => e.text.includes('You send the prize, so there is no payment.') && !e.text.includes('CHF'))).toEqual([true, true]);
    expect(new Set(emails.map((e) => e.key)).size).toBe(4);

    const proposed = await raffles.create(
      {
        sponsorId: s.id,
        eventId: 'event-dec',
        eventTitle: 'ZurichJS Meetup December',
        eventDate: '2026-12-09',
        prize: PRIZE,
        quantity: 1,
        budgetMinor: 30_000,
        fulfilment: 'zurichjs',
      },
      { kind: 'sponsor', id: 'u' },
    );
    expect((await act(proposed.id, { action: 'offer', amountChf: '300' })).body.email).toEqual({ sent: true, contacts: 1 });
    const discarded = (await add(form(s.id, { action: 'draft' }))).body.raffle.id as string;
    await act(discarded, { action: 'discard' });
    await daily();
    expect(emails).toHaveLength(5);
  });

  it('keeps an email that failed, says so, and sends it once later', async () => {
    const { s } = await sponsor();
    resendDown = true;
    const body = form(s.id);
    const made = await add(body);
    expect(made).toMatchObject({ status: 200, body: { raffle: { stage: 'offered' }, email: { sent: false, contacts: 1 } } });
    expect((await add(body)).body.email).toEqual({ sent: false, contacts: 1 });
    resendDown = false;
    expect(emails).toEqual([]);
    await daily();
    await daily();
    expect(emails).toHaveLength(1);
    expect((await add(body)).body.email).toEqual({ sent: true, contacts: 1 });
    expect(emails).toHaveLength(1);
  });

  it('does not send the email of an offer that is no longer open', async () => {
    const queued = async () => {
      const { s, user } = await sponsor();
      resendDown = true;
      const r = (await add(form(s.id))).body.raffle;
      resendDown = false;
      return { s, user, r };
    };
    const cancelled = await queued();
    await act(cancelled.r.id, { action: 'cancel', reason: 'No prize' });
    const held = await queued();
    await act(held.r.id, { action: 'hold', reason: 'Checking' });
    const accepted = await queued();
    const d = { ...deps, session: async () => accepted.user, now: () => NOW } as never;
    expect((await read(handleRaffleAnswer(post({ action: 'accept', confirm: true, termsVersion: '2026-12-01', quoteId: accepted.r.quote.id }), accepted.r.id, d))).status).toBe(
      200,
    );
    const ended = await queued();
    await store.transition(ended.s.id, { to: 'ended', actor: board, reason: 'terminated' });
    const overdue = await queued();
    await store.transition(overdue.s.id, { to: 'past_due', actor: { kind: 'stripe', id: 'evt' } });
    await daily();
    expect(emails.map((e) => e.to)).toEqual([overdue.user.email]);

    // Held and offered again before the first email went out: only the new offer's email does.
    emails.length = 0;
    const again = await queued();
    await act(again.r.id, { action: 'hold', reason: 'Checking' });
    resendDown = true;
    expect((await act(again.r.id, { action: 'offer', amountChf: '450', feeChoice: 'absorb', expectTotalMinor: 45_000 })).status).toBe(200);
    resendDown = false;
    await daily();
    expect(emails.map((e) => e.text.match(/Total: (.*)/)![1])).toEqual(['CHF 450.00']);

    const late = await queued();
    emails.length = 0;
    await daily(new Date('2026-12-10T10:00:00Z'));
    expect(emails).toEqual([]);
    expect(await store.claimNotices({ sponsorId: late.s.id, limit: 20 })).toEqual([]);
  });

  it('says when nobody can be emailed', async () => {
    const { s } = await sponsor();
    const contacts = store.contacts.bind(store);
    const unconfirmed = { ...store, contacts: async (id: string) => (await contacts(id)).map((c) => ({ ...c, addedBy: 'sponsor' as const, userId: null })) };
    expect((await add(form(s.id), { store: unconfirmed })).body.email).toEqual({ sent: true, contacts: 0 });
    expect(emails).toEqual([]);
  });

  it('refuses wrong input, strangers and other sites', async () => {
    const { s } = await sponsor();
    for (const [over, field] of [
      [{ requestId: 'x' }, 'requestId'],
      [{ action: 'publish' }, 'action'],
      [{ prize: ' ' }, 'prize'],
      [{ prize: 'x'.repeat(201) }, 'prize'],
      [{ quantity: 0 }, 'quantity'],
      [{ quantity: 51 }, 'quantity'],
      [{ fulfilment: 'magic' }, 'fulfilment'],
      [{ amountChf: '0.99' }, 'amountChf'],
      [{ amountChf: '10000.01' }, 'amountChf'],
      [{ amountChf: 'abc' }, 'amountChf'],
      [{ feeChoice: 'half' }, 'feeChoice'],
      [{ eventId: 7 }, 'eventId'],
    ] as const)
      expect(await add(form(s.id, over))).toMatchObject({ status: 400, body: { field } });
    expect((await add(form('7d2f6a0e-5b1c-4f1e-9a53-2f0c8f1f0002'))).status).toBe(404);
    expect((await read(handleAddRaffle(post(form(s.id), {}), { ...deps, now: NOW.getTime() } as never))).status).toBe(401);
    expect(
      (await read(handleAddRaffle(post(form(s.id), { authorization: `Bearer ${ADMIN}`, origin: 'https://evil.example' }), { ...deps, now: NOW.getTime() } as never))).status,
    ).toBe(403);
    expect(await all(s.id)).toEqual([]);
  });

  if (name === 'on Postgres') {
    it('saves nothing when a part of "Add and offer" fails', async () => {
      const { s } = await sponsor();
      db!.sql(`create function no_quote() returns trigger language plpgsql as $$ begin raise exception 'down'; end $$;
        create trigger no_quote before insert on payment_quotes for each row execute function no_quote();`);
      const body = form(s.id);
      const failed = await add(body);
      db!.sql('drop trigger no_quote on payment_quotes; drop function no_quote();');
      expect(failed).toMatchObject({ status: 502, body: { outcome: 'unknown' } });
      expect(await all(s.id)).toEqual([]);
      expect((await store.get(s.id))!.rafflesEnabled).toBe(false);
      expect((await add(body)).body.raffle.stage).toBe('offered');
    });

    it('never commits an offer without its email, or an email without its offer', async () => {
      const { s } = await sponsor();
      const owed = () => db!.sql(`select count(*) from sponsor_notices where sponsor_id = '${s.id}'`);
      const failing = async (table: string, body: unknown) => {
        db!.sql(`create function no_row() returns trigger language plpgsql as $$ begin raise exception 'down'; end $$;
          create trigger no_row before insert on ${table} for each row execute function no_row();`);
        const answer = await add(body);
        db!.sql(`drop trigger no_row on ${table}; drop function no_row();`);
        return answer;
      };
      for (const over of [{}, { fulfilment: 'in_kind', amountChf: undefined, feeChoice: undefined, expectTotalMinor: undefined }]) {
        expect(await failing('sponsor_notices', form(s.id, over))).toMatchObject({ status: 502, body: { outcome: 'unknown' } });
        expect(await all(s.id)).toEqual([]);
      }
      expect(await fees.quotes(s.id)).toEqual([]);
      db!.sql(`create function late_fail() returns trigger language plpgsql as $$ begin raise exception 'down'; end $$;
        create constraint trigger late_fail after insert on sponsor_notices deferrable initially deferred for each row execute function late_fail();`);
      expect((await add(form(s.id))).status).toBe(502);
      db!.sql('drop trigger late_fail on sponsor_notices; drop function late_fail();');
      expect(await all(s.id)).toEqual([]);
      expect(owed()).toBe('0');
      expect(emails).toEqual([]);
      const kind = (await add(form(s.id, { action: 'draft', fulfilment: 'in_kind' }))).body.raffle.id as string;
      db!.sql(`create function no_row() returns trigger language plpgsql as $$ begin raise exception 'down'; end $$;
        create trigger no_row before insert on sponsor_notices for each row execute function no_row();`);
      expect((await act(kind, { action: 'offer' })).status).toBe(502);
      db!.sql('drop trigger no_row on sponsor_notices; drop function no_row();');
      expect((await raffles.get(kind))!.stage).toBe('draft');
      expect((await act(kind, { action: 'offer' })).body.email).toEqual({ sent: true, contacts: 1 });
      expect(owed()).toBe('2');
    });

    it('delivers the email from the daily job when the request stopped right after the commit', async () => {
      const { s, user } = await sponsor();
      const stopped = { ...store, claimNotices: async () => Promise.reject(new Error('stopped')) };
      const made = await add(form(s.id), { store: stopped });
      expect(made.body.email).toEqual({ sent: false, contacts: 1 });
      // As the daily job runs it: no raffle store given, the database's own.
      await sendNotices(
        { env: deps.env as never, store, origin: 'https://zurichjs.com', fetch: deps.fetch as typeof fetch, slack: deps.slack as never, now: () => NOW },
        { limit: 200 },
      );
      expect(emails.map((e) => e.to)).toEqual([user.email]);
    });
  }
});
