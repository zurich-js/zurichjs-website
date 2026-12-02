/**
 * Raffle add-ons on the server (docs/domains/sponsorship/raffles.md): the store, the raffle terms
 * gate, eligibility against the sponsorship, the views, Stripe and the webhook part.
 *
 * The raffle terms gate: the approved sponsorship agreement says sponsors run their own raffles and
 * ZurichJS gives no attendee data. A raffle ZurichJS runs therefore needs a raffle terms version the
 * owner approved (sponsor-policy.ts). Without one, sponsors can propose and the board can review,
 * but nothing is offered, accepted or paid.
 *
 * Slack gets counts and company names only. Nothing here holds entrant data.
 */
import { createHash } from 'node:crypto';
import {
  RaffleRuleError,
  eligibility,
  entryPageEditable,
  postgresRaffleStore,
  settlement,
  type Draw,
  type Entry,
  type LedgerEntry,
  type Raffle,
  type RaffleEvent,
  type RaffleStore,
} from '@zurichjs/raffle';
import type { FeeStore } from '@zurichjs/sponsorship';
import { chfMinor, type Quote, type QuotePayment, type SponsorStore, type Sponsor } from '@zurichjs/sponsorship';
import type { Parsed } from './sponsor-input.ts';
import { deactivateLink } from './sponsor-stripe.ts';
import { sanityMeetups, type LiveLookup } from './sponsor-coverage.ts';
import { longDate } from './dates.ts';
import { CONTACT_EMAIL, type Env } from './http.ts';
import { membershipDb } from './membership-db.ts';
import { stripeApi, stripeForm } from './stripe.ts';
import { SURCHARGE_NAME, quoteView } from './sponsor-fees.ts';
import type { SponsorPolicy } from './sponsor-policy.ts';
import { zurichDay } from './sponsor.ts';

type Fetch = typeof fetch;

/** The `source` of every raffle payment. The sponsorship part of the webhook skips it. */
export const RAFFLE_SOURCE = 'zurichjs.com/partners/raffle';

export const raffleStore = (env: Env): RaffleStore => postgresRaffleStore(membershipDb(env));

export type TermsGate = { open: true; version: string; url: string } | { open: false; reason: string };

export function approvedHttps(value: string | undefined): value is string {
  if (!value || !URL.canParse(value)) return false;
  const u = new URL(value);
  return u.protocol === 'https:' && !!u.hostname && !u.username && !u.password;
}

export async function requireHost(id: string, env: Env, deps: { meetups?: () => Promise<{ id: string }[]>; fetch?: typeof fetch }, now: Date) {
  const ok = deps.meetups
    ? (await deps.meetups()).some((m) => m.id === id)
    : (await sanityMeetups(env, deps.fetch)([id])).some((m) => m.id === id && m.status !== 'cancelled' && m.status !== 'postponed' && m.datetime && new Date(m.datetime) > now);
  if (!ok) throw new RaffleRuleError('The host meetup is no longer available.');
}

export function termsGate({ raffleTerms }: SponsorPolicy): TermsGate {
  return raffleTerms ? { open: true, ...raffleTerms } : { open: false, reason: 'The raffle terms are not approved yet. Proposals can wait as drafts.' };
}

/**
 * The entrant rules gate: entries open only under a raffle rules version the owner approved. The
 * version and URL are frozen on the raffle when entries open.
 */
export function rulesGate({ raffleRules }: SponsorPolicy): TermsGate {
  return raffleRules ? { open: true, ...raffleRules } : { open: false, reason: 'The raffle rules for entrants are not approved yet.' };
}

/**
 * The sharing gate: contacts reach a sponsor only under an approved sharing policy and a retention
 * period, and only for a raffle whose sponsor accepted the raffle terms version that covers sharing.
 * Checked when entries open, on every release and on every read.
 */
export type SharingGate = { open: true; version: string; noticeUrl: string; retentionDays: number } | { open: false; reason: string };

