// Lane U: behaviour checks on phone sizes: menu, scroll lock, sticky bar vs Ask us, overlap. Run: node behavior.mjs (needs playwright). Exit 1 on failure.
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url'; import { createRequire } from 'node:module';
const require = createRequire(import.meta.url); const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'); const { chromium } = require('playwright');
const T = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg' };
const srv = http.createServer((q, r) => { const u = new URL(q.url, 'http://x'); const f = path.join(root, u.pathname === '/' ? 'index.html' : u.pathname); if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.statusCode = 404; return r.end(); } r.setHeader('content-type', T[path.extname(f)] || 'text/plain'); r.end(fs.readFileSync(f)); }).listen(0);
const base = `http://localhost:${srv.address().port}`; let fail = 0; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fail++; };
const b = await chromium.launch({ channel: 'chrome' });
for (const [dn, w, h] of [['iPhone SE', 375, 667], ['iPhone 15', 393, 852], ['Pixel 7', 412, 915]]) {
  const c = await b.newContext({ viewport: { width: w, height: h }, isMobile: true, hasTouch: true }); await c.route(/^https?:\/\/(?!localhost)/, (r) => r.abort());
  const p = await c.newPage(); await p.goto(base + '/about.html'); await p.waitForTimeout(800);
  // header stays on screen after scrolling
  await p.evaluate(() => scrollTo({ top: 1500, behavior: 'instant' })); await p.waitForTimeout(500);
  ok(await p.evaluate(() => Math.round(document.querySelector('.site-header').getBoundingClientRect().top)) === 0, `${dn}: header stays at the top while scrolling`);
  // bottom: exactly one fixed element near the bottom while the bar shows
  const fixedBottom = await p.evaluate(() => [...document.querySelectorAll('body *')].filter((e) => { const s = getComputedStyle(e); const r = e.getBoundingClientRect(); return s.position === 'fixed' && s.visibility !== 'hidden' && s.opacity !== '0' && r.height > 0 && r.top > innerHeight / 2 && !e.closest('.mobile-nav'); }).map((e) => e.className));
  ok(fixedBottom.length === 1 && /x-sticky/.test(fixedBottom[0]), `${dn}: one fixed bottom element while the bar shows (${fixedBottom.join(',')})`);
  // Ask us in the bar opens the widget; the bar items fit in the bar
  const fit = await p.evaluate(() => [...document.querySelectorAll('.x-sticky > *')].every((a) => a.scrollWidth <= a.clientWidth + 1 && a.getBoundingClientRect().height >= 44));
  ok(fit, `${dn}: bar items fit and are 44px tall`);
  await p.click('.x-sticky .s-ask'); await p.waitForTimeout(400);
  ok(await p.evaluate(() => !document.querySelector('.w-panel').hidden), `${dn}: Ask us in the bar opens the help panel`);
  const pan = await p.evaluate(() => { const r = document.querySelector('.w-panel').getBoundingClientRect(); return [r.left, r.right, r.top, r.bottom]; });
  ok(pan[0] >= 0 && pan[1] <= w && pan[2] >= 0 && pan[3] <= h, `${dn}: help panel is fully on screen ${pan.map(Math.round)}`);
  await p.keyboard.press('Escape'); await p.evaluate(() => scrollTo({ top: 0, behavior: 'instant' })); await p.waitForTimeout(600);
  // top of page: bar hidden, chip shows
  ok(await p.evaluate(() => { const r = document.querySelector('.x-sticky').getBoundingClientRect(); return r.top >= innerHeight - 1; }), `${dn}: bar is off screen at the top of the page`);
  // menu
  await p.click('.hamburger'); await p.waitForTimeout(400);
  const m = await p.evaluate(() => ({ lock: getComputedStyle(document.documentElement).overflowY, first: document.querySelector('.mobile-nav').firstElementChild.textContent.trim(), exp: document.querySelector('.hamburger').getAttribute('aria-expanded'), cta: (() => { const r = document.querySelector('.mobile-nav-cta').getBoundingClientRect(); return [r.top, r.bottom]; })(), nav: (() => { const r = document.querySelector('.mobile-nav').getBoundingClientRect(); return [r.top, r.bottom]; })(), fixed: [...document.querySelectorAll('.x-sticky,.w-root')].map((e) => getComputedStyle(e).display) }));
  ok(m.lock === 'hidden', `${dn}: page scroll locked behind the menu (${m.lock})`); ok(/911/.test(m.first), `${dn}: 911 is the first menu item`); ok(m.exp === 'true', `${dn}: aria-expanded true`);
  ok(m.cta[1] <= h + 1, `${dn}: Donate and Sign in visible without scrolling the menu (cta bottom ${Math.round(m.cta[1])} of ${h})`); ok(m.fixed.every((d) => d === 'none'), `${dn}: bar and chip hidden while menu is open`);
  await p.mouse.click(w / 2, h - 5); // dimmed page area is covered by menu; close via Escape
  await p.keyboard.press('Escape'); await p.waitForTimeout(300);
  ok(await p.evaluate(() => getComputedStyle(document.documentElement).overflowY !== 'hidden' && !document.querySelector('.mobile-nav').classList.contains('open')), `${dn}: Escape closes the menu and unlocks scroll`);
  await p.click('.hamburger'); await p.click('.mobile-nav-group a >> nth=1'); await p.waitForLoadState(); await p.waitForTimeout(500);
  ok(await p.evaluate(() => getComputedStyle(document.documentElement).overflowY !== 'hidden'), `${dn}: following a menu link leaves no scroll lock`);
  // donate: no bar, nothing fixed at the bottom, button reachable
  const d = await c.newPage(); await d.goto(base + '/donate.html'); await d.waitForTimeout(900);
  ok((await d.evaluate(() => [...document.querySelectorAll('.x-sticky')].length)) === 0, `${dn}: donate page has no bottom bar`);
  ok(await d.evaluate(() => !!document.querySelector('.w-root')) , `${dn}: donate keeps the Ask us chip only`);
  await d.locator('#give').scrollIntoViewIfNeeded(); await d.waitForTimeout(400);
  ok(await d.evaluate(() => { const r = document.querySelector('.x-pane.is-on .x-btn-give').getBoundingClientRect(); return r.bottom <= innerHeight && r.top >= 0; }), `${dn}: Continue button on screen in step 1`);
  const hide = await d.evaluate(() => getComputedStyle(document.querySelector('.w-root')).display); ok(hide === 'none', `${dn}: Ask us chip hidden while the donate form is on screen`);
  await c.close();
}
await b.close(); srv.close(); console.log(fail ? `\n${fail} FAILED` : '\nall behaviour checks passed'); process.exit(fail ? 1 : 0);
