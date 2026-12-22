/**
 * Sponsorship tiers and fees: the single source for the portal, the admin area, Stripe
 * (lookup keys) and the emails. /partners shows the same monthly, yearly and one-time
 * prices (packages/content/src/partners.ts); a test keeps the two equal.
 *
 *   monthly, yearly, one-time   production's prices (yearly is ten months: 2 months free)
 *   quarterly                   owner, 18th November 2026: round numbers, about 7% off monthly
 *   one-time                    covers one meetup (owner, 18th November 2026)
 */
import type { Cycle, RecurringCycle, Sponsor, Tier } from './types.ts';

export interface TierInfo {
  key: Tier;
  name: string;
  /** CHF. */
  fees: Record<Cycle, number>;
}

/** Lowest first: the order decides what is an upgrade. */
export const TIERS: readonly TierInfo[] = [
  { key: 'supporter', name: 'Community Supporter', fees: { monthly: 150, quarterly: 420, yearly: 1500, once: 250 } },
  { key: 'friend', name: 'Community Friend', fees: { monthly: 300, quarterly: 840, yearly: 3000, once: 400 } },
  { key: 'builder', name: 'Community Builder', fees: { monthly: 500, quarterly: 1400, yearly: 5000, once: 700 } },
  { key: 'champion', name: 'Community Champion', fees: { monthly: 750, quarterly: 2100, yearly: 7500, once: 1000 } },
];

export const TIER_KEYS = TIERS.map((t) => t.key);

export const CYCLES: readonly { key: Cycle; label: string; unit: string; months: number }[] = [
  { key: 'monthly', label: 'Monthly', unit: 'month', months: 1 },
  { key: 'quarterly', label: 'Quarterly', unit: 'quarter', months: 3 },
  { key: 'yearly', label: 'Yearly', unit: 'year', months: 12 },
  { key: 'once', label: 'One meetup', unit: 'meetup', months: 0 },
];

export const CYCLE_KEYS = CYCLES.map((c) => c.key);
export const RECURRING: readonly RecurringCycle[] = ['monthly', 'quarterly', 'yearly'];

export const isTier = (v: unknown): v is Tier => typeof v === 'string' && (TIER_KEYS as string[]).includes(v);
export const isCycle = (v: unknown): v is Cycle => typeof v === 'string' && (CYCLE_KEYS as string[]).includes(v);
export const isRecurring = (c: Cycle): c is RecurringCycle => c !== 'once';

export const tierInfo = (t: Tier): TierInfo => TIERS.find((x) => x.key === t)!;
export const cycleInfo = (c: Cycle) => CYCLES.find((x) => x.key === c)!;
export const tierRank = (t: Tier) => TIER_KEYS.indexOf(t);

export const fee = (t: Tier, c: Cycle) => tierInfo(t).fees[c];

/** CHF 7’500, as /partners writes amounts. */
export const chf = (n: number) => `CHF ${String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '’')}`;

/** "CHF 840 a quarter", "CHF 400 for one meetup". */
export const feeLabel = (t: Tier, c: Cycle) => (c === 'once' ? `${chf(fee(t, c))} for one meetup` : `${chf(fee(t, c))} a ${cycleInfo(c).unit}`);

/** One meetup of a one-time sponsorship: the board's custom price, else the tier's list price (CHF). */
export const meetupPrice = (t: Tier, pricePerMeetup: number | null) => pricePerMeetup ?? fee(t, 'once');

/** What the sponsor pays, split into what the board set and Stripe's fee (whole CHF; fee-in-price.ts). */
export interface PriceSplit {
  net: number;
  fee: number;
  total: number;
}

type Priced = Pick<Sponsor, 'pricePerMeetup' | 'netPerMeetup'>;

/** One meetup's price, split; null when ZurichJS absorbs the fee. */
export const splitPerMeetup = ({ pricePerMeetup, netPerMeetup }: Priced): PriceSplit | null =>
  // A server from before the fee in the price answers without the net.
  typeof pricePerMeetup !== 'number' || typeof netPerMeetup !== 'number' ? null : { net: netPerMeetup, fee: pricePerMeetup - netPerMeetup, total: pricePerMeetup };

/** The price of all the meetups, split; null when ZurichJS absorbs the fee. */
export function splitTotal(s: Priced, meetups: number): PriceSplit | null {
  const each = splitPerMeetup(s);
  const n = Math.max(meetups, 1);
  return each && { net: each.net * n, fee: each.fee * n, total: each.total * n };
}

/** "CHF 700 + CHF 24 payment processing fee" */
export const splitLabel = (p: PriceSplit) => `${chf(p.net)} + ${chf(p.fee)} payment processing fee`;

/** What a sponsor reads next to the split. */
export const FEE_COVERED = 'The total covers our payment provider’s fee.';

/**
 * "CHF 1’000 for one meetup", "CHF 1’500 for 3 meetups (CHF 500 each)". With Stripe's fee in the price
 * (fee-in-price.ts): "CHF 724 for one meetup (CHF 700 + CHF 24 payment processing fee)".
 */
export function bundleLabel(t: Tier, meetups: number, pricePerMeetup: number | null, netPerMeetup: number | null = null): string {
  const each = meetupPrice(t, pricePerMeetup);
  const n = Math.max(meetups, 1);
  const split = splitPerMeetup({ pricePerMeetup, netPerMeetup });
  if (split) return n === 1 ? `${chf(each)} for one meetup (${splitLabel(split)})` : `${chf(each * n)} for ${n} meetups (${chf(each)} each: ${splitLabel(split)})`;
  return n === 1 ? `${chf(each)} for one meetup` : `${chf(each * n)} for ${n} meetups (${chf(each)} each)`;
}

/** The Stripe Price lookup key: sponsor_builder_quarterly, sponsor_friend_once. */
export const priceLookupKey = (t: Tier, c: Cycle) => `sponsor_${t}_${c}`;

export const renewalReference = (change: { tier: Tier; cycle: Cycle; from: string } | null) => (change ? `${change.tier}-${change.cycle}@${change.from}` : null);

export function fromLookupKey(key: string | null | undefined): { tier: Tier; cycle: Cycle } | null {
  const m = /^sponsor_(supporter|friend|builder|champion)_(monthly|quarterly|yearly|once)$/.exec(key ?? '');
  return m ? { tier: m[1] as Tier, cycle: m[2] as Cycle } : null;
}

/**
 * When a plan change applies (owner, 18th November 2026): a higher tier on the same
 * billing cycle applies now, and only the difference for the rest of the term is
 * charged (prorated). Everything else (a lower tier, another cycle) applies from the
 * next renewal, so nothing is refunded or charged twice.
 */
export function changeTiming(from: { tier: Tier; cycle: Cycle }, to: { tier: Tier; cycle: Cycle }): 'none' | 'now' | 'renewal' {
  if (from.tier === to.tier && from.cycle === to.cycle) return 'none';
  if (from.cycle === to.cycle && tierRank(to.tier) > tierRank(from.tier)) return 'now';
  return 'renewal';
}
