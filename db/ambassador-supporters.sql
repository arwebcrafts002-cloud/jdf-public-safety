-- 3 Dec 2026 (Brandon): display-only supporters on a team, shown on its public /give page and in its supporter count.
-- Names taken from the invented sample-mode data. Never counted in staff figures, receipts or the campaign total. Idempotent.
alter table ambassadors add column if not exists public_supporters jsonb not null default '[]'::jsonb;
notify pgrst, 'reload schema';
