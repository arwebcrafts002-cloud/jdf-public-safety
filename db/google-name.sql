-- Google sign-in name (24 Nov 2026). NOT APPLIED. Run after db/training.sql.
-- A Google sign-in through an ID token (signInWithIdToken) stores the Google "name" claim in
-- raw_user_meta_data->>'name'; 'full_name' is set for the redirect (OAuth) flow but is not guaranteed for ID
-- tokens. handle_new_user now takes full_name, then name, so a Google member's profile gets a name either way.
create or replace function handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email, full_name, phone)
  values (new.id, new.email,
          left(coalesce(nullif(trim(new.raw_user_meta_data->>'full_name'), ''),
                        nullif(trim(new.raw_user_meta_data->>'name'), '')), 120),
          left(nullif(trim(new.raw_user_meta_data->>'phone'), ''), 40))
  on conflict (id) do nothing;
  return new;
end $$;

-- Backfill: profiles already created by a Google sign-in with no name.
update public.profiles p
   set full_name = left(nullif(trim(u.raw_user_meta_data->>'name'), ''), 120)
  from auth.users u
 where u.id = p.id and p.full_name is null and nullif(trim(u.raw_user_meta_data->>'name'), '') is not null;
