/**
 * What can happen to a sponsorship, in one place for the sponsorship page, the admin area and
 * the daily job (docs/domains/sponsorship/overview.md). Every change needs the sponsor's agreement (owner,
 * 18th November 2026): they make it on their page, or we email them a link that fills it in and
 * they confirm. The agreement is signed in full once (start, or a new agreement version); later
 * changes and endings are a one-tick confirmation recorded under it. A contract signed outside
 * the site replaces the online signature. Each step emails the sponsor's confirmed contacts and
 * posts one Slack note.
 *
 *   startSponsorship   pay by card (Checkout); signed first unless a contract is on file
 *   changePlan         a higher tier on the same cycle now (prorated), anything else at renewal;
 *                      paid outside Stripe or not started yet: at once
 *   endSponsorship     with the paid period; can be undone until then
 *   suggestChange      we email a link with a change agreed in conversation
 *   recordPayment      a bank transfer we received (sponsorships paid outside Stripe)
 *   setBundle          the meetups and price per meetup of a one-time sponsorship (board)
 *   boardEnd           the board ends it outright (terminated, or an invitation withdrawn)
 */
import {
  AGREEMENT,
  QuoteBusy,
  fee,
  isRecurring,
  quoteFigures,
  chfMinor,
  canChange,
  changeTiming,
  chf,
  cycleInfo,
  feeLabel,
  priceLookupKey,
  fromLookupKey,
  renewalReference,
  tierInfo,
  type Actor,
  type Agreement,
  type Contact,
  type Cycle,
  type EndedReason,
  type NewNotice,
  type Sponsor,
  type SponsorDocument,
  type SponsorEvent,
  type SponsorMeetup,
  type SponsorStore,
  type Tier,
  type FeeStore,
  type Quote,
} from '@zurichjs/sponsorship';
import { lastDay, longDate } from './dates.ts';
import { MembershipUnavailable } from './membership-db.ts';
import { withdrawOffer } from './sponsor-offers.ts';
import {
  accountUrl,
  afterLastMeetup,
  agreementUrl,
  emailSponsor,
  meetupLabel,
  note,
  planLabel,
  recipients,
  slackText,
  sponsorFee,
  sponsorProps,
  tierBenefits,
  who,
  zurichDay,
  type NotifyDeps,
} from './sponsor.ts';
import { emailNotice, sendNotices, slackNotice } from './sponsor-notices.ts';
import {
  cancelAtPeriodEnd,
  cancelNow,
  claimedPlanExpired,
  prepareCardPlan,
  readPlanSubscription,
  releaseSchedule,
  checkPrices,
  closeCheckout,
  closePaymentLink,
  periodEnd,
  resumeSubscription,
  scheduleChange,
  startCardCheckout,
  upgradeNow,
  UpgradeDeclined,
  previewFeePlan,
  releaseFeePlan,
  type StripeDeps,
  type CheckoutFee,
} from './sponsor-stripe.ts';
import { INTERVAL_OF, currentGate, feeStore } from './sponsor-fees.ts';
import { SPONSOR_POLICY, type SponsorPolicy } from './sponsor-policy.ts';

export interface LifecycleDeps extends NotifyDeps {
  stripe: StripeDeps;
  now?: () => Date;
  /** Payment quotes (sponsor-fees.ts); the database by default. */
  fees?: FeeStore;
  /** Approved raffle and fee policies (sponsor-policy.ts). */
  policy?: SponsorPolicy;
}

/** The fee store, or null where there is no database (the in-memory tests without one). */
const feesOf = (deps: LifecycleDeps): FeeStore | null => {
  try {
    return deps.fees ?? feeStore(deps.env);
  } catch (cause) {
    if (cause instanceof MembershipUnavailable) return null;
    throw cause;
  }
};

/**
 * A sponsor's confirmation holds the open offer. Stripe shows it never applied and the term renewed
 * on the old plan: void it under the same fence the sponsor's retry uses. Anything else stays busy.
 */
async function releaseExpiredClaim(q: Quote, fees: FeeStore, stripe: StripeDeps) {
  const expired = q.planChange && (await claimedPlanExpired(q, q.planChange, stripe));
  if (!expired || !(await fees.voidExpiredPlan(q.id, q.applyingBy!, q.confirmationAttempt ?? null))) throw new QuoteBusy();
}

/** The board's open offer no longer stands: void its quote and switch its link off. */
async function endOffer(s: Sponsor, deps: LifecycleDeps) {
  const fees = feesOf(deps);
  if (fees) await withdrawOffer(s, fees, deps.store, deps.stripe);
}

/** An expected refusal, with a sentence for the person and an HTTP status for the route. */
export class SponsorshipError extends Error {
  readonly status: number;
  readonly field?: string;
  constructor(message: string, status = 409, field?: string) {
    super(message);
    this.name = 'SponsorshipError';
    this.status = status;
    this.field = field;
  }
}

/** Who confirms: a full signature (name and role typed) or a confirmation under an earlier one. */
export interface Signer {
  name: string;
  title: string;
  email: string;
  /** `full`: typed now; `confirm`: one tick under the current agreement; `contract`: covered by a signed contract on file. */
  kind: 'full' | 'confirm' | 'contract';
}

