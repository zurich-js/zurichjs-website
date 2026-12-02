/**
 * /partners/account with invented sponsors, meetups, raffles and invoices, in the shapes of the
 * API's routes (apps/web/src/pages/api/sponsorship). A raffle's labels are the server's own.
 */
import type { Page } from '@playwright/test';
import { fundingLabel, isAccepted, isConcluded, raffleNext, sponsorLabel, type RaffleState } from '../../apps/web/src/server/raffle-state.ts';
import { AGREEMENT } from '../../packages/sponsorship/src/agreement.ts';

export const ACCOUNT = '/partners/account';
export const TODAY = '2026-12-01T12:00:00+01:00';
const TERMS = '2026-12-01';

export const sponsor = (over: object = {}) => ({
  id: 's-1',
  companyName: 'Muster Widgets AG',
  legalName: 'Muster Widgets Holding AG',
  billingAddress: 'Muster Widgets Holding AG\nAccounts Payable\nc/o Beispiel Treuhand GmbH\nMusterstrasse 123a, 4th floor\n8000 Zürich\nSwitzerland',
  vatId: 'CHE-123.456.789 MWST',
  website: 'https://widgets.example',
  tier: 'friend',
  tierName: 'Community Friend',
  benefits: ['Logo on zurichjs.com', 'Logo on the sponsor slides', 'A short hello at a meetup', 'A thank you on social media', 'A seat for a colleague'],
  cycle: 'yearly',
  cycleLabel: 'Yearly',
  feeLabel: 'CHF 3’000 a year',
  pricePerMeetup: null,
  meetups: [] as object[],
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
  hasContract: true,
  source: 'invited',
  ...over,
});
export const PENDING = {
  status: 'pending',
  statusLabel: 'waiting for payment',
  startedAt: null,
  paidUntil: null,
  paidThrough: null,
  hasStripeCustomer: false,
  hasSubscription: false,
};
export const ONCE = { cycle: 'once', cycleLabel: 'One-time', feeLabel: 'CHF 500 for one meetup', hasSubscription: false, paidUntil: '2026-12-10', paidThrough: '2026-12-09' };

export const LONG_FILE = `${'Muster_Widgets_sponsorship_agreement_countersigned_'.repeat(5).slice(0, 189)}final-v2.pdf`.slice(-200);

export const account = (s: object = {}, over: object = {}) => ({
  ok: true,
  email: 'ana@widgets.example',
  agreementVersion: AGREEMENT.version,
  contact: { id: 'c-1', name: 'Ana Muster', email: 'ana@widgets.example', role: 'primary', hasAccount: true, pending: false, addedBy: null },
  sponsor: sponsor(s),
  agreements: [],
  logos: [{ id: 'l', filename: 'widgets.svg', contentType: 'image/svg+xml', bytes: 90, uploadedBy: 'sponsor', uploadedAt: '2026-11-03T10:00:00Z' }],
  contracts: [{ id: 'd', filename: LONG_FILE, signedOn: '2026-11-02' }],
  pendingChange: null,
  signedCurrent: true,
  signer: { name: 'Ana Muster', title: 'Head of Engineering' },
  invitation: null,
  rafflesShown: true,
  ...over,
});

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const meetup = (date: string, over: object = {}) => {
  const month = MONTHS[Number(date.slice(5, 7)) - 1];
  return { eventId: `e-${date}`, title: `ZurichJS Meetup ${month}`, date, state: date < '2026-12-01' ? 'past' : 'upcoming', url: `/events/meetup-${date}`, raffles: [], ...over };
};

export const raffle = (id: string, date: string, state: Partial<RaffleState> & { accepted?: boolean } = {}, over: Record<string, unknown> = {}) => {
  const { accepted = false, ...rest } = state;
  const r: RaffleState = {
    stage: 'offered',
    funding: 'unpaid',
    fulfilment: 'zurichjs',
    termsVersion: TERMS,
    acceptedVersion: accepted ? TERMS : null,
    heldFrom: null,
    flags: [],
    ...rest,
  };
  const m = meetup(date);
  return {
    id,
    eventId: m.eventId,
    eventTitle: m.title,
    eventDate: date,
    eventDateLabel: `${Number(date.slice(8))}th ${MONTHS[Number(date.slice(5, 7)) - 1]} ${date.slice(0, 4)}`,
    prize: 'Mechanical keyboard',
    quantity: 1,
    budget: 'CHF 400.00',
    fulfilment: r.fulfilment,
    stage: r.stage,
    stageLabel: sponsorLabel(r),
    next: raffleNext(r),
    concluded: isConcluded(r),
    funding: r.funding,
    fundingLabel: fundingLabel(r),
    termsVersion: r.termsVersion,
    accepted: isAccepted(r),
    quote: r.fulfilment === 'in_kind' || r.stage === 'proposed' ? null : { id: `q-${id}`, base: 'CHF 400.00', surcharge: 'CHF 13.80', total: 'CHF 413.80' },
    payUrl: raffleNext(r) === 'pay' ? `https://pay.example/${id}` : null,
    reason: null,
    entries: null as number | null,
    closesAt: null,
    winningCode: null,
    shares: [],
    deletionTasks: [],
    ...over,
  };
};

