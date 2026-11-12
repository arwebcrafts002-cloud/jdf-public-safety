// Lane X: multi-select tags in the staff app, checked in a real browser against the local demo server
// (tests/x/demo.mjs: invented @example.org data, the real api handlers on in-memory databases, no network).
//   node tests/x/browser.mjs [shotsDir]
// shotsDir: where to write tags-filter-*.png, bulk-tag-*.png and profile-tags-1440.png.
// Needs Playwright, which is not a dependency of the site: PLAYWRIGHT_PATH (a playwright or playwright-core folder)
// and CHROME_PATH (a Chromium) override the guesses below.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startX } from './demo.mjs';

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

const out = process.argv.slice(2).find((a) => !a.startsWith('--')) || '';
if (out) fs.mkdirSync(out, { recursive: true });
const { chromium } = playwright();
const exe = chrome();
const browser = await chromium.launch(exe ? { executablePath: exe } : {});
const srv = await startX(0);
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
const api = (page, body) => page.evaluate(async (b) => (await fetch('/api/admin-people', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer demo' }, body: JSON.stringify(b) })).json(), body);
const count = async (page, f) => (await api(page, Object.assign({ action: 'list', limit: 1 }, f))).total;
const hash = (page) => page.evaluate(() => location.hash);
const fmt = (n) => n.toLocaleString('en-US');
// Wait until the People list says "<n> people" (or "1 person") and has drawn its rows.
async function waitTotal(page, n) {
  const want = fmt(n) + (n === 1 ? ' person' : ' people');
  await page.waitForFunction((w) => { const t = document.querySelector('#pp-total'); return t && t.textContent.startsWith(w + ' ') && !document.querySelector('#pp-rows .skel'); }, want, { timeout: 8000 }).catch(() => {});
  return page.$eval('#pp-total', (e) => e.textContent).catch(() => '');
}
const totalIs = async (page, n) => (await waitTotal(page, n)).startsWith(fmt(n) + (n === 1 ? ' person' : ' people') + ' ');
const chipTexts = (page) => page.$$eval('#pp-chips .chip', (c) => c.map((x) => x.firstChild.textContent.trim()));
async function bulkText(page, want) {
  await page.waitForFunction((w) => { const b = document.querySelector('#pp-bulk'); return w === '' ? b.hidden : !b.hidden && b.querySelector('.bulk-n').textContent.startsWith(w); }, want, { timeout: 8000 }).catch(() => {});
  return page.$eval('#pp-bulk', (b) => (b.hidden ? '' : b.querySelector('.bulk-n').textContent.trim()));
}
async function toastText(page) {
  await page.waitForSelector('#toast:not([hidden])', { timeout: 8000 }).catch(() => {});
  return page.$eval('#toast', (t) => t.textContent);
}

const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, acceptDownloads: true });

/* ---------------- the tag filter ---------------- */
{
  const page = await newPage(ctx, 'filter');
  await open(page, '#people');
  ok(await totalIs(page, 312), 'people: 312 people to start');
  ok((await page.textContent('#pp-tp-btn')).trim() === 'Any tag', 'the tag filter says Any tag');
  ok(await page.$eval('#pp-chips', (c) => c.hidden), 'no chips before a tag is chosen');

  await page.click('#pp-tp-btn');
  ok(await page.isVisible('#pp-tp-pop'), 'the tag dropdown opens');
  ok(await page.evaluate(() => document.activeElement && document.activeElement.id === 'pp-tp-q'), 'the search box has the focus');
  ok(await page.$eval('#pp-tp-btn', (b) => b.getAttribute('aria-expanded')) === 'true', 'the button says it is expanded');
  const heads = await page.$$eval('#pp-tp-list .tp-h', (h) => h.map((x) => x.textContent));
  ok(JSON.stringify(heads) === '["Set from the data","Staff tags"]', 'automatic tags and staff tags are grouped', heads);
  const options = (await api(page, { action: 'list', limit: 1 })).tag_options;
  const shown = await page.$$eval('#pp-tp-list input[type="checkbox"]', (i) => i.map((x) => x.value));
  ok(JSON.stringify(shown) === JSON.stringify(options.map((o) => o.value)), 'every tag the server knows is offered', shown);
  const donorRow = await page.$eval('#pp-tp-list label:has(input[value="donor"])', (l) => l.textContent.replace(/\s+/g, ' ').trim());
  ok(donorRow.startsWith('Donor ') && donorRow.includes(String(options.find((o) => o.value === 'donor').count)), 'Donor shows its count', donorRow);

  await page.fill('#pp-tp-q', 'board');
  ok(JSON.stringify(await page.$$eval('#pp-tp-list input[type="checkbox"]', (i) => i.map((x) => x.value))) === '["Board contact"]', 'search narrows the list');
  ok(!(await page.$('#pp-tp-list .tp-new')), 'the filter never offers to make a new tag');
  await page.check('#pp-tp-list input[value="Board contact"]');
  const nBoard = await count(page, { tags: ['Board contact'] });
  ok(await totalIs(page, nBoard), 'ticking Board contact filters the list', nBoard);
  ok(JSON.stringify(await chipTexts(page)) === '["Board contact"]', 'a chip shows the chosen tag');
  ok(/[?&]tags=Board%20contact(&|$)/.test(await hash(page)), 'the tag is in the address bar', await hash(page));
  ok(await page.isVisible('#pp-tp-pop'), 'the dropdown stays open while ticking');

  await page.fill('#pp-tp-q', '');
  await page.check('#pp-tp-list input[value="Event volunteer"]');
  const nAny = await count(page, { tags: ['Board contact', 'Event volunteer'], match: 'any' }), nAll = await count(page, { tags: ['Board contact', 'Event volunteer'], match: 'all' });
  ok(nAny > nAll && nAll > 0, 'the demo data has people with one and with both tags', [nAny, nAll]);
  ok(await totalIs(page, nAny), 'two tags: Match any is the default', nAny);
  ok((await page.textContent('#pp-tp-btn')).trim() === '2 tags', 'the button says 2 tags');
  ok(await page.isChecked('#pp-chips input[value="any"]'), 'Match any is on');
  if (out) {
    await page.$eval('#pp-tp-list', (l) => { l.scrollTop = 0; });
    await page.screenshot({ path: path.join(out, 'tags-filter-1440.png'), fullPage: false });
  }

  await page.keyboard.press('Escape');
  ok(await page.isHidden('#pp-tp-pop') && await page.evaluate(() => document.activeElement.id === 'pp-tp-btn'), 'Escape closes the dropdown and returns to its button');
  await page.check('#pp-chips input[value="all"]');
  ok(await totalIs(page, nAll), 'Match all shows people with both tags', nAll);
  ok(/[?&]match=all(&|$)/.test(await hash(page)), 'match=all is in the address bar', await hash(page));
  ok(await page.evaluate(() => document.activeElement && document.activeElement.value === 'all'), 'the keyboard stays on the Match toggle');
  if (out) { await page.mouse.move(0, 0); await page.screenshot({ path: path.join(out, 'tags-match-1440.png'), fullPage: false }); }

  // The address bar brings the same filter back, with other filters and a page.
  const h = await hash(page);
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('#app:not([hidden])');
  ok(await totalIs(page, nAll), 'a reload keeps the tags and Match all', h);
  ok(JSON.stringify(await chipTexts(page)) === '["Board contact","Event volunteer"]', 'the chips come back');
  ok(await page.isChecked('#pp-chips input[value="all"]'), 'Match all comes back');

  // Remove one chip with its button: the list widens and the focus moves to the next chip or the filter.
  await page.click('#pp-chips button[data-chip="Board contact"]');
  const nEv = await count(page, { tags: ['Event volunteer'] });
  ok(await totalIs(page, nEv), 'removing a chip updates the list', nEv);
  ok(JSON.stringify(await chipTexts(page)) === '["Event volunteer"]', 'one chip left');
  ok(await page.evaluate(() => document.activeElement && document.activeElement.getAttribute('data-chip') === 'Event volunteer'), 'the focus moves to the next chip');
  ok(!/Board/.test(await hash(page)), 'the address bar follows', await hash(page));
  await page.click('#pp-chips [data-chips-clear]');
  ok(await totalIs(page, 312), 'Clear tags shows everyone again');
  ok(await page.evaluate(() => document.activeElement.id === 'pp-tp-btn'), 'the focus goes back to the tag filter');

  // Keyboard only: Down opens, Down moves into the list, Space ticks, Escape closes.
  await page.focus('#pp-tp-btn');
  await page.keyboard.press('ArrowDown');
  ok(await page.isVisible('#pp-tp-pop'), 'Down opens the dropdown');
  await page.keyboard.press('ArrowDown');
  ok(await page.evaluate(() => document.activeElement.value === 'donor'), 'Down moves to the first tag');
  await page.keyboard.press('Space');
  const nDonor = await count(page, { tags: ['Donor'] });
  ok(await totalIs(page, nDonor), 'Space ticks Donor', nDonor);
  await page.keyboard.press('Escape');
  ok(await page.isHidden('#pp-tp-pop'), 'Escape closes it');

  // Clicking elsewhere closes the dropdown too.
  await page.click('#pp-tp-btn');
  await page.click('#view h1');
  ok(await page.isHidden('#pp-tp-pop'), 'a click outside closes the dropdown');

  // Combined with other filters and paging.
  await page.selectOption('select[name="status"]', 'approved');
  const nDonorApproved = await count(page, { tags: ['Donor'], status: 'approved' });
  ok(await totalIs(page, nDonorApproved), 'tags work with member status', nDonorApproved);
  await page.click('#pp-clear');
  ok(await totalIs(page, 312) && (await chipTexts(page)).length === 0 && (await page.textContent('#pp-tp-btn')).trim() === 'Any tag', 'Clear resets the tags too');
  await page.close();
}

/* ---------------- older links and the select multiple ---------------- */
{
  const page = await newPage(ctx, 'links');
  await open(page, '#people?tag=Donor&sort=name&dir=asc');
  const nDonor = await count(page, { tags: ['Donor'] });
  ok(await totalIs(page, nDonor), 'an older #people?tag=Donor link still filters', nDonor);
  ok(JSON.stringify(await chipTexts(page)) === '["Donor"]', 'and shows the Donor chip');
  await page.waitForFunction(() => /tags=donor/.test(location.hash), null, { timeout: 4000 }).catch(() => {});
  ok(/tags=donor/.test(await hash(page)) && !/[?&]tag=/.test(await hash(page)), 'the address bar moves to the new form', await hash(page));

  await open(page, '#people?page=2');
  await waitTotal(page, 312);
  await page.selectOption('#pp-tag', ['newsletter', 'Event volunteer']);
  const nBoth = await count(page, { tags: ['newsletter', 'Event volunteer'], match: 'any' });
  ok(await totalIs(page, nBoth), 'setting the select multiple sets the filter (and starts at page 1)', nBoth);
  ok(!/page=/.test(await hash(page)), 'a new filter goes back to page 1', await hash(page));
  ok(JSON.stringify(await chipTexts(page)) === '["Newsletter","Event volunteer"]', 'the chips follow the select', await chipTexts(page));
  await page.close();
}

/* ---------------- picking rows and bulk actions ---------------- */
{
  const page = await newPage(ctx, 'bulk');
  await open(page, '#people');
  await waitTotal(page, 312);
  ok(await bulkText(page, '') === '', 'no bulk bar until a row is picked');
  const boxes = () => page.$$('#pp-rows input[data-pick]');
  let b = await boxes();
  ok(b.length === 25, 'a box on each of the 25 rows');
  await b[0].click();
  ok((await bulkText(page, '1 selected')).startsWith('1 selected'), 'one row picked');
  ok(await page.$eval('#pp-all', (x) => x.indeterminate), 'the header box shows some are picked');
  await b[4].click({ modifiers: ['Shift'] });
  ok((await bulkText(page, '5 selected')).startsWith('5 selected'), 'Shift and click picks the rows between');
  ok(await page.$$eval('#pp-rows tr.picked', (r) => r.length) === 5, 'picked rows are marked');
  ok(!/#people\//.test(await hash(page)), 'picking a row does not open the profile', await hash(page));

  // Picks survive paging.
  await page.click('#pp-pager button[data-page="1"]');
  await page.waitForFunction(() => /page=2/.test(location.hash) && !document.querySelector('#pp-rows .skel'));
  b = await boxes(); await b[0].click();
  ok((await bulkText(page, '6 selected')).startsWith('6 selected'), 'a pick on page 2 adds to the 5 on page 1');
  await page.goBack();
  await page.waitForFunction(() => !/page=2/.test(location.hash) && !document.querySelector('#pp-rows .skel'));
  ok(await page.$$eval('#pp-rows input[data-pick]:checked', (r) => r.length) === 5 && (await bulkText(page, '6 selected')).startsWith('6 selected'), 'Back to page 1: its 5 are still ticked, 6 in all');

  // Back from a profile keeps the picks.
  await page.click('#pp-rows td.who-cell a');
  await page.waitForSelector('.pf .profile');
  await page.goBack();
  await waitTotal(page, 312);
  ok((await bulkText(page, '6 selected')).startsWith('6 selected'), 'Back from a profile keeps the picks');

  await page.click('#pp-bulk [data-bulk="clear"]');
  ok(await bulkText(page, '') === '', 'Clear selection hides the bar');
  ok(await page.$$eval('#pp-rows input[data-pick]:checked', (r) => r.length) === 0, 'and unticks every row');

  // The page, then everyone who matches.
  await page.click('#pp-all');
  ok((await bulkText(page, '25 selected')).startsWith('25 selected'), 'the header box picks the whole page');
  ok(/All 25 on this page are selected\. Select all 312 people who match/.test(await page.textContent('#pp-bulk')), 'then offers everyone who matches', await page.textContent('#pp-bulk'));
  if (out) await page.screenshot({ path: path.join(out, 'bulk-select-1440.png'), fullPage: false });
  await page.click('#pp-bulk [data-bulk="all"]');
  ok((await bulkText(page, '312 selected')).startsWith('312 selected: everyone who matches'), 'all 312 picked', await bulkText(page, '312 selected'));
  b = await boxes(); await b[2].click();
  ok((await bulkText(page, '311 selected')).includes('less 1 unticked'), 'unticking one leaves it out', await bulkText(page, '311 selected'));

  // A new filter starts the picks again.
  await page.click('#pp-tp-btn');
  await page.check('#pp-tp-list input[value="Event volunteer"]');
  await page.keyboard.press('Escape');
  const nEv = await count(page, { tags: ['Event volunteer'] });
  ok(await totalIs(page, nEv) && await bulkText(page, '') === '', 'changing the filters clears the picks', nEv);
  ok(nEv > 25, 'more than one page of event volunteers in the demo', nEv);

  // Add two tags (one new) to everyone who matches.
  await page.click('#pp-all');
  await page.click('#pp-bulk [data-bulk="all"]');
  ok((await bulkText(page, fmt(nEv) + ' selected')).startsWith(fmt(nEv) + ' selected'), 'every event volunteer picked');
  await page.click('#pp-bulk [data-bulk="add"]');
  await page.waitForSelector('dialog#pp-dlg[open]');
  ok((await page.textContent('#pp-dlg-h')) === 'Add tags to ' + nEv + ' people', 'the dialog says how many', await page.textContent('#pp-dlg-h'));
  ok(await page.evaluate(() => document.activeElement.id === 'pp-bp-q'), 'the search box has the focus');
  ok(await page.$eval('#pp-dlg [data-dlg="go"]', (x) => x.disabled), 'nothing to add yet');
  ok(!(await page.$('#pp-bp-list input[value="donor"]')), 'automatic tags are not offered');
  await page.keyboard.type('Newsletter');
  ok(/set from the data/.test(await page.textContent('#pp-bp-list')), 'an automatic tag name is explained, not offered');
  await page.fill('#pp-bp-q', 'Spring <mailing>');
  ok((await page.textContent('#pp-bp-list .tp-new')).replace(/\s+/g, ' ').trim() === 'Add new tag Spring mailing', 'a new tag is offered, cleaned as it will be saved');
  await page.keyboard.press('Enter');
  ok(await page.isChecked('#pp-bp-list input[value="Spring mailing"]'), 'Enter makes and ticks the new tag');
  ok((await page.textContent('#pp-bp-list label:has(input[value="Spring mailing"]) .tp-n')) === 'new', 'a tag no one has yet is marked new');
  await page.check('#pp-bp-list input[value="Call back"]');
  ok((await page.textContent('#pp-dlg [data-dlg="go"]')) === 'Add 2 tags to ' + nEv + ' people', 'the button says what will happen', await page.textContent('#pp-dlg [data-dlg="go"]'));
  if (out) await page.screenshot({ path: path.join(out, 'bulk-tag-1440.png'), fullPage: false });
  await page.click('#pp-dlg [data-dlg="go"]');
  const t1 = await toastText(page);
  ok(/^Added Spring mailing and Call back to \d+ people\./.test(t1), 'the toast says what changed', t1);
  ok(!(await page.$('dialog#pp-dlg')), 'the dialog closes');
  ok(await count(page, { tags: ['Spring mailing'] }) === nEv, 'every event volunteer now has Spring mailing');
  ok(await count(page, { tags: ['Call back', 'Event volunteer'], match: 'all' }) === nEv, 'and Call back');
  await page.waitForFunction(() => !document.querySelector('#pp-rows .skel'));
  await page.click('#pp-tp-btn');
  ok(!!(await page.$('#pp-tp-list input[value="Spring mailing"]')), 'the new tag is offered in the filter at once');
  await page.keyboard.press('Escape');
  const audit = srv.world.peopleDb.t.staff_audit.filter((a) => a.action === 'people.tags_bulk');
  ok(audit.length === 1 && audit[0].detail.people === nEv && !JSON.stringify(audit[0].detail).includes('@'), 'one audit row, counts only', audit.map((a) => a.detail));

  // Remove it again from the same people (the picks are kept after a change).
  ok((await bulkText(page, fmt(nEv) + ' selected')).startsWith(fmt(nEv) + ' selected'), 'the picks are kept after the change');
  await page.click('#pp-bulk [data-bulk="remove"]');
  await page.waitForSelector('dialog#pp-dlg[open]');
  ok(!(await page.$('#pp-bp-list .tp-new')) && (await page.textContent('#pp-dlg-h')).startsWith('Remove tags from'), 'Remove offers existing staff tags only');
  await page.fill('#pp-bp-q', 'spring');
  await page.keyboard.press('Enter');
  ok(await page.isChecked('#pp-bp-list input[value="Spring mailing"]'), 'Enter ticks the only match');
  await page.click('#pp-dlg [data-dlg="go"]');
  const t2 = await toastText(page);
  ok(/^Removed Spring mailing from \d+ people\./.test(t2), 'the toast says what was removed', t2);
  ok(await count(page, { tags: ['Spring mailing'] }) === 0, 'no one has Spring mailing now');

  // Escape cancels the dialog and puts the focus back on its button.
  await page.click('#pp-bulk [data-bulk="add"]');
  await page.waitForSelector('dialog#pp-dlg[open]');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('dialog#pp-dlg'));
  ok(await page.evaluate(() => document.activeElement && document.activeElement.getAttribute('data-bulk') === 'add'), 'Escape closes the dialog and the focus returns to Add tags');

  // Export selected: exactly the rows picked.
  await page.click('#pp-bulk [data-bulk="clear"]');
  b = await boxes(); await b[0].click(); await b[1].click(); await b[2].click();
  const picked = await page.$$eval('#pp-rows input[data-pick]:checked', (x) => x.map((i) => i.getAttribute('data-pick')));
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), page.click('#pp-bulk [data-bulk="export"]')]);
  const lines = fs.readFileSync(await dl.path(), 'utf8').trim().split('\r\n');
  ok(lines.length === 4, 'Export selected: a header and the 3 rows picked', lines.length);
  ok(picked.every((e) => lines.some((l) => l.startsWith(e + ','))), 'the CSV holds those three people');
  // Everyone who matches, less one: the CSV leaves that one out.
  await page.click('#pp-bulk [data-bulk="clear"]');
  await page.click('#pp-all'); await page.click('#pp-bulk [data-bulk="all"]');
  b = await boxes(); await b[0].click();
  const leftOut = await b[0].getAttribute('data-pick');
  const [dl2] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), page.click('#pp-bulk [data-bulk="export"]')]);
  const lines2 = fs.readFileSync(await dl2.path(), 'utf8').trim().split('\r\n');
  ok(lines2.length === nEv && !lines2.some((l) => l.startsWith(leftOut + ',')), 'Export selected with everyone who matches less one', lines2.length);
  await page.close();
}

