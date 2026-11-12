-- JDF Public Safety: training registration and member accounts.
-- Run after db/schema.sql on a Supabase project that belongs to JDF. Uses Supabase Auth (auth.users) for sign-in.
-- Safe to run more than once: an earlier version of this file is already applied to the JDF project, and
-- re-running this version adds the new columns, functions, triggers and the address-reveal rule.
--
-- How access works
--   * Anyone can read the list of training tracks (what JDF teaches).
--   * Only APPROVED members can read the schedule (dates, times, seats).
--   * A new account starts as 'pending'. Staff approve it. Approval only
--     counts once the member has confirmed their email address.
--   * The venue and address of a session are in a separate table that a
--     member can read ONLY for a scheduled session they hold a confirmed
--     seat in, and only from address_reveal_hours() before the class starts
--     (a staff setting, default 48 hours). Creating an account, or holding a seat days ahead, is not
--     enough to learn where a class meets.
--   * When a confirmed seat is freed (the member cancels, staff remove them,
--     the member is blocked) or staff add seats, the member who has waited
--     longest is promoted from the waitlist automatically.
--   * Blocking a member cancels their seats and removes all access.
--   * Staff (role 'staff' AND status 'approved') can manage everything.
--   * Members cannot change their own status or role: there is no update
--     policy on profiles for them, only the update_my_profile() function.
--
-- Supabase Auth settings this design relies on (set in the dashboard):
--   Confirm email: ON.  Secure email change: ON.  Minimum password length: 10.
--   Custom SMTP (Resend) for auth emails.  CAPTCHA on sign-up recommended.
--   Redirect allow-list: the exact site URLs for /trainings.html and /account.html.

create extension if not exists pgcrypto;

-- ---------- Address reveal window -----------------------------------------
-- A staff setting (Brandon, 12 Nov 2026): the address of a class is visible to a member with a CONFIRMED seat from
-- this many hours before the class starts. Default 48. It lives in the one-row table training_settings, which staff
-- change on the admin screen (Classes tab). address_reveal_hours() reads it, and is still the ONE place every
-- consumer takes the number from: the location policy below, the reveal_at column the member page reads, and every
-- training email the server sends. Change the row, and nothing else needs to be touched or re-deployed.
create table if not exists training_settings (
  id                   boolean primary key default true check (id),
  address_reveal_hours integer not null default 48 check (address_reveal_hours between 1 and 336),
  updated_at           timestamptz not null default now(),
  updated_by           uuid
);
insert into training_settings (id) values (true) on conflict (id) do nothing;

-- Was IMMUTABLE with a constant 24. Now STABLE and definer-rights, so a member's policy check can read the setting
-- without any access to the table itself. Falls back to 48 if the row is ever missing.
create or replace function address_reveal_hours() returns integer
language sql stable security definer set search_path = public as $$
  select coalesce((select t.address_reveal_hours from training_settings t limit 1), 48)
$$;

-- ---------- Profiles ------------------------------------------------------
create table if not exists profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  email       text,
  full_name   text,
  phone       text,
  status      text not null default 'pending' check (status in ('pending','approved','blocked')),
  role        text not null default 'member'  check (role in ('member','staff')),
  created_at  timestamptz not null default now(),
  approved_at timestamptz
);

-- Staff-only notes about a member (who vouched, concerns). Members can never read these.
create table if not exists profile_notes (
  profile_id uuid primary key references profiles(id) on delete cascade,
  note       text,
  updated_at timestamptz not null default now(),
  updated_by uuid                               -- the staff member who last saved the note
);
alter table profile_notes add column if not exists updated_by uuid;

create or replace function handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email, full_name, phone)
  values (new.id, new.email,
          left(nullif(trim(new.raw_user_meta_data->>'full_name'), ''), 120),
          left(nullif(trim(new.raw_user_meta_data->>'phone'), ''), 40))
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function handle_new_user();

-- Keep the email staff see in step with the address the member actually uses.
create or replace function handle_user_email_change() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update public.profiles set email = new.email where id = new.id;
  return new;
