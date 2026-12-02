---
type: Frontend Area
title: Sponsorship frontend
description: The sponsor's account page, the sponsorship agreement page, and the board's sponsor admin with its day-to-day tasks.
tags: [sponsorship, frontend, admin]
timestamp: '2026-12-01T00:00:00Z'
---

# Sponsorship frontend

Pages: `apps/web/src/pages/partners/account.astro`, `apps/web/src/pages/partners/agreement.astro`, `apps/web/src/pages/partners/raffle-terms.astro`, `apps/web/src/pages/raffle/rules.astro`, `apps/web/src/pages/admin/sponsors.astro`, `apps/web/src/pages/admin/partners.astro`. Islands: `apps/web/src/components/islands/SponsorAccount.tsx` with `apps/web/src/components/islands/sponsor-account`, `apps/web/src/components/islands/SponsorsAdmin.tsx` and `apps/web/src/components/islands/sponsors-admin`. Rules: [Sponsorship](/domains/sponsorship/overview.md); endpoints: [Sponsorship payments and API](/domains/sponsorship/api.md).

## `/partners/account` (noindex)

A static shell with a Preact island; it holds no sponsor data in the HTML. Sign-in is the members' email link.

- **The status comes first** (owner, 30th November 2026): the state of the sponsorship and the one thing to do, on the first screen of a phone. `accountStatus` in `apps/web/src/components/islands/sponsor-account/status.ts` is one table of rows, most urgent first, worked out from `/api/sponsorship/me` alone; `apps/web/test/sponsor-account-status.test.ts` covers every row. What the status offers is not offered again further down. Signed out, an invitation, starting, waiting for Stripe and a failed load use the same banner.
- **Groups and contents:** Set up (while it waits for payment), Overview, Payments, Meetups, Logo, Add a person, Documents, End sponsorship. Groups that do not apply are left out. From 1100px the contents stay in view beside them with the group being read marked, and a word where one is useful ("Action needed", "Missing"); below that they are a menu under the status.
- **Set up steps:** what is done, what is now and what is later, from what the server has. The form has the same steps in the same order. A sponsorship paid through the link of an offer has no form.
- **Raffles** show, and are loaded, only when `/api/sponsorship/me` answers `rafflesShown: true` and the sponsorship has started (owner, 30th November 2026). Without it, nothing on the page mentions raffles.
- **Start or finish:** billing details, plan, and the agreement (name, role), then card payment in Stripe Checkout. A sponsor with a contract on file skips signing.
- **A change from the board** opens for review from the email link or a pending plan quote. The account shows the current plan and the proposed terms. A quoted change lists the plan fee, processing fee, recurring total and amount due today. An immediate upgrade shows the time Stripe used for proration. A renewal change shows its effective date. A replacement quote requires fresh consent. After an unconfirmed write, the sponsor can check the latest offer before trying again. A link that no longer applies explains why.
- **After Checkout:** the page waits for Stripe's confirmation; if it is slow, "Back to your sponsorship" shows the page as it is and "Check again" waits again. Dates of signatures and logos are Zurich days, as in the emails.
- **Loading:** the loading line says after 10 s that it is slow, and after 20 s without an answer the page shows an error with Try again, never the sign-in form or an empty sponsorship (`READ_DEADLINE_MS`, `apps/web/src/components/islands/read-deadline.ts`). Only the site's own JSON 503 says sponsor accounts are not available yet; a platform 503 page is an error with Try again. When Stripe cannot be asked for a change scheduled for the renewal, or answers with a schedule the site cannot read (an id only, or no plan and first phase), the summary says so instead of showing none (`pendingChangeUnknown` from `/api/sponsorship/me`). Until a reload gets an answer, the change form, also when opened from a change link, offers Check again for every card plan change, including an immediate upgrade. Once the renewal is known, confirmation names the plan and date it will replace. The server compares that renewal with Stripe and checks the active target price before recording the agreement or releasing the schedule. The time limits use a timer, so they work without `AbortSignal.timeout`.
- **Meetups:** the covered meetups ([Sponsorship](/domains/sponsorship/overview.md), "Covered meetups"), loaded on their own with a loading line, an error with Try again, and an empty state. Each title links to the meetup's page. When the rest of the account fails to load, this section still shows under the error.
- **Raffle add-ons:** contacts the board released to this person show behind a button, narrowed to permissions that still count, with what they may be used for and until when.
- **Raffle add-ons (proposing):** propose a raffle for an upcoming meetup, read the board's offer (amount, fee, total), accept its raffle terms and pay through its link, or withdraw ([Raffle add-ons](/domains/sponsorship/raffles.md)). `?raffle=<id>`, the link in the offer email, scrolls to that raffle. A sponsorship that is not eligible sees why.
- **Your offer:** while it waits for payment, the board's open offer: what it is for, the amount, the processing fee when the sponsor covers it, the total (per period for a recurring offer), and the payment link, which is the button of the status. A recurring offer where they cover the fee adds an unticked agreement box to the start form.
- **Processing fee:** under Payments on a running recurring sponsorship, the fee in force, or a fee the board offered with a box to confirm it from the next renewal.
- **Your card details and invoices** (owner, 1st December 2026), in Payments: the card, the invoices with Download, and the owner's sentence about VAT. A recurring sponsorship by card has one button, "Change your card"; a one-time one never opens Stripe's portal. The card and the list load on their own, each with loading, failed, empty and no-access wording. Waiting for payment again, the invoices of the earlier sponsorship show on their own ([Sponsorship payments and API](/domains/sponsorship/api.md), "Invoices and the card").
- **Self-serve:** change tier or billing (a higher tier on the same billing applies now, anything else from the next renewal); end, and take it back until the end; Stripe's page for the card; company and billing details (synced to Stripe); logo upload; asking for a person.
- **Add a person** (owner, 1st December 2026): name, work email and what for, in every status except ended. The page never lists people, and nothing on it names a colleague except the signer of a signed agreement. The rules are in [Sponsorship](/domains/sponsorship/overview.md), "People".