/* ---------------- the profile tag editor ---------------- */
{
  const page = await newPage(ctx, 'profile');
  const who = D.donors[0].email;   // has Board contact in the demo
  await open(page, '#people/' + encodeURIComponent(who));
  await page.waitForSelector('#pf-tp-btn');
  const chips = () => page.$$eval('#pf-tags .pill', (p) => p.map((x) => x.firstChild.textContent.trim()));
  const tagsNow = async () => (await api(page, { action: 'get', email: who })).person.staff_tags.slice().sort();
  const before = await tagsNow();
  const after = before.filter((t) => t !== 'Board contact').concat(['Event volunteer', 'Neighbor']).sort();
  ok(before.includes('Board contact') && !before.includes('Event volunteer'), 'the demo person starts with Board contact', before);
  ok(JSON.stringify((await chips()).sort()) === JSON.stringify(before), 'the profile shows its staff tags', await chips());
  ok((await page.textContent('#pf-tp-btn')).trim() === 'Add or remove tags', 'the editor button');
  await page.click('#pf-tp-btn');
  await page.waitForSelector('#pf-tp-list input[value="Event volunteer"]', { timeout: 8000 });
  ok(await page.isChecked('#pf-tp-list input[value="Board contact"]'), 'the person\'s tags are ticked');
  ok(!(await page.isChecked('#pf-tp-list input[value="Event volunteer"]')), 'tags others use are suggested');
  await page.check('#pf-tp-list input[value="Event volunteer"]');
  await page.uncheck('#pf-tp-list input[value="Board contact"]');
  await page.fill('#pf-tp-q', 'Neighbor');
  await page.keyboard.press('Enter');
  ok(await page.isChecked('#pf-tp-list input[value="Neighbor"]'), 'a new tag can be typed');
  if (out) await page.screenshot({ path: path.join(out, 'profile-tags-1440.png'), fullPage: false });
  // Escape cancels: nothing is saved.
  await page.keyboard.press('Escape');
  ok(await page.isHidden('#pf-tp-pop'), 'Escape closes the editor');
  ok(JSON.stringify(await tagsNow()) === JSON.stringify(before), 'and saves nothing', await tagsNow());
  // Again, then Save.
  await page.click('#pf-tp-btn');
  await page.waitForSelector('#pf-tp-list input[value="Event volunteer"]');
  ok(await page.isChecked('#pf-tp-list input[value="Board contact"]') && !(await page.$('#pf-tp-list input[value="Neighbor"]:checked')), 'reopened after Cancel: the saved tags again');
  await page.check('#pf-tp-list input[value="Event volunteer"]');
  await page.uncheck('#pf-tp-list input[value="Board contact"]');
  await page.fill('#pf-tp-q', 'board contact');
  ok(!(await page.$('#pf-tp-list .tp-new')), 'an existing tag in other letter case is not offered as new');
  await page.fill('#pf-tp-q', 'Neighbor');
  await page.keyboard.press('Enter');
  await page.click('#pf-tp-pop [data-tp-save]');
  const t = await toastText(page);
  ok(/^Tags saved: added Event volunteer, Neighbor; removed Board contact\.$/.test(t), 'Save says what changed', t);
  await page.waitForFunction(() => document.activeElement && document.activeElement.id === 'pf-tp-btn', null, { timeout: 8000 }).catch(() => {});
  ok(JSON.stringify((await chips()).sort()) === JSON.stringify(after), 'the profile shows the new tags', await chips());
  ok(JSON.stringify(await tagsNow()) === JSON.stringify(after), 'and they are saved', await tagsNow());
  ok(await page.evaluate(() => document.activeElement.id === 'pf-tp-btn'), 'the focus returns to the editor button');
  // The remove button on a chip still works.
  await page.click('#pf-tags button[data-tag-del="Neighbor"]');
  await page.waitForFunction(() => !document.querySelector('#pf-tags button[data-tag-del="Neighbor"]'), null, { timeout: 8000 }).catch(() => {});
  ok(JSON.stringify((await chips()).sort()) === JSON.stringify(after.filter((t) => t !== 'Neighbor')), 'the x on a chip removes that tag', await chips());
  await page.close();
}

