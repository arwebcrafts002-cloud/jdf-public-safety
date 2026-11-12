// Lane R: paging in the staff app, checked in a real browser against the local demo server (tests/n/demo-server.mjs:
// invented @example.org data only, real api handlers on in-memory databases, no network).
//   node tests/r/browser.mjs [shotsDir] [--all]
// shotsDir: where to write the People screenshots (1440 page 1, 1440 page 2, 390 page 1). --all adds more views.
// Needs Playwright, which is not a dependency of the site: PLAYWRIGHT_PATH (a playwright or playwright-core folder)
// and CHROME_PATH (a Chromium) override the guesses below.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { start } from '../n/demo-server.mjs';

const require = createRequire(import.meta.url);
function playwright() {
  const tries = [process.env.PLAYWRIGHT_PATH, 'playwright', 'playwright-core', path.join(process.env.APPDATA || '', 'npm/node_modules/openclaw/node_modules/playwright-core')].filter(Boolean);
  for (const t of tries) { try { return require(t); } catch (e) { /* try the next one */ } }
  throw new Error('Playwright not found. Set PLAYWRIGHT_PATH to a playwright or playwright-core folder.');
}
function chrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const base = path.join(os.homedir(), 'AppData/Local/ms-playwright');
  try {
    for (const d of fs.readdirSync(base).filter((x) => x.startsWith('chromium_headless_shell-')).sort().reverse()) {
      const exe = path.join(base, d, 'chrome-headless-shell-win64/chrome-headless-shell.exe');
      if (fs.existsSync(exe)) return exe;
    }
  } catch (e) { /* not on Windows, or no browser there: let Playwright choose */ }
  return undefined;
}

const args = process.argv.slice(2), ALL = args.includes('--all'), out = args.find((a) => !a.startsWith('--')) || '';
if (out) fs.mkdirSync(out, { recursive: true });
const { chromium } = playwright();
const exe = chrome();
const browser = await chromium.launch(exe ? { executablePath: exe } : {});
const srv = await start(0);
const D = srv.world.D;
const BASE = srv.url + '/admin.html?demo=1';

let pass = 0, fail = 0;
const problems = [];
const ok = (cond, msg, detail) => { if (cond) pass++; else { fail++; console.log('FAIL ' + msg + (detail !== undefined ? '  (' + JSON.stringify(detail).slice(0, 300) + ')' : '')); } };

async function newPage(ctx, name) {
  const page = await ctx.newPage();
  page.on('pageerror', (e) => problems.push(name + ' pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') problems.push(name + ' console: ' + m.text().slice(0, 200)); });
  return page;
}
async function open(page, hash) {
  await page.goto(BASE + hash, { waitUntil: 'load' });
  await page.waitForSelector('#app:not([hidden])', { timeout: 8000 });
}
const info = (page, sel) => page.$eval(sel + ' .pg-info', (e) => e.textContent.trim()).catch(() => '');
async function waitInfo(page, sel, want) {
  await page.waitForFunction(([s, t]) => { const e = document.querySelector(s + ' .pg-info'); return !!e && (t instanceof RegExp ? false : e.textContent.trim() === t); }, [sel, want], { timeout: 8000 }).catch(() => {});
  return info(page, sel);
}
const rows = (page, sel) => page.$$eval(sel + ' tr', (r) => r.filter((x) => !x.querySelector('.skel') && !x.querySelector('.empty')).length);
const hash = (page) => page.evaluate(() => location.hash);
const api = (page, url, body) => page.evaluate(async ([u, b]) => (await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer demo' }, body: JSON.stringify(b) })).json(), [url, body]);
const tools = (page, body) => api(page, '/api/admin-tools', body);
const people = (page, body) => api(page, '/api/admin-people', body);
async function csvLines(page, button) {
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), page.click(button)]);
  const text = fs.readFileSync(await dl.path(), 'utf8');
  return text.trim().split('\r\n').length - 1;
}

const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, acceptDownloads: true });

