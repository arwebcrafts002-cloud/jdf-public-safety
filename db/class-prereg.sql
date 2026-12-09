-- 9 Dec 2026 (Brandon): every new account is pre-registered for classes automatically.
-- Most people create an account only for the self-defense classes, and nobody was finishing the
-- separate interest-list step (0 rows on 9 Dec). Dates are not announced yet; when they are,
-- staff use "Email the interest list" and everyone here hears first. Members can still edit
-- their choices (set_class_interest) or ask to be removed.
create or replace function class_prereg_on_profile() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(new.role, 'member') <> 'staff' then
    insert into class_interest (user_id, programs, level, note)
    values (new.id, '{not_sure}', null, null)
    on conflict (user_id) do nothing;
  end if;
  return new;
end $$;
revoke all on function class_prereg_on_profile() from public, anon, authenticated;

drop trigger if exists class_prereg_on_profile on profiles;
create trigger class_prereg_on_profile after insert on profiles
  for each row execute function class_prereg_on_profile();

-- Backfill: everyone who already has an account (staff excluded).
insert into class_interest (user_id, programs)
select id, '{not_sure}' from profiles where coalesce(role, 'member') <> 'staff'
on conflict (user_id) do nothing;

-- A new staff account (invited, so first created as a member) drops off the class list when promoted.
create or replace function class_prereg_staff_off() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.role = 'staff' and coalesce(old.role, '') <> 'staff' then
    delete from class_interest where user_id = new.id and programs = '{not_sure}' and level is null and note is null;
  end if;
  return new;
end $$;
revoke all on function class_prereg_staff_off() from public, anon, authenticated;
drop trigger if exists class_prereg_staff_off on profiles;
create trigger class_prereg_staff_off after update of role on profiles
  for each row execute function class_prereg_staff_off();
