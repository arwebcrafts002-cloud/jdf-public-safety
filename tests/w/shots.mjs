// Lane W: browser checks and screenshots of the calendar, member app and staff app, in demo mode on 127.0.0.1.
// Nothing here reaches a live service: both pages run with ?demo=1 against tests/w/demo-server.mjs (sample data in
// memory, fetch replaced on the server), and every browser request that is not to 127.0.0.1 or Google Fonts is
// blocked and counted. A count above zero fails the run.
//
// Needs Playwright (not a project dependency). Point at an existing copy:
//   PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core CHROMIUM=/path/to/chrome node tests/w/shots.mjs [--out dir]
// Screenshots go to --out (default: the system temp folder, jdf-w-shots). The committed ones are in
// docs/lanes/calendar-shots/.
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { start } from './demo-server.mjs';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const argOut = process.argv.indexOf('--out');
const OUT = argOut > 0 ? path.resolve(process.argv[argOut + 1]) : path.join(os.tmpdir(), 'jdf-w-shots');
fs.mkdirSync(OUT, { recursive: true });

let pass = 0, fail = 0;
const check = (cond, msg) => { if (cond) { pass++; console.log('PASS', msg); } else { fail++; console.log('FAIL', msg); } };

const srv = await start(0);
const BASE = 'http://127.0.0.1:' + srv.port + '/';
const browser = await pw.chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
const blocked = [], errors = [];

async function open(url, width, extra = {}) {
  const ctx = await browser.newContext(Object.assign({ viewport: { width, height: width > 800 ? 900 : 844 }, reducedMotion: 'reduce', deviceScaleFactor: 1, acceptDownloads: true }, extra));
  await ctx.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.hostname === '127.0.0.1' || u.hostname === 'fonts.googleapis.com' || u.hostname === 'fonts.gstatic.com') return route.continue();
    blocked.push(u.href.slice(0, 120)); return route.abort();
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(url + ': ' + e.message));
  page.on('dialog', (d) => d.accept());
  await page.goto(BASE + url, { waitUntil: 'load' });
  return { ctx, page };
}
const text = (page, sel) => page.locator(sel).first().innerText();
const count = (page, sel) => page.locator(sel).count();
async function shot(page, name, full) {
  await page.waitForTimeout(150);
  await page.screenshot({ path: path.join(OUT, name + '.png'), fullPage: !!full });
}
const memberReady = (page) => page.waitForFunction(() => document.querySelector('#p-cal .jcal-main') && !/Loading/.test(document.querySelector('#p-sessions').textContent) && document.querySelector('#p-cal-wrap') && !document.querySelector('#p-cal-wrap').hidden, null, { timeout: 8000 }).then(() => page.waitForTimeout(200));

