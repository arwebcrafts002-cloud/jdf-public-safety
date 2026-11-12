# Lane Z report: white backgrounds everywhere

## What changed
- `css/site-shell.css` (loaded last on every public page): header and footer are now light (white header, navy text, shield, thin gold hairline; #f7f8fb footer; white dropdowns and mobile drawer; 911 text link in red). A new "LANE Z" layer at the end turns every formerly dark surface light: `.x-dark` sections (#f7f8fb or white, navy text), "how we protect" tabs and panel, threat numbers, mission/vision/values cards, comparison table "JDF" row, home seam and adds, subpage heroes (white wash over the photo, photo shows on the right, text on the left, no text shadows), Founders banner, Founders hero/tiers/wall/seats, Donate hero, thank-you band, home donate row, sticky mobile give bar, chat label.
- 911 band: white band, red left edge, red heading and red outlined call button (no red fill). Same for the "911 comes first" strip on home.
- Radar map: light map (#f3f6fb), navy labels and markers, gold zone and gold sweep kept.
- Gold text on white now uses #b45309 (`--gold` token set in the layer); gold buttons use dark text (#1a1205) because white on gold is below AA.
- Inline `style="color:#fff"` headings in page bodies (operational-procedures, operational-models, technology, community-network) are overridden from CSS, so no HTML page was touched.
- `css/staff-app.css`: white sidebar, navy text, gold active marker, light toast and mobile menu button, gold primary button, chart bars in shield blue (#12307a) instead of near black.
- `css/member-app.css`: white top bar and gate bar, white phone tab bar, light sign-in image overlay (text on a white wash), gold primary button, light date tile and founder note, 911 link is outlined red.
- `emails/*.html` (28) and `api/_lib/templates.js` (rebuilt): white header with the shield and a gold rule; navy button cells became gold with navy text. `tools/build_emails.py` header updated to match.
- `api/_lib/receipt-pdf.js` (colors only): white header, navy name, gold-dark tagline, thin gold rule; shield flattened onto white.
- `tests/z/white.test.mjs` (7 offline checks), `tests/z/shots.mjs` (screenshot script), screenshots in `docs/lanes/white-shots/`.

## Tests
- `node tests/d/pages.test.mjs`: pass. `node tests/b/email.test.mjs`: 677 passed.
- Full glob (`node --test tests/*/*.test.mjs tests/g/*.mjs tests/i/*.mjs tests/y/*.mjs tests/v/*.test.mjs tests/j/*.test.mjs`): 319 pass, 0 fail (with `PLAYWRIGHT_CORE` set; without it `tests/y/shots.mjs` fails because it needs playwright, as before).
- Assertion changed on purpose: `tests/j/emails.test.mjs` "one clear action" now expects the button cell `bgcolor="#e59a0e"` (was `#0b1329`).
- Screenshots at 1440 and 390 of home, about, donate, founders, report-concern, staff dashboard (demo), member home (demo), receipt email, receipt PDF page 1. No horizontal overflow on any. A scripted contrast scan of the public pages found no text under 4.5:1 except items on gradients the scanner cannot read (checked by eye).

## Not verified / judgment calls
- Other public pages (programs, training, merch, contact, etc.) were scanned for contrast at 1440 but not eyeballed in full; admin sub-pages (people, donations, classes, email, settings) and the signed-out member gate were not screenshotted.
- Emails keep their existing `prefers-color-scheme: dark` block (an existing test requires it), so a client in dark mode can still render them dark. Default is white. Say if you want that block removed.
- Small navy pieces remain where they are controls, not backgrounds: `.btn.navy`, `.btn.primary` on portal pages. Donate toggle and step markers were made light/gold.
- Real email rendering in Gmail/Outlook was not tested (no Resend keys). Email screenshots load the shield from the local server.
- Hero photos are now washed with white, so some are faint on the left; a crop that puts the subject on the right would look better per image.

## ORCHESTRATOR TODO
- `css/site-shell.css` is linked with `?v=2` on every page; bump the version string (via `tools/apply-shell.py`) if you want caches busted on deploy. I did not change vercel.json or any page head.
- Run `python3 tools/apply-shell.py --check` after merge to confirm the shell markup is unchanged (I changed only CSS and the build_emails header).
