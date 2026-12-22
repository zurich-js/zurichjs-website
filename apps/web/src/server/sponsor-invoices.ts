/**
 * The paid invoices of one sponsor, and the card behind them (docs/domains/sponsorship/api.md,
 * "Invoices"). Stripe is only read here.
 *
 * An invoice is the sponsor's when our records or our metadata say so, never because a URL names it:
 *   - it is on the sponsor's own Stripe customer, or
 *   - its metadata, written by our Checkout, payment links and raffles, names the sponsor (a payment
 *     link makes a customer of its own, so this is how those are found), or
 *   - it is behind a payment we recorded (quote_payments, the activation, invoice_paid), and the
 *     session's or invoice's metadata names the sponsor too.
 * Metadata that names another sponsor, or another part of the site, always excludes it. A download
 * looks the id up in that list again, so an id of another sponsor is simply not there. An invoice the
 * list missed is read by its id, with the same rules.
 *
 * A recorded payment without an invoice in Stripe (a payment page made without `invoice_creation`)
 * is listed with Stripe's receipt instead, or as a payment with neither.
 */
import { chfMinor, isRecurring, type FeeStore, type Sponsor, type SponsorEvent, type SponsorStore } from '@zurichjs/sponsorship';
import { lastDay, longDate, zurichDayOf } from './dates.ts';
import { fail, json } from './http.ts';
import { RAFFLE_SOURCE } from './raffle.ts';
import { SURCHARGE_NAME } from './sponsor-fees.ts';
import { fileHeaders } from './sponsor-logo.ts';
import { SPONSOR_SOURCE, type StripeDeps } from './sponsor-stripe.ts';
import { StripeRequestError, stripeApi, stripeForm } from './stripe.ts';

/** Stripe's lists are read this far; more than that shows a note instead of more calls. */
const PAGES = 5;
/** Recorded payments looked up one by one, and how many at a time. */
const LOOKUPS = 40;
const AT_ONCE = 5;
/** Reads and downloads per person: how many, in how long. */
export const INVOICE_READS = [60, 10 * 60_000] as const;
export const PRIVATE = { 'cache-control': 'private, no-store' };
const PDF_LIMIT = 5 * 1024 * 1024;
const PDF_TIMEOUT_MS = 15_000;

type Meta = Record<string, string> | null | undefined;
interface Invoice {
  id: string;
  status?: string | null;
  number?: string | null;
  created: number;
  currency: string;
  total: number;
  description?: string | null;
  customer?: string | null;
  invoice_pdf?: string | null;
  metadata?: Meta;
  parent?: { subscription_details?: { metadata?: Meta } | null } | null;
  pre_payment_credit_notes_amount?: number;
  post_payment_credit_notes_amount?: number;
  status_transitions?: { paid_at?: number | null } | null;
  lines?: { data?: { amount?: number; description?: string | null; period?: { start: number; end: number } }[] };
  payments?: { data?: { status?: string; payment?: { payment_intent?: string | null } }[] };
}
interface Charge {
  created: number;
  status?: string;
  amount?: number;
  receipt_url?: string | null;
  payment_intent?: string | null;
  amount_refunded?: number;
  payment_method_details?: { type?: string; card?: { brand?: string | null; last4?: string | null } | null } | null;
}
interface Session {
  id: string;
  created: number;
  payment_status?: string;
  amount_total?: number | null;
  currency?: string | null;
  payment_intent?: string | null;
  metadata?: Meta;
  invoice?: Invoice | string | null;
}
interface Page<T> {
  data: T[];
  has_more?: boolean;
  next_page?: string | null;
}

/** A payment of the sponsor's: its invoice, or the Checkout session of one that has none. */
type Owned = { paymentIntent: string | null } & ({ invoice: Invoice; session: null } | { invoice: null; session: Session });

export interface InvoiceDeps {
  store: SponsorStore;
  fees: FeeStore;
  stripe: StripeDeps;
}

