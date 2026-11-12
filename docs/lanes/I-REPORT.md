# Lane I report: fixes for the QA findings

Branch `lane/i`. Every finding was re-checked against the current code first. Nothing was applied to the database or to any live service.

## Files changed
`api/square-pay.js`, `js/square-pay.js`, `api/square-webhook.js`, `api/intake.js`, `api/email-subscribe.js`, `vercel.json` (headers only), `db/training.sql`, `db/founders.sql`, `db/grants.sql`, `css/motion.css`, `js/motion.js`, `js/widget.js`, `css/widget.css`, `404.html` (new), `images/*` (re-encoded in place), `tools/optimize-images.py` (new), `tools/square-import.mjs` (filter only), `tests/i/qa-fixes.test.mjs` (new), `docs/lanes/I-header.md` (new), this report.

## What was done, per finding
- **H2** `api/square-pay.js`: refuses any `Content-Type` other than `application/json` (415) and any `Origin` not in https://www.lajdf.com, https://lajdf.com, https://jdf-preview.vercel.app, or http://localhost / 127.0.0.1 (403). On Vercel (`VERCEL` is set) a missing Origin or Content-Type is also refused, because a browser always sends both; off Vercel they may be absent so the existing offline tests keep working. `verificationToken` is passed to Square on the payment (one-time) and on the saved card (monthly). `js/square-pay.js`: `pay()` calls `payments.verifyBuyer()` (intent CHARGE, or STORE for monthly) and sends the token. If verification is unavailable or fails, no payment is sent. $1 minimum untouched.
- **H3** `api/square-webhook.js`: new `isOurPayment()`. A payment is skipped (logged, nothing stored, no receipt, no donor created) if `SQUARE_LOCATION_ID` is unset, or the payment's `location_id` differs. A payment with the right location is stored only if (a) we already hold its row, (b) `reference_id` is one of our donation intents, (c) its Square customer has one of our subscriptions, or (d) it is the hosted donation link: buyer email and amount match a recent unmatched intent (the existing 6 hour rule). `onRefund` already ignores payments with no stored donation. `tools/square-import.mjs`: reads only the configured location (Square filters by `location_id`); with `--write` and no `SQUARE_LOCATION_ID` it now stops unless `--all-locations` is given.
- **M1** Refund state and total are derived from `payment.refunded_money` on every payment event; `refunded_cents` never decreases; a plain later event cannot reopen a refund (FINAL statuses kept). `onRefund` uses the payment's total, and when it cannot be read falls back to the largest figure known, so partial refunds no longer overwrite each other.
- **M3** `api/intake.js` and `api/email-subscribe.js` use the same JSON-only and Origin check. `api/email-confirm.js` and `api/email-unsubscribe.js` are NOT changed on purpose: they are GET links opened from an email (no Origin) and the unsubscribe POST is the mail-client one-click (RFC 8058, form body, no Origin). Requiring JSON would break unsubscribing. The token is their credential.
- **M5** `vercel.json`: `Content-Security-Policy-Report-Only` (the report's value with Square, Supabase, Google Fonts; Sentry host dropped because nothing uses it; `upgrade-insecure-requests` dropped because it is ignored in report-only) and `Permissions-Policy: camera=(), microphone=(), geolocation=()`. Nothing else in the file changed.
- **L5** `db/training.sql`: coming back from a cancel no longer clears `notified_at` (no repeat emails), and at most 3 sign-ups per member per session (`signup_count`; the 4th raises `too_many_attempts`).
- **L6** `db/founders.sql`: `grant execute on function founders_taken() to anon, authenticated, service_role`.
- **L7** `db/founders.sql`: a refund does not free a seat. New staff-only functions `founder_seats_to_review()` (lists fully refunded gifts that still hold a seat) and `release_founder_seat(p_donation)` (frees the seat only if the gift is refunded). Both call `is_staff()`.
- **L8** `db/grants.sql`: `authenticated` gets `select` only on the six tables (writes are revoked). I checked `js/*.js`: the browser only selects and calls RPCs; staff writes go through `api/admin-tools.js` with the service key.
- **L12** reduced-motion block now has `.x-fund i::after { transition: none; transform: none; }` (and the sticky bar slide).
- **L14** no sticky bar when `body[data-portal]` is set.
- **L17** `css/widget.css`: "Ask us" sits at 86 px only on pages that have the sticky bar (`body.has-sticky`, set by motion.js); otherwise 20 px. `js/widget.js` hides the button on phones while the donate form (`#give`) is on screen.
- **M2** sticky bar on phones: "Call 911 | Hotline | Donate" on every page that has it (not donate, not member/staff pages). Header change prepared in `docs/lanes/I-header.md` (red `tel:911` button first in the mobile menu); its style is already in `css/motion.css`. Not applied to any page.
- **L19** `404.html`: header, footer and 911 band copied from `index.html`, hotline, links home and to `/donate`. All paths start with `/` so it works at any depth.
- **L10** `tools/optimize-images.py` (Pillow) written and run. 24 JPEGs plus og-share: **14.5 MB to 3.1 MB**, each at most 1600 px wide, quality 75. The shield logo is now 168 px, 256-colour PNG, **300 KB to 13 KB**, written to all seven identical copies (all are still on disk). Re-running changes nothing.
  - **Unreferenced byte-identical copies** (no page, email or script mentions them): `images/jdf-badge-new.png`, `images/jdf-logo-badge.png`, `images/jdf-shield-logo.png`, `images/jdf-shield-official.png`. Referenced and kept: `jdf-official-badge.png` (26 files), `logo.png` (32), `jdf-badge.png` (3 favicons). I deleted none; the four can be removed.

### Already fixed, skipped
- M9 (`images/og-share.jpg` missing from the repo): the file is now in the repo (I re-encoded it, 61 KB to 41 KB). Production still needs a deploy.
- H1 and M8 (training address window, waitlist email) are lane C/H work and were not in this brief.

## Tests
`node --test tests/i/qa-fixes.test.mjs`: 15 pass. Existing suites all still pass: `tests/a/offline`, `tests/f/receipts`, `tests/c/*`, `tests/g/*`, `tests/h/*` (149 plus 15 new), `node tests/b/email.test.mjs` (716), `node tests/d/pages.test.mjs`. `node --check` on every touched JS file.
The new tests cover: guard (origins, content types, Vercel strict mode); intake, square-pay and email-subscribe refusals; the verification token reaching Square and the $1 minimum; webhook other-location, not-ours and ours (reference_id, hosted by email and amount, known customer); refund not undone by later events, total from `refunded_money`, partials; vercel.json headers; SQL strings; motion/widget/CSS; 404 page; image sizes.

## Could not verify
- The browser half of `verifyBuyer()` (needs Square's iframe in a real browser; the sandbox card form). Details sent: amount, `USD`, intent, and a billing contact read from the `first_name`, `last_name` and `email` fields on the donate form, falling back to "Donor" if empty. Please test on staging with a 3-D Secure test card.
- The hosted checkout detection is the email and amount heuristic. Square's payment-link order is not recognised by id. If a hosted payment arrives without a buyer email it is skipped (logged) rather than receipted. Check the first real hosted gift.
- SQL was not run anywhere (rules). Syntax was read by eye, not parsed by Postgres.
- Sticky bar, widget position and 404 page were not screenshotted (no browser run).
- The CSP was not checked in a browser. It is report-only: check the console on every page, then rename the header.

## ORCHESTRATOR TODO
1. **Apply SQL**, in order: `db/training.sql`, `db/founders.sql`, `db/grants.sql` (all re-runnable). New: `registrations.signup_count`, the changed `register_for_session`, `founders_taken` grant, `founder_seats_to_review()`, `release_founder_seat()`, narrowed grants. Run lane C's `tools/portal-rls-test.mjs` afterwards to confirm members can still read and register.
2. **Apply the header change** in `docs/lanes/I-header.md` to every page.
3. **Staff screen for L7**: someone with `js/admin*.js` should call `rpc('founder_seats_to_review')` and `rpc('release_founder_seat', { p_donation })` behind a confirm button. No UI was added (not my files).
4. **portal.js** should show a plain message for the error `too_many_attempts` ("Please contact JDF to join this class"). Lane C owns it.
5. **Vercel firewall** (unchanged from the QA report, still needed): rate limits on `/api/square-pay` (5 per 10 min per IP) and `/api/intake` (10 per min), bypass for `/api/square-webhook`. The origin and content-type checks do not stop a script that sends the right headers.
6. Optionally pass `billing: { givenName, familyName, email }` and `frequency` into `JDFSquare.pay()` from `js/donate.js`; today they are read from the form fields.
7. Delete the four unreferenced logo copies listed above if you agree.

## Open questions
- Online minimum: kept at $1 as told. A higher minimum (David) would make card testing less attractive.
- Founders seat after a refund: implemented as a staff action; David's policy (L7) is still open.
