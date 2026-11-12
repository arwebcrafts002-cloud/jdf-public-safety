// Lane AB offline tests. Run: node --test tests/ab/
// Gross-up math, browser/server agreement, server recomputation, intent fields, ACH webhook handling.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { require, FakeDb, FakeSquare, install, mockRes, setEnv, webhookReq, paymentEvent } from '../a/harness.mjs';

const fees = require('../../api/_lib/fees.js');
const intake = require('../../api/intake.js');
const pay = require('../../api/square-pay.js');
const hook = require('../../api/square-webhook.js');
const settings = require('../../api/donation-settings.js');
const cat = { ...settings.DEFAULTS, source: 'defaults', foundersTaken: null };

// ---------------------------------------------------------------- the math
test('card gross-up: JDF nets the gift, total is the smallest such cent', () => {
  for (let g = 100; g <= 200000; g += 37) {
    const t = fees.totalFor('card', g);
    assert.ok(t - fees.squareFee('card', t) >= g, 'net short at ' + g);
    // the brief's formula, never short, and at most one cent above the true minimum (Square rounds its fee to the cent)
    const formula = Math.ceil(((g + 30) * 1000) / 971);
    assert.ok(t >= formula && t <= formula + 1, 'off the formula at ' + g);
    assert.ok(t - 2 - fees.squareFee('card', t - 2) < g, 'more than a cent over at ' + g);
  }
});
test('card gross-up: known values (formula ceil((gift + 0.30) / (1 - 0.029)))', () => {
  assert.equal(fees.totalFor('card', 1800), 1885);     // $18 -> $18.85, fee $0.85
  assert.equal(fees.feeFor('card', 1800), 85);
  assert.equal(fees.totalFor('card', 18000), 18569);
  assert.equal(fees.totalFor('card', 100), 134);
  assert.equal(fees.totalFor('card', 0), 0);
  assert.equal(fees.feeFor('card', -5), 0);
});
test('ACH gross-up: $1 minimum, 1% in the middle, cap at the top', () => {
  assert.equal(fees.feeFor('ach', 100), 100);          // minimum fee region
  assert.equal(fees.feeFor('ach', 1800), 100);
  assert.equal(fees.totalFor('ach', 9900), 10000);     // 1% of $100.00 is exactly the $1 minimum
  assert.equal(fees.feeFor('ach', 18000), 182);        // percentage region
  assert.equal(fees.ACH_FEE_CAP_CENTS, 500);
  assert.equal(fees.feeFor('ach', 100000), 500);       // capped: $1,000 gift pays $5
  assert.equal(fees.feeFor('ach', 5000000), 500);
  for (let g = 100; g <= 600000; g += 91) {
    const t = fees.totalFor('ach', g);
    assert.ok(t - fees.squareFee('ach', t) >= g, 'net short at ' + g);
    assert.ok(t - 1 - fees.squareFee('ach', t - 1) < g || t === g + 100, 'not minimal at ' + g);
    const f = t - g;
    assert.ok(f >= 100 && f <= 500);
  }
});
test('token type picks the family', () => {
  assert.equal(fees.methodOfToken('bauth:abc'), 'ach');
  assert.equal(fees.methodOfToken('bnon:bank-nonce-ok'), 'ach');
  assert.equal(fees.methodOfToken('cnon:card-nonce-ok'), 'card');
  assert.equal(fees.methodOfToken(undefined), 'card');
});
test('browser copy (js/square-pay.js) agrees with the server module for every method', () => {
  const win = { JDF_CONFIG: {}, location: { pathname: '/', origin: 'http://x' }, crypto: { randomUUID: () => 'u' } };
  win.window = win;
  vm.runInNewContext(fs.readFileSync(new URL('../../js/square-pay.js', import.meta.url), 'utf8'), { window: win, document: {}, location: win.location, setTimeout, clearTimeout, fetch: () => {}, Promise, Error, URL });
  const b = win.JDFSquare;
  assert.equal(b.ACH_FEE_CAP_CENTS, fees.ACH_FEE_CAP_CENTS);
  for (let g = 100; g <= 700000; g += 53) for (const m of ['card', 'ach']) assert.equal(b.totalFor(m, g), fees.totalFor(m, g), m + ' ' + g);
});

