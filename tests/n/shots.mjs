// Lane N: screenshots of every staff view at 1440 and 390 wide, against the local demo server (invented data only).
//   node tests/n/shots.mjs [outDir]       default outDir: a temp folder; the committed set lives in docs/lanes/staff-shots/
// Needs Playwright. It is not a dependency of the site; set PLAYWRIGHT_PATH to the folder that holds the module
// (default: the copy next to the casesdaily project on this machine).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { start } from './demo-server.mjs';

const PW = process.env.PLAYWRIGHT_PATH || '/Users/stepaheadaba/projects/ai-assistant/casesdaily/node_modules/playwright';
const { chromium } = createRequire(import.meta.url)(PW);
const out = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'staff-shots-'));
fs.mkdirSync(out, { recursive: true });

const srv = await start(0);
const W = srv.world.D;
const donor = W.donors[0].email;
const VIEWS = [
  ['dashboard', '#dashboard'],
  ['people', '#people'],
  ['people-filtered', '#people?tag=Monthly%20donor&sort=monthly&dir=desc'],
  ['profile', '#people/' + encodeURIComponent(donor)],
  ['email-preview', '#people/' + encodeURIComponent(donor), async (page) => { await page.waitForSelector('[data-open-email]'); await page.click('[data-open-email]'); await page.waitForSelector('#preview iframe'); await page.waitForTimeout(400); }],
  ['donations', '#donations'],
  ['founders', '#donations/founders'],
  ['classes', '#classes'],
  ['approvals', '#approvals'],
  ['messages', '#messages', async (page) => { await page.waitForSelector('tr[data-key]'); await page.click('tr[data-key^="contact:"]'); await page.waitForSelector('#rd-read'); }],
  ['email', '#email'],
  ['settings', '#settings'],
];
const problems = [];
// Use the browser that is already on this machine (CHROME_PATH overrides), not a download.
const guess = path.join(os.homedir(), 'Library/Caches/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-mac-arm64/chrome-headless-shell');
const exe = process.env.CHROME_PATH || (fs.existsSync(guess) ? guess : undefined);
const browser = await chromium.launch(exe ? { executablePath: exe } : {});
for (const [w, h] of [[1440, 900], [390, 844]]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
  for (const [name, hash, act] of VIEWS) {
    const page = await ctx.newPage();
    page.on('pageerror', (e) => problems.push(w + ' ' + name + ' pageerror: ' + e.message));
    page.on('console', (m) => { if (m.type() === 'error') problems.push(w + ' ' + name + ' console: ' + m.text().slice(0, 200)); });
    await page.goto(srv.url + '/admin.html?demo=1' + hash, { waitUntil: 'load' });
    await page.waitForSelector('#app:not([hidden])', { timeout: 8000 });
    await page.waitForTimeout(700);
    if (act) await act(page);
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(out, name + '-' + w + '.png'), fullPage: name !== 'email-preview' });
    await page.close();
  }
  await ctx.close();
}
await browser.close();
await srv.close();
console.log(out);
if (problems.length) { console.log('PROBLEMS\n' + problems.join('\n')); process.exitCode = 1; }
