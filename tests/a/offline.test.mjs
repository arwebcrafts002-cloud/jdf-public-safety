// Offline tests for lane A. Run: node --test tests/a/
// No network: the database and Square are in-memory fakes (tests/a/harness.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { require, FakeDb, FakeSquare, install, mockRes, setEnv, webhookReq, paymentEvent, sign } from './harness.mjs';

const intake = require('../../api/intake.js');
const pay = require('../../api/square-pay.js');
const hook = require('../../api/square-webhook.js');
const settings = require('../../api/donation-settings.js');
const { cat } = { cat: { ...settings.DEFAULTS, source: 'defaults', foundersTaken: null } };

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';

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
const donor = { first_name: 'Dana', last_name: 'Cohen', email: 'dana@example.org' };
const makeIntent = (w, extra = {}) => call(intake, { method: 'POST', headers: {}, body: { type: 'donation_intent', amount: 180, frequency: 'once', ...donor, ...extra } });
const payReq = (intentId, key, extra = {}) => ({ method: 'POST', headers: {}, body: { token: 'cnon:card-nonce-ok', intentId, idempotencyKey: key, ...extra } });

// ---------------------------------------------------------------- amount validation
test('amount validation: accepts good amounts, rejects bad ones', () => {
  const c = intake._test.centsFrom;
  assert.equal(c(18, cat), 1800);
  assert.equal(c('1,800', cat), 180000);
  assert.equal(c('$618.50', cat), 61850);
  assert.equal(c(1, cat), 100);
  assert.equal(c(52000, cat), 5200000);
  assert.equal(c(100000, cat), 10000000);
  for (const bad of [0, 0.99, -5, 100000.01, 1e9, NaN, '', 'abc', null, undefined, 10.005, Infinity]) assert.equal(c(bad, cat), null, 'should reject ' + bad);
});

test('intake: level and fund are recomputed on the server, browser values ignored', () => {
  const row = intake._test.row;
  const meta = {};
  const r1 = row('donation_intent', { ...donor, amount: 18000, frequency: 'once', tier: 'friend', fund: 'k9' }, meta, cat);
  assert.equal(r1.tier, 'founder'); assert.equal(r1.fund, 'k9');                    // explicit fund kept
  const r2 = row('donation_intent', { ...donor, amount: 18000, frequency: 'once' }, meta, cat);
  assert.equal(r2.fund, 'founders');                                                // default fund becomes founders
  const r3 = row('donation_intent', { ...donor, amount: 18000, frequency: 'monthly', tier: 'founder' }, meta, cat);
  assert.equal(r3.tier, null); assert.equal(r3.fund, 'general');                    // monthly never takes a level
  const r4 = row('donation_intent', { ...donor, amount: 20, fund: 'nonsense' }, meta, cat);
  assert.equal(r4.fund, 'general'); assert.equal(r4.tier, null);
  const r5 = row('donation_intent', { ...donor, amount: 20, fund: 'founders' }, meta, cat);
  assert.equal(r5.fund, 'general');                                                  // cannot pick founders by hand
  assert.equal(row('donation_intent', { ...donor, amount: 0.5 }, meta, cat), null);
  assert.equal(row('donation_intent', { ...donor, email: 'nope', amount: 20 }, meta, cat), null);
  assert.ok(/^[A-Za-z0-9_-]{32}$/.test(r1.public_token));
  assert.notEqual(r1.public_token, r2.public_token);
});

test('intake: over the limit gets a plain message; success returns intentId and token', async () => {
  const w = world();
  try {
    const big = await makeIntent(w, { amount: 110000 });
    assert.equal(big.code, 422); assert.match(big.body.message, /\(213\) 260-0061/);
    const ok = await makeIntent(w);
    assert.equal(ok.code, 200); assert.ok(ok.body.intentId); assert.ok(ok.body.token);
    assert.equal(w.db.t.donation_intents.length, 1);
    assert.equal(w.db.t.donation_intents[0].amount_cents, 18000);
  } finally { w.restore(); }
});

