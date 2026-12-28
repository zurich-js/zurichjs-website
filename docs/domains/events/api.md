---
type: API
title: Tickets API
description: The endpoints under /api/tickets and the private ticket pages, how this site's server talks to Sane, what protects both, and Sane's webhook.
tags: [events, tickets, sane, api, security]
timestamp: '2026-12-28T00:00:00Z'
---

# Tickets API

The browser only talks to this site. This site's server talks to Sane's API (`apps/web/src/server/sane.ts`), and nothing about a ticket is stored here. The rules of who gets a ticket are Sane's; what the site offers is in [Events](/domains/events/overview.md).

## Endpoints

`apps/web/src/pages/api/tickets/[...action].ts`, logic in `apps/web/src/server/tickets.ts`. Every answer is `{ ok: true, … }` or `{ ok: false, error, code }`, where `error` is a sentence for people (`apps/web/src/server/sane-words.ts`). Without an organisation on Sane every one is a 404.

| Endpoint (`/api/tickets/…`)                    | What it does                                                                                    |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `GET events/<slug>`                            | an event now: state, ticket types, seats, questions, and for paid ones the seller and terms     |
| `GET session`                                  | the signed-in email, and which ways of signing in this deploy offers                            |
| `POST register`                                | a free ticket, with friends and answers; needs an `idempotency-key`                             |
| `POST resend`                                  | sends the ticket email again                                                                    |
| `POST answers`, `POST cancel`                  | changes a ticket's answers; gives the seat back                                                 |
| `POST waiting-list`                            | joins the list; always answers the same, whoever has a place or a ticket already                |
| `POST waiting-list-take`, `waiting-list-leave` | takes the seat held for someone; leaves the list                                                |
| `POST discount`                                | what a code takes off                                                                           |
| `POST order`                                   | holds the seats and opens the checkout; needs an `idempotency-key`                              |
| `POST order-state`, `POST order-end`           | the order as it stands; asks Sane to end it, and answers the order as Sane has it then          |
| `POST checkout`                                | where paying stands, by the reference Stripe's return address carries, which opens nothing else |

- **One attempt, one ticket:** the page makes one UUID per filled-in form and sends it as `idempotency-key` on every try, so pressing the button again after a lost answer gives the same ticket.
- **The event is shared:** `GET events/<slug>` is asked of Sane without the key, kept 10 seconds in the function and at Netlify's edge, and has nothing in it about the visitor.
- **After an order ended,** the page makes a new UUID. With the old one Sane would answer the ended order again.
- **An answer without a ticket token** (Sane may only email it) shows "Check your email".
- **When Sane's seller and terms cannot be read,** a paid event is an error (502, not kept anywhere), never "Registration is closed".

## What protects them

