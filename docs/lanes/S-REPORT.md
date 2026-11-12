# Lane S report: calm, tighten, de-duplicate

## Infinite animations on Home
- Before: 14 (10 CSS: Ken Burns, scroll cue, founders-banner sheen, map zone dash, zone pulse, map sweep, 3 patrol-unit pulses, route dot; 3 SMIL patrol dots; 1 canvas loop of particles, pulse ring and sweep). Measured with `tests/s/count-anim.mjs`.
- After: 1 (the map sweep, kept per Brandon). Inner pages 0 (Community had 4, others 1). 404 is static.
- Also removed: hero word blur, tilt, pointer glow, button hover sweeps, 911 band gradient shift, 911 blink and pulse, video play pulse, breathing gift ring (CSS is in motion.css, so Donate loses it too), tab auto-rotation. Reveals are shorter (14px, 0.45s) and off under reduced motion.
- Judgement call: the hero canvas "radar" also held the particles, so I removed the whole canvas and kept the SVG map sweep as "the radar". If Brandon meant the hero rings too, say so.

## Files changed
index, about, programs, operational-models, operational-procedures, technology, advisory-board, report-concern, contact, community-network, support, 404, thank-you (bodies only); css/motion.css; js/motion.js; css/site-shell.css (footer link padding only); tests/d/pages.test.mjs; new tests/s/ (calm.test.mjs, count-anim.mjs, shots.mjs); docs/lanes/calm-shots/ (8 screenshots, 1440 wide).

## Decisions
- Home: 2-line headline, one sentence, Donate + Learn about us. Now: hero, one proof line (replaces the three number cards; same numbers as before), map, threat statistics (kept, none added), "How you can help" (Donate big, two plain links plus Founders), 911 band, footer. 7,500px down to 3,923px at 1440. Removed from Home: Founders banner, streets-in-between route and comparison table, layers tabs, Mission/Vision/Values, Donate strip, gold banner.
- Comparison table lives only on Operational Models; Mission/Vision/Values only on About; the six-layer tabs only on Programs (Operational Models now has a short paragraph linking to Programs, keeping the `#model` anchor); the roadmap lives only on Technology (Programs has one line linking to it). Operational Models H1 changed to "How community response is organized" so it no longer clashes with Programs. "Every alternative covers a piece" stays as a plain list.
- Report and Contact: 911 band first, hero, form, one contact line. "Secure and confidential" appears once on each. Cards, contact blocks, second 911 block, strip and banner removed.
- Endings: 911 Comes First has the band once, at the end. Support, About, Programs, Op Models, Technology, Advisory, Community keep one donate strip, then the 911 band, then the footer. Gold banner removed everywhere.
- Type: gold kickers and hero eyebrows hidden inside `main.calm` (the "Prepared. Vigilant. United." strapline stays in the Home hero markup but is hidden by the same rule, so it no longer shows anywhere; the closing-banner copy of it is gone); all-caps headings converted to sentence case; `text-wrap: balance`; `.section.alt` is white so each page is white plus one navy; cards share one flat style.
- Thank-you: default "Thank you for visiting" with a Donate link; "Gift received" only appears after a gift is found with a valid token (watches `#thanks-sum`). Founders next-step band removed. Verified with Playwright.
- Community: six placeholders replaced by one line for partners and one for voices.
- Support: one FAQ, on Donate (links to `donate.html#faq-heading`); its own $18/$90/$360 chips removed; mail line now says Jewish Defense Federation, PO Box 24036 Los Angeles CA 90024 (matches Donate). "Classes & Training" used for the training link.
- Duplicate photos on one page: Programs card now uses `jdf-master-fleet.jpg`; Operational Models split uses `incident-command-briefing.jpg`; Advisory Board split image dropped. No photos removed from the site.
- Sticky mobile bar no longer shown on Report and Contact (motion.js).
- Map: moving patrol dots removed; label "Schematic map" and "Schematic, not to scale".

## Tests
- `node tests/s/calm.test.mjs`: pass. `node tests/d/pages.test.mjs`: pass. `node --test tests/i/*.mjs tests/g/*.mjs`: 61 pass (`tests/p/*.test.mjs` matches no files; tests/p/shots.mjs is a script and was not run).
- Content checks changed in tests/d: donate-link-in-body skipped for report-concern, contact, operational-procedures; the 3 "Video coming soon" slots check became the two placeholder lines; advisory heading check made case-insensitive.
- `node --check js/motion.js` passes. Screenshots at 1440 and 390 were taken for all 8 pages with no horizontal overflow; I viewed index, report-concern (1440) and support (390). The other screenshots were not inspected by eye. Only the 1440 set is committed (8 files).

## Not verified
Real-device scroll and keyboard behavior; the tokened thank-you path against the live API; hiding the mobile sticky bar when the menu is open (not done); footer link target size was set by CSS but not measured.

## Open questions / for the orchestrator
- Audit items not done (outside this brief): 10 (private-company vs licensed-operator wording, needs David), 11 sources under each statistic, 20 merging Technology/Operational Models pages and removing nav links (needs shared header), 21.
- The `f-sheen` loop is in founders.css; I neutralized it on Home by removing the banner. The Founders page itself still has its own looping seat sheen (not my file).
- ORCHESTRATOR TODO: none required.
