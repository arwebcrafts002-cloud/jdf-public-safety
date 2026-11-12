// Lane QA: browser pass with Playwright. Read-only against the live sites.
//
// Setup (inside tests/qa, not committed):  npm i playwright && npx playwright install chromium
// Usage (from the repo root):
//   node tests/qa/browser-pass.mjs [--hosts staging,production] [--widths 1440,390] [--pages home,donate] [--hero-only]
//                                  [--submit-widget]
//
// What it never does: submit a donation, sign up, sign in, or submit the help widget on
// production. --submit-widget sends ONE help-widget question on STAGING only, from
// qa-test@lajdf.com, and writes qa-out/widget-submitted.json so a re-run cannot send a second.
//
// Output: qa-out/<host>/<width>/<page>.png (full page, ?still), extra element shots, and
// qa-out/results-<host>.json. qa-out/ is git-excluded.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const OUT = path.join(ROOT, 'qa-out');
const require = createRequire(path.join(HERE, 'package.json'));
const { chromium } = require('playwright');

const HOSTS = { staging: 'https://jdf-preview.vercel.app', production: 'https://www.lajdf.com' };
const arg = (name, def) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : def; };
const hostKeys = arg('hosts', 'staging,production').split(',');
const widths = arg('widths', '1440,390').split(',').map(Number);
const submitWidget = process.argv.includes('--submit-widget');