/** One row of the list. `id` means nothing outside this list. */
export interface InvoiceView {
  id: string;
  kind: 'invoice' | 'receipt';
  number: string | null;
  /** YYYY-MM-DD in Zurich. */
  date: string;
  what: string;
  amount: string;
  /** What there is to open: the invoice as a PDF, Stripe's receipt page, or nothing (yet). */
  file: 'pdf' | 'receipt' | null;
  /** "CHF 100.00", when money went back. */
  refunded: string | null;
  fullyRefunded: boolean;
  credited: string | null;
}

export interface InvoiceList {
  invoices: InvoiceView[];
  /** There are more than the list reads. */
  more: boolean;
}

const get = <T>(deps: InvoiceDeps, path: string, params?: Record<string, unknown>) =>
  stripeApi<T>(deps.stripe.env, deps.stripe.fetch ?? fetch, 'GET', path, params ? stripeForm(params) : undefined);

const money = (minor: number, currency: string) => (currency === 'chf' ? chfMinor(minor) : `${currency.toUpperCase()} ${(minor / 100).toFixed(2)}`);

const metadata = (i: Invoice): Record<string, string> => ({ ...i.parent?.subscription_details?.metadata, ...i.metadata });
const ours = (m: Meta) => m?.source === SPONSOR_SOURCE || m?.source === RAFFLE_SOURCE;
/** The metadata names this sponsor. */
const names = (m: Meta, s: Pick<Sponsor, 'id'>) => ours(m) && m?.sponsorId === s.id;
/** On the sponsor's own customer: nothing in the metadata says it is someone else's. */
const notAnothers = (m: Record<string, string>, s: Pick<Sponsor, 'id'>) => (!m.sponsorId || m.sponsorId === s.id) && (!m.source || ours(m));
/** A trial starts with an invoice over nothing. */
const paid = (i: Invoice) => i.status === 'paid' && i.total !== 0;
const paymentIntent = (i: Invoice) => i.payments?.data?.find((p) => p.status === 'paid' && p.payment?.payment_intent)?.payment?.payment_intent ?? null;

async function eachOf<T, R>(items: T[], fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += AT_ONCE) out.push(...(await Promise.all(items.slice(i, i + AT_ONCE).map(fn))));
  return out;
}

async function pages<T extends { id?: string }>(deps: InvoiceDeps, path: string, params: Record<string, unknown>): Promise<{ data: T[]; more: boolean }> {
  const data: T[] = [];
  let cursor: Record<string, string> = {};
  for (let n = 0; n < PAGES; n++) {
    const page = await get<Page<T>>(deps, path, { ...params, limit: 100, ...cursor });
    data.push(...page.data);
    const last = page.data.at(-1)?.id;
    if (!page.has_more) return { data, more: false };
    if (page.next_page) cursor = { page: page.next_page };
    else if (last) cursor = { starting_after: last };
    else break;
  }
  return { data, more: true };
}

/** Null when Stripe does not know it (a record from test mode, say). Anything else is a failure. */
const known = <T>(p: Promise<T>): Promise<T | null> =>
  p.catch((e: unknown) => {
    if (e instanceof StripeRequestError && e.status === 404) return null;
    throw e;
  });

const text = (v: unknown) => (typeof v === 'string' ? v : null);

/** The activation of a one-time sponsorship: the payment it started with, where the event kept it. */
const activations = (events: SponsorEvent[]) => events.filter((e) => e.type === 'status_changed' && e.toStatus === 'active');

