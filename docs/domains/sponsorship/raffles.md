---
type: Domain
title: Raffle add-ons
description: The optional, separately paid raffle an existing sponsor can add to a meetup, from the board's switch, the sponsor's proposal or the board's draft, and the board's offer to payment, gift accounting and readiness, with the raffle terms gate and the eligibility rule.
tags: [sponsorship, raffle, stripe]
timestamp: '2026-12-02T00:00:00Z'
---

# Raffle add-ons

Source: `packages/raffle` (`@zurichjs/raffle`: types, the stage and funding rules, eligibility, gift accounting, the questions and answers (`packages/raffle/src/questions.ts`), the store in memory and Postgres), `apps/web/src/server/raffle.ts`, `apps/web/src/server/raffle-offer.ts` (the board's draft and offer, and the offer's email), `apps/web/src/server/sponsor-policy.ts` (the approved versions), `apps/web/src/server/raffle-webhook.ts`, `apps/web/src/server/raffle-route.ts`, the board's entry page panel `apps/web/src/components/islands/sponsors-admin/RaffleEntryPage.tsx`, the routes under `apps/web/src/pages/api/sponsorship/raffles`, `apps/web/src/pages/api/membership/admin/raffles` and `apps/web/src/pages/api/raffle`, the pages `apps/web/src/pages/raffle`, the entrant emails `packages/emails/src/raffles.ts`, and the migrations `apps/web/database/migrations/20261124110000_raffles.sql`, `apps/web/database/migrations/20261124130000_raffle_entries.sql`, `apps/web/database/migrations/20261124140000_raffle_sharing.sql`, `apps/web/database/migrations/20261130110000_sponsor_raffles_enabled.sql`, `apps/web/database/migrations/20261130150000_raffle_drafts.sql` and `apps/web/database/migrations/20261202100000_raffle_entry_page.sql`.

## What it is

- **An add-on, not a benefit:** only a company with a sponsorship that the board set up for raffles can have one, and no tier includes it. It has its own amount, quote, payment, receipt and status, and belongs to the sponsor account.
- **One sponsor, one meetup, one kind of prize,** with a quantity. ZurichJS buys and delivers the prize with the sponsor's money by default; a prize the sponsor sends is recorded as in kind, with no payment.
- **The host meetup** is one of the upcoming published meetups, proposed by the sponsor or chosen by the board, and confirmed by the board's offer. A raffle never makes its company that meetup's sponsor.

## Set up by the board

Raffles are offered only to sponsors the board set up (owner, 30th November 2026): **Offer raffles to this sponsor**, one switch in the sponsor's Raffle add-ons block in `/admin/sponsors`, off by default, saved at once and kept in the sponsor's history (`sponsors.raffles_enabled`).

- **Off:** the sponsor's page shows no raffles and a proposal is refused (409). `/api/sponsorship/me` answers `rafflesShown: false`.
- **Switching it off** never touches a raffle that exists: offers, accepting, paying, entries, draws, shares and refunds go on. `rafflesShown` stays true while the sponsor has a raffle that is not declined or cancelled, one with money or a sent prize (any funding but unpaid, refunded included), or a deletion a contact has not acknowledged (`rafflesShown` in `apps/web/src/server/raffle.ts`).
- The board's offer does not depend on the switch.

## Added by the board

**Add a raffle** in the sponsor's Raffle add-ons block (owner, 30th November 2026): the meetup, the prize, how many, who gets the prize (ZurichJS buys it, or the sponsor sends it), and for a prize ZurichJS buys the amount and who covers the fees. The server's preview shows the amount, the fee and the total first, and the offer is made only for the total shown (`expectTotalMinor`).

