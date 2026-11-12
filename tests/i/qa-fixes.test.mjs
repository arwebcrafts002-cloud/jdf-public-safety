// Lane I offline tests: QA findings H2, H3, M1, M3, M5, L5-L8, L12, L14, L17, L19, M2, L10.
// Run: node --test tests/i/
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { require, FakeDb, FakeSquare, install, mockRes, setEnv, webhookReq, paymentEvent } from '../a/harness.mjs';

const intake = require('../../api/intake.js');
const pay = require('../../api/square-pay.js');
const hook = require('../../api/square-webhook.js');
const sub = require('../../api/email-subscribe.js');
const settings = require('../../api/donation-settings.js');
const read = (p) => fs.readFileSync(new URL('../../' + p, import.meta.url), 'utf8');

const UUID_K = '33333333-3333-4333-8333-333333333333';
const donor = { first_name: 'Dana', last_name: 'Cohen', email: 'dana@example.org' };
const call = async (fn, req) => { const res = mockRes(); await fn(req, res); return res; };
const J = { origin: 'https://www.lajdf.com', 'content-type': 'application/json' };

function world() {
  setEnv();
  settings._resetCache();
  const db = new FakeDb(); const square = new FakeSquare();
  const seen = [];   // every request body sent to Square
  const restoreInner = install({ db, square });
  const inner = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => { if (String(url).includes('squareup')) seen.push({ url: String(url), body: opts.body ? JSON.parse(opts.body) : null }); return inner(url, opts); };
  const sent = [];
  hook._test._setSend(async (a) => { sent.push(a); return { ok: true, id: 'e' + sent.length }; });
  return { db, square, sent, seen, restore: () => { globalThis.fetch = inner; restoreInner(); } };
}

// ---------------------------------------------------------------- H2, M3: content type and origin
test('requestGuard: JSON only, our origins only, strict on Vercel', () => {
  const g = pay._test.requestGuard;
  assert.equal(intake._test.requestGuard({ headers: J, body: {} }), null);
  assert.equal(sub._test.requestGuard({ headers: J, body: {} }), null);
  for (const o of ['https://www.lajdf.com', 'https://lajdf.com', 'https://jdf-preview.vercel.app', 'http://localhost:3000', 'http://127.0.0.1']) {
    assert.equal(g({ headers: { origin: o, 'content-type': 'application/json; charset=utf-8' }, body: {} }), null, o);
  }
  for (const o of ['https://evil.example', 'https://www.lajdf.com.evil.example', 'http://www.lajdf.com', 'null', 'https://lajdf.com:8443']) {
    assert.equal(g({ headers: { origin: o, 'content-type': 'application/json' }, body: {} }).status, 403, o);
  }
  for (const ct of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', 'text/plain;charset=UTF-8']) {
    assert.equal(g({ headers: { origin: J.origin, 'content-type': ct }, body: '{}' }).status, 415, ct);
  }
  // No headers at all (a local test call with a parsed body) passes; on Vercel it does not.
  assert.equal(g({ headers: {}, body: { a: 1 } }), null);
  assert.equal(g({ headers: {}, body: '{"a":1}' }).status, 415);
  process.env.VERCEL = '1';
  try {
    assert.equal(g({ headers: { 'content-type': 'application/json' }, body: {} }).status, 403, 'no Origin on Vercel');
    assert.equal(g({ headers: { origin: J.origin }, body: {} }).status, 415, 'no Content-Type on Vercel');
    assert.equal(g({ headers: J, body: {} }), null);
  } finally { delete process.env.VERCEL; }
});

test('intake, square-pay and email-subscribe refuse a cross-site text/plain post and a foreign origin', async () => {
  const w = world();
  try {
    const body = { type: 'contact', email: 'a@b.co', message: 'hi' };
    assert.equal((await call(intake, { method: 'POST', headers: { origin: J.origin, 'content-type': 'text/plain' }, body: JSON.stringify(body) })).code, 415);
    assert.equal((await call(intake, { method: 'POST', headers: { origin: 'https://evil.example', 'content-type': 'application/json' }, body })).code, 403);
    assert.equal((await call(pay, { method: 'POST', headers: { origin: J.origin, 'content-type': 'text/plain' }, body: '{}' })).code, 415);
    assert.equal((await call(pay, { method: 'POST', headers: { origin: 'https://evil.example', 'content-type': 'application/json' }, body: {} })).code, 403);
    assert.equal((await call(sub, { method: 'POST', headers: { origin: J.origin, 'content-type': 'text/plain' }, body: '{"email":"a@b.co"}' })).code, 415);
    assert.equal((await call(sub, { method: 'POST', headers: { origin: 'https://evil.example', 'content-type': 'application/json' }, body: { email: 'a@b.co' } })).code, 403);
    assert.equal(w.db.t.donations.length, 0);
  } finally { w.restore(); }
});

