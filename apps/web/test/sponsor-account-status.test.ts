import { describe, expect, it } from 'vitest';
import { accountStatus, setupSteps, type AccountStatus, type StatusFacts } from '../src/components/islands/sponsor-account/status.ts';

type Over = Partial<Omit<StatusFacts, 's' | 'me'>> & { s?: Partial<StatusFacts['s']>; me?: Record<string, unknown> };

const sponsor = {
  id: 's-1',
  companyName: 'Acme AG',
  legalName: null,
  billingAddress: null,
  vatId: null,
  website: null,
  tier: 'friend',
  tierName: 'Community Friend',
  benefits: [],
  cycle: 'yearly',
  cycleLabel: 'Yearly',
  feeLabel: 'CHF 3’000 a year',
  pricePerMeetup: null,
  meetups: [],
  paymentMode: 'card',
  paymentLabel: 'By card',
  status: 'active',
  statusLabel: 'active',
  endedReason: null,
  startedAt: '2026-11-02',
  paidUntil: '2027-11-02',
  paidThrough: '2027-11-01',
  endsAt: null,
  lastDay: null,
  hasStripeCustomer: true,
  hasSubscription: true,
  hasContract: false,
  source: 'self_serve',
} satisfies StatusFacts['s'];

const facts = (over: Over = {}): StatusFacts => ({
  cancelled: false,
  review: null,
  again: false,
  today: '2026-11-30',
  ...over,
  s: { ...sponsor, ...over.s },
  me: { offer: null, fees: { inForce: null, toConfirm: null }, pendingChange: null, logos: [{ id: 'l' }], signedCurrent: true, ...over.me } as StatusFacts['me'],
});

const pending = { status: 'pending', paidUntil: null, paidThrough: null, startedAt: null, hasSubscription: false, hasStripeCustomer: false } as const;
const manual = { paymentMode: 'manual', hasSubscription: false, hasStripeCustomer: false } as const;
const link = (payUrl: string | null) => ({
  offer: { payUrl, preparing: !payUrl, quote: { id: 'q', interval: null, per: null, purpose: 'Community Friend for 3 meetups', total: 'CHF 772.65' } },
});
const plan = (over: object = {}) => ({ id: 'q', total: 'CHF 1’442.13', per: 'a quarter', plan: { tier: 'builder', cycle: 'quarterly', scheduled: false }, ...over });
const meetups = [
  { eventId: 'a', title: 'December meetup', date: '2026-12-10' },
  { eventId: 'b', title: 'January meetup', date: '2027-01-13' },
];

