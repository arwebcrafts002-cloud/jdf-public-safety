// Live Square SANDBOX test for lane A. Run: node tests/a/live-sandbox.mjs
// Reads STAGING_SQUARE_* from .env.lane (git-ignored) and never prints a secret.
// Square calls are REAL (connect.squareupsandbox.com). The database is the in-memory fake: the real Supabase is
// shared with production and may not be changed, and the tables this lane adds are not applied there yet.
// The only real Supabase calls are two harmless reads of existing functions (see the end).
// The browser card form (the Square iframe) cannot be driven from here; cnon: test nonces stand in for it.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { require, FakeDb, install, mockRes, setEnv, webhookReq, paymentEvent } from './harness.mjs';

const envFile = new URL('../../.env.lane', import.meta.url);
const lane = {};
for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) { const i = line.indexOf('='); if (i > 0 && !line.startsWith('#')) lane[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }

const db = new FakeDb();
const restore = install({ db, realSquare: true });
setEnv({
  SQUARE_ACCESS_TOKEN: lane.STAGING_SQUARE_ACCESS_TOKEN, SQUARE_LOCATION_ID: lane.STAGING_SQUARE_LOCATION_ID,
  SQUARE_ENVIRONMENT: 'sandbox', SQUARE_API_VERSION: lane.SQUARE_API_VERSION,
  SQUARE_WEBHOOK_SIGNATURE_KEY: lane.STAGING_SQUARE_WEBHOOK_SIGNATURE_KEY, SQUARE_WEBHOOK_URL: 'https://jdf-preview.vercel.app/api/square-webhook',
});
const intake = require('../../api/intake.js');
const pay = require('../../api/square-pay.js');
const hook = require('../../api/square-webhook.js');
const sent = [];
hook._test._setSend(async (a) => { sent.push(a); return { ok: true, id: 'stub' }; });

const call = async (fn, req) => { const res = mockRes(); await fn(req, res); return res; };
const sq = async (method, path, body) => {
  const r = await fetch('https://connect.squareupsandbox.com' + path, { method, headers: { Authorization: 'Bearer ' + process.env.SQUARE_ACCESS_TOKEN, 'Square-Version': process.env.SQUARE_API_VERSION, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return r.json();
};
let failures = 0;
const check = (name, cond, extra = '') => { console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra ? '  ' + extra : '')); if (!cond) failures++; };
const stamp = Date.now().toString(36);
const donor = (n) => ({ first_name: 'Lane', last_name: 'AutoTest', email: `lane-a-${stamp}-${n}@example.org` });
const intent = (o) => call(intake, { method: 'POST', headers: {}, body: { type: 'donation_intent', ...donor(o.n), ...o } });
const payReq = (id, token = 'cnon:card-nonce-ok', key = crypto.randomUUID()) => ({ method: 'POST', headers: {}, body: { token, intentId: id, idempotencyKey: key } });

try {
  // 1. one-time $18 --------------------------------------------------------
  const i1 = await intent({ n: 1, amount: 18, frequency: 'once', fund: 'k9' });
  const r1 = await call(pay, payReq(i1.body.intentId));
  check('one-time: pay returns ok', r1.code === 200 && r1.body.ok, 'status ' + r1.code);
  const d1 = db.t.donations[0];
  check('one-time: donation recorded as pending (not paid) before any webhook', d1 && d1.status === 'pending' && d1.amount_cents === 1800 && d1.fund === 'k9');
  const p1 = (await sq('GET', '/v2/payments/' + d1.square_payment_id)).payment;
  check('Square payment is COMPLETED for exactly $18.00', p1.status === 'COMPLETED' && p1.amount_money.amount === 1800, p1.id);
  check('Square payment carries our intent id as reference_id', p1.reference_id === i1.body.intentId);
  check('Square payment has buyer email, receipt_url, card_details.card.{card_brand,last_4}', !!(p1.buyer_email_address && p1.receipt_url && p1.card_details?.card?.last_4 && p1.card_details.card.card_brand), `${p1.card_details?.card?.card_brand} ${p1.card_details?.card?.last_4}`);
  const o1 = (await sq('GET', '/v2/orders/' + p1.order_id)).order;
  check('fund is visible as the order line item name', o1?.line_items?.[0]?.name === 'Donation: K-9 explosive detection', o1?.line_items?.[0]?.name);
  check('payment note carries the fund', /Fund: K-9/.test(p1.note || ''), p1.note);

  // 2. webhook with the real payment, signed with the sandbox key --------------
  const wh = await call(hook, webhookReq(paymentEvent(p1, 'live-ev-' + stamp + '-1')));
  check('webhook (real sandbox key + staging URL): 200 and gift becomes completed', wh.code === 200 && db.t.donations[0].status === 'completed');
  check('exactly one receipt, idempotencyKey = payment id', sent.filter((s) => s.template === 'donation-receipt').length === 1 && sent[0].idempotencyKey === p1.id);
  console.log('     receipt data keys:', Object.keys(sent[0].data).join(','), '| payment_method:', sent[0].data.payment_method);
  await call(hook, webhookReq(paymentEvent(p1, 'live-ev-' + stamp + '-1')));
  await call(hook, webhookReq(paymentEvent(p1, 'live-ev-' + stamp + '-2', 'payment.created')));
  check('redelivery and a second event for the same payment: still one receipt', sent.filter((s) => s.template === 'donation-receipt').length === 1);

  // 3. declined card ------------------------------------------------------------
  const i2 = await intent({ n: 2, amount: 36, frequency: 'once' });
  const before = db.t.donations.length;
  const r2 = await call(pay, payReq(i2.body.intentId, 'cnon:card-nonce-declined'));
  check('declined nonce: 402 with a plain message, nothing recorded', r2.code === 402 && r2.body.error === 'card_declined' && db.t.donations.length === before, r2.body.message);

  // 4. double submit: same key twice at once -------------------------------------
  const i3 = await intent({ n: 3, amount: 18, frequency: 'once' });
  const key3 = crypto.randomUUID();
  const [a, b] = await Promise.all([call(pay, payReq(i3.body.intentId, 'cnon:card-nonce-ok', key3)), call(pay, payReq(i3.body.intentId, 'cnon:card-nonce-ok', key3))]);
  await new Promise((r) => setTimeout(r, 4000));   // Square's payment list lags a moment behind
  const list = (await sq('GET', '/v2/payments?location_id=' + process.env.SQUARE_LOCATION_ID + '&limit=20&sort_order=DESC')).payments || [];
  const same = list.filter((p) => p.reference_id === i3.body.intentId);
  check('double submit: both answered ok, exactly one Square payment, one donation row', a.code === 200 && b.code === 200 && same.length === 1 && db.t.donations.filter((d) => d.donor_email === donor(3).email).length === 1, `square payments for this intent: ${same.length}`);

  // 5. refund ----------------------------------------------------------------------
  const rf = await sq('POST', '/v2/refunds', { idempotency_key: crypto.randomUUID(), payment_id: p1.id, amount_money: { amount: 1800, currency: 'USD' } });
  check('sandbox refund created', !!rf.refund, rf.refund?.status || JSON.stringify(rf.errors));
  if (rf.refund) {
    await new Promise((r) => setTimeout(r, 2500));
    const rfn = (await sq('GET', '/v2/refunds/' + rf.refund.id)).refund;
    const ev = { type: 'refund.updated', event_id: 'live-rf-' + stamp, data: { object: { refund: rfn } } };
    const rr = await call(hook, webhookReq(ev));
    const after = db.t.donations.find((d) => d.square_payment_id === p1.id);
    check('refund event: gift marked refunded for $18.00', rr.code === 200 && after.status === 'refunded' && after.refunded_cents === 1800, 'refund status ' + rfn?.status);
  }

  // 6. monthly: customer, card on file, subscription ----------------------------------
  const i4 = await intent({ n: 4, amount: 36, frequency: 'monthly' });
  const r4 = await call(pay, payReq(i4.body.intentId));
  check('monthly: pay returns ok', r4.code === 200 && r4.body.ok, 'status ' + r4.code + ' ' + JSON.stringify(r4.body));
  const sub = db.t.subscriptions[0];
  const live = sub && (await sq('GET', '/v2/subscriptions/' + sub.square_subscription_id)).subscription;
  check('monthly: Square subscription exists with our customer and a card on file', !!(live && live.customer_id && live.card_id), live && `${live.id} status ${live.status}`);
  const variation = db.t.square_plan_variations[0];
  const cat = (await sq('GET', '/v2/catalog/object/' + variation.variation_id)).object;
  const price = cat?.subscription_plan_variation_data?.phases?.[0]?.pricing;
  check('monthly: plan variation is STATIC priced at exactly the chosen $36.00', price?.type === 'STATIC' && (price.price?.amount ?? price.price_money?.amount) === 3600, JSON.stringify(price));
  const i5 = await intent({ n: 4, amount: 36, frequency: 'monthly' });
  await call(pay, payReq(i5.body.intentId));
  check('monthly: a second $36 donor reuses the same variation (idempotent catalog upsert)', db.t.square_plan_variations.length === 1 && db.t.subscriptions[1] && true);
  await new Promise((r) => setTimeout(r, 9000));
  const later = (await sq('GET', '/v2/subscriptions/' + sub.square_subscription_id)).subscription;
  const invs = (await sq('POST', '/v2/invoices/search', { query: { filter: { location_ids: [process.env.SQUARE_LOCATION_ID], customer_ids: [live.customer_id] } } })).invoices || [];
  const inv = invs.find((i) => i.subscription_id === sub.square_subscription_id);
  const invAmount = inv && inv.payment_requests && inv.payment_requests[0] && (inv.payment_requests[0].computed_amount_money || {}).amount;
  check('monthly: Square billed the FIRST month at once, invoice PAID for exactly the chosen $36.00', !!inv && inv.status === 'PAID' && invAmount === 3600, `subscription ${later.status}, invoice ${inv && inv.status} ${invAmount}`);

  // replay that real first-month payment through the webhook, in the order Square sends events
  const pays = (await sq('GET', '/v2/payments?location_id=' + process.env.SQUARE_LOCATION_ID + '&limit=20&sort_order=DESC')).payments || [];
  const billed = inv && pays.find((p) => p.order_id === inv.order_id);
  check('monthly: the invoice payment exists with customer_id and the chosen amount', !!billed && billed.amount_money.amount === 3600 && !!billed.customer_id, billed && ('customer_id ' + (billed.customer_id ? 'present' : 'MISSING') + ', reference_id ' + (billed.reference_id || 'none')));
  if (billed) {
    const before = sent.length;
    await call(hook, webhookReq(paymentEvent(billed, 'live-m-' + stamp + '-1', 'payment.created')));
    await call(hook, webhookReq({ type: 'invoice.payment_made', event_id: 'live-m-' + stamp + '-2', data: { object: { invoice: inv } } }));
    await call(hook, webhookReq(paymentEvent(billed, 'live-m-' + stamp + '-3', 'payment.updated')));
    const md = db.t.donations.find((d) => d.square_payment_id === billed.id);
    check('monthly webhook: donation is monthly, completed, linked to THIS subscription, no founder seat', md && md.frequency === 'monthly' && md.status === 'completed' && md.subscription_id === sub.id && md.founder_number == null);
    const mine = sent.slice(before);
    check('monthly webhook: one receipt and one monthly-donor-welcome', mine.filter((x) => x.template === 'donation-receipt').length === 1 && mine.filter((x) => x.template === 'monthly-donor-welcome').length === 1, mine.map((x) => x.template).join(','));
  }

  // 7. existing database functions (real Supabase, read-only / no-op) -----------------------
  restore();
  const H = { apikey: lane.SUPABASE_SECRET_KEY, 'Content-Type': 'application/json' };
  const taken = await fetch(lane.SUPABASE_URL + '/rest/v1/rpc/founders_taken', { method: 'POST', headers: H, body: '{}' });
  check('real DB: founders_taken() exists and returns a number', taken.ok && typeof (await taken.json()) === 'number');
  const none = await fetch(lane.SUPABASE_URL + '/rest/v1/rpc/assign_founder_number', { method: 'POST', headers: H, body: JSON.stringify({ p_donation: crypto.randomUUID() }) });
  check('real DB: assign_founder_number(p_donation uuid) exists; an unknown gift gets null (no change made)', none.ok && (await none.json()) === null);
} catch (e) {
  console.log('ERROR', e && e.stack || e);
  failures++;
}
console.log(failures ? `\n${failures} FAILED` : '\nall live checks passed');
process.exit(failures ? 1 : 0);
