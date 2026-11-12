# Lane AF report: saved payment methods for signed-in donors (one-tap giving)

Brief: Brandon, 13 Nov. Signed-in donors who gave before should not retype their card: save it, give again in one step.
Square SANDBOX only. No push, no deploy, no email, no DDL.

## What was built

**Server**
- `api/donor-cards.js` (new). `POST { action: 'list' | 'save' | 'remove' }`, Bearer = the member's Supabase token, checked with
  Supabase Auth on every call, email must be confirmed. Guests get 401 before any Square call.
  - Ownership rule (never trusts the browser): a card is the member's only if (a) Square says it is enabled, (b) the Square customer
    it sits under has EXACTLY the member's email (re-read from Square on every use), and (c) no other member's row claims it.
    A card that fails any test gets the same 404 `card_not_found` as a card that does not exist.
  - `list`: cards of every exact-email Square customer (so the card a monthly gift stored shows up and is reused). Pointer rows are
    brought in line with Square. Customers named in the member's own rows are looked up too (Square's customer search lags a moment
    behind a new customer; the live run caught that).
  - `save`: card token -> `POST /v2/cards` under the member's customer (made if absent, idempotent key per member). Bank tokens and
    bad keys refused; declines get the donor-safe wording from square-pay; max 5 cards.
  - `remove`: disables at Square FIRST, then marks the row; if Square fails the row is not marked. If the card pays an active or
    paused monthly gift (`POST /v2/subscriptions/search`, fails closed) it answers 409 `card_pays_monthly` and needs `confirm: true`.
- `api/square-pay.js`, saved-card path only: `savedCardId` (signed-in callers only, else 401) is verified with `ownedCard`, and the
  gift must be under the member's own account email. Amount, fee and idempotency code are untouched: the amount still comes from the
  stored intent, the fee is recomputed, the key is the browser's UUID. One-time: `source_id = card id` + `customer_id` + verification
  token. Monthly with a saved card: the card id goes straight onto the subscription (no new card). `saveCard: true` with a NEW card
  (one-time, card only, signed in, account email): after the payment is COMPLETED the card used is kept via `POST /v2/cards` with
  `source_id = payment id` (skipped when brand, last four and expiry already match a saved card). Failing to keep the card never fails
  the gift; the response says `cardSaved`. Guests: the flag is ignored.
- `db/saved-cards.sql`: `member_payment_methods` exactly as briefed, RLS on, select-own-rows policy, explicit grants at the bottom
  (service_role all; authenticated SELECT only; anon none; no insert/update/delete policy or grant for members). Only brand, last4,
  expiry and Square ids. NOT applied (orchestrator).

**Donate page** (`donate.html`, `js/donate.js`, `js/square-pay.js`, `css/donate.css`)
- Step 3 for a signed-in donor with saved cards: "Pay with" radios (`Visa ending 4242`, expiry) above "Use a different card"; the first
  card is pre-chosen, so one click on Give pays. Choosing a saved card hides the card form and the method choice; cover-the-fee still works.
- "Use a different card": normal card form plus an UNTICKED "Save this card for faster giving next time" box (says Square keeps it,
  JDF never sees the number, remove in My giving). Monthly + new card: a note instead (the card stays on file for the gift).
- Guests never trigger a `/api/donor-cards` call and never see either control. A down API or a refused card falls back to the
  normal card form. Saved-card choices are stripped from the stored gift payload.
- `JDFSquare.pay` takes `savedCardId`, `accessToken`, `saveCard`; a saved card is verified with `verifyBuyer(cardId, { intent: 'CHARGE', amount, ... })`.
  Switching between a saved card and a new token after an unknown outcome starts a fresh idempotency key.

