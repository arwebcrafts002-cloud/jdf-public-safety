# Lane AB report: bank transfer (ACH), wallets, "cover the fee"

Branch `lane/ab`. Square SANDBOX only. Nothing deployed, no email sent, no DDL run.

## What was built
- **Step 3 payment choice** (`donate.html`, `js/donate.js`, `css/donate.css`): Card (default), Bank account (ACH), and Apple Pay / Google Pay / Cash App Pay only if the Square SDK starts them on that device (the other choices never appear). Monthly gifts are card only; the page says so ("Monthly gifts are by card only..."), because Square's Subscriptions API cannot charge a bank account (it says "ACH payments aren't available through the Subscriptions API").
- **Cover the fee** checkbox under the review summary: "Cover the transaction fee. Add $0.85 so JDF receives the full $18." The summary gets a "Covers processing fee" row, the total and the button update live ("Give $18.85"), and the notice repeats the total.
- **Fee math** (`api/_lib/fees.js`, copy in `js/square-pay.js`): card total = ceil((gift + 0.30) / (1 - 0.029)) in integer cents, nudged up one cent if Square's own rounding would leave JDF short. ACH: smallest total whose net after `min(max(1% of total, $1), cap)` is at least the gift. `ACH_FEE_CAP_CENTS = 500` (see "Facts I could not confirm").
- **Server never trusts the browser** (`api/intake.js`, `api/square-pay.js`): intake stores `amount_cents` = the gift, plus `fee_covered` and `fee_cents` computed from the gift (browser total is never read; only `cover_fee === true` and `payment_method` are used). `square-pay` recomputes the fee at charge time from the stored gift and the **real token type** (`bauth:`/`bnon:` = bank, else card), charges gift + fee, refuses a browser `amount` that does not match, corrects a tampered stored fee, and refuses a bank token on a monthly intent.
- **DB** (`db/payments.sql`, ALTER only): `donation_intents.fee_covered/fee_cents`, `donations.fee_covered/fee_cents/payment_method`, with check constraints. No new tables, grants unchanged. Code tolerates the columns being absent (stores without them) but then a ticked fee would not be charged, so apply the SQL first.
- **Webhook** (`api/square-webhook.js`): receipt still goes out only on COMPLETED. ACH PENDING = no receipt. ACH FAILED marks the gift failed and emails staff exactly once (`ach-failed-<payment id>` idempotency, uses `internal-staff-notification`). Receipt data gets `payment_method` "Bank transfer (ACH) ending 123" and `fee_note` "Includes $0.88 to cover processing". Staff gift alert mentions the fee and bank transfer.
- **Receipt** (`emails/donation-receipt.html`, `api/_lib/receipt-pdf.js`, `api/_lib/templates.js` rebuilt with `node tools/build-templates.mjs`): optional "Processing" row, removed when empty. PDF has the same row.
- **Thank-you page** (logic in `js/donate.js`): pending bank transfer shows "Bank transfers take a few business days; your receipt follows when it clears." and stops polling; failed bank transfer has its own message. Status endpoint now returns `feeCents` and `method`; amount shown is the total paid.

## Receipt accounting note
`donations.amount_cents` is what Square took (gift + fee), so the receipt amount and tax-deductible amount include the covered fee. That is the usual treatment (the donor gave it) but **the accountant should confirm**.

## Tests (all pass: 399 across `tests/*/*.test.mjs`, 15 of them new in `tests/ab/fees.test.mjs`)
- Gross-up math: card net never short and within 1 cent of the brief's formula over thousands of amounts; ACH min ($1), percentage band, cap; known values; browser copy equals server module for both methods (runs the real `js/square-pay.js` in `vm`).
- Intent fields (browser fee/total ignored, monthly always priced as card), server recomputation (tampered amount refused, tampered stored fee corrected, no fee when box not ticked), bank token priced and recorded as ACH, monthly bank refused, donor wording for bank refusals, webhook PENDING/COMPLETED/FAILED, fee note, PDF row, template row.
- Two existing tests needed the new merge tag: `tests/b/email.test.mjs` (sample data gets `fee_note`) and `tests/j/emails.test.mjs` (expected tags for `donation-receipt` include `fee_note`).
- **Live sandbox test**: `node tests/ab/live-sandbox.mjs` (real Square sandbox, fake in-memory DB). Square's sandbox has test bank tokens: `source_id` `bnon:bank-nonce-ok` (succeeds), `bnon:bank-nonce-insufficient-funds`, `bnon:bank-nonce-account-unusable`, `-invalid-account`, `-buyer-refused-payment`, `-failure`. Result: $18 gift + $1.00 fee = $19.00 ACH payment accepted, PENDING with `bank_account_details` (`bank_name`, `transfer_type`, `ach_details.account_number_suffix` confirmed real field names), COMPLETED about a minute later, webhook then sent the receipt with fee note. The failure tokens are accepted as PENDING at creation and become FAILED about a minute later, so failures arrive through the webhook, not as a charge error; the FAILED path (gift failed, one staff alert, no receipt) passed live.
- **Screenshots** in `docs/lanes/payment-shots/` (`node tests/ab/shots.mjs`, local server on `localhost`, sandbox ids): `step3-card.png`, `step3-bank-account.png`, `step3-bank-cover-fee.png`, `step3-card-cover-fee.png`, `step3-card-cover-fee-390.png`. Also checked in a browser: monthly disables Bank account and wallets and shows the note; the total updates ($185.69 monthly at $180).

