/**
 * The raffle and fee policies the owner approved (docs/domains/sponsorship/raffles.md, fees.md).
 * Null is off. A change here is a reviewed pull request; nothing reads these from the environment.
 */
export interface SponsorPolicy {
  /** What a sponsor accepts with a raffle offer. */
  readonly raffleTerms: { readonly version: string; readonly url: string } | null;
  /** What an entrant accepts. */
  readonly raffleRules: { readonly version: string; readonly url: string } | null;
  /** The notice and recipient policy (one version), and the raffle terms version that allows sharing. */
  readonly raffleSharing: { readonly version: string; readonly noticeUrl: string; readonly termsVersion: string } | null;
  /** Days an entry is kept after its raffle is fulfilled or cancelled. */
  readonly raffleRetentionDays: number | null;
  /** Passing Stripe's fee on to the sponsor, when the board's offer says so. Null: ZurichJS always absorbs it. */
  readonly feePassThrough: { readonly version: string } | null;
  /** Prorating the base and the passed-on fee together on an immediate upgrade, as Stripe's invoice items. */
  readonly feeProration: { readonly version: string } | null;
}

export const SPONSOR_POLICY: SponsorPolicy = {
  // Not approved yet: raffles stay proposals.
  raffleTerms: null,
  // Not approved yet: entries cannot open.
  raffleRules: null,
  // The sponsorship agreement says ZurichJS gives sponsors no attendee data.
  raffleSharing: null,
  // Entries are erased this long after the prize is delivered or the raffle is cancelled.
  raffleRetentionDays: 90,
  // Each offer either passes Stripe's fee on to the sponsor or ZurichJS absorbs it (owner, 30th November 2026).
  feePassThrough: { version: '2026-11-30' },
  feeProration: { version: '2026-11-30' },
};
