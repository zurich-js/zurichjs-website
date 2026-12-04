/**
 * Raffle add-ons in the board's view of a sponsor: adding one, the sponsor's proposal, the offer (amount and who covers
 * fees, under the approved raffle terms), gift accounting, readiness, the entry form (RaffleQuestions.tsx), holds, cancellations and
 * refunds, and the flags that need a decision. Every amount comes from the server. The rules are in
 * /api/membership/admin/raffles/[id].
 */
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { Loading, LoadFailed } from '@zurichjs/design/islands/Loading';
import { Button } from '@zurichjs/design/islands/Button';
import { Checkbox, ChipGroup, TextField } from '@zurichjs/design/islands/Field';
import { Tag } from '@zurichjs/design/islands/Tag';
import { cardClass } from '@zurichjs/design/recipes';
import { FEE_CHOICE_LABEL, type FeeChoice } from '@zurichjs/sponsorship';
import { longDate, shortDateTime } from '../../../server/dates.ts';
import type { AdminRaffleView } from '../../../server/raffle.ts';
import type { OfferEmail } from '../../../server/raffle-offer.ts';
import type { AdminSponsorView } from '../../../server/sponsor.ts';
import type { gateView } from '../../../server/sponsor-fees.ts';
import { api, post } from '../admin-api.ts';
import { AddRaffle, OfferEmailNote, RAFFLES, RaffleAmount, emailedLabel, useRafflePreview, type AddBlocks } from './RaffleForm.tsx';
import { RaffleQuestions } from './RaffleQuestions.tsx';
import { RaffleSharing } from './RaffleSharing.tsx';
import { BASE, Block, CopyLink, Notice, inputChecked, inputValue } from './shared.tsx';

type Gate = ReturnType<typeof gateView>;
type Terms = { open: true; version: string } | { open: false; reason: string };

const FLAG_LABEL: Record<string, string> = {
  late_payment: 'Paid after the sponsorship stopped being eligible',
  amount_mismatch: 'Payment differs from the offer',
  meetup_changed: 'Host meetup changed',
  refund_review: 'Money in: decide on a refund',
};
const SETTLEMENT: Record<AdminRaffleView['settlement']['state'], (s: AdminRaffleView['settlement']) => string> = {
  in_kind: () => 'Prize sent by the sponsor; no money involved.',
  nothing_yet: () => 'No money in or out yet.',
  not_spent: (s) => `Received ${s.receivedLabel}; nothing spent yet.`,
  underspend: (s) => `Spent ${s.spentLabel}, ${s.differenceLabel} under the amount. The board decides what happens with it.`,
  overspend: (s) => `Spent ${s.spentLabel}, ${s.differenceLabel} over the amount. The board decides who covers it.`,
  balanced: (s) => `Spent ${s.spentLabel}, as offered.`,
};

interface Data {
  raffles: AdminRaffleView[];
  terms: Terms;
  rules: Terms;
  fees: Gate;
  add: AddBlocks;
}

type Form = 'offer' | 'discard' | 'decline' | 'ledger' | 'in_kind' | 'hold' | 'cancel' | 'refunded' | 'open' | 'draw' | 'redraw' | 'fulfil';

/**
 * Whether this sponsor is offered raffles (owner, 30th November 2026), saved at once. The sponsor is
 * loaded again after every answer, so one that was lost shows what was saved.
 */
function OfferSwitch({ id, enabled, onSignedOut, onChanged }: RafflesProps) {
  const [on, setOn] = useState(enabled);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => setOn(enabled), [enabled]);
  const save = async (next: boolean) => {
    setOn(next);
    setBusy(true);
    setError('');
    const { status, body } = await post<{ sponsor: AdminSponsorView }>(`${BASE}/${encodeURIComponent(id)}`, { rafflesEnabled: next });
    setBusy(false);
    if (status === 401) return onSignedOut();
    if (status !== 200) {
      setOn(enabled);
      setError(body.error ?? 'Could not save.');
    }
    onChanged();
  };
  return (
    <div class="flex flex-col gap-2">
      <Checkbox
        role="switch"
        label="Offer raffles to this sponsor"
        checked={on}
        aria-checked={on}
        aria-busy={busy}
        onChange={(e) => (busy ? (e.currentTarget.checked = on) : void save(inputChecked(e)))}
      />
      <p class="m-0 text-compact text-ink-2">While this is on, they see raffle add-ons on their page and can propose one; a raffle they already have goes on either way.</p>
      {error && <Notice kind="error">{error}</Notice>}
    </div>
  );
}

