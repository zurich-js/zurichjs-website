-- The raffle entry page (docs/domains/sponsorship/raffles.md, "The entry page"). The board sets it
-- before entries open and opening freezes it:
--   sponsor_role           'supported' ("Raffle supported by") or 'on_behalf' ("Run by ZurichJS on behalf of").
--                          ZurichJS runs the raffle and keeps the entries either way.
--   sponsor_privacy_url    the sponsor's own privacy notice, linked on the entry page (optional).
--   questions              up to three optional questions: [{ id, label, kind: single|multi|text, options }].
--   planned_share_purpose  what the board plans to ask entrants to share for; used only if the sharing
--                          gate is open when entries open (then frozen as share_purpose).
-- Entrants' answers live on the entry, are erased with it, never reach raffle_events or Slack, and reach
-- the sponsor only in a release that includes the 'answers' field, narrowed to valid consent.

alter table raffles
  add column sponsor_role text not null default 'supported' check (sponsor_role in ('supported', 'on_behalf')),
  add column sponsor_privacy_url text check (sponsor_privacy_url is null or (sponsor_privacy_url ~ '^https://' and length(sponsor_privacy_url) <= 500)),
  add column questions jsonb not null default '[]'::jsonb
    check (jsonb_typeof(questions) = 'array' and jsonb_array_length(questions) <= 3 and pg_column_size(questions) <= 8000),
  add column planned_share_purpose text check (planned_share_purpose is null or length(planned_share_purpose) between 10 and 300);

create or replace function raffles_frozen_terms() returns trigger
language plpgsql as $$
begin
  if old.opened_at is not null and (new.prize, new.quantity, new.event_id, new.event_date, new.rules_version, new.rules_url, new.closes_at, new.opened_at, new.sponsor_id,
                                    new.share_purpose, new.share_privacy_url, new.sharing_version,
                                    new.sponsor_role, new.sponsor_privacy_url, new.questions)
     is distinct from (old.prize, old.quantity, old.event_id, old.event_date, old.rules_version, old.rules_url, old.closes_at, old.opened_at, old.sponsor_id,
                       old.share_purpose, old.share_privacy_url, old.sharing_version,
                       old.sponsor_role, old.sponsor_privacy_url, old.questions) then
    raise exception 'a raffle''s terms are frozen once entries open' using errcode = 'P0001';
  end if;
  return new;
end $$;

alter table raffle_entries
  add column answers jsonb not null default '{}'::jsonb
    check (jsonb_typeof(answers) = 'object' and pg_column_size(answers) <= 4000);

alter table raffle_shares
  drop constraint raffle_shares_fields_check,
  add constraint raffle_shares_fields_check check (array_length(fields, 1) >= 1 and fields <@ array['name', 'email', 'answers']);
