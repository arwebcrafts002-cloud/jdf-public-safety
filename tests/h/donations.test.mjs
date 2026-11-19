// Lane H: donate page settings glue. Run: node --test tests/h/   (no network; the database is lane A's fake)
//   - GET /api/donation-settings: active funds only, in the staff's order, and the staff's hosted checkout link
//   - api/intake.js: giving levels (minimums, on/off, shirt) come from giving_levels, so staff edits apply
//   - js/donate.js: the hosted link from the settings is the fallback, the built-in link the last resort
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { require, FakeDb, FakeSquare, install, mockRes, setEnv } from '../a/harness.mjs';

const DASH = new RegExp('[' + String.fromCharCode(0x2013, 0x2014) + ']'); // en and em dash
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const settings = require('../../api/donation-settings.js');
const intake = require('../../api/intake.js');

const BUILT_IN = 'https://checkout.square.site/merchant/MLJ5PH61AXA6B/checkout/ELKW6BQBBVY4ELAI3QT67YUJ';
const STAFF_LINK = 'https://checkout.square.site/merchant/MLJ5PH61AXA6B/checkout/STAFFLINK123';

function world(seed = {}) {
  setEnv();
  settings._resetCache();
  const db = new FakeDb();
  Object.assign(db.t, seed);
  const restore = install({ db, square: new FakeSquare() });
  return { db, restore };
}
const call = async (fn, req) => { const res = mockRes(); await fn(req, res); return res; };
const get = () => call(settings, { method: 'GET', headers: {} });
const give = (body) => call(intake, { method: 'POST', headers: {}, body: { type: 'donation_intent', frequency: 'once', first_name: 'Dana', last_name: 'Cohen', email: 'dana@example.org', ...body } });

const FUNDS = [
  { slug: 'general', label: 'Where it is needed most', sort: 10, active: true },
  { slug: 'k9', label: 'K-9 explosive detection', sort: 40, active: true },
  { slug: 'patrol', label: 'Patrol hours on the street', sort: 20, active: true },
  { slug: 'bike', label: 'Bicycle ambassadors', sort: 30, active: false },
  { slug: 'founders', label: 'Founders Club', sort: 80, active: true },
];
const LEVELS = () => [
  { slug: 'founder', name: 'Founders Club', min_cents: 360000, items: 'Coin', shirt: true, sort: 10, active: true },
  { slug: 'shield', name: 'Shield', min_cents: 180000, items: 'Patch', shirt: true, sort: 20, active: true },
  { slug: 'guardian', name: 'Guardian', min_cents: 61800, items: 'Shirt', shirt: true, sort: 30, active: true },
  { slug: 'supporter', name: 'Supporter', min_cents: 36000, items: 'Hat', shirt: false, sort: 40, active: true },
  { slug: 'friend', name: 'Friend', min_cents: 18000, items: 'Sticker', shirt: false, sort: 50, active: true },
];
const SETTINGS = (extra = {}) => [{ id: true, founders_total: 20, founder_min_cents: 360000, min_cents: 100, max_cents: 5000000, monthly_enabled: true, ...extra }];

// The URLs both the server and the page must agree on.
const URLS = [
  [STAFF_LINK, true],
  ['  ' + STAFF_LINK + '  ', true],
  ['https://square.link/u/AbC123', true],
  ['https://jdf.square.site/donate', true],
  ['https://checkout.squareup.com/x', true],
  ['http://checkout.square.site/merchant/x', false],
  ['javascript:alert(1)', false],
  ['https://evil.example/checkout.square.site', false],
  ['https://checkout.square.site.evil.example/x', false],
  ['https://user:pw@checkout.square.site/x', false],
  ['https://checkout.square.site:8443/x', false],
  ['https://checkout.square.site/x"onmouseover="alert(1)', false],
  ['https://checkout.square.site/a b', false],
  ['', false], [null, false], [undefined, false], [42, false], ['https://checkout.square.site/' + 'a'.repeat(600), false],
];

