# Lane X report: multi-select tags in the staff app

Brief (Brandon, 13 Nov): "make sure the tags I can do multi-select." Done in the People view, which is the only list in the staff app that filters by tag (the Dashboard tiles link into it), and in the profile tag editor.

## What staff get

**Tag filter (People).** The single "Tag" dropdown is now a multi-select: a button ("Any tag", "Donor", "2 tags") opens a dropdown with a search box and a checkbox per tag, grouped "Set from the data" (Donor, Monthly donor, Founders Club, Member (any status), Member: approved / pending / blocked, Class attendee, Newsletter, Alerts opt-in) and "Staff tags", each with how many people carry it. Each tick reloads the list (server side, all pages). Chosen tags show under the filters as removable chips, with a **Match any / Match all** toggle once two or more are chosen, and a one-line explanation ("People with at least one of these tags"). "Clear tags" and the existing "Clear" reset them.

**Address bar.** `#people?tags=donor,Board%20contact&match=all&page=2&size=50` alongside the other filters and paging. Match any is the default and is left out of the address. Older links still work: `#people?tag=Donor` (Dashboard tiles, bookmarks, `#subscribers`) shows the Donor chip and the address moves to the new form.

**Bulk actions.** A checkbox on every row (Shift and click picks a range), a header checkbox for the page, then "All 25 on this page are selected. Select all 312 people who match". A bar shows "N selected" with **Add tags**, **Remove tags**, **Export selected** and Clear selection. Picks are kept across pages, sorting and a visit to a profile and Back; changing the filters starts again. In "everyone who matches" mode, unticking a row leaves it out ("311 selected: everyone who matches, less 1 unticked").
- Add tags / Remove tags open a dialog with the same picker: tick existing staff tags, or (Add only) type a new one and press Enter. A tag that already exists in other letter case is reused, a tag nobody has yet is marked "new", and automatic tag names (Donor, Member...) are explained and refused. The button says what will happen ("Add 2 tags to 36 people"). Sent 1,000 people at a time with progress; a toast says what changed ("Added Spring mailing and Call back to 36 people. 1 person already had them.").
- Export selected downloads a CSV of exactly the people picked (same columns as Download CSV).

**Profile tag editor.** The text box is replaced by the same picker: the person's staff tags are ticked, every staff tag in use is suggested (fetched when it opens), new ones can be typed, then **Save tags** (Cancel, Escape or a click outside changes nothing). The x on each chip still removes one tag at once.

**Keyboard and screen readers.** Real checkboxes (Space ticks, "checked" is announced, counts read as "144 people"); Down opens the dropdown and moves through it, Up returns to the search box, Enter in the search ticks the only match or makes the new tag, Escape closes and returns focus to the button. Removing a chip moves focus to the next chip; the dialog is a modal `<dialog>` that returns focus to the button that opened it.

## Server (`api/admin-people.js`)

- `list`: `tags[]` (up to 20) plus `match: 'any' | 'all'`. Without `match` it stays "all", exactly as before, so older callers and the existing tests are unchanged. Answers `tag_options` [{ value, count, auto }] (all_tags and staff_tags are still there).
- `list` with `emails[]` (up to 15,000): only those people (Export selected; an empty list is nobody, never everyone). `format: 'emails'`: every matching address and nothing else, used when "everyone who matches" starts a bulk action. CSV exports audit `selected: true|false`.
- `tags.bulk { op: 'add'|'remove', tags[] (1 to 10), emails[] (1 to 1,000) }`: staff only (the same `requireStaff` check on every call), more than 1,000 people is refused (413 `too_many_people`), more than 10 tags refused, automatic tags refused on add. Addresses joined into another profile count as that profile; unknown addresses are counted, not written. Inserts go 1,000 rows per request with `on_conflict=email,tag` and ignore duplicates; deletes go 100 people per request so the URL stays short. One `staff_audit` row per call: `people.tags_bulk` with op, tags and counts, never addresses (each added row keeps `created_by`).
- `tags.list`: every staff tag in use with a count, for the profile editor.
- `tag.add`, `tag.remove` and everything else are unchanged.

No SQL, no new table, no new environment variable, no vercel.json change.

## Files changed

