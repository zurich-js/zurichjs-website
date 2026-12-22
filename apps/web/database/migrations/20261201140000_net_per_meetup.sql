-- Stripe's fee inside the price of a one-time sponsorship (owner, 1st December 2026;
-- docs/domains/sponsorship/fees.md, "The fee in the price"). `net_per_meetup` is what the board wants to
-- receive per meetup (CHF); null: ZurichJS absorbs the fee. `price_per_meetup` stays the only number
-- anything charges. `net_for_price` is the price the net belongs to.
alter table sponsors
  add column net_per_meetup int check (net_per_meetup is null or net_per_meetup >= 1),
  add column net_for_price int,
  add constraint net_within_price check (
    (net_per_meetup is null and net_for_price is null)
    or (net_per_meetup is not null and net_for_price is not null and price_per_meetup is not null
        and net_for_price = price_per_meetup and net_per_meetup <= price_per_meetup
        and cycle = 'once' and payment_mode = 'card' and source <> 'self_serve'));

-- The net goes when its price changes without it (older code, a sponsor who sponsors again), or when the
-- sponsorship becomes recurring or is paid by bank transfer: what is shown is never another price's split.
-- It is refused next to an open offer that adds the fee. A row update holds the row's lock here, and the
-- offer takes the same lock below, so each sees what the other committed.
create function sponsors_net_rules() returns trigger language plpgsql as $$
begin
  if new.net_per_meetup is not distinct from old.net_per_meetup and new.net_for_price is not distinct from old.net_for_price then
    if new.price_per_meetup is distinct from old.price_per_meetup or new.cycle <> 'once' or new.payment_mode <> 'card' then
      new.net_per_meetup := null;
      new.net_for_price := null;
    end if;
  elsif new.net_per_meetup is not null and exists (
    select 1 from payment_quotes q
    where q.sponsor_id = new.id and q.subject = 'sponsorship' and q.status = 'open' and q.fee_choice = 'pass_through') then
    raise exception 'an open offer adds the fee' using errcode = 'check_violation', constraint = 'net_beside_fee_offer';
  end if;
  return new;
end $$;
create trigger sponsors_net_rules before update on sponsors
  for each row execute function sponsors_net_rules();

create function quote_fee_once() returns trigger language plpgsql as $$
declare net int;
begin
  select net_per_meetup into net from sponsors where id = new.sponsor_id for update;
  if net is not null then
    raise exception 'the price covers the fee' using errcode = 'check_violation', constraint = 'quote_fee_in_price';
  end if;
  return new;
end $$;
create trigger quote_fee_once before insert on payment_quotes
  for each row when (new.subject = 'sponsorship' and new.fee_choice = 'pass_through') execute function quote_fee_once();
