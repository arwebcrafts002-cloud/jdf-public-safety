// Lane G: the Square history import. Offline: a fake Square (reads only) and a fake database.
import test from 'node:test';
import assert from 'node:assert/strict';
import { require, makeDb, mockRes, setEnv, req } from './fake.mjs';

const handler = require('../../api/admin-square-sync.js');
const L = handler.lib;

/** A fake Square that records every call and answers the read endpoints. */
function fakeSquare({ payments = [], customers = {}, subscriptions = [], invoices = {}, variations = {} } = {}) {
  const calls = [];
  const fetchFn = async (url, init) => {
    const u = new URL(url), method = init.method;
    calls.push(method + ' ' + u.pathname);
    const ok = (json) => ({ ok: true, status: 200, json: async () => json });
    if (u.pathname === '/v2/payments' && method === 'GET') {
      const b = u.searchParams.get('begin_time'), e = u.searchParams.get('end_time');
      let rows = payments.filter((p) => p.created_at >= b && p.created_at < e).sort((x, y) => (x.created_at < y.created_at ? -1 : 1));
      const start = Number(u.searchParams.get('cursor') || 0);
      const page = rows.slice(start, start + 2);                       // tiny pages to exercise the cursor
      return ok({ payments: page, cursor: start + 2 < rows.length ? String(start + 2) : undefined });
    }
    let m;
    if ((m = /^\/v2\/customers\/(.+)$/.exec(u.pathname)) && method === 'GET') return customers[m[1]] ? ok({ customer: customers[m[1]] }) : { ok: false, status: 404, json: async () => ({ errors: [{ code: 'NOT_FOUND' }] }) };
    if (u.pathname === '/v2/subscriptions/search' && method === 'POST') return ok({ subscriptions });
    if ((m = /^\/v2\/invoices\/(.+)$/.exec(u.pathname))) return ok({ invoice: invoices[m[1]] });
    if ((m = /^\/v2\/catalog\/object\/(.+)$/.exec(u.pathname))) return ok({ object: variations[m[1]] });
    return { ok: false, status: 404, json: async () => ({ errors: [{ code: 'NOT_FOUND' }] }) };
  };
  return { calls, square: L.squareReader({ token: 'tok', environment: 'sandbox', version: '2026-01-01', fetchFn }) };
}
const pay = (id, extra = {}) => Object.assign({ id, status: 'COMPLETED', amount_money: { amount: 3600, currency: 'USD' }, buyer_email_address: 'Dana@Example.org', created_at: '2024-05-05T10:00:00Z', order_id: 'O' + id, customer_id: 'C1', receipt_url: 'https://squareup.com/r/' + id }, extra);
const baseDb = (extra = {}) => makeDb(Object.assign({ donors: [], donations: [], subscriptions: [], funds: [{ slug: 'k9', label: 'K-9 explosive detection' }], staff_audit: [] }, extra));
const opts = (o = {}) => Object.assign({ since: '2024-01-01', until: '2025-01-01', write: true, budgetMs: 60000, now: new Date('2026-11-12T00:00:00Z') }, o);

test('the Square client can only read', async () => {
  const { square, calls } = fakeSquare();
  await square.get('/v2/payments', { begin_time: '2024-01-01T00:00:00Z', end_time: '2024-02-01T00:00:00Z' });
  await square.search('/v2/subscriptions/search', {});
  await assert.rejects(() => square.search('/v2/payments', {}), /not allowed/);
  await assert.rejects(() => square.search('/v2/refunds', {}), /not allowed/);
  assert.ok(calls.every((c) => c.startsWith('GET ') || c === 'POST /v2/subscriptions/search'));
  assert.equal(L.POST_ALLOWED.length, 1);
});

test('a payment becomes a donation row: marked imported, no receipt will ever be sent, fund read from the note', () => {
  const now = new Date('2026-11-12T00:00:00Z');
  const row = L.paymentToDonation(pay('P1', { note: 'Donation: K-9 explosive detection\nextra' }), { now, fundsByLabel: { 'k-9 explosive detection': 'k9' } });
  assert.equal(row.source, 'square-import'); assert.equal(row.donor_email, 'dana@example.org'); assert.equal(row.fund, 'k9');
  assert.equal(row.receipt_sent_at, '2026-11-12T00:00:00.000Z'); assert.equal(row.status, 'completed'); assert.equal(row.frequency, 'once');
  const part = L.paymentToDonation(pay('P2', { refunded_money: { amount: 1000, currency: 'USD' } }), { now });
  assert.equal(part.status, 'partially_refunded'); assert.equal(part.refunded_cents, 1000);
  assert.equal(L.paymentToDonation(pay('P3', { refunded_money: { amount: 3600, currency: 'USD' } }), { now }).status, 'refunded');
  assert.equal(L.paymentToDonation(pay('P4', { status: 'FAILED' }), { now }), null);
  assert.equal(L.paymentToDonation(pay('P5', { amount_money: { amount: 500, currency: 'CAD' } }), { now }), null);
  assert.equal(L.paymentToDonation(pay('P6', { buyer_email_address: undefined }), { now }).donor_email, undefined, 'no email: still imported, but not attached to a person');
  assert.equal(L.paymentToDonation(pay('P7', { buyer_email_address: undefined }), { now, customer: { email_address: 'x@y.org' } }).donor_email, 'x@y.org');
});

