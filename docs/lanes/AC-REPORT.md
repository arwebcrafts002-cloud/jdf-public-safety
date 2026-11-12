# Lane AC: photo gallery and press page, managed by staff

Brandon, 13 Nov: "a photo gallery where we can post pictures, maybe press or news."

Design read: a trust-first public page for neighbors and donors, in the site's existing language (white page, navy ink, gold as the only accent, no dark sections; the photo viewer is white too). Even grid, not masonry, so the order staff set is the order people read.

## What was built

**Public page `gallery.html` ("Photos and press")**, shell copied from the shared header and footer.
- Photo grid (4 columns at desktop, 2 on phones), lazy-loaded after the first 8, captions, alt text on every photo, album filter with counts (All, Patrol, Training, Community, Events; the choice is kept in the address as `?album=`), "Show more photos" after 24.
- Photo viewer: a native `<dialog>`, white. Arrow keys, Home and End, swipe left and right (touch and pen), Escape or the Close button closes, focus goes back to the photo last shown, page scroll is locked while open. A link `gallery.html#photo-<id>` opens the viewer on that photo (the home strip uses it).
- "In the news": headline (opens in a new tab, `noopener noreferrer`), outlet, date, optional thumbnail; an item without a picture shows the outlet's first letter so the list stays aligned. Press contact line: info@lajdf.com.
- States: loading shapes in the grid; empty: "Photos coming soon." with a link to the newsletter; a filter with no photos says so; errors say "Photos could not be loaded"; tables not created yet count as empty.
- Ends with the Donate strip and the 911 band like the other pages.

**Data `db/gallery.sql`** (written, not applied).
- `gallery_photos` (id, storage_path, thumb_path, caption, alt, album, taken_on, width, height, published, sort, consent_confirmed, consent_confirmed_by, consent_confirmed_at, created_by, created_at, updated_at, published_at) and `press_items` (id, headline, outlet, url, published_on, thumbnail_path, published, created_by, created_at, updated_at).
- Check constraint: a photo can be published only with `consent_confirmed` AND alt text. Album limited to the four names. Paths limited to the exact shapes the API issues. Press links http or https only.
- Bucket `gallery` created by `insert into storage.buckets`: PRIVATE, 8 MB, JPEG / PNG / WebP. A public bucket would serve every file to anyone with its path, published or not, and keep serving it after staff unpublish. Instead one storage policy lets visitors read (and so get a signed link for) only files that belong to a published, consent-confirmed photo or a published press thumbnail. No browser write policy on storage.
- RLS: anon reads published photos with consent and published press; signed-in non-staff the same; staff read everything. Grants at the bottom of the file: SELECT to anon and authenticated, writes revoked from them (the QA L8 rule in `db/grants.sql`), everything to service_role. Staff write through the API with the server key; a staff write policy is present but no write grant reaches it (see open questions).

**Staff API `api/admin-gallery.js`** (zero dependencies). Every call re-checks the caller: Supabase Auth must accept the JWT, then the profile is re-read with the server key (role staff, status approved) and the email must be confirmed. Actions: photos.list / upload_urls / create / discard / update / publish / reorder / delete, press.list / upload_url / save / delete. Files never pass through the function: it issues one-time signed upload links for exact paths, then `photos.create` checks each file arrived (size, type) before writing a row. New photos are always unpublished and without the permission tick, whatever the browser sends. Asking to publish without permission or alt text is refused with a reason; unticking permission unpublishes at once. A caption or alt text that looks like a street address is refused (the same test the class editor uses). Staff actions go to `staff_audit` without captions or links. Never logs content.

