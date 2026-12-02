/**
 * What /partners/account says first: the state of the sponsorship and the one thing to do. A table
 * of rows, most urgent first; the first that applies wins. Pure: every word comes from what
 * /api/sponsorship/me answered.
 */
import { canRestart, chf, fee, feeLabel, meetupPrice, tierInfo, type Cycle, type Tier } from '@zurichjs/sponsorship';
import type { StatusTone } from '@zurichjs/design/recipes';
import { longDate } from '../../../server/dates.ts';
import type { SponsorView } from '../../../server/sponsor.ts';
import type { Link, Me } from './types.ts';

/** The sections of the page a status can point to; also the ids of their headings. */
export const SECTION = {
  setup: 'h-start',
  overview: 'h-sponsorship',
  payments: 'h-payments',
  meetups: 'h-meetups',
  logo: 'h-logo',
  person: 'h-person',
  documents: 'h-documents',
  end: 'h-end',
} as const;
export type SectionKey = keyof typeof SECTION;

export type StatusAction =
  /** Leaves for the payment page of our offer. */
  | { kind: 'pay'; label: string; href: string }
  /** Moves to a heading on this page. */
  | { kind: 'jump'; label: string; to: string }
  /** Opens Stripe's page for the card, the "keep it" request, the form to sponsor again, or the card form. */
  | { kind: 'portal' | 'keep' | 'restart' | 'card' | 'email'; label: string };

export interface AccountStatus {
  row: string;
  tone: StatusTone;
  title: string;
  text: string;
  action: StatusAction | null;
  /** The section the action is about: the contents mark it. */
  section: SectionKey | null;
}

export interface StatusFacts {
  me: Pick<Me, 'offer' | 'fees' | 'pendingChange' | 'logos' | 'signedCurrent' | 'rafflesShown'>;
  s: SponsorView;
  /** Back from the card page without paying. */
  cancelled: boolean;
  /** The change that is open for review at the top of the page. */
  review: Link | null;
  /** The form to sponsor again is open. */
  again: boolean;
  /** Today in Zurich (YYYY-MM-DD). */
  today: string;
}

const SOON_DAYS = 30;

export const planName = (tier: Tier, cycle: Cycle) => `${tierInfo(tier).name}, ${feeLabel(tier, cycle)}`;
export const running = (s: SponsorView) => s.status === 'active' || s.status === 'past_due';
/** Tier and how often they pay change here only for a running recurring sponsorship. */
export const canChange = (s: SponsorView) => running(s) && s.cycle !== 'once';
/** Paid by bank transfer, so a card can be added. */
export const canAddCard = (s: SponsorView) => s.paymentMode === 'manual' && s.status === 'active' && s.cycle !== 'once';
/** The payment goes through the link of our offer, not through the form. */
export const paidByLink = (me: Pick<Me, 'offer'>) => !!me.offer && !me.offer.quote.interval;