export function sharingGate(policy: SponsorPolicy, r?: Pick<Raffle, 'acceptedVersion' | 'sharingVersion' | 'noticeUrl' | 'openedAt'>): SharingGate {
  const { raffleSharing: sharing, raffleRetentionDays: retentionDays } = policy;
  if (!sharing || !retentionDays)
    return { open: false, reason: 'Sharing with sponsors is off: the raffle notice, recipient policy, retention period and sharing terms are not all approved.' };
  const { version, noticeUrl, termsVersion } = sharing;
  if (r && policy.raffleTerms?.version !== r.acceptedVersion) return { open: false, reason: 'The approved raffle agreement changed.' };
  if (r && r.acceptedVersion !== termsVersion)
    return { open: false, reason: `The sponsor accepted raffle terms ${r.acceptedVersion ?? 'none'}, not ${termsVersion}, which covers sharing.` };
  if (r?.openedAt && (r.sharingVersion !== version || r.noticeUrl !== noticeUrl)) return { open: false, reason: 'The approved sharing notice changed. Sharing is paused.' };
  return { open: true, version, noticeUrl, retentionDays };
}

/** An entrant's own link: a random token we email, kept only as its SHA-256. */
export const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
/** In the fragment, so the token never reaches a server log or a Referer header. */
export const manageUrl = (origin: string, token: string) => `${new URL('/raffle/manage', origin).toString()}#t=${token}`;
export const entryUrl = (origin: string, id: string) => `${new URL('/raffle', origin).toString()}?r=${encodeURIComponent(id)}`;

/** What anyone can see of a raffle once entries opened. No entrant data; winners by claim code only. */
export function publicRaffleView(r: Raffle, sponsorName: string, winningCodes: string[], now: Date, noticeUrl: string | null = null) {
  const state =
    r.stage === 'open'
      ? r.closesAt && now.toISOString() < r.closesAt
        ? 'open'
        : 'closed'
      : r.stage === 'closed' || r.stage === 'on_hold'
        ? 'closed'
        : r.stage === 'cancelled'
          ? 'cancelled'
          : 'drawn';
  return {
    id: r.id,
    prize: r.prize,
    quantity: r.quantity,
    eventTitle: r.eventTitle,
    eventDateLabel: longDate(r.eventDate),
    sponsorName,
    state,
    closesAt: r.closesAt,
    rulesUrl: r.rulesUrl,
    winningCodes: state === 'drawn' ? winningCodes : [],
    /** "Raffle supported by" or "Run by ZurichJS on behalf of". */
    sponsorRole: r.sponsorRole,
    /** The sponsor's own privacy notice, when the board gave one. */
    sponsorPrivacyUrl: r.sponsorPrivacyUrl,
    /** Optional questions; the draw never reads an answer. */
    questions: r.questions,
    /** The optional box: who gets the contact (and the answers, when the raffle asks questions), for what, and both privacy notices. Null when this raffle does not share. */
    sharing:
      r.sharingVersion && r.sharePurpose && r.sharePrivacyUrl && noticeUrl
        ? { version: r.sharingVersion, purpose: r.sharePurpose, sponsorPrivacyUrl: r.sharePrivacyUrl, noticeUrl, answers: r.questions.length > 0 }
        : null,
  };
}

/**
 * The entry page as entrants would see it, for the board before entries open: the current entry page
 * settings, entries shown as open until the end of the meetup day, and the sharing box as it would
 * appear if entries opened now. `notes` says what differs from the real page.
 */