// ---------------------------------------------------------------- signature
test('signature: known HMAC vector', () => {
  // openssl dgst -sha256 -hmac test-key -binary over "https://example.com/hook" + '{"a":1}', base64
  const known = 'Yx5dhoxtlYTjUKopEaTVnAazFhfer0ybEufNBNE9cXI=';
  const v = hook._test.validSignature;
  assert.equal(v('{"a":1}', known, 'https://example.com/hook', 'test-key'), true);
  assert.equal(v(Buffer.from('{"a":1}'), known, 'https://example.com/hook', 'test-key'), true);
  assert.equal(v('{"a":2}', known, 'https://example.com/hook', 'test-key'), false);          // body changed
  assert.equal(v('{"a":1}', known, 'https://example.com/hook/', 'test-key'), false);         // URL changed
  assert.equal(v('{"a":1}', known, 'https://example.com/hook', 'other-key'), false);         // wrong key
  assert.equal(v('{"a":1}', '', 'https://example.com/hook', 'test-key'), false);
  assert.equal(v('{"a":1}', undefined, 'https://example.com/hook', 'test-key'), false);
  assert.equal(v('{"a":1}', 'AAAA', 'https://example.com/hook', 'test-key'), false);
  assert.equal(v(null, known, 'https://example.com/hook', 'test-key'), false);
  assert.equal(sign('{"a":1}', 'https://example.com/hook', 'test-key'), known);
});

test('webhook handler: bad signature is refused and changes nothing', async () => {
  const w = world();
  try {
    const ev = paymentEvent({ id: 'P1', status: 'COMPLETED', amount_money: { amount: 1800, currency: 'USD' } }, 'ev1');
    for (const req of [webhookReq(ev, { tamper: true }), webhookReq(ev, { key: 'wrong' }), webhookReq(ev, { url: 'https://evil.example/hook' }),
      { method: 'POST', rawBody: Buffer.from(JSON.stringify(ev)), headers: {} }]) {
      const r = await call(hook, req);
      assert.equal(r.code, 401);
    }
    assert.equal(w.db.t.donations.length, 0); assert.equal(w.sent.length, 0); assert.equal(w.db.t.square_events.length, 0);
    assert.equal((await call(hook, { method: 'GET', headers: {} })).code, 405);
  } finally { w.restore(); }
});

test('webhook handler: unhandled event types return 200 and do nothing', async () => {
  const w = world();
  try {
    const ev = { type: 'bank_account.created', event_id: 'evx', data: { object: {} } };
    const r = await call(hook, webhookReq(ev));
    assert.equal(r.code, 200);
    assert.equal(w.db.log.length, 0); assert.equal(w.sent.length, 0);
  } finally { w.restore(); }
});

// ---------------------------------------------------------------- pay -> pending -> webhook paid
test('one-time: charged amount comes from the stored intent; status stays pending until the webhook', async () => {
  const w = world();
  try {
    const it = await makeIntent(w);
    const r = await call(pay, payReq(it.body.intentId, UUID_A, { amount: 180 }));
    assert.equal(r.code, 200); assert.equal(r.body.ok, true); assert.equal(r.body.token, it.body.token);
    const pays = [...w.square.payments.values()];
    assert.equal(pays.length, 1); assert.equal(pays[0].amount_money.amount, 18000);
    assert.equal(pays[0].reference_id, it.body.intentId);
    assert.equal(w.db.t.donations.length, 1);
    assert.equal(w.db.t.donations[0].status, 'pending');                 // never paid because the browser says so
    assert.equal(w.db.t.donation_intents[0].matched_donation, w.db.t.donations[0].id);
    assert.equal(w.sent.length, 0);                                       // no receipt before the webhook
    const st = await call(pay, { method: 'GET', headers: {}, query: { t: it.body.token } });
    assert.equal(st.body.status, 'pending'); assert.equal(st.body.amount, 180);

    const wr = await call(hook, webhookReq(paymentEvent(pays[0], 'evA')));
    assert.equal(wr.code, 200);
    assert.equal(w.db.t.donations[0].status, 'completed');
    const rec = w.sent.filter((s) => s.template === 'donation-receipt');
    assert.equal(rec.length, 1);
    assert.equal(rec[0].idempotencyKey, pays[0].id);                      // idempotencyKey = the payment id
    assert.equal(rec[0].to, 'dana@example.org');
    assert.equal(rec[0].data.amount, '$180.00'); assert.equal(rec[0].data.payment_method, 'Visa ending 1111');
    assert.equal('tax_statement' in rec[0].data, false);                  // no tax statement configured: no tax data at all
    const st2 = await call(pay, { method: 'GET', headers: {}, query: { t: it.body.token } });
    assert.equal(st2.body.status, 'paid');
  } finally { w.restore(); }
});

test('amount cannot be changed by the browser', async () => {
  const w = world();
  try {
    const it = await makeIntent(w);
    const r = await call(pay, payReq(it.body.intentId, UUID_A, { amount: 1 }));
    assert.equal(r.code, 422);
    assert.equal(w.square.payments.size, 0);
    // an unknown intent is refused, and nothing is charged
    const r2 = await call(pay, payReq(UUID_B, UUID_B));
    assert.equal(r2.code, 422); assert.equal(w.square.payments.size, 0);
  } finally { w.restore(); }
});

