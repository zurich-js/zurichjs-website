/** An order on /orders/<token>: finish paying while its seats are held, then its tickets. */
import { price } from '@zurichjs/events';
import { useEffect, useState } from 'preact/hooks';
import { Button } from '@zurichjs/design/islands/Button';
import { Heading } from '@zurichjs/design/islands/Heading';
import { StatusBanner } from '@zurichjs/design/islands/StatusBanner';
import { statusButton, type StatusTone } from '@zurichjs/design/recipes';
import { CHECKING, orderEnd, orderStanding } from '~/lib/order-standing';
import { poll } from '~/lib/poll';
import { ticketApi, type OrderView } from '~/lib/tickets';
import { useFocusWhen } from '../forms/shared.tsx';
import { Seller } from './Buy.tsx';
import Pay from './Pay.tsx';

function said(o: OrderView): { tone: StatusTone; title: string; text?: string } {
  const back = `${price(o.refundedMinor, o.total.currency)} went back to you.`;
  const stands = orderStanding(o);
  switch (stands) {
    case 'payable':
      return { tone: 'action', title: 'Pay to get your tickets', text: 'Did you just pay? Don’t pay again: this page changes by itself once the payment is confirmed.' };
    case 'confirming':
      return { tone: 'waiting', title: 'We are confirming your payment', text: `Please don’t pay again. We email your tickets to ${o.buyerEmail} as soon as it is confirmed.` };
    case 'checking':
      return { tone: 'waiting', title: 'We are checking your payment', text: CHECKING };
    case 'paid':
      return { tone: 'good', title: 'Paid. Your tickets are ready.', text: `We also emailed them to ${o.buyerEmail}.` };
    case 'partly-refunded':
      return { tone: 'good', title: 'Paid, and refunded in part', text: back };
    case 'refunded':
      return { tone: 'neutral', title: 'This order was refunded', text: back };
    case 'ended':
      return { tone: 'neutral', ...orderEnd(o) };
    default:
      return stands satisfies never;
  }
}

export default function Order({ token, first }: { token: string; first: OrderView }) {
  const [order, setOrder] = useState(first);
  const stands = orderStanding(order);
  const wait = stands === 'confirming' || stands === 'checking';
  /** Where the focus goes when the payment form is gone. */
  const bannerRef = useFocusWhen<HTMLDivElement>(stands !== 'payable' && orderStanding(first) === 'payable');

  useEffect(() => {
    if (!wait) return;
    return poll(async (wanted) => {
      const r = await ticketApi<{ order: OrderView }>('order-state', { token });
      if (r.ok && wanted()) setOrder(r.order);
      return true;
    });
  }, [wait, token]);

  const s = said(order);
  /** Several of the same ticket need a number, or their links read the same. */
  const ticketName = (type: string, i: number) => (order.tickets.length > 1 ? `Ticket ${i + 1}: ${type}` : type);
  const paid = stands === 'paid' || stands === 'partly-refunded';
  return (
    <div class="flex max-w-wide flex-col gap-section">
      <div ref={bannerRef} tabIndex={-1} class="outline-hidden">
        <StatusBanner tone={s.tone} title={s.title} text={s.text} live>
          {stands === 'ended' && (
            <Button {...statusButton(s.tone)} href={`/events/${order.eventSlug}`}>
              Back to the event
            </Button>
          )}
        </StatusBanner>
      </div>
      {stands === 'payable' && <Pay token={token} first={order} onChange={setOrder} />}
      {order.tickets.length > 0 && (
        <section class="flex flex-col gap-4">
          <Heading size="subsection">Tickets</Heading>
          <ul class="m-0 flex list-none flex-col gap-2 p-0">
            {order.tickets.map((t, i) => (
              <li key={t.id} class="text-body">
                {t.token ? (
                  <a href={`/tickets/${encodeURIComponent(t.token)}`} class="font-bold text-black underline">
                    {ticketName(t.type, i)}
                  </a>
                ) : (
                  <b>{ticketName(t.type, i)}</b>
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
