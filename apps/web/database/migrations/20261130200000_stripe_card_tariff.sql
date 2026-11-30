-- The one card tariff (owner, 30th November 2026): Stripe's rate for international cards in
-- Switzerland, 3.25% plus CHF 0.30 (https://stripe.com/en-ch/pricing, read on 30th November 2026).
-- Tariffs are append-only: a new Stripe rate is a new row in a new migration.
insert into fee_tariffs (version, rate_ppm, fixed_minor, note, entered_by)
values ('stripe-ch-international-2026-11', 32500, 30, 'Stripe, international cards, https://stripe.com/en-ch/pricing', 'migration')
on conflict (version) do nothing;