/** "18th November 2026, 14:05 (Zurich time)" */
const zurichMoment = (iso: string) =>
  `${longDate(zurichDay(new Date(iso)))}, ${new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Zurich', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso))} (Zurich time)`;

/** Sends what this sponsorship's changes owe (queued with them); anything that fails is sent by the daily check. */
const deliver = (s: Pick<Sponsor, 'id'>, deps: LifecycleDeps) => sendNotices(deps, { sponsorId: s.id });

const today = (deps: LifecycleDeps) => zurichDay(deps.now?.() ?? new Date());
const nowIso = (deps: LifecycleDeps) => (deps.now?.() ?? new Date()).toISOString();
const summary = (s: Pick<Sponsor, 'tier' | 'cycle' | 'paymentMode'>) =>
  `${tierInfo(s.tier).name}, ${cycleInfo(s.cycle).label.toLowerCase()}, ${{ card: 'by card', manual: 'by bank transfer' }[s.paymentMode]}`;

/**
 * Records the acceptance (start or change). A contract on file stands in for the start. With
 * `notices`, what the signature owes is written in the same step (the signed copy of a start).
 */
async function sign(s: Sponsor, signer: Signer, context: 'start' | 'change', actor: Actor, deps: LifecycleDeps, what: string, notices?: (saved: Agreement) => NewNotice[]) {
  if (signer.kind === 'contract' && context === 'start') return null;
  return deps.store.acceptAgreement(
    s.id,
    { version: AGREEMENT.version, signerName: signer.name, signerTitle: signer.title, signerEmail: signer.email, context, summary: what.slice(0, 300) },
    actor,
    notices,
  );
}

/**
 * The signatures and contracts that cover the sponsorship as it is offered now. Sponsoring again
 * after it ended is a new offer: an agreement signed or a contract attached before it was started
 * again covered other terms (another plan, other meetups), so neither counts for it. The agreement
 * text itself is unchanged; the sponsor signs it again.
 */
export async function offerCover(s: Sponsor, store: SponsorStore): Promise<{ agreements: Agreement[]; contracts: SponsorDocument[] }> {
  if (s.status === 'ended') return { agreements: [], contracts: [] };
  const [events, agreements, contracts] = await Promise.all([store.events(s.id), store.agreements(s.id), store.documents(s.id)]);
  const since = events.filter((e) => e.type === 'status_changed' && e.fromStatus === 'ended' && e.toStatus === 'pending').at(-1)?.at;
  const current = (at: string) => !since || at >= since;
  return { agreements: agreements.filter((a) => current(a.acceptedAt)), contracts: contracts.filter((d) => current(d.uploadedAt)) };
}

/**
 * The signer for a request. A full signature (name, role, current version) always works. A
 * one-tick confirmation works once the current offer has an agreement on the current version. With
 * a contract on file for it, neither is needed. Returns null when a signature is still missing.
 */
export async function resolveSigner(
  s: Sponsor | null,
  contact: Contact | null,
  input: { name?: string; title?: string; confirm?: boolean },
  email: string,
  deps: Pick<LifecycleDeps, 'store'>,
): Promise<Signer | null> {
  if (input.name && input.title) return { name: input.name, title: input.title, email, kind: 'full' };
  if (!s) return null;
  const { agreements, contracts } = await offerCover(s, deps.store);
  if (contracts.length) return { name: contact?.name ?? email, title: 'Under the signed contract', email, kind: 'contract' };
  if (!input.confirm) return null;
  if (!agreements.some((a) => a.version === AGREEMENT.version)) return null;
  const mine = agreements.find((a) => a.signerEmail === email);
  return { name: mine?.signerName ?? contact?.name ?? email, title: mine?.signerTitle ?? 'Contact', email, kind: 'confirm' };
}

/* ------------------------------------------------------------------ start */

/**
 * Sets up card payment. From `pending` (new or invited), or a running sponsorship paid outside
 * Stripe that moves to card (charged when its paid period ends). Returns Stripe Checkout's URL.
 */
