/** How it is paid (the card, read from Stripe when shown) and every invoice, on our own page. */
import { useEffect, useRef, useState } from 'preact/hooks';
import { Button } from '@zurichjs/design/islands/Button';
import { Heading } from '@zurichjs/design/islands/Heading';
import { Loading } from '@zurichjs/design/islands/Loading';
import { Notice } from '@zurichjs/design/islands/Notice';
import { NO_VAT } from '../../../lib/vat.ts';
import type { CardView } from '../../../server/sponsor-invoices.ts';
import type { SponsorView } from '../../../server/sponsor.ts';
import { InvoiceList } from '../InvoiceList.tsx';
import { api } from '../admin-api.ts';
import { TextButton } from '../forms/shared.tsx';
import { Actions, body, hint, usePortal } from './shared.tsx';
import type { AccountStatus } from './status.ts';
import type { Ctx } from './types.ts';

const INVOICES = '/api/sponsorship/invoices';

const cardText = (c: CardView) => {
  switch (c.kind) {
    case 'renewal':
      return `${c.brand} ending in ${c.last4}, expires ${c.expires}`;
    case 'paid':
      return `Paid with ${c.brand} ending in ${c.last4} on ${c.on}`;
    case 'transfer':
      return 'Paid by bank transfer';
    case 'unknown':
      return 'We can’t show the card here.';
    case 'none':
      return '';
  }
};

type Load = { kind: 'loading' | 'hidden' } | { kind: 'error'; message: string } | { kind: 'ready'; card: CardView };

function Card({ ctx, s, status }: { ctx: Ctx; s: SponsorView; status: AccountStatus }) {
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const portal = usePortal(ctx, true);
  const signedOut = useRef(ctx.onSignedOut);
  signedOut.current = ctx.onSignedOut;

  useEffect(() => {
    let current = true;
    setLoad({ kind: 'loading' });
    void api<{ card: CardView }>('/api/sponsorship/card').then(({ status: code, body: answer }) => {
      if (!current) return;
      if (code === 401) return signedOut.current();
      // The invoices say why.
      if (code === 403 || code === 404) return setLoad({ kind: 'hidden' });
      if (code !== 200 || !answer.card) return setLoad({ kind: 'error', message: answer.error ?? 'We couldn’t load your card details right now.' });
      setLoad({ kind: 'ready', card: answer.card });
    });
    return () => {
      current = false;
    };
  }, [attempt]);

  const changeable = s.cycle !== 'once' && s.hasSubscription && s.hasStripeCustomer && s.status !== 'ended';
  return (
    <div class="flex flex-col gap-4">
      {load.kind === 'loading' && <Loading size="compact">Loading your card details…</Loading>}
      {load.kind === 'ready' && load.card.kind !== 'none' && <p class={body}>{cardText(load.card)}</p>}
      {load.kind === 'error' && (
        <p role="status" class={hint}>
          {load.message} <TextButton onClick={() => setAttempt((n) => n + 1)}>Load the card again</TextButton>
        </p>
      )}
      {changeable &&
        (status.action?.kind === 'portal' ? (
          <p class={hint}>To change your card, use the button at the top of this page.</p>
        ) : (
          <Actions>
            <Button variant="secondary" disabled={portal.busy} onClick={() => void portal.open()}>
              {portal.busy ? 'Opening Stripe…' : 'Change your card'}
            </Button>
          </Actions>
        ))}
      {portal.error && <Notice tone="danger" live title={portal.error} />}
    </div>
  );
}

export function CardAndInvoices({ ctx, s, status }: { ctx: Ctx; s: SponsorView; status: AccountStatus }) {
  return (
    <section aria-labelledby="h-card-invoices" class="flex flex-col gap-6">
      <Heading as="h3" size="card" id="h-card-invoices" focus class="scroll-mt-header">
        Your card details and invoices
      </Heading>
      <Card ctx={ctx} s={s} status={status} />
      <InvoiceList
        url={INVOICES}
        onSignedOut={ctx.onSignedOut}
        heading={
          <Heading as="h4" size="card">
            Invoices
          </Heading>
        }
      />
      <p class={hint}>{NO_VAT}</p>
    </section>
  );
}

/** Waiting for payment: the invoices of an earlier sponsorship, when there are any. */
export const EarlierInvoices = ({ ctx }: { ctx: Ctx }) => (
  <InvoiceList
    quiet
    url={INVOICES}
    onSignedOut={ctx.onSignedOut}
    heading={
      <Heading size="subsection" id="h-earlier-invoices">
        Invoices
      </Heading>
    }
  />
);
