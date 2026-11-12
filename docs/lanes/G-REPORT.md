# Lane G report: one profile per person, Square history, donor portal, Founders rules, merch page

Brandon's decisions of 12 Nov 2026 are built as written. Nothing here has been applied to the shared database or deployed. All SQL is written only.

## Files changed

New
- `db/crm.sql`: `people` view (one row per lower-cased email, never duplicated), `staff_people()`, `merge_people()`, `unmerge_people()`, `person_key()`, tables `people_tags`, `people_notes`, `people_merges`, column `subscriptions.pending_amount_cents`. RLS and explicit grants at the bottom.
- `admin-people.html`, `js/admin-people.js`, `css/admin-people.css`: the staff People page (list, filters, drawer, tags, notes, merge, CSV) and a "Square history" tab.
- `api/admin-people.js`, `api/admin-square-sync.js`, `api/donor-giving.js`, `api/donor-subscription.js`, `tools/square-import.mjs`.
- `merch.html`, `tests/g/` (5 files, 45 tests).

Edited
- `db/training.sql`: reveal hours are now a setting (`training_settings`, default 48, 1 to 336), read by `address_reveal_hours()` (was an immutable constant 24). The location policy and `reveal_at` already call that function, so lane C's code follows with no change.
- `db/founders.sql`: `assign_founder_number(p_donation, p_include_imported default false)` now decides for monthly gifts too. The old one-argument function is dropped first (two overloads would make the webhook's call ambiguous).
- `db/funds.sql`: levels no longer list hats, shirts or patches; Founders = numbered coin, lapel pin, Founders Wall plaque. Existing rows are updated only if they still hold the exact old default text.
- `api/square-webhook.js`: calls `assign_founder_number` for every completed payment (the database decides); a seat error no longer blocks the receipt; matches a subscription by `amount_cents` OR `pending_amount_cents` (monthly amount change); receipts say "no goods or services" (constant `ITEMS_ARE_TOKEN_BENEFITS`).
- `account.html`, `js/portal.js` (donor section and sign-in redirect): "My giving". Sign-in now lands on the account page (it used to jump straight to the schedule), with a link to the schedule.
- `founders.html` (body): coin, pin and plaque only; hats, shirts, patches point to `merch.html`; new FAQ for monthly donors.
- `admin.html`: "People" link in the staff nav, and the reveal-hours field (Classes tab) with a deferred `<script>` for it.
- `tools/portal-rls-test.mjs`: [G] checks (see below), and the old "reveal is 24" checks now read the actual setting.
- `tests/f/receipts.test.mjs` (not on my list, 2 tests): they covered the old "items with fair market value" receipt path, which is now off by default; they switch it on for themselves via `_test._setTokenBenefits(false)`.

## What each piece does

1. **People (CRM).** Tags derived from data: Donor, Monthly donor (active subscription), Founders Club (seat number in `founder_number`), `Member: approved|pending|blocked`, Class attendee (a confirmed seat), Newsletter (confirmed only), Alerts opt-in (the donor's "text me alerts" box, `donors.sms_consent`). Totals: lifetime, this year (Los Angeles calendar year), first and last gift, number of gifts, active monthly amount, funds given to. Staff add free tags (cannot reuse an automatic tag name) and a note. `merge_people(from, into)` makes `from` an alias of `into`; tags and notes move, nothing in the source tables is touched; `unmerge_people` separates again.
2. **Admin CRM.** Search; filter by tag, amount range, gift dates, fund; sort; paging; drawer with every gift, subscription, class, message, concern report (date, type, status only, never the text), newsletter status, tags, note, merge. CSV of the filtered list (formula-safe, notes not exported). With a date range or fund chosen, the "Given" column and the amount filters count only that range. `api/admin-people.js` re-checks staff with the caller's own token on every call (`requireStaff` in `api/_lib/email.js`).
3. **Square history.** Read-only on Square (GET only, plus the one POST Square requires to search subscriptions; the client refuses any other POST). Reads payments in year windows with cursors, customers for names, subscriptions and their invoices to link monthly payments. Upserts by `square_payment_id`, marks rows `source='square-import'` and sets `receipt_sent_at` so the webhook can never email a receipt for them. Existing rows are never overwritten, except a larger refund total. Dry run by default (API and CLI); `--write` / `dry_run:false` to save. No seats: `assign_founder_number` skips imported gifts. Staff confirmation path: "Show who would qualify", tick the box, "Assign these seats" (API `founders.assign` with `confirm:true`, CLI `--assign-founders --confirm`), oldest gift first, within the open seats.
4. **Donor portal.** `account.html` "My giving": year and lifetime totals, gifts, a receipt per gift (re-rendered from the `donation-receipt` template, shown in a sandboxed frame with Print), annual statement by year (`statement.js` + `annual-giving-statement`), Founders seat note, and monthly management (change amount, pause, resume, cancel). Gifts are matched by the confirmed email (and any address staff merged in), so gifts made before the account existed appear once the email is confirmed. An unconfirmed email gets a 403 and no gift is read.
   - Change amount = find or create the static-price plan variation (same idempotency key and cache table as `square-pay.js`) and Square `swap-plan` on the same subscription, so same customer and card. Square applies it from the next billing date; the old amount bills until then; the new one is stored as `pending_amount_cents` so the webhook still links the next payment.
   - Someone else's subscription id, an unknown id or a Square id from the browser all answer 404 before Square is called.
5. **Founders rules.** Monthly: the payment at which completed monthly gifts on one subscription reach `founder_min_cents` (default $3,600) takes the next open seat; one seat per subscription and per person. One-time rules unchanged. Seat count and minimum from `donation_settings`.
6. **Thank-you items.** Founders: coin, pin, plaque (token benefits, receipt says no goods or services, pending the accountant). Levels Friend to Shield: sticker and thank-you card (Shield also the supporters-page name). `merch.html`: four "coming soon" cards (Supporter hat, shirt, sticker, patch set), no prices, no form, no payment scripts. The patch card has a new simple mock-up (the other three are the existing ones); say if you want it removed.
7. **Address reveal.** Setting in `training_settings`, edited on the Classes tab of `admin.html`. The confirmed-seat email with the address already exists in lane C: the confirmation email carries the address if the class is inside the window, and an hourly reminder (existing cron) sends it at reveal time. I added nothing there.

## Tested, and how

- `node --test tests/g/*.test.mjs`: 45 pass (fake database and fake Square, no network). Covers: filters, LA-time date ranges, refunds, CSV injection, staff gate (403 and no DB read), tags, notes, merge call, reveal validation, profile gathering (no concern text), the read-only Square client, payment mapping, idempotent re-run, dry run writes nothing, windows and cursor resume, subscription linking, founder candidates, "My giving" ownership (only mine, failed hidden, refunds netted, unconfirmed refused, merged addresses, `_` wildcard cannot match a lookalike), monthly actions on my subscription only, real receipt and statement templates render with no unfilled tags, SQL static checks (RLS, grants, no description column, one row per person), page markup agreement, copy rules (no em dashes, no prices, no checkout), webhook asks for a seat on monthly payments and survives a seat error.
- Other lanes' offline tests still pass (a 20, c 50, d, f 11). `tests/b/email.test.mjs` has one failure that is already there at HEAD (it compares the admin-email.html footer with admin.html's; admin.html loads `js/admin.js`, which its stripping pattern does not expect). Not caused by this lane.
- **Live, read-only against the real project:** `node tools/portal-rls-test.mjs` with `.env.lane`: 82 pass, 0 fail, 5 skipped (the [G] checks for tables and the setting that do not exist until the SQL is applied). The 12 live "My giving" and "Monthly" checks ran in-process against the real database with real member tokens and passed (member sees own gift only; another member's receipt id is 404; another member's subscription is 404 for all four actions and untouched). Test rows were deleted (verified none left).
- **Live, Square sandbox:** `node tools/square-import.mjs --sandbox --env-file .env.lane` (dry run): read 15 payments and 11 subscriptions across 7 windows, counted 1 new gift, wrote nothing. Also called the real sandbox for cancel: it works (`canceled_date` returned).
- `node --check` on every JS file touched.

## Could not verify

- **None of the SQL has been run** (no Postgres here and I may not run DDL). `db/crm.sql`, the training setting and the new `assign_founder_number` are reviewed and statically tested only. Apply, then run `tools/portal-rls-test.mjs`: its [G] checks light up and prove staff-only access for people, tags, notes, merges, `training_settings`, and that `merge_people` is not callable from a browser.
- **Swap plan, pause and resume in the sandbox.** Every subscription I created went `DEACTIVATED` within a second (the same unexplained behaviour lane A noted), and Square only allows swap and pause on an `ACTIVE` subscription. Square accepted the paths and bodies (its replies were state errors, not "bad request"), and cancel succeeded, but I did not see a swap take effect. Please run one real change on the live account with a small amount.
- Subscription import (`/v2/subscriptions/search`, invoice to order linking) ran in the sandbox but found no subscription whose invoices matched imported payments, so linking is covered by the fake only.
- The pages in a browser (account, admin-people, merch, founders, admin reveal field): checked by markup and id tests, not by looking at them.

## ORCHESTRATOR TODO

1. Apply SQL, in this order: `schema`, `training` (now also creates `training_settings`), `founders`, `square`, `funds`, `admin`, `email`, `crm`, then `grants`. Then run `JDF_ENV_FILE=... node tools/portal-rls-test.mjs` and expect 0 skipped.
2. `vercel.json`: the import endpoint works in ~40 second slices and needs a longer limit than the default:
   ```json
   "functions": { "api/admin-square-sync.js": { "maxDuration": 60 } }
   ```
   (merge with any existing `functions` block.) No new environment variables: the import and the donor APIs use `SQUARE_ACCESS_TOKEN`, `SQUARE_ENVIRONMENT`, `SQUARE_API_VERSION`, `SQUARE_LOCATION_ID` that already exist.
3. Run the history import against production, dry run first: `node tools/square-import.mjs --production --env-file <prod env> ` and read the counts (the import treats every completed Square payment as a gift; if the account takes anything that is not a gift, e.g. paid class fees, check the "new gifts" count). Then `--write`. Then `--founders-preview`; only after David or Brandon agree, `--assign-founders --confirm` (or the button on the People page).
4. Shared header and footer (not mine): add a link to `merch.html` (for example under Get Involved) and a `/merch` line in `sitemap.xml`. Add a "People" link to the staff nav of `admin-donations.html` and `admin-email.html` (done only in `admin.html`).
5. Lane A files still list the old items (hats, shirts, patches) as their built-in fallbacks and still ask for a shirt size at Guardian and above: `api/donation-settings.js` (DEFAULTS, lines 33 to 37), `js/donate.js` (lines 86 to 90) and `SHIRT_TIERS` in `api/intake.js`. Once `db/funds.sql` is applied the database values win, but the fallbacks should match: same item text as `db/funds.sql`, `shirt: false`, `SHIRT_TIERS = []`.
6. `tests/b/email.test.mjs` footer comparison already fails at HEAD (see above); lane B's pattern should also strip `js/admin.js`.
7. Optional: set `SITE_URL` (already read by the email library) so receipts rendered for the portal link to the right host.

## Open questions

- Monthly donors and seats: I made it one seat per person and per subscription, and the donor is not emailed when they take a seat (staff get the alert line). Is a "Welcome, Founder No. N" email wanted for monthly donors, and does the seat go to the payment that crosses $3,600 (as built) or to the first payment?
- Merging two emails shows the combined gift history to whoever signs in with either address. That is the point, but staff should only merge people they have verified are the same person.
- Imported payments without any email (no `buyer_email_address`, no Square customer email) are stored but belong to no person; the import counts them as "no email". They will not appear in People or My giving until someone adds an email.
- Receipts reconstructed in My giving carry no card line (the card is not stored), and say "no goods or services" for every gift, including Founders (token benefits, pending the accountant). Flip `ITEMS_ARE_TOKEN_BENEFITS` in `api/square-webhook.js` if the accountant wants fair market value stated.
- Sign-in now ends on the account page, not the schedule. If most members only want the schedule, make the schedule link prominent or send members who have never given straight there.
- "Alerts opt-in" is the donate form's "text me urgent community safety alerts" box (`donors.sms_consent`). If a different alerts list is meant, tell me which table holds it.
- Pause is "from the next billing date" and cancel is "at the end of the paid period" (Square's behaviour); nothing is refunded. Is that the wording David wants on the page?