export async function startSponsorship(s: Sponsor, signer: Signer, actor: Actor, deps: LifecycleDeps, fee?: CheckoutFee): Promise<{ checkoutUrl: string; sponsor: Sponsor }> {
  const switching = s.status === 'active' && s.paymentMode === 'manual';
  if (s.status !== 'pending' && !switching) throw new SponsorshipError('Payment is already set up for this sponsorship.');
  const meetups = s.cycle === 'once' ? await deps.store.meetups(s.id) : [];
  if (s.cycle === 'once') {
    if (switching) throw new SponsorshipError('A one-time sponsorship that is already paid needs no card.');
    if (!meetups.length) throw new SponsorshipError('Choose the meetup you sponsor first.', 400, 'eventId');
    if (meetups.some((m) => m.date < today(deps)))
      throw new SponsorshipError('A meetup of this sponsorship is already over. Write to hello@zurichjs.com to move it.', 409, 'eventId');
  }
  // Before signing or creating anything in Stripe: a missing price fails here, not half-way.
  await checkPrices(s, deps.stripe);
  const contacts = await deps.store.contacts(s.id);
  const sponsor = s.paymentMode === 'card' || switching ? s : await deps.store.update(s.id, { paymentMode: 'card' }, actor);
  const what = s.cycle === 'once' ? `${tierInfo(s.tier).name}, ${sponsorFee(s, meetups)}, by card` : summary({ ...sponsor, paymentMode: 'card' });
  // The signed copy is written with the agreement, so it is owed whatever happens with Stripe after it.
  if (signer.kind === 'full')
    await sign(sponsor, signer, 'start', actor, deps, what, (agreement) => [
      emailNotice(`sponsor-agreement:${agreement.id}`, 'sponsor-agreement', {
        signerName: signer.name,
        signerTitle: signer.title,
        acceptedAt: zurichMoment(agreement.acceptedAt),
        agreementVersion: longDate(agreement.version),
        agreementUrl: agreementUrl(deps.origin),
      }),
    ]);
  const checkoutUrl = await startCardCheckout(sponsor, contacts, meetups, deps.store, deps.origin, deps.stripe, fee).finally(() => deliver(sponsor, deps));
  return { checkoutUrl, sponsor };
}

/* ------------------------------------------------------------------ plan changes */

/** When a change would apply, in words for emails and the page. */
export async function appliesLabel(
  s: Sponsor,
  to: { tier: Tier; cycle: Cycle },
  deps: LifecycleDeps,
): Promise<{ timing: 'none' | 'now' | 'renewal'; text: string; from: string | null }> {
  const timing = s.status === 'pending' || s.paymentMode === 'manual' ? (s.tier === to.tier && s.cycle === to.cycle ? 'none' : 'now') : changeTiming(s, to);
  if (timing === 'none') return { timing, text: 'no change', from: null };
  if (timing === 'now') {
    if (s.status === 'pending') return { timing, text: 'now (nothing is charged until you pay)', from: null };
    if (s.paymentMode === 'manual') return { timing, text: 'as soon as you confirm (we bill the difference ourselves)', from: null };
    return { timing, text: 'now (Stripe charges only the difference for this term)', from: null };
  }
  const from = s.stripeSubscriptionId ? await periodEnd(s.stripeSubscriptionId, deps.stripe).catch(() => null) : null;
  return { timing, text: from ? `from ${longDate(from)} (your next renewal)` : 'from your next renewal', from };
}

async function cancelQuotedRenewal(s: Sponsor, deps: LifecycleDeps, expected?: string | null) {
  if (!s.stripeSubscriptionId) return false;
  const fees = feesOf(deps);
  const open = await fees?.openQuote(s.id, 'sponsorship', null);
  if (!fees || !open?.planChange || !open.applyingBy) return false;
  if (expected !== undefined && expected !== renewalReference({ ...open.planChange, from: new Date(open.planChange.periodEnd * 1000).toISOString().slice(0, 10) })) return false;
  if (!open.stripeRef) throw new SponsorshipError('The plan change is being confirmed. Retry the confirmation before changing the renewal.');
  await releaseFeePlan(open.stripeRef, open, deps.stripe);
  await fees.retirePlanSchedule(open.id, open.stripeRef);
  return true;
}

function releasedRenewal(
  history: SponsorEvent[],
  sub: Awaited<ReturnType<typeof readPlanSubscription>>,
  to: { tier: Tier; cycle: Cycle },
  actor: Actor,
  replaces: string,
  now: Date,
) {
  const target = priceLookupKey(to.tier, to.cycle);
  const release = history.findLast((e) => e.type === 'upgrade_replacing_renewal' && e.payload.subscription === sub.id && e.payload.item === sub.item.id);
  if (!release || release.actor.kind !== actor.kind || release.actor.id !== actor.id || release.payload.target !== target || release.payload.replaces !== replaces) return null;
  const p = release.payload;
  if (
    sub.item.price?.lookup_key !== target &&
    (!sub.item.current_period_end ||
      now.getTime() >= sub.item.current_period_end * 1000 ||
      p.periodEnd !== sub.item.current_period_end ||
      p.current !== sub.item.price?.id ||
      history.some((e) => e.type === 'upgrade_settled' && e.payload.base === p.base && e.payload.outcome === 'applied' && e.payload.generation === p.generation))
  )
    return null;
  return typeof p.dropped === 'string' ? fromLookupKey(p.dropped) : null;
}

