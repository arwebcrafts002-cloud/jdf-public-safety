-- ============================================================================
-- Lane W: the class and event calendar (account.html#classes and admin.html#classes).
-- Apply AFTER db/training.sql and db/grants.sql. Safe to run more than once.
-- No new tables. Three new columns on training_sessions, and new versions of the member read policy and the two
-- member functions that decide what a member can see and book.
--
-- IMPORTANT ORDER: db/training.sql also creates sessions_read_members, register_for_session() and
-- session_availability(). If db/training.sql is ever run again, run THIS file again right after it, or a member
-- could see (and book) a session before its publish time. (Orchestrator: or fold section 3 into db/training.sql.)
--
-- What it adds
--   audience    who the session is for: everyone, women, men, kids, teens, seniors (calendar filter)
--   category    what kind: self-defense, situational-awareness, firearms-safety, martial-arts, community-event, other
--   publish_at  when members can first see it. NULL = as soon as it is saved as 'scheduled'. A future time means
--               "on our schedule, not live yet": staff see it, members do not, until that moment.
--   status      unchanged: draft (staff only), scheduled, cancelled.
--
-- The rule, enforced by row level security (not only by the page):
--   a member sees a session only when it is PUBLISHED:
--     status = 'scheduled' AND (publish_at IS NULL OR publish_at <= now())
--   and can register only for a published session. Staff see every session.
--   The address rule (session_locations) is unchanged.
-- ============================================================================

-- ---------- 1. Columns ---------------------------------------------------------
alter table training_sessions add column if not exists audience   text;
alter table training_sessions add column if not exists category   text;
alter table training_sessions add column if not exists publish_at timestamptz;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'training_sessions_audience_check') then
    alter table training_sessions add constraint training_sessions_audience_check
      check (audience is null or audience in ('everyone', 'women', 'men', 'kids', 'teens', 'seniors'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'training_sessions_category_check') then
    alter table training_sessions add constraint training_sessions_category_check
      check (category is null or category in ('self-defense', 'situational-awareness', 'firearms-safety', 'martial-arts', 'community-event', 'other'));
  end if;
end $$;

-- ---------- 2. Fill existing sessions from their class type (only where empty) ---------
-- Matches the track slugs seeded by db/training.sql. A session staff already labelled is never touched.
update training_sessions s
   set audience = case
         when t.slug like '%kids%'  then 'kids'
         when t.slug like '%women%' then 'women'
         when t.slug like '%teen%'  then 'teens'
         when t.slug like '%senior%' then 'seniors'
         else 'everyone' end
  from training_tracks t
 where t.id = s.track_id and s.audience is null;

update training_sessions s
   set category = case
         when t.slug like 'self-defense%' then 'self-defense'
         when t.slug like '%awareness%'   then 'situational-awareness'
         when t.slug like '%firearm%'     then 'firearms-safety'
         when t.slug like '%martial%'     then 'martial-arts'
         else 'other' end
  from training_tracks t
 where t.id = s.track_id and s.category is null;

-- New rows the staff app saves always carry both; these defaults only cover a row written some other way.
alter table training_sessions alter column audience set default 'everyone';
alter table training_sessions alter column category set default 'other';

-- ---------- 3. What a member may see and book -----------------------------------
-- Replaces the policy of the same name in db/training.sql. Only the publish condition is new.
drop policy if exists sessions_read_members on training_sessions;
create policy sessions_read_members on training_sessions for select to authenticated
  using (is_staff() or (is_approved() and status = 'scheduled'
                        and (publish_at is null or publish_at <= now())
                        and starts_at > now() - interval '1 day'));

-- Seat counts: only for published sessions, so a member's call never reveals that an unpublished one exists.
create or replace function session_availability()
returns table (session_id uuid, taken integer)
language sql stable security definer set search_path = public as $$
  select s.id, count(r.id)::int
  from training_sessions s
  left join registrations r on r.session_id = s.id and r.status = 'confirmed'
  where is_approved() and s.status = 'scheduled' and (s.publish_at is null or s.publish_at <= now())
    and s.starts_at > now() - interval '1 day'
  group by s.id;
$$;

-- Same as db/training.sql (QA L5 limit included), plus: the session must be published.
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
    and (publish_at is null or publish_at <= now())
  for update;
  if not found then raise exception 'session_unavailable'; end if;

  select count(*) into v_taken from registrations where session_id = p_session and status = 'confirmed';
  v_status := case when v_taken < v_cap then 'confirmed' else 'waitlist' end;

  if exists (select 1 from registrations where session_id = p_session and user_id = auth.uid()
                and status = 'cancelled' and signup_count >= 3) then
    raise exception 'too_many_attempts';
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
    where registrations.status in ('cancelled','waitlist')
  returning status into v_status;

  if not found then
    select status into v_status from registrations where session_id = p_session and user_id = auth.uid();
  end if;
  return v_status;
end $$;

-- ---------- 4. Grants (no new tables) ----------------------------------------------
-- CREATE OR REPLACE keeps a function's existing grants; restated here so this file is correct on its own.
revoke execute on function session_availability(), register_for_session(uuid) from public, anon;
grant  execute on function session_availability(), register_for_session(uuid) to authenticated;
grant  execute on function session_availability(), register_for_session(uuid) to service_role;
-- The three new columns are covered by the existing table grants in db/grants.sql:
--   authenticated: SELECT on training_sessions (rows limited by sessions_read_members above); no writes.
--   service_role:  everything (the staff app saves through /api/admin-tools with the server key).
--   anon:          nothing.
