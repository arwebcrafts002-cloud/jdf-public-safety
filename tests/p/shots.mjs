// Lane P: screenshots + behaviour checks of the shared header/footer on a local static server.
//   PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core CHROMIUM="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" node tests/p/shots.mjs [--out dir]
// Non-local requests (other than Google Fonts) are blocked.
import os from 'node:os'; import fs from 'node:fs'; import path from 'node:path'; import { createRequire } from 'node:module';
import { serve } from '../o/serve.mjs';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const i = process.argv.indexOf('--out');
const OUT = i > 0 ? path.resolve(process.argv[i + 1]) : path.join(os.tmpdir(), 'jdf-p-shots');
fs.mkdirSync(OUT, { recursive: true });
let fail = 0; const check = (c, m) => { console.log(c ? 'PASS' : 'FAIL', m); if (!c) fail++; };
const { server, port } = await serve(0);
const browser = await pw.chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
async function open(name, width) {
  const ctx = await browser.newContext({ viewport: { width, height: width > 800 ? 800 : 844 }, reducedMotion: 'no-preference' });
  await ctx.route('**/*', r => { const h = new URL(r.request().url()).hostname; return ['127.0.0.1', 'fonts.googleapis.com', 'fonts.gstatic.com'].includes(h) ? r.continue() : r.abort(); });
  const page = await ctx.newPage(); await page.goto(`http://127.0.0.1:${port}/${name}.html`); await page.waitForTimeout(500); return { ctx, page };
}
for (const name of ['index', 'about', 'donate', 'founders']) {
  // desktop closed + menu open
  let { ctx, page } = await open(name, 1440);
  await page.screenshot({ path: `${OUT}/${name}-1440-closed.png` });
  if (name === 'index') {
    const logo = await page.locator('.site-header .brand-logo').boundingBox();
    check(logo.width >= 70, `logo is generous (${logo.width}px)`);
    check(await page.locator('.x-ticker:visible').count() === 0, 'no visible ticker');
    check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no horizontal overflow at 1440');
    const t = page.locator('.dropdown-toggle', { hasText: 'Get Involved' });
    await t.focus(); await page.keyboard.press('ArrowDown');
    check(await t.getAttribute('aria-expanded') === 'true', 'ArrowDown opens dropdown with aria-expanded');
    check(await page.locator('#menu-3 .dropdown-link:focus').count() === 1, 'focus moves into the list');
    check(await page.locator('#menu-3 a[href="merch.html"]').isVisible(), 'Merch visible in the open menu');
    await page.keyboard.press('Escape');
    check(await t.getAttribute('aria-expanded') === 'false', 'Escape closes dropdown');
    const anim = await page.evaluate(() => [...document.querySelectorAll('.site-header *')].filter(e => getComputedStyle(e).animationName !== 'none').length);
    check(anim === 0, 'no animation in the header');
  }
  await page.locator('.dropdown-toggle', { hasText: 'Get Involved' }).click(); await page.waitForTimeout(200);
  await page.screenshot({ path: `${OUT}/${name}-1440-menu.png`, clip: { x: 0, y: 0, width: 1440, height: 500 } });
  await page.mouse.click(700, 700);
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)); await page.waitForTimeout(300);
  await page.screenshot({ path: `${OUT}/${name}-1440-footer.png` });
  await ctx.close();
  // mobile
  ({ ctx, page } = await open(name, 390));
  check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name}: no horizontal overflow at 390`);
  await page.screenshot({ path: `${OUT}/${name}-390-closed.png` });
  await page.click('.hamburger'); await page.waitForTimeout(250);
  check(await page.getAttribute('.hamburger', 'aria-expanded') === 'true', `${name}: hamburger aria-expanded`);
  await page.screenshot({ path: `${OUT}/${name}-390-menu.png` });
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await ctx.close();
}
await browser.close(); server.close();
console.log(fail ? fail + ' FAILED' : 'all passed'); process.exit(fail ? 1 : 0);
