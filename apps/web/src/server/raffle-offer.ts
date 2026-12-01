/**
 * A raffle the board adds for a sponsor, as a draft or offered at once, and the offer itself, which
 * the board also makes for a sponsor's proposal (docs/domains/sponsorship/raffles.md).
 */
import { RaffleRuleError, draftable, eligibility, type Raffle, type RaffleStore } from '@zurichjs/raffle';
import { estimatedFee, francsToMinor, isFeeChoice, quoteFigures, type FeeChoice, type FeeStore, type QuoteFigures, type Sponsor, type SponsorStore } from '@zurichjs/sponsorship';
import { canSendEmail } from '@zurichjs/integrations';
import { longDate } from './dates.ts';
import { offerId, termsGate } from './raffle.ts';
import { BOARD } from './sponsor-admin.ts';
import { currentGate, quoteView } from './sponsor-fees.ts';
import type { Parsed } from './sponsor-input.ts';
import type { LifecycleDeps } from './sponsor-lifecycle.ts';
import { emailNotice, sendNotices, slackNotice } from './sponsor-notices.ts';
import type { SponsorPolicy } from './sponsor-policy.ts';
import { accountUrl, adminUrl, recipients, slackText, who, zurichDay } from './sponsor.ts';

/** Francs as the board typed them, in rappen; null when not an amount. */
export const money = (v: unknown) => (typeof v === 'string' ? francsToMinor(v) : typeof v === 'number' && Number.isInteger(v * 100) ? Math.round(v * 100) : null);

/** Why the board cannot save a draft or make an offer for this sponsor now; null when it can. */
export function addBlocks(s: Sponsor, policy: SponsorPolicy, now: Date): { draft: string | null; offer: string | null } {
  const today = zurichDay(now);
  const draft = draftable(s, today);
  const offer = eligibility(s, today);
  const gate = termsGate(policy);
  return {
    draft: draft.ok ? null : draft.reason,
    offer: s.status === 'pending' ? 'You can offer it once their sponsorship is paid.' : !offer.ok ? offer.reason : gate.open ? null : gate.reason,
  };
}

/** The amount of a prize ZurichJS buys, and who pays Stripe's fee. */
export function parseAmount(amountChf: unknown, choice: unknown): Parsed<{ amountMinor: number; feeChoice: FeeChoice }> {
  const amountMinor = money(amountChf);
  if (amountMinor === null || amountMinor < 100 || amountMinor > 1_000_000) return { ok: false, error: 'Enter the amount in francs, from 1 to 10’000.', field: 'amountChf' };
  const feeChoice = choice ?? 'absorb';
  if (!isFeeChoice(feeChoice)) return { ok: false, error: 'Choose who covers the fees.', field: 'feeChoice' };
  return { ok: true, value: { amountMinor, feeChoice } };
}

/** The figures an offer freezes, and what the card payment should cost and leave when a tariff is entered. */
export async function previewRaffle(amountMinor: number, feeChoice: FeeChoice, fees: FeeStore, policy: SponsorPolicy) {
  const gate = await currentGate(fees, policy);
  const figures = quoteFigures(amountMinor, feeChoice, gate);
  const tariff = gate.open ? gate.tariff : await fees.latestTariff();
  const feeMinor = tariff ? estimatedFee(figures.totalMinor, tariff) : 0;
  return { figures, estimate: tariff ? { tariffVersion: tariff.version, feeMinor, netMinor: figures.totalMinor - feeMinor } : null };
}

/** The total the board saw is the total it offers. */
export function checkTotal(figures: QuoteFigures, expectTotalMinor: unknown): void {
  if (figures.totalMinor !== expectTotalMinor) throw new RaffleRuleError('The amounts changed since you checked them. Check the new amounts and confirm again.', 'conflict');
}

const noticeKey = (raffleId: string, offer: string) => `raffle-offer:${raffleId}:${offer}`;

/**
 * Offers the raffle inside the caller's transaction, and queues in the same commit the email to the
 * sponsor and the board's Slack note. `figures` is null for a prize the sponsor sends.
 */
export async function offerRaffle(
  r: Raffle,
  figures: QuoteFigures | null,
  terms: { version: string; url: string },
  origin: string,
  { raffles, fees, store }: { raffles: RaffleStore; fees: FeeStore; store: SponsorStore },
): Promise<Raffle> {
  const latest = await raffles.get(r.id);
  if (latest?.stage !== r.stage || latest.funding !== 'unpaid') throw new RaffleRuleError('This offer has changed.', 'conflict');
  const quote =
    figures &&
    (
      await fees.createQuote({
        ...figures,
        sponsorId: r.sponsorId,
        subject: 'raffle',
        subjectId: r.id,
        purpose: `Raffle add-on: ${r.prize}, ${r.eventTitle}`.slice(0, 300),
        createdBy: 'board',
      })
    ).quote;
  const offered = await raffles.offer(r.id, { from: r.stage, amountMinor: figures?.baseMinor ?? null, quoteId: quote?.id ?? null, termsVersion: terms.version, actor: BOARD });
  const id = (await offerId(offered, raffles))!;
  const s = (await store.get(r.sponsorId))!;
  const price = quote && quoteView(quote);
  const key = noticeKey(r.id, id);
  await store.queueNotices(s.id, [
    emailNotice(
      key,
      'sponsor-raffle-offer',
      {
        prize: r.prize,
        quantity: r.quantity,
        meetupTitle: r.eventTitle,
        meetupDate: longDate(r.eventDate),
        payment: price && { amount: price.base, processingFee: price.surcharge, total: price.total },
        termsVersion: terms.version,
        termsUrl: terms.url,
        offerUrl: `${accountUrl(origin)}?raffle=${encodeURIComponent(r.id)}`,
      },
      'all',
      { offer: { raffleId: r.id, id } },
    ),
    slackNotice(`${key}:slack`, `:gift: Raffle offered to ${who(s)} for ${slackText(r.eventTitle)}${price ? ` (${price.total})` : ''}. ${adminUrl(origin, s.id)}`),
  ]);
  return offered;
}

/** Whether the email of the raffle's offer went out, and to how many contacts (0: nobody can be emailed). */
export interface OfferEmail {
  sent: boolean;
  contacts: number;
}

/** Sends what the offer owes, after its commit; what cannot be sent stays queued. Null without an offer waiting for the sponsor. */
export async function deliverOffer(r: Raffle, raffles: RaffleStore, deps: LifecycleDeps): Promise<OfferEmail | null> {
  const id = r.stage === 'offered' ? await offerId(r, raffles) : null;
  if (!id) return null;
  await sendNotices({ ...deps, raffles }, { sponsorId: r.sponsorId });
  const [notice, contacts] = await Promise.all([deps.store.notice(noticeKey(r.id, id)), recipients(deps.store, r.sponsorId, 'all')]);
  return notice && { sent: !!notice.sentAt && canSendEmail(deps.env), contacts: contacts.length };
}