test('declined card: plain message, nothing recorded', async () => {
  const w = world();
  try {
    const it = await makeIntent(w);
    const r = await call(pay, { method: 'POST', headers: {}, body: { token: 'cnon:card-nonce-declined', intentId: it.body.intentId, idempotencyKey: UUID_A } });
    assert.equal(r.code, 402); assert.equal(r.body.error, 'card_declined');
    assert.match(r.body.message, /declined/i);
    assert.equal(w.db.t.donations.length, 0);
    assert.equal(w.db.t.donation_intents[0].matched_donation, null);
    assert.ok(!JSON.stringify(r.body).includes('GENERIC_DECLINE'));        // no raw Square error text
  } finally { w.restore(); }
});

// ---------------------------------------------------------------- idempotency
test('idempotency: double submit (concurrent and repeated) charges once', async () => {
  const w = world();
  try {
    const it = await makeIntent(w);
    const [a, b] = await Promise.all([call(pay, payReq(it.body.intentId, UUID_A)), call(pay, payReq(it.body.intentId, UUID_A))]);
    assert.equal(a.code, 200); assert.equal(b.code, 200);
    const c = await call(pay, payReq(it.body.intentId, UUID_A));
    assert.equal(c.code, 200); assert.equal(c.body.replay, true);
    const d = await call(pay, payReq(it.body.intentId, UUID_B));                  // even a NEW key on a paid intent
    assert.equal(d.body.replay, true);
    assert.equal(w.square.payments.size, 1, 'exactly one Square payment');
    assert.equal(w.db.t.donations.length, 1, 'exactly one donation row');
  } finally { w.restore(); }
});

test('idempotency: the same event id twice, and the same payment in two different events, send one receipt', async () => {
  const w = world();
  try {
    process.env.STAFF_NOTIFY_TO = 'staff@example.org';
    const it = await makeIntent(w);
    await call(pay, payReq(it.body.intentId, UUID_A));
    const p = [...w.square.payments.values()][0];
    assert.equal((await call(hook, webhookReq(paymentEvent(p, 'evA')))).code, 200);
    const dup = await call(hook, webhookReq(paymentEvent(p, 'evA')));              // Square redelivers the same event
    assert.equal(dup.body.duplicate, true);
    assert.equal((await call(hook, webhookReq(paymentEvent(p, 'evB', 'payment.created')))).code, 200);   // another event, same payment
    assert.equal(w.sent.filter((s) => s.template === 'donation-receipt').length, 1);
    assert.equal(w.sent.filter((s) => s.template === 'internal-staff-notification').length, 1);
    assert.equal(w.db.t.donations.length, 1);
    assert.equal(w.db.t.square_events.filter((e) => e.processed_at).length, 2);
  } finally { w.restore(); }
});

test('a late "pending" event cannot undo a completed gift', async () => {
  const w = world();
  try {
    const it = await makeIntent(w);
    await call(pay, payReq(it.body.intentId, UUID_A));
    const p = [...w.square.payments.values()][0];
    await call(hook, webhookReq(paymentEvent(p, 'e1')));
    await call(hook, webhookReq(paymentEvent({ ...p, status: 'APPROVED' }, 'e2')));
    assert.equal(w.db.t.donations[0].status, 'completed');
  } finally { w.restore(); }
});

test('webhook arriving before the pay request records the gift, and pay then does not reset it to pending', async () => {
  const w = world();
  try {
    const it = await makeIntent(w);
    const early = { id: 'PAYEARLY', status: 'COMPLETED', amount_money: { amount: 18000, currency: 'USD' }, reference_id: it.body.intentId, buyer_email_address: 'dana@example.org', created_at: new Date().toISOString() };
    await call(hook, webhookReq(paymentEvent(early, 'eE')));
    assert.equal(w.db.t.donations[0].status, 'completed');
    assert.equal(w.db.t.donations[0].donor_id != null, true);                       // linked through reference_id
    assert.equal(w.db.t.donation_intents[0].matched_donation, w.db.t.donations[0].id);
    w.square.byKey.set(UUID_A, early); w.square.payments.set('PAYEARLY', early);    // Square returns that same payment for the key
    await call(pay, payReq(it.body.intentId, UUID_B));                              // intent already matched: replay, no new charge
    assert.equal(w.db.t.donations[0].status, 'completed');
    assert.equal(w.sent.filter((s) => s.template === 'donation-receipt').length, 1);
  } finally { w.restore(); }
});

