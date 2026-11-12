// QA2 items 2, 3, 4: phone menu, every sitemap page, member sign-in view. Read only: no form is submitted.
// Usage: node pages.mjs   (staging only, 1 to 2 s between requests)
import fs from 'node:fs';
import path from 'node:path';
import { chromium, BASE, ROOT, OUT, WIDTHS, pause, sleep, watch, save } from './lib.mjs';
const sm = fs.readFileSync(path.join(ROOT, 'sitemap.xml'), 'utf8');
const PAGES = [...sm.matchAll(/<loc>https?:\/\/[^/]+(\/[^<]*)<\/loc>/g)].map((m) => m[1]);
for (const p of ['/thank-you', '/404-test', '/account', '/trainings', '/admin']) if (!PAGES.includes(p)) PAGES.push(p);
const slug = (p) => (p === '/' ? 'home' : p.replace(/^\//, '').replace(/[^\w-]/g, '_'));
const results = [];
const browser = await chromium.launch();

for (const W of WIDTHS) {
  const ctx = await browser.newContext({ viewport: { width: W, height: W === 390 ? 844 : 900 }, deviceScaleFactor: 1, isMobile: W === 390, hasTouch: W === 390 });
  for (const p of PAGES) {
    const page = await ctx.newPage();
    const log = [];
    watch(page, log, `${p}@${W}`);
    const r = { page: p, width: W };
    try {
      const resp = await page.goto(BASE + p, { waitUntil: 'networkidle', timeout: 45000 });
      r.status = resp && resp.status();
      await sleep(1500);
      // scroll through to trigger lazy images
      await page.evaluate(async () => { for (let y = 0; y < document.body.scrollHeight; y += 700) { window.scrollTo(0, y); await new Promise((r) => setTimeout(r, 120)); } window.scrollTo(0, 0); });
      await sleep(800);
      Object.assign(r, await page.evaluate(() => {
        const vw = document.documentElement.clientWidth;
        const bad = [...document.images].filter((i) => i.complete && i.naturalWidth === 0).map((i) => i.currentSrc || i.src);
        const pending = [...document.images].filter((i) => !i.complete).map((i) => i.currentSrc || i.src);
        const sticky = document.querySelector('.x-sticky');
        const vis = (e) => !!e && getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().height > 0;
        const off = [];
        for (const el of document.body.querySelectorAll('*')) {
          const b = el.getBoundingClientRect();
          if (b.width && b.right > vw + 1 && getComputedStyle(el).position !== 'fixed') { let clip = false; for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) if (/hidden|clip|auto|scroll/.test(getComputedStyle(a).overflowX)) { clip = true; break; } if (!clip && b.left < vw) off.push(el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + '.' + String(el.className).split(' ')[0] + ' right=' + Math.round(b.right)); }
          if (off.length > 5) break;
        }
        return {
          title: document.title, h1: document.querySelectorAll('h1').length,
          scrollWidth: document.documentElement.scrollWidth, clientWidth: vw,
          hScroll: document.documentElement.scrollWidth > vw + 1,
          overflowers: off, brokenImages: bad, pendingImages: pending,
          stickyPresent: !!sticky, stickyVisible: vis(sticky),
          stickyText: sticky ? [...sticky.querySelectorAll('a')].map((a) => a.textContent.trim()).join(' / ') : null,
          askUs: vis(document.querySelector('.w-fab')),
          bodyText: document.body.innerText.replace(/\s+/g, ' ').slice(0, 260),
        };
      }));
      await page.screenshot({ path: path.join(OUT, `page-${slug(p)}-${W}.png`), fullPage: true });
      r.shot = `page-${slug(p)}-${W}.png`;
    } catch (e) { r.error = String(e.message).slice(0, 200); }
    r.console = log;
    results.push(r);
    console.log(W, p, r.status, r.error || '', 'console:' + log.length, r.hScroll ? 'OVERFLOW' : '', (r.brokenImages || []).length ? 'BROKEN-IMG' : '');
    await page.close();
    await pause();
  }
  await ctx.close();
}

// Item 2: the phone menu (390 only)
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  const log = []; watch(page, log, 'menu');
  const menu = {};
  for (const p of ['/', '/about', '/donate']) {
    await page.goto(BASE + p, { waitUntil: 'networkidle' }); await sleep(1200);
    await page.click('.hamburger'); await sleep(900);
    menu[p] = await page.evaluate(() => {
      const links = [...document.querySelectorAll('.nav-links a, nav a, .mobile-nav a, .mobile-menu a')].filter((a) => a.getBoundingClientRect().height > 0);
      const first = links[0];
      const m = document.querySelector('.mobile-911');
      const r = m && m.getBoundingClientRect();
      return { firstVisibleLink: first && first.textContent.trim().slice(0, 40), firstHref: first && first.getAttribute('href'), mobile911Text: m && m.textContent.trim(), mobile911Visible: !!(r && r.height > 0), mobile911Top: r && Math.round(r.top), firstFive: links.slice(0, 5).map((a) => a.textContent.trim().slice(0, 30)) };
    });
    await page.screenshot({ path: path.join(OUT, `menu-${p === '/' ? 'home' : p.slice(1)}-390.png`) });
    await pause();
  }
  // Ask us vs amount tiles on donate at 390
  await page.goto(BASE + '/donate', { waitUntil: 'networkidle' }); await sleep(1500);
  const overlaps = await page.evaluate(async () => {
    const out = []; const fab = document.querySelector('.w-fab');
    const tiles = document.querySelector('.x-amts');
    tiles.scrollIntoView({ block: 'start' });
    for (const off of [-300, -150, 0, 150, 300]) {
      window.scrollTo(0, window.scrollY + off); await new Promise((r) => setTimeout(r, 200));
      const f = fab.getBoundingClientRect();
      const hit = [...document.querySelectorAll('.x-amt, #give-custom')].filter((t) => { const b = t.getBoundingClientRect(); return b.height && !(b.right <= f.left || b.left >= f.right || b.bottom <= f.top || b.top >= f.bottom); }).map((t) => t.textContent.trim().slice(0, 12) || t.id);
      out.push({ offset: off, fab: [Math.round(f.left), Math.round(f.top), Math.round(f.width), Math.round(f.height)], hits: hit });
    }
    return out;
  });
  menu.askUsVsTiles = overlaps;
  await page.evaluate(() => document.querySelector('.x-amts').scrollIntoView({ block: 'center' })); await sleep(500);
  await page.screenshot({ path: path.join(OUT, 'donate-tiles-askus-390.png') });
  menu.console = log;
  save('menu.json', menu);
  await ctx.close();
}

// Item 4: account page, signed out
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  const log = []; watch(page, log, 'account');
  await page.goto(BASE + '/account', { waitUntil: 'networkidle' }); await sleep(2500);
  const acct = await page.evaluate(() => ({
    views: [...document.querySelectorAll('[data-view]')].map((v) => v.getAttribute('data-view') + ':' + (v.hidden ? 'hidden' : 'shown')),
    tabs: [...document.querySelectorAll('[data-tab]')].map((t) => t.textContent.trim()),
    signinFields: !!document.querySelector('#si-email') && !!document.querySelector('#si-pw'),
  }));
  await page.screenshot({ path: path.join(OUT, 'account-signin-390.png'), fullPage: true });
  await page.click('[data-tab="signup"]'); await sleep(600);   // switches a tab only; nothing is submitted
  acct.signupFields = await page.evaluate(() => ['su-name', 'su-email', 'su-phone', 'su-pw'].map((i) => i + ':' + !!document.getElementById(i) + ':' + (document.getElementById(i).getBoundingClientRect().height > 0)));
  await page.screenshot({ path: path.join(OUT, 'account-signup-390.png'), fullPage: true });
  acct.console = log;
  save('account.json', acct);
  await ctx.close();
}
save('pages.json', results);
await browser.close();
