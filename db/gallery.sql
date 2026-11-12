-- ============================================================================
-- Lane AC: photo gallery and press list (gallery.html, the staff app's "Photos and press" view).
-- NOT APPLIED ANYWHERE. Written only; the orchestrator applies it. Safe to run more than once.
-- Run after db/schema.sql and db/training.sql (uses is_staff()).
--
-- Who can do what
--   Visitors (anon)        read published photos that staff confirmed consent for, and published press items.
--                          Nothing else. They can also get a short-lived link to THOSE image files only.
--   Signed-in members      the same as visitors. Staff (is_staff()) also read unpublished rows.
--   Staff writes           go through /api/admin-gallery with the server key, which re-checks staff on every call.
--                          The browser is granted SELECT only (the QA L8 rule in db/grants.sql): the staff policies
--                          below say who may write if a write grant is ever added, but no grant reaches them today.
--
-- Photos live in the Storage bucket `gallery`. The bucket is PRIVATE on purpose: a public bucket serves every file to
-- anyone who has the path, published or not, and keeps serving it after staff unpublish it. With a private bucket a
-- file can be read only through a signed link, and anon may sign a link only for a file that belongs to a published,
-- consent-confirmed photo (or a published press item's thumbnail). Unpublishing stops new links at once; links already
-- handed out end when they expire (js/gallery.js asks for 6 hours).
-- ============================================================================

-- ---------- gallery_photos ---------------------------------------------------
create table if not exists gallery_photos (
  id                    uuid primary key default gen_random_uuid(),
  storage_path          text not null unique check (storage_path ~ '^photos/[0-9]{4}/[0-9a-f-]{36}\.jpg$'),
  thumb_path            text unique check (thumb_path is null or thumb_path ~ '^photos/[0-9]{4}/[0-9a-f-]{36}-sm\.jpg$'),
  caption               text not null default '' check (char_length(caption) <= 300),
  alt                   text not null default '' check (char_length(alt) <= 300),
  album                 text not null default 'community' check (album in ('patrol', 'training', 'community', 'events')),
  taken_on              date,
  width                 integer check (width is null or width between 1 and 10000),
  height                integer check (height is null or height between 1 and 10000),
  published             boolean not null default false,
  sort                  integer not null default 1000,
  -- "I have permission to publish everyone in this photo." Ticked by staff, per photo, before it can go public.
  consent_confirmed     boolean not null default false,
  consent_confirmed_by  uuid,
  consent_confirmed_at  timestamptz,
  created_by            uuid,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  published_at          timestamptz,
  -- A photo is public only with consent and a description for screen readers. The API checks this too; this is the
  -- backstop, so no path (dashboard, SQL, a future screen) can publish a photo without them.
  constraint gallery_photos_publish_rules check (not published or (consent_confirmed and char_length(btrim(alt)) > 0))
);
create index if not exists gallery_photos_public_idx on gallery_photos (published, sort, taken_on desc);

-- ---------- press_items ------------------------------------------------------
create table if not exists press_items (
  id              uuid primary key default gen_random_uuid(),
  headline        text not null check (char_length(btrim(headline)) between 1 and 300),
  outlet          text not null check (char_length(btrim(outlet)) between 1 and 120),
  url             text not null check (url ~ '^https?://[^\s<>"]+$' and char_length(url) <= 1000),
  published_on    date,
  thumbnail_path  text unique check (thumbnail_path is null or thumbnail_path ~ '^press/[0-9a-f-]{36}\.jpg$'),
  published       boolean not null default false,
  created_by      uuid,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists press_items_public_idx on press_items (published, published_on desc);

-- ---------- the Storage bucket -------------------------------------------------
-- 8 MB per file, JPEG, PNG or WebP. The staff app re-encodes every photo to JPEG at 2000 px or less before upload
-- (which also drops GPS and camera data), so in practice files are well under the limit.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('gallery', 'gallery', false, 8388608, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- Read (and therefore sign a link for) a gallery file only when it belongs to something published. The subqueries run
-- as the caller, so the row level security on gallery_photos and press_items below applies inside them as well.
drop policy if exists gallery_files_public_read on storage.objects;
create policy gallery_files_public_read on storage.objects for select to anon, authenticated
using (
  bucket_id = 'gallery' and (
    exists (select 1 from public.gallery_photos p
             where p.published and p.consent_confirmed
               and (p.storage_path = storage.objects.name or p.thumb_path = storage.objects.name))
    or exists (select 1 from public.press_items x
                where x.published and x.thumbnail_path = storage.objects.name)
  )
);
-- No insert, update or delete policy on storage.objects for this bucket: uploads use a one-time signed upload link
-- made by /api/admin-gallery (server key) for one exact path, and deletes are done by that function too.

-- ---------- grants and row level security (pattern: db/grants.sql) -------------
alter table gallery_photos enable row level security;
alter table press_items    enable row level security;

grant select, insert, update, delete on gallery_photos, press_items to service_role;
grant select on gallery_photos, press_items to anon, authenticated;
revoke insert, update, delete, truncate on gallery_photos, press_items from anon, authenticated;

-- is_staff() is executable by signed-in users only, so anonymous visitors get their own policy.
drop policy if exists gallery_photos_read_anon on gallery_photos;
create policy gallery_photos_read_anon on gallery_photos for select to anon using (published and consent_confirmed);
drop policy if exists gallery_photos_read on gallery_photos;
create policy gallery_photos_read on gallery_photos for select to authenticated using ((published and consent_confirmed) or is_staff());
drop policy if exists gallery_photos_staff on gallery_photos;
create policy gallery_photos_staff on gallery_photos for all to authenticated using (is_staff()) with check (is_staff());

drop policy if exists press_items_read_anon on press_items;
create policy press_items_read_anon on press_items for select to anon using (published);
drop policy if exists press_items_read on press_items;
create policy press_items_read on press_items for select to authenticated using (published or is_staff());
drop policy if exists press_items_staff on press_items;
create policy press_items_staff on press_items for all to authenticated using (is_staff()) with check (is_staff());
