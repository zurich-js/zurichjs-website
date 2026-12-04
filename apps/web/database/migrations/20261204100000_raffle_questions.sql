-- Raffle questions (owner, 4th December 2026; docs/domains/sponsorship/raffles.md, "Questions").
-- The board sets up to five questions for a raffle's entry form before entries open; opening freezes them.
-- Each entry keeps its answers by question id. Only the board sees them, and erasing a raffle's entries
-- empties them with the name and email.
alter table raffles
  add column questions jsonb not null default '[]'::jsonb
    check (jsonb_typeof(questions) = 'array' and jsonb_array_length(questions) <= 5);

alter table raffle_entries
  add column answers jsonb not null default '{}'::jsonb
    check (jsonb_typeof(answers) = 'object');

create function raffle_questions_frozen() returns trigger
language plpgsql as $$
begin
  if old.opened_at is not null and new.questions is distinct from old.questions then
    raise exception 'a raffle''s questions are frozen once entries open' using errcode = 'P0001';
  end if;
  return new;
end $$;

create trigger raffle_questions_frozen before update on raffles
  for each row execute function raffle_questions_frozen();