end $$;

drop trigger if exists on_auth_user_email_changed on auth.users;
create trigger on_auth_user_email_changed after update of email on auth.users
  for each row when (old.email is distinct from new.email) execute function handle_user_email_change();

create or replace function is_staff() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = auth.uid() and role = 'staff' and status = 'approved');
$$;

create or replace function is_approved() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from profiles p join auth.users u on u.id = p.id
    where p.id = auth.uid() and p.status = 'approved' and u.email_confirmed_at is not null);
$$;

create or replace function update_my_profile(p_full_name text, p_phone text) returns void
language sql security definer set search_path = public as $$
  update profiles
  set full_name = left(nullif(trim(p_full_name), ''), 120), phone = left(nullif(trim(p_phone), ''), 40)
  where id = auth.uid();
$$;

-- Staff view of members, including whether the email address is confirmed.
create or replace function staff_members()
returns table (id uuid, email text, full_name text, phone text, status text, role text, created_at timestamptz, email_confirmed boolean)
language sql stable security definer set search_path = public as $$
  select p.id, p.email, p.full_name, p.phone, p.status, p.role, p.created_at, u.email_confirmed_at is not null
  from profiles p join auth.users u on u.id = p.id
  where is_staff()
  order by p.created_at desc;
$$;

-- ---------- Tracks, sessions, locations -----------------------------------
create table if not exists training_tracks (
  id          uuid primary key default gen_random_uuid(),
  slug        text not null unique,
  name        text not null,
  audience    text,
  description text,
  sort        integer not null default 0
);

create table if not exists training_sessions (
  id           uuid primary key default gen_random_uuid(),
  track_id     uuid not null references training_tracks(id),
  title        text,
  starts_at    timestamptz not null,
  ends_at      timestamptz,
  capacity     integer not null default 12 check (capacity > 0),
  price_cents  integer not null default 0 check (price_cents >= 0),
  status       text not null default 'scheduled' check (status in ('draft','scheduled','cancelled')),
  area         text,                        -- coarse only, e.g. 'Pico-Robertson'. Never an address.
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),   -- bumped on every edit; versions the change emails
  cancelled_at timestamptz
);
alter table training_sessions add column if not exists updated_at   timestamptz not null default now();
alter table training_sessions add column if not exists cancelled_at timestamptz;
create index if not exists training_sessions_starts_idx on training_sessions (starts_at);

create table if not exists session_locations (
  session_id    uuid primary key references training_sessions(id) on delete cascade,
  venue         text,
  address       text,
  arrival_notes text
);

create table if not exists registrations (
  id               uuid primary key default gen_random_uuid(),
  session_id       uuid not null references training_sessions(id) on delete cascade,
  user_id          uuid not null references profiles(id) on delete cascade,
  status           text not null default 'confirmed' check (status in ('confirmed','waitlist','cancelled')),
  payment_status   text not null default 'not_required' check (payment_status in ('not_required','unpaid','paid','refunded')),
  square_payment_id text,
  notified_at      timestamptz,            -- set when the confirmation (or promotion) email is claimed, so it sends once
  promoted_at      timestamptz,            -- set when the seat came from the waitlist
  reminder_sent_at timestamptz,            -- set when the reminder (the email that carries the address) is claimed
  created_at       timestamptz not null default now(),
  unique (session_id, user_id)
);
alter table registrations add column if not exists promoted_at      timestamptz;
alter table registrations add column if not exists reminder_sent_at timestamptz;
-- QA L5: how many times this member has registered for this session after cancelling. Capped in register_for_session().
alter table registrations add column if not exists signup_count integer not null default 1;
create index if not exists registrations_session_status_idx on registrations (session_id, status);

-- When the address of a session becomes visible to its confirmed members. PostgREST exposes this as a
-- read-only column: select=id,starts_at,reveal_at
create or replace function reveal_at(training_sessions) returns timestamptz
language sql stable as $$ select $1.starts_at - make_interval(hours => address_reveal_hours()) $$;

