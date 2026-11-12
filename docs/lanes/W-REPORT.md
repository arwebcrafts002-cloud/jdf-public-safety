# Lane W report: a real calendar for classes and events

Brandon, 13 Nov: a calendar of every class and event, with filters (who it is for, type), month or list like Google
Calendar, click for details, register, add to my own calendar; for staff, what is posted and what is scheduled to be
posted, and adding sessions from the calendar.

## What it does

**Members (`account.html#classes`, approved accounts only).** A new "Calendar" section between "My registrations"
and the existing "Upcoming sessions" list.
- Month, week and list views; Today, previous, next. Phones (under 640 px) open on the list view; the month view
  becomes a dot grid with the chosen day's classes under it.
- Filters: "Who it is for" (Everyone, Women, Men, Kids, Teens, Seniors) and "Type" (Self-defense, Situational
  awareness, Firearms safety, Martial arts, Community event, Other). Remembered per member, per device, in
  localStorage (every read and write is wrapped in try/catch; blocked storage just means no memory).
- Chips are colored by type. My confirmed seat is solid; my waitlist seat is outlined.
- Click a class: a dialog with title, type, who it is for, date and time (Los Angeles), length, seats left, price,
  area, my seat. Register / Join waitlist / Cancel use the existing buttons and RPCs (the page's own click handler
  does the work); the result shows in the dialog. "Add to my calendar": an .ics file made in the browser and a
  Google Calendar link. Both carry the address ONLY when the database returned it, for a CONFIRMED seat, inside the
  reveal window; otherwise no address and a sentence saying when it appears.
- "Select several": choose classes, press Register; the page calls `register_for_session` once per class (date
  order), sends the usual notify call for each, then shows one result line per class (seat confirmed, waitlist,
  or the reason it failed).
- Keyboard: every control is a button or checkbox; arrow keys move between days in the month grid (Home/End,
  PageUp/PageDown change week end or month); Escape closes the dialog and focus returns to the class.

**Staff (`admin.html#classes`).** A calendar panel above the session list.
- Every session: published, drafts (dashed outline, "Draft"), scheduled to post later (clock, "Posts Nov 20"),
  cancelled (struck through; hidden until the Cancelled box is ticked). Status filter plus the same two filters.
- Click a session: the existing session editor opens with it. Click empty space in a day (or "Add a session on this
  day" under a chosen day, for keyboard users): the editor opens for a new session on that date (week view: that hour).
- The editor has three new fields: Who it is for, Type, Publish at (Los Angeles time; empty = members see it as soon
  as it is saved as Scheduled). A new session takes who it is for and its type from the class type until changed.
- The calendar's List view IS the existing list (attendees, CSV, reminders, cancel); its "Show" scope select is part
  of that view. A session scheduled to post later shows a "posts Nov 20" pill there too.

**The rule, in the database (`db/calendar.sql`).** A member sees a session only when it is published:
`status = 'scheduled' AND (publish_at IS NULL OR publish_at <= now())`. Enforced in the `sessions_read_members` RLS
policy, in `register_for_session()` (refuses with `session_unavailable`) and in `session_availability()` (no seat
counts for unpublished sessions, so their existence does not leak). The pages also filter, but the database decides.
The address rule (`session_locations`) is unchanged.

## Files

New (this lane owns them):
- `js/calendar.js`: the shared component (no library). Pure helpers exported for tests.
- `css/calendar.css`: its styles, all scoped to `.jcal`; uses each app's own scale (member 12/8 px radius, staff 6 px).
- `db/calendar.sql`: three columns on `training_sessions` (`audience`, `category`, `publish_at`) with check
  constraints, a one-time fill of existing sessions from their class type (only where empty), the replaced policy
  and two functions, grants restated. No new table. Not applied by me.
- `tests/w/calendar.test.mjs`, `tests/w/api.test.mjs`, `tests/w/static.test.mjs`: offline tests.
- `tests/w/demo-server.mjs`: lane N's staff demo server plus calendar sample data (a draft, two sessions scheduled
  to post later, a cancelled one).
