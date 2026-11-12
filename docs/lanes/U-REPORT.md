# Lane U report: full mobile optimization

Tested with Playwright (Chrome) device emulation: iPhone SE 375x667, iPhone 15 393x852, Pixel 7 412x915, iPad 820x1180, against a local static server (stand-in `/api/donation-settings`), and the lane N demo server for `admin.html?demo=1` and `account.html?demo=1`. External hosts (Google Fonts, Square) were blocked so runs are repeatable. Staging (jdf-preview.vercel.app) was NOT contacted, see "Could not verify".

## Before / after, every page (iPhone SE; sideways overflow is the worst of all four devices)

| Page | Sideways overflow (px, worst of 4 devices) | Tap targets under 44 px (iPhone SE) | Field problems (font under 16, keyboard type, autocomplete; iPhone SE) | Home/hero headline lines (iPhone SE) | Fixed bottom items (iPhone SE) |
|---|---|---|---|---|---|
| /404.html | 0 → 0 | 20 → 0 | 0 → 0 | 2 → 1 | 1 → 1 |
| /about.html | 0 → 0 | 20 → 0 | 0 → 0 | 2 → 1 | 1 → 1 |
| /account.html | 0 → 0 | 4 → 3 | 0 → 0 | 0 → 0 | 0 → 0 |
| /admin.html | 0 → 0 | 4 → 3 | 0 → 0 | 0 → 0 | 0 → 0 |
| /advisory-board.html | 0 → 0 | 20 → 0 | 0 → 0 | 2 → 1 | 1 → 1 |
| /community-network.html | 0 → 0 | 20 → 0 | 0 → 0 | 2 → 2 | 1 → 1 |
| /contact.html | 0 → 0 | 18 → 0 | 5 → 0 | 1 → 1 | 0 → 0 |
| /donate.html | 0 → 0 | 20 → 0 | 0 → 0 | 2 → 2 | 0 → 0 |
| /founders.html | 0 → 0 | 20 → 0 | 0 → 0 | 1 → 1 | 1 → 1 |
| /index.html | 0 → 0 | 20 → 0 | 0 → 0 | 4 → 2 | 1 → 1 |
| /merch.html | 0 → 0 | 21 → 0 | 0 → 0 | 1 → 1 | 1 → 1 |
| /operational-models.html | 0 → 0 | 20 → 0 | 0 → 0 | 2 → 2 | 1 → 1 |
| /operational-procedures.html | 0 → 0 | 21 → 0 | 0 → 0 | 1 → 1 | 1 → 1 |
| /programs.html | 0 → 0 | 20 → 0 | 0 → 0 | 2 → 1 | 1 → 1 |
| /report-concern.html | 0 → 0 | 18 → 0 | 7 → 0 | 2 → 1 | 0 → 0 |
| /support.html | 0 → 0 | 20 → 0 | 0 → 0 | 2 → 1 | 1 → 1 |
| /technology.html | 0 → 0 | 20 → 0 | 0 → 0 | 2 → 1 | 1 → 1 |
| /thank-you.html | 0 → 0 | 20 → 0 | 0 → 0 | 1 → 1 | 1 → 1 |
| /training.html | 0 → 0 | 20 → 0 | 0 → 0 | 3 → 2 | 1 → 1 |
| /trainings.html | 0 → 0 | 4 → 3 | 0 → 0 | 0 → 0 | 0 → 0 |
| /account.html (demo) | 0 → 0 | 3 → 0 | 0 → 0 | 0 → 0 | 1 → 1 |
| /admin.html (demo) | 0 → 0 | 0 → 0 | 0 → 0 | 0 → 0 | 0 → 0 |
| **Total** | | **353 → 9** | **12 → 0** | | |