async function applyCardUpgrade(
  s: Sponsor,
  card: Awaited<ReturnType<typeof prepareCardPlan>>,
  history: SponsorEvent[],
  released: { tier: Tier; cycle: Cycle } | null,
  actor: Actor,
  deps: LifecycleDeps,
) {
  const base = `sponsor-upgrade:${card.id}:${card.price}`;
  const settled = history.filter((e) => e.type === 'upgrade_settled' && e.payload.base === base);
  const attempts = new Set(settled.map((e) => e.payload.key)).size;
  const generation = new Set(settled.filter((e) => e.payload.outcome === 'applied').map((e) => e.payload.key)).size;
  const key = attempts ? `${base}:${attempts}` : base;
  const dropped = card.pending ?? released;
  if (card.current !== card.price) {
    if (card.schedule) {
      if (card.pending)
        await deps.store.log(s.id, 'upgrade_replacing_renewal', actor, {
          base,
          generation,
          subscription: card.id,
          item: card.itemId,
          periodEnd: card.item.current_period_end,
          current: card.current,
          target: priceLookupKey(card.plan.tier, card.plan.cycle),
          schedule: card.schedule,
          replaces: renewalReference(card.pending),
          dropped: priceLookupKey(card.pending.tier, card.pending.cycle),
        });
      await releaseSchedule(card.schedule, deps.stripe);
    }
    try {
      await upgradeNow(card, key, deps.stripe);
    } catch (cause) {
      if (!(cause instanceof UpgradeDeclined)) throw cause;
      await deps.store.log(s.id, 'upgrade_settled', actor, { base, key, generation, outcome: 'declined' });
      const renewal = dropped ? ' The change scheduled for renewal was cancelled.' : '';
      throw new SponsorshipError(`Stripe could not complete the payment.${renewal} Update your payment method, then confirm the upgrade again.`, 402);
    }
    // Stripe repeats the first answer for a repeated key, also when the plan has changed since.
    if ((await readPlanSubscription(card.id, deps.stripe)).item?.price?.id !== card.price)
      throw new SponsorshipError('The plan changed while this was confirmed. Reload the page and check it.', 409);
  }
  await deps.store.log(s.id, 'upgrade_settled', actor, { base, key, generation, outcome: 'applied' });
  return dropped;
}

/**
 * Changes tier and/or how often they pay. Not started yet or paid outside Stripe: at once (an open
 * Checkout is closed so the next one has the new price). Card: by changeTiming. Choosing the
 * current plan drops a change waiting for the renewal.
 */
export async function changePlan(
  s: Sponsor,
  to: { tier: Tier; cycle: Cycle },
  actor: Actor,
  deps: LifecycleDeps,
  signer: Signer | null,
  replaces: string | null,
): Promise<{ sponsor: Sponsor; timing: 'none' | 'now' | 'renewal'; from: string | null; droppedChange?: string | null }> {
  if (s.cycle === 'once' || to.cycle === 'once') {
    if (s.status !== 'pending' || s.source !== 'self_serve')
      throw new SponsorshipError('A one-time sponsorship cannot be changed here. To sponsor more meetups, write to hello@zurichjs.com.');
  } else if (s.status !== 'pending' && !canChange(s)) throw new SponsorshipError('This sponsorship cannot be changed now.');
  const previous = planLabel(s);
  const { timing, from } = await appliesLabel(s, to, deps);
  let sponsor = s;

  const history = timing === 'now' && s.stripeSubscriptionId && s.status !== 'pending' ? await deps.store.events(s.id) : [];
  const subscription = s.stripeSubscriptionId && s.status !== 'pending' ? await readPlanSubscription(s.stripeSubscriptionId, deps.stripe) : null;
  const released =
    subscription && timing === 'now' && !subscription.schedule && replaces ? releasedRenewal(history, subscription, to, actor, replaces, deps.now?.() ?? new Date()) : null;
  if (subscription && renewalReference(subscription.pending) !== replaces && !released) {
    // Stripe may have released the signed schedule before the local transaction was saved.
    if (timing === 'none' && !subscription.schedule && (await cancelQuotedRenewal(s, deps, replaces))) return { sponsor, timing, from };
    throw new SponsorshipError('The renewal plan changed. Reload the page and check it before confirming.');
  }
  if (timing === 'none') {
    if (subscription?.schedule && subscription.pending) {
      if (!(await cancelQuotedRenewal(s, deps, replaces))) await releaseSchedule(subscription.schedule, deps.stripe);
      await note(`:leftwards_arrow_with_hook: ${who(s)} keeps ${previous}; the change waiting for the renewal is cancelled.`, deps);
    }
    return { sponsor, timing, from };
  }
  // A fee-bearing plan change needs the board's frozen plan quote and an explicit confirmation.
  if (s.cycle !== 'once' && (await feesOf(deps)?.acceptedQuote(s.id))?.feeChoice === 'pass_through')
    throw new SponsorshipError(`This sponsorship includes a processing fee worked out for its current plan. To change the plan, write to us first.`);
  // An offer not paid yet was for the old plan: it no longer applies, the board sends a new one.
  if (s.status === 'pending') {
    const open = await feesOf(deps)?.openQuote(s.id, 'sponsorship', null);
    if (open?.interval) {
      await feesOf(deps)?.voidQuote(open.id);
      await note(`:receipt: ${who(s)} changed the plan before paying; the processing-fee offer no longer applies. Send a new one if needed.`, deps);
    }
  }
  const card = subscription ? await prepareCardPlan(subscription, to, deps.stripe) : null;
  if (timing === 'renewal' && !card) throw new SponsorshipError('There is no subscription to change.');
  if (signer && s.status !== 'pending') await sign(s, signer, 'change', actor, deps, `${summary({ ...s, ...to })} (from ${previous})`);

  // An upgrade now replaces a change that was waiting for the renewal: the sponsor is told.
  let dropped: { tier: Tier; cycle: Cycle } | null = null;
  if (timing === 'now') {
    if (s.status === 'pending') await closeCheckout(s, deps.store, deps.stripe);
    else if (card) dropped = await applyCardUpgrade(s, card, history, released, actor, deps);
    sponsor = await deps.store.update(s.id, { tier: to.tier, cycle: to.cycle }, actor);
  } else if (card) {
    await scheduleChange(card, deps.stripe);
  }

  if (s.status !== 'pending') {
    const key = `sponsor-change:${s.id}:${to.tier}-${to.cycle}:${today(deps)}`;
    const { tierName, cycleLabel, feeLabel, price, per, benefits } = sponsorProps({ ...sponsor, ...to }, [], { name: '' }, deps.origin);
    const manual = s.paymentMode === 'manual' ? ' They pay by bank transfer: bill the difference by hand.' : '';
    await deps.store.queueNotices(s.id, [
      emailNotice(key, 'sponsor-change', {
        tierName,
        cycleLabel,
        feeLabel,
        price,
        per,
        benefits,
        timing,
        from: from ? longDate(from) : null,
        previous,
        manual: s.paymentMode === 'manual',
        droppedChange: dropped ? planLabel(dropped) : null,
      }),
      slackNotice(
        `${key}:slack`,
        timing === 'now'
          ? `:arrows_counterclockwise: ${who(s)} is now ${planLabel(to)}.${manual}${dropped ? ` The change to ${planLabel(dropped)} waiting for the renewal is cancelled.` : ''} The site shows the new tier from the next build.`
          : `:arrows_counterclockwise: ${who(s)} moves to ${planLabel(to)} on ${from ? longDate(from) : 'the renewal'}.`,
      ),
    ]);
    await deliver(s, deps);
  }
  return { sponsor, timing, from, droppedChange: dropped ? planLabel(dropped) : null };
}

