/**
 * The price per meetup the board agrees for a one-time sponsorship (docs/domains/sponsorship/fees.md,
 * "The fee in the price"). ZurichJS absorbs Stripe's fee: the amount is the price. The sponsor pays it:
 * the price is worked out from the amount here, and must be the one the board saw.
 */
import { TOTAL_TOO_HIGH, cannotCoverFee, fee, fitsOneOffer, meetupPrice, priceCoveringFee, type FeeStore, type Sponsor } from '@zurichjs/sponsorship';
import type { Env } from './http.ts';
import { currentGate, feeStore } from './sponsor-fees.ts';
import { parsePrice, type Parsed } from './sponsor-input.ts';
import { SponsorshipError } from './sponsor-lifecycle.ts';
import { SPONSOR_POLICY, type SponsorPolicy } from './sponsor-policy.ts';

/** `amount` is per meetup in CHF; null is the list price. `expect` is the price per meetup the board saw. */
export type AgreedAmount = { feePayer: 'absorb'; amount: number | null } | { feePayer: 'sponsor'; amount: number | null; expect: number };

export type AgreedPrice = Pick<Sponsor, 'pricePerMeetup' | 'netPerMeetup'>;

/**
 * `{ feePayer?: 'absorb', pricePerMeetup }`, or `{ feePayer: 'sponsor', netPerMeetup, pricePerMeetup }`.
 * `pricePerMeetup` is always what the sponsor pays, so a server without `feePayer` saves the right price.
 */
export function parseAgreedAmount(body: Record<string, unknown>): Parsed<AgreedAmount> {
  const no = (error: string, field: string) => ({ ok: false as const, error, field });
  const { feePayer = 'absorb', pricePerMeetup: expect } = body;
  if (feePayer !== 'absorb' && feePayer !== 'sponsor') return no('Choose who pays Stripe’s fee.', 'feePayer');
  const amount = parsePrice(feePayer === 'sponsor' ? body.netPerMeetup : body.pricePerMeetup);
  if (!amount.ok) return amount;
  if (feePayer === 'absorb') return { ok: true, value: { feePayer, amount: amount.value } };
  if (typeof expect !== 'number' || !Number.isSafeInteger(expect)) return no('Check the price the sponsor pays first.', 'pricePerMeetup');
  return { ok: true, value: { feePayer, amount: amount.value, expect } };
}

/** The price to save for these meetups. Refuses one no offer could charge, so it is not found out at the payment link. */
export async function agreedPrice(
  s: Pick<Sponsor, 'tier' | 'source' | 'paymentMode'>,
  meetups: number,
  a: AgreedAmount,
  deps: { env: Env; fees?: FeeStore; policy?: SponsorPolicy },
): Promise<AgreedPrice> {
  const price = a.feePayer === 'absorb' ? { pricePerMeetup: a.amount, netPerMeetup: null } : await coveringPrice(s, a, deps);
  if (!fitsOneOffer(meetupPrice(s.tier, price.pricePerMeetup), Math.max(meetups, 1))) throw new SponsorshipError(TOTAL_TOO_HIGH, 400, 'pricePerMeetup');
  return price;
}

async function coveringPrice(
  s: Pick<Sponsor, 'tier' | 'source' | 'paymentMode'>,
  a: Extract<AgreedAmount, { feePayer: 'sponsor' }>,
  deps: { env: Env; fees?: FeeStore; policy?: SponsorPolicy },
): Promise<AgreedPrice> {
  const cannot = cannotCoverFee(s);
  if (cannot) throw new SponsorshipError(cannot, 409, 'pricePerMeetup');
  const gate = await currentGate(deps.fees ?? feeStore(deps.env), deps.policy ?? SPONSOR_POLICY);
  if (!gate.open) throw new SponsorshipError(gate.reason, 409, 'pricePerMeetup');
  const net = a.amount ?? fee(s.tier, 'once');
  const price = priceCoveringFee(net, gate.tariff);
  if (!parsePrice(price).ok) throw new SponsorshipError('With Stripe’s fee, the price is above CHF 100’000 per meetup.', 400, 'pricePerMeetup');
  if (price !== a.expect) throw new SponsorshipError('The price changed since you checked it. Check the new one and save again.', 409, 'pricePerMeetup');
  return { pricePerMeetup: price, netPerMeetup: net };
}
