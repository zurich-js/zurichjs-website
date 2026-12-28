import { describe, expect, it } from 'vitest';
import { attemptKey } from '../src/components/islands/tickets/attempt.ts';
import { orderEnd, standing, type CheckoutState, type OrderStatus, type Standing } from '../src/lib/order-standing.ts';

const STATUSES: OrderStatus[] = ['draft', 'pending_payment', 'paid', 'failed', 'expired', 'partially_refunded', 'refunded'];
const paid = { paid: 'paid', partially_refunded: 'partly-refunded', refunded: 'refunded' } as const;
/** What every status that was not paid reads as, by where the checkout stands. */
const unpaid: Record<CheckoutState, Standing> = { opening: 'payable', open: 'payable', completed: 'confirming', in_review: 'checking', ended: 'ended' };

describe('what an order means to its buyer', () => {
  const all = (Object.keys(unpaid) as CheckoutState[]).flatMap((state) => STATUSES.map((status) => [status, state] as const));
  it.each(all)('%s with a checkout that is %s', (status, state) => {
    const was = state === 'in_review' ? undefined : paid[status as keyof typeof paid];
    expect(standing(status, state)).toBe(was ?? unpaid[state]);
  });

  it('waits, and never says that an order ended, for a state it does not know', () => {
    expect(standing('expired', 'something_new' as CheckoutState)).toBe('confirming');
  });

  it('says that nothing was charged only when Sane does', () => {
    const said = (endedBecause: Parameters<typeof orderEnd>[0]['checkout']['endedBecause'], handled: Parameters<typeof orderEnd>[0]['handled'] = null) => {
      const { title, text } = orderEnd({ handled, checkout: { endedBecause } });
      return `${title} ${text}`;
    };
    for (const why of ['timed_out', 'payment_failed', 'could_not_open', 'closed'] as const) expect(said(why)).toContain('Nothing was charged');
    expect(said(null)).not.toContain('Nothing was charged');
    // An organiser's word on the payment comes first.
    expect(said('closed', 'refunded_at_provider')).toMatch(/refunded/);
    expect(said('closed', 'refunded_at_provider')).not.toContain('Nothing was charged');
    expect(said('closed', 'sorted_another_way')).not.toContain('Nothing was charged');
    expect(said(null, 'no_money_taken')).toContain('Nothing was charged');
  });
});

describe('the key of an attempt', () => {
  it('stays for the same request, and is new for another one or after the order ended', () => {
    const { keyFor, forget } = attemptKey();
    const first = keyFor({ quantity: 1 });
    expect(keyFor({ quantity: 1 })).toBe(first);
    const changed = keyFor({ quantity: 2 });
    expect(changed).not.toBe(first);
    forget();
    expect(keyFor({ quantity: 2 })).not.toBe(changed);
  });
});
