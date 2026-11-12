# Lane T report

## Files changed
donate.html (body), founders.html (body), training.html (body), merch.html (body), account.html (signed-out body), js/founders.js, css/founders.css, css/donate.css, js/portal.js (6 lines, see below), tests/t/static.test.mjs, tests/t/shots.mjs, tests/g/static.test.mjs (two content checks updated), docs/lanes/giving-shots/*.png, this report.

## What changed
1. **One source of amounts.** Donate buttons were already driven by `/api/donation-settings` presets. "Sponsor a named capability" is now a compact list inside a small "Larger gifts" card, visually secondary. Founders no longer carries five level tiles: only the founder level, whose amount and claim link are filled from `giving_levels` (via `levels` in `/api/donation-settings`; $3,600 is only the fallback). Other gifts are pointed to the Donate page.
2. **Founders.** The 20 shields and 20 plaques are gone. One line "N of 20 seats taken" with a single row of 20 small marks (live count from the API), one founder-level section (coin, pin, Founders Wall plaque, briefing), and one wall line: "Names appear here with each founder's permission." The coin/pin/plaque mock-up art was removed too (audit item 23).
3. **Training.** Before the login wall: three steps, the four class types, "Dates are posted for approved members", and "Create an account" (account.html#signup) plus "Already a member? Sign in". All "Sign Up for Training" buttons now point to account.html#signup. FAQ answer about signing up updated. No public schedule endpoint exists, so none is shown and none was created.
4. **Merch.** "Tell me when merch is available": inline form posting `{email, page:'merch', company}` to `/api/email-subscribe` (double opt-in handled by that endpoint). Donate remains the secondary button.
5. **Account.** "New here? Create an account" under the sign-in form. `js/portal.js` `account()` got a small handler so that link and `account.html#signup` open the Create account tab.

## Tests
- `node --test tests/t/*.test.mjs tests/q/*.test.mjs tests/g/*.mjs tests/i/*.mjs tests/h/*.mjs`: 98 pass, 0 fail. `node tests/d/pages.test.mjs`: passes. `node --check` on js/founders.js and js/portal.js.
- Content checks changed on purpose, both in tests/g/static.test.mjs: merch test now allows exactly one form (the notify form) and one script; founders test reads the new single founder-level section instead of the five tiles.
- Screenshots (`node tests/t/shots.mjs`, headless Chrome, local server, stub API with 6 of 20 taken) at 1440 and 390 are in docs/lanes/giving-shots/.

## Could not verify
- The 390 px shots are clipped on the right: headless Chrome will not go below a minimum window width, so they show a wider layout cropped, not true mobile. Check on a real phone or with device emulation.
- Motion reveals show mid-animation in some shots (faded text on training); that is a capture timing artifact.
- The notify form was not submitted against a live endpoint (no Resend keys, no live calls).
- The #signup tab switch was not exercised in a browser (Supabase not available locally).

## Open questions / ORCHESTRATOR TODO
- **support.html** (not mine) still shows a different list ($18, $90, $360, "$90 patrol hour") and duplicates the Donate FAQ (audit 24). Needs its own lane: link to Donate instead of repeating amounts.
- Founders FAQ "Can a monthly donor become a founder?" says yes, but the shared defaults say monthly pledges do not take a seat. Left unchanged; Brandon to decide.
- Founders Wall shows no names: there is no public endpoint for permissioned names. Add one later (names with consent only).