/* ---------------- People ---------------- */
{
  const page = await newPage(ctx, 'people');
  await open(page, '#people');
  const total = (await people(page, { action: 'list', sort: 'lifetime', dir: 'desc', limit: 1 })).total;
  ok(total === 312, 'demo data has 312 people', total);
  ok(await waitInfo(page, '#pp-pager', 'Showing 1 to 25 of 312') === 'Showing 1 to 25 of 312', 'people: first page says Showing 1 to 25 of 312', await info(page, '#pp-pager'));
  ok(await rows(page, '#pp-rows') === 25, 'people: 25 rows on a page');
  ok(await page.$eval('#pp-pager button[data-page="-1"]', (b) => b.disabled), 'people: Previous is off on page 1');
  ok(JSON.stringify(await page.$$eval('#pp-pager select[data-size] option', (o) => o.map((x) => x.value))) === '["25","50","100"]', 'people: rows per page 25, 50, 100');
  if (out) await page.screenshot({ path: path.join(out, 'people-paged-1440.png'), fullPage: true });

  await page.click('#pp-pager button[data-page="1"]');
  ok(await waitInfo(page, '#pp-pager', 'Showing 26 to 50 of 312') === 'Showing 26 to 50 of 312', 'people: Next shows 26 to 50');
  ok(/[?&]page=2(&|$)/.test(await hash(page)), 'people: the page is in the address bar', await hash(page));
  const p2 = await people(page, { action: 'list', sort: 'lifetime', dir: 'desc', limit: 25, offset: 25 });
  const shown = await page.$$eval('#pp-rows td.who-cell a', (a) => a.map((x) => decodeURIComponent(x.getAttribute('href').replace('#people/', ''))));
  ok(JSON.stringify(shown) === JSON.stringify(p2.rows.map((p) => p.email)), 'people: page 2 is the server page 2 of the whole sorted list');
  if (out) await page.screenshot({ path: path.join(out, 'people-paged-page2-1440.png'), fullPage: true });

  await page.goBack();
  ok(await waitInfo(page, '#pp-pager', 'Showing 1 to 25 of 312') === 'Showing 1 to 25 of 312', 'people: Back returns to page 1');
  await page.goForward();
  ok(await waitInfo(page, '#pp-pager', 'Showing 26 to 50 of 312') === 'Showing 26 to 50 of 312', 'people: Forward returns to page 2');

  await page.selectOption('#pp-pager select[data-size]', '50');
  ok(await waitInfo(page, '#pp-pager', 'Showing 1 to 50 of 312') === 'Showing 1 to 50 of 312', 'people: 50 per page keeps the first row in view (rows 26 to 50 are on page 1 of 50)');
  ok(await rows(page, '#pp-rows') === 50 && /size=50/.test(await hash(page)), 'people: 50 rows and size=50 in the address bar');
  await page.selectOption('#pp-pager select[data-size]', '100');
  ok(await waitInfo(page, '#pp-pager', 'Showing 1 to 100 of 312') === 'Showing 1 to 100 of 312' && await rows(page, '#pp-rows') === 100, 'people: 100 per page');
  await page.selectOption('#pp-pager select[data-size]', '25');
  await waitInfo(page, '#pp-pager', 'Showing 1 to 25 of 312');

  // Sorting covers all 312 people, not the page on screen.
  await page.click('#pp-head button[data-sort="name"]');
  ok(await waitInfo(page, '#pp-pager', 'Showing 1 to 25 of 312') === 'Showing 1 to 25 of 312', 'people: a new sort starts at page 1');
  await page.click('#pp-pager button[data-page="1"]'); await waitInfo(page, '#pp-pager', 'Showing 26 to 50 of 312');
  await page.click('#pp-pager button[data-page="1"]');
  ok(await waitInfo(page, '#pp-pager', 'Showing 51 to 75 of 312') === 'Showing 51 to 75 of 312', 'people: page 3 by name');
  const a = await people(page, { action: 'list', sort: 'name', dir: 'asc', limit: 200 }), b = await people(page, { action: 'list', sort: 'name', dir: 'asc', limit: 200, offset: 200 });
  const byName = a.rows.concat(b.rows).map((p) => p.email);
  const shown3 = await page.$$eval('#pp-rows td.who-cell a', (x) => x.map((e) => decodeURIComponent(e.getAttribute('href').replace('#people/', ''))));
  ok(JSON.stringify(shown3) === JSON.stringify(byName.slice(50, 75)), 'people: page 3 by name is rows 51 to 75 of everyone sorted by name');

  // Back from a profile returns to the same page, sort and filters.
  const before = await hash(page);
  await page.click('#pp-rows td.who-cell a');
  await page.waitForSelector('.pf .profile', { timeout: 8000 });
  await page.goBack();
  ok(await waitInfo(page, '#pp-pager', 'Showing 51 to 75 of 312') === 'Showing 51 to 75 of 312' && await hash(page) === before, 'people: Back from a profile keeps page 3 and the sort', await hash(page));

  // A filter applies to everyone and starts again at page 1; the CSV holds every match.
  await page.selectOption('#pp-tag', 'donor');   // the tag list shows the derived tags in lower case
  const donors = (await people(page, { action: 'list', tags: ['Donor'], limit: 1 })).total;
  const want = 'Showing 1 to 25 of ' + donors;
  ok(await waitInfo(page, '#pp-pager', want) === want && donors > 25, 'people: the Donor filter counts every donor', donors);
  ok(await csvLines(page, '#pp-csv') === donors, 'people: the CSV has every donor, not one page');
  // A stale bookmark past the end shows the last page.
  await open(page, '#people?page=99');
  ok(await waitInfo(page, '#pp-pager', 'Showing 301 to 312 of 312') === 'Showing 301 to 312 of 312' && /page=13/.test(await hash(page)), 'people: page 99 becomes the last page', await info(page, '#pp-pager'));
  await page.close();
}

