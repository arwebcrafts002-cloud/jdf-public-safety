# Lane D report: logo, brand and site feedback

## Files changed
**New:** `images/logo/` (jdf-icon.svg, jdf-icon-onecolor.svg, jdf-icon-white-on-navy.svg, jdf-lockup.svg, jdf-lockup-light.svg, jdf-icon-440.png, jdf-icon-onecolor-440.png, jdf-shield-full-466.png, jdf-email-header.png), `favicon.svg`, `favicon.ico` (16, 32, 48), `apple-touch-icon.png` (180), `images/og-share.jpg` (1200x630), `css/brand.css`, `docs/BRAND.md`, `docs/lanes/D-header.md`, `brand-preview.html` (noindex), `tests/d/pages.test.mjs`.
**Edited:** `css/motion.css` (emergency band v2, give strip, 3-up amounts, clickable model flow), `css/founders.css` (perks 3-up), bodies of the 13 pages in the brief. Sources in `images/logo/src/`, shared headers and footers, `style.css`, `vercel.json`, `db/grants.sql` untouched (the test compares each page's head, header and footer against git HEAD).

## Logo (drafts for Brandon and David)
- Hand-written flat SVG: shield, spread wings with eagle, one gold band; navy `#12307a`, gold `#e59a0e`, white; transparent. One-color and white-on-navy versions. Lockup SVGs use live `<text>`; for the site, the HTML lockup (icon + existing `.brand-text`) in `docs/lanes/D-header.md` keeps text live in Outfit and the icon has a fixed aspect ratio so it can't be squashed.
- Full detailed shield: `jdf-shield-full-466.png`, the source art at native 466 px with a clean transparent background. **Not upscaled** (source is 466 px; the 2x limit would be about 930 px, but the detail is not there). I removed a stray credit word ("Arman") sitting outside the shield at the bottom-left of the source file.
- Not wired into any page. `brand-preview.html` shows every mark at 1x and 2x on light and dark, plus desktop and phone header mocks.
- Rendering used headless Google Chrome plus Pillow (installed with `python3 -m pip install --user pillow`); scratch files were in /tmp and are deleted.

## Site feedback applied
- **Threes:** removed four-up groups. Index key values (4 to 3, "Accountable and professional" merges two) and help cards (4 to 3); about values, compare table (dropped "national coordination bodies") and street bullets (4 to 3); programs cards (4 to 3); training tracks (6 to 3); support cards (7 to 6), amounts (4 to 3), other ways to give (4 to 3); community groups and partner slots (4 to 3); operational-models layers (4 to 3); operational-procedures cards (4 to 3); advisory board (6-item lists replaced by 3); founders perks (5 to 3). Left at five or six on purpose: Founders giving levels and merch (David's decision, DONATION-DESIGN.md), index "six layers" tabs, technology and programs roadmap (3 columns of 2).
- **Stat bar:** removed from about, programs, training, operational-models. Kept only on index. The test fails if it appears on more than one page.
- **Index order** now follows the deck topics: zones, the gap, threat numbers, presence before the incident, mission/vision/values.
- **Self-defense** was present on programs; reworded without extra detail (self-defense, martial arts, kids and women).
- **Clickable model:** operational-models has a three-step "community security model" flow (`.op-step` links to `#model`, `#surge`, `#coordination`); a test confirms every anchor id exists. The other pages had no such model.
- **Donate:** every body now has a "Donate" give strip (`/donate.html`), in addition to existing hero buttons. `js/motion.js` already injects a sticky Donate/Hotline bar on phones.
- **Emergency band:** rewritten on every page: "Call 911 first.", a large white CALL 911 button (`tel:911`), then the hotline, and "JDF complements LAPD and never replaces it." Added to training, support, community-network and advisory-board (previously missing); on report-concern it is now the first thing on the page and the hero's first button is Call 911. Not added to founders (not a reporting page).
- No em dashes in any body (tested). No people, partners or quotes added; testimonial and partner slots stay "coming soon".

## Claims removed (looked invented or unconfirmed; none were replaced by new facts)
1. "Led by current and former special forces operators" (training hero, FAQ, stat card, programs) and the whole "Who leads the training?" FAQ.
2. "Firearms safety" as a training track (training, programs). Open-questions says who teaches and what is taught is unknown. If David confirms it, restore it.
3. Stat cards: "5 training tracks", "SF", "All", "0 contracts or invoices"; the repeated 24/7, 66, 80, 5.2 bars on four pages.
4. Index "Units on patrol in Zone 1 right now" (implied live data), now "Patrol and dispatch, 24/7, in Zone 1".
5. Advisory board: "decades of experience", "former law enforcement", cybersecurity, surveillance and legal experts, business leaders, the six-item expertise lists and "board areas of expertise". The page now states only what the deck-based governance copy says (budget, use-of-force policy, reporting, audit) and "members will be listed once each has approved". Open-questions asks whether this board exists at all.
6. "Our trained professionals will evaluate every report seriously and discreetly" (report-concern).
7. "Secure and confidential" under the email address (contact, report-concern).
8. Operational-models "Every alternative covers a piece" section, including "Doing nothing is the true incumbent ... a WhatsApp group" (not from the deck; restated the table above).
9. Support: "Matching gifts, check with your HR department" (generic, not a JDF fact).

## Tested
`node tests/d/pages.test.mjs` passes: div and section balance per body, no em dashes, donate link in body, no four-up grids, removed claims absent, 911 band on all pages except founders and first on report-concern, one stat-bar page, model anchors resolve, three testimonial slots, programs mention self-defense/kids/women, head+header+footer identical to git HEAD for all 13 pages, asset sizes (180, 1200x240, 1200x630, ico with 3 sizes), SVGs contain no scripts. Screenshots of brand-preview, operational-models and the emergency band were checked visually in headless Chrome. No JS files touched, so no `node --check` needed.

## Could not verify
- Real phones and Safari. Phone behavior comes from CSS media rules only (brand.css 560/380 px, band 760 px).
- JS-driven pieces (tabs, counters, motion) were not exercised; the page JS was not changed. Training and programs tab counts changed in markup; `js/motion.js` is generic over tab counts but I did not run it.
- The Outfit web font loads from Google Fonts; SVG lockup files used as `<img>` fall back to a system sans (documented in BRAND.md).
- The favicon.ico is generated by Pillow from a high-res render; 16 px legibility is acceptable but worth a look in a browser tab.

## ORCHESTRATOR TODO
1. After Brandon and David approve the logo, apply `docs/lanes/D-header.md` with `tools/hygiene.py` (one `<link rel="stylesheet" href="css/brand.css">`, header brand block, footer logo, head icons). Until then pages still use the old badge and still have `<link rel="icon" ... jdf-official-badge.png>`.
2. `og-share.jpg` now exists, so existing `og:image` tags resolve.
3. Email lane may use `images/logo/jdf-email-header.png` (`width="600"`).

## Open questions
- Logo approval: eagle style, the gold band, and whether the icon should also carry "JDF" lettering (left out because it is unreadable at header size).
- Is there a Security Advisory Board? Who teaches training and are firearms classes real? Is "about $90 per patrol hour" and the 501(c)(3) tax line public and correct? (All already on the site; left as found.)
- Founders giving levels (5) and merch (5): reduce to three levels?
