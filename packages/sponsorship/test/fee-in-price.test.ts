/** Stripe's fee inside the price of a one-time sponsorship. */
import { describe, expect, it } from 'vitest';
import { bundleLabel, estimatedFee, grossUp, priceCoveringFee, splitLabel, splitPerMeetup, splitTotal } from '../src/index.ts';

const STRIPE = { ratePpm: 32_500, fixedMinor: 30 };

const AMOUNTS = Array.from({ length: 100_000 }, (_, i) => i + 1);

describe('the price that covers the fee', () => {
  it('is the owner’s example', () => {
    expect(priceCoveringFee(700, 1, STRIPE)).toBe(724);
    expect(priceCoveringFee(700, 2, STRIPE)).toBe(724);
    expect(priceCoveringFee(1, 1, STRIPE)).toBe(2);
  });

  it('never leaves less than the amount after the fee, and is never a franc per meetup too much', () => {
    for (let n = 1; n <= 12; n++)
      for (const net of AMOUNTS) {
        const total = priceCoveringFee(net, n, STRIPE) * n * 100;
        const wanted = net * n * 100;
        if (total - estimatedFee(total, STRIPE) < wanted) expect.fail(`CHF ${net} × ${n} leaves less`);
        // The exact total, in rappen: (wanted + 30) / 0.9675. Rounding adds less than a franc per meetup.
        const exact = (wanted + STRIPE.fixedMinor) / (1 - STRIPE.ratePpm / 1_000_000);
        if (total - exact >= n * 100) expect.fail(`CHF ${net} × ${n} is ${total - exact} rappen too much`);
      }
  });

  it('is the gross-up of the offers, rounded up to whole francs per meetup', () => {
    for (let n = 1; n <= 12; n++)
      for (const net of AMOUNTS.filter((a) => a * n <= 1_000_000))
        if (priceCoveringFee(net, n, STRIPE) !== Math.ceil(grossUp(net * n * 100, STRIPE.ratePpm, STRIPE.fixedMinor) / n / 100)) expect.fail(`CHF ${net} × ${n}`);
  });

  it('refuses what is not a whole amount, number of meetups or tariff', () => {
    for (const net of [0, -1, 1.5, 100_001, Number.NaN]) expect(() => priceCoveringFee(net, 1, STRIPE)).toThrow(RangeError);
    for (const n of [0, 1.5, Number.NaN]) expect(() => priceCoveringFee(700, n, STRIPE)).toThrow(RangeError);
    expect(() => priceCoveringFee(700, 1, { ratePpm: 1_000_000, fixedMinor: 30 })).toThrow(RangeError);
  });
});

describe('what people read', () => {
  const priced = { pricePerMeetup: 724, netPerMeetup: 700 };
  it('splits the price, per meetup and in total', () => {
    expect(splitPerMeetup(priced)).toEqual({ net: 700, fee: 24, total: 724 });
    expect(splitTotal(priced, 3)).toEqual({ net: 2100, fee: 72, total: 2172 });
    expect(splitTotal({ pricePerMeetup: 724, netPerMeetup: null }, 3)).toBeNull();
    expect(splitLabel(splitTotal(priced, 3)!)).toBe('CHF 2’100 + CHF 72 payment processing fee');
  });
  it('says the fee in the label only when the price covers it', () => {
    expect(bundleLabel('builder', 1, 724, 700)).toBe('CHF 724 for one meetup (CHF 700 + CHF 24 payment processing fee)');
    expect(bundleLabel('builder', 2, 724, 700)).toBe('CHF 1’448 for 2 meetups (CHF 724 each: CHF 700 + CHF 24 payment processing fee)');
    expect(bundleLabel('builder', 2, 724, null)).toBe('CHF 1’448 for 2 meetups (CHF 724 each)');
  });
});