export function entryPreview(r: Raffle, sponsorName: string, policy: SponsorPolicy, now: Date) {
  const notes: string[] = [];
  let sharing: { purpose: string; privacyUrl: string; version: string; noticeUrl: string } | null = null;
  if (r.openedAt) notes.push('Entries are open: this is the live entry page, without the form sending anything.');
  else if (r.plannedSharePurpose) {
    const gate = sharingGate(policy, r);
    if (!gate.open) notes.push(`No sharing box: ${gate.reason}`);
    else if (!r.sponsorPrivacyUrl) notes.push('No sharing box: give the sponsor’s privacy notice.');
    else sharing = { purpose: r.plannedSharePurpose, privacyUrl: r.sponsorPrivacyUrl, version: gate.version, noticeUrl: gate.noticeUrl };
  }
  const rules = rulesGate(policy);
  if (!r.openedAt && !rules.open) notes.push(rules.reason);
  const shown: Raffle = r.openedAt
    ? r
    : {
        ...r,
        stage: 'open',
        closesAt: new Date(`${r.eventDate}T22:59:00Z`).toISOString(),
        rulesUrl: rules.open ? rules.url : null,
        sharePurpose: sharing?.purpose ?? null,
        sharePrivacyUrl: sharing?.privacyUrl ?? null,
        sharingVersion: sharing?.version ?? null,
      };
  const live = r.openedAt ? sharingGate(policy, r) : null;
  const noticeUrl = sharing?.noticeUrl ?? (live?.open ? live.noticeUrl : null);
  // Before opening, the preview shows the page as it is while entries are open.
  return { view: publicRaffleView(shown, sponsorName, [], r.openedAt ? now : new Date(Date.parse(shown.closesAt!) - 1), noticeUrl), notes };
}

export type EntryPreview = ReturnType<typeof entryPreview>;

export type PublicRaffleView = ReturnType<typeof publicRaffleView>;

/** Stages the public entry page shows; earlier ones are not public. */
export const PUBLIC_STAGES: readonly Raffle['stage'][] = ['open', 'closed', 'drawn', 'fulfilled', 'cancelled', 'on_hold'];

/** Why a sponsor the board did not set up cannot propose a raffle. */
export const RAFFLES_OFF = `Raffles are not set up for your sponsorship. Write to ${CONTACT_EMAIL} if you would like one.`;

/**
 * Whether the sponsor sees raffle add-ons: the board set them up, or they have one that is still
 * on, was paid for (or the prize sent), or has entrant data a contact still has to delete. Switching
 * the board's setting off never hides something paid or owed.
 */
export async function rafflesShown(s: Pick<Sponsor, 'id' | 'rafflesEnabled'>, raffles: Pick<RaffleStore, 'bySponsor' | 'deletionTasks'>): Promise<boolean> {
  if (s.rafflesEnabled) return true;
  const list = await raffles.bySponsor(s.id);
  if (list.some((r) => (r.stage !== 'declined' && r.stage !== 'cancelled') || r.funding !== 'unpaid')) return true;
  const tasks = await Promise.all(list.map((r) => raffles.deletionTasks(r.id)));
  return tasks.flat().some((t) => !t.acknowledged);
}

/** Throws when the sponsorship may not buy a raffle today. */
export function assertEligible(s: Sponsor, now: Date = new Date()): void {
  const e = eligibility(s, zurichDay(now));
  if (!e.ok) throw new RaffleRuleError(e.reason, 'not_eligible');
}

/** What makes this offer of the raffle a different one: its quote, or for a prize the sponsor sends, the offer itself. */
export const offerId = async (r: Raffle, raffles: Pick<RaffleStore, 'events'>): Promise<string | null> =>
  r.quoteId ?? (await raffles.events(r.id)).findLast((e) => e.type === 'offered')?.id ?? null;

/** Whether the sponsor can still answer this offer. An overdue payment only pauses it. */
export async function offerIsOpen(s: Sponsor, offer: { raffleId: string; id: string }, raffles: RaffleStore, now: Date): Promise<boolean> {
  const r = await raffles.get(offer.raffleId);
  const today = zurichDay(now);
  if (!r || r.stage !== 'offered' || r.acceptedVersion || r.eventDate < today) return false;
  if (s.status !== 'past_due' && !eligibility(s, today).ok) return false;
  return (await offerId(r, raffles)) === offer.id;
}