/** The sponsor's payments in Stripe, newest first. No call to Stripe for a sponsor that has nothing there. */
async function ownedPayments(s: Sponsor, events: SponsorEvent[], deps: InvoiceDeps): Promise<{ owned: Owned[]; more: boolean }> {
  const [payments, quotes] = await Promise.all([deps.fees.payments(s.id), deps.fees.quotes(s.id)]);
  const paidEvents = [...activations(events), ...events.filter((e) => e.type === 'invoice_paid')];
  const sessions = [...new Set([...payments.map((p) => p.sessionId), ...activations(events).map((e) => text(e.payload.session))])].filter(
    (x): x is string => !!x?.startsWith('cs_'),
  );
  const recorded = [...new Set(paidEvents.map((e) => text(e.payload.invoice)))].filter((x): x is string => !!x?.startsWith('in_'));
  const touchedStripe =
    !!s.stripeCustomerId ||
    !!s.paymentLinkId ||
    sessions.length > 0 ||
    recorded.length > 0 ||
    quotes.some((q) => q.linkId) ||
    events.some((e) => e.actor.kind === 'stripe' || e.type === 'stripe_linked');
  if (!touchedStripe) return { owned: [], more: false };

  const expand = ['data.payments'];
  const [byCustomer, byMetadata] = await Promise.all([
    s.stripeCustomerId ? pages<Invoice>(deps, 'invoices', { customer: s.stripeCustomerId, status: 'paid', expand }) : null,
    pages<Invoice>(deps, 'invoices/search', { query: `metadata['sponsorId']:'${s.id}' AND status:'paid'`, expand }),
  ]);
  const found = new Map<string, Owned>();
  const add = (invoice: Invoice, pi = paymentIntent(invoice)) => {
    if (paid(invoice) && !found.has(invoice.id)) found.set(invoice.id, { invoice, session: null, paymentIntent: pi });
  };
  for (const i of byCustomer?.data ?? []) if (i.customer === s.stripeCustomerId && notAnothers(metadata(i), s)) add(i);
  for (const i of byMetadata.data) if (names(metadata(i), s)) add(i);

  // Search is up to a minute behind, and knows nothing of invoices without our metadata on them.
  const seen = new Set([...found.values()].map((o) => o.paymentIntent));
  const intentOf = new Map(payments.map((p) => [p.sessionId, p.paymentIntentId]));
  const openSessions = sessions.filter((id) => !(intentOf.get(id) && seen.has(intentOf.get(id)!)));
  for (const c of await eachOf(openSessions.slice(0, LOOKUPS), (id) => known(get<Session>(deps, `checkout/sessions/${encodeURIComponent(id)}`, { expand: ['invoice'] })))) {
    if (!c || c.payment_status !== 'paid' || !names(c.metadata, s)) continue;
    const pi = c.payment_intent ?? null;
    if (!c.invoice) found.set(c.id, { invoice: null, session: c, paymentIntent: pi });
    else if (typeof c.invoice === 'object' && notAnothers(metadata(c.invoice), s)) add(c.invoice, pi);
  }
  const openInvoices = recorded.filter((id) => !found.has(id));
  for (const i of await eachOf(openInvoices.slice(0, LOOKUPS), (id) => known(get<Invoice>(deps, `invoices/${encodeURIComponent(id)}`, { expand: ['payments'] }))))
    if (i && names(metadata(i), s)) add(i);

  const owned = [...found.values()].sort((a, b) => paidAt(b) - paidAt(a));
  return { owned, more: !!byCustomer?.more || byMetadata.more || openSessions.length > LOOKUPS || openInvoices.length > LOOKUPS };
}

const paidAt = (o: Owned) => (o.invoice ? (o.invoice.status_transitions?.paid_at ?? o.invoice.created) : o.session.created);
const sourceOf = (o: Owned) => (o.invoice ? metadata(o.invoice) : o.session.metadata)?.source;

/** The card charge of each payment: the customer's in one read, the rest (payment links) one by one. */
async function charges(s: Sponsor, owned: Owned[], deps: InvoiceDeps): Promise<{ byIntent: Map<string, Charge>; more: boolean }> {
  const byIntent = new Map<string, Charge>();
  const onCustomer = owned.some((o) => o.invoice && o.invoice.customer === s.stripeCustomerId);
  const list = onCustomer ? await pages<Charge & { id: string }>(deps, 'charges', { customer: s.stripeCustomerId }) : null;
  // A payment can have failed charges next to the one that went through.
  for (const c of list?.data ?? []) if (c.payment_intent && c.status === 'succeeded') byIntent.set(c.payment_intent, c);
  const rest = [...new Set(owned.map((o) => o.paymentIntent))].filter((pi): pi is string => !!pi && !byIntent.has(pi));
  for (const [pi, charge] of await eachOf(rest.slice(0, LOOKUPS), async (pi) => [pi, await chargeOf(pi, deps)] as const)) if (charge) byIntent.set(pi, charge);
  return { byIntent, more: rest.length > LOOKUPS };
}

