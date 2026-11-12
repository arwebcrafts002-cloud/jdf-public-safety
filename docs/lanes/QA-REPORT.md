# Lane QA report: read-only audit

**Audited code:** commit `dfcfa4f` on `lane/qa`, which matches `main` from when the lanes started. Lanes A, B and C are changing several of these files right now, so each code finding cites file and line **at that commit**. Re-check each one on the merged branch before closing it.

**Live sites:** staging https://jdf-preview.vercel.app and production https://www.lajdf.com (also bare https://lajdf.com). Browser runs on 12 Nov 2026 (UTC) with Playwright 1.65 / Chromium headless shell 158.

**Changed in the repo:** only this file and `tests/qa/*.mjs`. No site file was touched. Screenshots are in `qa-out/` (git-excluded, not committed).

**Real actions taken (and nothing else):**
- **One** help-widget question was submitted on **staging only**, from `/report-concern` at 1440 px, at 2026-11-12 06:47:16 UTC. Email `qa-test@lajdf.com`, name "QA lane test", topic "Website problem". `/api/intake` answered `200 {"ok":true}` and the "Question sent" panel showed. Staging writes to the shared (production) database, so this created **one row in `contact_messages`**. If Resend is configured on staging, it also sent **one staff alert email** to `STAFF_NOTIFY_TO`. I could not delete the row: there is no `.env.lane` in this worktree, so no service key. See ORCHESTRATOR TODO 1.
- No donation, no sign-up, no sign-in, no widget submit on production. The API probes listed in section 4 were all requests the endpoint rejects before it stores, charges or emails anything.

---

## 1. Findings, ranked

Severity: **High** = fix now where the feature is live, otherwise before it goes live. **Medium** = fix soon. **Low** = worth doing. No Critical findings: no secret in any public file, every table has row level security, and every sensitive path answers 404 (two config files are the exception, see L1).

**At a glance:** 3 High, 9 Medium, 20 Low.
- The two most urgent are already live on production:
  - **H2:** `/api/square-pay` is configured with production Square keys and has no rate limit.
  - **H3:** the configured production webhook would receipt any Square payment as a donation.
- The browser pass on both hosts was clean: no console errors, broken links, overflow or stretched images.
- The one user-facing gap is **M2**: there is no persistent 911 button on phones.

### High

**H1. Training addresses: the 24-hour window is not enforced in the database or in the email.**
- Where: `db/training.sql:254-258` (policy `locations_read_registered`), `api/training-notify.js:92`, `js/portal.js:121,136`.
- What: an approved member with a confirmed seat can read the venue and address as soon as they register, however far off the class is. The confirmation email (`training-notify.js:92`) also carries the address at registration time.
- Repro (code reading; no member account was used): an approved member registers for every scheduled session. The trainings page then shows each address ("The location is now shown below", `portal.js:136`) and each confirmation email contains it. The member then cancels everything. This is the enumeration attack that `docs/ref/OPEN-QUESTIONS.md` describes.
- Fix: in the policy, add `and s.starts_at <= now() + make_interval(hours => ADDRESS_REVEAL_HOURS)` where the constant is 24, set in one SQL function so it lives in one place. The confirmation email must **not** include the address. Only the reminder sent inside the window should carry it.
- **Cross-lane conflict:** lane C's brief allows the address in "that attendee's confirmation or reminder". If the confirmation goes out at registration, it bypasses the database rule. Recommend: address in the reminder only, or in the confirmation only when registration happens inside the window.

