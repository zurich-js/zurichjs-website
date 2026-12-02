import { FeeTwice } from './fee-in-price.ts';
import { isRunning, checkTransition, TransitionError } from './state.ts';
import type {
  Actor,
  Agreement,
  Contact,
  ContactRequest,
  ContactRole,
  CoverageRow,
  EndedReason,
  LinkAttempt,
  Logo,
  NewContact,
  NewContactRequest,
  NewNotice,
  NewSponsor,
  Sponsor,
  SponsorDocument,
  SponsorEvent,
  SponsorMeetup,
  SponsorNotice,
  SponsorPatch,
  Status,
} from './types.ts';

export interface TransitionInput {
  /** The status the caller saw: a different one now is a `conflict` (double click, retried webhook). */
  from?: Status;
  to: Status;
  actor: Actor;
  reason?: EndedReason;
  /** With `to: 'ending'`: the first day without the sponsorship. */
  endsAt?: string | null;
  payload?: Record<string, unknown>;
  /** What the change owes, written with it (a key already queued is kept as it is). */
  notices?: NewNotice[];
}

/** Stripe links. A key that is present is written (null clears it); a missing key is kept. */
export interface StripeLinks {
  customerId?: string;
  subscriptionId?: string | null;
  checkoutSessionId?: string | null;
  paymentLinkId?: string | null;
  paymentLinkUrl?: string | null;
}

/** What `create` writes with the sponsor, in the same statement. */
export interface CreateOptions {
  /** One-time sponsorships: the meetups it covers. */
  meetups?: SponsorMeetup[];
  /**
   * The email belongs to a contact a colleague added elsewhere and nobody accepted: move that
   * contact here instead of refusing (the board inviting someone). Any other holder is a DuplicateContact.
   */
  claimUnconfirmed?: boolean;
  /** The partner record it is linked to; it must exist. */
  partnerId?: string | null;
}

/** Compare-and-set for `linkStripe`: the value the caller expects in the column now. */
export interface StripeExpect {
  paymentLinkId?: string | null;
  subscriptionId?: string | null;
  checkoutSessionId?: string | null;
  /** The status it must still have (a payment link is kept only while the sponsorship is unpaid). */
  status?: Status;
  /** A payment link attempt that must still be open; the same write marks it kept (beginLinkAttempt). */
  attempt?: string;
}

/** What the board's list shows next to a sponsor, read for many sponsors at once. */
export interface SponsorSummary {
  /** By date. */
  meetups: SponsorMeetup[];
  hasContract: boolean;
  /** The newest logo. */
  latestLogo: Logo | null;
  /** People the sponsor asked for that the board has not added or declined. */
  openRequests: number;
}

export type NewAgreement = Omit<Agreement, 'id' | 'sponsorId' | 'acceptedAt'>;
export type NewLogo = Pick<Logo, 'blobKey' | 'contentType' | 'bytes' | 'filename' | 'uploadedBy'>;
export type NewDocument = Pick<SponsorDocument, 'blobKey' | 'filename' | 'bytes' | 'signedOn' | 'uploadedBy'>;

/**
 * Where sponsors live: Postgres in functions (postgres.ts), memory in tests. Every
 * change writes its audit row in the same statement.
 */
export interface SponsorStore {
  get(id: string): Promise<Sponsor | null>;
  byStripeSubscription(id: string): Promise<Sponsor | null>;
  byPaymentLink(id: string): Promise<Sponsor | null>;
  byStripeCustomer(id: string): Promise<Sponsor | null>;
  /** Newest first; `q` matches the company or legal name only (never contact details). */
  search(filter: { q?: string; status?: Status; limit?: number }): Promise<Sponsor[]>;
  /** How many sponsorships there are in each status, over every row (statuses with none are left out). */
  statusCounts(): Promise<Partial<Record<Status, number>>>;
  /**
   * A sponsor with its first contact (and its meetups), all or nothing. Fails with DuplicateContact
   * when the email belongs to a sponsor already.
   */
  create(s: NewSponsor, contact: NewContact, actor: Actor, opts?: CreateOptions): Promise<{ sponsor: Sponsor; contact: Contact }>;
  update(id: string, patch: SponsorPatch, actor: Actor): Promise<Sponsor>;
  linkStripe(id: string, links: StripeLinks, actor: Actor): Promise<Sponsor>;
  /** `linkStripe` only while the `expect` columns still hold those values (two requests at once): null otherwise. */
  linkStripeIf(id: string, expect: StripeExpect, links: StripeLinks, actor: Actor): Promise<Sponsor | null>;
  transition(id: string, input: TransitionInput): Promise<Sponsor>;

