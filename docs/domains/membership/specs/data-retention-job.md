---
type: Spec
title: Scheduled anonymisation of ended memberships
description: A scheduled job that anonymises member data one year after a membership ends, using the existing member_anonymise database function.
tags: [membership, privacy, retention]
timestamp: '2026-12-01T00:00:00Z'
status: shipped
domain: membership
systems: [web, membership]
---

# Outcome

Shipped on 1st December 2026. The retention rule is decided (owner, 6th November 2026): member data is kept for one year after the membership ends, then anonymised. The daily membership job does it; how it works is in [Membership](/domains/membership/overview.md) (Data retention).

## Requirements and acceptance

- A scheduled job finds memberships that ended more than a year ago and are not anonymised, and calls `member_anonymise` for each, recording the actor. Met: `apps/web/netlify/functions/membership-daily.mts`.
- Personal fields, notes and Stripe customer and subscription ids are removed, wherever the database keeps them; the row stays as a count with its level and dates; the audit log records the change. Met.
- Stripe records are never touched: they are the payment records for the accounts. Met.
- A member who joined again, whose membership runs or who has an open invoice is never anonymised. Met.
- It is safe to run twice and on an empty set; it never runs against a deploy preview's database with production data (previews have their own empty databases, and scheduled functions run on the production deploy only). Met.
- Tested on a local Postgres like the other database tests. Met: `apps/web/test/member-retention-db.test.ts`, with `apps/web/test/member-retention.test.ts` for the in-memory store.

## Affected concepts

- [Membership](/domains/membership/overview.md) (Data retention)

## Open decisions

- Swiss bookkeeping retention (likely 10 years, OR Art. 958f) to confirm with whoever keeps the books. It affects Stripe, not the member database.
