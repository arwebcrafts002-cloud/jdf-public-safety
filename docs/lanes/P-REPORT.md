# Lane P report: public header, menu, footer

## Files changed
- New: `css/site-shell.css`, `tools/apply-shell.py`, `tests/p/shots.mjs`, `docs/lanes/site-shots/` (8 PNGs), this report.
- Edited: `js/main.js` (dropdown keyboard support, Escape closes drawer), `tests/d/pages.test.mjs` (new shell checks), header, footer and one `<link>` in `<head>` of all 17 public pages (404, about, advisory-board, community-network, contact, donate, founders, index, merch, operational-models, operational-procedures, programs, report-concern, support, technology, thank-you, training).
- Page bodies untouched, except the index.html ticker block, which was deleted (the brief allowed it). `js/motion.js` has no ticker code, so nothing changed there.

## What was done
- Header: the new `images/icon-shield.png` shield at 76px (64px when scrolled, 54px on small phones), no text beside it.
- Menu: Home | About (About, 911 Comes First, Operational Models, Advisory Board, Technology) | Programs (Programs, Classes & Training, Community & Partners) | Get Involved (Donate, Founders Club, Merch, Report a Concern) | Contact. The brief's structure was used as proposed, with one change: the dropdown titles use sentence case and each item has a one-line description.
- Right side: a small, calm "911 / Emergency? Call 911" pill (red badge, outlined, no animation), then Sign in (account.html), then the single gold Donate button. At 1260px and below the pill's text collapses to just the "911" badge.
- Mobile (1080px and below): logo, 911 badge, small Donate, hamburger. The drawer starts with the red "Emergency: Call 911" item, then Home, Contact and the three groups. It ends with Donate and "Sign in or create account".
- Footer: simplified to the shield with name, one-line description, phone and email, three link columns, and a small-print row ("In an emergency, call 911 first", KD Security PPO#, copyright). The old "Partnership" column is gone. KD Security and PPO# 120677 are kept because they were already on the site. The small-print row leaves room for the Ask Us chat button.
- Motion: ticker hidden by CSS as a backstop and removed from index.html. Animations are switched off in the header, in the footer and on the page-body `.x-911` band (it was blinking and shifting). Radar and other body animations are untouched.
- Accessibility: skip link kept, `aria-expanded`, `aria-controls` and `aria-haspopup` on the toggles, visible gold focus rings, Down/Up arrows move through a dropdown, Escape closes it and returns focus to the button, tabbing out closes it, Escape closes the drawer.

## Tested
- `python3 tools/apply-shell.py --check` shows the script is idempotent. Re-run it after any shell edit.
- `node tests/d/pages.test.mjs` passes. It checks that the header and footer are identical on all public pages (404's leading `/` is normalised), that the logo is icon-shield.png, that the tagline is gone, that Sign in and Merch are in the header, that exactly one Donate style appears, that the drawer starts with 911, that there is no ticker, and that there is no animation on the 911 element.
- `node tests/p/shots.mjs` (Playwright core with local Chrome, local static server, outside requests blocked) passes: logo width, no ticker, no overflow at 1440 and 390, ArrowDown and Escape behaviour, no header animation. Screenshots at 1440 and 390, closed and open, on index, about, donate and founders; the 8 most useful are in `docs/lanes/site-shots/`.
- `node --check js/main.js` and `node --check js/motion.js` pass.

## Not verified
- Only Chrome was tried. Safari and Firefox, a real phone, and screen readers were not.
- Other lanes' tests that look at the old header and footer markup (for example tests/qa, tests/o, tests/g static checks) were not run or updated. If they look for "Member Sign In" or the old nav, they may need updating.
- Pages outside the public set (admin, account, trainings) were not touched and were not looked at.

## Open questions and notes
- The "Support JDF" page (support.html) is no longer in the menu or footer, since Donate replaces it. Say if you want it back.
- Merge: other lanes editing page bodies will not conflict, but donate.html, founders.html and index.html now differ in header, footer and head. If a lane re-applies an old shell, run `python3 tools/apply-shell.py`.
- `css/motion.css` still holds the old ticker, header pulse and `.x-911` animation rules; they are overridden in site-shell.css. They can be deleted later (ORCHESTRATOR TODO, optional).
- The mid-page sticky "give bar" on mobile comes from js/motion.js and was left alone; it is a second Donate button, so say if you want it removed.
