/** Buying a ticket: how many, a discount code, who sells it and on what terms; then the payment (Pay). */
import { price } from '@zurichjs/events';
import { useRef, useState } from 'preact/hooks';
import { track } from '@zurichjs/design/analytics';
import { Button } from '@zurichjs/design/islands/Button';
import { SelectField, TextField, isEmail } from '@zurichjs/design/islands/Field';
import { Heading } from '@zurichjs/design/islands/Heading';
import { Notice } from '@zurichjs/design/islands/Notice';
import { cardClass } from '@zurichjs/design/recipes';
import { orderEnd, orderStanding } from '~/lib/order-standing';
import { ticketApi, type DiscountCheck, type OrderLine, type OrderView, type Reply } from '~/lib/tickets';
import { Appear, Honeypot, honeypotValue, optional, SubmitButton, TextButton, useFocusFirstError, useFocusNext, useFocusWhen, useSubmitOnce } from '../forms/shared.tsx';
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

interface BuyProps extends TicketFormProps {
  onSoldOut: () => void;
  /** So many seats fewer are left. Negative when an order gives its seats back. */
  onTaken: (seats: number) => void;
}

export default function Buy({ event, type, session, who, onWho, onSoldOut, onTaken }: BuyProps) {
  const paid = event.paid!;
  const unit = type.price!;
  const locked = event.needsAccount && !!session.email;
  const { name, email } = who;
  const [quantity, setQuantity] = useState(1);
  const [draft, setDraft] = useState<Draft>({});
  const [tried, setTried] = useState(false);
  const [error, setError] = useState('');
  const [placed, setPlaced] = useState<{ token: string; order: OrderView } | null>(null);
  const [ended, setEnded] = useState<ReturnType<typeof orderEnd> | null>(null);
  const { busy, run } = useSubmitOnce();
  const { keyFor, forget } = useAttemptKey();
  const formRef = useRef<HTMLFormElement>(null);
  const focusError = useFocusFirstError(formRef);
  const focusNext = useFocusNext(formRef);
  const payRef = useFocusWhen<HTMLHeadingElement>(!!placed);
  const endedRef = useFocusWhen<HTMLDivElement>(!!ended);
  const valid = !!name.trim() && isEmail(email) && !unanswered(event.questions, draft).length;

  const lines = (n = quantity): OrderLine[] => [{ ticketTypeId: type.id, quantity: n, unitPriceMinor: unit.amountMinor, currency: unit.currency }];
  const { code, discount, codeError, checking, typeCode, check, takeOut } = useDiscount((typed, n) =>
    ticketApi<{ discount: DiscountCheck }>('discount', { event: event.slug, code: typed, lines: lines(n) }),
  );
  const applied = discount?.code ?? (type.offer ? paid.promotionCode : null);
  /** Undefined while the price for this many is still asked for: another number's total is never shown. */
  const total = discount ? (discount.quantity === quantity ? discount.totalMinor : undefined) : String(BigInt((type.offer ?? unit).amountMinor) * BigInt(quantity));

  const pick = (n: number) => {
    setQuantity(n);
    // What a code takes off depends on how many there are.
    if (discount) void check(discount.code, n);
    else if (checking) void check(code, n);
  };
  const applyCode = async () => {
    setError('');
    const works = await check(code, quantity);
    if (works !== undefined) focusNext(works ? '[data-discount]' : '[name="code"]');
    return works;
  };

  const place = () => {
    const request = {
      event: event.slug,
      name: name.trim(),
      email: email.trim(),
      lines: lines(),
      ...(applied ? { code: applied } : {}),
      terms: { buyerTerms: paid.terms.buyerTerms, privacyNotice: paid.terms.privacyNotice },
      answers: toAnswers(event.questions, draft),
    };
    return ticketApi<{ token: string; order: OrderView }>(
      'order',
      { ...request, website_url: honeypotValue(formRef.current) },
      { headers: { 'idempotency-key': keyFor(request) } },
    );
  };
  const end = (order: OrderView) => {
    forget();
    setPlaced(null);
    setEnded(orderEnd(order));
  };

  const submit = (e: Event) => {
    e.preventDefault();
    setError('');
    if (!valid) {
      setTried(true);
      return focusError();
    }
    if (total === undefined) return;
    void run(async () => {
      // A code that is typed and not in yet changes the price: show it, and reserve on the next press.
      if (paid.takesDiscountCodes && !discount && code.trim()) {
        if (await applyCode()) {
          setError('Your code is in, so the total changed. Press “Reserve and pay” again to go on.');
          focusNext('[type="submit"]');
        }
        return;
      }
      setEnded(null);
      let r = await place();
      // The answer to an attempt whose order has ended since then: this is a new attempt.
      if (r.ok && r.token && orderStanding(r.order) === 'ended') {
        forget();
        r = await place();
      }
      if (r.ok && r.token) {
        track('form_submit', { form: 'ticket-order' });
        const stands = orderStanding(r.order);
        if (stands === 'ended') return end(r.order);
        // An answer that was lost, to an order that is paid by now.
        if (stands !== 'payable') return location.assign(`/orders/${encodeURIComponent(r.token)}`);
        onTaken(quantity);
        return setPlaced({ token: r.token, order: r.order });
      }
      if (!r.ok && (r.code === 'sold_out' || r.code === 'ticket_type_sold_out') && quantity === 1) return onSoldOut();
      const short = !r.ok && r.code === 'ticket_type_sold_out';
      setError(r.ok ? 'That did not work. Try again in a moment.' : short ? 'There are not that many tickets left. Nothing was charged. Take fewer and try again.' : r.error);
      focusNext('[type="submit"]');
    });
  };

  if (placed)
    return (
      <div class="flex flex-col gap-5">
        <Heading as="h3" size="card" focus={payRef}>
          Pay for your tickets
        </Heading>
        <Pay
          token={placed.token}
          first={placed.order}
          onChange={(o) => {
            if (orderStanding(o) !== 'ended') return location.assign(`/orders/${encodeURIComponent(placed.token)}`);
            onTaken(-quantity);
            end(o);
          }}
        />
      </div>
    );

  return (
    <form ref={formRef} onSubmit={submit} noValidate class="relative flex flex-col gap-4">
      <Honeypot />
      {ended && (
        <Notice live focusRef={endedRef} title={ended.title}>
          <p class="m-0">{ended.text}</p>
        </Notice>
      )}
      <Who who={who} onWho={onWho} locked={locked} tried={tried} />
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
          <p role="status" tabIndex={-1} data-discount class="m-0 text-body outline-hidden">
            {total === undefined ? `Checking code ${discount.code} again…` : `Code ${discount.code} takes ${price(discount.discountMinor, discount.currency)} off.`}{' '}
            <TextButton
              onClick={() => {
                takeOut();
                focusNext('[name="code"]');
              }}
            >
              Take it out
            </TextButton>
          </p>
        ) : (
          <div class="flex flex-wrap items-end gap-3">
            <TextField
              label={optional('Discount code')}
              name="code"
              autoComplete="off"
              maxLength={64}
              value={code}
              onInput={(e) => typeCode(e.currentTarget.value)}
              onKeyDown={(e) => {
                // Enter here uses the code. It must not order at the price without it.
                if (e.key !== 'Enter' || !code.trim()) return;
                e.preventDefault();
                void applyCode();
              }}
              invalid={!!codeError}
            />
            <Button variant="secondary" disabled={!code.trim() || checking} onClick={() => void applyCode()}>
              {checking ? 'Checking…' : 'Use this code'}
            </Button>
            <span role="alert" class="basis-full text-meta text-danger empty:hidden">
              <Appear text={codeError} />
            </span>
          </div>
        ))}
      <div class={cardClass('filled', 'md')}>
        <p class="m-0 flex justify-between gap-4 text-body font-bold">
          <span>Total</span>
          <span aria-live="polite">{total === undefined ? 'Working out the total…' : price(total, unit.currency)}</span>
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
        <SubmitButton variant="cta" grow busy={busy || checking}>
          {busy ? 'Reserving…' : 'Reserve and pay'}
        </SubmitButton>
        <span role="alert" class="text-meta text-danger">
          <Appear text={tried && !valid ? 'Fix the highlighted fields.' : error} />
        </span>
      </div>
    </form>
  );
}

/**
 * A discount code and what it takes off. Every change asks again, and only the answer to the last question counts, so
 * a slow answer never sets the price of another selection. `check` answers whether the code works, or undefined when a
 * later question has replaced this one.
 */
function useDiscount(ask: (code: string, quantity: number) => Promise<Reply<{ discount: DiscountCheck }>>) {
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState('');
  const [discount, setDiscount] = useState<(DiscountCheck & { quantity: number }) | null>(null);
  const [checking, setChecking] = useState(false);
  const latest = useRef(0);
  const drop = () => {
    latest.current++;
    setChecking(false);
    setCodeError('');
  };
  return {
    code,
    codeError,
    discount,
    checking,
    typeCode(typed: string) {
      drop();
      setCode(typed);
    },
    takeOut() {
      drop();
      setDiscount(null);
      setCode('');
    },
    async check(typed: string, quantity: number): Promise<boolean | undefined> {
      const mine = ++latest.current;
      setChecking(true);
      setCodeError('');
      const r = await ask(typed.trim(), quantity);
      if (mine !== latest.current) return undefined;
      setChecking(false);
      setDiscount(r.ok ? { ...r.discount, quantity } : null);
      setCodeError(r.ok ? '' : r.error);
      return r.ok;
    },
  };
}