Notes on the table. "Tap targets" counts links, buttons and fields under 44 px in either direction (inline links inside a sentence are exempt). "Headline lines" is the h1 line count at 375 px (Home was 4, now 2). "Fixed bottom items" counts elements pinned to the bottom edge. Before, Home and the inner pages ALSO had the round Ask us button as a second fixed item stacked above the bar; now the button is merged into the bar (see below) so only one exists at a time (`tests/u/behavior.mjs` asserts this on all three phones). Totals across devices: tap targets under 44 px 353 to 9 (SE), 353 to 12 (iPhone 15), 356 to 12 (Pixel 7), 337 to 15 (iPad). No page scrolled sideways before or after; the fixes were for things that were not wide but wrong. Remaining small targets are the 12 monthly bars of the staff dashboard chart (14 px wide data bars, SVG links), native checkboxes in staff Settings tables (22 px) and the footer sentence link "911" (inline).

Staff app and member app (demo mode, all views, SE): tap targets under 44 px staff 216 to 30 across the 8 views (people, classes, approvals, messages now 0 to 1), member 34 to 0 across 4 screens; fields under 16 px 58 to 0; no sideways overflow.

## Performance (Chrome performance APIs, Pixel 7 profile, 1.6 Mbps / 150 ms RTT / 4x CPU, median of 5, Google Fonts blocked)

| Page | LCP | CLS | Page weight | Requests |
|---|---|---|---|---|
| Home before | 3192 ms | 0.001 | 594 KB | 15 |
| Home after | 1848 ms | 0.001 | 327 KB | 15 |
| Donate before | 2320 ms | 0.228 | 502 KB | 19 |
| Donate after | 1728 ms | 0.000 | 304 KB | 19 |

What moved them: header logo 249 KB to 36 KB (it shows at 76 px); Home hero served as an 800 px copy on phones (158 KB to 87 KB) and preloaded; font `@import` replaced by `<link>` plus preconnect, with Arial-matched fallback faces (`size-adjust`) so text does not jump when Inter and Outfit arrive; the sticky header fix and sticky donate button also stopped a layout jump on Donate. Fonts themselves were blocked in these runs, so real-world font swap shift is not measured, only designed for.

## What changed

- **Phone menu** (`js/main.js`, `css/site-shell.css`): 48 px hamburger, label switches Open/Close menu, page scroll locks behind it, menu floats under the header and scrolls on its own, 911 first, Donate and Sign in pinned at the bottom of the menu (always reachable), closes on link tap, tapping the dimmed page, Escape or rotating to a wide screen; bar and Ask us hide while it is open.
- **Header was not sticky** (bug found, pre-existing): `overflow-x: hidden` on body and on `.section` made them scroll containers, so the header scrolled away and `position: sticky` did nothing anywhere. Now `overflow-x: clip` (`css/style.css`). The header stays on screen on every page.
- **One bottom element** (`js/motion.js`, `js/widget.js`, `css/site-shell.css`): the bar is now Call 911, Hotline, Donate, Ask us (911 still first). While the bar shows, the round chip fades out and "Ask us" in the bar opens the same help panel; at the top of a page (bar hidden) the chip shows alone; the bar steps aside while the help panel is open; footer has room under the bar. The chip also steps away while any page form (contact, report, merch notify, account) is on screen, so it never covers a field or a Send button.
- **Donate on phones** (`css/donate.css`): Continue / Review gift / Give now stays on screen as you scroll each step (position: sticky inside the card, nothing fixed, no extra bar), 44 px plus targets, 48 px Back, fields 50 px tall at 16 px, the card box has room and is not clipped, error message keeps its scroll margin above the button. Checked on all three phones at steps 1, 2 and 3 with the button inside the viewport each time.
- **Forms**: 16 px font on every field at 980 px and below (no iOS zoom), `inputmode` and `autocomplete` added on contact and report-a-concern (name, tel, email), donate already had them. `tests/u/static.test.mjs` checks the rules site-wide.
- **Headlines**: hero h1 `clamp(24px, 7vw, 32px)`, 2 lines on every phone (Home was 4); h2 clamp; `text-wrap: balance`; paragraphs capped at 62ch; long words wrap.
- **Images**: 15 phone-sized copies in `images/sm/` (800 px); hero backgrounds swap to them on phones (CSS, so the big file is never fetched), hero preload per page with `media`; content photos have width/height, `loading="lazy"`, `decoding="async"`, `srcset` and `sizes`.
- **Performance**: fonts as `<link>` + preconnect (written by `tools/apply-shell.py`, idempotent); scripts at the end of public pages now `defer` (not thank-you, merch, account, trainings, admin redirects, where tests or inline code need immediate order).
- **Staff app** (`css/staff-app.css`): 44 px controls, 16 px fields, filters in a tidy two-column grid, tables scroll inside their own container, one-handed top bar with a 44 px Menu button and a scrolling menu.
- **Member app and sign-in** (`css/member-app.css`, `css/portal.css`): 44 px targets, 16 px fields, top bar fixed so the Sign out button is no longer clipped, signed-out header no longer wraps "Call 911" or "Back to site", content clears the bottom tab bar.

