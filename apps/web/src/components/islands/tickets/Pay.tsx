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
import { ticketApi, type OrderView } from '~/lib/tickets';

const EVERY_MS = 2_000;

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
  /** The order moved on: it is paid, it ended, or it is being checked. */ onChange: (o: OrderView) => void;
}) {
  const [order, setOrder] = useState(first);
  const [failed, setFailed] = useState('');
  const [stopping, setStopping] = useState(false);
  const [tries, setTries] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const checkout = order.checkout;
  const secret = checkout?.state === 'open' ? checkout.clientSecret : null;
  const provider = secret ? checkout!.provider : null;

  useEffect(() => {
    const id = setInterval(async () => {
      const r = await ticketApi<{ order: OrderView }>('order-state', { token });
      if (!r.ok) return;
      setOrder(r.order);
      if (r.order.status !== 'pending_payment' || (r.order.checkout && r.order.checkout.state !== 'opening' && r.order.checkout.state !== 'open')) onChange(r.order);
    }, EVERY_MS);
    return () => clearInterval(id);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- one timer per order
  }, [token]);

  useEffect(() => {
    if (!secret || !provider || !box.current) return;
    if (checkout?.returnReference) rememberOrder(checkout.returnReference, token);
    let takeDown: (() => void) | undefined;
    let gone = false;
    setFailed('');
    mountCheckout(box.current, provider, secret).then(
      (off) => (gone ? off() : (takeDown = off)),
      () => !gone && setFailed('The payment form did not load. Check your connection, and that nothing blocks js.stripe.com.'),
    );
    return () => {
      gone = true;
      takeDown?.();
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- the form follows the secret, and "Try again"
  }, [secret, tries]);

  const stop = async () => {
    setStopping(true);
    const r = await ticketApi('order-end', { token });
    setStopping(false);
    if (!r.ok) return setFailed(r.error);
    onChange({ ...order, status: 'expired', checkout: null });
  };

  return (
    <div class="flex flex-col gap-5">
      <p class="m-0 text-body text-ink-2 text-pretty">
        Your seats are held{checkout?.expiresAt ? ` until ${time(checkout.expiresAt)}` : ''}. The total is {price(order.total.amountMinor, order.total.currency)}.
        {order.vatLine && ` ${order.vatLine}`}
      </p>
      {!provider && !failed && <Loading>Opening the payment form…</Loading>}
      {failed && (
        <Notice tone="danger" live title={failed}>
          <Button variant="secondary" class="self-start" onClick={() => setTries((n) => n + 1)}>
            Try again
          </Button>
        </Notice>
      )}
      <div ref={box} data-checkout />
      <Button variant="secondary" class="self-start" disabled={stopping} onClick={() => void stop()}>
        {stopping ? 'One moment…' : 'Stop and give the seats back'}
      </Button>
    </div>
  );
}
