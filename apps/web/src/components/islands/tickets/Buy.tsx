/** Buying a ticket: how many, a discount code, who sells it and on what terms; then the payment (Pay). */
import { price } from '@zurichjs/events';
import { useRef, useState } from 'preact/hooks';
import { track } from '@zurichjs/design/analytics';
import { Button } from '@zurichjs/design/islands/Button';
import { SelectField, TextField, isEmail } from '@zurichjs/design/islands/Field';
import { Notice } from '@zurichjs/design/islands/Notice';
import { cardClass } from '@zurichjs/design/recipes';
import { ticketApi, type DiscountCheck, type OrderLine, type OrderView } from '~/lib/tickets';
import { Appear, Honeypot, honeypotValue, optional, SubmitButton, TextButton, useFocusFirstError, useSubmitOnce } from '../forms/shared.tsx';
import { useAttemptKey } from './attempt.ts';
import Pay from './Pay.tsx';
import { Questions, toAnswers, unanswered, type Draft } from './questions.tsx';
import { Who, type TicketFormProps } from './Register.tsx';

/** Who sells, on what terms: shown before anyone pays, in the seller's and Sane's own words. */
export function Seller({ seller, agencyNotice, vatLine, refundWords }: Pick<OrderView, 'seller' | 'agencyNotice' | 'vatLine' | 'refundWords'>) {
  return (
    <div class="flex flex-col gap-1 text-compact text-ink-2">
      <p class="m-0">
        Sold by {[seller.name, seller.address, seller.country].filter(Boolean).join(', ')}
        {seller.vatId && `, ${seller.vatId}`}.
        {seller.email && (
          <>
            {' '}
            Questions:{' '}
            <a href={`mailto:${seller.email}`} class="font-bold underline">
              {seller.email}
            </a>
            .
          </>
        )}
      </p>
      {agencyNotice && <p class="m-0">{agencyNotice}</p>}
      {vatLine && <p class="m-0">{vatLine}</p>}
      {refundWords && <p class="m-0">{refundWords}</p>}
    </div>
  );
}

