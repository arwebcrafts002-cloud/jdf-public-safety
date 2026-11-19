-- JDF Public Safety: duplicate donors, detection support and merge. Lane dedupe.
-- NOT APPLIED ANYWHERE. Written only; the orchestrator applies it.
-- Run after db/schema.sql, db/square.sql and db/crm.sql (uses merge_people, people_merges). Safe to re-run.
--
-- The idea
--   A donor row is found for a new gift by email first (donors.email OR any address in donors.alternate_emails),
--   then by Square customer id, then by phone plus name. merge_donors(keep, drop) folds a second donor row into the
--   first in ONE transaction:
--     * every row that points at the dropped donor (donations, subscriptions, and any other table with a donor_id
--       column, such as an ambassador link) is repointed to the kept donor, so gifts, monthly gifts and the
--       Founders seat (which lives on the gift) move with it;
--     * the dropped email (and its own alternates) becomes an alternate on the kept donor, and an alias in
--       people_merges, so the CRM shows ONE person: emails, messages, newsletter, notes, tags and the member
--       account found by that address all join the kept person (same mechanism as merge_people);
--     * phones: the dropped phone is kept in alternate_phones when it differs;
--     * blanks on the kept donor are filled from the dropped one, never overwritten;
--     * the dropped donor row is deleted.
--   Member accounts are matched by email, not by a column, so nothing in auth.users or profiles is touched. If both
--   addresses have an account, both stay signed-in-able; the kept donor's address is the person's main address and the
--   other is listed as an alternate.

create extension if not exists pgcrypto;

alter table donors add column if not exists alternate_emails text[] not null default '{}';
alter table donors add column if not exists alternate_phones text[] not null default '{}';
alter table donors add column if not exists square_customer_id text;
create index if not exists donors_alt_emails_idx on donors using gin (alternate_emails);
create index if not exists donors_square_customer_idx on donors (square_customer_id) where square_customer_id is not null;
create index if not exists donors_lower_email_idx on donors (lower(email));

-- Digits only, a leading US 1 dropped. Null when there are not 10 digits.
create or replace function donor_phone_key(p text) returns text
language sql immutable as $$
  select case when length(d) = 11 and left(d, 1) = '1' then substr(d, 2)
              when length(d) = 10 then d else null end
  from (select regexp_replace(coalesce(split_part(lower(p), 'x', 1), ''), '\D', '', 'g') as d) s
$$;

create or replace function merge_donors(p_keep uuid, p_drop uuid, p_by uuid default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  k donors%rowtype;
  d donors%rowtype;
  v_moved jsonb := '{}'::jsonb;
  v_n integer;
  v_alt_emails text[];
  v_alt_phones text[];
  r record;
  e text;
  v_key_keep text;
  v_key_drop text;
begin
  if p_keep is null or p_drop is null then raise exception 'bad_id'; end if;
  if p_keep = p_drop then raise exception 'same_donor'; end if;

  -- lock both rows in a fixed order so two merges at once cannot deadlock
  perform 1 from donors where id in (p_keep, p_drop) order by id for update;
  select * into k from donors where id = p_keep;
  select * into d from donors where id = p_drop;
  if k.id is null or d.id is null then raise exception 'not_found'; end if;

  -- repoint every table that has a donor_id column (donations, subscriptions, anything added later)
  for r in
    select c.table_name from information_schema.columns c
    join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name and t.table_type = 'BASE TABLE'
    where c.table_schema = 'public' and c.column_name = 'donor_id' and c.table_name <> 'donors'
  loop
    execute format('update public.%I set donor_id = $1 where donor_id = $2', r.table_name) using p_keep, p_drop;
    get diagnostics v_n = row_count;
    if v_n > 0 then v_moved := v_moved || jsonb_build_object(r.table_name, v_n); end if;
  end loop;

  -- alternates: the dropped address and phone, plus whatever the dropped donor already carried
  v_alt_emails := array(
    select distinct x from unnest(coalesce(k.alternate_emails, '{}') || coalesce(d.alternate_emails, '{}') || array[lower(btrim(d.email))]) x
    where x is not null and x <> '' and x <> lower(btrim(k.email)) order by x);
  v_alt_phones := array(
    select distinct x from unnest(coalesce(k.alternate_phones, '{}') || coalesce(d.alternate_phones, '{}')
                                  || array[donor_phone_key(d.phone), donor_phone_key(k.phone)]) x
    where x is not null and x <> coalesce(donor_phone_key(k.phone), '') order by x);

  update donors set
    first_name         = coalesce(nullif(btrim(first_name), ''), d.first_name),
    last_name          = coalesce(nullif(btrim(last_name), ''), d.last_name),
    phone              = coalesce(nullif(btrim(phone), ''), d.phone),
    sms_consent        = sms_consent or d.sms_consent,
    square_customer_id = coalesce(square_customer_id, d.square_customer_id),
    created_at         = least(created_at, d.created_at),
    alternate_emails   = v_alt_emails,
    alternate_phones   = v_alt_phones
  where id = p_keep;

  delete from donors where id = p_drop;

  -- the CRM person: the dropped address (and each alternate) becomes an alias of the kept address
  v_key_keep := person_key(k.email);
  foreach e in array v_alt_emails loop
    v_key_drop := person_key(e);
    if v_key_drop is not null and v_key_keep is not null and v_key_drop <> v_key_keep then
      perform merge_people(e, k.email, p_by);
    end if;
  end loop;

  return jsonb_build_object('keep', p_keep, 'drop', p_drop, 'keep_email', k.email, 'drop_email', d.email,
                            'moved', v_moved, 'alternate_emails', to_jsonb(v_alt_emails), 'alternate_phones', to_jsonb(v_alt_phones));
end $$;

revoke execute on function merge_donors(uuid, uuid, uuid), donor_phone_key(text) from public, anon, authenticated;
grant execute on function merge_donors(uuid, uuid, uuid), donor_phone_key(text) to service_role;
