# Lane J report: the emails look premium again

Brandon (12 Nov): the email previews "really look like shit... low quality, tacky... We had way better mock-ups before." He asked for the ORIGINAL logo and a premium design.

All 26 templates in `emails/` are redesigned on one restrained system. Content, subjects, merge tags, optional rows and every legal line are unchanged; the look is new. Screenshots of every template (600 px wide, 2x, full height) are in `docs/lanes/email-shots/`.

## Design direction

- **Design read:** transactional and donor email for neighbors and donors of a community public-safety nonprofit, with a trust-first, institutional language, leaning toward a Swiss document system: white sheet, one Helvetica/Arial family, navy ink, one gold accent, hairline rules, numerals as the visual anchor. Dials (design-taste skill): variance 3, motion 1 (email), density 4.
- **Why not serif or a new palette:** Brandon's skills discourage serif display unless the brand names one; the site uses sans (Outfit/Inter), and the mock-ups he liked were sans on navy and white. Brand colors stay: navy `#0b1329`, gold `#d97706`.
- **Differentiator:** the letterhead. A navy masthead with the original shield, closed by a 3 px gold rule; below it, money and records set as a ruled document (an ink rule over hairline rows, the amount large and light), like a bank or university gift receipt.
- **What was removed because it looked cheap:** the three-up stat boxes ("24/7 / Zone 1 / Licensed" and all the others), rounded grey bordered boxes, orange left-border callouts, the dashed placeholder box, the navy "random dark section" in the briefing, the crowded navy footer, the rejected drafted header image and footer icon, multiple same-intent buttons.

### The system (for anyone hand-editing the templates)

| Token | Value |
|---|---|
| Canvas / sheet | `#eef1f6` / `#ffffff`, sheet 600 px, gutters 48 px (24 px on phones) |
| Ink (headings, values) / text / muted | `#0b1329` / `#2a3550` / `#5b6680` (one cool, navy-tinted grey family) |
| Hairline / faint panel | `#dde2eb` / `#f4f6f9` |
| Gold | `#d97706` rule and progress bar; `#e59a0e` tagline on navy; `#a85a04` small labels and links on white (AA contrast) |
| Type | `'Helvetica Neue',Helvetica,Arial,sans-serif` everywhere; Outlook forced to Arial. H1 30/37 bold, lead 17/28, body 16/26, labels 14, small print 13 |
| Radius | 4 px on the button only; everything else square |
| Red | only the 911 emergency notice and staff-only `[Placeholder ...]` notes (`#b42318`) |

Components, all table-based with inline styles: masthead (shield 68x68 + wordmark + tagline, gold rule); eyebrow (one per email, at the top); document head (label left, reference right; receipt and statement); amount line; key/value table (ink top rule, hairline rows, label 38%); fact list (figures large and light in their own column, or words as a run-in phrase); bullets (`&#8226;`); notice (faint panel, navy left rule); emergency notice; one bulletproof button (navy, white text; gold with navy text in dark mode; `mso-padding-alt` for Outlook); secondary bold text link; Phase I progress (thin gold bar on a hairline track); "Issued by" legal panel; sign-off (with a signature line on receipts and statements); quiet footer on the canvas.

Rules kept: preheader `<div style="display:none...">` right after `<body>`; key/value rows are single `<tr><td width="38%"...>` rows; optional single-cell rows are `<tr data-optional="1"><td class="px"...>` and never contain a nested table; other gutter cells use `class="gut"` (a non-optional `<tr><td class="px"` would swallow the next row in `dropEmptyRows`); the body slot is `<tr><td ...>{{body_html}}</td></tr>`. Phone numbers, "K-9", "I-10", "Section 501(c)(3)" and "170(b)(1)(A)(vi)" are wrapped in `white-space:nowrap` spans so they never break across lines.

### Per email, "one clear action"
One button per email at most. Where an email had two buttons, the second became a bold text link (same label, same link): campaign "Give now" (button: "Sponsor a patrol day"), briefing "Reserve a spot" (button: "Give now"), year-end "Make it monthly" (button: "Renew your gift"), newsletter welcome "See how we operate" (button: "Sign up for training"). The campaign's 3x2 grid of gift tiles is now a ruled gift list (amount links, same `?amount=` URLs).

### Receipt: an official document first
Order: "Official donation receipt" and "Receipt No. {{receipt_id}}" at the top, the thank-you line, the amount on a ruled line, contribution details, the goods statement, "Received from", the IRS line, the "Issued by" legal panel (entity, DBA, EIN, PO Box, contacts, 501(c)(3), 170(b)(1)(A)(vi), exemption date), the optional tax statement; then the brand part (what a gift supports, LAPD line, questions), and the founder's signature. The only added words in the receipt are the heading "What a gift like yours supports" (from the original mock-up page Brandon liked) and the label "Date received". The founder variant (items with a known value) states the fair market value and deductible amount and never says "no goods".

