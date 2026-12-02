/**
 * The board's side of sponsorships (/admin/sponsors, API under /api/membership/admin/sponsors,
 * behind the same ADMIN_PASSWORD session as memberships: the cookie is scoped to
 * /api/membership/admin, so the sponsor admin API lives there too).
 *
 *   invite      a company to sponsor: `pending`, with the plan agreed; the contact is emailed
 *               to sign (unless a contract is attached) and pay by card
 *   import      an existing sponsorship paid outside Stripe: `active`, paid by bank transfer
 *               through a date; the contact is emailed to take it over online
 *   bundle      a one-time sponsorship for several meetups at a price per meetup (or moved)
 *   contract    a contract signed outside the site, attached as a PDF (replaces signing online)
 *   link        a Stripe payment link for a one-time sponsorship with a contract on file
 *   record      a bank transfer received (sponsorships paid outside Stripe)
 *   suggest     email a change agreed in conversation; the sponsor confirms it on their page
 *   end         outright (terminated, or an invitation withdrawn); logged
 *   to do       what needs someone: see `attention`
 */
import {
  DuplicateContact,
  DuplicatePartner,
  PARTNER_ID,
  isCycle,
  isRunning,
  isTier,
  partnerIdFor,
  samePartnerName,
  type FeeStore,
  type Contact,
  type NewSponsor,
  type PartnerStore,
  type Sponsor,
  type SponsorMeetup,
  type SponsorStore,
  type SponsorSummary,
} from '@zurichjs/sponsorship';
import { siteOrigin } from './auth.ts';
import { adminPassword, isAdmin, sameOrigin } from './admin-auth.ts';
import { lastDay, longDate } from './dates.ts';
import { deadline, REQUEST_BUDGET_MS } from './deadline.ts';
import { fail, isEmail, text, type Env } from './http.ts';
import { MembershipUnavailable } from './membership-db.ts';
import type { MembershipSlack } from './membership-slack.ts';
import { afterLastMeetup, emailSponsor, meetupLabel, note, planLabel, slackText, sponsorFee, sponsorStore, who, zurichDay } from './sponsor.ts';
import { CHECK_DAY, PAID_BEFORE_START, PAID_OVER, STARTS_LATER, isRealDay, parseDetails, type Parsed } from './sponsor-input.ts';
import { SponsorshipError, type LifecycleDeps } from './sponsor-lifecycle.ts';
import { agreedPrice, parseAgreedAmount, type AgreedAmount } from './sponsor-price.ts';
import type { LogoStore } from './sponsor-logo.ts';
import { knownFailure, lifecycleDeps, type Meetup } from './sponsor-route.ts';
import { SPONSOR_POLICY, type SponsorPolicy } from './sponsor-policy.ts';
import { closeCheckout } from './sponsor-stripe.ts';
import { StripeUnavailable } from './stripe.ts';
import type { RaffleStore } from '@zurichjs/raffle';

export interface SponsorAdminDeps {
  env?: Env;
  store?: SponsorStore;
  fetch?: typeof fetch;
  slack?: MembershipSlack;
  log?: (m: string) => void;
  now?: number;
  logos?: LogoStore;
  meetups?: () => Promise<Meetup[]>;
  /** Tariffs and quotes (sponsor-fees.ts); the database by default. */
  fees?: FeeStore;
  /** Raffle add-ons (raffle.ts); the database by default. */
  raffles?: RaffleStore;
  /** Approved raffle and fee policies (sponsor-policy.ts). */
  policy?: SponsorPolicy;
}

export interface SponsorAdminCtx {
  env: Env;
  store: SponsorStore;
  origin: string;
  policy: SponsorPolicy;
  lifecycle: LifecycleDeps;
}

export const BOARD = { kind: 'board', id: 'admin' } as const;

