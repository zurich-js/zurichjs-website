/**
 * Stripe's fee inside the price of a one-time sponsorship (docs/domains/sponsorship/fees.md, "The fee
 * in the price"). The board sets what it wants to receive per meetup (`netPerMeetup`); the price per
 * meetup is worked out from it and stays the only number anything charges.
 */
import { MAX_FIXED_MINOR, MAX_RATE_PPM, type Tariff } from './fees.ts';

const PPM = 1_000_000n;

const whole = (n: number, min: number, max: number, what: string) => {
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new RangeError(`${what} must be a whole number from ${min} to ${max}.`);
};

/**
 * The whole-franc price per meetup that leaves `netPerMeetup` per meetup when all of them are paid in
 * one card payment: the gross-up of the total (fees.ts), divided by the meetups and rounded up once.
 */
export function priceCoveringFee(netPerMeetup: number, meetups: number, tariff: Pick<Tariff, 'ratePpm' | 'fixedMinor'>): number {
  whole(netPerMeetup, 1, 100_000, 'The amount per meetup');
  whole(meetups, 1, 1_000, 'The number of meetups');
  whole(tariff.ratePpm, 0, MAX_RATE_PPM, 'The rate');
  whole(tariff.fixedMinor, 0, MAX_FIXED_MINOR, 'The fixed fee');
  const n = BigInt(meetups);
  const num = (BigInt(netPerMeetup) * n * 100n + BigInt(tariff.fixedMinor)) * PPM;
  const den = (PPM - BigInt(tariff.ratePpm)) * n * 100n;
  return Number((num + den - 1n) / den);
}