**H2. Card testing on `/api/square-pay`, which is live on production now: no rate limit, no bot check, $1 minimum.**
- Where: `api/square-pay.js:45` (`MIN_CENTS = 100`), `:196-230`. The handler accepts a `text/plain` body (`:203-204`), so another website can post to it without a CORS preflight.
- **Live today:** production `/api/health` reports `squarePayments: true`, `squareEnvironment: "production"` and `squareWebhook: true`. The production donate page still sends donors to the hosted checkout, but the endpoint itself takes requests from anyone who calls it directly.
- What: a donation form that charges $1 with no rate limit and no buyer verification is the standard target for stolen-card testing. Card tokens are made with the public application id in `js/config.js`. The likely result is Square freezing the account, plus dispute fees.
- Repro: not run on production (it would be a real charge attempt). I did not POST to `/api/square-pay` on production at all. `GET` answers 405.
- Fix, now (the order below is the priority):
  - (a) a Vercel firewall rate-limit rule on `/api/square-pay`, for example 5 requests per 10 minutes per IP (see ORCHESTRATOR TODO 4);
  - (b) reject anything that is not `Content-Type: application/json`, and check the `Origin` header against the two site hosts;
  - (c) call Square's `payments.verifyBuyer()` in `js/square-pay.js` and pass the verification token;
  - (d) consider a higher online minimum (David's call).
  - Until (a) is in place, removing `SQUARE_ACCESS_TOKEN` from the production project switches the endpoint to `503 not_configured`. The live donate page does not need it, since it still uses the hosted checkout.

**H3. The Square webhook treats every payment on the Square account as a donation and emails a donation receipt for it.**
- Where: `api/square-webhook.js:145-217` (`onPayment`). There is no `location_id` check and no check that the payment came from the donation flow.
- What: Square sends the application's webhook events for the whole seller account, every location. Any non-donation payment, such as an in-person sale, a coverage invoice, merch, or another location, would be stored in `donations` and its payer would get "Thank you for your gift" with a JDF receipt number. A charitable receipt for something that was not a gift is a tax-compliance problem.
- **Live today:** the production webhook is configured (`squareWebhook: true`; unsigned and forged posts are refused with 401). If Square is delivering events to it, every payment on the account is already going through this code. Today's donations come through the hosted checkout, so this path is the one that matters.
- Repro: code reading. Confirm with a sandbox payment taken at a second location or through a Square invoice.
- Fix:
  - at the top of `onPayment`, add `if (payment.location_id !== process.env.SQUARE_LOCATION_ID) return;`;
  - only treat a payment as a donation if it is ours: the embedded flow (`reference_id` set by `square-pay.js:139`, or a note marker), the donation payment link's order, or a known subscription;
  - log everything else and do not receipt it.

### Medium

**M1. A refund can be undone in the database by a later `payment.updated` event.** (Live: the production webhook is configured.)
- Where: `api/square-webhook.js:150-166` writes `status` from `payment.status` on every payment event. Square keeps a refunded payment at `COMPLETED` and only adds `refunded_money`.
- What: when `refund.updated` (COMPLETED) arrives before the matching `payment.updated`, `onRefund` sets `refunded`, and then `onPayment` sets it back to `completed`. Two partial refunds also overwrite each other (`:226-231`, as the code comment admits).
- Fix:
  - in `onPayment`, do not change `status` when the row is already `refunded` or `partially_refunded`;
  - better, derive the refund state and total from `payment.refunded_money` on every payment event, and drop the per-refund arithmetic.

**M2. Phones and tablets have no always-visible 911 button. The persistent call button is the hotline.**
- Where:
  - `css/style.css:2015-2018` hides the header "Emergency line, Call 911" button at 1080 px and below;
  - the mobile menu (`index.html` about line 164, same in every page header) has a hotline `tel:` link but no `tel:911`;
  - the sticky bar (`js/motion.js` near the end, `.x-sticky`) offers only "Donate" and "Hotline".
- Repro: open https://www.lajdf.com/report-concern at 390 px wide and scroll down. The bar at the bottom says Donate | Hotline. The browser pass confirmed `headerCall911Visible: false` at 390 px on `/report-concern` and `/contact`. The page content itself is right (see the looks-good list).
- Fix:
  - on `/report-concern` and `/contact`, make the sticky bar "Call 911 | Hotline", or add 911 to it on every page;
  - add a red `tel:911` button above the hotline in the mobile menu.
  - This touches the shared header and `motion.js`, so it is an orchestrator decision (ORCHESTRATOR TODO 6).

**M3. Unauthenticated form endpoint: no rate limit, and every submission emails staff.**
- Where: `api/intake.js:182-221`. Every accepted POST writes a row in the shared database and sends a staff email (`:162-180`). The only bot defence is the honeypot (`:195`). The handler also accepts `text/plain` bodies from any site (`:188-191`).
- Repro: section 4 shows a cross-site `text/plain` POST is parsed and answered 422 when its fields are invalid. With valid fields it would be stored. Not repeated with valid fields, by design.
- Fix: a Vercel firewall rate-limit rule on `/api/intake` (for example 10 per minute per IP); require `application/json`; add Cloudflare Turnstile to the public forms if spam appears.

**M4. Member sign-up has no CAPTCHA.**
- Where: `js/portal.js:58-66` (`signUp`) and `:72` (`resetPasswordForEmail`). `db/training.sql:21` itself recommends a CAPTCHA.
- What: anyone can create accounts in bulk. Each sign-up makes Supabase send a confirmation email from JDF's sending domain to any address the attacker types, which can be used to mail-bomb strangers and damages the domain's sender reputation.
- Fix: turn on Supabase Auth CAPTCHA (Turnstile) and pass `options.captchaToken` in `signUp`, `signInWithPassword` and `resetPasswordForEmail`. Needs a site key and a secret (ORCHESTRATOR TODO 5). Lane C owns `portal.js`.

**M5. No Content-Security-Policy and no Permissions-Policy.**
- Where: `vercel.json:46-77`; confirmed absent in the live response headers on both hosts (section 4).
- What: the member pages keep the Supabase session in `localStorage`, and the donate page will host Square's card iframe. A CSP is the main backstop if any XSS ever lands. The code is CSP-ready: there are no inline `<script>` blocks and no inline event handlers. There are inline `style=""` attributes, so styles need `'unsafe-inline'`.
- Fix: ship it as `Content-Security-Policy-Report-Only` first, watch the browser console on every page (including the Square sandbox card form), then switch to enforcing. The exact value is in ORCHESTRATOR TODO 3. **VERIFY** the Square hosts against Square's current Web Payments SDK CSP page before enforcing.

**M6. Lane test scripts would be published.** `.vercelignore` does not list `tests/` (or `qa-out/`). Once lanes commit `tests/<lane>/*.mjs`, every one of them is downloadable from the live site. Armand deploys with the CLI from his machine, so a local `qa-out/` folder would be uploaded too. Fix: ORCHESTRATOR TODO 2.

**M7. The Vercel Security Checkpoint may block Square's webhook calls.**
- Repro: three probe runs from this machine's IP, each requesting the paths in section 4 one at a time (the first back to back, the others 1.2 to 2.2 s apart), were cut off with `403`, `X-Vercel-Mitigated: challenge`, `Retry-After: 30` and the "Vercel Security Checkpoint" page.
  - Each time it started right after the requests for `/.env*` and `/.git/*`, so the trigger looks like probing for secret files rather than plain speed.
  - Once triggered, **every** request from the IP was challenged, API calls and static files included. That held even for a real headless browser, which could no longer pass.
  - Production, flagged at about 06:30 UTC, answered plain requests normally again when next tried at 07:17. Staging, flagged between 07:00 and 07:10, was still challenging at 07:21 and cleared at 07:24, after 15 to 20 minutes.
  - The challenge is good protection for the site. The problem is that a server cannot solve it.
- What: Square delivers webhooks from a small set of IPs. If any rule (this one, Bot Protection, or Attack Challenge Mode during an incident) ever challenges those IPs, Square gets a 403. Donations would then not be recorded and receipts not sent, silently, until Square gives up retrying.
- Fix: in the Vercel firewall, add a bypass (skip) rule for `/api/square-webhook`. The function checks its own HMAC signature, so it does not need the challenge. Then confirm in the Square developer dashboard that test deliveries get 200 or 401, not the checkpoint (ORCHESTRATOR TODO 4).

**M8. A member promoted from the waitlist is never emailed.**
- Where: `db/training.sql:216-222` (`cancel_registration` promotes the next member and clears `notified_at`).
- What: only the member's own browser calls `/api/training-notify`, right after they register (`portal.js:137-139`). Nobody calls it for the promoted member, so they are not told they now have a seat.
- Fix: lane C's brief covers this. Verify that the promotion triggers an email, either from a server-side function after the RPC or from a staff action.

**M9. Production's link-preview image is missing: `og:image` answers 404.**
- Where: all 14 public pages set `<meta property="og:image" content="https://www.lajdf.com/images/og-share.jpg">` (for example `index.html:19`). `images/og-share.jpg` is not in the repo at `dfcfa4f`.
- Repro: `https://www.lajdf.com/images/og-share.jpg` answers **404**. Staging, deployed 06:46 UTC from newer files, answers 200 (62 KB JPEG). Sharing any production page on WhatsApp, Facebook, iMessage or LinkedIn shows no image.
- Fix: commit `images/og-share.jpg` (1200x630) to the repo and deploy production. My link check covered `<a href>` only, so this was found by reading the head tags; meta image URLs are now worth adding to the check.

### Low

| # | Where | Finding | Fix |
|---|---|---|---|
| L1 | `/vercel.json`, `/.vercelignore` on all three hosts | Both answer **200** and are publicly downloadable. `.vercelignore` lists every hidden folder (`db/`, `docs/`, `tools/`, `emails/`), so it is a map of what is not served. | Add redirects in `vercel.json` (ORCHESTRATOR TODO 7). Long term, serve the site from a `public/` folder so config never sits in the web root. |
| L2 | Production response headers | HSTS on `www.lajdf.com` is `max-age=63072000` without `includeSubDomains`. Staging has it, because `vercel.app` is preloaded. | Once every `lajdf.com` subdomain is HTTPS, send `Strict-Transport-Security: max-age=63072000; includeSubDomains; preload` (ORCHESTRATOR TODO 3). |
| L3 | `api/square-webhook.js:256-299` | Signed events are not de-duplicated by `event_id`, and their age is not checked. Replaying an old `subscription.updated` could re-activate a cancelled monthly gift in the database. Low because it needs a captured signed request. | Store processed `event_id`s (unique) and skip repeats. Ignore events older than the row's last update. |
| L4 | `api/square-pay.js:110-115`, `api/square-webhook.js:191-193` | The donor upsert is keyed on email with `merge-duplicates`. Anyone who pays $1 with another person's email overwrites that donor's name and phone. Separately, an `/api/intake` intent made with someone's email and amount could add dedication text to their hosted-checkout gift (`square-webhook.js:186-198`; needs their email, amount and timing). | Only fill empty donor fields on conflict. Return the intent id from `/api/intake` and pass it through checkout, as `DONATION-DESIGN.md` already plans. |
| L5 | `db/training.sql:189-191` | Re-registering after a cancel resets `notified_at`, so a member can cancel and re-register repeatedly, and each cycle emails them and staff again. | Rate-limit per member, or keep `notified_at` set and only clear it on a real status change by staff. |
| L6 | `db/founders.sql:97-100` | `founders_taken()` has no `grant execute ... to anon`, so the public seat counter cannot call it when it is wired up. `js/founders.js` uses a constant today. | Add `grant execute on function founders_taken() to anon, authenticated;` in that file's grants section. |
| L7 | `db/founders.sql:55-89` | A founder seat stays assigned after the gift is refunded. | A policy question for David. If refunds should free the seat, clear `founder_number` in `onRefund` on a full refund. |
| L8 | `db/grants.sql:20-22` | `authenticated` gets select, insert, update and delete on six tables. Row level security makes this safe today: every write policy requires `is_staff()`. But any future permissive policy would be wide open. | Defence in depth: grant members `select` only. Keep writes for staff behind a separate grant or the `SECURITY DEFINER` functions. |
| L9 | `api/health.js` | Public, and it tells anyone which integrations are configured (booleans only, no values). Small reconnaissance value. | Acceptable as is. Optionally require a header token, or return only `ok`. |
| L10 | images | The logo PNG is 466x469 and **299 KB**, shown at 42 to 84 px. Seven byte-identical copies sit in `images/` (`jdf-official-badge.png`, `logo.png`, `jdf-badge*.png`, ...). The 24 JPEGs total **14.1 MB**, 600 to 750 KB each. | Export the logo at 168 px (2x of 84) as WebP or PNG, about 15 KB, and delete the unused copies. Re-encode the photos at about 1600 px wide, quality about 75, with `srcset` for phones. |
| L11 | `css/style.css:8` | Google Fonts loads through a CSS `@import`, a render-blocking chain (HTML, then style.css, then fonts CSS, then font files). It also sends every visitor's IP to Google. | Self-host Inter and Outfit as `woff2`, or at least move to `<link rel="preconnect">` plus `<link rel="stylesheet">` in the head. |
| L12 | `css/motion.css:410`, `:471-473` | Under `prefers-reduced-motion`, the donate page's sponsor bars still slide in with a 1.4 s transition. The reduced-motion block turns off animations, not transitions. | Add `.x-fund i::after { transition: none; transform: none; }` to the reduced-motion block. |
| L13 | all pages | Internal links are written as `about.html`, so every click is a 308 redirect to `/about` (20 of the 44 internal links checked). | Link to the clean URLs (`/about`). Cosmetic and performance only. |
| L14 | `/account`, `/trainings`, `/admin` at 390 px | The sticky "Donate / Hotline" bar shows on the member and staff pages. | Skip the sticky bar when `body[data-portal]` is set. |
| L15 | `index.html:184` | Production (and the repo) say "Units on patrol in Zone 1 right now" next to a pulsing live dot. It is static text with no live data behind it. Staging's newer deploy already reads "Patrol and dispatch, 24/7, in Zone 1", still with the dot. "24/7" staffing is an open question for David (`OPEN-QUESTIONS.md`). | Keep the wording to what David confirms. Drop "right now" and the live dot unless they are wired to real status. |
| L16 | `tools/lib.mjs:6`, `tools/portal-rls-test.mjs:3` | `lib.mjs` reads `../code-repo.txt` at import and throws if it is missing. It is not in the repo. `portal-rls-test.mjs` imports `lib.mjs` from an absolute OneDrive path. Neither runs from a fresh checkout. Both answer 404 on the live sites, so this is not exposure. | Lane C is extending `portal-rls-test.mjs`. Make the import relative and the repo path optional. |
| L17 | donate page, 390 px | The floating "Ask us" button sits over the right edge of the `$36` amount tile and the hero buttons. Tapping that corner opens the widget instead. | Hide the button while the donate form is in view, or move it above the sticky bar area on small screens. |
| L18 | `https://lajdf.com` | The bare domain serves the whole site (200) instead of redirecting to `www`. Canonical tags point to `www`, so search is fine. But a member who signs in on one host is signed out on the other, since the Supabase session is per origin, and both hosts must be on the Supabase redirect allow-list. Which one is the main address is still an open question for Brandon. | In Vercel > Domains, set `lajdf.com` to redirect (308) to `www.lajdf.com`, or the reverse. |
| L19 | any unknown URL | 404s show Vercel's bare "NOT_FOUND" text with a request id, not a JDF page with the hotline and a way back. | Add a `404.html` page; Vercel serves it automatically. |
| L20 | static responses | Pages and assets are served with `Access-Control-Allow-Origin: *` (Vercel's default for static files); API answers carry none. Harmless today, because nothing private sits in a static file. | No action. Noted so nobody puts private data in a static file later. |

---

## 2. Browser pass

**Scope.** Both hosts, two widths:
- 1440x900 desktop;
- 390x844 phone, with mobile emulation, touch and 2x pixel density.

**Pages:** all 14 in `sitemap.xml` plus `/account`, `/trainings` and `/admin` (`/donate` is already in the sitemap), so 17 pages x 2 widths x 2 hosts = 68 page runs.

**How each page was checked:**
- **`?still` load:** layout, images, links, the 911 order, then a full-page screenshot plus a first-screen screenshot.
- **Normal load:** hero animation and scroll reveals.
- **Fresh context with `prefers-reduced-motion: reduce`:** `/`, `/founders`, `/donate` and `/training` at both widths.

**Deployments under test:**
- Production was last deployed 04:57 UTC and its `donate.html` matches the repo byte for byte.
- Staging was redeployed at **06:46:10 UTC**, a minute into my staging run, and is ahead of the repo. It already carries lane A's donate changes: fund chooser, embedded card form, "Give now" button. Staging home at 1440, which certainly loaded before the redeploy, was re-run on the new deploy. `/about` at 1440 loaded within seconds of the redeploy and may have seen either version. Every other staging result is from the 06:46 deploy.

**Screenshots** (in `qa-out/`, git-excluded):
- `qa-out/<staging|production>/<1440|390>/<page>.png` (full page) and `<page>-top.png` (first screen);
- at 390, `<page>-sticky-bottom.png`;
- `widget-validation.png`, `widget-submitted.png` (staging only), `coin-front.png` and `coin-back.png`, `home-hero-motion.png`, `home-hero-finished.png`.
- Raw data: `qa-out/results-<host>.json`, `qa-out/results-hero-<host>.json`, `qa-out/exposure-prod.json` (production and bare), `qa-out/exposure-staging.json`, and the run logs `qa-out/run-*.log`. `run-exposure-plainfetch.log` shows the checkpoint taking over.

| Check | Staging | Production | Notes |
|---|---|---|---|
| Page loads | 34/34 answered 200 | 34/34 answered 200 | `/trainings` and `/admin` send a signed-out visitor to `/account`, as intended |
| Console errors or warnings | 0 | 0 | |
| Uncaught page errors | 0 | 0 | |
| Failed requests | 0 | 0 | |
| HTTP 4xx/5xx sub-requests | 0 | 0 | The site never requests `og-share.jpg`; social scrapers do (M9) |
| Broken links (`<a href>`, internal + external, incl. the Square checkout link) | 0 of 44 | 0 of 42 | 20 internal links take a 308 hop from `x.html` to `/x` (L13). In-page anchors all have targets. |
| Horizontal overflow at 390 | none on any page | none on any page | `html` and `body` both set `overflow-x: hidden`, so the check also hunted for unclipped elements past the right edge: none |
| Overlapping text | none | none | Checked every pair of text boxes from different blocks, skipping fixed bars and closed `<details>` |
| Clipped text in buttons or headings | none | none | |
| Broken images | none | none | All lazy images loaded after scrolling |
| Stretched images | none | none | Logo is 466x469 shown at 42/60/84 px with `object-fit: contain`, so it is not stretched; it is just heavy (L10) |
| Logo in the founders coin | loads (200) | loads (200) | SVG `<image>`, square box, not stretched |
| Sticky bar | hidden at 1440 (by design, 980 px and below only); at 390 it appears after 520 px of scroll | same | Does not overlap the "Ask us" button (button at y 708-758, bar at y 766-832), does not cover the last footer line, absent on `/donate`. Links: Donate, Hotline (see M2) |
| Help widget opens | yes, focus goes to the question box | yes | Panel fits the screen at both widths |
| Widget: 911 line first | yes ("call 911, then the hotline") | yes | |
| Widget: empty question | "Type your question first.", field flagged, **no network call** | same | |
| Widget: bad email | "Enter an email address so we can reply.", field flagged, **no network call** | same | |
| Widget: Escape | closes, focus returns to the button | same | |
| Widget: real submit | **once, staging only** (see top): 200, "Question sent" shown | **not submitted** | |
| Founders coin | click/tap flips it (`aria-pressed=true`, rotateY 180), Enter flips it back; real `<button>` | same | 20 seats and 20 plaques drawn; "All 20 founding seats are open" |
| Hero animation | finishes in 1.3 to 2.0 s on all 12 hero pages at both widths; every word ends fully visible | same | `/donate` and `/founders` use their own hero without the word animation |
| Scroll reveals (normal motion) | every reveal element arrives after scrolling | same | |
| Reduced motion | no word split, no radar canvas, no infinite animations, nothing left hidden | same | One leftover: the donate sponsor bars still slide in for 1.4 s (L12) |
| `?still` | works as a reduced-motion switch | same | |
| 911 first on reporting pages | `/report-concern` and `/contact`: 911 comes before the hotline and before the form in the page body, inside the first screen at both widths | same | Header "Call 911" button hidden at 390 (M2) |
| Member pages signed out | `/account` shows the sign-in form; Supabase is configured on both hosts | same | |

False alarms found and fixed in my own script (none of these is a site bug):
- **Smooth scroll:** the site sets `scroll-behavior: smooth`, so fast scroll steps never reached the bottom. The script now scrolls with `behavior: 'instant'`. Fixed before the full runs.
- **Closed FAQ answers:** text inside closed `<details>` reports positions but is not painted. It is now skipped. Fixed before the full runs.
- **Hero timing:** in the full runs the hero check sometimes started before `motion.js` added `.is-ready`, so about half the hero pages showed "words hidden, nothing running". The check now waits for that class, then for the animations to finish. The hero row above comes from the separate `--hero-only` run with the fix: 48 of 48 pass.
- **Hidden donate steps:** the full runs flagged two `h2.x-h` headings on `/donate` as reveals that never arrived. They are 0x0 elements inside form steps that are not shown yet. Zero-size elements are now skipped.

---

## 3. Code security review

Read line by line: every `api/*.js`, every `db/*.sql`, `vercel.json`, `.vercelignore`, `js/config.js`, `js/portal.js`, `js/widget.js`, `js/donate.js`, `js/founders.js`, `js/main.js`, `js/motion.js`, the start of `js/square-pay.js`, and the script and style tags of every page. `tests/qa/static-audit.mjs` repeats the mechanical parts offline.

| File | Auth | Input validation | CORS | Signature | Rate limit | Secrets / error leakage | Result |
|---|---|---|---|---|---|---|---|
| `api/intake.js` | none (public forms), honeypot only | Good: type allow-list via `hasOwnProperty`, length caps, email regex, amount 1 to 250,000, level recomputed on the server, ZIP and state regex | none set: cross-site JSON is blocked by preflight, but `text/plain` is accepted | n/a | **none** (M3) | Only error codes reach the client; logs truncated to 12 chars | M3 |
| `api/square-pay.js` | none (public) | Good: UUID idempotency key, amount in cents with min and max, donor fields capped, never trusts cents from the browser | none set; accepts `text/plain` | n/a | **none** (H2) | Only safe messages returned; raw Square errors only in logs | H2, L4 |
| `api/square-webhook.js` | HMAC | Event type switch; handlers mostly idempotent | n/a | **Good:** HMAC-SHA256 over URL + raw body, `timingSafeEqual`, fails closed (401) without a raw body. Not yet verified on Vercel (`VERIFY` notes) | n/a (signature) but see M7 | Generic `{ok:false}` answers | H3, M1, L3 |
| `api/training-notify.js` | **Good:** user's Supabase token, re-checks approved + email confirmed + live registration with the service key | session id format checked | none | n/a | one email per registration (atomic claim), but see L5 | HTML-escaped; no details returned | H1 (address), M8 |
| `api/health.js` | none | n/a | none | n/a | n/a | booleans only, never values | L9 |
| `db/schema.sql`, `db/square.sql` | | | | | | RLS on every table, no policies, so only the service key reaches them | good |
| `db/training.sql` | | | | | | RLS on all six tables; members cannot update `profiles` (no policy; only `update_my_profile` for name and phone); blanket `revoke execute ... from public, anon` (`:268-269`); every `SECURITY DEFINER` function has `set search_path = public` | H1, M8, L5 |
| `db/founders.sql` | | | | | | `assign_founder_number` revoked from public, anon and authenticated; advisory lock plus unique index stop double seats | L6, L7 |
| `db/grants.sql` | | | | | | anon: `training_tracks` select only. authenticated: CRUD on six tables, safe only because of RLS | L8 |
| `vercel.json` | | | | | | X-Frame-Options DENY, nosniff, Referrer-Policy, and no-store plus noindex on member pages. **No CSP, no Permissions-Policy** | M5, L1, L2 |
| `js/config.js` | | | | | | Publishable Supabase key and Square application and location ids only: public by design. No secret anywhere in `js/` or `*.html` (static audit pattern scan) | good |
| `js/portal.js` | Supabase Auth | every database value goes through `esc()` before `innerHTML` | | | sign-up without CAPTCHA (M4) | | M4 |
| `js/widget.js`, `js/donate.js`, `js/founders.js`, `js/motion.js` | | `innerHTML` only with static strings, numbers, or `encodeURIComponent` output | | | | | good |

SQL notes:
- No `SECURITY DEFINER` function lacks a fixed `search_path`. They use `public` rather than `''`, which the Supabase linter accepts, and every cross-schema reference (`auth.users`) is qualified.
- Function grants depend on run order: the blanket revoke lives in `training.sql`, so `training.sql` must run before `founders.sql`, as `grants.sql:1` says. If `founders.sql` ever runs first on a fresh project, `founders_taken()` stays callable by PUBLIC. That is harmless, since it returns a count.

---

## 4. What the public deployment exposes

`.vercelignore` keeps `db/`, `docs/`, `tools/`, `emails/`, `images/logo/src/`, `*.md`, `*.sql`, `*.py`, `*.sh`, `.env*` and `package-lock.json` out of the upload. It does **not** list `tests/`, `qa-out/`, `vercel.json` or `.vercelignore` itself (M6, L1).

**Paths requested** (redirects followed). Tested with `tests/qa/exposure.mjs`: production and bare at 07:17 to 07:25 UTC, staging at 07:24 to 07:30. The `.env` and `.git` rows come from earlier curl and fetch runs (06:30 to 07:05) on all three hosts. They are not repeated, because requesting them gets the IP challenged (M7):

| Path | staging | www.lajdf.com | lajdf.com |
|---|---|---|---|
| `/db/schema.sql`, `/db/grants.sql`, `/db/training.sql`, `/db/founders.sql`, `/db/square.sql`, `/db/` | 404 | 404 | 404 |
| `/docs/`, `/docs/SQUARE-SETUP.md`, `/docs/ref/*.md`, `/docs/lanes/QA-REPORT.md` | 404 | 404 | 404 |
| `/tools/lib.mjs`, `/tools/portal-rls-test.mjs`, `/tools/build_emails.py`, `/tools/email_page.tpl.html` | 404 | 404 | 404 |
| `/emails/donation-receipt.html` (308 to `/emails/donation-receipt`), `/emails/` | 404 | 404 | 404 |
| `/.env`, `/.env.lane`, `/.env.local` | 404 | 404 | 404 |
| `/.gitignore`, `/.git/config`, `/.git/HEAD` | 404 | 404 | 404 |
| `/images/logo/src/*` | 404 | 404 | 404 |
| `/package.json`, `/package-lock.json` | 404 | 404 | 404 |
| `/api/_lib/email.js` (308 to `/api/_lib/email`) | 404 | 404 | 404 |
| `/api/intake.js`, `/api/square-webhook.js` | 308 to the function, so no source served | same, ends 405 | same, ends 405 |
| `/tests/qa/*.mjs`, `/qa-out/` | 404 today (not deployed yet) | 404 today | 404 today |
| **`/vercel.json`** | **200** | **200** | **200** |
| **`/.vercelignore`** | **200** | **200** | **200** |

**Response headers**

| Header | staging | production (www and bare) |
|---|---|---|
| Strict-Transport-Security | `max-age=63072000; includeSubDomains; preload` (Vercel default for vercel.app) | `max-age=63072000` (L2) |
| Content-Security-Policy | **absent** | **absent** (M5) |
| Permissions-Policy | absent | absent (M5) |
| X-Frame-Options | DENY | DENY |
| X-Content-Type-Options | nosniff | nosniff |
| Referrer-Policy | strict-origin-when-cross-origin | strict-origin-when-cross-origin |
| `/account` (and `/trainings`, `/admin` by the same rule) | | `Cache-Control: no-store`, `X-Robots-Tag: noindex, nofollow` |
| Access-Control-Allow-Origin | | `*` on static files, none on `/api/*` (L20) |

**Redirects (production and bare):**
- `http://` 308 to `https://`;
- `/about.html` 308 to `/about`;
- `/grants` 307 to `/support`;
- an unknown path gives Vercel's generic 404 (L19);
- the bare domain does not redirect to `www` (L18).

**`/api/health` on production:** `database: true, email: true, staffAlerts: true, squarePayments: true, squareEnvironment: "production", squareMonthly: false, squareWebhook: true`. These are booleans only, no values leak.

**API answers to bad input (production).** None of these stores, charges or emails anything:

| Request | Answer | Reading |
|---|---|---|
| `GET /api/intake` | 405 `method_not_allowed` | good |
| `OPTIONS /api/intake` from `Origin: https://evil.example` | 405, no `Access-Control-Allow-Origin` | cross-site JSON posts are blocked by the browser |
| `POST /api/intake` `text/plain` from another origin, `{"type":"contact"}` | **422** `invalid_fields` | the body **was parsed**: a cross-site form post with valid fields would be stored (M3, H2) |
| `POST /api/intake` `{"type":"nope"}` / bad JSON / `{"type":"__proto__"}` | 400 `unknown_type` / 400 `bad_json` / 400 `unknown_type` | good, no prototype tricks |
| `POST /api/square-webhook` unsigned, and with a forged signature | **401** `{ok:false}` | signature enforced and configured (a missing configuration would answer 503) |
| `GET /api/square-webhook` | 405 | good |
| `POST /api/training-notify` no token / junk token | 400 `bad_request` / 401 `not_signed_in` | good |
| `GET /api/square-pay` | 405 | not POSTed on production, on purpose |
| `GET /api/does-not-exist` | 404 | good |

**Staging** (probed 07:24 to 07:30 UTC, after the firewall cleared):
- **Paths and API:** every path above answers the same as production. The API answers match the production table.
- **`/api/health`:** `database: true, email: true, staffAlerts: true, squarePayments: true, squareEnvironment: "sandbox", squareMonthly: true, squareWebhook: true`.
- **Staging-only probe:** `POST /api/square-pay {}` gets **422** `invalid_fields` with the donor-safe message. The function is fully configured (sandbox) and validates before it calls Square, so nothing was charged or created.
- **Newer function code:** `GET /api/square-pay` answers 404 `{"error":"not_found"}` rather than production's 405, so staging runs a newer `square-pay.js` than the audited commit (lane A's work). Not code-reviewed here.

---

## 5. Looks good

- **No secrets shipped.** `js/config.js` holds only publishable values. No `sb_secret_`, service-role, Square or Resend key pattern appears in any public file.
- **Hidden paths are hidden.** `db/`, `docs/`, `tools/`, `emails/`, `images/logo/src/`, `.env*`, `.git/*` and `package.json` answer 404 on staging, production and the bare domain. `.html` URLs 308 to their clean URL first. The two exceptions are in L1.
- **The firewall reacts to probing.** Requests for `.env` and `.git` files get the client challenged by the Vercel Security Checkpoint. Keep that, but carve out the webhook (M7).
- **Row level security on every table,** anon limited to the track list, members unable to approve themselves, and staff power gated by `is_staff()` in the database, not in the page.
- **Seat-safe registration:** `register_for_session` locks the session row, so two members cannot take the last seat. `assign_founder_number` uses an advisory lock plus a unique index.
- **Webhook signature check** is correct and fails closed. The receipt-once claim is a single conditional UPDATE, so two deliveries cannot both send.
- **No card data touches JDF:** the card form is Square's iframe (SAQ A).
- **No leaky errors:** every endpoint answers with short error codes, never stack traces or database text.
- **Concern reports are not emailed.** Staff get a notice only (`intake.js:163`), which keeps sensitive reports out of inboxes.
- **911 comes first** in the page body of `/report-concern` and `/contact`, inside the first screen at both widths, and first in the help widget.
- **Clean browser runs on both hosts:** zero console errors, failed requests, broken links, overflow at 390, overlapping text, stretched images or broken images.
- **Help widget:** validates without a network call, has an emergency line, works with Escape, returns focus, and fits a phone screen.
- **Founders coin:** is a real button, flips by click, tap or Enter, and updates `aria-pressed`. The seat counter reads the honest constant (0 of 20 taken).
- **Motion:** the hero finishes in under 2 s with every word visible. Reveals all arrive. Reduced motion and `?still` turn off the word split, the radar canvas and the infinite animations, and nothing is left invisible.
- **Member pages:** `no-store` and `noindex` headers, disallowed in `robots.txt`, and they redirect a signed-out visitor to sign-in.
- **No em dashes** in any page or in any visitor-facing string in `js/` (static audit). The email templates have none either.
- **CSP-ready markup:** no inline `<script>` and no inline event handlers on any page.

---

## 6. ORCHESTRATOR TODO

1. **Delete my staging widget test row** (shared database). I had no service key.
   ```sql
   delete from contact_messages
   where email = 'qa-test@lajdf.com'
     and payload->>'source' = 'help-widget'
     and created_at >= '2026-11-12 06:47:00+00' and created_at < '2026-11-12 06:48:30+00';
   ```
   If staging has Resend configured, staff also got one "[JDF site] New contact" email about it. It can be ignored.

2. **`.vercelignore`: add** (M6)
   ```diff
    emails/
    images/logo/src/
   +tests/
   +qa-out/
   +node_modules/
   ```

3. **`vercel.json` headers** (M5, L2). Add these to the existing `"source": "/(.*)"` block. Ship the CSP as **Report-Only** first, check the console on every page (including the Square sandbox card form and the Supabase sign-in), then rename the key to `Content-Security-Policy`. **VERIFY** the Square hosts against Square's current Web Payments SDK CSP documentation before enforcing.
   ```json
   { "key": "Content-Security-Policy-Report-Only",
     "value": "default-src 'self'; script-src 'self' https://web.squarecdn.com https://sandbox.web.squarecdn.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://web.squarecdn.com https://sandbox.web.squarecdn.com; font-src 'self' https://fonts.gstatic.com https://*.squarecdn.com; img-src 'self' data: https://*.squarecdn.com; connect-src 'self' https://tzxfibpdqpxdoedyoclj.supabase.co wss://tzxfibpdqpxdoedyoclj.supabase.co https://pci-connect.squareup.com https://pci-connect.squareupsandbox.com https://o160250.ingest.sentry.io; frame-src https://web.squarecdn.com https://sandbox.web.squarecdn.com https://*.squarecdn.com https://geoissuer.cardinalcommerce.com https://api.squareup.com https://api.squareupsandbox.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'; upgrade-insecure-requests" },
   { "key": "Permissions-Policy", "value": "camera=(), microphone=(), geolocation=(), usb=(), browsing-topics=()" },
   { "key": "Strict-Transport-Security", "value": "max-age=63072000; includeSubDomains" }
   ```
   Add `includeSubDomains` only after confirming every `*.lajdf.com` host that serves web traffic is HTTPS. `preload` is a separate, hard-to-undo step.

4. **Vercel firewall** (H2, M3, M7). This is Armand's dashboard; `OPEN-QUESTIONS.md` already asks whether his plan allows rate limits.
   - A bypass rule: path equals `/api/square-webhook`, action Bypass, so Square's server is never challenged. The function checks its own signature.
   - A rate limit: path equals `/api/intake`, 10 requests per 60 s per IP, then 429.
   - A rate limit: path equals `/api/square-pay`, 5 requests per 600 s per IP, then 429, in place before Square keys go into Vercel.
   - Then send a test webhook from the Square developer dashboard and confirm a 200 or 401 answer, not a 403 checkpoint.

5. **CAPTCHA** (M4, optionally M3). Create a Cloudflare Turnstile site.
   - The **secret** goes into Supabase > Authentication > Bot and Abuse Protection, not into Vercel.
   - The **site key** is public. It goes in `js/config.js` as a new `TURNSTILE_SITE_KEY` in both the STAGING and PRODUCTION blocks.
   - If Turnstile is also added to `/api/intake`, Vercel needs a new env var `TURNSTILE_SECRET_KEY`.
   - Lane C owns `portal.js`, which must pass `captchaToken`.

6. **911 on phones** (M2). This is a shared header change plus `js/motion.js`.
   - In every page's mobile menu, above the hotline button (`index.html` about line 164), add `<a href="tel:911" class="btn emergency-call-btn" style="display:block;text-align:center">Call 911</a>`. Better, add a class in a lane-owned stylesheet instead of the inline style.
   - In `js/motion.js`, sticky bar: on `/report-concern` and `/contact`, use `'<a href="tel:911">Call 911</a><a href="tel:2132600061">Hotline</a>'`.

7. **Stop serving config files** (L1). Add to `redirects` in `vercel.json`:
   ```json
   { "source": "/vercel.json", "destination": "/", "permanent": false },
   { "source": "/.vercelignore", "destination": "/", "permanent": false }
   ```
   Then confirm both answer 307 and not 200.

8. **Deploy `images/og-share.jpg` to production** (M9). It exists on staging but not in the repo or on production.

9. **Cross-lane decision** (H1): the training **confirmation** email must not contain the address when the class is more than 24 hours away. Tell lane C, or confirm their branch already does this.

---

## 7. What I could not verify, and open questions

**Could not verify**
- **The live database.** There is no `.env.lane` in this worktree, so I had no keys. I did not query Supabase directly either: the rules allow only the test services named in that file. So the RLS and grants as actually **applied** in the shared project are untested, and several SQL files still say "NOT APPLIED". Run lane C's extended `tools/portal-rls-test.mjs` against the merged SQL.
- **Signed-in flows** (register, cancel, waitlist, staff approve and block, admin page). Signing up is forbidden on production. Staging shares the production database, so a staging sign-up would create a real auth user and send a real email. Skipped.
- **Anything involving Square**, beyond the code reading and the probes below: the webhook raw-body question, event names, monthly `price_override_money`, the hosted checkout page itself (only its link status, 200, was checked).
- **Whether the staging widget test sent a staff email.** It depends on staging's Resend variables; `/api/health` booleans are in section 4.
- **Other browsers and real devices.** Chromium only, emulated phone. No Safari or iOS check, which matters for the coin's 3D flip and `backdrop-filter`.
- **A full accessibility audit** (no axe run). Spot checks only: alt text, focus return, `aria-pressed`, reduced motion.
- **Email template rendering.**
- **Lanes A, B and C's branches** are not reviewed here. Staging already shows part of lane A's donate work (06:46 UTC deploy), and that part was browser-tested but not code-reviewed.

**Open questions**
1. (Brandon or lane C) Should the training confirmation email ever contain the address? See H1. My recommendation: reminder email only, inside the 24-hour window.
2. (David) Does JDF's Square account take any payments that are **not** donations: invoices for coverage, merch, in-person, another location? If yes, H3 must be fixed before the webhook goes live.
3. (David) Minimum online gift: keep $1, or raise it (for example $5) to make card testing less attractive?
4. (David) Does a refunded Founders gift give its seat back? See L7.
5. (David) Can the home page say "24/7" and "right now"? See L15.
6. (Brandon) On phones, should the sticky bar offer 911 on every page, or only on the reporting pages? See M2.
7. (Armand) Are `jdf-preview.vercel.app` and `www.lajdf.com` separate Vercel projects? They kept separate firewall state during this audit, so firewall rules must be set on both.

---

## 8. How to re-run

All scripts are in `tests/qa/` and change nothing in the repo. Output goes to `qa-out/`, which is in `.git/info/exclude`.

```sh
# Offline, no network, no install: repo-wide static audit (em dashes, local links, 911 order,
# API patterns, SQL RLS/definer/grants, .vercelignore coverage, headers, secret patterns)
node tests/qa/static-audit.mjs            # add --json for machine-readable output

# Browser pass (needs Playwright, kept out of git):
cd tests/qa && echo {"private":true} > package.json && npm i playwright && npx playwright install chromium && cd ../..
MSYS_NO_PATHCONV=1 node tests/qa/browser-pass.mjs --hosts staging,production   # about 35 min for both
node tests/qa/browser-pass.mjs --hero-only --hosts staging,production           # hero animation only, about 4 min
node tests/qa/summarize.mjs staging production                                  # digest of the JSON results
#   --submit-widget sends ONE help-widget question on STAGING only and records it in
#   qa-out/widget-submitted.json, which blocks a second send. It was used once on 12 Nov 2026.

# Deployment exposure and API probes (no side effects; see the header of the file)
node tests/qa/exposure.mjs --hosts staging,production,bare
#   --include-secret-paths also requests /.env* and /.git/*. That gets the IP challenged
#   by the Vercel firewall for a while, so it runs last and only on request.
```

When finished, delete `tests/qa/node_modules` and `tests/qa/package.json` (both are scratch and not committed).
