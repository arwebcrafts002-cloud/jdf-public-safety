// Lane K offline tests. Run: node --test tests/k/
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { makeFakeDb, makeSender, makeRes, uuid } from '../c/fake-db.mjs';
import { FakeDb, FakeSquare, install, mockRes, setEnv, webhookReq, paymentEvent } from '../a/harness.mjs';
const require = createRequire(import.meta.url);
const handler = require('../../api/admin-tools.js');
const hook = require('../../api/square-webhook.js');
const E = require('../../api/_lib/email.js');
const read = (f) => fs.readFileSync(new URL('../../' + f, import.meta.url), 'utf8');

const NOW = new Date('2027-01-10T20:00:00.000Z');
Object.assign(process.env, { SUPABASE_URL: 'https://example.invalid', SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_test', RESEND_API_KEY: 'test', EMAIL_FROM: 'JDF <t@example.org>', SITE_URL: 'https://example.org' });

function world(seed = {}) {
  const mk = (n, status, role) => ({ id: uuid(), email: n + '@example.com', full_name: n + ' Tester', status, role: role || 'member', created_at: NOW.toISOString() });
  const staff = mk('staffy', 'approved', 'staff'), pend = mk('pat', 'pending');
  const db = makeFakeDb(Object.assign({ profiles: [staff, pend], donors: [], donations: [], giving_levels: [], funds: [] }, seed));
  db.addUser('t-staff', { id: staff.id, email: staff.email, email_confirmed_at: NOW.toISOString() });
  db.addUser('t-pend', { id: pend.id, email: pend.email, email_confirmed_at: NOW.toISOString() });
  return { db, staff, pend };
}
async function call(w, action, params = {}, sender) {
  const res = makeRes(); const send = sender || makeSender();
  await handler({ method: 'POST', headers: { authorization: 'Bearer t-staff' }, body: Object.assign({ action }, params) }, res, { ctx: { db: w.db, send, now: () => NOW } });
  return { status: res.statusCode, body: res.body, sent: send.sent };
}

test('approving a member sends member-approved once, with the right key and link', async () => {
  const w = world(); const send = makeSender();
  const r = await call(w, 'members.set_status', { id: w.pend.id, status: 'approved' }, send);
  assert.equal(r.status, 200); assert.equal(r.body.email, 'sent');
  assert.equal(send.sent.length, 1);
  const m = send.sent[0];
  assert.equal(m.template, 'member-approved'); assert.equal(m.to, w.pend.email);
  assert.equal(m.idempotencyKey, 'approved:' + w.pend.id + ':' + NOW.toISOString());
  assert.equal(m.data.schedule_url, 'https://example.org/trainings.html'); assert.equal(m.data.first_name, 'pat');
  // approving again changes nothing and sends nothing
  await call(w, 'members.set_status', { id: w.pend.id, status: 'approved' }, send);
  assert.equal(send.sent.length, 1);
  // a failing send does not undo the approval
  const w2 = world(); const bad = makeSender(['member-approved']);
  const r2 = await call(w2, 'members.set_status', { id: w2.pend.id, status: 'approved' }, bad);
  assert.equal(r2.status, 200); assert.equal(w2.db.tables.profiles.find((p) => p.id === w2.pend.id).status, 'approved');
  // blocking sends no approval mail
  const w3 = world(); const s3 = makeSender();
  await call(w3, 'members.set_status', { id: w3.pend.id, status: 'blocked' }, s3);
  assert.equal(s3.sent.filter((x) => x.template === 'member-approved').length, 0);
});

test('new templates render with their tags, no em dash, 911 first in the footer', async () => {
  for (const [n, data] of [['member-approved', { first_name: 'Pat', schedule_url: 'https://example.org/trainings.html' }], ['founders-welcome', { first_name: 'Dana', founder_number: '7', signer_name: 'David Sinai', signer_title: 'Founder' }]]) {
    const r = await E.renderTemplate(n, data, { overrides: {} });
    assert.ok(!/\{\{/.test(r.html), n + ' unfilled tag');
    assert.ok(!/[–—]/.test(r.html));
    assert.ok(r.html.indexOf('>911<') > 0 && r.html.indexOf('>911<') < r.html.indexOf('(213) 260-0061</strong>'));
  }
  const a = await E.renderTemplate('member-approved', { first_name: 'Pat', schedule_url: 'https://example.org/trainings.html' }, { overrides: {} });
  assert.ok(a.html.includes('href="https://example.org/trainings.html"'));
  const f = await E.renderTemplate('founders-welcome', { first_name: 'Dana', founder_number: '7', signer_name: 'David Sinai', signer_title: 'Founder' }, { overrides: {} });
  assert.match(f.subject, /Welcome, Founder No\. 7/);
  for (const w of ['challenge coin', 'lapel pin', 'Founders Wall plaque', 'David Sinai']) assert.ok(f.html.includes(w), w);
});

test('founders seats to review: list, release needs confirm, only refunded seats, audited', async () => {
  const d1 = { id: uuid(), status: 'refunded', founder_number: 3, amount_cents: 360000, refunded_cents: 360000, refunded_at: '2027-01-02T10:00:00Z', donor_id: 'dn1', donor_email: 'a@example.org' };
  const d2 = { id: uuid(), status: 'completed', founder_number: 4, amount_cents: 360000, donor_id: 'dn1' };
  const w = world({ donors: [{ id: 'dn1', email: 'a@example.org', first_name: 'Ann', last_name: 'Lee' }], donations: [d1, d2] });
  const r = await call(w, 'founders.review');
  assert.equal(r.body.seats.length, 1); assert.equal(r.body.seats[0].founder_number, 3); assert.equal(r.body.seats[0].donor_name, 'Ann Lee');
  assert.equal((await call(w, 'founders.release', { donation_id: d1.id })).body.error, 'confirm_required');
  assert.equal((await call(w, 'founders.release', { donation_id: d2.id, confirm: true })).status, 409, 'completed gift keeps its seat');
  assert.equal(w.db.tables.donations.find((x) => x.id === d2.id).founder_number, 4);
  assert.equal((await call(w, 'founders.release', { donation_id: d1.id, confirm: true })).status, 200);
  assert.equal(w.db.tables.donations.find((x) => x.id === d1.id).founder_number, null);
  assert.equal((await call(w, 'founders.release', { donation_id: d1.id, confirm: true })).status, 409);
  const a = (w.db.tables.staff_audit || []).filter((x) => x.action === 'founders.release');
  assert.equal(a.length, 1); assert.equal(a[0].detail.seat, 3);
});

function giftsWorld(n) {
  const donors = [], donations = [];
  for (let i = 0; i < n; i++) {
    donors.push({ id: 'd' + i, email: 'donor' + String(i).padStart(3, '0') + '@example.org', first_name: 'D' + i, last_name: 'X' });
    donations.push({ id: uuid(), donor_id: 'd' + i, paid_at: '2026-06-15T18:00:00Z', amount_cents: 5000, status: 'completed', frequency: 'once', fund: 'general', refunded_cents: 0 });
  }
  // not counted: failed gift, wrong year, no email
  donors.push({ id: 'dz', email: 'zed@example.org', first_name: 'Z', last_name: 'Z' });
  donations.push({ id: uuid(), donor_id: 'dz', paid_at: '2026-06-15T18:00:00Z', amount_cents: 5000, status: 'failed', frequency: 'once' });
  donations.push({ id: uuid(), donor_id: 'd0', paid_at: '2025-06-15T18:00:00Z', amount_cents: 5000, status: 'completed', frequency: 'once' });
  donations.push({ id: uuid(), donor_id: null, donor_email: null, paid_at: '2026-06-15T18:00:00Z', amount_cents: 5000, status: 'completed', frequency: 'once' });
  return world({ donors, donations });
}

test('year-end statements: dry run counts, sends need the typed count, batches resume, keys are per year and email', async () => {
  const w = giftsWorld(60); const send = makeSender();
  const dry = await call(w, 'statements.run', { year: 2026, mode: 'dry' }, send);
  assert.equal(dry.body.donors, 60); assert.equal(send.sent.length, 0, 'dry run sends nothing');
  assert.equal((await call(w, 'statements.run', { year: 2026, mode: 'send' }, send)).status, 409);
  assert.equal((await call(w, 'statements.run', { year: 2026, mode: 'send', confirm_count: 59 }, send)).body.error, 'count_mismatch');
  assert.equal(send.sent.length, 0);
  assert.equal((await call(w, 'statements.run', { year: 'abc', mode: 'dry' }, send)).body.error, 'bad_year');
  let off = 0, calls = 0, total = 0;
  for (;;) {
    const r = await call(w, 'statements.run', { year: 2026, mode: 'send', confirm_count: 60, offset: off }, send);
    assert.equal(r.status, 200); total += r.body.sent; calls++;
    if (r.body.done) break; off = r.body.next;
  }
  assert.equal(total, 60); assert.equal(calls, 3, '25 per call');
  assert.equal(send.sent.length, 60);
  const keys = new Set(send.sent.map((s) => s.idempotencyKey)); assert.equal(keys.size, 60);
  assert.ok(send.sent.every((s) => s.template === 'annual-giving-statement' && s.idempotencyKey === 'statement:2026:' + s.to));
  assert.equal(send.sent[0].data.year, '2026'); assert.equal(send.sent[0].data.total_amount, '$50.00'); assert.equal(send.sent[0].data.gift_count, '1');
  assert.ok(send.sent.every((s) => s.to !== 'zed@example.org'));
});

test('statements refuse without staff, and a failed send is counted not thrown', async () => {
  const w = giftsWorld(2); const bad = makeSender(['annual-giving-statement']);
  const r = await call(w, 'statements.run', { year: 2026, mode: 'send', confirm_count: 2 }, bad);
  assert.equal(r.body.failed, 2); assert.equal(r.body.sent, 0);
  const res = makeRes();
  await handler({ method: 'POST', headers: { authorization: 'Bearer t-pend' }, body: { action: 'statements.run', year: 2026, mode: 'dry' } }, res, { ctx: { db: w.db, send: makeSender(), now: () => NOW } });
  assert.equal(res.statusCode, 403);
});

test('webhook: Founders seat sends founders-welcome once with key founder:<donation id>', async () => {
  setEnv();
  const db = new FakeDb(); const restore = install({ db, square: new FakeSquare() });
  const sent = []; hook._test._setSend(async (a) => { sent.push(a); return { ok: true, id: 'e' + sent.length }; });
  try {
    db.t.donors.push({ id: 'd1', email: 'dana@example.org', first_name: 'Dana', last_name: 'Cohen', phone: '', sms_consent: false });
    const id = 'aaaaaaaa-0000-4000-8000-000000000009';
    db.t.donations.push({ id, square_payment_id: 'PK1', donor_id: 'd1', donor_email: 'dana@example.org', frequency: 'once', status: 'pending', amount_cents: 360000 });
    const ev = (n) => webhookReq(paymentEvent({ id: 'PK1', status: 'COMPLETED', amount_money: { amount: 360000, currency: 'USD' }, order_id: 'OK1', created_at: new Date().toISOString() }, 'evk' + n));
    for (const n of [1, 2]) { const res = mockRes(); await hook(ev(n), res); assert.equal(res.code, 200); }
    const fw = sent.filter((s) => s.template === 'founders-welcome');
    assert.equal(fw.length, 1);
    assert.equal(fw[0].idempotencyKey, 'founder:' + id); assert.equal(fw[0].data.founder_number, '1');
    assert.equal(fw[0].data.signer_name, 'David Sinai'); assert.equal(fw[0].to, 'dana@example.org');
    // a gift without a seat gets none
    db.t.donations.push({ id: 'aaaaaaaa-0000-4000-8000-000000000008', square_payment_id: 'PK2', donor_id: 'd1', donor_email: 'dana@example.org', frequency: 'once', status: 'pending', amount_cents: 1800 });
    const res = mockRes(); await hook(webhookReq(paymentEvent({ id: 'PK2', status: 'COMPLETED', amount_money: { amount: 1800, currency: 'USD' }, order_id: 'OK2', created_at: new Date().toISOString() }, 'evk3')), res);
    assert.equal(sent.filter((s) => s.template === 'founders-welcome').length, 1);
  } finally { restore(); }
});

test('static: portal message, nav links, panels, no em dash, no secrets in browser files', () => {
  assert.ok(read('js/portal.js').includes("too_many_attempts") && read('js/portal.js').includes('Please contact JDF to join this class.'));
  assert.ok(read('admin-donations.html').includes('href="admin-people.html">People</a>'));
  assert.ok(read('admin-email.html').includes('href="admin-people.html"'));
  assert.ok(read('admin.html').includes('href="admin-people.html">People</a>'));
  const js = read('js/admin.js');
  assert.ok(js.includes("'founders.review'") && js.includes("'founders.release'") && js.includes("'statements.run'"));
  const mine = js.slice(js.indexOf('Founders seats to review'), js.indexOf('function fundName'));
  assert.ok(mine.length > 500 && !/confirm\(/.test(mine), 'no confirm() dialogs in the new panels');
  for (const f of ['js/admin.js', 'js/portal.js', 'admin-donations.html', 'emails/member-approved.html', 'emails/founders-welcome.html']) {
    assert.ok(!/[–—]/.test(read(f)), f + ' has a dash');
    assert.ok(!/service_role|sb_secret/.test(read(f)), f);
  }
});