-- Every edit bumps updated_at; cancelling stamps cancelled_at.
create or replace function touch_training_session() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  if new.status = 'cancelled' and old.status is distinct from 'cancelled' then new.cancelled_at := now(); end if;
  return new;
end $$;

drop trigger if exists training_sessions_touch on training_sessions;
create trigger training_sessions_touch before update on training_sessions
  for each row execute function touch_training_session();

-- ---------- Waitlist promotion --------------------------------------------
-- Fills every open seat in a scheduled, future session from the waitlist, longest wait first, approved
-- members only. Marks each promoted seat (promoted_at) and clears notified_at so the server sends that
-- member exactly one "you have a seat" email. Returns how many were promoted. Server and triggers only.
create or replace function promote_waitlist(p_session uuid) returns integer
language plpgsql security definer set search_path = public as $$
declare v_cap integer; v_taken integer; v_n integer := 0;
begin
  select capacity into v_cap from training_sessions
   where id = p_session and status = 'scheduled' and starts_at > now()
   for update;
  if not found then return 0; end if;

  select count(*) into v_taken from registrations where session_id = p_session and status = 'confirmed';
  if v_taken >= v_cap then return 0; end if;

  update registrations
     set status = 'confirmed', promoted_at = now(), notified_at = null, reminder_sent_at = null
   where id in (
     select r.id from registrations r join profiles p on p.id = r.user_id
      where r.session_id = p_session and r.status = 'waitlist' and p.status = 'approved'
      order by r.created_at, r.id
      limit (v_cap - v_taken));
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- A confirmed seat stopped being confirmed (member cancelled, staff removed it, member blocked, row deleted).
create or replace function on_registration_seat_freed() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform promote_waitlist(old.session_id);
  return null;
end $$;

drop trigger if exists registrations_seat_freed on registrations;
create trigger registrations_seat_freed after update of status on registrations
  for each row when (old.status = 'confirmed' and new.status <> 'confirmed')
  execute function on_registration_seat_freed();

drop trigger if exists registrations_seat_deleted on registrations;
create trigger registrations_seat_deleted after delete on registrations
  for each row when (old.status = 'confirmed')
  execute function on_registration_seat_freed();

-- Staff added seats.
create or replace function on_session_capacity_raised() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform promote_waitlist(new.id);
  return null;
end $$;

drop trigger if exists training_sessions_capacity on training_sessions;
create trigger training_sessions_capacity after update of capacity on training_sessions
  for each row when (new.capacity > old.capacity)
  execute function on_session_capacity_raised();

-- Blocking a member cancels every seat they hold. Each freed confirmed seat is offered to the waitlist
-- by registrations_seat_freed.
create or replace function on_profile_blocked() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'blocked' and old.status <> 'blocked' then
    update registrations set status = 'cancelled' where user_id = new.id and status <> 'cancelled';
  end if;
  return new;
end $$;

drop trigger if exists profiles_blocked on profiles;
create trigger profiles_blocked after update of status on profiles
  for each row execute function on_profile_blocked();

-- ---------- Seat counts and registration (run with definer rights) --------
create or replace function session_availability()
returns table (session_id uuid, taken integer)
language sql stable security definer set search_path = public as $$
  select s.id, count(r.id)::int
  from training_sessions s
  left join registrations r on r.session_id = s.id and r.status = 'confirmed'
  where is_approved() and s.status = 'scheduled' and s.starts_at > now() - interval '1 day'
  group by s.id;
$$;

create or replace function register_for_session(p_session uuid) returns text
language plpgsql security definer set search_path = public as $$
declare
  v_cap integer; v_price integer; v_taken integer; v_status text;