/* ------------------------------------------------------------------ */
/* GET /api/donation-settings                                         */
/* ------------------------------------------------------------------ */
test('settings: the staff hosted checkout link is in the public response', async () => {
  const w = world({ funds: FUNDS, giving_levels: LEVELS(), donation_settings: SETTINGS({ hosted_checkout_url: STAFF_LINK }) });
  try {
    const r = await get();
    assert.equal(r.code, 200);
    assert.equal(r.body.hosted_checkout_url, STAFF_LINK);
    assert.equal(r.body.source, 'database');
  } finally { w.restore(); }
});

test('settings: a link that is not an https Square checkout link is withheld (null)', async () => {
  for (const [u, ok] of URLS) {
    const w = world({ funds: FUNDS, giving_levels: LEVELS(), donation_settings: SETTINGS({ hosted_checkout_url: u }) });
    try {
      const r = await get();
      if (ok) assert.equal(r.body.hosted_checkout_url, new URL(String(u).trim()).href, 'kept: ' + u);
      else assert.equal(r.body.hosted_checkout_url, null, 'withheld: ' + u);
    } finally { w.restore(); }
  }
});

test('settings: no hosted link column yet (db/admin.sql not applied) or no database: null, page keeps its own', async () => {
  const w = world({ funds: FUNDS, giving_levels: LEVELS(), donation_settings: SETTINGS() });
  try { assert.equal((await get()).body.hosted_checkout_url, null); } finally { w.restore(); }
  const keep = process.env.SUPABASE_URL; delete process.env.SUPABASE_URL; settings._resetCache();
  try {
    const r = await get();
    assert.equal(r.body.source, 'defaults');
    assert.equal(r.body.hosted_checkout_url, null);
  } finally { process.env.SUPABASE_URL = keep; settings._resetCache(); }
});

test('settings: only active funds, ordered by sort', async () => {
  const w = world({ funds: FUNDS, giving_levels: LEVELS(), donation_settings: SETTINGS() });
  try {
    const r = await get();
    assert.deepEqual(r.body.funds.map((f) => f.slug), ['general', 'patrol', 'k9', 'founders']);
    assert.ok(r.body.funds.every((f) => Object.keys(f).sort().join() === 'label,slug'), 'funds carry only slug and label');
    assert.ok(w.db.log.some((l) => l === 'GET funds'), 'read from the database');
  } finally { w.restore(); }
  // The same even if a database answer came back unfiltered and unordered.
  assert.deepEqual(settings.activeFunds([{ slug: 'b', sort: 20 }, { slug: 'x', sort: 5, active: false }, { slug: 'a', sort: 10 }, { slug: 'n' }, { slug: 'z', sort: null }, { slug: 'c', sort: '15' }]).map((f) => f.slug), ['a', 'c', 'b', 'n', 'z']);
  assert.deepEqual(settings.activeFunds(settings.DEFAULTS.funds).map((f) => f.slug), settings.DEFAULTS.funds.map((f) => f.slug), 'defaults keep their order');
});

test('settings: every fund switched off falls back to the default list (general must always exist)', async () => {
  const w = world({ funds: FUNDS.map((f) => ({ ...f, active: false })), giving_levels: LEVELS(), donation_settings: SETTINGS() });
  try {
    const r = await get();
    assert.ok(r.body.funds.some((f) => f.slug === 'general'));
    assert.equal(r.body.source, 'partly-defaults');
  } finally { w.restore(); }
});

test('settings: still no donor data in the public response', async () => {
  const w = world({ funds: FUNDS, giving_levels: LEVELS(), donation_settings: SETTINGS({ hosted_checkout_url: STAFF_LINK }) });
  w.db.t.donations.push({ id: 'd1', founder_number: 1, email: 'secret-donor@example.org' });
  try {
    const r = await get();
    assert.ok(!JSON.stringify(r.body).includes('secret-donor'));
    assert.equal(r.body.founders.taken, 1);
  } finally { w.restore(); }
});