## `/partners/agreement` (noindex)

The sponsorship agreement, approved by the owner on 18th November 2026 and changed on 30th November 2026 (adding meetups, moving to a recurring sponsorship, the processing fee). Its version is recorded with each signature.

## `/partners/raffle-terms` and `/raffle/rules` (noindex)

`apps/web/src/pages/partners/raffle-terms.astro` is what a sponsor accepts with a raffle offer, and `apps/web/src/pages/raffle/rules.astro` what an entrant accepts. Their versions and URLs are in `apps/web/src/server/sponsor-policy.ts` ([Raffle add-ons](/domains/sponsorship/raffles.md)). The account page links the terms next to the box that accepts them, and the entry page and the entry emails link the rules.

## `/raffle` and `/raffle/manage` (noindex)

The entry page of a raffle (`?r=<raffle id>`) and the entrant's own link (`#t=<token>`), static shells with Preact islands (`apps/web/src/components/islands/RaffleEntry.tsx`, `apps/web/src/components/islands/RaffleManage.tsx`). No account ([Raffle add-ons](/domains/sponsorship/raffles.md)). When the raffle shares with its sponsor, the entry form has an unticked, optional box, and the entrant's link lets them share or withdraw.

## `/admin/sponsors` (noindex)

For the board, behind the same `ADMIN_PASSWORD` and protection as the membership admin area ([Membership frontend](/domains/membership/frontend.md)), with the same handling when the site does not answer. "Needs you" lists what needs the board. The list shows the newest 500 and says so when more match, worded for the search or filter of the list it shows; the counts on the status filter cover every sponsorship.

**Day to day:**