// ---------------------------------------------------------------- founders, tax, monthly, refunds
test('founders: seats go to one-time gifts at the founder level only, once each', async () => {
  const w = world();
  try {
    const give = async (amount, frequency, key, ev) => {
      const it = await makeIntent(w, { amount, frequency, email: key + '@example.org' });
      await call(pay, payReq(it.body.intentId, key));
      const p = [...w.square.payments.values()].pop();
      await call(hook, webhookReq(paymentEvent(p, ev)));
      await call(hook, webhookReq(paymentEvent(p, ev + 'again', 'payment.created')));
      return w.db.t.donations.find((d) => d.square_payment_id === p.id);
    };
    const k = (n) => `3333333${n}-3333-4333-8333-333333333333`;
    const f1 = await give(3600, 'once', k(1), 'f1');
    const f2 = await give(5000, 'once', k(2), 'f2');
    const low = await give(3599, 'once', k(3), 'f3');
    assert.equal(f1.founder_number, 1); assert.equal(f2.founder_number, 2);
    assert.equal(low.founder_number, null);
    assert.equal(w.db.t.donations.filter((d) => d.founder_number).length, 2);
  } finally { w.restore(); }
});

test('tax statement: sent only when RECEIPT_TAX_STATEMENT is set', async () => {
  const w = world();
  try {
    process.env.RECEIPT_TAX_STATEMENT = 'Approved sentence.';
    const it = await makeIntent(w);
    await call(pay, payReq(it.body.intentId, UUID_A));
    await call(hook, webhookReq(paymentEvent([...w.square.payments.values()][0], 'evT')));
    assert.equal(w.sent[0].data.tax_statement, 'Approved sentence.');
  } finally { delete process.env.RECEIPT_TAX_STATEMENT; w.restore(); }
});

test('anonymous donor: receipt says so, staff alert still carries the real contact', async () => {
  const w = world();
  try {
    process.env.STAFF_NOTIFY_TO = 'staff@example.org';
    const it = await makeIntent(w, { anonymous: true, dedication_type: 'memory', dedication_name: 'Sarah' });
    await call(pay, payReq(it.body.intentId, UUID_A));
    await call(hook, webhookReq(paymentEvent([...w.square.payments.values()][0], 'evAn')));
    const rec = w.sent.find((s) => s.template === 'donation-receipt');
    assert.equal(rec.data.recognition, 'Anonymous, as you asked'); assert.equal(rec.data.display_name, '');
    assert.equal(rec.data.dedication, 'In memory of Sarah');
    const staff = w.sent.find((s) => s.template === 'internal-staff-notification');
    assert.equal(staff.data.anonymous, 'Yes'); assert.equal(staff.data.contact_email, 'dana@example.org');
  } finally { w.restore(); }
});

test('monthly: static-price variation per amount, subscription recorded, first payment sends receipt + welcome once', async () => {
  const w = world();
  try {
    const it = await makeIntent(w, { amount: 36, frequency: 'monthly' });
    const r = await call(pay, payReq(it.body.intentId, UUID_A));
    assert.equal(r.code, 200);
    assert.ok(w.square.calls.includes('POST /v2/subscriptions'));
    assert.ok(!w.square.calls.includes('POST /v2/payments'), 'monthly must not also create a one-off payment');
    assert.equal(w.db.t.square_plan_variations[0].amount_cents, 3600);
    assert.equal(w.db.t.subscriptions.length, 1);
    assert.equal(w.db.t.donation_intents[0].matched_subscription, w.db.t.subscriptions[0].id);
    // Square bills the first month: a payment event for the customer, no reference_id
    const bill = { id: 'PAYM1', status: 'COMPLETED', amount_money: { amount: 3600, currency: 'USD' }, customer_id: 'CUST1', order_id: 'ORDM1', created_at: new Date().toISOString() };
    await call(hook, webhookReq(paymentEvent(bill, 'm1')));
    await call(hook, webhookReq(paymentEvent(bill, 'm1b')));
    const d = w.db.t.donations[0];
    assert.equal(d.frequency, 'monthly'); assert.equal(d.status, 'completed'); assert.equal(d.founder_number, null);
    assert.equal(w.sent.filter((s) => s.template === 'donation-receipt').length, 1);
    assert.equal(w.sent.filter((s) => s.template === 'monthly-donor-welcome').length, 1);
    // second month: that month's thank-you (it is the receipt) instead of the receipt, no second welcome
    const bill2 = { ...bill, id: 'PAYM2', order_id: 'ORDM2' };
    await call(hook, webhookReq(paymentEvent(bill2, 'm2')));
    assert.equal(w.sent.filter((s) => s.template === 'donation-receipt').length, 1);
    assert.equal(w.sent.filter((s) => s.template === 'monthly-thanks-02').length, 1);
    assert.equal(w.sent.filter((s) => s.template === 'monthly-donor-welcome').length, 1);
    // same amount again reuses the cached variation
    const it2 = await makeIntent(w, { amount: 36, frequency: 'monthly', email: 'b@example.org' });
    await call(pay, payReq(it2.body.intentId, UUID_B));
    assert.equal(w.db.t.square_plan_variations.length, 1);
  } finally { w.restore(); }
});

