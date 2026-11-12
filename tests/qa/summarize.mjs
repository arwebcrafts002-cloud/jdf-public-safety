// Lane QA: digest of qa-out/results-<host>.json (from browser-pass.mjs). Plain node, no deps.
// Usage (from the repo root): node tests/qa/summarize.mjs [staging|production ...]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const hosts = process.argv.slice(2).length ? process.argv.slice(2) : ['staging', 'production'];
const uniq = (arr, key) => { const m = new Map(); for (const x of arr) { const k = key(x); m.set(k, (m.get(k) || { ...x, count: 0, keys: new Set() })); m.get(k).count++; m.get(k).keys.add(x.key); } return [...m.values()]; };

for (const h of hosts) {
  const file = path.join(ROOT, 'qa-out', 'results-' + h + '.json');
  if (!fs.existsSync(file)) { console.log('no results for ' + h); continue; }
  const r = JSON.parse(fs.readFileSync(file, 'utf8'));
  console.log('\n######## ' + h + '  ' + r.host + '  ran ' + r.ranAt);

  console.log('\n-- page status');
  for (const [k, e] of Object.entries(r.pages)) {
    const a = e.audit || {};
    const flags = [];
    if (e.error) flags.push('ERROR ' + e.error.slice(0, 80));
    if (e.status !== 200) flags.push('status ' + e.status);
    if (e.checkpoint) flags.push('checkpoint');
    if (e.finalUrl && !e.finalUrl.includes(k.split(' @')[0].replace(/^\/$/, '/'))) flags.push('ended at ' + e.finalUrl);
    if (a.overflow && (a.overflow.canScrollX || a.overflow.offenders.length)) flags.push('overflow x: canScroll=' + a.overflow.canScrollX + ' ' + a.overflow.offenders.map((o) => o.el + '[' + o.left + '..' + o.right + ']').join(' '));
    if (a.overlaps && a.overlaps.length) flags.push(a.overlaps.length + ' text overlaps: ' + a.overlaps.slice(0, 3).map((o) => JSON.stringify(o.a) + '/' + JSON.stringify(o.b) + ' @' + o.at).join('; '));
    if (a.clipped && a.clipped.length) flags.push('clipped: ' + a.clipped.map((c) => c.el + ' ' + JSON.stringify(c.text)).join('; '));
    const imgs = (a.images || []);
    const broken = imgs.filter((i) => i.broken), stretched = imgs.filter((i) => i.stretched), pending = imgs.filter((i) => i.pending);
    if (broken.length) flags.push('broken img: ' + broken.map((i) => i.src).join(' '));
    if (stretched.length) flags.push('stretched img: ' + stretched.map((i) => i.src.split('/').pop() + ' x' + i.stretched + ' ' + i.rendered + ' nat ' + i.natural).join(' '));
    if (pending.length) flags.push('img not loaded: ' + pending.map((i) => i.src.split('/').pop()).join(' '));
    if (a.badAnchors && a.badAnchors.length) flags.push('anchors without target: ' + a.badAnchors.join(' '));
    if (a.blankNoRel && a.blankNoRel.length) flags.push('target=_blank without noopener: ' + a.blankNoRel.length);
    if (a.meta && a.meta.h1 !== 1) flags.push('h1 count ' + a.meta.h1);
    if (a.meta && a.meta.canonical && !/^https:\/\/www\.lajdf\.com\//.test(a.meta.canonical)) flags.push('canonical ' + a.meta.canonical);
    if (e.hero && e.hero.hero && (e.hero.finishedMs === null || e.hero.wordsNotVisible || !e.hero.h1Visible)) flags.push('hero: ' + JSON.stringify({ finishedMs: e.hero.finishedMs, still: e.hero.stillRunning, hiddenWords: e.hero.wordsNotVisible, h1Visible: e.hero.h1Visible }));
    if (e.reveal && e.reveal.stuck) flags.push('reveal stuck ' + e.reveal.stuck + '/' + e.reveal.total + ' ' + e.reveal.examples.join(', '));
    if (e.sticky && e.sticky.present && (e.sticky.overlapsWidgetFab || e.sticky.coversLastFooterLine)) flags.push('sticky: ' + JSON.stringify({ overlapsFab: e.sticky.overlapsWidgetFab, coversFooter: e.sticky.coversLastFooterLine }));
    if (a.order911 && /report-concern|contact/.test(k)) flags.push('911: ' + JSON.stringify(a.order911));
    if (a.portalView && a.portalView.length) flags.push('portal view: ' + a.portalView.join(','));
    console.log(k.padEnd(28) + (flags.length ? flags.join('\n' + ' '.repeat(28)) : 'ok'));
  }

  console.log('\n-- console errors/warnings (deduped)');
  for (const c of uniq(r.console, (x) => x.type + x.text)) console.log('  [' + c.type + '] x' + c.count + ' ' + c.text.slice(0, 200) + '  on ' + [...c.keys].slice(0, 4).join(', '));
  console.log('-- page errors');
  for (const c of uniq(r.pageErrors, (x) => x.text)) console.log('  x' + c.count + ' ' + c.text.slice(0, 200) + '  on ' + [...c.keys].slice(0, 4).join(', '));
  console.log('-- failed requests');
  for (const c of uniq(r.failed, (x) => x.url + x.error)) console.log('  x' + c.count + ' ' + c.error + ' ' + c.url.slice(0, 140) + '  on ' + [...c.keys].slice(0, 3).join(', '));
  console.log('-- HTTP >= 400 responses');
  for (const c of uniq(r.badResponses, (x) => x.url + x.status)) console.log('  x' + c.count + ' ' + c.status + ' ' + c.type + ' ' + c.url.slice(0, 140) + '  on ' + [...c.keys].slice(0, 3).join(', '));

  console.log('-- links checked: ' + r.links.length);
  for (const l of r.links.filter((l) => l.status === 'error' || l.status === 'bad-url' || l.status >= 400 || l.challenged)) console.log('  ' + l.status + (l.challenged ? ' (checkpoint)' : '') + ' ' + l.url + (l.error ? ' ' + l.error : '') + '  from ' + l.from.join(', '));
  const redirected = r.links.filter((l) => l.finalUrl);
  if (redirected.length) console.log('  redirected: ' + redirected.length + ' e.g. ' + redirected.slice(0, 3).map((l) => l.url + ' -> ' + l.finalUrl).join(' | '));

  console.log('-- widget');
  for (const [k, e] of Object.entries(r.pages)) if (e.widgetCheck) console.log('  ' + k + ' ' + JSON.stringify(e.widgetCheck));
  console.log('-- coin');
  for (const [k, e] of Object.entries(r.pages)) if (e.coin) console.log('  ' + k + ' ' + JSON.stringify(e.coin));
  console.log('-- hero');
  for (const [k, e] of Object.entries(r.pages)) if (e.hero && e.hero.hero) console.log('  ' + k + ' ' + JSON.stringify({ ms: e.hero.finishedMs, words: e.hero.words, canvas: e.hero.canvas, ready: e.hero.ready, hidden: e.hero.wordsNotVisible, h1: e.hero.h1Text }));
  console.log('-- sticky bar');
  for (const [k, e] of Object.entries(r.pages)) if (e.sticky) console.log('  ' + k.padEnd(28) + JSON.stringify(e.sticky.present ? { on: e.sticky.on, display: e.sticky.display, rect: e.sticky.rect, links: e.sticky.links, overlapsFab: e.sticky.overlapsWidgetFab, coversFooter: e.sticky.coversLastFooterLine } : { present: false }));
  console.log('-- reduced motion');
  console.log('  ' + JSON.stringify(r.reducedMotion));
  console.log('-- logo and oversized images (first page per width)');
  for (const [k, e] of Object.entries(r.pages)) if (/^\/ @/.test(k) && e.audit) console.log('  ' + k + ' ' + JSON.stringify(e.audit.images.filter((i) => i.logo || i.oversized).map((i) => i.src.split('/').pop() + ' ' + i.rendered + ' nat ' + i.natural + ' fit ' + i.fit)));
  console.log('-- meta (home @1440)');
  const home = r.pages['/ @1440'];
  if (home && home.audit) console.log('  ' + JSON.stringify(home.audit.meta));
  const mt = Object.entries(r.pages).filter(([, e]) => e.audit && e.audit.meta).map(([k, e]) => [k, e.audit.meta]);
  const noDesc = mt.filter(([, m]) => !m.description).map(([k]) => k), noCanon = mt.filter(([, m]) => !m.canonical).map(([k]) => k);
  if (noDesc.length) console.log('  no meta description: ' + noDesc.join(', '));
  if (noCanon.length) console.log('  no canonical: ' + noCanon.join(', '));
}
