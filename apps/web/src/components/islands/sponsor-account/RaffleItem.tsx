/**
 * One raffle of a meetup on /partners/account: its prize, its own state, its own amount and its own
 * button, because each raffle is paid on its own. The words and the amounts come from the server.
 */
import { useState } from 'preact/hooks';
import { Button } from '@zurichjs/design/islands/Button';
import { Checkbox } from '@zurichjs/design/islands/Field';
import { Notice } from '@zurichjs/design/islands/Notice';
import { Tag } from '@zurichjs/design/islands/Tag';
import { cardClass } from '@zurichjs/design/recipes';
import type { RaffleView } from '../../../server/raffle.ts';
import { TextButton } from '../forms/shared.tsx';
import { SharedContacts } from './SharedContacts.tsx';
import { call, type RaffleData, type SponsorRaffle } from './raffles.ts';
import { hint } from './shared.tsx';

const raffleName = (r: Pick<SponsorRaffle, 'quantity' | 'prize'>) => `${r.quantity > 1 ? `${r.quantity} × ` : ''}${r.prize}`;
/** The id of a raffle on the page: its heading, where the links in our emails lead. */
export const raffleAnchor = (id: string) => `raffle-${id}`;

/** What it costs. A state that already says it is paid or refunded does not say it again. */
function Amount({ r }: { r: SponsorRaffle }) {
  if (r.fulfilment === 'in_kind') return <p class={hint}>You send the prize to us. There is nothing to pay.</p>;
  if (!r.quote) return r.stage === 'proposed' ? <p class={hint}>Your budget: {r.budget}. We send you an offer with the amount.</p> : null;
  const { base, surcharge, total } = r.quote;
  return (
    <div class="flex flex-col gap-1">
      <p class="m-0 text-body">
        <span class="font-bold">{total}</span>
        {r.funding === 'paid' && r.stage !== 'offered' && r.stage !== 'cancelled' && ', paid'}
      </p>
      {surcharge && (
        <p class={hint}>
          {base} for the prize and a payment processing fee of {surcharge}.{r.funding === 'unpaid' && ' The fee is our estimate.'}
        </p>
      )}
    </div>
  );
}

const RUNNING: SponsorRaffle['stage'][] = ['ready', 'open', 'on_hold'];

/** How many people took part, once it is over. The number is not shown while people can still enter (owner, 1st December 2026). */
function Participants({ r }: { r: SponsorRaffle }) {
  const page = r.entries !== null && (
    <a class="font-bold text-black" href={`/raffle?r=${encodeURIComponent(r.id)}`}>
      Entry page
    </a>
  );
  if (r.concluded && r.entries !== null)
    return (
      <>
        <p class="m-0 text-body font-bold">{r.entries === 0 ? 'Nobody took part.' : r.entries === 1 ? '1 person took part.' : `${r.entries} people took part.`}</p>
        <p class={hint}>
          {r.winningCode && `Winning claim code ${r.winningCode}; we contact the winner. `}
          We never share who entered unless each person agreed. {page}
        </p>
      </>
    );
  if (RUNNING.includes(r.stage) || (r.stage === 'offered' && (r.funding === 'paid' || (r.funding === 'in_kind' && r.accepted))))
    return <p class={hint}>The number of people who took part shows here after the raffle. {page}</p>;
  return page ? <p class={hint}>{page}</p> : null;
}