/* ---------------- Profile: 10 most recent, then Show all ---------------- */
{
  const page = await newPage(ctx, 'profile');
  const many = D.donations.reduce((m, g) => { m[g.donor_email] = (m[g.donor_email] || 0) + 1; return m; }, {});
  const top = Object.keys(many).sort((x, y) => many[y] - many[x])[0];
  await open(page, '#people/' + encodeURIComponent(top));
  await page.waitForSelector('#gf-box tbody tr');
  const gifts = (await people(page, { action: 'get', email: top })).gifts.length;
  ok(gifts > 10 && await rows(page, '#gf-box tbody') === 10, 'profile: 10 most recent gifts first', gifts);
  ok((await page.textContent('#gf-box .more')).includes('Show all ' + gifts + ' gifts'), 'profile: "Show all" names how many gifts');
  await page.click('#gf-box [data-more="gifts"]');
  ok(await rows(page, '#gf-box tbody') === Math.min(25, gifts) && /gifts=all/.test(await hash(page)), 'profile: Show all shows every gift a page at a time');
  ok(await info(page, '#gf-box') === 'Showing 1 to ' + Math.min(25, gifts) + ' of ' + gifts, 'profile: gift pager count', await info(page, '#gf-box'));
  if (out && ALL) await page.screenshot({ path: path.join(out, 'profile-gifts-all-1440.png'), fullPage: true });
  await page.click('#gf-box [data-less="gifts"]');
  ok(await rows(page, '#gf-box tbody') === 10 && !/gifts=all/.test(await hash(page)), 'profile: back to the 10 most recent');

  const d0 = D.donors[0].email;
  await open(page, '#people/' + encodeURIComponent(d0));
  await page.waitForSelector('#em-box tbody tr');
  const sent = (await people(page, { action: 'emails', email: d0 })).total;
  ok(sent > 10 && await rows(page, '#em-box tbody') === 10 && (await page.textContent('#em-count')).trim() === String(sent), 'profile: 10 most recent emails, count of all', sent);
  await page.click('#em-box [data-more="emails"]');
  await page.waitForFunction(() => document.querySelectorAll('#em-box tbody tr').length > 10, null, { timeout: 8000 }).catch(() => {});
  ok(await rows(page, '#em-box tbody') === Math.min(25, sent) && await info(page, '#em-box') === 'Showing 1 to ' + Math.min(25, sent) + ' of ' + sent, 'profile: Show all emails', await info(page, '#em-box'));
  // The email rows still open the preview.
  await page.click('#em-box [data-open-email]');
  await page.waitForSelector('#preview[open]', { timeout: 8000 });
  ok(true, 'profile: an email row opens the preview');
  await page.click('#pv-close');
  // Reload keeps "Show all" (it is in the address bar).
  await page.reload(); await page.waitForSelector('#app:not([hidden])');
  await page.waitForFunction(() => document.querySelectorAll('#em-box tbody tr').length > 10, null, { timeout: 8000 }).catch(() => {});
  ok(await rows(page, '#em-box tbody') === Math.min(25, sent), 'profile: a reload keeps Show all');
  await page.close();
}