test('import: writes new gifts and donors, names from Square customers, never a receipt or a seat', async () => {
  const { square } = fakeSquare({
    payments: [pay('P1'), pay('P2', { created_at: '2024-06-01T00:00:00Z', amount_money: { amount: 500000, currency: 'USD' } }), pay('P3', { status: 'FAILED', created_at: '2024-07-01T00:00:00Z' }), pay('P4', { buyer_email_address: undefined, customer_id: undefined, created_at: '2024-08-01T00:00:00Z' })],
    customers: { C1: { id: 'C1', given_name: 'Dana', family_name: 'Cohen', email_address: 'dana@example.org' } },
  });
  const db = baseDb();
  const out = await L.runImport({ square, db, options: opts() });
  assert.equal(out.done, true);
  assert.equal(db.t.donations.length, 3, 'two gifts with an email plus one without; the failed payment is skipped');
  assert.equal(out.counts.not_completed, 1); assert.equal(out.counts.no_email, 1);
  assert.equal(db.t.donors.length, 1); assert.equal(db.t.donors[0].first_name, 'Dana'); assert.equal(db.t.donors[0].last_name, 'Cohen');
  assert.ok(db.t.donations.every((d) => d.source === 'square-import' && d.receipt_sent_at && d.founder_number === undefined));
  assert.ok(db.t.donations.filter((d) => d.donor_email).every((d) => d.donor_id === db.t.donors[0].id));
  assert.ok(!db.log.some((l) => /rpc\/assign_founder_number/.test(l.path)), 'no seat is assigned by importing');
});

test('import is idempotent: the second run adds nothing and changes nothing', async () => {
  const { square } = fakeSquare({ payments: [pay('P1'), pay('P2', { created_at: '2024-06-01T00:00:00Z' }), pay('P3', { created_at: '2024-07-01T00:00:00Z' })] });
  const db = baseDb();
  const first = await L.runImport({ square, db, options: opts() });
  const snapshot = JSON.stringify(db.t);
  const second = await L.runImport({ square, db, options: opts() });
  assert.equal(first.counts.inserted, 3); assert.equal(second.counts.inserted, 0); assert.equal(second.counts.already_in_database, 3);
  assert.equal(JSON.stringify(db.t), snapshot);
});

test('a row the webhook already recorded is left alone; only a larger refund is applied', async () => {
  const { square } = fakeSquare({ payments: [pay('P1', { refunded_money: { amount: 1000, currency: 'USD' } })] });
  const db = baseDb({ donations: [{ id: 'g1', square_payment_id: 'P1', status: 'completed', amount_cents: 3600, refunded_cents: 0, fund: 'patrol', source: 'embedded', receipt_sent_at: '2026-01-01T00:00:00Z' }] });
  const out = await L.runImport({ square, db, options: opts() });
  assert.equal(out.counts.inserted, 0); assert.equal(out.counts.refund_updates, 1);
  const g = db.t.donations[0];
  assert.equal(g.fund, 'patrol'); assert.equal(g.source, 'embedded'); assert.equal(g.refunded_cents, 1000); assert.equal(g.status, 'partially_refunded');
});

test('dry run reads and counts but writes nothing', async () => {
  const { square } = fakeSquare({ payments: [pay('P1'), pay('P2', { created_at: '2024-06-01T00:00:00Z' })], customers: { C1: { id: 'C1', given_name: 'Dana' } } });
  const db = baseDb();
  const out = await L.runImport({ square, db, options: opts({ write: false }) });
  assert.equal(out.counts.to_insert, 2); assert.equal(out.counts.inserted, 0);
  assert.ok(db.log.every((l) => l.method === 'GET'), 'only reads: ' + db.log.filter((l) => l.method !== 'GET').map((l) => l.method + ' ' + l.path).join(', '));
});

