-- JDF Public Safety: designated funds, giving levels and donation settings (Lane A).
-- NOT APPLIED ANYWHERE. Written only; the orchestrator applies it. Safe to run twice.
-- Run after db/schema.sql, db/founders.sql, db/square.sql and db/training.sql (uses is_staff()).
--
-- Staff edit the three tables below (Supabase dashboard now, an admin page later).
-- The public site reads them only through GET /api/donation-settings.
-- Defaults are the proposed list in docs/ref/DONATION-DESIGN.md: David must approve them.

-- ---------- funds -----------------------------------------------------------
create table if not exists funds (
  slug        text primary key check (slug ~ '^[a-z0-9-]{2,30}$'),
  label       text not null,
  description text,
  sort        integer not null default 100,
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);
insert into funds (slug, label, description, sort) values
  ('general',  'Where it is needed most',          null, 10),
  ('patrol',   'Patrol hours on the street',       null, 20),
  ('k9',       'K-9 explosive detection',          null, 30),
  ('vehicles', 'Vehicles and command',             null, 40),
  ('comms',    'Communications and technology',    null, 50),
  ('bike',     'Bicycle ambassadors',              null, 60),
  ('training', 'Community training',               null, 70),
  ('founders', 'Founders Club',                    'Set automatically for a gift at the founder level, or when a monthly donor reaches the founder minimum.', 80)
on conflict (slug) do nothing;

-- ---------- giving_levels ---------------------------------------------------
-- Placeholders pending David's approval. Levels apply to one-time gifts. A monthly donor can still take a Founders
-- seat: see assign_founder_number() in db/founders.sql.
create table if not exists giving_levels (
  slug       text primary key check (slug in ('friend','supporter','guardian','shield','founder')),
  name       text not null,
  min_cents  integer not null check (min_cents >= 100),
  items      text not null default '',
  shirt      boolean not null default false,
  sort       integer not null default 100,
  active     boolean not null default true
);
-- Thank-you items (Brandon, 12 Nov 2026): hats, shirts and patches are no longer part of any giving level. They are
-- sold or given out separately on the Merch page (merch.html, "coming soon"). Founders keep the numbered coin, the
-- lapel pin and the Founders Wall plaque. All of these are token benefits; the receipt says no goods or services
-- were provided, pending the accountant (api/_lib/statement.js).
insert into giving_levels (slug, name, min_cents, items, shirt, sort) values
  ('friend',    'Friend',        18000, 'Sticker and thank-you card', false, 50),
  ('supporter', 'Supporter',     36000, 'Sticker and thank-you card', false, 40),
  ('guardian',  'Guardian',      61800, 'Sticker and thank-you card', false, 30),
  ('shield',    'Shield',       180000, 'Sticker and thank-you card, and your name on the supporters page', false, 20),
  ('founder',   'Founders Club',360000, 'Numbered challenge coin, lapel pin and Founders Wall plaque', false, 10)
on conflict (slug) do nothing;

-- A database that already holds the earlier placeholder text is moved to the new text. Only a row that still has
-- EXACTLY the old default is touched, so anything staff have edited is left alone. Re-running does nothing.
update giving_levels set items = 'Sticker and thank-you card', shirt = false
 where slug = 'supporter' and items = 'Hat, sticker and thank-you card';
update giving_levels set items = 'Sticker and thank-you card', shirt = false
 where slug = 'guardian' and items = 'Shirt, hat, sticker and thank-you card';
update giving_levels set items = 'Sticker and thank-you card, and your name on the supporters page', shirt = false
 where slug = 'shield' and items = 'Supporter patch set, shirt, hat, sticker and card, and your name on the supporters page';
update giving_levels set items = 'Numbered challenge coin, lapel pin and Founders Wall plaque', shirt = false
 where slug = 'founder' and items = 'Numbered challenge coin, lapel pin, Founders Wall plaque, plus hat, shirt, patch set and sticker';

-- Estimated fair market value, in cents, of the thank-you items at each level (coin, pin, shirt, hat ...).
-- Needed for the receipt: the deductible amount is the gift minus this value. Null until the accountant
-- supplies it; a receipt for a gift with items then says the value is to be confirmed and staff are flagged.
alter table giving_levels add column if not exists fmv_cents integer check (fmv_cents is null or fmv_cents >= 0);

-- ---------- donation_settings (exactly one row) ------------------------------
create table if not exists donation_settings (
  id                 boolean primary key default true check (id),
  founders_total     integer not null default 20 check (founders_total between 0 and 500),
  founder_min_cents  integer not null default 360000,
  min_cents          integer not null default 100,
  max_cents          integer not null default 5000000,   -- $50,000 online; larger gifts go through a person
  monthly_enabled    boolean not null default true,
  updated_at         timestamptz not null default now()
);
insert into donation_settings (id) values (true) on conflict (id) do nothing;

