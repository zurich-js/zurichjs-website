/** Reminding a member who pays by cash or bank transfer, and deleting a sign-up that never paid, from Slack. */
import { memoryStore, type NewMember } from '@zurichjs/membership';
import { describe, expect, it, vi } from 'vitest';
import { DELETE_PENDING, SEND_REMINDER, handleMemberAction, memberActionBlocks } from '../src/server/membership-actions.ts';
import { MemberCards, membershipTools } from '../src/server/membership-agent.ts';

const NADJA = 'U08NAFH955M';
const NOW = new Date('2026-12-22T12:00:00Z');
const env = { RESEND_API_KEY: 're_test', STRIPE_SECRET_KEY: 'sk_test_x', SLACK_AGENT_CHANNEL_ID: 'CAGENT', SLACK_MEMBERSHIP_APPROVER_IDS: NADJA };
const origin = 'https://zurichjs.com';
const board = { kind: 'board', id: 'admin' } as const;
const manual: NewMember = {
  kind: 'person',
  name: 'Ada Lovelace',
  organisationName: null,
  email: 'ada@example.com',
  level: 'basic',
  cycle: 'yearly',
  category: 'passive',
  status: 'imported_manual',
  source: 'imported',
  joinedAt: '2026-08-01',
  paidUntil: '2027-08-01',
  paymentMode: 'manual',
  notes: null,
};
const signUp: NewMember = {
  ...manual,
  name: 'Alan Turing',
  email: 'alan@example.com',
  status: 'pending',
  source: 'self_serve',
  joinedAt: null,
  paidUntil: null,
  paymentMode: 'automatic',
};

async function world(subscriptions: object[] = []) {
  const store = memoryStore({ now: () => NOW });
  const ada = await store.create(manual, board);
  const alan = await store.create(signUp, board);
  await store.linkStripe(alan.id, { customerId: 'cus_alan' }, board);
  const requests: { method: string; url: string; body: string }[] = [];
  const fetch = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    requests.push({ method: init?.method ?? 'GET', url: u, body: String(init?.body ?? '') });
    if (u.includes('/subscriptions')) return Response.json({ data: subscriptions });
    if (u.includes('/checkout/sessions?')) return Response.json({ data: [{ id: 'cs_open', metadata: { source: 'zurichjs.com/membership' } }] });
    return Response.json({ id: 'x' });
  }) as unknown as typeof globalThis.fetch;
  const replies: string[] = [];
  const slack = {
    post: async () => '1',
    update: async () => {},
    reply: async (_c: string, _t: string, text: string) => void replies.push(text),
    ephemeral: vi.fn(async () => {}),
  };
  const press = (action: string, memberId: string, user = NADJA, channel = 'CAGENT') =>
    handleMemberAction({ action, memberId, user, channel, threadTs: '1.0' }, { env, store, slack, origin, fetch, now: () => NOW, log: () => {} });
  const emails = () => requests.filter((r) => r.url.includes('resend'));
  return { store, ada, alan, requests, replies, slack, press, emails };
}

describe('what the model can do', () => {
  it('only offers a card, for a member it found and who qualifies', async () => {
    const { store, ada, alan, requests } = await world();
    const cards = new MemberCards();
    const call = (name: string, input: object) => membershipTools(store, cards)[name]!.execute!(input as never, { toolCallId: 't', messages: [] } as never);
    expect(await call('offerMemberAction', { action: 'delete', ref: alan.id })).toMatchObject({ offered: false });
    await call('findMembers', { query: 'a' });
    expect(await call('offerMemberAction', { action: 'delete', ref: ada.id })).toMatchObject({ offered: false });
    expect(await call('offerMemberAction', { action: 'remind', ref: alan.id })).toMatchObject({ offered: false });
    expect(await call('offerMemberAction', { action: 'delete', ref: alan.id })).toEqual({ offered: true, name: 'Alan Turing' });
    expect(await call('offerMemberAction', { action: 'remind', ref: ada.id })).toEqual({ offered: true, name: 'Ada Lovelace' });
    const buttons = memberActionBlocks(cards.offered(), origin, NOW).flatMap((b) => (b.elements as { action_id: string; confirm: object }[] | undefined) ?? []);
    expect(buttons.map((b) => b.action_id)).toEqual([DELETE_PENDING, SEND_REMINDER]);
    expect(buttons.every((b) => b.confirm)).toBe(true);
    expect(await store.get(alan.id)).not.toBeNull();
    expect(requests).toEqual([]);
  });
});