export function RaffleItem({
  r,
  terms,
  onSignedOut,
  onChanged,
}: {
  r: SponsorRaffle;
  terms: RaffleData['terms'];
  onSignedOut: () => void;
  /** Something was sent: the result to say, and the raffles load again. */
  onChanged: (text: string) => void;
}) {
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const name = raffleName(r);
  const termsMatch = terms.open && terms.version === r.termsVersion;

  const send = async (payload: object, what: string, done: string) => {
    if (busy) return;
    setBusy(what);
    setError('');
    const res = await call<{ raffle: RaffleView }>(`/api/sponsorship/raffles/${encodeURIComponent(r.id)}`, payload, onSignedOut);
    setBusy('');
    if (!res) return;
    if (!res.ok) return setError(res.error);
    onChanged(done);
  };
  const accept = (done: string) => void send({ action: 'accept', quoteId: r.quote?.id ?? null, termsVersion: r.termsVersion, confirm: true }, 'accept', done);
  const withdraw = (
    <div class="flex min-h-control items-center">
      <TextButton disabled={!!busy} onClick={() => void send({ action: 'withdraw' }, 'withdraw', 'Raffle withdrawn.')}>
        {busy === 'withdraw' ? 'Withdrawing…' : 'Withdraw'}
        <span class="sr-only"> {name}</span>
      </TextButton>
    </div>
  );

  return (
    <li class={cardClass('filled', 'md')}>
      <div class="flex flex-col items-start gap-2 md:flex-row md:justify-between md:gap-4">
        <h4 id={raffleAnchor(r.id)} tabIndex={-1} class="m-0 min-w-0 scroll-mt-header text-body font-bold wrap-anywhere outline-hidden">
          {name}
        </h4>
        <Tag tone={r.next ? 'black' : 'white'} class="flex-none">
          {r.stageLabel}
        </Tag>
      </div>
      <Amount r={r} />
      {r.reason && <p class={hint}>{r.reason}</p>}
      <Participants r={r} />
      {r.next === 'accept' &&
        (termsMatch ? (
          <div class="flex flex-col gap-3">
            <Checkbox
              label={
                <>
                  I accept the{' '}
                  <a class="font-bold text-black" href={terms.url} target="_blank" rel="noopener">
                    raffle terms
                  </a>{' '}
                  (version {r.termsVersion}) for this raffle
                </>
              }
              checked={agree}
              onChange={(e) => setAgree(e.currentTarget.checked)}
            />
            <div class="flex flex-col gap-3 md:flex-row md:items-center md:gap-6">
              <Button variant="primary" disabled={!agree || !!busy} onClick={() => accept('Terms accepted.')}>
                {busy === 'accept' ? 'Accepting…' : 'Accept the offer'}
                <span class="sr-only"> for {name}</span>
              </Button>
              {withdraw}
            </div>
          </div>
        ) : (
          <p class={hint}>The raffle terms changed since this offer. We send you a new one.</p>
        ))}
      {r.next === 'pay' && (
        <div class="flex flex-col md:items-start">
          {r.payUrl ? (
            <Button href={r.payUrl} external={false} variant="primary">
              Pay {r.quote?.total}
              <span class="sr-only"> by card for {name}</span>
            </Button>
          ) : (
            // Accepted, but the payment link was not made: the same answer makes it.
            <Button variant="primary" disabled={!!busy} onClick={() => accept('Your payment link is ready.')}>
              {busy === 'accept' ? 'Preparing…' : 'Get the payment link'}
              <span class="sr-only"> for {name}</span>
            </Button>
          )}
        </div>
      )}
      {r.stage === 'proposed' && withdraw}
      {r.deletionTasks
        .filter((task) => !task.acknowledged)
        .map((task) => (
          <div key={task.shareId + task.consentId} class="flex flex-col gap-3 md:items-start">
            <p class={hint}>Permission was withdrawn for reference {task.entryId}. Delete or suppress your copy under the recipient policy.</p>
            <Button
              variant="secondary"
              disabled={!!busy}
              onClick={() => void send({ action: 'acknowledge_deletion', shareId: task.shareId, consentId: task.consentId }, 'acknowledge', 'Your acknowledgement was recorded.')}
            >
              Confirm it is done
              <span class="sr-only"> for reference {task.entryId}</span>
            </Button>
          </div>
        ))}
      {r.shares.map((s) => (
        <SharedContacts key={s.id} raffleId={r.id} share={s} onSignedOut={onSignedOut} />
      ))}
      {error && <Notice tone="danger" live title={error} />}
    </li>
  );
}
