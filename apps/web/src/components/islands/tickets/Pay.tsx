/**
 * Paying for an order whose seats are held: waits until Sane has opened the checkout, shows Stripe's
 * form, and gives the seats back when the buyer stops. Used on the event page right after ordering,
 * and on /orders/<token> to finish later.
 */
import { price, time } from '@zurichjs/events';
import { useEffect, useRef, useState } from 'preact/hooks';
import { Button } from '@zurichjs/design/islands/Button';
import { Loading } from '@zurichjs/design/islands/Loading';
import { Notice } from '@zurichjs/design/islands/Notice';
import { mountCheckout } from '~/lib/stripe-checkout';
import { orderStanding } from '~/lib/order-standing';
import { poll } from '~/lib/poll';
import { ticketApi, type OrderView } from '~/lib/tickets';

/**
 * The page Stripe sends the buyer back to knows only a reference, which opens nothing. This tab knows
 * the order's token, so that page can lead on to the order (OrderReturn).
 */
const KEPT = 'zurichjs:order:';
export const rememberOrder = (reference: string, token: string) => {
  try {
    sessionStorage.setItem(KEPT + reference, token);
  } catch {
    // Storage blocked: the return page says the tickets are in the email.
  }
};
export const recallOrder = (reference: string): string | null => {
  try {
    return sessionStorage.getItem(KEPT + reference);
  } catch {
    return null;
  }
};

export default function Pay({
  token,
  first,
  onChange,
}: {
  token: string;
  first: OrderView;
  /** The order is no longer `payable` (lib/order-standing.ts). */
  onChange: (o: OrderView) => void;
}) {
  const [order, setOrder] = useState(first);
  const [failed, setFailed] = useState<{ at: 'form' | 'stop'; title: string } | null>(null);
  const [stopping, setStopping] = useState(false);
  const [tries, setTries] = useState(0);
  /** Counts up to ask often again. */
  const [round, setRound] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const checkout = order.checkout;
  // While the seats go back there is no form to pay with.
  const secret = checkout.state === 'open' && !stopping ? checkout.clientSecret : null;
  const provider = secret ? checkout.provider : null;

  /** Whether the order still waits for its payment here. Anything else is for the page around this one. */
  const take = (o: OrderView) => {
    if (orderStanding(o) !== 'payable') {
      onChange(o);
      return false;
    }
    setOrder(o);
    return true;
  };

  useEffect(() => {
    return poll(async (wanted) => {
      const r = await ticketApi<{ order: OrderView }>('order-state', { token });
      return wanted() && (!r.ok || take(r.order));
    });
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- one timer per order, started again by `round`
  }, [token, round]);

  useEffect(() => {
    if (!secret || !provider || !box.current) return;
    if (checkout.returnReference) rememberOrder(checkout.returnReference, token);
    let takeDown: (() => void) | undefined;
    let gone = false;
    setFailed(null);
    mountCheckout(box.current, provider, secret).then(
      (off) => (gone ? off() : (takeDown = off)),
      () => !gone && setFailed({ at: 'form', title: 'The payment form did not load. Check your connection, and that nothing blocks js.stripe.com.' }),
    );
    return () => {
      gone = true;
      takeDown?.();
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- the form follows the secret, and "Try again"
  }, [secret, tries]);

  const stop = async () => {
    setStopping(true);
    const r = await ticketApi<{ order: OrderView }>('order-end', { token });
    if (!r.ok) {
      setStopping(false);
      return setFailed({ at: 'stop', title: r.error });
    }
    // Sane may still be closing the checkout, or have heard of the payment meanwhile: what it says next decides.
    if (take(r.order)) setRound((n) => n + 1);
  };

  return (
    <div class="flex flex-col gap-5">
      <p class="m-0 text-body text-ink-2 text-pretty">
        Your seats are held{checkout.expiresAt ? ` until ${time(checkout.expiresAt)}` : ''}. The total is {price(order.total.amountMinor, order.total.currency)}.
        {order.vatLine && ` ${order.vatLine}`}
      </p>
      {stopping ? <Loading>Giving the seats back…</Loading> : !provider && !failed && <Loading>Opening the payment form…</Loading>}
      {failed && !stopping && (
        <Notice tone="danger" live title={failed.title}>
          {failed.at === 'form' && (
            <Button variant="secondary" class="self-start" onClick={() => setTries((n) => n + 1)}>
              Try again
            </Button>
          )}
        </Notice>
      )}
      <div ref={box} data-checkout />
      <Button variant="secondary" class="self-start" disabled={stopping} onClick={() => void stop()}>
        {stopping ? 'One moment…' : 'Stop and give the seats back'}
      </Button>
    </div>
  );
}
