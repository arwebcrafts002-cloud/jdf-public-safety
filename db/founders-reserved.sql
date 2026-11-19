-- Founders Club: seats held back by JDF (Brandon, 19 Nov 2026: the first three seats are taken, listed as anonymous).
-- donation_settings.founders_reserved = how many seats, counted from No. 1, are already taken outside the website.
-- founders_taken() adds them to the seats filled by gifts, and assign_founder_number() starts numbering after them.
-- Idempotent. Run after db/funds.sql and db/founders.sql.

alter table donation_settings add column if not exists founders_reserved integer not null default 0;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'donation_settings_founders_reserved_check') then
    alter table donation_settings add constraint donation_settings_founders_reserved_check check (founders_reserved between 0 and 20);
  end if;
end $$;

create or replace function founders_taken() returns integer
language sql stable security definer set search_path = public as $$
  select (select count(*)::int from donations where founder_number is not null)
       + coalesce((select founders_reserved from donation_settings limit 1), 0);
$$;
revoke all on function founders_taken() from public;
grant execute on function founders_taken() to anon, authenticated, service_role;
