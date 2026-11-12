# Lane AE report: one person, one profile, and an easy account offer at the end of giving

Brief: Brandon, 13 Nov. Donors must not appear twice, people use different emails, offer an account while giving
("now or later"), especially for monthly gifts, receipt emails link to create an account or view gifts, and the
amount can be changed on the review step without going back.

Design read (docs/ref/skills/design-taste-frontend.md): a preserve-mode change to a trust-first nonprofit checkout.
Kept the existing navy, gold and white system (12px controls, 20px cards, light gold selected states from
css/site-shell.css), labels above inputs, one-line buttons, white surfaces, no em dashes. Nothing adds a required step.

## What was built

### 1. Matching and duplicates (staff)
- `api/admin-people.js`, new action `duplicates.list { email?, limit? }` (one self-contained block, registered with
  `ACTIONS['duplicates.list'] = ...` so no existing line changed). Pairs two DIFFERENT people (a merged address is
  already part of its person) when they have:
  - the same normalized name: case, accents, punctuation, initials, titles (Dr, Rabbi...) and suffixes (Jr, III...)
    ignored, a common nickname read as the full name (Bob = Robert, Liz = Elizabeth, Yossi = Yosef...), first and
    last word only. A single word ("Dana") never matches.
  - the same phone, digits only (leading US 1 and extensions ignored, at least 10 digits, "0000000000" ignored).
  - one Square customer id seen with both emails (donors, gifts and monthly gifts; works before db/square.sql too).
  A name-only pair is marked `strength: 'name'` and the screen says "Name only: check before merging"; if both
  have different phone numbers on file it says so. Groups larger than 8 (a shared office line, a very common
  name) are skipped. It never writes anything: Merge is the existing `merge` action (both histories kept, can be
  separated). Suggested survivor: the member account first, then the most recent gift, then the most given.
- `js/admin-people.js`: a "Possible duplicates" panel at the top of People (closed, with the count; Show lists the
  pairs with why, gifts, and Merge "Keeps x as the main email"), and on each profile, inside "Same person,
  different email?", "This may be the same person as X ... Merge". Confirm text names the address that stays, warns
  when both have member accounts and when only the name matches. The list is cached for a minute and forgotten
  after any merge or separate.
- Signed-in member gives: the account email is used and locked (see 2), so the gift lands on their profile.

### 2. Donate flow
- Step 2 is now email, then first and last name, then phone (ids unchanged, so other lanes' scripts still work).
- Signed in (the member app's Supabase session in this browser's localStorage): email prefilled and read-only,
  name and phone prefilled from the account if empty, "Signed in as x. This gift goes on your account. Not you?".
  "Not you?" unlocks the field for someone else on the same browser. The payload email is forced to the account
  email, and the member's unexpired access token is sent to `/api/intake` as `Authorization: Bearer` (intake does
  not read it yet, see ORCHESTRATOR TODO).
- Signed out: "Have an account? Sign in" opens a password field under the email, on the same step, so the gift is
  never lost (account.html could only be changed for the email prefill, so a round trip that returns to step 2 was
  not possible; signing in here is simpler anyway). The Supabase library is loaded only on that click. A wrong
  address and a wrong password get the same answer; no call anywhere asks whether an address has an account.
  The password field has no `name`, so it is never part of the gift data. Enter in it signs in, it does not jump
  to the review.
- Review: "Change" next to the total opens a panel with the same once/monthly switch, gift buttons and Other
  amount as step 1 (the step 1 controls are moved into the panel and moved back, so there is one state). Total,
  fee line, cover-the-fee sentence, payment choices (monthly turns off bank and wallets) and the Give button update
  as you click or type. Done (or Escape, or Enter in Other amount) closes it; an empty amount says so and stays
  open. If a new amount reaches a level that needs a shipping address, Give takes the donor to step 2 to fill it.
- Thank-you page, not signed in: a card "Create your account to view receipts and manage your gift" with the email
  prefilled (passed from the donate page in sessionStorage for this gift token only, never in the address) and a
  password field, "Create account" or "Maybe later" (remembered for that gift in that tab). Monthly gifts get the
  stronger card "Manage or change your monthly gift any time", gold edge, placed right under the gift. Create
  account = Supabase sign-up with the usual confirmation email back to /account.html, name and phone from the gift
  as profile data. An existing account (Supabase returns no identities, or "already registered") shows "You already
  have an account. Sign in" with a link that fills in the address. Signed in: no card, "This gift is in your
  account. View your gifts" instead. `thank-you.html` now loads `js/config.js` before `js/donate.js`.

