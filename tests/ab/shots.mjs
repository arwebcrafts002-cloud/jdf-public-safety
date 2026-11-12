// Screenshots of donate step 3 (Card, Bank account, cover the fee ticked) into docs/lanes/payment-shots/.
// Run: node tests/ab/shots.mjs   Needs playwright-core (PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core) and a Chromium.
// Local static server only; js/config.js picks the SANDBOX Square ids on localhost. Nothing is paid.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const out = path.join(root, 'docs/lanes/payment-shots');
const pw = await import(pathToFileURL(path.join(process.env.PLAYWRIGHT_CORE || '/tmp/p-pw/node_modules/playwright-core', 'index.mjs')).href).catch(() => createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE || '/tmp/p-pw/node_modules/playwright-core'));
const chromium = pw.chromium || pw.default.chromium;
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  const u = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const f = path.join(root, u === '/' ? 'index.html' : u);
  if (!f.startsWith(root) || u.startsWith('/api/') || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('{}'); }
  res.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
}).listen(0);
await new Promise((r) => server.once('listening', r));
const base = 'http://localhost:' + server.address().port;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 1100 } });
const log = [];
page.on('console', (m) => { if (m.type() === 'error') log.push('console ' + m.text().slice(0, 160)); });
page.on('pageerror', (e) => log.push('pageerror ' + e.message));
await page.goto(base + '/donate.html');
await page.click('.x-amt[data-amt="18"]');
await page.click('[data-pane="1"] [data-next="2"]');
await page.fill('#g-first', 'Dana'); await page.fill('#g-last', 'Cohen'); await page.fill('#g-email', 'dana@example.org');
await page.click('[data-pane="2"] [data-next="3"]');
await page.waitForTimeout(6000);                       // let Square's card field load
const shot = async (name) => { await page.locator('#give').screenshot({ path: path.join(out, name) }); };
await shot('step3-card.png');
await page.check('input[name="pay_method"][value="ach"]', { force: true });
await page.waitForTimeout(500);
await shot('step3-bank-account.png');
await page.check('#g-cover', { force: true });
await page.waitForTimeout(500);
await shot('step3-bank-cover-fee.png');
await page.check('input[name="pay_method"][value="card"]', { force: true });
await page.waitForTimeout(500);
await shot('step3-card-cover-fee.png');
const txt = await page.evaluate(() => ({ btn: document.getElementById('give-submit').textContent, cover: document.getElementById('g-cover-text').textContent, total: document.getElementById('s-total').textContent, fee: document.getElementById('s-fee').textContent, opts: [...document.querySelectorAll('input[name=pay_method]')].map((i) => i.value) }));
console.log(JSON.stringify(txt), log.join('; '));
await page.setViewportSize({ width: 390, height: 900 });
await page.waitForTimeout(400);
await shot('step3-card-cover-fee-390.png');
await browser.close(); server.close();
