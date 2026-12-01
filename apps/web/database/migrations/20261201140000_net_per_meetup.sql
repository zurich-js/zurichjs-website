-- Stripe's fee inside the price of a one-time sponsorship (owner, 1st December 2026;
-- docs/domains/sponsorship/fees.md, "The fee in the price"). `net_per_meetup` is what the board wants to
-- receive per meetup (CHF); null: ZurichJS absorbs the fee. `price_per_meetup` stays the only number
-- anything charges.
alter table sponsors
  add column net_per_meetup int check (net_per_meetup is null or net_per_meetup >= 1),
  add constraint net_within_price check (
    net_per_meetup is null
    or (price_per_meetup is not null and net_per_meetup <= price_per_meetup and cycle = 'once'));

-- A sponsor who sponsors again (the list price again) or moves to a recurring plan drops it. Only an
-- update that leaves the net alone; one that sets it is checked.
create function sponsors_drop_net() returns trigger language plpgsql as $$
begin
  if new.net_per_meetup is not distinct from old.net_per_meetup and (new.cycle <> 'once' or new.price_per_meetup is null) then
    new.net_per_meetup := null;
  end if;
  return new;
end $$;
create trigger sponsors_drop_net before update on sponsors
  for each row execute function sponsors_drop_net();