// ---------------------------------------------------------------- intent fields
const donor = { first_name: 'Dana', last_name: 'Cohen', email: 'dana@example.org' };
test('intake: fee fields come from the server, not the browser', () => {
  const row = intake._test.row;
  const none = row('donation_intent', { ...donor, amount: 18 }, {}, cat);
  assert.equal(none.fee_covered, false); assert.equal(none.fee_cents, 0); assert.equal(none.amount_cents, 1800);
  const card = row('donation_intent', { ...donor, amount: 18, cover_fee: true, fee_cents: 1, total: 1801 }, {}, cat);
  assert.equal(card.fee_covered, true); assert.equal(card.fee_cents, 85); assert.equal(card.amount_cents, 1800);
  const ach = row('donation_intent', { ...donor, amount: 18, cover_fee: true, payment_method: 'ach' }, {}, cat);
  assert.equal(ach.fee_cents, 100);
  const monthlyAch = row('donation_intent', { ...donor, amount: 18, frequency: 'monthly', cover_fee: true, payment_method: 'ach' }, {}, cat);
  assert.equal(monthlyAch.fee_cents, 85, 'monthly is always priced as a card');
  assert.equal(row('donation_intent', { ...donor, amount: 18, cover_fee: 'yes' }, {}, cat).fee_covered, false);
});

// ---------------------------------------------------------------- server recomputation
function world() {
  setEnv();
  settings._resetCache();
  const db = new FakeDb(); const square = new FakeSquare();
  const restore = install({ db, square });
  const sent = [];
  hook._test._setSend(async (a) => { sent.push(a); return { ok: true, id: 'e' + sent.length }; });
  return { db, square, sent, restore };
}
const call = async (fn, req) => { const res = mockRes(); await fn(req, res); return res; };
const KEY = () => crypto.randomUUID();
const intentOf = (extra) => call(intake, { method: 'POST', headers: {}, body: { type: 'donation_intent', amount: 18, frequency: 'once', ...donor, ...extra } });
const payReq = (intentId, extra = {}) => ({ method: 'POST', headers: {}, body: { token: 'cnon:card-nonce-ok', intentId, idempotencyKey: KEY(), ...extra } });
const lastPayment = (square) => [...square.payments.values()].pop();

test('square-pay charges gift + fee computed on the server and records fee fields', async () => {
  const w = world();
  try {
    const it = await intentOf({ cover_fee: true });
    assert.equal(w.db.t.donation_intents[0].fee_cents, 85);
    const r = await call(pay, payReq(it.body.intentId, { amount: 18.85 }));
    assert.equal(r.code, 200);
    assert.equal(lastPayment(w.square).amount_money.amount, 1885);
    const d = w.db.t.donations[0];
    assert.equal(d.amount_cents, 1885); assert.equal(d.fee_cents, 85); assert.equal(d.fee_covered, true); assert.equal(d.payment_method, 'card');
  } finally { w.restore(); }
});
test('square-pay ignores a tampered browser amount and a tampered intent fee', async () => {
  const w = world();
  try {
    const it = await intentOf({ cover_fee: true });
    // browser claims the plain gift: refused, nothing charged
    const bad = await call(pay, payReq(it.body.intentId, { amount: 18 }));
    assert.equal(bad.code, 422); assert.equal(w.square.payments.size, 0);
    // someone edited the stored fee to 1 cent: the server recomputes from the gift
    w.db.t.donation_intents[0].fee_cents = 1;
    const ok = await call(pay, payReq(it.body.intentId));
    assert.equal(ok.code, 200);
    assert.equal(lastPayment(w.square).amount_money.amount, 1885);
    assert.equal(w.db.t.donation_intents[0].fee_cents, 85);
  } finally { w.restore(); }
});
test('square-pay: no fee when the donor did not tick the box, even if a fee figure is stored', async () => {
  const w = world();
  try {
    const it = await intentOf({});
    w.db.t.donation_intents[0].fee_cents = 99;
    const r = await call(pay, payReq(it.body.intentId));
    assert.equal(r.code, 200);
    assert.equal(lastPayment(w.square).amount_money.amount, 1800);
    assert.equal(w.db.t.donations[0].fee_covered, false);
  } finally { w.restore(); }
});
test('square-pay: a bank token is priced as ACH and recorded as ach; monthly bank is refused', async () => {
  const w = world();
  try {
    const it = await intentOf({ cover_fee: true, payment_method: 'ach' });
    const r = await call(pay, payReq(it.body.intentId, { token: 'bnon:bank-nonce-ok', amount: 19 }));
    assert.equal(r.code, 200);
    const p = lastPayment(w.square);
    assert.equal(p.amount_money.amount, 1900);
    assert.equal(w.db.t.donations[0].fee_cents, 100); assert.equal(w.db.t.donations[0].payment_method, 'ach');
    const m = await intentOf({ frequency: 'monthly', email: 'm@example.org' });
    const mr = await call(pay, payReq(m.body.intentId, { token: 'bauth:abc' }));
    assert.equal(mr.code, 422); assert.match(mr.body.message, /card only/);
  } finally { w.restore(); }
});
test('donorError words bank refusals for a bank, not a card', () => {
  const e = (code) => [{ category: 'PAYMENT_METHOD_ERROR', code }];
  assert.match(pay._test.donorError(e('INSUFFICIENT_FUNDS'), 'ach'), /bank account/);
  assert.match(pay._test.donorError(e('GENERIC_DECLINE'), 'ach'), /bank transfer/);
  assert.match(pay._test.donorError(e('GENERIC_DECLINE')), /card was declined/);
});

