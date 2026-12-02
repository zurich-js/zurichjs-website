/**
 * Processing fees on the server (docs/domains/sponsorship/fees.md): the fee store, the fee gate, the
 * quote as sponsors and the board see it, and the Stripe line item for a passed-on fee.
 *
 * The gate opens only with a tariff the board entered and a fee policy version the owner
 * approved (sponsor-policy.ts). Without both, every quote is "ZurichJS covers the fees".
 */
import {
  FEE_CHOICE_LABEL,
  chfMinor,
  feeGate,
  postgresFeeStore,
  ppmLabel,
  type FeeGate,
  type FeeStore,
  type Quote,
  type QuoteInterval,
  type RecurringCycle,
  type Tariff,
} from '@zurichjs/sponsorship';
import type { Env } from './http.ts';
import { membershipDb } from './membership-db.ts';
import type { SponsorPolicy } from './sponsor-policy.ts';

export const feeStore = (env: Env): FeeStore => postgresFeeStore(membershipDb(env));

export const currentGate = async (fees: FeeStore, policy: SponsorPolicy): Promise<FeeGate> => feeGate(await fees.latestTariff(), policy.feePassThrough?.version ?? null);

export const tariffView = (t: Tariff) => ({
  version: t.version,
  rateLabel: ppmLabel(t.ratePpm),
  fixedLabel: chfMinor(t.fixedMinor),
  ratePpm: t.ratePpm,
  fixedMinor: t.fixedMinor,
  note: t.note,
  enteredAt: t.enteredAt,
});

export const gateView = (g: FeeGate) =>
  g.open ? { open: true as const, policyVersion: g.policyVersion, tariff: tariffView(g.tariff) } : { open: false as const, reason: g.reason };

/** A recurring sponsorship's billing, as a quote interval. */
export const INTERVAL_OF: Record<RecurringCycle, QuoteInterval> = { monthly: 'month', quarterly: 'quarter', yearly: 'year' };

/** "a year", for "CHF 154.51 a year". */
export const INTERVAL_WORD: Record<QuoteInterval, string> = { month: 'a month', quarter: 'a quarter', year: 'a year' };

/** Stripe's recurring fields for an interval (a quarter is three months). */
export const stripeRecurring = (i: QuoteInterval) => (i === 'quarter' ? { interval: 'month', interval_count: 3 } : { interval: i, interval_count: 1 });

/** What the sponsor and the board read: amounts already formatted, and the versions behind them. */
export const quoteView = (q: Quote) => ({
  id: q.id,
  subject: q.subject,
  purpose: q.purpose,
  plan: q.planChange
    ? {
        attempt: q.confirmationAttempt ?? null,
        tier: q.planChange.tier,
        cycle: q.planChange.cycle,
        timing: q.planChange.charge.timing,
        dueNow: chfMinor(q.planChange.charge.timing === 'now' ? q.planChange.charge.dueMinor : 0),
        from: new Date((q.planChange.charge.timing === 'now' ? q.planChange.charge.at : q.planChange.periodEnd) * 1000).toISOString(),
        scheduled: q.status === 'open' && !!q.stripeRef,
      }
    : null,
  interval: q.interval,
  /** "a year" for a recurring quote, else null. */
  per: q.interval ? INTERVAL_WORD[q.interval] : null,
  feeChoice: q.feeChoice,
  feeChoiceLabel: FEE_CHOICE_LABEL[q.feeChoice],
  base: chfMinor(q.baseMinor),
  surcharge: q.surchargeMinor ? chfMinor(q.surchargeMinor) : null,
  total: chfMinor(q.totalMinor),
  totalMinor: q.totalMinor,
  tariffVersion: q.tariffVersion,
  policyVersion: q.policyVersion,
  status: q.status,
  createdAt: q.createdAt,
  paidAt: q.paidAt,
  acceptedAt: q.acceptedAt,
});

export type QuoteView = ReturnType<typeof quoteView>;

/** The surcharge as its own Stripe line, so the payment page and the receipt show it apart from the base. */
export const SURCHARGE_NAME = 'Payment processing fee';
