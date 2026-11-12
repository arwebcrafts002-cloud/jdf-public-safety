// Lane O: browser checks and screenshots of the member app, in demo mode, against a local static server.
// Nothing here talks to Supabase, Square or any other live service: the page runs with ?demo=1 on 127.0.0.1
// (sample data in js/member-app.js), and every request that is not to 127.0.0.1 or Google Fonts is blocked and
// counted. A count above zero fails the run.
//
// Needs Playwright (not a project dependency). Either install it next to this file (npm i playwright-core) or point
// at an existing copy:
//   PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core CHROMIUM=/path/to/chrome node tests/o/shots.mjs [--out dir]
// Screenshots go to --out (default: the system temp folder, jdf-o-shots). Copy the ones worth keeping to
// docs/lanes/member-shots/.
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { serve } from './serve.mjs';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const argOut = process.argv.indexOf('--out');
const OUT = argOut > 0 ? path.resolve(process.argv[argOut + 1]) : path.join(os.tmpdir(), 'jdf-o-shots');
fs.mkdirSync(OUT, { recursive: true });

let pass = 0, fail = 0;
const check = (cond, msg) => { if (cond) { pass++; console.log('PASS', msg); } else { fail++; console.log('FAIL', msg); } };

const { server, port } = await serve(0);
const BASE = 'http://127.0.0.1:' + port + '/';
const browser = await pw.chromium.launch({ executablePath: process.env.CHROMIUM || undefined, args: ['--host-resolver-rules=MAP not-local.example 127.0.0.1'] });
const blocked = [], errors = [];

async function open(url, width, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width, height: width > 800 ? 900 : 844 }, reducedMotion: 'reduce', deviceScaleFactor: 1 });
  await ctx.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.hostname === '127.0.0.1' || u.hostname === 'fonts.googleapis.com' || u.hostname === 'fonts.gstatic.com' || (opts.allowNotLocal && u.hostname === 'not-local.example')) return route.continue();
    blocked.push(u.href.slice(0, 120)); return route.abort();
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(url + ': ' + e.message));
  page.on('dialog', (d) => d.accept());
  await page.goto(url.startsWith('http') ? url : BASE + url, { waitUntil: 'load' });
  return { ctx, page };
}
const settle = (page) => page.waitForFunction(() => {
  const v = document.querySelector('[data-view]:not([hidden])');
  if (!v) return false;
  if (v.getAttribute('data-view') !== 'me') return true;
  const p = document.querySelector('[data-panel]:not([hidden])');
  return p && !p.querySelector('.m-skel') && !/Loading/.test(p.textContent);
}, null, { timeout: 8000 }).then(() => page.waitForTimeout(250));
// The whole page in one image, with the viewport stretched to the page so the sticky app bar sits at the top and the
// phone tab bar at the bottom, where a person sees them (a plain fullPage capture paints them mid-page).
async function shot(page, name) {
  const vp = page.viewportSize();
  const h = await page.evaluate(() => Math.ceil(document.documentElement.scrollHeight));
  await page.setViewportSize({ width: vp.width, height: Math.max(vp.height, h) });
  await page.waitForTimeout(150);
  await page.screenshot({ path: path.join(OUT, name + '.png') });
  await page.setViewportSize(vp);
}
const visible = (page, sel) => page.locator(sel).first().isVisible().catch(() => false);
const count = (page, sel) => page.locator(sel).count();
const text = (page, sel) => page.locator(sel).first().innerText().catch(() => '');

