// Lane flyer: the vendored QR generator (checked by an independent mini decoder written here: format bits, mask,
// Reed-Solomon syndromes, byte payload), the flyer page, the member QR/flyer buttons, and the give.html link. Offline.
// Run: node --test tests/flyer/
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const QR = require('../../js/vendor/qrcode.js');
const read = (f) => fs.readFileSync(new URL('../../' + f, import.meta.url), 'utf8');

// ---- independent decoder (versions 1 to 4, levels M and Q) ----
const EXP = new Array(512), LOG = new Array(256);
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11d; }
for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);
const BLOCKS = { '1M': [1, 16, 10], '1Q': [1, 13, 13], '2M': [1, 28, 16], '2Q': [1, 22, 22], '3M': [1, 44, 26], '3Q': [2, 17, 18], '4M': [2, 32, 18], '4Q': [2, 24, 26] };
const ALIGN = { 2: [6, 18], 3: [6, 22], 4: [6, 26] };
const FMT_LEVEL = { 1: 'M', 3: 'Q' };   // 2-bit indicator: L=01, M=00, Q=11, H=10
function decode(m) {
  const n = m.length, v = (n - 17) / 4, b = (r, c) => (m[r][c] ? 1 : 0);
  assert.ok(Number.isInteger(v) && v >= 1 && v <= 4, 'version 1-4, got ' + v);
  // format information (copy 1), then BCH check against all 32 valid words
  // spec order, bit 0 first: column 8 rows 0-5, (7,8), (8,8), (8,7), then row 8 columns 5 down to 0
  const bits = []; for (let i = 0; i <= 5; i++) bits.push(b(i, 8)); bits.push(b(7, 8), b(8, 8), b(8, 7)); for (let i = 5; i >= 0; i--) bits.push(b(8, i));
  let word = 0; bits.forEach((x, i) => { word |= x << i; });
  let found = -1;
  for (let d = 0; d < 32; d++) {
    let r = d << 10; for (let i = 14; i >= 10; i--) if (r & (1 << i)) r ^= 0x537 << (i - 10);
    if ((((d << 10) | r) ^ 0x5412) === word) found = d;
  }
  assert.ok(found >= 0, 'format information must be a valid BCH word');
  const level = { 1: 'L', 0: 'M', 3: 'Q', 2: 'H' }[found >> 3], mask = found & 7;
  // function pattern map
  const fn = Array.from({ length: n }, () => new Array(n).fill(false));
  const box = (r0, c0, h, w) => { for (let r = r0; r < r0 + h; r++) for (let c = c0; c < c0 + w; c++) if (r >= 0 && c >= 0 && r < n && c < n) fn[r][c] = true; };
  box(0, 0, 9, 9); box(0, n - 8, 9, 8); box(n - 8, 0, 8, 9); box(6, 0, 1, n); box(0, 6, n, 1);
  if (ALIGN[v]) { const p = ALIGN[v]; for (const r of p) for (const c of p) { if (!((r === 6 && c === 6) || (r === 6 && c === p[1] && false))) {} } box(p[1] - 2, p[1] - 2, 5, 5); }
  const maskFn = [(r, c) => (r + c) % 2 === 0, (r) => r % 2 === 0, (r, c) => c % 3 === 0, (r, c) => (r + c) % 3 === 0, (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0, (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0, (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0, (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0][mask];
  const out = []; let cur = 0, k = 0, up = true;
  for (let c = n - 1; c > 0; c -= 2) {
    if (c === 6) c--;
    for (let i = 0; i < n; i++) {
      const r = up ? n - 1 - i : i;
      for (const cc of [c, c - 1]) if (!fn[r][cc]) { cur = (cur << 1) | (b(r, cc) ^ (maskFn(r, cc) ? 1 : 0)); if (++k === 8) { out.push(cur); cur = 0; k = 0; } }
    }
    up = !up;
  }
  const [nb, dcw, ecw] = BLOCKS[v + level];
  assert.equal(out.length >= nb * (dcw + ecw), true, 'codeword count');
  const blocks = Array.from({ length: nb }, () => []);
  for (let i = 0; i < dcw; i++) for (let j = 0; j < nb; j++) blocks[j].push(out[i * nb + j]);
  for (let i = 0; i < ecw; i++) for (let j = 0; j < nb; j++) blocks[j].push(out[nb * dcw + i * nb + j]);
  for (const blk of blocks) for (let s = 0; s < ecw; s++) {   // every Reed-Solomon syndrome must be zero
    let acc = 0; for (const cw of blk) acc = mul(acc, EXP[s]) ^ cw;
    assert.equal(acc, 0, 'Reed-Solomon syndrome ' + s);
  }
  const data = blocks.flatMap((x) => x.slice(0, dcw)); // (blocks are equal-sized for the versions tested)
  const bs = data.flatMap((x) => [...x.toString(2).padStart(8, '0')].map(Number));
  const take = (len, at) => parseInt(bs.slice(at, at + len).join(''), 2);
  assert.equal(take(4, 0), 4, 'byte mode');
  const len = take(8, 4); let s = '';
  for (let i = 0; i < len; i++) s += String.fromCharCode(take(8, 12 + i * 8));
  return { text: s, version: v, level, mask };
}

test('QR: payloads round-trip through an independent decoder (format bits, mask, Reed-Solomon, bytes)', () => {
  const cases = [
    ['https://www.lajdf.com/give', 'Q'], ['https://www.lajdf.com/give', 'M'],
    ['https://www.lajdf.com/give?a=dana-cohen', 'Q'], ['https://www.lajdf.com/give?a=dana-cohen', 'M'],
    ['https://www.lajdf.com/give?a=a1-b2-c3-d4-e5', 'Q'], ['HELLO', 'M'], ['https://www.lajdf.com/', 'Q'],
  ];
  for (const [text, level] of cases) {
    const m = QR.matrix(text, level), d = decode(m);
    assert.equal(d.text, text); assert.equal(d.level, level);
  }
});

test('QR: finder patterns and the dark module are in place; svg is valid and self-contained', () => {
  const m = QR.matrix('https://www.lajdf.com/give', 'Q'), n = m.length;
  for (const [r, c] of [[0, 0], [0, n - 7], [n - 7, 0]]) {
    for (let i = 0; i < 7; i++) for (let j = 0; j < 7; j++) {
      const edge = i === 0 || j === 0 || i === 6 || j === 6, core = i >= 2 && i <= 4 && j >= 2 && j <= 4;
      assert.equal(m[r + i][c + j], edge || core);
    }
  }
  assert.equal(m[n - 8][8], true, 'dark module');
  const svg = QR.svg('https://www.lajdf.com/give', { level: 'Q', quiet: 4, size: 300 });
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 (\d+) \1"/);
  assert.ok(!/http:\/\/(?!www\.w3\.org)/.test(svg) && !/<script|href=/.test(svg));
  assert.equal(QR.svg('x', { quiet: 0 }).match(/viewBox="0 0 (\d+)/)[1], '21');
});

test('QR: vendored file keeps the MIT licence header and needs no network', () => {
  const f = read('js/vendor/qrcode.js');
  assert.match(f, /Copyright \(c\) 2009 Kazuhiko Arase/); assert.match(f, /Licensed under the MIT license/);
  assert.ok(!/fetch\(|XMLHttpRequest|import\(|WebSocket/.test(f));
});

test('flyer.html: Letter page facts, noindex, not in the sitemap, print button hidden when printing', () => {
  const h = read('flyer.html'), css = read('css/flyer.css');
  assert.match(h, /name="robots" content="noindex/);
  assert.ok(!/flyer/.test(read('sitemap.xml')));
  for (const s of ['$250,000', 'About $90', '$180', 'about 2 hours', '$1,800', 'about 20 hours', '501(c)(3) nonprofit, EIN 42-2805708', 'tax-deductible to the extent permitted by law', 'www.lajdf.com', 'In an emergency, call 911 first.', 'images/jdf-shield-800.png', 'Print or save as PDF', 'js/vendor/qrcode.js', 'css/flyer.css'])
    assert.ok(h.includes(s), s);
  assert.ok(!/[—–]/.test(h + css + read('js/flyer.js')), 'no em or en dashes');
  assert.match(css, /@page\s*\{\s*size:\s*8\.5in 11in;\s*margin:\s*0/);
  assert.match(css, /@media print[\s\S]*\.f-bar\s*\{\s*display:\s*none/);
  assert.match(css, /\.is-square \.f-sheet\s*\{\s*width:\s*1080px;\s*height:\s*1080px/);
  assert.ok(h.indexOf('call 911') > 0 && !/Pico|Beverlywood/i.test(h));
});

test('flyer.js: slug validated, personal link and name only from the public card, name set as text', () => {
  const j = read('js/flyer.js');
  assert.match(j, /get\('a'\)/); assert.match(j, /\/api\/ambassadors\?a=/); assert.match(j, /format'\) === 'square'/);
  assert.match(j, /https:\/\/www\.lajdf\.com\/give/); assert.match(j, /Shared by /);
  assert.ok(!/innerHTML\s*=\s*[^;]*(name|display_name)/.test(j.replace(/\$\('f-qr'\)\.innerHTML[^;]*;/, '')), 'name never goes in as HTML');
  assert.ok(!/localStorage|sessionStorage|document\.cookie/.test(j));
});

test('flyer.js runs: plain link, personal link with name, unknown ambassador, API down, square', async () => {
  const run = async ({ search, api }) => {
    const els = {}; const mk = (id) => (els[id] = { id, hidden: false, textContent: '', innerHTML: '', style: {}, children: [], appendChild(c) { this.children.push(c); }, addEventListener() {} });
    ['f-qr', 'f-url', 'f-by', 'f-print', 'f-sheet', 'f-stage'].forEach(mk);
    const cls = new Set(); const document = { title: '', head: { appendChild() {} }, body: { classList: { add: (c) => cls.add(c) } }, documentElement: { clientWidth: 1200, classList: { add: (c) => cls.add(c) } }, getElementById: (i) => els[i], createElement: () => ({ style: {}, appendChild() {} }), createTextNode: (t) => ({ t }) };
    let fetched = null; const w = { JDFQR: QR, addEventListener() {}, print() {}, location: { search } };
    const fn = new Function('window', 'document', 'location', 'fetch', 'URLSearchParams', 'setTimeout', 'clearTimeout', read('js/flyer.js'));
    fn(w, document, w.location, async (u) => { fetched = u; return api(u); }, URLSearchParams, setTimeout, clearTimeout);
    await new Promise((r) => setTimeout(r, 30));
    return { els, cls, fetched };
  };
  let r = await run({ search: '', api: () => { throw new Error('should not call'); } });
  assert.equal(r.fetched, null); assert.equal(r.els['f-url'].textContent, 'www.lajdf.com/give'); assert.equal(r.els['f-by'].hidden, true);
  const decodeSvg = (svg) => { const n = +svg.match(/viewBox="0 0 (\d+)/)[1]; const g = Array.from({ length: n }, () => Array(n).fill(false)); for (const [, x, y] of svg.matchAll(/M(\d+) (\d+)h1v1h-1z/g)) g[+y][+x] = true; return decode(g).text; };
  assert.equal(decodeSvg(r.els['f-qr'].innerHTML), 'https://www.lajdf.com/give');

  const card = { ok: true, campaign: {}, ambassador: { slug: 'dana-cohen', display_name: 'Dana <b>Cohen</b>' } };
  r = await run({ search: '?a=Dana-Cohen', api: async () => ({ ok: true, json: async () => card }) });
  assert.match(r.fetched, /\/api\/ambassadors\?a=dana-cohen$/);
  assert.equal(decodeSvg(r.els['f-qr'].innerHTML), 'https://www.lajdf.com/give?a=dana-cohen');
  assert.equal(r.els['f-by'].hidden, false); assert.equal(r.els['f-by'].children[1].textContent, 'Dana <b>Cohen</b>');

  r = await run({ search: '?a=nobody-here', api: async () => ({ ok: true, json: async () => ({ ok: true, campaign: {}, ambassador: null }) }) });
  assert.equal(decodeSvg(r.els['f-qr'].innerHTML), 'https://www.lajdf.com/give'); assert.equal(r.els['f-by'].hidden, true);

  r = await run({ search: '?a=dana-cohen', api: async () => { throw new Error('offline'); } });
  assert.equal(decodeSvg(r.els['f-qr'].innerHTML), 'https://www.lajdf.com/give?a=dana-cohen'); assert.equal(r.els['f-by'].hidden, true);

  r = await run({ search: '?a=../../x&format=square', api: () => { throw new Error('bad slug must not fetch'); } });
  assert.equal(r.fetched, null); assert.ok(r.cls.has('is-square'));
});

test('member Ambassador tab: QR and flyer buttons are additive, approved only; give.html has one flyer link', () => {
  const m = read('js/member-app.js');
  assert.match(m, /Show my QR code/); assert.match(m, /Print my flyer/); assert.match(m, /flyer\.html\?a=/); assert.match(m, /toBlob/); assert.match(m, /image\/png/);
  assert.match(m, /a\.status !== 'approved'/);
  const g = read('give.html');
  assert.equal((g.match(/href="flyer\.html"/g) || []).length, 1);
  assert.ok(g.indexOf('href="flyer.html"') > g.indexOf('g-join-note'));
});
