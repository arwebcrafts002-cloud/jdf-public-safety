# Lane E report: confirmed claims restored

## Files changed
index.html, programs.html, training.html, advisory-board.html, report-concern.html, contact.html, operational-models.html, tests/d/pages.test.mjs, this report. Only page bodies were edited. support.html and about.html needed no change.

## Restored (wording from `git show dfcfa4f:<file>`)
1. Special forces: training hero sub, meta unchanged, "Who leads the training?" FAQ, programs Community training panel.
2. Firearms safety: training track (back to six tabs, 01-06 of the original), hero copy, "What can I learn?" FAQ, programs panel and chip.
3. Advisory board: body restored to the pre-lane-D version (six areas in two rows of three, split section, governance). The 911 band and Donate strip from lane D were added before the footer banner. Programs "Where you will see us" has the Advisory Board card back, in a two-up grid of four.
4. Home page "Units on patrol in Zone 1 right now".
5. report-concern "Our trained professionals will evaluate every report seriously and discreetly."
6. "Secure and confidential" under the email in contact and report-concern.
7. operational-models "Every alternative covers a piece" section (four cards, two-up), placed before the split section.
- Stat cards: the training "SF" fact (special forces instructors, 5 tracks, community and personnel) is back as three plain cards in a normal section, NOT the x-stats bar, so the stat bar stays on the home page only.

## Not restored (by instruction)
Support page "Matching gifts, check with your HR department" stays gone. Checked: it is absent.

## Tested
`node tests/d/pages.test.mjs` passes (div/section balance, no em dashes, 911 band, one stat bar, header and footer unchanged vs HEAD, new restored-claim checks, matching-gifts absence).

## Not verified
No visual check in a browser: the six-tab training tablist, the SF cards and the four-card two-up grids were not viewed.

## Open questions
- about.html still lacks lane D's removed "National coordination bodies" row and "zero tolerance" style items; not on the brief's list, so left alone.
