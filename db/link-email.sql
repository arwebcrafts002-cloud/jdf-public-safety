-- JDF Public Safety: "Gave with another email? Link it" (lane match2).
-- NOT APPLIED ANYWHERE. Written only; the orchestrator applies it. Safe to re-run.
-- Run AFTER db/dedupe.sql (merge_donors, donors.alternate_emails) and db/admin.sql (staff_audit).
--
-- A signed-in member types another email address. The server stores only a SHA-256 hash of a random single-use
-- token here and emails the token to THAT address. Clicking it (while signed in as the same member) links the donor
-- record under that address to the member: merged with merge_donors() when a separate donor exists, otherwise added
-- to donors.alternate_emails. The browser never reads or writes this table; only the server's service key does.

create extension if not exists pgcrypto;

create table if not exists link_email_tokens (
  id           uuid primary key default gen_random_uuid(),
  member_id    uuid not null,                                   -- the signed-in member who asked (auth user id)
  member_email text not null,
  other_email  text not null check (other_email = lower(other_email)),
  token_hash   text not null unique,                            -- sha256 hex of the emailed token; the token itself is never stored
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null default now() + interval '24 hours',
  used_at      timestamptz,                                     -- set by the one click that wins; a second click finds it used
  result       text                                             -- 'merged' | 'added' | 'already'
);
-- the "3 requests per hour per member" count
create index if not exists link_email_tokens_member_idx on link_email_tokens (member_id, created_at desc);

alter table link_email_tokens enable row level security;     -- no policy: members and visitors can read nothing
revoke all on link_email_tokens from public, anon, authenticated;
grant select, insert, update, delete on link_email_tokens to service_role;
