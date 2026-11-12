# Lane L report: premium design pass on the giving pages

Design read: trust-first checkout for neighbors and donors, calm and restrained, navy/gold/white, Outfit + Inter, original shield logo. Dials roughly 4 / 3 / 4 (variance / motion / density). One radius scale (12px controls, 20px cards).

## Files changed
- `donate.html` (body only), `thank-you.html` (body only), `merch.html`, `founders.html`, `404.html` (bodies only; header, footer and head byte-identical to HEAD, checked)
- `css/donate.css` (checkout, thank-you and 404 styles), `css/founders.css` (founders and merch refinements; no giving.css needed)
- `tests/l/shots.mjs`, `tests/l/package.json` (screenshot script; node_modules is git-ignored and was removed), `docs/lanes/page-shots/*.png` (10 shots), this report

## What changed
- Donate: labeled 3-step progress (Gift, Details, Review); once/monthly toggle; six amounts now a clean 3x2 grid (2 columns on mobile); selected amount is a calm gold ring instead of a pulsing navy block; quiet impact line; custom select arrow; navy-on-gold primary button (contrast fix, was white on gold); review summary as a receipt; trust block at the foot of the card (Secure payment by Square, 501(c)(3) tax-deductible, EIN 42-2805708) and the 911 note with a tel:911 link. Side column is now light and sticky on desktop. Inline styles moved into classes.
- Every id, name, data attribute and class that `js/donate.js` and `js/square-pay.js` use is unchanged; the steps spans only gained inner text. No JS touched.
- Thank-you: confirmation card with receipt-on-the-way and EIN, "What your gift does" (patrol, K-9, dispatch, $90 per deployed hour: all from existing site copy), share by email or text (plain mailto/sms links, nothing is sent by us), Founders next step band, 911 line. Hidden seat row no longer shows an empty "Founders Club" line.
- Founders: added the Founders Wall plaque item (coin, pin, plaque; "No. 07" and "YOUR NAME HERE" are labeled examples, no invented people). Removed looping motion (gold text shimmer, rotating border, seat sheen, floating items); fewer eyebrows; softer cards; dark text on the gold founder button.
- Merch: Coming soon only, no prices, no checkout; four items in one row (2x2 on tablet); original shield beside the hero; shirt and patch text no longer overflow the mock-ups; repeated "Not available yet." removed (the Coming soon tag says it).
- 404: large 404 numeral, quiet layout; 911 band still first.

## Decision to flag
- Removed the "Voices from the neighborhood" section from donate.html. It was three empty "Video coming soon" placeholder cards with descriptive captions ("A rabbi in Zone 1", etc.) that read as unfinished and implied people that do not exist yet. Restore from git (commit 3b31599) when real videos exist. The same placeholders on community-network.html are untouched (a test pins them).

## Tested
- `node tests/d/pages.test.mjs`: all pass. `node --test tests/i/*.mjs tests/h/*.mjs`: 39 pass, 0 fail (includes the donate browser test). `node --test tests/g/*.mjs`: 46 pass (merch/founders/404 checks).
- Playwright with system Chrome against a local `python3 -m http.server`: every page at 1440 and 390, plus donate step 3. Checked for horizontal overflow (none after fixing the mobile grid collapse) and looked at each screenshot. Thank-you was shot with `/api/square-pay` mocked to return a paid gift; the not-found state was also seen.
- No em dashes in any page or CSS I touched.

## Could not verify
- Real Square card box styling (the Square SDK is blocked in the test browser, so step 3 shows the fallback notice; the `.d-card-box` wrapper is styled but not seen with the live iframe).
- Real device Safari, and real Founders seat counts (js/founders.js ran offline, all 20 open).
- Shots in docs/lanes/page-shots are cropped to 3600px tall for size; scroll-reveal states were forced on for capture.

## Open questions
- "Larger gifts can fund a specific piece of equipment or program." (sponsor card lead) is my wording of the existing sponsor list; confirm.
- Is "Tell a neighbor" share by text/email wanted on the thank-you page? Easy to drop.

## ORCHESTRATOR TODO
None. No vercel.json, env or shared header/footer changes.