begin
  if auth.uid() is null then raise exception 'not_signed_in'; end if;
  if not is_approved() then raise exception 'not_approved'; end if;

  select capacity, price_cents into v_cap, v_price
  from training_sessions
  where id = p_session and status = 'scheduled' and starts_at > now()
  for update;
  if not found then raise exception 'session_unavailable'; end if;

  select count(*) into v_taken from registrations where session_id = p_session and status = 'confirmed';
  v_status := case when v_taken < v_cap then 'confirmed' else 'waitlist' end;

  -- QA L5: a member who keeps cancelling and re-registering would trigger a confirmation email to themselves and
  -- staff every cycle. At most 3 sign-ups per member per session; after that they ask staff.
  if exists (select 1 from registrations where session_id = p_session and user_id = auth.uid()
                and status = 'cancelled' and signup_count >= 3) then
    raise exception 'too_many_attempts';
  end if;

  insert into registrations (session_id, user_id, status, payment_status)
  values (p_session, auth.uid(), v_status, case when v_price > 0 then 'unpaid' else 'not_required' end)
  on conflict (session_id, user_id) do update
    set status = excluded.status,
        payment_status = case when registrations.payment_status = 'paid' then 'paid' else excluded.payment_status end,
        -- QA L5: coming back from a cancel does not re-arm the confirmation email; it was already sent once.
        -- A waitlist row that has not been told anything yet (notified_at null) still gets its first email.
        notified_at = case when registrations.status = 'cancelled' then registrations.notified_at else null end,
        signup_count = registrations.signup_count + case when registrations.status = 'cancelled' then 1 else 0 end,
        promoted_at = null,
        reminder_sent_at = null,
        created_at = case when registrations.status = 'cancelled' then now() else registrations.created_at end
    where registrations.status in ('cancelled','waitlist')
  returning status into v_status;

  if not found then   -- already confirmed: report the truth, change nothing
    select status into v_status from registrations where session_id = p_session and user_id = auth.uid();
  end if;
  return v_status;
end $$;