// Every page in sitemap.xml plus the member pages and donate.
const sitemap = fs.readFileSync(path.join(ROOT, 'sitemap.xml'), 'utf8');
let PAGES = [...sitemap.matchAll(/<loc>https?:\/\/[^/]+(\/[^<]*)<\/loc>/g)].map((m) => m[1]);
for (const p of ['/account', '/trainings', '/admin', '/donate']) if (!PAGES.includes(p)) PAGES.push(p);
// Accepts "founders" or "/founders". (In Git Bash set MSYS_NO_PATHCONV=1, or it rewrites /paths.)
if (arg('pages')) PAGES = arg('pages').split(',').map((p) => (p === 'home' ? '/' : '/' + p.replace(/^\/+/, '')));
const slug = (p) => (p === '/' ? 'home' : p.replace(/^\//, '').replace(/[^\w-]/g, '_'));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

// ---------------------------------------------------------------------------
// In-page audit. Runs inside the browser; returns plain data.
function pageAudit() {
  const vw = document.documentElement.clientWidth, vh = window.innerHeight;
  const out = { url: location.href, title: document.title };
  const visible = (el) => {
    for (let a = el; a && a !== document.documentElement; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return false;
      if (a.hidden) return false;
    }
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const describe = (el) => {
    if (!el) return '';
    let s = el.tagName.toLowerCase();
    if (el.id) s += '#' + el.id;
    if (el.classList.length) s += '.' + [...el.classList].slice(0, 3).join('.');
    return s;
  };
  const isFixed = (el) => {
    for (let a = el; a && a !== document.body; a = a.parentElement) {
      const p = getComputedStyle(a).position;
      if (p === 'fixed' || p === 'sticky') return true;
    }
    return false;
  };

  // Meta
  out.meta = {
    lang: document.documentElement.lang,
    canonical: (document.querySelector('link[rel=canonical]') || {}).href || null,
    ogUrl: (document.querySelector('meta[property="og:url"]') || {}).content || null,
    ogImage: (document.querySelector('meta[property="og:image"]') || {}).content || null,
    description: !!document.querySelector('meta[name=description]'),
    h1: document.querySelectorAll('h1').length,
    viewportMeta: (document.querySelector('meta[name=viewport]') || {}).content || null,
    robots: (document.querySelector('meta[name=robots]') || {}).content || null,
  };

  // Horizontal overflow
  const sw = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth);
  const prevX = window.scrollX, prevY = window.scrollY;
  window.scrollTo({ left: 5000, top: prevY, behavior: 'instant' });
  const canScrollX = window.scrollX > 0;
  window.scrollTo({ left: prevX, top: prevY, behavior: 'instant' });
  const clipsX = (a) => { const o = getComputedStyle(a).overflowX; return o === 'hidden' || o === 'clip' || o === 'auto' || o === 'scroll'; };
  const offenders = [];
  for (const el of document.body.querySelectorAll('*')) {
    if (el.closest('svg') && el.tagName.toLowerCase() !== 'svg') continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (r.right <= vw + 1 && r.left >= -1) continue;
    if (r.right < -500) continue; // deliberately parked off-screen (skip link)
    let clipped = false;
    for (let a = el.parentElement; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
      if (clipsX(a)) { clipped = true; break; }
    }
    if (clipped || !visible(el)) continue;
    if (el.parentElement && offenders.some((o) => o.el === el.parentElement)) continue;
    offenders.push({ el, right: Math.round(r.right), left: Math.round(r.left), w: Math.round(r.width) });
  }
  out.overflow = {
    viewport: vw, scrollWidth: sw, canScrollX,
    htmlOverflowX: getComputedStyle(document.documentElement).overflowX,
    bodyOverflowX: getComputedStyle(document.body).overflowX,
    offenders: offenders.slice(0, 8).map((o) => ({ el: describe(o.el), left: o.left, right: o.right, width: o.w, text: (o.el.textContent || '').trim().slice(0, 50) })),
  };

  // Images
  out.images = [];
  for (const img of document.images) {
    const r = img.getBoundingClientRect();
    const cs = getComputedStyle(img);
    const info = { src: img.currentSrc || img.src, alt: img.getAttribute('alt'), natural: img.naturalWidth + 'x' + img.naturalHeight, rendered: Math.round(r.width) + 'x' + Math.round(r.height), fit: cs.objectFit, loading: img.loading };
    const isLogo = /badge|logo/i.test(info.src) || /logo/i.test(img.className);
    if (isLogo) info.logo = true;
    if (img.complete && img.naturalWidth === 0) info.broken = true;
    if (!img.complete) info.pending = true;
    if (img.naturalWidth && r.width > 2 && r.height > 2 && (cs.objectFit === 'fill' || cs.objectFit === '')) {
      const ratio = (r.width / r.height) / (img.naturalWidth / img.naturalHeight);
      if (Math.abs(ratio - 1) > 0.04) info.stretched = +ratio.toFixed(3);
    }
    if (img.naturalWidth && r.width > 2 && img.naturalWidth > r.width * window.devicePixelRatio * 3) info.oversized = true;
    if (info.broken || info.stretched || info.logo || info.pending || info.oversized) out.images.push(info);
  }
  // CSS background images on visible elements
  out.bgImages = [];
  for (const el of document.querySelectorAll('[style*="background"], .hero, .x-hero-bg')) {
    const bg = getComputedStyle(el).backgroundImage;
    const m = bg && bg.match(/url\("?([^")]+)"?\)/);
    if (m) out.bgImages.push(m[1]);
  }

  // Overlapping text (different text blocks drawn on top of each other)
  const BLOCK = 'h1,h2,h3,h4,h5,h6,p,li,button,a,label,td,th,figcaption,blockquote,dt,dd,summary,span.kicker';
  const rects = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.textContent.trim() ? 1 : 2) });
  let n;
  const visCache = new Map();
  // Ancestors that clip their content: text drawn outside them is not painted.
  const clipBoxes = (el) => {
    const boxes = [];
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (/hidden|clip|auto|scroll/.test(cs.overflowX + cs.overflowY)) boxes.push(a.getBoundingClientRect());
    }
    return boxes;
  };
  const inClosedDetails = (el) => { const d = el.closest('details'); return !!(d && !d.open && !el.closest('summary')); };
  while ((n = walker.nextNode())) {
    const el = n.parentElement;
    if (!el || el.closest('script,style,noscript,svg,[aria-hidden="true"],.w-root,.x-sticky,[hidden],.sr-only,.visually-hidden')) continue;
    if (!visCache.has(el)) visCache.set(el, visible(el) && !isFixed(el) && !inClosedDetails(el) ? clipBoxes(el) : null);
    const clips = visCache.get(el);
    if (!clips) continue;
    const range = document.createRange();
    range.selectNodeContents(n);
    for (const r of range.getClientRects()) {
      if (r.width < 3 || r.height < 3) continue;
      if (clips.some((c) => r.right <= c.left + 1 || r.left >= c.right - 1 || r.bottom <= c.top + 1 || r.top >= c.bottom - 1)) continue;
      rects.push({ node: n, el, block: el.closest(BLOCK) || el, x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height, text: n.textContent.trim().slice(0, 40) });
    }
  }
  rects.sort((a, b) => a.y - b.y);
  const overlaps = [];
  for (let i = 0; i < rects.length && overlaps.length < 12; i++) {
    const a = rects[i];
    for (let j = i + 1; j < rects.length && rects[j].y < a.y + a.h; j++) {
      const b = rects[j];
      if (a.node === b.node || a.block === b.block || a.block.contains(b.block) || b.block.contains(a.block)) continue;
      const ix = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const iy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      if (ix <= 2 || iy <= 2) continue;
      const area = ix * iy, minArea = Math.min(a.w * a.h, b.w * b.h);
      if (area > 0.25 * minArea && iy > 0.4 * Math.min(a.h, b.h)) {
        overlaps.push({ a: a.text, aEl: describe(a.el), b: b.text, bEl: describe(b.el), at: Math.round(a.x) + ',' + Math.round(a.y), pct: Math.round((area / minArea) * 100) });
      }
    }
  }
  out.overlaps = overlaps;

  // Text cut off inside a box that hides overflow
  out.clipped = [];
  for (const el of document.querySelectorAll('h1,h2,h3,h4,p,a,button,label,.btn,span')) {
    if (!el.textContent.trim() || el.children.length > 3) continue;
    const cs = getComputedStyle(el);
    if (!/hidden|clip/.test(cs.overflowX + cs.overflowY) || cs.textOverflow === 'ellipsis') continue;
    if ((el.scrollWidth > el.clientWidth + 2 || el.scrollHeight > el.clientHeight + 2) && visible(el)) out.clipped.push({ el: describe(el), text: el.textContent.trim().slice(0, 50) });
    if (out.clipped.length >= 8) break;
  }

  // Links on the page
  out.links = [...document.querySelectorAll('a[href]')].map((a) => ({ href: a.getAttribute('href'), abs: a.href, text: (a.textContent || a.getAttribute('aria-label') || '').trim().slice(0, 40) }));
  const ids = new Set([...document.querySelectorAll('[id]')].map((e) => e.id));
  out.badAnchors = out.links.filter((l) => /^#[\w-]+$/.test(l.href) && l.href !== '#ask' && !ids.has(l.href.slice(1))).map((l) => l.href);
  out.emptyLinks = out.links.filter((l) => !l.text && !l.href.startsWith('#')).length;
  const blankNoRel = [...document.querySelectorAll('a[target=_blank]')].filter((a) => !/noopener|noreferrer/.test(a.rel)).map((a) => a.href);
  out.blankNoRel = blankNoRel;

  // 911 before the hotline, in the content after the header
  const header = document.querySelector('header, .site-header');
  const all = [...document.body.querySelectorAll('*')];
  const afterHeader = (el) => !header || (header.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING && !header.contains(el));
  const firstWith = (re) => all.find((el) => afterHeader(el) && !el.closest('.w-root,.x-sticky,footer') && [...el.childNodes].some((c) => c.nodeType === 3 && re.test(c.textContent)));
  const e911 = firstWith(/\b911\b/), eHot = firstWith(/260-0061/), eForm = all.find((el) => afterHeader(el) && el.tagName === 'FORM' && !el.closest('.w-root'));
  const before = (a, b) => !!(a && b && (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING));
  const r911 = e911 && e911.getBoundingClientRect();
  out.order911 = {
    has911: !!e911, hasHotline: !!eHot, hasForm: !!eForm,
    nineOneOneBeforeHotline: eHot ? before(e911, eHot) : null,
    nineOneOneBeforeForm: eForm ? before(e911, eForm) : null,
    first911Y: r911 ? Math.round(r911.top + scrollY) : null,
    first911InFirstScreen: r911 ? r911.top + scrollY < vh : false,
    headerCall911Visible: !!header && [...header.querySelectorAll('a[href^="tel:911"], a[href="tel:911"]')].some(visible),
  };

  // Widgets present
  out.widget = { fab: !!document.querySelector('.w-fab'), visible: !!document.querySelector('.w-fab') && visible(document.querySelector('.w-fab')) };
  out.portalView = [...document.querySelectorAll('[data-view]')].filter((v) => !v.hidden).map((v) => v.getAttribute('data-view'));
  out.jsMotion = document.documentElement.classList.contains('js-motion');
  out.hiddenReveal = [...document.querySelectorAll('[data-reveal],[data-inview]')].filter((e) => parseFloat(getComputedStyle(e).opacity) < 0.05).length;
  return out;
}