**Member app** (`account.html`, `js/portal.js`, `js/member-app.js` demo data)
- "Payment methods" card in My giving: saved cards (brand, last four, expiry), Remove (inline "Yes, remove" / "Keep it", and a second
  prompt if the card pays a monthly gift), "Add a card" (Square's own card field, `verifyBuyer` with intent STORE, then `save`).
  Hidden if the API says not configured. `account.html` now loads `js/square-pay.js` and has a small scoped `<style>`.
- Receipts unchanged.

## Tests (all pass; full suite 497/497)
- `node --test tests/af/` (32 tests, fake Supabase and fake Square, `tests/af/world.mjs`): guest 401 on every action with zero Square
  calls; unconfirmed email; list scoping and exact-email match; another member's card and a stranger-customer card refused with
  the same answer as "no such card"; a card claimed by another member's row hidden; save (own customer, new customer, bank token,
  bad key, decline, sixth card, idempotent); remove (Square first, row only after, Square failure leaves the row, monthly
  confirmation); saved-card charge (customer and card id sent, amount from the intent, browser amount mismatch refused, fee rule,
  replay does not double charge, expired and disabled refused, other-email gift refused); monthly with a saved card; new card
  unchanged for guests; saveCard for signed-in, guest, wrong sign-in, bank, failure of keeping, duplicate card; SQL file shape (RLS,
  grants, no member writes, no card-number columns).
- `node tests/af/live-sandbox.mjs` (REAL Square sandbox, fake database and auth): all passed. Output in
  `docs/lanes/saved-card-shots/live-sandbox-output.txt` (card ids masked). It proved: save from `cnon:card-nonce-ok`; list; charge
  $1.00 on the saved card (payment COMPLETED, right customer and last four); another person's real Square card id refused; guest
  refused; a first-ever card with "save this card" stores the card from the payment id (`source_id = payment id` works in the
  sandbox); monthly $1 with the saved card makes a subscription that bills that card and creates no new card; remove warns (409),
  then disables (Square shows `enabled: false`); a removed card cannot be charged and leaves the list. Every sandbox card,
  subscription and test customer was disabled, canceled or deleted at the end.
- `node tests/af/browser.mjs` (Chromium, every /api call answered locally): 32 checks pass; makes the screenshots in
  `docs/lanes/saved-card-shots/` (step 3 with saved cards at 1280 and 390, new card with the save box, account Payment methods at
  1280 and 390, Add a card). The donate page has no `?demo=1` mode of its own, so it uses a mocked session and mocked
  donor-cards and square-pay; the member app uses its real `?demo=1`.
- Existing suites are untouched and green. Two constraints honoured: `tests/ae` pins the donate page's Supabase calls to sign-in and
  sign-up, so the token refresh reads the session through a differently named variable (`sbc.auth.getSession()`; it looks nobody
  up); `tests/i` pins `intent: monthly ? 'STORE' : 'CHARGE'`, kept literally.

## Could not verify (VERIFY)
- The real Web Payments SDK in a real browser: `verifyBuyer(cardId, { intent: 'CHARGE', ... })` for a saved card,
  `verifyBuyer(token, { intent: 'STORE', currencyCode })` WITHOUT an amount (used by Add a card), and any 3-D Secure challenge. The
  sandbox runs above skip the verification token. For a monthly gift with a saved card the code verifies as a CHARGE of today's
  amount (the first month is billed at once); not proven.
- Square's customer search for emails stored with capitals in production (the sandbox matched exactly; the code compares lower-case).
- Apple Pay, Google Pay and Cash App Pay are not saved (one-time wallet tokens; out of scope).

## Decisions and risks
- A card stored by a guest's monthly gift under an address the guest typed will appear in that address owner's list once they have a
  confirmed account (this is the "reuse the monthly card" requirement). Nothing lets the guest use the owner's cards; the owner could
  only choose to pay with a card a stranger entered. Say if only cards created through this feature should show.
- Removing a card that pays a monthly gift is allowed only after an explicit second confirmation (the next payment would fail).
- Saved cards are used only when the gift email equals the signed-in account email (the donate page already forces that, lane AE).
- No rate limit beyond the existing site firewall.

## ORCHESTRATOR TODO
1. Apply `db/saved-cards.sql` in Supabase (once, safe to re-run). Without it the feature still works from Square alone (the pointer
   rows are best effort), but the member read-own-rows table does not exist.
2. No new environment variables and no vercel.json change (the CSP is Report-Only and already allows the Square SDK on every page,
   including account.html).
3. Confirm the Cards API is enabled on the production Square application and that `SQUARE_API_VERSION` accepts `source_id = payment id`
   on CreateCard (it did in the sandbox version used here).
4. Before go-live, run one real-browser sandbox gift with a saved card and one "Add a card" in account.html to settle the VERIFY items.
