-- 3 Dec 2026 (Brandon): staff can list a team with no member account behind it (for example "Sinai Family").
-- Such a team gets no gift emails and no member Ambassador tab. Idempotent.
alter table ambassadors alter column profile_id drop not null;
notify pgrst, 'reload schema';
