-- JDF Public Safety: giving levels, thank-you items and the Founders Club.
-- NOT APPLIED ANYWHERE YET. Run after db/schema.sql. Safe to re-run. assign_founder_number() reads columns that
-- db/square.sql adds to donations (source, subscription_id, donor_email), so apply db/square.sql before the first gift.
--
-- What this adds
--   * On donation_intents (what the donor typed before paying) and on
--     donations (what Square confirms was paid): the giving level, whether the
--     donor declined items, shirt size, shipping address, Founders Wall name.
--   * On donations only: founder_number (1 to 20, each used once),
--     fulfilment_status and shipped_at.
--   * assign_founder_number(): gives a completed founder-level gift the next
--     free seat. A seat exists only after payment. Nothing here, and nothing
--     on the site, holds a seat for a pledge. A monthly donor takes a seat when their
--     completed monthly gifts on one subscription reach the founder minimum.
--
-- Levels are placeholders pending approval: friend $180, supporter $360,
-- guardian $618, shield $1,800, founder $3,600 and up (first 20 only).
-- Until this file is run, api/intake.js stores gifts without these columns.

alter table donation_intents
  add column if not exists tier              text check (tier in ('friend','supporter','guardian','shield','founder')),
  add column if not exists merch_opt_out     boolean not null default true,
  add column if not exists shirt_size        text check (shirt_size in ('XS','S','M','L','XL','2XL','3XL')),
  add column if not exists ship_name         text,
  add column if not exists ship_address1     text,
  add column if not exists ship_address2     text,
  add column if not exists ship_city         text,
  add column if not exists ship_state        text check (ship_state ~ '^[A-Z]{2}$'),
  add column if not exists ship_postal       text,
  add column if not exists wall_display_name text;

alter table donations
  add column if not exists tier              text check (tier in ('friend','supporter','guardian','shield','founder')),
  add column if not exists merch_opt_out     boolean not null default true,
  add column if not exists shirt_size        text check (shirt_size in ('XS','S','M','L','XL','2XL','3XL')),
  add column if not exists ship_name         text,
  add column if not exists ship_address1     text,
  add column if not exists ship_address2     text,
  add column if not exists ship_city         text,
  add column if not exists ship_state        text check (ship_state ~ '^[A-Z]{2}$'),
  add column if not exists ship_postal       text,
  add column if not exists wall_display_name text,
  add column if not exists founder_number    integer check (founder_number between 1 and 20),
  add column if not exists fulfilment_status text not null default 'none'
                                             check (fulfilment_status in ('none','pending','ordered','shipped','delivered')),
  add column if not exists shipped_at        timestamptz;

-- Each seat number can be used once. Rows without a number are not affected.
create unique index if not exists donations_founder_number_key
  on donations (founder_number) where founder_number is not null;

-- Give a paid gift the next free seat. THE FUNCTION DECIDES; the webhook calls it for every completed payment.
--
-- Rules (Brandon, 12 Nov 2026)
--   * One-time gift: a completed gift of at least the founder minimum takes a seat (unchanged).
--   * Monthly gift: a donor takes a seat on the payment at which their completed monthly gifts ON ONE SUBSCRIPTION
--     add up to at least the founder minimum (default $3,600). Each payment before that gets nothing. One seat per
--     subscription, and never a second seat for a person who already holds one.
--   * Gifts brought in from Square's history (donations.source = 'square-import') never trigger or count toward a
--     seat on their own. A seat for past giving needs a staff confirmation: staff run the history import with
--     the confirm option, which calls this function with p_include_imported = true, oldest gift first.
--   * Returns the seat number, the existing number if the gift already has one, or null when the gift does not
--     qualify or all seats are taken. The seat count and minimum come from donation_settings (db/funds.sql) when
--     that table exists; otherwise 20 seats at $3,600. "Paid" means donations.status = 'completed', which only the
--     Square webhook (or the confirmed import) sets.
--   * The advisory lock makes two gifts completing at the same moment take turns, so they cannot be handed the
--     same number; the unique index is the backstop.
--
-- The old one-argument version is dropped first: keeping both would make a call with only the gift ambiguous.
drop function if exists assign_founder_number(uuid);
create or replace function assign_founder_number(p_donation uuid, p_include_imported boolean default false) returns integer
language plpgsql security definer set search_path = public as $$
declare
  d          donations%rowtype;
  v_next     integer;
  v_total    integer := 20;
  v_min      integer := 360000;
  v_sum      bigint;
  v_email    text;
begin
  perform pg_advisory_xact_lock(hashtext('jdf_founder_number'));

  if to_regclass('public.donation_settings') is not null then
    execute 'select founders_total, founder_min_cents from donation_settings limit 1' into v_total, v_min;
    v_total := coalesce(v_total, 20);
    v_min := coalesce(v_min, 360000);
  end if;

  select * into d from donations where id = p_donation and status = 'completed' for update;
  if not found then return null; end if;                       -- not paid
  if d.founder_number is not null then return d.founder_number; end if;
  if d.source = 'square-import' and not p_include_imported then return null; end if;

  if d.frequency = 'once' then
    if d.amount_cents < v_min then return null; end if;
  elsif d.frequency = 'monthly' and d.subscription_id is not null then
    -- one seat per subscription
    if exists (select 1 from donations x where x.subscription_id = d.subscription_id and x.founder_number is not null) then return null; end if;
    -- completed monthly gifts on this subscription, this one included
    select coalesce(sum(x.amount_cents), 0) into v_sum
      from donations x
     where x.subscription_id = d.subscription_id and x.status = 'completed' and x.frequency = 'monthly'
       and (p_include_imported or x.source is distinct from 'square-import');
    if v_sum < v_min then return null; end if;
    -- one seat per person
    v_email := lower(btrim(coalesce(d.donor_email, (select dn.email from donors dn where dn.id = d.donor_id), '')));
    if v_email <> '' and exists (
         select 1 from donations x left join donors dn on dn.id = x.donor_id
          where x.founder_number is not null and lower(btrim(coalesce(x.donor_email, dn.email, ''))) = v_email) then
      return null;
    end if;
  else
    return null;                                                -- monthly without a subscription, or an unknown kind
  end if;

  select n into v_next
  from generate_series(1, least(v_total, 20)) as n   -- the founder_number column allows 1 to 20
  where not exists (select 1 from donations x where x.founder_number = n)
  order by n
  limit 1;

  if v_next is null then return null; end if;     -- all seats are taken

  update donations
     set founder_number = v_next,
         tier = 'founder',
         fulfilment_status = case when merch_opt_out then 'none' else 'pending' end
   where id = p_donation;

  return v_next;
end $$;

-- Only the server (service role) may assign seats.
revoke all on function assign_founder_number(uuid, boolean) from public;
revoke all on function assign_founder_number(uuid, boolean) from anon, authenticated;
grant execute on function assign_founder_number(uuid, boolean) to service_role;

-- Seats filled so far. This is the number the site's counter should show in
-- place of FOUNDERS_TAKEN in js/founders.js once the database is live.
create or replace function founders_taken() returns integer
language sql stable security definer set search_path = public as $$
  select count(*)::int from donations where founder_number is not null;
$$;