/* ------------------------------------------------------------------ */
/* api/intake.js: levels follow giving_levels                          */
/* ------------------------------------------------------------------ */
test('intake: a staff change to a level minimum applies to the next gift', async () => {
  let w = world({ funds: FUNDS, giving_levels: LEVELS(), donation_settings: SETTINGS() });
  try {
    await give({ amount: 50 });
    assert.equal(w.db.t.donation_intents[0].tier, null, '$50 is below Friend ($180)');
  } finally { w.restore(); }
  const lowered = LEVELS().map((l) => (l.slug === 'friend' ? { ...l, min_cents: 5000 } : l));
  w = world({ funds: FUNDS, giving_levels: lowered, donation_settings: SETTINGS() });
  try {
    const r = await give({ amount: 50 });
    assert.equal(r.code, 200);
    assert.equal(w.db.t.donation_intents[0].tier, 'friend', 'staff lowered Friend to $50');
  } finally { w.restore(); }
});

test('intake: a level switched off is never given; the next level down applies', async () => {
  const w = world({ funds: FUNDS, giving_levels: LEVELS().map((l) => (l.slug === 'guardian' ? { ...l, active: false } : l)), donation_settings: SETTINGS() });
  try {
    await give({ amount: 700 });
    assert.equal(w.db.t.donation_intents[0].tier, 'supporter');
  } finally { w.restore(); }
});

test('intake: whether a shirt size is kept follows the level\'s shirt flag', async () => {
  const flipped = LEVELS().map((l) => (l.slug === 'guardian' ? { ...l, shirt: false } : l.slug === 'supporter' ? { ...l, shirt: true } : l));
  const w = world({ funds: FUNDS, giving_levels: flipped, donation_settings: SETTINGS() });
  const merch = { merch_opt_out: false, shirt_size: 'M', ship_name: 'Dana Cohen', ship_address1: '1 Example St', ship_city: 'Los Angeles', ship_state: 'CA', ship_postal: '90035' };
  try {
    await give({ amount: 700, ...merch });
    await give({ amount: 400, ...merch, email: 'other@example.org' });
    const [g, s] = w.db.t.donation_intents;
    assert.equal(g.tier, 'guardian'); assert.equal(g.shirt_size, null, 'staff took the shirt off Guardian');
    assert.equal(s.tier, 'supporter'); assert.equal(s.shirt_size, 'M', 'staff added a shirt to Supporter');
  } finally { w.restore(); }
});

test('intake: the founder level and monthly rule still hold with database levels', async () => {
  const w = world({ funds: FUNDS, giving_levels: LEVELS(), donation_settings: SETTINGS() });
  try {
    await give({ amount: 3600 });
    await give({ amount: 3600, frequency: 'monthly', email: 'm@example.org' });
    await give({ amount: 20, fund: 'bike', email: 'b@example.org' });
    const [f, m, b] = w.db.t.donation_intents;
    assert.equal(f.tier, 'founder'); assert.equal(f.fund, 'founders');
    assert.equal(m.tier, null, 'monthly gifts never take a level');
    assert.equal(b.fund, 'general', 'a fund staff switched off cannot be chosen');
  } finally { w.restore(); }
});

test('intake: with no database the built-in defaults still give the same levels as before', () => {
  const cat = { ...settings.DEFAULTS, source: 'defaults', foundersTaken: null };
  const t = intake._test.tierFor;
  assert.equal(t(1800000, 'once', cat), 'founder');
  assert.equal(t(360000, 'once', cat), 'shield');
  assert.equal(t(180000, 'once', cat), 'shield');
  assert.equal(t(61800, 'once', cat), 'guardian');
  assert.equal(t(36000, 'once', cat), 'supporter');
  assert.equal(t(18000, 'once', cat), 'friend');
  assert.equal(t(17999, 'once', cat), null);
  for (const s of ['guardian', 'shield', 'founder']) assert.equal(intake._test.levelHasShirt(s, cat), true, s);
  for (const s of ['friend', 'supporter', null]) assert.equal(intake._test.levelHasShirt(s, cat), false, String(s));
  // A broken row (no usable minimum) is ignored rather than matching every gift.
  assert.equal(t(100, 'once', { levels: [{ slug: 'friend', min_cents: null }, { slug: 'shield', min_cents: 'x' }] }), null);
  assert.ok(!/SHIRT_TIERS|TIER_MINS/.test(fs.readFileSync(path.join(root, 'api/intake.js'), 'utf8')), 'no hard-coded level table left in intake');
});

