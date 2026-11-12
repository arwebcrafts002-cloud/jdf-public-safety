// Live Square SANDBOX test for lane AB (bank transfer, ACH). Run: node tests/ab/live-sandbox.mjs
// Reads STAGING_SQUARE_* from .env.lane (git-ignored); never prints a secret. Square calls are real (sandbox host).
// The database is the in-memory fake (the real Supabase is shared with production and db/payments.sql is not applied).
// How a bank payment is tested without a browser: Square's sandbox accepts "bnon:" tokens as source_id
// (https://developer.squareup.com/docs/devtools/sandbox/payments):
//   bnon:bank-nonce-ok -> PENDING, then COMPLETED about a minute later
//   bnon:bank-nonce-{failure,account-unusable,insufficient-funds,invalid-account,buyer-refused-payment} -> failures
// The Plaid window itself (user_good / pass_good) needs a real browser and was not driven here.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { require, FakeDb, install, mockRes, setEnv, webhookReq, paymentEvent } from '../a/harness.mjs';

const lane = {};
for (const line of fs.readFileSync(new URL('../../.env.lane', import.meta.url), 'utf8').split(/\r?\n/)) { const i = line.indexOf('='); if (i > 0 && !line.startsWith('#')) lane[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
const db = new FakeDb();
const restore = install({ db, realSquare: true });
setEnv({
  SQUARE_ACCESS_TOKEN: lane.STAGING_SQUARE_ACCESS_TOKEN, SQUARE_LOCATION_ID: lane.STAGING_SQUARE_LOCATION_ID, SQUARE_ENVIRONMENT: 'sandbox',
  SQUARE_API_VERSION: lane.SQUARE_API_VERSION, SQUARE_WEBHOOK_SIGNATURE_KEY: lane.STAGING_SQUARE_WEBHOOK_SIGNATURE_KEY, SQUARE_WEBHOOK_URL: 'https://jdf-preview.vercel.app/api/square-webhook',
});
process.env.STAFF_NOTIFY_TO = 'staff@example.org';
const intake = require('../../api/intake.js'); const pay = require('../../api/square-pay.js'); const hook = require('../../api/square-webhook.js');
const sent = []; hook._test._setSend(async (a) => { sent.push(a); return { ok: true, id: 'stub' }; });
const call = async (fn, req) => { const res = mockRes(); await fn(req, res); return res; };
const get = async (id) => (await (await globalThis.fetch('https://connect.squareupsandbox.com/v2/payments/' + id, { headers: { Authorization: 'Bearer ' + process.env.SQUARE_ACCESS_TOKEN, 'Square-Version': process.env.SQUARE_API_VERSION } })).json()).payment;
let bad = 0; const check = (ok, what, extra) => { console.log((ok ? 'PASS ' : 'FAIL ') + what + (extra ? '  ' + extra : '')); if (!ok) bad++; };
const donor = { first_name: 'Ach', last_name: 'Tester', email: 'ach-test@example.org' };

try {
  for (const [token, label] of [['bnon:bank-nonce-ok', 'ok'], ['bnon:bank-nonce-insufficient-funds', 'insufficient funds'], ['bnon:bank-nonce-account-unusable', 'account unusable']]) {
    const it = await call(intake, { method: 'POST', headers: {}, body: { type: 'donation_intent', amount: 18, frequency: 'once', cover_fee: true, payment_method: 'ach', ...donor } });
    const r = await call(pay, { method: 'POST', headers: {}, body: { token, intentId: it.body.intentId, idempotencyKey: crypto.randomUUID(), amount: 19 } });
    if (label !== 'ok') {
      // Sandbox accepts the payment (PENDING) and fails it about a minute later: this is the "fails days later" path.
      check(r.code === 200, 'ACH "' + label + '" accepted as PENDING at creation', 'http ' + r.code + ' ' + (r.body.error || ''));
      const row = db.t.donations.find((x) => x.status === 'pending' && x.idempotency_key && x.id !== db.t.donations[0].id) || db.t.donations[db.t.donations.length - 1];
      let q = await get(row.square_payment_id);
      for (let i = 0; i < 20 && q.status === 'PENDING'; i++) { await new Promise((s2) => setTimeout(s2, 10000)); q = await get(row.square_payment_id); }
      check(q.status === 'FAILED', 'sandbox moved the payment to FAILED', q.status);
      sent.length = 0;
      await call(hook, webhookReq(paymentEvent(q, 'ab-ev-failed-' + label)));
      await call(hook, webhookReq(paymentEvent(q, 'ab-ev-failed2-' + label)));
      const alerts = sent.filter((x) => x.template === 'internal-staff-notification');
      check(db.t.donations.find((x) => x.id === row.id).status === 'failed' && alerts.length === 1 && !sent.some((x) => x.template === 'donation-receipt'), 'webhook on FAILED: gift failed, one staff alert, no receipt', alerts[0] && alerts[0].data.summary.slice(0, 60));
      continue;
    }
    check(r.code === 200 && r.body.ok, 'ACH payment accepted by sandbox for $19.00 ($18 gift + $1.00 fee)', 'http ' + r.code);
    const d = db.t.donations[0];
    check(d && d.status === 'pending' && d.fee_cents === 100 && d.payment_method === 'ach' && d.amount_cents === 1900, 'donation recorded pending with fee 100 and method ach');
    let p = await get(d.square_payment_id);
    check(p.status === 'PENDING' && !!p.bank_account_details, 'Square payment is PENDING with bank_account_details', 'source_type=' + p.source_type + ' keys=' + Object.keys(p.bank_account_details || {}).join(','));
    console.log('     bank_account_details:', JSON.stringify(p.bank_account_details));
    await call(hook, webhookReq(paymentEvent(p, 'ab-ev-pending')));
    check(sent.length === 0 && db.t.donations[0].status === 'pending', 'webhook on PENDING: no receipt');
    for (let i = 0; i < 20 && p.status === 'PENDING'; i++) { await new Promise((s) => setTimeout(s, 10000)); p = await get(d.square_payment_id); }
    check(p.status === 'COMPLETED', 'sandbox moved the payment to COMPLETED', p.status);
    await call(hook, webhookReq(paymentEvent(p, 'ab-ev-done')));
    const rec = sent.find((s) => s.template === 'donation-receipt');
    check(db.t.donations[0].status === 'completed' && !!rec, 'webhook on COMPLETED: gift completed and receipt sent');
    if (rec) console.log('     receipt payment_method=' + JSON.stringify(rec.data.payment_method) + ' fee_note=' + JSON.stringify(rec.data.fee_note) + ' amount=' + rec.data.amount);
  }
} finally { restore(); }
console.log(bad ? bad + ' FAILED' : 'all live checks passed');
process.exit(bad ? 1 : 0);