### 3. Receipt and monthly emails
- `api/square-webhook.js` (small, separate block plus 2 lines in `notifyOnce`): `hasAccount(email)` looks up the
  profile row and then the auth admin API with the service key (server only) and answers true, false, or null when
  it cannot tell; it never throws. `accountFields()` sets `has_account`, `account_cta` and `manage_url`:
  - account: "View your gifts" -> `/account.html#giving`
  - no confirmed account: "Create your account to view and manage your gifts" -> `/account.html#signup?email=<address>`
  - unknown: "Sign in or create your account to view and manage your gifts" -> `/account.html?email=<address>#giving`
  The monthly welcome's button now goes to `manage_url` instead of `mailto:info@lajdf.com`.
- Templates (design kept, lane J's rule of one button per email kept, so the account line is a link row that the
  email library drops when empty):
  - `donation-receipt.html`: the account line after the tax sentence.
  - `monthly-thanks-02..12.html`: "Manage your monthly gift" -> `manage_url`, above "To change the amount...".
  - `monthly-donor-welcome.html`: its button now reads "Manage your monthly gift".
  - `api/_lib/templates.js` rebuilt with `node tools/build-templates.mjs`.
  Receipts rendered without these fields (staff preview, My giving copy, old saved sends) look exactly as before.
- "PDF email" read as the receipt email that carries the PDF. The PDF itself (api/_lib/receipt-pdf.js, not mine)
  is unchanged. `monthly-safety-briefing.html` matches `monthly-*` but is the newsletter, not a gift email: untouched.

### 4. Account page
- `js/portal.js` reads `?email=` or `#signup?email=` before the Supabase client starts, fills both the sign-in and
  Create account email fields, opens Create account for `#signup`, and takes the address out of the address bar.

## Files changed
- `donate.html` (step 2 and step 3 markup), `thank-you.html` (card markup, `js/config.js` script tag), `js/donate.js`,
  `css/donate.css` (one lane AE block at the end, plus the new secondary button style)
- `js/portal.js` (email prefill only)
- `api/admin-people.js` (duplicates block, registration line, exports line)
- `js/admin-people.js` (duplicates panel and profile suggestion; cache cleared after manual merge/separate)
- `api/square-webhook.js` (has_account block, one `Object.assign` line, the welcome's `manage_url`, exports line)
- `emails/donation-receipt.html`, `emails/monthly-donor-welcome.html`, `emails/monthly-thanks-02..12.html`, `api/_lib/templates.js`
- `tests/ae/duplicates.test.mjs`, `tests/ae/donate.test.mjs`, `tests/ae/emails.test.mjs`, `tests/ae/browser.mjs`
- `docs/lanes/identity-shots/*.png`, this report

## How it was tested
- `node --check` on every JS file touched (all clean).
- `node --test tests/ae/*.test.mjs`: 21 tests, all pass. Name and phone normalization, pairing by name, phone and
  Square id, merged addresses, group cap, survivor choice, the real handler against lane G's fake database (staff
  only, read only, per-profile filter, missing square column), and Merge from a suggestion; donate helpers (session
  read, handoff, sign-up answers), field order, password never named, privacy (no account lookup in browser code,
  no secrets), thank-you markup, account prefill in a sandbox; templates built and rendered in all three states,
  `hasAccount` against a fake auth admin API (confirmed, unconfirmed, none, errors, missing table), and a full paid
  gift through lane A's harness (intake, square-pay, webhook) checking the receipt and monthly welcome data.
- Every `tests/*/*.test.mjs` (44 files): 42 pass. The 2 that fail are other lanes' frozen lists of email merge
  tags, which this brief has to change (see ORCHESTRATOR TODO). With the one-line updates below applied to copies,
  lane B passes 691/691 and lane J 10/10 (copies deleted afterwards).
- `tests/ae/browser.mjs` in headless Chromium against a local static server, every request off localhost blocked,
  `/api` answered in the script, Square's card field and the Supabase client replaced by stand-ins: 59 checks pass
  (review Change: totals, fee, cover sentence, monthly, focus, empty amount, controls back home; signed-in member:
  locked email, account email in the stored gift, token sent, no password field sent, thank-you link; inline
  sign-in: same message for any wrong address or password, Enter does not submit, gift kept; thank-you card once and
  monthly, existing account, confirmation, Maybe later remembered; account prefill and address clean-up; staff
  panel, profile suggestion, Merge and the pair disappearing). No script errors on any page.
