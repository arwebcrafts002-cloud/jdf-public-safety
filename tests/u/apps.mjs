// Lane U: member app and staff app on phones (demo mode). Needs tests/n/demo-server.mjs running on $DEMO_PORT (default 4781).
// Run: node apps.mjs [--shots dir]. Prints overflow / tap-target / input problems for every view and screen.
import path from 'node:path'; import fs from 'node:fs'; import { fileURLToPath } from 'node:url'; import { createRequire } from 'node:module';
const require = createRequire(import.meta.url); const { chromium } = require('playwright');
const port = process.env.DEMO_PORT || 4781; const base = `http://localhost:${port}`;
const si = process.argv.indexOf('--shots'); const shots = si > 0 ? process.argv[si + 1] : null; if (shots) fs.mkdirSync(shots, { recursive: true });
const DEV = { 'iPhone SE': [375, 667, 2], 'Pixel 7': [412, 915, 2.625], iPad: [820, 1180, 2] };
const probe = () => {
  const vw = innerWidth; const o = { hscroll: document.documentElement.scrollWidth - vw, over: [], small: [], inputs: [] };
  const vis = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const sel = (e) => e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\s+/).slice(0, 2).join('.') : '');
  const inScroller = (e) => { for (let p = e.parentElement; p; p = p.parentElement) { const s = getComputedStyle(p); if (/(auto|scroll)/.test(s.overflowX) && p.getBoundingClientRect().right <= vw + 1) return true; } return false; };
  for (const e of document.querySelectorAll('body *')) {
    if (!vis(e) || e.closest('.skip, .skip-link')) continue; const r = e.getBoundingClientRect(); const cs = getComputedStyle(e);
    if ((r.right > vw + 1 || r.left < -1) && !inScroller(e) && cs.position !== 'fixed' && o.over.length < 8) o.over.push(sel(e) + ' ' + Math.round(r.left) + '..' + Math.round(r.right));
    if (e.matches('a[href], button, select, input:not([type=hidden]), textarea, summary, [role=tab]') && !(e.matches('a') && cs.display === 'inline' && !e.className) && !(e.matches('input[type=checkbox],input[type=radio]') && e.closest('label'))) {
      if (r.height < 43.5 || r.width < 43.5) o.small.push(sel(e) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height) + ' "' + (e.textContent || '').trim().slice(0, 14) + '"');
    }
    if (e.matches('input:not([type=hidden]):not([type=checkbox]):not([type=radio]), select, textarea') && parseFloat(cs.fontSize) < 16) o.inputs.push(sel(e) + ' ' + cs.fontSize);
  }
  const fx = [...document.querySelectorAll('body *')].filter((e) => getComputedStyle(e).position === 'fixed' && vis(e) && e.getBoundingClientRect().height > 0).map((e) => sel(e) + ' b' + Math.round(e.getBoundingClientRect().bottom)); o.fixed = fx; return o;
};
const b = await chromium.launch({ channel: 'chrome' });
const staff = ['dashboard', 'people', 'donations', 'classes', 'approvals', 'messages', 'email', 'settings'];
const member = ['', '#giving', '#classes', '#profile'];
for (const [dn, [w, h, d]] of Object.entries(DEV)) {
  const c = await b.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: d, isMobile: w < 800, hasTouch: true }); await c.route(/^https?:\/\/(?!localhost)/, (r) => r.abort());
  console.log('\n=== ' + dn);
  for (const [name, url] of [...staff.map((v) => ['staff ' + v, `/admin.html?demo=1#${v}`]), ['member home', '/account.html?demo=1'], ...member.slice(1).map((v) => ['member ' + v, `/account.html?demo=1${v}`])]) {
    const p = await c.newPage(); await p.goto(base + url); await p.waitForTimeout(1200);
    const r = await p.evaluate(probe); console.log(name.padEnd(18), 'hscroll', r.hscroll, 'over', r.over.length, 'small', r.small.length, 'inputs<16', r.inputs.length, 'fixed', JSON.stringify(r.fixed));
    if (process.env.V) { console.log('   over:', r.over.join(' | ')); console.log('   small:', r.small.slice(0, 14).join(' | ')); console.log('   inputs:', r.inputs.slice(0, 5).join(' | ')); }
    if (shots && dn === 'iPhone SE') await p.screenshot({ path: path.join(shots, name.replace(/\W+/g, '-') + '.png') });
    await p.close();
  }
  await c.close();
}
await b.close();
