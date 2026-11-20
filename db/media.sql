-- JDF Public Safety: media (testimonials, the year-end video, ambassador photos). Lane voices.
-- Idempotent: safe to run again. Run after db/ambassadors.sql (it adds two columns to campaigns). Never run by the app.
--
--   Storage bucket `media`   PUBLIC read (a public bucket serves its files at /storage/v1/object/public/media/<path> to
--                            anyone with the address; the paths are random ids, never file names). 50 MB per file; JPEG,
--                            PNG, WebP, MP4 and QuickTime only. Nobody but the server key writes: uploads use one-time signed
--                            upload links made by /api/admin-tools and /api/ambassadors (api/_lib/storage.js).
--   testimonials             video and quote testimonials. Staff only (service role); the public reads published rows through
--                            GET /api/testimonials, which returns safe fields only. A row cannot be published without consent.
--   campaigns.video_url, poster_url   the year-end page video (read with the rest of the public campaign row).

-- ---------- the Storage bucket -------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('media', 'media', true, 52428800, array['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/quicktime'])
on conflict (id) do update
  set public = true, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- No permissive insert, update or delete policy exists for this bucket, so only the service role (which bypasses row level
-- security) can write. These restrictive policies say so explicitly and keep it true even if a permissive one is added
-- later by mistake. They only ever apply to bucket `media`; other buckets are untouched.
drop policy if exists media_no_client_insert on storage.objects;
create policy media_no_client_insert on storage.objects as restrictive for insert to anon, authenticated with check (bucket_id <> 'media');
drop policy if exists media_no_client_update on storage.objects;
create policy media_no_client_update on storage.objects as restrictive for update to anon, authenticated using (bucket_id <> 'media');
drop policy if exists media_no_client_delete on storage.objects;
create policy media_no_client_delete on storage.objects as restrictive for delete to anon, authenticated using (bucket_id <> 'media');

-- ---------- testimonials -------------------------------------------------------
create table if not exists testimonials (
  id                 uuid primary key default gen_random_uuid(),
  kind               text not null check (kind in ('video', 'quote')),
  person_label       text not null check (char_length(person_label) between 2 and 80),   -- as the person wants it shown, e.g. "Rabbi, local synagogue" or a first name
  quote              text check (quote is null or char_length(quote) <= 400),
  video_url          text check (video_url is null or video_url ~ '^https://'),
  poster_url         text check (poster_url is null or poster_url ~ '^https://'),
  sort               integer not null default 0,
  published          boolean not null default false,
  consent_confirmed  boolean not null default false,   -- staff confirm the person agreed to be shown
  created_by         uuid,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  constraint testimonials_consent_before_publish check (not published or consent_confirmed)
);
create index if not exists testimonials_public_idx on testimonials (published, sort);

alter table testimonials enable row level security;
revoke all on testimonials from anon, authenticated;
grant select, insert, update, delete on testimonials to service_role;
-- No policy for anon or authenticated: the public reads through the API, which returns safe fields only.

-- ---------- the year-end video -------------------------------------------------
alter table campaigns add column if not exists video_url text;
alter table campaigns add column if not exists poster_url text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'campaigns_media_https') then
    alter table campaigns add constraint campaigns_media_https
      check ((video_url is null or video_url ~ '^https://') and (poster_url is null or poster_url ~ '^https://'));
  end if;
end $$;
