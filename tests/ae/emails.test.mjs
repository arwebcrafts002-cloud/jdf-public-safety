// Lane AE: the account line in gift emails, and has_account from the webhook.
// Run: node --test tests/ae/*.test.mjs     Plain node, no network: lane A's fake database and Square (tests/a/harness.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { require, FakeDb, FakeSquare, install, mockRes, setEnv, webhookReq, paymentEvent } from '../a/harness.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const E = require('../../api/_lib/email.js');
const T = require('../../api/_lib/templates.js');
const hook = require('../../api/square-webhook.js');
const intake = require('../../api/intake.js');
const pay = require('../../api/square-pay.js');
const settings = require('../../api/donation-settings.js');
const H = hook._test;
const THANKS = Array.from({ length: 11 }, (_, i) => 'monthly-thanks-' + String(i + 2).padStart(2, '0'));

test('templates: built into templates.js, the account line is an optional link row, one button per email kept', () => {
  for (const n of ['donation-receipt', 'monthly-donor-welcome', ...THANKS]) {
    const src = fs.readFileSync(path.join(root, 'emails', n + '.html'), 'utf8').replace(/\r\n/g, '\n');
    assert.equal(T.templates[n].html, src, n + ': run node tools/build-templates.mjs');
    assert.ok((src.match(/<td class="btn"/g) || []).length <= 1, n + ': still one button');
  }
  const r = T.templates['donation-receipt'].html;
  assert.match(r, /<tr data-optional="1"><td class="px" style="padding:24px 48px 0px;"><div class="tx"[^>]*><a class="lk" href="\{\{manage_url\}\}"[^>]*>\{\{account_cta\}\}<\/a><\/div><\/td><\/tr>/);
  for (const n of THANKS) assert.match(T.templates[n].html, /<tr data-optional="1"><td class="px"[^>]*><div class="tx"[^>]*><a class="lk" href="\{\{manage_url\}\}"[^>]*>Manage your monthly gift<\/a><\/div><\/td><\/tr>/, n);
  assert.match(T.templates['monthly-donor-welcome'].html, /href="\{\{manage_url\}\}"[^>]*>Manage your monthly gift<\/a>/);
  assert.ok(!/monthly-safety-briefing/.test(JSON.stringify(Object.keys(T.templates).filter((n) => T.templates[n].html.includes('{{account_cta}}')))));
});

const base = { first_name: 'Dana', amount: '$180.00', date: 'November 12, 2026', receipt_id: 'JDF-1', fund: 'General', receipt_url: 'https://www.lajdf.com/api/receipt?t=x' };

test('rendered: no account, an account, and the old data (no account fields) all read cleanly', async () => {
  const site = process.env.SITE_URL;
  process.env.SITE_URL = 'https://www.lajdf.com';
  try {
    const none = Object.assign({}, base, H.accountFields(false, 'Dana+Gift@Example.org'));
    const r1 = await E.renderTemplate('donation-receipt', none, { overrides: {} });
    assert.ok(r1.html.includes('href="https://www.lajdf.com/account.html#signup?email=dana%2Bgift%40example.org"'), 'sign-up link with the address');
    assert.ok(r1.html.includes('>Create your account to view and manage your gifts</a>'));
    assert.ok(r1.text.includes('Create your account to view and manage your gifts (https://www.lajdf.com/account.html#signup?email=dana%2Bgift%40example.org)'));

    const has = Object.assign({}, base, H.accountFields(true, 'dana@example.org'));
    const r2 = await E.renderTemplate('donation-receipt', has, { overrides: {} });
    assert.ok(r2.html.includes('href="https://www.lajdf.com/account.html#giving"') && r2.html.includes('>View your gifts</a>'));
    assert.ok(!r2.html.includes('Create your account'));

    const r3 = await E.renderTemplate('donation-receipt', base, { overrides: {} });   // staff preview, My giving copy, an old saved send
    assert.ok(!r3.html.includes('data-optional') && !r3.html.includes('{{') && !r3.html.includes('class="lk" href'), 'the row disappears');

    for (const n of THANKS) {
      const m = await E.renderTemplate(n, Object.assign({}, base, H.accountFields(false, 'dana@example.org')), { overrides: {} });
      assert.ok(m.html.includes('href="https://www.lajdf.com/account.html#signup?email=dana%40example.org"') && m.html.includes('>Manage your monthly gift</a>'), n);
      const w = await E.renderTemplate(n, Object.assign({}, base, H.accountFields(true, 'dana@example.org')), { overrides: {} });
      assert.ok(w.html.includes('href="https://www.lajdf.com/account.html#giving"'), n);
    }
    const unknown = H.accountFields(null, 'dana@example.org');
    assert.equal(unknown.manage_url, 'https://www.lajdf.com/account.html?email=dana%40example.org#giving');
    assert.match(unknown.account_cta, /^Sign in or create your account/);
    for (const v of [true, false, null]) assert.ok(!new RegExp('[' + String.fromCharCode(0x2013, 0x2014) + ']').test(JSON.stringify(H.accountFields(v, 'a@b.org'))));
  } finally { if (site === undefined) delete process.env.SITE_URL; else process.env.SITE_URL = site; }
});

