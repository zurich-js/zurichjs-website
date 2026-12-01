/**
 * The board adds a raffle for a sponsor: the meetup, the prize, who gets it, the amount and who pays
 * Stripe's fee. Save it as a draft the sponsor does not see, or add and offer it at once. The server
 * works out every amount and checks every rule (POST /api/membership/admin/raffles).
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { Button } from '@zurichjs/design/islands/Button';
import { ChipGroup, SelectField, TextField } from '@zurichjs/design/islands/Field';
import type { FeeChoice } from '@zurichjs/sponsorship';
import { longDate } from '../../../server/dates.ts';
import type { PaymentLinkPreview } from '../../../pages/api/membership/admin/sponsors/[id]/payment-link.ts';
import type { AdminRaffleView } from '../../../server/raffle.ts';
import type { OfferEmail, addBlocks } from '../../../server/raffle-offer.ts';
import type { gateView } from '../../../server/sponsor-fees.ts';
import { api, isUnknown, post } from '../admin-api.ts';
import { FeeChoiceField, OfferPreview } from './fees.tsx';
import { Notice, inputValue, useMeetups, type FieldError } from './shared.tsx';

type Gate = ReturnType<typeof gateView>;
export type AddBlocks = ReturnType<typeof addBlocks>;
export const RAFFLES = '/api/membership/admin/raffles';

/** The server's figures for an offer, once the amount is one it accepts; asked for when typing pauses. */
export function useRafflePreview(amountChf: string, feeChoice: FeeChoice, onSignedOut: () => void) {
  const [answer, setAnswer] = useState<{ key: string; preview: PaymentLinkPreview | null; error: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const signedOut = useRef(onSignedOut);
  signedOut.current = onSignedOut;
  const amount = amountChf.trim();
  const key = `amountChf=${encodeURIComponent(amount)}&feeChoice=${feeChoice}`;
  useEffect(() => {
    if (!amount) return;
    let current = true;
    const timer = setTimeout(async () => {
      const { status, body } = await api<{ preview: PaymentLinkPreview }>(`${RAFFLES}/preview?${key}`);
      if (!current) return;
      if (status === 401) return signedOut.current();
      setAnswer({ key, preview: status === 200 ? body.preview : null, error: status === 200 ? '' : (body.error ?? 'Could not work out the amounts. Try again.') });
    }, 300);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [amount, key, attempt]);
  /** Asks again, after the server said the amounts changed. */
  const refresh = () => {
    setAnswer(null);
    setAttempt((n) => n + 1);
  };
  return { ...(amount && answer?.key === key ? answer : { preview: null, error: '' }), refresh };
}

/** Who was emailed about an offer, after it was made. */
export const emailedLabel = (email: OfferEmail | null | undefined) =>
  !email
    ? 'The sponsor sees it on their sponsorship page.'
    : email.contacts === 0
      ? 'Nobody was emailed, because no contact has accepted an invitation yet.'
      : email.sent
        ? `Emailed to ${email.contacts} ${email.contacts === 1 ? 'contact' : 'contacts'}.`
        : 'The email was not sent yet. The site tries again every day.';

export const OfferEmailNote = () => (
  <p class="m-0 text-compact text-ink-2">The sponsor’s contacts get an email when you offer it. A colleague who has not accepted an invitation gets none.</p>
);

type Preview = ReturnType<typeof useRafflePreview>;

/** The amount of a prize ZurichJS buys, who pays Stripe's fee, and what the sponsor would pay. */
export function RaffleAmount({
  gate,
  amountChf,
  onAmount,
  feeChoice,
  onFeeChoice,
  preview,
  hint,
  error,
}: {
  gate: Gate;
  amountChf: string;
  onAmount: (v: string) => void;
  feeChoice: FeeChoice;
  onFeeChoice: (v: FeeChoice) => void;
  preview: Preview;
  hint?: string;
  error?: string;
}) {
  return (
    <>
      <TextField label="Amount (CHF)" inputMode="decimal" hint={hint} value={amountChf} error={error} invalid={!!error} onInput={(e) => onAmount(inputValue(e))} />
      <FeeChoiceField gate={gate} value={feeChoice} onChange={onFeeChoice} />
      <div aria-live="polite">{amountChf.trim() !== '' && <OfferPreview preview={preview.preview} error={preview.error} />}</div>
    </>
  );
}

export function AddRaffle({
  sponsorId,
  enabled,
  gate,
  blocks,
  onAdded,
  onUnsure,
  onCancel,
  onSignedOut,
}: {
  sponsorId: string;
  /** The raffle switch is on already. */
  enabled: boolean;
  gate: Gate;
  blocks: AddBlocks;
  onAdded: (r: AdminRaffleView, email: OfferEmail | null) => void;
  /** The site did not confirm the save, or the form was used before: the list may have changed. */
  onUnsure: () => void;
  onCancel: () => void;
  onSignedOut: () => void;
}) {
  const [f, setF] = useState({ eventId: '', prize: '', quantity: '1', amountChf: '' });
  const [fulfilment, setFulfilment] = useState<'zurichjs' | 'in_kind'>('zurichjs');
  const [feeChoice, setFeeChoice] = useState<FeeChoice>('absorb');
  /** One use of the form: sent again, it adds nothing twice. */
  const [requestId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState<'draft' | 'offer' | null>(null);
  const [error, setError] = useState<FieldError>(null);
  const { meetups, error: meetupsError } = useMeetups(true, onSignedOut);
  const bought = fulfilment === 'zurichjs';
  const preview = useRafflePreview(bought ? f.amountChf : '', feeChoice, onSignedOut);
  const err = (field: string) => (error?.field === field ? error.message : undefined);
  const set = (key: keyof typeof f) => (e: Event) => setF({ ...f, [key]: inputValue(e) });
  const offerBlock = blocks.offer ?? (bought && !preview.preview ? 'Enter the amount and check the total first.' : null);

  const check = (): FieldError => {
    if (!f.eventId) return { field: 'eventId', message: 'Choose an upcoming meetup.' };
    if (f.prize.trim().length < 2) return { field: 'prize', message: 'Say what the prize is.' };
    if (!/^\d+$/.test(f.quantity.trim()) || Number(f.quantity) < 1 || Number(f.quantity) > 50) return { field: 'quantity', message: 'Choose how many prizes, from 1 to 50.' };
    if (bought && !f.amountChf.trim()) return { field: 'amountChf', message: 'Enter the amount in francs, from 1 to 10’000.' };
    return null;
  };
  const save = async (action: 'draft' | 'offer') => {
    if (busy || (action === 'offer' ? offerBlock : blocks.draft)) return;
    const wrong = check();
    setError(wrong);
    if (wrong) return;
    setBusy(action);
    const { status, body } = await post<{ raffle: AdminRaffleView; email: OfferEmail | null; outcome?: string }>(RAFFLES, {
      requestId,
      sponsorId,
      action,
      eventId: f.eventId,
      prize: f.prize,
      quantity: Number(f.quantity),
      fulfilment,
      ...(bought ? { amountChf: f.amountChf, feeChoice, expectTotalMinor: preview.preview?.totalMinor } : {}),
    });
    setBusy(null);
    if (status === 401) return onSignedOut();
    if (status === 200) return onAdded(body.raffle, body.email);
    const unsure = isUnknown(status, body);
    setError({ field: body.field, message: unsure ? 'We don’t know if this was saved. Try again: the raffle is added once.' : (body.error ?? 'Could not add the raffle.') });
    if (status === 409) preview.refresh();
    if (unsure || status === 409) onUnsure();
  };

  return (
    <form
      aria-label="Add a raffle"
      class="flex flex-col gap-5"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void save('offer');
      }}
    >
      <SelectField label="Meetup" value={f.eventId} error={err('eventId')} invalid={!!err('eventId')} onChange={set('eventId')} disabled={!meetups}>
        <option value="">{meetups ? 'Choose a meetup' : 'Loading the meetups…'}</option>
        {meetups?.map((m) => (
          <option key={m.id} value={m.id}>
            {m.title}, {longDate(m.date)}
          </option>
        ))}
      </SelectField>
      {meetups?.length === 0 && <p class="m-0 text-compact text-ink-2">{meetupsError || 'No upcoming meetup is published yet.'}</p>}
      <TextField label="Prize" value={f.prize} error={err('prize')} invalid={!!err('prize')} maxLength={200} onInput={set('prize')} />
      <TextField label="How many" inputMode="numeric" value={f.quantity} error={err('quantity')} invalid={!!err('quantity')} onInput={set('quantity')} />
      <ChipGroup
        label="Who gets the prize"
        value={fulfilment}
        onChange={setFulfilment}
        options={[
          { value: 'zurichjs', label: 'ZurichJS buys it' },
          { value: 'in_kind', label: 'The sponsor sends it' },
        ]}
      />
      {bought ? (
        <RaffleAmount
          gate={gate}
          amountChf={f.amountChf}
          onAmount={(amountChf) => setF({ ...f, amountChf })}
          feeChoice={feeChoice}
          onFeeChoice={setFeeChoice}
          preview={preview}
          hint="What the prize and its delivery cost."
          error={err('amountChf')}
        />
      ) : (
        <p class="m-0 text-compact text-ink-2">The sponsor sends the prize, so the offer has no payment.</p>
      )}
      {!enabled && <p class="m-0 text-compact text-ink-2">Saving or offering turns on “Offer raffles to this sponsor”. A draft stays hidden from them.</p>}
      <OfferEmailNote />
      {error && !['eventId', 'prize', 'quantity', 'amountChf'].includes(error.field ?? '') && <Notice kind="error">{error.message}</Notice>}
      <div class="flex flex-col gap-2">
        <div class="flex flex-wrap gap-3">
          <Button type="submit" variant="primary" disabled={!!busy || !!offerBlock} aria-describedby={offerBlock ? 'raffle-offer-block' : undefined}>
            {busy === 'offer' ? 'Offering…' : 'Add and offer'}
          </Button>
          <Button variant="secondary" disabled={!!busy || !!blocks.draft} onClick={() => void save('draft')}>
            {busy === 'draft' ? 'Saving…' : 'Save as draft'}
          </Button>
          <Button variant="secondary" disabled={!!busy} onClick={onCancel}>
            Cancel
          </Button>
        </div>
        {offerBlock && (
          <p id="raffle-offer-block" class="m-0 text-compact text-ink-2">
            {offerBlock}
          </p>
        )}
      </div>
    </form>
  );
}