async function chargeOf(pi: string, deps: InvoiceDeps): Promise<Charge | null> {
  const intent = await known(get<{ latest_charge?: Charge | string | null }>(deps, `payment_intents/${encodeURIComponent(pi)}`, { expand: ['latest_charge'] }));
  return intent?.latest_charge && typeof intent.latest_charge === 'object' ? intent.latest_charge : null;
}

/** Our own words where we wrote them (one-time, raffle); else the plan Stripe charged, with its term. */
function purpose(i: Invoice): string {
  if (i.description) return i.description;
  const lines = (i.lines?.data ?? []).filter((l) => !l.description?.includes(SURCHARGE_NAME));
  const line = [...lines].sort((a, b) => (b.amount ?? 0) - (a.amount ?? 0))[0];
  // "1 × ZurichJS sponsorship: Community Friend (at CHF 840.00 / every 3 months)"
  const label =
    line?.description
      ?.replace(/^1 × /, '')
      .replace(/ \(at [^()]*\)$/, '')
      .replace(/^ZurichJS sponsorship: /, '') || 'ZurichJS sponsorship';
  const { start, end } = line?.period ?? { start: 0, end: 0 };
  return end > start ? `${label}, ${longDate(zurichDayOf(start))} to ${longDate(lastDay(zurichDayOf(end)))}` : label;
}

function view(o: Owned, charge: Charge | undefined): InvoiceView {
  const { total, currency } = o.invoice ?? { total: o.session.amount_total ?? 0, currency: o.session.currency ?? 'chf' };
  const back = charge?.amount_refunded ?? 0;
  const credited = (o.invoice?.pre_payment_credit_notes_amount ?? 0) + (o.invoice?.post_payment_credit_notes_amount ?? 0);
  return {
    id: o.invoice?.id ?? o.session!.id,
    kind: o.invoice ? 'invoice' : 'receipt',
    number: o.invoice?.number ?? null,
    date: zurichDayOf(paidAt(o)),
    what: o.invoice ? purpose(o.invoice) : sourceOf(o) === RAFFLE_SOURCE ? 'Raffle add-on' : 'ZurichJS sponsorship',
    amount: money(total, currency),
    file: o.invoice ? (o.invoice.invoice_pdf ? 'pdf' : null) : charge?.receipt_url ? 'receipt' : null,
    refunded: back > 0 ? money(back, currency) : null,
    fullyRefunded: back > 0 && back >= total,
    credited: credited > 0 ? money(credited, currency) : null,
  };
}

export async function sponsorInvoices(s: Sponsor, deps: InvoiceDeps): Promise<InvoiceList> {
  const { owned, more } = await ownedPayments(s, await deps.store.events(s.id), deps);
  const paidBy = await charges(s, owned, deps);
  return { invoices: owned.map((o) => view(o, o.paymentIntent ? paidBy.byIntent.get(o.paymentIntent) : undefined)), more: more || paidBy.more };
}

/* ------------------------------------------------------------------ the file */

/** https, without a port or credentials. */
function plainHttps(raw: string | null | undefined): URL | null {
  const url = raw && URL.canParse(raw) ? new URL(raw) : null;
  return url && url.protocol === 'https:' && !url.port && !url.username && !url.password ? url : null;
}

/** An address of Stripe's: https on stripe.com, nothing else. */
function stripeUrl(raw: string | null | undefined): URL {
  const url = plainHttps(raw);
  if (!url || !(url.hostname === 'stripe.com' || url.hostname.endsWith('.stripe.com'))) throw new Error('Stripe answered an address that is not its own.');
  return url;
}

/** Where Stripe's answer sends us for the file (its storage is on amazonaws.com): a public host name, never an IP address or this machine. */
function storageUrl(location: string, from: URL): URL {
  const url = plainHttps(URL.canParse(location, from) ? new URL(location, from).href : null);
  const host = url?.hostname.replace(/\.$/, '') ?? '';
  // The URL parser writes every form of an IPv4 address as four numbers, and IPv6 in brackets.
  if (!url || /^[\d.]+$/.test(host) || host.startsWith('[') || host === 'localhost' || host.endsWith('.localhost'))
    throw new Error("Stripe's invoice PDF redirects to an address that is not allowed.");
  return url;
}