export default function Buy({ event, type, session, onSoldOut }: TicketFormProps & { onSoldOut: () => void }) {
  const paid = event.paid!;
  const unit = type.price!;
  const locked = event.needsAccount && !!session.email;
  const [name, setName] = useState('');
  const [email, setEmail] = useState(session.email ?? '');
  const [quantity, setQuantity] = useState(1);
  const [draft, setDraft] = useState<Draft>({});
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState('');
  const [discount, setDiscount] = useState<DiscountCheck | null>(null);
  const [tried, setTried] = useState(false);
  const [error, setError] = useState('');
  const [placed, setPlaced] = useState<{ token: string; order: OrderView } | null>(null);
  const [ended, setEnded] = useState(false);
  const { busy, run } = useSubmitOnce();
  const checking = useSubmitOnce();
  const keyFor = useAttemptKey();
  const formRef = useRef<HTMLFormElement>(null);
  const focusError = useFocusFirstError(formRef);
  const valid = !!name.trim() && isEmail(email) && !unanswered(event.questions, draft).length;

  const lines = (n = quantity): OrderLine[] => [{ ticketTypeId: type.id, quantity: n, unitPriceMinor: unit.amountMinor, currency: unit.currency }];
  const applied = discount?.code ?? (type.offer ? paid.promotionCode : null);
  const total = discount?.totalMinor ?? String(BigInt((type.offer ?? unit).amountMinor) * BigInt(quantity));

  const check = (typed: string, n = quantity) =>
    checking.run(async () => {
      setCodeError('');
      const r = await ticketApi<{ discount: DiscountCheck }>('discount', { event: event.slug, code: typed, lines: lines(n) });
      if (r.ok) return setDiscount(r.discount);
      setDiscount(null);
      setCodeError(r.error);
    });
  const pick = (n: number) => {
    setQuantity(n);
    // What a code takes off depends on how many there are.
    if (discount) void check(discount.code, n);
  };

  const submit = (e: Event) => {
    e.preventDefault();
    setError('');
    if (!valid) {
      setTried(true);
      return focusError();
    }
    void run(async () => {
      const request = {
        event: event.slug,
        name: name.trim(),
        email: email.trim(),
        lines: lines(),
        ...(applied ? { code: applied } : {}),
        terms: { buyerTerms: paid.terms.buyerTerms, privacyNotice: paid.terms.privacyNotice },
        answers: toAnswers(event.questions, draft),
      };
      const r = await ticketApi<{ token: string; order: OrderView }>(
        'order',
        { ...request, website_url: honeypotValue(formRef.current) },
        { headers: { 'idempotency-key': keyFor(request) } },
      );
      if (r.ok && r.token) {
        track('form_submit', { form: 'ticket-order' });
        setEnded(false);
        return setPlaced({ token: r.token, order: r.order });
      }
      if (!r.ok && r.code === 'sold_out') return onSoldOut();
      setError(r.ok ? 'That did not work. Try again in a moment.' : r.error);
    });
  };

  if (placed)
    return (
      <Pay
        token={placed.token}
        first={placed.order}
        onChange={(o) => {
          if (o.status === 'expired' || o.status === 'failed') {
            setPlaced(null);
            return setEnded(true);
          }
          location.assign(`/orders/${encodeURIComponent(placed.token)}`);
        }}
      />
    );

  return (
    <form ref={formRef} onSubmit={submit} noValidate class="relative flex flex-col gap-4">
      <Honeypot />
      {ended && <Notice live title="The order ended. Nothing was charged, and the seats are free again." />}
      <Who name={name} email={email} locked={locked} tried={tried} onName={setName} onEmail={setEmail} />
      <SelectField label="How many tickets" name="quantity" value={String(quantity)} onChange={(e) => pick(Number(e.currentTarget.value))}>
        {Array.from({ length: Math.max(1, Math.min(10, type.max)) }, (_, i) => (
          <option key={i} value={i + 1}>
            {i + 1}
          </option>
        ))}
      </SelectField>
      <Questions questions={event.questions} draft={draft} onChange={setDraft} tried={tried} prefix="buyer" />
      {paid.takesDiscountCodes &&
        (discount ? (
          <p role="status" class="m-0 text-body">
            Code {discount.code} takes {price(discount.discountMinor, discount.currency)} off. <TextButton onClick={() => setDiscount(null)}>Take it out</TextButton>
          </p>
        ) : (
          <div class="flex flex-wrap items-end gap-3">
            <TextField
              label={optional('Discount code')}
              name="code"
              autoComplete="off"
              maxLength={64}
              value={code}
              onInput={(e) => {
                setCode(e.currentTarget.value);
                setCodeError('');
              }}
              invalid={!!codeError}
            />
            <Button variant="secondary" disabled={!code.trim() || checking.busy} onClick={() => void check(code.trim())}>
              {checking.busy ? 'Checking…' : 'Use this code'}
            </Button>
            <span role="alert" class="basis-full text-meta text-danger empty:hidden">
              <Appear text={codeError} />
            </span>
          </div>
        ))}
      <div class={cardClass('filled', 'md')}>
        <p class="m-0 flex justify-between gap-4 text-body font-bold">
          <span>Total</span>
          <span aria-live="polite">{price(total, unit.currency)}</span>
        </p>
        <Seller seller={paid.seller} agencyNotice={paid.agencyNotice} vatLine={paid.vatLine} refundWords={paid.refundWords} />
      </div>
      <p class="m-0 text-compact text-ink-2 text-pretty">
        By reserving you agree to Sane’s{' '}
        <a href={paid.terms.termsUrl} class="font-bold text-black underline" target="_blank" rel="noopener">
          terms for buyers
        </a>{' '}
        and{' '}
        <a href={event.privacyUrl} class="font-bold text-black underline" target="_blank" rel="noopener">
          privacy notice
        </a>{' '}
        (both open in a new tab). Your seats are then held for {paid.checkoutMinutes} minutes while you pay.
      </p>
      <div class="flex flex-wrap items-center gap-3">
        <SubmitButton variant="cta" grow busy={busy || checking.busy}>
          {busy ? 'Reserving…' : 'Reserve and pay'}
        </SubmitButton>
        <span role="alert" class="text-meta text-danger">
          <Appear text={tried && !valid ? 'Fix the highlighted fields.' : error} />
        </span>
      </div>
    </form>
  );
}