/* ------------------------------------------------------------------ ending */

/** Ends with the paid period. Returns the sponsorship, now `ending`. */
export async function endSponsorship(s: Sponsor, actor: Actor, deps: LifecycleDeps, signer: Signer | null): Promise<Sponsor> {
  if (s.cycle === 'once') throw new SponsorshipError('A one-time sponsorship ends by itself after its meetups.');
  if (s.status === 'ending') {
    // The same request again after it was saved: send what is still owed.
    await deliver(s, deps);
    return s;
  }
  if (s.status !== 'active' && s.status !== 'past_due') throw new SponsorshipError('Only a running sponsorship can be ended.');
  let endsAt: string | null;
  let dropped = false;
  if (s.stripeSubscriptionId) {
    const quoted = await cancelQuotedRenewal(s, deps);
    const cancelled = await cancelAtPeriodEnd(s.stripeSubscriptionId, nowIso(deps), deps.stripe);
    endsAt = cancelled.endsAt;
    dropped = quoted || cancelled.droppedChange;
  } else endsAt = s.paidUntil && s.paidUntil > today(deps) ? s.paidUntil : today(deps);
  if (signer) await sign(s, signer, 'change', actor, deps, `End of the sponsorship (${planLabel(s)})${endsAt ? `, last day ${longDate(lastDay(endsAt))}` : ''}`);
  const last = endsAt ? longDate(lastDay(endsAt)) : 'the end of the paid period';
  const key = `sponsor-ending:${s.id}:${nowIso(deps)}`;
  const ending = await deps.store.transition(s.id, {
    from: s.status,
    to: 'ending',
    actor,
    endsAt,
    notices: [
      emailNotice(key, 'sponsor-ending', { lastDay: last, droppedChange: dropped ? 'the plan you scheduled' : null }),
      slackNotice(`${key}:slack`, `:wave: ${who(s)} ends with the paid period (last day ${last}).`),
    ],
  });
  await deliver(s, deps);
  return ending;
}

/** Takes back an end that has not happened yet: the sponsorship renews as before. */
export async function undoEnd(s: Sponsor, actor: Actor, deps: LifecycleDeps): Promise<Sponsor> {
  if (s.status !== 'ending') throw new SponsorshipError('This sponsorship is not ending.');
  if (s.stripeSubscriptionId) await resumeSubscription(s.stripeSubscriptionId, s.endRequestedAt ?? nowIso(deps), deps.stripe);
  const key = `sponsor-resumed:${s.id}:${s.endRequestedAt}`;
  const back = await deps.store.transition(s.id, {
    from: 'ending',
    to: 'active',
    actor,
    notices: [emailNotice(key, 'sponsor-resumed', {}), slackNotice(`${key}:slack`, `:leftwards_arrow_with_hook: ${who(s)} continues; the end is taken back.`)],
  });
  await deliver(s, deps);
  return back;
}