- **Add and offer** creates the raffle and offers it in one database commit. The terms, the host meetup, the eligibility of the sponsorship, the fee gate and the quote are checked as for a proposal. The sponsor accepts and pays as for a proposal.
- **Save as draft** keeps it in the stage `draft`. The board offers it later, with the amount and fee choice filled in, or discards it (`discarded`). The sponsor API never returns either stage: `bySponsor` leaves them out unless the board's list asks for them, and the sponsor's routes answer 404 for their ids. The database refuses a draft with an offer, a quote or money.
- **Adding one turns the raffle switch on,** a draft too; the form says so. A draft alone never shows raffles to a sponsor whose switch is off.
- **A sponsor that has not paid yet** (or is past due) can have a draft prepared. The offer waits until the sponsorship is paid. Nothing can be added for an ended sponsorship. A button that is off says why.
- **Once:** the form's `requestId` is unique on the raffle. A double click or a retry after a lost answer returns the raffle it added. The same form with other details is refused (409).

## Who may buy one

A sponsor the board set up, whose sponsorship is `active`, or `ending` and still inside its paid term. `pending`, `past_due` and `ended` cannot. The switch is checked when the sponsor proposes. The sponsorship is checked on the server when the sponsor proposes, when the board adds or offers, and when the sponsor accepts (which makes the payment link). A payment that arrives after the sponsorship stopped being eligible is recorded and flagged (`late_payment`), never refused or lost.

## The raffle terms gate

The approved sponsorship agreement (18th November 2026) says sponsors run their own raffles and ZurichJS gives no attendee data. A raffle ZurichJS runs therefore needs its own terms. They are approved in code: `raffleTerms` in `apps/web/src/server/sponsor-policy.ts`, a version and the URL where sponsors read it (`/partners/raffle-terms`, `apps/web/src/pages/partners/raffle-terms.astro`). If it were null, sponsors could propose and the board could review, but nothing could be offered, accepted or paid. The existing agreement is never read as permission. An offer records the terms version it was made under; the sponsor accepts exactly that version, with the contact recorded. A different version since the offer needs a new offer. Entries open only when the accepted version is the approved one, so a new version also stops a raffle that was accepted or paid under the earlier one.

## Stages and funding

Two separate states, owned by one store. Paying never opens entries, and a refund never erases anything.

| Stage                   | Means                                                                                   |
| ----------------------- | --------------------------------------------------------------------------------------- |
| `draft`, `discarded`    | the board prepared it, or dropped it, before any offer; the sponsor sees neither        |
| `proposed`              | the sponsor proposed it (meetup, prize, quantity, budget, who gets the prize)           |
| `offered`               | the board set the amount and who covers the fees, under approved raffle terms           |
| `ready`                 | paid (or the prize arrived in kind), terms accepted, and the prize bought or received   |
| `open`                  | entries open, under approved entrant rules; the terms are frozen                        |
| `closed`                | no more entries                                                                         |
| `drawn`                 | a winner is drawn (redraws stay in this stage)                                          |
| `fulfilled`             | the prize reached the winner                                                            |
| `on_hold`               | the board paused it (the host meetup changed, the sponsorship ended): the board decides |
| `declined`, `cancelled` | ended, with the board's reason shown to the sponsor                                     |

Funding: `unpaid`, `paid`, `refund_pending`, `refunded`, or `in_kind`.

## Offer and payment

- **The offer freezes a quote** for the raffle ([Processing fees](/domains/sponsorship/fees.md)): the prize amount, and a processing fee when the board chose "Sponsor covers the fees" and the fee gate is open.
- **Accepting** opens a single-use Stripe payment link for that quote, with metadata `source: zurichjs.com/partners/raffle`, the raffle, the sponsor and the quote, a receipt (invoice), and the fee as its own line.
- **The webhook** has a raffle part next to the sponsorship part ([Stripe](/systems/stripe.md)). The sponsorship part skips the raffle source, and a raffle's payment link is looked up only among raffles, so a raffle payment never starts, renews or changes a sponsorship. The raffle part marks the funding and the quote paid, adds a ledger row, closes the link, and flags a total that differs from the quote (`amount_mismatch`) or a payment for a cancelled or paused raffle (`refund_review`). It has its own idempotency table.

## The offer email