**Staff view `js/admin-gallery.js`** (sidebar "Photos and press", `#gallery` and `#gallery/press`).
- Drag and drop (or choose) many photos at once; per-file reasons for refusals (not JPG/PNG/WebP, larger than 8 MB). Each photo is redrawn in the browser as a JPEG of at most 2,000 px plus an 800 px thumbnail. Redrawing also removes the camera data in the file, including GPS location (tested: a planted GPS block does not reach storage). Optional album and date for the whole batch.
- Per photo: caption, alt text, album, date taken, the box "I have permission to publish everyone in this photo" (saves at once; unticking a public photo asks first, then takes it down), Publish / Unpublish, Delete (confirms; removes both files), move earlier / later, drag to reorder. Bulk Publish / Unpublish of selected photos; photos that are not ready are skipped and counted. Filters: album, Public, Not public, Needs permission. A rules notice sits above the upload box (permission from everyone recognizable, from a parent or guardian for children; no readable street address, house number or class venue; location data removed on upload).
- Press: add, edit, delete; optional thumbnail resized to 800 px; "Show on the public page" box; link must be http or https.
- Its styles are in `css/gallery.css` (prefixed `.ag-`), loaded by the script, so `css/staff-app.css` and the `admin.html` head are untouched.

**Home page**: a hidden "Recent photos" section before "Get involved" and one script tag. It appears only when at least 3 published photos exist (`STRIP_MIN = 3`), shows up to 6, each linking to that photo in the gallery. The gallery stylesheet and `js/config.js` load only when needed, so a home page without photos pays nothing.

**Menu, footer, sitemap**: "Photos and Press" added under About in `tools/apply-shell.py` (desktop menu, phone menu, footer About column), and `https://www.lajdf.com/gallery` added to `sitemap.xml`. See ORCHESTRATOR TODO 2: the pages themselves are not rewritten yet.

## Files changed
- New: `gallery.html`, `js/gallery.js`, `css/gallery.css`, `js/admin-gallery.js`, `api/admin-gallery.js`, `db/gallery.sql`, `tests/ac/` (api.test.mjs, static.test.mjs, ui.test.mjs, fake-supabase.mjs, demo-server.mjs, shots.mjs), `docs/lanes/gallery-shots/` (16 screenshots), this report.
- Edited: `admin.html` (one sidebar link, one script tag), `js/staff-app.js` (`'gallery'` in ROUTES and its title only), `tools/apply-shell.py` (one menu entry, one footer link), `index.html` (the strip section and one script tag), `sitemap.xml` (one line).