export async function sponsorAdminRoute(request: Request, deps: SponsorAdminDeps, fn: (ctx: SponsorAdminCtx) => Promise<Response>, what: string): Promise<Response> {
  const env = deps.env ?? process.env;
  if (!adminPassword(env)) return fail(503, 'The admin area is not set up yet (ADMIN_PASSWORD).');
  if (!isAdmin(request, env, deps.now)) return fail(401, 'Sign in to the admin area.');
  if (request.method !== 'GET' && !sameOrigin(request)) return fail(403, 'Refused: the request did not come from this site.');
  try {
    const store = deps.store ?? sponsorStore(env);
    const origin = siteOrigin(env);
    const now = deps.now === undefined ? undefined : () => new Date(deps.now!);
    const policy = deps.policy ?? SPONSOR_POLICY;
    return await fn({
      env,
      store,
      origin,
      policy,
      lifecycle: lifecycleDeps(env, store, origin, { fetch: deadline(REQUEST_BUDGET_MS).fetch(deps.fetch), slack: deps.slack, log: deps.log, fees: deps.fees, now, policy }),
    });
  } catch (cause) {
    const known = knownFailure(cause);
    if (known) return known;
    if (cause instanceof MembershipUnavailable || cause instanceof StripeUnavailable) return fail(503, `Not configured: ${(cause as Error).message}`);
    console.error(`[sponsorship-admin] ${what} failed`, cause);
    if (request.method !== 'GET')
      return fail(502, 'The site could not confirm whether it saved this change. Reload the page and check before trying again.', { outcome: 'unknown' });
    return fail(502, `Could not ${what}. Try again; details are in the function log.`);
  }
}

const no = (error: string, field: string) => ({ ok: false as const, error, field });

export interface NewSponsorInput {
  mode: 'invite' | 'import';
  details: Pick<NewSponsor, 'companyName' | 'legalName' | 'billingAddress' | 'vatId' | 'website'>;
  contact: { name: string; email: string };
  tier: Sponsor['tier'];
  cycle: Sponsor['cycle'];
  /** One-time: the Sanity event ids of the meetups. */
  eventIds: string[];
  amount: AgreedAmount;
  /** Import: when it started, and the first day not paid for. */
  startedAt: string | null;
  paidUntil: string | null;
  notes: string | null;
  /** Their partner record: an existing id, 'new' (made from the company), or none. */
  partner: { id: string } | 'new' | null;
  /** The board means it: a second sponsorship for a partner with one that has not ended. */
  another: boolean;
  /** Our words in the email. */
  message: string | null;
  sendEmail: boolean;
}

export function parseNewSponsor(body: Record<string, unknown>): Parsed<NewSponsorInput> {
  const mode = body.mode === 'import' ? 'import' : body.mode === 'invite' || body.mode === undefined ? 'invite' : null;
  if (!mode) return no('Say how they pay.', 'mode');
  const details = parseDetails(body, true);
  if (!details.ok) return details;
  const name = text(body.contactName, 200);
  if (!name || /:\/\/|www\./i.test(name)) return no('Add the contact’s name.', 'contactName');
  const email = text(body.contactEmail, 254);
  if (!email || !isEmail(email)) return no('Add the contact’s email.', 'contactEmail');
  if (!isTier(body.tier)) return no('Choose a tier.', 'tier');
  if (!isCycle(body.cycle)) return no('Choose how often they pay.', 'cycle');
  const once = body.cycle === 'once';
  const eventIds = Array.isArray(body.eventIds) ? [...new Set(body.eventIds.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= 200))] : [];
  if (once && !eventIds.length) return no('Choose at least one meetup.', 'eventIds');
  const amount = parseAgreedAmount(body);
  if (!amount.ok) return amount;
  if (!once && (amount.value.amount !== null || amount.value.feePayer === 'sponsor')) return no('A custom price is only for one-time sponsorships.', 'pricePerMeetup');
  if (mode === 'import' && amount.value.feePayer === 'sponsor') return no('A bank transfer has no card fee.', 'feePayer');
  const startedAt = isRealDay(body.startedAt) ? body.startedAt : null;
  const paidUntil = isRealDay(body.paidUntil) ? body.paidUntil : null;
  if (body.startedAt && !startedAt) return no(CHECK_DAY, 'startedAt');
  if (body.paidUntil && !paidUntil) return no(CHECK_DAY, 'paidUntil');
  if (mode === 'import' && !startedAt) return no('Add the day it started.', 'startedAt');
  if (mode === 'import' && !once && !paidUntil) return no('Add the last day they paid for.', 'paidUntil');
  if (startedAt && paidUntil && paidUntil <= startedAt) return no(PAID_BEFORE_START, 'paidUntil');
  const notes = text(body.notes, 4000);
  if (notes === false) return no('Keep the notes under 4000 characters, without < or >.', 'notes');
  const message = text(body.message, 2000);
  if (message === false) return no('Keep the message under 2000 characters, without < or >.', 'message');
  const partnerId = typeof body.partnerId === 'string' ? body.partnerId.trim() : '';
  if (body.newPartner !== true && body.partnerId && !PARTNER_ID.test(partnerId)) return no('Choose a partner.', 'partnerId');
  return {
    ok: true,
    value: {
      mode,
      another: body.another === true,
      partner: body.newPartner === true ? 'new' : partnerId ? { id: partnerId } : null,
      details: {
        companyName: details.value.companyName!,
        legalName: details.value.legalName ?? null,
        billingAddress: details.value.billingAddress ?? null,
        vatId: details.value.vatId ?? null,
        website: details.value.website ?? null,
      },
      contact: { name, email: email.toLowerCase() },
      tier: body.tier,
      cycle: body.cycle,
      eventIds: once ? eventIds : [],
      amount: amount.value,
      startedAt,
      paidUntil,
      notes: notes ?? null,
      message: message ?? null,
      sendEmail: body.sendEmail !== false,
    },
  };
}