- `api/admin-people.js`: tag match any/all, emails[] filter, format emails, tag_options, tags.bulk, tags.list (pure helpers exported for tests: matchTags, isAutomatic, cleanTagList, tagOptions, planBulk, listFilters).
- `js/staff-app.js`: tag helpers (tagList, readTags, tagsHash, cleanTagText, isAutoTag, pickerItems, canonTag, chunks, makeSelection, bulkSummary, constants), buildFilters sends `match` with two or more tags, three new error messages.
- `js/admin-people.js`: the tag picker, the People list (filter, chips, Match toggle, row picking, bulk bar, dialogs, Export selected) and the profile tag editor. Nothing else in the file changed.
- `css/staff-app.css`: styles for the above (appended block plus three phone rules).
- `tests/x/api.test.mjs`, `tests/x/ui.test.mjs`, `tests/x/demo.mjs`, `tests/x/browser.mjs`.
- `docs/lanes/staff-shots/`: tags-filter-1440, tags-filter-390, tags-match-1440, bulk-select-1440, bulk-tag-1440, bulk-tag-390, profile-tags-1440.
- `docs/lanes/X-REPORT.md` (this file).

## Tests run

- `node --test tests/x/*.test.mjs`: **33 pass**. Server: any/all union and intersection, "all" default kept, older `tag`, blanks ignored, with search/status/paging and totals; tag_options counts and order; emails[] (including a joined address; empty list is nobody; over 15,000 refused); format emails returns addresses only; bulk add (existing spelling reused, duplicates dropped, joined and unknown and bad addresses, created_by); bulk remove (letter case, rows under a joined address, others untouched, nothing to remove writes nothing); every refusal writes nothing; non-staff gets 403 and the database is not touched; 1,000 people works, 2,000 rows go as 2 inserts, 250 removals as 3 deletes each under 8,000 characters; one audit row per call with no address; single tag actions unchanged. Browser helpers: buildFilters (the old request is identical), address-bar round trip with other filters and paging, old `tag=` and `#subscribers` links, browser and server clean tags identically and agree on automatic tags and limits, picker search and "new tag" rules, selection model, chunking, toast wording. Static: lane R's exact list call, the pager, no page on CSV calls, the `pf` wrapper, no dashes, no secrets, no demo data in site files.
- `node --test tests/*/*.test.mjs tests/g/*.mjs tests/i/*.mjs tests/k/*.mjs`: **323 pass** (290 before plus the 33 new). `node tests/b/email.test.mjs`: 741 pass. `node tests/d/pages.test.mjs`: pass.
- `node tests/x/browser.mjs docs/lanes/staff-shots` (Playwright, headless Chromium, demo server on localhost, invented data, no network): **107 pass**, no script errors. Covers the dropdown (open, focus, groups, counts, search, tick, stays open), chips and their remove buttons, Match any and Match all against the server's counts, the address bar and a reload, keyboard only (Down, Space, Escape), click outside, tags with member status, Clear; old `tag=Donor` link; the select multiple (lane R's way of setting the filter); row picks, Shift range, header box, select all who match, unticking in that mode, picks kept across pages and Back from a profile, cleared on a filter change; Add tags to everyone who matches with a new tag and an existing one, then Remove, checked against the server and the audit; Escape on the dialog; Export selected (3 picked rows, and everyone less one); the profile editor (Cancel saves nothing, Save adds and removes, focus returns, chip x); 390 px: no sideways scroll, dropdown and dialog fit.
- `node tests/r/browser.mjs`: **51 pass** (lane R's paging test, which sets the tag filter with `selectOption('#pp-tag', 'donor')`: kept working by a select multiple, out of sight, that holds the same choice as the picker).
- `node --check` on every JS file touched.

## Not verified

- **No live database.** There is no `.env.lane` in this worktree, so nothing ran against Supabase. Everything above ran on the in-memory stand-in (`tests/g/fake.mjs`). The PostgREST features used are the ones the file already used (on_conflict with ignore-duplicates, `in.()` filters, DELETE with filters) plus an array body on insert; worth one smoke test after deploy: tag two people in bulk, then remove the tag.
- **Lane N's screenshot script** (`tests/n/shots.mjs`) did not start here: its Playwright build looks for a browser version this machine does not have. It is lane N's file, so not changed. Lane R's browser test covers People and the profile and passed.
- Real screen reader runs (VoiceOver, NVDA) were not done; checked by markup and keyboard tests only.

## Choices made (each one constant or line)

- **Match any is the default** in the staff app when two or more tags are chosen (`TAG_MATCH_DEFAULT` in `js/staff-app.js`). The server default without `match` stays "all" so older callers behave as before; the app always sends `match`.
- Picks are cleared when the filters change (as in Gmail), and kept after a bulk change so staff can export the same people.
- Automatic tags cannot be added or removed in bulk; they come from the data.
- The bulk audit row holds tags and counts, not addresses (the rule at the top of the file). Who added a tag is on each `people_tags` row (`created_by`); removals are recorded only as counts.

## Open questions for Brandon

1. Default Match any or Match all? Any is set; one constant to switch.
2. Should a bulk removal record which people lost the tag (up to 1,000 audit rows per call), or are counts enough?

## ORCHESTRATOR TODO

None. No SQL, environment variable, vercel.json, header or footer change is needed.
