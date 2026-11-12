// Lane U: phone performance on a throttled connection (Lighthouse "slow 4G" shape: 1.6 Mbps, 150 ms RTT, 4x CPU slowdown), Chrome performance APIs only,
// no external service. External hosts (Google Fonts, Square) are blocked so numbers are repeatable and cover our own files only.
// Run: node perf.mjs [root-of-site]   Prints median of 5 runs for Home and Donate: LCP, CLS, total weight, requests.
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url'; import { createRequire } from 'node:module';
const require = createRequire(import.meta.url); const root = path.resolve(process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')); const { chromium } = require('playwright');
const api = require(path.join(root, 'api/donation-settings.js')); const view = api.publicView({ settings: api.DEFAULTS.settings, funds: api.DEFAULTS.funds, levels: api.DEFAULTS.levels, presets: api.DEFAULTS.presets, foundersTaken: 6 });
const T = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml' };
const srv = http.createServer((q, r) => { const u = new URL(q.url, 'http://x'); if (u.pathname === '/api/donation-settings') { r.setHeader('content-type', 'application/json'); return r.end(JSON.stringify(view)); } if (u.pathname.startsWith('/api/')) { r.statusCode = 404; return r.end('{}'); } const f = path.join(root, u.pathname === '/' ? 'index.html' : u.pathname); if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.statusCode = 404; return r.end(); } r.setHeader('content-type', T[path.extname(f)] || 'text/plain'); r.end(fs.readFileSync(f)); }).listen(0);
const base = `http://localhost:${srv.address().port}`; const med = (a) => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)];
const b = await chromium.launch({ channel: 'chrome' }); const res = {};
for (const page of ['/index.html', '/donate.html']) {
  const runs = [];
  for (let i = 0; i < 5; i++) {
    const c = await b.newContext({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true }); await c.route(/^https?:\/\/(?!localhost)/, (r) => r.abort());
    const p = await c.newPage(); const cdp = await c.newCDPSession(p);
    await cdp.send('Network.enable'); await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 }); await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    let bytes = 0; cdp.on('Network.loadingFinished', (e) => { bytes += e.encodedDataLength; });
    await p.addInitScript(() => { window.__m = { lcp: 0, cls: 0 }; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__m.lcp = e.startTime; }).observe({ type: 'largest-contentful-paint', buffered: true }); new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__m.cls += e.value; }).observe({ type: 'layout-shift', buffered: true }); });
    await p.goto(base + page, { waitUntil: 'load' }); await p.waitForTimeout(2500);
    // scroll like a reader for a moment so lazy images and reveals load, then re-read CLS
    await p.evaluate(async () => { for (let y = 0; y < 3000; y += 300) { scrollTo(0, y); await new Promise((r) => setTimeout(r, 120)); } });
    await p.waitForTimeout(800);
    const m = await p.evaluate(() => { const n = performance.getEntriesByType('navigation')[0]; return { ...window.__m, fcp: (performance.getEntriesByName('first-contentful-paint')[0] || {}).startTime || 0, dcl: n.domContentLoadedEventEnd, reqs: performance.getEntriesByType('resource').length + 1 }; });
    runs.push({ ...m, kb: bytes / 1024 }); await c.close();
  }
  res[page] = { lcp_ms: Math.round(med(runs.map((r) => r.lcp))), fcp_ms: Math.round(med(runs.map((r) => r.fcp))), cls: +med(runs.map((r) => r.cls)).toFixed(3), weight_kb: Math.round(med(runs.map((r) => r.kb))), requests: med(runs.map((r) => r.reqs)) };
}
await b.close(); srv.close(); console.log(JSON.stringify(res, null, 1));