// ---------------------------------------------------------------------------
async function passCheckpoint(page) {
  // The Vercel Security Checkpoint answers 403 and reloads itself once the browser passes.
  for (let i = 0; i < 3; i++) {
    const title = await page.title().catch(() => '');
    if (!/Security Checkpoint/i.test(title)) return i > 0;
    await page.waitForFunction(() => !/Security Checkpoint/i.test(document.title), null, { timeout: 25000 }).catch(() => {});
    await page.waitForLoadState('load').catch(() => {});
  }
  return true;
}

async function scrollThrough(page) {
  await page.evaluate(async () => {
    const step = Math.max(300, Math.floor(window.innerHeight * 0.7));
    for (let y = 0; y < document.documentElement.scrollHeight; y += step) {
      window.scrollTo({ left: 0, top: y, behavior: 'instant' });
      await new Promise((r) => setTimeout(r, 90));
    }
    window.scrollTo({ left: 0, top: document.documentElement.scrollHeight, behavior: 'instant' });
    await new Promise((r) => setTimeout(r, 250));
    window.scrollTo({ left: 0, top: 0, behavior: 'instant' });
  });
  await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
}

function attachRecorders(page, rec) {
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') rec.console.push({ type: m.type(), text: m.text().slice(0, 300), url: page.url() });
  });
  page.on('pageerror', (e) => rec.pageErrors.push({ text: String(e && e.message).slice(0, 300), url: page.url() }));
  page.on('requestfailed', (r) => {
    const f = r.failure() && r.failure().errorText;
    if (/ERR_ABORTED/.test(f || '') && r.resourceType() === 'media') return;
    rec.failed.push({ url: r.url(), type: r.resourceType(), error: f, page: page.url() });
  });
  page.on('response', (r) => {
    if (r.status() >= 400) rec.badResponses.push({ url: r.url(), status: r.status(), type: r.request().resourceType(), page: page.url() });
  });
}

