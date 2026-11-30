-- What a partner did at meetups, so no partner fact lives in code (docs/domains/partners/overview.md):
--   venue_names       how an event's location names them, which makes them its host
--   supported_events  [{ "event": <slug>, "role": "venue" | "food" | "sponsor" | "community" }]
-- A sponsorship's partner must exist. Not validated yet: links made before the table is seeded stay.
alter table partners
  add column venue_names text[] not null default '{}',
  add column supported_events jsonb not null default '[]' check (jsonb_typeof(supported_events) = 'array');

-- Databases seeded before these columns existed (local ones).
update partners set venue_names = v.names
from (values ('ginetta', array['Ginetta']), ('novu', array['novu']), ('getyourguide', array['GetYourGuide', 'Get YourGuide', 'GetYour Guide', 'Get Your Guide']),
  ('smallpdf', array['Smallpdf']), ('orbiz-josef', array['Orbiz'])) as v (id, names)
where partners.id = v.id;
update partners set supported_events = v.events::jsonb
from (values ('getyourguide', '[{"event":"sep-2026","role":"venue"}]'), ('gyff', '[{"event":"sep-2026","role":"sponsor"}]'),
  ('fin', '[{"event":"sep-2026","role":"sponsor"}]'), ('dynatrace', '[{"event":"pro-zurichjs-meetup-9","role":"sponsor"}]')) as v (id, events)
where partners.id = v.id;

alter table sponsors add constraint sponsors_partner_fkey foreign key (partner_id) references partners (id) not valid;
