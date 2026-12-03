// Lane campaign2 (19 Nov 2026): recent gifts on the year-end page and each ambassador's page, the clickable leaderboard,
// the hate-crime stat band on /give, the square flyer PNG, and merch pickup. Offline: in-memory fakes, a stub canvas,
// nothing reaches a real service. Run: node --test tests/campaign2/
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { FakeDb, FakeSquare, install, mockRes, setEnv, require } from '../a/harness.mjs';
import { makeFakeDb, makeRes, makeSender, uuid } from '../c/fake-db.mjs';

setEnv();
const A = require('../../api/_lib/ambassadors.js');
const api = require('../../api/ambassadors.js');
const M = require('../../api/_lib/merch.js');
const merchHandler = require('../../api/merch-order.js');
const admin = require('../../api/admin-tools.js');
const E = require('../../api/_lib/email.js');
const QR = require('../../js/vendor/qrcode.js');
const read = (f) => fs.readFileSync(new URL('../../' + f, import.meta.url), 'utf8');

/* ================================================================== recent gifts */
const NOW = new Date('2026-12-01T20:00:00.000Z');
const CAMPAIGN = () => ({ slug: 'year-end-2026', title: 'Year-end campaign 2026', goal_cents: 25000000, starts_at: '2026-11-22T08:00:00.000Z', ends_at: '2027-01-01T07:59:59.000Z', offline_cents: 900000, offline_donors: 4, active: true });
const hrs = (h) => new Date(NOW.getTime() - h * 3600e3).toISOString();

function world() {
  const donor = (first, last, email) => ({ id: uuid(), first_name: first, last_name: last, email });
  const dana = donor('dana', 'COHEN', 'dana.cohen@example.org'), eli = donor('Eli', 'Levi-Stern', 'eli@example.org'), noa = donor('Noa', '', 'noa@example.org');
  const hidden = donor('Secret', 'Person', 'secret@example.org'), full = donor('Miriam Ruth', 'Goldberg', 'mg@example.org');
  const amb = { id: uuid(), profile_id: uuid(), slug: 'avi-sample', display_name: 'Avi Sample', bio: '', status: 'approved', show_on_leaderboard: true, goal_cents: 100000, created_at: hrs(500), approved_at: hrs(400) };
  const g = (over) => Object.assign({ id: uuid(), amount_cents: 18000, refunded_cents: 0, status: 'completed', is_anonymous: false, dedication_type: 'memory', dedication_name: 'Private Dedication Name' }, over);
  const donations = [
    g({ paid_at: hrs(1), donor_id: dana.id, donor_email: dana.email, ambassador_id: amb.id }),                       // Dana C., through Avi
    g({ paid_at: hrs(2), donor_id: hidden.id, donor_email: hidden.email, is_anonymous: true, amount_cents: 50000 }),   // chose anonymous
    g({ paid_at: hrs(3), donor_id: eli.id, donor_email: eli.email, amount_cents: 36088, fee_covered: true, fee_cents: 1088 }),   // shows $350
    g({ paid_at: hrs(4), donor_id: noa.id, donor_email: noa.email, ambassador_id: amb.id }),                         // no last name: "Noa"
    g({ paid_at: hrs(5), donor_id: null, donor_email: 'nobody@example.org' }),                                         // no donor record: Anonymous
    g({ paid_at: hrs(6), donor_id: dana.id, donor_email: dana.email, status: 'partially_refunded', refunded_cents: 1000 }),   // refunded in part: not listed
    g({ paid_at: hrs(7), donor_id: dana.id, donor_email: dana.email, status: 'refunded', refunded_cents: 18000 }),
    g({ paid_at: hrs(8), donor_id: dana.id, donor_email: dana.email, status: 'pending' }),
    g({ paid_at: '2026-11-20T10:00:00.000Z', donor_id: eli.id, donor_email: eli.email }),                              // before the window
    g({ paid_at: hrs(9), donor_id: full.id, donor_email: full.email }),                                                // "Miriam G."
    ...Array.from({ length: 8 }, (_, i) => g({ paid_at: hrs(30 + i * 24), donor_id: eli.id, donor_email: eli.email, amount_cents: 3600 })),
  ];
  const db = makeFakeDb({ campaigns: [CAMPAIGN()], ambassadors: [amb], donors: [dana, eli, noa, hidden, full], donations, profiles: [], donation_intents: [] });
  return { db, amb, donors: { dana, eli, noa, hidden, full } };
}
async function get(w, query) {
  const res = makeRes();
  await api({ method: 'GET', headers: {}, query: query || {} }, res, { ctx: { db: w.db, now: () => NOW } });
  return { status: res.statusCode, body: res.body, headers: res.headers };
}