  /** The meetups the sponsorship covers now, by date (rows taken off are left out). */
  meetups(sponsorId: string): Promise<SponsorMeetup[]>;
  pendingMeetupRebuilds(): Promise<string[]>;
  acknowledgeMeetupRebuilds(versions: string[]): Promise<void>;
  /** Meetups, contract on file, newest logo and open requests for each id (every id gets an entry). Postgres: at most four queries. */
  summaries(sponsorIds: string[]): Promise<Map<string, SponsorSummary>>;
  /** Those that were active at some time, whatever they are now. Postgres: at most one query. */
  everRan(sponsorIds: string[]): Promise<Set<string>>;
  /**
   * Makes the covered meetups exactly `meetups` (the board moves or bundles them; a sponsor picks
   * one). Meetups not in the list are taken off, not deleted.
   */
  setMeetups(sponsorId: string, meetups: SponsorMeetup[], actor: Actor): Promise<SponsorMeetup[]>;
  /** Every coverage row, taken-off ones included, by date. */
  coverage(sponsorId: string): Promise<CoverageRow[]>;
  /** Confirms one covered meetup (again, if it had been taken off). Returns the rows covered now. */
  cover(sponsorId: string, meetup: SponsorMeetup, actor: Actor): Promise<SponsorMeetup[]>;
  /** Takes one meetup off; its row stays, with when and by whom. Returns the rows covered now. */
  uncover(sponsorId: string, eventId: string, actor: Actor): Promise<SponsorMeetup[]>;

  contacts(sponsorId: string): Promise<Contact[]>;
  contactByUser(userId: string): Promise<Contact | null>;
  contactByEmail(email: string): Promise<Contact | null>;
  /** Resolves the sponsor's open request for this email in the same step. */
  addContact(sponsorId: string, c: NewContact, actor: Actor): Promise<Contact>;
  /** Links a contact to the account that signed in with its email. */
  linkContact(contactId: string, userId: string): Promise<Contact>;
  /**
   * Removes a contact, never the sponsor's last one or its last confirmed primary contact (who gets
   * payment emails when there is no billing contact): ContactRequired then. Checked and removed in
   * one step, so two removals at once cannot both pass.
   */
  removeContact(contactId: string, actor: Actor): Promise<void>;

  /** False when the sponsor has an open request for this email: that one is kept as it is. */
  requestContact(sponsorId: string, r: NewContactRequest, actor: Actor): Promise<boolean>;
  /** Oldest first. */
  openContactRequests(sponsorId: string): Promise<ContactRequest[]>;
  /**
   * Adds the requested person as a contact and resolves the request, in one step. `added` is false
   * when they were a contact of this sponsor already (a double click, or they had access before).
   * Fails with DuplicateContact, the request still open, when the email belongs to another sponsor;
   * with a TransitionError when the request was declined, or the person added was removed since.
   */
  fulfilContactRequest(sponsorId: string, requestId: string, role: ContactRole, actor: Actor): Promise<{ contact: Contact; added: boolean }>;
  /** Declining again changes nothing; a TransitionError when the person was added. */
  declineContactRequest(sponsorId: string, requestId: string, actor: Actor): Promise<void>;
  /** Deletes up to `limit` requests answered before `before`, or still open on a sponsorship that ended before it. How many. */
  deleteContactRequests(before: Date, limit: number): Promise<number>;

  /** With `notices`: what the signature owes (its signed copy), written in the same step from the saved agreement. */
  acceptAgreement(sponsorId: string, a: NewAgreement, actor: Actor, notices?: (saved: Agreement) => NewNotice[]): Promise<Agreement>;
  /** Newest first. */
  agreements(sponsorId: string): Promise<Agreement[]>;

  addLogo(sponsorId: string, logo: NewLogo, actor: Actor): Promise<Logo>;
  getLogo(id: string): Promise<Logo | null>;
  /** Newest first. */
  logos(sponsorId: string): Promise<Logo[]>;

  addDocument(sponsorId: string, doc: NewDocument, actor: Actor): Promise<SponsorDocument>;
  getDocument(id: string): Promise<SponsorDocument | null>;
  /** Newest first. */
  documents(sponsorId: string): Promise<SponsorDocument[]>;

  /**
   * Queues notices; a key already queued is kept as it is. Returns how many were new. With
   * `event`, that audit row is appended in the same write: the step it marks done (a payment
   * recorded) and what it owes are saved together. Replaying the same notice keys skips the event.
   */
  queueNotices(sponsorId: string, notices: NewNotice[], event?: { type: string; actor: Actor; payload?: Record<string, unknown> }): Promise<number>;
  /** The notice with this key, sent or not. */
  notice(key: string): Promise<SponsorNotice | null>;
  /**
   * Unsent notices, oldest first (of one sponsor, or all), claimed for the caller: another sender
   * does not get them until they are done or the claim is five minutes old.
   */
  claimNotices(filter: { sponsorId?: string; limit: number }): Promise<SponsorNotice[]>;
  /** Sent; or, with an error, released for a later try. */
  noticeDone(id: string, error?: string): Promise<void>;
  /** Persist the request before its first POST. */
  beginLinkAttempt(sponsorId: string, request: string, key?: string): Promise<LinkAttempt>;
  /** Stripe answered with this link. It becomes the sponsor's with `linkStripeIf(…, { attempt: key }, …)`. */
  linkAttemptCreated(key: string, linkId: string): Promise<void>;
  /** Marks a link that was not kept for switching off (`closing`). False once it is kept or closed. */
  claimLinkCleanup(key: string, linkId?: string): Promise<boolean>;
  /** Stripe confirmed the link is off. */
  linkAttemptClosed(key: string): Promise<void>;
  /** Attempts still open or closing, least recently attempted first. */
  unsettledLinkAttempts(filter: { sponsorId?: string; limit: number }): Promise<LinkAttempt[]>;

