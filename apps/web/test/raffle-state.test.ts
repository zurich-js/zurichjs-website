import type { Raffle } from '@zurichjs/raffle';
import { describe, expect, it } from 'vitest';
import { boardFunding, boardLabel, isConcluded, raffleNext, sponsorLabel, type RaffleState } from '../src/server/raffle-state.ts';

const STAGES: Raffle['stage'][] = ['draft', 'discarded', 'proposed', 'offered', 'ready', 'open', 'closed', 'drawn', 'fulfilled', 'on_hold', 'declined', 'cancelled'];
const FUNDINGS: Raffle['funding'][] = ['unpaid', 'paid', 'refund_pending', 'refunded', 'in_kind'];
const raffle = (over: Partial<RaffleState> = {}): RaffleState => ({
  stage: 'offered',
  funding: 'unpaid',
  fulfilment: 'zurichjs',
  termsVersion: 'v1',
  acceptedVersion: null,
  heldFrom: null,
  flags: [],
  ...over,
});
const yes = { acceptedVersion: 'v1' };
const kind = { fulfilment: 'in_kind' } as const;

describe('the state of a raffle in words', () => {
  it.each([
    ['not accepted', {}, 'Offered, waiting for you', 'Offered, waiting for the sponsor', 'accept'],
    ['accepted before a newer offer', { acceptedVersion: 'v0' }, 'Offered, waiting for you', 'Offered, waiting for the sponsor', 'accept'],
    ['accepted, to pay', yes, 'Waiting for your payment', 'Accepted, waiting for payment', 'pay'],
    ['paid', { ...yes, funding: 'paid' }, 'Paid, we are setting it up', 'Accepted, to set up', null],
    ['paid, not what was agreed', { ...yes, funding: 'paid', flags: ['amount_mismatch'] }, 'Paid, we are checking it', 'Accepted, to review first', null],
    ['paid, never accepted', { funding: 'paid' }, 'Paid, we are checking it', 'Offered, terms not accepted', null],
    ['in kind, accepted', { ...kind, ...yes }, 'Accepted, send us the prize', 'Accepted, waiting for the prize', 'send'],
    ['in kind, arrived', { ...kind, ...yes, funding: 'in_kind' }, 'Prize received, we are setting it up', 'Accepted, to set up', null],
    ['in kind, arrived before it was accepted', { ...kind, funding: 'in_kind' }, 'Offered, waiting for you', 'Offered, terms not accepted', 'accept'],
    ['refund being decided', { ...yes, funding: 'refund_pending' }, 'Refund being decided', 'Offered', null],
    ['refunded', { ...yes, funding: 'refunded' }, 'Refunded', 'Offered', null],
    ['proposed', { stage: 'proposed', termsVersion: null }, 'Proposed, waiting for the board', 'Proposed, waiting for our offer', null],
    ['ready', { ...yes, stage: 'ready', funding: 'paid' }, 'Ready', 'Ready', null],
    ['on hold, refunded', { ...yes, stage: 'on_hold', funding: 'refunded' }, 'On hold, refunded', 'On hold', null],
    ['cancelled, unpaid', { stage: 'cancelled' }, 'Cancelled', 'Cancelled', null],
    ['cancelled, paid', { ...yes, stage: 'cancelled', funding: 'paid' }, 'Cancelled, refund not decided yet', 'Cancelled', null],
    ['cancelled, refund being decided', { ...yes, stage: 'cancelled', funding: 'refund_pending' }, 'Cancelled, refund being decided', 'Cancelled', null],
  ] as [string, Partial<RaffleState>, string, string, string | null][])('%s', (_, over, sponsor, board, next) => {
    const r = raffle(over);
    expect([sponsorLabel(r), boardLabel(r), raffleNext(r)]).toEqual([sponsor, board, next]);
  });

  it('is concluded once nobody can enter any more, also while it is paused', () => {
    for (const stage of STAGES) expect(isConcluded({ stage, heldFrom: null }), stage).toBe(['closed', 'drawn', 'fulfilled'].includes(stage));
    for (const heldFrom of STAGES) expect(isConcluded({ stage: 'on_hold', heldFrom }), heldFrom).toBe(['closed', 'drawn', 'fulfilled'].includes(heldFrom));
  });

  it('never asks the sponsor to accept or pay for a raffle with money in, and never tells the board to wait for "you"', () => {
    for (const stage of STAGES)
      for (const funding of FUNDINGS)
        for (const fulfilment of ['zurichjs', 'in_kind'] as const)
          for (const acceptedVersion of [null, 'v1']) {
            const r = raffle({ stage, funding, fulfilment, acceptedVersion });
            const label = JSON.stringify(r);
            if (['paid', 'refund_pending', 'refunded'].includes(funding)) {
              expect(raffleNext(r), label).toBeNull();
              expect(sponsorLabel(r), label).not.toMatch(/waiting for you/i);
            }
            if (stage !== 'offered') expect(raffleNext(r), label).toBeNull();
            // The label and the button agree.
            expect(/waiting for you|send us/i.test(sponsorLabel(r)), label).toBe(raffleNext(r) !== null);
            expect(`${boardLabel(r)} ${boardFunding(r)}`, label).not.toMatch(/\byou/i);
          }
  });
});