/** The prize as the sponsor proposes it or the board adds it. */
export function parsePrize(body: Record<string, unknown>): Parsed<Pick<Raffle, 'prize' | 'quantity' | 'fulfilment'>> {
  const prize = typeof body.prize === 'string' ? body.prize.replace(/\s+/g, ' ').trim() : '';
  if (prize.length < 2 || prize.length > 200) return { ok: false, error: 'Say what the prize is, in up to 200 characters.', field: 'prize' };
  const quantity = typeof body.quantity === 'number' ? body.quantity : Number(body.quantity);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) return { ok: false, error: 'Choose how many prizes, from 1 to 50.', field: 'quantity' };
  const fulfilment = body.fulfilment;
  if (fulfilment !== 'in_kind' && fulfilment !== 'zurichjs') return { ok: false, error: 'Say who gets the prize.', field: 'fulfilment' };
  return { ok: true, value: { prize, quantity, fulfilment } };
}

export const STAGE_LABEL: Record<Raffle['stage'], string> = {
  draft: 'Draft',
  discarded: 'Draft discarded',
  proposed: 'Proposed, waiting for the board',
  offered: 'Offered, waiting for you',
  ready: 'Ready',
  open: 'Entries open',
  closed: 'Entries closed',
  drawn: 'Winner drawn',
  fulfilled: 'Prize delivered',
  on_hold: 'On hold',
  declined: 'Declined',
  cancelled: 'Cancelled',
};

export const FUNDING_LABEL: Record<Raffle['funding'], string> = {
  unpaid: 'Not paid',
  paid: 'Paid',
  refund_pending: 'Refund being decided',
  refunded: 'Refunded',
  in_kind: 'Prize sent by you',
};

/** What the sponsor sees: their raffle, its offer and its payment, and entry counts. Never entrant data. */
export const raffleView = (r: Raffle, quote: Quote | null, counts: { total: number } | null = null, winningCode: string | null = null) => ({
  id: r.id,
  eventId: r.eventId,
  eventTitle: r.eventTitle,
  eventDate: r.eventDate,
  eventDateLabel: longDate(r.eventDate),
  prize: r.prize,
  quantity: r.quantity,
  budget: chfMinor(r.budgetMinor),
  fulfilment: r.fulfilment,
  stage: r.stage,
  stageLabel: STAGE_LABEL[r.stage],
  funding: r.funding,
  fundingLabel: FUNDING_LABEL[r.funding],
  termsVersion: r.termsVersion,
  accepted: !!r.acceptedVersion && r.acceptedVersion === r.termsVersion,
  quote: quote ? quoteView(quote) : null,
  payUrl: r.stage === 'offered' && r.funding === 'unpaid' ? r.paymentLinkUrl : null,
  reason: ['declined', 'cancelled', 'on_hold'].includes(r.stage) ? r.reason : null,
  entries: counts?.total ?? null,
  closesAt: r.closesAt,
  winningCode,
});

export type RaffleView = ReturnType<typeof raffleView>;

