---
type: Spec
title: Ticketing and check-in on Sane
description: The event experience on zurichjs.com with Sane behind it; tickets, orders, the waiting list and signing in are built, talk proposals and check-in are not.
tags: [events, sane, ticketing, talk-proposals]
timestamp: '2026-12-28T00:00:00Z'
status: in-progress
domain: events
systems: [web, content, events, integrations]
---

# Outcome

ZurichJS can switch ticketing, talk proposals and check-in to [Sane](https://sane.events) later without rewriting pages. Sane is ticketing for tech events that plugs into meetup.com, Luma, organisers' own sites and Sane-hosted event pages. An organisation is its legal and money entity; brands (for example ZurichJS Conf) are series inside it.

**Built** (owner, 28th December 2026: the site keeps its own pages and runs the whole event experience on Sane's API): free and paid tickets, friends, questions, the waiting list, tickets and orders on the site's own pages, My tickets, Login with Sane, and builds when something changes on Sane. How it works is in [Events](/domains/events/overview.md) and [Tickets API](/domains/events/api.md). **Not built:** talk proposals and check-in on Sane. Production has no organisation yet, so none of it shows there.

## Seams already in place

1. **`TicketingProvider`** in `packages/events/src/ticketing.ts`: pure, so islands can use it. `presentEvent()` takes the action as data and never branches on the provider. The action kinds include `buy`, and `chainTicketing` puts the site's own tickets, then Sane's page, in front of Meetup; the first provider with an answer wins (tested in `packages/events/test/state.test.ts`).
2. **`TalkProposalSink`** in `packages/integrations/src/index.ts`: today it writes the Sanity `talkSubmission`. The CFP form, its API endpoint and the CFP bot depend only on the interface.
3. **Server side only.** Sane's public API allows only Sane's own web origin (CORS), so every call happens at build time or in a function, never in the browser.
4. **Sane identifiers in content:** the optional `events.sane{ organization, event }` object. Optional, so no migration; the organisation's events are also matched by day.

## What Sane offered (read from `farisaziz12/sane@50e27b4`, 2026-10-31)

| Capability                                    | Status in Sane then                                                                                          |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Read an event (state, capacity, ticket types) | Built, public, no auth: `GET /v1/public/events/{org}/{event}`                                                |
| List an organisation's or series' events      | Built                                                                                                        |
| Free registration                             | Built: `POST /v1/public/events/{org}/{event}/registrations` with an `Idempotency-Key`; returns a ticket link |
| Paid tickets                                  | Not open (`409 paid_tickets_not_open`); a future `POST /v1/public/orders` specified                          |
| Buy link (`…/{event}?type={id}&qty=n`)        | Specified                                                                                                    |
| Embed (`<sane-tickets event="…">`)            | Specified, hidden until built                                                                                |
| API keys, outbound webhooks                   | Planned                                                                                                      |
| Talk proposals (CFP)                          | Not built (only CFP dates in the conference setup)                                                           |
| Donations                                     | Not found; donations stay on Stripe                                                                          |
| Check-in                                      | Built for organisers (session cookie); no public surface                                                     |
| Imports from meetup.com or Luma               | Planned                                                                                                      |

**Concept mapping:** the ZurichJS association is a Sane organisation; ZurichJS meetups and ZurichJS Conf are series; an `events` document is a Sane event (identified by organisation and event slug, or a stable `evt_…` ID); `status` `scheduled/rsvp-soon/full/cancelled` corresponds roughly to Sane's `registration.state` `open/not_open_yet/sold_out/cancelled`; a `talkSubmission` is a Sane submission. Sane's wording matches the site's: "talk proposals", "check-in", "who's coming".

The table is a record of that day. Paid tickets, API keys and webhooks have been built in Sane since.

## Requirements and acceptance

Built and tested against a fake Sane:

- A visitor gets, sees, changes and cancels a free ticket, and waits for one, without leaving the site or making an account.
- A visitor buys a ticket with Stripe's form on the page, and sees the seller, the terms and the refund rule before paying.
- Nobody who paid is told that they did not: a buyer who comes back before Sane has heard from Stripe is told that the payment is being confirmed.
- Someone signed in sees every ticket of their verified email.
- Without an organisation, nothing on the site changes; when Sane is down, a preview build falls back to Meetup and a production build with an organisation fails, so that no address is lost.

Open until Sane has it live for the organisation:

- **My tickets and limits per visitor** need Sane's own-website keys (early access `own_site`).
- **Coming back from Stripe and links in Sane's emails** need the addresses set in Sane ([Tickets API](/domains/events/api.md), "Setup").
- **Events that need an account** need Sane's `needsAccount`.
- **Login with Sane** needs a client from Sane (early access `sane_login`).
- **Production** needs the owner to choose the organisation there and set `SANE_ORGANIZATION`.

Not built:

- **Talk proposals on Sane:** a second `TalkProposalSink` implementation; the form and the CFP bot stay unchanged.
- **Check-in:** no site surface is needed until Sane offers one.

## Affected concepts

- [Events](/domains/events/overview.md)
- [Events content model](/domains/events/content-model.md)
- [Events frontend](/domains/events/frontend.md)
- [Tickets API](/domains/events/api.md)
- [Membership](/domains/membership/overview.md) (signing in with Sane)
- [Talk proposals](/domains/talk-proposals/overview.md)

## Open decisions

- When production moves from Meetup to Sane, and whether Meetup RSVPs stay open beside it (owner).
- The privacy policy, terms and refund policy do not mention tickets through Sane; they are owner-only pages. The Tickets section links to Sane's privacy notice meanwhile.
- Which of the remaining Sane features to adopt, and when.
