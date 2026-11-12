# Lane R report: pagination in the staff app

Brief (Brandon, 13 Nov): People loads far too many rows. Cap every long list at 25 rows per page with Previous / Next, "Showing 26 to 50 of 312", and a page-size choice (25, 50, 100). Sorting, filters and search apply to all rows. CSV still exports everything that matches. Page and filters in the URL hash so Back works. On the profile, show the 10 most recent gifts and emails with "Show all".

## What changed

**One pager for the whole app** (`js/staff-app.js`, lists and paging only; the Settings view is untouched):
- Under every long list: "Showing 26 to 50 of 312", "Rows per page" (25, 50, 100), "Page 2 of 13", "← Previous" and "Next →". A list that fits in 25 rows shows only the count (no arrows to click that do nothing).
- Default 25. The page (1-based) and size live in the hash: `#people?tag=Donor&sort=name&dir=asc&page=3&size=50`. A first page at 25 keeps a short address.
- **Back:** a new page or a new rows-per-page choice is a history entry (`pushState`), so Back goes to the page before. Filters, search and sorting replace the current entry (typing in search does not fill the history). Back from a profile returns to the same page, sort and filters. A stale bookmark past the end (`page=99`) shows the last page and corrects the address.
- Changing rows per page keeps the first row on screen in view (rows 26 to 50 at 25 per page become page 1 at 50 per page).
- Keyboard: after Previous / Next / rows per page, focus stays on the same control (or the other arrow at the end of the list).
- Pure helpers, exported for tests: `readPage`, `pageHash`, `pageInfo`, `resizePage`, `pageEvent`, `settlePage`.

