// Lane S: screenshots of the calmed pages at 1440 and 390 (local static server, non-local requests blocked).
//   PLAYWRIGHT_CORE=... CHROMIUM=... node tests/s/shots.mjs [--out dir]
import fs from 'node:fs'; import path from 'node:path'; import { createRequire } from 'node:module';
import { serve } from '../o/serve.mjs';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const i = process.argv.indexOf('--out');
const OUT = path.resolve(i > 0 ? process.argv[i + 1] : 'docs/lanes/calm-shots'); fs.mkdirSync(OUT, { recursive: true });
const PAGES = ['index', 'about', 'programs', 'report-concern', 'contact', 'community-network', 'support', '404'];
const { server, port } = await serve(0);
const browser = await pw.chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
for (const w of [1440, 390]) for (const name of PAGES) {
  const ctx = await browser.newContext({ viewport: { width: w, height: w > 800 ? 900 : 844 }, reducedMotion: 'reduce' });
  await ctx.route('**/*', r => ['127.0.0.1', 'fonts.googleapis.com', 'fonts.gstatic.com'].includes(new URL(r.request().url()).hostname) ? r.continue() : r.abort());
  const page = await ctx.newPage(); await page.goto(`http://127.0.0.1:${port}/${name}.html`); await page.waitForTimeout(500);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
  const h = await page.evaluate(() => document.documentElement.scrollHeight);
  await page.screenshot({ path: `${OUT}/${name}-${w}.png`, fullPage: true });
  console.log(name, w, 'height', h, overflow ? 'HORIZONTAL OVERFLOW' : 'ok');
  await ctx.close();
}
await browser.close(); server.close();