interface RafflesProps {
  id: string;
  enabled: boolean;
  onSignedOut: () => void;
  /** Reload the sponsor. */
  onChanged: () => void;
}

export function Raffles({ id, enabled, onSignedOut, onChanged }: RafflesProps) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const [done, setDone] = useState('');
  const result = useRef<HTMLDivElement>(null);
  const signedOut = useRef(onSignedOut);
  signedOut.current = onSignedOut;
  const revision = useRef({ value: 0 });
  const load = useCallback(async () => {
    const at = ++revision.current.value;
    setError('');
    const { status, body } = await api<Data>(`${RAFFLES}?sponsorId=${encodeURIComponent(id)}`);
    if (at !== revision.current.value) return;
    if (status === 401) return signedOut.current();
    if (status !== 200) return setError(body.error ?? 'Could not load the raffles.');
    setData(body);
  }, [id]);
  useEffect(() => {
    const request = revision.current;
    void load();
    return () => {
      request.value++;
    };
  }, [load]);
  useEffect(() => {
    if (done) result.current?.focus();
  }, [done]);
  const reload = () => {
    void load();
    onChanged();
  };

  return (
    <Block
      id="h-raffles"
      title="Raffle add-ons"
      intro="Paid apart from the sponsorship. ZurichJS runs the raffle. Entrant names and emails show here only where the board needs them (the winner, a release), never in Slack."
    >
      <OfferSwitch id={id} enabled={enabled} onSignedOut={onSignedOut} onChanged={onChanged} />
      {!data && !error && <Loading size="compact">Loading the raffles…</Loading>}
      {error && <LoadFailed title={error} onRetry={() => void load()} />}
      {data && !data.terms.open && <p class="m-0 text-compact text-ink-2">{data.terms.reason}</p>}
      {done && (
        <Notice kind="done" focusRef={result}>
          {done}
        </Notice>
      )}
      {data && data.raffles.length === 0 && !adding && <p class="m-0 text-compact text-ink-2">No raffle yet.</p>}
      {data?.raffles.map((r) => (
        <RaffleCard key={r.id} r={r} terms={data.terms} rules={data.rules} fees={data.fees} blocks={data.add} onSignedOut={onSignedOut} onChanged={load} />
      ))}
      {data && (
        <div class="flex flex-col gap-2">
          <div>
            <Button
              variant="secondary"
              aria-expanded={adding}
              disabled={!!data.add.draft}
              aria-describedby={data.add.draft ? 'raffle-add-block' : undefined}
              onClick={() => {
                setDone('');
                setAdding(!adding);
              }}
            >
              Add a raffle
            </Button>
          </div>
          {data.add.draft && (
            <p id="raffle-add-block" class="m-0 text-compact text-ink-2">
              {data.add.draft}
            </p>
          )}
        </div>
      )}
      {data && adding && (
        <AddRaffle
          sponsorId={id}
          enabled={enabled}
          gate={data.fees}
          blocks={data.add}
          onAdded={(r, email) => {
            setAdding(false);
            setDone(r.stage === 'draft' ? 'Draft saved. Only the board sees it.' : `Raffle added and offered. ${emailedLabel(email)}`);
            reload();
          }}
          onUnsure={reload}
          onCancel={() => setAdding(false)}
          onSignedOut={onSignedOut}
        />
      )}
    </Block>
  );
}

