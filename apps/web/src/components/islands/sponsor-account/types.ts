/** The shapes every part of /partners/account shares. The API is /api/sponsorship/me (its header comment is the contract). */
import type { Cycle, Tier } from '@zurichjs/sponsorship';
import type { SponsorView, contactView, documentView, sponsorAgreementView, sponsorLogoView } from '../../../server/sponsor.ts';
import type { FeesView } from './Fees.tsx';
import type { OfferView } from './Offer.tsx';

type ContactView = ReturnType<typeof contactView>;
export type AgreementView = ReturnType<typeof sponsorAgreementView>;
type LogoView = ReturnType<typeof sponsorLogoView>;
type DocumentView = ReturnType<typeof documentView>;

export interface PendingChange {
  tier: Tier;
  cycle: Cycle;
  /** The renewal it applies from (YYYY-MM-DD). */
  from: string;
}

/** GET /api/sponsorship/me. */
export interface Me {
  email: string;
  agreementVersion: string;
  /** The signed-in person. Colleagues are never in the answer. */
  contact: ContactView | null;
  sponsor: SponsorView | null;
  agreements?: AgreementView[];
  logos?: LogoView[];
  contracts?: DocumentView[];
  pendingChange?: PendingChange | null;
  /** Stripe could not be asked for a scheduled change: `pendingChange` says nothing. */
  pendingChangeUnknown?: boolean;
  signedCurrent?: boolean;
  signer?: { name: string; title: string } | null;
  invitation?: { company: string; tierName: string } | null;
  /** Waiting for payment: the board's open offer, with base, fee and total. */
  offer?: OfferView | null;
  /** Recurring: the processing fee in force, and one the board offered to confirm. */
  fees?: FeesView;
  /** The board set up raffles for this sponsor: without it, nothing about raffles shows or loads. */
  rafflesShown?: boolean;
}

/** A change we agreed with the sponsor, opened from the link in our email. */
export type Link = { kind: 'plan'; tier: Tier; cycle: Cycle } | { kind: 'end' };

/** What every part of the page needs. */
export interface Ctx {
  me: Me;
  contactEmail: string;
  onSignedOut: () => void;
  reload: () => Promise<void>;
}
