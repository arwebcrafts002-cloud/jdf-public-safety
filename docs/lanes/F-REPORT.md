# Lane F report: branded tax receipt and monthly thank-you series

## Files changed
- `emails/donation-receipt.html` (rebuilt: official branded receipt), `emails/monthly-donor-welcome.html` (legal block, goods line, removed the visible placeholder-link paragraph)
- `emails/monthly-thanks-02.html` .. `-12.html` (new, 11 files), `emails/annual-giving-statement.html` (new)
- `api/_lib/statement.js` (new, pure: `goodsInfo`, `buildStatement`, `SIGNER`), `api/_lib/templates.js` (regenerated, 22 templates)
- `api/square-webhook.js`, `db/funds.sql` (`giving_levels.fmv_cents`, default null)
- `tests/f/receipts.test.mjs` (new, 11 tests), `tests/a/offline.test.mjs` (renewal now expects `monthly-thanks-02`), `tests/b/email.test.mjs` (sample data only)

## Behaviour
- Receipt: org legal block (name, DBA, EIN 42-2805708, PO Box), 501(c)(3) and 170(b)(1)(A)(vi) statement, IRS substantiation wording, goods statement, signer block (`SIGNER` constant in statement.js: David Sinai, Founder). Optional rows vanish when empty (phone, address, dedication, fund, payment method, recognition, item value, deductible amount, tax note).
- Goods: no items gives "No goods or services were provided..."; a one-time gift with a tier, `merch_opt_out = false` and level items gives the fair-market-value sentence and deductible amount. If `fmv_cents` is null it says "estimated fair market value to be confirmed", logs, and adds RECEIPT NEEDS ATTENTION to the staff alert. The giving_levels read falls back to no `fmv_cents` column if the SQL is not applied yet, so a missing column cannot block receipts.
- Monthly: payment 1 = receipt + welcome; payment N>=2 = `monthly-thanks-NN` only (it is that month's receipt). 2->02, 12->12, 13->02. N = completed donations on the subscription. idempotencyKey = payment id.
- Monthly thank-yous use only facts from index/programs/technology (no dollar figures, no month numbers, so cycling reads correctly).

## Tested
- `node tools/build-templates.mjs`; `node tests/b/email.test.mjs` (627 pass); `node --test tests/a/offline.test.mjs` (20 pass); `node --test tests/f/receipts.test.mjs` (11 pass); `node --check` on both JS files.
- All 14 lane templates rendered to `tests/f/out/` (git-ignored). Founder receipt screenshotted with headless Chrome and inspected.

## Could not verify
- Real email clients (Outlook, Gmail dark mode). Header banner `https://www.lajdf.com/images/logo/jdf-email-header.png` showed broken in my screenshot because it is not deployed yet; deploy `images/logo/` first.
- Live Supabase (not touched). No real sends.

## Decisions to confirm
- Donor "mailing address" uses the thank-you-items shipping address (`ship_*`) when present; there is no other address field.
- `body_html` carries the statement's gift table (the only raw tag); a dedicated raw tag would be cleaner.
- "Receipt ID" label kept (existing test asserts it); the hero shows "Receipt No.".
- Removed the unconfirmed "$90.50 per patrol hour" and "89.2%" claims from the receipt.
- First row of each key/value table is never dropped by email.js; those rows are always filled.
- Templates have no handwritten signature image, only a line, name and title.

## ORCHESTRATOR TODO
- Apply `db/funds.sql` (adds `giving_levels.fmv_cents`), then have the accountant set `fmv_cents` per level.
- Set `MAILING_ADDRESS` (PO Box 24036, Los Angeles, CA 90024) and optionally `RECEIPT_TAX_STATEMENT`.
- The year-end statement trigger is not built; use `buildStatement()` then `sendTemplate({template:'annual-giving-statement'})`. Add the template to no marketing list (it is transactional).