/* ---------------- Donations, Messages, Approvals, Founders, Email ---------------- */
{
  const page = await newPage(ctx, 'lists');
  await open(page, '#donations');
  const dTotal = (await tools(page, { action: 'donations.list', status: 'all', limit: 1 })).total;
  ok(await waitInfo(page, '#dn-pager', 'Showing 1 to 25 of ' + dTotal) === 'Showing 1 to 25 of ' + dTotal && dTotal > 300, 'donations: 25 per page of every gift', dTotal);
  await page.click('#dn-pager button[data-page="1"]');
  ok(await waitInfo(page, '#dn-pager', 'Showing 26 to 50 of ' + dTotal) === 'Showing 26 to 50 of ' + dTotal, 'donations: Next');
  ok(await csvLines(page, '#dn-csv') === dTotal, 'donations: the CSV has every gift');
  await page.click('#dn-head button[data-sort="amount"]');
  await waitInfo(page, '#dn-pager', 'Showing 1 to 25 of ' + dTotal);
  const big = (await tools(page, { action: 'donations.list', status: 'all', sort: 'amount', dir: 'desc', limit: 1 })).rows[0];
  const firstAmount = await page.$eval('#dn-rows tr td.num b', (e) => e.textContent);
  ok(firstAmount === '$' + (big.amount_cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2 }), 'donations: sorting by amount puts the largest of all gifts first', firstAmount);
  if (out && ALL) await page.screenshot({ path: path.join(out, 'donations-paged-1440.png'), fullPage: true });

  await open(page, '#messages');
  const mTotal = (await tools(page, { action: 'inbox.list', limit: 1 })).total;
  ok(await waitInfo(page, '#ms-pager', 'Showing 1 to 25 of ' + mTotal) === 'Showing 1 to 25 of ' + mTotal && mTotal > 25, 'messages: 25 per page', mTotal);
  await page.click('#ms-pager button[data-page="1"]');
  ok(await waitInfo(page, '#ms-pager', 'Showing 26 to ' + mTotal + ' of ' + mTotal) === 'Showing 26 to ' + mTotal + ' of ' + mTotal && await rows(page, '#ms-rows') === mTotal - 25, 'messages: the last page');
  ok(await page.$eval('#ms-pager button[data-page="1"]', (b) => b.disabled), 'messages: Next is off on the last page');
  if (out && ALL) await page.screenshot({ path: path.join(out, 'messages-paged-1440.png'), fullPage: true });

  await open(page, '#approvals');
  const aTotal = (await tools(page, { action: 'members.list', status: 'pending', limit: 1 })).total;
  ok(await waitInfo(page, '#ap-pager', 'Showing 1 to 25 of ' + aTotal) === 'Showing 1 to 25 of ' + aTotal && aTotal > 25, 'approvals: 25 per page of everyone waiting', aTotal);
  await page.click('#ap-pager button[data-page="1"]');
  ok(await waitInfo(page, '#ap-pager', 'Showing 26 to ' + aTotal + ' of ' + aTotal) === 'Showing 26 to ' + aTotal + ' of ' + aTotal && await rows(page, '#ap-rows') === aTotal - 25, 'approvals: page 2');
  await page.click('#ap-head button[data-sort="name"]');
  await waitInfo(page, '#ap-pager', 'Showing 1 to 25 of ' + aTotal);
  const firstByName = (await tools(page, { action: 'members.list', status: 'pending', sort: 'name', dir: 'asc', limit: 1 })).members[0];
  ok((await page.$eval('#ap-rows td.who-cell a', (e) => e.textContent)) === firstByName.full_name, 'approvals: sorting by name runs over everyone waiting');
  if (out && ALL) await page.screenshot({ path: path.join(out, 'approvals-paged-1440.png'), fullPage: true });

  await open(page, '#donations/founders');
  ok(await waitInfo(page, '#fs-pager', 'Showing 1 to 1 of 1') === 'Showing 1 to 1 of 1', 'founders: the count shows for a short list', await info(page, '#fs-pager'));
  ok(!(await page.$('#fs-pager button[data-page]')), 'founders: no arrows when everything fits on one page');

  await open(page, '#email');
  await page.waitForFunction(() => document.querySelectorAll('#e-list tr').length > 0, null, { timeout: 8000 });
  ok(/Showing 1 to 2 of 2/.test(await page.$eval('#view-email', (e) => e.textContent)), 'email: the campaign list shows its count');
  await page.close();
}