export const raffles = (list: object[], over: object = {}) => ({
  ok: true,
  raffles: list,
  eligible: true,
  reason: null,
  terms: { open: true, version: TERMS, url: 'https://zurichjs.com/partners/raffle-terms' },
  ...over,
});

export const invoices = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: `in_${i}`,
    kind: 'invoice',
    number: `MW-${String(n - i).padStart(4, '0')}`,
    date: `20${26 - Math.floor(i / 12)}-${String(12 - (i % 12)).padStart(2, '0')}-01`,
    what: i % 2 ? 'Community Friend, monthly, for December 2026' : 'Raffle add-on: Mechanical keyboard, ZurichJS Meetup December (9th December 2026)',
    amount: 'CHF 413.80',
    file: 'pdf',
    refunded: i === 1 ? 'CHF 120.00' : i === 2 ? 'CHF 413.80' : null,
    fullyRefunded: i === 2,
    credited: i === 2 ? 'MW-CN-0001' : null,
  }));

type Answer = { status?: number; json: object } | object;
/** What each call answers; a function is asked every time, and may never answer. */
export interface Api {
  me?: Answer;
  coverage?: Answer | (() => Answer | Promise<Answer>);
  raffles?: Answer | (() => Answer | Promise<Answer>);
  invoices?: Answer;
  card?: Answer;
  meetups?: Answer;
}

export const failed = (error: string, status = 502) => ({ status, json: { ok: false, error } });
const isFull = (a: Answer): a is { status?: number; json: object } => 'json' in a;

export async function openAccount(page: Page, api: Api = {}, search = '') {
  const answers: Required<Api> = {
    me: account(),
    coverage: { ok: true, once: false, checked: true, meetups: [] },
    raffles: raffles([]),
    invoices: { ok: true, invoices: [], more: false },
    card: { ok: true, card: { kind: 'renewal', brand: 'Visa', last4: '4242', expires: '08/2028' } },
    meetups: { ok: true, meetups: [] },
    ...api,
  };
  await page.clock.setFixedTime(new Date(TODAY));
  await page.route('**/api/sponsorship/logo/*', (r) =>
    r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="90" height="30"><rect width="90" height="30"/></svg>' }),
  );
  for (const [name, answer] of Object.entries(answers) as [string, Answer | (() => Answer | Promise<Answer>)][])
    await page.route(`**/api/sponsorship/${name}`, async (r) => {
      if (r.request().method() !== 'GET') return r.fallback();
      const a = typeof answer === 'function' ? await (answer as () => Answer | Promise<Answer>)() : answer;
      await r.fulfill(isFull(a) ? a : { json: a });
    });
  await page.goto(ACCOUNT + search);
}

/** A busy sponsor: every kind of meetup and raffle at once. */
export const BUSY: Api = {
  coverage: {
    ok: true,
    once: false,
    checked: true,
    meetups: [
      meetup('2026-12-09'),
      meetup('2027-01-13'),
      meetup('2027-02-10', { state: 'moved' }),
      meetup('2026-11-05'),
      meetup('2026-10-08'),
      meetup('2026-09-10', { title: 'ZurichJS September, with a partner' }),
    ],
  },
  raffles: raffles([
    raffle('paid', '2026-12-09', { accepted: true, funding: 'paid' }),
    raffle('topay', '2026-12-09', { accepted: true }, { prize: 'Conference ticket', quantity: 2, quote: { id: 'q2', base: 'CHF 800.00', surcharge: null, total: 'CHF 800.00' } }),
    raffle('offer', '2027-01-13', {}, { prize: 'Noise-cancelling headphones' }),
    raffle('declined', '2027-01-13', { stage: 'declined', termsVersion: null }, { prize: 'A goat', reason: 'We cannot deliver a goat.', quote: null }),
    raffle('drawn', '2026-11-05', { accepted: true, funding: 'paid', stage: 'drawn' }, { prize: 'Standing desk', entries: 42, winningCode: 'KX7P2M' }),
    raffle('moved', '2026-08-06', { accepted: true, funding: 'refunded', stage: 'cancelled' }, { prize: 'Camera', reason: 'The meetup was cancelled.' }),
  ]),
  invoices: { ok: true, invoices: invoices(7), more: false },
};
