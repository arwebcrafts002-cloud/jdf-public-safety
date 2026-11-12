# Lane A report: donations and the payment-to-receipt chain

Branch `lane/a`. Square SANDBOX only. No push, no deploy, no email sent, no secret written to any file.

## What now exists

A donor picks an amount (buttons $18, $36, $180, $618 "A day of patrol", $1,800, $3,600, or their own), a fund, once or monthly, enters name, email, phone, anonymous, dedication (and the existing thank-you-items block for levels), and pays with the Square card form on `donate.html`. They land on `thank-you.html`. The Square webhook alone marks the gift paid, sends the receipt once, alerts staff, and assigns a Founders seat.

```
donate.js ──POST /api/intake──▶ donation_intents row (server validates amount, fund, level)
   │                              returns intentId + token (192-bit, base64url)
   ├─ Square card iframe ─▶ one-time card token (never touches our server)
   └─POST /api/square-pay {token, intentId, idempotencyKey}
        server reads the amount from the STORED intent (the browser's amount is a cross-check only)
        one-time: Square order (line item "Donation: <fund>") + payment (reference_id = intent id) -> donations row, status 'pending'
        monthly : customer + card on file + static-price plan variation for that amount + subscription
   ──▶ thank-you.html?t=<token>  (polls GET /api/square-pay?t=<token> until the webhook has run)
Square ──POST /api/square-webhook──▶ verify HMAC over the RAW body ──▶ donations.status 'completed'
        ──▶ assign_founder_number (one-time, at/above founder minimum) ──▶ receipt (sendTemplate, key = payment id)
        ──▶ staff alert ──▶ (first monthly payment) monthly-donor-welcome
```

"Paid" in the database is `donations.status = 'completed'` (the value `assign_founder_number()` already requires). `pending` is written by `square-pay`, and only the webhook ever writes `completed`.

## Files changed

| File | Change |
|---|---|
| `api/square-pay.js` | Rewritten. POST charges from the stored intent; GET `?t=` is the thank-you status lookup. |
| `api/square-webhook.js` | Rewritten. Signature, event-id idempotency, payments, refunds, invoices, subscriptions, founders, receipt, staff alert, welcome. |
| `api/intake.js` | Donation intents: server-side amount/fund/level validation, returns `intentId` and `token`, no staff email for an unpaid intent, tolerates not-yet-applied optional columns. Other form types unchanged. |
| `api/donation-settings.js` | New. Public read of funds, levels, limits, Founders seat count (a number only, no names). Exports `loadCatalog()` used by intake and square-pay. |
| `donate.html` | Body only: new amount buttons, fund chooser, card box, error line, fund row in the summary, scripts. Header and footer untouched. |
| `js/donate.js` | Card flow, busy lock, fund and level loading, `?fund=&amount=&freq=` presets, and the thank-you page logic. |
| `js/square-pay.js` | Sends `intentId`; reuses the token and key after an unknown outcome; fresh key after a decline. |
| `thank-you.html` | New. Header and footer copied byte for byte from `donate.html` (checked with diff). `noindex`. |
| `css/donate.css` | New. |
| `db/funds.sql` | New: `funds`, `giving_levels`, one-row `donation_settings`, `fund` and `public_token` columns, grants and RLS. |
| `db/square.sql` | Appended: `square_events` (webhook idempotency), `square_plan_variations` (monthly cache), grants. |
| `db/founders.sql` | `assign_founder_number()` now reads seat count and minimum from `donation_settings` when that table exists (still 20 at $3,600 otherwise). |
| `tests/a/` | `harness.mjs`, `offline.test.mjs` (20 tests), `live-sandbox.mjs` (24 checks). |

## Monthly: approach and proof

**Chosen:** one plan, "JDF Monthly Giving", and one **static-price** plan variation per distinct monthly amount, created the first time that amount is used (Square catalog upsert, idempotency key `jdf-monthly-var-<cents>`) and cached in `square_plan_variations`. The price lives in the catalog, so nothing depends on how `price_override_money` is honoured. A second donor at the same amount reuses the variation. Monthly gifts never take a Founders seat.

**Proven in the sandbox (live run):** customer created, card saved from `cnon:card-nonce-ok`, variation `STATIC` at exactly 3600, subscription `ACTIVE`, and Square billed the **first month immediately: invoice `PAID` for 3600**, with a COMPLETED payment of 3600 that carries `customer_id` and no `reference_id`. That real payment and invoice were replayed through the webhook handler: the donation became monthly, completed, linked to the right subscription, no seat, one receipt and one welcome.

**Caveat, unexplained:** my very first hand probes (a plan made through catalog batch upsert, with and without `price_override_money`, and a relative-priced plan with an order template) all went `DEACTIVATED` within seconds with no invoice. The code path in the repo, run twice later, worked both times. I could not reproduce the failure, so I do not know the cause. Square's forum has threads about sandbox subscriptions deactivating without a reason. Treat sandbox subscriptions as slightly flaky, and run a $1 monthly gift in production and cancel it before launch. `price_override_money` is not used, so its behaviour is irrelevant.