/* The lookup: a profile row gives the user id; the auth admin API says whether the email is confirmed. */
function lookupWorld(profiles, users, opts = {}) {
  setEnv();
  const db = new FakeDb();
  db.t.profiles = profiles;
  const seen = [];
  const handle = db.handle.bind(db);
  db.handle = (method, url, headers, body) => {
    const u = new URL(url);
    if (u.pathname.startsWith('/auth/v1/admin/users/')) {
      seen.push({ path: u.pathname, apikey: headers.apikey });
      if (opts.authDown) return { status: 500, json: { msg: 'down' } };
      const user = users[decodeURIComponent(u.pathname.split('/').pop())];
      return user ? { status: 200, json: user } : { status: 404, json: { msg: 'User not found' } };
    }
    return handle(method, url, headers, body);
  };
  const restore = install({ db, square: new FakeSquare() });
  return { db, seen, restore };
}

test('hasAccount: confirmed account, unconfirmed account, no account, and errors (never throws)', async () => {
  const w = lookupWorld([{ id: 'u1', email: 'dana@example.org' }, { id: 'u2', email: 'new@example.org' }],
    { u1: { id: 'u1', email: 'dana@example.org', email_confirmed_at: '2026-11-01T00:00:00Z' }, u2: { id: 'u2', email: 'new@example.org', email_confirmed_at: null } });
  try {
    assert.equal(await H.hasAccount('Dana@Example.org'), true);
    assert.equal(w.seen[0].path, '/auth/v1/admin/users/u1');
    assert.equal(w.seen[0].apikey, 'sb_secret_test', 'server side, with the service key');
    assert.equal(await H.hasAccount('new@example.org'), false, 'not confirmed yet');
    assert.equal(await H.hasAccount('nobody@example.org'), false);
    assert.equal(await H.hasAccount(''), null);
  } finally { w.restore(); }
  const down = lookupWorld([{ id: 'u1', email: 'dana@example.org' }], {}, { authDown: true });
  try { assert.equal(await H.hasAccount('dana@example.org'), null); } finally { down.restore(); }
  setEnv();
  const noTable = new FakeDb();   // db/training.sql not applied: no profiles table
  const r = install({ db: noTable, square: new FakeSquare() });
  try { assert.equal(await H.hasAccount('dana@example.org'), null); } finally { r(); }
});

const call = async (fn, req) => { const res = mockRes(); await fn(req, res); return res; };

async function giveAndPay(w, body) {
  settings._resetCache();
  const it = await call(intake, { method: 'POST', headers: {}, body: Object.assign({ type: 'donation_intent', first_name: 'Dana', last_name: 'Cohen', email: 'dana@example.org' }, body) });
  assert.equal(it.code, 200, JSON.stringify(it.body));
  const r = await call(pay, { method: 'POST', headers: {}, body: { token: 'cnon:card-nonce-ok', intentId: it.body.intentId, idempotencyKey: '33333333-3333-4333-8333-33333333333' + (body.amount === 36 ? '6' : '1') } });
  assert.equal(r.code, 200, JSON.stringify(r.body));
}

test('webhook: the receipt carries has_account and the right link; the monthly welcome manages in the account, not by email', async () => {
  const w = lookupWorld([{ id: 'u1', email: 'dana@example.org' }], { u1: { id: 'u1', email: 'dana@example.org', email_confirmed_at: '2026-11-01T00:00:00Z' } });
  const sent = [];
  H._setSend(async (a) => { sent.push(a); return { ok: true, id: 'e' + sent.length }; });
  try {
    await giveAndPay(w, { amount: 180, frequency: 'once' });
    const p = w.db.t.donations[0];
    const sq = { id: p.square_payment_id, status: 'COMPLETED', amount_money: { amount: 18000, currency: 'USD' }, reference_id: w.db.t.donation_intents[0].id, order_id: p.square_order_id, card_details: { card: { card_brand: 'VISA', last_4: '1111' } }, created_at: new Date().toISOString() };
    await call(hook, webhookReq(paymentEvent(sq, 'ae-1')));
    const rec = sent.find((s) => s.template === 'donation-receipt');
    assert.ok(rec, 'receipt sent');
    assert.equal(rec.data.has_account, true);
    assert.equal(rec.data.account_cta, 'View your gifts');
    assert.match(rec.data.manage_url, /\/account\.html#giving$/);

    // A monthly gift from someone without an account: the welcome's button goes to sign-up, with the address.
    w.db.t.profiles.length = 0;
    sent.length = 0;
    await giveAndPay(w, { amount: 36, frequency: 'monthly' });
    const bill = { id: 'PAYM-AE', status: 'COMPLETED', amount_money: { amount: 3600, currency: 'USD' }, customer_id: w.db.t.subscriptions[0].square_customer_id, order_id: 'ORD-AE', created_at: new Date().toISOString() };
    await call(hook, webhookReq(paymentEvent(bill, 'ae-m1')));
    const r2 = sent.find((s) => s.template === 'donation-receipt'), wel = sent.find((s) => s.template === 'monthly-donor-welcome');
    assert.ok(r2 && wel, 'receipt and welcome sent: ' + sent.map((s) => s.template).join(', '));
    assert.equal(r2.data.has_account, false);
    assert.equal(r2.data.account_cta, 'Create your account to view and manage your gifts');
    assert.match(wel.data.manage_url, /\/account\.html#signup\?email=dana%40example\.org$/);
    assert.ok(!/^mailto:/.test(wel.data.manage_url));
  } finally { w.restore(); }
});