// ---------------------------------------------------------------------------
async function widgetCheck(page, hostKey, width, rec, doSubmit) {
  const w = { opened: false };
  const fab = page.locator('.w-fab');
  if (!(await fab.count())) return { present: false };
  await page.evaluate(() => window.scrollTo({ left: 0, top: 0, behavior: 'instant' }));
  await fab.click();
  await page.waitForTimeout(250);
  w.opened = await page.locator('#w-panel').isVisible();
  w.focusOnMessage = await page.evaluate(() => document.activeElement && document.activeElement.id === 'w-msg');
  w.panelRect = await page.locator('#w-panel').boundingBox();
  const vp = page.viewportSize();
  w.panelFitsViewport = !!w.panelRect && w.panelRect.x >= 0 && w.panelRect.y >= 0 && w.panelRect.x + w.panelRect.width <= vp.width + 1 && w.panelRect.y + w.panelRect.height <= vp.height + 1;
  w.has911First = await page.locator('#w-panel .w-911').evaluate((el) => /911/.test(el.textContent) && el.textContent.indexOf('911') < el.textContent.indexOf('260-0061')).catch(() => false);
  // Validation: empty message, then a bad email. Neither reaches the network.
  let intakeCalls = 0;
  const countIntake = (r) => { if (/\/api\/intake/.test(r.url())) intakeCalls++; };
  page.on('request', countIntake);
  await page.locator('.w-send').click();
  w.emptyMessageNote = (await page.locator('.w-note').textContent()).trim();
  w.emptyMessageFlagged = await page.locator('#w-msg').evaluate((el) => el.classList.contains('bad'));
  await page.locator('#w-msg').fill('QA check of the help widget validation.');
  await page.locator('#w-email').fill('not-an-email');
  await page.locator('.w-send').click();
  w.badEmailNote = (await page.locator('.w-note').textContent()).trim();
  w.badEmailFlagged = await page.locator('#w-email').evaluate((el) => el.classList.contains('bad'));
  await page.waitForTimeout(300);
  w.networkCallsDuringValidation = intakeCalls;
  await page.screenshot({ path: path.join(OUT, hostKey, String(width), 'widget-validation.png') });

  if (doSubmit && hostKey === 'staging') {
    // The ONE permitted real submission: staging only, qa-test@lajdf.com.
    await page.locator('#w-topic').selectOption('Website problem');
    await page.locator('#w-msg').fill('Automated QA test of the help widget on staging (lane QA). Please ignore and delete.');
    await page.locator('#w-name').fill('QA lane test');
    await page.locator('#w-email').fill('qa-test@lajdf.com');
    const respP = page.waitForResponse((r) => /\/api\/intake/.test(r.url()) && r.request().method() === 'POST', { timeout: 20000 }).catch(() => null);
    await page.locator('.w-send').click();
    const resp = await respP;
    await page.waitForTimeout(800);
    w.submitted = {
      at: new Date().toISOString(), host: HOSTS[hostKey], page: page.url(),
      status: resp ? resp.status() : null,
      body: resp ? (await resp.text().catch(() => '')).slice(0, 200) : null,
      doneShown: await page.locator('.w-done').isVisible(),
      fallbackNote: (await page.locator('.w-note').textContent()).trim().slice(0, 160),
    };
    fs.writeFileSync(path.join(OUT, 'widget-submitted.json'), JSON.stringify(w.submitted, null, 2));
    await page.screenshot({ path: path.join(OUT, hostKey, String(width), 'widget-submitted.png') });
  }
  page.off('request', countIntake);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  w.closedByEscape = await page.locator('#w-panel').isHidden();
  w.focusBackOnFab = await page.evaluate(() => document.activeElement && document.activeElement.classList.contains('w-fab'));
  return w;
}

