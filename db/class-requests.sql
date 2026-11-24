-- Class requests before approval, and the interest list (Brandon, 24 Nov 2026).
-- Run after training.sql, grants.sql AND calendar.sql (this file replaces calendar.sql's versions of the
-- member policy, session_availability and register_for_session; it keeps the publish_at rule). Safe to run twice.
--
-- The rule it implements: anyone with an account (pending or approved, never blocked) can see the class
-- schedule and ask for a seat. A pending member's ask is stored as status 'requested' and holds NO seat.
-- When staff approve the member, every 'requested' row turns into 'confirmed' (seat free) or 'waitlist',
-- oldest request first, and the normal confirmation email goes out. The location rule is unchanged:
-- approved + confirmed seat + inside the reveal window. A 'requested' row never sees an address.
--
-- The interest list: before dates exist, a member says which programs and level they want. No obligation.
-- Staff read it, and the "new dates" email goes to everyone on it.

-- ---------- Who counts as "can browse and ask" ----------------------------
create or replace function is_member_not_blocked() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = auth.uid() and status in ('pending','approved'));
$$;

-- ---------- registrations: new status 'requested' -------------------------
alter table registrations drop constraint if exists registrations_status_check;
alter table registrations add constraint registrations_status_check
  check (status in ('requested','confirmed','waitlist','cancelled'));

-- Pending members see the schedule too (no addresses: those stay in session_locations under their own policy).
drop policy if exists sessions_read_members on training_sessions;
create policy sessions_read_members on training_sessions for select to authenticated
  using (is_staff() or (is_member_not_blocked() and status = 'scheduled'
                        and (publish_at is null or publish_at <= now())
                        and starts_at > now() - interval '1 day'));

create or replace function session_availability()
returns table (session_id uuid, taken integer)
language sql stable security definer set search_path = public as $$
  select s.id, count(r.id)::int
  from training_sessions s
  left join registrations r on r.session_id = s.id and r.status = 'confirmed'
  where is_member_not_blocked() and s.status = 'scheduled' and (s.publish_at is null or s.publish_at <= now())
    and s.starts_at > now() - interval '1 day'
  group by s.id;
$$;

-- Returns 'confirmed', 'waitlist' or 'requested'.
create or replace function register_for_session(p_session uuid) returns text
language plpgsql security definer set search_path = public as $$
declare
  v_cap integer; v_price integer; v_taken integer; v_status text;
begin
  if auth.uid() is null then raise exception 'not_signed_in'; end if;
  if not is_member_not_blocked() then raise exception 'not_approved'; end if;

  select capacity, price_cents into v_cap, v_price
  from training_sessions
  where id = p_session and status = 'scheduled' and starts_at > now()
    and (publish_at is null or publish_at <= now())
  for update;
  if not found then raise exception 'session_unavailable'; end if;

  if exists (select 1 from registrations where session_id = p_session and user_id = auth.uid()
                and status = 'cancelled' and signup_count >= 3) then
    raise exception 'too_many_attempts';
  end if;

  if is_approved() then
    select count(*) into v_taken from registrations where session_id = p_session and status = 'confirmed';
    v_status := case when v_taken < v_cap then 'confirmed' else 'waitlist' end;
  else
    v_status := 'requested';   -- no seat until staff approve the account
  end if;

  insert into registrations (session_id, user_id, status, payment_status)
  values (p_session, auth.uid(), v_status, case when v_price > 0 then 'unpaid' else 'not_required' end)
  on conflict (session_id, user_id) do update
    set status = excluded.status,
        payment_status = case when registrations.payment_status = 'paid' then 'paid' else excluded.payment_status end,
        notified_at = case when registrations.status = 'cancelled' then registrations.notified_at else null end,
        signup_count = registrations.signup_count + case when registrations.status = 'cancelled' then 1 else 0 end,
        promoted_at = null,
        reminder_sent_at = null,
        created_at = case when registrations.status = 'cancelled' then now() else registrations.created_at end
    where registrations.status in ('cancelled','waitlist','requested')
      and excluded.status <> registrations.status
  returning status into v_status;

  if not found then
    select status into v_status from registrations where session_id = p_session and user_id = auth.uid();
  end if;
  return v_status;
end $$;

-- Approval turns requests into seats, oldest first. Blocking cancels them (on_profile_blocked already
-- cancels non-cancelled rows; requested rows are included by that function's status <> 'cancelled' test).
create or replace function on_profile_approved() returns trigger
language plpgsql security definer set search_path = public as $$
declare r record; v_cap integer; v_taken integer;
begin
  if new.status = 'approved' and old.status is distinct from 'approved' then
    for r in
      select reg.id, reg.session_id from registrations reg join training_sessions s on s.id = reg.session_id
      where reg.user_id = new.id and reg.status = 'requested' and s.status = 'scheduled' and s.starts_at > now()
      order by reg.created_at
    loop
      select capacity into v_cap from training_sessions where id = r.session_id for update;
      select count(*) into v_taken from registrations where session_id = r.session_id and status = 'confirmed';
      update registrations
         set status = case when v_taken < v_cap then 'confirmed' else 'waitlist' end,
             notified_at = null, created_at = now()
       where id = r.id;
    end loop;
  end if;
  return new;
end $$;

drop trigger if exists profiles_approved_requests on profiles;
create trigger profiles_approved_requests after update of status on profiles
  for each row execute function on_profile_approved();

-- ---------- Interest list -------------------------------------------------
create table if not exists class_interest (
  user_id    uuid primary key references profiles(id) on delete cascade,
  programs   text[] not null default '{}',   -- e.g. {'civilian','women','firearms'}
  level      text check (level in ('new','some','experienced','not_sure')),
  note       text check (char_length(note) <= 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table class_interest enable row level security;

drop policy if exists class_interest_own on class_interest;
create policy class_interest_own on class_interest for select to authenticated
  using (user_id = auth.uid() or is_staff());
drop policy if exists class_interest_staff on class_interest;
create policy class_interest_staff on class_interest for all to authenticated using (is_staff()) with check (is_staff());

grant select on class_interest to authenticated;
grant insert, update, delete on class_interest to authenticated;   -- the staff policy limits writes to staff

-- Members write their own row only through this function (pending members allowed).
create or replace function set_class_interest(p_programs text[], p_level text, p_note text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'not_signed_in'; end if;
  if not is_member_not_blocked() then raise exception 'not_allowed'; end if;
  insert into class_interest (user_id, programs, level, note)
  values (auth.uid(),
          coalesce((select array_agg(distinct x) from unnest(p_programs) x
                     where x in ('civilian','women','firearms','kids','not_sure')), '{}'),
          nullif(p_level, ''), left(nullif(trim(p_note), ''), 1000))
  on conflict (user_id) do update
    set programs = excluded.programs, level = excluded.level, note = excluded.note, updated_at = now();
end $$;

revoke all on function set_class_interest(text[], text, text) from public, anon;
grant execute on function set_class_interest(text[], text, text) to authenticated;
revoke all on function is_member_not_blocked() from public, anon;
grant execute on function is_member_not_blocked() to authenticated;

revoke execute on function session_availability(), register_for_session(uuid) from public, anon;
grant  execute on function session_availability(), register_for_session(uuid) to authenticated, service_role;