test('recent gifts: newest first, ten at most, "First Last" or Anonymous, amount after a covered fee, completed only', async () => {
  const w = world();
  const r = await get(w, {});
  assert.equal(r.status, 200);
  const list = r.body.recent;
  // One row per donor (lane teams, 19 Nov): Eli's eight older gifts and Dana's refunded ones do not repeat them.
  assert.equal(list.length, 6);
  assert.deepEqual(list.map((x) => x.name), ['Dana Cohen', 'Anonymous', 'Eli Levi-Stern', 'Noa', 'Anonymous', 'Miriam Goldberg']);
  assert.deepEqual(list.slice(0, 6).map((x) => x.amount_cents), [18000, 50000, 35000, 18000, 18000, 18000]);
  assert.equal(list[0].at, hrs(1));
  for (let i = 1; i < list.length; i++) assert.ok(list[i - 1].at >= list[i].at, 'newest first');
  assert.ok(list.every((x) => Object.keys(x).sort().join() === 'amount_cents,at,name'), 'only name, amount and time');
  assert.match(r.headers['cache-control'], /s-maxage=30/, 'cached briefly with the rest of the answer');
  // Offline gifts count toward the total but are never listed.
  assert.equal(r.body.campaign.raised_cents > list.reduce((s, x) => s + x.amount_cents, 0), true);
});

test('recent gifts never leak an email, a middle name, an id, a dedication or the ambassador', async () => {
  const w = world();
  const r = await get(w, { a: 'avi-sample' });
  const text = JSON.stringify(r.body);
  const d = w.donors;
  for (const leak of ['@', 'COHEN', 'Ruth', 'Secret', 'Person', 'Private Dedication', 'memory', 'donor_id', 'profile_id', w.amb.profile_id, d.dana.id, d.eli.id, d.hidden.id, ...w.db.tables.donations.map((x) => x.id)]) {
    assert.ok(!text.includes(leak), 'public answer leaks ' + leak);
  }
});

test('recent gifts: an ambassador page lists only the gifts through that link; the general list has everyone', async () => {
  const w = world();
  const r = await get(w, { a: 'avi-sample' });
  assert.deepEqual(r.body.ambassador.recent.map((x) => x.name), ['Dana Cohen', 'Noa']);
  assert.equal(r.body.recent.length, 6);
  w.db.tables.ambassadors[0].status = 'paused';   // the fake copies its seed: change the stored row
  const p = await get(w, { a: 'avi-sample' });
  assert.equal(p.body.ambassador, null, 'no card, and so no list, for a paused ambassador');
});

test('recent gifts: anonymous is respected however it is stored, and a failed name read means Anonymous', async () => {
  const c = CAMPAIGN();
  const id = uuid();
  const base = { id: uuid(), amount_cents: 1800, status: 'completed', paid_at: hrs(1), donor_id: id };
  const names = { [id]: 'Dana C.' };
  assert.equal(A.publicGift(Object.assign({}, base, { is_anonymous: true }), names).name, 'Anonymous');
  assert.equal(A.publicGift(Object.assign({}, base, { is_anonymous: undefined }), names).name, 'Anonymous', 'column not read: anonymous');
  assert.equal(A.publicGift(Object.assign({}, base, { is_anonymous: null }), names).name, 'Anonymous');
  assert.equal(A.publicGift(Object.assign({}, base, { is_anonymous: false }), names).name, 'Dana C.');
  assert.equal(A.publicGift(Object.assign({}, base, { is_anonymous: false }), {}).name, 'Anonymous', 'no recognition name on file');
  const failing = { rest: async () => { throw new Error('down'); } };
  assert.deepEqual(await A.donorNames(failing, [Object.assign({}, base, { is_anonymous: false })]), {});
  assert.equal(A.pickRecent(c, [Object.assign({}, base, { refunded_cents: 1 })]).length, 0, 'any refund keeps a gift off the list');
});