test('windows and pages: long ranges are read a year at a time and resume from the returned state', async () => {
  const payments = ['2022-03-01', '2023-03-01', '2023-03-02', '2024-03-01', '2024-03-02'].map((d, i) => pay('W' + i, { created_at: d + 'T12:00:00Z' }));
  const { square } = fakeSquare({ payments });
  const db = baseDb();
  let state, rounds = 0, total = L.blankCounts();
  for (;;) {
    const out = await L.runImport({ square, db, options: opts({ since: '2022-01-01', until: '2025-01-01', budgetMs: 0, state }) });   // budget 0: one tiny slice per call
    total = L.addCounts(total, out.counts); state = out.state; rounds++;
    if (out.done) break;
    assert.ok(rounds < 50, 'must make progress');
  }
  assert.equal(total.inserted, 5); assert.equal(db.t.donations.length, 5);
});

test('monthly gifts: a Square subscription gets a row and its imported payments are linked to it', async () => {
  const { square } = fakeSquare({
    payments: [pay('M1', { order_id: 'ORD1', customer_id: 'C9', buyer_email_address: undefined }), pay('M2', { order_id: 'ORD2', customer_id: 'C9', buyer_email_address: undefined, created_at: '2024-06-05T10:00:00Z' })],
    customers: { C9: { id: 'C9', given_name: 'Mo', email_address: 'mo@example.org' } },
    subscriptions: [{ id: 'SUB1', customer_id: 'C9', status: 'ACTIVE', plan_variation_id: 'VAR', invoice_ids: ['INV1', 'INV2'] }],
    invoices: { INV1: { order_id: 'ORD1' }, INV2: { order_id: 'ORD2' } },
    variations: { VAR: { subscription_plan_variation_data: { phases: [{ pricing: { price: { amount: 3600 } } }] } } },
  });
  const db = baseDb();
  const out = await L.runImport({ square, db, options: opts() });
  assert.equal(out.counts.subscriptions_created, 1);
  const sub = db.t.subscriptions[0];
  assert.equal(sub.square_subscription_id, 'SUB1'); assert.equal(sub.amount_cents, 3600); assert.equal(sub.donor_email, 'mo@example.org');
  assert.ok(db.t.donations.every((d) => d.frequency === 'monthly' && d.subscription_id === sub.id && d.source === 'square-import'));
  // and again: nothing new
  const again = await L.runImport({ square, db, options: opts() });
  assert.equal(again.counts.subscriptions_created, 0); assert.equal(db.t.subscriptions.length, 1);
});

test('Founders from history: candidates need the staff confirmation, one seat per person and per subscription', () => {
  const mk = (id, paid, cents, extra = {}) => Object.assign({ id, paid_at: paid, amount_cents: cents, frequency: 'once', status: 'completed', subscription_id: null, founder_number: null, donor_email: id + '@x.org' }, extra);
  const rows = [
    mk('big', '2024-01-01', 400000),
    mk('small', '2024-01-02', 100000),
    mk('seated', '2024-01-03', 500000, { founder_number: 3 }),
    mk('failed', '2024-01-04', 500000, { status: 'failed' }),
    ...Array.from({ length: 12 }, (_, i) => mk('m' + i, '2024-02-' + String(i + 1).padStart(2, '0'), 30000, { frequency: 'monthly', subscription_id: 'S1', donor_email: 'mo@x.org' })),
    mk('dupe', '2024-03-01', 400000, { donor_email: 'big@x.org' }),
  ];
  const c = L.founderCandidates(rows, 360000);
  assert.deepEqual(c.map((r) => r.id), ['big', 'm11'], 'monthly seat goes to the payment that reaches $3,600; a second gift by the same person gets none');
});

test('endpoint: staff only; import defaults to a dry run; seats need confirm: true', async () => {
  setEnv({ SQUARE_ACCESS_TOKEN: 'tok', SQUARE_ENVIRONMENT: 'sandbox', SQUARE_API_VERSION: '2026-01-01' });
  const { square } = fakeSquare({ payments: [pay('P1')] });
  const db = baseDb();
  const staff = async () => ({ ok: true, userId: '00000000-0000-4000-8000-0000000000aa', email: 's@x.org' });
  const call = async (body, requireStaff = staff) => { const res = mockRes(); await handler(req(body), res, { ctx: { db }, requireStaff, square }); return res; };
  assert.equal((await call({ action: 'import' }, async () => ({ ok: false, status: 403, error: 'not_staff' }))).code, 403);
  assert.equal(db.log.length, 0);
  const dry = await call({ action: 'import', since: '2024-01-01', until: '2025-01-01' });
  assert.equal(dry.code, 200); assert.equal(dry.body.dry_run, true); assert.equal(db.t.donations.length, 0);
  const real = await call({ action: 'import', since: '2024-01-01', until: '2025-01-01', dry_run: false });
  assert.equal(real.body.dry_run, false); assert.equal(db.t.donations.length, 1);
  assert.equal((await call({ action: 'founders.assign' })).body.error, 'confirm_required');
});
