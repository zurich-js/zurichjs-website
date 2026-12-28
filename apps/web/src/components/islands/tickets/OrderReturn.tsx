/** Back from Stripe: waits for the payment to be confirmed, then leads on to the order when this tab knows it. */
import { useEffect, useState } from 'preact/hooks';
import { Button } from '@zurichjs/design/islands/Button';
import { Loading } from '@zurichjs/design/islands/Loading';
import { StatusBanner } from '@zurichjs/design/islands/StatusBanner';
import { statusButton } from '@zurichjs/design/recipes';
import { ticketApi } from '~/lib/tickets';
import { recallOrder } from './Pay.tsx';

const EVERY_MS = 2_000;
/** After this long the page stops asking: the email comes either way. */
const GIVE_UP_AFTER = 30;

type Stands = 'asking' | 'paid' | 'unfinished' | 'ended' | 'later' | 'unknown';

export default function OrderReturn({ reference, contactEmail }: { reference: string; contactEmail: string }) {
  const [stands, setStands] = useState<Stands>('asking');
  const [token, setToken] = useState<string | null>(null);

  useEffect(() => {
    const known = recallOrder(reference);
    setToken(known);
    let on = true;
    let timer: number | undefined;
    const ask = async (n: number) => {
      const r = await ticketApi<{ checkout: { status: string; state: string } }>('checkout', { reference });
      if (!on) return;
      if (r.ok) {
        const { status, state } = r.checkout;
        if (status === 'paid') {
          setStands('paid');
          if (known) location.replace(`/orders/${encodeURIComponent(known)}`);
          return;
        }
        if (state === 'open') return setStands('unfinished');
        if (status !== 'pending_payment' && status !== 'draft') return setStands('ended');
      } else if (r.status === 404) return setStands('unknown');
      if (n >= GIVE_UP_AFTER) return setStands('later');
      timer = window.setTimeout(() => void ask(n + 1), EVERY_MS);
    };
    void ask(1);
    return () => {
      on = false;
      window.clearTimeout(timer);
    };
  }, [reference]);

  const order = token && `/orders/${encodeURIComponent(token)}`;
  if (stands === 'asking') return <Loading>Confirming your payment…</Loading>;
  if (stands === 'paid')
    return (
      <StatusBanner tone="good" live title="Paid, thank you" text="Your tickets and the receipt are on their way by email.">
        {order && (
          <Button {...statusButton('good')} href={order}>
            See your order
          </Button>
        )}
      </StatusBanner>
    );
  if (stands === 'unfinished')
    return (
      <StatusBanner
        tone="action"
        live
        title="The payment is not finished"
        text={order ? 'Your seats are still held.' : 'Nothing was charged. Open the link in your email to finish paying, or start again from the event page.'}
      >
        <Button {...statusButton('action')} href={order ?? '/events'}>
          {order ? 'Finish paying' : 'See the events'}
        </Button>
      </StatusBanner>
    );
  if (stands === 'ended')
    return (
      <StatusBanner tone="neutral" live title="This order ended without a payment" text="Nothing was charged, and the seats are free again.">
        <Button {...statusButton('neutral')} href="/events">
          See the events
        </Button>
      </StatusBanner>
    );
  if (stands === 'later')
    return <StatusBanner tone="waiting" live title="Your payment is still being checked" text="You do not need to pay again. We email you as soon as it is done." />;
  return <StatusBanner tone="neutral" live title="We couldn’t find that payment" text={`If you paid, your tickets come by email. Nothing there? Write to ${contactEmail}.`} />;
}