/** The board also sees flags, the ledger, the settlement and the history. */
export const adminRaffleView = (
  r: Raffle,
  quote: Quote | null,
  ledger: LedgerEntry[],
  events: RaffleEvent[],
  counts: { total: number; verified: number } = { total: 0, verified: 0 },
  draws: (Draw & { winner: Pick<Entry, 'name' | 'email' | 'claimCode'> })[] = [],
  origin = '',
  payments: QuotePayment[] = [],
  claimDecision: 'claimed' | 'expired' | null = null,
) => ({
  ...raffleView(r, quote, counts, draws.at(-1)?.winner.claimCode ?? null),
  claimDecision,
  verifiedEntries: counts.verified,
  rulesVersion: r.rulesVersion,
  entryUrl: origin && r.openedAt ? entryUrl(origin, r.id) : null,
  /** ZurichJS contacts the winner privately: the board sees the name and email, nobody else does. */
  draws: draws.map((d) => ({
    seq: d.seq,
    claimCode: d.winner.claimCode,
    name: d.winner.name,
    email: d.winner.email,
    eligibleCount: d.eligibleCount,
    entriesHash: d.entriesHash,
    reason: d.reason,
    at: d.at,
  })),
  payments: payments
    .filter((p) => p.subject === 'raffle' && p.subjectId === r.id)
    .map((p) => ({
      session: p.sessionId,
      quoteId: p.quoteId,
      amount: p.amountMinor,
      currency: p.currency,
      fee: p.feeMinor === null ? null : chfMinor(p.feeMinor),
      net: p.netMinor === null ? null : chfMinor(p.netMinor),
      review: p.reason,
    })),
  sponsorId: r.sponsorId,
  /** Added by the board, with the amount and who pays Stripe's fee as it chose them; null for a sponsor's proposal. */
  added: r.requestId ? { amountChf: (r.budgetMinor / 100).toFixed(r.budgetMinor % 100 ? 2 : 0), feeChoice: r.feeChoice } : null,
  flags: r.flags,
  amount: r.amountMinor === null ? null : chfMinor(r.amountMinor),
  acceptedAt: r.acceptedAt,
  paymentLinkUrl: r.paymentLinkUrl,
  ledger: ledger.map((e) => ({ id: e.id, kind: e.kind, amount: chfMinor(e.amountMinor), note: e.note, reference: e.reference, at: e.at })),
  settlement: (() => {
    const s = settlement(r, ledger);
    return { ...s, receivedLabel: chfMinor(s.received), spentLabel: chfMinor(s.spent), differenceLabel: chfMinor(Math.abs(s.difference)) };
  })(),
  events: events.map((e) => ({ type: e.type, actor: e.actor.kind, at: e.at, payload: e.payload })).reverse(),
});

export type AdminRaffleView = ReturnType<typeof adminRaffleView> & { sharing?: SharingSummary; entryPage?: EntryPageSummary };

/** The board's entry page settings for one raffle, and whether they can still change. */
export interface EntryPageSummary {
  editable: boolean;
  sponsorRole: Raffle['sponsorRole'];
  sponsorPrivacyUrl: string | null;
  questions: Raffle['questions'];
  plannedSharePurpose: string | null;
}

export const entryPageSummary = (r: Raffle): EntryPageSummary => ({
  editable: entryPageEditable(r),
  sponsorRole: r.sponsorRole,
  sponsorPrivacyUrl: r.sponsorPrivacyUrl,
  questions: r.questions,
  plannedSharePurpose: r.plannedSharePurpose,
});

/** Loads everything the board's view of one raffle needs. */
export async function loadAdminView(
  r: Raffle,
  raffles: RaffleStore,
  fees: FeeStore,
  origin: string,
  policy: SponsorPolicy,
): Promise<AdminRaffleView & { sharing: SharingSummary; entryPage: EntryPageSummary }> {
  const [quote, ledger, events, counts, draws, entries] = await Promise.all([
    r.quoteId ? fees.quote(r.quoteId) : null,
    raffles.ledger(r.id),
    raffles.events(r.id),
    raffles.entryCounts(r.id),
    raffles.draws(r.id),
    r.stage === 'drawn' || r.stage === 'fulfilled' ? raffles.entries(r.id) : [],
  ]);
  const byId = new Map(entries.map((e) => [e.id, e]));
  const withWinners = draws.filter((d) => byId.has(d.entryId)).map((d) => ({ ...d, winner: byId.get(d.entryId)! }));
  const gate = sharingGate(policy, r);
  return {
    ...adminRaffleView(
      r,
      quote,
      ledger,
      events,
      counts,
      withWinners,
      origin,
      await fees.payments(r.sponsorId),
      draws.length ? await raffles.claimDecision(r.id, draws.at(-1)!.seq) : null,
    ),
    sharing: { gateOpen: gate.open, reason: gate.open ? null : gate.reason, offered: !!r.sharingVersion, purpose: r.sharePurpose, sponsorPrivacyUrl: r.sharePrivacyUrl },
    entryPage: entryPageSummary(r),
  };
}

export interface SharingSummary {
  gateOpen: boolean;
  reason: string | null;
  offered: boolean;
  purpose: string | null;
  sponsorPrivacyUrl: string | null;
}

