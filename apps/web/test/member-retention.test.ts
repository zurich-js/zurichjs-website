/** Anonymising members a year after their membership ended: what the daily job does, on the in-memory store. */
import { AnonymiseRefused, KEPT_IN_HISTORY, memoryStore, type NewMember, type Status } from '@zurichjs/membership';
import { describe, expect, it, vi } from 'vitest';
import { anonymiseEndedMembers, PER_MEMBER_MS } from '../src/server/member-retention.ts';
import type { MembershipSlack } from '../src/server/membership-slack.ts';

const board = { kind: 'board', id: 'admin' } as const;
const stripe = { kind: 'stripe', id: 'evt_1' } as const;
const member = { kind: 'member', id: 'u-grace' } as const;
const grace: NewMember = {
  kind: 'person',
  name: 'Grace Hopper',
  organisationName: null,
  email: 'grace@example.com',
  level: 'basic',
  cycle: 'yearly',
  category: 'passive',
  status: 'pending',
  source: 'self_serve',
  joinedAt: '2026-05-01',
  paidUntil: null,
  paymentMode: 'automatic',
  notes: 'Prefers the phone',
};

type Subscription = { id: string; status: string; metadata: { source: string } };

function world(opts: { invoices?: number; subscriptions?: Subscription[]; stripeDown?: boolean; slackDown?: boolean } = {}) {
  let today = new Date('2026-06-01T07:30:00Z');
  let n = 0;
  const store = memoryStore({ now: () => new Date(today), id: () => `m_${++n}` });
  const calls: string[] = [];
  const posts: string[] = [];
  const logs: string[] = [];
  const f = (async (url: string) => {
    const u = new URL(url);
    calls.push(u.pathname + u.search);
    if (opts.stripeDown) return new Response('{"error":{"message":"down"}}', { status: 500 });
    if (u.pathname === '/v1/invoices') return Response.json({ data: u.searchParams.get('status') === 'open' ? Array.from({ length: opts.invoices ?? 0 }, () => ({})) : [] });
    if (u.pathname === '/v1/subscriptions') return Response.json({ data: opts.subscriptions ?? [] });
    throw new Error(`unexpected ${url}`);
  }) as unknown as typeof fetch;
  const slack: MembershipSlack = {
    post: async (text) => {
      if (opts.slackDown) throw new Error('slack down');
      posts.push(text);
      return '1';
    },
    update: async () => {},
    reply: async () => {},
    ephemeral: async () => {},
  };
  const at = (day: string) => (today = new Date(`${day}T07:30:00Z`));
  const run = (extra: { deadline?: { remaining(): number } } = {}) =>
    anonymiseEndedMembers({ env: { STRIPE_SECRET_KEY: 'sk_test_x' }, store, fetch: f, slack, log: (m) => logs.push(m), ...extra });
  /** Paid by card, resigned with a note, ended on 1st June 2026. */
  const ended = async (patch: Partial<NewMember> = {}, customer: string | null = 'cus_grace') => {
    const m = await store.create({ ...grace, ...patch }, member);
    if (customer) await store.linkStripe(m.id, { customerId: customer, subscriptionId: `sub_${customer}` }, { kind: 'stripe', id: customer });
    await store.transition(m.id, { to: 'active', actor: stripe });
    await store.issueCertificate(m.id, { periodStart: '2025-06-01', periodEnd: '2026-06-01', stripeInvoiceId: `in_${m.id}` }, stripe);
    await store.transition(m.id, { to: 'resigning', actor: member, payload: { reasons: ['moving'], note: 'Moving to my sister Ruth in Bern' } });
    await store.transition(m.id, { to: 'ended', actor: board, reason: 'resigned', payload: { reference: '1764.1' } });
    return m.id;
  };
  return { store, at, run, ended, calls, posts, logs };
}

const nothing = { anonymised: 0, kept: 0, failed: 0, deferred: 0 };

