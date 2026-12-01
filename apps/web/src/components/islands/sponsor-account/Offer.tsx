/**
 * The offer the board sent, on /partners/account while the sponsorship waits for payment: what it
 * pays for, the amount, the processing fee when the sponsor covers it, and the total. The button to
 * pay through its link is in the status at the top of the page. The amounts come frozen from the server (fees.ts); nothing is computed here.
 */
import { Heading } from '@zurichjs/design/islands/Heading';
import { cardClass } from '@zurichjs/design/recipes';
import { FEE_COVERED, chfMinor, type PriceSplit } from '@zurichjs/sponsorship';
import type { QuoteView } from '../../../server/sponsor-fees.ts';

export interface OfferView {
  quote: QuoteView;
  payUrl: string | null;
  /** Its payment link is not published yet. */
  preparing: boolean;
}

export function Offer({ offer, split, contactEmail }: { offer: OfferView; /** The price covers the fee. */ split: PriceSplit | null; contactEmail: string }) {
  const q = offer.quote;
  // The offer is frozen and the price is not: a split of another total is never shown.
  const fits = split && chfMinor(split.total * 100) === q.total ? split : null;
  const per = (v: string) => (q.per ? `${v} ${q.per}` : v);
  const rows: [string, string][] = [
    ['For', q.purpose],
    [q.surcharge ? 'Amount' : 'Total', per(q.surcharge ? q.base : q.total)],
  ];
  if (fits) rows.splice(1, 1, ['Price', chfMinor(fits.net * 100)], ['Payment processing fee', chfMinor(fits.fee * 100)], ['Total', q.total]);
  if (q.surcharge) rows.push(['Payment processing fee', per(q.surcharge)], ['Total', per(q.total)]);
  return (
    <section aria-labelledby="h-offer" class={cardClass('outline', 'lg')}>
      <Heading as="h3" id="h-offer" size="card">
        Your offer
      </Heading>
      <dl class="m-0 grid grid-cols-1 gap-x-6 gap-y-4 md:grid-cols-2">
        {rows.map(([k, v]) => (
          <div key={k} class="flex min-w-0 flex-col gap-0.5">
            <dt class="text-meta text-grey-text">{k}</dt>
            <dd class="m-0 text-lead font-bold break-words">{v}</dd>
          </div>
        ))}
      </dl>
      <p class="m-0 text-compact text-ink-2 text-pretty">
        {q.surcharge
          ? 'You cover the card processing fee: it is a separate line on the payment page and your receipt. The fee is our estimate; what the card company charges can differ slightly.'
          : fits
            ? FEE_COVERED
            : 'ZurichJS covers the card processing fees.'}
      </p>
      {q.interval && q.surcharge ? (
        <p class="m-0 text-compact text-ink-2 text-pretty">The fee is charged with every renewal. To start, agree to it under Pay below, then continue to the card page.</p>
      ) : q.interval ? null : offer.payUrl ? (
        <p class="m-0 text-compact text-ink-2">Pay with the button at the top of this page.</p>
      ) : (
        <p class="m-0 text-compact text-ink-2">The button to pay shows at the top of this page once the payment link is ready. Questions: {contactEmail}.</p>
      )}
    </section>
  );
}
