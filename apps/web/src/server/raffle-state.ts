/**
 * The state of a raffle in words, from its stage, the sponsor's acceptance and the money, for the sponsor
 * and for the board (docs/domains/sponsorship/raffles.md, "What the sponsor and the board read").
 */
import type { Raffle } from '@zurichjs/raffle';

export type RaffleState = Pick<Raffle, 'stage' | 'heldFrom' | 'funding' | 'fulfilment' | 'termsVersion' | 'acceptedVersion' | 'flags'>;

export const isAccepted = (r: RaffleState) => !!r.acceptedVersion && r.acceptedVersion === r.termsVersion;

/** Nobody can enter any more: how many people took part is final, also while it is paused. */
export const isConcluded = (r: Pick<Raffle, 'stage' | 'heldFrom'>) => ['closed', 'drawn', 'fulfilled'].includes(r.stage === 'on_hold' && r.heldFrom ? r.heldFrom : r.stage);

/** What the sponsor can do now: accept the offer, pay for it, or send the prize. Never for a raffle that is paid. */
export function raffleNext(r: RaffleState): 'accept' | 'pay' | 'send' | null {
  if (r.stage !== 'offered' || (r.funding !== 'unpaid' && r.funding !== 'in_kind')) return null;
  if (!isAccepted(r)) return 'accept';
  if (r.funding === 'in_kind') return null;
  return r.fulfilment === 'in_kind' ? 'send' : 'pay';
}

/** The label of every stage but `offered`, which also depends on the acceptance and the money. */
const STAGE_LABEL: Record<Exclude<Raffle['stage'], 'offered' | 'proposed'>, string> = {
  draft: 'Draft',
  discarded: 'Draft discarded',
  ready: 'Ready',
  open: 'Entries open',
  closed: 'Entries closed',
  drawn: 'Winner drawn',
  fulfilled: 'Prize delivered',
  on_hold: 'On hold',
  declined: 'Declined',
  cancelled: 'Cancelled',
};

/**
 * The state of a raffle as its sponsor reads it. Paying does not move the stage: it stays `offered`
 * until the board has recorded the prize and marked it ready, so `offered` alone never says who waits.
 */
export function sponsorLabel(r: RaffleState): string {
  const refund = r.funding === 'refund_pending' ? 'refund being decided' : r.funding === 'refunded' ? 'refunded' : null;
  if (r.stage === 'offered') {
    if (refund) return refund === 'refunded' ? 'Refunded' : 'Refund being decided';
    if (r.funding === 'paid') return isAccepted(r) && !r.flags.length ? 'Paid, we are setting it up' : 'Paid, we are checking it';
    const next = raffleNext(r);
    if (next === 'accept') return 'Offered, waiting for you';
    if (next === 'pay') return 'Waiting for your payment';
    if (next === 'send') return 'Accepted, send us the prize';
    return r.flags.length ? 'Prize received, we are checking it' : 'Prize received, we are setting it up';
  }
  const label = r.stage === 'proposed' ? 'Proposed, waiting for the board' : STAGE_LABEL[r.stage];
  if (refund) return `${label}, ${refund}`;
  return r.stage === 'cancelled' && r.funding === 'paid' ? 'Cancelled, refund not decided yet' : label;
}

/** The same state as the board reads it: what it waits for. Its money has a label of its own (`boardFunding`). */
export function boardLabel(r: RaffleState): string {
  if (r.stage === 'proposed') return 'Proposed, waiting for our offer';
  if (r.stage !== 'offered') return STAGE_LABEL[r.stage];
  if (r.funding === 'refund_pending' || r.funding === 'refunded') return 'Offered';
  if (!isAccepted(r)) return r.funding === 'unpaid' ? 'Offered, waiting for the sponsor' : 'Offered, terms not accepted';
  if (r.funding !== 'unpaid') return r.flags.length ? 'Accepted, to review first' : 'Accepted, to set up';
  return r.fulfilment === 'in_kind' ? 'Accepted, waiting for the prize' : 'Accepted, waiting for payment';
}

const FUNDING_LABEL: Record<Raffle['funding'], string> = {
  unpaid: 'Not paid',
  paid: 'Paid',
  refund_pending: 'Refund being decided',
  refunded: 'Refunded',
  in_kind: 'Prize sent by you',
};
export const fundingLabel = (r: Pick<Raffle, 'funding'>) => FUNDING_LABEL[r.funding];
export const boardFunding = (r: Pick<Raffle, 'funding'>) => (r.funding === 'in_kind' ? 'Prize arrived' : FUNDING_LABEL[r.funding]);
