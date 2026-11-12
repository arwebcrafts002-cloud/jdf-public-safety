// Read-only crawl of staging. Screenshots to qa-out/, facts to qa-out/facts.json. Never submits forms.
import { chromium } from 'playwright';
import fs from 'node:fs';
const BASE = process.env.BASE || 'https://jdf-preview.vercel.app';
const OUT = new URL('../../qa-out/', import.meta.url).pathname;
const pages = ['/', '/about', '/programs', '/training', '/trainings', '/donate', '/founders', '/merch', '/support', '/contact', '/report-concern', '/community-network', '/advisory-board', '/technology', '/operational-models', '/operational-procedures', '/thank-you', '/account', '/admin', '/nope-404'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const browser = await chromium.launch();
const facts = {};
for (const vp of [{ n: 'd', w: 1440, h: 900 }, { n: 'm', w: 390, h: 844 }]) {
  const ctx = await browser.newContext({ viewport: { width: vp.w, height: vp.h }, deviceScaleFactor: 1 });
  for (const p of pages) {
    const page = await ctx.newPage();
    const errs = [];
    page.on('console', m => { if (m.type() === 'error') errs.push(m.text().slice(0, 200)); });
    page.on('pageerror', e => errs.push('pageerror ' + e.message.slice(0, 200)));
    const bad = [];
    page.on('response', r => { if (r.status() >= 400) bad.push(r.status() + ' ' + r.url().replace(BASE, '')); });
    let status = 0;
    try { const r = await page.goto(BASE + p, { waitUntil: 'networkidle', timeout: 30000 }); status = r.status(); } catch (e) { errs.push('nav ' + e.message.slice(0, 100)); }
    await sleep(1200);
    const slug = (p === '/' ? 'home' : p.slice(1));
    // scroll through to trigger reveals, then back
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    for (let y = 0; y < height; y += 300) { await page.mouse.wheel(0, 300); await sleep(180); }
    await page.evaluate(() => window.scrollTo(0, 0));
    await sleep(500);
    await page.screenshot({ path: `${OUT}${slug}-${vp.n}-fold.png` });
    await page.screenshot({ path: `${OUT}${slug}-${vp.n}-full.png`, fullPage: true }).catch(() => {});
    const f = await page.evaluate(() => {
      const t = s => [...document.querySelectorAll(s)].map(e => e.innerText.trim().replace(/\s+/g, ' ')).filter(Boolean);
      const main = document.querySelector('main') || document.body;
      const anims = document.getAnimations ? document.getAnimations().length : -1;
      const infinite = document.getAnimations().filter(a => a.effect?.getComputedTiming().iterations === Infinity).length;
      const words = (main.innerText || '').split(/\s+/).length;
      const links = [...document.querySelectorAll('a[href]')].map(a => ({ t: a.innerText.trim().replace(/\s+/g, ' ').slice(0, 50), h: a.getAttribute('href') }));
      const imgs = [...document.images].map(i => ({ src: i.currentSrc.split('/').slice(-2).join('/'), alt: i.alt, w: i.naturalWidth, rw: Math.round(i.getBoundingClientRect().width), ok: i.complete && i.naturalWidth > 0 }));
      const btns = [...document.querySelectorAll('a.btn, button, .btn, [class*=button]')].map(b => { const c = getComputedStyle(b); return `${b.innerText.trim().slice(0, 30)}|${c.backgroundColor}|${c.color}|${c.borderRadius}|${c.fontSize}|${Math.round(b.getBoundingClientRect().height)}`; });
      return {
        title: document.title, h1: t('h1'), h2: t('h2'), h3: t('h3').slice(0, 30), words,
        hasMain: !!document.querySelector('main'), skip: !!document.querySelector('a[href="#main"],a.skip,a[href^="#"][class*=skip]'),
        anims, infinite, overflowX: document.documentElement.scrollWidth > innerWidth + 1,
        meta: document.querySelector('meta[name=description]')?.content || '',
        nav: t('header a, nav a').slice(0, 40), links, imgs, btns: [...new Set(btns)].slice(0, 25),
        emdash: (document.body.innerText.match(/—/g) || []).length,
        text: main.innerText.replace(/\n{2,}/g, '\n').slice(0, 9000),
        h1size: getComputedStyle(document.querySelector('h1') || document.body).fontSize,
        smallTap: [...document.querySelectorAll('a,button')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.height < 32) && e.offsetParent; }).length,
      };
    });
    facts[`${slug}-${vp.n}`] = { status, height, errs, bad, ...f };
    await page.close();
    await sleep(1500);
  }
  await ctx.close();
}
await browser.close();
fs.writeFileSync(OUT + 'facts.json', JSON.stringify(facts, null, 1));
console.log('done', Object.keys(facts).length);