Every offer the board makes (added and offered, a draft, a proposal, a new offer after a hold) emails the sponsor's confirmed contacts once (owner, 30th November 2026). A draft, a discard, a hold and a cancellation email nobody.

- **What it says:** the raffle and its meetup, the prize, how many, who provides it, and the amounts of the frozen quote: the amount, the payment processing fee and the total when the fee is passed on, else the total and that ZurichJS covers the payment fee. For a prize the sponsor sends, there is no payment. It links the raffle terms of the offer, and its button opens the raffle on the sponsor account (`/partners/account?raffle=<raffle id>`), also after signing in. The template is `sponsor-raffle-offer` in `packages/emails/src/sponsors.ts`.
- **Owed with the offer:** the email and a Slack note for the board are notices ([Sponsorship](/domains/sponsorship/overview.md), "Notices") written in the commit of the offer. Their key is the raffle and its quote, or the offer's audit row for a prize the sponsor sends. A double click, a retry or a lost answer sends once, and a new offer sends again. The request sends them. What it could not send stays queued for the daily check.
- **Only while the offer is open:** before sending, the raffle must still be offered under that quote, not accepted, with its meetup not over and a sponsorship that has not ended. Otherwise the notice is done without an email. An overdue payment does not stop it. Meetup changes in Sanity are not checked here.
- **The board reads** to how many contacts it went, that it was not sent yet and the site tries again, or that nobody can be emailed. The forms say before sending that the contacts get an email.

## Gift accounting

`raffle_ledger` is append-only, in rappen: payments, prize purchases and delivery (with receipt numbers), refunds, and in-kind arrivals. The board sees money received, money spent and the difference as underspend, overspend or balanced. What happens with a difference is the board's decision; nothing settles it automatically. A raffle is marked ready only once the prize purchase (or its in-kind arrival) is recorded.

## Cancelling, holds and refunds

Cancelling or pausing a raffle with money in flags it `refund_review`. The board records its decision (refund being decided), makes the refund in Stripe or by bank, and records it with its reference. Nothing is refunded by the site. The payment handler and daily check put an outstanding raffle on hold when its published host is cancelled or postponed. The board reviews the receipt and clears the flags before resuming.

## Entering

- **The entrant rules gate:** entries open only under an entrant rules version the owner approved and published (`raffleRules` in `apps/web/src/server/sponsor-policy.ts`; the page is `/raffle/rules`, `apps/web/src/pages/raffle/rules.astro`). Opening freezes on the raffle the rules version and URL, the closing time (by the end of the meetup day), the prize and the meetup; the database refuses later changes to them.
- **The entry page** `/raffle?r=<raffle id>` (noindex) shows the prize, the meetup, "Raffle supported by" the sponsor, the closing time and the rules. Entry is free and needs no account: a name or nickname, an email and the rules box. One entry per email per raffle, checked on the server, with rate limits per address and per connection and a honeypot. The answer is the same for a new and a repeated email, so nobody learns whether an address entered. A link alone does not prove someone was at the meetup.
- **The entry email** has the claim code and the entrant's own link, `/raffle/manage#t=…` (the token is in the fragment and kept only as a SHA-256 hash). Opening the link shows the entry; the email counts as verified only when its owner clicks Confirm, so a mail scanner cannot confirm it. The entry counts either way. Entry, recovery and winner messages are queued durably and retried using the same provider key. Entrants can request another private link on the raffle page. The management page clears its token from the address bar and omits third-party analytics.

## The entry page

The board sets it on the raffle in `/admin/sponsors` (**Entry page**, then **Edit entry page**), from a draft until entries open. Opening freezes it with the rest; the database refuses a later change.