const payByForm = (f: StatusFacts) => !paidByLink(f.me);
const overdueCard = (s: SponsorView) => s.status === 'past_due' && s.paymentMode === 'card' && s.hasStripeCustomer;
const daysLeft = (today: string, paidUntil: string) => Math.round((Date.parse(`${paidUntil}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86_400_000);

/** What the saved plan costs now, or the total of our offer. */
function amount({ me, s }: StatusFacts): string {
  if (me.offer) return me.offer.quote.total;
  if (s.cycle !== 'once') return chf(fee(s.tier, s.cycle));
  return chf(meetupPrice(s.tier, s.pricePerMeetup) * Math.max(s.meetups.length, 1));
}

/** A change that can be confirmed as it is: not the plan they have, one already scheduled, or one that needs a quote first. */
function toConfirm({ me, s, review }: StatusFacts): { title: string; plan: string } | null {
  if (review?.kind !== 'plan') return null;
  const { tier, cycle } = review;
  if (tier === s.tier && cycle === s.cycle) return null;
  if (me.pendingChange?.tier === tier && me.pendingChange.cycle === cycle) return null;
  const offer = me.fees?.toConfirm;
  const quote = offer?.plan?.tier === tier && offer.plan.cycle === cycle ? offer : null;
  if (me.fees?.inForce?.feeChoice === 'pass_through' && !quote) return null;
  return { title: 'Please confirm your new plan', plan: quote ? `${tierInfo(tier).name}, ${quote.total} ${quote.per}` : planName(tier, cycle) };
}

const feeToConfirm = ({ me, s }: StatusFacts) => (s.cycle !== 'once' && (running(s) || s.status === 'ending') && !me.fees?.toConfirm?.plan ? (me.fees?.toConfirm ?? null) : null);

/** "Paid through …", or the meetups of a one-time sponsorship. */
function coverage(s: SponsorView): string {
  if (s.cycle === 'once') {
    const [first] = s.meetups;
    const last = s.meetups.at(-1);
    if (!first || !last) return '';
    return s.meetups.length === 1 ? `You sponsor ${first.title} on ${longDate(first.date)}.` : `You sponsor ${s.meetups.length} meetups, the last on ${longDate(last.date)}.`;
  }
  return s.paidThrough ? `Paid through ${longDate(s.paidThrough)}.` : '';
}

const text = (...parts: string[]) => parts.filter(Boolean).join(' ');
const ACTIVE = 'Your sponsorship is active';
/** A raffle can wait for them, and this status does not know: the raffles load on their own. */
const nothing = (me: Pick<Me, 'rafflesShown'>) => (me.rafflesShown ? '' : 'There is nothing to do.');

type Row = { row: string; when: (f: StatusFacts) => boolean; show: (f: StatusFacts) => Omit<AccountStatus, 'row'> };

/** Most urgent first. The last row of each status has no condition but the status, so there is always an answer. */
const ROWS: Row[] = [
  {
    row: 'checkout-cancelled',
    when: (f) => f.cancelled && f.s.status === 'pending' && (payByForm(f) || !!f.me.offer?.payUrl),
    show: (f) => ({
      tone: 'danger',
      title: 'Your payment did not go through',
      text: payByForm(f) ? 'Nothing was charged. Check the details below, then go to the card page again.' : 'Nothing was charged. You can pay again now.',
      action: f.me.offer?.payUrl
        ? { kind: 'pay', label: `Pay ${amount(f)} by card`, href: f.me.offer.payUrl }
        : { kind: 'jump', label: `Pay ${amount(f)} by card`, to: SECTION.setup },
      section: 'setup',
    }),
  },
  {
    row: 'overdue-card',
    when: ({ s }) => overdueCard(s),
    show: () => ({
      tone: 'danger',
      title: 'Your payment failed',
      text: 'Your last card payment did not go through. Check your card. Our payment provider Stripe tries again in a few days.',
      action: { kind: 'portal', label: 'Update your card' },
      section: 'payments',
    }),
  },
  {
    row: 'overdue-transfer',
    when: ({ s }) => s.status === 'past_due',
    show: ({ s }) => ({
      tone: 'danger',
      title: 'Your payment is overdue',
      text: text('We have not received your payment for this period yet.', s.paidThrough ? `Your last payment covers you through ${longDate(s.paidThrough)}.` : ''),
      action: { kind: 'email', label: 'Email us' },
      section: 'payments',
    }),
  },
  {
    row: 'pay-link',
    when: ({ me, s }) => s.status === 'pending' && paidByLink(me) && !!me.offer?.payUrl,
    show: (f) => ({
      tone: 'action',
      title: 'Payment needed',
      text: `${f.me.offer!.quote.purpose}. Your sponsorship starts once you have paid.`,
      action: { kind: 'pay', label: `Pay ${amount(f)} by card`, href: f.me.offer!.payUrl! },
      section: 'setup',
    }),
  },
  {
    row: 'preparing',
    when: ({ me, s }) => s.status === 'pending' && paidByLink(me),
    show: () => ({
      tone: 'waiting',
      title: 'We are preparing your payment link',
      text: 'There is nothing to do now. The button to pay shows here once the link is ready.',
      action: null,
      section: null,
    }),
  },
  {
    row: 'finish',
    when: ({ s }) => s.status === 'pending',
    show: ({ me, s }) => {
      const sign = !s.hasContract && !me.signedCurrent;
      return {
        tone: 'action',
        title: sign ? 'Finish setting up: sign and pay' : 'Finish setting up: pay',
        text: text(
          s.source === 'self_serve' ? 'We have not received a payment yet.' : 'We set up this sponsorship with you.',
          sign ? 'Check your company details, sign the agreement and pay by card.' : 'Check your company details and pay by card.',
        ),
        action: { kind: 'jump', label: sign ? 'Go to sign and pay' : 'Go to payment', to: SECTION.setup },
        section: 'setup',
      };
    },
  },
  {
    row: 'confirm-plan',
    when: (f) => !!toConfirm(f),
    show: (f) => ({
      tone: 'action',
      title: toConfirm(f)!.title,
      text: `${toConfirm(f)!.plan}. Nothing changes until you confirm.`,
      action: { kind: 'jump', label: 'Review the new plan', to: 'h-linked' },
      section: 'overview',
    }),
  },
  {
    row: 'confirm-end',
    when: ({ review }) => review?.kind === 'end',
    show: () => ({
      tone: 'action',
      title: 'Please confirm the end of your sponsorship',
      text: 'Nothing changes until you confirm.',
      action: { kind: 'jump', label: 'Review the end', to: 'h-linked' },
      section: 'overview',
    }),
  },
  {
    row: 'confirm-fee',
    when: (f) => !!feeToConfirm(f),
    show: (f) => ({
      tone: 'action',
      title: 'Please confirm your new fee',
      text: `From the next renewal you would pay ${feeToConfirm(f)!.total} ${feeToConfirm(f)!.per}. Nothing changes until you confirm.`,
      action: { kind: 'jump', label: 'Review the new fee', to: 'h-fees' },
      section: 'payments',
    }),
  },
  {
    row: 'ending',
    when: ({ s }) => s.status === 'ending',
    show: ({ s }) => ({
      tone: 'action',
      title: s.lastDay ? `Your sponsorship ends on ${longDate(s.lastDay)}` : 'Your sponsorship ends with the period you paid for',
      text: 'Nothing more is charged. You can keep the sponsorship until then.',
      action: { kind: 'keep', label: 'Keep the sponsorship' },
      section: 'overview',
    }),
  },
  {
    row: 'ended',
    when: ({ s }) => s.status === 'ended',
    show: ({ s, again }) => ({
      tone: 'neutral',
      title: s.lastDay ? `Your sponsorship ended on ${longDate(s.lastDay)}` : 'Your sponsorship has ended',
      text: canRestart(s, 'sponsor') ? 'You can sponsor ZurichJS again.' : 'Email us if you have questions.',
      action: !canRestart(s, 'sponsor') ? { kind: 'email', label: 'Email us' } : again ? null : { kind: 'restart', label: 'Sponsor again' },
      section: null,
    }),
  },
  {
    row: 'card-cancelled',
    when: ({ s, cancelled }) => cancelled && canAddCard(s),
    show: () => ({
      tone: 'action',
      title: 'Your card was not added',
      text: 'Nothing was charged, and your sponsorship is still active. You can try again.',
      action: { kind: 'card', label: 'Add a card' },
      section: 'payments',
    }),
  },
  {
    row: 'transfer-due',
    when: ({ s, today }) => canAddCard(s) && !s.hasSubscription && !!s.paidUntil && daysLeft(today, s.paidUntil) <= SOON_DAYS,
    show: ({ s, today }) => ({
      tone: 'action',
      title: `Your paid time ${daysLeft(today, s.paidUntil!) <= 0 ? 'ended' : 'ends'} on ${longDate(s.paidThrough ?? s.paidUntil!)}`,
      text: 'You pay by bank transfer. Add a card for the next period, or email us about another transfer.',
      action: { kind: 'card', label: 'Add a card' },
      section: 'payments',
    }),
  },
  {
    row: 'active-change',
    when: ({ s, me }) => canChange(s) && !!me.pendingChange,
    show: ({ s, me }) => ({
      tone: 'good',
      title: ACTIVE,
      text: text(`From ${longDate(me.pendingChange!.from)} you move to ${planName(me.pendingChange!.tier, me.pendingChange!.cycle)}.`, coverage(s), nothing(me)),
      action: null,
      section: null,
    }),
  },
  {
    row: 'active-no-logo',
    when: ({ me }) => !me.logos?.length,
    show: ({ s }) => ({
      tone: 'good',
      title: ACTIVE,
      text: text(coverage(s), 'You have not uploaded a logo on this page yet.'),
      action: { kind: 'jump', label: 'Add your logo', to: SECTION.logo },
      section: 'logo',
    }),
  },
  {
    row: 'active',
    when: () => true,
    show: ({ s, me }) => ({ tone: 'good', title: ACTIVE, text: text(coverage(s), nothing(me)), action: null, section: null }),
  },
];

export function accountStatus(f: StatusFacts): AccountStatus {
  const r = ROWS.find((x) => x.when(f))!;
  return { row: r.row, ...r.show(f) };
}

/* ------------------------------------------------------------------ setup steps */

export type StepId = 'plan' | 'company' | 'sign' | 'contract' | 'pay' | 'logo';
export interface Step {
  id: StepId;
  label: string;
  state: 'done' | 'now' | 'later';
}

const STEP_LABEL: Record<StepId, string> = {
  plan: 'Plan',
  company: 'Company and billing',
  sign: 'Sign the agreement',
  contract: 'Contract signed',
  pay: 'Pay',
  logo: 'Add your logo',
};

/**
 * The steps to a running sponsorship, in the order the form asks for them. A step is done when the
 * server has it: the plan and company of a form that was sent before, the signature, the logo.
 */
export function setupSteps(me: Pick<Me, 'offer' | 'logos' | 'signedCurrent' | 'agreements'>, s: SponsorView | null): Step[] {
  const pending = s?.status === 'pending' ? s : null;
  const sent = !!pending && (pending.source === 'self_serve' || !!me.agreements?.length || !!pending.billingAddress);
  const byLink = !!pending && paidByLink(me);
  const bundle = !!pending && pending.source !== 'self_serve' && pending.cycle === 'once';
  const done: Record<StepId, boolean> = {
    plan: !!pending,
    company: sent,
    sign: !!pending && !!me.signedCurrent,
    contract: true,
    pay: false,
    logo: !!pending && !!me.logos?.length,
  };
  const ids: StepId[] = byLink
    ? [...(pending?.hasContract ? (['contract'] as const) : []), 'pay', 'logo']
    : [...(bundle ? [] : (['plan'] as const)), 'company', pending?.hasContract ? 'contract' : 'sign', 'pay', 'logo'];
  const now = ids.find((id) => !done[id]);
  return ids.map((id) => ({ id, label: STEP_LABEL[id], state: done[id] ? 'done' : id === now ? 'now' : 'later' }));
}
