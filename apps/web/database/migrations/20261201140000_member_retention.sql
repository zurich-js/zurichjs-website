-- Anonymising a member reaches every place their data is (docs/domains/membership/overview.md, Data
-- retention). member_anonymise cleared the member row, the names on certificates and the sign-in
-- account. Now it also:
--   * refuses while paid time is left, a payment page is open, a billing change still has to reach
--     Stripe, or an account that signed in for this member has a membership on another record now;
--   * removes the Stripe customer and subscription ids kept next to the row (invoice and charge ids
--     stay: they tie a certificate to the payment record the accounts keep in Stripe);
--   * takes personal data out of the history: a resignation's note, Stripe customer and subscription
--     ids, and the sign-in ids of the member. Who on the board did what, and when, stays;
--   * deletes every sign-in account the member used (an email change leaves the old one behind),
--     except one that still belongs to another member or to a sponsor's contact.

-- What stays of an event's payload. Anything not listed here goes.
create function member_event_kept(p_payload jsonb) returns jsonb
language sql immutable as $$
  select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) from jsonb_each(p_payload)
  where key in ('source', 'fields', 'version', 'number', 'certificate', 'invoice', 'charge', 'amount', 'periodStart', 'periodEnd', 'paidFrom',
                'reason', 'reasons', 'undo', 'wasConfirmed', 'invited', 'switchedToAutomatic', 'subscriptionStatus', 'event')
$$;

-- Still append-only, with one exception: the redaction above, in the transaction that anonymises the
-- member (now() is the transaction's time, and member_anonymise runs once per member).
create or replace function member_events_append_only() returns trigger
language plpgsql as $$
begin
  if tg_op = 'UPDATE'
    and (new.id, new.member_id, new.type, new.from_status, new.to_status, new.actor_kind, new.at)
      is not distinct from (old.id, old.member_id, old.type, old.from_status, old.to_status, old.actor_kind, old.at)
    and new.payload = member_event_kept(old.payload)
    and (new.actor_id = old.actor_id or (new.actor_id = 'anonymised' and old.actor_kind in ('member', 'stripe')))
    and exists (select 1 from members where id = old.member_id and anonymised_at = now())
  then
    return new;
  end if;
  raise exception 'member_events is append-only' using errcode = 'P0001';
end;
$$;

create or replace function member_anonymise(p_id uuid, p_actor_id text, p_retention interval default interval '1 year')
returns void
language plpgsql as $$
declare
  m members;
begin
  if p_retention < interval '1 year' then
    raise exception 'member_retention_too_short' using errcode = 'P0001';
  end if;
  select * into m from members where id = p_id for update;
  if m.id is null then
    raise exception 'member_not_found' using errcode = 'P0002';
  end if;
  if m.anonymised_at is not null then
    raise exception 'member_already_anonymised' using errcode = 'P0001';
  end if;
  if m.status <> 'ended' or m.ended_at > now() - p_retention or m.paid_until > current_date then
    raise exception 'member_retention_not_reached' using errcode = 'P0001';
  end if;
  if exists (select 1 from member_checkout_attempts where member_id = p_id and (attempt->>'expiresAt')::bigint > extract(epoch from now()))
    or exists (select 1 from member_deliveries where member_id = p_id and payload->>'kind' in ('renewal', 'billing-email'))
  then
    raise exception 'member_payment_work_open' using errcode = 'P0001';
  end if;
  if exists (
    select 1 from members o
    where o.id <> p_id and o.status <> 'ended'
      and o.user_id in (select actor_id from member_events where member_id = p_id and actor_kind = 'member')
  ) then
    raise exception 'member_rejoined' using errcode = 'P0001';
  end if;

  update members set
    email = 'anonymised-' || m.id || '@members.invalid',
    name = 'Anonymised',
    kind = 'person',
    organisation_name = null,
    notes = null,
    birth_date = null,
    street = null,
    postal_code = null,
    city = null,
    phone = null,
    user_id = null,
    stripe_customer_id = null,
    stripe_subscription_id = null,
    anonymised_at = now()
  where id = p_id;
  update certificates set name = 'Anonymised', organisation_name = null where member_id = p_id;
  delete from member_invoice_outcomes where member_id = p_id;
  delete from member_retired_subscriptions where member_id = p_id;

  -- Before the history is redacted: it names the accounts the member signed in with.
  delete from "user" u
  where (u.id = m.user_id
      or u.email::citext = m.email
      or u.id in (select actor_id from member_events where member_id = p_id and actor_kind = 'member'))
    and not exists (select 1 from members o where o.user_id = u.id or o.email = u.email::citext)
    and not exists (select 1 from sponsor_contacts c where c.user_id = u.id or c.email = u.email::citext);

  update member_events set
    payload = member_event_kept(payload),
    actor_id = case when actor_kind = 'member' or (actor_kind = 'stripe' and actor_id ~ '^(cus|sub)_') then 'anonymised' else actor_id end
  where member_id = p_id;

  insert into member_events (member_id, type, actor_kind, actor_id)
  values (p_id, 'anonymised', 'script', p_actor_id);
end;
$$;