async function stickyCheck(page, hostKey, width, name) {
  const s = await page.evaluate(async () => {
    const el = document.querySelector('.x-sticky');
    if (!el) return { present: false };
    window.scrollTo({ left: 0, top: 900, behavior: 'instant' });
    await new Promise((r) => setTimeout(r, 500));
    const cs = getComputedStyle(el), r = el.getBoundingClientRect();
    const fab = document.querySelector('.w-fab'), fr = fab && fab.getBoundingClientRect();
    const overlapFab = !!(fr && fr.width && r.width && cs.display !== 'none' && !(fr.right <= r.left || fr.left >= r.right || fr.bottom <= r.top || fr.top >= r.bottom));
    const res = { present: true, on: el.classList.contains('is-on'), display: cs.display, visibility: cs.visibility, opacity: cs.opacity, rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }, links: [...el.querySelectorAll('a')].map((a) => a.textContent.trim() + ' -> ' + a.getAttribute('href')), overlapsWidgetFab: overlapFab, fabRect: fr ? { x: Math.round(fr.left), y: Math.round(fr.top), w: Math.round(fr.width), h: Math.round(fr.height) } : null };
    // At the very bottom, does the bar cover the last footer line?
    window.scrollTo({ left: 0, top: document.documentElement.scrollHeight, behavior: 'instant' });
    await new Promise((r) => setTimeout(r, 400));
    const foot = document.querySelector('.footer-bottom, footer');
    const last = foot && [...foot.querySelectorAll('p, a, span, small')].filter((x) => x.textContent.trim()).pop();
    const lr = last && last.getBoundingClientRect(), r2 = el.getBoundingClientRect();
    res.coversLastFooterLine = !!(lr && getComputedStyle(el).display !== 'none' && el.classList.contains('is-on') && lr.bottom > r2.top && lr.top < r2.bottom);
    res.lastFooterText = last ? last.textContent.trim().slice(0, 60) : null;
    return res;
  });
  if (s.present && width < 600) await page.screenshot({ path: path.join(OUT, hostKey, String(width), name + '-sticky-bottom.png') });
  await page.evaluate(() => window.scrollTo({ left: 0, top: 0, behavior: 'instant' }));
  return s;
}

