-- JDF Public Safety: one profile per person (the CRM). Lane G.
-- NOT APPLIED ANYWHERE. Written only; the orchestrator applies it.
-- Run after db/schema.sql, db/training.sql (is_staff()), db/square.sql, db/founders.sql and db/email.sql. Safe to re-run.
--
-- The idea
--   A "person" is a lower-cased email address. Every table that holds an email feeds the same person:
--     auth profiles (members), donors, gifts, subscriptions, newsletter subscribers, class registrations
--     (through the member's profile), contact messages, help-widget messages, concern reports.
--   The `people` view returns exactly one row per person, never a duplicate, with tags DERIVED from the data:
--     Donor, Monthly donor, Founders Club (the seat number is in founder_number), Member: approved | pending | blocked,
--     Class attendee, Newsletter (confirmed only), Alerts opt-in (the donor ticked "text me safety alerts").
--   Staff add their own free tags and a note. They never edit the derived tags: those come from the data.
--   If a person changes email, staff MERGE the two addresses (merge_people). Nothing is deleted or moved in the
--   source tables: the old address simply becomes an alias of the new one, so both histories show on one profile.
--
-- Who can read it
--   * `people` is a view that reads gifts and messages, so it is reachable ONLY by the server's secret key
--     (api/admin-people.js, which re-checks the caller's staff token on every request).
--   * staff_people() is the same data for a signed-in staff member's own token: it returns rows only when
--     is_staff() is true, so a member or a visitor gets 0 rows.
--   * The three small tables (people_tags, people_notes, people_merges) have row level security with a staff-only
--     policy. Members and visitors see nothing and cannot write.
--   * Concern reports are counted (so staff see that a person filed one) but their text is never in this view.

create extension if not exists pgcrypto;

-- ---------- aliases: an old address that now belongs to another person -------
create table if not exists people_merges (
  from_email  text primary key check (from_email = lower(from_email)),
  into_email  text not null check (into_email = lower(into_email) and into_email <> from_email),
  merged_by   uuid,
  merged_at   timestamptz not null default now()
);
create index if not exists people_merges_into_idx on people_merges (into_email);

-- ---------- staff free tags and notes ----------------------------------------
create table if not exists people_tags (
  email       text not null check (email = lower(email)),
  tag         text not null check (char_length(tag) between 1 and 40),
  created_by  uuid,
  created_at  timestamptz not null default now(),
  primary key (email, tag)
);
create table if not exists people_notes (
  email       text primary key check (email = lower(email)),
  note        text not null default '' check (char_length(note) <= 8000),
  updated_at  timestamptz not null default now(),
  updated_by  uuid
);

-- A pending monthly amount change: Square swaps the plan on the next billing date, so until then the
-- subscription still bills the old amount. The webhook matches either amount and then makes the new one current.
alter table subscriptions add column if not exists pending_amount_cents integer
  check (pending_amount_cents is null or pending_amount_cents >= 100);

-- ---------- the canonical email of a person -----------------------------------
create or replace function person_key(p text) returns text
language sql stable security definer set search_path = public as $$
  select case when p is null or btrim(p) = '' then null
              else coalesce((select m.into_email from people_merges m where m.from_email = lower(btrim(p))), lower(btrim(p))) end
$$;

-- ---------- the people view ---------------------------------------------------
-- Money is integer cents. A gift counts when its status is completed or partially_refunded, at the amount kept
-- (gift minus refund). "This year" is the calendar year in Los Angeles.
create or replace view people as
with
gifts as (
  select person_key(coalesce(d.donor_email, dn.email)) as k,
         d.status, d.fund, d.founder_number, d.paid_at,
         greatest(d.amount_cents - least(coalesce(d.refunded_cents, 0), d.amount_cents), 0) as net_cents
  from donations d left join donors dn on dn.id = d.donor_id
  where coalesce(d.donor_email, dn.email) is not null
),
counted as (select * from gifts where status in ('completed', 'partially_refunded') and net_cents > 0),
gift_tot as (
  select k,
         count(*)::int as gifts,
         sum(net_cents)::bigint as lifetime_cents,
         coalesce(sum(net_cents) filter (where (paid_at at time zone 'America/Los_Angeles')
                  >= date_trunc('year', now() at time zone 'America/Los_Angeles')), 0)::bigint as this_year_cents,
         min(paid_at) as first_gift_at,
         max(paid_at) as last_gift_at,
         array_agg(distinct fund) as funds,
         min(founder_number) as founder_number
  from counted group by k
),
subs as (
  select person_key(coalesce(s.donor_email, dn.email)) as k, s.status, s.amount_cents, s.canceled_at
  from subscriptions s left join donors dn on dn.id = s.donor_id
  where coalesce(s.donor_email, dn.email) is not null
),
sub_tot as (
  select k,
         coalesce(sum(amount_cents) filter (where lower(status) = 'active' and canceled_at is null), 0)::bigint as active_monthly_cents,
         count(*)::int as subscriptions
  from subs group by k
),
donor_info as (
  select person_key(email) as k,
         max(nullif(btrim(coalesce(first_name, '') || ' ' || coalesce(last_name, '')), '')) as name,
         max(phone) as phone,
         bool_or(sms_consent) as sms
  from donors group by 1
),
prof as (
  select person_key(email) as k,
         (array_agg(id order by created_at))[1] as profile_id,
         max(full_name) as full_name,
         max(phone) as phone,
         case when bool_or(status = 'blocked') then 'blocked'
              when bool_or(status = 'approved') then 'approved' else 'pending' end as status
  from profiles where email is not null group by 1
),
regs as (
  select person_key(p.email) as k, count(*)::int as classes
  from registrations r join profiles p on p.id = r.user_id
  where r.status = 'confirmed' and p.email is not null group by 1
),
subr as (
  select person_key(email) as k, bool_or(status = 'confirmed') as newsletter, max(first_name) as first_name
  from subscribers group by 1
),
msgs as (
  select person_key(email) as k,
         max(name) as name,
         count(*) filter (where coalesce(payload ->> 'source', '') <> 'help-widget')::int as messages,
         count(*) filter (where payload ->> 'source' = 'help-widget')::int as widget_messages,
         max(created_at) as last_message_at
  from contact_messages where email is not null group by 1
),
concerns as (
  select person_key(reporter_email) as k, max(reporter_name) as name, count(*)::int as concerns
  from concern_reports where reporter_email is not null group by 1
),
stags as (
  select person_key(email) as k, array_agg(tag order by tag) as staff_tags from people_tags group by 1
),
snotes as (
  select person_key(email) as k, max(note) as note from people_notes group by 1
),
aliases as (
  select into_email as k, array_agg(from_email order by from_email) as merged_from from people_merges group by 1
),
keys as (
  select k from gift_tot union select k from sub_tot union select k from donor_info union select k from prof
  union select k from subr union select k from msgs union select k from concerns
)
select
  keys.k                                                          as email,
  coalesce(pr.full_name, di.name, sr.first_name, ms.name, cn.name) as name,
  coalesce(pr.phone, di.phone)                                    as phone,
  array_remove(array[
    case when coalesce(gt.gifts, 0) > 0 then 'Donor' end,
    case when coalesce(st.active_monthly_cents, 0) > 0 then 'Monthly donor' end,
    case when gt.founder_number is not null then 'Founders Club' end,
    case when pr.status is not null then 'Member: ' || pr.status end,
    case when coalesce(rg.classes, 0) > 0 then 'Class attendee' end,
    case when coalesce(sr.newsletter, false) then 'Newsletter' end,
    case when coalesce(di.sms, false) then 'Alerts opt-in' end
  ]::text[], null)                                                as tags,
  coalesce(tg.staff_tags, '{}'::text[])                           as staff_tags,
  gt.founder_number                                               as founder_number,
  pr.status                                                       as member_status,
  pr.profile_id                                                   as profile_id,
  coalesce(gt.gifts, 0)                                           as gifts,
  coalesce(gt.lifetime_cents, 0)                                  as lifetime_cents,
  coalesce(gt.this_year_cents, 0)                                 as this_year_cents,
  gt.first_gift_at                                                as first_gift_at,
  gt.last_gift_at                                                 as last_gift_at,
  coalesce(st.active_monthly_cents, 0)                            as active_monthly_cents,
  coalesce(st.subscriptions, 0)                                   as subscriptions,
  coalesce(gt.funds, '{}'::text[])                                as funds,
  coalesce(rg.classes, 0)                                         as classes,
  coalesce(sr.newsletter, false)                                  as newsletter,
  coalesce(di.sms, false)                                         as alerts_opt_in,
  coalesce(ms.messages, 0)                                        as messages,
  coalesce(ms.widget_messages, 0)                                 as widget_messages,
  coalesce(cn.concerns, 0)                                        as concerns,
  ms.last_message_at                                              as last_message_at,
  coalesce(sn.note, '')                                           as note,
  coalesce(al.merged_from, '{}'::text[])                          as merged_from
from keys
left join gift_tot  gt on gt.k = keys.k
left join sub_tot   st on st.k = keys.k
left join donor_info di on di.k = keys.k
left join prof      pr on pr.k = keys.k
left join regs      rg on rg.k = keys.k
left join subr      sr on sr.k = keys.k
left join msgs      ms on ms.k = keys.k
left join concerns  cn on cn.k = keys.k
left join stags     tg on tg.k = keys.k
left join snotes    sn on sn.k = keys.k
left join aliases   al on al.k = keys.k
where keys.k is not null;

-- The same rows for a signed-in staff member's own token. Anyone else gets an empty result.
create or replace function staff_people() returns setof people
language sql stable security definer set search_path = public as $$
  select * from people where is_staff()
$$;

-- ---------- merge two people ---------------------------------------------------
-- Makes p_from an alias of p_into. Free tags and the note move to p_into (notes are joined). Gifts, messages and
-- registrations stay where they are and are found through the alias. Returns the surviving email.
-- Server only: api/admin-people.js checks the caller is staff first.
create or replace function merge_people(p_from text, p_into text, p_by uuid default null) returns text
language plpgsql security definer set search_path = public as $$
declare f text := person_key(p_from); t text := person_key(p_into);
begin
  if f is null or t is null then raise exception 'bad_email'; end if;
  if f = t then raise exception 'same_person'; end if;
  update people_merges set into_email = t where into_email = f;      -- addresses already merged into f follow it
  insert into people_merges (from_email, into_email, merged_by) values (f, t, p_by)
    on conflict (from_email) do update set into_email = excluded.into_email, merged_by = excluded.merged_by, merged_at = now();
  insert into people_tags (email, tag, created_by) select t, tag, created_by from people_tags where email = f
    on conflict do nothing;
  delete from people_tags where email = f;
  insert into people_notes (email, note, updated_by) select t, note, updated_by from people_notes where email = f
    on conflict (email) do update
      set note = case when people_notes.note = '' then excluded.note else people_notes.note || E'\n' || excluded.note end,
          updated_at = now();
  delete from people_notes where email = f;
  return t;
end $$;

-- Undo a merge of one address: it becomes its own person again (tags and notes that moved stay on the other one).
create or replace function unmerge_people(p_from text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  delete from people_merges where from_email = lower(btrim(p_from));
  return found;
end $$;

-- ---------- row level security -------------------------------------------------
alter table people_merges enable row level security;
alter table people_tags   enable row level security;
alter table people_notes  enable row level security;

drop policy if exists people_merges_staff on people_merges;
drop policy if exists people_tags_staff   on people_tags;
drop policy if exists people_notes_staff  on people_notes;
create policy people_merges_staff on people_merges for all to authenticated using (is_staff()) with check (is_staff());
create policy people_tags_staff   on people_tags   for all to authenticated using (is_staff()) with check (is_staff());
create policy people_notes_staff  on people_notes  for all to authenticated using (is_staff()) with check (is_staff());

-- ---------- grants (tables are NOT auto-exposed) -------------------------------
grant select, insert, update, delete on people_merges, people_tags, people_notes to service_role;
-- Signed-in users get table access only so the staff policies above can apply. A member sees 0 rows.
grant select, insert, update, delete on people_tags, people_notes, people_merges to authenticated;
revoke all on people_merges, people_tags, people_notes from anon;

-- The view reads gifts and messages: only the server's secret key may select from it.
revoke all on people from public, anon, authenticated;
grant select on people to service_role;

revoke execute on function person_key(text), staff_people(), merge_people(text, text, uuid), unmerge_people(text) from public, anon, authenticated;
grant execute on function person_key(text), staff_people(), merge_people(text, text, uuid), unmerge_people(text) to service_role;
grant execute on function staff_people() to authenticated;   -- returns rows only when is_staff()
