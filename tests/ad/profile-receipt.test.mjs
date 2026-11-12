// Lane AD: staff profile gifts, and the re-downloaded receipt, use the stored payment label. Offline.
import test from 'node:test';
import assert from 'node:assert/strict';
import { require, makeDb, mockRes, setEnv, req, uuid } from '../g/fake.mjs';

const people = require('../../api/admin-people.js');
const receipt = require('../../api/receipt.js');
const staff = async () => ({ ok: true, userId: '00000000-0000-4000-8000-0000000000aa', email: 'staff@example.org' });
const run = async (db, body) => { setEnv(); const res = mockRes(); await people(req(body), res, { ctx: { db }, requireStaff: staff }); return res; };

const gift = (extra) => ({ id: uuid(), donor_id: null, donor_email: 'new@x.org', paid_at: '2026-11-01T00:00:00Z', amount_cents: 2500, refunded_cents: 0, status: 'completed', frequency: 'once', fund: 'general', ...extra });
const seed = (donations) => ({
  people: [{ email: 'new@x.org', name: 'Dana', tags: [], staff_tags: [], gifts: 1, lifetime_cents: 0, this_year_cents: 0, active_monthly_cents: 0, merged_from: [], member_status: null, profile_id: 'p1' }],
  people_merges: [], donors: [], subscriptions: [], profiles: [], registrations: [], contact_messages: [], concern_reports: [], subscribers: [], funds: [], staff_audit: [], donations,
});
const rpcs = { rpcs: { person_key: (b) => b.p } };

test('profile gifts: payment_label, payment_method, fee_cents, fee_covered', async () => {
  const r = await run(makeDb(seed([
    gift({ payment_label: 'Google Pay (Mastercard ending 1234)', payment_method: 'wallet', fee_covered: true, fee_cents: 88, amount_cents: 3088 }),
    gift({ paid_at: '2026-10-01T00:00:00Z', payment_method: 'ach' }),
    gift({ paid_at: '2026-09-01T00:00:00Z' }),
  ]), rpcs), { action: 'get', email: 'new@x.org' });
  assert.equal(r.code, 200, JSON.stringify(r.body));
  const [a, b, c] = r.body.gifts;
  assert.equal(a.payment_label, 'Google Pay (Mastercard ending 1234)'); assert.equal(a.payment_method, 'wallet');
  assert.equal(a.fee_covered, true); assert.equal(a.fee_cents, 88);
  assert.equal(b.payment_label, 'Bank transfer'); assert.equal(b.fee_covered, false);
  assert.equal(c.payment_label, ''); assert.equal(c.payment_method, '');
});

test('profile still loads when the payment columns are not there yet', async () => {
  const r = await run(makeDb(seed([gift({})]), { ...rpcs, missing: { donations: ['payment_label', 'payment_method', 'fee_cents', 'fee_covered'] } }), { action: 'get', email: 'new@x.org' });
  assert.equal(r.code, 200, JSON.stringify(r.body));
  assert.equal(r.body.gifts.length, 1); assert.equal(r.body.gifts[0].payment_label, '');
});

test('re-downloaded receipt uses the stored label, else the chosen method, else leaves the row out', () => {
  const g = (x) => ({ id: uuid(), paid_at: '2026-11-01T00:00:00Z', amount_cents: 3088, frequency: 'once', fund: 'general', fee_covered: true, fee_cents: 88, ...x });
  assert.equal(receipt.lib.receiptData(g({ payment_label: 'Apple Pay (Visa ending 4242)' }), {}, {}).payment_method, 'Apple Pay (Visa ending 4242)');
  assert.equal(receipt.lib.receiptData(g({ payment_method: 'cashapp' }), {}, {}).payment_method, 'Cash App Pay');
  assert.equal(receipt.lib.receiptData(g({}), {}, {}).payment_method, '');
  assert.equal(receipt.lib.receiptData(g({}), {}, {}).fee_note, 'Includes $0.88 to cover processing');
});