## Files changed

- `emails/*.html` (all 26): redesigned.
- `api/_lib/templates.js`: regenerated with `node tools/build-templates.mjs`.
- `tests/b/email.test.mjs`: ONE markup check changed (the "logo url" check). It required `https://www.lajdf.com/images/logo.png`; it now requires `src="https://www.lajdf.com/images/jdf-official-badge.png"` and forbids anything under `/images/logo` (the rejected drafts and logo.png).
- `tests/f/receipts.test.mjs`: ONE markup string changed in the "facts from the IRS letter" test: `'jdf-email-header.png'` (the rejected drafted header) became `'images/jdf-official-badge.png'`.
- `tests/j/emails.test.mjs` (new): 10 offline checks. Same subjects and merge tags as before the redesign (frozen list from commit 75544ca); one image, the original shield, 466:469 within half a pixel, `height:auto`, alt text, nothing from `images/logo/`; no external CSS, scripts, fonts or `url()`; no flex/grid/position/float; 600 px sheet; preheader; color-scheme meta; dark-mode media query; Outlook conditionals; every font stack ends in a generic fallback; no en/em dash; at most one bulletproof button; no 3-up stat boxes, dashed boxes or grey rounded boxes; quiet footer with the 911 line and postal address; optional-row shapes that `dropEmptyRows` can drop safely; every template rendered with all optional values empty has balanced `table/tr/td` and no leftover entities in the text part; legal block, IRS line, goods statement and signer word for word on all 14 receipt-type emails; receipt opens as a document; 911 notice first on the report confirmation; a 1200 px wide screenshot exists for every template.
- `tests/j/cdp.mjs` (new): a dependency-free Chrome DevTools client (Node 22+ WebSocket) for full-height screenshots.
- `tests/j/shots.mjs` (new): renders every template with the `SAMPLE` object read out of `tests/b/email.test.mjs` (so it always matches the tests), plus the founder receipt from `tests/f/`, swaps `https://www.lajdf.com/images/` for the local `images/` folder, and writes `docs/lanes/email-shots/<name>.png`. `--dark` and `--width 375` for checks.
- `docs/lanes/email-shots/*.png` (27): 26 templates plus `donation-receipt-founder.png`.
- `docs/lanes/J-REPORT.md`: this file.

## What I tested and how

| Check | Result |
|---|---|
| `node tools/build-templates.mjs` | 26 templates, no dashes |
| `node tests/b/email.test.mjs` | 716 passed, 0 failed |
| `node --test tests/f/receipts.test.mjs tests/a/offline.test.mjs` | 31 pass, 0 fail |
| `node --test tests/j/emails.test.mjs` | 10 pass, 0 fail |
| `node --test tests/c/*.test.mjs` / `tests/g/*.test.mjs` / `node tests/d/pages.test.mjs` | 50 / 45 pass, D all passed (unchanged) |
| `node --test tests/h/*.test.mjs` | 22 pass, 1 fail: lane H's "brand" test checks for the rejected header image and logo.png. See ORCHESTRATOR TODO 1; with that diff applied to a temporary copy it passes 8/8. Every other lane H rendering check (location only where allowed, text lines, pre-line changes, dropped rows) passes. |
| `node --check` | all JS files I touched |
| Content | For every template I rendered the old (HEAD) and new versions with the tests/b sample and compared subjects, merge-tag sets and the words of the plain-text part: subjects and tags identical; no sentence lost. Differences: the masthead text now appears at the top of the text part, the receipt heading and "Date received" label above, and the campaign gift list no longer glues "$18toward" together. |
| Look | Rendered all 27 in headless Chrome at 600 px 2x and looked at every one (full page and full-resolution crops), plus dark mode (prefers-color-scheme) for the receipt, statement, report and briefing, and 375 px phone width for the receipt, campaign and training confirmation. Fixed what looked off along the way: phone breakpoint at 600 px, broken "K-9" and legal citations, label alignment on the amount line, odd word-stat columns (now run-in phrases), a heavy bold founder clause, the statement gift table's own grey box, the campaign callout weight, orphaned headline words, and a stacked receipt number with no gap on phones. |
| Plain text | Found and fixed an existing issue: `&bull;` is not decoded by the library's text converter, so text parts showed a literal "&bull;". Bullets now use `&#8226;`. |

## What I could not verify