/** The meetups for these event ids, from the upcoming published ones. Refuses unknown or past ones. */
export async function resolveMeetups(eventIds: string[], meetups: () => Promise<Meetup[]>): Promise<SponsorMeetup[]> {
  const upcoming = await meetups();
  const out = eventIds.map((id) => upcoming.find((m) => m.id === id));
  if (out.some((m) => !m)) throw new SponsorshipError('A chosen meetup is not upcoming (or not published). Reload the list.', 400, 'eventIds');
  return out.map((m) => ({ eventId: m!.id, title: m!.title, date: m!.date }));
}

/**
 * Emails the invitation (not started), the "now online" note (imported, paid by bank transfer) or,
 * for a sponsorship that already runs, access to its page. `requestId` marks a resend the board
 * asked for: each click is its own email (a double click is still one), where the automatic
 * invitation is one per plan and day. `requested`: the sponsor asked for this person, and the email says so.
 */
export async function sendInvitation(
  s: Sponsor,
  contacts: Contact[],
  message: string | null,
  deps: LifecycleDeps,
  opts: { meetups?: SponsorMeetup[]; requestId?: string; requested?: boolean } = {},
): Promise<number> {
  const day = zurichDay(deps.now?.() ?? new Date());
  const existing = s.source === 'imported' && s.paymentMode === 'manual' && s.paidUntil && s.cycle !== 'once' ? longDate(lastDay(s.paidUntil)) : null;
  const access = isRunning(s.status) && !existing;
  const contractOnFile = (await deps.store.documents(s.id)).length > 0;
  const requested = opts.requested ? { privacyUrl: new URL('/policies/privacy-policy#sponsor-contacts', deps.origin).toString() } : undefined;
  return emailSponsor(s, 'sponsor-invite', (base) => ({ ...base, message, existingPaidThrough: existing, contractOnFile, access, requested }), {
    ...deps,
    contacts,
    meetups: opts.meetups,
    key: opts.requestId ? `sponsor-invite-resend:${s.id}:${opts.requestId}` : `sponsor-invite:${s.id}:${s.tier}-${s.cycle}:${day}`,
  });
}

/**
 * The partner record a new sponsorship links to. A record made here has no kind, so the site does
 * not list it until a sponsorship linked to it runs. A retry after a failure uses the same record,
 * and a company that already has another record is refused, so it never gets a second one.
 */
