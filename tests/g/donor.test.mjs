// Lane G: "My giving" (api/donor-giving.js) and monthly management (api/donor-subscription.js). Offline.
import test from 'node:test';
import assert from 'node:assert/strict';
import { require, makeDb, mockRes, setEnv, req } from './fake.mjs';

const giving = require('../../api/donor-giving.js');
const subscription = require('../../api/donor-subscription.js');
const ME = 'tok-dana', OTHER = 'tok-zed', UNCONFIRMED = 'tok-new';

function world(extra = {}) {
  const db = makeDb(Object.assign({
    donors: [{ id: 'd1', email: 'dana@example.org', first_name: 'Dana', last_name: 'Cohen', phone: '310' }, { id: 'd2', email: 'zed@example.org', first_name: 'Zed' }],
    donations: [
      { id: '11111111-0000-4000-8000-000000000001', donor_id: 'd1', donor_email: 'dana@example.org', paid_at: '2025-03-01T20:00:00Z', amount_cents: 18000, status: 'completed', frequency: 'once', fund: 'k9' },          // before she had an account
      { id: '11111111-0000-4000-8000-000000000002', donor_id: null, donor_email: 'DANA@example.org', paid_at: '2026-02-01T20:00:00Z', amount_cents: 3600, status: 'completed', frequency: 'monthly', fund: 'general', subscription_id: 's1' },
      { id: '11111111-0000-4000-8000-000000000003', donor_id: 'd1', donor_email: 'dana@example.org', paid_at: '2026-03-01T20:00:00Z', amount_cents: 5000, status: 'failed', frequency: 'once', fund: 'general' },
      { id: '11111111-0000-4000-8000-000000000004', donor_id: 'd1', donor_email: 'dana@example.org', paid_at: '2026-04-01T20:00:00Z', amount_cents: 10000, refunded_cents: 4000, status: 'partially_refunded', frequency: 'once', fund: 'general' },
      { id: '22222222-0000-4000-8000-000000000001', donor_id: 'd2', donor_email: 'zed@example.org', paid_at: '2026-02-01T20:00:00Z', amount_cents: 999900, status: 'completed', frequency: 'once', fund: 'general' },
    ],
    subscriptions: [
      { id: '33333333-0000-4000-8000-000000000001', square_subscription_id: 'SQ1', donor_id: 'd1', donor_email: 'dana@example.org', amount_cents: 3600, status: 'active', fund: 'general', created_at: '2026-01-01T00:00:00Z' },
      { id: '33333333-0000-4000-8000-000000000002', square_subscription_id: 'SQ2', donor_id: 'd2', donor_email: 'zed@example.org', amount_cents: 5000, status: 'active', fund: 'general', created_at: '2026-01-01T00:00:00Z' },
    ],
    funds: [{ slug: 'k9', label: 'K-9 explosive detection' }, { slug: 'general', label: 'Where it is needed most' }],
    donation_settings: [{ id: true, min_cents: 100, max_cents: 5000000 }], square_plan_variations: [], people_merges: [],
  }, extra));
  db.users[ME] = { id: '00000000-0000-4000-8000-0000000000d1', email: 'Dana@Example.org', email_confirmed_at: '2026-01-01T00:00:00Z' };
  db.users[OTHER] = { id: '00000000-0000-4000-8000-0000000000d2', email: 'zed@example.org', email_confirmed_at: '2026-01-01T00:00:00Z' };
  db.users[UNCONFIRMED] = { id: '00000000-0000-4000-8000-0000000000d3', email: 'dana@example.org', email_confirmed_at: null };
  return db;
}
const post = async (fn, db, token, body, ctx = {}) => { setEnv({ SQUARE_ACCESS_TOKEN: 'tok', SQUARE_API_VERSION: 'v' }); const res = mockRes(); await fn(req(body, 'Bearer ' + token), res, { ctx: Object.assign({ db }, ctx) }); return res; };
const render = async (name, data) => ({ html: '<html>' + name + ' ' + JSON.stringify(data) + '</html>' });

test('my giving: gifts made before the account existed appear; only mine; failed gifts hidden; refunds netted', async () => {
  const db = world();
  const res = await post(giving, db, ME, { action: 'summary' });
  assert.equal(res.code, 200);
  assert.deepEqual(res.body.gifts.map((g) => g.id.slice(-1)).sort(), ['1', '2', '4']);
  assert.ok(!res.body.gifts.some((g) => g.id.startsWith('2222')), 'nobody else\'s gift');
  assert.equal(res.body.lifetime_cents, 18000 + 3600 + 6000);
  const refunded = res.body.gifts.find((g) => g.id.endsWith('4')); assert.equal(refunded.net_cents, 6000);
  assert.equal(res.body.gifts.find((g) => g.id.endsWith('1')).fund_label, 'K-9 explosive detection');
  assert.equal(res.body.subscriptions.length, 1); assert.equal(res.body.subscriptions[0].id, '33333333-0000-4000-8000-000000000001');
  assert.ok(!('square_subscription_id' in res.body.subscriptions[0]), 'Square ids stay on the server');
  assert.equal(res.body.name, 'Dana Cohen');
});

