// Checks whether scroll-reveal content ends up visible after a normal slow scroll; saves forced-visible full-page shots.
import { chromium } from 'playwright';
const BASE = 'https://jdf-preview.vercel.app';
const OUT = new URL('../../qa-out/', import.meta.url).pathname;
const b = await chromium.launch();
const pg = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
await pg.goto(BASE + '/', { waitUntil: 'networkidle' });
const before = await pg.evaluate(() => [document.querySelectorAll('[data-reveal]').length, document.querySelectorAll('[data-reveal].is-in').length]);
for (let y = 0; y < 8000; y += 300) { await pg.mouse.wheel(0, 300); await new Promise(r => setTimeout(r, 250)); }
const after = await pg.evaluate(() => [document.querySelectorAll('[data-reveal]').length, document.querySelectorAll('[data-reveal].is-in').length]);
console.log({ before, after });
await pg.evaluate(() => window.scrollTo(0, 0));
await pg.screenshot({ path: OUT + 'home-d-full2.png', fullPage: true });
await b.close();
