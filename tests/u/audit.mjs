// Lane U: phone audit. Run: cd tests/u && npm i playwright && node audit.mjs [--out file.json] ; delete node_modules after.
// Local static server + stand-in /api/donation-settings. External hosts are blocked so results are repeatable.
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url'; import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { chromium } = require('playwright');
const api = require(path.join(root, 'api/donation-settings.js'));
const view = api.publicView({ settings: api.DEFAULTS.settings, funds: api.DEFAULTS.funds, levels: api.DEFAULTS.levels, presets: api.DEFAULTS.presets, foundersTaken: 6 });
const T = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.json': 'application/json' };
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/api/donation-settings') { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify(view)); }
  if (u.pathname.startsWith('/api/')) { res.statusCode = 404; return res.end('{}'); }
  const f = path.join(root, u.pathname === '/' ? 'index.html' : u.pathname);
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.statusCode = 404; return res.end(); }
  res.setHeader('content-type', T[path.extname(f)] || 'application/octet-stream'); res.end(fs.readFileSync(f));
}).listen(0);
const base = `http://localhost:${srv.address().port}`;
const DEV = { 'iPhone SE': [375, 667, 2], 'iPhone 15': [393, 852, 3], 'Pixel 7': [412, 915, 2.625], iPad: [820, 1180, 2] };
const only = process.argv.includes('--quick') ? ['iPhone SE'] : Object.keys(DEV);
const pages = fs.readdirSync(root).filter((f) => f.endsWith('.html') && !/^admin-/.test(f)).map((f) => f);
const list = [...pages.map((p) => '/' + p), '/account.html?demo=1', '/admin.html?demo=1'];

const probe = () => {
  const vw = innerWidth, out = { over: [], small: [], inputs: [], fixed: [], h1: null, hscroll: document.documentElement.scrollWidth - vw };
  const vis = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0'; };
  const sel = (e) => e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (e.className && typeof e.className === 'string' ? '.' + e.className.trim().split(/\s+/).slice(0, 2).join('.') : '');
  const scrollAncestor = (e) => { for (let p = e.parentElement; p; p = p.parentElement) { const o = getComputedStyle(p).overflowX; if ((o === 'auto' || o === 'scroll' || o === 'hidden') && p.scrollWidth > 0) { const r = p.getBoundingClientRect(); if (r.right <= vw + 1 && r.left >= -1) return true; } } return false; };
  for (const e of document.querySelectorAll('body *')) {
    if (!vis(e)) continue; const r = e.getBoundingClientRect(); const cs = getComputedStyle(e);
    if (cs.position === 'fixed' || cs.position === 'sticky') { if (e.matches('header, .site-header') || r.height > 0) out.fixed.push({ s: sel(e), pos: cs.position, top: Math.round(r.top), bottom: Math.round(r.bottom), h: Math.round(r.height), w: Math.round(r.width) }); }
    if ((r.right > vw + 1 || r.left < -1) && !scrollAncestor(e) && cs.position !== 'fixed' && !e.closest('.mobile-nav, .marquee, [aria-hidden="true"], .skip-link, .skip') && r.width < 4000) { if (out.over.length < 8) out.over.push({ s: sel(e), l: Math.round(r.left), r: Math.round(r.right) }); }
    if (e.matches('a[href], button, [role=button], summary, select, input:not([type=hidden]), textarea, label')) {
      if (e.matches('input[type=checkbox], input[type=radio]') && e.closest('label')) continue;
      if (e.matches('a') && e.parentElement && e.parentElement.textContent.trim().length > (e.textContent || '').trim().length + 6 && !e.matches('.btn, [class*=btn], .brand, .nav-911, .top-cta') && !e.closest('nav, .footer-col, .mobile-nav, .x-sticky, .dropdown-menu')) continue; // inline text links inside a sentence are exempt (WCAG 2.5.8)
      if (e.tagName === 'LABEL' && !e.querySelector('input')) continue;
      if (e.closest('.skip-link') ) continue;
      if (r.height < 43.5 || r.width < 43.5) { if (out.small.length < 40) out.small.push({ s: sel(e), w: Math.round(r.width), h: Math.round(r.height), t: (e.textContent || '').trim().slice(0, 18) }); }
    }
    if (e.matches('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=submit]):not([type=button]), select, textarea')) {
      const fs = parseFloat(cs.fontSize); const type = e.type; const n = (e.name || e.id || '').toLowerCase();
      const issues = [];
      if (fs < 16) issues.push('font ' + fs);
      if (/email/.test(n) && type !== 'email') issues.push('type');
      if (/phone|tel|mobile/.test(n) && type !== 'tel') issues.push('type tel');
      if (/amount|custom/.test(n) && !e.getAttribute('inputmode')) issues.push('inputmode');
      if (/^(first|last|full)?_?name$|fname|lname|email|phone|tel|street|address|city|zip|postal|zipcode/.test(n) && !e.getAttribute('autocomplete')) issues.push('autocomplete');
      if (issues.length) out.inputs.push({ s: sel(e), n, issues });
    }
  }
  const h1 = document.querySelector('h1'); if (h1) { const r = h1.getBoundingClientRect(); const lh = parseFloat(getComputedStyle(h1).lineHeight) || parseFloat(getComputedStyle(h1).fontSize) * 1.1; out.h1 = { lines: Math.round(r.height / lh), fs: getComputedStyle(h1).fontSize, w: Math.round(r.width) }; }
  // fixed-element overlaps
  const fx = out.fixed.filter((f) => f.pos === 'fixed'); out.fixedBottom = fx.filter((f) => f.bottom >= innerHeight - 4 && f.top > innerHeight / 2).map((f) => f.s);
  return out;
};
const perf = () => new Promise((res) => { let lcp = 0, cls = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) lcp = e.startTime; }).observe({ type: 'largest-contentful-paint', buffered: true }); new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) cls += e.value; }).observe({ type: 'layout-shift', buffered: true }); setTimeout(() => { const nav = performance.getEntriesByType('navigation')[0]; const rs = performance.getEntriesByType('resource'); res({ lcp: Math.round(lcp), cls: +cls.toFixed(4), kb: Math.round(((nav?.transferSize || 0) + rs.reduce((a, r) => a + (r.transferSize || 0), 0)) / 1024), reqs: rs.length, js: rs.filter((r) => r.initiatorType === 'script').length }); }, 1500); });