async function coinCheck(page, hostKey, width) {
  const coin = page.locator('.f-coin').first();
  if (!(await coin.count())) return null;
  const c = {};
  await coin.scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);
  c.imageHref = await page.evaluate(() => { const i = document.querySelector('.f-coin image'); return i ? i.getAttribute('href') : null; });
  c.imageStatus = c.imageHref ? await page.evaluate(async (h) => (await fetch(h, { method: 'GET' })).status, c.imageHref).catch((e) => String(e)) : null;
  c.box = await coin.boundingBox();
  await coin.screenshot({ path: path.join(OUT, hostKey, String(width), 'coin-front.png') });
  await coin.click();
  await page.waitForTimeout(1100);
  c.afterClick = await coin.evaluate((el) => ({ flipped: el.classList.contains('is-flipped'), pressed: el.getAttribute('aria-pressed'), transform: getComputedStyle(el.querySelector('.f-coin-in') || el).transform }));
  await coin.screenshot({ path: path.join(OUT, hostKey, String(width), 'coin-back.png') });
  await coin.focus();
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  c.afterEnter = await coin.evaluate((el) => ({ flipped: el.classList.contains('is-flipped'), pressed: el.getAttribute('aria-pressed') }));
  c.seats = await page.evaluate(() => ({ status: (document.querySelector('[data-f-status]') || {}).textContent || null, seats: document.querySelectorAll('.f-seat').length, plaques: document.querySelectorAll('.f-plaque').length }));
  return c;
}

async function heroCheck(page) {
  return page.evaluate(async () => {
    const hero = document.querySelector('.hero');
    if (!hero) return { hero: false };
    const t0 = performance.now();
    const res = { hero: true, words: hero.querySelectorAll('h1 .x-w').length, canvas: !!hero.querySelector('canvas.x-hero-fx') };
    const finite = () => document.getAnimations().filter((a) => {
      const t = a.effect && a.effect.target;
      const timing = a.effect && a.effect.getComputedTiming();
      return t && hero.contains(t) && timing && timing.endTime !== Infinity;
    });
    // motion.js adds .is-ready two animation frames after it runs; wait for it (up to 5 s)
    // before looking at animations, or the check can run before any has started.
    while (!hero.classList.contains('is-ready') && performance.now() - t0 < 5000) await new Promise((r) => setTimeout(r, 50));
    res.readyAfterMs = hero.classList.contains('is-ready') ? Math.round(performance.now() - t0) : null;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    let pending = finite().filter((a) => a.playState !== 'finished');
    while (pending.length && performance.now() - t0 < 12000) {
      await new Promise((r) => setTimeout(r, 150));
      pending = finite().filter((a) => a.playState !== 'finished');
    }
    res.ready = hero.classList.contains('is-ready');
    res.finishedMs = pending.length ? null : Math.round(performance.now() - t0);
    res.stillRunning = pending.map((a) => (a.animationName || a.transitionProperty || 'anim') + ' on ' + (a.effect.target.className || a.effect.target.tagName)).slice(0, 5);
    const words = [...hero.querySelectorAll('h1 .x-w')];
    res.wordsNotVisible = words.filter((w) => parseFloat(getComputedStyle(w).opacity) < 0.99).length;
    const h1 = hero.querySelector('h1');
    res.h1Visible = !!h1 && parseFloat(getComputedStyle(h1).opacity) > 0.99;
    res.h1Text = h1 ? h1.textContent.replace(/\s+/g, ' ').trim().slice(0, 80) : null;
    res.infinite = document.getAnimations().filter((a) => a.effect && a.effect.getComputedTiming().endTime === Infinity).map((a) => (a.animationName || 'anim') + ' on ' + ((a.effect.target && a.effect.target.className) || '')).slice(0, 8);
    return res;
  });
}

