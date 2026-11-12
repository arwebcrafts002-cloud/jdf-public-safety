# Lane Y report: home page rebuild, header actions, create-account route

## Files changed
`index.html` (body), `merch.html` (body), new `join.html`, new `css/home.css`, `css/site-shell.css`, `tools/apply-shell.py` (and its output: header, footer and the `site-shell.css?v=2` link on every public page), `tests/y/` (new), `tests/d/pages.test.mjs`, `tests/s/calm.test.mjs`, `docs/lanes/home-shots/`.

## Home: sections restored and order
1 Hero (new) > 2 The zone (map with radar sweep, kept) > 3 The threat (6,274 / 817 / 202 / 80% dial, plus the 54% unreported line) > 4 The gap (West and Metro SPAs with the JDF zone on the seam, 8,555 LAPD officers, what JDF adds, "911 comes first", complements LAPD) > 5 How we protect (the six-part tabs, plus the 66 / 5.2 / 80 numbers) > 6 Mission, vision, key values (word for word from the deck, all four values) > 7 Streets in between and the comparison table (and "doing nothing is the true incumbent") > 8 Founders Club > 9 Get involved (Donate, Create an account, Founders, Merch, Volunteer, Report a concern, inline newsletter form) > 10 911 band > footer.
Restored from the earlier versions: mission/vision/values, the six-part tabs, the three numbers, the comparison table, the Home-School-Synagogue route, the Founders banner, the threat section. Dropped: the old CTA cards, the give strip, the gold closing banner, the live-unit map markers and ticker (still off per lane S).

## Headline options (deck language)
1. **Presence before the incident.** (deck p6; USED)
2. The street a child walks to school is the street we were built to cover. (deck p5)
3. Every alternative covers a piece. Only JDF covers the neighborhood. (deck p13; used as the comparison heading)
Hero sentence: "JDF is a public safety nonprofit putting armed patrol, K-9 and 24/7 dispatch on every street of Pico-Robertson and Beverlywood, funded by the community and protecting everyone."

## Why the logo did not pop, and the fix
The shield is navy with a gold rim, and the page was navy, so its body vanished. The hero is now light (soft grid, gold glow) with the 551px shield at up to 460px wide, crisp, with a tinted shadow. Recommendation implemented: keep a SMALL mark (52px, 46px scrolled) in the nav on every page, because inner pages have no hero and visitors expect a home link; the hero carries the big one. Removing it entirely would leave inner pages without a brand anchor. Easy to drop later: delete the `.brand` anchor in `tools/apply-shell.py`.

## Header actions
Top right is now a plain "911" text link (no pill, border or fill) and the Donate button. Sign in is gone from the bar. Get Involved menu: Donate, Founders Club, Create an account, Member sign in, Newsletter, Merch, Volunteer. New Contact menu: Contact, Report a Concern. Footer: Get involved column (adds Create an account, Newsletter, Member sign in), new Contact column (Contact, Report a Concern). Mobile drawer: 911 is still the first item (quieter outline row), "Sign in or create account" button removed, Donate stays.
Note: the Newsletter menu href is `./index.html#newsletter` on purpose, because js/main.js strips the hash and would otherwise mark Get Involved "active" on Home.

## Create account
`join.html` forwards (meta refresh and `location.replace`) to `account.html#signup`, which already opens the Create account tab (js/portal.js). Every "Create an account" link on Home, merch, menus and footer points to `join.html`. It is not in sitemap.xml and I did not edit that file.

## Merch
Each of the four items says "Not available yet." and "Create an account and we will tell you when it is" (join.html) or "get the newsletter" (#notify). Hero buttons are now Create an account / newsletter / Donate. The existing notify form is unchanged.

## Length, before and after (full page)
| | 1440 | 390 |
|---|---|---|
| Before | 3,919 px | 5,467 px |
| After | 8,014 px | about 12,300 px |
About twice as long, by design (ten sections instead of five). If Brandon wants shorter, the cheapest cuts are the comparison table (section 7) and the "what JDF adds" row.

## Tests
- `node tests/y/home.test.mjs`: new (story order, mission/vision verbatim against the deck, no deck financials, header right cluster, menus, footer, create-account links, merch, no em dashes). Pass.
- `node tests/d/pages.test.mjs`: pass. Intentional changes: Sign in must now be in the Get Involved menu and not the top-right cluster; the shared-shell comparison also ignores a leading `./`.
- `node --test tests/s/*.test.mjs tests/t/*.test.mjs tests/g/*.mjs tests/i/*.mjs`: 68/68 pass. Intentional change in `tests/s/calm.test.mjs`: the "duplicated sections must not come back" check on Home now asserts the restored sections exist and the hero has one headline and two buttons. (`tests/p/` has only shots.mjs, no tests.)
- `python3 tools/apply-shell.py --check`: shell identical on all public pages.
- Screenshots in `docs/lanes/home-shots/` (home full page, hero, Get Involved and Contact menus, mobile drawer, merch, create-account route, at 1440 and 390; no horizontal overflow). Regenerate with `PLAYWRIGHT_CORE=... node tests/y/shots.mjs`.

## Not verified
- The newsletter form was not posted to a live API (not allowed). The code path is the same as merch's existing form.
- Count-up and reveal animations were checked with reduced motion on; not watched in a live browser.
- Real iOS Safari.

## Deliberately left off Home (decisions for Brandon or David)
All deck financials (founder investment, Phase I capital, budgets, projections, program-spending percentage, the officer-cost comparison $32,364 / $647,276), sponsorship amounts, market size and roadmap. Threat statistics are used (they were already on the site).
about.html may still carry an older, slightly different mission/vision wording (I did not touch it): Home now matches the deck exactly.

## ORCHESTRATOR TODO
None required. Optional: add join.html to nothing (leave out of the sitemap); consider `Vary`/cache bump is already done via `?v=2` on site-shell.css.

## Open questions
Is the small nav mark wanted, or remove it entirely? Is "Volunteer" meant to go to Contact (done) or to a dedicated form?
