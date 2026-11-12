// Lane T, opt-in: screenshots of donate, founders, training, merch, account at 1440 and 390 (headless Chrome, local static server,
// stand-in /api/donation-settings with 6 of 20 seats taken). Run: node tests/t/shots.mjs   Output: docs/lanes/giving-shots/
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const api = require('../../api/donation-settings.js');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const chrome = [process.env.CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find((p) => p && fs.existsSync(p));
if (!chrome) { console.log('skipped: no Chrome found'); process.exit(0); }
const view = api.publicView({ settings: api.DEFAULTS.settings, funds: api.DEFAULTS.funds, levels: api.DEFAULTS.levels, presets: api.DEFAULTS.presets, foundersTaken: 6 });
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon' };
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/api/donation-settings') { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify(view)); }
  const f = path.join(root, u.pathname === '/' ? 'index.html' : u.pathname);
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.statusCode = 404; return res.end(); }
  res.setHeader('content-type', TYPES[path.extname(f)] || 'application/octet-stream'); res.end(fs.readFileSync(f));
}).listen(0);
const port = srv.address().port;
const out = path.join(root, 'docs/lanes/giving-shots');
const run = (args) => new Promise((resolve) => {
  const c = spawn(chrome, args, { stdio: 'ignore' });
  const t = setTimeout(() => c.kill(), 45000);
  c.on('exit', (code) => { clearTimeout(t); resolve(code); });
});
for (const p of ['donate', 'founders', 'training', 'merch', 'account']) {
  for (const [n, w, h] of [['1440', 1440, p === 'founders' ? 2400 : 3000], ['390', 390, 4600]]) {
    const code = await run(['--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-sandbox', '--virtual-time-budget=6000', `--window-size=${w},${h}`, `--screenshot=${path.join(out, `${p}-${n}.png`)}`, `http://localhost:${port}/${p}.html`]);
    console.log(p, n, code === 0 ? 'ok' : 'exit ' + code);
  }
}
srv.close();
