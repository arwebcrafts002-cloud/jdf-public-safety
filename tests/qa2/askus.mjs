// QA2 item 2 follow-up: where does the Ask us button sit on /donate at 390, and does it touch the amount tiles at any scroll position?
import { chromium, BASE, OUT, sleep, save } from './lib.mjs';
import path from 'node:path';
const b = await chromium.launch(); const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
const p = await ctx.newPage(); await p.goto(BASE + '/donate', { waitUntil: 'networkidle' }); await sleep(2500);
const out = await p.evaluate(async () => {
  const res = []; const H = document.documentElement.scrollHeight;
  for (let y = 0; y < Math.min(H, 3200); y += 200) {
    window.scrollTo(0, y); await new Promise((r) => setTimeout(r, 150));
    const f = document.querySelector('.w-fab').getBoundingClientRect();
    const hits = [...document.querySelectorAll('.x-amt, #give-custom')].filter((t) => { const b = t.getBoundingClientRect(); return b.height && f.width && !(b.right <= f.left || b.left >= f.right || b.bottom <= f.top || b.top >= f.bottom); }).map((t) => t.textContent.trim().slice(0, 10) || t.id);
    res.push({ y, fab: [f.left, f.top, f.width, f.height].map(Math.round), hits });
  } return res;
});
console.log(out.map((o) => o.y + ' ' + o.fab.join(',') + ' ' + o.hits.join('|')).join('\n'));
save('askus.json', out);
await p.evaluate(() => document.querySelector('.x-amts').scrollIntoView({ block: 'end' })); await sleep(600);
await p.screenshot({ path: path.join(OUT, 'donate-askus-390-tiles-bottom.png') });
await b.close();
