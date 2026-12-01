---
type: Domain
title: Processing fees
description: Who covers card processing fees on a board offer, the fee gate that keeps "Sponsor covers the fees" off until a tariff exists, and the frozen quote every payment link records.
tags: [sponsorship, stripe, fees]
timestamp: '2026-12-01T00:00:00Z'
---

# Processing fees

Source: `packages/sponsorship/src/fees.ts` (the arithmetic, pure), `packages/sponsorship/src/fee-store.ts` (tariffs and quotes in memory and Postgres), `apps/web/src/server/sponsor-fees.ts`, `apps/web/src/server/sponsor-policy.ts` (the approved policies), the migration `apps/web/database/migrations/20261124100000_fee_quotes.sql`, the admin route `apps/web/src/pages/api/membership/admin/fees.ts` the payment link route `apps/web/src/pages/api/membership/admin/sponsors/[id]/payment-link.ts`, the recurring routes `apps/web/src/pages/api/membership/admin/sponsors/[id]/fees.ts` and `apps/web/src/pages/api/sponsorship/fees.ts`, and the migration `apps/web/database/migrations/20261124120000_recurring_quotes.sql`. The fee in the price: `packages/sponsorship/src/fee-in-price.ts`, `apps/web/src/server/sponsor-price.ts` and the migration `apps/web/database/migrations/20261201140000_net_per_meetup.sql`.

## Who covers the fees

For each offer the board sends, it chooses **ZurichJS covers the fees** (the default) or **Sponsor covers the fees**: on a one-time sponsorship's payment link, and on a recurring sponsorship (open the sponsor › Processing fees). Sponsorships a sponsor starts on their own without an offer, and those paid by bank transfer, are always "ZurichJS covers the fees".

On a one-time sponsorship the price itself can also cover the fee. That is set with the meetups and the price, before any link, and applies to a payment on the account page too.

## The fee in the price

For a one-time sponsorship the board sets the amount per meetup and who pays Stripe's fee, in **Meetups and price** (while it waits for payment) and when inviting (owner, 1st December 2026).

- **ZurichJS absorbs it** (the default): the amount is the price.
- **The sponsor pays it:** the amount is what ZurichJS receives per meetup, `net_per_meetup`. `price_per_meetup` is worked out from it and stays the only number anything charges. An empty amount is the list price.
- **The price** is the gross-up of one meetup paid on its own, rounded up to a whole franc (`priceCoveringFee`). It does not depend on how many meetups there are, so a change of the meetups never leaves ZurichJS less than the amount at the tariff. The sponsor pays less than CHF 2 per meetup more than the exact figure: the rounding, and the fixed CHF 0.30 counted once per meetup. CHF 700 becomes CHF 724.
- **Checked by the server:** the form shows the price, and the server works it out again from the latest tariff. A different price is refused (409) and the form reads the tariff again. It needs the fee gate below. A price above CHF 100’000 per meetup is refused, and so is a total above CHF 1’000’000, the most an offer can be, with or without the fee. Changing the meetups while it waits for payment works the price out again from the latest tariff.
- **The form never changes the payer by itself:** fee settings that are loading, did not load or are closed keep the saved choice and block saving. What it reports is what the server answered.
- **Only for a sponsorship the board set up and paid by card.** A sponsor who started on their own chooses the meetup and tier when they pay, so ZurichJS absorbs the fee (the form says so, the server refuses).
- **The net belongs to one price** (`net_for_price`). The database accepts it only with that price, on a one-time sponsorship paid by card that the board set up, and at most the price. It drops the net when the price changes without it (older code, a sponsor who sponsors again), when the sponsorship becomes recurring, and when a bank transfer pays it: the split disappears, and no text names another price's fee.
- **Never twice:** a payment link charges the price, and "Sponsor covers the fees" is hidden and refused. The database refuses an offer that adds the fee to a price that covers it, and a price that covers the fee next to an open offer that adds it. Both take the sponsor's row lock, so two organisers at once, or older code, cannot end with both.
- **Told everywhere from the stored numbers:** the admin summary and list, the emails with the plan (price, payment processing fee, total), the sponsor page (the price, the offer and the Pay step), the summary stored with the signature, Slack and the Slack agent. Stripe's payment page and receipt show the total as one line. The admin form says so.
- **Mixed versions:** the form sends `pricePerMeetup`, what the sponsor pays, in both cases. A server that does not know the fee in the price saves that price, without the split.
- **An old admin page** that sends the price without saying who pays the fee is refused (409) when the price covers it, and asks for a reload. After a rollback an older server saves the price and drops the split, so an offer that adds the fee is possible again: check the price before sending one.
- **Once paid** by card the price and the net stay. Moving the meetups changes neither.

Known limits:

- A sponsor who opened Checkout in the moment the board saves another price can pay the earlier price: the open page is closed before the price is written, and a page opened in between is not. This was so before the fee in the price and is the same for any change of the price or the meetups.

## The fee gate

