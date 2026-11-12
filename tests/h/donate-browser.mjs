// Lane H, opt-in: the real donate.html and js/donate.js in headless Chrome, against a throwaway local server.
// Run: node tests/h/donate-browser.mjs        (skips itself if no Chrome or Edge is found; CHROME_PATH overrides)
//
// The local server serves the site files and a stand-in GET /api/donation-settings; every other /api call
// answers 503. Chrome may resolve no host but 127.0.0.1, so nothing reaches Square, Supabase or anything live.
// The served copy of donate.html gets one extra script that reads the page's fallback link and fund list after
// load; the file on disk is not changed. The Chrome profile folder is temporary and deleted afterwards.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BUILT_IN = 'https://checkout.square.site/merchant/MLJ5PH61AXA6B/checkout/ELKW6BQBBVY4ELAI3QT67YUJ';
const STAFF_LINK = 'https://checkout.square.site/merchant/MLJ5PH61AXA6B/checkout/STAFFLINK123';

const chrome = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find((p) => p && fs.existsSync(p));
if (!chrome) { console.log('skipped: no Chrome or Edge found (set CHROME_PATH)'); process.exit(0); }

const settingsBody = (extra) => Object.assign({
  ok: true, source: 'database',
  // Deliberately out of order and with a switched-off fund: the page must still list active ones by sort.
  funds: [
    { slug: 'k9', label: 'K-9 explosive detection', sort: 40 },
    { slug: 'general', label: 'Where it is needed most', sort: 10 },
    { slug: 'bike', label: 'Bicycle ambassadors', sort: 30, active: false },
    { slug: 'patrol', label: 'Patrol hours on the street', sort: 20 },
    { slug: 'founders', label: 'Founders Club', sort: 80 },
  ],
  levels: [{ slug: 'friend', name: 'Friend', min: 180, items: 'Sticker and thank-you card', shirt: false }],
  limits: { min: 1, max: 50000 }, monthlyEnabled: true, founders: { total: 20, taken: 3, open: 17, minimum: 3600 },
}, extra);

const SCENARIOS = [
  { name: 'staff link set', settings: { status: 200, body: settingsBody({ hosted_checkout_url: STAFF_LINK }) }, checkout: STAFF_LINK, funds: 'general,patrol,k9' },
  { name: 'settings endpoint down', settings: { status: 500, body: { ok: false } }, checkout: BUILT_IN, funds: 'general' },
  { name: 'no staff link', settings: { status: 200, body: settingsBody({ hosted_checkout_url: null }) }, checkout: BUILT_IN, funds: 'general,patrol,k9' },
  { name: 'link not on Square', settings: { status: 200, body: settingsBody({ hosted_checkout_url: 'https://evil.example/pay' }) }, checkout: BUILT_IN, funds: 'general,patrol,k9' },
];

const PROBE = '<script>setTimeout(function () { var d = window.__JDF_TEST__ && window.__JDF_TEST__.donate; var s = document.getElementById("g-fund");' +
  ' document.documentElement.setAttribute("data-h-checkout", d ? d.checkoutUrl() : "none");' +
  ' document.documentElement.setAttribute("data-h-funds", s ? Array.prototype.map.call(s.options, function (o) { return o.value; }).join(",") : "none"); }, 2500);</script>';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.json': 'application/json', '.webp': 'image/webp' };

function serve(scenario) {
  return http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/api/donation-settings') {
      res.writeHead(scenario.settings.status, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(scenario.settings.body));
    }
    if (url.pathname.startsWith('/api/')) { res.writeHead(503, { 'content-type': 'application/json' }); return res.end('{"ok":false}'); }
    const file = path.resolve(root, '.' + decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile() || /[\\/]\.env/.test(file)) { res.writeHead(404); return res.end(); }
    let body = fs.readFileSync(file);
    if (url.pathname === '/donate.html') {
      body = body.toString('utf8')
        .replace('<script src="js/donate.js"></script>', '<script>window.__JDF_TEST__ = {};</script><script src="js/donate.js"></script>')
        .replace('</body>', PROBE + '</body>');
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(body);
  });
}

function runChrome(url, profile) {
  return new Promise((resolve) => {
    const args = ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--user-data-dir=' + profile,
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--virtual-time-budget=8000', '--dump-dom', url];
    const p = spawn(chrome, args, { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    const timer = setTimeout(() => { try { process.kill(p.pid); } catch (e) { /* already gone */ } }, 60000); // only our own child
    p.on('close', () => { clearTimeout(timer); resolve(out); });
  });
}

let fail = 0;
for (const sc of SCENARIOS) {
  const server = serve(sc);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'jdf-h-chrome-'));
  try {
    const dom = await runChrome('http://127.0.0.1:' + server.address().port + '/donate.html', profile);
    const checkout = (/data-h-checkout="([^"]*)"/.exec(dom) || [])[1];
    const funds = (/data-h-funds="([^"]*)"/.exec(dom) || [])[1];
    const ok = checkout === sc.checkout && funds === sc.funds;
    if (!ok) fail++;
    console.log((ok ? 'PASS ' : 'FAIL ') + sc.name + ': fallback link ' + (checkout === STAFF_LINK ? 'staff link' : checkout === BUILT_IN ? 'built-in link' : JSON.stringify(checkout)) + '; funds ' + JSON.stringify(funds));
  } finally {
    await new Promise((r) => server.close(r));
    for (let i = 0; i < 10; i++) { try { fs.rmSync(profile, { recursive: true, force: true }); break; } catch (e) { await new Promise((r) => setTimeout(r, 300)); } }
  }
}
console.log(fail ? fail + ' failed' : 'all ' + SCENARIOS.length + ' passed');
process.exit(fail ? 1 : 0);
