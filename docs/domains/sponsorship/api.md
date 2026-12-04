---
type: API
title: Sponsorship payments and API
description: The sponsor and admin endpoints, the Stripe objects and webhook handling for sponsorships, and the owner's one-time setup.
tags: [sponsorship, stripe, api]
timestamp: '2026-12-04T00:00:00Z'
---

# Sponsorship payments and API

All routes are Astro endpoints with `prerender = false`, running in the site's server function. Business rules are in [Sponsorship](/domains/sponsorship/overview.md); what all Stripe parts share is in [Stripe](/systems/stripe.md).

## Endpoints

| Route                                                                                                          | For                                                                                                                                                                                                                                     |
| -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/api/sponsorship/me`                                                                                          | the signed-in contact's sponsorship, without any other contact; `rafflesShown` says whether raffle add-ons show ([Raffle add-ons](/domains/sponsorship/raffles.md))                                                                     |
| `/api/sponsorship/start`                                                                                       | start a sponsorship (sign the agreement, open Stripe Checkout)                                                                                                                                                                          |
| `/api/sponsorship/invitation`                                                                                  | accept an invitation, or a colleague's invitation to a sponsorship                                                                                                                                                                      |
| `/api/sponsorship/plan`                                                                                        | change tier or billing, or confirm a change the board sent                                                                                                                                                                              |
| `/api/sponsorship/end`, `/api/sponsorship/end/undo`                                                            | end at the end of the paid period, or take it back                                                                                                                                                                                      |
| `/api/sponsorship/portal`                                                                                      | Stripe's page for the card of a recurring sponsorship (`cardOnly`), or the whole portal; a one-time sponsorship gets 404                                                                                                                |
| `/api/sponsorship/invoices`, `/api/sponsorship/invoices/[id]`                                                  | the sponsor's paid invoices, and one of them as a PDF ("Invoices and the card")                                                                                                                                                         |
| `/api/sponsorship/card`                                                                                        | how it is paid: brand, last four and expiry, read from Stripe when shown, never stored or logged                                                                                                                                        |
| `/api/sponsorship/details`                                                                                     | company and billing details (synced to Stripe)                                                                                                                                                                                          |
| `/api/sponsorship/meetups`                                                                                     | the meetups of a one-time sponsorship                                                                                                                                                                                                   |
| `/api/sponsorship/coverage`                                                                                    | the meetups the sponsorship covers, with their state from Sanity (or the stored ones when Sanity fails)                                                                                                                                 |
| `/api/sponsorship/logo`, `/api/sponsorship/logo/[id]`                                                          | upload and read logos                                                                                                                                                                                                                   |
| `/api/sponsorship/contact-requests`                                                                            | ask the board for a person (POST only); the answer is the same whether or not they have access ([Sponsorship](/domains/sponsorship/overview.md), "People")                                                                              |
| `/api/membership/admin/sponsors/[id]/contact-requests/[rid]`                                                   | the board adds or declines a requested person                                                                                                                                                                                           |
| `/api/sponsorship/contracts/[id]`                                                                              | download an attached contract                                                                                                                                                                                                           |
| `/api/membership/admin/sponsors/*`                                                                             | the board's API: list, one sponsor, invite, plan, suggest a change, end, record a payment, bundle, payment link, contacts, contracts, logos, meetups                                                                                    |
| `/api/sponsorship/raffles`, `/api/sponsorship/raffles/[id]`                                                    | the sponsor's raffle add-ons: list, propose, accept an offer (opens its payment link), withdraw ([Raffle add-ons](/domains/sponsorship/raffles.md))                                                                                     |
| `/api/membership/admin/raffles`, `/api/membership/admin/raffles/preview`, `/api/membership/admin/raffles/[id]` | the board's raffle add-ons: add one (draft or offered), preview its price, fee and total, offer, discard, decline, costs, ready, hold, cancel, refunds, flags; the entry form's questions; open and close entries, draw, redraw, fulfil |
| `/api/membership/admin/raffles/[id]/entry-preview`                                                             | the board's preview of the entry page before entries open, read by `/raffle?r=<id>&preview=1` ([Raffle add-ons](/domains/sponsorship/raffles.md), "Preview")                                                                            |
| `/api/raffle/info`, `/api/raffle/entries`, `/api/raffle/manage`                                                | public: a raffle's page data, entering, and the entrant's own link (view, confirm the email) ([Raffle add-ons](/domains/sponsorship/raffles.md))                                                                                        |
| `/api/membership/admin/raffles/[id]/sharing`, `/api/sponsorship/raffles/[id]/share`                            | the board's preview, release, withdrawal and erasure; the named sponsor contact's read of a release, narrowed to valid permission ([Raffle add-ons](/domains/sponsorship/raffles.md))                                                   |
| `/api/membership/admin/fees`                                                                                   | the fee gate and the card tariff in force ([Processing fees](/domains/sponsorship/fees.md))                                                                                                                                             |
| `/api/membership/admin/sponsors/[id]/coverage`                                                                 | the covered meetups of a recurring sponsorship and their history; add an upcoming meetup or take one off                                                                                                                                |
| `/api/membership/admin/sponsors/[id]/fees`, `/api/sponsorship/fees`                                            | who covers the fees on a recurring sponsorship, and the sponsor's confirmation of a fee ([Processing fees](/domains/sponsorship/fees.md))                                                                                               |

- **Sign-in** is the members' email link (Better Auth, `/api/auth/[...all]`).
- **The admin API** sits under `/api/membership/admin` so it shares the admin cookie's path and `ADMIN_PASSWORD` ([Membership frontend](/domains/membership/frontend.md)).
- **A sponsor's partner id** (`partnerId` on the admin's details route) links it to its partner record on the public site ([Sponsorship](/domains/sponsorship/overview.md), "On the public site").
- **Writes** must come from the site (an `Origin` check, as in the admin area); uploads are rate limited, and requests for people are limited to 5 an hour per person and 10 per sponsorship.
- **A write that fails unexpectedly** (for example a database answer lost after its 10 s limit, when the write may still have committed) answers 502 with `outcome: "unknown"`: part of it may be saved. Reload and check the result before retrying. A recorded bank transfer resumes from its saved paid-through date and is recorded once.
- **Logos:** SVG, PNG or WebP up to 2 MB; SVGs with scripts, external references or other tricks are refused. **Contracts:** PDF up to 10 MB. Both are stored in the Netlify Blobs store `sponsors` (`apps/web/src/server/sponsor-logo.ts`).

## Stripe

- **Calls:** `apps/web/src/server/sponsor-stripe.ts`. Checkout sessions and subscriptions carry `source: zurichjs.com/partners`.
- **Objects:** `pnpm sponsorship:stripe-setup` (`tools/sponsorship-stripe-setup.ts`) is a dry run; `--apply` creates one product per tier and 16 prices (lookup keys `sponsor_<tier>_<monthly|quarterly|yearly|once>`). `--portal` adds a sponsor-only billing portal configuration (`STRIPE_SPONSOR_PORTAL_CONFIG`); without it the sponsors reuse the members' (`STRIPE_MEMBER_PORTAL_CONFIG`). The portal changes the card; it never changes plans or cancels.
- **Fee-bearing plan changes** use the board’s suggestion route and the sponsor’s plan route. Confirmation includes the displayed `quoteId` and `acceptFee` alongside the agreement. [Processing fees](/domains/sponsorship/fees.md) defines the amounts and approval gates.
- **Immediate card upgrades without a fee quote** keep their Stripe request key after an unknown outcome. A confirmed card refusal is recorded in the sponsor history. The next confirmation uses a fresh key. If the upgrade replaced a scheduled renewal, the history identifies the signer and the released terms so the same confirmation can resume.
- **Bundles** use `price_data` or a custom price on the tier's product, paid through a single-use payment link. A fee the sponsor covers is a second line, "Payment processing fee", and the link carries `quoteId` ([Processing fees](/domains/sponsorship/fees.md)).
- **Closing pages:** `closeCheckout` and `closePaymentLink` forget an id only after Stripe confirms (or answers 404, "No such", or that the session is not open); otherwise they throw and keep it. The store's `linkStripeIf` writes a Stripe id only while the column still holds the expected value, so two payment links at once keep one. `createPaymentLink` records a link attempt first (`beginLinkAttempt`), sends the request with the attempt's key as the idempotency key, and keeps the link with `linkStripeIf(…, { attempt })`, which marks the attempt kept in the same write; `recoverPaymentLinks` switches off every attempt that was not kept (asking Stripe again with the same key when the answer was lost).
- **Saving details:** the admin form sends every field; only changed ones are saved and logged, and Stripe's customer is updated only when a billing field changed. A Stripe failure there answers 200 with a `warning`.
- **Webhook:** sponsorship events arrive on the site's one webhook, `/api/stripe/webhook` ([Stripe](/systems/stripe.md)); there is no separate endpoint. `apps/web/src/server/sponsor-webhook.ts` handles them with its own idempotency table. Only `subscription_create` and `subscription_cycle` invoices move the paid-through date; a proration invoice does not. A second live subscription for the same sponsor (an old Checkout tab) is cancelled and flagged in Slack.

## Invoices and the card

`apps/web/src/server/sponsor-invoices.ts` only reads Stripe. Any confirmed contact can list and download, also after the sponsorship ended; anyone else signed in gets 403.

- **Whose invoice it is** comes from our records and our metadata, never from a URL. An invoice is listed when it is on the sponsor's `stripeCustomerId`, when its metadata names the sponsor (`invoices/search`), or when it is behind a recorded payment whose metadata names the sponsor. Metadata naming another sponsor, or another part of the site, excludes it. A download looks the id up in that list again, so any other id is a 404.
- **Payment links** make a Stripe customer of their own, so their invoice is not on `stripeCustomerId` and never in the sponsor's Stripe portal. They are found by metadata, and through the records below while search is behind (normally under a minute).

| How the sponsorship started                                                 | What our records keep                                                                                                 | How its invoice is found        |
| --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| The webhook, one-time (Checkout or payment link)                            | `quote_payments.session_id` and `payment_intent_id`; `session` and `invoice` in the activation's `sponsor_events` row | session, invoice id or metadata |
| The board accepting a payment under review                                  | `quote_payments` as above; `session` in the activation's row                                                          | session or metadata             |
| The webhook, recurring                                                      | `stripeCustomerId`; `invoice` in each `invoice_paid` row                                                              | customer or invoice id          |
| The board recording a bank transfer for a payment that came by payment link | `quote_payments`, when Stripe's event arrived                                                                         | session or metadata             |
| An activation row that kept neither (before 25th November 2026)             | nothing                                                                                                               | metadata                        |

- **Listed:** paid invoices only, with refunds and credit notes; a draft, open, void or uncollectible one is neither listed nor downloaded. An invoice without a PDF yet is listed and says so. Stripe's lists are read up to 500 entries, and recorded payments up to 40 beyond them; the page says when there is more.
- **A payment without an invoice** (a payment page made without `invoice_creation`): a recorded one is listed with Stripe's receipt (`charge.receipt_url`), or says that there is neither. Every one-time Checkout and payment link this site makes asks for an invoice.
- **The file** is fetched by the server and answered as an attachment, `private, no-store`, 60 reads per person in ten minutes. It is not a redirect, because Stripe's address needs no sign-in. The first address must be https under `stripe.com`. Stripe redirects it to its file storage (`amazonaws.com`), so redirects to public https hosts are followed (four addresses at most), never to an IP address, `localhost`, another port or with credentials. Our key goes to none of them, and only a PDF up to 5 MB is sent on.
- **An invoice that is not found** has no sponsor metadata and is in none of the records, for example one made by hand in Stripe under another customer. The board sends it from Stripe. Adding `source` (`zurichjs.com/partners`) and `sponsorId` to that invoice's metadata lists it.
- **The card:** recurring, the one the next renewal uses (the subscription's, then the customer's); one-time, the one of the payment's charge. Stripe's page for a new card sets the customer's only, so a subscription with a card of its own opens the whole portal, where that one can be changed.

## Setup (owner, once)

The sponsorships use the membership database, sign-in, Resend and the Slack bot ([Membership payments and API](/domains/membership/api.md)).

1. **Stripe, test mode first:** run the setup script above, then repeat with the live key when going live (a production change).
2. **Stripe settings:** receipts on; failed-payment emails and revenue recovery as for memberships ([Stripe](/systems/stripe.md)).
3. **Slack:** optionally a sponsors channel with @ZurichJS Bot in it (`SLACK_SPONSORSHIP_CHANNEL_ID`).
4. **The agreement** at `/partners/agreement` was approved by the owner on 18th November 2026. There is no switch: payments are open as soon as the Stripe variables are set.

### Not verified

Whether the live Stripe objects exist.

## Tests

`packages/sponsorship/test` (with a real Postgres; skipped without one), `apps/web/test/sponsorship-flow.test.ts`, `apps/web/test/sponsor-invoices.test.ts` (with `e2e/sponsor-invoices.spec.ts`), `apps/web/test/sponsor-coverage.test.ts`, `apps/web/test/raffle-flow.test.ts`, `apps/web/test/raffle-create.test.ts`, `apps/web/test/raffle-entries.test.ts`, `apps/web/test/raffle-questions-db.test.ts`, `apps/web/test/raffle-sharing.test.ts`, `packages/raffle/test`, `apps/web/test/sponsorship-fees.test.ts`, `packages/emails/test`. The override of the public partner list: `packages/content/test/sponsorships.test.ts` (the rules and the fallback) and `apps/web/test/sponsor-rebuild.test.ts` (which changes queue a rebuild).

## Related concepts

- [Sponsorship](/domains/sponsorship/overview.md), [Sponsorship frontend](/domains/sponsorship/frontend.md)
- [Stripe](/systems/stripe.md), [Environment variables](/systems/operations/environment.md), [Membership payments and API](/domains/membership/api.md)

# Related specs

- [Sponsor dashboard, raffle add-on and fee coverage](/domains/sponsorship/specs/sponsor-dashboard-raffle-fees.md)
