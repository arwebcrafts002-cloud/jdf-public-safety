// Lane S: count infinite CSS/SMIL animations on a page (local static server, no network).
//   PLAYWRIGHT_CORE=/private/tmp/p-pw/node_modules/playwright-core CHROMIUM="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" node tests/s/count-anim.mjs [page...]
import { createRequire } from 'node:module';
import { serve } from '../o/serve.mjs';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const pages = process.argv.slice(2).length ? process.argv.slice(2) : ['index'];
const { server, port } = await serve(0);
const browser = await pw.chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
for (const name of pages) {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'no-preference' })).newPage();
  await page.goto(`http://127.0.0.1:${port}/${name}.html`); await page.waitForTimeout(800);
  const r = await page.evaluate(() => {
    const css = document.getAnimations().filter(a => { const t = a.effect && a.effect.getComputedTiming(); return t && t.iterations === Infinity; }).map(a => (a.animationName || a.constructor.name));
    const smil = [...document.querySelectorAll('animate, animateMotion, animateTransform, set')].filter(n => n.getAttribute('repeatCount') === 'indefinite').length;
    const canvas = document.querySelectorAll('canvas').length;
    return { css, smil, canvas };
  });
  console.log(name, 'css-infinite:', r.css.length, JSON.stringify(r.css), 'smil-infinite:', r.smil, 'canvas:', r.canvas);
}
await browser.close(); server.close();