## Not verified / facts I could not confirm
- **ACH fee cap: $5 used** (`ACH_FEE_CAP_CENTS = 500`, in `api/_lib/fees.js` and `js/square-pay.js`; change both, a test fails if they differ). I could not fetch Square's fee pages (the Payments API docs do not state fees). Brief says one page says $10.
- Square's rounding of its own fee is assumed to be round-half-up to the cent; the card total can be one cent above the true minimum, never below.
- Cash App Pay is billed at a lower rate than cards by Square (not confirmed); it uses the card formula, so it may over-cover by a few cents. Apple Pay / Google Pay are card rate.
- **The Plaid sign-in window, Apple Pay, Google Pay, and Cash App Pay approval could not be driven headless.** Code follows Square's documented API (`payments.ach()`, `ach.tokenize({accountHolderName, intent:'CHARGE', amount, currency})`, `paymentRequest`, `applePay`, `googlePay.attach`, `cashAppPay` with `ontokenization`) but the browser half is untested end to end. In headless sandbox Chrome, Google Pay and Cash App Pay buttons attached fine so their choices appeared; Apple Pay did not (needs Safari + domain verification).
- `payments.ach()` is passed `redirectURI: <origin>/donate.html` and a `transactionId` so banks that sign in by redirect can work; if the donor leaves the page for such a bank, the form state is lost on return (not resumed). Open question: is that acceptable, or should we persist step 1 to sessionStorage?
- Cash App Pay: the donor approves in its own flow; our code then stores the intent and charges. Untested live.
- Wallet and bank tokens skip buyer verification (3-D Secure is for cards).

## ORCHESTRATOR TODO
1. Apply `db/payments.sql` (before deploying this lane).
2. Domain verification for Apple Pay (Square Developer Dashboard > Apple Pay > add domains `www.lajdf.com`, `lajdf.com`, and the staging host `jdf-preview.vercel.app`; host Square's verification file at `/.well-known/apple-developer-merchantid-domain-association`). Google Pay needs no domain file in Square's flow but production access must be enabled for the Square application. Cash App Pay: enable in the Square Dashboard for the seller account.
3. `vercel.json` / CSP: if a Content-Security-Policy is ever added it must allow `web.squarecdn.com`, `sandbox.web.squarecdn.com`, Plaid (`cdn.plaid.com`, `*.plaid.com`), `pay.google.com`, `js.squareup.com`/Square frames. None is set today.
4. **Staff donation view** (`api/admin-tools.js` ~line 649-660, `admin-donations.html`, not my files): add `fee_cents`, `fee_covered` and `payment_method` to the donation row it returns and show "Includes $0.88 to cover processing" and the method. Net to JDF is `amount_cents - Square's fee`, so staff reports of "gift" may want `amount_cents - fee_cents`.
5. `api/receipt.js` (PDF re-download, ~line 32 `COLS` and ~line 53 `data`) and `api/donor-giving.js`: add `fee_cents,fee_covered` to the select and `fee_note: d.fee_covered && d.fee_cents > 0 ? 'Includes ' + money(d.fee_cents) + ' to cover processing' : ''` to the data, so a re-downloaded PDF matches the emailed one. Until then those PDFs omit the row (the amount is still correct).
6. Webhook subscription: `payment.updated` must be enabled (it is for card payments already); ACH completion arrives only as `payment.updated`.
7. Optional: `docs/SQUARE-SETUP.md` is not mine; add a line that bank transfer and wallets are enabled in the Square dashboard.

## Other notes
- New shared file `api/_lib/fees.js` (not in the brief's file list, but needed by both intake and square-pay).
- `tests/h/donate-browser.mjs` (opt-in, not run by `node --test`) prints 4 FAILs on this Mac; I did not investigate or change it.
- Uses lane B's `api/_lib/email.js` `sendTemplate` only through the existing webhook wiring.
- Scratch files removed; no secrets in any committed file.
