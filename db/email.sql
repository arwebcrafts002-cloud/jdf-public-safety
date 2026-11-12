-- JDF Public Safety: email system (newsletter double opt-in, templates, campaigns, send log).
-- NOT APPLIED. The orchestrator applies it after schema.sql and training.sql (it uses is_staff()). Safe to re-run.
--
-- Design notes
--   * The public reaches NOTHING here directly. Sign-up, confirm and unsubscribe all go through /api/email-*,
--     which use the secret key. Every table has row level security ON; the only policies are staff-only.
--   * subscribers already exists in schema.sql. It is extended with ALTER, not duplicated.
--   * "Send to the audience" means status = 'confirmed' only. 'pending' (not yet clicked the link) and
--     'unsubscribed' are never mailed a campaign.
--   * Tokens are 64 hex characters built from two random UUIDs (gen_random_uuid is built in, so no extension
--     schema issues), unique, and are the only credential in the confirm and unsubscribe links. The API makes
--     48-hex-character tokens (24 random bytes) for rows it creates itself; both lengths are accepted.

create extension if not exists pgcrypto;

-- ------------------------------------------------------------------ subscribers: status + tokens
alter table subscribers add column if not exists status           text;
alter table subscribers add column if not exists confirm_token    text;
alter table subscribers add column if not exists unsubscribe_token text;
alter table subscribers add column if not exists confirm_sent_at  timestamptz;
alter table subscribers add column if not exists updated_at       timestamptz not null default now();

-- Existing rows: derive status from the columns that already existed.
update subscribers set status = case
    when unsubscribed_at is not null then 'unsubscribed'
    when confirmed_at    is not null then 'confirmed'
    else 'pending' end
  where status is null;

-- Tokens for rows that predate this file (every row needs an unsubscribe token).
update subscribers set unsubscribe_token = replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '') where unsubscribe_token is null;
update subscribers set confirm_token     = replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '') where confirm_token is null and status = 'pending';

alter table subscribers alter column status set default 'pending';
alter table subscribers alter column status set not null;
alter table subscribers alter column unsubscribe_token set default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
alter table subscribers alter column unsubscribe_token set not null;
alter table subscribers alter column confirm_token set default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');

do $$ begin
  alter table subscribers add constraint subscribers_status_check check (status in ('pending','confirmed','unsubscribed'));
exception when duplicate_object then null; end $$;

create unique index if not exists subscribers_unsubscribe_token_key on subscribers (unsubscribe_token);
create unique index if not exists subscribers_confirm_token_key     on subscribers (confirm_token) where confirm_token is not null;
create index if not exists subscribers_status_idx on subscribers (status);

-- ------------------------------------------------------------------ templates (optional overrides of the files)
-- The defaults ship inside api/_lib/templates.js. A row here overrides the subject and/or the whole HTML of
-- one template, so staff can fix wording without a deploy. Delete the row to go back to the default.
create table if not exists email_templates (
  name        text primary key,                 -- file name in emails/ without .html
  subject     text,                             -- may contain {{merge_tags}}
  html        text,                             -- full replacement HTML, optional
  updated_by  uuid references auth.users(id),
  updated_at  timestamptz not null default now()
);

-- ------------------------------------------------------------------ campaigns
create table if not exists email_campaigns (
  id               uuid primary key default gen_random_uuid(),
  name             text,                                    -- internal label
  template         text not null default 'monthly-safety-briefing',
  subject          text not null,
  merge            jsonb not null default '{}'::jsonb,       -- values for the template's merge tags (stats, dates)
  body_md          text not null default '',                -- markdown subset; converted to safe HTML when rendered
  status           text not null default 'draft' check (status in ('draft','scheduled','sending','sent')),
  scheduled_at     timestamptz,
  started_at       timestamptz,
  sent_at          timestamptz,
  lock_until       timestamptz,                             -- a worker holds the campaign until this time
  recipient_count  integer not null default 0,
  sent_count       integer not null default 0,
  failed_count     integer not null default 0,
  created_by       uuid references auth.users(id),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index if not exists email_campaigns_due_idx on email_campaigns (status, scheduled_at);

-- ------------------------------------------------------------------ send log (one row per message)
create table if not exists email_sends (
  id               uuid primary key default gen_random_uuid(),
  created_at       timestamptz not null default now(),
  template         text not null,
  to_email         text not null,
  subject          text,
  status           text not null check (status in ('sent','failed')),
  resend_id        text,
  error            text,
  idempotency_key  text,
  campaign_id      uuid references email_campaigns(id) on delete set null,
  subscriber_id    uuid references subscribers(id) on delete set null,
  is_test          boolean not null default false
);
create index if not exists email_sends_campaign_idx on email_sends (campaign_id, status);
create index if not exists email_sends_key_idx on email_sends (idempotency_key) where idempotency_key is not null;
create index if not exists email_sends_created_idx on email_sends (created_at desc);
-- A campaign mails each subscriber once, even if a worker is retried.
create unique index if not exists email_sends_campaign_subscriber_once on email_sends (campaign_id, subscriber_id)
  where campaign_id is not null and status = 'sent' and is_test = false;

-- ------------------------------------------------------------------ row level security
alter table email_templates enable row level security;
alter table email_campaigns enable row level security;
alter table email_sends     enable row level security;
-- subscribers already has RLS on and no policies (schema.sql). Leave it that way.

drop policy if exists email_templates_staff on email_templates;
drop policy if exists email_campaigns_staff on email_campaigns;
drop policy if exists email_sends_staff     on email_sends;
create policy email_templates_staff on email_templates for all    to authenticated using (is_staff()) with check (is_staff());
create policy email_campaigns_staff on email_campaigns for all    to authenticated using (is_staff()) with check (is_staff());
create policy email_sends_staff     on email_sends     for select to authenticated using (is_staff());

-- ------------------------------------------------------------------ grants (tables are NOT auto-exposed)
-- The secret key reaches everything (also covered by the default privileges in grants.sql).
grant all on email_templates, email_campaigns, email_sends to service_role;
-- Signed-in users get table access only so that the staff policies above can apply. A non-staff member sees 0 rows.
grant select, insert, update, delete on email_templates, email_campaigns to authenticated;
grant select on email_sends to authenticated;
-- anon (not signed in) and subscribers: nothing. No grant on subscribers to authenticated or anon.
revoke all on email_templates, email_campaigns, email_sends from anon;
revoke all on subscribers from anon, authenticated;