test('recent gifts: strictly newest first by paid_at instant, whatever the timestamp spelling; no duplicates', () => {
  const c = CAMPAIGN();
  const g = (id, paid_at, email) => ({ id, amount_cents: 1800, refunded_cents: 0, status: 'completed', paid_at, donor_id: null, donor_email: email, is_anonymous: true });
  const rows = [
    g('a', '2026-11-23T10:00:00+00:00', 'a@x.org'),        // Supabase style
    g('b', '2026-11-30T19:00:00.000Z', 'b@x.org'),          // newest, Z style
    g('c', '2026-11-24T02:00:00-08:00', 'c@x.org'),         // 10:00Z on the 24th, offset style (text-compares as oldest-looking)
    g('d', '2026-11-29T12:00:00.123456+00:00', 'd@x.org'),  // fractional seconds
    g('e', '2026-11-25 09:00:00+00', 'e@x.org'),            // space separator
    g('f', '2026-11-29T12:00:00.123456+00:00', 'f@x.org'),  // tie with d: id breaks it
  ];
  const out = A.pickRecent(c, rows, null, 50).map((d) => d.id);
  assert.deepEqual(out, ['b', 'f', 'd', 'e', 'c', 'a']);
  assert.equal(new Set(out).size, out.length, 'no duplicates');
  assert.deepEqual(A.pickRecent(c, rows.slice().reverse(), null, 50).map((d) => d.id), out, 'input order does not matter');
  const ts = A.pickRecent(c, rows, null, 50).map((d) => Date.parse(A.publicGift(d, {}).at));
  ts.forEach((t, i) => { if (i) assert.ok(ts[i - 1] >= t, 'public times descend'); });
});

