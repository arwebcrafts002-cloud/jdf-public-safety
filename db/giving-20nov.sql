-- Giving changes from the 20 Nov call (D6, D7). Idempotent. Run after db/funds.sql, db/founders.sql, db/founders-reserved.sql.
-- Impact lines use the published cost of about $90 per deployed patrol hour.

-- 1. Presets: retire the $18 and $36 tiles, upsert the seven new ones, sorted ascending.
-- Existing active rows at the new amounts are updated in place; missing ones are inserted.
-- (3600 cents was the old "Double chai" and 360000 the old "Support our team"; the unique index is on active amounts.)
with v(amount_cents, label, sub, fund, impact, sort) as (values
  (18000,   'Two hours of armed patrol',    null::text, 'patrol',  'About 2 hours of armed patrol, at about $90 per deployed patrol hour.', 10),
  (36000,   'Four hours of armed patrol',   null,       'patrol',  'About 4 hours of armed patrol, at about $90 per deployed patrol hour.', 20),
  (61800,   'Sponsor a self-defense class', null,       'classes', 'Sponsors a self-defense class for neighbors.', 30),
  (180000,  'Twenty hours of armed patrol', null,       'patrol',  'About 20 hours of armed patrol, at about $90 per deployed patrol hour.', 40),
  (360000,  'Forty hours of armed patrol',  null,       'patrol',  'About 40 hours of armed patrol, at about $90 per deployed patrol hour.', 50),
  (1800000, 'Claim a Founders Club seat',   null,       'patrol',  'A Founders Club seat, about 200 hours of armed patrol at about $90 per deployed patrol hour.', 60),
  (5200000, 'A patrol unit for a season',   null,       'patrol',  'About 575 hours of armed patrol, roughly a patrol unit for a season, at about $90 per deployed patrol hour.', 70)
), upd as (
  update gift_presets g set label = v.label, sub = v.sub, fund = v.fund, impact = v.impact, sort = v.sort, active = true
    from v where g.amount_cents = v.amount_cents and g.active
  returning g.amount_cents
)
insert into gift_presets (amount_cents, label, sub, fund, impact, sort, active)
select v.amount_cents, v.label, v.sub, v.fund, v.impact, v.sort, true from v
 where v.amount_cents not in (select amount_cents from upd)
   and not exists (select 1 from gift_presets g where g.amount_cents = v.amount_cents and g.active);

-- Any other active preset (old amounts) is retired so only the seven remain.
update gift_presets set active = false
 where active and amount_cents not in (18000, 36000, 61800, 180000, 360000, 1800000, 5200000);

-- 2. Founders Club level: $18,000. Other levels are unchanged.
update giving_levels set min_cents = 1800000 where slug = 'founder';

-- 3. Settings: founder minimum $18,000; online maximum raised to $100,000 so the $52,000 gift is accepted.
update donation_settings set founder_min_cents = 1800000, max_cents = 10000000, updated_at = now() where id;
