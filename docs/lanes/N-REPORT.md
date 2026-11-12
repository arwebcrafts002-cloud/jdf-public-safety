# Lane N report: the staff area is now a back-end app

Design read: internal back office for staff, Linear/Stripe calm, Swiss anchor (near-white surface, one sans family, hairline rules, navy ink, gold used only for the active marker, the "needs you" dots and the current month in the chart). Original shield, small, in the sidebar. No icons (no icon library on this no-build site, and hand-drawn ones are against the design skill).

## What changed
- **One app, one shell: `admin.html`** with hash routes `#dashboard #people #people/<email> #donations (#donations/founders, #donations/statements) #classes #approvals #messages #email #settings (/classes /staff /square)`. No site header, mega footer, hero, sticky bar or help widget; it loads only `css/staff-app.css`. Left sidebar (top bar with a Menu button on phones): shield + "JDF Staff", the 8 sections, badges for approvals ready and unread messages, signed-in name, View site, Sign out (returns to `index.html`).
- **Old URLs:** `admin-donations.html`, `admin-people.html`, `admin-email.html` are tiny forwarders (`js/admin-redirect.js`, `<noscript>` meta refresh) to the matching view. Old tab names in bookmarks (`#members #reports #widget #subscribers #donors #founders #statements #square`) are mapped to their new home.
- **Dashboard:** raised this month / this year (with gift counts), monthly donors and recurring total, new donors this month, Founders seats of 20, upcoming classes and seats filled, pending approvals (and ready), unread messages, newsletter subscribers. Every tile links to its filtered list. Inline-SVG giving-by-month chart (12 months, after refunds, each bar links to that month's gifts), next classes, recent gifts, recent sign-ups. One API call: `dashboard.stats`.
- **People:** one list; columns name, email, tags, lifetime giving (or "given in range"), last gift, member status; every column sorts; filters tag, member status (incl. "No account"), fund, giving range, gift date range, search; CSV; 100 per page. Row click opens the **profile**: contact, member status with Approve and email / Block, editable tags, notes, merge, giving history with Square receipt link, monthly plan, classes, messages (concern reports: date/type/status only), and **Emails sent** (every `email_sends` row to any of the person's addresses; click opens a preview dialog of the exact email).
- **Donations:** one sortable/filterable table (date, fund, once/monthly, status, source, search), totals strip, totals by fund, CSV, click to donor profile. Sub-tabs: Founders seats to review, Year-end statements.
- **Classes** (sessions, attendees linked to profiles, add/edit/cancel, reminders, reveal-hours setting) and **Approvals** (the old "Members": status tabs with counts, ready-only filter, sort, "Approve and email", Block/Unblock, staff note).
- **Messages:** one inbox merging concern reports, contact messages and help-widget messages; type tabs with counts, read/unread, search, dates, sort, CSV, reading pane; opening marks read; concern status editable; "Call 911 first" notice at the top.
- **Email:** the lane B composer, unchanged in behaviour, inside the shell (`js/admin-email.js` now exposes `JDFStaffEmail.show`).
- **Settings:** donation settings (funds, levels, hosted link), class-address reveal hours, staff list (read only), Square history import + Founders seats from past giving (moved here from People).
- **Server:** `admin-tools`: new `dashboard.stats`, `inbox.list`, `inbox.mark`, `staff.list`; `donations.list` gained server-side sort, paging, source and status filters. `admin-people`: member-status filter, new sorts (gifts, status, tags), `first_from` (new donors) filter, `emails`, `email.get`, receipt links in `get`. Every action still re-checks staff from the JWT first. `logSend` stores `data` and `html` (see below).
- **Email preview rule:** stored html as sent; older row with merge data is rebuilt from the template (labelled "Rebuilt..."); otherwise "Preview not available for emails sent before 13 Nov 2026." Reminders and confirmations show what they carried (staff's own data); nothing extra is stored or added.

## Files
Changed/new: `admin.html`, `admin-donations.html`, `admin-people.html`, `admin-email.html` (forwarders), `css/staff-app.css`, `js/staff-app.js`, `js/admin-people.js` (rewritten), `js/admin-donations.js`, `js/admin-messages.js`, `js/admin-classes.js`, `js/admin-settings.js`, `js/admin-email.js`, `js/admin-redirect.js`, `api/admin-tools.js`, `api/admin-people.js`, `api/_lib/email.js` (logSend and its one call), `db/staff-app.sql`, `tests/n/*`, `docs/lanes/staff-shots/` (12 shots), this report.
Removed: `js/admin.js` (replaced by the view files), `css/admin-people.css`, `css/admin-email.css` (replaced by `css/staff-app.css`).

## Tests
- `node --test tests/*/*.test.mjs tests/g/*.mjs tests/i/*.mjs tests/k/*.mjs` : 224 pass (incl. 40 new in `tests/n/`); `node tests/b/email.test.mjs` 741 pass; `node tests/d/pages.test.mjs` pass. `node --check` on every JS file touched.
- New in `tests/n/`: dashboard numbers (LA-time month/year boundaries, refunds netted, failed ignored), inbox filters/mark/CSV/missing-column fallback, donations sort+filters+paging, staff list, people status filter/sorts/new-donor filter, Emails sent list and `email.get` (saved / rebuilt / not available / bad id / non-staff), receipt link fallback, `logSend` (stores data+html, 200 KB cap, works before the SQL is applied), static checks (no site chrome in the shell, redirects, hash legacy map, chart geometry, demo only on localhost, no dashes, no secrets, SQL shape).
- Old tests updated because they assumed the old staff markup: `tests/c/admin-tools.test.mjs` (file list), `tests/c/dates-reveal.test.mjs` and `tests/g/people.test.mjs` (pure helpers now come from `js/staff-app.js`), `tests/g/static.test.mjs` (People/reveal check), `tests/k/lane-k.test.mjs` (nav links and file list), `tests/b/email.test.mjs` (admin-email shell-equality check replaced by "composer lives in admin.html"). `tests/g/fake.mjs`: `ilike` now treats `*` as a wildcard like PostgREST.
- **Screenshots:** `node tests/n/shots.mjs <dir>` starts `tests/n/demo-server.mjs` (static files + the REAL api handlers on in-memory fake databases with invented @example.org people; no network) and shoots 12 views at 1440 and 390 with Playwright. All 24 loaded without console errors. Looked at them and fixed: empty grey stat cell, tall empty chart, two-column recent lists on phones, messages table overflow, and a phone layout that was wider than the screen. 12 are committed in `docs/lanes/staff-shots/`.
- Demo mode: `admin.html?demo=1` works only when the host is localhost/127.0.0.1; it skips sign-in and uses token `demo` against the local stand-in server. On any other host the flag is ignored. No invented data is in any shipped file.

## Could not verify
- Nothing ran against the real Supabase/Resend/Square (no `.env.lane` in this worktree, and the brief forbids it). The `people` view, `email_sends` writes, RLS and the `read_at` columns are tested against in-memory stand-ins only.
- Real sign-in (Supabase session) path: code is the old, unchanged pattern, but I only exercised demo mode in a browser.
- `inbox.mark` on a database that lacks `read_at` returns `column_missing` (the stand-in cannot raise that error, so it is untested).
- Browsers other than headless Chromium; the `<dialog>` preview and `details` need a current browser.

## Decisions (safe choices)
- Emails sent in a **campaign** are logged with the rendered `html` but not `data` (the data would duplicate the 60 KB body for every subscriber). Html over 200,000 characters is stored as null (not truncated, which would break the markup) and rebuilt from `data` when present.
- Existing contact messages and concern reports are marked read once by `db/staff-app.sql` (only while nothing has been marked), so the unread count starts at zero. A concern report counts as read if `read_at` is set or its status is no longer `new`. Without the SQL, only open concern reports can be unread.
- Donations defaults to all time, newest first (the old page defaulted to this year); quick buttons set This month / Last month / This year.
- The donors tab is gone: People with the Donor tag replaces it. Staff accounts stay read-only in Settings.
- Reveal-hours form appears in Classes and in Settings (same component).
- No icons; sort arrows are CSS triangles.

## ORCHESTRATOR TODO
1. Apply `db/staff-app.sql` (ALTERs and an index only; no new tables, so no new grants; staff-only RLS on `email_sends` unchanged) after `db/email.sql`, `db/training.sql`, `db/crm.sql`. Until then the app works but previews say "not available" and unread tracking is off.
2. Nothing for `vercel.json` (`cleanUrls` already serves the forwarders; scripts are all same-origin). No new env vars. Optionally add redirects `/admin-donations`, `/admin-people`, `/admin-email` in `vercel.json` if you prefer server redirects to the forwarder pages.
3. Real-email check: send a receipt and a member-approved email, then open them from the person's profile (Emails sent).

## Open questions
- Should "mark read" on a concern report also move its status from `new` to `reviewing`? Now it does not.
- Should the profile show the class address for staff? Not shown (profile lists title, time, seat status only).