- **How the sponsor is named:** "Raffle supported by" (default) or "Run by ZurichJS on behalf of". It changes the wording only. Either way ZurichJS runs the draw and keeps the entries, and the page says so: the sponsor "does not get your details", or gets them "only if you tick the optional box" when the raffle shares.
- **The sponsor's privacy notice** (https, optional): linked on the entry page whenever it is given. Sharing needs it.
- **Questions:** up to three, each one answer (two to eight options), several answers, or short text (up to 200 characters). Every question is optional; a single choice has "Prefer not to say", chosen by default. The server keeps only answers to the frozen questions and their options. The draw never reads an answer. Answers stay with the entry, the entrant sees them on their own link, retention erases them with the name and email, and they never reach Slack or the audit log.
- **Planned sharing purpose** (optional, 10 to 300 characters): when entries open while the sharing gate is open for the raffle and the sponsor's notice is given, it becomes the box's purpose without retyping. Otherwise entries open without the box.
- **Preview:** **Preview entry page** shows the real entry form as entrants would see it if entries opened now, with notes on what differs (no sharing box and why, rules not approved). Its form sends nothing. The preview is the `preview` action of `/api/membership/admin/raffles/[id]`; saving is `entry_page`.

## The draw

- **Once:** closing the entries freezes them; drawing is a compare-and-set from `closed` to `drawn` in one statement with the draw row. A second click returns the same winner. The winner is chosen uniformly from all entries (32-bit `crypto.getRandomValues`, rejection sampling), in entry order.
- **Auditable:** each draw keeps its number, the eligible count, the index drawn, a SHA-256 fingerprint of the entries' ids in draw order, who drew and when. Draws are append-only.
- **In person:** the winner is normally drawn at the meetup. The board closes the entries, draws, records the claim and records the delivery, in that order and without a waiting time. The winner is emailed at the draw in any case. The 14 days a winner has to reply are in the rules; the board records the expiry by hand.
- **Redraw:** needs a reason, which is kept with the draw, and excludes earlier winners. It follows the rules published before entries opened.
- **The winner** is emailed privately and the board sees the winner's name and email to arrange the prize. The entry page shows the winning claim code, never a name or email. The board records the claim before recording delivery. The delivery note stays private. A redraw requires a recorded expiry against the reviewed draw and a reason under the published rules. Retrying the same redraw returns the recorded result.

## Sharing with the sponsor

Off unless the owner approved all of it. Entering and the draw never depend on it.

- **The sharing gate** (`raffleSharing` and `raffleRetentionDays` in `apps/web/src/server/sponsor-policy.ts`; `raffleSharing` is null): an approved raffle notice and recipient policy as one version, where entrants read it, the retention period, and the raffle terms version that allows sharing. It is open for a raffle only if its sponsor accepted that terms version. It is checked when entries open, on every release and on every read.
- **Per raffle:** when opening entries with the gate open, the board may give the purpose entrants read and the sponsor's privacy notice. Both notices and the purpose are frozen with the policy version. Changing the approved version or operator notice URL pauses releases and reads. An entry records whether the displayed notice was accepted or declined; a raffle opened without them never asks anyone.
- **The box** on the entry form is unticked, names the sponsor and the purpose (and the answers, when the raffle asks questions: "my name, email and answers"), and links the sponsor's privacy notice and our raffle notice. It is separate from the rules box. A choice made there counts only once the entrant confirms the email; one made from the entrant's own link counts at once (the link proves the address).
- **Withdrawal** works from the entrant's own link, without an account, at any time, even with sharing switched off. It stops any later share; a new choice afterwards is a new record.
- **Release:** the board previews the entrants whose permission counts now, selects rows, picks one confirmed sponsor contact, the fields (name, email, and answers for a raffle that asked questions) and 1 to 30 days, and confirms with a tick. The share is the selection narrowed to valid permission at that moment: the board narrows, never widens. Each release is logged with the recipient, purpose, fields, entry ids and expiry.
- **Access:** only the named contact, signed in, until expiry, while the gate is open. Every read is narrowed again to permission valid at that moment, so a withdrawal before access removes the row, and records exactly which entry references that recipient received. Withdrawal creates an outstanding deletion or suppression request against each delivery. Recipients see these requests in their account after expiry or when sharing is off. The board can see which requests the recipient acknowledged. One sponsor can never read another's share. Releases can be withdrawn by the board.
- **Copies cannot be recalled.** The sponsor page says so; the recipient policy says what the sponsor must delete or stop using after a withdrawal.
- **Retention.** At opening, the raffle freezes the approved number of days (`raffleRetentionDays` in `apps/web/src/server/sponsor-policy.ts`, 90; the raffle rules and the privacy policy name it, and a test fails when they differ). Fulfilment or cancellation starts that clock. The daily job or the board can erase expired entrant records independently of sharing. Erasure removes contact information, answers, management access, outstanding mail and private delivery notes. Draws, pseudonymous delivery references and deletion acknowledgements remain. Existing raffles without a frozen schedule require an owner decision.

