// Lane AD: the webhook labels the payment, stores it, puts it on the receipt and the monthly thank-you, and still
// works when db/payments.sql has not been applied. Offline (fake database and Square from tests/a/harness.mjs).
// Run: node --test tests/ad/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { require, FakeDb, FakeSquare, install, mockRes, setEnv, webhookReq, paymentEvent } from '../a/harness.mjs';

const intake = require('../../api/intake.js');
const hook = require('../../api/square-webhook.js');
const settings = require('../../api/donation-settings.js');
const donor = { first_name: 'Dana', last_name: 'Cohen', email: 'dana@example.org' };

function world({ noPayColumns } = {}) {
  setEnv();
  settings._resetCache();
  const db = new FakeDb(); const square = new FakeSquare();
  if (noPayColumns) {   // an old database: writing the new columns fails the way PostgREST does
    const handle = db.handle.bind(db);
    db.handle = (method, url, headers, body) => (method !== 'GET' && /payment_label|card_last4|card_brand/.test(String(body || ''))
      ? { status: 400, json: { code: '42703', message: 'column "payment_label" of relation "donations" does not exist' } } : handle(method, url, headers, body));
  }
  const restore = install({ db, square });
  const sent = [];
  hook._test._setSend(async (a) => { sent.push(a); return { ok: true, id: 'e' + sent.length }; });
  return { db, sent, restore };
}
const call = async (fn, req) => { const res = mockRes(); await fn(req, res); return res; };
const intentOf = (extra) => call(intake, { method: 'POST', headers: {}, body: { type: 'donation_intent', amount: 18, frequency: 'once', ...donor, ...extra } });
const paid = (it, id, extra) => ({ id, status: 'COMPLETED', amount_money: { amount: 1800, currency: 'USD' }, reference_id: it.body.intentId, buyer_email_address: donor.email,
  location_id: process.env.SQUARE_LOCATION_ID, created_at: new Date().toISOString(), ...extra });
const cardDetails = (brand, last_4) => ({ source_type: 'CARD', card_details: { status: 'CAPTURED', card: { card_brand: brand, last_4 } } });

test('card payment: receipt shows "Visa ending 4242" and the donation stores label, last four and brand', async () => {
  const w = world();
  try {
    const it = await intentOf({});
    const r = await call(hook, webhookReq(paymentEvent(paid(it, 'PAYCARD1', cardDetails('VISA', '4242')), 'ev1')));
    assert.equal(r.code, 200);
    const d = w.db.t.donations[0];
    assert.equal(d.payment_label, 'Visa ending 4242'); assert.equal(d.card_last4, '4242'); assert.equal(d.card_brand, 'Visa');
    const rec = w.sent.find((s) => s.template === 'donation-receipt');
    assert.equal(rec.data.payment_method, 'Visa ending 4242');
    assert.ok(rec.attachments && rec.attachments[0].content, 'PDF attached');
  } finally { w.restore(); }
});

test('Apple Pay chosen by the donor: wallet name around the card', async () => {
  const w = world();
  try {
    const it = await intentOf({});
    w.db.t.donation_intents[0].payment_method = 'applepay';
    // square-pay.js records the donation (with the chosen method) before the webhook; do the same here
    w.db.t.donations.push({ id: '11111111-1111-4111-8111-111111111111', square_payment_id: 'PAYAP1', amount_cents: 1800, status: 'pending', payment_method: 'applepay', currency: 'USD', frequency: 'once', fund: 'general', is_anonymous: false, receipt_sent_at: null, paid_at: new Date().toISOString() });
    await call(hook, webhookReq(paymentEvent(paid(it, 'PAYAP1', cardDetails('VISA', '4242')), 'ev2')));
    assert.equal(w.db.t.donations[0].payment_label, 'Apple Pay (Visa ending 4242)');
    assert.equal(w.sent.find((s) => s.template === 'donation-receipt').data.payment_method, 'Apple Pay (Visa ending 4242)');
  } finally { w.restore(); }
});

