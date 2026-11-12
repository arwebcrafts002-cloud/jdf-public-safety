-- JDF Public Safety: lane AB, "cover the fee" and bank transfers (ACH).
-- ALTER only. No new tables, so grants and RLS are unchanged (existing table policies cover new columns).
-- Safe to run more than once. Apply BEFORE deploying lane AB code; the code tolerates the columns being
-- missing (a gift is stored without them) but a donor who ticked "cover the fee" would then be charged
-- only the gift, so apply this file first.
--
-- donation_intents.amount_cents is the GIFT (what JDF should receive). The card or bank account is charged
-- amount_cents + fee_cents when fee_covered is true. donations.amount_cents is what Square actually took
-- (gift + fee), and fee_cents says how much of it covers processing.

alter table donation_intents add column if not exists fee_covered boolean not null default false;
alter table donation_intents add column if not exists fee_cents   integer not null default 0;
alter table donations        add column if not exists fee_covered boolean not null default false;
alter table donations        add column if not exists fee_cents   integer not null default 0;
-- 'card' | 'ach' | 'wallet' | 'cashapp'. Set by api/square-pay.js from the token type, not from the browser.
alter table donations        add column if not exists payment_method text;

do $$ begin
  alter table donation_intents add constraint donation_intents_fee_cents_check check (fee_cents >= 0 and (fee_covered or fee_cents = 0));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table donations add constraint donations_fee_cents_check check (fee_cents >= 0 and (fee_covered or fee_cents = 0));
exception when duplicate_object then null; end $$;