const results = {};
const browser = await chromium.launch({ channel: 'chrome' });
for (const dn of only) {
  const [w, h, dpr] = DEV[dn];
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dpr, isMobile: w < 800, hasTouch: true, userAgent: w < 800 ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148' : undefined });
  await ctx.route(/^https?:\/\/(?!localhost)/, (r) => r.abort());
  for (const p of list) {
    const pg = await ctx.newPage();
    try {
      await pg.goto(base + p, { waitUntil: 'load', timeout: 20000 }); await pg.waitForTimeout(900);
      // scroll through to trigger reveals / lazy
      await pg.evaluate(async () => { for (let y = 0; y < document.body.scrollHeight; y += 500) { scrollTo(0, y); await new Promise((r) => setTimeout(r, 40)); } scrollTo(0, 0); });
      await pg.waitForTimeout(300);
      (results[dn] ||= {})[p] = await pg.evaluate(probe);
    } catch (e) { (results[dn] ||= {})[p] = { error: String(e).slice(0, 120) }; }
    await pg.close();
  }
  // perf (Home, Donate) with throttled CPU-less fresh load
  for (const p of ['/index.html', '/donate.html']) {
    const pg = await ctx.newPage(); await pg.addInitScript(`window.__perf = (${perf.toString()})()`); await pg.goto(base + p, { waitUntil: 'load' });
    (results[dn].perf ||= {})[p] = await pg.evaluate(() => window.__perf); await pg.close();
  }
  await ctx.close();
}
await browser.close(); srv.close();
const o = process.argv.indexOf('--out'); if (o > 0) fs.writeFileSync(process.argv[o + 1], JSON.stringify(results, null, 1));
// summary
for (const [dn, pgs] of Object.entries(results)) {
  console.log('\n=== ' + dn);
  for (const [p, r] of Object.entries(pgs)) { if (p === 'perf') { console.log('perf', JSON.stringify(r)); continue; }
    if (r.error) { console.log(p, 'ERROR', r.error); continue; }
    console.log(p.padEnd(26), 'hscroll', r.hscroll, 'over', r.over.length, 'smallTap', r.small.length, 'inputIssues', r.inputs.length, 'h1', r.h1 ? r.h1.lines + 'L ' + r.h1.fs : '-', 'fixedBottom', JSON.stringify(r.fixedBottom)); }
}
