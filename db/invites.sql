-- JDF Public Safety: ambassador invitations and member referrals (lane invite).
-- NOT APPLIED ANYWHERE by the lane that wrote it. The orchestrator applies it. Safe to run more than once.
-- Run AFTER db/ambassadors.sql (it adds columns to ambassadors) and db/admin.sql (staff_audit).
--
-- What this adds
--   ambassador_invites         one row per invitation email: who was invited, by whom (staff or a member), the hash of
--                              the one-time token in the email link, and where the invitation got to (sent, opened the
--                              link, account created, applied, approved). A token works for 30 days after the last send
--                              and joins ONE account (the first to claim it).
--   member_referral_codes      one random code per member: the "Your referral link" on the Ambassador tab.
--   ambassador_invite_optouts  addresses that asked for no more invitations (the link in every invitation email).
--   ambassadors.invite_id      which invitation the application came through (null for most)
--   ambassadors.referred_by    the member whose invitation or referral link it was (null for staff invites and walk-ins)
--
-- How the site reaches these tables
--   * Only through the server key: /api/ambassadors (a member's own invites and referral link, the public landing page's
--     token check) and /api/admin-tools (staff, every action audited in staff_audit). Tokens are stored as SHA-256 hashes;
--     the token itself exists only in the email.
--   * anon and authenticated get nothing: no grants and no policies on purpose.

-- ---------- invitations -----------------------------------------------------------
create table if not exists ambassador_invites (
  id                  uuid primary key default gen_random_uuid(),
  email               text not null check (email = lower(email) and char_length(email) between 5 and 254),
  name                text check (name is null or char_length(name) <= 80),
  note                text check (note is null or char_length(note) <= 500),
  invited_by_staff    uuid references profiles(id) on delete set null,
  invited_by_member   uuid references profiles(id) on delete set null,
  referral_code       text,                                    -- the inviting member's code when it was a member invitation
  token_hash          text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  status              text not null default 'sent' check (status in ('sent','opened','joined','applied','approved','revoked','failed','skipped')),
  skip_reason         text check (skip_reason is null or char_length(skip_reason) <= 40),   -- 'already_ambassador', 'opted_out' ...
  send_count          integer not null default 0,
  send_error          text check (send_error is null or char_length(send_error) <= 200),
  created_at          timestamptz not null default now(),
  sent_at             timestamptz,
  last_sent_at        timestamptz,
  opened_at           timestamptz,
  joined_profile_id   uuid references profiles(id) on delete set null,
  joined_at           timestamptz,
  applied_at          timestamptz,
  approved_at         timestamptz,
  revoked_at          timestamptz
);
create index if not exists ambassador_invites_email_idx   on ambassador_invites (email);
create index if not exists ambassador_invites_member_idx  on ambassador_invites (invited_by_member, created_at desc) where invited_by_member is not null;
create index if not exists ambassador_invites_created_idx on ambassador_invites (created_at desc);

-- ---------- referral codes (one per member) ---------------------------------------
create table if not exists member_referral_codes (
  profile_id  uuid primary key references profiles(id) on delete cascade,
  code        text not null unique check (code ~ '^[a-z0-9]{8,16}$'),
  created_at  timestamptz not null default now()
);

-- ---------- opt-outs ----------------------------------------------------------------
create table if not exists ambassador_invite_optouts (
  email       text primary key check (email = lower(email)),
  created_at  timestamptz not null default now()
);

-- ---------- attribution on the application -------------------------------------------
alter table ambassadors add column if not exists invite_id   uuid references ambassador_invites(id) on delete set null;
alter table ambassadors add column if not exists referred_by uuid references profiles(id) on delete set null;
create index if not exists ambassadors_referred_by_idx on ambassadors (referred_by) where referred_by is not null;

-- ---------- grants and row level security (pattern: db/ambassadors.sql) ----------------
alter table ambassador_invites        enable row level security;
alter table member_referral_codes     enable row level security;
alter table ambassador_invite_optouts enable row level security;

grant select, insert, update, delete on ambassador_invites, member_referral_codes, ambassador_invite_optouts to service_role;
revoke all on ambassador_invites, member_referral_codes, ambassador_invite_optouts from anon, authenticated;
