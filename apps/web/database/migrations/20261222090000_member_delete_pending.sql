-- Deleting a sign-up that never became a membership (owner, 22nd December 2026), from Slack
-- (apps/web/src/server/membership-actions.ts). Everyone else is kept, and anonymised a year after
-- the membership ends (member_anonymise).

-- The history stays append-only, except for the member that member_delete_pending is deleting
-- in this transaction.
create or replace function member_events_append_only() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' and old.member_id::text = current_setting('zurichjs.deleting_member', true) then
    return old;
  end if;
  raise exception 'member_events is append-only' using errcode = 'P0001';
end;
$$;

create function member_delete_pending(p_id uuid) returns void
language plpgsql as $$
declare
  m members;
begin
  select * into m from members where id = p_id for update;
  if m.id is null then
    raise exception 'member_not_found' using errcode = 'P0002';
  end if;
  -- Pending now, never a member before, and nothing paid or subscribed.
  if m.status <> 'pending' or m.joined_at is not null or m.paid_until is not null or m.stripe_subscription_id is not null
    or exists (select 1 from member_events where member_id = p_id and to_status is not null and to_status <> 'pending')
    or exists (select 1 from certificates where member_id = p_id)
    or exists (select 1 from member_invoice_outcomes where member_id = p_id)
    or exists (select 1 from member_retired_subscriptions where member_id = p_id)
  then
    raise exception 'member_not_deletable' using errcode = 'P0001';
  end if;
  perform set_config('zurichjs.deleting_member', p_id::text, true);
  delete from member_events where member_id = p_id;
  perform set_config('zurichjs.deleting_member', '', true);
  delete from terms_acceptances where member_id = p_id;
  -- Checkout attempts and unsent notices go with the member (on delete cascade).
  delete from members where id = p_id;
  -- Their sign-in too, unless they also sign in for a sponsor.
  delete from "user" where id = m.user_id and not exists (select 1 from sponsor_contacts where user_id = m.user_id);
end;
$$;
