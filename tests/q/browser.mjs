// Lane Q, opt-in: real donate.html in headless Chrome against a local server with a stand-in /api/donation-settings.
// Clicks two tiles, checks amount, fund and impact line, and (SHOTS=1) saves screenshots to docs/lanes/donate-shots/.
// Run: node tests/q/browser.mjs      (skips if no Chrome; CHROME_PATH overrides)
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const api = require('../../api/donation-settings.js');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const chrome = [process.env.CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium',
  'C:/Program Files/Google/Chrome/Application/chrome.exe'].find((p) => p && fs.existsSync(p));
if (!chrome) { console.log('skipped: no Chrome found'); process.exit(0); }

const view = api.publicView({ settings: api.DEFAULTS.settings, funds: api.DEFAULTS.funds, levels: api.DEFAULTS.levels, presets: api.DEFAULTS.presets, foundersTaken: 3 });
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon' };
// Click the $618 tile, check; then the $1,800 tile and check; write results on <html> for --dump-dom.
const DRIVER = '<script>setTimeout(function(){var q=function(s){return document.querySelector(s)};var out=[];' +
  'var tile=function(a){return q(\'.x-amt[data-amt="\'+a+\'"]\')};' +
  'var snap=function(n){out.push(n+"|"+q("#g-fund").value+"|"+q(".x-amt[aria-pressed=true] b").textContent+"|"+q("#give-impact").textContent)};' +
  'snap("load");tile(618).click();snap("class");tile(1800).click();snap("truck");' +
  'q("#g-fund").value="k9";q("#g-fund").dispatchEvent(new Event("change"));snap("fundchanged");tile(180).click();snap("patrol");' +
  'tile(18).click();tile(1800).click();' +
  'document.documentElement.setAttribute("data-q",out.join("@@"));document.documentElement.setAttribute("data-n",String(document.querySelectorAll(".x-amt").length));},1500);</script>';

function serve(settingsOk) {
  return http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/api/donation-settings') {
      if (!settingsOk) { res.writeHead(500); return res.end('{"ok":false}'); }
      res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(view));
    }
    if (url.pathname === '/__m.html') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<body style="margin:0;background:#fff"><iframe src="/donate.html" style="width:390px;height:1750px;border:0"></iframe>'); }
    if (url.pathname.startsWith('/api/')) { res.writeHead(503); return res.end('{"ok":false}'); }
    const file = path.resolve(root, '.' + decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile() || /[\\/]\.env/.test(file)) { res.writeHead(404); return res.end(); }
    let body = fs.readFileSync(file);
    if (url.pathname === '/donate.html' && !url.searchParams.has('clean')) body = body.toString('utf8').replace('</body>', DRIVER + '</body>');
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' }); res.end(body);
  });
}
function run(args, profile) {
  return new Promise((resolve) => {
    const p = spawn(chrome, ['--headless=new', '--disable-gpu', '--no-first-run', '--user-data-dir=' + profile,
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--virtual-time-budget=6000', ...args], { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = ''; p.stdout.on('data', (d) => { out += d; });
    const t = setTimeout(() => { try { process.kill(p.pid); } catch (e) { /* gone */ } }, 60000);
    p.on('close', () => { clearTimeout(t); resolve(out); });
  });
}
let fail = 0;
const check = (name, ok, info) => { if (!ok) fail++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : ' :: ' + info)); };
const decode = (s) => s.replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&#39;/g, "'");

for (const live of [true, false]) {
  const server = serve(live);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'jdf-q-chrome-'));
  try {
    const dom = await run(['--dump-dom', base + '/donate.html'], profile);
    const rows = decode((/data-q="([^"]*)"/.exec(dom) || [])[1] || '').split('@@').map((r) => r.split('|'));
    const by = Object.fromEntries(rows.map((r) => [r[0], r]));
    const tag = live ? 'settings up: ' : 'settings down (built-in tiles): ';
    check(tag + 'six tiles', (/data-n="(\d+)"/.exec(dom) || [])[1] === '6', 'tiles');
    if (live) {
      check(tag + 'loads with patrol tile and patrol fund, patrol line', by.load && by.load[1] === 'patrol' && /hours of patrol coverage/.test(by.load[3]) && /about \$90/.test(by.load[3]), by.load);
      check(tag + 'class tile sets fund classes, no patrol text', by.class && by.class[1] === 'classes' && /community class/.test(by.class[3]) && !/patrol/.test(by.class[3]), by.class);
      check(tag + 'truck tile sets fund fuel', by.truck && by.truck[1] === 'fuel' && /fueled and running/.test(by.truck[3]) && !/\$90/.test(by.truck[3]), by.truck);
      check(tag + 'donor can change fund; line follows the fund, not the tile', by.fundchanged && by.fundchanged[1] === 'k9' && /K-9/.test(by.fundchanged[3]) && !/fueled/.test(by.fundchanged[3]), by.fundchanged);
      check(tag + 'back to patrol tile restores patrol line', by.patrol && by.patrol[1] === 'patrol' && /\$90/.test(by.patrol[3]), by.patrol);
    } else {
      check(tag + 'class tile still shows its own sentence (fund stays general if the list did not load)', by.class && /community class|Sponsors/.test(by.class[3]) || by.class && by.class[1] === 'general', by.class);
    }
    if (live && process.env.SHOTS) {
      const out = path.join(root, 'docs/lanes/donate-shots');
      fs.mkdirSync(out, { recursive: true });
      for (const [name, w, h] of [['donate-1440.png', 1440, 1500], ['donate-390.png', 500, 1750]]) {
        await run(['--screenshot=' + path.join(out, name), '--window-size=' + w + ',' + h, '--hide-scrollbars', base + (w === 500 ? '/__m.html' : '/donate.html')], profile);   // Chrome headless will not go below 500px wide, so the phone view is a 390px frame
        console.log('saved ' + name);
      }
    }
  } finally {
    await new Promise((r) => server.close(r));
    for (let i = 0; i < 10; i++) { try { fs.rmSync(profile, { recursive: true, force: true }); break; } catch (e) { await new Promise((r) => setTimeout(r, 300)); } }
  }
}
console.log(fail ? fail + ' failed' : 'all passed');
process.exit(fail ? 1 : 0);