- **Real mail clients.** Rendering was checked in Chromium only (with emulated dark mode). Not checked in Gmail web/iOS/Android, Apple Mail, Outlook desktop (Word engine), Outlook.com or Yahoo. The markup follows the known-safe patterns (tables, inline styles, `mso-padding-alt` button, MSO font fallback and 96 DPI setting, `[data-ogsc]` rules in a separate style block), but please send test emails to Gmail, Apple Mail and Outlook before go-live. Known, accepted degradations: Outlook desktop squares the button corners and may ignore `white-space:nowrap`; Gmail Android applies its own dark-mode inversion.
- **The live logo URL.** I had no network access to check that `https://www.lajdf.com/images/jdf-official-badge.png` serves; the file is in `images/` and `.vercelignore` only excludes `images/logo/src/`, so it should deploy.
- **Template overrides in the database.** `renderTemplate` prefers a row in `email_templates` over the file. There is no `.env.lane` in this worktree, so I could not check whether override rows exist (see TODO 2).
- **No email was sent.** No Resend key; none needed.

## ORCHESTRATOR TODO

1. **Update lane H's brand test** (`tests/h/training-emails.test.mjs`, not my file). Exact change:
   ```diff
   -const HEADER = 'https://www.lajdf.com/images/logo/jdf-email-header.png';
   +const BADGE = 'https://www.lajdf.com/images/jdf-official-badge.png'; // lane J: the original shield, in the masthead
   -test('brand: header image, navy, gold and white, the shield in the footer, 911 first', () => {
   +test('brand: the original shield, navy, gold and white, 911 first', () => {
      for (const n of NAMES) {
        const h = src(n);
   -    assert.ok(h.includes('<img src="' + HEADER + '"'), n + ' uses the branded header image');
   +    assert.ok(h.includes('src="' + BADGE + '"') && !h.includes('/images/logo'), n + ' uses the original shield');
        for (const c of ['#0b1329', '#d97706', '#ffffff']) assert.ok(h.includes(c), n + ' uses ' + c);
   -    assert.ok(h.includes('https://www.lajdf.com/images/logo.png'), n + ' footer shield');
        assert.match(h, /911 comes first\./, n + ' footer keeps 911 first');
   ```
2. **Clear stale overrides** so the new files are what gets sent: `select name, updated_at from email_templates;` If any rows hold the old HTML, delete them (or re-save from the new files). Otherwise those templates keep the old look.
3. **Optional, `api/_lib/statement.js` (lane F/G):** the annual statement's gift table carries its own inline look (grey rounded box, gold header rule). The template brings it into the new system with CSS in its `<style>` block, which covers Apple Mail, Gmail and Outlook.com. For clients that ignore `<style>`, the matching inline change is:
   ```diff
   -const TH = FONT + 'font-size:11px;line-height:16px;letter-spacing:1px;text-transform:uppercase;color:#5b6577;padding:9px 10px;background-color:#f8fafc;border-bottom:2px solid #d97706;';
   -const TD = FONT + 'font-size:13px;line-height:19px;color:#1e293b;padding:10px;border-bottom:1px solid #e2e8f0;';
   +const TH = FONT + 'font-size:11px;line-height:16px;letter-spacing:1px;text-transform:uppercase;color:#5b6680;padding:10px 14px 10px 0;border-bottom:1px solid #dde2eb;';
   +const TD = FONT + 'font-size:13px;line-height:19px;color:#2a3550;padding:12px 14px 12px 0;border-bottom:1px solid #dde2eb;';
   ```
   and on the gift table `style="border:1px solid #e2e8f0;border-radius:8px;"` becomes `style="border-top:1px solid #0b1329;"`.
4. **Optional, `api/_lib/email.js` (lane B):** `LOGO_URL` is still `https://www.lajdf.com/images/logo.png`. No template uses it any more (`{{logo_url}}` appears nowhere), but it is the default for `{{logo_url}}` and the logo on the confirm/unsubscribe pages (`htmlPage`, a square 44x44). Suggest `const LOGO_URL = 'https://www.lajdf.com/images/jdf-official-badge.png';` and in `htmlPage` `width="44" height="44"` with `style="...height:auto"` (the shield is 466x469).

## Open questions

1. **Shield file weight.** `images/jdf-official-badge.png` is 466x469 and 307 KB, shown at 68 px. A 136x137 copy (2x) would be about a tenth of the size and load faster on phones. I used the required URL as instructed; a smaller copy needs someone who owns `images/`.
2. **Stray credit in the shield file.** The official badge has a small "Arman" credit at the bottom-left corner (BRAND.md notes it was removed only in `images/logo/jdf-shield-full-466.png`, which the brief rules out). At 68 px on navy it is not visible in any screenshot, but a cleaned copy at the same URL would be safer.
3. **Gold on the campaign gift list.** The seven amounts are links in the dark gold link color. If that reads as too much gold, they can be navy.
4. **"What a gift like yours supports"** is the one new heading in the receipt; it comes from the original mock-up page. Remove it if the receipt should carry no added copy.
