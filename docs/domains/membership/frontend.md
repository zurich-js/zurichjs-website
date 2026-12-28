---
type: Frontend Area
title: Membership frontend
description: The membership pages (/membership, /membership/terms, /membership/account) and the board's admin area (/admin), with how the admin area is protected.
tags: [membership, frontend, admin]
timestamp: '2026-11-24T00:00:00Z'
---

# Membership frontend

Pages: `apps/web/src/pages/membership.astro`, `apps/web/src/pages/membership/terms.astro`, `apps/web/src/pages/membership/account.astro`, `apps/web/src/pages/admin`. Islands: `apps/web/src/components/islands/MemberJoin.tsx`, `apps/web/src/components/islands/MemberAccount.tsx`, `apps/web/src/components/islands/MembershipAdmin.tsx`. Rules: [Membership](/domains/membership/overview.md); endpoints: [Membership payments](/domains/membership/api.md).

## `/membership`

The public page: the four levels as choice cards, two by two from the breakpoint and one column below it, each with its tagline, quarterly and yearly fee, a line on what yearly saves (or "The same as paying quarterly."), the "That's CHF … a month, about" comparisons and its perks, under a billing-cycle switch. Choosing a level leads to `/membership/account` with that level and cycle. The Join step is one centred column without a card. Membership is in the header's "Get involved" menu and in the footer ("Take part › Membership").

## `/membership/terms`

The membership terms, based on the bylaws; indexed. The version is `2026-11-19`: its fee list names all four levels. The text of 11th November 2026 was approved; the only change since is the fee list. The accepted version is recorded with each member.

## `/membership/account` (noindex)

A static shell with a Preact island; it holds no member data in the HTML. Not in the sitemap or `llms.txt`.

- **Signed out:** sign in with an emailed link.
- **Loading:** as on the sponsor account page, the loading line says after 10 s that it is slow, and after 20 s the page shows an error instead of guessing ([Sponsorship frontend](/domains/sponsorship/frontend.md)). Only the site's own JSON 503 says member accounts are not available yet; a platform 503 page is an error with Try again.
- **Not a member yet:** join (person or organisation, the member register details, level, cycle, the terms), then Stripe Checkout. An invited person sees "Finish joining" with the level and cycle the board entered. A level or cycle in the link from `/membership` wins over the one an earlier, unpaid try saved.
- **Back from Stripe:** while Stripe has not confirmed the payment, the page says so instead of showing the join form again, and asks again with growing pauses for about a minute; after that it says to reload in a minute and that there is nothing to pay again.
- **A member:** level, status, billing, paid until, member since; certificates to download; "Manage payment" (a Stripe billing portal session); "Change level or billing" from the next renewal, which shows as pending and can be taken back; resign, with optional reasons; resubscribe while resigning. An error shows next to the action that failed.
- **Paid manually (cash/bank):** a plain note under "Signed in as" asks them to switch to automatic payment (it was a soft yellow banner until 18th November 2026). When the paid term has ended (or ends within two days), it says so and that Stripe charges the first payment at once.
- **Your tickets:** with an organisation on Sane, a link to `/tickets` ([Tickets API](/domains/events/api.md)).

## The admin area (`/admin`, `/admin/memberships`)

For the board, behind one shared password, `ADMIN_PASSWORD` (owner, 11th November 2026). `/admin` asks for the password first, then shows Memberships; there is no content section, since Sanity is reached through the Studio directly. noindex.