/** Every row of the table: what the account looks like, and what it must say. */
const CASES: [string, Over, Partial<AccountStatus>][] = [
  [
    'checkout-cancelled',
    { cancelled: true, s: { ...pending } },
    {
      tone: 'danger',
      title: 'Your payment did not go through',
      text: 'Nothing was charged. Check the details below, then go to the card page again.',
      action: { kind: 'jump', label: 'Pay CHF 3’000 by card', to: 'h-start' },
    },
  ],
  [
    'checkout-cancelled',
    { cancelled: true, s: { ...pending }, me: link('https://pay.example/1') },
    { action: { kind: 'pay', label: 'Pay CHF 772.65 by card', href: 'https://pay.example/1' } },
  ],
  ['overdue-card', { s: { status: 'past_due' } }, { tone: 'danger', title: 'Your payment failed', action: { kind: 'portal', label: 'Update your card' }, section: 'payments' }],
  [
    'overdue-transfer',
    { s: { ...manual, status: 'past_due', paidThrough: '2026-10-31' } },
    {
      tone: 'danger',
      title: 'Your payment is overdue',
      text: 'We have not received your payment for this period yet. Your last payment covers you through 31st October 2026.',
      action: { kind: 'email', label: 'Email us' },
    },
  ],
  // Paid by card, but there is no card page to open yet.
  ['overdue-transfer', { s: { status: 'past_due', hasStripeCustomer: false } }, { action: { kind: 'email', label: 'Email us' } }],
  // A card page opened once does not make a bank transfer a card payment.
  ['overdue-transfer', { s: { ...manual, status: 'past_due', hasStripeCustomer: true } }, { title: 'Your payment is overdue' }],
  [
    'pay-link',
    { s: { ...pending, cycle: 'once' }, me: link('https://pay.example/1') },
    {
      tone: 'action',
      title: 'Payment needed',
      text: 'Community Friend for 3 meetups. Your sponsorship starts once you have paid.',
      action: { kind: 'pay', label: 'Pay CHF 772.65 by card', href: 'https://pay.example/1' },
    },
  ],
  ['preparing', { s: { ...pending, cycle: 'once' }, me: link(null) }, { tone: 'waiting', title: 'We are preparing your payment link', action: null }],
  // There is nothing to pay with yet, so nothing says to pay again.
  ['preparing', { cancelled: true, s: { ...pending, cycle: 'once' }, me: link(null) }, { tone: 'waiting', action: null }],
  [
    'finish',
    { s: { ...pending, source: 'invited' }, me: { signedCurrent: false } },
    {
      tone: 'action',
      title: 'Finish setting up: sign and pay',
      text: 'We set up this sponsorship with you. Check your company details, sign the agreement and pay by card.',
      action: { kind: 'jump', label: 'Go to sign and pay', to: 'h-start' },
    },
  ],
  [
    'finish',
    { s: { ...pending, source: 'invited', hasContract: true } },
    {
      title: 'Finish setting up: pay',
      text: 'We set up this sponsorship with you. Check your company details and pay by card.',
      action: { kind: 'jump', label: 'Go to payment', to: 'h-start' },
    },
  ],
  ['finish', { s: { ...pending } }, { title: 'Finish setting up: pay', text: 'We have not received a payment yet. Check your company details and pay by card.' }],
  [
    'confirm-plan',
    { review: { kind: 'plan', tier: 'builder', cycle: 'quarterly' }, me: { fees: { inForce: null, toConfirm: plan() } } },
    {
      tone: 'action',
      title: 'Please confirm your new plan',
      text: 'Community Builder, CHF 1’442.13 a quarter. Nothing changes until you confirm.',
      action: { kind: 'jump', label: 'Review the new plan', to: 'h-linked' },
    },
  ],
  ['confirm-plan', { review: { kind: 'plan', tier: 'friend', cycle: 'monthly' } }, { text: 'Community Friend, CHF 300 a month. Nothing changes until you confirm.' }],
  ['confirm-end', { review: { kind: 'end' } }, { title: 'Please confirm the end of your sponsorship', action: { kind: 'jump', label: 'Review the end', to: 'h-linked' } }],
  [
    'confirm-fee',
    { me: { fees: { inForce: null, toConfirm: { id: 'q', total: 'CHF 3’090', per: 'a year', plan: null } } } },
    {
      tone: 'action',
      title: 'Please confirm your new fee',
      text: 'From the next renewal you would pay CHF 3’090 a year. Nothing changes until you confirm.',
      action: { kind: 'jump', label: 'Review the new fee', to: 'h-fees' },
      section: 'payments',
    },
  ],
  [
    'ending',
    { s: { status: 'ending', endsAt: '2027-11-02', lastDay: '2027-11-01' } },
    { tone: 'action', title: 'Your sponsorship ends on 1st November 2027', action: { kind: 'keep', label: 'Keep the sponsorship' } },
  ],
  [
    'ended',
    { s: { status: 'ended', endedReason: 'cancelled', lastDay: '2026-10-31' } },
    { tone: 'neutral', title: 'Your sponsorship ended on 31st October 2026', action: { kind: 'restart', label: 'Sponsor again' } },
  ],
  ['ended', { again: true, s: { status: 'ended', endedReason: 'cancelled' } }, { title: 'Your sponsorship has ended', action: null }],
  // The API refuses a restart after the board ended it.
  ['ended', { s: { status: 'ended', endedReason: 'terminated' } }, { text: 'Email us if you have questions.', action: { kind: 'email', label: 'Email us' } }],
  ['card-cancelled', { cancelled: true, s: { ...manual } }, { tone: 'action', title: 'Your card was not added', action: { kind: 'card', label: 'Add a card' } }],
  [
    'transfer-due',
    { s: { ...manual, paidUntil: '2026-12-30', paidThrough: '2026-12-29' } },
    { tone: 'action', title: 'Your paid time ends on 29th December 2026', action: { kind: 'card', label: 'Add a card' } },
  ],
  ['transfer-due', { s: { ...manual, paidUntil: '2026-11-30', paidThrough: '2026-11-29' } }, { title: 'Your paid time ended on 29th November 2026' }],
  [
    'active-change',
    { me: { pendingChange: { tier: 'builder', cycle: 'yearly', from: '2027-11-02' } } },
    {
      tone: 'good',
      title: 'Your sponsorship is active',
      text: 'From 2nd November 2027 you move to Community Builder, CHF 5’000 a year. Paid through 1st November 2027. There is nothing to do.',
      action: null,
    },
  ],
  [
    'active-no-logo',
    { me: { logos: [] } },
    {
      tone: 'good',
      text: 'Paid through 1st November 2027. You have not uploaded a logo on this page yet.',
      action: { kind: 'jump', label: 'Add your logo', to: 'h-logo' },
      section: 'logo',
    },
  ],
  ['active', {}, { tone: 'good', title: 'Your sponsorship is active', text: 'Paid through 1st November 2027. There is nothing to do.', action: null, section: null }],
  // One-time, with nothing to do: green, and about its meetups.
  [
    'active',
    { s: { cycle: 'once', meetups, hasSubscription: false } },
    { tone: 'good', text: 'You sponsor 2 meetups, the last on 13th January 2027. There is nothing to do.', action: null },
  ],
  // Raffles load on their own and can wait for them, so the status does not say there is nothing to do.
  ['active', { me: { rafflesShown: true } }, { tone: 'good', text: 'Paid through 1st November 2027.', action: null }],
  ['active', { s: { ...manual, cycle: 'once', meetups: meetups.slice(0, 1) } }, { text: 'You sponsor December meetup on 10th December 2026. There is nothing to do.' }],
];

