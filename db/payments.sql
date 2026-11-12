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

-- Lane AD: how the donor paid, in words, stored when the payment is confirmed (api/square-webhook.js, tools/square-import.mjs).
-- payment_label is what the receipt and the staff screens print, e.g. 'Visa ending 4242', 'Apple Pay (Visa ending 4242)',
-- 'Cash App Pay', 'Bank transfer (Chase checking ending 6789)'. card_last4 and card_brand are the same facts for filtering.
-- ALTER only; existing table policies cover new columns. The code reads and writes these columns only when they exist,
-- so applying this file late loses nothing: run 'node tools/square-import.mjs ... --backfill-methods --write' afterwards.
alter table donations add column if not exists payment_label text;
alter table donations add column if not exists card_last4    text;
alter table donations add column if not exists card_brand    text;