test('give.js: Show all restores the newest-first order the ticker rotated', () => {
  const src = read('js/give.js');
  assert.match(src, /var order = Array\.prototype\.slice\.call\(ol\.children\)/);
  assert.match(src, /more\.onclick = function \(\) \{[^}]*restore\(\);/);
  assert.doesNotMatch(src, /\.sort\(/, 'the client never reorders gifts');
});

test('publicName: first word of the first name, the full last name, tidy capitals, no stray characters', () => {
  assert.equal(A.publicName('dana', 'cohen'), 'Dana Cohen');
  assert.equal(A.publicName('DANA', 'COHEN'), 'Dana Cohen');
  assert.equal(A.publicName('Miriam Ruth', 'Goldberg'), 'Miriam Goldberg');
  assert.equal(A.publicName('Noa', ''), 'Noa');
  assert.equal(A.publicName('', 'Cohen'), '');
  assert.equal(A.publicName('<b>Dana</b>', 'x@y.com'), 'Dana X.');
  assert.equal(A.publicName('123', 'Cohen'), '');
  assert.equal(A.publicName('Éva', 'Ödön'), 'Éva Ödön');
  assert.equal(A.publicName("o'brien", "d'angelo"), "O'Brien D'Angelo");
});

test('recent gifts in the browser: relative times, names as text, the ambassador empty state, links on every leaderboard row', () => {
  const j = read('js/give.js');
  assert.ok(!/innerHTML\s*=[^;]*\b(g\.name|name)\b/.test(j.slice(j.indexOf('function drawRecent'), j.indexOf('function drawAmbassador'))), 'names go in as text');
  assert.match(j, /No gifts through this page yet\. Yours can be the first\./);
  assert.match(j, /href="give\.html\?a=' \+ encodeURIComponent\(r\.slug\)/);
  assert.match(j, /aria-current="page"/);
  // ago(): run the file with a tiny DOM stand-in and use what it exposes.
  const els = {};
  const node = () => ({ textContent: '', hidden: true, style: {}, classList: { add() {}, toggle() { return false; }, contains() { return false; } }, setAttribute() {}, removeAttribute() {}, querySelector() { return null; }, appendChild() {}, addEventListener() {}, getAttribute() { return ''; } });
  const document = { getElementById: (id) => (els[id] = els[id] || node()), querySelectorAll: () => [], createElement: node, title: '' };
  const win = { matchMedia: () => ({ matches: true }) };
  new Function('window', 'document', 'location', 'sessionStorage', 'localStorage', 'URLSearchParams', 'requestAnimationFrame', j)(win, document, { search: '', href: 'https://www.lajdf.com/give' }, { getItem() { return null; }, setItem() {} }, { getItem() { return null; }, setItem() {} }, URLSearchParams, (f) => f());
  const ago = win.JDFGive.ago, t = Date.parse('2026-12-01T20:00:00Z');
  assert.equal(ago('2026-12-01T19:59:30Z', t), 'just now');
  assert.equal(ago('2026-12-01T19:55:00Z', t), '5 minutes ago');
  assert.equal(ago('2026-12-01T19:00:00Z', t), '1 hour ago');
  assert.equal(ago('2026-12-01T18:00:00Z', t), '2 hours ago');
  assert.equal(ago('2026-11-30T18:00:00Z', t), 'yesterday');
  assert.equal(ago('2026-11-28T18:00:00Z', t), '3 days ago');
  assert.equal(ago('2026-11-10T18:00:00Z', t), 'Nov 10');
});

test('donate form: the anonymous box says what unticked means; give.html has the list, the stat band and the FAQ line', () => {
  const d = read('donate.html');
  assert.match(d, /<b>Keep my gift anonymous\.<\/b>[^<]*<br><small>Left unticked, your first and last name may appear under Recent gifts on our campaign page\.<\/small>/);
  const g = read('give.html'), home = read('index.html');
  assert.ok(g.includes('id="g-recent"') && g.includes('id="g-recent-list"'));
  // The stat band: the home page's sourced wording, after the case and before the giving levels.
  const s80 = 'of every religious hate crime reported anywhere in Los Angeles County in 2024 targeted Jewish people';
  const s54 = 'of hate-crime victimizations are never reported to police (U.S. Bureau of Justice Statistics, 2011-2015)';
  assert.ok(home.includes(s80) && home.includes(s54), 'the home page still has these exact lines');
  // 3 Dec (Brandon: "very wordy"): /give uses a short form of the same two figures, with the sources underneath.
  assert.ok(g.includes('<dt>80%</dt><dd>of religious hate crimes reported in LA County in 2024 targeted Jewish people</dd>') && g.includes('<dt>54%</dt><dd>of hate-crime victimizations go unreported to police</dd>'));
  const band = g.indexOf('class="g-stats"');
  assert.ok(band < g.indexOf('class="g-does"') && band < g.indexOf('class="g-levels"'));
  assert.match(g, /Sources: Los Angeles County hate crime data \(2024\); U\.S\. Bureau of Justice Statistics \(2011-2015\)\./);
  assert.match(g, /first and last name may appear under Recent gifts/);
  for (const f of ['give.html', 'js/give.js', 'css/give.css', 'donate.html']) assert.ok(!/[–—]/.test(read(f)), f + ' has an en or em dash');
  assert.ok(!/Pico|Beverlywood/i.test(g));
});

/* ================================================================== flyer PNG */
function stubCtx() {
  const calls = { text: [], rects: 0, images: 0 };
  const ctx = {
    font: '10px x', letterSpacing: '0px', fillStyle: '', strokeStyle: '', lineWidth: 1, textAlign: 'left', textBaseline: 'alphabetic',
    measureText(t) { const px = Number((/(\d+(?:\.\d+)?)px/.exec(this.font) || [0, 10])[1]); return { width: String(t).length * px * 0.55 }; },
    fillText(t, x, y) { assert.ok(Number.isFinite(x) && Number.isFinite(y), 'finite position for ' + t); calls.text.push(String(t)); },
    fillRect(x, y, w, h) { assert.ok([x, y, w, h].every(Number.isFinite)); calls.rects++; },
    drawImage() { calls.images++; }, beginPath() {}, moveTo() {}, arcTo() {}, closePath() {}, fill() {}, stroke() {},
  };
  return { ctx, calls };
}
function loadFlyer(search) {
  const els = {}; const mk = (id) => (els[id] = { id, hidden: id === 'f-png', disabled: id === 'f-png', textContent: '', innerHTML: '', style: {}, children: [], appendChild(c) { this.children.push(c); }, addEventListener(t, f) { this.on = f; } });
  ['f-qr', 'f-url', 'f-by', 'f-print', 'f-png', 'f-sheet', 'f-stage'].forEach(mk);
  const document = { title: '', head: { appendChild() {} }, body: { classList: { add() {} } }, documentElement: { clientWidth: 1200, classList: { add() {} } }, getElementById: (i) => els[i], createElement: () => ({ style: {}, appendChild() {} }), createTextNode: (t) => ({ t }) };
  const w = { JDFQR: QR, addEventListener() {}, print() {}, location: { search } };
  new Function('window', 'document', 'location', 'fetch', 'URLSearchParams', 'setTimeout', 'clearTimeout', read('js/flyer.js'))(w, document, w.location, async () => { throw new Error('offline'); }, URLSearchParams, setTimeout, clearTimeout);
  return { w, els };
}

test('flyer PNG: the square page shows the button; the drawing runs on a stub canvas with the QR, logo and every line', async () => {
  const { w, els } = loadFlyer('?format=square');
  assert.equal(els['f-png'].hidden, false);
  assert.equal(els['f-png'].disabled, false, 'ready once the flyer is drawn');
  assert.equal(typeof els['f-png'].on, 'function');
  const st = w.JDFFlyerPNG.state();
  assert.deepEqual([st.link, st.url, st.name], ['https://www.lajdf.com/give', 'www.lajdf.com/give', '']);
  const { ctx, calls } = stubCtx();
  const m = QR.matrix(st.link, 'Q');
  const dark = m.reduce((s, r) => s + r.filter(Boolean).length, 0);
  assert.doesNotThrow(() => w.JDFFlyerPNG.drawSquare(ctx, { url: st.url, name: '', shield: { naturalWidth: 609, naturalHeight: 800, width: 609, height: 800 }, matrix: m }));
  assert.equal(calls.images, 1);
  assert.ok(calls.rects >= dark, 'every dark QR module is drawn');
  const all = calls.text.join(' ');
  for (const s of ['JDF Public Safety', 'Jewish Defense Federation', 'YEAR-END CAMPAIGN', 'Help', '$250,000', 'December', 'About $90', '$180', '$1,800', 'Scan to give', 'www.lajdf.com/give', 'In an emergency, call 911 first.', '501(c)(3)', 'www.lajdf.com']) assert.ok(all.includes(s), s);
  assert.ok(!all.includes('Shared by'));
  // An ambassador's flyer: the personal link and "Shared by NAME", even with no logo and a very long name.
  const b = stubCtx();
  assert.doesNotThrow(() => w.JDFFlyerPNG.drawSquare(b.ctx, { url: 'www.lajdf.com/give?a=a-really-long-ambassador-name-x', name: 'Dana Cohen With A Very Long Display Name Indeed', shield: null, matrix: QR.matrix('https://www.lajdf.com/give?a=a-really-long-ambassador-name-x', 'Q') }));
  assert.ok(b.calls.text.includes('Shared by ') && b.calls.text.some((t) => t.startsWith('Dana Cohen')));
  assert.equal(b.calls.images, 0);
});

test('flyer PNG: not offered on the Letter flyer; never printed; drawn, not screenshotted; downloaded through an object URL', () => {
  const { els } = loadFlyer('');
  assert.equal(els['f-png'].hidden, true);
  const j = read('js/flyer.js'), css = read('css/flyer.css'), h = read('flyer.html');
  assert.match(h, /id="f-png" hidden disabled>Download PNG</);
  assert.match(css, /@media print[\s\S]*\.f-png\s*\{\s*display:\s*none/);
  assert.match(j, /document\.fonts/); assert.match(j, /createObjectURL/); assert.match(j, /revokeObjectURL/); assert.match(j, /\.download = /);
  assert.match(j, /canvas\.width = 1080; canvas\.height = 1080/);
  assert.ok(!/html2canvas|foreignObject|captureVisibleTab/.test(j), 'no DOM screenshot');
  assert.ok(!/[–—]/.test(j + css + h));
});

/* ================================================================== merch pickup */
const ITEMS = () => [
  { slug: 'hat', name: 'Supporter hat', description: 'd', price_cents: 3000, preorder_open: true, has_sizes: false, sizes: [], sort: 10, active: true },
  { slug: 'shirt', name: 'Supporter shirt', description: 'd', price_cents: 3000, preorder_open: true, has_sizes: true, sizes: ['S', 'M', 'L'], sort: 20, active: true },
  { slug: 'sticker', name: 'Supporter sticker', description: 'd', price_cents: 500, preorder_open: true, has_sizes: false, sizes: [], sort: 30, active: true },
  { slug: 'patches', name: 'Supporter patch set', description: 'd', price_cents: 1000, preorder_open: true, has_sizes: false, sizes: [], sort: 40, active: true },
];
class Db extends FakeDb {
  constructor(opts = {}) {
    super();
    this.noDeliveryColumn = !!opts.noDeliveryColumn;
    Object.assign(this.t, { merch_items: ITEMS(), merch_settings: [{ id: true, merch_tax_rate_bps: 0, merch_shipping_cents: 1000 }], merch_orders: [], profiles: [] });
    this.unique.merch_orders = ['idempotency_key'];
    this.defaults.merch_orders = () => ({ created_at: new Date().toISOString(), refunded_cents: 0, confirmation_sent_at: null, square_payment_id: null, square_order_id: null, receipt_url: null, notes: null, paid_at: null, refunded_at: null });
  }
  handle(method, url, headers, bodyText) {
    if (this.noDeliveryColumn && method === 'POST' && /merch_orders/.test(url) && bodyText && 'delivery' in JSON.parse(bodyText)) {
      return { status: 400, json: { code: 'PGRST204', message: "Could not find the 'delivery' column of 'merch_orders' in the schema cache" } };
    }
    return super.handle(method, url, headers, bodyText);
  }
}
function merchWorld(opts) {
  const db = new Db(opts), square = new FakeSquare(), sender = makeSender();
  const restore = install({ db, square });
  merchHandler._test._setSend(sender);
  return { db, square, sender, restore };
}
const order = (over = {}) => Object.assign({ items: [{ slug: 'hat', qty: 1 }, { slug: 'sticker', qty: 2 }], buyer: { name: 'Sample Buyer', email: 'buyer@example.org' }, token: 'cnon:card-nonce-ok', idempotencyKey: crypto.randomUUID() }, over);
const SHIP = { address1: '123 Example Street', city: 'Los Angeles', state: 'CA', postal: '90035' };
async function post(body) { const res = mockRes(); await merchHandler({ method: 'POST', headers: { 'content-type': 'application/json' }, body }, res); return res; }

test('merch: the catalogue offers pickup; shipping is the $10 staff set', async () => {
  const w = merchWorld();
  try {
    const res = mockRes();
    await merchHandler({ method: 'GET', headers: {} }, res);
    assert.deepEqual([res.body.pickup, res.body.shipping_cents], [true, 1000]);
  } finally { w.restore(); }
});

test('merch pickup: shipping is 0 on the server whatever the browser sends; no address needed or stored; Square charged the items only', async () => {
  const w = merchWorld();
  try {
    const res = await post(order({ delivery: 'pickup', shipping_cents: 1000, ship: SHIP, expectedTotalCents: 4000 }));
    assert.equal(res.code, 200, JSON.stringify(res.body));
    const o = w.db.t.merch_orders[0];
    assert.deepEqual([o.delivery, o.subtotal_cents, o.shipping_cents, o.total_cents], ['pickup', 4000, 0, 4000]);
    assert.deepEqual([o.ship_address1, o.ship_city, o.ship_state, o.ship_postal, o.ship_address2], [null, null, null, null, null], 'an address sent with a pickup order is not kept');
    const p = [...w.square.payments.values()][0];
    assert.equal(p.amount_money.amount, 4000);
    const so = [...w.square.orders.values()][0];
    assert.ok(!so.line_items.some((l) => l.name === 'Shipping'));
    // The page showed the shipped total by mistake: refused before any charge.
    const wrong = await post(order({ delivery: 'pickup', expectedTotalCents: 5000 }));
    assert.deepEqual([wrong.code, wrong.body.error, wrong.body.totals.shipping_cents], [409, 'price_changed', 0]);
    assert.equal(w.square.payments.size, 1);
    // No address at all is fine for pickup.
    assert.equal((await post(order({ delivery: 'pickup' }))).code, 200);
  } finally { w.restore(); }
});

test('merch shipping: the flat $10 is added; an address is required; an unknown delivery value is refused', async () => {
  const w = merchWorld();
  try {
    const res = await post(order({ delivery: 'ship', ship: SHIP, expectedTotalCents: 5000 }));
    assert.equal(res.code, 200, JSON.stringify(res.body));
    const o = w.db.t.merch_orders[0];
    assert.deepEqual([o.delivery, o.shipping_cents, o.total_cents, o.ship_city], ['ship', 1000, 5000, 'Los Angeles']);
    const legacy = await post(order({ ship: SHIP }));   // an older page sends no delivery: shipped
    assert.equal(legacy.code, 200);
    assert.equal(w.db.t.merch_orders[1].shipping_cents, 1000);
    const noAddr = await post(order({ delivery: 'ship' }));
    assert.deepEqual([noAddr.code, noAddr.body.error], [422, 'invalid_fields']);
    for (const bad of ['PICKUP', 'free', 1, true]) {
      const r = await post(order({ delivery: bad, ship: SHIP }));
      assert.deepEqual([r.code, r.body.fields], [422, ['delivery']], String(bad));
    }
  } finally { w.restore(); }
});

test('merch pickup before db/merch-pickup.sql: shipped orders still work, pickup is refused before any charge', async () => {
  const w = merchWorld({ noDeliveryColumn: true });
  try {
    const s = await post(order({ ship: SHIP }));
    assert.equal(s.code, 200, JSON.stringify(s.body));
    assert.equal(w.db.t.merch_orders[0].delivery, undefined);
    const p = await post(order({ delivery: 'pickup' }));
    assert.deepEqual([p.code, p.body.error], [503, 'pickup_unavailable']);
    assert.match(p.body.message, /Nothing was charged/);
    assert.equal(w.square.payments.size, 1, 'only the shipped order was charged');
  } finally { w.restore(); }
});

test('merch pickup email: says pickup, gives no address, keeps the confirmation promises; shipped email unchanged', async () => {
  const w = merchWorld();
  try {
    await post(order({ delivery: 'pickup' }));
    const mail = w.sender.sent.find((s) => s.template === 'merch-order-confirmation');
    assert.deepEqual([mail.data.delivery, mail.data.shipping, mail.data.ship_to], ['Pick up (free)', '', '']);
    const r = await E.renderTemplate('merch-order-confirmation', mail.data, { overrides: {} });
    assert.ok(r.html.includes('Pick up (free)'));
    assert.ok(r.html.includes('ready to pick up. Pickup details are sent by email only.'));
    assert.ok(!/>Ships to</.test(r.html) && !/>Shipping</.test(r.html));
    for (const say of ['not been produced yet', 'not tax-deductible', 'not a tax receipt', 'info@lajdf.com']) assert.ok(r.html.includes(say), say);
    assert.ok(!/\{\{/.test(r.html));
  } finally { w.restore(); }
  const shipped = M.confirmationData({ id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', buyer_name: 'Sample Buyer', ship_address1: '1 Example St', ship_city: 'Los Angeles', ship_state: 'CA', ship_postal: '90035', items: [], subtotal_cents: 3000, shipping_cents: 1000, tax_cents: 0, total_cents: 4000 });
  const r2 = await E.renderTemplate('merch-order-confirmation', shipped, { overrides: {} });
  assert.ok(r2.html.includes('Ship to me') && r2.html.includes('cannot promise a ship date') && r2.html.includes('$10.00') && />Ships to</.test(r2.html));
});

test('merch staff: pickup shows in the orders table data and in the CSV; the staff alert says pickup', async () => {
  const NOW2 = new Date('2026-11-19T20:00:00.000Z');
  const staff = { id: uuid(), email: 'staffy@example.com', full_name: 'staffy', role: 'staff', status: 'approved' };
  const mk = (n, delivery) => ({ id: '20000000-0000-4000-8000-00000000000' + n, created_at: NOW2.toISOString(), status: 'paid', buyer_name: 'Buyer ' + n, email: 'b' + n + '@example.org', delivery,
    ship_address1: delivery === 'pickup' ? null : '1 Example St', ship_address2: null, ship_city: delivery === 'pickup' ? null : 'Los Angeles', ship_state: delivery === 'pickup' ? null : 'CA', ship_postal: delivery === 'pickup' ? null : '90035',
    items: [{ slug: 'hat', name: 'Supporter hat', size: null, qty: 1, unit_cents: 3000 }], subtotal_cents: 3000, shipping_cents: delivery === 'pickup' ? 0 : 1000, tax_cents: 0, total_cents: delivery === 'pickup' ? 3000 : 4000, refunded_cents: 0, paid_at: NOW2.toISOString() });
  const db = makeFakeDb({ profiles: [staff], staff_audit: [], merch_items: ITEMS(), merch_settings: [{ id: true, merch_tax_rate_bps: 0, merch_shipping_cents: 1000 }], merch_orders: [mk(1, 'pickup'), mk(2, 'ship'), Object.assign(mk(3, undefined), { delivery: undefined })] });
  db.addUser('t-staff', { id: staff.id, email: staff.email, email_confirmed_at: NOW2.toISOString() });
  const call = async (params) => { const res = makeRes(); await admin({ method: 'POST', headers: { authorization: 'Bearer t-staff' }, body: Object.assign({ action: 'merch.orders' }, params) }, res, { ctx: { db, send: makeSender(), now: () => NOW2 } }); return res; };
  const r = await call({ limit: 25 });
  const by = Object.fromEntries(r.body.rows.map((o) => [o.buyer_name, o]));
  assert.deepEqual([by['Buyer 1'].delivery, by['Buyer 1'].ship_to], ['pickup', '']);
  assert.deepEqual([by['Buyer 2'].delivery, by['Buyer 3'].delivery], ['ship', 'ship'], 'orders from before the column are shipped orders');
  assert.equal((await call({ q: 'pickup' })).body.total, 1);
  const csv = (await call({ format: 'csv' })).body.trim().split('\r\n');
  assert.match(csv[0], /,Delivery,Order shipping,/);
  assert.ok(csv.some((l) => /Buyer 1/.test(l) && /,Pick up,0\.00,/.test(l)));
  assert.ok(csv.some((l) => /Buyer 2/.test(l) && /,Ship,10\.00,/.test(l)));
  const js = read('js/admin-merch.js');
  assert.match(js, /Mark picked up/); assert.match(js, /Pick up \(free\)/);
});

test('merch page: the delivery choice, the email-only pickup note, no pickup address anywhere; the SQL is idempotent', () => {
  const page = read('merch.html'), js = read('js/merch.js'), sql = read('db/merch-pickup.sql');
  assert.match(page, /name="delivery" value="ship" checked/); assert.match(page, /name="delivery" value="pickup"/);
  assert.match(page, /Pick up \(free\)/);
  assert.ok(page.includes("We'll email you when your order is ready to pick up. Pickup details are sent by email only."));
  assert.match(js, /'Ship to me \(' \+/);
  assert.match(js, /delivery: f\.delivery/);
  assert.match(js, /if \(f\.delivery === 'pickup'\) return null;/);
  for (const f of ['merch.html', 'js/merch.js', 'css/merch.css', 'api/_lib/merch.js', 'api/merch-order.js', 'js/admin-merch.js', 'db/merch-pickup.sql', 'emails/merch-order-confirmation.html']) assert.ok(!/[–—]/.test(read(f)), f);
  assert.match(sql, /add column if not exists delivery text not null default 'ship'/);
  assert.match(sql, /drop constraint if exists merch_orders_delivery_check;/);
  assert.match(sql, /check \(delivery = 'ship' or shipping_cents = 0\)/);
  assert.match(sql, /alter column ship_address1 drop not null/);
  assert.ok(!/preorder_open\s*=\s*true/.test(sql), 'applying it opens nothing for sale');
  assert.ok((sql.match(/and price_cents is null;/g) || []).length === 4, 'prices only fill an empty price');
});
