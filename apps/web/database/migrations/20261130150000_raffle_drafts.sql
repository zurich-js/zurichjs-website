-- The board adds a raffle for a sponsor (owner, 30th November 2026; docs/domains/sponsorship/raffles.md,
-- "Added by the board"). `draft`: prepared by the board and not offered yet. `discarded`: a draft the board
-- dropped. The sponsor sees neither, and neither has an offer or money.
-- `request_id` is one use of the board's form: a double click or a retry after a lost answer adds nothing.
-- `fee_choice` is who the board said pays Stripe's fee. Both are null for a sponsor's own proposal.
alter table raffles
  add column request_id uuid unique,
  add column fee_choice text check (fee_choice is null or fee_choice in ('absorb', 'pass_through')),
  drop constraint raffles_stage_check,
  add constraint raffles_stage_check
    check (stage in ('draft', 'discarded', 'proposed', 'offered', 'ready', 'open', 'closed', 'drawn', 'fulfilled', 'on_hold', 'declined', 'cancelled')),
  drop constraint raffle_offer_terms,
  add constraint raffle_offer_terms check (stage in ('draft', 'discarded', 'proposed', 'declined', 'cancelled') or terms_version is not null),
  add constraint raffle_draft check (
    stage not in ('draft', 'discarded')
    or (request_id is not null and funding = 'unpaid' and amount_minor is null and quote_id is null and terms_version is null and payment_link_id is null)
  );