## What I tested and how

`node --test tests/a/offline.test.mjs` runs 20 tests with no network (fake database, fake Square). Two mutations (status written as completed by square-pay; receipt claim removed) were each caught by a test.
- Amount validation: good and bad amounts, fractions of a cent, limits; levels and fund recomputed server-side; a browser cannot change the charge.
- Signature: a known HMAC vector made with `openssl`, wrong body, wrong URL, wrong key, missing or short header; a refused request changes nothing.
- Idempotency: concurrent and repeated submits give one Square payment and one row; the same event id twice, and two events for one payment, send one receipt and one staff alert; a late "pending" cannot undo "completed"; the webhook arriving before the pay request is not overwritten.
- Founders: seats 1 and 2 go to $3,600 and $5,000 one-time gifts, $3,599 and monthly get none, each gift once.
- Tax: `tax_statement` is absent from the receipt data unless `RECEIPT_TAX_STATEMENT` is set.
- Thank-you privacy: wrong, truncated, empty token and the intent id all give 404; the response carries no name or email.

`node tests/a/live-sandbox.mjs` (needs `.env.lane`) makes real calls to the Square sandbox with the database faked:
- One-time $18 to the K-9 fund: payment COMPLETED for 1800, order line item "Donation: K-9 explosive detection", note and `reference_id` carry fund and intent.
- Webhook signed with the real sandbox key and the staging URL `https://jdf-preview.vercel.app/api/square-webhook`: gift completed, one receipt, payment_method "Visa ending 5858" from `card_details.card`.
- `cnon:card-nonce-declined` gives Square `PAYMENT_METHOD_ERROR` / `GENERIC_DECLINE`, the donor sees "Your card was declined. Please try another card or contact your bank.", nothing is recorded.
- Same idempotency key sent twice at once: exactly one payment in Square.
- Sandbox refund: gift marked refunded for 1800 (total read from the payment's `refunded_money`).
- The monthly checks above.
- Two read-only calls to the real Supabase confirm `founders_taken()` and `assign_founder_number(p_donation uuid)` exist (the unknown-gift call returns null and changes nothing).

No rows were written to the real database. Sandbox customers, cards, one plan and a few test payments remain in the Square sandbox (harmless). My scratch folder `/tmp/lanea` was deleted.

## What I could not verify

1. **The browser card form.** I cannot click the Square iframe. `js/square-pay.js` mount/tokenize and the click path in `donate.js` are untested in a real session. Headless Chrome only confirmed that `donate.html` and `thank-you.html` load without console errors, that `?amount=618` presets correctly, and that a bad thank-you token shows the safe message.
2. **Apple Pay / Google Pay.** Not built. They need domain verification in Square and (Google Pay in production) approval, none of which I can do.
3. **Real webhook delivery from Square.** Nothing here can register a webhook on the staging URL. Events were built by hand around real payment, refund and invoice objects. The envelope (`type`, `event_id`, `data.object.payment|refund|invoice|subscription`) and the header name `x-square-hmacsha256-signature` are from Square's documentation, not observed. The signature algorithm (HMAC-SHA256 over notification URL + raw body, base64) is implemented to the documentation and tested only against my own vector.
4. **Raw request body on Vercel.** The handler tries `req.rawBody`, then the stream, then falls back to checking the signature against a re-serialised parsed body (authentic only if it matches). It also exports `config.api.bodyParser = false`. Not confirmed on a deployed function; the first real staging event will show. A mismatch fails closed with 401 and a log line.
5. **SQL.** None of the SQL was run (no Postgres here, and I may not run DDL). The new `assign_founder_number()` in particular has never executed; the fake database mirrors its logic.
6. **Square field names I used but did not see in an event:** `refund.payment_id`, `refund.status`, subscription event `subscription.status`. Seen in the real API (not events): payment `reference_id`, `card_details.card.card_brand/last_4`, `receipt_url`, `buyer_email_address`, `refunded_money`; invoice `subscription_id`, `order_id`, `status`, `payment_requests[].computed_amount_money`.
7. **Decline codes** other than `GENERIC_DECLINE` (the list in `donorError`) are from documentation, not triggered.
8. **Same-amount, same-donor ambiguity:** a monthly payment is linked to its subscription by Square customer + amount, then corrected by the `invoice.payment_made` event (exact `subscription_id`). If a donor has two subscriptions at the same amount and the invoice event arrives first, the payment briefly links to the newer one. Rare; receipts are unaffected.
9. **Next charge date** in the welcome email is paid date plus one month, not read from Square.

## Decisions I made (easy to change)

- Online limit $1 to $50,000 (`donation_settings`); larger gifts get a "please call" message. The old intake allowed $250,000; square-pay allowed $50,000. Now one number, in one place.
- Presets are the six in the brief; the old $90 and $360 buttons are gone. $618 is labelled "A day of patrol".
- A one-time gift at the founder level that left the fund on "general" is recorded under the `founders` fund (design doc). If the donor picked another fund it is kept. Donors cannot pick `founders` by hand.
- `/api/intake` no longer emails staff for a donation intent (it is not a gift yet; the webhook alerts staff when it is paid). Other form types unchanged.
- Receipt `idempotencyKey` is the bare payment id; staff alert uses `staff-<payment id>`, welcome `welcome-<subscription id>`.
- If email is not configured the receipt claim is released quietly and the webhook still answers 200; any other send failure releases the claim and answers 500 so Square retries.
- If `square_events` does not exist the webhook still processes (every step is repeatable) and logs it.
- The thank-you page shows amount, fund, frequency, and the donor's own Founders number once assigned. Nothing else.
- Founders seat count is public as a number only (`GET /api/donation-settings` -> `founders`). No names are exposed anywhere; the Founders Wall names stay unpublished until someone builds an opt-in.
- The hosted-checkout fallback is kept: if the card form cannot load, or intake or `square-pay` says "not configured" or is unreachable before any charge, the donor is sent to the old Square link. After an unknown outcome the donor is told to press the button again and is never sent elsewhere.
- `api/_lib/email.js` is imported (lazily, `require('./_lib/email.js')`, matching lane B's CommonJS file) but not created. Without it the webhook logs "email library missing" and still records the gift.

## ORCHESTRATOR TODO

1. **Apply SQL in this order:** `schema.sql`, `founders.sql` (changed function: re-run), `square.sql` (appended), `training.sql` (for `is_staff()`), `funds.sql`. `funds.sql` brings its own grants and RLS. Re-run `grants.sql` if you merge them.
2. **BLOCKER before any real receipt:** `emails/donation-receipt.html` (and `monthly-donor-welcome.html`) still contain the red dashed box "[Tax-deductibility statement and EIN: confirm 501(c)(3) status with David before sending]". Donors would see it. The webhook sends `data.tax_statement` only when `RECEIPT_TAX_STATEMENT` is set. The template needs a `{{tax_statement}}` row that lane B's sender drops when empty (today it only drops `width="38%"` rows), and the placeholder box removed.
3. **Environment (Vercel):** `SQUARE_ACCESS_TOKEN`, `SQUARE_LOCATION_ID`, `SQUARE_ENVIRONMENT`, `SQUARE_API_VERSION=2026-09-16` (the version these tests ran on), `SQUARE_WEBHOOK_SIGNATURE_KEY`, `SQUARE_WEBHOOK_URL` (staging `https://jdf-preview.vercel.app/api/square-webhook`; production its own URL), `RECEIPT_TAX_STATEMENT` (optional), `STAFF_NOTIFY_TO`, `RESEND_API_KEY`, `EMAIL_FROM`, `MAILING_ADDRESS`. `SQUARE_SUBSCRIPTION_PLAN_VARIATION_ID` is **no longer used**. Optional `SQUARE_SUBSCRIPTION_PLAN_ID` to reuse an existing plan.
4. **Square dashboard:** register the webhook (staging, then production) with events `payment.created`, `payment.updated`, `refund.created`, `refund.updated`, `invoice.payment_made`, `subscription.created`, `subscription.updated`. Send a test event and look for a 200, not 401 (raw body check, item 4 above).
5. **`api/health.js`** (not mine): `squareMonthly` checks `SQUARE_SUBSCRIPTION_PLAN_VARIATION_ID`, which is gone. Make it true when the Square variables are set.
6. **Founders page** (`js/founders.js`, `founders.html`, not mine): replace the hard-coded `FOUNDERS_TAKEN = 0` with `fetch('/api/donation-settings')` -> `founders.taken/open/total`. `donate.js` already updates `[data-f-open]` and `window.JDF_FOUNDERS` from it.
7. **Rate limit** `GET /api/square-pay?t=` in the Vercel firewall (token guessing is infeasible at 192 bits but the route is public). `vercel.json` needs no change from this lane; no new public value is needed in `js/config.js`.
8. **Docs:** `docs/SQUARE-SETUP.md` still describes the old scaffold (step 5 patch, the plan variation variable, "untested"). Update it from this report.
9. A $1 production smoke test (one-time and monthly, then refund and cancel) after the webhook is registered.

## Open questions

- David: approve the fund list and levels (they are rows now; he or staff can edit them). Confirm the $50,000 online limit.
- David / accountant: the tax sentence and EIN.
- Is the fund "founders" a real designated fund, or only a label?
- Should a monthly donor be allowed to change the amount? Today staff cancel in the Square Dashboard and a new gift is made.