/* ---------------- phone width ---------------- */
{
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await newPage(phone, 'phone');
  await open(page, '#people?tags=Event%20volunteer%2CCall%20back');
  await page.waitForFunction(() => !document.querySelector('#pp-rows .skel') && document.querySelector('#pp-chips .chip'));
  const wide = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  ok(wide, 'no sideways scroll at 390 px');
  await page.click('#pp-tp-btn');
  const box = await page.$eval('#pp-tp-pop', (p) => { const r = p.getBoundingClientRect(); return { l: r.left, r: r.right, w: window.innerWidth }; });
  ok(box.l >= 0 && box.r <= box.w, 'the dropdown fits on a phone', box);
  if (out) await page.screenshot({ path: path.join(out, 'tags-filter-390.png'), fullPage: false });
  await page.keyboard.press('Escape');
  await page.tap('#pp-all');
  await page.waitForSelector('#pp-bulk:not([hidden])');
  await page.tap('#pp-bulk [data-bulk="add"]');
  await page.waitForSelector('dialog#pp-dlg[open]');
  const dl = await page.$eval('dialog#pp-dlg', (d) => { const r = d.getBoundingClientRect(); return { l: r.left, r: r.right, w: window.innerWidth }; });
  ok(dl.l >= 0 && dl.r <= dl.w, 'the dialog fits on a phone', dl);
  await page.check('#pp-bp-list input[value="Thank-you call"]');
  if (out) await page.screenshot({ path: path.join(out, 'bulk-tag-390.png'), fullPage: false });
  await page.close();
  await phone.close();
}

ok(problems.length === 0, 'no script errors in the browser', problems);
console.log('lane X browser: ' + pass + ' pass, ' + fail + ' fail');
await ctx.close();
await browser.close();
await srv.close();
process.exit(fail ? 1 : 0);
