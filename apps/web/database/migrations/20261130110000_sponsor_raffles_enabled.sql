-- Raffle add-ons are offered only to sponsors the board set up (owner, 30th November 2026;
-- docs/domains/sponsorship/raffles.md, "Set up by the board"). A raffle that exists already is never touched.
alter table sponsors add column raffles_enabled boolean not null default false;