async function revealCheck(page) {
  // Normal motion: after scrolling through, every reveal element should have arrived.
  await scrollThrough(page);
  await page.waitForTimeout(1200);
  return page.evaluate(() => {
    // Zero-size elements (for example inside a form step that is not shown) are not checked.
    const els = [...document.querySelectorAll('[data-reveal],[data-inview]')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
    // "Stuck" = never marked is-in AND still (nearly) invisible. Elements inside a sideways
    // scroller are reported separately: they reveal when the visitor swipes to them.
    const inScroller = (e) => { for (let a = e.parentElement; a && a !== document.body; a = a.parentElement) { const o = getComputedStyle(a).overflowX; if ((o === 'auto' || o === 'scroll') && a.scrollWidth > a.clientWidth + 2) return true; } return false; };
    const stuckAll = els.filter((e) => !e.classList.contains('is-in') && parseFloat(getComputedStyle(e).opacity) < 0.5);
    const stuck = stuckAll.filter((e) => !inScroller(e));
    const desc = (e) => { const r = e.getBoundingClientRect(); return e.tagName.toLowerCase() + '.' + [...e.classList].slice(0, 2).join('.') + ' y=' + Math.round(r.top + scrollY) + ' h=' + Math.round(r.height) + ' op=' + getComputedStyle(e).opacity; };
    return { total: els.length, stuck: stuck.length, inSideScroller: stuckAll.length - stuck.length, examples: stuck.slice(0, 5).map(desc) };
  });
}

async function reducedMotionCheck(browser, base, width) {
  const ctx = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 900 }, reducedMotion: 'reduce', isMobile: width < 600, hasTouch: width < 600, deviceScaleFactor: width < 600 ? 2 : 1 });
  const out = {};
  for (const p of ['/', '/founders', '/donate', '/training']) {
    const page = await ctx.newPage();
    await page.goto(base + p, { waitUntil: 'load', timeout: 45000 }).catch(() => {});
    await passCheckpoint(page);
    await page.waitForTimeout(1500);
    out[p] = await page.evaluate(() => {
      const running = document.getAnimations().filter((a) => a.playState === 'running').map((a) => {
        const t = a.effect.getComputedTiming();
        return { name: a.animationName || a.transitionProperty || 'anim', target: (a.effect.target && (a.effect.target.className || a.effect.target.tagName)) || '', duration: Math.round(t.duration || 0), infinite: t.endTime === Infinity };
      });
      return {
        jsMotion: document.documentElement.classList.contains('js-motion'),
        splitWords: document.querySelectorAll('.x-w').length,
        canvas: !!document.querySelector('canvas.x-hero-fx'),
        runningAnimations: running.filter((r) => r.duration > 100 || r.infinite).slice(0, 10),
        hiddenReveal: [...document.querySelectorAll('[data-reveal],[data-inview]')].filter((e) => parseFloat(getComputedStyle(e).opacity) < 0.05).length,
      };
    }).catch((e) => ({ error: String(e) }));
    await page.close();
    await sleep(600);
  }
  await ctx.close();
  return out;
}

async function checkLinks(ctx, base, linkMap) {
  const results = [];
  const origin = new URL(base).origin;
  const entries = [...linkMap.entries()];
  for (const [abs, from] of entries) {
    let u;
    try { u = new URL(abs); } catch (e) { results.push({ url: abs, from, status: 'bad-url' }); continue; }
    if (!/^https?:$/.test(u.protocol)) continue;
    u.hash = '';
    const internal = u.origin === origin || /(^|\.)lajdf\.com$/.test(u.hostname);
    try {
      const r = await ctx.request.get(u.href, { maxRedirects: 5, timeout: 20000, failOnStatusCode: false });
      const status = r.status();
      const challenged = status === 403 && /Security Checkpoint/i.test((await r.text().catch(() => '')).slice(0, 4000));
      results.push({ url: u.href, internal, from: [...from].slice(0, 3), status, challenged, finalUrl: r.url() !== u.href ? r.url() : undefined });
    } catch (e) {
      results.push({ url: u.href, internal, from: [...from].slice(0, 3), status: 'error', error: String(e.message).slice(0, 120) });
    }
    await sleep(internal ? 350 : 150);
  }
  return results;
}

