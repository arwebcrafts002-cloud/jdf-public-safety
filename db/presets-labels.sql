-- Gift preset labels (lane teams, 19 Nov 2026, Brandon): fewer "hours of patrol" lines, varied across what JDF does.
-- "Helps fund" wording, so no new cost claims; the only figure is the published $60 per deployed patrol hour.
-- Idempotent: updates the label, impact line and fund of the ACTIVE preset at each amount. Adds nothing, removes nothing.
-- Run after db/funds.sql and db/giving-20nov.sql. Same text as DEFAULTS.presets in api/donation-settings.js.
with v(amount_cents, label, fund, impact) as (values
  (18000, 'Three hours of armed patrol', 'patrol', 'About 3 hours of armed patrol, at about $60 per deployed patrol hour.'),
  (36000, 'Helps keep 24/7 dispatch answering', 'dispatch', 'Helps keep our 24/7 dispatch line answering, with immediate escalation to 911.'),
  (61800, 'Sponsor a self-defense class', 'classes', 'Sponsors a self-defense class for neighbors.'),
  (180000, 'Helps equip a patrol unit', 'vehicles', 'Helps equip a patrol unit: radios, gear and first aid.'),
  (360000, 'Helps fund K-9 explosive detection sweeps', 'k9', 'Helps fund certified K-9 explosive detection sweeps for schools, synagogues and community events.'),
  (1800000, 'Claim a Founders Club seat', 'patrol', 'A numbered Founders Club seat, one of eighteen.'),
  (5200000, 'Sponsors a patrol unit for a season', 'patrol', 'Sponsors a patrol unit for a season, about 865 hours of armed patrol.')
)
update gift_presets g
   set label = v.label, fund = v.fund, impact = v.impact
  from v
 where g.amount_cents = v.amount_cents
   and g.active
   and (g.label is distinct from v.label or g.fund is distinct from v.fund or g.impact is distinct from v.impact);
