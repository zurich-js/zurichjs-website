---
type: Domain
title: Events
description: ZurichJS meetups as a domain: the clock-based state machine, schedules and times, readiness before publishing, feedback windows, and where people get a place (tickets on this site through Sane, or Meetup).
tags: [events, meetups, state-machine]
timestamp: "2026-12-28T00:00:00Z"
---

# Events

Events are meetups, and workshops or hackathons when the site's organisation on Sane has them. People get a ticket on the event page, with Sane behind it, or RSVP on Meetup when the event is not on Sane. Paid tickets and workshops came back with Sane (owner, 28th December 2026); they had been removed on 2026-10-31 and 2026-11-01. The rules live in `packages/events` (`@zurichjs/events`), a package with no dependencies, so the site, the islands, the Slack agent and the tests share them.

## State machine

An event's displayed state comes from its editorial `status` plus the clock (`resolveState` in `packages/events/src/state.ts`):

| Editorial status (`events.status`)          | Displayed state                                   |
| ------------------------------------------- | ------------------------------------------------- |
| `cancelled`                                 | `cancelled`, whatever the clock                   |
| `postponed`                                 | `postponed`, whatever the clock                   |
| `tbc`, or no start time                     | `tbc` (the month text is shown instead of a date) |
| any other, from the start for 48 hours      | `live`: feedback mode                             |
| any other, 48 hours after the start         | `past`: the recap, on the same URL                |
| `full`, before the start                    | `full`                                            |
| `rsvp-soon`, before the start               | `notopen`                                         |
| `scheduled` (the default), before the start | `open`                                            |

- The 48 hours are `FEEDBACK_WINDOW_MS`. "From doors" in older text means the event's `datetime`, its start.
- **Pages are prerendered** in the state true at build time. The event islands re-evaluate it in the browser every minute and swap the actions, banner and rating, so the buttons people can press are always right. Rebuilds at the start and start + 48 h bring the HTML up to date for crawlers ([Rebuilds](/systems/operations/rebuilds.md)).
- `nextMeetup` is the next event that is neither cancelled nor past; the hero and the header use it.

## Times and schedules

All times are Europe/Zurich, with CET or CEST from the event's own date (`packages/events/src/schedule.ts`, `packages/events/src/format.ts`).