/* ------------------------------------------------------------------ Stripe */

interface StripeDeps {
  env: Env;
  fetch?: Fetch;
}

const meta = (r: Raffle, quote: Quote) => ({ source: RAFFLE_SOURCE, raffleId: r.id, sponsorId: r.sponsorId, quoteId: quote.id });

/**
 * A single-use payment link for a raffle's frozen quote: the prize amount, and the processing fee
 * as its own line when the sponsor covers it. With a receipt (invoice). Replaces any earlier link.
 */
export async function createRafflePaymentLink(r: Raffle, quote: Quote, origin: string, deps: StripeDeps): Promise<{ id: string; url: string }> {
  const api = <T>(method: 'POST', path: string, params: URLSearchParams, key?: string) => stripeApi<T>(deps.env, deps.fetch ?? fetch, method, path, params, key);
  if (r.paymentLinkId) await closeRafflePaymentLink(r, deps);
  const what = `Raffle add-on: ${r.quantity > 1 ? `${r.quantity} × ` : ''}${r.prize}, ${r.eventTitle} (${longDate(r.eventDate)})`.slice(0, 500);
  const price = await api<{ id: string }>(
    'POST',
    'prices',
    stripeForm({ currency: 'chf', unit_amount: quote.baseMinor, product_data: { name: what.slice(0, 250) }, metadata: meta(r, quote) }),
    `raffle-price:${quote.id}`,
  );
  const surcharge = quote.surchargeMinor
    ? await api<{ id: string }>(
        'POST',
        'prices',
        stripeForm({ currency: 'chf', unit_amount: quote.surchargeMinor, product_data: { name: SURCHARGE_NAME }, metadata: meta(r, quote) }),
        `raffle-surcharge:${quote.id}`,
      )
    : null;
  const link = await api<{ id: string; url: string }>(
    'POST',
    'payment_links',
    stripeForm({
      line_items: [{ price: price.id, quantity: 1 }, ...(surcharge ? [{ price: surcharge.id, quantity: 1 }] : [])],
      metadata: meta(r, quote),
      payment_method_types: ['card'],
      payment_intent_data: { metadata: meta(r, quote), description: what },
      invoice_creation: { enabled: true, invoice_data: { metadata: meta(r, quote), description: what } },
      restrictions: { completed_sessions: { limit: 1 } },
      after_completion: { type: 'redirect', redirect: { url: `${new URL('/partners/account', origin).toString()}?raffle=paid` } },
    }),
    `raffle-link:${quote.id}`,
  );
  return link;
}

export async function closeRafflePaymentLink(r: Raffle, deps: StripeDeps): Promise<void> {
  if (!r.paymentLinkId) return;
  await deactivateLink(r.paymentLinkId, deps);
}

export async function holdIneligibleRaffles(raffles: RaffleStore, sponsors: SponsorStore, lookup: LiveLookup, now: Date) {
  const outstanding = await raffles.outstanding();
  const hosts = await lookup([...new Set(outstanding.map((r) => r.eventId))]).catch(() => null);
  const byId = new Map(hosts?.map((h) => [h.id, h]));
  const actor = { kind: 'script', id: 'raffle-eligibility' } as const;
  for (const raffle of outstanding) {
    const sponsor = await sponsors.get(raffle.sponsorId);
    const host = byId.get(raffle.eventId);
    const ended = !sponsor || !eligibility(sponsor, zurichDay(now)).ok;
    const moved = hosts !== null && (!host || host.status === 'cancelled' || host.status === 'postponed');
    if (!ended && !moved) continue;
    if (ended) await raffles.flag(raffle.id, 'late_payment', actor);
    if (moved) await raffles.flag(raffle.id, 'meetup_changed', actor);
    if (raffle.funding === 'paid') await raffles.flag(raffle.id, 'refund_review', actor);
    await raffles.moveStage(raffle.id, { from: raffle.stage, to: 'on_hold', actor, reason: ended ? 'The sponsorship is no longer eligible.' : 'The host meetup changed.' });
  }
}
