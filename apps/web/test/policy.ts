import type { SponsorPolicy } from '../src/server/sponsor-policy.ts';

/** Nothing approved. Tests turn on what they need and pass it through the handlers' deps. */
export const OFF: SponsorPolicy = { raffleTerms: null, raffleRules: null, raffleSharing: null, raffleRetentionDays: null, feePassThrough: null, feeProration: null };
