-- JDF Public Safety: staff tools (admin.html, admin-donations.html, /api/admin-tools).
-- Run after db/schema.sql, db/training.sql, db/founders.sql, db/square.sql and lane A's db/funds.sql.
-- Safe to run more than once. Creates one table (staff_audit) and some indexes. Nothing else.
--
-- How the staff pages reach data
--   * The staff pages never read donors, donations, subscribers, concern reports or messages with the
--     browser's own key. They call /api/admin-tools with the signed-in staff member's Supabase token.
--     The function checks that token with Supabase Auth, re-reads the caller's profile (role 'staff',
--     status 'approved', email confirmed) on EVERY call, and only then uses the server's secret key.
--     So those tables keep "no grants for anon or authenticated" (db/grants.sql); nothing here changes that.
--   * Training tables keep the row level security in db/training.sql.
--
-- Assumptions about tables other lanes create (the orchestrator reconciles names)
--   Lane A, db/funds.sql:
--     funds             (slug, label, description, sort, active)               as seen on the project 12 Nov 2026
--     giving_levels     (slug, name, min_cents, items, shirt, sort, active)    as seen on the project 12 Nov 2026
--     donation_settings (single row, id = true; this file adds hosted_checkout_url, see below)
--     donations.fund and donation_intents.fund: the fund slug (DONATION-DESIGN.md)
--   api/admin-tools.js does not hard-code those names: it looks for the first matching column from short
--   candidate lists (FUND_COLS, LEVEL_COLS, SETTINGS_COLS at the top of that file). If lane A's names differ,
--   add them to those lists.
--   Lane B: subscribers keeps the columns in db/schema.sql (email, first_name, source, page, confirmed_at,
--   unsubscribed_at, created_at). Staff exports select those columns by name, so any token or secret column
--   lane B adds is never exported.

-- ---------- Staff audit log -------------------------------------------------
-- One row per staff action through /api/admin-tools (approve, block, unblock, note saved, session added,
-- changed or cancelled, seat removed, report status, donation settings). Never holds an address, a note's
-- text, or a message body: only who, what, which row, and a few non-sensitive fields.
create table if not exists staff_audit (
  id           bigint generated always as identity primary key,
  created_at   timestamptz not null default now(),
  actor_id     uuid,                -- the staff member's auth id (no foreign key: the log outlives accounts)
  actor_email  text,
  action       text not null,       -- e.g. 'member.set_status', 'sessions.cancel'
  target_table text,
  target_id    text,
  detail       jsonb
);
create index if not exists staff_audit_created_idx on staff_audit (created_at desc);
create index if not exists staff_audit_actor_idx   on staff_audit (actor_id, created_at desc);

-- ---------- Indexes for the staff lists -------------------------------------
create index if not exists donations_paid_at_idx        on donations (paid_at desc);
create index if not exists concern_reports_created_idx  on concern_reports (created_at desc);
create index if not exists contact_messages_created_idx on contact_messages (created_at desc);
create index if not exists contact_messages_source_idx  on contact_messages ((payload->>'source'));
create index if not exists subscribers_created_idx      on subscribers (created_at desc);
create index if not exists donors_created_idx           on donors (created_at desc);

-- ---------- Hosted Square checkout link (lane A's donation_settings) ---------
-- The staff "Donate page settings" screen edits the hosted Square checkout link the donate page falls back
-- to when the card form cannot load. db/funds.sql (lane A) has no column for it, so it is added here, only
-- if lane A's table exists, and filled with the link donate.html uses today. Lane A's donate page should
-- read this column and keep its built-in link as the last resort. ORCHESTRATOR: confirm with lane A.
do $$
begin
  if to_regclass('public.donation_settings') is not null then
    alter table public.donation_settings add column if not exists hosted_checkout_url text;
    if not exists (select 1 from pg_constraint where conname = 'donation_settings_hosted_checkout_url_https') then
      alter table public.donation_settings add constraint donation_settings_hosted_checkout_url_https
        check (hosted_checkout_url is null or hosted_checkout_url ~ '^https://');
    end if;
    update public.donation_settings
       set hosted_checkout_url = 'https://checkout.square.site/merchant/MLJ5PH61AXA6B/checkout/ELKW6BQBBVY4ELAI3QT67YUJ'
     where hosted_checkout_url is null;
  end if;
end $$;

-- ---------- Row level security and grants -----------------------------------
-- The audit log is reachable only by the server's secret key.
alter table staff_audit enable row level security;
-- No policies on purpose: anon and authenticated roles get nothing.
revoke all on staff_audit from anon, authenticated;
grant all on staff_audit to service_role;
grant usage, select on all sequences in schema public to service_role;
