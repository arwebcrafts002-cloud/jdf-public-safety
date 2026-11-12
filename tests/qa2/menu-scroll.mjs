// QA2 item 2 follow-up: is the 911 button reachable in the open phone menu, and what shows without scrolling?
import { chromium, BASE, OUT, sleep, watch, save } from './lib.mjs';
import path from 'node:path';
const b = await chromium.launch(); const res = [];
for (const h of [844, 667]) {
  const ctx = await b.newContext({ viewport: { width: 390, height: h }, isMobile: true, hasTouch: true });
  const p = await ctx.newPage(); await p.goto(BASE + '/about', { waitUntil: 'networkidle' }); await sleep(1500);
  await p.click('.hamburger'); await sleep(900);
  const r = await p.evaluate(() => { const m = document.querySelector('.mobile-911'); const bx = m.getBoundingClientRect(); const pan = m.closest('.mobile-nav, .mobile-menu, nav') ; let sc = m.parentElement; while (sc && sc.scrollHeight <= sc.clientHeight + 1) sc = sc.parentElement; return { top: Math.round(bx.top), bottom: Math.round(bx.bottom), vh: innerHeight, inViewport: bx.bottom <= innerHeight && bx.top >= 0, scroller: sc && (sc.className || sc.tagName), color: getComputedStyle(m).backgroundColor }; });
  await p.screenshot({ path: path.join(OUT, `menu-open-${h}.png`) });
  await p.evaluate(() => document.querySelector('.mobile-911').scrollIntoView({ block: 'end' })); await sleep(500);
  r.afterScrollTop = await p.evaluate(() => Math.round(document.querySelector('.mobile-911').getBoundingClientRect().top));
  await p.screenshot({ path: path.join(OUT, `menu-scrolled-${h}.png`) });
  res.push({ h, ...r }); await ctx.close(); await sleep(1500);
}
console.log(JSON.stringify(res, null, 1)); save('menu-scroll.json', res); await b.close();