async function linkedPartner(input: NewSponsorInput, partners: () => PartnerStore): Promise<string | null> {
  if (!input.partner) return null;
  if (input.partner !== 'new') {
    if (!(await partners().get(input.partner.id))) throw new SponsorshipError('This partner does not exist. Choose another.', 400, 'partnerId');
    return input.partner.id;
  }
  // An id taken now would make the seed skip that partner's logo and details.
  const known = await partners().list();
  if (known.length === 0) throw new SponsorshipError('There are no partners to add to yet. Choose their partner later, under Details.', 400, 'partnerId');
  const same = known.filter((p) => samePartnerName(p.name, input.details.companyName));
  const made = same.find((p) => p.kinds.length === 0);
  if (same.length === 1 && made) return made.id;
  if (same.length) throw new SponsorshipError(`${same[0]!.name} is already a partner. Choose it from the list.`, 400, 'partnerId');
  const id = partnerIdFor(input.details.companyName);
  if (!PARTNER_ID.test(id)) throw new SponsorshipError('Add this company under Partners first: its name needs letters from A to Z or numbers.', 400, 'partnerId');
  try {
    await partners().create({
      id,
      name: input.details.companyName,
      url: input.details.website,
      kinds: [],
      tier: null,
      current: false,
      delisted: false,
      description: null,
      blurb: null,
      allowReferrer: false,
      logoBackground: null,
      logoKnockout: false,
      venueNames: [],
      supportedEvents: [],
    });
  } catch (cause) {
    if (!(cause instanceof DuplicatePartner)) throw cause;
    const had = await partners().get(id);
    if (had?.kinds.length !== 0 || !samePartnerName(had.name, input.details.companyName))
      throw new SponsorshipError(`${had?.name ?? input.details.companyName} is already a partner with a name like this. Choose it from the list.`, 400, 'partnerId');
  }
  return id;
}

/**
 * Invites or imports a sponsor. The sponsor, its contact, its meetups and its starting status are
 * one store write, so a failure leaves nothing behind and the same form can be sent again. The
 * email and the Slack note come after it and never turn a saved sponsor into an error.
 */
export async function createSponsor(
  input: NewSponsorInput,
  deps: LifecycleDeps,
  upcoming: () => Promise<Meetup[]>,
  partners: () => PartnerStore,
): Promise<{ result: 'created'; sponsor: Sponsor; contact: Contact; emailed: number } | { result: 'exists'; contact: Contact } | { result: 'open'; sponsor: Sponsor }> {
  const { store } = deps;
  const existing = await store.contactByEmail(input.contact.email);
  // A colleague-added contact nobody accepted does not block the board: it moves to the new sponsor.
  const claimable = !!existing && existing.addedBy === 'sponsor' && !existing.userId;
  if (existing && !claimable) return { result: 'exists', contact: existing };
  const meetups = input.cycle === 'once' ? await resolveMeetups(input.eventIds, upcoming) : [];
  const imported = input.mode === 'import';
  const today = zurichDay(deps.now?.() ?? new Date());
  const paidUntil = imported ? (input.cycle === 'once' ? afterLastMeetup(meetups) : input.paidUntil) : null;
  if (imported && input.startedAt && input.startedAt > today) throw new SponsorshipError(STARTS_LATER, 400, 'startedAt');
  // One that is over never ran here: it is a past sponsor (addPastSponsor). One saved while it ran was found above, by its contact.
  if (paidUntil && paidUntil <= today) throw new SponsorshipError(PAID_OVER, 400, input.cycle === 'once' ? 'eventIds' : 'paidUntil');
  const start = { source: imported ? 'imported' : 'invited', paymentMode: imported ? 'manual' : 'card' } as const;
  const price = await agreedPrice({ ...start, tier: input.tier }, meetups.length, input.amount, deps);
  const partnerId = await linkedPartner(input, partners);
  const open = partnerId && !input.another ? (await store.search({ limit: 5000 })).find((s) => s.partnerId === partnerId && s.status !== 'ended') : undefined;
  if (open) return { result: 'open', sponsor: open };
  let created: { sponsor: Sponsor; contact: Contact };
  try {
    created = await store.create(
      {
        ...input.details,
        tier: input.tier,
        cycle: input.cycle,
        ...start,
        status: imported ? 'active' : 'pending',
        startedAt: imported ? input.startedAt : null,
        paidUntil,
        ...price,
        notes: input.notes,
      },
      { email: input.contact.email, name: input.contact.name, role: 'primary', addedBy: 'board' },
      BOARD,
      { meetups, claimUnconfirmed: claimable, partnerId },
    );
  } catch (cause) {
    if (cause instanceof DuplicateContact) return { result: 'exists', contact: (await store.contactByEmail(input.contact.email))! };
    throw cause;
  }
  const { sponsor, contact } = created;
  let emailed = 0;
  try {
    if (input.sendEmail) emailed = await sendInvitation(sponsor, [contact], input.message, deps, { meetups });
  } catch (cause) {
    console.error(`[sponsorship-admin] invitation for ${sponsor.id} not sent`, cause);
  }
  await note(
    `:envelope: ${imported ? 'Existing sponsorship added' : 'Invited to sponsor'}: ${who(sponsor)}, ${sponsorFee(sponsor, meetups)}${
      meetups.length ? ` (${meetups.map((m) => slackText(meetupLabel(m))).join('; ')})` : ''
    }${imported && sponsor.paidUntil && sponsor.cycle !== 'once' ? `, paid through ${longDate(lastDay(sponsor.paidUntil))}` : ''}. ${emailed ? `${slackText(input.contact.name)} was emailed.` : 'No email sent.'}`,
    deps,
  );
  return { result: 'created', sponsor, contact, emailed };
}