## How it was tested (all offline)
- `node --check` on every JS file touched: pass.
- `node --test tests/ac/*.test.mjs`: 23 pass, 0 fail. The API runs against an in-memory Supabase stand-in (`tests/ac/fake-supabase.mjs`: REST with the row rules of `db/gallery.sql`, Auth, Storage with signed links and the 8 MB / type limits). Covers: sign-in, member and unconfirmed-staff refusals; upload links, arrival checks, forged paths; consent and alt-text rules, unticking unpublishes, address check, future dates; bulk publish skipping; anon sees only published photos with consent and can sign links only for those files (including a row someone published without consent directly in the database); reorder, delete removing files, discard keeping files in use; press validation, thumbnail replacement and removal. Static checks: the page shares today's header and footer exactly, 911 band, no em dashes, the SQL's bucket / RLS / grants / constraint, the shell tool's new entries, the staff wiring.
- Whole repo offline suite `node --test tests/*/*.test.mjs tests/g/*.mjs tests/i/*.mjs tests/k/*.mjs`: 408 pass, 0 fail. `node tests/d/pages.test.mjs`: all lane D checks passed (gallery.html is now in its shared-shell list).
- Browser, `tests/ac/shots.mjs` (Playwright with the local Chromium, demo server on localhost, every non-local request blocked): 89 pass, 0 fail, 0 requests left the machine. Real-browser checks of the grid, filters, viewer (keys, wrap, swipe, vertical drag ignored, Escape and focus return, Close, deep link), press links, home strip (shown with 6, hidden with 2, no CSS loaded when hidden), empty states, and the staff view end to end: a 3000 x 2250 PNG arrives as a 2000 x 1500 JPEG with an 800 px thumbnail, GPS data gone, oversize and GIF refused with reasons, publish blocked without permission, address caption refused, permission then Publish, untick unpublishes, arrow and drag reorder saved, bulk publish skips, delete removes files, press add with thumbnail and delete.
- Run again: `PLAYWRIGHT_CORE=<path to playwright-core> CHROMIUM=<path to chrome> node tests/ac/shots.mjs --out docs/lanes/gallery-shots`. Demo by hand: `node tests/ac/demo-server.mjs 4180`, then `/gallery.html?demo=1`, `/index.html?demo=1`, `/admin.html?demo=1#gallery`.
- Rollout rehearsal: in a throwaway copy, `python3 tools/apply-shell.py` rewrote 19 public pages; afterwards `--check` was clean, every page had the entry, lane D's shell checks and this lane's tests passed. The copy was deleted.
- Screenshots (sample captions, the site's own images, 1440 and 390): gallery, Patrol filter, lightbox, press, empty state, home strip, staff photos, staff after an upload, staff press.

## Could not verify
- Nothing ran against the real Supabase: there is no `.env.lane` in this worktree, so no live test of any kind was possible, and no rows were written anywhere. Unverified against the real service: the Storage response shapes this code relies on (batch sign `[{ path, signedURL, error }]`, signed upload `{ url }`, list `metadata.size` / `metadata.mimetype`, delete by `prefixes`), anon link signing with the publishable key in `apikey` only, the storage policy compiling and being accepted, `insert into storage.buckets` by whoever applies the SQL, and CORS on the browser PUT (with `x-upsert`) to the signed upload link. They follow Supabase's own client and are covered by the stand-in, which is not the real thing.
- Only Chromium was used. Safari (including iPhone uploads, where a HEIC photo is usually converted to JPEG by the picker) and Firefox were not tested.
- Screenshots use the fallback font, because Google Fonts was blocked on purpose (no live services).
- No email is sent by this lane, so the shared email library is not used.

## ORCHESTRATOR TODO
1. Apply `db/gallery.sql` after `db/schema.sql` and `db/training.sql` (it uses `is_staff()`). It creates the two tables, the private `gallery` bucket and one policy on `storage.objects`. `staff_audit` (db/admin.sql) is optional; without it actions still work.
2. After merging, run once from the repo root: `python3 tools/apply-shell.py`. It adds "Photos and Press" under About in the desktop menu, the phone menu and the footer of all 19 public pages (these are shared shell files this lane does not own). Until then the page is reachable from the home strip, the sitemap and direct links, and every page, gallery.html included, still matches lane D's shared-shell check.
3. `vercel.json`, Content-Security-Policy-Report-Only (report-only today, so nothing is blocked now, but reports will fire): in `img-src`, after `https://*.squarecdn.com`, add `https://tzxfibpdqpxdoedyoclj.supabase.co blob:`. The first is where gallery images come from; `blob:` is the staff press-thumbnail preview. `connect-src` already lists the Supabase host, which covers the uploads.
4. No new environment variables: the API uses `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`, already set for the other staff APIs.

## Open questions
- **Staff writes through RLS?** I granted the browser SELECT only, following QA L8, and kept a staff-only write policy that no grant reaches. If you want staff to be able to write from the Supabase client directly, add `grant insert, update, delete on gallery_photos, press_items to authenticated;` (the policy limits it to staff). I would leave it off.
- **8 MB on the original file.** The brief says max 8 MB, so the staff view refuses a picked file over 8 MB, even though it is resized to about 0.3 to 1 MB before upload. Some phone photos are bigger. Raising `MAX_PICK_BYTES` in `js/admin-gallery.js` is a one-line change; the bucket's 8 MB limit applies to the resized upload either way.
- **Menu placement**: under About (next to Technology). Get Involved was the other option in the brief.
- **"Recent photos" order** follows the staff order (new uploads go on top). If Brandon wants strictly the newest published first, it is a one-line change in `js/gallery.js`.
- **Permission wording for children**: the staff notice says permission for children comes from a parent or guardian. David or counsel may want different wording or a written-consent record.
- **Press thumbnails**: staff are told to use only a picture JDF has the right to post. Outlets' own images may need permission.
- **Files left behind**: if a browser is closed mid-upload, an uploaded file can stay in storage without a row. It is never shown or signed for visitors (no published row points at it), but it takes space. A periodic cleanup can be added later.