test('refund and subscription events update the records', async () => {
  const w = world();
  try {
    const it = await makeIntent(w);
    await call(pay, payReq(it.body.intentId, UUID_A));
    const p = [...w.square.payments.values()][0];
    await call(hook, webhookReq(paymentEvent(p, 'r0')));
    p.refunded_money = { amount: 18000, currency: 'USD' };                              // what Square reports on the payment
    const ev = { type: 'refund.updated', event_id: 'r1', data: { object: { refund: { id: 'RF1', payment_id: p.id, status: 'COMPLETED', amount_money: { amount: 18000 } } } } };
    assert.equal((await call(hook, webhookReq(ev))).code, 200);
    assert.equal(w.db.t.donations[0].status, 'refunded'); assert.equal(w.db.t.donations[0].refunded_cents, 18000);
    // pending refund is ignored
    const ev2 = { ...ev, event_id: 'r2', data: { object: { refund: { ...ev.data.object.refund, status: 'PENDING' } } } };
    assert.equal((await call(hook, webhookReq(ev2))).code, 200);
    // subscription canceled
    w.db.t.subscriptions.push({ id: 's', square_subscription_id: 'SUBX', status: 'active' });
    const ev3 = { type: 'subscription.updated', event_id: 's1', data: { object: { subscription: { id: 'SUBX', status: 'CANCELED' } } } };
    await call(hook, webhookReq(ev3));
    assert.equal(w.db.t.subscriptions[0].status, 'canceled'); assert.ok(w.db.t.subscriptions[0].canceled_at);
  } finally { w.restore(); }
});

// ---------------------------------------------------------------- thank-you privacy
test('thank-you status: only the holder of the token sees a gift, and no personal data is returned', async () => {
  const w = world();
  try {
    const a = await makeIntent(w, { email: 'a@example.org', amount: 90 });
    const b = await makeIntent(w, { email: 'b@example.org', amount: 3600 });
    const ra = await call(pay, { method: 'GET', headers: {}, query: { t: a.body.token } });
    assert.equal(ra.body.amount, 90);
    const text = JSON.stringify(ra.body);
    for (const leak of ['a@example.org', 'Dana', 'Cohen', a.body.intentId, b.body.intentId]) assert.ok(!text.includes(leak), 'leaked ' + leak);
    // the intent id (a serial-like uuid) is not a way in; neither is a guess
    for (const t of [a.body.intentId, 'x'.repeat(32), '1', '', undefined, a.body.token.slice(0, -1) + (a.body.token.endsWith('A') ? 'B' : 'A')]) {
      const r = await call(pay, { method: 'GET', headers: {}, query: { t } });
      assert.equal(r.code, 404);
    }
    assert.equal(ra.headers['Cache-Control'], 'no-store');
  } finally { w.restore(); }
});

test('donation-settings: public view has no donor data and falls back to defaults', async () => {
  const w = world();
  try {
    const r = await call(settings, { method: 'GET', headers: {} });
    assert.equal(r.code, 200);
    assert.ok(r.body.funds.some((f) => f.slug === 'k9'));
    assert.equal(r.body.limits.max, 100000);
    assert.equal(r.body.founders.total, 18); assert.equal(r.body.founders.open, 18); // 18 founding seats (19 Nov)
    w.db.t.donations.push({ id: 'x', founder_number: 1 }, { id: 'y', founder_number: 2 });
    settings._resetCache();
    const r2 = await call(settings, { method: 'GET', headers: {} });
    assert.equal(r2.body.founders.taken, 2); assert.equal(r2.body.founders.open, 16);
    assert.ok(!JSON.stringify(r2.body).includes('"x"'));
  } finally { w.restore(); }
});