describe('Send reminder', () => {
  it('emails the member once a day and logs who sent it', async () => {
    const w = await world();
    expect(await w.press(SEND_REMINDER, w.ada.id)).toBe('sent');
    expect(await w.press(SEND_REMINDER, w.ada.id)).toBe('already_sent');
    expect(w.emails()).toHaveLength(1);
    expect(w.emails()[0]!.body).toContain('ada@example.com');
    expect(w.emails()[0]!.body).toContain('Nothing is charged before 1st August 2027');
    expect((await w.store.events(w.ada.id)).at(-1)).toMatchObject({ type: 'payment_reminder_sent', actor: { kind: 'board', id: NADJA } });
  });

  it('says that the first payment is taken at once when the paid term is over', async () => {
    const w = await world();
    await w.store.update(w.ada.id, { paidUntil: '2026-12-01' }, board);
    await w.press(SEND_REMINDER, w.ada.id);
    expect(w.emails()[0]!.body).toContain('is taken when you set it up');
    expect(w.emails()[0]!.body).not.toContain('Nothing is charged');
  });

  it('refuses someone who switched since the card was posted', async () => {
    const w = await world();
    await w.store.transition(w.ada.id, { to: 'active', actor: { kind: 'stripe', id: 'evt_1' } });
    expect(await w.press(SEND_REMINDER, w.ada.id)).toBe('not_possible');
    expect(w.emails()).toEqual([]);
  });
});

describe('Delete sign-up', () => {
  it('closes the open payment page, then deletes; a second press finds nobody', async () => {
    const w = await world();
    expect(await w.press(DELETE_PENDING, w.alan.id)).toBe('deleted');
    expect(w.requests.some((r) => r.url.endsWith('/checkout/sessions/cs_open/expire'))).toBe(true);
    expect(await w.store.get(w.alan.id)).toBeNull();
    expect(await w.store.get(w.ada.id)).not.toBeNull();
    expect(w.replies[0]).toContain(`<@${NADJA}> deleted the sign-up of *Alan Turing*`);
    expect(await w.press(DELETE_PENDING, w.alan.id)).toBe('not_found');
  });

  it('keeps someone whose payment is on its way', async () => {
    const w = await world([{ id: 'sub_1', status: 'active', metadata: { source: 'zurichjs.com/membership' } }]);
    expect(await w.press(DELETE_PENDING, w.alan.id)).toBe('has_payment');
    expect(await w.store.get(w.alan.id)).not.toBeNull();
  });

  it('keeps members, and people who were one before', async () => {
    const w = await world();
    expect(await w.press(DELETE_PENDING, w.ada.id)).toBe('not_possible');
    const back = await w.store.create({ ...signUp, email: 'back@example.com' }, board);
    await w.store.issueCertificate(back.id, { periodStart: '2025-01-01', periodEnd: '2026-01-01', stripeInvoiceId: null }, board);
    expect(await w.press(DELETE_PENDING, back.id)).toBe('not_possible');
    expect(await w.store.get(back.id)).not.toBeNull();
  });
});

it('is for the approvers, in the organisers’ channel', async () => {
  const w = await world();
  expect(await w.press(DELETE_PENDING, w.alan.id, 'U-SOMEONE')).toBe('not_allowed');
  expect(await w.press(SEND_REMINDER, w.ada.id, NADJA, 'C-ELSEWHERE')).toBe('not_allowed');
  expect(await w.store.get(w.alan.id)).not.toBeNull();
  expect(w.requests).toEqual([]);
});