- `tests/w/shots.mjs`: browser checks and screenshots (Playwright, demo mode, 127.0.0.1 only).
- `docs/lanes/calendar-shots/*.png`: member month, member week, member list on a phone, member month on a phone,
  member details (desktop and phone), member "select several" results, staff month (with a draft and two scheduled
  sessions), staff week, staff editor with the new fields.
- `docs/lanes/W-REPORT.md`: this file.

Hooks (smallest changes, classes view only):
- `account.html`: the calendar container (`#p-cal-wrap`, `#p-cal`), `css/calendar.css`, `js/calendar.js` (after
  member-app.js, before portal.js).
- `js/portal.js` (Classes only): selects the three new columns (falls back without them, like `reveal_at`), drops
  unpublished rows, mounts the calendar for approved members, feeds it after every load, builds the dialog's
  location block with the existing `locationHtml()` and the existing Register / Cancel buttons, and the
  "select several" loop. The pinned schedule query (`COLS`) and the single location template are unchanged.
- `js/member-app.js` (demo data only): the sample sessions carry audience and type; two more sample sessions (a
  draft and one scheduled to post) exist and the demo hides them from the member, like the database.
- `admin.html`: `css/calendar.css`, `js/calendar.js` (before admin-classes.js).
- `js/admin-classes.js` (Classes only): the calendar panel and its mount, the three editor fields, `openForm()` takes
  a preset date, the save sends the three fields, `loadSessions()` also refreshes the calendar, a "posts <date>" pill
  in the list, and wording for the new errors.