/** The plan of an invitation nobody has paid yet, changed directly (no confirmation needed: they confirm by paying). */
export async function changeInvitedPlan(s: Sponsor, plan: { tier: Sponsor['tier']; cycle: Sponsor['cycle'] }, deps: LifecycleDeps): Promise<Sponsor> {
  if (s.status !== 'pending') throw new SponsorshipError('It has started: send them a change to confirm instead.');
  if (plan.cycle === 'once' && s.cycle !== 'once') throw new SponsorshipError('To make it one-time, withdraw this invitation and invite them for the meetups.', 400, 'cycle');
  if (s.cycle === 'once' && plan.cycle !== 'once') throw new SponsorshipError('To make it recurring, withdraw this invitation and invite them again.', 400, 'cycle');
  await closeCheckout(s, deps.store, deps.stripe);
  const updated = await deps.store.update(s.id, { tier: plan.tier, cycle: plan.cycle }, BOARD);
  await note(`:pencil2: Invitation to ${who(s)} changed to ${planLabel(updated)}.`, deps);
  return updated;
}

/* ------------------------------------------------------------------ what needs someone */

export type Attention =
  | 'payment_overdue'
  | 'manual_overdue'
  | 'manual_due_soon'
  | 'invite_waiting'
  | 'checkout_abandoned'
  | 'person_requested'
  | 'no_partner'
  | 'new_logo'
  | 'meetup_passed_unpaid';

export const ATTENTION_LABEL: Record<Attention, string> = {
  payment_overdue: 'Payment overdue',
  manual_overdue: 'Bank transfer overdue',
  manual_due_soon: 'Bank transfer due soon',
  invite_waiting: 'Invitation not answered',
  checkout_abandoned: 'Started online, not paid',
  person_requested: 'A person was requested',
  no_partner: 'No logo on the site',
  new_logo: 'New logo to check',
  meetup_passed_unpaid: 'Meetup passed, unpaid',
};

const days = (from: string, to: string) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);

/** What a sponsorship needs from the board today, most urgent first. */
export function attention(s: Sponsor, facts: Pick<SponsorSummary, 'meetups' | 'latestLogo' | 'openRequests'>, today: string): Attention[] {
  const out: Attention[] = [];
  if (s.status === 'past_due') out.push('payment_overdue');
  const manual = s.paymentMode === 'manual' && !s.stripeSubscriptionId && s.cycle !== 'once';
  if ((s.status === 'active' || s.status === 'past_due') && manual && s.paidUntil) {
    const left = days(today, s.paidUntil);
    if (left <= 0) out.push('manual_overdue');
    else if (left <= 30) out.push('manual_due_soon');
  }
  if (s.status === 'pending') {
    if (s.cycle === 'once' && facts.meetups.some((m) => m.date < today)) out.push('meetup_passed_unpaid');
    // A company that started on its own was never invited: there is no invitation to send again.
    if (days(s.createdAt.slice(0, 10), today) >= 7) out.push(s.source === 'self_serve' ? 'checkout_abandoned' : 'invite_waiting');
  }
  // Nobody can be added to an ended sponsorship.
  if (s.status !== 'ended' && facts.openRequests) out.push('person_requested');
  // Running without a partner record: the site lists them by name only, without a logo.
  if (isRunning(s.status) && !s.partnerId) out.push('no_partner');
  // A logo goes on the site only while the sponsorship runs.
  if (isRunning(s.status)) {
    const logo = facts.latestLogo;
    // A logo the board uploaded itself needs no reminder.
    if (logo && logo.uploadedBy !== 'board' && days(logo.uploadedAt.slice(0, 10), today) <= 14) out.push('new_logo');
  }
  return out;
}