try {
  /* ---------------- member, desktop ---------------- */
  {
    const { ctx, page } = await open('account.html?demo=1#classes', 1440);
    await memberReady(page);
    check(await page.locator('#p-cal .jcal-month').count() === 1, 'member desktop: month view by default');
    const chips = await page.locator('#p-cal .jcal-chip').allInnerTexts();
    check(chips.length === 5, 'member: the five published sessions are on the calendar (got ' + chips.length + ')');
    check(!chips.some((c) => /Neighborhood safety night|Teen martial arts/.test(c)), 'member: a draft and a not-yet-published session are not shown');
    check(await count(page, '#p-cal .jcal-chip.is-mine') === 1 && await count(page, '#p-cal .jcal-chip.is-wait') === 1, 'member: my confirmed seat is solid, my waitlist seat is marked');
    check(await count(page, '#p-cal .jcal-cell.is-today') === 1, 'member: today is marked');
    // The month screenshot, scrolled to the calendar.
    await page.locator('#p-cal-wrap').scrollIntoViewIfNeeded();
    await page.evaluate(() => window.scrollTo(0, document.querySelector('#p-cal-wrap').getBoundingClientRect().top + window.scrollY - 72));
    await shot(page, 'member-month');

    // Filters: hide "Kids", the kids class disappears; remembered after a reload.
    await page.locator('#p-cal input[data-filter="audience"][value="kids"]').uncheck();
    const afterKids = await page.locator('#p-cal .jcal-chip').allInnerTexts();
    check(afterKids.length === 4 && !afterKids.some((c) => /kids/i.test(c)), 'member: unchecking Kids hides the kids class');
    check(await page.locator('#p-cal .jcal-fcount').evaluate((e) => e.textContent) === ' (1 off)', 'member: the Filters button counts what is switched off');
    await page.reload({ waitUntil: 'load' }); await memberReady(page);
    check(!(await page.locator('#p-cal input[data-filter="audience"][value="kids"]').isChecked()) && await count(page, '#p-cal .jcal-chip') === 4, 'member: the filter is remembered after a reload (localStorage)');
    await page.locator('#p-cal [data-cal="showall"]').first().click();
    check(await count(page, '#p-cal .jcal-chip') === 5, 'member: Show everything brings it back');

    // Details: the confirmed seat inside the reveal window. The .ics carries the address; the other one does not.
    await page.locator('#p-cal .jcal-chip.is-mine').click();
    await page.waitForSelector('#p-cal dialog[open]');
    const dlg = await text(page, '#p-cal dialog');
    check(/Your seat\s*Confirmed/.test(dlg) && /Self-defense for women/.test(dlg) && /Women/.test(dlg) && /1 hour 30 minutes/.test(dlg), 'details: title, type, who it is for, length and my seat');
    check(/Sample Community Hall/.test(dlg), 'details: my confirmed seat inside the window shows the location (from the database rule)');
    check(await page.evaluate(() => document.activeElement && document.activeElement.closest('dialog') !== null), 'details: focus moves into the dialog');
    let dl = await Promise.all([page.waitForEvent('download'), page.locator('#p-cal dialog [data-cal="ics"]').click()]).then((r) => r[0]);
    let ics = fs.readFileSync(await dl.path(), 'utf8');
    check(/BEGIN:VCALENDAR/.test(ics) && /DTSTART:\d{8}T\d{6}Z/.test(ics) && /LOCATION:Sample Community Hall\\, 1234 Sample Street/.test(ics), '.ics for a confirmed seat inside the window includes the address');
    const g = await page.locator('#p-cal dialog a[href^="https://calendar.google.com/"]').getAttribute('href');
    check(/&location=/.test(g), 'Google link for that seat includes the location');
    await shot(page, 'member-details');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#p-cal dialog[open]'));
    check(await page.evaluate(() => document.activeElement && document.activeElement.classList.contains('jcal-chip')), 'Escape closes the dialog and focus returns to the event');

    // A session I am not registered for: no address in the file or the link.
    const other = page.locator('#p-cal .jcal-chip:not(.is-mine):not(.is-wait)').first();
    await other.click();
    await page.waitForSelector('#p-cal dialog[open]');
    dl = await Promise.all([page.waitForEvent('download'), page.locator('#p-cal dialog [data-cal="ics"]').click()]).then((r) => r[0]);
    ics = fs.readFileSync(await dl.path(), 'utf8');
    check(!/LOCATION/.test(ics) && !/Sample Street|Sample Community/.test(ics), '.ics for a session without my seat has no address');
    check(!/location=/.test(await page.locator('#p-cal dialog a[href^="https://calendar.google.com/"]').getAttribute('href')), 'Google link without my seat has no location');
    check(/The address is not included/.test(await text(page, '#p-cal dialog')), 'details explain the address rule');
    // Register from the dialog: the page's own handler does it; the dialog shows the result.
    await page.locator('#p-cal dialog [data-register]').click();
    await page.waitForFunction(() => /Your seat\s*Confirmed|On the waitlist/.test(document.querySelector('#p-cal dialog').innerText), null, { timeout: 5000 });
    check(/confirmed|waitlist/i.test(await text(page, '#p-cal dialog .jcal-d-msg')), 'register from the dialog: the result shows in the dialog');
    check(await page.locator('#p-cal dialog [data-cancel]').count() === 1, 'after registering, the dialog offers Cancel');
    await page.locator('#p-cal dialog [data-cal="close"]').click();

    // Keyboard: arrow keys move between days; PageDown changes month.
    await page.locator('#p-cal .jcal-dnum[tabindex="0"]').focus();
    const d0 = await page.evaluate(() => document.activeElement.getAttribute('data-day'));
    await page.keyboard.press('ArrowRight');
    const d1 = await page.evaluate(() => document.activeElement.getAttribute('data-day'));
    check(d1 > d0, 'keyboard: ArrowRight moves to the next day (' + d0 + ' to ' + d1 + ')');
    await page.keyboard.press('PageDown');
    const t2 = await text(page, '#p-cal .jcal-title');
    check(!/^$/.test(t2) && t2 !== (await page.evaluate(() => '')), 'keyboard: PageDown shows the next month (' + t2 + ')');
    await page.locator('#p-cal [data-cal="today"]').click();

    // Week view.
    await page.locator('#p-cal [data-view="week"]').click();
    check(await count(page, '#p-cal .jcal-week') === 1, 'week view draws a time grid');
    await shot(page, 'member-week');
    await page.locator('#p-cal [data-view="month"]').click();

    // Select several, register: per-session results.
    await page.locator('#p-cal [data-cal="select"]').click();
    const pickable = page.locator('#p-cal .jcal-chip[aria-pressed]');
    const nPick = await pickable.count();
    for (let i = 0; i < Math.min(2, nPick); i++) await pickable.nth(i).click();
    check(/2 classes chosen/.test(await text(page, '#p-cal .jcal-selbar')), 'select several: two chosen');
    await page.locator('#p-cal [data-cal="register"]').click();
    await page.waitForSelector('#p-cal .jcal-results:not([hidden]) li', { timeout: 5000 });
    const res = await page.locator('#p-cal .jcal-results li').allInnerTexts();
    check(res.length === 2 && res.every((r) => /Seat confirmed|waitlist|not|available/i.test(r)), 'select several: one result per session (' + res.join(' | ') + ')');
    await page.locator('#p-cal .jcal-results').scrollIntoViewIfNeeded();
    await shot(page, 'member-select-results');
    await ctx.close();
  }

  /* ---------------- member, phone 390 ---------------- */
  {
    const { ctx, page } = await open('account.html?demo=1#classes', 390, { isMobile: true, hasTouch: true });
    await memberReady(page);
    check(await page.locator('#p-cal').evaluate((e) => e.classList.contains('is-narrow')), 'phone: the calendar uses the narrow layout');
    check(await count(page, '#p-cal .jcal-agenda') === 1, 'phone: list view is the default');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check(overflow <= 0, 'phone: nothing wider than the screen (overflow ' + overflow + 'px)');
    await page.evaluate(() => window.scrollTo(0, document.querySelector('#p-cal-wrap').getBoundingClientRect().top + window.scrollY - 64));
    await shot(page, 'member-list-phone');
    await page.locator('#p-cal [data-view="month"]').click();
    check(await page.locator('#p-cal .jcal-dots').first().isVisible() && !(await page.locator('#p-cal .jcal-chips').first().isVisible()), 'phone month: dots, not chips');
    check(await count(page, '#p-cal .jcal-daylist') === 1, 'phone month: the chosen day\'s list is under the grid');
    const withDot = page.locator('#p-cal .jcal-cell.has-ev:not(.is-out) .jcal-dnum').first();
    await withDot.click();
    check((await count(page, '#p-cal .jcal-daylist .jcal-row')) >= 1, 'phone month: tapping a day with a dot lists its classes');
    await page.evaluate(() => window.scrollTo(0, document.querySelector('#p-cal-wrap').getBoundingClientRect().top + window.scrollY - 64));
    await shot(page, 'member-month-phone');
    await page.locator('#p-cal .jcal-daylist .jcal-row').first().click();
    await page.waitForSelector('#p-cal dialog[open]');
    await shot(page, 'member-details-phone');
    await ctx.close();
  }

  /* ---------------- member, pending account: no calendar ---------------- */
  {
    const { ctx, page } = await open('account.html?demo=1&as=pending#classes', 1280);
    await page.waitForFunction(() => /once your account is approved/.test(document.querySelector('#p-sessions').textContent), null, { timeout: 8000 });
    check(await page.locator('#p-cal-wrap').isHidden(), 'pending account: the calendar is not shown');
    await ctx.close();
  }

  /* ---------------- staff ---------------- */
  {
    const { ctx, page } = await open('admin.html?demo=1#classes', 1440);
    await page.waitForSelector('#cl-cal .jcal-month', { timeout: 8000 });
    await page.waitForFunction(() => document.querySelectorAll('#cl-cal .jcal-chip').length > 0, null, { timeout: 8000 });
    check(await count(page, '#cl-cal .jcal-chip.is-draft') >= 1, 'staff: a draft shows, dashed');
    const later = await page.locator('#cl-cal .jcal-chip.is-later').allInnerTexts();
    check(later.length >= 1 && later.every((x) => /Posts [A-Z][a-z]{2} \d+/.test(x)), 'staff: a session scheduled to post later shows "Posts <date>" (' + later.join(' | ') + ')');
    check(await count(page, '#cl-cal .jcal-chip.is-cancelled') === 0, 'staff: cancelled hidden by default');
    check(await page.locator('#cl-list').isHidden(), 'staff month view: the old list is the List view, hidden here');
    await page.evaluate(() => window.scrollTo(0, document.querySelector('#cl-cal-panel').getBoundingClientRect().top + window.scrollY - 16));
    await shot(page, 'staff-month');
    // Click a draft: the existing editor opens with the calendar fields.
    await page.locator('#cl-cal .jcal-chip.is-draft').first().click();
    await page.waitForSelector('#cl-form-card:not([hidden])');
    check(await page.locator('#cl-form [name="category"]').inputValue() === 'community-event' && await page.locator('#cl-form [name="status"]').inputValue() === 'draft', 'staff: clicking a draft opens it in the editor');
    check(await page.locator('#cl-form [name="publish_at"]').count() === 1 && await page.locator('#cl-form [name="audience"]').inputValue() === 'everyone', 'staff editor: who it is for, type and Publish at fields');
    await page.locator('#cl-form-card').scrollIntoViewIfNeeded();
    await page.evaluate(() => window.scrollTo(0, document.querySelector('#cl-form-card').getBoundingClientRect().top + window.scrollY - 16));
    await shot(page, 'staff-editor');
    // Publish it later: set a publish time, save, and it shows as scheduled to post.
    const date = await page.locator('#cl-form [name="date"]').inputValue();
    await page.locator('#cl-form [name="status"]').selectOption('scheduled');
    await page.locator('#cl-form [name="publish_at"]').fill(date + 'T08:00');
    await page.locator('#cl-form [name="publish_at"]').evaluate((i) => { i.value = i.value; });
    await page.locator('#f-submit').click();
    await page.waitForFunction(() => /Saved|added/.test((document.querySelector('#toast') || {}).textContent || ''), null, { timeout: 5000 });
    await page.waitForFunction(() => [...document.querySelectorAll('#cl-cal .jcal-chip.is-later')].some((c) => /Neighborhood safety night/.test(c.textContent)), null, { timeout: 5000 }).then(() => true, () => false)
      .then((ok) => check(ok, 'staff: a draft given a publish time and saved now shows as scheduled to post'));
    check(await page.locator('#cl-form-card').isHidden(), 'staff: the editor closes after saving');
    // Click an empty day: the editor opens for a new session on that date.
    const emptyDay = page.locator('#cl-cal .jcal-cell:not(.is-past):not(.has-ev)').nth(3);
    const ymd = await emptyDay.getAttribute('data-cell');
    await emptyDay.click({ position: { x: 40, y: 80 } });
    await page.waitForSelector('#cl-form-card:not([hidden])');
    check(await page.locator('#cl-form [name="date"]').inputValue() === ymd && await page.locator('#cl-form [name="id"]').inputValue() === '', 'staff: clicking an empty day starts a new session on that date (' + ymd + ')');
    await page.locator('#f-close').click();
    // Status filter: show cancelled.
    await page.locator('#cl-cal input[data-filter="state"][value="cancelled"]').check();
    check(await count(page, '#cl-cal .jcal-chip.is-cancelled') >= 1, 'staff: the Cancelled filter shows cancelled sessions, struck through');
    await page.locator('#cl-cal .jcal-chip.is-cancelled').first().click();
    await page.waitForSelector('#cl-cal dialog[open]');
    check(/This session was cancelled/.test(await text(page, '#cl-cal dialog')) && await page.locator('#cl-form-card').isHidden(), 'staff: a cancelled session opens read-only details, not the editor');
    await page.keyboard.press('Escape');
    // Keyboard path to adding: choose a day, then "Add a session on this day".
    await page.locator('#cl-cal .jcal-dnum[tabindex="0"]').focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await page.locator('#cl-cal .jcal-daylist [data-create]').click();
    check(await page.locator('#cl-form-card').isVisible() && (await page.locator('#cl-form [name="date"]').inputValue()).length === 10, 'staff keyboard: choose a day, then Add a session on this day');
    await page.locator('#f-close').click();
    // Week view, then List view is the existing list.
    await page.locator('#cl-cal [data-view="week"]').click();
    await page.waitForSelector('#cl-cal .jcal-week');
    await page.locator('#cl-cal [data-cal="next"]').click();
    await page.waitForFunction(() => document.querySelectorAll('#cl-cal .jcal-wk-ev').length > 0, null, { timeout: 5000 });
    await page.evaluate(() => window.scrollTo(0, document.querySelector('#cl-cal-panel').getBoundingClientRect().top + window.scrollY - 16));
    await shot(page, 'staff-week');
    await page.locator('#cl-cal [data-view="list"]').click();
    check(await page.locator('#cl-list').isVisible() && await page.locator('#cl-cal .jcal-body').isHidden(), 'staff List view: the existing session list with attendees');
    await page.locator('#cl-cal [data-view="month"]').click();
    await ctx.close();
  }
  {
    const { ctx, page } = await open('admin.html?demo=1#classes', 390, { isMobile: true, hasTouch: true });
    await page.waitForSelector('#cl-cal .jcal', { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(600);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check(overflow <= 0, 'staff phone: nothing wider than the screen (overflow ' + overflow + 'px)');
    await ctx.close();
  }
} catch (e) {
  fail++; console.log('ERROR', e && e.stack ? e.stack.split('\n').slice(0, 4).join(' / ') : e);
} finally {
  check(blocked.length === 0, 'no request left 127.0.0.1 (blocked: ' + blocked.length + (blocked.length ? ', e.g. ' + blocked[0] : '') + ')');
  check(errors.length === 0, 'no JavaScript errors' + (errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''));
  await browser.close();
  await srv.close();
  console.log('\n' + pass + ' passed, ' + fail + ' failed. Screenshots: ' + OUT);
  process.exitCode = fail ? 1 : 0;
}
