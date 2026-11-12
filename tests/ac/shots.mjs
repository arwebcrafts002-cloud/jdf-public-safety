// Lane AC: browser checks and screenshots of the public gallery, the photo viewer, the press list, the home strip
// and the staff view, in demo mode against tests/ac/demo-server.mjs (sample data in memory, no network).
// EVERY browser request that is not to the local demo server is blocked and counted (Google Fonts too, so pages
// render with the metric-matched fallback font). A count above zero fails the run.
//
// Needs Playwright (not a project dependency). Point at an existing copy:
//   PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core CHROMIUM=/path/to/chrome node tests/ac/shots.mjs [--out dir]
// Screenshots go to --out (default: the system temp folder, jdf-ac-shots). The committed set is docs/lanes/gallery-shots/.
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { start } from './demo-server.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const argOut = process.argv.indexOf('--out');
const OUT = argOut > 0 ? path.resolve(process.argv[argOut + 1]) : path.join(os.tmpdir(), 'jdf-ac-shots');
fs.mkdirSync(OUT, { recursive: true });

let pass = 0, fail = 0;
const check = (cond, msg) => { if (cond) { pass++; console.log('PASS', msg); } else { fail++; console.log('FAIL', msg); } };

/* ---------- test files made here: a large PNG, a JPEG carrying a fake GPS block, an oversize file, a GIF ---------- */
function png(w, h) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const o = y * (w * 3 + 1);
    for (let x = 0; x < w; x++) { const i = o + 1 + x * 3, band = ((x >> 7) + (y >> 7)) & 1; raw[i] = band ? 11 : 229; raw[i + 1] = band ? 19 : 154; raw[i + 2] = band ? 41 : 14; }
  }
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td)); return Buffer.concat([len, td, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
function withExif(jpeg) {
  const tiff = Buffer.concat([Buffer.from('Exif\0\0MM\0*\0\0\0\x08\0\0\0\0\0\0', 'binary'), Buffer.from('GPS-TEST-MARKER 34.0522N 118.2437W')]);
  const len = Buffer.alloc(2); len.writeUInt16BE(tiff.length + 2);
  return Buffer.concat([jpeg.slice(0, 2), Buffer.from([0xff, 0xe1]), len, tiff, jpeg.slice(2)]);
}
function jpegSize(buf) {
  let i = 2;
  while (i < buf.length) {
    if (buf[i] !== 0xff) { i++; continue; }
    const m = buf[i + 1], len = buf.readUInt16BE(i + 2);
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
    i += 2 + len;
  }
  return null;
}
const BIG_PNG = png(3000, 2250);
const GPS_JPEG = withExif(fs.readFileSync(path.join(ROOT, 'images/home-hero-city-team.jpg')));

const srv = await start(0);
const BASE = 'http://localhost:' + srv.port + '/';
const T = srv.sb.T;
const browser = await pw.chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
const blocked = [], errors = [];
let fontsBlocked = 0;   // every page asks for Google Fonts; blocked on purpose and reported, not a failure

async function open(url, width, extra = {}) {
  const ctx = await browser.newContext(Object.assign({ viewport: { width, height: width > 800 ? 900 : 844 }, reducedMotion: 'reduce', deviceScaleFactor: 1, hasTouch: width < 800 }, extra));
  await ctx.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.hostname === 'localhost' || u.hostname === '127.0.0.1') return route.continue();
    if (/^fonts\.(googleapis|gstatic)\.com$/.test(u.hostname)) fontsBlocked++; else blocked.push(u.href.slice(0, 120));
    return route.abort();
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(url + ' pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|ERR_FAILED|net::ERR_/.test(m.text())) errors.push(url + ' console: ' + m.text().slice(0, 160)); });
  page.on('dialog', (d) => d.accept());
  await page.goto(BASE + url, { waitUntil: 'load' });
  return { ctx, page };
}
// Loaded AND decoded: a full-page capture can otherwise paint an off-screen image that is loaded but not decoded yet.
async function imagesLoaded(page, sel) {
  await page.waitForFunction((s) => { const l = [...document.querySelectorAll(s)]; return l.length > 0 && l.every((i) => i.complete && i.naturalWidth > 0); }, sel, { timeout: 10000 });
  await page.evaluate((s) => Promise.all([...document.querySelectorAll(s)].map((i) => i.decode().catch(() => {}))), sel);
  await page.waitForTimeout(100);
}
const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const count = (page) => page.textContent('#g-lb-count');
async function swipe(page, dx, dy) {
  await page.evaluate(([dx, dy]) => {
    const st = document.querySelector('.g-lb-stage'), o = { pointerId: 7, pointerType: 'touch', bubbles: true, isPrimary: true };
    st.dispatchEvent(new PointerEvent('pointerdown', Object.assign({ clientX: 300, clientY: 400 }, o)));
    st.dispatchEvent(new PointerEvent('pointerup', Object.assign({ clientX: 300 + dx, clientY: 400 + dy }, o)));
  }, [dx, dy]);
}
const publicCount = () => T.gallery_photos.filter((p) => p.published && p.consent_confirmed).length;

/* ================= public gallery ================= */
for (const width of [1440, 390]) {
  const { ctx, page } = await open('gallery.html?demo=1', width);
  await page.waitForSelector('.g-tile img');
  await imagesLoaded(page, '.g-tile img');
  const n = publicCount();
  check(await page.locator('.g-tile').count() === n, `${width}: grid shows the ${n} published photos with permission (staff-only photos hidden)`);
  check(await page.locator('.g-chip').count() === 5 && (await page.textContent('.g-chip[aria-pressed="true"]')).startsWith('All'), `${width}: five album filters, All selected`);
  check(await page.evaluate(() => [...document.querySelectorAll('.g-tile img')].every((i) => i.alt.length > 5)), `${width}: every photo has alt text`);
  check(await page.evaluate(() => [...document.querySelectorAll('.g-tile img')].slice(8).every((i) => i.loading === 'lazy')), `${width}: photos below the first rows load lazily`);
  check(await noOverflow(page), `${width}: no sideways scrolling`);
  check(!(await page.content()).includes('Sample caption: waiting for permission'), `${width}: a photo without permission is not in the page`);
  check(await page.evaluate(() => [...document.querySelectorAll('.g-tile')].every((t) => { const a = t.getBoundingClientRect(), b = t.querySelector('img').getBoundingClientRect(); return Math.abs(a.height - b.height) < 2 && Math.abs(a.width - b.width) < 2; })), `${width}: each photo fills its tile`);
  await page.evaluate(() => document.querySelectorAll('img[loading="lazy"]').forEach((i) => { i.loading = 'eager'; }));   // for the full-page screenshot
  await imagesLoaded(page, '.g-tile img, .g-press-thumb');
  await page.screenshot({ path: path.join(OUT, `gallery-${width}.png`), fullPage: true });

  // album filter
  await page.click('.g-chip[data-album="patrol"]');
  const patrol = T.gallery_photos.filter((p) => p.published && p.consent_confirmed && p.album === 'patrol').length;
  check(await page.locator('.g-tile').count() === patrol && /album=patrol/.test(page.url()), `${width}: Patrol filter shows ${patrol} and is in the address`);
  if (width === 1440) await page.screenshot({ path: path.join(OUT, `gallery-filter-patrol-${width}.png`), fullPage: false });
  await page.click('.g-chip[data-album="community"]');
  await page.click('.g-chip[data-album="all"]');
  check(await page.locator('.g-tile').count() === n, `${width}: All brings every photo back`);

  // the viewer
  await page.click('.g-tile[data-i="0"]');
  await page.waitForSelector('dialog#g-lb[open]');
  await imagesLoaded(page, '#g-lb-img');
  check(await count(page) === `1 of ${n}`, `${width}: viewer opens on the photo clicked`);
  check(await page.evaluate(() => document.activeElement && document.activeElement.classList.contains('g-lb-close')), `${width}: focus moves to Close`);
  await page.waitForTimeout(150);
  await page.screenshot({ path: path.join(OUT, `lightbox-${width}.png`) });
  await page.keyboard.press('ArrowRight');
  check(await count(page) === `2 of ${n}`, `${width}: ArrowRight shows the next photo`);
  await page.keyboard.press('ArrowLeft'); await page.keyboard.press('ArrowLeft');
  check(await count(page) === `${n} of ${n}`, `${width}: ArrowLeft wraps from the first to the last`);
  await page.keyboard.press('Home');
  check(await count(page) === `1 of ${n}`, `${width}: Home goes to the first`);
  await swipe(page, -120, 8);
  check(await count(page) === `2 of ${n}`, `${width}: swipe left shows the next photo`);
  await swipe(page, 120, -5);
  check(await count(page) === `1 of ${n}`, `${width}: swipe right shows the previous photo`);
  await swipe(page, 30, 200);
  check(await count(page) === `1 of ${n}`, `${width}: a vertical drag is not a swipe`);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.getElementById('g-lb').open);
  // Focus is put back in the dialog's "close" event, which runs a moment after `open` turns false.
  await page.waitForFunction(() => document.activeElement && document.activeElement.classList.contains('g-tile'), null, { timeout: 2000 }).catch(() => {});
  check(await page.evaluate(() => document.activeElement && document.activeElement.getAttribute('data-i') === '1'), `${width}: Escape closes and focus returns to the photo last shown`);
  check(await page.evaluate(() => !document.documentElement.classList.contains('g-lock')), `${width}: page scroll is unlocked after closing`);
  await page.click('.g-tile[data-i="2"]');
  await page.waitForSelector('dialog#g-lb[open]');
  await page.click('.g-lb-close');
  check(await page.evaluate(() => !document.getElementById('g-lb').open), `${width}: the Close button closes`);

  // press
  const items = await page.locator('.g-press-item').count();
  check(items === T.press_items.filter((x) => x.published).length, `${width}: press list shows only published items (${items})`);
  check(await page.evaluate(() => [...document.querySelectorAll('.g-press-link')].every((a) => a.target === '_blank' && /noopener/.test(a.rel) && /^https:/.test(a.href))), `${width}: press links open in a new tab, safely`);
  check(!(await page.content()).includes('a draft that is not shown yet'), `${width}: a hidden press item is not in the page`);
  await imagesLoaded(page, '.g-press-thumb');
  await page.locator('#press').screenshot({ path: path.join(OUT, `press-${width}.png`) });
  await ctx.close();
}

// A link straight to one photo (the home strip uses these) opens the viewer on it.
{
  const third = T.gallery_photos.filter((p) => p.published && p.consent_confirmed).sort((a, b) => a.sort - b.sort)[2];
  const { ctx, page } = await open('gallery.html?demo=1#photo-' + third.id, 1440);
  await page.waitForSelector('dialog#g-lb[open]');
  check((await count(page)).startsWith('3 of'), 'a #photo- link opens the viewer on that photo');
  await ctx.close();
}

/* ================= home strip ================= */
for (const width of [1440, 390]) {
  const { ctx, page } = await open('index.html?demo=1', width);
  await page.waitForSelector('#recent-photos:not([hidden])', { timeout: 8000 });
  await page.locator('#recent-photos').scrollIntoViewIfNeeded();   // the strip's images load lazily, near the end of the page
  await imagesLoaded(page, '.g-strip-tile img');
  check(await page.locator('.g-strip-tile').count() === 6, `${width}: home strip shows 6 recent photos`);
  check(await page.evaluate(() => [...document.querySelectorAll('.g-strip-tile')].every((a) => /gallery\.html#photo-/.test(a.getAttribute('href')))), `${width}: each strip photo links to the gallery`);
  check(await noOverflow(page), `${width}: home page has no sideways scrolling`);
  await page.locator('#recent-photos').screenshot({ path: path.join(OUT, `home-strip-${width}.png`) });
  await ctx.close();
}
{
  // Fewer than 3 published photos: no strip.
  const keep = T.gallery_photos.filter((p) => p.published).slice(2);
  keep.forEach((p) => { p.published = false; });
  const { ctx, page } = await open('index.html?demo=1', 1440);
  await page.waitForTimeout(1500);
  check(await page.evaluate(() => getComputedStyle(document.getElementById('recent-photos')).display === 'none'), 'home strip stays hidden (not shown at all) with only 2 published photos');
  check(await page.evaluate(() => !document.querySelector('link[href*="gallery.css"]')), 'the gallery styles are not loaded when the strip is hidden');
  keep.forEach((p) => { p.published = true; });
  await ctx.close();
}

/* ================= empty states ================= */
srv.state.empty = true;
for (const width of [1440, 390]) {
  const { ctx, page } = await open('gallery.html?demo=1', width);
  await page.waitForSelector('#g-empty:not([hidden])');
  check((await page.textContent('#g-empty')).includes('Photos coming soon.'), `${width}: empty gallery says "Photos coming soon."`);
  check(await page.evaluate(() => getComputedStyle(document.getElementById('g-filters')).display === 'none' && !document.querySelector('.g-skel')), `${width}: no filters (really not shown) and no loading shapes left when empty`);
  await page.waitForSelector('#g-press-empty:not([hidden])');
  await page.screenshot({ path: path.join(OUT, `gallery-empty-${width}.png`), fullPage: width === 1440 });
  await ctx.close();
}
srv.state.empty = false;

/* ================= staff view: photos ================= */
for (const width of [1440, 390]) {
  const { ctx, page } = await open('admin.html?demo=1#gallery', width);
  await page.waitForSelector('.ag-card[data-id]');
  await page.evaluate(() => document.querySelectorAll('img[loading="lazy"]').forEach((i) => { i.loading = 'eager'; }));   // for the full-page screenshot
  await imagesLoaded(page, '.ag-media img');
  check(await page.locator('.ag-card[data-id]').count() === T.gallery_photos.length, `${width}: staff see every photo, published or not (${T.gallery_photos.length})`);
  check(await page.locator('[data-nav="gallery"][aria-current="page"]').count() === 1, `${width}: "Photos and press" is the current sidebar item`);
  check(await noOverflow(page), `${width}: staff view has no sideways scrolling`);
  await page.screenshot({ path: path.join(OUT, `staff-photos-${width}.png`), fullPage: true });
  await ctx.close();
}
{
  const { ctx, page } = await open('admin.html?demo=1#gallery', 1440);
  await page.waitForSelector('.ag-card[data-id]');
  const before = T.gallery_photos.length;
  await page.setInputFiles('#ag-file', [
    { name: 'big-photo.png', mimeType: 'image/png', buffer: BIG_PNG },
    { name: 'IMG_0001.jpg', mimeType: 'image/jpeg', buffer: GPS_JPEG },
    { name: 'too-big.jpg', mimeType: 'image/jpeg', buffer: Buffer.alloc(9 * 1024 * 1024, 1) },
    { name: 'animation.gif', mimeType: 'image/gif', buffer: Buffer.from('GIF89a') },
  ]);
  await page.waitForFunction(() => /^2 added, 2 not added\./.test((document.querySelector('.ag-q-head span') || {}).textContent || ''), null, { timeout: 30000 });
  check(T.gallery_photos.length === before + 2, 'upload: two good files added, the 9 MB file and the GIF refused in the browser');
  check((await page.textContent('#ag-queue')).includes('Larger than 8 MB') && (await page.textContent('#ag-queue')).includes('Not a JPG, PNG or WebP photo'), 'upload: the reasons are shown per file');
  const added = T.gallery_photos.filter((p) => !/^6a11e000/.test(p.id));
  const fullOf = (p) => srv.sb.files.get(p.storage_path).bytes, thumbOf = (p) => srv.sb.files.get(p.thumb_path).bytes;
  const big = added.find((p) => p.width === 2000);
  check(!!big && big.height === 1500 && JSON.stringify(jpegSize(fullOf(big))) === '{"width":2000,"height":1500}', 'upload: a 3000 x 2250 PNG arrives as a 2000 x 1500 JPEG');
  check(added.every((p) => fullOf(p)[0] === 0xff && fullOf(p)[1] === 0xd8 && Math.max(jpegSize(thumbOf(p)).width, jpegSize(thumbOf(p)).height) <= 800), 'upload: every file is a JPEG with an 800 px thumbnail');
  check(added.every((p) => !fullOf(p).includes('GPS-TEST-MARKER') && !fullOf(p).includes('Exif')), 'upload: camera and GPS data are gone from the stored file');
  check(added.every((p) => !p.published && !p.consent_confirmed), 'upload: new photos are not public and have no permission tick');
  await page.screenshot({ path: path.join(OUT, 'staff-upload-1440.png'), fullPage: false });

  // Publish needs permission and alt text.
  const card = page.locator(`.ag-card[data-id="${added[0].id}"]`);
  await card.locator('[data-publish]').click();
  check((await card.locator('[data-why]').textContent()).includes('Tick the permission box first'), 'publish without permission is stopped with a reason');
  await card.locator('input[name="caption"]').fill('Meet at 1234 Main Street');
  await card.locator('input[name="alt"]').fill('A sample picture used to test uploads');
  await card.locator('[data-save]').click();
  await page.waitForFunction((id) => /street address/.test(document.querySelector(`.ag-card[data-id="${id}"] [data-why]`).textContent), added[0].id);
  check(T.gallery_photos.find((p) => p.id === added[0].id).caption === '', 'a caption that looks like a street address is refused');
  await card.locator('input[name="caption"]').fill('Sample caption added in the staff view');
  await card.locator('input[name="consent_confirmed"]').check();
  await page.waitForFunction((id) => { const c = document.querySelector(`.ag-card[data-id="${id}"] input[name="consent_confirmed"]`); return c && c.checked && document.querySelector(`.ag-card[data-id="${id}"] [data-publish]`) && !document.querySelector(`.ag-card[data-id="${id}"] .ag-consent.is-missing`); }, added[0].id);
  await page.locator(`.ag-card[data-id="${added[0].id}"] [data-publish]`).click();
  await page.waitForSelector(`.ag-card[data-id="${added[0].id}"].is-pub`);
  const row = T.gallery_photos.find((p) => p.id === added[0].id);
  check(row.published && row.consent_confirmed && row.caption === 'Sample caption added in the staff view', 'tick permission, then Publish: the photo is public with its caption');
  // Unticking permission takes it down (after a confirmation, accepted here).
  await page.locator(`.ag-card[data-id="${added[0].id}"] input[name="consent_confirmed"]`).uncheck();
  await page.waitForFunction((id) => !document.querySelector(`.ag-card[data-id="${id}"].is-pub`), added[0].id);
  check(!T.gallery_photos.find((p) => p.id === added[0].id).published, 'unticking permission unpublishes at once');

  // Reorder with the arrow buttons: the first photo moves one place later.
  const firstId = await page.getAttribute('.ag-card[data-id]', 'data-id');
  await page.locator(`.ag-card[data-id="${firstId}"] [data-move="1"]`).click();
  await page.waitForFunction(() => /New order saved/.test(document.getElementById('toast').textContent), null, { timeout: 5000 });
  const sorted = T.gallery_photos.slice().sort((a, b) => a.sort - b.sort).map((p) => p.id);
  check(sorted[1] === firstId, 'Move later: the order is saved and the photo is second');

  // Drag a card onto the left half of another (both in the first row, so the browser does not scroll mid-drag).
  await page.evaluate(() => window.scrollTo(0, 0));
  const ids = await page.$$eval('.ag-card[data-id]', (l) => l.map((x) => x.getAttribute('data-id')));
  await page.dragAndDrop(`.ag-card[data-id="${ids[2]}"] .ag-media`, `.ag-card[data-id="${ids[0]}"] .ag-media`, { sourcePosition: { x: 40, y: 40 }, targetPosition: { x: 10, y: 40 } });
  await page.waitForFunction((id) => document.querySelector('.ag-card[data-id]').getAttribute('data-id') === id, ids[2], { timeout: 5000 });
  await page.waitForTimeout(1200);
  check(T.gallery_photos.slice().sort((a, b) => a.sort - b.sort)[0].id === ids[2], 'drag and drop: the dropped photo becomes first, and the order is saved');

  // Bulk publish: one ready photo is published, one without permission is skipped with a reason.
  const ready = T.gallery_photos.find((p) => p.consent_confirmed && p.alt && !p.published);
  const notReady = T.gallery_photos.find((p) => !p.consent_confirmed);
  await page.locator(`.ag-card[data-id="${ready.id}"] [data-pick]`).check();
  await page.locator(`.ag-card[data-id="${notReady.id}"] [data-pick]`).check();
  await page.click('#ag-pub');
  await page.waitForFunction(() => /Published 1 photo\. 1 photo not published/.test(document.getElementById('toast').textContent), null, { timeout: 5000 });
  check(T.gallery_photos.find((p) => p.id === ready.id).published && !T.gallery_photos.find((p) => p.id === notReady.id).published, 'bulk publish: ready photo published, the other skipped');

  // Delete removes the row and both files.
  const victim = added[1];
  await page.locator(`.ag-card[data-id="${victim.id}"] [data-delete]`).click();
  await page.waitForFunction((id) => !document.querySelector(`.ag-card[data-id="${id}"]`), victim.id);
  check(!T.gallery_photos.some((p) => p.id === victim.id) && !srv.sb.files.has(victim.storage_path) && !srv.sb.files.has(victim.thumb_path), 'Delete removes the photo and its files');

  // Filters.
  await page.selectOption('#ag-tools select[name="show"]', 'consent');
  check(await page.locator('.ag-card[data-id]').count() === T.gallery_photos.filter((p) => !p.consent_confirmed).length, 'staff filter "Needs permission"');
  await ctx.close();
}

/* ================= staff view: press ================= */
for (const width of [1440, 390]) {
  const { ctx, page } = await open('admin.html?demo=1#gallery/press', width);
  await page.waitForSelector('#ag-p-rows tr[data-id]');
  check(await page.locator('#ag-p-rows tr[data-id]').count() === T.press_items.length, `${width}: staff see every press item, shown or hidden`);
  check(await noOverflow(page), `${width}: press view has no sideways scrolling`);
  await page.screenshot({ path: path.join(OUT, `staff-press-${width}.png`), fullPage: true });
  await ctx.close();
}
{
  const { ctx, page } = await open('admin.html?demo=1#gallery/press', 1440);
  await page.waitForSelector('#ag-p-rows tr[data-id]');
  const before = T.press_items.length;
  await page.fill('#ag-p-headline', 'Sample headline added in the staff view');
  await page.fill('#ag-p-outlet', 'Example Gazette (sample)');
  await page.fill('#ag-p-url', 'ftp://example.com/x');
  await page.click('#ag-p-save');
  check((await page.textContent('#ag-p-msg')).includes('link'), 'press: a link that is not http or https is refused');
  await page.fill('#ag-p-url', 'https://example.com/sample-story-5');
  await page.fill('#ag-p-date', '2026-11-10');
  await page.setInputFiles('#ag-p-file', { name: 'thumb.png', mimeType: 'image/png', buffer: png(1200, 800) });
  await page.waitForFunction(() => /Thumbnail ready/.test(document.getElementById('ag-p-msg').textContent), null, { timeout: 10000 });
  await page.click('#ag-p-save');
  await page.waitForFunction((n) => document.querySelectorAll('#ag-p-rows tr[data-id]').length === n, before + 1);
  const made = T.press_items.find((x) => x.headline === 'Sample headline added in the staff view');
  check(!!made && made.published && /^press\//.test(made.thumbnail_path || '') && jpegSize(srv.sb.files.get(made.thumbnail_path).bytes).width === 800, 'press: added with an 800 px thumbnail, shown on the public page');
  await page.locator(`#ag-p-rows tr[data-id="${made.id}"] [data-del]`).click();
  await page.waitForFunction((n) => document.querySelectorAll('#ag-p-rows tr[data-id]').length === n, before);
  check(!T.press_items.some((x) => x.id === made.id) && !srv.sb.files.has(made.thumbnail_path), 'press: Delete removes the item and its thumbnail');
  await ctx.close();
}

await browser.close();
await srv.close();
check(blocked.length === 0, 'no request left the machine (' + blocked.length + ' blocked' + (blocked.length ? ': ' + [...new Set(blocked.map((b) => new URL(b).hostname))].join(', ') : '') + ')');
check(errors.length === 0, 'no page errors' + (errors.length ? ':\n  ' + errors.join('\n  ') : ''));
console.log(`\n${pass} pass, ${fail} fail. Google Fonts requests blocked: ${fontsBlocked}. Screenshots: ${OUT}`);
process.exitCode = fail ? 1 : 0;