## Slack and data

Slack gets the company, the meetup, amounts, entry counts and release counts. Never an entrant's name or email. The sponsor sees entry counts and the winning claim code, and entrant contacts only through a release. The organisers' bot (`apps/web/src/server/sponsor-agent.ts`) has no access to raffles; a test keeps it that way. The raffle audit log holds entry ids and counts, never names or emails.

## Draft raffle notice and recipient policy (for the owner to review, not approved)

> **Raffle notice.** When you enter a ZurichJS raffle we keep your name or nickname and your email to run the raffle: to send your claim code, to draw, and to contact you if you win. Some raffles ask optional questions; answering is up to you and never changes your chances, and we keep your answers with your entry. ZurichJS runs the raffle even when it is run on behalf of a sponsor. If you tick the optional box, we also let the sponsor named next to it have your name and email (and your answers, if you gave any), only for the purpose written there; the sponsor's own privacy notice then applies to what they do. You can withdraw that permission at any time from the link in your entry email; we then stop sharing it, and we ask the sponsor to delete what they received. We delete raffle entries (retention period) after the raffle. Notice version: (set by the owner).
>
> **Recipient policy (for sponsors).** You receive entrant contacts only as each person allowed, for the purpose shown to them, through your sponsorship page, for a limited time. Use them only for that purpose. When someone withdraws, they drop off the list; you delete or stop using their data within (number) days. Do not pass the contacts on. Delete them when the purpose is done or within (retention), whichever is first. Contacts are processed (location and transfer rules, set by the owner).

Draft additions for the raffle rules and the privacy policy (owner-only pages, not changed): the rules' "Your data" section would say that some raffles ask optional questions, that answers never change the draw, and that the sponsor receives no names, emails or answers unless the entrant ticks the optional box; the privacy policy's raffle section would add the answers to what is kept and erased, and name the sponsor's own notice for what a sponsor receives. Until then, a raffle with questions opens under rules that do not mention them: the board should not add questions before the owner publishes the new rules version.

Open for the owner: transfers to sponsors outside Switzerland (for example a sponsor whose privacy notice names transfers to the United States), the deletion deadline for recipients, and whether a policy change needs every sponsor to accept again.

## Open questions

Open for the owner: whether every tier can buy a raffle; whether a raffle goes ahead after its sponsorship ends; whether a meetup can host more than one raffle; VAT and accounting with the treasurer.

## Related concepts

- [Sponsorship](/domains/sponsorship/overview.md), [Processing fees](/domains/sponsorship/fees.md), [Sponsorship payments and API](/domains/sponsorship/api.md), [Sponsorship frontend](/domains/sponsorship/frontend.md)
- [Stripe](/systems/stripe.md)

## Payment review and holds

The sponsor accepts the displayed quote and agreement version. The board rechecks the published host before offering the raffle. Checkout receipts and refund references are unique. A receipt, the funding change and the ledger entry commit together. An unmatched raffle receipt is available in the board raffle API. The board can read back the actual Stripe fee after settlement.

The daily sponsorship check compares outstanding funded raffles with their host and sponsorship. A cancelled or postponed host, an ended sponsorship or the end of the paid term puts the raffle on hold. The board resolves the flags, confirms prize readiness and decides any refund separately. Resuming after entries opened restores the paused stage with the original cutoff, rules and draw.

# Related specs

None.