- **`datetime` is the start time listed on Meetup, not "doors".** The site says "Starts 18:00 CET" wherever it shows `datetime` with a label (the event opening and summary, Tonight, the calendar file, the Slack agent's change log). "Doors" appears only when the agenda has a timed doors line.
- **The event's `agenda` is the programme,** with times in Zurich. Talks on the event that the agenda leaves out are added after it, in order.
- **Without an agenda but with a start time,** the evening is estimated the way the old site did it (owner, 4th November 2026): doors at the start, the welcome an hour later, the first talk 20 minutes after that, 5 minutes between talks, a 15-minute food break after the second talk, then networking. These lines are marked "Times are approximate". Without a start time, the talks are listed in running order with no times. Never invent any other time.
- **The end** is `endsAt`, else the agenda's timed close line, else unknown. JSON-LD gives `endDate` only from `endsAt`; the calendar file still needs an end, so it blocks three hours and says so.

## Readiness

What the public page needs before an event can be published, per editorial status (`packages/events/src/readiness.ts`; the Studio's `apps/studio/lib/readiness.ts` holds the same rules, and `packages/events/test/readiness.test.ts` the shared cases):

- **Always:** a title, the URL ID (never changed after publishing), and a description of at least 50 characters.
- **Scheduled, RSVP-soon and full:** the date and start time, a venue, and a programme (talks or agenda).
- **TBC:** the month text (for example "January 2027").
- **Scheduled and full:** the Meetup event link.

The Studio shows these as the Readiness tab and badge; the Slack agent's Publish button refuses a draft that fails them.

## Feedback

- **Per-talk ratings open at the start** (state `live`) and stay available once `past`, so old QR codes and the legacy `/events/<slug>?feedback=true` links keep working (`packages/events/src/feedback.ts`). Before the start, the link says when feedback opens; cancelled, postponed and undated events say why nothing can be rated. A draft preview build opens the ratings early for organisers to check.
- **One rating per person, talk and speaker;** a rating stores event, talk and speaker references, and a talk with two speakers gets a rating per speaker. Duplicates are caught by an IP hash and a browser fingerprint.
- **Social evenings without talks** only ask about the evening.
- **Evening feedback** is stored as `comprehensiveFeedback` ([Forms](/domains/forms/overview.md)). Speakers read the ratings for their talks through a private link (`/feedback/speaker/[token]`, signed with `JWT_SECRET`).

## Where people get a place

`TicketingProvider` (`packages/events/src/ticketing.ts`) turns an event and its state into one action (`rsvp`, `waitlist`, `buy`, `follow` or `none`). Pages render the action and never branch on the provider. `apps/web/src/lib/ticketing.ts` chains three; the first with an answer wins:

1. **On this site** (`onSiteTicketing`), for events of the site's own organisation on [Sane](https://sane.events): "Get a free ticket" or "Get tickets" leads to the Tickets section of the event page (`#tickets`), with a line that says what it takes: a name and an email, an account, answers, or paying. The state beside it uses the same words: "RSVP open", "Tickets on sale" for priced tickets, "Full, waiting list open", or "Sold out" for priced ones, which have no waiting list. Once an event takes tickets here, it never falls back to Meetup.
2. **On Sane's page** (`saneTicketing`), for an event linked in Sanity to another organisation, while its registration is open.
3. **Meetup** (`meetupTicketing`): RSVP while open, the waitlist when full, follow otherwise. An outbound RSVP click is not a registration.

### The site's own organisation

`SANE_ORGANIZATION` names it (owner, 28th December 2026). Deploy previews and branch deploys use Sane's staging and its organisation there, set in `apps/web/netlify.toml`. **Production has none until the owner sets one,** and then works as before: Meetup, plus events linked in Sanity. These settings are not secret. They exist only while Netlify builds, so the build writes them into the server bundle (`apps/web/src/lib/sane.ts`).

Each build reads the organisation's published events from Sane's public API (`attachSane` in `packages/content/src/sane.ts`):

- **Which event is which:** the link in Sanity ("Tickets on Sane": the organisation and event slugs from the Sane event link), else the one event of the organisation on the same day in Zurich. With two on a day nothing is guessed, and a line is logged.
- **Events only on Sane** are listed too, with a page of their own: title, times, venue, description, programme and "Good to know" from Sane. What Sane leaves out stays out: a missing venue is "Venue to be confirmed", and no time is estimated. Workshops and hackathons say so. They have no ratings or feedback, because those need the event in Sanity. Speakers are names in the programme, not links to profiles. Cancelled ones and conferences are not listed. Without a programme, the page says that speakers are still being confirmed only for events in Sanity.
- **When such an event is over,** its page goes with the next build, and its address leads to its page on Sane. The build reads every page of past events, ten to a page, so an old address does not run out. An event whose link name another page has gets the day in its address (`<name>-<day>`), and that one stays too.
- **Status:** a `scheduled` event follows Sane: sold out shows as full, not open yet as RSVP soon. Any other status in Sanity is the organisers' word and wins.
- **`/events/<Sane link name>`** redirects (302) to the event's page here, or to Sane for one the site does not show.
- **A Sane failure** (a network error, a timeout after 8 seconds, a 404 for a draft, an unexpected body) logs one `[sane] …` line, and the event uses Meetup.
- **A production build with an organisation fails instead** when Sane cannot be reached for the organisation's events, after three tries. Without them, the addresses of events that are only on Sane would become 404s; the last deploy stays online. Previews and branch deploys go on without them.
- **What goes into `_redirects`** is checked: a link name or path on Sane that is not a plain one is left out.

### Getting a ticket here

What people can do, always with Sane as the only place that keeps it:

- **A free ticket:** a name, an email and the event's own questions, with friends when the event allows them. No account is needed. Every refusal is said in plain words.
- **The waiting list** when every seat is taken: join on the event page; the emailed link shows the place in line, takes a seat that is held, or leaves the list.
- **An event can need an account** (Sane's `needsAccount`): then people sign in first, with the member area's sign-in, and the ticket goes to that email. Without `SANE_API_KEY` the site cannot tell Sane who signed in, so the section links to the event's page on Sane.
- **A paid ticket,** for workshops and any priced ticket: up to the maximum per order, with a discount code, which is checked before the order is placed so that nobody pays another price than the one shown, the seller's name, terms and refund rule shown before paying. Seats are held while the buyer pays in Stripe's form on the page. What each state of an order means is in [Tickets API](/domains/events/api.md), "Paying". The money goes to the seller's own Stripe account through Sane; this site never sees it. Nothing is sold while the organisation cannot sell on Sane (`sellsPaidTickets`).
- **A ticket's page** shows the QR code, a calendar file and the answers, which can be changed, and cancels a free ticket; friends keep theirs. A paid ticket shows the refund rule and, for whoever bought it, the way to the order. Naming the tickets of an order, its receipt and refunds are on Sane's order page, which the order links to.
- **The last seat can go while someone fills in the form.** The section says so and shows what is left to do, such as joining the waiting list, with the name and email kept.
- **My tickets** (`/tickets`), linked from the Tickets section and the account page, lists every ticket of the signed-in email. It needs `SANE_API_KEY`; without it, or on a Sane without that list, the page says the tickets are not available here yet, and never that there are none.
- **Tickets an organiser approves one by one** are applied for on Sane's event page.

Seats, prices and the state of registration are asked for live when the Tickets section comes into view, and kept for 10 seconds. The buttons above it follow Sane at the next build, which Sane's webhook queues ([Rebuilds](/systems/operations/rebuilds.md)). The endpoints, the pages with a secret address and what protects them are in [Tickets API](/domains/events/api.md).

What is not built (talk proposals and check-in on Sane) and what waits for Sane is in the Spec below.

## Calendar files

`/events/<slug>.ics` (`packages/events/src/ics.ts`) is one calendar entry, rebuilt with the site and never cached stale; a changed date reaches a calendar only when the person adds the event again. Text is escaped (semicolons included).

## Related concepts

- [Events content model](/domains/events/content-model.md), [Events frontend](/domains/events/frontend.md), [Tickets API](/domains/events/api.md)
- [Membership](/domains/membership/overview.md) (the sign-in people use for tickets)
- [Talk proposals](/domains/talk-proposals/overview.md), [Partners](/domains/partners/overview.md) (hosts and supporters)
- Systems: [Web app](/systems/web.md), [Studio](/systems/studio.md), [Rebuilds](/systems/operations/rebuilds.md), [Slack content agent](/systems/slack-agent.md), [Media archive](/systems/media.md)
- Playbooks: `agents/skills/new-event/SKILL.md`, `agents/skills/edit-event/SKILL.md`, `agents/skills/event-recap/SKILL.md`

# Related specs

- [Ticketing and check-in on Sane](/domains/events/specs/sane-ticketing.md)