test('my giving: refused without a token, with a bad token, and until the email is confirmed', async () => {
  const db = world();
  assert.equal((await post(giving, db, '', { action: 'summary' })).code, 401);
  assert.equal((await post(giving, db, 'garbage', { action: 'summary' })).code, 401);
  const un = await post(giving, db, UNCONFIRMED, { action: 'summary' });
  assert.equal(un.code, 403); assert.equal(un.body.error, 'email_not_confirmed');
  assert.ok(!db.log.some((l) => /donations/.test(l.path)), 'no gift is read for an unconfirmed email');
});

test('receipts: renders my gift from the real template data; a stranger\'s gift looks like it does not exist', async () => {
  const db = world();
  const mine = await post(giving, db, ME, { action: 'receipt', id: '11111111-0000-4000-8000-000000000001' }, { render });
  assert.equal(mine.code, 200); assert.match(mine.body.receipt_id, /^JDF-11111111$/);
  assert.match(mine.body.html, /No goods or services were provided/); assert.match(mine.body.html, /\$180\.00/); assert.match(mine.body.html, /K-9 explosive detection/);
  const theirs = await post(giving, db, ME, { action: 'receipt', id: '22222222-0000-4000-8000-000000000001' }, { render });
  assert.equal(theirs.code, 404);
  const failed = await post(giving, db, ME, { action: 'receipt', id: '11111111-0000-4000-8000-000000000003' }, { render });
  assert.equal(failed.code, 404);
  assert.equal((await post(giving, db, ME, { action: 'receipt', id: 'not-a-uuid' }, { render })).code, 400);
});

test('annual statement: only my gifts of that year, through api/_lib/statement.js', async () => {
  const db = world();
  const res = await post(giving, db, ME, { action: 'statement', year: 2026 }, { render });
  assert.equal(res.code, 200); assert.equal(res.body.gift_count, 2);
  assert.equal(res.body.totals.totalCents, 3600 + 6000);
  assert.ok(!res.body.html.includes('9999'), 'no one else\'s gift');
  assert.equal((await post(giving, db, ME, { action: 'statement', year: 1999 }, { render })).body.error, 'bad_year');
});

test('merged addresses: gifts under an address staff joined to this person show up too', async () => {
  const db = world({ people_merges: [{ from_email: 'zed@example.org', into_email: 'dana@example.org' }] });
  const res = await post(giving, db, ME, { action: 'summary' }, {});
  // person_key rpc is absent in this fake, so the alias list alone must still be honoured
  assert.ok(res.body.gifts.some((g) => g.id.startsWith('2222')));
});

/* ---------------- monthly management ---------------- */
function fakeSquare(failOn) {
  const calls = [];
  const square = async (method, path, body) => {
    calls.push({ method, path, body });
    if (failOn && path.includes(failOn)) return { ok: false, status: 400, json: { errors: [{ code: 'BAD' }] }, errors: [{ code: 'BAD' }] };
    if (path === '/v2/catalog/object') return { ok: true, status: 200, errors: [], json: { catalog_object: { id: body.object.type === 'SUBSCRIPTION_PLAN' ? 'PLAN1' : 'VAR' + body.object.subscription_plan_variation_data.phases[0].pricing.price.amount } } };
    return { ok: true, status: 200, errors: [], json: { subscription: { id: 'SQ1', status: 'ACTIVE' } } };
  };
  return { square, calls };
}
const SUB = '33333333-0000-4000-8000-000000000001', SUB_OTHER = '33333333-0000-4000-8000-000000000002';

test('change amount: swaps the plan on the same subscription (same customer and card), stores the pending amount', async () => {
  const db = world(), fs = fakeSquare(), sent = [];
  const res = await post(subscription, db, ME, { action: 'change_amount', subscription_id: SUB, amount_cents: 5000 }, { square: fs.square, send: async (a) => { sent.push(a); return { ok: true }; } });
  assert.equal(res.code, 200); assert.equal(res.body.amount_cents, 5000);
  const swap = fs.calls.find((c) => c.path.endsWith('/swap-plan'));
  assert.equal(swap.path, '/v2/subscriptions/SQ1/swap-plan'); assert.deepEqual(swap.body, { new_plan_variation_id: 'VAR5000' });
  assert.ok(!fs.calls.some((c) => c.path === '/v2/customers' || c.path === '/v2/cards' || c.path === '/v2/subscriptions'), 'no new customer, card or subscription');
  assert.equal(db.t.subscriptions[0].pending_amount_cents, 5000); assert.equal(db.t.subscriptions[0].amount_cents, 3600);
  assert.equal(db.t.square_plan_variations[0].amount_cents, 5000, 'variation cached for the next donor');
});

