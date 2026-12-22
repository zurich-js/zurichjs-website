-- A sponsor asks for a person to be added, and the board adds or declines them
-- (owner, 1st December 2026; docs/domains/sponsorship/overview.md, "People").
create table sponsor_contact_requests (
  id uuid primary key default gen_random_uuid(),
  sponsor_id uuid not null references sponsors (id) on delete restrict,
  name text not null check (length(name) between 1 and 200),
  email citext not null check (email ~ '^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$'),
  note text check (note is null or length(note) <= 300),
  -- Null once the contact who asked is removed.
  requested_by uuid references sponsor_contacts (id) on delete set null,
  created_at timestamptz not null default now(),
  status text not null default 'open' check (status in ('open', 'added', 'declined')),
  resolved_at timestamptz,
  resolved_by text check (resolved_by in ('sponsor', 'board', 'stripe', 'script')),
  constraint resolved_when_not_open check ((status = 'open') = (resolved_at is null) and (resolved_at is null) = (resolved_by is null))
);

create unique index sponsor_contact_requests_one_open on sponsor_contact_requests (sponsor_id, email) where status = 'open';
create index sponsor_contact_requests_requested_by_idx on sponsor_contact_requests (requested_by);