/* ------------------------------------------------------------------ */
/* js/donate.js (the page script, run in a sandbox with no form on it) */
/* ------------------------------------------------------------------ */
function pageHelpers() {
  const window = { __JDF_TEST__: {} };
  const document = { getElementById: () => null };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'js/donate.js'), 'utf8'), { window, document, URL, URLSearchParams });
  return window.__JDF_TEST__.donate;
}

test('donate page: the staff link from the settings is the fallback; the built-in link is the last resort', () => {
  const d = pageHelpers();
  assert.equal(d.checkoutUrl(), BUILT_IN, 'before the settings arrive');
  d.useSettingsLink({ hosted_checkout_url: null });
  assert.equal(d.checkoutUrl(), BUILT_IN, 'no staff link');
  d.useSettingsLink({ hosted_checkout_url: 'https://evil.example/pay' });
  assert.equal(d.checkoutUrl(), BUILT_IN, 'a non-Square link is ignored');
  d.useSettingsLink({ hosted_checkout_url: STAFF_LINK });
  assert.equal(d.checkoutUrl(), STAFF_LINK, 'the staff link wins');
  d.useSettingsLink(null);
  assert.equal(d.checkoutUrl(), STAFF_LINK, 'a later empty answer keeps the good link');
  const js = fs.readFileSync(path.join(root, 'js/donate.js'), 'utf8');
  assert.match(js, /var leave = function \(\) \{ window\.location\.href = checkoutUrl\(\); \};/, 'every fallback goes through checkoutUrl()');
  assert.equal((js.match(/SQUARE_CHECKOUT_URL/g) || []).length, 2, 'the built-in link is used only inside checkoutUrl()');
  assert.match(js, /useSettingsLink\(c\);/, 'applyCatalog reads the link');
});

test('donate page and server agree on which links are acceptable', () => {
  const d = pageHelpers();
  for (const [u, ok] of URLS) {
    const page = d.safeCheckoutUrl(u), server = settings.safeCheckoutUrl(u);
    assert.equal(!!page, ok, 'page: ' + u);
    assert.equal(page || null, server, 'same answer for ' + u);
  }
});

test('donate page: lists only active funds, in sort order', () => {
  const d = pageHelpers();
  const out = d.activeFunds([
    { slug: 'k9', label: 'K-9', sort: 40 }, { slug: 'general', label: 'General', sort: 10 }, { slug: 'bike', label: 'Bike', sort: 30, active: false },
    { slug: 'nolabel', sort: 1 }, { slug: 'patrol', label: 'Patrol', sort: 20 }, { slug: 'later', label: 'Later' },
  ]);
  assert.deepEqual([...out].map((f) => f.slug), ["general", "patrol", "k9", "later"]);
  assert.deepEqual([...d.activeFunds([{ slug: "b", label: "B" }, { slug: "a", label: "A" }])].map((f) => f.slug), ['b', 'a'], 'server order kept when no sort is sent');
  assert.deepEqual([...d.activeFunds(undefined)], []);
  const js = fs.readFileSync(path.join(root, 'js/donate.js'), 'utf8');
  assert.match(js, /funds = activeFunds\(c\.funds\)/, 'applyCatalog uses the filtered list');
});

test('donate.js, intake.js, donation-settings.js: no em or en dashes, no secrets', () => {
  for (const f of ['js/donate.js', 'api/intake.js', 'api/donation-settings.js']) {
    const t = fs.readFileSync(path.join(root, f), 'utf8');
    assert.ok(!DASH.test(t), f + ' dashes');
    assert.ok(!/re_[A-Za-z0-9]{20,}|sb_secret_[A-Za-z0-9]{10,}|eyJ[A-Za-z0-9_-]{30,}|EAAA[A-Za-z0-9_-]{20,}/.test(t), f + ' secrets');
  }
});