function RaffleCard({
  r,
  terms,
  rules,
  fees,
  blocks,
  onSignedOut,
  onChanged,
}: {
  r: AdminRaffleView;
  terms: Terms;
  rules: Terms;
  fees: Gate;
  blocks: AddBlocks;
  onSignedOut: () => void;
  onChanged: () => Promise<void>;
}) {
  const [form, setForm] = useState<Form | null>(null);
  const [f, setF] = useState<Record<string, string>>({});
  const [feeChoice, setFeeChoice] = useState<FeeChoice>('absorb');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');

  const preview = useRafflePreview(form === 'offer' && r.fulfilment === 'zurichjs' ? (f.amountChf ?? '') : '', feeChoice, onSignedOut);
  const unchecked = form === 'offer' && r.fulfilment === 'zurichjs' && !preview.preview;

  const act = async (action: string, extra: object, message: string | ((email: OfferEmail | null | undefined) => string)) => {
    setBusy(true);
    setError('');
    setDone('');
    const { status, body } = await post<{ raffle: AdminRaffleView; email?: OfferEmail | null }>(`${RAFFLES}/${encodeURIComponent(r.id)}`, { action, ...extra });
    setBusy(false);
    if (status === 401) return onSignedOut();
    if (status !== 200) {
      if (status === 409) preview.refresh();
      return setError(body.error ?? 'That did not work.');
    }
    setForm(null);
    setF({});
    setDone(typeof message === 'string' ? message : message(body.email));
    await onChanged();
  };
  const field = (key: string, label: string, hint?: string) => (
    <TextField key={key} label={label} hint={hint} value={f[key] ?? ''} onInput={(e) => setF({ ...f, [key]: inputValue(e) })} />
  );
  const open = (which: Form) => {
    setDone('');
    setError('');
    setF(which === 'offer' && s === 'draft' && r.added ? { amountChf: r.added.amountChf } : {});
    setFeeChoice((which === 'offer' && s === 'draft' && r.added?.feeChoice) || 'absorb');
    setForm(form === which ? null : which);
  };
  const s = r.stage;
  /** Never offered: no money, entries or sharing to show. */
  const unoffered = s === 'draft' || s === 'discarded';
  const money = r.funding === 'paid' || r.funding === 'refund_pending';
  const actions: [Form | 'ready' | 'refund' | 'resume' | 'close', string][] = [];
  if (s === 'ready' && rules.open) actions.push(['open', 'Open entries']);
  if (s === 'open') actions.push(['close', 'Close entries']);
  if (s === 'closed') actions.push(['draw', 'Draw the winner']);
  if (s === 'drawn' && r.claimDecision === 'expired') actions.push(['redraw', 'Draw again']);
  if (s === 'drawn' && r.claimDecision === 'claimed') actions.push(['fulfil', 'Prize delivered']);
  if ((s === 'proposed' || (s === 'on_hold' && r.funding === 'unpaid')) && terms.open) actions.push(['offer', s === 'on_hold' ? 'Send a new offer' : 'Make an offer']);
  if (s === 'draft') actions.push(['offer', 'Offer to the sponsor'], ['discard', 'Discard draft']);
  if (s === 'proposed') actions.push(['decline', 'Decline']);
  if (r.fulfilment === 'in_kind' && r.funding === 'unpaid' && s === 'offered') actions.push(['in_kind', 'Prize arrived']);
  if (r.fulfilment === 'zurichjs' && money) actions.push(['ledger', 'Record a cost (optional)']);
  // Shown only once it can work: paid (or the prize arrived), the offer's terms accepted, no open review.
  if (s === 'offered' && (r.funding === 'paid' || r.funding === 'in_kind') && r.accepted && !r.flags.length) actions.push(['ready', 'Mark ready']);
  if (s === 'on_hold') actions.push(['resume', 'Go ahead']);
  if (['offered', 'ready', 'open', 'closed', 'drawn'].includes(s)) actions.push(['hold', 'Put on hold']);
  if (['proposed', 'offered', 'ready', 'on_hold'].includes(s)) actions.push(['cancel', 'Cancel raffle']);
  if (r.funding === 'paid' && r.flags.includes('refund_review')) actions.push(['refund', 'Decide: refund']);
  if (r.funding === 'refund_pending') actions.push(['refunded', 'Record the refund']);

  return (
    <article aria-label={`${r.prize}, ${r.eventTitle}`} class={cardClass('outline', 'md')}>
      <div class="flex flex-col gap-2 md:flex-row md:items-start md:justify-between md:gap-4">
        <div class="flex min-w-0 flex-col">
          <span class="text-body font-bold break-words">
            {r.quantity > 1 ? `${r.quantity} × ` : ''}
            {r.prize}
          </span>
          <span class="text-compact text-ink-2">
            {r.eventTitle}, {r.eventDateLabel}. {r.fulfilment === 'in_kind' ? 'Sponsor sends the prize.' : `${r.added ? 'Amount' : 'Budget'} ${r.budget}.`}
          </span>
        </div>
        <div class="flex flex-wrap gap-2">
          <Tag tone="black">{r.stageLabel.split(',')[0]}</Tag>
          <Tag>{r.fundingLabel}</Tag>
        </div>
      </div>
      {r.flags.length > 0 && (
        <ul class="m-0 flex list-none flex-col gap-2 p-0">
          {r.flags.map((flag) => (
            <li key={flag} class="flex flex-wrap items-center gap-3 text-compact">
              <Tag tone="black">{FLAG_LABEL[flag] ?? flag}</Tag>
              <Button variant="plain" disabled={busy} onClick={() => void act('clear_flag', { flag }, 'Flag cleared.')}>
                Clear
              </Button>
            </li>
          ))}
        </ul>
      )}
      {r.quote && (
        <p class="m-0 text-compact">
          Offer: {r.quote.surcharge ? `${r.quote.base} plus a processing fee of ${r.quote.surcharge}, ${r.quote.total}` : r.quote.total} ({r.quote.feeChoiceLabel}). Terms{' '}
          {r.termsVersion}, {r.accepted ? 'accepted' : 'not accepted yet'}.
        </p>
      )}
      {!r.quote && r.termsVersion && (
        <p class="m-0 text-compact">
          Terms {r.termsVersion}, {r.accepted ? 'accepted' : 'not accepted yet'}.
        </p>
      )}
      {s === 'draft' && <p class="m-0 text-compact">Only the board sees this draft.{r.added?.feeChoice ? ` ${FEE_CHOICE_LABEL[r.added.feeChoice]}.` : ''}</p>}
      {s === 'draft' && blocks.offer && (
        <p id={`raffle-block-${r.id}`} class="m-0 text-compact text-ink-2">
          {blocks.offer}
        </p>
      )}
      {!unoffered && <p class="m-0 text-compact text-ink-2">{SETTLEMENT[r.settlement.state](r.settlement)}</p>}
      {r.payments?.map((p) => (
        <p key={p.session}>
          {p.session}. {p.review ?? 'Payment matched.'} {p.fee ? `Stripe fee ${p.fee}. Net ${p.net}.` : 'Stripe fee pending.'}
        </p>
      ))}
      {r.payments?.some((p) => !p.fee) && (
        <Button variant="secondary" disabled={!!busy} onClick={() => void act('reconcile', {}, 'Checked actual fees.')}>
          Check actual fees
        </Button>
      )}
      {r.ledger.length > 0 && (
        <ul class="m-0 flex list-none flex-col gap-1 p-0 text-compact text-ink-2">
          {r.ledger.map((e) => (
            <li key={e.id}>
              {longDate(e.at.slice(0, 10))}: {e.note}, {e.amount}
              {e.reference ? ` (${e.reference})` : ''}
            </li>
          ))}
        </ul>
      )}
      {s === 'drawn' && !r.claimDecision && (
        <div class="flex flex-wrap gap-3">
          <Button variant="secondary" disabled={busy} onClick={() => void act('claim', { seq: r.draws.at(-1)?.seq }, 'Claim recorded.')}>
            Record winner claim
          </Button>
          <Button variant="secondary" disabled={busy} onClick={() => void act('expire', { seq: r.draws.at(-1)?.seq }, 'Claim expiry recorded.')}>
            Record expiry under the published rules
          </Button>
        </div>
      )}
      {s === 'offered' && !actions.some(([key]) => key === 'ready') && (
        <p class="m-0 text-compact text-ink-2">
          {r.funding !== 'paid' && r.funding !== 'in_kind'
            ? r.fulfilment === 'in_kind'
              ? 'Ready once the sponsor accepts and the prize arrives.'
              : 'Ready once the sponsor accepts and pays.'
            : !r.accepted
              ? 'Ready once the sponsor accepts the raffle terms of this offer.'
              : 'Ready once the review flags above are cleared.'}
        </p>
      )}
      {s === 'ready' && !rules.open && <p class="m-0 text-compact text-ink-2">{rules.reason}</p>}
      {!unoffered && r.rulesVersion && r.entries !== null && (
        <p class="m-0 text-compact">
          {r.entries} {r.entries === 1 ? 'entry' : 'entries'}, {r.verifiedEntries} with a confirmed email.{r.closesAt ? ` Entries close ${shortDateTime(r.closesAt)}.` : ''} Rules{' '}
          {r.rulesVersion}.
        </p>
      )}
      {r.entryUrl && s === 'open' && <CopyLink label="Entry page" url={r.entryUrl} />}
      {!['discarded', 'declined'].includes(s) && <RaffleQuestions r={r} onSignedOut={onSignedOut} onChanged={onChanged} />}
      {r.draws.length > 0 && (
        <ol class="m-0 flex flex-col gap-1 pl-5 text-compact">
          {r.draws.map((d) => (
            <li key={d.seq}>
              {d.seq === 1 ? 'Drawn' : `Drawn again (${d.reason})`} {shortDateTime(d.at)} from {d.eligibleCount} entries: code {d.claimCode}, {d.name}, {d.email}. Entries
              fingerprint {d.entriesHash.slice(0, 12)}.
            </li>
          ))}
        </ol>
      )}
      {r.reason && <p class="m-0 text-compact text-ink-2">Note to the sponsor: {r.reason}</p>}
      {actions.length > 0 && (
        <div class="flex flex-wrap gap-3">
          {actions.map(([key, label]) =>
            key === 'ready' ? (
              <Button key={key} variant="secondary" disabled={busy} onClick={() => void act('ready', {}, 'Marked ready.')}>
                {label}
              </Button>
            ) : key === 'refund' ? (
              <Button
                key={key}
                variant="secondary"
                disabled={busy}
                onClick={() => void act('refund', { decision: 'refund' }, 'Refund decided. Make it in Stripe, then record it.')}
              >
                {label}
              </Button>
            ) : key === 'close' ? (
              <Button key={key} variant="secondary" disabled={busy} onClick={() => void act('close', {}, 'Entries closed.')}>
                {label}
              </Button>
            ) : key === 'resume' ? (
              <Button key={key} variant="secondary" disabled={busy} onClick={() => void act('resume', {}, 'It goes ahead.')}>
                {label}
              </Button>
            ) : (
              <Button
                key={key}
                variant={form === key ? 'primary' : key === 'cancel' || key === 'decline' || key === 'discard' ? 'plain' : 'secondary'}
                aria-expanded={form === key}
                disabled={busy || (key === 'offer' && s === 'draft' && !!blocks.offer)}
                aria-describedby={key === 'offer' && s === 'draft' && blocks.offer ? `raffle-block-${r.id}` : undefined}
                onClick={() => open(key)}
              >
                {label}
              </Button>
            ),
          )}
        </div>
      )}
      {form && (
        <form
          class="flex flex-col gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (busy || unchecked) return;
            if (form === 'discard') void act('discard', {}, 'Draft discarded.');
            if (form === 'offer')
              void act('offer', { amountChf: f.amountChf, feeChoice, expectTotalMinor: preview.preview?.totalMinor }, (email) => `Raffle offered. ${emailedLabel(email)}`);
            if (form === 'decline') void act('decline', { reason: f.reason }, 'Declined.');
            if (form === 'in_kind') void act('in_kind', { note: f.note, reference: f.reference }, 'Recorded: the prize arrived.');
            if (form === 'ledger') void act('ledger', { kind: f.kind ?? 'prize_purchase', amountChf: f.amountChf, note: f.note, reference: f.reference }, 'Cost recorded.');
            if (form === 'hold') void act('hold', { reason: f.reason, meetupChanged: f.meetupChanged === 'yes' }, 'On hold.');
            if (form === 'cancel') void act('cancel', { reason: f.reason }, 'Cancelled.');
            if (form === 'refunded') void act('refunded', { amountChf: f.amountChf, reference: f.reference }, 'Refund recorded.');
            if (form === 'open')
              void act(
                'open',
                {
                  closesAt: f.closesAt ? new Date(f.closesAt).toISOString() : '',
                  ...(f.sharePurpose || f.privacyUrl ? { sharing: { purpose: f.sharePurpose ?? '', privacyUrl: f.privacyUrl ?? '' } } : {}),
                },
                'Entries are open. Share the entry page.',
              );
            if (form === 'draw') void act('draw', {}, 'Drawn. The entry page shows the winning claim code.');
            if (form === 'redraw') void act('redraw', { afterSeq: r.draws.at(-1)?.seq, reason: f.reason }, 'Drawn again. The new winner’s notification is queued.');
            if (form === 'fulfil') void act('fulfil', { seq: r.draws.at(-1)?.seq, note: f.note }, 'Recorded as delivered.');
          }}
        >
          {form === 'offer' &&
            (r.fulfilment === 'in_kind' ? (
              <p class="m-0 text-compact">The sponsor sends the prize: the offer has no payment. It is made under raffle terms {terms.open ? terms.version : ''}.</p>
            ) : (
              <RaffleAmount
                gate={fees}
                amountChf={f.amountChf ?? ''}
                onAmount={(amountChf) => setF({ ...f, amountChf })}
                feeChoice={feeChoice}
                onFeeChoice={setFeeChoice}
                preview={preview}
                hint={r.added ? undefined : `They proposed ${r.budget}.`}
              />
            ))}
          {form === 'offer' && <OfferEmailNote />}
          {form === 'discard' && <p class="m-0 text-compact">The sponsor never sees this draft. It stays in this list as discarded.</p>}
          {(form === 'decline' || form === 'hold' || form === 'cancel') && field('reason', 'Reason', 'The sponsor sees it.')}
          {form === 'hold' && (
            <ChipGroup
              label="Why"
              value={f.meetupChanged ?? 'no'}
              onChange={(v) => setF({ ...f, meetupChanged: v })}
              options={[
                { value: 'no', label: 'Something else' },
                { value: 'yes', label: 'The host meetup changed' },
              ]}
            />
          )}
          {form === 'in_kind' && (
            <>
              {field('note', 'What arrived')}
              {field('reference', 'Delivery note (optional)')}
            </>
          )}
          {form === 'ledger' && (
            <>
              <ChipGroup
                label="Cost"
                value={(f.kind as 'prize_purchase' | 'delivery') ?? 'prize_purchase'}
                onChange={(v) => setF({ ...f, kind: v })}
                options={[
                  { value: 'prize_purchase', label: 'Prize' },
                  { value: 'delivery', label: 'Delivery' },
                ]}
              />
              {field('amountChf', 'Amount (CHF)')}
              {field('note', 'What it was')}
              {field('reference', 'Receipt number (optional)')}
            </>
          )}
          {form === 'open' && (
            <>
              <TextField
                label="Entries close"
                type="datetime-local"
                value={f.closesAt ?? ''}
                hint={`Zurich time, by the end of ${r.eventDateLabel}.`}
                onInput={(e) => setF({ ...f, closesAt: inputValue(e) })}
              />
              {r.sharing?.gateOpen ? (
                <>
                  {field(
                    'sharePurpose',
                    'Sharing with the sponsor: purpose (optional)',
                    'Entrants read it in the box: “… have my name and email to …”. Leave empty for no sharing.',
                  )}
                  {field('privacyUrl', 'The sponsor’s privacy notice (https)')}
                </>
              ) : (
                <p class="m-0 text-compact text-ink-2">{r.sharing?.reason ?? 'Sharing with the sponsor is off.'}</p>
              )}
              <p class="m-0 text-compact text-ink-2">
                Opening freezes the prize, the meetup, the closing time, the entrant rules {rules.open ? rules.version : ''} and any sharing.
              </p>
            </>
          )}
          {form === 'draw' && (
            <p class="m-0 text-compact">
              One winner, chosen at random from all {r.entries ?? 0} entries, recorded with a fingerprint of the entries. It happens once: drawing again needs a reason.
            </p>
          )}
          {form === 'redraw' && field('reason', 'Why draw again', 'As the published rules allow, for example no reply in time.')}
          {form === 'fulfil' && field('note', 'How the prize reached the winner')}
          {form === 'refunded' && (
            <>
              {field('amountChf', 'Refunded (CHF)')}
              {field('reference', 'Stripe refund id or bank reference')}
            </>
          )}
          <div class="flex flex-wrap gap-3">
            <Button type="submit" variant="primary" disabled={busy || unchecked}>
              {busy
                ? 'Saving…'
                : form === 'draw'
                  ? 'Draw now'
                  : form === 'offer'
                    ? 'Send offer'
                    : form === 'cancel'
                      ? 'Confirm cancellation'
                      : form === 'discard'
                        ? 'Discard'
                        : 'Save'}
            </Button>
            <Button variant="secondary" onClick={() => setForm(null)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
      {error && <Notice kind="error">{error}</Notice>}
      {done && <Notice kind="done">{done}</Notice>}
      {!unoffered && r.sharing && r.entries !== null && <RaffleSharing raffleId={r.id} summary={r.sharing} onSignedOut={onSignedOut} />}
    </article>
  );
}