-- ---------- fund + public receipt token on the gift tables --------------------
alter table donation_intents add column if not exists fund text not null default 'general';
alter table donation_intents add column if not exists public_token text;
alter table donations        add column if not exists fund text not null default 'general';
alter table subscriptions    add column if not exists fund text not null default 'general';
alter table subscriptions    add column if not exists intent_id uuid;
-- The token is 192 random bits made by /api/intake. It is the only handle the thank-you page uses.
create unique index if not exists donation_intents_public_token_uidx on donation_intents (public_token) where public_token is not null;
create index if not exists donations_fund_idx on donations (fund);

-- ---------- grants and row level security (pattern: db/grants.sql) ------------
alter table funds             enable row level security;
alter table giving_levels     enable row level security;
alter table donation_settings enable row level security;

grant select, insert, update, delete on funds, giving_levels, donation_settings to service_role;
-- The public may read what is on offer. Writes: staff only.
grant select on funds, giving_levels, donation_settings to anon, authenticated;
grant insert, update, delete on funds, giving_levels, donation_settings to authenticated;

-- is_staff() is executable by signed-in users only, so anonymous visitors get their own policy.
drop policy if exists funds_read_anon on funds;
create policy funds_read_anon on funds for select to anon using (active);
drop policy if exists funds_read on funds;
create policy funds_read on funds for select to authenticated using (active or is_staff());
drop policy if exists funds_staff on funds;
create policy funds_staff on funds for all to authenticated using (is_staff()) with check (is_staff());

-- is_staff() is executable by signed-in users only, so anonymous visitors get their own policy.
drop policy if exists levels_read_anon on giving_levels;
create policy levels_read_anon on giving_levels for select to anon using (active);
drop policy if exists levels_read on giving_levels;
create policy levels_read on giving_levels for select to authenticated using (active or is_staff());
drop policy if exists levels_staff on giving_levels;
create policy levels_staff on giving_levels for all to authenticated using (is_staff()) with check (is_staff());

drop policy if exists settings_read on donation_settings;
create policy settings_read on donation_settings for select to anon, authenticated using (true);
drop policy if exists settings_staff on donation_settings;
create policy settings_staff on donation_settings for all to authenticated using (is_staff()) with check (is_staff());

-- ---------- Lane Q: more funds and the donate-page gift buttons ----------------
-- New funds so a donor can give to something specific. Existing funds are untouched. Safe to run twice.
insert into funds (slug, label, description, sort) values
  ('classes',  'Community classes and self-defense', null, 72),
  ('fuel',     'Patrol vehicles and fuel',           null, 42),
  ('team',     'Our team in the field',              null, 22),
  ('dispatch', 'Dispatch, 24/7',                     null, 52)
on conflict (slug) do nothing;

-- gift_presets: the six tiles on donate.html. Staff can edit them (label, sub line, fund, order, on/off).
-- No dollar costs are stated in any text here; the labels describe what a gift supports.
create table if not exists gift_presets (
  id           bigint generated always as identity primary key,
  amount_cents integer not null check (amount_cents >= 100),
  label        text not null,          -- big text under the amount, e.g. 'Sponsor a community class'
  sub          text,                   -- optional second line
  fund         text not null default 'general',   -- funds.slug preselected when the tile is clicked
  impact       text,                   -- sentence under the tiles when chosen; null = built from the label
  sort         integer not null default 100,
  active       boolean not null default true,
  created_at   timestamptz not null default now()
);
create unique index if not exists gift_presets_amount_uidx on gift_presets (amount_cents) where active;

insert into gift_presets (amount_cents, label, sub, fund, impact, sort)
select * from (values
  (1800,   'Chai',                            null::text, 'general', 'A small gift that goes where it is needed most.', 10),
  (3600,   'Double chai',                     null,       'general', 'A gift that goes where it is needed most.', 20),
  (18000,  'Patrol hours',                    null,       'patrol',  null, 30),
  (61800,  'Sponsor a community class',       null,       'classes', 'Sponsors a community class or self-defense session for neighbors.', 40),
  (180000, 'Keep a patrol truck on the road', null,       'fuel',    'Keeps our patrol vehicles fueled and running.', 50),
  (360000, 'Support our team',                null,       'team',    'Supports the people who patrol and respond in the field.', 60)
) as v(amount_cents, label, sub, fund, impact, sort)
where not exists (select 1 from gift_presets);

alter table gift_presets enable row level security;
grant select, insert, update, delete on gift_presets to service_role;
grant select on gift_presets to anon, authenticated;
grant insert, update, delete on gift_presets to authenticated;
drop policy if exists gift_presets_read_anon on gift_presets;
create policy gift_presets_read_anon on gift_presets for select to anon using (active);
drop policy if exists gift_presets_read on gift_presets;
create policy gift_presets_read on gift_presets for select to authenticated using (active or is_staff());
drop policy if exists gift_presets_staff on gift_presets;
create policy gift_presets_staff on gift_presets for all to authenticated using (is_staff()) with check (is_staff());
