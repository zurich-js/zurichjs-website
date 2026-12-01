/**
 * Stripe's fee inside the price of a one-time sponsorship (docs/domains/sponsorship/fees.md, "The fee
 * in the price"). The board sets what it wants to receive per meetup (`netPerMeetup`); the price per
 * meetup is worked out from it and stays the only number anything charges.
 */
import { MAX_BASE_MINOR, MAX_FIXED_MINOR, MAX_RATE_PPM, type Tariff } from './fees.ts';
import type { Sponsor } from './types.ts';

const PPM = 1_000_000n;

const whole = (n: number, min: number, max: number, what: string) => {
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new RangeError(`${what} must be a whole number from ${min} to ${max}.`);
};

/**
 * The whole-franc price per meetup that leaves `netPerMeetup` when one meetup is paid on its own. It does
 * not depend on how many there are, so a change of the meetups never leaves less than the net.
 */
export function priceCoveringFee(netPerMeetup: number, tariff: Pick<Tariff, 'ratePpm' | 'fixedMinor'>): number {
  whole(netPerMeetup, 1, 100_000, 'The amount per meetup');
  whole(tariff.ratePpm, 0, MAX_RATE_PPM, 'The rate');
  whole(tariff.fixedMinor, 0, MAX_FIXED_MINOR, 'The fixed fee');
  const num = (BigInt(netPerMeetup) * 100n + BigInt(tariff.fixedMinor)) * PPM;
  const den = (PPM - BigInt(tariff.ratePpm)) * 100n;
  return Number((num + den - 1n) / den);
}

/** One payment can be at most what an offer can be (fees.ts). */
export const fitsOneOffer = (pricePerMeetup: number, meetups: number) => pricePerMeetup * meetups * 100 <= MAX_BASE_MINOR;
export const TOTAL_TOO_HIGH = 'The total for all meetups is above CHF 1’000’000, the most one payment can be.';

/** Why the price of this sponsorship cannot cover the fee, or null. */
export function cannotCoverFee(s: Pick<Sponsor, 'source' | 'paymentMode'>): string | null {
  if (s.source === 'self_serve') return 'They started this sponsorship themselves and choose the meetup and tier when they pay, so ZurichJS absorbs the fee.';
  if (s.paymentMode !== 'card') return 'A bank transfer has no card fee.';
  return null;
}

/** The sponsor would pay the fee in the price and again on a payment link. The database refuses it too. */
export class FeeTwice extends Error {
  readonly field: 'feeChoice' | 'pricePerMeetup';
  constructor(refused: 'offer' | 'price') {
    super(
      refused === 'offer'
        ? 'The price already covers Stripe’s fee, so it is not added again.'
        : 'A payment link that adds Stripe’s fee is open. Switch off the payment link first: open Meetups and price again and save.',
    );
    this.name = 'FeeTwice';
    this.field = refused === 'offer' ? 'feeChoice' : 'pricePerMeetup';
  }
}
