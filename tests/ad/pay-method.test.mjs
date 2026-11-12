// Lane AD: how the donor paid. Sample Square Payment objects for each method, the label formatter, the webhook's use of it,
// the staff Donations list (column, filter, CSV, fee note), the backfill, and the old-database fallbacks. Offline.
// Run: node --test tests/ad/
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { makeFakeDb, makeSender, makeRes, uuid } from '../c/fake-db.mjs';
const require = createRequire(import.meta.url);
const PM = require('../../api/_lib/pay-method.js');
const tools = require('../../api/admin-tools.js');
const webhook = require('../../api/square-webhook.js');
const { describePayment: D } = PM;

Object.assign(process.env, { SUPABASE_URL: 'https://example.invalid', SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_test' });

/* ---- sample Square Payment objects (fields as in Square's Payments API; wallet and bank fields marked VERIFY in pay-method.js) ---- */
const card = (brand, last_4, extra = {}) => ({ id: 'P1', status: 'COMPLETED', source_type: 'CARD', amount_money: { amount: 5000, currency: 'USD' }, card_details: { status: 'CAPTURED', card: { card_brand: brand, last_4, exp_month: 12, exp_year: 2030 }, entry_method: 'KEYED' }, ...extra });
const cashApp = (tag) => ({ id: 'P2', status: 'COMPLETED', source_type: 'WALLET', wallet_details: Object.assign({ status: 'CAPTURED', brand: 'CASH_APP', buyer_full_name: 'Jane Q', buyer_country_code: 'US' }, tag ? { buyer_cashtag: tag } : {}) });
const bank = (b) => ({ id: 'P3', status: 'PENDING', source_type: 'BANK_ACCOUNT', bank_account_details: b });

test('card: brand and last four', () => {
  assert.deepEqual(D(card('VISA', '4242'), 'card'), { label: 'Visa ending 4242', kind: 'card', last4: '4242', brand: 'Visa' });
  assert.equal(D(card('MASTERCARD', '1234')).label, 'Mastercard ending 1234');
  assert.equal(D(card('AMERICAN_EXPRESS', '0005')).label, 'American Express ending 0005');
  assert.equal(D(card('DISCOVER_DINERS', '0004')).label, 'Diners Club ending 0004');
  assert.equal(D(card('OTHER_BRAND', '9999')).label, 'Card ending 9999');
  assert.equal(D(card('VISA', undefined)).label, 'Visa card');
  assert.equal(D(card(undefined, 'abcd')).label, 'Card', 'a last four that is not four digits is never printed');
});

test('Apple Pay and Google Pay: Square reports a CARD payment, the donor choice says wallet', () => {
  assert.equal(D(card('VISA', '4242'), 'applepay').label, 'Apple Pay (Visa ending 4242)');
  assert.equal(D(card('MASTERCARD', '1234'), 'googlepay').label, 'Google Pay (Mastercard ending 1234)');
  assert.equal(D(card('MASTERCARD', '1234'), 'googlepay').kind, 'googlepay');
  assert.equal(D(card('MASTERCARD', '1234'), 'googlepay').last4, '1234');
  // What the live site stores today for both wallets (api/square-pay.js): honest, not a guess between the two.
  assert.equal(D(card('VISA', '4242'), 'wallet').label, 'Digital wallet (Visa ending 4242)');
  // If Square ever marks the wallet itself (VERIFY), that wins over a missing choice.
  assert.equal(D(card('VISA', '4242', { card_details: { card: { card_brand: 'VISA', last_4: '4242' }, wallet: 'APPLE_PAY' } })).label, 'Apple Pay (Visa ending 4242)');
});

test('Cash App Pay: cashtag only when Square returns one', () => {
  assert.equal(D(cashApp(), 'cashapp').label, 'Cash App Pay');
  assert.equal(D(cashApp('$jane'), 'cashapp').label, 'Cash App Pay ($jane)');
  assert.equal(D(cashApp('jane'), 'cashapp').label, 'Cash App Pay ($jane)');
  assert.equal(D(cashApp('<script>'), 'cashapp').label, 'Cash App Pay', 'a malformed cashtag is dropped');
  assert.equal(D(cashApp(), 'cashapp').kind, 'cashapp');
  assert.equal(D(cashApp(), '').label, 'Cash App Pay', 'the payment alone is enough');
});

test('bank transfer (ACH): bank name, account type, last four, each only if present', () => {
  assert.equal(D(bank({ bank_name: 'Chase', transfer_type: 'ACH', ach_details: { routing_number: '021000021', account_number_suffix: '6789', account_type: 'CHECKING' } }), 'ach').label, 'Bank transfer (Chase checking ending 6789)');
  assert.equal(D(bank({ bank_name: 'Wells Fargo', ach_details: { account_number_suffix: '0001', account_type: 'SAVINGS' } })).label, 'Bank transfer (Wells Fargo savings ending 0001)');
  assert.equal(D(bank({ ach_details: { account_number_suffix: '6789' } })).label, 'Bank transfer (account ending 6789)');
  assert.equal(D(bank({ bank_name: 'Chase' })).label, 'Bank transfer (Chase)');
  assert.deepEqual(D(bank({}), 'ach'), { label: 'Bank transfer', kind: 'ach', last4: '', brand: '' });
  assert.equal(D(bank({ ach_details: { account_number_suffix: '6789' } })).last4, '6789');
});

test('falls back to the chosen method name, and to nothing when nothing is known', () => {
  assert.equal(D(null, 'card').label, 'Card');
  assert.equal(D({}, 'ach').label, 'Bank transfer');
  assert.equal(D(undefined, 'applepay').label, 'Apple Pay');
  assert.equal(D(undefined, 'googlepay').label, 'Google Pay');
  assert.equal(D(undefined, 'cashapp').label, 'Cash App Pay');
  assert.equal(D(undefined, 'wallet').label, 'Digital wallet');
  assert.deepEqual(D(null, null), { label: '', kind: '', last4: '', brand: '' });
  assert.equal(D({ source_type: 'CARD' }, '').label, 'Card');
  assert.equal(D(null, 'bitcoin').label, '', 'an unknown choice is not printed');
});

test('a choice that contradicts the payment is ignored', () => {
  assert.equal(D(card('VISA', '4242'), 'cashapp').label, 'Visa ending 4242');
  assert.equal(D(card('VISA', '4242'), 'ach').label, 'Visa ending 4242');
  assert.equal(D(bank({ bank_name: 'Chase' }), 'applepay').label, 'Bank transfer (Chase)');
});

test('labelForRow, kindOfRow and storedColumns', () => {
  assert.equal(PM.labelForRow({ payment_label: 'Visa ending 4242', payment_method: 'card' }), 'Visa ending 4242');
  assert.equal(PM.labelForRow({ payment_label: null, payment_method: 'ach' }), 'Bank transfer');
  assert.equal(PM.labelForRow({}), '');
  assert.equal(PM.kindOfRow({ payment_label: 'Apple Pay (Visa ending 4242)' }), 'applepay');
  assert.equal(PM.kindOfRow({ payment_label: 'Google Pay (Mastercard ending 1234)' }), 'googlepay');
  assert.equal(PM.kindOfRow({ payment_label: 'Cash App Pay ($jane)' }), 'cashapp');
  assert.equal(PM.kindOfRow({ payment_label: 'Bank transfer (Chase checking ending 6789)' }), 'ach');
  assert.equal(PM.kindOfRow({ payment_label: 'Visa ending 4242' }), 'card');
  assert.equal(PM.kindOfRow({ payment_method: 'wallet' }), 'wallet');
  assert.equal(PM.kindOfRow({}), '');
  assert.deepEqual(PM.storedColumns(D(card('VISA', '4242'), 'applepay')), { payment_label: 'Apple Pay (Visa ending 4242)', card_last4: '4242', card_brand: 'Visa' });
  assert.deepEqual(PM.storedColumns(D(cashApp(), 'cashapp')), { payment_label: 'Cash App Pay', card_last4: null, card_brand: null });
  assert.equal(PM.storedColumns(D(bank({ ach_details: { account_number_suffix: '6789' } }))).card_last4, null, 'a bank account number is not stored as a card number');
});

test('webhook helpers: cardLabel uses the donation\'s chosen method; staff alert text', () => {
  const t = webhook._test;
  assert.equal(t.cardLabel(card('VISA', '4242'), { payment_method: 'applepay' }), 'Apple Pay (Visa ending 4242)');
  assert.equal(t.cardLabel(card('VISA', '4242')), 'Visa ending 4242');
  assert.equal(t.cardLabel({}, { payment_label: 'Visa ending 4242' }), 'Visa ending 4242', 'a later event without details keeps the stored label');
  assert.equal(t.bankLabel(bank({ bank_name: 'Chase', ach_details: { account_number_suffix: '6789', account_type: 'CHECKING' } })), 'Bank transfer (Chase checking ending 6789)');
  assert.equal(t.bankLabel(card('VISA', '4242')), '');
});

/* ---- staff Donations list ---- */
const NOW = new Date('2026-11-12T20:00:00.000Z');
const row = (n, cents, extra = {}) => Object.assign({ id: uuid(), paid_at: '2026-11-0' + n + 'T18:00:00Z', amount_cents: cents, currency: 'USD', frequency: 'once', status: 'completed', is_anonymous: false,
  dedication_type: null, dedication_name: null, donor_id: null, receipt_sent_at: null, fund: 'general', source: 'website', donor_email: 'd' + n + '@x.org' }, extra);
function world(donations, missing) {
  const staff = { id: uuid(), email: 'staffy@example.com', full_name: 'Staffy', phone: '', status: 'approved', role: 'staff', created_at: '2026-11-01T00:00:00Z' };
  const db = makeFakeDb({ profiles: [staff], donations, donors: [], people: [], subscribers: [], concern_reports: [], contact_messages: [] }, missing || {});
  db.addUser('t-staff', { id: staff.id, email: staff.email, email_confirmed_at: NOW.toISOString(), last_sign_in_at: NOW.toISOString() });
  return { db };
}
async function call(w, action, params = {}) {
  const res = makeRes();
  await tools({ method: 'POST', headers: { authorization: 'Bearer t-staff' }, body: Object.assign({ action }, params) }, res, { ctx: { db: w.db, send: makeSender(), now: () => NOW } });
  return { status: res.statusCode, body: res.body };
}
const GIFTS = () => [
  row(1, 5000, { payment_method: 'card', payment_label: 'Visa ending 4242', card_last4: '4242', card_brand: 'Visa' }),
  row(2, 9000, { payment_method: 'wallet', payment_label: 'Apple Pay (Visa ending 4242)', fee_covered: true, fee_cents: 88 }),
  row(3, 2500, { payment_method: 'ach', payment_label: 'Bank transfer (Chase checking ending 6789)' }),
  row(4, 1000, { payment_method: 'cashapp', payment_label: 'Cash App Pay' }),
  row(5, 700, { payment_method: 'card' }),             // paid before labels were stored: falls back to the chosen method
  row(6, 400, {}),                                       // nothing recorded
];

test('donations.list returns payment_label, payment_method, fee_cents and fee_covered', async () => {
  const r = await call(world(GIFTS()), 'donations.list', { sort: 'paid_at', dir: 'asc' });
  assert.equal(r.status, 200);
  const by = Object.fromEntries(r.body.rows.map((x) => [x.amount_cents, x]));
  assert.equal(by[5000].payment_label, 'Visa ending 4242');
  assert.equal(by[9000].payment_label, 'Apple Pay (Visa ending 4242)');
  assert.equal(by[9000].fee_covered, true); assert.equal(by[9000].fee_cents, 88);
  assert.equal(by[9000].fee_note, 'Includes $0.88 to cover processing');
  assert.equal(by[5000].fee_covered, false); assert.equal(by[5000].fee_note, '');
  assert.equal(by[2500].payment_method, 'ach');
  assert.equal(by[700].payment_label, 'Card');
  assert.equal(by[400].payment_label, '');
});

test('donations.list filters by method and sorts by it', async () => {
  const w = world(GIFTS());
  const amounts = async (method) => (await call(w, 'donations.list', { method, sort: 'amount', dir: 'asc' })).body.rows.map((x) => x.amount_cents);
  assert.deepEqual(await amounts('card'), [700, 5000]);
  assert.deepEqual(await amounts('applepay'), [9000]);
  assert.deepEqual(await amounts('ach'), [2500]);
  assert.deepEqual(await amounts('cashapp'), [1000]);
  assert.deepEqual(await amounts('none'), [400]);
  assert.equal((await amounts('all')).length, 6);
  assert.equal((await amounts(undefined)).length, 6);
  const sorted = (await call(w, 'donations.list', { sort: 'method', dir: 'asc' })).body.rows.map((x) => x.payment_label);
  assert.deepEqual(sorted, sorted.slice().sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())));
});

