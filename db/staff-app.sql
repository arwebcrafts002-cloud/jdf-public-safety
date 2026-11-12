-- ============================================================================
-- Lane N: the staff app (admin.html). Apply AFTER db/email.sql, db/training.sql, db/crm.sql.
-- Safe to run more than once. No new tables, so no new grants are needed: the existing staff-only RLS on
-- email_sends, contact_messages and concern_reports is unchanged (staff select only; the server key writes).
-- ============================================================================

-- 1. Keep what each email said, so staff can open the exact message from a person's profile.
--    data = the merge data given to the template; html = the rendered message. The API stores html only when it
--    is at most 200 KB (200000 characters); a longer one is left null and re-rendered from template + data.
--    Rows sent before this change have both columns null ("Preview not available for emails sent before 13 Nov 2026").
alter table email_sends add column if not exists data jsonb;
alter table email_sends add column if not exists html text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'email_sends_html_cap') then
    alter table email_sends add constraint email_sends_html_cap check (html is null or length(html) <= 200000);
  end if;
end $$;

-- Find every email sent to one address quickly (profile page, "Emails sent").
create index if not exists email_sends_to_idx on email_sends (lower(to_email), created_at desc);

-- 2. Read / unread for the one Messages inbox. A concern report also counts as read once its status is no longer 'new'.
alter table contact_messages add column if not exists read_at timestamptz;
alter table contact_messages add column if not exists read_by uuid;
alter table concern_reports  add column if not exists read_at timestamptz;
alter table concern_reports  add column if not exists read_by uuid;

-- Existing messages and reports were already handled before this inbox existed: mark them read once, so the
-- unread count starts at zero and only new arrivals show up. Runs only while no row has been marked yet.
do $$
begin
  if not exists (select 1 from contact_messages where read_at is not null) then
    update contact_messages set read_at = now() where read_at is null;
  end if;
  if not exists (select 1 from concern_reports where read_at is not null) then
    update concern_reports set read_at = now() where read_at is null and status <> 'new';
  end if;
end $$;
