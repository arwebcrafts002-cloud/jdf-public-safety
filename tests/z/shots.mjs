// Lane Z: screenshots of the white-background pass at 1440 and 390.
//   PLAYWRIGHT_CORE=/path/to/playwright-core node tests/z/shots.mjs [--out docs/lanes/white-shots]
// Public pages, the staff dashboard and member home in demo mode (local stand-in server, invented data),
// the receipt PDF page 1 (macOS `sips`, skipped elsewhere) and the receipt email (merge tags filled with samples).
import fs from 'node:fs'; import path from 'node:path'; import { spawn, spawnSync } from 'node:child_process'; import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const i = process.argv.indexOf('--out');
const OUT = path.resolve(i > 0 ? process.argv[i + 1] : 'docs/lanes/white-shots'); fs.mkdirSync(OUT, { recursive: true });
const PORT = 8790 + Math.floor(Math.random() * 90);
const srv = spawn(process.execPath, ['tests/n/demo-server.mjs', String(PORT)], { stdio: 'ignore' });
await new Promise(r => setTimeout(r, 2000));
const base = `http://127.0.0.1:${PORT}`;
const browser = await pw.chromium.launch();
const PAGES = [['home', 'index.html'], ['about', 'about.html'], ['donate', 'donate.html'], ['founders', 'founders.html'], ['report-concern', 'report-concern.html'],
  ['staff-dashboard', 'admin.html?demo=1'], ['member-home', 'account.html?demo=1']];
for (const w of [1440, 390]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: w > 800 ? 900 : 844 }, reducedMotion: 'reduce' });
  await ctx.route('**/*', r => new URL(r.request().url()).hostname === '127.0.0.1' ? r.continue() : r.abort());
  const page = await ctx.newPage();
  for (const [name, u] of PAGES) {
    await page.goto(`${base}/${u}`); await page.waitForTimeout(1200);
    await page.evaluate(async () => { for (let y = 0; y < document.body.scrollHeight; y += 600) { scrollTo(0, y); await new Promise(r => setTimeout(r, 40)); } scrollTo(0, 0); });
    await page.waitForTimeout(300);
    const over = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
    console.log(name, w, over ? 'HORIZONTAL OVERFLOW' : 'ok');
    await page.screenshot({ path: `${OUT}/${name}-${w}.png`, fullPage: true });
  }
  let html = fs.readFileSync('emails/donation-receipt.html', 'utf8');
  const tags = { receipt_id: 'JDF-AAAAAAAA', first_name: 'Dana', amount: '$360.00', date: 'November 12, 2026' };
  html = html.replaceAll('https://www.lajdf.com', base).replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => tags[k] || 'Sample');
  await page.setContent(html, { waitUntil: 'load' }).catch(() => {}); await page.waitForTimeout(500);
  await page.screenshot({ path: `${OUT}/receipt-email-${w}.png`, fullPage: true });
  await ctx.close();
}
await browser.close(); srv.kill();
// receipt PDF page 1
const R = require('../../api/_lib/receipt-pdf.js'); const S = require('../../api/_lib/statement.js');
const pdf = path.join(OUT, 'receipt-pdf.pdf');
fs.writeFileSync(pdf, R.buildReceiptPdf({ receipt_date: 'November 13, 2026', payment_method: 'Visa ending 4242', full_name: 'Dana Cohen (SAMPLE)', donor_email: 'dana@example.org', donor_phone: '(310) 555-0100',
  donor_address: '123 Sample Street, Los Angeles, CA 90035', fund: 'Where it is needed most', receipt_id: 'JDF-AAAAAAAA', date: 'November 12, 2026', amount: '$360.00', frequency: 'One-time gift', goods_statement: S.NO_GOODS }));
const r = spawnSync('sips', ['-s', 'format', 'png', pdf, '--out', path.join(OUT, 'receipt-pdf-page1.png')]);
if (r.status === 0) fs.unlinkSync(pdf); else console.log('sips not available: left the PDF for a manual look');