test('donations CSV has Paid with and the processing fee note', async () => {
  const r = await call(world(GIFTS()), 'donations.list', { format: 'csv' });
  const csv = String(r.body && r.body.csv != null ? r.body.csv : r.body);
  const head = csv.split('\n')[0];
  assert.ok(head.includes('Paid with') && head.includes('Processing fee'), head);
  assert.ok(csv.includes('Apple Pay (Visa ending 4242)'));
  assert.ok(csv.includes('Includes $0.88 to cover processing'));
  assert.ok(csv.includes('Bank transfer (Chase checking ending 6789)'));
});

test('donations.list still works before db/payments.sql is applied (columns missing)', async () => {
  const w = world(GIFTS().map(({ payment_label, card_last4, card_brand, fee_covered, fee_cents, payment_method, ...rest }) => rest),
    { donations: ['payment_label', 'payment_method', 'fee_cents', 'fee_covered'] });
  const r = await call(w, 'donations.list', {});
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 6);
  assert.ok(r.body.rows.every((x) => x.payment_label === '' && x.fee_covered === false));
  assert.ok(r.body.missing_columns.includes('payment_label'));
});

/* ---- backfill ---- */
test('backfillMethods: dry run writes nothing; write fills only unlabelled rows; re-run does nothing', async () => {
  const rows = [
    { id: '00000000-0000-4000-8000-000000000001', square_payment_id: 'A', payment_method: 'applepay', status: 'completed', payment_label: null },
    { id: '00000000-0000-4000-8000-000000000002', square_payment_id: 'B', payment_method: null, status: 'completed', payment_label: null },
    { id: '00000000-0000-4000-8000-000000000003', square_payment_id: 'C', payment_method: null, status: 'completed', payment_label: null },
    { id: '00000000-0000-4000-8000-000000000004', square_payment_id: 'D', payment_method: null, status: 'completed', payment_label: 'Visa ending 1111' },
    { id: '00000000-0000-4000-8000-000000000005', square_payment_id: 'E', payment_method: null, status: 'completed', payment_label: null },
  ];
  const payments = { A: card('VISA', '4242'), B: cashApp('$jane'), C: null /* no details */ };
  const patches = [];
  const db = {
    async rest(path, o) {
      if (o && o.method === 'PATCH') { const id = /id=eq\.([^&]+)/.exec(path)[1]; Object.assign(rows.find((r) => r.id === id), o.body); patches.push(id); return null; }
      const after = /id=gt\.([^&]+)/.exec(path); const lim = Number(/limit=(\d+)/.exec(path)[1]);
      return rows.filter((r) => r.payment_label == null && (!after || r.id > after[1])).sort((a, b) => (a.id < b.id ? -1 : 1)).slice(0, lim).map((r) => ({ id: r.id, square_payment_id: r.square_payment_id, payment_method: r.payment_method }));
    },
  };
  const readPayment = async (id) => { if (id === 'E') throw new Error('square 404'); return payments[id]; };
  const dry = await PM.backfillMethods({ readPayment, db, write: false, pageSize: 2 });
  assert.deepEqual(dry, { scanned: 4, labelled: 2, no_details: 1, unreadable: 1 });
  assert.equal(patches.length, 0);
  const done = await PM.backfillMethods({ readPayment, db, write: true, pageSize: 2 });
  assert.equal(done.labelled, 2);
  assert.equal(rows[0].payment_label, 'Apple Pay (Visa ending 4242)'); assert.equal(rows[0].card_last4, '4242'); assert.equal(rows[0].card_brand, 'Visa');
  assert.equal(rows[1].payment_label, 'Cash App Pay ($jane)');
  assert.equal(rows[3].payment_label, 'Visa ending 1111', 'an existing label is never overwritten');
  const again = await PM.backfillMethods({ readPayment, db, write: true, pageSize: 2 });
  assert.equal(again.labelled, 0); assert.equal(again.scanned, 2);
});