- Screenshots in `docs/lanes/identity-shots/`: `review-change-open.png` (+ `-390`), `thank-you-account-once.png`
  (+ `-390`), `thank-you-account-monthly.png` (+ `-390`, `-sent`), `staff-duplicates-panel.png`,
  `staff-people-with-duplicates.png`, `staff-profile-may-be-same-person.png`, `details-signed-in.png`,
  `details-sign-in-open.png`. The card field in the donate shots is a stand-in box (Square's iframe cannot load
  offline). Staff shots use lane N's invented demo data with three invented duplicate pairs added in the script.
  Run: `PLAYWRIGHT_CORE=<path>/playwright-core [CHROMIUM_PATH=<chrome>] node tests/ae/browser.mjs`.

## What I could not verify
- Real Supabase calls: no sign-up, sign-in, or auth admin lookup was made against the shared project (fakes only).
  In particular, how this project's Supabase answers a sign-up for an existing address (no identities vs. an
  error) is handled both ways but not observed live.
- Square's real card form, wallets and 3-D Secure on the changed review step (stand-in only; the payment code
  itself is unchanged).
- Real email sending and rendering in mail clients (Outlook, Gmail dark mode). No email was sent.
- Server-side enforcement of the account email (needs api/intake.js, not mine).

## ORCHESTRATOR TODO
1. Two frozen test lists need the new merge tags (I may not edit other lanes' tests; both verified passing with these lines):
   - `tests/b/email.test.mjs`, in `SAMPLE`, after `founder_number: '7',` add:
     `  account_cta: 'Create your account to view and manage your gifts',`
   - `tests/j/emails.test.mjs`, line 24, `donation-receipt` tags become:
     `['account_cta', 'amount', 'date', 'dedication', 'fee_note', 'first_name', 'frequency', 'fund', 'mailing_address', 'manage_url', 'receipt_id', 'receipt_url', 'signer_name', 'signer_title', 'tax_statement']`
   - `tests/j/emails.test.mjs`, line 40, `THANKS_TAGS` gets `'manage_url'` after `'mailing_address'`.
2. `api/intake.js` (not mine): enforce "a signed-in member gives with the account email" on the server. The donate
   page already sends `Authorization: Bearer <member token>` when signed in. Suggested change in the
   `donation_intent` path: if the header is present, look the user up (`GET <SUPABASE_URL>/auth/v1/user` with the
   publishable key as apikey and the token as Bearer); if valid and `email_confirmed_at` is set, replace
   `record.email` with the user's email. If the token is invalid, keep the typed email (never block a gift).
3. Rate limiting the thank-you sign-up: the sign-up goes from the browser straight to Supabase, not through
   Vercel, so a Vercel firewall rule cannot limit it. Check Supabase Dashboard > Authentication > Rate Limits
   (sign-ups and sign-ins per hour) and that "Confirm email" stays on. `/account.html` must stay in the allowed
   redirect URLs (it already is, the account page uses it).
4. Merge order with the lane editing payment method labels: my edits in `api/square-webhook.js`,
   `api/admin-people.js` are separate blocks (new functions before `notifyOnce` / before `ACTIONS`, one line after
   the data object in `notifyOnce`, the welcome's `data:` line, and one appended exports line at the end of each
   file). `js/admin-donations.js` was not touched.

## Open questions
- Staff cannot yet mark a pair as "not the same person", so a false match keeps showing. If wanted, a small table
  (`people_not_duplicates (a_email, b_email, marked_by, marked_at)`, staff-only RLS like `people_merges`) and a
  "Not the same person" button; not built because it needs new SQL.
- The nickname list is short and conservative (English plus Yossi, Yoni, Shmuli). Add names Brandon's donors use?
- Brief said "a line and button" in the email. Lane J's design rule is one button per email, so the account line is
  a bold link. Switch to a second button if Brandon prefers.
- "Not you?" on step 2 lets someone on a shared browser give under their own email. Keep, or always force the
  signed-in account?
- The thank-you card tells a visitor that an address already has an account (accepted in the brief for that page
  only). Fine to keep?