Each offer passes Stripe's fee on to the sponsor or ZurichJS absorbs it (owner, 30th November 2026). Passing it on is approved: `feePassThrough` in `apps/web/src/server/sponsor-policy.ts`. The card tariff is fixed: Stripe's rate for international cards in Switzerland, 3.25% plus CHF 0.30, for every card (owner, 30th November 2026). The migration `apps/web/database/migrations/20261130200000_stripe_card_tariff.sql` holds it. Tariffs are append-only, so a new Stripe rate is a new migration, and earlier quotes keep theirs. Stripe's fees for invoices, subscription billing and currency conversion are not in it.

## Quotes

A quote is the one record of what a sponsor agreed to pay (`payment_quotes`).

- **Every payment link freezes a quote:** purpose, base, fee and total in rappen, the fee choice, the tariff and policy versions, and the formula. The database refuses any change to those figures; the status only moves forward (open, then paid, superseded or void).
- **Arithmetic on the server, in integers:** rates are parts per million. For rate `r` and fixed fee `f`, the total that leaves the base `B` after fees is `G = ceil((B + f) / (1 - r))`, and the fee is `G - B` (`gross-up-v1`). Adding `r × B` would under-recover, because the fee applies to the fee too. The browser shows quotes and never computes one; for the fee in the price it shows a figure the server checks.
- **A new link is a new quote:** it switches the old link off first and supersedes its quote. There is one open quote per sponsorship.
- **Stripe:** a fee passed on by a quote is its own line, "Payment processing fee", so the payment page and the receipt show base, fee and total apart. The link and its payment carry `quoteId` in their metadata.
- **The sponsor sees the offer first:** while the sponsorship waits for payment, `/partners/account` shows what it is for, the amount, the fee and the total, with a button to the link. An offer where the sponsor covers the fees is paid through its link only: starting Checkout on the account page is refused, so the total they agreed to is the total they pay.

## Payments

The board previews the amount, fee, total and estimated net before creating the link. Each Stripe session has its own receipt. Only a payment matching the sponsor, subject, link, currency and frozen total pays the open quote. Other payments wait for a decision under **Card payments** on the sponsor's board page. The board can apply a reviewed payment to a pending one-time sponsorship or record how it was settled. Refunds are handled in Stripe. **Check actual fees with Stripe** reads the balance transaction and records the actual fee and net separately from the original estimate.

## Recurring sponsorships

A recurring quote names its interval (month, quarter or year) and is worked out for the sponsorship's current plan. It is **accepted** once the sponsor agreed, and stays in force for every renewal until a newer accepted quote supersedes it (one in force per sponsorship).

- **Not started yet:** the board saves an offer; any open Checkout page is closed. The account page shows the amount, the fee and the total per period, and the start form has an unticked box "I agree to pay the card processing fee of … a separate line on every renewal". Starting is refused without the tick, or with another plan than the offer's. Checkout then carries the fee as its own recurring line, and the webhook records the acceptance (contact, time) when the subscription starts.
- **Running by card:** the board offers either fee choice. The offer queues a change invitation. The sponsor confirms the displayed quote ID. Stripe updates the identified processing fee item without proration. A retry verifies the item against its quote before recording acceptance. An unrecognised subscription line requires board reconciliation.
- **Renewals and receipts** carry the fee as its own line. The sponsorship price identifies the base plan and its billing period.
- **Changing plans with a fee in force.** The board sends a quote for the new base price, fee and billing interval. The sponsor sees the renewal total and the amount due on confirmation. Confirming a renewal schedules both price lines together. The previous quote stays in force until Stripe applies the new plan. Keeping the current plan cancels the scheduled offer.
- **Prorated upgrades.** An immediate upgrade requires an explicitly approved treatment: `feeProration` in `apps/web/src/server/sponsor-policy.ts`. The approved one prorates the base and the fee together, using Stripe. The offer freezes Stripe’s CHF invoice preview and its timestamp. Confirmation checks the preview again before charging. A different treatment requires implementation before enabling it.
- **Retrying a quoted upgrade.** A definite card refusal releases that confirmation. The sponsor can review and confirm the offer again, or the board can replace it. An unknown response keeps the same signer and Stripe key. The board sees that confirmation is in progress until Stripe answers. If Stripe applied both price lines, the sponsor’s retry records the accepted quote even after the billing period ends. If the subscription renewed on the previous plan and fee instead, the offer expired: the sponsor’s retry or the board’s next offer voids it, and the board can send a new one.

## The fee policy (version 2026-11-30)

When a sponsor agrees to cover the fee, ZurichJS adds a separate line, "Payment processing fee", to the payment. It is calculated from the card tariff named on the offer so that ZurichJS receives the agreed amount after fees. The sponsor sees the amount, the fee and the total before paying, and the receipt shows the fee as its own line. The fee is an estimate. ZurichJS does not charge or refund the difference to the actual fee.

Open for the owner: whether a fee passed on is returned with a refund; VAT.

## Related concepts

- [Sponsorship](/domains/sponsorship/overview.md), [Sponsorship payments and API](/domains/sponsorship/api.md), [Sponsorship frontend](/domains/sponsorship/frontend.md)
- [Stripe](/systems/stripe.md)

# Related specs

None.