/**
 * After any end: Stripe stops and nothing points at it any more (a later restart starts clean).
 * Each id is forgotten only once Stripe confirms, so after a failure it is safe to run again.
 */
export async function closeStripe(s: Sponsor, deps: LifecycleDeps): Promise<void> {
  if (s.stripeSubscriptionId) await cancelNow(s.stripeSubscriptionId, deps.stripe);
  await closeCheckout(s, deps.store, deps.stripe);
  await closePaymentLink(s, deps.store, deps.stripe);
  await endOffer(s, deps);
  if (s.stripeSubscriptionId)
    await deps.store.linkStripeIf(s.id, { subscriptionId: s.stripeSubscriptionId }, { subscriptionId: null }, { kind: 'stripe', id: s.stripeSubscriptionId });
}

/**
 * The board ends a sponsorship outright (or withdraws an invitation). Our record changes first,
 * so Stripe's own "deleted" event finds it ended and does not call it unpaid. If Stripe fails
 * after that, the same request again finishes the job: it closes what is left in Stripe, then
 * emails and posts as the first attempt would have.
 */
export async function boardEnd(s: Sponsor, reason: Extract<EndedReason, 'terminated' | 'withdrawn'>, actor: Actor, deps: LifecycleDeps): Promise<Sponsor> {
  // The email and note are written with the end, so a request that fails at Stripe still owes them.
  // They say Stripe stopped ("Nothing more is charged"), so they wait until it has: they are sent
  // by this request, its retry or the daily check, once nothing is left open in Stripe.
  const key = `sponsor-ended:${s.id}:${reason}`;
  const afterStripe = { after: 'stripe-closed' } as const;
  const notices = [
    ...(reason === 'terminated' ? [emailNotice(key, 'sponsor-ended', { reason }, undefined, afterStripe)] : []),
    slackNotice(
      `${key}:slack`,
      reason === 'withdrawn'
        ? `:no_entry: Invitation to ${who(s)} withdrawn.`
        : `:no_entry: ${who(s)} ended by ZurichJS. Stripe stopped, but nothing was refunded: refund the unused part in Stripe unless it was a code of conduct breach. The site lists them as a past sponsor from the next build.`,
      afterStripe,
    ),
  ];
  let ended = s;
  if (s.status === 'ended') {
    if (s.endedReason !== reason) return s;
  } else {
    if (reason === 'withdrawn' && s.status !== 'pending') throw new SponsorshipError('Only a sponsorship that has not started can be withdrawn. End it instead.');
    if (reason === 'terminated' && s.status === 'pending') throw new SponsorshipError('A sponsorship that has not started is withdrawn, not ended.');
    ended = await deps.store.transition(s.id, { from: s.status, to: 'ended', actor, reason, notices });
  }
  await closeStripe(ended, deps);
  await deliver(s, deps);
  return ended;
}

/* ------------------------------------------------------------------ changes we suggest */

export type Suggestion = { kind: 'plan'; tier: Tier; cycle: Cycle } | { kind: 'end' };

/** The sponsorship page with the change filled in. */
export const changeUrl = (origin: string, c: Suggestion) => `${accountUrl(origin)}?change=${c.kind === 'end' ? 'end' : `${c.tier}-${c.cycle}`}`;

/** Reads `?change=` back: "builder-yearly" or "end". */
export function parseChange(v: string | null): Suggestion | null {
  if (v === 'end') return { kind: 'end' };
  const m = /^(supporter|friend|builder|champion)-(monthly|quarterly|yearly)$/.exec(v ?? '');
  return m ? { kind: 'plan', tier: m[1] as Tier, cycle: m[2] as Cycle } : null;
}

/**
 * Emails a change agreed in conversation (owner, 18th November 2026): the link opens the
 * sponsorship page with it filled in, and their confirmation there is the approval.
 */
