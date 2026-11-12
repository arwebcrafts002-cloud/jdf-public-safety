// Lane Y: screenshots of home (full page), header menus open, merch, and the create-account route at 1440 and 390.
//   PLAYWRIGHT_CORE=... node tests/y/shots.mjs [--out dir]   (local static server; non-local requests blocked)
import fs from 'node:fs'; import path from 'node:path'; import { createRequire } from 'node:module';
import { serve } from '../o/serve.mjs';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const i = process.argv.indexOf('--out');
const OUT = path.resolve(i > 0 ? process.argv[i + 1] : 'docs/lanes/home-shots'); fs.mkdirSync(OUT, { recursive: true });
const { server, port } = await serve(0);
const browser = await pw.chromium.launch();
for (const w of [1440, 390]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: w > 800 ? 900 : 844 }, reducedMotion: 'reduce' });
  await ctx.route('**/*', r => new URL(r.request().url()).hostname === '127.0.0.1' ? r.continue() : r.abort());
  const page = await ctx.newPage(); const base = `http://127.0.0.1:${port}`;
  const go = async u => { await page.goto(base + u); await page.waitForTimeout(500); };
  await go('/index.html');
  const over = async n => { const o = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth); const h = await page.evaluate(() => document.documentElement.scrollHeight); console.log(n, w, 'height', h, o ? 'HORIZONTAL OVERFLOW' : 'ok'); };
  await over('home'); await page.screenshot({ path: `${OUT}/home-${w}.png`, fullPage: true });
  await page.screenshot({ path: `${OUT}/home-hero-${w}.png` });
  if (w > 800) {
    for (const [name, idx] of [['get-involved', 2], ['contact', 3]]) {
      await page.mouse.move(700, 600); await go('/index.html'); await page.locator('.main-nav .dropdown-toggle').nth(idx).click(); await page.waitForTimeout(250);
      await page.screenshot({ path: `${OUT}/menu-${name}-${w}.png`, clip: { x: 0, y: 0, width: w, height: 560 } });
    }
  } else {
    await page.click('.hamburger'); await page.waitForTimeout(250);
    await page.screenshot({ path: `${OUT}/menu-drawer-${w}.png` });
    await page.evaluate(() => { const m = document.querySelector('.mobile-nav'); m.scrollTop = m.scrollHeight; }); await page.waitForTimeout(150);
    await page.screenshot({ path: `${OUT}/menu-drawer-bottom-${w}.png` });
  }
  await go('/merch.html'); await over('merch'); await page.screenshot({ path: `${OUT}/merch-${w}.png`, fullPage: true });
  await go('/join.html'); await page.waitForTimeout(600);
  console.log('join ->', page.url().replace(base, '')); await page.screenshot({ path: `${OUT}/create-account-${w}.png`, fullPage: true });
  await ctx.close();
}
await browser.close(); server.close();
