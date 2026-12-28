/**
 * What an order means to whoever placed it. Every page that says something about an order's money asks
 * here (the ticket islands), so none of them can read `expired` as "nothing was charged" while Sane
 * still confirms or checks a payment.
 */
import type { OrderView } from './tickets.ts';

export type OrderStatus = OrderView['status'];
export type CheckoutState = OrderView['checkout']['state'];

/**
 * - `payable`: the payment form is (about to be) open. Straight after paying it still reads like this, until
 *   Stripe has told Sane.
 * - `confirming`: the buyer finished, and the payment is being confirmed.
 * - `checking`: a person looks at the payment before the order goes on.
 * - `ended`: nothing is left to pay, and there are no tickets (`orderEnd` says why).
 */
export type Standing = 'payable' | 'confirming' | 'checking' | 'paid' | 'partly-refunded' | 'refunded' | 'ended';

/** The kinds of "was paid". Undefined while it was not. */
function paidStanding(status: OrderStatus): 'paid' | 'partly-refunded' | 'refunded' | undefined {
  switch (status) {
    case 'paid':
      return 'paid';
    case 'partially_refunded':
      return 'partly-refunded';
    case 'refunded':
      return 'refunded';
    case 'draft':
    case 'pending_payment':
    case 'failed':
    case 'expired':
      return undefined;
    default:
      return status satisfies never;
  }
}

/**
 * Where the checkout stands decides first: an order that `expired` or `failed` can still have a payment that is
 * being confirmed or checked. Its status only tells the ones that ended apart (a paid order's checkout has ended too).
 */
export function standing(status: OrderStatus, state: CheckoutState): Standing {
  switch (state) {
    case 'in_review':
      return 'checking';
    case 'completed':
      return paidStanding(status) ?? 'confirming';
    case 'opening':
    case 'open':
      return paidStanding(status) ?? 'payable';
    case 'ended':
      return paidStanding(status) ?? 'ended';
    default:
      state satisfies never;
      // A state Sane adds later says nothing about the money: wait, and never tell someone to pay again.
      return paidStanding(status) ?? 'confirming';
  }
}

export const orderStanding = (o: Pick<OrderView, 'status'> & { checkout: { state: CheckoutState } }): Standing => standing(o.status, o.checkout.state);

/** An order that ended without tickets, in words. It says "nothing was charged" only when Sane said so. */
export function orderEnd({ handled, checkout }: Pick<OrderView, 'handled'> & { checkout: Pick<OrderView['checkout'], 'endedBecause'> }): { title: string; text: string } {
  // Someone settled the payment by hand: what became of the money says more than how the checkout ended.
  switch (handled) {
    case 'refunded_at_provider':
      return { title: 'Your payment was refunded', text: 'It goes back to the way you paid. When it shows there depends on your bank.' };
    case 'no_money_taken':
      return { title: 'This order was closed', text: 'Nothing was charged.' };
    case 'sorted_another_way':
      return { title: 'This order was closed', text: 'The organisers sorted it out with you directly.' };
    case null:
      break;
    default:
      handled satisfies never;
  }
  const free = 'Nothing was charged, and the seats are free again.';
  switch (checkout.endedBecause) {
    case 'timed_out':
      return { title: 'The time to pay ran out.', text: free };
    case 'payment_failed':
      return { title: 'The payment did not go through.', text: free };
    case 'could_not_open':
      return { title: 'The payment form could not be opened.', text: 'Nothing was charged. Try again in a few minutes.' };
    case 'closed':
      return { title: 'This order ended without a payment.', text: free };
    case null:
      break;
    default:
      checkout.endedBecause satisfies never;
  }
  return { title: 'This order has ended.', text: 'There is nothing left to pay. If you did pay, write to us and we sort it out.' };
}

/** For a payment a person has to look at. */
export const CHECKING = 'Please don’t pay again. We have any payment you made, and a person is looking at your order. The organisers get in touch with you.';