-- Cancelling frees a seat. The registrations_seat_freed trigger promotes the member who has waited longest.
create or replace function cancel_registration(p_session uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'not_signed_in'; end if;
  perform 1 from training_sessions where id = p_session for update;   -- same lock order as register_for_session
  if not found then return; end if;
  update registrations set status = 'cancelled'
   where session_id = p_session and user_id = auth.uid() and status <> 'cancelled';
end $$;

-- ---------- Row level security --------------------------------------------
alter table profiles          enable row level security;
alter table profile_notes     enable row level security;
alter table training_tracks   enable row level security;
alter table training_sessions enable row level security;
alter table session_locations enable row level security;
alter table registrations     enable row level security;

drop policy if exists profiles_read_own   on profiles;
drop policy if exists profiles_staff_edit on profiles;
create policy profiles_read_own   on profiles for select to authenticated using (id = auth.uid() or is_staff());
create policy profiles_staff_edit on profiles for update to authenticated using (is_staff()) with check (is_staff());

drop policy if exists notes_staff on profile_notes;
create policy notes_staff on profile_notes for all to authenticated using (is_staff()) with check (is_staff());

drop policy if exists tracks_read_all    on training_tracks;
drop policy if exists tracks_staff_write on training_tracks;
create policy tracks_read_all    on training_tracks for select to anon, authenticated using (true);
create policy tracks_staff_write on training_tracks for all to authenticated using (is_staff()) with check (is_staff());

drop policy if exists sessions_read_members on training_sessions;
drop policy if exists sessions_staff_write  on training_sessions;
create policy sessions_read_members on training_sessions for select to authenticated
  using (is_staff() or (is_approved() and status = 'scheduled' and starts_at > now() - interval '1 day'));
create policy sessions_staff_write  on training_sessions for all to authenticated using (is_staff()) with check (is_staff());

-- The address rule. A member sees a location only when ALL of these hold: approved with a confirmed email,
-- a CONFIRMED seat (not waitlist, not cancelled) in a SCHEDULED session, and the class starts within
-- address_reveal_hours() (and began less than a day ago). Staff see every location.
drop policy if exists locations_read_registered on session_locations;
drop policy if exists locations_staff_write     on session_locations;
create policy locations_read_registered on session_locations for select to authenticated
  using (is_staff() or (is_approved() and exists (
    select 1 from registrations r join training_sessions s on s.id = r.session_id
    where r.session_id = session_locations.session_id and r.user_id = auth.uid()
      and r.status = 'confirmed' and s.status = 'scheduled'
      and now() >= s.starts_at - make_interval(hours => address_reveal_hours())
      and s.starts_at > now() - interval '1 day')));
create policy locations_staff_write on session_locations for all to authenticated using (is_staff()) with check (is_staff());

drop policy if exists registrations_read_own    on registrations;
drop policy if exists registrations_staff_write on registrations;
create policy registrations_read_own    on registrations for select to authenticated using (user_id = auth.uid() or is_staff());
create policy registrations_staff_write on registrations for all to authenticated using (is_staff()) with check (is_staff());
-- Members insert and cancel only through register_for_session() and cancel_registration().

-- ---------- Starting data: the tracks from the training page --------------
insert into training_tracks (slug, name, audience, description, sort) values
  ('self-defense',       'Self-defense',           'Adults',            'Practical skills to protect yourself and your family.', 1),
  ('martial-arts',       'Martial arts',           'Kids and women',    'Dedicated sessions built around each group.',           2),
  ('awareness',          'Awareness',              'Everyone',          'Spotting surveillance and threats early.',               3),
  ('firearms',           'Firearms safety',        'Adults',            'Responsible handling and safety training.',              4),
  ('ongoing',            'Ongoing training',       'Members and JDF personnel', 'Regular sessions led by current and former special forces operators.', 5),
  ('self-defense-kids',  'Self-defense for kids',  'Kids',              'Self-defense sessions built for kids.',                  6),
  ('self-defense-women', 'Self-defense for women', 'Women',             'Self-defense sessions built for women.',                 7)
on conflict (slug) do nothing;

-- To make the first staff account, sign up on the site, confirm the email, then run once:
--   update profiles set role = 'staff', status = 'approved', approved_at = now() where email = 'you@example.org';

-- ---------- Grants: nothing is callable or readable by default -------------
-- Revokes name this file's own functions only, so re-running it never strips a grant another file made.
revoke execute on function
  address_reveal_hours(), reveal_at(training_sessions), handle_new_user(), handle_user_email_change(),
  is_staff(), is_approved(), update_my_profile(text, text), staff_members(), touch_training_session(),
  promote_waitlist(uuid), on_registration_seat_freed(), on_session_capacity_raised(), on_profile_blocked(),
  session_availability(), register_for_session(uuid), cancel_registration(uuid)
  from public, anon;
alter default privileges in schema public revoke execute on functions from public, anon;

grant execute on function is_staff(), is_approved(), session_availability(), staff_members(),
  register_for_session(uuid), cancel_registration(uuid), update_my_profile(text, text),
  address_reveal_hours(), reveal_at(training_sessions) to authenticated;
revoke execute on function handle_new_user(), handle_user_email_change(), on_profile_blocked(),
  touch_training_session(), promote_waitlist(uuid), on_registration_seat_freed(), on_session_capacity_raised()
  from authenticated;
grant execute on function address_reveal_hours(), reveal_at(training_sessions), promote_waitlist(uuid) to service_role;

revoke all on profiles, profile_notes, training_sessions, session_locations, registrations from anon;
grant select on training_tracks to anon;
-- Table grants for signed-in members and the server are in db/grants.sql (unchanged by this version).

-- ---------- training_settings: staff only ----------------------------------
-- Members never read this table; they get the number through address_reveal_hours() (definer rights).
alter table training_settings enable row level security;
drop policy if exists training_settings_staff on training_settings;
create policy training_settings_staff on training_settings for all to authenticated using (is_staff()) with check (is_staff());
grant all on training_settings to service_role;
grant select, update on training_settings to authenticated;     -- the staff policy above limits the rows
revoke all on training_settings from anon;