- `api/admin-tools.js`: `sessions.save` accepts `audience`, `category`, `publish_at`; new action
  `sessions.calendar` (staff only: every session starting between two Los Angeles days, at most about three months,
  attendee names stripped); `sessions.list` reads the new columns; `sessionView` adds `audience_key`, `category`,
  `publish_at`, `publish_local`, `publish_text`, `publish_short`, `published` (and `audience` is now the session's own
  label when set, else the class type's, as before).
- `tools/portal-rls-test.mjs`: [W] checks (below).

## Safety details

- Before `db/calendar.sql` is applied, nothing breaks: reads fall back without the columns; a save still saves and
  tells staff that who it is for and the type were not kept. A save with a FUTURE publish time is refused
  (`column_missing`) instead, because dropping it would publish the session at once.
- A session members already hold seats in cannot be hidden behind a later publish time (`already_visible`), the same
  way a session with seats cannot go back to draft.
- The publish time must be before the class starts (checked in the page and on the server).
- `js/calendar.js` never queries the database or the network and never asks for an address; it only draws what the
  page gives it, and every piece of text goes through its escape function.
- No secrets anywhere; no em or en dashes in any file this lane touched (tested).

## Tests run, and how

- `node --check` on every JS file touched or added: all pass.
- Offline suite, every `tests/*/*.test.mjs` (28 files, plain node): all pass, including the new lane W files:
  - `tests/w/calendar.test.mjs` (11): Los Angeles days across the end of daylight saving, month grids, week titles,
    audience and type from a class type, states and filters, the address rule for .ics and Google links (confirmed
    seat only, reveal window only, never for waitlist or no seat), RFC 5545 escaping and 75-octet folding, remembered
    filters with broken or blocked storage, week layout of overlapping sessions.
  - `tests/w/api.test.mjs` (6): parsing (keys or labels, Los Angeles publish time, summer and winter, before the
    class), save and list, `already_visible`, `sessions.calendar` (all states, no attendee details, range limits,
    members refused), behaviour before the SQL is applied, the dashboard untouched.
  - `tests/w/static.test.mjs` (7): the SQL (columns, checks, no new table, nothing for visitors, the publish
    condition in the policy and both functions, QA L5 limit kept), page wiring and script order, the member demo keeps
    the rule, copy rules.
- Browser, Playwright 1.58 from another project on this machine with the local Chromium build, demo mode on
  127.0.0.1, every other request blocked (none were attempted):
  - `tests/w/shots.mjs`: 48 checks pass (desktop and 390 px member, pending member, staff desktop and 390 px):
    published only, filters and memory, dialog content, .ics and Google link with and without the address, register
    from the dialog, keyboard day moves and Escape, week view, select several with per-class results, phone list
    default, dot grid, no horizontal overflow, staff draft and "Posts" chips, editor fields, publish a draft later,
    create on an empty day, cancelled filter and read-only dialog, keyboard path to "Add a session", List view = the
    existing list, no JavaScript errors.
  - Lane O's `tests/o/shots.mjs` still passes (61 of 61). Lane N's `tests/n/shots.mjs` runs with no page or console
    errors.

Command used for the browser runs (paths are this machine's):
`PLAYWRIGHT_CORE=<a node_modules/playwright-core> CHROMIUM=<chrome.exe> node tests/w/shots.mjs --out <dir>`

## Not verified

- **The RLS test against the real database.** There is no `.env.lane` in this worktree, so
  `tools/portal-rls-test.mjs` could not run, and I did not contact Supabase at all. The new [W] checks: a member
  cannot see or register for a draft (works today) or a session before its publish time; staff see both; seat
  counts reveal neither; a member cannot move a publish time; once the time passes the member sees it, can read the
  new columns and can register; the database refuses an unknown audience; with `JDF_API_BASE`, the staff calendar
  lists drafts and unpublished sessions and refuses a member. The publish-time checks print SKIP until
  `db/calendar.sql` is applied.
- `db/calendar.sql` has not been run anywhere (no DDL by lanes). It was checked by reading and by the static test.
- Real devices: iOS Safari and Android handling of the .ics download, and a real screen reader pass. Keyboard and
  focus were checked in Chromium only.

## ORCHESTRATOR TODO

1. Apply `db/calendar.sql` AFTER `db/training.sql` and `db/grants.sql`. Then run
   `JDF_ENV_FILE=... node tools/portal-rls-test.mjs` and expect the [W] lines to PASS.
2. `db/training.sql` defines the same policy and functions without the publish condition. If `training.sql` is ever
   run again, run `db/calendar.sql` right after it, or fold section 3 of `calendar.sql` into `training.sql`
   (replace `sessions_read_members`, `session_availability()` and `register_for_session()` there with these
   versions). Otherwise members could see and book a session before its publish time.
3. No new environment variable, no `vercel.json` change, no shared header or footer change.
4. Merging with the staff list paging lane: in `api/admin-tools.js` `sessionsList` my change is the one line that
   now calls `sessionRows(ctx, SCOPES[scope](now), 2000)`; keep that call (it adds the calendar columns with a
   fallback). In `js/admin-classes.js`, the calendar hides `#cl-list` and `#cl-scope-wrap` outside its List view
   (`listEls`); if paging controls are added outside `#cl-list`, add them to `listEls`.
5. Merging with the mobile CSS lane: this lane changed no shared stylesheet; everything is in `css/calendar.css`.

## Decisions made (safe choices) and open questions

1. **The old "Upcoming sessions" list stays** under the calendar ("replaces/augments"), because lane O's browser
   script counts and clicks it. The calendar's List view covers it; once that script is updated, hiding the old
   section is a one-line change (hide the section that holds `#p-sessions` when the calendar mounts). Brandon: keep
   both, or calendar only?
2. **Filters are literal**: unticking Everyone hides "Everyone" classes even when Women is ticked. Should a women's
   filter also show classes open to everyone?
3. **Publishing sends no email.** A "new class posted" announcement to members could come later.
4. **"Men" and "Seniors"** are new audiences (from the brief); no class type exists for them yet, so they appear only
   when staff choose them in the editor.
5. The staff Dashboard "Upcoming classes" count includes sessions scheduled to post later (they are on staff's
   schedule). Left unchanged.
6. A publish time in the past is accepted and simply means published.
7. The week starts on Sunday (US). Times are always Los Angeles time.
8. A member who downloads the .ics before the reveal window gets no address in it; the dialog says the address
   appears on the page and in the reminder email, and a later download includes it.
9. The [W] skips in the RLS script do not change its exit code (unchanged behaviour); the run prints them as SKIP.
10. Adding a type later needs three places: the check constraint in `db/calendar.sql`, `CATEGORIES` in
    `js/calendar.js`, `CATEGORY_KEYS` in `api/admin-tools.js`.
