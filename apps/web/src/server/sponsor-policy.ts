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
  /** A card fee the sponsor covers, as a surcharge. */
  readonly surcharge: { readonly version: string } | null;
  /** Prorating the base and the surcharge together, as Stripe's invoice items. */
  readonly feeProration: { readonly version: string } | null;
}

export const SPONSOR_POLICY = {
  // The page is /partners/raffle-terms. A change to its text needs the owner and a new version.
  raffleTerms: { version: '2026-11-30', url: 'https://zurichjs.com/partners/raffle-terms' },
  // The page is /raffle/rules. A change to its text needs the owner and a new version.
  raffleRules: { version: '2026-11-30', url: 'https://zurichjs.com/raffle/rules' },
  // The sponsorship agreement says ZurichJS gives sponsors no attendee data.
  raffleSharing: null,
  // Entries are erased this long after the prize is delivered or the raffle is cancelled. The privacy policy names the number.
  raffleRetentionDays: 90,
  // Mastercard and Visa rules forbid card surcharges by merchants in Switzerland, so ZurichJS covers the fees, as of that notice:
  // https://www.mastercard.ch/content/dam/public/mastercardcom/eu/ch/images/geschaeftskunden/haendler/AN%201156-merchant_surcharging_prohibition_in_switzerland_reminder_28-9-2017.pdf
  surcharge: null,
  // No surcharge, so there is none to prorate.
  feeProration: null,
} satisfies SponsorPolicy;