// ---------------------------------------------------------------------------
async function runHost(browser, hostKey) {
  const base = HOSTS[hostKey];
  const result = { host: base, ranAt: new Date().toISOString(), pages: {}, widget: {}, sticky: {}, coin: {}, hero: {}, reveal: {}, reducedMotion: {}, links: [], console: [], pageErrors: [], failed: [], badResponses: [] };
  const linkMap = new Map();
  let linkCtx = null;
  for (const width of widths) {
    fs.mkdirSync(path.join(OUT, hostKey, String(width)), { recursive: true });
    const mobile = width < 600;
    const ctx = await browser.newContext({ viewport: { width, height: mobile ? 844 : 900 }, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 2 : 1 });
    for (const p of PAGES) {
      const key = p + ' @' + width;
      const rec = { console: [], pageErrors: [], failed: [], badResponses: [] };
      const page = await ctx.newPage();
      attachRecorders(page, rec);
      const entry = {};
      try {
        // 1) Still load: layout, images, links, screenshot.
        const resp = await page.goto(base + p + '?still', { waitUntil: 'load', timeout: 45000 });
        entry.status = resp ? resp.status() : null;
        entry.checkpoint = await passCheckpoint(page);
        await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
        await page.waitForTimeout(600);
        entry.finalUrl = page.url();
        await scrollThrough(page);
        await page.waitForTimeout(400);
        entry.audit = await page.evaluate(pageAudit);
        for (const l of entry.audit.links) {
          if (!linkMap.has(l.abs)) linkMap.set(l.abs, new Set());
          linkMap.get(l.abs).add(p);
        }
        delete entry.audit.links;
        await page.screenshot({ path: path.join(OUT, hostKey, String(width), slug(p) + '.png'), fullPage: true, timeout: 60000 });
        await page.screenshot({ path: path.join(OUT, hostKey, String(width), slug(p) + '-top.png') });
        entry.sticky = await stickyCheck(page, hostKey, width, slug(p));
        if (p === '/founders') entry.coin = await coinCheck(page, hostKey, width);
        if (p === '/report-concern' || p === '/') {
          const doSubmit = submitWidget && hostKey === 'staging' && width === widths[0] && p === '/report-concern' && !fs.existsSync(path.join(OUT, 'widget-submitted.json'));
          entry.widgetCheck = await widgetCheck(page, hostKey, width, rec, doSubmit);
        }
        // 2) Normal load: hero animation and scroll reveals.
        if (!['/account', '/trainings', '/admin'].includes(p)) {
          await page.goto(base + p, { waitUntil: 'load', timeout: 45000 });
          await passCheckpoint(page);
          entry.hero = await heroCheck(page);
          if (p === '/' ) await page.screenshot({ path: path.join(OUT, hostKey, String(width), 'home-hero-motion.png') });
          entry.reveal = await revealCheck(page);
        }
      } catch (e) {
        entry.error = String(e && e.message).slice(0, 300);
      }
      Object.assign(entry, rec);
      result.pages[key] = entry;
      for (const k of ['console', 'pageErrors', 'failed', 'badResponses']) result[k].push(...rec[k].map((x) => ({ ...x, key })));
      await page.close();
      process.stdout.write(`${hostKey} ${key}: ${entry.status}${entry.error ? ' ERROR ' + entry.error : ''}\n`);
      await sleep(700);
    }
    result.reducedMotion[width] = await reducedMotionCheck(browser, base, width);
    if (!linkCtx) linkCtx = ctx; else await ctx.close();
  }
  result.links = await checkLinks(linkCtx, base, linkMap);
  await linkCtx.close();
  fs.writeFileSync(path.join(OUT, 'results-' + hostKey + '.json'), JSON.stringify(result, null, 2));
  return result;
}

// --hero-only: just the hero animation check, normal motion, every page with a hero.
async function runHeroOnly(browser, hostKey) {
  const base = HOSTS[hostKey], out = { host: base, ranAt: new Date().toISOString(), hero: {} };
  for (const width of widths) {
    const mobile = width < 600;
    fs.mkdirSync(path.join(OUT, hostKey, String(width)), { recursive: true });
    const ctx = await browser.newContext({ viewport: { width, height: mobile ? 844 : 900 }, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 2 : 1 });
    for (const p of PAGES.filter((x) => !['/account', '/trainings', '/admin'].includes(x))) {
      const page = await ctx.newPage();
      try {
        await page.goto(base + p, { waitUntil: 'load', timeout: 45000 });
        await passCheckpoint(page);
        out.hero[p + ' @' + width] = await heroCheck(page);
        if (p === '/') await page.screenshot({ path: path.join(OUT, hostKey, String(width), 'home-hero-finished.png') });
      } catch (e) { out.hero[p + ' @' + width] = { error: String(e.message).slice(0, 200) }; }
      await page.close();
      process.stdout.write(`${hostKey} hero ${p} @${width}\n`);
      await sleep(500);
    }
    await ctx.close();
  }
  fs.writeFileSync(path.join(OUT, 'results-hero-' + hostKey + '.json'), JSON.stringify(out, null, 2));
}

const browser = await chromium.launch();
try {
  for (const h of hostKeys) {
    if (!HOSTS[h]) throw new Error('unknown host ' + h);
    if (process.argv.includes('--hero-only')) await runHeroOnly(browser, h);
    else await runHost(browser, h);
  }
} finally {
  await browser.close();
}
console.log('done; results in qa-out/results-<host>.json');