/**
 * Stripe's PDF. The first address must be Stripe's own; it answers a redirect to its file storage,
 * so later ones may be any public https host. Our key and cookies go to none of them.
 */
async function fetchPdf(raw: string | null | undefined, fetchImpl: typeof fetch): Promise<ArrayBuffer> {
  // Its address opens without a sign-in, and a failed call can name it: the error never goes on to the logs.
  const quietly = <T>(p: Promise<T>) =>
    p.catch((e: unknown) => {
      throw new Error(`Stripe's invoice PDF could not be read (${e instanceof Error ? e.name : 'unknown'}).`);
    });
  let url = stripeUrl(raw);
  for (let hop = 0; hop < 4; hop++) {
    const res = await quietly(fetchImpl(url.href, { redirect: 'manual', signal: AbortSignal.timeout(PDF_TIMEOUT_MS) }));
    const next = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
    if (next) {
      url = storageUrl(next, url);
      continue;
    }
    if (!res.ok || Number(res.headers.get('content-length') ?? 0) > PDF_LIMIT) throw new Error(`Stripe's invoice PDF: HTTP ${res.status}`);
    const data = await quietly(res.arrayBuffer());
    if (data.byteLength > PDF_LIMIT || Buffer.from(data.slice(0, 5)).toString('latin1') !== '%PDF-') throw new Error('Stripe did not answer a PDF.');
    return data;
  }
  throw new Error("Stripe's invoice PDF redirects too often.");
}

/** Search can miss an invoice it showed a moment ago, right after a payment: read it, with the rules of the list. */
async function ownInvoice(s: Sponsor, id: string, deps: InvoiceDeps): Promise<Owned | null> {
  if (!/^in_[A-Za-z0-9_]+$/.test(id)) return null;
  const i = await known(get<Invoice>(deps, `invoices/${id}`, { expand: ['payments'] }));
  if (!i || !paid(i)) return null;
  const m = metadata(i);
  const own = names(m, s) || (!!s.stripeCustomerId && i.customer === s.stripeCustomerId && notAnothers(m, s));
  return own ? { invoice: i, session: null, paymentIntent: paymentIntent(i) } : null;
}

/**
 * What one row of the sponsor's list opens, or null when the id is not in it. The PDF goes through
 * us rather than a redirect: Stripe's address needs no sign-in, so it stays out of the browser. A
 * receipt is a page of Stripe's, so its address is the answer.
 */
export async function openInvoice(s: Sponsor, id: string, deps: InvoiceDeps): Promise<Response | null> {
  const { owned } = await ownedPayments(s, await deps.store.events(s.id), deps);
  const o = owned.find((x) => (x.invoice ?? x.session).id === id) ?? (await ownInvoice(s, id, deps));
  if (!o) return null;
  if (!o.invoice) {
    const receipt = (o.paymentIntent && (await chargeOf(o.paymentIntent, deps))?.receipt_url) || null;
    return receipt ? json(200, { ok: true, receiptUrl: stripeUrl(receipt).href }, PRIVATE) : fail(404, 'Stripe has neither an invoice nor a receipt for this payment.');
  }
  if (!o.invoice.invoice_pdf) return fail(409, 'The PDF of this invoice is not ready yet. Try again in a few minutes.');
  const pdf = await fetchPdf(o.invoice.invoice_pdf, deps.stripe.fetch ?? fetch);
  return new Response(pdf, { headers: fileHeaders('application/pdf', `ZurichJS-invoice-${o.invoice.number ?? zurichDayOf(paidAt(o))}.pdf`, 'attachment') });
}

/* ------------------------------------------------------------------ the card */