test('change amount: limits and same-amount are refused before Square is called', async () => {
  const db = world(), fs = fakeSquare();
  for (const [amt, err] of [[50, 'bad_amount'], [5000001, 'bad_amount'], [12.5, 'bad_amount'], ['x', 'bad_amount'], [3600, 'same_amount']]) {
    const r = await post(subscription, db, ME, { action: 'change_amount', subscription_id: SUB, amount_cents: amt }, { square: fs.square });
    assert.equal(r.body.error, err, String(amt));
  }
  assert.equal(fs.calls.length, 0);
});

test('pause, resume and cancel go to Square for that subscription only; cancel marks it ended here', async () => {
  const db = world(), fs = fakeSquare(), sent = [];
  const ctx = { square: fs.square, send: async (a) => { sent.push(a); return { ok: true }; } };
  assert.equal((await post(subscription, db, ME, { action: 'pause', subscription_id: SUB }, ctx)).code, 200);
  assert.equal((await post(subscription, db, ME, { action: 'resume', subscription_id: SUB }, ctx)).code, 200);
  assert.equal((await post(subscription, db, ME, { action: 'cancel', subscription_id: SUB }, ctx)).code, 200);
  assert.deepEqual(fs.calls.map((c) => c.path), ['/v2/subscriptions/SQ1/pause', '/v2/subscriptions/SQ1/resume', '/v2/subscriptions/SQ1/cancel']);
  assert.ok(db.t.subscriptions[0].canceled_at);
  assert.equal((await post(subscription, db, ME, { action: 'cancel', subscription_id: SUB }, ctx)).body.error, 'already_canceled');
});

test('ownership: someone else\'s subscription, a made-up id and an unconfirmed email are all refused; Square is never called', async () => {
  const db = world(), fs = fakeSquare();
  for (const action of ['change_amount', 'pause', 'resume', 'cancel']) {
    const other = await post(subscription, db, ME, { action, subscription_id: SUB_OTHER, amount_cents: 7000 }, { square: fs.square });
    assert.equal(other.code, 404, action); assert.equal(other.body.error, 'not_found');
  }
  assert.equal((await post(subscription, db, ME, { action: 'cancel', subscription_id: '33333333-0000-4000-8000-0000000000ff' }, { square: fs.square })).code, 404);
  assert.equal((await post(subscription, db, ME, { action: 'cancel', subscription_id: 'SQ2' }, { square: fs.square })).code, 404, 'a Square id from the browser is not accepted');
  assert.equal((await post(subscription, db, UNCONFIRMED, { action: 'cancel', subscription_id: SUB }, { square: fs.square })).code, 403);
  assert.equal((await post(subscription, db, '', { action: 'cancel', subscription_id: SUB }, { square: fs.square })).code, 401);
  assert.equal(fs.calls.length, 0);
  assert.equal(db.t.subscriptions[1].canceled_at, undefined);
});

test('a change Square will not allow in the subscription\'s current state is a clear 409, not a server error', async () => {
  const db = world();
  const square = async () => ({ ok: false, status: 400, json: {}, errors: [{ code: 'BAD_REQUEST', detail: 'must have a ACTIVE state' }] });
  const r = await post(subscription, db, ME, { action: 'pause', subscription_id: SUB }, { square });
  assert.equal(r.code, 409); assert.equal(r.body.error, 'cannot_now');
});

test('a Square failure is reported as a failure and nothing is recorded as done', async () => {
  const db = world(), fs = fakeSquare('/cancel');
  const r = await post(subscription, db, ME, { action: 'cancel', subscription_id: SUB }, { square: fs.square });
  assert.equal(r.code, 502); assert.equal(r.body.error, 'square_failed'); assert.equal(db.t.subscriptions[0].canceled_at, undefined);
});

test('real templates: the receipt and the statement page render with the facts in them', async () => {
  const E = require('../../api/_lib/email.js');
  const realRender = (n, d) => E.renderTemplate(n, d, { overrides: {} });
  const db = world();
  const r = await post(giving, db, ME, { action: 'receipt', id: '11111111-0000-4000-8000-000000000001' }, { render: realRender });
  assert.equal(r.code, 200);
  // lane V: the emailed/in-app receipt is short; the goods statement and legal block are on the PDF (checked in tests/v)
  for (const must of ['JDF-11111111', '$180.00', 'K-9 explosive detection', 'David Sinai', 'Download your receipt']) assert.ok(r.body.html.includes(must), must);
  assert.ok(!/\{\{/.test(r.body.html), 'no unfilled merge tag');
  const s = await post(giving, db, ME, { action: 'statement', year: 2026 }, { render: realRender });
  assert.equal(s.code, 200);
  for (const must of ['2026', '$96.00', 'JDF-']) assert.ok(s.body.html.includes(must), must);
  assert.ok(!/\{\{/.test(s.body.html));
});