## Tests

- `node --test tests/*/*.test.mjs tests/g/*.mjs tests/i/*.mjs tests/k/*.mjs tests/q/*.test.mjs tests/t/*.test.mjs`: 270 pass (including 10 new in `tests/u/static.test.mjs`). `tests/p/*.test.mjs` does not exist (only `shots.mjs`), so that glob is empty and was skipped.
- `node tests/d/pages.test.mjs`: all lane D checks pass. `node tests/b/email.test.mjs`: 741 passed, 0 failed.
- Browser tools (need `npm i playwright` in `tests/u/`, delete `node_modules` after; not part of the glob): `audit.mjs` (every page x 4 devices), `behavior.mjs` (menu, scroll lock, one bottom bar, Ask us, donate button reachable; 17 checks x 3 phones all pass), `donate-flow.mjs`, `apps.mjs` (staff and member views), `perf.mjs`, `shots.mjs`.
- 12 phone screenshots in `docs/lanes/mobile-shots/` (home top and scrolled with bar, menu open, donate steps 1 to 3, contact, signed-out account, member app, staff people and dashboard, training).
- Two existing tests pin exact markup, so I worked around them: the sticky bar order string (`Call 911, Hotline, Donate` kept adjacent, Ask us added after) and the account page script tags (no `defer` there). `images/icon-shield.png` keeps its name (tests require it) but is now the 152 px file.

## Could not verify

- Staging (https://jdf-preview.vercel.app) and the Square card box: no network use was made. The card box is sized (min-height 104 px, overflow visible) but Square's iframe was never loaded, so "card box fully visible" and the real error message position are untested. Please load donate step 3 on a real phone against staging.
- Real iOS Safari / real Android: only Chrome emulation. `100dvh`, `env(safe-area-inset-bottom)`, `overflow-x: clip` and `text-wrap` have good support but should be eyeballed on an iPhone once.
- Real font-swap CLS (fonts blocked in tests). Lighthouse itself was not run; numbers are from the browser's own performance APIs.
- Hit areas of the chart bars and staff Settings checkboxes (see above).

## Not done, and why (open questions)

- **Staff filters "collapse into a sheet"**: needs markup and JS in `js/admin-*.js` / `js/staff-app.js`, which this lane does not own. I made them a compact two-column grid instead. Tables become scrolling containers, not cards, for the same reason (cards need per-cell labels from the JS).
- Not self-hosting Inter and Outfit (would remove the Google Fonts request altogether, best LCP win left). Needs the font files; say if you want it.
- Header "Sign in" and "Donate" are in the drawer and Donate is also in the top bar; the drawer Donate duplicates it by design (reachable at the bottom of the menu).

## ORCHESTRATOR TODO

- None required. Optional: add `Cache-Control: public, max-age=31536000, immutable` for `/images/sm/*` in `vercel.json` (they are versioned by name only; use a shorter max-age if filenames get reused).
- Run `python3 tools/apply-shell.py` after merging any lane that edits the shared head or header (it now also writes the fonts and hero preload block between `<!-- u:perf -->` markers).