test('Cash App Pay and bank transfer', async () => {
  const w = world();
  try {
    const a = await intentOf({});
    await call(hook, webhookReq(paymentEvent(paid(a, 'PAYCA1', { source_type: 'WALLET', wallet_details: { status: 'CAPTURED', brand: 'CASH_APP', buyer_cashtag: '$dana' } }), 'ev3')));
    assert.equal(w.db.t.donations.find((x) => x.square_payment_id === 'PAYCA1').payment_label, 'Cash App Pay ($dana)');
    const b = await intentOf({ email: 'bank@example.org', payment_method: 'ach' });
    await call(hook, webhookReq(paymentEvent(paid(b, 'PAYACH1', { buyer_email_address: 'bank@example.org', source_type: 'BANK_ACCOUNT',
      bank_account_details: { bank_name: 'Chase', ach_details: { account_type: 'CHECKING', account_number_suffix: '6789' } } }), 'ev4')));
    const d = w.db.t.donations.find((x) => x.square_payment_id === 'PAYACH1');
    assert.equal(d.payment_label, 'Bank transfer (Chase checking ending 6789)'); assert.equal(d.card_last4, null);
    assert.equal(w.sent.filter((s) => s.template === 'donation-receipt').pop().data.payment_method, 'Bank transfer (Chase checking ending 6789)');
  } finally { w.restore(); }
});

test('a later event without details keeps the stored label; the label is written once', async () => {
  const w = world();
  try {
    const it = await intentOf({});
    await call(hook, webhookReq(paymentEvent(paid(it, 'PAYKEEP1', cardDetails('VISA', '4242')), 'ev5')));
    await call(hook, webhookReq(paymentEvent(paid(it, 'PAYKEEP1', { status: 'COMPLETED' }), 'ev6')));
    assert.equal(w.db.t.donations[0].payment_label, 'Visa ending 4242');
  } finally { w.restore(); }
});

test('monthly thank-you carries the payment method too', async () => {
  const w = world();
  try {
    const it = await intentOf({});
    await call(hook, webhookReq(paymentEvent(paid(it, 'PAYM1', cardDetails('MASTERCARD', '1234')), 'ev7')));
    // make it payment 2 of a subscription by adding an earlier completed gift on the same subscription
    const first = w.db.t.donations[0];
    first.frequency = 'monthly'; first.subscription_id = 'sub-1'; first.receipt_sent_at = null;
    w.db.t.donations.push({ id: '22222222-2222-4222-8222-222222222222', square_payment_id: 'OLD', amount_cents: 1800, status: 'completed', frequency: 'monthly', subscription_id: 'sub-1', currency: 'USD', fund: 'general', receipt_sent_at: 'x', paid_at: '2026-10-12T00:00:00Z' });
    w.sent.length = 0;
    await call(hook, webhookReq(paymentEvent(paid(it, 'PAYM1', cardDetails('MASTERCARD', '1234')), 'ev8')));
    const thanks = w.sent.find((s) => /^monthly-thanks-/.test(s.template));
    assert.ok(thanks, 'a monthly thank-you went out: ' + w.sent.map((s) => s.template));
    assert.equal(thanks.data.payment_method, 'Mastercard ending 1234');
  } finally { w.restore(); }
});

test('old database (db/payments.sql not applied): the gift and the receipt still go through', async () => {
  const w = world({ noPayColumns: true });
  try {
    const it = await intentOf({});
    const r = await call(hook, webhookReq(paymentEvent(paid(it, 'PAYOLD1', cardDetails('VISA', '4242')), 'ev9')));
    assert.equal(r.code, 200);
    assert.equal(w.db.t.donations[0].status, 'completed');
    assert.equal(w.db.t.donations[0].payment_label, undefined);
    assert.equal(w.sent.find((s) => s.template === 'donation-receipt').data.payment_method, 'Visa ending 4242', 'the receipt still says how they paid');
  } finally { w.restore(); }
});
