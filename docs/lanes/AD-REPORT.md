# Lane AD report: show the payment method everywhere

## Files changed
- NEW `api/_lib/pay-method.js`: `describePayment(payment, chosen)` -> `{ label, kind, last4, brand }`, plus `labelForRow`, `kindOfRow`, `storedColumns`, `backfillMethods`.
- `api/square-webhook.js`: receipt, monthly thank-you and staff alert use the formatter; label, last four and brand are stored on the donation (best effort, so an old database never blocks a receipt).
- `api/receipt.js`, `api/donor-giving.js`: re-downloaded receipt uses the stored label (falls back to the chosen method's name, then to no row). Both read without the new columns if they are missing.
- `api/admin-tools.js`: donations list returns `payment_label, payment_method, payment_kind, fee_cents, fee_covered, fee_note`; filter `method` (card, applepay, googlepay, wallet, cashapp, ach, none); sort `method`; CSV columns "Paid with" and "Processing fee".
- `api/admin-people.js`: profile gifts return `payment_label, payment_method, fee_cents, fee_covered` (column fallbacks).
- `js/admin-donations.js`: "Paid with" column, "Paid with" filter, "Includes $X to cover processing" under the amount. `js/admin-people.js`: "Paid with" column and the fee line in giving history.
- `db/payments.sql`: ALTER only, adds `payment_label`, `card_last4`, `card_brand` to donations. No new tables, so no grants needed.
- `tools/square-import.mjs`: `--backfill-methods` (dry run unless `--write`, re-runnable, counts only); a normal `--write` import also runs it at the end.
- `tests/n/demo-data.mjs`: payment methods and some covered fees in the demo gifts (the random stream is unchanged).
- `tests/ab/fees.test.mjs`: one expectation updated to the new bank wording (see below).
- NEW `tests/ad/` (22 tests), screenshots in `docs/lanes/staff-shots/` (donations and profile, 1440 and 390).

## Tested
`node --check` on every JS file touched. Full offline suite: `node --test tests/*/*.test.mjs` gave 444 passed, 0 failed. Staff screenshots came from `tests/n/shots.mjs` against the demo server (`?demo=1`). Tests cover sample Square payments for card, Apple Pay, Google Pay, Cash App (with and without cashtag) and ACH; the webhook end to end (store, receipt, monthly thank-you, old database); staff list, filter, sort, CSV; the profile; the receipt; and the backfill (dry run, write, re-run).

## Not verified
- No live Square payment was read. VERIFY items are listed in the header of `pay-method.js`: `wallet_details.brand` = CASH_APP, `wallet_details.buyer_cashtag`, `bank_account_details.bank_name`, `ach_details.account_type` and `account_number_suffix`. Anything missing falls back gracefully (for example "Bank transfer (account ending 6789)" or "Cash App Pay").
- Square reports Apple Pay and Google Pay as ordinary CARD payments as far as I know, so the wallet name comes from the donor's choice, not from Square.
- Backfill against real Square and database was not run (no DDL is allowed and none was applied).
- `donor-giving.js` receipt path is covered only through the shared `labelForRow` test.

## Decisions
- The old ACH label "Bank transfer (ACH) ending 6789" became "Bank transfer (account ending 6789)" when Square gives no bank name; with a bank name it is "Bank transfer (Chase checking ending 6789)" as briefed.
- A choice that contradicts the payment is ignored (chose Cash App, payment is a card: card label).
- Backfill stores a generic name ("Card") when Square returns no details but the donor's choice is known.

## ORCHESTRATOR TODO
1. Apply `db/payments.sql` (the AD block at the bottom; idempotent). Then run `node tools/square-import.mjs --production --env-file <env> --backfill-methods` (dry run), then add `--write`.
2. The live site stores `donations.payment_method` as `card | ach | wallet | cashapp` (`api/square-pay.js` via `fees.methodOfToken`), not `applepay` / `googlepay`. Receipts for wallet gifts therefore read "Digital wallet (Visa ending 4242)" until `js/donate.js` and `api/square-pay.js` (not owned by this lane) record which wallet was used (`applepay` or `googlepay`). The formatter already handles those values.
3. No new env vars, vercel.json changes, or shared header/footer changes.

## Open questions
- Should staff see the full "Includes $X to cover processing" line in the CSV as text (done) or as a separate cents column?
