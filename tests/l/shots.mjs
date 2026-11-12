// Screenshots every giving page at 1440 and 390 with system Chrome. Usage: node tests/l/shots.mjs <outDir> [page,...]
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const out = process.argv[2] || '/tmp/jdf-l-shots';
const pages = (process.argv[3] || 'donate,donate-step3,thank-you,merch,founders,404').split(',');
fs.mkdirSync(out, { recursive: true });
const srv = spawn('python3', ['-m', 'http.server', '8765'], { stdio: 'ignore' });
await new Promise(r => setTimeout(r, 800));
const b = await chromium.launch({ channel: 'chrome' });
for (const w of [1440, 390]) {
  const ctx = await b.newContext({ viewport: { width: w, height: w > 600 ? 900 : 844 }, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  await p.route(/googleapis|gstatic|squarecdn|squareup/, r => r.abort());
  await p.route(/api\/square-pay/, r => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, status: 'paid', amount: 180, frequency: 'once', fund: 'Where it is needed most' }) }));
  await p.route(/api\/donation-settings/, r => r.abort());
  for (const name of pages) {
    const file = name === 'donate-step3' ? 'donate' : name;
    await p.goto(`http://localhost:8765/${file}.html${name === 'thank-you' ? '?t=' + 'a'.repeat(24) : ''}`, { waitUntil: 'load' });
    await p.waitForTimeout(600);
    if (name === 'donate-step3') {
      await p.click('[data-next="2"]');
      await p.fill('#g-first', 'Test'); await p.fill('#g-last', 'Donor'); await p.fill('#g-email', 'test@example.com');
      await p.click('[data-next="3"]'); await p.waitForTimeout(500);
    }
    // reveal scroll-triggered content
    await p.evaluate(async () => { for (let y = 0; y < document.body.scrollHeight; y += 500) { scrollTo(0, y); await new Promise(r => setTimeout(r, 60)); } scrollTo(0, 0); document.querySelectorAll('[data-reveal],[data-inview],[data-stagger],.f-wall').forEach(e => e.classList.add('is-in')); });
    await p.waitForTimeout(400);
    await p.screenshot({ path: `${out}/${name}-${w}.png`, fullPage: true });
    const over = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    if (over > 0) console.log('HORIZONTAL OVERFLOW', name, w, over);
  }
  await ctx.close();
}
await b.close(); srv.kill();