export async function suggestChange(
  s: Sponsor,
  c: Suggestion,
  message: string | null,
  actor: Actor,
  deps: LifecycleDeps,
): Promise<{ url: string; emailed: number } | { url: string; invitationQueued: true }> {
  if (s.cycle === 'once') throw new SponsorshipError('A one-time sponsorship is changed by editing its meetups and price.');
  if (c.kind === 'end' && s.status !== 'active' && s.status !== 'past_due') throw new SponsorshipError('Only a running sponsorship can be ended.');
  if (c.kind === 'plan') {
    if (s.status === 'pending') throw new SponsorshipError('It has not started yet: change the invited plan directly.');
    if (s.status !== 'active' && s.status !== 'past_due') throw new SponsorshipError('Only a running sponsorship can be changed.');
    if (c.tier === s.tier && c.cycle === s.cycle) throw new SponsorshipError('That is the plan they have now.', 400, 'tier');
  }
  const url = changeUrl(deps.origin, c);
  const applies = c.kind === 'plan' ? await appliesLabel(s, c, deps) : null;
  const fees = feesOf(deps);
  const prior = c.kind === 'plan' ? await fees?.acceptedQuote(s.id) : null;
  if (fees && prior?.feeChoice === 'pass_through' && c.kind === 'plan') {
    if (!s.stripeSubscriptionId || !isRecurring(c.cycle) || !applies || applies.timing === 'none') throw new SponsorshipError('Choose a different recurring plan.');
    const claimed = await fees.openQuote(s.id, 'sponsorship', null);
    if (claimed?.applyingBy) await releaseExpiredClaim(claimed, fees, deps.stripe);
    const policy = deps.policy ?? SPONSOR_POLICY;
    const figures = quoteFigures(fee(c.tier, c.cycle) * 100, prior.feeChoice, await currentGate(fees, policy));
    const plan = await previewFeePlan(
      s.stripeSubscriptionId,
      prior.id,
      { tier: c.tier, cycle: c.cycle },
      figures.baseMinor,
      figures.surchargeMinor,
      applies.timing,
      policy.feeProration,
      deps.stripe,
    );
    const purpose = planLabel(c) + ', ' + chfMinor(figures.totalMinor) + ' per payment';
    const notice = emailNotice('', 'sponsor-change-request', {
      kind: 'plan',
      newPlan: {
        tierName: tierInfo(c.tier).name,
        feeLabel: chfMinor(figures.totalMinor),
        applies: plan.charge.timing === 'now' ? chfMinor(plan.charge.dueMinor) + ' due on confirmation' : 'at renewal',
        benefits: tierBenefits(c.tier),
      },
      lastDay: null,
      message,
      url,
    });
    const { quote } = await fees.createQuote(
      { ...figures, subject: 'sponsorship', subjectId: null, sponsorId: s.id, interval: INTERVAL_OF[c.cycle], purpose, createdBy: actor.id, planChange: plan },
      { invitation: notice.body },
    );
    await deps.store.queueNotices(s.id, [{ ...notice, key: 'fee-invitation:' + quote.id }]);
    await sendNotices(deps, { sponsorId: s.id });
    return { url, invitationQueued: true };
  }
  const last = c.kind === 'end' ? (s.stripeSubscriptionId ? await periodEnd(s.stripeSubscriptionId, deps.stripe).catch(() => null) : s.paidUntil) : null;
  const emailed = await emailSponsor(
    s,
    'sponsor-change-request',
    (base) => ({
      ...base,
      kind: c.kind,
      newPlan: c.kind === 'plan' ? { tierName: tierInfo(c.tier).name, feeLabel: feeLabel(c.tier, c.cycle), applies: applies!.text, benefits: tierBenefits(c.tier) } : null,
      lastDay: last ? longDate(lastDay(last)) : null,
      message,
      url,
    }),
    { ...deps, key: `sponsor-change-request:${s.id}:${c.kind === 'end' ? 'end' : `${c.tier}-${c.cycle}`}:${today(deps)}` },
  );
  await deps.store.log(s.id, 'change_suggested', actor, c.kind === 'end' ? { kind: 'end' } : { kind: 'plan', tier: c.tier, cycle: c.cycle });
  await note(`:memo: Change sent to ${who(s)} to confirm: ${c.kind === 'plan' ? planLabel(c) : 'end the sponsorship'}.`, deps);
  return { url, emailed };
}

/* ------------------------------------------------------------------ payments outside Stripe */

export interface RecordedPayment {
  /** The first day not paid for (YYYY-MM-DD). */
  paidUntil: string;
  /** CHF, if noted. */
  amount: number | null;
  /** Their bank reference, if any. */
  reference: string | null;
}

/**
 * A payment received outside Stripe (a bank transfer against our own invoice). Only for
 * sponsorships paid that way or not started yet; card sponsorships are paid in Stripe. Moves paid
 * through on, starts a sponsorship that had not started, emails the sponsor a confirmation.
 */
