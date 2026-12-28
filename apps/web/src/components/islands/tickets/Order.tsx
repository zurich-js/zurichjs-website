/** An order on /orders/<token>: finish paying while its seats are held, then its tickets. */
import { price } from '@zurichjs/events';
import { useEffect, useState } from 'preact/hooks';
import { Button } from '@zurichjs/design/islands/Button';
import { Heading } from '@zurichjs/design/islands/Heading';
import { StatusBanner } from '@zurichjs/design/islands/StatusBanner';
import { statusButton, type StatusTone } from '@zurichjs/design/recipes';
import { ticketApi, type OrderView } from '~/lib/tickets';
import { Seller } from './Buy.tsx';
import Pay from './Pay.tsx';

const CHECK_MS = 3_000;

/** Paid at Stripe, but not confirmed by Sane yet. */
const settling = (o: OrderView) => o.status === 'pending_payment' && (o.checkout?.state === 'completed' || o.checkout?.state === 'in_review');

function said(o: OrderView): { tone: StatusTone; title: string; text?: string } {
  if (o.checkout?.state === 'in_review' && o.status === 'pending_payment')
    return { tone: 'waiting', title: 'Your payment is being checked', text: `This can take a while. We email ${o.buyerEmail} when it is done.` };
  if (settling(o)) return { tone: 'waiting', title: 'We are confirming your payment', text: 'This takes a few seconds.' };
  if (o.status === 'pending_payment' || o.status === 'draft') return { tone: 'action', title: 'Pay to get your tickets' };
  if (o.status === 'paid') return { tone: 'good', title: 'Paid. Your tickets are ready.', text: `We also emailed them to ${o.buyerEmail}.` };
  if (o.status === 'partially_refunded') return { tone: 'good', title: 'Paid, and refunded in part', text: `${price(o.refundedMinor, o.total.currency)} went back to you.` };
  if (o.status === 'refunded') return { tone: 'neutral', title: 'This order was refunded', text: `${price(o.refundedMinor, o.total.currency)} went back to you.` };
  return { tone: 'neutral', title: 'This order ended without a payment', text: 'Nothing was charged, and the seats are free again.' };
}

export default function Order({ token, first }: { token: string; first: OrderView }) {
  const [order, setOrder] = useState(first);
  const wait = settling(order);

  useEffect(() => {
    if (!wait) return;
    const id = setInterval(async () => {
      const r = await ticketApi<{ order: OrderView }>('order-state', { token });
      if (r.ok) setOrder(r.order);
    }, CHECK_MS);
    return () => clearInterval(id);
  }, [wait, token]);

  const s = said(order);
  const paying = order.status === 'pending_payment' && !wait && (order.checkout?.state === 'opening' || order.checkout?.state === 'open');
  const paid = order.status === 'paid' || order.status === 'partially_refunded';
  const ended = order.status === 'expired' || order.status === 'failed';
  return (
    <div class="flex max-w-wide flex-col gap-section">
      <StatusBanner tone={s.tone} title={s.title} text={s.text} live>
        {ended && (
          <Button {...statusButton(s.tone)} href={`/events/${order.eventSlug}`}>
            Back to the event
          </Button>
        )}
      </StatusBanner>
      {paying && <Pay token={token} first={order} onChange={setOrder} />}
      {order.tickets.length > 0 && (
        <section class="flex flex-col gap-4">
          <Heading size="subsection">Tickets</Heading>
          <ul class="m-0 flex list-none flex-col gap-2 p-0">
            {order.tickets.map((t) => (
              <li key={t.id} class="text-body">
                {t.token ? (
                  <a href={`/tickets/${encodeURIComponent(t.token)}`} class="font-bold text-black underline">
                    {t.type}
                  </a>
                ) : (
                  <b>{t.type}</b>
                )}
                <span class="text-ink-2">{t.cancelled ? ' (cancelled)' : `, for ${t.name}`}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section class="flex flex-col gap-4">
        <Heading size="subsection">Order</Heading>
        <ul class="m-0 flex list-none flex-col gap-2 p-0">
          {order.lines.map((l) => (
            <li key={l.name} class="text-body">
              {l.quantity} × {l.name}, {price(l.unitPriceMinor, l.currency)} each
            </li>
          ))}
          <li class="text-body font-bold">Total {price(order.total.amountMinor, order.total.currency)}</li>
        </ul>
        <Seller seller={order.seller} agencyNotice={order.agencyNotice} vatLine={order.vatLine} refundWords={order.refundWords} />
        {paid && (
          <p class="m-0 text-body text-ink-2">
            To put a friend’s name on a ticket, get the receipt again or ask for a refund, open{' '}
            <a href={order.saneUrl} class="font-bold text-black underline" target="_blank" rel="noopener noreferrer">
              this order on Sane (opens in a new tab)
            </a>
            .
          </p>
        )}
      </section>
    </div>
  );
}