  stripeEventSeen(eventId: string): Promise<boolean>;
  markStripeEvent(eventId: string, type: string): Promise<void>;
  /** Oldest first. */
  events(sponsorId: string): Promise<SponsorEvent[]>;
  /** Appends a note to the audit log (e.g. a payment the board recorded, a change link sent). */
  log(sponsorId: string, type: string, actor: Actor, payload?: Record<string, unknown>): Promise<void>;
  /** Accept and apply a payment against the locked current offer, including its notices. */
  paidInvoice(sponsorId: string, p: PaidInvoice, actor: Actor, opts: { clearOverdue: boolean }): Promise<Sponsor>;
  /**
   * A failed or unconfirmed payment for `invoice` of `subscriptionId`, in one step: nothing when
   * the invoice was paid (`paymentEvidence`), the subscription is not the sponsorship's, or it is
   * not running; otherwise active becomes past_due and the notices are written with it.
   */
  overdueInvoice(
    sponsorId: string,
    p: { invoice: string; subscriptionId: string | null; payload: Record<string, unknown> },
    actor: Actor,
    notices: NewNotice[],
  ): Promise<{ sponsor: Sponsor; outcome: 'paid' | 'stale' | 'not_running' | 'overdue' }>;
}

/** A payment for this invoice was recorded: the event is the payment itself, or the activation it made. Never the overdue mark. */
export const paymentEvidence = (e: Pick<SponsorEvent, 'type' | 'toStatus' | 'payload'>, invoice: string) =>
  (e.type === 'invoice_paid' || (e.type === 'status_changed' && e.toStatus === 'active')) && e.payload.invoice === invoice;

export interface PaidInvoice {
  invoice: string;
  subscriptionId: string;
  offerId: string;
  created?: number;
  term?: {
    start: string;
    end: string;
    plan: Pick<Sponsor, 'tier' | 'cycle'> | null;
    welcome: NewNotice[];
    renewal: NewNotice;
  };
}

export const currentOfferId = (id: string, events: SponsorEvent[]) =>
  events.findLast((e) => e.type === 'status_changed' && e.fromStatus === 'ended' && e.toStatus === 'pending')?.id ?? id;

export function settleInvoice(s: Sponsor, events: SponsorEvent[], p: PaidInvoice, clearOverdue: boolean) {
  if (s.status === 'ended' || s.cycle === 'once' || p.offerId !== currentOfferId(s.id, events)) return null;
  if (s.stripeSubscriptionId && s.stripeSubscriptionId !== p.subscriptionId) return null;
  const restarted = events.findLastIndex((e) => e.fromStatus === 'ended' && e.toStatus === 'pending');
  if (events.some((e, index) => e.payload.subscriptionId === p.subscriptionId && (e.type === 'stripe_linked' || e.type === 'invoice_paid') && index < restarted)) return null;
  const term = p.term;
  const activate = s.status === 'pending' && !!term;
  const status = activate || (s.status === 'past_due' && clearOverdue) ? 'active' : s.status;
  const sponsor: Sponsor = {
    ...s,
    status,
    ...(term && {
      ...term.plan,
      paymentMode: 'card',
      stripeSubscriptionId: p.subscriptionId,
      checkoutSessionId: s.stripeSubscriptionId ? s.checkoutSessionId : null,
      startedAt: s.startedAt ?? term.start,
      paidUntil: s.paidUntil && s.paidUntil > term.end ? s.paidUntil : term.end,
    }),
  };
  const wasActivation = events.some((e) => e.type === 'status_changed' && e.fromStatus === 'pending' && e.toStatus === 'active' && e.payload.invoice === p.invoice);
  const notices = !term ? [] : activate ? term.welcome : wasActivation ? [] : [term.renewal];
  return { sponsor, notices };
}

/** Statuses in which a failed card payment marks the sponsorship overdue or adds a notice. */
const RUNNING_FOR_INVOICES: Status[] = ['active', 'past_due', 'ending'];

export class DuplicateContact extends Error {
  constructor(email: string) {
    super(`${email} is already a contact of a sponsor.`);
    this.name = 'DuplicateContact';
  }
}

/** Confirmed: added by the board or the sponsor's own sign-up, or a colleague's invitation accepted. Only they get emails. */
export const confirmedContact = (c: Pick<Contact, 'addedBy' | 'userId'>) => c.addedBy !== 'sponsor' || !!c.userId;

/** Why a contact cannot be removed, from the contacts the sponsor would have left. */
export function contactRequired(gone: Contact, rest: Contact[]): ContactRequired | null {
  if (!rest.length) return new ContactRequired('last_contact');
  if (gone.role === 'primary' && confirmedContact(gone) && !rest.some((c) => c.role === 'primary' && confirmedContact(c))) return new ContactRequired('last_primary');
  return null;
}

export class ContactRequired extends Error {
  readonly reason: 'last_contact' | 'last_primary';
  constructor(reason: 'last_contact' | 'last_primary') {
    super(reason === 'last_contact' ? 'A sponsor needs at least one contact.' : 'A sponsor needs a confirmed primary contact.');
    this.name = 'ContactRequired';
    this.reason = reason;
  }
}

