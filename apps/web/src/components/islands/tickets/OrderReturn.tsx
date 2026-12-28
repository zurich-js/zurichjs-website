/**
 * Back from Stripe. Its webhook reaches Sane seconds later, so until then the order still reads as open: that is
 * a payment being confirmed, never one that is missing. When this tab knows the order (Pay), the page leads on to it
 * as soon as something is decided.
 */
import { useEffect, useState } from 'preact/hooks';
import { Button } from '@zurichjs/design/islands/Button';
import { Loading } from '@zurichjs/design/islands/Loading';
import { StatusBanner } from '@zurichjs/design/islands/StatusBanner';
import { statusButton } from '@zurichjs/design/recipes';
import { CHECKING, orderStanding, standing, type CheckoutState, type OrderStatus, type Standing } from '~/lib/order-standing';
import { poll } from '~/lib/poll';
import { ticketApi, type OrderView } from '~/lib/tickets';
import { recallOrder } from './Pay.tsx';

/** Questions after which this takes longer than usual (about 30 seconds), and after which the page stops asking (about 10 minutes). */
const SLOW_AFTER = 8;
const STOP_AFTER = 46;

type Stands = Exclude<Standing, 'payable'> | 'unknown';

interface Read {
  stands: Stands;
  /** The way back to the payment form, for someone who came back without paying (TWINT). */
  form?: string;
}

/** Straight after paying, `payable` only means that Stripe's word has not arrived yet. */
const back = (s: Standing): Stands => (s === 'payable' ? 'confirming' : s);

/** What Sane says now. Undefined when it could not be asked. */
async function read(reference: string, token: string | null): Promise<Read | undefined> {
  if (token) {
    const r = await ticketApi<{ order: OrderView }>('order-state', { token });
    if (r.ok) return { stands: back(orderStanding(r.order)), form: r.order.checkout.canReturnUnpaid ? orderPath(token) : undefined };
    if (r.status !== 404) return undefined;
  }
  const r = await ticketApi<{ checkout: { status: OrderStatus; state: CheckoutState } }>('checkout', { reference });
  if (r.ok) return { stands: back(standing(r.checkout.status, r.checkout.state)) };
  return r.status === 404 ? { stands: 'unknown' } : undefined;
}

const orderPath = (token: string) => `/orders/${encodeURIComponent(token)}`;

export default function OrderReturn({ reference, contactEmail }: { reference: string; contactEmail: string }) {
  const [now, setNow] = useState<Read>();
  const [asked, setAsked] = useState(0);

  useEffect(() => {
    const token = recallOrder(reference);
    return poll(
      async (wanted, n) => {
        const r = await read(reference, token);
        if (!wanted()) return false;
        setAsked(n + 1);
        setNow((last) => r ?? last ?? { stands: 'confirming' });
        if (r) {
          if (token && r.stands !== 'confirming' && r.stands !== 'unknown') {
            location.replace(orderPath(token));
            return false;
          }
          if (r.stands !== 'confirming') return false;
        }
        return n + 1 < STOP_AFTER;
      },
      { now: true },
    );
  }, [reference]);

  const contact = (
    <a href={`mailto:${contactEmail}`} class="font-bold underline">
      {contactEmail}
    </a>
  );
  if (!now) return <Loading>Confirming your payment…</Loading>;
  switch (now.stands) {
    case 'confirming': {
      const slow = asked >= SLOW_AFTER;
      const stopped = asked >= STOP_AFTER;
      return (
        <div class="flex flex-col gap-5">
          <StatusBanner
            tone="waiting"
            live
            title={slow ? 'This is taking longer than usual' : 'We are confirming your payment'}
            text={
              slow ? (
                <>
                  Your payment is not confirmed yet. Please don’t pay again. We email your tickets as soon as it is
                  {stopped ? ', so you can close this page. Reload it to look again.' : '.'} Questions? Write to {contact}.
                </>
              ) : (
                'Please don’t pay again. This page updates by itself, and we email your tickets as soon as the payment is confirmed.'
              )
            }
          />
          {now.form && (
            <p class="m-0 text-body text-ink-2">
              Didn’t finish paying in TWINT?{' '}
              <a href={now.form} class="font-bold text-black underline">
                Back to the payment form
              </a>
            </p>
          )}
        </div>
      );
    }
    case 'checking':
      return <StatusBanner tone="waiting" live title="We are checking your payment" text={CHECKING} />;
    case 'paid':
    case 'partly-refunded':
      return <StatusBanner tone="good" live title="Paid, thank you" text="Your tickets and the receipt are on their way by email." />;
    case 'refunded':
      return <StatusBanner tone="neutral" live title="This order was refunded" text="The money goes back to the way you paid." />;
    case 'ended':
      return (
        <StatusBanner tone="neutral" live title="This order has ended" text={<>There is nothing left to pay. If money left your account, write to {contact}.</>}>
          <Button {...statusButton('neutral')} href="/events">
            See the events
          </Button>
        </StatusBanner>
      );
    case 'unknown':
      return <StatusBanner tone="neutral" live title="We couldn’t find that payment" text={<>If you paid, your tickets come by email. Nothing there? Write to {contact}.</>} />;
  }
}
