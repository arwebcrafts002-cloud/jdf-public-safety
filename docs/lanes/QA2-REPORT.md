# Lane QA2 report: browser test of the new features on staging

Staging https://jdf-preview.vercel.app (Square sandbox), Playwright 1.x / Chromium headless, 12 Nov 2026 (UTC). Widths 1440 and 390. Screenshots are in `qa-out/` (git-excluded). Scripts: `tests/qa2/donate.mjs`, `pages.mjs`, `menu-scroll.mjs`, `askus.mjs`, `lib.mjs` (run with `npm i playwright` inside `tests/qa2`).

**Real actions taken:** 6 sandbox gifts (one-time $36 and monthly $18 at both widths, K-9 fund, `qa2-test@lajdf.com`, test phone 310-555-0142) and 3 declined-card attempts (4000 0000 0000 0002). Receipt emails to qa2-test@lajdf.com are expected. These write rows to the shared database (donation intents/donations/subscription for qa2-test@lajdf.com); I had no service key (`.env.lane` is absent) so I could not delete them: see TODO. No account created, no other form submitted, `/api/email-subscribe` never called. Each page was visited once; no `/.env` or `/.git` probing.

## Result per item

| # | Item | Result |
|---|---|---|
| 1a | One-time $36, fund K-9, 1440 | **PASS**. Thank-you shows "Amount $36, One-time gift, Fund K-9 explosive detection". `donate-once-1440-*.png` (5-thankyou) |
| 1a | One-time $36, 390 | **PASS**. `donate-once-390-*.png` |
| 1b | Monthly $18, 1440 and 390 | **PASS**. Thank-you shows amount, monthly, fund. `donate-monthly-1440-5-thankyou.png`, `donate-monthly-390-5-thankyou.png` |
| 1c | Declined card, 1440 and 390 | **PASS**. HTTP 402 `card_declined`, message "Your card was declined. Please try another card or contact your bank.", stays on the page. `donate-declined-1440-5-declined.png`, `donate-declined-390-5-declined.png` |
| 1d | CSP report-only | **PASS: zero `Content-Security-Policy-Report-Only` violations** on any page or on the full donate flow including the Square card iframe. Blocked hosts: none. (Header seen on `/donate`: Square CDN, sandbox CDN, pci-connect, Supabase are all allowed.) |
| 2a | Red "Emergency: Call 911" first in the phone menu | **FAIL** (see issue 1). `menu-open-844.png`, `menu-open-667.png`, `menu-scrolled-667.png` |
| 2b | Bottom bar reads Call 911 / Hotline / Donate (390) | **PASS** on all 15 sitemap pages plus /thank-you and /404-test. Hidden at 1440 by design |
| 2c | Bar absent on account, trainings, admin | **PASS** (also absent on /donate) |
| 2d | "Ask us" does not cover amount tiles at 390 | **PASS**. The button is hidden until scroll passes ~1500 px, then sits bottom-right at 329,801 (45x45) below the tiles. `askus.json`, `donate-askus-390-tiles-bottom.png` |
| 3 | All sitemap pages + /merch, /thank-you, /404-test | **PASS**. All 200 (404 for /404-test, branded page with "Call 911 first"). No horizontal overflow, no broken or pending images at either width, one h1 each. /thank-you with no token shows "This page needs the link you were sent after giving." Screenshots `page-<name>-<width>.png` |
| 4 | account.html signed out | **PASS**. Sign in view shown with email and password; "Create account" tab shows name, email, phone, password. Nothing submitted. `account-signin-390.png`, `account-signup-390.png` |
| 5 | Email / other forms | Not touched |

## Console errors, every one

- `/404-test`, both widths: `Failed to load resource: ... 404` (expected: the test URL is meant to 404).
- Declined card runs: `Failed to load resource: ... 402` from POST `/api/square-pay` (expected; Chromium logs any 4xx).
- `/admin` at 1440: one `net::ERR_ABORTED` for `/js/admin-people.js` (aborted when the page navigated/redirected at load; appeared once, not at 390; harmless, noted).
- No `pageerror`, no CSP lines, no other failed requests.

## Ranked issues

**1. (High, a requested feature is not met) The red "Emergency: Call 911" button is last in the phone menu, not first.**
Repro: open any page at 390 wide, tap the hamburger. The list starts with Home and ends with Member Sign In; the red button sits in `.mobile-nav-cta` after the links (`index.html:162-163`, same on every page), at y=772 on an 844 px screen, below the visible panel edge (~737). It appears only after scrolling inside the menu; on a 667 px high phone it is off screen (`menu-open-667.png`). "First in the menu" is therefore not true; it is first only inside the bottom block.
Fix: move `.mobile-911` to the top of `.mobile-nav` (before the Home link) in the shared header, or make the CTA block sticky at the top.

**2. (Medium) Firewall blocks the tester after a short burst.**
Repro: from one IP, 6 sandbox payments plus about 10 page loads within ~15 minutes. The 5th/6th payment POST then returned `403` ("We could not confirm your payment. Before trying again, check your email for a receipt, or call (213) 260-0061."), and then every URL returned `403 Forbidden` with `x-vercel-mitigated: deny` for roughly 20+ minutes. That is the Vercel bot/rate rule working, but a donor behind a shared IP (office, mobile carrier) would get an unhelpful message and the receipt hint is misleading when nothing was charged. Suggest: for a 403 from `/api/square-pay`, show "Too many attempts, try again in a few minutes or call (213) 260-0061", not the "check your email for a receipt" text.

**3. (Low) On the declined path the 403 case reuses the "unconfirmed payment" wording.** Same as 2; the normal decline wording is good.

**4. (Low, info) Ask us shows as a 45 px circle at 390 and only after scrolling on /donate**; it has no visible "Ask us" label on phones. Fine, just noting for the "Ask us" check.

## Could not verify
- Receipt emails actually arriving, and the Founders seat / database rows (no access).
- That Square sandbox recorded the fund on the order line item (no Square dashboard access).
- A monthly gift creating a Square subscription (only the thank-you page was observable).
- CSP behaviour in real mobile Safari; only Chromium was used.

## ORCHESTRATOR TODO
- Delete or keep the test rows for `qa2-test@lajdf.com` in the shared database (donation intents, donations, subscription, any `donors` row) and cancel the sandbox monthly subscription.
- Fix issue 1 in the shared header.