describe('anonymising a member', () => {
  it('removes the person a year after the end, once, and tells the board the count only', async () => {
    const w = world();
    const id = await w.ended();
    w.at('2027-06-01');
    expect(await w.run()).toEqual({ ...nothing, anonymised: 1 });
    expect(await w.store.get(id)).toMatchObject({
      name: 'Anonymised',
      email: `anonymised-${id}@members.invalid`,
      notes: null,
      stripeCustomerId: null,
      status: 'ended',
      level: 'basic',
    });
    const left = JSON.stringify([await w.store.get(id), await w.store.events(id), await w.store.certificates(id)]);
    for (const secret of ['Grace', 'grace@example.com', 'u-grace', 'cus_grace', 'sub_cus_grace', 'Ruth', 'Prefers', '1764.1']) expect(left).not.toContain(secret);
    expect(left).toContain(`in_${id}`);
    expect(left).toContain('moving');
    expect(w.posts).toEqual([':wastebasket: 1 ended membership anonymised, one year after the end.']);
    expect(w.logs.join()).not.toMatch(/Grace|grace@/);

    const calls = w.calls.length;
    expect(await w.run()).toEqual(nothing);
    expect(w.calls).toHaveLength(calls);
    expect(w.posts).toHaveLength(1);
    expect((await w.store.events(id)).filter((e) => e.type === 'anonymised')).toHaveLength(1);
    await expect(w.store.anonymise(id, 'again')).rejects.toBeInstanceOf(AnonymiseRefused);
  });

  it('leaves a member alone the day before', async () => {
    const w = world();
    const id = await w.ended();
    w.at('2027-05-31');
    expect(await w.run()).toEqual(nothing);
    expect(w.posts).toEqual([]);
    await expect(w.store.anonymise(id, 'x')).rejects.toThrow('member_retention_not_reached');
    expect((await w.store.get(id))!.name).toBe('Grace Hopper');
  });

  it.each<Status>(['pending', 'active', 'past_due', 'imported_manual', 'resigning'])('never touches a member who is %s, however old', async (status) => {
    const w = world();
    const m = await w.store.create({ ...grace, status, paidUntil: '2026-06-01' }, board);
    w.at('2036-01-01');
    expect(await w.run()).toEqual(nothing);
    await expect(w.store.anonymise(m.id, 'x')).rejects.toBeInstanceOf(AnonymiseRefused);
    expect((await w.store.get(m.id))!.name).toBe('Grace Hopper');
  });

  it('never touches a member who joined again, and starts the year over when they leave again', async () => {
    const w = world();
    const id = await w.ended();
    await w.store.transition(id, { to: 'pending', actor: member });
    w.at('2027-07-01');
    expect(await w.run()).toEqual(nothing);
    await w.store.transition(id, { to: 'active', actor: stripe });
    await w.store.transition(id, { to: 'ended', actor: stripe, reason: 'lapsed' });
    w.at('2028-06-30');
    expect(await w.run()).toEqual(nothing);
    w.at('2028-07-01');
    expect(await w.run()).toEqual({ ...nothing, anonymised: 1 });
  });

  it('keeps a member whose account joined again on another record', async () => {
    const w = world();
    const id = await w.ended();
    await w.store.create({ ...grace, email: 'again@example.com', userId: member.id }, member);
    w.at('2027-06-01');
    expect(await w.run()).toEqual({ ...nothing, kept: 1 });
    expect((await w.store.get(id))!.name).toBe('Grace Hopper');
  });

  it('keeps a member who joins again while the job runs', async () => {
    const w = world();
    const id = await w.ended();
    w.at('2027-06-01');
    const due = w.store.dueForAnonymisation.bind(w.store);
    w.store.dueForAnonymisation = async (limit) => {
      const list = await due(limit);
      await w.store.transition(id, { to: 'pending', actor: member });
      return list;
    };
    expect(await w.run()).toEqual({ ...nothing, kept: 1 });
    expect((await w.store.get(id))!.name).toBe('Grace Hopper');
  });

  it.each([
    ['an open invoice', { invoices: 1 }],
    ['a subscription that still runs', { subscriptions: [{ id: 'sub_1', status: 'past_due', metadata: { source: 'zurichjs.com/membership' } }] }],
  ])('keeps a member with %s', async (_, opts) => {
    const w = world(opts);
    const id = await w.ended();
    w.at('2027-06-01');
    expect(await w.run()).toEqual({ ...nothing, kept: 1 });
    expect(await w.store.get(id)).toMatchObject({ name: 'Grace Hopper', stripeCustomerId: 'cus_grace' });
    expect(w.posts).toEqual([]);
  });

  it('anonymises a member whose subscriptions are all over', async () => {
    const w = world({ subscriptions: [{ id: 'sub_1', status: 'canceled', metadata: { source: 'zurichjs.com/membership' } }] });
    await w.ended();
    w.at('2027-06-01');
    expect(await w.run()).toEqual({ ...nothing, anonymised: 1 });
  });

  it('keeps a member when Stripe cannot be asked, and still does the ones it need not ask about', async () => {
    const w = world({ stripeDown: true });
    const card = await w.ended();
    const cash = await w.ended({ email: 'cash@example.com', name: 'Cash Payer', paymentMode: 'manual' }, null);
    w.at('2027-06-01');
    expect(await w.run()).toEqual({ ...nothing, anonymised: 1, failed: 1 });
    expect((await w.store.get(card))!.name).toBe('Grace Hopper');
    expect((await w.store.get(cash))!.name).toBe('Anonymised');
    expect(w.logs.join()).not.toMatch(/Grace|Cash Payer|@/);
  });

  it('keeps a member with paid time left, an open payment page or a billing change Stripe has not got', async () => {
    const w = world();
    const paid = await w.ended({ email: 'a@example.com', paidUntil: '2027-12-01' }, null);
    const paying = await w.ended({ email: 'b@example.com' }, null);
    const billing = await w.ended({ email: 'c@example.com' }, null);
    w.at('2027-06-01');
    const attempt = { id: 'a', customer: 'cus_b', price: 'price_1', trialEnd: null, account: '', url: null };
    await w.store.saveCheckoutAttempt(paying, { ...attempt, expiresAt: Date.parse('2027-06-01T09:00:00Z') / 1000 });
    await w.store.enqueue(billing, 'op', 'k', { kind: 'renewal', subscription: 'sub_1', reference: 'r' });
    expect(await w.run()).toEqual({ ...nothing, kept: 2 });
    await expect(w.store.anonymise(paid, 'x')).rejects.toThrow('member_retention_not_reached');
    for (const id of [paid, paying, billing]) expect((await w.store.get(id))!.name).toBe('Grace Hopper');
  });

  it('keeps a member with a subscription but no Stripe customer to ask about', async () => {
    const w = world();
    const id = await w.ended({}, null);
    await w.store.linkStripe(id, { subscriptionId: 'sub_lost' }, stripe);
    w.at('2027-06-01');
    expect(await w.run()).toEqual({ ...nothing, kept: 1 });
    expect((await w.store.get(id))!.name).toBe('Grace Hopper');
  });

  it('starts nobody without time left, and does them on the next run', async () => {
    const w = world();
    await w.ended();
    await w.ended({ email: 'b@example.com' }, 'cus_b');
    w.at('2027-06-01');
    const remaining = vi
      .fn()
      .mockReturnValueOnce(PER_MEMBER_MS)
      .mockReturnValue(PER_MEMBER_MS - 1);
    expect(await w.run({ deadline: { remaining } })).toEqual({ ...nothing, anonymised: 1, deferred: 1 });
    expect(await w.run()).toEqual({ ...nothing, anonymised: 1 });
  });

  it('does not depend on Slack', async () => {
    const w = world({ slackDown: true });
    const id = await w.ended();
    w.at('2027-06-01');
    expect(await w.run()).toEqual({ ...nothing, anonymised: 1 });
    expect((await w.store.get(id))!.name).toBe('Anonymised');
  });

  it('keeps nothing in the history that could name someone', () => {
    for (const key of ['note', 'customerId', 'subscriptionId', 'reference', 'email', 'name']) expect(KEPT_IN_HISTORY.has(key)).toBe(false);
  });
});