- **Invite a company** after agreeing the sponsorship: Add a sponsor › They will pay online. They get an email, sign in with that address, sign and pay. The partner is found by the company name, and "What happens next" says who is emailed, what they pay and how the site shows them before anything is sent. After an unconfirmed send, sending again is safe: a contact that was saved is offered to open instead. Tier and billing have no default. When the partner already has a sponsorship that has not ended, the form says so and offers to open it; a second one needs a tick (the server refuses it otherwise).
- **An existing sponsorship** (paid by bank transfer, say): Add a sponsor › They already paid us, with the day it started (never in the future) and the last day they paid for. A day that has passed is refused, with **Add as a past sponsor**: it opens their partner, or a new one, as a past sponsor, without a sponsorship or an email. For a one-time sponsorship, whose meetups are over, the same button is there before a meetup is chosen. Record later transfers with **Record a bank transfer**. If the site cannot confirm the result, reload and check the history. When the transfer is missing, submit the same date, amount and reference to finish it. The server checks whether an interrupted payment can resume. Slack reminds the board 30 and 7 days before it runs out, and on the day.
- **Move a sponsor up, down or out** after talking to them: open the sponsor › **Send a change to confirm**. They get a link that fills it in; until they confirm nothing changes. Use **End outright** only when they did not agree (terminated) or an invitation never started (withdrawn).
- **Add a sponsorship to a partner:** open the partner › **Add their sponsorship**. The add-sponsor form opens with the partner and company filled in (`/admin/sponsors?add=new&partner=<id>&company=<name>`), with a draft of its own.
- **Show a sponsor on the site at their tier:** open the sponsor › Edit details › **Partner**, and choose theirs (add it under `/admin/partners` first if it is missing). A partner with the company's name is offered with one button; hidden partners are not in the list. A running sponsorship then sets their tier on the home page, `/partners` and Tonight within a few minutes; not linked, they are listed by name only, without a logo, and the sponsor shows "No logo on the site" under Needs action ([Sponsorship](/domains/sponsorship/overview.md), "On the public site").
- **Covered meetups** (recurring sponsorships): open the sponsor › Covered meetups, choose an upcoming meetup and Add. Take off removes it from their dashboard and keeps it under "Taken off". A meetup that has happened (on its current date in Sanity) stays. When Sanity cannot be reached, dates are as last saved and Take off waits.
- **Raffle add-ons:** open the sponsor › Raffle add-ons: switch on **Offer raffles to this sponsor** (off by default, saved at once), **Add a raffle** (add and offer it, or save a draft only the board sees, then offer or discard it), make an offer (amount and who covers the fees; the contacts are emailed, and the answer says to how many), decline, record the prize's cost or its arrival, mark it ready, put it on hold, cancel, and record refund decisions and refunds. Flags say what needs a decision. Once ready: open entries (with the closing time), copy the entry page link, close, draw the winner (one confirm step), draw again with a reason, and record the delivery. The winner's name and email show here only. With sharing: Sharing previews the entrants whose permission counts, releases a narrowed selection to one sponsor contact for 1 to 30 days after a confirming tick, withdraws releases, and erases entries after the retention period.
- **Processing fees on a recurring sponsorship:** open the sponsor › Processing fees: what is in force, what waits for the sponsor, and the choice. Not started yet, it saves an offer; running, "Send to confirm" gives a link for the sponsor, and "ZurichJS covers the fees" applies at once.
- **Processing fees:** at the bottom of the sponsor list. It says at which fixed card tariff a fee is passed on ([Processing fees](/domains/sponsorship/fees.md)).
- **Bundles:** Add a sponsor with billing one-time, the meetups, an amount per meetup and who pays Stripe's fee (**Meetups and price** changes them until it is paid); attach the signed contract; **Create payment link** and send it to them.
- **Requested people:** open the sponsor › Contacts › Requested people: who the sponsor asked for, what for, who asked and when. **Add** takes a role (colleague unless changed) and emails them unless the box is unticked; **Decline** emails nobody. Someone who is a contact already shows as such, and **Mark as added** emails them how to sign in again. The list and "Action needed" say "A person was requested".
- **Logos:** Slack says when one is uploaded to a running sponsorship. On the sponsor's page, "Use it on the site" or "Use as the one-colour logo" copies it to their partner, where the site reads it. The same is offered right after an upload, and for their website after it is saved. Where the partner has another logo or website, the button says Replace; the hover colour and direct uploads are under `/admin/partners` ([Partners](/domains/partners/overview.md)). An ended sponsorship cannot upload one, and a pending one is not published until it runs.
- **Started online, not paid:** a company that started on its own and left Checkout is flagged as such, not as an unanswered invitation; there is nothing to send them.

## `/admin/partners` (noindex)

`apps/web/src/pages/admin/partners.astro`, `apps/web/src/components/islands/PartnersAdmin.tsx`: the third section of the admin area, behind the same password. The list has the groups of the site (`groupPartners`, with the sponsorships applied), then "Not set up yet" and "Hidden"; a partner in two of the site's lists is in both (a past sponsor that hosts, for one). A running sponsor without a partner is listed too and opens its sponsorship. "Add a partner" asks for the name, the website, what they do and how they are shown (never for someone who is only a sponsor: their sponsorship decides it); a name that is there already offers to open that partner instead. One partner: what is left to set up with a button per open step, its two logo files (saved when chosen), the sponsorships linked to it, and its details with one Save, hover colour and preview included, where a host sees the meetups its names match while typing. A supported meetup is added with a button; one chosen and not added stops Save. Rare fields are under "More details". The rules are in [Partners and sponsorship](/domains/partners/overview.md), "The partner record, logos and hover colour".

## Unsaved changes in the admin area

`apps/web/src/components/islands/admin-drafts.ts`. Leaving a partner or an add form with unsaved changes asks first: its links, the admin sections, Sign out, and closing the tab. What is typed in the add-partner and add-sponsor forms and in a partner's details is kept in this tab's `sessionStorage`, never files, so it comes back after a reload or an expired session, and in the add forms after the back button, with "Start again" to drop it. Saving, leaving on purpose and signing out forget it. A draft is only restored into the form it is from.

## Related concepts

- [Sponsorship](/domains/sponsorship/overview.md), [Sponsorship payments and API](/domains/sponsorship/api.md)
- [Membership frontend](/domains/membership/frontend.md) (the shared admin area), [Web app](/systems/web.md)

# Related specs

- [Online sponsorship on /partners](/domains/sponsorship/specs/partners-page-online.md)
- [Sponsor dashboard, raffle add-on and fee coverage](/domains/sponsorship/specs/sponsor-dashboard-raffle-fees.md)
- [Review every partner, then seed the production database](/domains/partners/specs/partner-data-review.md)
