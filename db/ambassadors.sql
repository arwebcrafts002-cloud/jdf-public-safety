-- JDF Public Safety: the year-end campaign and the ambassador program (lane campaign, decisions D8 and D9).
-- NOT APPLIED ANYWHERE by the lane that wrote it. The orchestrator applies it. Safe to run more than once.
-- Run after db/schema.sql, db/square.sql (subscriptions), db/funds.sql, db/training.sql (profiles) and db/admin.sql
-- (staff_audit). Nothing here changes an existing row.
--
-- What this adds
--   campaigns       one row per fundraising campaign: goal, window, and an offline amount staff can add
--                   (checks and wires that never pass through the website). Seeded with 'year-end-2026'.
--   ambassadors     a member who raises money through a personal link. Applies from the member area, starts
--                   'pending', and only staff can approve, pause or reject. One per profile.
--   donations.ambassador_id         which ambassador's link the gift came through (null for most gifts)
--   donations.ambassador_notified_at  claimed once, so the ambassador gets one email per gift
--   donation_intents.ambassador_id  set by /api/ambassadors (action 'attribute') before the payment, by slug only
--   subscriptions.ambassador_id     a monthly gift started through a link keeps crediting that ambassador
--
-- Totals are never stored. /api/ambassadors adds up completed gifts (after refunds and any processing fee the donor
-- covered) whose paid_at falls inside the campaign window, plus campaigns.offline_cents. No amount is seeded.
--
-- How the site reaches these tables
--   * Everything goes through the server key: /api/ambassadors (public totals, leaderboard and an approved
--     ambassador's card; a member's own application) and /api/admin-tools (staff, audited in staff_audit).
--   * anon and authenticated may read the campaigns row (goal and dates, nothing personal) and nothing else.
--     ambassadors holds who applied, so only the server key reaches it. No policies on purpose.

-- ---------- campaigns ---------------------------------------------------------
create table if not exists campaigns (
  slug           text primary key check (slug ~ '^[a-z0-9-]{2,40}$'),
  title          text not null check (char_length(title) between 2 and 120),
  goal_cents     bigint not null check (goal_cents between 100 and 100000000000),
  starts_at      timestamptz not null,
  ends_at        timestamptz not null,
  offline_cents  bigint  not null default 0 check (offline_cents >= 0),     -- staff: checks, wires, stock, pledges paid
  offline_donors integer not null default 0 check (offline_donors >= 0),    -- staff: how many people gave those offline gifts
  active         boolean not null default true,
  updated_at     timestamptz not null default now(),
  constraint campaigns_window check (ends_at > starts_at)
);

-- The year-end campaign (D8): $250,000 by December 31, 2026 at 23:59 Los Angeles time. It starts counting on the
-- Sunday it launches (22 November 2026). Staff can move the start under Ambassadors > Campaign settings.
insert into campaigns (slug, title, goal_cents, starts_at, ends_at)
values ('year-end-2026', 'Year-end campaign 2026', 25000000,
        timestamptz '2026-11-22 00:00:00 America/Los_Angeles', timestamptz '2026-12-31 23:59:59 America/Los_Angeles')
on conflict (slug) do nothing;

-- ---------- ambassadors -------------------------------------------------------
create table if not exists ambassadors (
  id                  uuid primary key default gen_random_uuid(),
  profile_id          uuid not null unique references profiles(id) on delete cascade,
  slug                text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$'),
  display_name        text not null check (char_length(display_name) between 2 and 80),
  bio                 text not null default '' check (char_length(bio) <= 600),
  bio_hidden          boolean not null default false,          -- staff can hide a bio without deleting it
  photo_url           text check (photo_url is null or (photo_url ~ '^https://' and char_length(photo_url) <= 500)),
  goal_cents          integer check (goal_cents is null or goal_cents between 1000 and 100000000),
  status              text not null default 'pending' check (status in ('pending','approved','paused','rejected')),
  show_on_leaderboard boolean not null default true,
  staff_note          text check (staff_note is null or char_length(staff_note) <= 1000),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  approved_at         timestamptz,
  approved_by         uuid                                      -- the staff member's auth id (no foreign key, like staff_audit)
);
create index if not exists ambassadors_status_idx on ambassadors (status);

-- ---------- attribution columns -----------------------------------------------
alter table donations        add column if not exists ambassador_id uuid references ambassadors(id) on delete set null;
alter table donations        add column if not exists ambassador_notified_at timestamptz;
alter table donation_intents add column if not exists ambassador_id uuid references ambassadors(id) on delete set null;
alter table subscriptions    add column if not exists ambassador_id uuid references ambassadors(id) on delete set null;
create index if not exists donations_ambassador_idx on donations (ambassador_id) where ambassador_id is not null;
create index if not exists donations_paid_at_idx    on donations (paid_at desc);

-- ---------- grants and row level security (pattern: db/merch.sql) --------------
alter table campaigns   enable row level security;
alter table ambassadors enable row level security;

grant select, insert, update, delete on campaigns, ambassadors to service_role;

-- The goal and the dates are public anyway (they are on the year-end page). Nothing personal is in this table.
grant select on campaigns to anon, authenticated;
drop policy if exists campaigns_read on campaigns;
create policy campaigns_read on campaigns for select to anon, authenticated using (true);

-- Applications hold names and account ids. Only the server key reaches them. No policies on purpose.
revoke all on ambassadors from anon, authenticated;