export class NotFound extends Error {
  constructor(what: string) {
    super(`No ${what}.`);
    this.name = 'NotFound';
  }
}

export const normaliseEmail = (email: string) => email.trim().toLowerCase();

const conflict = () => new TransitionError('The sponsorship changed in the meantime. Look again.', 'conflict');

/** Status columns as `transition` writes them, shared by both stores. */
export function transitionFields(s: Sponsor, to: Status, endedReason: EndedReason | null, endsAt: string | null | undefined, nowIso: string) {
  return {
    status: to,
    endedReason,
    endRequestedAt: to === 'ending' ? nowIso : to === 'ended' ? s.endRequestedAt : null,
    endsAt: to === 'ending' ? (endsAt ?? null) : to === 'ended' ? s.endsAt : null,
  };
}

/** The audit row of a field change: which fields, and the value of one whose history is a yes or no. */
export const updatePayload = (patch: SponsorPatch) => ({
  fields: Object.entries(patch)
    .filter(([, v]) => v !== undefined)
    .map(([k]) => k),
  ...(patch.rafflesEnabled === undefined ? {} : { rafflesEnabled: patch.rafflesEnabled }),
});

/** Why a request cannot be answered any more, shared by both stores. */
const REQUEST_ANSWERED = {
  added: 'This person was added already.',
  removed: 'This person was added and has been removed since. Use Add a contact.',
  declined: 'This request was declined already.',
} as const;
export const requestAnswered = (how: keyof typeof REQUEST_ANSWERED) => new TransitionError(REQUEST_ANSWERED[how], 'conflict');

const plain = ({ eventId, title, date }: SponsorMeetup): SponsorMeetup => ({ eventId, title, date });

const STRIPE_FIELD = {
  customerId: 'stripeCustomerId',
  subscriptionId: 'stripeSubscriptionId',
  checkoutSessionId: 'checkoutSessionId',
  paymentLinkId: 'paymentLinkId',
  paymentLinkUrl: 'paymentLinkUrl',
} as const satisfies Record<keyof StripeLinks, keyof Sponsor>;

const byDate = (a: SponsorMeetup, b: SponsorMeetup) => a.date.localeCompare(b.date) || a.eventId.localeCompare(b.eventId);

/** In-memory store with the same rules as the database. */
/**
 * As the database keeps `netPerMeetup` (the trigger and the check of the migration net_per_meetup): it
 * goes when its price changes without it, or the sponsorship is no longer one-time and paid by card.
 * `set`: this write says what the net is, for the price it has then.
 */
function withNetChecked(before: Sponsor | null, s: Sponsor, set: boolean): Sponsor {
  if (s.netPerMeetup === null) return s;
  const newPrice = before?.pricePerMeetup !== s.pricePerMeetup;
  const fits = s.cycle === 'once' && s.paymentMode === 'card';
  const untouched = before?.netPerMeetup === s.netPerMeetup && !(set && newPrice);
  if (untouched && (newPrice || !fits)) return { ...s, netPerMeetup: null };
  if (!fits || s.source === 'self_serve' || s.pricePerMeetup === null || s.netPerMeetup < 1 || s.netPerMeetup > s.pricePerMeetup)
    throw new Error('netPerMeetup does not fit the price.');
  return s;
}