// ---------------------------------------------------------------- webhook
test('webhook: ACH PENDING sends no receipt; COMPLETED sends one with the fee note; FAILED alerts staff once', async () => {
  const w = world();
  process.env.STAFF_NOTIFY_TO = 'staff@example.org';
  try {
    const it = await intentOf({ cover_fee: true, payment_method: 'ach' });
    const base = { id: 'ACHPAY1', amount_money: { amount: 1900, currency: 'USD' }, reference_id: it.body.intentId, buyer_email_address: donor.email,
      location_id: process.env.SQUARE_LOCATION_ID, created_at: new Date().toISOString(), bank_account_details: { ach_details: { account_number_suffix: '6789' } } };
    const ev = (status, id) => hook(webhookReq(paymentEvent({ ...base, status }, id)), mockRes());
    await call(hook, webhookReq(paymentEvent({ ...base, status: 'PENDING' }, 'ev1')));
    assert.equal(w.db.t.donations[0].status, 'pending'); assert.equal(w.sent.length, 0);
    await call(hook, webhookReq(paymentEvent({ ...base, status: 'COMPLETED' }, 'ev2')));
    assert.equal(w.db.t.donations[0].status, 'completed');
    const rec = w.sent.find((s) => s.template === 'donation-receipt');
    assert.ok(rec, 'receipt sent on COMPLETED');
    assert.equal(rec.data.payment_method, 'Bank transfer (account ending 6789)');
    assert.equal(rec.data.fee_note, 'Includes $1.00 to cover processing');
    assert.ok(rec.attachments && rec.attachments[0].content, 'PDF attached');
  } finally { w.restore(); }
});
test('webhook: FAILED bank transfer marks the gift failed, emails staff once, sends no receipt', async () => {
  const w = world();
  process.env.STAFF_NOTIFY_TO = 'staff@example.org';
  try {
    const it = await intentOf({ payment_method: 'ach' });
    const base = { id: 'ACHPAY2', amount_money: { amount: 1800, currency: 'USD' }, reference_id: it.body.intentId, buyer_email_address: donor.email,
      location_id: process.env.SQUARE_LOCATION_ID, created_at: new Date().toISOString(), bank_account_details: {} };
    await call(hook, webhookReq(paymentEvent({ ...base, status: 'PENDING' }, 'f1')));
    await call(hook, webhookReq(paymentEvent({ ...base, status: 'FAILED' }, 'f2')));
    await call(hook, webhookReq(paymentEvent({ ...base, status: 'FAILED' }, 'f3')));
    assert.equal(w.db.t.donations[0].status, 'failed');
    assert.equal(w.sent.filter((s) => s.template === 'donation-receipt').length, 0);
    const alerts = w.sent.filter((s) => s.template === 'internal-staff-notification');
    assert.equal(alerts.length, 1, 'staff alerted exactly once');
    assert.match(alerts[0].data.summary, /BANK TRANSFER FAILED/);
    assert.equal(alerts[0].idempotencyKey, 'ach-failed-ACHPAY2');
  } finally { w.restore(); }
});
test('receipt feeNote and PDF row', () => {
  const rp = require('../../api/_lib/receipt-pdf.js');
  assert.equal(hook._test.feeNote({ fee_covered: true, fee_cents: 88 }), 'Includes $0.88 to cover processing');
  assert.equal(hook._test.feeNote({ fee_covered: false, fee_cents: 0 }), '');
  const base = { receipt_id: 'R-1', receipt_date: 'x', date: 'x', amount: '$18.88', fund: 'General', frequency: 'One-time gift', full_name: 'Dana Cohen', donor_email: 'd@e.org' };
  const withFee = rp.buildReceiptPdf({ ...base, fee_note: 'Includes $0.88 to cover processing' });
  const without = rp.buildReceiptPdf(base);
  assert.ok(withFee.length > without.length);
});
test('email template carries an optional processing row; no dashes', () => {
  const html = fs.readFileSync(new URL('../../emails/donation-receipt.html', import.meta.url), 'utf8');
  assert.ok(html.includes('{{fee_note}}'));
  const built = require('../../api/_lib/templates.js').templates['donation-receipt'].html;
  assert.ok(built.includes('{{fee_note}}'));
  assert.ok(!/[–—]/.test(html));
});