/* ---------------- Classes: attendees a page at a time ---------------- */
{
  const page = await newPage(ctx, 'classes');
  await open(page, '#classes');
  await page.waitForSelector('details[data-session]');
  const id = await page.$$eval('details[data-session]', (ds) => { const d = ds.find((x) => /40 of 40 seats/.test(x.querySelector('summary').textContent)); return d ? d.getAttribute('data-session') : ''; });
  ok(!!id, 'classes: the big class is listed');
  const sel = 'details[data-session="' + id + '"]';
  await page.click(sel + ' > summary');
  ok(await info(page, sel + ' [data-att-pager]') === 'Showing 1 to 25 of 42' && await rows(page, sel + ' [data-att] tbody') === 25, 'classes: 25 attendees of 42');
  ok(new RegExp('open=' + id).test(await hash(page)), 'classes: the open class is in the address bar');
  await page.click(sel + ' [data-att-pager] button[data-page="1"]');
  ok(await waitInfo(page, sel + ' [data-att-pager]', 'Showing 26 to 42 of 42') === 'Showing 26 to 42 of 42' && /apage=2/.test(await hash(page)), 'classes: attendee page 2', await hash(page));
  ok(await rows(page, sel + ' [data-att] tbody') === 17, 'classes: 17 on the last attendee page');
  if (out && ALL) await page.screenshot({ path: path.join(out, 'classes-attendees-1440.png'), fullPage: true });
  await page.click(sel + ' [data-att] td.who-cell a');
  await page.waitForSelector('.pf .profile', { timeout: 8000 });
  await page.goBack();
  await page.waitForSelector(sel + '[open]', { timeout: 8000 }).catch(() => {});
  ok(await waitInfo(page, sel + ' [data-att-pager]', 'Showing 26 to 42 of 42') === 'Showing 26 to 42 of 42', 'classes: Back from an attendee reopens the class on the same attendee page');
  await page.close();
}

/* ---------------- Phones (390) ---------------- */
{
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
  const page = await newPage(phone, 'people-390');
  await open(page, '#people');
  ok(await waitInfo(page, '#pp-pager', 'Showing 1 to 25 of 312') === 'Showing 1 to 25 of 312', 'phone: People pager');
  ok(await page.evaluate(() => document.documentElement.scrollWidth <= 392), 'phone: the page is not wider than the screen', await page.evaluate(() => document.documentElement.scrollWidth));
  const box = await page.$eval('#pp-pager .pg-ctl', (e) => { const r = e.getBoundingClientRect(); return { l: r.left, r: r.right }; });
  ok(box.l >= 0 && box.r <= 390, 'phone: the pager fits', box);
  if (out) await page.screenshot({ path: path.join(out, 'people-paged-390.png'), fullPage: true });
  if (out && ALL) {
    await open(page, '#classes'); await page.waitForSelector('details[data-session]');
    await page.click('details[data-session] > summary >> text=40 of 40 seats');
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(out, 'classes-attendees-390.png'), fullPage: true });
    await open(page, '#approvals'); await waitInfo(page, '#ap-pager', 'Showing 1 to 25 of 30');
    await page.screenshot({ path: path.join(out, 'approvals-paged-390.png'), fullPage: true });
  }
  await phone.close();
}

await ctx.close();
await browser.close();
await srv.close();
for (const p of problems) { fail++; console.log('FAIL ' + p); }
console.log(pass + ' passed, ' + fail + ' failed' + (out ? '. Screenshots: ' + out : ''));
process.exit(fail ? 1 : 0);