export async function recordPayment(
  s: Sponsor,
  p: RecordedPayment,
  actor: Actor,
  deps: LifecycleDeps,
): Promise<{ sponsor: Sponsor; alreadyRecorded: boolean; confirmationTo: string[] }> {
  const events = await deps.store.events(s.id);
  const offerStart = events.findLastIndex((e) => e.fromStatus === 'ended' && e.toStatus === 'pending');
  const onDate = events.slice(offerStart + 1).filter((e) => e.payload.paidUntil === p.paidUntil);
  const completed = onDate.findLast((e) => e.type === 'payment_recorded');
  const sameTransfer = (payload: Record<string, unknown>) => (payload.amount ?? null) === p.amount && (payload.reference ?? null) === p.reference;
  if (completed) {
    if (!sameTransfer(completed.payload)) throw new SponsorshipError('A transfer with different details was recorded for this date. Check the payment history.', 409, 'paidUntil');
    return { sponsor: s, alreadyRecorded: true, confirmationTo: [] };
  }
  if (s.status === 'ended' || s.status === 'ending') throw new SponsorshipError('This sponsorship has ended or is ending; record nothing more.', 409, 'paidUntil');
  if (s.stripeSubscriptionId) throw new SponsorshipError('This sponsorship pays by card in Stripe. See the payment there.', 409, 'paidUntil');
  const recording = onDate.findLast((e) => e.type === 'payment_recording');
  const resume = s.paidUntil === p.paidUntil && !!recording;
  if (resume && 'amount' in recording.payload && !sameTransfer(recording.payload))
    throw new SponsorshipError('A transfer with different details is being recorded for this date. Check the payment history.', 409, 'paidUntil');
  if (!resume) {
    if (s.paidUntil && p.paidUntil <= s.paidUntil) throw new SponsorshipError(`It is already paid through ${longDate(lastDay(s.paidUntil))}. Give a later date.`, 400, 'paidUntil');
    if (p.paidUntil <= today(deps)) throw new SponsorshipError('Give today or a later day.', 400, 'paidUntil');
  }
  await closeCheckout(s, deps.store, deps.stripe);
  await closePaymentLink(s, deps.store, deps.stripe);
  await endOffer(s, deps);
  if (!resume) await deps.store.log(s.id, 'payment_recording', actor, { ...p });
  let updated = resume ? s : await deps.store.update(s.id, { paidUntil: p.paidUntil, paymentMode: 'manual', ...(s.startedAt ? {} : { startedAt: today(deps) }) }, actor);
  if (updated.status === 'pending' || updated.status === 'past_due')
    updated = await deps.store.transition(s.id, { from: updated.status, to: 'active', actor, payload: { recorded: true } });
  await closeCheckout(updated, deps.store, deps.stripe);
  await closePaymentLink(updated, deps.store, deps.stripe);
  await endOffer(updated, deps);
  const paidThrough = longDate(lastDay(p.paidUntil));
  const key = `sponsor-payment-recorded:${s.id}:${p.paidUntil}`;
  const to = (await recipients(deps.store, s.id, 'billing')).map((c) => c.email);
  // The receipt and the note are written with the mark that the payment is recorded: a failure
  // before or in this write is resumed by the same form again, and nothing after it can lose them.
  await deps.store.queueNotices(
    s.id,
    [
      ...(to.length ? [emailNotice(key, 'sponsor-payment-recorded', { amount: p.amount ? chf(p.amount) : null, paidThrough, reference: p.reference }, 'billing')] : []),
      slackNotice(
        `${key}:slack`,
        `:moneybag: Payment recorded for ${who(updated)}${p.amount ? `: ${chf(p.amount)}` : ''}, paid through ${paidThrough}. ${to.length ? 'They are emailed a confirmation.' : 'No confirmation: they have no billing or primary contact.'}`,
      ),
    ],
    {
      type: 'payment_recorded',
      actor,
      payload: { ...p },
    },
  );
  await deliver(s, deps);
  return { sponsor: updated, alreadyRecorded: false, confirmationTo: to };
}

/* ------------------------------------------------------------------ one-time bundles */

/**
 * The meetups (and the price per meetup, null = list price, with what ZurichJS set when the price
 * covers Stripe's fee) of a one-time sponsorship, set by the
 * board: a bundle, or moving it when a meetup is cancelled. Not started yet: any open payment page
 * is closed, so the next one has the new total. Running: paid through follows the last meetup.
 */
export async function setBundle(
  s: Sponsor,
  meetups: SponsorMeetup[],
  price: Pick<Sponsor, 'pricePerMeetup' | 'netPerMeetup'>,
  actor: Actor,
  deps: LifecycleDeps,
): Promise<Sponsor> {
  if (s.cycle !== 'once') throw new SponsorshipError('Only a one-time sponsorship has meetups.');
  if (s.status === 'ended') throw new SponsorshipError('This sponsorship has ended.');
  if (!meetups.length) throw new SponsorshipError('Choose at least one meetup.', 400, 'eventIds');
  const before = await deps.store.meetups(s.id);
  const newPrice = price.pricePerMeetup !== s.pricePerMeetup || price.netPerMeetup !== s.netPerMeetup;
  const priceChanged = newPrice || before.length !== meetups.length;
  if (priceChanged && s.status !== 'pending') throw new SponsorshipError('It is paid already: only the meetups can move, not the price or the number of meetups.', 409, 'eventIds');
  // Not started yet: the open payment pages close first, so a failure saves nothing and never leaves
  // a page payable at the old total.
  if (s.status === 'pending') {
    await closeCheckout(s, deps.store, deps.stripe);
    await closePaymentLink(s, deps.store, deps.stripe);
    // The offer was for the old bundle: withdrawn, so the sponsor is never sent to a link that is off.
    await endOffer(s, deps);
  }
  // The price first: a price that is refused (FeeTwice) leaves the meetups as they were.
  if (newPrice) await deps.store.update(s.id, { pricePerMeetup: price.pricePerMeetup, netPerMeetup: price.netPerMeetup }, actor);
  await deps.store.setMeetups(s.id, meetups, actor);
  const updated = await deps.store.update(s.id, s.status === 'pending' ? {} : { paidUntil: afterLastMeetup(meetups) }, actor);
  await note(
    `:calendar: ${who(s)} now covers ${meetups.map((m) => slackText(meetupLabel(m))).join('; ')}${s.status === 'pending' ? ` at ${sponsorFee(updated, meetups)}` : ''}.`,
    deps,
  );
  return updated;
}