test('square-pay: sends the buyer verification token to Square, keeps the $1 minimum', async () => {
  const w = world();
  try {
    const mk = async (amount) => (await call(intake, { method: 'POST', headers: J, body: { type: 'donation_intent', amount, frequency: 'once', ...donor } })).body;
    const a = await mk(1);
    assert.equal(a.ok, true, 'a $1 gift is accepted');
    const r = await call(pay, { method: 'POST', headers: J, body: { token: 'cnon:card-nonce-ok', intentId: a.intentId, idempotencyKey: UUID_K, verificationToken: 'verf:abc123' } });
    assert.equal(r.code, 200);
    const sq = w.seen.find((s) => s.url.endsWith('/v2/payments'));
    assert.equal(sq.body.verification_token, 'verf:abc123');
    assert.equal(sq.body.amount_money.amount, 100);
    const low = await call(intake, { method: 'POST', headers: J, body: { type: 'donation_intent', amount: 0.5, frequency: 'once', ...donor } });
    assert.equal(low.code, 422, 'below $1 is refused');
  } finally { w.restore(); }
});

test('browser half: verifyBuyer is called and its token sent; no verification means no payment', () => {
  const js = read('js/square-pay.js');
  assert.match(js, /payments\.verifyBuyer\(opts\.token, details\)/);
  assert.match(js, /body\.verificationToken = vt/);
  assert.match(js, /intent: monthly \? 'STORE' : 'CHARGE'/);
  assert.match(js, /verify_unavailable/);
  assert.match(js, /'Content-Type': 'application\/json'/);
});

// ---------------------------------------------------------------- H3: ours only
const LOC = 'LOC';
const goodPay = (id, extra = {}) => ({ id, status: 'COMPLETED', location_id: LOC, amount_money: { amount: 5000, currency: 'USD' }, created_at: new Date().toISOString(), ...extra });

test('webhook H3: a payment at another location is ignored and never receipted', async () => {
  const w = world();
  try {
    const it = (await call(intake, { method: 'POST', headers: J, body: { type: 'donation_intent', amount: 50, frequency: 'once', ...donor } })).body;
    // Even with one of our intent ids as the reference, the wrong location wins.
    const r = await call(hook, webhookReq(paymentEvent(goodPay('PX1', { location_id: 'OTHER', reference_id: it.intentId, buyer_email_address: donor.email }), 'x1')));
    assert.equal(r.code, 200);
    assert.equal(w.db.t.donations.length, 0);
    assert.equal(w.sent.length, 0);
  } finally { w.restore(); }
});

test('webhook H3: same location but not ours (no intent, customer or donation) is logged and skipped', async () => {
  const w = world();
  const errs = []; const orig = console.error; console.error = (...a) => errs.push(a.join(' '));
  try {
    const r = await call(hook, webhookReq(paymentEvent(goodPay('PX2', { buyer_email_address: 'stranger@example.org', customer_id: 'CSTRANGER' }), 'x2')));
    assert.equal(r.code, 200);
    assert.equal(w.db.t.donations.length, 0);
    assert.equal(w.db.t.donors.length, 0);
    assert.equal(w.sent.length, 0);
    assert.ok(errs.some((e) => /PX2 skipped/.test(e)), 'the skip is logged');
    // No location configured at all: nothing is accepted.
    delete process.env.SQUARE_LOCATION_ID;
    const it = (await call(intake, { method: 'POST', headers: J, body: { type: 'donation_intent', amount: 50, frequency: 'once', ...donor } })).body;
    await call(hook, webhookReq(paymentEvent(goodPay('PX3', { reference_id: it.intentId }), 'x3')));
    assert.equal(w.db.t.donations.length, 0);
  } finally { console.error = orig; w.restore(); }
});

test('webhook H3: our own payments still work (reference_id, hosted link by email and amount, known customer)', async () => {
  const w = world();
  try {
    const mk = async (amount, email) => (await call(intake, { method: 'POST', headers: J, body: { type: 'donation_intent', amount, frequency: 'once', ...donor, email } })).body;
    const a = await mk(50, 'a@example.org');
    await call(hook, webhookReq(paymentEvent(goodPay('POK1', { reference_id: a.intentId }), 'k1')));
    const b = await mk(70, 'b@example.org');
    await call(hook, webhookReq(paymentEvent(goodPay('POK2', { amount_money: { amount: 7000, currency: 'USD' }, buyer_email_address: 'b@example.org' }), 'k2')));
    w.db.t.subscriptions.push({ id: 's1', square_customer_id: 'CKNOWN', amount_cents: 2500, donor_id: null, fund: 'general' });
    await call(hook, webhookReq(paymentEvent(goodPay('POK3', { amount_money: { amount: 2500, currency: 'USD' }, customer_id: 'CKNOWN' }), 'k3')));
    assert.deepEqual(w.db.t.donations.map((d) => d.square_payment_id).sort(), ['POK1', 'POK2', 'POK3']);
    assert.equal(w.sent.filter((s) => s.template !== 'internal-staff-notification').length >= 2, true);
  } finally { w.restore(); }
});