export function memoryStore(
  opts: { now?: () => Date; /** The fee store of the same memory, for the rule both keep (FeeTwice). */ fees?: () => { passesFeeOn(sponsorId: string): boolean } } = {},
): SponsorStore & { all(): Sponsor[] } {
  const now = () => (opts.now ?? (() => new Date()))().toISOString();
  let n = 0;
  const id = (p: string) => `${p}_${++n}`;
  const sponsors = new Map<string, Sponsor>();
  const coverage = new Map<string, Map<string, CoverageRow>>();
  const contacts = new Map<string, Contact>();
  const contactRequests = new Map<string, ContactRequest>();
  const agreements: Agreement[] = [];
  const logos = new Map<string, Logo>();
  const documents = new Map<string, SponsorDocument>();
  const log: SponsorEvent[] = [];
  const stripeEvents = new Set<string>();
  const notices: (SponsorNotice & { claimedAt: string | null })[] = [];
  const queue = (sponsorId: string, list: NewNotice[] = []) => {
    let added = 0;
    for (const x of list) {
      if (notices.some((y) => y.key === x.key)) continue;
      notices.push({ id: `n_${notices.length + 1}`, sponsorId, key: x.key, body: x.body, createdAt: now(), sentAt: null, attempts: 0, lastError: null, claimedAt: null });
      added++;
    }
    return added;
  };
  const CLAIM_MS = 5 * 60_000;
  const linkAttempts: LinkAttempt[] = [];
  const attempt = (key: string) => {
    const a = linkAttempts.find((x) => x.key === key);
    if (!a) throw new NotFound('payment link attempt');
    return a;
  };

  const record = (sponsorId: string, type: string, actor: Actor, extra: Partial<SponsorEvent> = {}) =>
    log.push({ id: `e_${log.length + 1}`, sponsorId, type, fromStatus: null, toStatus: null, actor, payload: {}, at: now(), ...extra });
  const must = (sid: string) => {
    const s = sponsors.get(sid);
    if (!s) throw new NotFound('sponsor');
    return s;
  };
  const save = (s: Sponsor) => {
    const saved = { ...s, updatedAt: now() };
    sponsors.set(s.id, saved);
    return { ...saved };
  };
  const emailTaken = (email: string) => [...contacts.values()].some((c) => c.email === email);
  const findBy = async (pred: (s: Sponsor) => boolean) => {
    const s = [...sponsors.values()].find(pred);
    return s ? { ...s } : null;
  };
  const rowsOf = (sid: string) => {
    if (!coverage.has(sid)) coverage.set(sid, new Map());
    return coverage.get(sid)!;
  };
  const covered = (sid: string) =>
    [...rowsOf(sid).values()]
      .filter((r) => !r.removedAt)
      .map(plain)
      .sort(byDate);
  /** Adds or refreshes a row; a row taken off is confirmed again by this actor. */
  const put = (rows: Map<string, CoverageRow>, m: SponsorMeetup, actor: Actor) => {
    const r = rows.get(m.eventId);
    const fresh = !r || r.removedAt;
    rows.set(m.eventId, { ...m, confirmedAt: fresh ? now() : r.confirmedAt, confirmedBy: fresh ? actor.kind : r.confirmedBy, removedAt: null, removedBy: null });
  };

  const openRequests = (sid: string) => [...contactRequests.values()].filter((r) => r.sponsorId === sid && r.status === 'open');
  const resolveRequest = (r: ContactRequest, status: 'added' | 'declined', actor: Actor) => contactRequests.set(r.id, { ...r, status, resolvedAt: now(), resolvedBy: actor.kind });
  const requestOf = (sid: string, rid: string) => {
    const r = contactRequests.get(rid);
    if (!r || r.sponsorId !== sid) throw new NotFound('request');
    return r;
  };
  const insertContact = (sid: string, c: NewContact, actor: Actor): Contact => {
    const email = normaliseEmail(c.email);
    if (emailTaken(email)) throw new DuplicateContact(email);
    const contact: Contact = { id: id('c'), sponsorId: sid, email, name: c.name, role: c.role, userId: null, addedBy: c.addedBy ?? 'board', createdAt: now() };
    contacts.set(contact.id, contact);
    for (const r of openRequests(sid).filter((x) => x.email === email)) resolveRequest(r, 'added', actor);
    record(sid, 'contact_added', actor, { payload: { contactId: contact.id, role: c.role, addedBy: contact.addedBy } });
    return { ...contact };
  };

  const linkStripe = (s: Sponsor, links: StripeLinks, actor: Actor) => {
    record(s.id, 'stripe_linked', actor, { payload: { ...links } });
    const set = Object.fromEntries(
      Object.entries(links)
        .filter(([, v]) => v !== undefined)
        .map(([k, v]) => [STRIPE_FIELD[k as keyof StripeLinks], v]),
    );
    return save({ ...s, ...set });
  };
  return {
    all: () => [...sponsors.values()].map((s) => ({ ...s })),
    get: async (sid) => (sponsors.has(sid) ? { ...sponsors.get(sid)! } : null),
    byStripeSubscription: (sub) => findBy((x) => x.stripeSubscriptionId === sub),
    byPaymentLink: (pl) => findBy((x) => x.paymentLinkId === pl),
    byStripeCustomer: (cus) => findBy((x) => x.stripeCustomerId === cus),
    search: async ({ q, status, limit = 200 }) => {
      const needle = q?.trim().toLowerCase();
      return [...sponsors.values()]
        .filter((s) => (!status || s.status === status) && (!needle || [s.companyName, s.legalName ?? ''].some((v) => v.toLowerCase().includes(needle))))
        .reverse()
        .slice(0, limit)
        .map((s) => ({ ...s }));
    },
    statusCounts: async () => {
      const counts: Partial<Record<Status, number>> = {};
      for (const s of sponsors.values()) counts[s.status] = (counts[s.status] ?? 0) + 1;
      return counts;
    },
    async create(input, c, actor, opts = {}) {
      const email = normaliseEmail(c.email);
      const held = [...contacts.values()].find((x) => x.email === email);
      const movable = !!opts.claimUnconfirmed && !!held && held.addedBy === 'sponsor' && !held.userId;
      if (held && !movable) throw new DuplicateContact(email);
      const at = now();
      const s: Sponsor = {
        ...input,
        netPerMeetup: input.netPerMeetup ?? null,
        id: id('s'),
        endedReason: null,
        partnerId: opts.partnerId ?? null,
        stripeCustomerId: null,
        stripeSubscriptionId: null,
        meetupRebuildId: null,
        rafflesEnabled: false,
        checkoutSessionId: null,
        paymentLinkId: null,
        paymentLinkUrl: null,
        endRequestedAt: null,
        endsAt: null,
        createdAt: at,
        updatedAt: at,
      };
      withNetChecked(null, s, true);
      sponsors.set(s.id, s);
      const contact: Contact = movable
        ? { ...held!, sponsorId: s.id, name: c.name, role: c.role, addedBy: c.addedBy ?? 'board' }
        : { id: id('c'), sponsorId: s.id, email, name: c.name, role: c.role, userId: null, addedBy: c.addedBy ?? 'board', createdAt: at };
      contacts.set(contact.id, contact);
      record(s.id, 'created', actor, { toStatus: s.status, payload: { source: s.source } });
      if (movable) record(held!.sponsorId, 'contact_removed', actor, { payload: { contactId: held!.id, movedTo: s.id } });
      const list = [...new Map((opts.meetups ?? []).map((m) => [m.eventId, { ...m }])).values()].sort(byDate);
      if (list.length) {
        for (const meetup of list) put(rowsOf(s.id), meetup, actor);
        if (s.cycle === 'once' && isRunning(s.status)) s.meetupRebuildId = crypto.randomUUID();
        record(s.id, 'meetups_set', actor, { payload: { events: list.map((m) => m.eventId) } });
      }
      return { sponsor: { ...s }, contact: { ...contact } };
    },
    async update(sid, patch, actor) {
      const s = must(sid);
      if (!Object.keys(patch).length) return { ...s };
      const next = withNetChecked(s, { ...s, ...patch }, patch.netPerMeetup !== undefined);
      const netSet = next.netPerMeetup !== null && (next.netPerMeetup !== s.netPerMeetup || next.pricePerMeetup !== s.pricePerMeetup);
      if (netSet && opts.fees?.().passesFeeOn(sid)) throw new FeeTwice('price');
      record(sid, 'updated', actor, { payload: updatePayload(patch) });
      return save(next);
    },
    linkStripe: async (sid, links, actor) => linkStripe(must(sid), links, actor),
    async linkStripeIf(sid, { attempt: key, ...expect }, links, actor) {
      const s = must(sid);
      if ((Object.keys(expect) as (keyof typeof expect)[]).some((k) => expect[k] !== undefined && s[k === 'subscriptionId' ? 'stripeSubscriptionId' : k] !== expect[k]))
        return null;
      const a = key === undefined ? null : attempt(key);
      if (a && (a.state !== 'open' || a.sponsorId !== sid)) return null;
      if (a) Object.assign(a, { state: 'kept', linkId: links.paymentLinkId ?? a.linkId });
      return linkStripe(s, links, actor);
    },
    async transition(sid, input) {
      const s = must(sid);
      if (input.from && s.status !== input.from) throw conflict();
      const t = checkTransition(s, input.to, input.actor.kind, input.reason);
      record(sid, 'status_changed', input.actor, {
        fromStatus: t.from,
        toStatus: t.to,
        payload: { ...input.payload, ...(t.endedReason ? { reason: t.endedReason } : {}), ...(input.endsAt ? { endsAt: input.endsAt } : {}) },
      });
      queue(sid, input.notices);
      return save({ ...s, ...transitionFields(s, t.to, t.endedReason, input.endsAt, now()) });
    },
    pendingMeetupRebuilds: async () => [...sponsors.values()].flatMap((s) => (s.meetupRebuildId ? [s.meetupRebuildId] : [])),
    async acknowledgeMeetupRebuilds(versions) {
      const pending = new Set(versions);
      for (const s of sponsors.values()) if (s.meetupRebuildId && pending.has(s.meetupRebuildId)) s.meetupRebuildId = null;
    },
    meetups: async (sid) => covered(sid),
    summaries: async (ids) =>
      new Map(
        ids.map((sid) => {
          const latestLogo = [...logos.values()].findLast((l) => l.sponsorId === sid);
          return [
            sid,
            {
              meetups: covered(sid),
              hasContract: [...documents.values()].some((d) => d.sponsorId === sid),
              latestLogo: latestLogo ? { ...latestLogo } : null,
              openRequests: openRequests(sid).length,
            },
          ];
        }),
      ),
    everRan: async (ids) => new Set(ids.filter((sid) => log.some((e) => e.sponsorId === sid && e.toStatus === 'active'))),
    async setMeetups(sid, list, actor) {
      const s = must(sid);
      const old = new Set(covered(sid).map((m) => m.eventId));
      const unique = [...new Map(list.map((m) => [m.eventId, plain(m)])).values()];
      if (s.cycle === 'once' && isRunning(s.status) && (unique.length !== old.size || unique.some((m) => !old.has(m.eventId)))) s.meetupRebuildId = crypto.randomUUID();
      const rows = rowsOf(sid);
      for (const r of rows.values()) if (!r.removedAt && !unique.some((m) => m.eventId === r.eventId)) rows.set(r.eventId, { ...r, removedAt: now(), removedBy: actor.kind });
      for (const m of unique) put(rows, m, actor);
      record(sid, 'meetups_set', actor, { payload: { events: unique.sort(byDate).map((m) => m.eventId) } });
      return covered(sid);
    },
    coverage: async (sid) => [...rowsOf(sid).values()].sort(byDate).map((r) => ({ ...r })),
    async cover(sid, m, actor) {
      must(sid);
      put(rowsOf(sid), plain(m), actor);
      record(sid, 'meetup_covered', actor, { payload: { eventId: m.eventId } });
      return covered(sid);
    },
    async uncover(sid, eventId, actor) {
      must(sid);
      const rows = rowsOf(sid);
      const r = rows.get(eventId);
      if (!r || r.removedAt) throw new NotFound('covered meetup');
      rows.set(eventId, { ...r, removedAt: now(), removedBy: actor.kind });
      record(sid, 'meetup_uncovered', actor, { payload: { eventId } });
      return covered(sid);
    },
    contacts: async (sid) => [...contacts.values()].filter((c) => c.sponsorId === sid).map((c) => ({ ...c })),
    contactByUser: async (uid) => {
      const c = [...contacts.values()].find((x) => x.userId === uid);
      return c ? { ...c } : null;
    },
    contactByEmail: async (email) => {
      const c = [...contacts.values()].find((x) => x.email === normaliseEmail(email));
      return c ? { ...c } : null;
    },
    async addContact(sid, c, actor) {
      must(sid);
      return insertContact(sid, c, actor);
    },
    async linkContact(cid, userId) {
      const c = contacts.get(cid);
      if (!c) throw new NotFound('contact');
      const linked = { ...c, userId };
      contacts.set(cid, linked);
      return { ...linked };
    },
    async removeContact(cid, actor) {
      const c = contacts.get(cid);
      if (!c) throw new NotFound('contact');
      const refused = contactRequired(
        c,
        [...contacts.values()].filter((x) => x.sponsorId === c.sponsorId && x.id !== cid),
      );
      if (refused) throw refused;
      contacts.delete(cid);
      for (const r of contactRequests.values()) if (r.requestedBy === cid) contactRequests.set(r.id, { ...r, requestedBy: null });
      record(c.sponsorId, 'contact_removed', actor, { payload: { contactId: cid } });
    },
    async requestContact(sid, r, actor) {
      must(sid);
      const email = normaliseEmail(r.email);
      if (openRequests(sid).some((x) => x.email === email)) return false;
      const request: ContactRequest = { ...r, id: id('r'), sponsorId: sid, email, createdAt: now(), status: 'open', resolvedAt: null, resolvedBy: null };
      contactRequests.set(request.id, request);
      record(sid, 'contact_requested', actor);
      return true;
    },
    openContactRequests: async (sid) => openRequests(sid).map((r) => ({ ...r })),
    async fulfilContactRequest(sid, rid, role, actor) {
      const r = requestOf(sid, rid);
      if (r.status === 'declined') throw requestAnswered('declined');
      const had = [...contacts.values()].find((c) => c.email === r.email);
      if (r.status === 'open' && !had) return { contact: insertContact(sid, { name: r.name, email: r.email, role }, actor), added: true };
      if (had?.sponsorId !== sid) throw r.status === 'open' ? new DuplicateContact(r.email) : requestAnswered('removed');
      if (r.status === 'open') {
        resolveRequest(r, 'added', actor);
        record(sid, 'contact_request_resolved', actor, { payload: { requestId: rid } });
      }
      return { contact: { ...had }, added: false };
    },
    async declineContactRequest(sid, rid, actor) {
      const r = requestOf(sid, rid);
      if (r.status === 'added') throw requestAnswered('added');
      if (r.status === 'declined') return;
      resolveRequest(r, 'declined', actor);
      record(sid, 'contact_request_declined', actor, { payload: { requestId: rid } });
    },
    async deleteContactRequests(before, limit) {
      const cutoff = before.toISOString();
      const endedAt = (sid: string) => (must(sid).status === 'ended' ? log.findLast((e) => e.sponsorId === sid && e.toStatus === 'ended')?.at : undefined);
      const old = [...contactRequests.values()].filter((r) => {
        const closedAt = r.status === 'open' ? endedAt(r.sponsorId) : r.resolvedAt;
        return !!closedAt && closedAt < cutoff;
      });
      for (const r of old.slice(0, limit)) contactRequests.delete(r.id);
      return Math.min(old.length, limit);
    },
    async acceptAgreement(sid, a, actor, notices) {
      must(sid);
      const ag: Agreement = { ...a, id: id('a'), sponsorId: sid, acceptedAt: now() };
      const owed = notices?.({ ...ag }) ?? [];
      agreements.push(ag);
      record(sid, 'agreement_accepted', actor, { payload: { version: a.version, context: a.context } });
      queue(sid, owed);
      return { ...ag };
    },
    agreements: async (sid) =>
      agreements
        .filter((a) => a.sponsorId === sid)
        .reverse()
        .map((a) => ({ ...a })),
    async addLogo(sid, l, actor) {
      must(sid);
      const logo: Logo = { ...l, id: id('l'), sponsorId: sid, uploadedAt: now() };
      logos.set(logo.id, logo);
      record(sid, 'logo_uploaded', actor, { payload: { logoId: logo.id } });
      return { ...logo };
    },
    getLogo: async (lid) => (logos.has(lid) ? { ...logos.get(lid)! } : null),
    logos: async (sid) =>
      [...logos.values()]
        .filter((l) => l.sponsorId === sid)
        .reverse()
        .map((l) => ({ ...l })),
    async addDocument(sid, d, actor) {
      must(sid);
      const doc: SponsorDocument = { ...d, id: id('d'), sponsorId: sid, kind: 'contract', uploadedAt: now() };
      documents.set(doc.id, doc);
      record(sid, 'contract_attached', actor, { payload: { documentId: doc.id } });
      return { ...doc };
    },
    getDocument: async (did) => (documents.has(did) ? { ...documents.get(did)! } : null),
    documents: async (sid) =>
      [...documents.values()]
        .filter((d) => d.sponsorId === sid)
        .reverse()
        .map((d) => ({ ...d })),
    queueNotices: async (sid, list, event) => {
      must(sid);
      const added = queue(sid, list);
      if (event && (added || !list.length)) record(sid, event.type, event.actor, { payload: event.payload ?? {} });
      return added;
    },
    notice: async (key) => {
      const x = notices.find((y) => y.key === key);
      if (!x) return null;
      const { claimedAt: _, ...n } = x;
      return { ...n };
    },
    claimNotices: async ({ sponsorId, limit }) => {
      const at = Date.parse(now());
      const free = notices.filter((x) => !x.sentAt && (!sponsorId || x.sponsorId === sponsorId) && (!x.claimedAt || Date.parse(x.claimedAt) < at - CLAIM_MS)).slice(0, limit);
      for (const x of free) Object.assign(x, { claimedAt: now(), attempts: x.attempts + 1 });
      return free.map(({ claimedAt: _, ...x }) => ({ ...x }));
    },
    noticeDone: async (nid, error) => {
      const x = notices.find((y) => y.id === nid);
      if (x) Object.assign(x, error ? { claimedAt: null, lastError: error.slice(0, 500) } : { claimedAt: null, sentAt: now(), lastError: null });
    },
    async beginLinkAttempt(sid, request, key = crypto.randomUUID()) {
      if (must(sid).status === 'ended') throw conflict();
      const prior = linkAttempts.find((x) => x.key === key);
      if (prior && prior.sponsorId === sid && prior.request === request) return { ...prior, ageMs: Date.parse(now()) - Date.parse(prior.createdAt) };
      if (prior) throw new Error('Payment link request changed.');
      const a: LinkAttempt = { key, sponsorId: sid, request, linkId: null, state: 'open', ageMs: 0, createdAt: now() };
      linkAttempts.push(a);
      return { ...a };
    },
    linkAttemptCreated: async (key, linkId) => void (attempt(key).linkId = linkId),
    async claimLinkCleanup(key, linkId) {
      const a = attempt(key);
      if (a.state !== 'open' && a.state !== 'closing') return false;
      Object.assign(a, { state: 'closing', linkId: linkId ?? a.linkId });
      linkAttempts.splice(linkAttempts.indexOf(a), 1);
      linkAttempts.push(a);
      return true;
    },
    async linkAttemptClosed(key) {
      const a = attempt(key);
      if (a.state === 'closing') a.state = 'closed';
    },
    unsettledLinkAttempts: async ({ sponsorId, limit }) =>
      linkAttempts
        .filter((a) => (a.state === 'open' || a.state === 'closing') && (!sponsorId || a.sponsorId === sponsorId))
        .slice(0, limit)
        .map((a) => ({ ...a, ageMs: Date.parse(now()) - Date.parse(a.createdAt) })),
    stripeEventSeen: async (e) => stripeEvents.has(e),
    markStripeEvent: async (e) => void stripeEvents.add(e),
    events: async (sid) => log.filter((e) => e.sponsorId === sid).map((e) => ({ ...e })),
    log: async (sid, type, actor, payload = {}) => {
      must(sid);
      record(sid, type, actor, { payload });
    },
    async paidInvoice(sid, p, actor, { clearOverdue }) {
      const s = must(sid);
      const settled = settleInvoice(
        s,
        log.filter((e) => e.sponsorId === sid),
        p,
        clearOverdue,
      );
      if (!settled) return { ...s };
      const payload = { invoice: p.invoice, subscriptionId: p.subscriptionId, ...(p.created ? { created: p.created } : {}) };
      record(sid, 'invoice_paid', actor, { payload });
      if (settled.sponsor.status !== s.status) record(sid, 'status_changed', actor, { fromStatus: s.status, toStatus: settled.sponsor.status, payload });
      queue(sid, settled.notices);
      return save(settled.sponsor);
    },
    async overdueInvoice(sid, p, actor, notices) {
      const s = must(sid);
      if (log.some((e) => e.sponsorId === sid && paymentEvidence(e, p.invoice))) return { sponsor: { ...s }, outcome: 'paid' };
      if (!p.subscriptionId || s.stripeSubscriptionId !== p.subscriptionId) return { sponsor: { ...s }, outcome: 'stale' };
      if (!RUNNING_FOR_INVOICES.includes(s.status)) return { sponsor: { ...s }, outcome: 'not_running' };
      queue(sid, notices);
      if (s.status !== 'active') return { sponsor: { ...s }, outcome: 'overdue' };
      record(sid, 'status_changed', actor, { fromStatus: 'active', toStatus: 'past_due', payload: { invoice: p.invoice, ...p.payload } });
      return { sponsor: save({ ...s, ...transitionFields(s, 'past_due', null, null, now()) }), outcome: 'overdue' };
    },
  };
}
