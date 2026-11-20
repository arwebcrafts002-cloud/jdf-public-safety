// Lane U: static checks (plain node, no browser, no dependencies) for the mobile work.
import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'); const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const DASH = String.fromCharCode(8212);
const pub = fs.readdirSync(root).filter((f) => f.endsWith('.html') && !/^admin|^account|^trainings/.test(f));

test('fonts load from a <link> with preconnect, not a CSS @import', () => {
  for (const f of fs.readdirSync(path.join(root, 'css'))) assert.ok(!/@import/.test(read('css/' + f)), f + ' has @import');
  for (const f of pub) { const h = read(f); assert.match(h, /rel="preconnect" href="https:\/\/fonts\.googleapis\.com"/, f); assert.match(h, /fonts\.googleapis\.com\/css2\?[^"]*display=swap/, f); }
  assert.match(read('css/style.css'), /Inter Fallback[\s\S]*size-adjust/);
});
test('every page has a viewport meta and no zoom lock', () => {
  for (const f of fs.readdirSync(root).filter((x) => x.endsWith('.html'))) { const h = read(f); assert.match(h, /<meta name="viewport" content="width=device-width, initial-scale=1(\.0)?(, viewport-fit=cover)?">/, f); assert.ok(!/user-scalable=no|maximum-scale=1\b/.test(h), f + ' blocks zoom'); }
});
test('hero photos have phone-sized copies and a matching preload', () => {
  for (const f of pub) {
    const m = read(f).match(/class="hero"[^>]*background-image:url\('images\/([^'?]+)/); if (!m) continue;
    assert.ok(fs.existsSync(path.join(root, 'images/sm', m[1])), f + ' small hero missing');
    assert.match(read(f), new RegExp('rel="preload" as="image" href="images/sm/' + m[1].replace('.', '\\.') + '" media="\\(max-width: 600px\\)"'), f);
    assert.match(read('css/site-shell.css'), new RegExp('\\.hero\\[style\\*="' + m[1].replace('.jpg', '') + '"\\]'), f + ' css swap');
    assert.ok(fs.statSync(path.join(root, 'images/sm', m[1])).size < 130 * 1024, m[1] + ' small copy too big');
  }
});
test('content photos: width, height, lazy loading and srcset/sizes', () => {
  for (const f of pub) for (const t of read(f).match(/<img [^>]*images\/[^"]+\.jpg[^>]*>/g) || []) {
    if (/images\/sm\//.test(t) && !/srcset/.test(t)) continue;
    assert.match(t, /width="\d+" height="\d+"/, f + ' ' + t.slice(0, 60)); if (!/fetchpriority="high"/.test(t)) assert.match(t, /loading="lazy"/, f); /* a hero photo marked fetchpriority="high" must not be lazy */ else assert.ok(!/loading="lazy"/.test(t), f + ' hero photo is both high priority and lazy'); assert.match(t, /srcset="[^"]+" sizes="[^"]+"/, f);
  }
});
test('header logo is a small file (it shows at 76 px)', () => { assert.ok(fs.statSync(path.join(root, 'images/icon-shield.png')).size < 60 * 1024); });
test('form fields: right type, keyboard hint and autocomplete', () => {
  for (const f of fs.readdirSync(root).filter((x) => x.endsWith('.html') && !/^admin/.test(x))) for (const t of read(f).match(/<input [^>]*>/g) || []) {
    const id = (t.match(/ id="([^"]+)"/) || [])[1] || ''; const name = (t.match(/ name="([^"]+)"/) || [])[1] || '';
    if (/email/i.test(name) && !/hidden|readonly/.test(t)) assert.match(t, /type="email"/, f + ' ' + id);
    if (/phone/i.test(name)) assert.match(t, /type="tel"/, f + ' ' + id);
    if (/^(first_name|last_name|full_name|reporter_name|email|phone|reporter_phone|reporter_email|name)$/.test(name) && !/readonly/.test(t)) assert.match(t, /autocomplete="/, f + ' ' + id + ' needs autocomplete');
  }
  assert.match(read('donate.html'), /id="give-custom"[^>]*inputmode="decimal"|inputmode="decimal"[^>]*id="give-custom"/);
});
test('css: 16 px fields on phones, 44 px targets, no scroll-container on body (sticky header), one bottom bar', () => {
  const s = read('css/site-shell.css');
  assert.match(s, /input:not\(\[type=checkbox\]\)[^{]*\{ font-size: 16px !important; \}/);
  assert.match(s, /html\.nav-open[^{]*\{ overflow: hidden; \}/);
  assert.match(s, /body\.has-sticky\.sticky-on \.w-root:not\(\.is-open\)[^}]*visibility: hidden/);
  assert.match(read('css/style.css'), /body \{[^}]*overflow-x: clip/);
  assert.ok(!/overflow-x: hidden !important/.test(read('css/style.css').slice(read('css/style.css').indexOf('body, html'))), 'body/html must not be scroll containers');
  assert.match(read('css/donate.css'), /\.x-pane \.x-btn-give \{[^}]*position: sticky/);
  for (const f of ['css/staff-app.css', 'css/member-app.css', 'css/portal.css']) assert.match(read(f), /Lane U/, f);
});
test('main.js: menu locks scroll, closes on link, Escape and resize; widget steps away from forms', () => {
  const m = read('js/main.js'); assert.match(m, /nav-open/); assert.match(m, /Close menu/); assert.match(m, /e\.target\.closest\('a'\)/); assert.match(m, /innerWidth > 1080/);
  assert.match(read('js/widget.js'), /pageForms/); assert.match(read('js/motion.js'), /sticky-on/);
});
test('911 stays first: menu, bar and header', () => {
  const m = read('js/motion.js'); assert.ok(m.indexOf('s-911') < m.indexOf('s-hot') && m.indexOf('s-hot') < m.indexOf('s-don'));
  // give.html (19 Nov) is a standalone page with its own minimal header and footer: no drawer, but 911 first must still be said.
  for (const f of pub.filter((x) => x !== 'give.html' && x !== 'flyer.html' && x !== 'ambassador-join.html' && x !== 'sample.html')) { const h = read(f); assert.ok(h.indexOf('class="mobile-911"') > 0 && h.indexOf('class="mobile-911"') < h.indexOf('class="mobile-nav-group"'), f); assert.ok(!/nav-911/.test(h), f + ' header 911 chip is back'); }
  const g = read('give.html'); assert.match(g, /<a href="tel:911">In an emergency, call 911 first\.<\/a>/); assert.match(g, /<a href="tel:911">911 comes first\.<\/a>/);
});
test('no em dashes in anything this lane wrote', () => { for (const f of ['tests/u/static.test.mjs', 'tests/u/behavior.mjs', 'tests/u/audit.mjs']) assert.ok(!read(f).includes(DASH), f); const s = read('css/site-shell.css'); assert.ok(!s.slice(s.indexOf('Lane U: mobile')).includes(DASH)); });
