/**
 * What people read when Sane refuses something, by the refusal's code: what happened and what to do.
 * A code that is not here reads Sane's own sentence, and without one a general "try again".
 */
import { price } from '@zurichjs/events';
import { CONTACT_EMAIL, fail } from './http.ts';
import type { SaneRefusal } from './sane.ts';

export type Doing = 'register' | 'wait' | 'ticket' | 'place' | 'order' | 'pay';

const GENERAL: Record<Doing, string> = {
  register: `We couldn’t get your ticket right now. Try again, or write to ${CONTACT_EMAIL}.`,
  wait: `We couldn’t add you to the waiting list right now. Try again, or write to ${CONTACT_EMAIL}.`,
  ticket: `We couldn’t change your ticket right now. Try again, or write to ${CONTACT_EMAIL}.`,
  place: `We couldn’t change your place in line right now. Try again, or write to ${CONTACT_EMAIL}.`,
  order: `We couldn’t reserve your tickets. Nothing was charged. Try again, or write to ${CONTACT_EMAIL}.`,
  // An order that exists: it may be paid already, so this says nothing about money.
  pay: `We couldn’t reach your order right now. Try again, or write to ${CONTACT_EMAIL}.`,
};

const WORDS: Record<string, string> = {
  already_registered: 'This email already has a ticket for this event. Look in your inbox, we’ve sent it to you.',
  friend_already_registered: 'One of your friends’ emails already has a ticket for this event. Take that friend out, or use another email.',
  sold_out: 'Every seat is taken now.',
  ticket_type_sold_out: 'This ticket just sold out.',
  held_out: 'Every seat left is in someone’s checkout. Some may come back, so try again in a few minutes.',
  event_not_published: 'Tickets for this event are not available yet.',
  event_cancelled: 'This event is cancelled.',
  event_over: 'This event has already taken place.',
  registration_not_open: 'Registration is not open yet.',
  registration_closed: 'Registration is closed.',
  ticket_type_unavailable: 'This ticket is not available any more. Reload the page to see the tickets there are now.',
  sales_not_started: 'This ticket is not available yet.',
  sales_ended: 'This ticket is not available any more.',
  not_free: 'This ticket has a price now. Reload the page to see it.',
  approval_required: 'The organisers confirm people for this ticket first. Apply for it on the event page on Sane.',
  quantity_invalid: 'You can’t have that many of this ticket in one order. Take fewer.',
  too_many_friends: 'You can’t bring that many friends to this event. Take fewer.',
  idempotency_key_used: 'Something changed while we were sending this. Send it again.',
  answer_missing: 'Answer every question that isn’t optional.',
  account_needed: 'Sign in to get a ticket for this event.',
  email_not_yours: 'A ticket for this event goes to the email you signed in with. To use another one, sign in with it.',
  seats_available: 'There are seats again. Get your ticket instead of waiting for one.',
  no_seat_held: 'No seat is held for you any more. You keep your place in line.',
  ticket_paid: 'A ticket that was paid for can’t be cancelled here. The person who bought it asks for a refund from their order.',
  ticket_cancelled: 'This ticket is cancelled.',
  ticket_not_named: 'This ticket has no name on it yet. The person who bought it adds one from their order.',
  rate_limited: 'Too many tries from your connection. Wait a few minutes, then try again.',
  busy: 'A lot of people are getting tickets right now. Try again in a moment.',
  unreachable: 'We couldn’t reach the ticket service. Try again in a moment.',
  // Buying.
  tickets_not_loaded: 'We can’t load the tickets for this event right now. Try again in a moment.',
  price_stage_short: 'There aren’t enough tickets left at this price. Nothing was charged. Take fewer.',
  terms_not_current: 'The terms changed while you were choosing. Nothing was charged. Reload the page and read them again.',
  too_many_held: 'A lot of tickets are already reserved from your connection. Pay for those first, or try again in a while.',
  paid_sales_unavailable: 'Tickets for this event can’t be bought right now. Nothing was charged. Try again later.',
  payments_not_ready: 'Tickets for this event can’t be bought right now. Nothing was charged. Try again later.',
};

/** Codes whose own sentence names the field, the question or the code that is wrong: it says more than ours. */
const OWN_WORDS = /^(answer_|question_|discount_|validation_failed$|not_refundable)/;

export function refusalWords(r: SaneRefusal, doing: Doing): string {
  if (r.code === 'price_changed') {
    const now = r.body?.price as { priceAmountMinor?: string; priceCurrency?: string } | undefined;
    if (now?.priceAmountMinor && now.priceCurrency) return `The price changed to ${price(now.priceAmountMinor, now.priceCurrency)} while you were choosing. Nothing was charged.`;
  }
  if (OWN_WORDS.test(r.code) && r.detail) return r.detail;
  if (WORDS[r.code]) return WORDS[r.code]!;
  if (r.status === 429) return WORDS.rate_limited!;
  // Sane's server failing, or a key that is refused, is nothing a visitor can act on.
  if (r.status >= 500 || r.status === 401 || r.status === 403) return GENERAL[doing];
  return r.detail ?? GENERAL[doing];
}

/** Sane's refusal as this site's answer. The code goes along, so a page can offer the right next step. */
export function refused(r: SaneRefusal, doing: Doing): Response {
  // Nothing behind a refused key or a broken Sane is the visitor's: those read as "try again" (502).
  const status = r.status === 0 || r.status >= 500 || r.status === 401 ? 502 : r.code === 'api_key_other_organization' ? 404 : r.status;
  return fail(status, refusalWords(r, doing), { code: r.code }, r.retryAfter ? { 'retry-after': r.retryAfter } : {});
}
