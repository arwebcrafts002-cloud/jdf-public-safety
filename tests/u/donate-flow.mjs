// Lane U: walks donate steps 1 to 3 on phone sizes (never pays: Square host is blocked, nothing is submitted). Shots to $OUT (default /tmp/u-shots).
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url'; import { createRequire } from 'node:module';
const require = createRequire(import.meta.url); const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { chromium } = require('playwright'); const api = require(path.join(root, 'api/donation-settings.js'));
const view = api.publicView({ settings: api.DEFAULTS.settings, funds: api.DEFAULTS.funds, levels: api.DEFAULTS.levels, presets: api.DEFAULTS.presets, foundersTaken: 6 });
const T = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml' };
const srv = http.createServer((q, r) => { const u = new URL(q.url, 'http://x'); if (u.pathname === '/api/donation-settings') { r.setHeader('content-type', 'application/json'); return r.end(JSON.stringify(view)); } if (u.pathname.startsWith('/api/')) { r.statusCode = 500; return r.end('{}'); } const f = path.join(root, u.pathname === '/' ? 'index.html' : u.pathname); if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.statusCode = 404; return r.end(); } r.setHeader('content-type', T[path.extname(f)] || 'text/plain'); r.end(fs.readFileSync(f)); }).listen(0);
const out = process.env.OUT || '/tmp/u-shots'; fs.mkdirSync(out, { recursive: true });
const DEV = { se: [375, 667, 2], i15: [393, 852, 3], p7: [412, 915, 2.625] };
const b = await chromium.launch({ channel: 'chrome' });
for (const [dn, [w, h, d]] of Object.entries(DEV)) {
  const c = await b.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: d, isMobile: true, hasTouch: true }); await c.route(/^https?:\/\/(?!localhost)/, (r) => r.abort());
  const p = await c.newPage(); await p.goto(`http://localhost:${srv.address().port}/donate.html`); await p.waitForTimeout(1200);
  const info = async (label) => {
    const r = await p.evaluate(() => {
      const vis = (e) => { if (!e) return null; const r = e.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), h: Math.round(r.height) }; };
      const step = [...document.querySelectorAll('[data-pane]')].find((e) => e.getBoundingClientRect().height > 0);
      const btn = step && step.querySelector('.x-btn-give'); const err = document.getElementById('give-error'); const card = document.querySelector('.d-card-box');
      return { vh: innerHeight, scrollY: Math.round(scrollY), btn: vis(btn), err: vis(err), card: vis(card), hscroll: document.documentElement.scrollWidth - innerWidth, fixed: [...document.querySelectorAll('body *')].filter((e) => getComputedStyle(e).position === 'fixed' && e.getBoundingClientRect().height).map((e) => e.className) };
    });
    console.log(dn, label, JSON.stringify(r));
  };
  await p.screenshot({ path: `${out}/donate-${dn}-0-top.png` });
  await p.locator('#give').scrollIntoViewIfNeeded(); await p.waitForTimeout(400); await info('step1'); await p.screenshot({ path: `${out}/donate-${dn}-1.png` });
  await p.locator('[data-next="2"]').first().click(); await p.waitForTimeout(700); await info('step2'); await p.screenshot({ path: `${out}/donate-${dn}-2.png` });
  await p.fill('#g-first', 'Test'); await p.fill('#g-last', 'Person'); await p.fill('#g-email', 'test@example.org');
  await p.locator('[data-next="3"]').first().click(); await p.waitForTimeout(900); await info('step3'); await p.screenshot({ path: `${out}/donate-${dn}-3.png` });
  await c.close();
}
await b.close(); srv.close();
