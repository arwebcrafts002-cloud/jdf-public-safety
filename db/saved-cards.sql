-- Lane AF: saved payment methods for signed-in donors (one-tap giving).
-- Run once in the Supabase SQL editor (the orchestrator applies it). Safe to run again.
--
-- Square holds the card. This table keeps only a POINTER to it and the display facts Square already shows on a
-- receipt: brand, last four, expiry month and year. Never a card number, never a CVV, never a token.
--
--   profile_id          the member (profiles.id = auth user id) who owns the card
--   square_customer_id  the Square customer the card is stored under (its email must equal the member's email)
--   square_card_id      Square's card id (ccof:...), the "source_id" for a one-tap charge
--   disabled_at         set when the member removes the card (Square is told first); the row stays for the record

create table if not exists member_payment_methods (
  id                 uuid primary key default gen_random_uuid(),
  profile_id         uuid not null references profiles(id) on delete cascade,
  square_customer_id text not null,
  square_card_id     text not null unique,
  brand              text,
  last4              text check (last4 is null or last4 ~ '^[0-9]{4}$'),
  exp_month          int  check (exp_month is null or exp_month between 1 and 12),
  exp_year           int  check (exp_year is null or exp_year between 2000 and 2200),
  created_at         timestamptz not null default now(),
  disabled_at        timestamptz
);

create index if not exists member_payment_methods_profile_idx on member_payment_methods (profile_id) where disabled_at is null;

alter table member_payment_methods enable row level security;

-- A member reads only their own rows. There is no insert, update or delete policy and no such grant: every write
-- goes through api/donor-cards.js and api/square-pay.js with the secret key, after the sign-in token is checked.
drop policy if exists member_payment_methods_read_own on member_payment_methods;
create policy member_payment_methods_read_own on member_payment_methods
  for select to authenticated using (profile_id = auth.uid());

-- ---- Explicit grants (tables are not auto-exposed; pattern of db/grants.sql) ----
grant all on member_payment_methods to service_role;
revoke all on member_payment_methods from anon;
revoke insert, update, delete, truncate on member_payment_methods from authenticated;
grant select on member_payment_methods to authenticated;
