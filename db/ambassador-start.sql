-- 3 Dec 2026 (Brandon): a starting amount per ambassador team, shown on the public /give board and team page only.
-- It is part of the campaign's made-up offline starting figure, so it is NOT added to the campaign total and the staff
-- back end never counts it (staff Raised and "Through ambassadors" stay real gifts only). Idempotent.
alter table ambassadors add column if not exists public_start_cents integer not null default 0;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'ambassadors_public_start_cents_check') then
    alter table ambassadors add constraint ambassadors_public_start_cents_check check (public_start_cents between 0 and 100000000);
  end if;
end $$;
notify pgrst, 'reload schema';