**Server-side paging** (the browser gets one page plus `total`; every filter, search and sort runs over ALL matching rows first):
- `api/admin-tools.js`: new shared `pageOf` (limit capped, offset past the end moves to the last page) and `sortBy`. `donations.list` and `inbox.list` use it (old defaults of 100 kept when no limit is sent). `members.list` (Approvals) gained `sort`, `dir`, `limit`, `offset`, `total`; counts still cover every account. `sessions.list` gained `limit`, `offset`, `total` and `attendees_limit` (each session carries its first attendees plus `registrations_total`). New list action `sessions.attendees { id, limit, offset }` pages one class's attendees (confirmed first, then waitlist). `founders.review` gained `sort` (seat, donor, amount, refunded_at), `dir`, `limit`, `offset`, `total`. Every action still checks staff first.
- `api/admin-people.js`: `list` uses the shared pager (cap 200). `emails` accepts `limit` / `offset` and always returns `total`.
- **Older callers are unchanged:** without `limit`, `members.list`, `sessions.list`, `founders.review` and `emails` answer every row as before (other lanes' tests and `tests/c/admin-live.mjs` rely on that).
- **CSV:** the CSV branch runs before paging and ignores `limit` / `offset`; the browser never sends them with `format: 'csv'`. Tested for People, Donations, Messages and the attendee CSV.

**Each list:**
- People: 25 per page, server-side, all columns sort across all 312, filters reset to page 1.
- Donations: same; the totals strip and "Totals by fund" are for every match. Founders seats to review: paged and now sortable (seat, donor, amount, refunded on).
- Messages: same; the open message is also kept in the hash now, so Back from a sender's profile reopens it on the same page.
- Approvals: sorting and paging moved from the browser to the server (`members.list`).
- Classes: the session list is paged (scope in the hash too), and each class's attendee list is paged through `sessions.attendees` with its own pager. The open class and its attendee page are in the hash (`open`, `apage`, `asize`), so Back from an attendee's profile reopens that class on that page.
- Email: the campaign list is paged (`#email?page=2`). Its server, `api/email-campaign.js`, is not mine and returns the newest 100 campaigns, so those pages are cut in the browser.
- Profile: Giving history and Emails sent show the 10 most recent with "Show all N gifts" / "Show all N emails"; after that, 25 per page with the same pager and "Show only the 10 most recent". Gifts are already all in the profile answer (up to 500), so they are paged in the browser; emails are paged on the server. The choice is kept in the hash (`gifts=all&gpage=2`, `emails=all&epage=2`) with replaceState, so Back from a profile still goes to the list.

**Demo data** (`tests/n/demo-data.mjs`, invented, @example.org only): 312 people (110 more donors, 70 more newsletter readers, 24 more people waiting for approval, 31 more approved members), about 339 gifts, 42 messages, 30 waiting for approval, an open evening class with 40 seats taken and 2 waiting (42 attendees), and a year of briefing emails to the first donor (18 emails, so "Show all" shows).

## Bugs found in lane N code and fixed (files I own)
1. **Profile clicks answered by an earlier profile** (`js/admin-people.js`): the profile put its click and submit handlers on the shared `#view` element, so they piled up. After opening person A and then person B, removing a tag, Block / Approve, Separate or Join on B's page also ran A's handler against A, and could redraw A's profile. Now the handlers go on a wrapper made for each visit.
2. **Approvals "Ready to approve only" was always on** (`js/admin-classes.js`): the checkbox was read by its value ("1"), not by whether it is ticked, so people who had not confirmed their email never showed in "Waiting for approval". Now it reads `checked`. Found by the browser check (30 waiting, only 24 shown).
3. **Email shown twice on wide screens in People** (`css/staff-app.css`): `.tbl .sub` overrode `.only-sm`, so the phone-only email line also showed on desktop.

## Files
Changed: `js/staff-app.js`, `js/admin-people.js`, `js/admin-donations.js`, `js/admin-messages.js`, `js/admin-classes.js`, `js/admin-email.js`, `css/staff-app.css`, `api/admin-tools.js` (list actions, plus the new `sessions.attendees` list action), `api/admin-people.js` (`list`, `emails`), `tests/n/demo-data.mjs`.
New: `tests/r/paging.test.mjs`, `tests/r/api.test.mjs`, `tests/r/browser.mjs`, `docs/lanes/staff-shots/people-paged-1440.png`, `people-paged-page2-1440.png`, `people-paged-390.png`, this report.
Not touched: `js/admin-settings.js`, `admin.html`, `css/style.css`, header/footer, `vercel.json`, `db/*`, `api/email-campaign.js`.

## Tests (all offline)
- `node --test tests/r/*.test.mjs`: **30 pass**. Pure helpers (hash round trip, "Showing 26 to 50 of 312", 1,312 with a comma, resize keeps the first row, Previous/Next/size events, stale page), server `pageOf` / `sortBy`, and the API on 312 people / 120 gifts / 60 messages / 71 accounts / 30 classes with 42 attendees / 30 seats: page 2 equals rows 26 to 50 of the whole sorted list, filters and search before paging, totals over every match, caps, past-the-end, CSV ignores the page, attendee pages, older callers unchanged, staff only. Static checks: every list asks the server for one page, shows the pager, keeps page in the hash; CSV calls never send a page; no dashes or secrets; Settings untouched.
- `node --test tests/*/*.test.mjs tests/g/*.mjs tests/i/*.mjs tests/k/*.mjs`: **276 pass** (246 before plus the 30 new). `tests/n/*.test.mjs`: 40 pass. `node tests/b/email.test.mjs`: 741 pass. `node tests/d/pages.test.mjs`: pass. `node --check` on every JS file touched.
- `node tests/r/browser.mjs <dir> [--all]`: **51 checks pass** in headless Chromium against `tests/n/demo-server.mjs` (real API handlers, in-memory data, no network): People 25 rows and "Showing 1 to 25 of 312", Next, hash, page 2 equals the server's page 2, Back and Forward, 50 and 100 per page, sort by name across all 312 (page 3 = rows 51 to 75 of everyone), Back from a profile keeps page and sort, the Donor filter counts every donor and its CSV download has every donor, `page=99` goes to the last page; profile 10 gifts then all, 10 emails then all, preview still opens, reload keeps "Show all"; Donations (CSV has all 339, amount sort puts the largest gift first), Messages last page, Approvals pages and name sort, Founders count only, Email campaign count; Classes attendee pages, Back from an attendee reopens the class on attendee page 2; phone (390): pager fits, page not wider than the screen; no console or page errors.
- Lane N's own `tests/n/shots.mjs` (all 12 views at 1440 and 390) ran with no page or console errors after these changes.
- Screenshots: 3 committed (People page 1 at 1440, page 2 at 1440, page 1 at 390). I looked at those plus Profile, Classes attendees, Approvals, Donations and Messages; that is how bug 3 and the out-of-order demo class were found and fixed.
- Playwright is not a site dependency. On this machine: `PLAYWRIGHT_PATH=<global npm>/openclaw/node_modules/playwright-core` and the headless Chromium in `%LOCALAPPDATA%/ms-playwright/chromium_headless_shell-1254` (the script finds both by itself on this machine).

## Could not verify
- Nothing ran against the real Supabase: there is no `.env.lane` in this worktree, and nothing here needed it. The real PostgREST `order`, embedded `registrations` and `email_sends` filters were exercised only through the in-memory stand-ins.
- Real sign-in path (unchanged code); browsers other than headless Chromium.
- Scale: the server still reads every row of a list (1000 at a time) and filters, sorts and pages in the function, because tag-prefix matching, giving-in-range and the inbox merge are computed there. That is right for thousands of rows; at tens of thousands of people or gifts, moving the simple cases into PostgREST (`limit`/`offset` with `Prefer: count=exact`) would be the next step.
- `docs/lanes/staff-shots/people-1440.png` (lane N) still shows the old 100-row page and the duplicate email; I added new shots rather than overwrite theirs.

## Decisions (safe choices)
- "Email sends" read as the lists of sent email that exist in the staff app: a person's **Emails sent** (10 most recent, then pages) and the **campaign list** on the Email screen (paged). There is no app-wide log of every sent email today; I did not invent one.
- Page changes add history entries; filters and sorting do not. Profile "Show all" and its pages replace the entry so Back from a profile always returns to the list.
- Short lists (25 rows or fewer) show the count without arrows or a size menu.
- A negative or non-number `limit` falls back to the default; `limit` is capped (People 200, Donations 500, Messages 300, everything new 100).
- Campaigns and profile gifts are paged in the browser (their data is already complete in one answer; the campaign server is lane B's file).

## ORCHESTRATOR TODO
- None required: no new environment variables, no `vercel.json` change, no SQL, no new tables.
- Optional, owner of `api/email-campaign.js`: if JDF ever has more than 100 campaigns, add `limit`/`offset`/`total` to its GET so the campaign list can page on the server (today it returns the newest 100).

## Open questions
- Did "Email sends" mean an app-wide log of every email sent (all templates, all people), with search? If so, that is a new screen; the server side would be one more list action on `email_sends`.
- Should the old `people-1440.png` in `docs/lanes/staff-shots/` be replaced by `people-paged-1440.png`?
