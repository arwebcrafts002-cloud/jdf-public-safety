# Lane Q report: varied gift options and funds

## Files changed
- `db/funds.sql`: new funds `classes`, `fuel`, `team`, `dispatch` (existing kept); new `gift_presets` table (amount_cents, label, sub, fund, impact, sort, active) seeded with the six tiles; RLS, anon read of active rows, staff-only write, explicit grants. Not applied. I added an `impact` column (the sentence under the tiles) beyond the brief's column list.
- `api/donation-settings.js`: returns `presets` (dollars, cleaned, staff order); built-in defaults if the table is missing or empty; new funds added to defaults.
- `donate.html` (body only): six tiles now carry `data-fund` / `data-impact`: $18 Chai, $36 Double chai, $180 Patrol hours, $618 Sponsor a community class, $1,800 Keep a patrol truck on the road, $3,600 Support our team. All ids and the 3-step flow are unchanged.
- `js/donate.js`: tiles render from presets (fallback is the HTML); clicking a tile sets amount AND the fund select; impact line describes the tile. The patrol hours line and "$90" appear only when the fund is patrol. If the donor changes the fund away from the tile's fund, the line follows the fund. The default tile ($180) selects the Patrol fund on load unless the donor or the address chose a fund.
- `css/donate.css`: tile caption wraps nicely.
- `tests/q/presets.test.mjs` (offline, node:test) and `tests/q/browser.mjs` (opt-in, headless Chrome); `docs/lanes/donate-shots/donate-1440.png`, `donate-390.png`.

## Tested
- `node --test tests/h/*.mjs tests/i/*.mjs tests/a/*.test.mjs`: 59 pass. `node --test tests/q/*.mjs`: 7 pass. `node tests/q/browser.mjs`: all pass (tile clicks set fund and line, fund change, settings down fallback).
- `node --check` on touched JS. No em dashes, no new cost claims.
- Screenshots: Playwright is not installed here, so I used headless Chrome. Chrome will not go below 500px, so the 390 shot is a 390px-wide frame.

## Could not verify
- The SQL was not run (rules). The live `gift_presets` read is untested; the API falls back to defaults if the table is absent.
- With the funds list not loaded (settings endpoint down) a tile cannot set its fund, so the donor sees a generic line. The gift is still safe (fund general).

## ORCHESTRATOR TODO
- Apply `db/funds.sql`.
- Staff "Gift buttons" panel NOT built: `js/staff-app.js` only routes; the Settings view lives in `js/admin-settings.js` (not mine) and `api/admin-tools.js` would need a gift_presets get/save action. Staff can edit the table in Supabase meanwhile.
- The patrol tile mentions an hours figure only from the existing $90 line; David should approve the new wording for tiles and funds.

## Open questions
- Should $18 and $36 default to a specific fund? I chose "Where it is needed most".
