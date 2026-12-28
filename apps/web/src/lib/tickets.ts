/** What the ticket islands and this site's ticket API (/api/tickets/*) say to each other. No secrets, no server code. */
import type { SaneRegistrationState } from '@zurichjs/events';

export interface Question {
  id: string;
  label: string;
  kind: 'text' | 'yes_no' | 'choice';
  required: boolean;
  maxLength: number | null;
  options: string[] | null;
}

export interface Answer {
  questionId: string;
  value: string | boolean;
}

export interface Money {
  amountMinor: string;
  currency: string;
}

export interface TicketType {
  id: string;
  name: string;
  description: string;
  /** What one costs, before any discount: the price an order names. Null for a free one. */
  price: Money | null;
  /** What one costs with the discount everyone gets now, when there is one. */
  offer: Money | null;
  needsApproval: boolean;
  availability: 'on_sale' | 'paused' | 'held_out' | 'sold_out' | 'not_started' | 'ended';
  remaining: number;
  /** The most of them one order can have now. */
  max: number;
  salesStartsAt: string | null;
}

/** An event's tickets as they are now (GET /api/tickets/events/<slug>). */
export interface LiveEvent {
  slug: string;
  title: string;
  /** The event's page on Sane. */
  url: string;
  /** Sane's privacy notice: what people enter here goes there. */
  privacyUrl: string;
  state: SaneRegistrationState;
  opensAt: string | null;
  /** Only people who are signed in get a ticket. */
  needsAccount: boolean;
  friendsAllowed: number;
  questions: Question[];
  waitingList: 'automatic' | 'timed' | 'by_hand';
  waitingListHoldHours: number;
  ticketTypes: TicketType[];
  /** Everything around buying. Null when nothing here can be bought now. */
  paid: {
    seller: { name: string; address: string | null; country: string | null; vatId: string | null; email: string | null };
    agencyNotice: string | null;
    vatLine: string | null;
    refundWords: string | null;
    checkoutMinutes: number;
    takesDiscountCodes: boolean;
    /** The code of a discount everyone gets now (`offer`): the order names it. */
    promotionCode: string | null;
    terms: { buyerTerms: string; privacyNotice: string; termsUrl: string };
  } | null;
}

export interface TicketSession {
  /** The verified email of whoever is signed in. */
  email: string | null;
  /** Whether people can sign in at all on this deploy. */
  signIn: boolean;
  /** Whether "Continue with Sane" is offered. */
  withSane: boolean;
  /** Whether Sane hears from this deploy who is signed in. Without it, no event that needs an account gives a ticket here. */
  tellsSane: boolean;
}

/** A ticket just taken. `token` is missing when Sane only answers "check your email". */
export interface Registered {
  token?: string;
  friends: { name: string; sentTo: string }[];
}

export interface OrderLine {
  ticketTypeId: string;
  quantity: number;
  unitPriceMinor: string;
  currency: string;
}

export interface DiscountCheck {
  code: string;
  currency: string;
  totalMinor: string;
  discountMinor: string;
  lines: { ticketTypeId: string; unitPriceMinor: string; listPriceMinor: string }[];
}

/** A paid order, for whoever has its token (POST /api/tickets/order-state). */
export interface OrderView {
  status: 'draft' | 'pending_payment' | 'paid' | 'failed' | 'expired' | 'partially_refunded' | 'refunded';
  total: Money;
  refundedMinor: string;
  eventTitle: string;
  eventSlug: string;
  startsAt: string;
  buyerEmail: string;
  seller: { name: string; address: string | null; country: string | null; vatId: string | null; email: string | null };
  agencyNotice: string | null;
  vatLine: string | null;
  refundWords: string | null;
  lines: { name: string; quantity: number; unitPriceMinor: string; currency: string }[];
  tickets: { id: string; type: string; name: string; email: string; cancelled: boolean; token: string | null }[];
  checkout: {
    state: 'opening' | 'open' | 'completed' | 'in_review' | 'ended';
    clientSecret: string | null;
    provider: { publicKey: string; accountId: string } | null;
    returnReference: string | null;
    expiresAt: string | null;
    /** The buyer can come back from the provider without having paid (TWINT): then they need a way to the form again. */
    canReturnUnpaid: boolean;
    /** Why it ended with nothing paid. Null otherwise. */
    endedBecause: 'timed_out' | 'payment_failed' | 'closed' | 'could_not_open' | null;
  };
  /** What an organiser said became of the money, once they settled the payment by hand. */
  handled: 'refunded_at_provider' | 'no_money_taken' | 'sorted_another_way' | null;
  /** The order's page on Sane, for a receipt, a refund or a name on a ticket. */
  saneUrl: string;
}

export type Failure = { ok: false; error: string; code?: string; status: number };
export type Reply<T> = ({ ok: true } & T) | Failure;

/** POST /api/tickets/<action>. Never throws: no answer reads as a failure to retry. */
export async function ticketApi<T>(action: string, body: object, init: { headers?: Record<string, string> } = {}): Promise<Reply<T>> {
  return read<T>(fetch(`/api/tickets/${action}`, { method: 'POST', headers: { 'content-type': 'application/json', ...init.headers }, body: JSON.stringify(body) }));
}

export const ticketGet = <T>(path: string): Promise<Reply<T>> => read<T>(fetch(`/api/tickets/${path}`, { credentials: 'same-origin' }));

async function read<T>(request: Promise<Response>): Promise<Reply<T>> {
  const res = await request.catch(() => null);
  if (!res) return { ok: false, status: 0, error: 'We couldn’t reach the site. Check your connection and try again.' };
  const body = (await res.json().catch(() => null)) as (Record<string, unknown> & { ok?: boolean; error?: string; code?: string }) | null;
  if (res.ok && body?.ok) return body as { ok: true } & T;
  return { ok: false, status: res.status, code: body?.code, error: body?.error ?? 'That did not work. Try again in a moment.' };
}