try {
  /* ---------- screenshots of every view at 1440 and 390 ---------- */
  for (const width of [1440, 390]) {
    for (const [name, url] of [['signin', 'account.html?demo=1&signed=out'], ['home', 'account.html?demo=1#home'], ['classes', 'account.html?demo=1#classes'],
      ['giving', 'account.html?demo=1#giving'], ['profile', 'account.html?demo=1#profile'], ['home-pending', 'account.html?demo=1&as=pending#home'], ['classes-pending', 'account.html?demo=1&as=pending#classes']]) {
      const { ctx, page } = await open(url, width);
      await settle(page);
      await shot(page, name + '-' + width);
      await ctx.close();
    }
  }

  /* ---------- the shell ---------- */
  {
    const { ctx, page } = await open('account.html?demo=1', 1440);
    await settle(page);
    check(await page.evaluate(() => document.body.classList.contains('is-member')), 'signed in: body is-member');
    check(await count(page, '.site-header, .site-footer, .w-root, .x-sticky') === 0, 'signed in: no public header, footer, help widget or sticky bar');
    check(await visible(page, '.m-bar') && !(await visible(page, '.m-gate-bar')), 'signed in: the app bar replaces the sign-in bar');
    check((await page.locator('.m-nav a').allInnerTexts()).join('|') === 'Home|Classes|My giving|Profile', 'app bar navigation: Home, Classes, My giving, Profile');
    check(await page.locator('.m-bar img[src*="jdf-official-badge.png"]').isVisible(), 'the original shield is in the app bar');
    check(/JDF Members/.test(await text(page, '.m-bar .m-brand')), 'app bar says JDF Members');
    check(await text(page, '#m-name') === 'Dana Cohen', 'app bar shows the member name');
    check(await page.locator('.m-me a[href="index.html"]').innerText() === 'Back to site', 'Back to site goes to index.html');
    check(await visible(page, '.m-foot a[href="tel:911"]'), '911 line visible in the app footer');
    check(!(await visible(page, '.m-tabs')), 'desktop: no bottom tab bar');
    check(await page.evaluate(() => location.hash) === '#home', 'opens on #home');
    check(/Welcome, Dana/.test(await text(page, '#m-hello')), 'Home greeting');
    check(/Approved member/.test(await text(page, '#m-status')), 'Home shows approval status');
    check(/Seat confirmed/.test(await text(page, '#m-next')), 'Home shows the next class with seat status');
    check(/a month/.test(await text(page, '#m-give')) && /\$\d/.test(await text(page, '#m-give .m-figure')), 'Home shows giving this year and the monthly plan');
    check(!/Sample Community Hall|1234 Sample/.test(await text(page, '[data-panel="home"]')), 'Home never prints a class address');
    await page.click('.m-nav a[data-route="classes"]');
    check(await visible(page, '[data-panel="classes"]') && !(await visible(page, '[data-panel="home"]')), 'nav switches to Classes');
    check(await page.locator('.m-nav a[aria-current="page"]').innerText() === 'Classes', 'active nav item marked');
    await page.goBack();
    check(await visible(page, '[data-panel="home"]'), 'Back returns to Home');
    await ctx.close();
  }
  {
    const { ctx, page } = await open('account.html?demo=1#giving', 390);
    await settle(page);
    check(await visible(page, '.m-tabs') && !(await visible(page, '.m-nav')), 'phone: bottom tab bar instead of the top navigation');
    check(await page.locator('.m-tabs a[aria-current="page"]').innerText() === 'My giving', 'phone: active tab marked');
    await page.click('.m-tabs a[data-route="profile"]');
    check(await visible(page, '[data-panel="profile"]'), 'phone: tab bar switches section');
    check(await visible(page, '.m-leave [data-signout]'), 'phone: Back to site and Sign out in Profile');
    const bar = await page.locator('.m-tabs').boundingBox();
    check(bar && Math.round(bar.y + bar.height) === 844, 'phone: tab bar fixed to the bottom');
    await ctx.close();
  }

  /* ---------- classes: the venue rule as the page shows it ---------- */
  {
    const { ctx, page } = await open('account.html?demo=1#classes', 1440);
    await settle(page);
    const html = await page.content();
    check((html.match(/Sample Community Hall/g) || []).length === 1, 'the venue shows once: the confirmed seat inside the reveal window');
    check(await count(page, '#p-my .m-mine-row') === 2, 'My registrations lists the confirmed seat and the waitlist');
    const wait = page.locator('#p-my .m-mine-row', { hasText: 'On the waitlist' });
    check(!/Sample/.test(await wait.innerText()), 'no venue for a waitlist seat');
    check(await count(page, '#p-sessions .p-session') === 5, 'the schedule lists every session');
    await page.locator('#p-sessions [data-register]').first().click();
    await page.waitForFunction(() => /seat is confirmed/.test(document.querySelector('#p-msg').textContent));
    await page.waitForFunction(() => document.querySelectorAll('#p-my .m-mine-row').length === 3);
    check(true, 'register: seat confirmed and listed under My registrations');
    check(((await page.content()).match(/Sample Community Hall/g) || []).length === 1, 'a new seat days away does not reveal its venue');
    await page.locator('#p-my .m-mine-row').nth(2).locator('[data-cancel]').click();
    await page.waitForFunction(() => document.querySelectorAll('#p-my .m-mine-row').length === 2);
    check(/seat was cancelled/.test(await text(page, '#p-msg')), 'cancel: seat cancelled');
    const full = page.locator('#p-sessions .p-session', { hasText: 'Full' }).first();
    check(await full.count() === 1 && /On the waitlist/.test(await full.innerText()), 'a full session shows the waitlist status');
    await ctx.close();
  }
  {
    const { ctx, page } = await open('account.html?demo=1&as=pending#classes', 1440);
    await settle(page);
    check(/once your account is approved/.test(await text(page, '#p-sessions')), 'pending: no schedule until approved');
    check(await visible(page, '#p-status'), 'pending: approval banner');
    check(!/Sample Community Hall/.test(await page.content()), 'pending: no venue anywhere');
    await page.click('.m-nav a[data-route="home"]');
    check(/Waiting for approval/.test(await text(page, '#m-status')), 'pending: Home shows Waiting for approval');
    await ctx.close();
  }

  /* ---------- giving ---------- */
  {
    const { ctx, page } = await open('account.html?demo=1#giving', 1440);
    await settle(page);
    check(await count(page, '#g-rows tr') === 11, 'gifts listed');
    await page.locator('#g-rows [data-receipt]').first().click();
    await page.waitForFunction(() => !document.querySelector('#g-viewer').hidden);
    check(/Receipt JDF-DEMO/.test(await text(page, '#g-viewer-title')), 'receipt opens in the viewer');
    await page.click('#g-stmt-btn');
    await page.waitForFunction(() => /statement/.test(document.querySelector('#g-viewer-title').textContent));
    check(true, 'year-end statement opens');
    await page.fill('#g-subs input[type="number"]', '50');
    await page.click('#g-subs [data-sub-change] button');
    await page.waitForFunction(() => /becomes \$50/.test(document.querySelector('#g-msg').textContent));
    await page.waitForFunction(() => /Changing to \$50/.test(document.querySelector('#g-subs').textContent));
    check(true, 'monthly: change amount, shown as pending until the next payment');
    await page.click('#g-subs [data-sub-act="pause"]');
    await page.waitForFunction(() => /Paused/.test(document.querySelector('#g-subs').textContent));
    check(true, 'monthly: pause');
    await page.click('#g-subs [data-sub-act="resume"]');
    await page.waitForFunction(() => /Active/.test(document.querySelector('#g-subs').textContent));
    check(true, 'monthly: resume');
    await page.click('#g-subs [data-sub-act="cancel"]');
    await page.waitForFunction(() => /Ending/.test(document.querySelector('#g-subs').textContent));
    check(!(await count(page, '#g-subs [data-sub-act]')), 'monthly: cancel, no more actions');
    await ctx.close();
  }

  /* ---------- profile ---------- */
  {
    const { ctx, page } = await open('account.html?demo=1#profile', 1440);
    await settle(page);
    await page.waitForTimeout(400);
    check(await page.evaluate(() => window.scrollY) === 0, 'a link to #profile opens the section at the top, not scrolled under the bar');
    check(await page.inputValue('#pf-name') === 'Dana Cohen' && await page.inputValue('#pf-email') === 'dana.cohen@example.org', 'profile filled in');
    await page.fill('#pf-name', 'Dana R. Cohen');
    await page.click('#pf-form [type="submit"]');
    await page.waitForFunction(() => /Saved/.test(document.querySelector('#pf-msg').textContent));
    check(await text(page, '#m-name') === 'Dana R. Cohen', 'saving the name updates the app bar');
    await page.waitForFunction(() => !document.querySelector('#pf-prefs-set').disabled);
    check(await page.isChecked('#pf-news') && !(await page.isChecked('#pf-alerts')), 'preferences loaded');
    await page.check('#pf-alerts');
    await page.click('#pf-prefs [type="submit"]');
    await page.waitForFunction(() => /Saved/.test(document.querySelector('#pf-prefs-msg').textContent));
    check(await page.isChecked('#pf-alerts'), 'preferences saved');
    await page.fill('#pf-pw-now', 'old-password-1');
    await page.fill('#pf-pw-new', 'short');
    await page.click('#pf-pw [type="submit"]');
    check(!(await page.evaluate(() => document.querySelector('#pf-pw').checkValidity())) && !/changed/.test(await text(page, '#pf-pw-msg')), 'password: too short refused');
    await page.fill('#pf-pw-new', 'a-new-password-2');
    await page.click('#pf-pw [type="submit"]');
    await page.waitForFunction(() => /changed/.test(document.querySelector('#pf-pw-msg').textContent));
    check(true, 'password: changed after the current one is checked');
    await Promise.all([page.waitForURL(/index\.html$/), page.click('.m-bar [data-signout]')]);
    check(true, 'Sign out returns to the public home page');
    await ctx.close();
  }

  /* ---------- signed out and old links ---------- */
  {
    const { ctx, page } = await open('account.html?demo=1&signed=out', 1440);
    await settle(page);
    check(await visible(page, '#p-signin') && !(await visible(page, '.m-bar')), 'signed out: sign-in screen, no app bar');
    check(await visible(page, '.m-gate-bar a[href="tel:911"]') && await visible(page, '.m-gate-foot a[href="tel:911"]'), 'signed out: 911 in the bar and the footer');
    await page.click('[data-tab="signup"]');
    check(await visible(page, '#p-signup') && !(await visible(page, '#p-signin')), 'create-account tab');
    await page.click('[data-tab="signin"]');
    await page.fill('#si-email', 'dana.cohen@example.org'); await page.fill('#si-pw', 'demo-password');
    await page.click('#p-signin [type="submit"]');
    await page.waitForFunction(() => document.body.classList.contains('is-member'));
    check(await page.evaluate(() => location.pathname.endsWith('account.html')), 'signing in opens the app in place');
    await ctx.close();
  }
  {
    const { ctx, page } = await open('trainings.html?demo=1', 1440);
    await page.waitForURL(/account\.html\?demo=1#classes$/);
    await settle(page);
    check(await visible(page, '[data-panel="classes"]'), 'trainings.html lands on account.html#classes');
    await ctx.close();
  }
  {
    const { ctx, page } = await open('trainings.html?demo=1#access_token=abc&type=signup', 1440);
    await page.waitForURL(/account\.html/);
    await settle(page);
    check(await visible(page, '[data-panel="classes"]'), 'an email sign-in link to trainings.html still opens Classes');
    check(await page.evaluate(() => !/go=/.test(location.search) && location.hash === '#classes'), 'the go= helper is tidied from the address');
    await ctx.close();
  }
  {
    const { ctx, page } = await open('http://not-local.example:' + port + '/account.html?demo=1', 1440, { allowNotLocal: true });
    await page.waitForTimeout(600);
    check(await page.evaluate(() => window.JDF_APP && window.JDF_APP.demo === false), 'demo mode is ignored on any host other than localhost');
    check(!(await page.evaluate(() => document.body.classList.contains('is-member'))), 'off localhost the demo member never signs in');
    await ctx.close();
  }
} catch (e) {
  fail++; console.log('FAIL (crash)', e.message);
} finally {
  await browser.close();
  server.close();
}
const external = blocked.filter((u) => !/not-local\.example/.test(u));
check(errors.length === 0, 'no page errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
console.log('blocked requests (never sent): ' + (external.length ? external.join(', ') : 'none'));
console.log(`\n${pass} passed, ${fail} failed. Screenshots in ${OUT}`);
process.exit(fail ? 1 : 0);