test('tools/square-import.mjs refuses to write without a location', () => {
  const t = read('tools/square-import.mjs');
  assert.match(t, /write && !location && !flag\('all-locations'\)/);
});

// ---------------------------------------------------------------- M1: refunds
async function paidGift(w, pid = 'PR1', amount = 5000) {
  const it = (await call(intake, { method: 'POST', headers: J, body: { type: 'donation_intent', amount: amount / 100, frequency: 'once', ...donor } })).body;
  const p = goodPay(pid, { amount_money: { amount, currency: 'USD' }, reference_id: it.intentId });
  await call(hook, webhookReq(paymentEvent(p, 'a-' + pid)));
  return p;
}
const row = (w, pid) => w.db.t.donations.find((d) => d.square_payment_id === pid);

test('webhook M1: a later payment.updated never undoes a refund', async () => {
  const w = world();
  try {
    const p = await paidGift(w);
    assert.equal(row(w, 'PR1').status, 'completed');
    // refund.updated arrives first (the payment total cannot be read: Square is not reachable in this test, so the fallback is used)
    await call(hook, webhookReq({ type: 'refund.updated', event_id: 'r1', data: { object: { refund: { id: 'RF1', payment_id: 'PR1', status: 'COMPLETED', amount_money: { amount: 5000 } } } } }));
    assert.equal(row(w, 'PR1').status, 'refunded');
    // an old payment event, with and without refunded_money
    await call(hook, webhookReq(paymentEvent(p, 'late1')));
    assert.equal(row(w, 'PR1').status, 'refunded');
    await call(hook, webhookReq(paymentEvent({ ...p, status: 'APPROVED' }, 'late2')));
    assert.equal(row(w, 'PR1').status, 'refunded');
    assert.equal(row(w, 'PR1').refunded_cents, 5000);
  } finally { w.restore(); }
});

test('webhook M1: refund state and total come from payment.refunded_money, partials do not overwrite each other', async () => {
  const w = world();
  try {
    const p = await paidGift(w, 'PR2');
    await call(hook, webhookReq(paymentEvent({ ...p, refunded_money: { amount: 1000, currency: 'USD' } }, 'p1')));
    assert.equal(row(w, 'PR2').status, 'partially_refunded');
    assert.equal(row(w, 'PR2').refunded_cents, 1000);
    await call(hook, webhookReq(paymentEvent({ ...p, refunded_money: { amount: 2500, currency: 'USD' } }, 'p2')));
    assert.equal(row(w, 'PR2').refunded_cents, 2500, 'total, not the last refund');
    // a stale event that carries the smaller total does not lower it
    await call(hook, webhookReq(paymentEvent({ ...p, refunded_money: { amount: 1000, currency: 'USD' } }, 'p3')));
    assert.equal(row(w, 'PR2').refunded_cents, 2500);
    // a refund event for a second partial with the payment unreadable: falls back to the largest known figure
    await call(hook, webhookReq({ type: 'refund.updated', event_id: 'r2', data: { object: { refund: { id: 'RF2', payment_id: 'PR2', status: 'COMPLETED', amount_money: { amount: 500 } } } } }));
    assert.equal(row(w, 'PR2').refunded_cents, 2500);
    assert.equal(row(w, 'PR2').status, 'partially_refunded');
    await call(hook, webhookReq(paymentEvent({ ...p, refunded_money: { amount: 5000, currency: 'USD' } }, 'p4')));
    assert.equal(row(w, 'PR2').status, 'refunded');
    await call(hook, webhookReq(paymentEvent(p, 'p5')));
    assert.equal(row(w, 'PR2').status, 'refunded', 'a plain later event cannot reopen it');
  } finally { w.restore(); }
});

// ---------------------------------------------------------------- static checks
test('M5 vercel.json: CSP report-only and Permissions-Policy on every page', () => {
  const v = JSON.parse(read('vercel.json'));
  const all = v.headers.find((h) => h.source === '/(.*)').headers;
  const csp = all.find((h) => h.key === 'Content-Security-Policy-Report-Only');
  assert.ok(csp, 'report-only CSP present');
  assert.ok(!all.some((h) => h.key === 'Content-Security-Policy'), 'not enforcing yet');
  for (const host of ['web.squarecdn.com', 'sandbox.web.squarecdn.com', 'tzxfibpdqpxdoedyoclj.supabase.co', 'fonts.googleapis.com', 'fonts.gstatic.com', 'pci-connect.squareup.com']) assert.ok(csp.value.includes(host), host);
  assert.match(csp.value, /frame-ancestors 'none'/);
  assert.equal(all.find((h) => h.key === 'Permissions-Policy').value, 'camera=(), microphone=(), geolocation=()');
  assert.ok(all.find((h) => h.key === 'X-Frame-Options'), 'existing headers kept');
  assert.ok(v.crons && v.redirects && v.functions, 'rest of the file untouched');
});