/** How they pay, as the page says it. Read from Stripe when shown; never stored or logged. */
export type CardView =
  /** Recurring: the card of the next renewal. */
  | { kind: 'renewal'; brand: string; last4: string; expires: string }
  /** One-off: the card it was paid with. */
  | { kind: 'paid'; brand: string; last4: string; on: string }
  | { kind: 'transfer' }
  /** Stripe has no card for it. */
  | { kind: 'unknown' }
  /** Nothing to say: it ended, or has no payment yet. */
  | { kind: 'none' };

interface PaymentMethod {
  type?: string;
  card?: { brand?: string | null; last4?: string | null; exp_month?: number; exp_year?: number } | null;
}
interface CardSubscription {
  default_payment_method?: PaymentMethod | string | null;
  customer?: { invoice_settings?: { default_payment_method?: PaymentMethod | string | null } | null } | string | null;
}

const BRAND: Record<string, string> = {
  visa: 'Visa',
  mastercard: 'Mastercard',
  amex: 'American Express',
  discover: 'Discover',
  diners: 'Diners Club',
  jcb: 'JCB',
  unionpay: 'UnionPay',
  cartes_bancaires: 'Cartes Bancaires',
  eftpos_au: 'eftpos',
};
const brandName = (brand: string | null | undefined) => (brand && BRAND[brand]) || 'Card';

const cardOf = (pm: PaymentMethod | string | null | undefined) => (pm && typeof pm === 'object' ? (pm.card ?? null) : null);

/** The subscription's own card beats the customer's. */
const readSubscriptionCard = (id: string, deps: Pick<InvoiceDeps, 'stripe'>) =>
  stripeApi<CardSubscription>(
    deps.stripe.env,
    deps.stripe.fetch ?? fetch,
    'GET',
    `subscriptions/${encodeURIComponent(id)}`,
    stripeForm({ expand: ['default_payment_method', 'customer.invoice_settings.default_payment_method'] }),
  );

/**
 * The renewal charges a card set on the subscription itself. Stripe's "change card" flow only sets
 * the customer's, which would leave that one in charge, so it needs the full portal.
 */
export const subscriptionHasOwnCard = async (id: string, deps: Pick<InvoiceDeps, 'stripe'>) => !!(await readSubscriptionCard(id, deps)).default_payment_method;

export async function sponsorCard(s: Sponsor, deps: InvoiceDeps): Promise<CardView> {
  if (s.status === 'pending') return { kind: 'none' };
  const transfer = s.paymentMode === 'manual' && !s.stripeSubscriptionId;
  if (isRecurring(s.cycle)) {
    if (transfer) return { kind: 'transfer' };
    if (s.status === 'ended') return { kind: 'none' };
    if (!s.stripeSubscriptionId) return { kind: 'unknown' };
    const sub = await readSubscriptionCard(s.stripeSubscriptionId, deps);
    const customer = sub.customer && typeof sub.customer === 'object' ? sub.customer.invoice_settings?.default_payment_method : null;
    const card = cardOf(sub.default_payment_method ?? customer);
    if (!card?.last4 || !card.exp_month || !card.exp_year) return { kind: 'unknown' };
    return { kind: 'renewal', brand: brandName(card.brand), last4: card.last4, expires: `${String(card.exp_month).padStart(2, '0')}/${card.exp_year}` };
  }
  // The board can record a payment by hand that came in by card, so Stripe is asked first.
  const events = await deps.store.events(s.id);
  const own = (await ownedPayments(s, events, deps)).owned.filter((o) => sourceOf(o) !== RAFFLE_SOURCE);
  const started = activations(events).at(-1)?.payload ?? {};
  const payment = own.find((o) => (o.invoice ? o.invoice.id === started.invoice : o.session.id === started.session)) ?? own[0];
  const charge = payment?.paymentIntent ? await chargeOf(payment.paymentIntent, deps) : null;
  const card = charge?.payment_method_details?.card;
  const refunded = !!charge?.amount && (charge.amount_refunded ?? 0) >= charge.amount;
  if (!charge || !card?.last4 || (transfer && refunded)) return { kind: transfer ? 'transfer' : 'unknown' };
  return { kind: 'paid', brand: brandName(card.brand), last4: card.last4, on: longDate(zurichDayOf(charge.created)) };
}
