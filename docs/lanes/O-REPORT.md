# Lane O report: the member and donor account is its own app

Brandon, 12 Nov: "The taskbar changes when they actually log in... log out returns them back to the normal site." Built as asked. Nothing was deployed, pushed or sent, and no live service was contacted (this worktree has no `.env.lane`, so there were no test credentials to use; every check ran offline or against a local static server in demo mode).

Design read (from Brandon's two design skills): a signed-in app for members and donors of a community-safety nonprofit, many of them older and not technical, so trust-first, calm and plain. JDF navy app bar with the ORIGINAL shield (`images/jdf-official-badge.png`) at 36 px, light cool-grey work area, white cards, one accent (JDF gold, used for the active tab, focus rings and highlights; gold text is `#b45309` so it passes contrast on white). Outfit for headings and figures, Inter for text (both already loaded). Primary buttons are navy, not gold, because white on gold fails contrast. One shape rule: cards 14 px, controls 10 px, status pills round. Motion: a short fade when a section opens, nothing loops, off under reduced motion. No em or en dashes anywhere.

## What it does

**Signed out** (`account.html`): a minimal bar (shield, "JDF Public Safety", Back to site, red Call 911), a split screen with the community-outreach photo and "Sign in to your JDF account." on the left, the sign-in / create-account card on the right, and a footer line "In an emergency, call 911 first." On a phone the photo becomes a short banner above the form. Sign in, create account, forgot password and choose-a-new-password all work as before. Signing in now opens the app in place instead of reloading.

**Signed in**: the public header, footer, sticky bar and help widget are not on the page at all (their scripts are not loaded). Instead:
- App bar: shield, "JDF Members", Home, Classes, My giving, Profile; right side the member's name, "Back to site" (index.html) and "Sign out" (ends the session and goes to index.html). On phones (860 px and below) the four sections move to a fixed bottom tab bar and the top bar keeps Back to site and Sign out; Profile also has both buttons.
- Sections switch by the address hash: `#home`, `#classes`, `#giving`, `#profile`. Every section has its own link, Back works, and the heading takes focus for screen readers.
- **Home**: "Welcome, Dana", the approval status (Approved member / Waiting for approval / Classes not available), the next class with its seat status (Seat confirmed / On the waitlist) and when the location appears, a giving card (given this year, monthly gift, all time, Founders seat if any), and four shortcuts. Home never prints a class address; it says the location is in Classes.
- **Classes** (was `trainings.html`): the approval banner for pending accounts, My registrations (each upcoming seat or waitlist place, its location or when it will appear, cancel / leave the waitlist), then the full schedule with register / join waitlist. The gated rule is unchanged: the page draws a venue only from what `session_locations` returns, and the database returns it only to an approved member with a confirmed seat inside the reveal window. A session the member holds a seat in shows its location once, under My registrations, not twice. Staff see the Staff tools link as before.
- **My giving**: lane G's section restyled: this year / all time / monthly figures, Founders seat, monthly gift management (change amount, pause, resume, cancel, with the same confirmations and messages), gifts with a receipt per gift, year-end statement by year, and the receipt / statement viewer with Print.
- **Profile**: full name and mobile phone (saved through the existing `update_my_profile()`), email shown read-only (it is the sign-in address and what gifts are matched to; change by writing to info@lajdf.com), Email and alerts (Newsletter, Safety alerts by text), and Change password (the current password is checked first).
- `trainings.html` now only forwards to `account.html#classes`, so every old link works (emails' `schedule_url` and `cancel_url`, the staff pages' "Back to the schedule", bookmarks). If the address carries an email sign-in link (`#access_token=...`, `?code=...`, an error), it is passed on untouched and the app opens Classes after reading it.
- A 911 line is in the footer in both states, and on the forwarding page.

## Files changed

- `account.html`: rewritten. Sign-in screen plus the app shell; keeps every id `js/portal.js` uses (all lane G `g-*` ids, `p-signin`, `p-signup`, `p-newpw`, `p-sessions`, `p-status`, `p-msg`, `p-admin-link`, ...). Loads `style.css`, `portal.css`, `member-app.css`; scripts: Supabase client, `config.js`, `member-app.js`, `portal.js`.
- `trainings.html`: rewritten as a forwarder (script, plus a `<noscript>` refresh).
- `js/portal.js`: same sign-in, classes and giving behaviour, new markup. Changes: the old trainings page code is now `classes()` inside the app; new `settings()` for Profile; one `api()` helper that fetches the CURRENT token for every `/api` call (it used to capture the token at page load, which would fail on a page left open past the token's hour); sign-up confirmation returns to `/account.html` (was `/trainings.html`, which still works); "upcoming registrations" now counts only seats in sessions still on the schedule (it used to count old seats too); an old cached `trainings.html` that still runs this file forwards to `#classes`.
- `js/member-app.js` (new): the shell (sections, nav state, Home drawn from what portal.js reports) and the demo mode.
- `css/member-app.css` (new): everything scoped to `.m-body`, so the staff pages that share `portal.css` are untouched. `css/portal.css` itself is unchanged.
- `api/donor-preferences.js` (new): the Email and alerts box. See below.
- `tests/o/app.test.mjs`, `tests/o/preferences.test.mjs` (offline), `tests/o/shots.mjs` (browser), `tests/o/serve.mjs` (local static server).
- `tests/d/pages.test.mjs`: shell exclusion only. `account` and `trainings` were never in its `PAGES` list; I made that explicit with an `APP_PAGES` constant, a comment, and one check that they stay out.
- `docs/lanes/member-shots/` (8 screenshots), this report.

`api/donor-giving.js` and `api/donor-subscription.js` are unchanged.

### `/api/donor-preferences`

`{ action: 'get' }` or `{ action: 'set', newsletter?, alerts? }` with the member's token. Same checks as lane G's donor endpoints: valid token, CONFIRMED email, and only rows whose email is exactly that address (ilike wildcards re-checked in JavaScript). No new table or column:
- Newsletter = the person's `subscribers` row. Off sets `status 'unsubscribed'` and `unsubscribed_at`, exactly like the unsubscribe link. On sets `confirmed`, or creates a confirmed row with its own unsubscribe token. No confirmation email is sent, because the account email is already confirmed by Supabase Auth. Works before `db/email.sql` adds `status` (falls back to the old columns).
- Alerts = `donors.sms_consent`, the donate form's "text me urgent community safety alerts" box, which the staff People page already counts as "Alerts opt-in". Needs a phone on the profile (otherwise `phone_needed`, and nothing in that request is changed). A member with no donors row gets one (email, name, phone, consent), the same row the webhook would make at a first gift.

## Demo mode (for screenshots and testing)

`account.html?demo=1` on `localhost` or `127.0.0.1` ONLY swaps the Supabase client and the `/api` calls for in-memory sample data (Dana Cohen, `example.org` addresses, 555 phone numbers, "Sample Community Hall, 1234 Sample Street"), with a visible "Demo mode: sample data" notice. The sample data follows the real rules (schedule only when approved; a venue only for a confirmed seat within 48 hours). Variants: `&as=pending`, `&signed=out`. On any other host the flag is ignored; a test proves the real client and fetch are untouched on `www.lajdf.com`, `lajdf.com`, `jdf-preview.vercel.app` and lookalikes. The demo code ships inside `js/member-app.js` (about 10 KB) and is inert off localhost.

To look at it: `node tests/o/serve.mjs` then open `http://127.0.0.1:8787/account.html?demo=1`.

## Tested, and how

- `node --check` on `js/portal.js`, `js/member-app.js`, `api/donor-preferences.js`, `api/donor-giving.js`, `api/donor-subscription.js`, `tests/o/*.mjs`, and the inline script of `trainings.html`.
- `node --test tests/i/*.mjs tests/g/*.mjs`: 61 pass. `node tests/d/pages.test.mjs`: all lane D checks passed.
- `node --test tests/o/*.test.mjs`: 22 pass. Covers: every id portal.js and member-app.js use exists in account.html; no public header, footer or their scripts; app bar contents and order; phone tab bar; sign out goes to index.html; 911 line in both states; route names are only zero-height anchors (no scroll jump); the location rule (no venue or address in the schedule query, venue and address in exactly one template, nothing address-like sent to Home); kept behaviours (waitlist, too-many-attempts, staff link, notify calls, `update_my_profile`, fresh token); no dashes or secret names in any owned file; six `trainings.html` forwarding cases (plain, query, PKCE code, auth hash, error hash, recovery); the demo gate on ten host/query combinations; the demo data's rules; and nine preference endpoint cases (get, refused without token, bad token, unconfirmed with nothing read, newsletter off and on, new row with token, alerts need a phone and nothing changes, alerts on and off and the donor row created from the profile, underscore lookalike untouched, only booleans accepted, 405, 503, and the schema before `email.sql`).
- Every other lane's offline tests: `node --test tests/*/*.test.mjs`: 205 pass, 0 fail. No existing test needed changing apart from the `pages.test.mjs` exclusion above (lane G's `account.html`/`portal.js` id test passes as is).
- `node tests/qa/static-audit.mjs`: no findings on `account.html` or `trainings.html`. On `api/donor-preferences.js` only the same informational notes as lane G's donor endpoints (values go through `encodeURIComponent`; no in-code rate limit).
- Browser, `tests/o/shots.mjs` (Playwright 1.58 with the cached Chromium, local server on 127.0.0.1, demo mode, every request not to 127.0.0.1 or Google Fonts blocked and counted): 61 checks pass, 0 blocked requests, 0 page errors. It screenshots sign-in, Home, Classes, My giving, Profile and the pending account at 1440 and 390, then clicks through: nav and Back button, phone tab bar fixed at the bottom, venue shown exactly once (confirmed seat inside the window), none for the waitlist seat, none for a new seat 8 days out, register and cancel, pending account sees no schedule and no venue, receipt and statement open, monthly change / pause / resume / cancel, profile save updates the app bar, preferences save, short password refused, password change, sign out lands on index.html, sign-in opens the app in place, `trainings.html` and an email-link `trainings.html#access_token=...` both land on Classes, and demo mode refused on a non-local host.
- I looked at every screenshot and fixed what I saw: the public site's heading glow leaking in, shortcut text misaligned, a divider with no space under "Forgot your password?", a cut-off sign in the photo crop, a darker photo overlay on phones for the banner text, the phone action row on registered sessions, extra space in empty states, and section ids that made `#profile` open scrolled under the bar. Committed: `signin-1440`, `home-1440`, `home-390`, `classes-1440`, `classes-390`, `giving-1440`, `giving-390`, `profile-390` in `docs/lanes/member-shots/`.

## Could not verify

- **Anything live.** No `.env.lane` in this worktree, so no sign-in against the real Supabase, no real `update_my_profile` call, no real password change, no real `/api/donor-preferences` against the real `subscribers` and `donors` tables, no Square action. All of it is covered by the fake database and the demo, not by the real services. Please run, on staging with a test account: sign in, Classes register and cancel, save name and phone, toggle newsletter and alerts (then check the People page tags), change the password, sign out.
- **Password change with Supabase's "Secure password change".** I check the current password by signing in again, which gives a fresh session, so `updateUser` should be accepted; not seen against the real project.
- **Sign-up confirmation redirect.** It now returns to `/account.html`. `db/training.sql` says both `/account.html` and `/trainings.html` are in the Auth redirect allow-list; I could not see the dashboard.
- Real phones (iOS safe area under the tab bar, Android back button), print of the receipt frame, and dark mode (not built: the public site is light only, and "Back to site" should not change theme).

## ORCHESTRATOR TODO

1. No SQL to apply, no new environment variable, no `vercel.json` change. `/api/donor-preferences` is a normal function and needs only `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`, which exist.
2. Confirm the Supabase Auth redirect allow-list has the exact `/account.html` URLs for staging and production (sign-up confirmation now returns there).
3. Optional, other lanes' files: links to `trainings.html` keep working through the forwarder, but can point straight at the app: `admin.html` (lines 174, 191), `admin-donations.html` (174), `admin-people.html` (175) to `account.html#classes`; `schedule_url` / `cancel_url` in `api/training-notify.js` (362, 363) and `api/admin-tools.js` (375) to `/account#classes`.
4. Optional: if the firewall rate-limits `/api/donor-giving` and `/api/donor-subscription`, add `/api/donor-preferences` to the same rule.

## Open questions

- The brief says "email preferences (newsletter, alerts)". The only alerts the site collects are SMS safety alerts (`donors.sms_consent`), so the switch is labelled "Safety alerts by text". If an email alerts list is meant, which table holds it?
- Turning the newsletter on from Profile skips the confirmation email (the address is already confirmed). OK, or should it send the usual double opt-in link?
- Email change is not self-serve (it would change which gifts the account sees). Keep it as "write to info@lajdf.com"?
- Signed out, I used a minimal bar (Back to site, Call 911) and no help widget, so the sign-in screen stays clean. Want the full public header and the "Ask us" widget back on the sign-in screen?
- Home shortcuts are Register for a class, Receipts, Year-end statement, Update your details. Different ones wanted (for example Donate)?