describe('accountStatus', () => {
  it.each(CASES)('%s', (row, over, expected) => {
    expect(accountStatus(facts(over))).toMatchObject({ row, ...expected });
  });

  it('names the most urgent thing when several apply', () => {
    const change = { review: { kind: 'plan', tier: 'builder', cycle: 'yearly' } as const, me: { logos: [] } };
    expect(accountStatus(facts({ ...change, s: { status: 'past_due' } })).row).toBe('overdue-card');
    expect(accountStatus(facts({ ...change, s: { ...manual, paidUntil: '2026-12-01' } })).row).toBe('confirm-plan');
    expect(accountStatus(facts({ me: { logos: [] }, s: { ...manual, paidUntil: '2026-12-01' } })).row).toBe('transfer-due');
  });

  it('asks nobody to confirm a change that cannot be confirmed', () => {
    const review = { kind: 'plan', tier: 'builder', cycle: 'yearly' } as const;
    const row = (over: Over) => accountStatus(facts({ review, ...over })).row;
    expect(row({ review: { kind: 'plan', tier: 'friend', cycle: 'yearly' } })).toBe('active');
    expect(row({ me: { pendingChange: { tier: 'builder', cycle: 'yearly', from: '2027-11-02' } } })).toBe('active-change');
    expect(row({ me: { fees: { inForce: { feeChoice: 'pass_through' }, toConfirm: null } } })).toBe('active');
  });

  it('leaves a bank transfer alone while its paid time is long, and a one-time one always', () => {
    expect(accountStatus(facts({ s: { ...manual, paidUntil: '2026-12-31' } })).row).toBe('active');
    expect(accountStatus(facts({ s: { ...manual, cycle: 'once', meetups, paidUntil: '2026-12-01' } })).row).toBe('active');
  });

  it('adds up what a one-time sponsorship costs, by its own price per meetup', () => {
    const label = (s: object) => accountStatus(facts({ cancelled: true, s: { ...pending, cycle: 'once', meetups, ...s } })).action?.label;
    expect(label({})).toBe('Pay CHF 800 by card');
    expect(label({ pricePerMeetup: 250 })).toBe('Pay CHF 500 by card');
  });
});

describe('setupSteps', () => {
  const steps = (s: object | null, me: object = {}) =>
    setupSteps(
      { offer: null, logos: [], signedCurrent: false, agreements: [], ...me } as Parameters<typeof setupSteps>[0],
      s && ({ ...sponsor, ...s } as Parameters<typeof setupSteps>[1]),
    ).map((x) => `${x.label}: ${x.state}`);

  it('starts at the plan for a company without a sponsorship, or one that ended', () => {
    const fresh = ['Plan: now', 'Company and billing: later', 'Sign the agreement: later', 'Pay: later', 'Add your logo: later'];
    expect(steps(null)).toEqual(fresh);
    expect(steps({ status: 'ended' }, { signedCurrent: true, logos: [{ id: 'l' }] })).toEqual(fresh);
  });

  it('follows what the server has', () => {
    expect(steps({ ...pending, source: 'invited' })).toEqual(['Plan: done', 'Company and billing: now', 'Sign the agreement: later', 'Pay: later', 'Add your logo: later']);
    expect(steps({ ...pending }, { signedCurrent: true, agreements: [{}] })).toEqual([
      'Plan: done',
      'Company and billing: done',
      'Sign the agreement: done',
      'Pay: now',
      'Add your logo: later',
    ]);
  });

  it('asks nothing a contract or a payment link already covers', () => {
    expect(steps({ ...pending, source: 'invited', cycle: 'once', hasContract: true })).toEqual([
      'Company and billing: now',
      'Contract signed: done',
      'Pay: later',
      'Add your logo: later',
    ]);
    expect(steps({ ...pending, source: 'invited', cycle: 'once', hasContract: true }, { ...link(null), logos: [{ id: 'l' }] })).toEqual([
      'Contract signed: done',
      'Pay: now',
      'Add your logo: done',
    ]);
  });
});
