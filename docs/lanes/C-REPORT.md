# Lane C report: admin back end and classes

Branch `lane/c`. Everything below is committed. No SQL was applied, nothing was pushed or deployed, and no email was sent.

## What was built

**Classes** (`admin.html` > Classes)
- Staff can add, edit and cancel sessions: type, title, date, start time (always Los Angeles time, whatever the staff member's computer is set to), length, seats, price, status (scheduled or draft), and the public "area". The venue, address and arrival notes go only into the private `session_locations` table.
- Two new class types: "Self-defense for kids" and "Self-defense for women" (`db/training.sql` seed).
- Staff can remove a member's seat, download an attendee CSV (it never includes the address), and send due reminders by hand.
- **Address reveal.** `ADDRESS_REVEAL_HOURS = 24` lives in one place: the SQL function `address_reveal_hours()` in `db/training.sql`. The location policy `locations_read_registered` enforces it in the database. A member sees the address only when they are approved with a confirmed email, hold a *confirmed* seat in a *scheduled* class, and are within 24 hours of the start (until a day after). The site reads the reveal time through the computed column `training_sessions.reveal_at`. Neither the server nor the browser holds its own copy of the number, and the staff pages show the database's value.
- **Emails** go through lane B's `sendTemplate`:
  - Confirmation on registering. It carries the address only if the class is already inside the window. Otherwise it says when the address will come.
  - Waitlist email on joining the waitlist (no address).
  - A "you have a seat" email when a member is promoted from the waitlist. This uses the confirmation template with `signup_type: "Waitlist seat"`; the address is included only inside the window.
  - Reminder once the window opens: the email that carries the address. It is sent once per seat, and sent again only if staff change the time or the location.
  - Change notice when staff edit the date, time, length, name, type or location. It goes to confirmed and waitlisted members, never contains the address, and staff can untick it.
  - Cancellation notice when staff cancel a session (optional reason, no address).
  - Staff alert on each registration. It never contains the address.
  - The address appears in no log, no staff alert, no audit row and no other email. A test collects every email the code sends and checks this.
- **Waitlist promotion happens in the database.** Triggers fire when a confirmed seat stops being confirmed (member cancels, staff remove it, member is blocked, row deleted) and when staff raise the seat count. `promote_waitlist()` fills open seats longest-wait-first and marks them, so the server emails each promoted member exactly once.

**Members** (`admin.html` > Members): list with filters (status, email confirmed, role, joined date range, search) and counts, plus a badge on the tab for accounts ready to approve. Staff can approve (only once the email is confirmed), block (the member's seats are cancelled and the waitlist moves up), unblock (back to "waiting for approval"), and write staff notes. Staff accounts, and your own account, cannot be changed from the page.

**Staff views, each with CSV export:** concern reports (with a status you can update, and "call 911 first" at the top), contact messages, help-widget questions (contact messages with `payload.source = 'help-widget'`), subscribers, and on `admin-donations.html` donations (by fund, donor, date range, frequency, with totals and a by-fund table) and donors (gifts, total, first and last gift, monthly active). CSV cells that start with `= + - @` are neutralised so a public form cannot plant a spreadsheet formula. Every export is written to the audit log.

**Donate page settings** (`admin-donations.html` > Donate page settings): funds on or off and their order, giving levels (name, minimum, thank-you items, shown, order), and the hosted Square checkout link.

**Navigation:** both staff pages link to each other and to `admin-email.html` (lane B), and nothing of lane B's was rebuilt.

**Security:** the only new endpoint is `api/admin-tools.js`. On every call, Supabase Auth checks the caller's token, then the caller's profile is re-read with the server key: role `staff`, status `approved`, email confirmed. Only then does the action run. The secret key never reaches the browser (a test scans the browser files for this). Donor, donation, subscriber, report and message tables remain unreachable with a browser login. Staff actions and exports go to a new `staff_audit` table (`db/admin.sql`), which only the server key can read.

## Files changed

| File | Change |
|---|---|
| `admin.html` | New body (tabs: classes, members, reports, messages, help widget, subscribers). Page script changed from `js/portal.js` to `js/admin.js`. Shared header and footer byte-identical. |
| `admin-donations.html` | New. Shell copied from `admin.html`; title and `data-portal` changed. |
| `trainings.html` | One sentence in the hero (the address now comes shortly before class, not on registering). |
| `account.html` | Unchanged; nothing needed. |
| `js/admin.js` | New. Both staff pages. |
| `js/portal.js` | Staff code moved out. Times shown in Los Angeles time. Shows when each address becomes visible. After a cancel, asks the server to email whoever got the seat. |
| `css/portal.css` | Staff-tool styles appended. |
| `api/admin-tools.js` | New. The single staff endpoint (20 actions). |
| `api/training-notify.js` | Rewritten. Member-triggered confirmation and promotion emails, a scheduled job (reminders and promotions), and the shared training library for `admin-tools.js`. |
| `db/training.sql` | Updated, safe to re-run on the live project. Adds the reveal function and policy, `reveal_at`, new columns, waitlist triggers, the new types, and targeted revokes. |
| `db/admin.sql` | New. `staff_audit` table and grants, indexes, and the `hosted_checkout_url` column on lane A's `donation_settings`. |
| `tools/portal-rls-test.mjs` | Extended (68 checks). Reads secrets from `JDF_ENV_FILE`; no longer imports from an absolute OneDrive path. |
| `tests/c/*.mjs` | Offline tests (50), a fake Supabase REST API for them, and an opt-in live read-only test. |
| `docs/lanes/C-REPORT.md` | This report. |

## What I tested, and how

1. `node --check` on every JS file touched: pass.
2. **Offline tests:** `node --test "tests/c/*.test.mjs"`, **50 of 50 pass**.
   - Dates: Los Angeles to UTC across both daylight-saving changes (the skipped hour and the repeated hour), impossible dates, round trips, whole-day date ranges, email date wording, and the quick ranges on the donations screen.
   - Reveal rule: hidden until exactly 24 hours before, visible inside the window, gone a day after the start. Waitlist, cancelled seat, cancelled or draft class, blocked member and missing `reveal_at` all mean no address. A test also checks that the number follows the database (48 works with no code change).
   - Emails, against an in-memory fake of the Supabase REST API: who receives what, sends happening once, a failed send releasing its claim, the address only in the attendee's own confirmation or reminder, and never to a staff inbox.
   - Staff endpoint:
     - Refused with no token, a forged token, a member token, blocked staff, staff with an unconfirmed email, or staff demoted mid-session.
     - Session add, edit (change emails plus a fresh reminder), the refused draft switch, cancel, and seat removal.
     - Member approve, block and unblock with their guard rails, and notes.
     - Report, message and widget lists, subscriber filters, CSV quoting and the formula guard.
     - Donation totals (refunds subtracted, failed payments excluded, Los Angeles day boundaries).
     - The fund column missing (lane A not yet applied).
     - Settings with three different column-naming schemes, including lane A's real one, plus the founder amount lock and link validation.
   - Browser files: no secret-key strings and no em dashes.
3. **Live RLS test** (`JDF_ENV_FILE=.env.lane node tools/portal-rls-test.mjs`) on the shared project: **54 pass, 0 fail, 14 skip** (the skips need my SQL). Cleanup verified: 0 test profiles and 0 test sessions left.
4. **Live staff endpoint, read-only** (`JDF_ENV_FILE=.env.lane node tests/c/admin-live.mjs`): **15 of 15 pass**, using a real staff token and a real member token (refused).
   - Supabase Auth's admin user list and real PostgREST embeds work.
   - Donations read against the real columns, CSV works, and lane A's tables were matched (funds `slug/label/active/sort`; levels `slug/name/min_cents/items/active/sort`).
   - It printed counts only. `sessions.list` answers `column_missing (promoted_at)` until `db/training.sql` is re-applied, as expected. Cleanup verified.
5. **Headless Chrome** against a throwaway local server: the real `admin-tools.js` handler on the fake database, plus a stubbed Supabase client.
   - Rendered Classes, Members, Concern reports, Donations, Donate page settings and the member `trainings.html`, with no JavaScript errors.
   - Drove a real edit from the browser. The form prefilled; changing the time and venue gave "Saved. Changed: date and time, location. Change emails: 2 sent. Reminders: 1 sent."
   - The scratch folder was deleted afterwards.

## What I could not verify

- **The SQL itself has not run.** No Postgres here, and DDL is not allowed on the shared project. The policy, triggers, `promote_waitlist()`, the `reveal_at` computed column and the `admin.sql` DO block were checked by reading only. The 14 skipped RLS checks cover them once applied.
- **Real email.** There is no `api/_lib/email.js` in this branch and no Resend key. I import it with `await import('./_lib/email.js')` from CommonJS, which works whether lane B writes it as an ES module or as CommonJS. Without it every send returns `email_library_missing` and staff see "not sent". Four of the templates I use do not exist yet (see below).
- **On Vercel:** that the bundler includes `./_lib/email.js` for the dynamic import (it is a string literal, so it should), the cron call, and the endpoints over HTTP. The RLS test has an optional `JDF_API_BASE=<preview url>` section for that.
- The waitlist trigger under real concurrency (two cancels at once). Promotion locks the session row, as registration already did.

## ORCHESTRATOR TODO

1. **Apply SQL**, in order, after lane A's `db/funds.sql`:
   - re-run `db/training.sql` (re-runnable; it updates the live training tables);
   - run `db/admin.sql`;
   - re-run `db/grants.sql`. No new member-facing table grants are needed: the new columns are covered by the existing table grants, and `staff_audit` grants are at the bottom of `admin.sql`.

   Optional: in the closing comment of `grants.sql`, add `staff_audit` to the "reachable only by the secret key" list.

   Then run:
   - `JDF_ENV_FILE=<env> node tools/portal-rls-test.mjs`: expect 0 fail and 0 `[C]` skips. Exit code 2 means SQL is missing.
   - `JDF_ENV_FILE=<env> node tests/c/admin-live.mjs`: `sessions.list` should now pass.
2. **`vercel.json`.** Add a cron for reminders and promotion emails. Hourly needs a Pro plan; on Hobby use once a day, e.g. `"0 15 * * *"` (7 or 8 AM Los Angeles):
   ```json
   "crons": [ { "path": "/api/training-notify", "schedule": "0 * * * *" } ]
   ```
   Also extend the no-store / noindex header rule to the new staff pages:
   ```diff
   -      "source": "/(account|trainings|admin)(.html)?",
   +      "source": "/(account|trainings|admin|admin-donations|admin-email)(.html)?",
   ```
3. **New environment variables.**
   - `CRON_SECRET`: required for the scheduled job. Any long random string. Vercel Cron sends it automatically as `Authorization: Bearer <CRON_SECRET>`. Without it, the GET answers 503 and reminders go only via the "Send reminders that are due now" button.
   - `SITE_URL` (optional, defaults to `https://www.lajdf.com`): base for links in training emails.
   - No other variables are new. The code uses the existing `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `RESEND_API_KEY`, `EMAIL_FROM` and `STAFF_NOTIFY_TO`.
4. **Lane B (email):** please provide these templates. Every call passes `to` as a single address; staff alerts are sent once per address in `STAFF_NOTIFY_TO`.
   - All training emails receive these merge tags: `first_name`, `session_name`, `session_type`, `session_date`, `session_time` (with "(Pacific)"), `session_length`, `area`, `reference_id`, `schedule_url`, `cancel_url`, `site_url`.
   - `training-signup-confirmation` (exists): adds `signup_type` ("Seat" or "Waitlist seat"), `party_size` ("1"), `calendar_url` (no location in it), `session_location` (either "venue, address" inside the window, or "Emailed to you 24 hours before class (date)"), and `arrival_notes`.
   - `training-waitlist` (**new**): no extra tags. Must never show a location.
   - `training-reminder` (**new**): adds `session_location`, `arrival_notes` and `hours_before`. This is the email that carries the address, so please include the "do not share this location" line.
   - `training-session-changed` (**new**): adds `changes` (plain text, one sentence per line, never the address) and `seat_status`.
   - `training-session-cancelled` (**new**): adds `reason` (may be empty).
   - `internal-staff-notification` (exists): `event_type`, `summary`, `session_name`, `contact_name`, `contact_email`, `submitted_at`, `admin_url`. Its `location` tag is never filled from training.
   - Idempotency keys: `training-confirm:<reg>:<created_at>`, `training-promoted:<reg>:<promoted_at>`, `training-waitlist:<reg>:<created_at>`, `training-reminder:<reg>:<starts_at>`, `training-change:<reg>:<updated_at>`, `training-cancel:<reg>`, `staff:reg:<reg>:<created_at>:<address>`.
5. **Lane A (donations):**
   - `db/admin.sql` adds `donation_settings.hosted_checkout_url`, seeded with the link `donate.html` uses today. The donate page should read it, keeping its built-in link as the last resort.
   - The donate page should list funds where `active` is true, ordered by `sort`. The staff screen writes `sort` as 10, 20, 30 and so on.
   - The Founders level minimum is locked on the staff screen because `assign_founder_number()` (360000) and `donation_settings.founder_min_cents` also hold it. `api/intake.js` still has its own `TIER_MINS`; it should read `giving_levels` if staff edits are meant to take effect.
6. **Function count:** this lane adds one serverless function (`admin-tools`). The Vercel Hobby plan allows 12 per deployment.

## Open questions and the safe choices I made

- **Reminder timing depends on the Vercel plan.** Hobby crons run once a day, so a reminder could arrive later than 24 hours before class. The address is still on the member's page from the 24-hour mark either way. Is the project on Pro (question for Armand)?
- **Unblocking returns a member to "waiting for approval"**, not straight to approved, and seats cancelled by the block are not restored.
- **Staff removing a seat does not email the removed member**; the page tells staff to contact them. The member who gets the seat is emailed.
- **No email when staff approve an account.** The brief did not ask for one. Should approved members get a "you can now register" email?
- **Change notices also go to waitlisted members.** Staff can untick the email for a given edit.
- **A cancelled session cannot be edited or reopened**, and a scheduled session with registrations cannot go back to draft. Cancelling keeps the registrations on record.
- **"Where it is needed most" (`general`) always stays on**, and at least one fund must be on.
- **The public "area" field rejects anything that looks like a street address.**
- **Existing policies (not changed):** `profiles_staff_edit`, `sessions_staff_write` and `registrations_staff_write` let a staff login change rows directly through the database API, bypassing this page's guard rails and emails. That includes changing a profile's `role`. The waitlist triggers still run. Tightening this (for example, staff writes only through `/api/admin-tools`, or a column-level grant on `profiles.role`) is worth a decision.
- **The live RLS test writes to the shared production project.** It creates test users and real sessions (titled `zz-test-...`) for about a minute; approved members could briefly see them. A separate staging project (already an open question) would avoid this.
- **Lists on screen show the newest 500 rows** (members and subscribers up to 1000). CSV holds up to 15,000 rows; beyond that, staff are asked to narrow the dates.
- **`staff_audit` has no screen yet.** Read it in the Supabase dashboard.