- **What it shows:** members with search (name, email, organisation) and a status filter, the totals, and one member's details: terms accepted, certificates, Stripe ids, notes and the full history. The list shows the newest 500 (`LIST_LIMIT`, `apps/web/src/server/admin-views.ts`) and says so when more match; the totals count every member in the database, in a separate query, so a change in between can make them differ from the list by that change. Opening another member while one is loading shows only the one opened last. Opening a member moves focus to their details below the list.
- **When the site does not answer:** a session check that fails (no connection, a platform error page) says the admin area cannot be reached, with Try again; only an answer from the site shows the sign-in form. Sign-in shows the site's own sentence for a wrong password or the lockout, and "We couldn’t complete sign-in. Try again in a moment." for a server error or an answer without `ok`, since no verdict on the password came back. Sign-out counts only the site's `{ ok: true }`: otherwise the admin area is hidden and "We couldn’t sign you out." offers Try again, since the session may still be valid. It asks first when a partner or sponsor form has unsaved changes ([Sponsorship frontend](/domains/sponsorship/frontend.md)). When a session ends while working, the sign-in form says so. A list or member that fails to load offers Try again. Reads give up after 20 s and writes after 65 s, past Netlify's 60 s; a write that got no answer, or a platform error page instead of the site's JSON, says the change may or may not have been saved, so reload before trying again (`apps/web/src/components/islands/admin-api.ts`). The time limits use a timer, so they also work in browsers without `AbortSignal.timeout` or `AbortSignal.any`. Loading lines say after 10 s that loading is taking longer than usual (`Loading`, [Components](/systems/design-system/components.md)). A successful mutation requires the route’s JSON acknowledgement with `ok: true`. A proxy page with HTTP 200 leaves the outcome unknown.
- **Member register:** each member's page has a form for date of birth (people only), street and number, postcode, city and phone, to backfill members who joined before they were asked. Every field is optional; the fields are locked while saving, and a save that fails or gets no answer says so and can be tried again.
- **What it does:** confirm resignations (the same as the Slack button), record a payment by cash or bank transfer, import members (dry run first), export everyone as CSV (formulas neutralised for spreadsheets). The totals count every member in the database, not only the 500 the list shows.
- **Invite someone to join:** enter who they are and the level and cycle they asked for. They get "Your invitation to join ZurichJS" with a link to the account page. Until they pay they are listed as "Waiting for first payment" (source: invited by the board). Inviting the same email again updates the choice and resends; a former member's record goes back to waiting for the first payment, as invited; someone who is already a member is refused.
- **Add a member who paid manually (cash/bank):** person or organisation, name, email, level, billing cycle and the month their paid term started; the form shows until when that covers them. Adding them records them as paid manually until the term ends (one cycle from the first of the start month), issues their certificate for that term, optionally emails it with an invitation to set up automatic payment (Stripe charges nothing before the term ends, then renews and issues the next certificate), and posts a note in the membership Slack channel. One record per email address: someone whose online joining was never paid (their open Checkout page is closed) or whose membership ended is recorded again on their record; an add that failed half-way is finished by adding again; anyone else is refused with their status and a link to their record.
- **Change email** (any member whose membership has not ended): see [Membership](/domains/membership/overview.md), "Changing email". The notice says whether both addresses were emailed and whether Stripe has the new address.
- **Record a payment** (a member paying by cash or bank transfer): the month the next term starts (it defaults to where the paid term ends). In the month the paid term ends, the next one starts on the day it ends; in any other month, on the 1st. Paid until moves to the end of that term (never back), its certificate is issued and optionally emailed ("Your ZurichJS membership payment is recorded"), and Slack gets a note; the same term twice is refused. When the paid term has run out, the member's page in the admin area says so; the site does not end the membership.
- **Many at once** from the command line, with a CSV (columns in `packages/membership/src/import.ts`, with `birth_date`, `street`, `postal_code`, `city` and `phone` as optional columns); each becomes "paid manually (cash/bank) until `paid_until`":

  ```bash
  ADMIN_PASSWORD=… pnpm membership:import members.csv --site https://<deploy-preview-url>   # dry run on a preview
  ADMIN_PASSWORD=… pnpm membership:import members.csv --apply                             # production
  ```

**Protection:** the site enforces the password on every deploy, production and previews alike, so it does not depend on Netlify's visitor access settings. The password is compared in constant time; 10 wrong attempts per IP block sign-ins for 15 minutes (counted in the database, `admin_login_attempts`); the session is an httpOnly, SameSite=Strict cookie for the admin API only, valid 8 hours and signed with a key derived from the password, so a new password signs everyone out; writes are refused unless they come from the site itself.

**Limits:** it is one shared password, so the history records "admin" rather than a person. Slack confirmations record the person's Slack ID.

## Day to day

- **New members, renewals, failed payments** arrive in Slack as notes. Nothing to do.
- **Resignations** arrive as a card with **Confirm resignation** (Nadja, Bogdan, Faris). If dues are open it says so and waits. Confirming ends the subscription at the end of the paid period and emails the member.
- **Certificates** are issued per paid invoice; a member can download them all on their account page.

Checkout keeps the attempt reference through reload until the account confirms the payment or automatic setup. Signing in by emailed link carries any explicitly chosen level and cycle through the callback.

## Related concepts

- [Membership](/domains/membership/overview.md), [Membership payments](/domains/membership/api.md)
- [Web app](/systems/web.md), [Design system components](/systems/design-system/components.md), [Slack content agent](/systems/slack-agent.md)

# Related specs

- [Member perks](/domains/membership/specs/member-perks.md)