- **Writes** must come from this site (`Origin`), pass the forms' honeypot, and are limited per address and action over 10 minutes (`apps/web/src/server/rateLimit.ts`). Asking where an order or a checkout stands allows 1500 of them: a page that waits asks after 2 seconds, then ever less often down to every 15 (`apps/web/src/lib/poll.ts`), about 50 times in 10 minutes, so people who buy behind one office address do not stop each other. Bodies are checked before Sane is asked.
- **Who the visitor is:** with `SANE_API_KEY` set, a call for a visitor carries the key, `sane-visitor-address` (from Netlify's address header) and, only from a verified session, `sane-verified-email`. Neither is ever read from the browser. Without a key the same calls work, and Sane counts its limits for this server as a whole.
- **Tokens are secrets.** A ticket, place or order opens with the token in its address. On those pages: `Cache-Control: private, no-store`, `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex, nofollow`, no framing, no analytics, and no canonical or share address with the token in it (`PRIVATE_HEADERS` in `apps/web/src/server/ticket-pages.ts`, and `secret` on `BaseLayout.astro`). In API calls tokens travel in the body. Logs name the kind of call, never its path. The Tickets section on the event page is hidden from analytics recordings (`ph-no-capture`).
- **Only this organisation:** a token of another organisation's ticket is not found here.

## Paying

`apps/web/src/lib/stripe-checkout.ts` loads Stripe's script from `js.stripe.com` only when someone has reserved seats, and shows Stripe's embedded form on the seller's own account. The site has no Content-Security-Policy, so nothing has to allow it. Stripe sends the buyer to the address set in Sane's settings for the site, else to Sane's own page. The return page knows only a reference; the tab that paid remembers the order's token (`sessionStorage`), and any other browser is told the tickets come by email.

**What an order means to its buyer** is decided in one place, `apps/web/src/lib/order-standing.ts`, for the return page, the order page, the payment form and "Stop":

- **The checkout's state counts before the order's status.** `completed` is a payment being confirmed and `in_review` one a person looks at, also on an order that has expired or failed. Only a checkout that `ended` ends an order.
- **"Nothing was charged" is said only when Sane says so:** by why the checkout ended (`endedBecause`), or what an organiser recorded about the payment (`handled`).
- **`open` right after coming back from Stripe is normal:** Stripe's message has not reached Sane yet. The page says the payment is being confirmed and not to pay again, and keeps asking for about 10 minutes. Then it says that the tickets come by email. The way back to the payment form shows only when Sane sends `canReturnUnpaid` (TWINT lets people come back without paying).
- **`order-end` may still answer `open`:** Sane closes the checkout in the background. The page keeps asking until Sane says how it ended.

None of this uses the site's own Stripe account or webhook ([Stripe](/systems/stripe.md)).

## Sane's webhook

`POST /api/sane/webhook` (`apps/web/src/server/sane-webhook.ts`), signed the Standard Webhooks way: HMAC-SHA256 with `SANE_WEBHOOK_SECRET` over `<webhook-id>.<webhook-timestamp>.<body>`, at most 5 minutes old. Without the secret the address is a 404. It only queues builds ([Rebuilds](/systems/operations/rebuilds.md)). On a deploy preview it queues none, because that build would be production's.

| Type                                                | What happens                                                                                                            |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `event.*`                                           | queues a build                                                                                                          |
| `ticket.*`, `order.*`, `refund.*`, `waiting_list.*` | queues one only when an event's tickets opened, sold out or came back since the last build, or when that cannot be told |
| anything else, and `webhook.test`                   | 200, nothing more                                                                                                       |

A change older than the live build by a minute is already on the site, so a delivery sent again does nothing.

## Setup (owner)

Sane's early access features "Your own website" (`own_site`) and Login with Sane (`sane_login`) have to be on for the organisation. The variables are in [Environment variables](/systems/operations/environment.md).

1. **The site's addresses,** in the organisation's settings on Sane, "Your website", so Sane's emails and Stripe lead back here:
   - ticket: `https://<site>/tickets/{token}`
   - waiting list: `https://<site>/waiting-list/{token}`
   - order: `https://<site>/orders/{token}`
   - return from paying: `https://<site>/orders/return/{reference}`
2. **An API key** with the role "Your website", as `SANE_API_KEY`.
3. **A webhook** to `https://<site>/api/sane/webhook` with the types in the table, and its secret as `SANE_WEBHOOK_SECRET`.
4. **Login with Sane:** [Membership](/domains/membership/overview.md), "Signing in with Sane".
5. **Production:** set `SANE_ORGANIZATION` in the production context and deploy.

Scope the keys per deploy context: staging's for previews, the live ones for production.

## Not verified

- Paid orders, the ticket list and the visitor headers against a real Sane: tests use a fake one with the shapes of Sane's OpenAPI document ([Testing](/systems/testing.md)). Sane's staging was only read from, because a registration there emails people.
- Signing in with Sane: its server side was not deployed when this was written.

## Related concepts

- [Events](/domains/events/overview.md), [Events frontend](/domains/events/frontend.md), [Membership](/domains/membership/overview.md)
- [Web app](/systems/web.md), [Rebuilds](/systems/operations/rebuilds.md), [Environment variables](/systems/operations/environment.md), [Stripe](/systems/stripe.md)

# Related specs

- [Ticketing and check-in on Sane](/domains/events/specs/sane-ticketing.md)