test('L5 L6 L7 L8 SQL', () => {
  const tr = read('db/training.sql'), f = read('db/founders.sql'), g = read('db/grants.sql');
  assert.match(tr, /signup_count integer not null default 1/);
  assert.match(tr, /too_many_attempts/);
  assert.match(tr, /notified_at = case when registrations\.status = 'cancelled' then registrations\.notified_at else null end/);
  assert.match(f, /grant execute on function founders_taken\(\) to anon, authenticated/);
  assert.match(f, /create or replace function release_founder_seat\(p_donation uuid\)/);
  assert.match(f, /if not is_staff\(\) then raise exception 'not_staff'/);
  assert.match(f, /status = 'refunded' and founder_number is not null/);
  assert.ok(!/founder_number\s*=\s*null/.test(read('api/square-webhook.js')), 'a refund never frees a seat by itself');
  assert.match(g, /revoke insert, update, delete, truncate on/);
  assert.ok(!/grant select, insert, update, delete on/.test(g.replace(/--.*$/gm, '')), 'no member write grants remain');
  assert.match(g, /grant select on\s+profiles, profile_notes, training_sessions, session_locations, registrations, training_tracks\s+to authenticated/);
});

test('L12 L14 L17 M2: motion and widget', () => {
  const css = read('css/motion.css'), js = read('js/motion.js'), wc = read('css/widget.css'), wj = read('js/widget.js');
  const rm = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'));
  assert.match(rm, /\.x-fund i::after \{ transition: none; transform: none; \}/);
  assert.match(js, /!doc\.body\.hasAttribute\('data-portal'\)/);
  assert.match(js, /<a class="s-911" href="tel:911">Call 911<\/a><a class="s-hot" href="tel:2132600061">Hotline<\/a><a class="s-don" href="donate\.html">Donate<\/a>/);
  assert.match(wc, /body\.has-sticky \.w-root \{ bottom: 86px; \}/);
  assert.match(wc, /\.w-root\.is-away:not\(\.is-open\) \{ display: none; \}/);
  assert.match(wj, /getElementById\('give'\)/);
  // The 911 link is before the hotline and donate in the bar.
  assert.ok(js.indexOf('tel:911"') < js.indexOf('tel:2132600061"'));
  assert.match(read('docs/lanes/I-header.md'), /class="mobile-911"/);
  assert.match(css, /\.mobile-nav-cta \.mobile-911/);
});

test('L19 404.html: branded, 911 first, hotline, links home and to donate, absolute paths', () => {
  const h = read('404.html');
  assert.match(h, /<title>Page not found \| JDF Public Safety<\/title>/);
  assert.ok(h.indexOf('tel:911') < h.indexOf('tel:2132600061', h.indexOf('x-911-call')), '911 before the hotline in the band');
  assert.match(h, /class="x-911"/);
  assert.match(h, /<header class="site-header">/); assert.match(h, /<footer class="site-footer">/);
  assert.match(h, /href="\/"[^>]*>Back to the home page/); assert.match(h, /href="\/donate"/);
  assert.ok(!/(href|src)="(?!https?:|tel:|mailto:|#|\/)/.test(h), 'every link starts with a slash so it works at any depth');
  assert.ok(!h.includes('—'), 'no em dash');
});

test('L10 images: smaller, not enlarged; the script is present and logo copies are small', () => {
  assert.match(read('tools/optimize-images.py'), /MAX_W = 1600/);
  assert.match(read('tools/optimize-images.py'), /QUALITY = 75/);
  assert.match(read('tools/optimize-images.py'), /LOGO_W = 168/);
  let total = 0;
  for (const n of fs.readdirSync(new URL('../../images/', import.meta.url))) {
    const st = fs.statSync(new URL('../../images/' + n, import.meta.url));
    if (st.isFile() && /\.jpg$/.test(n)) { total += st.size; assert.ok(st.size < 200 * 1024, n + ' is ' + st.size); }
    if (st.isFile() && /^logo\.png$/.test(n)) assert.ok(st.size < 30 * 1024);
  }
  assert.ok(total < 4 * 1024 * 1024, 'all JPEGs together under 4 MB, was 14 MB');
});
