// Offline tests for merch pre-orders: /api/merch-order (catalogue and checkout), the Square webhook's merch path,
// and the staff actions in /api/admin-tools. No network: the database and Square are in-memory fakes, and email is
// captured, never sent. Run: node --test tests/merch/
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { FakeDb, FakeSquare, install, mockRes, setEnv, webhookReq, paymentEvent, require } from '../a/harness.mjs';
import { makeFakeDb, makeSender, makeRes, uuid } from '../c/fake-db.mjs';

setEnv();
const handler = require('../../api/merch-order.js');
const webhook = require('../../api/square-webhook.js');
const admin = require('../../api/admin-tools.js');
const M = require('../../api/_lib/merch.js');
const ROOT = new URL('../../', import.meta.url);
const read = (f) => fs.readFileSync(new URL(f, ROOT), 'utf8');

const ITEMS = () => [
  { slug: 'hat', name: 'Supporter hat', description: 'd', price_cents: 3000, preorder_open: true, has_sizes: false, sizes: [], sort: 10, active: true },
  { slug: 'shirt', name: 'Supporter shirt', description: 'd', price_cents: 2500, preorder_open: true, has_sizes: true, sizes: ['S', 'M', 'L', 'XL', '2XL'], sort: 20, active: true },
  { slug: 'sticker', name: 'Supporter sticker', description: 'd', price_cents: null, preorder_open: false, has_sizes: false, sizes: [], sort: 30, active: true },
  { slug: 'patches', name: 'Supporter patch set', description: 'd', price_cents: 1200, preorder_open: false, has_sizes: false, sizes: [], sort: 40, active: true },
];

class Db extends FakeDb {
  constructor(settings = {}) {
    super();
    Object.assign(this.t, { merch_items: ITEMS(), merch_settings: [Object.assign({ id: true, merch_tax_rate_bps: 0, merch_shipping_cents: 0 }, settings)], merch_orders: [], profiles: [] });
    this.unique.merch_orders = ['idempotency_key'];
    this.defaults.merch_orders = () => ({ created_at: new Date().toISOString(), refunded_cents: 0, confirmation_sent_at: null, square_payment_id: null, square_order_id: null, receipt_url: null, notes: null, paid_at: null, refunded_at: null });
  }
  handle(method, url, headers, bodyText) {
    if (method === 'DELETE') {
      const u = new URL(url), table = u.pathname.replace('/rest/v1/', '');
      const gone = this.filterRows(table, u.searchParams);
      this.t[table] = this.t[table].filter((r) => !gone.includes(r));
      this.log.push('DELETE ' + table);
      return { status: 204, json: null };
    }
    return super.handle(method, url, headers, bodyText);
  }
}
class Square extends FakeSquare {
  handle(method, url, headers, bodyText) {
    if (this.down && new URL(url).pathname === '/v2/payments') {
      // The charge happens, but the answer never arrives.
      this.down = false;
      super.handle(method, url, headers, bodyText);
      throw new Error('socket hang up');
    }
    return super.handle(method, url, headers, bodyText);
  }
}

function world(settings) {
  const db = new Db(settings), square = new Square(), sender = makeSender();
  const restore = install({ db, square });
  handler._test._setSend(sender);
  webhook._test._setSend(sender);
  return { db, square, sender, restore };
}
const BUYER = { name: 'Sample Buyer', email: 'Sample.Buyer@example.org', phone: '(310) 555-0100' };
const SHIP = { address1: '123 Example Street', city: 'Los Angeles', state: 'ca', postal: '90035' };
const order = (over = {}) => Object.assign({ items: [{ slug: 'hat', qty: 1 }], buyer: BUYER, ship: SHIP, token: 'cnon:card-nonce-ok', idempotencyKey: crypto.randomUUID() }, over);
async function post(body, headers = { 'content-type': 'application/json' }) {
  const res = mockRes();
  await handler({ method: 'POST', headers, body }, res);
  return res;
}
const payments = (w) => w.square.calls.filter((c) => c === 'POST /v2/payments').length;
const noDonations = (w) => { assert.equal(w.db.t.donations.length, 0); assert.equal(w.db.t.donors.length, 0); assert.equal(w.db.t.donation_intents.length, 0); };

/* ------------------------------------------------------------------ catalogue */
test('catalogue: an item is orderable only with a price AND pre-orders open; other prices are not exposed', async () => {
  const w = world({ merch_shipping_cents: 600, merch_tax_rate_bps: 950 });
  try {
    const res = mockRes();
    await handler({ method: 'GET', headers: {} }, res);
    assert.equal(res.code, 200);
    const by = Object.fromEntries(res.body.items.map((i) => [i.slug, i]));
    assert.deepEqual([by.hat.orderable, by.shirt.orderable, by.sticker.orderable, by.patches.orderable], [true, true, false, false]);
    assert.equal(by.hat.price_cents, 3000);
    assert.equal(by.sticker.price_cents, null);
    assert.equal(by.patches.price_cents, null, 'a closed item does not show its price');
    assert.deepEqual(by.shirt.sizes, ['S', 'M', 'L', 'XL', '2XL']);
    assert.equal(res.body.open, true);
    assert.equal(res.body.shipping_cents, 600);
    assert.equal(res.body.tax_rate_bps, 950);
  } finally { w.restore(); }
});

test('catalogue: as seeded (no prices) nothing is open, and a missing table is an empty catalogue', async () => {
  const w = world();
  try {
    w.db.t.merch_items.forEach((i) => { i.price_cents = null; i.preorder_open = false; });
    let res = mockRes();
    await handler({ method: 'GET', headers: {} }, res);
    assert.equal(res.body.open, false);
    assert.ok(res.body.items.every((i) => !i.orderable && i.price_cents === null));
    delete w.db.t.merch_items;
    res = mockRes();
    await handler({ method: 'GET', headers: {} }, res);
    assert.deepEqual([res.code, res.body.open, res.body.items.length], [200, false, 0]);
    const r = await post(order());
    assert.equal(r.code, 503);
    assert.equal(payments(w), 0);
  } finally { w.restore(); }
});

test('orderable(): every way an item can be closed', () => {
  const ok = { active: true, preorder_open: true, price_cents: 2500 };
  assert.equal(M.orderable(ok), true);
  for (const bad of [{ price_cents: null }, { preorder_open: false }, { active: false }, { price_cents: 0 }, { price_cents: 99 }, { price_cents: 25.5 }, { price_cents: '2500' }, { price_cents: 100001 }]) {
    assert.equal(M.orderable(Object.assign({}, ok, bad)), false, JSON.stringify(bad));
  }
  assert.equal(M.orderable(null), false);
});

/* ------------------------------------------------------------------ checkout */
test('checkout: the price comes from the database, never from the request', async () => {
  const w = world({ merch_shipping_cents: 600, merch_tax_rate_bps: 975 });
  try {
    const res = await post(order({ items: [{ slug: 'hat', qty: 1, price_cents: 1, unit_cents: 1 }, { slug: 'shirt', size: 'L', qty: 2, price: 0.01 }], total_cents: 5, subtotal_cents: 5, shipping_cents: 0, tax_cents: 0 }));
    assert.equal(res.code, 200, JSON.stringify(res.body));
    assert.equal(res.body.status, 'paid');
    assert.match(res.body.orderRef, /^M-[0-9A-F]{8}$/);
    const o = w.db.t.merch_orders[0];
    // 3000 + 2 x 2500 = 8000; tax 9.75% of 8000 = 780; shipping 600.
    assert.deepEqual([o.subtotal_cents, o.shipping_cents, o.tax_cents, o.tax_rate_bps, o.total_cents], [8000, 600, 780, 975, 9380]);
    assert.deepEqual(o.items, [{ slug: 'hat', name: 'Supporter hat', size: null, qty: 1, unit_cents: 3000 }, { slug: 'shirt', name: 'Supporter shirt', size: 'L', qty: 2, unit_cents: 2500 }]);
    const p = [...w.square.payments.values()][0];
    assert.equal(p.amount_money.amount, 9380);
    assert.equal(p.reference_id, o.id);
    assert.equal(p.buyer_email_address, undefined, 'no buyer email on the payment: the webhook donation matcher keys on it');
    const so = [...w.square.orders.values()][0];
    assert.equal(so.line_items.reduce((s, l) => s + Number(l.quantity) * l.base_price_money.amount, 0), 9380, 'the Square order adds up to the same total');
    assert.deepEqual([o.status, o.square_payment_id, o.email, o.ship_state, o.buyer_name], ['paid', p.id, 'sample.buyer@example.org', 'CA', 'Sample Buyer']);
    assert.ok(o.paid_at);
  } finally { w.restore(); }
});

test('checkout: tax is rounded to the cent and is zero by default', () => {
  const cat = (bps, ship) => ({ items: ITEMS().map(M.cleanItem), settings: { merch_tax_rate_bps: bps, merch_shipping_cents: ship } });
  assert.deepEqual(M.priceOrder(cat(0, 0), [{ slug: 'hat', qty: 1 }]).total_cents, 3000);
  const p = M.priceOrder(cat(975, 500), [{ slug: 'shirt', size: 'S', qty: 1 }]);   // 2500 x 9.75% = 243.75 -> 244
  assert.deepEqual([p.subtotal_cents, p.tax_cents, p.shipping_cents, p.total_cents], [2500, 244, 500, 3244]);
  // The same item and size twice is one line.
  assert.deepEqual(M.priceOrder(cat(0, 0), [{ slug: 'shirt', size: 'M', qty: 2 }, { slug: 'shirt', size: 'M', qty: 3 }]).items, [{ slug: 'shirt', name: 'Supporter shirt', size: 'M', qty: 5, unit_cents: 2500 }]);
});

test('checkout: not orderable when the price is null or pre-orders are closed; nothing is stored or charged', async () => {
  const w = world();
  try {
    for (const slug of ['sticker', 'patches', 'no-such-item', '__proto__']) {
      const res = await post(order({ items: [{ slug, qty: 1 }] }));
      assert.equal(res.code, 422, slug);
      assert.equal(res.body.error, 'not_orderable', slug);
    }
    // One closed item spoils the whole order.
    const mixed = await post(order({ items: [{ slug: 'hat', qty: 1 }, { slug: 'patches', qty: 1 }] }));
    assert.equal(mixed.body.error, 'not_orderable');
    // Staff close the hat: it stops being orderable at once.
    w.db.t.merch_items[0].preorder_open = false;
    assert.equal((await post(order())).body.error, 'not_orderable');
    w.db.t.merch_items[0].preorder_open = true; w.db.t.merch_items[0].price_cents = null;
    assert.equal((await post(order())).body.error, 'not_orderable');
    assert.equal(w.db.t.merch_orders.length, 0);
    assert.equal(w.square.calls.length, 0);
  } finally { w.restore(); }
});

test('checkout: a total that differs from what the page showed is refused before any charge', async () => {
  const w = world({ merch_shipping_cents: 600 });
  try {
    const res = await post(order({ expectedTotalCents: 3000 }));
    assert.equal(res.code, 409);
    assert.equal(res.body.error, 'price_changed');
    assert.equal(res.body.totals.total_cents, 3600);
    assert.equal(w.db.t.merch_orders.length, 0);
    assert.equal(w.square.calls.length, 0);
    assert.equal((await post(order({ expectedTotalCents: 3600 }))).code, 200);
  } finally { w.restore(); }
});

test('checkout: the same attempt sent twice charges once, stores one order and sends one confirmation', async () => {
  const w = world();
  try {
    const body = order();
    const a = await post(body), b = await post(body);
    assert.deepEqual([a.code, b.code], [200, 200]);
    assert.equal(b.body.replay, true);
    assert.equal(b.body.orderRef, a.body.orderRef);
    assert.equal(payments(w), 1);
    assert.equal(w.db.t.merch_orders.length, 1);
    assert.equal(w.sender.sent.filter((s) => s.template === 'merch-order-confirmation').length, 1);
    // A second request with the same key but a changed cart still cannot charge again or change the order.
    const c = await post(Object.assign({}, body, { items: [{ slug: 'hat', qty: 5 }] }));
    assert.equal(c.body.replay, true);
    assert.equal(payments(w), 1);
    assert.equal(w.db.t.merch_orders[0].total_cents, 3000);
    // Somebody else's key is not answered with the first buyer's order.
    const d = await post(Object.assign({}, body, { buyer: { name: 'Other Person', email: 'other@example.org' } }));
    assert.equal(d.code, 422);
  } finally { w.restore(); }
});

test('checkout: an answer lost on the way back leaves the order pending, and the retry does not charge twice', async () => {
  const w = world();
  try {
    const body = order();
    w.square.down = true;
    const a = await post(body);
    assert.equal(a.code, 502);
    assert.equal(a.body.error, 'unknown_outcome');
    assert.equal(w.db.t.merch_orders[0].status, 'pending');
    const b = await post(body);
    assert.equal(b.code, 200);
    assert.equal(b.body.status, 'paid');
    assert.equal(w.square.payments.size, 1, 'one payment exists in Square');
    assert.equal(w.db.t.merch_orders.length, 1);
    assert.equal(w.db.t.merch_orders[0].status, 'paid');
  } finally { w.restore(); }
});

test('checkout: a declined card is reported, nothing is charged, and no order is left behind', async () => {
  const w = world();
  try {
    const res = await post(order({ token: 'cnon:card-nonce-declined' }));
    assert.equal(res.code, 402);
    assert.equal(res.body.error, 'card_declined');
    assert.match(res.body.message, /declined/);
    assert.equal(w.db.t.merch_orders.length, 0);
    assert.equal(w.sender.sent.length, 0);
  } finally { w.restore(); }
});

test('checkout: bad input is refused with nothing stored and nothing charged', async () => {
  const w = world();
  try {
    const cases = [
      [{ items: [] }, 'empty_cart'], [{ items: 'hat' }, 'empty_cart'], [{ items: [null] }, 'invalid_items'], [{ items: [{ qty: 1 }] }, 'invalid_items'],
      [{ items: [{ slug: 'shirt', qty: 1 }] }, 'bad_size'], [{ items: [{ slug: 'shirt', size: 'XXS', qty: 1 }] }, 'bad_size'], [{ items: [{ slug: 'hat', size: 'L', qty: 1 }] }, 'bad_size'],
      [{ items: [{ slug: 'hat', qty: 0 }] }, 'bad_quantity'], [{ items: [{ slug: 'hat', qty: 11 }] }, 'bad_quantity'], [{ items: [{ slug: 'hat', qty: 1.5 }] }, 'bad_quantity'],
      [{ items: [{ slug: 'hat', qty: '2' }] }, 'bad_quantity'], [{ items: [{ slug: 'hat', qty: -3 }] }, 'bad_quantity'],
      [{ items: [{ slug: 'shirt', size: 'S', qty: 6 }, { slug: 'shirt', size: 'M', qty: 5 }] }, 'bad_quantity'],
      [{ buyer: { name: 'Sample Buyer', email: 'not-an-email' } }, 'invalid_fields'], [{ buyer: { name: '', email: 'a@example.org' } }, 'invalid_fields'],
      [{ ship: Object.assign({}, SHIP, { state: 'ON' }) }, 'invalid_fields'], [{ ship: Object.assign({}, SHIP, { postal: 'M5V 2T6' }) }, 'invalid_fields'],
      [{ ship: Object.assign({}, SHIP, { country: 'CA' }) }, 'invalid_fields'], [{ ship: Object.assign({}, SHIP, { address1: '' }) }, 'invalid_fields'], [{ ship: null }, 'invalid_fields'],
      [{ idempotencyKey: 'not-a-uuid' }, 'invalid_fields'], [{ token: '' }, 'invalid_fields'], [{ token: 'bauth:bank-token' }, 'invalid_fields'], [{ token: 'ccof:SAVEDCARD' }, 'invalid_fields'],
    ];
    for (const [over, code] of cases) {
      const res = await post(order(over));
      assert.equal(res.code, 422, JSON.stringify(over));
      assert.equal(res.body.error, code, JSON.stringify(over));
      assert.ok(res.body.message && !/[–—]/.test(res.body.message));
    }
    const fields = (await post(order({ ship: { address1: '', city: '', state: 'ZZ', postal: '1' } }))).body.fields;
    assert.deepEqual(fields, ['address1', 'city', 'state', 'postal']);
    assert.equal((await post('not json')).code, 400);
    assert.equal((await post([1, 2])).code, 400);
    const res = mockRes();
    await handler({ method: 'PUT', headers: {} }, res);
    assert.equal(res.code, 405);
    assert.equal(w.db.t.merch_orders.length, 0);
    assert.equal(w.square.calls.length, 0);
  } finally { w.restore(); }
});

test('checkout: same request guard as donations (our Origin, JSON only), a honeypot and an hourly limit', async () => {
  const w = world();
  try {
    assert.equal((await post(order(), { 'content-type': 'application/json', origin: 'https://evil.example' })).code, 403);
    assert.equal((await post(order(), { 'content-type': 'text/plain', origin: 'https://www.lajdf.com' })).code, 415);
    process.env.REQUIRE_ORIGIN = '1';
    assert.equal((await post(order())).code, 403, 'a missing Origin is refused on the deployed site');
    delete process.env.REQUIRE_ORIGIN;
    assert.equal((await post(order(), { 'content-type': 'application/json', origin: 'https://www.lajdf.com' })).code, 200);
    const bot = await post(order({ company: 'Acme' }));
    assert.deepEqual([bot.code, bot.body.orderRef], [200, null]);
    assert.equal(w.db.t.merch_orders.length, 1);
    for (let i = 1; i < M.ORDERS_PER_HOUR; i++) assert.equal((await post(order())).code, 200);
    const over = await post(order());
    assert.equal(over.code, 429);
    assert.equal(payments(w), M.ORDERS_PER_HOUR);
    assert.equal((await post(order({ buyer: { name: 'Second Buyer', email: 'second@example.org' } }))).code, 200, 'the limit is per address');
  } finally { delete process.env.REQUIRE_ORIGIN; w.restore(); }
});

test('checkout: a merch order never creates a donation, a donor or a tax receipt', async () => {
  process.env.STAFF_NOTIFY_TO = 'staff@example.org';
  const w = world();
  try {
    const res = await post(order({ items: [{ slug: 'shirt', size: 'XL', qty: 2 }] }));
    assert.equal(res.code, 200);
    noDonations(w);
    assert.ok(!w.db.log.some((l) => /donations|donors|donation_intents|subscriptions/.test(l)), 'the endpoint never touches the giving tables');
    assert.deepEqual(w.sender.sent.map((s) => s.template), ['merch-order-confirmation', 'internal-staff-notification']);
    const mail = w.sender.sent[0];
    assert.equal(mail.to, 'sample.buyer@example.org');
    assert.equal(mail.attachments, undefined, 'no receipt PDF');
    assert.deepEqual([mail.data.first_name, mail.data.total, mail.data.shipping, mail.data.tax], ['Sample', '$50.00', '', '']);
    assert.match(mail.data.body_html, /Supporter shirt \(XL\)/);
    assert.match(w.sender.sent[1].data.summary, /purchase, not a donation/);
    assert.match(w.sender.sent[1].data.frequency, /not a donation/);
  } finally { delete process.env.STAFF_NOTIFY_TO; w.restore(); }
});

test('email: the confirmation renders, says pre-order, not tax-deductible and how to cancel, and escapes item names', async () => {
  const E = require('../../api/_lib/email.js');
  const data = M.confirmationData({ id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', buyer_name: 'Sample Buyer', email: 'b@example.org', created_at: '2026-11-19T20:00:00Z', ship_address1: '1 Example St', ship_city: 'Los Angeles', ship_state: 'CA', ship_postal: '90035',
    items: [{ slug: 'hat', name: 'Hat <script>alert(1)</script>', size: null, qty: 1, unit_cents: 3000 }], subtotal_cents: 3000, shipping_cents: 0, tax_cents: 0, total_cents: 3000 });
  const r = await E.renderTemplate('merch-order-confirmation', data, { overrides: {} });
  assert.equal(r.subject, 'Your JDF merch pre-order M-AAAAAAAA');
  assert.ok(!r.html.includes('<script>alert'));
  assert.ok(r.html.includes('Hat &lt;script&gt;'));
  for (const say of ['pre-order', 'not been produced yet', 'not tax-deductible', 'not a tax receipt', 'cancel', 'info@lajdf.com', 'cannot promise a ship date', 'M-AAAAAAAA', '$30.00']) assert.ok(r.html.includes(say), say);
  assert.ok(!/>Shipping</.test(r.html) && !/>Sales tax</.test(r.html), 'zero shipping and tax rows are left out');
  assert.ok(!/\{\{/.test(r.html));
  assert.ok(!/[–—]/.test(read('emails/merch-order-confirmation.html')));
});

/* ------------------------------------------------------------------ webhook */
async function hook(event) {
  const res = mockRes();
  await webhook(webhookReq(event), res);
  return res;
}

test('webhook: a merch payment event is settled as a merch order and never becomes a donation', async () => {
  const w = world();
  try {
    await post(order());
    const p = Object.assign({}, [...w.square.payments.values()][0], { location_id: 'LOC', buyer_email_address: 'sample.buyer@example.org' });
    const res = await hook(paymentEvent(p, 'evt-merch-1'));
    assert.equal(res.code, 200);
    noDonations(w);
    assert.equal(w.db.t.merch_orders[0].status, 'paid');
    assert.equal(w.sender.sent.filter((s) => s.template === 'merch-order-confirmation').length, 1, 'no second confirmation');
    assert.ok(!w.sender.sent.some((s) => s.template === 'donation-receipt'));
  } finally { w.restore(); }
});

test('webhook: finishes an order whose checkout request died after the charge (pending -> paid, one confirmation)', async () => {
  const w = world();
  try {
    w.square.down = true;
    await post(order());
    const o = w.db.t.merch_orders[0];
    assert.equal(o.status, 'pending');
    const p = Object.assign({}, [...w.square.payments.values()][0], { location_id: 'LOC' });
    assert.equal((await hook(paymentEvent(p, 'evt-merch-2', 'payment.created'))).code, 200);
    assert.deepEqual([o.status, o.square_payment_id], ['paid', p.id]);
    await hook(paymentEvent(p, 'evt-merch-3'));
    assert.equal(w.sender.sent.filter((s) => s.template === 'merch-order-confirmation').length, 1);
    noDonations(w);
    // A late out-of-order "pending" style event cannot undo paid.
    await hook(paymentEvent(Object.assign({}, p, { status: 'APPROVED' }), 'evt-merch-4'));
    assert.equal(o.status, 'paid');
  } finally { w.restore(); }
});

test('webhook: wrong amount or another location never marks an order paid; a failed payment cancels a pending order', async () => {
  const w = world();
  try {
    const mk = (id) => { const o = Object.assign(w.db.defaults.merch_orders(), { id, status: 'pending', idempotency_key: crypto.randomUUID(), email: 'b@example.org', buyer_name: 'B', items: [{ slug: 'hat', name: 'Supporter hat', size: null, qty: 1, unit_cents: 3000 }], subtotal_cents: 3000, shipping_cents: 0, tax_cents: 0, total_cents: 3000 }); w.db.t.merch_orders.push(o); return o; };
    const a = mk(crypto.randomUUID()), b = mk(crypto.randomUUID()), c = mk(crypto.randomUUID());
    const pay = (o, over) => Object.assign({ id: 'PAYX' + o.id.slice(0, 4), status: 'COMPLETED', amount_money: { amount: 3000, currency: 'USD' }, reference_id: o.id, location_id: 'LOC', created_at: new Date().toISOString() }, over);
    await hook(paymentEvent(pay(a, { amount_money: { amount: 100, currency: 'USD' } }), 'evt-x1'));
    assert.equal(a.status, 'pending');
    await hook(paymentEvent(pay(b, { location_id: 'OTHER' }), 'evt-x2'));
    assert.equal(b.status, 'pending');
    await hook(paymentEvent(pay(c, { status: 'FAILED' }), 'evt-x3'));
    assert.equal(c.status, 'cancelled');
    assert.equal(w.sender.sent.length, 0);
    noDonations(w);
  } finally { w.restore(); }
});

test('webhook: a full refund in Square marks the order refunded; a partial refund only records the amount', async () => {
  const w = world();
  try {
    await post(order({ items: [{ slug: 'hat', qty: 2 }] }));
    const o = w.db.t.merch_orders[0], p = [...w.square.payments.values()][0];
    const refund = (amount, id) => ({ merchant_id: 'M', type: 'refund.updated', event_id: id, data: { type: 'refund', object: { refund: { id: 'R' + id, payment_id: p.id, status: 'COMPLETED', amount_money: { amount, currency: 'USD' } } } } });
    p.refunded_money = { amount: 1000, currency: 'USD' };
    assert.equal((await hook(refund(1000, 'evt-r1'))).code, 200);
    assert.deepEqual([o.status, o.refunded_cents], ['paid', 1000]);
    p.refunded_money = { amount: 6000, currency: 'USD' };
    await hook(refund(5000, 'evt-r2'));
    assert.deepEqual([o.status, o.refunded_cents], ['refunded', 6000]);
    noDonations(w);
  } finally { w.restore(); }
});

test('webhook: donations still work, and a payment that is neither a gift nor a merch order is skipped', async () => {
  const w = world();
  try {
    const res = await hook(paymentEvent({ id: 'PAYZ', status: 'COMPLETED', amount_money: { amount: 3000, currency: 'USD' }, location_id: 'LOC', reference_id: crypto.randomUUID() }, 'evt-z'));
    assert.equal(res.code, 200);
    noDonations(w);
    delete w.db.t.merch_orders;   // db/merch.sql not applied: the webhook carries on as before
    assert.equal((await hook(paymentEvent({ id: 'PAYY', status: 'COMPLETED', amount_money: { amount: 3000, currency: 'USD' }, location_id: 'LOC' }, 'evt-y'))).code, 200);
  } finally { w.restore(); }
});

/* ------------------------------------------------------------------ staff actions */
const NOW = new Date('2026-11-19T20:00:00.000Z');
function staffWorld() {
  const p = (name, role, status) => ({ id: uuid(), email: name + '@example.com', full_name: name, role, status, created_at: NOW.toISOString() });
  const staff = p('staffy', 'staff', 'approved'), member = p('member', 'member', 'approved');
  const mk = (n, status, lines, extra = {}) => {
    const sub = lines.reduce((s, l) => s + l[2] * l[3], 0);
    return Object.assign({ id: '10000000-0000-4000-8000-00000000000' + n, created_at: new Date(NOW.getTime() - n * 86400e3).toISOString(), status, buyer_name: 'Buyer ' + n, email: 'buyer' + n + '@example.org', phone: null,
      ship_address1: n + ' Example St', ship_address2: null, ship_city: 'Los Angeles', ship_state: 'CA', ship_postal: '90035',
      items: lines.map((l) => ({ slug: l[0], name: l[0] === 'hat' ? 'Supporter hat' : 'Supporter shirt', size: l[1], qty: l[2], unit_cents: l[3] })),
      subtotal_cents: sub, shipping_cents: 0, tax_cents: 0, total_cents: sub, refunded_cents: 0, square_payment_id: 'PAY' + n, notes: null, paid_at: NOW.toISOString(), fulfilled_at: null }, extra);
  };
  const db = makeFakeDb({
    profiles: [staff, member], staff_audit: [], merch_items: ITEMS(), merch_settings: [{ id: true, merch_tax_rate_bps: 0, merch_shipping_cents: 0 }],
    merch_orders: [
      mk(1, 'paid', [['hat', null, 1, 3000], ['shirt', 'L', 2, 2500]]), mk(2, 'paid', [['shirt', 'S', 1, 2500], ['shirt', 'L', 1, 2500]]),
      mk(3, 'fulfilled', [['hat', null, 2, 3000]]), mk(4, 'cancelled', [['hat', null, 4, 3000]]), mk(5, 'pending', [['shirt', 'M', 3, 2500]], { paid_at: null, square_payment_id: null }),
      mk(6, 'refunded', [['shirt', '2XL', 1, 2500]], { refunded_cents: 2500 }),
    ],
  });
  db.addUser('t-staff', { id: staff.id, email: staff.email, email_confirmed_at: NOW.toISOString() });
  db.addUser('t-member', { id: member.id, email: member.email, email_confirmed_at: NOW.toISOString() });
  return { db, staff };
}
async function call(w, action, params = {}, token = 't-staff') {
  const res = makeRes();
  await admin({ method: 'POST', headers: token ? { authorization: 'Bearer ' + token } : {}, body: Object.assign({ action }, params) }, res, { ctx: { db: w.db, send: makeSender(), now: () => NOW } });
  return { status: res.statusCode, body: res.body, headers: res.headers };
}
const audits = (w, action) => w.db.tables.staff_audit.filter((a) => a.action === action);

test('staff: every merch action is staff only', async () => {
  const w = staffWorld();
  const id = w.db.tables.merch_orders[0].id;
  const all = [['merch.orders', {}], ['merch.settings', {}], ['merch.set_status', { id, status: 'fulfilled' }], ['merch.note', { id, note: 'x' }], ['merch.save_item', { slug: 'sticker', price_dollars: 5, preorder_open: true }], ['merch.save_settings', { tax_rate_percent: 9.5, shipping_dollars: 5 }]];
  for (const [action, params] of all) {
    assert.equal((await call(w, action, params, null)).status, 401, action);
    assert.equal((await call(w, action, params, 't-member')).status, 403, action);
    assert.equal((await call(w, action, params, 'forged')).status, 401, action);
  }
  assert.equal(w.db.tables.staff_audit.length, 0);
  assert.equal(w.db.tables.merch_orders[0].status, 'paid');
  assert.equal(w.db.tables.merch_items[2].price_cents, null);
  assert.deepEqual(Object.keys(admin.lib.ACTIONS).filter((a) => a.startsWith('merch.')).sort(), all.map((a) => a[0]).sort());
});

test('staff: orders list, status filter, and what to produce by item and size', async () => {
  const w = staffWorld();
  const r = await call(w, 'merch.orders', { limit: 25 });
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 6);
  assert.deepEqual(r.body.rows.map((o) => o.ref.length), [10, 10, 10, 10, 10, 10]);
  assert.deepEqual(r.body.counts, { all: 6, pending: 1, paid: 2, fulfilled: 1, cancelled: 1, refunded: 1 });
  // Paid orders still to ship and shipped ones count; pending, cancelled and refunded do not.
  assert.deepEqual(r.body.production, [
    { slug: 'hat', name: 'Supporter hat', size: '', to_make: 1, shipped: 2, total: 3 },
    { slug: 'shirt', name: 'Supporter shirt', size: 'S', to_make: 1, shipped: 0, total: 1 },
    { slug: 'shirt', name: 'Supporter shirt', size: 'L', to_make: 3, shipped: 0, total: 3 },
  ]);
  assert.deepEqual(r.body.totals, { orders: 3, cents: 8000 + 5000 + 6000, to_ship: 2 });
  assert.equal(r.body.rows[0].items_text, '1 x Supporter hat, 2 x Supporter shirt (L)');
  assert.equal((await call(w, 'merch.orders', { status: 'paid' })).body.total, 2);
  assert.equal((await call(w, 'merch.orders', { status: 'open' })).body.total, 3);
  assert.equal((await call(w, 'merch.orders', { q: 'buyer3@' })).body.total, 1);
  assert.equal((await call(w, 'merch.orders', { status: 'paid' })).body.production.length, 3, 'production totals ignore the filter');
});

test('staff: CSV export has one row per item line and is audited', async () => {
  const w = staffWorld();
  const r = await call(w, 'merch.orders', { format: 'csv', status: 'paid' });
  assert.equal(r.status, 200);
  assert.match(r.headers['content-type'], /text\/csv/);
  assert.match(r.headers['content-disposition'], /jdf-merch-orders-/);
  const lines = r.body.trim().split('\r\n');
  assert.equal(lines.length, 1 + 4);
  assert.match(lines[0], /Order,Status,Item,Size,Quantity,Unit price/);
  assert.match(lines[2], /Supporter shirt,L,2,25\.00,50\.00/);
  assert.deepEqual(audits(w, 'export')[0].detail, { count: 2, status: 'paid' });
  assert.equal(audits(w, 'export')[0].target_table, 'merch_orders');
});

test('staff: mark shipped, undo, cancel (refund is a to-do in Square), all audited', async () => {
  const w = staffWorld();
  const [o1, o2, o3, o4, o5, o6] = w.db.tables.merch_orders;
  let r = await call(w, 'merch.set_status', { id: o1.id, status: 'fulfilled' });
  assert.equal(r.status, 200);
  assert.deepEqual([o1.status, o1.fulfilled_at], ['fulfilled', NOW.toISOString()]);
  assert.equal(r.body.refund_needed, false);
  r = await call(w, 'merch.set_status', { id: o1.id, status: 'paid' });
  assert.deepEqual([o1.status, o1.fulfilled_at], ['paid', null]);
  r = await call(w, 'merch.set_status', { id: o2.id, status: 'cancelled' });
  assert.deepEqual([o2.status, r.body.refund_needed, r.body.refund_cents], ['cancelled', true, 5000]);
  r = await call(w, 'merch.set_status', { id: o5.id, status: 'cancelled' });
  assert.deepEqual([o5.status, r.body.refund_needed], ['cancelled', false], 'a pending order was never charged');
  assert.equal(audits(w, 'merch.set_status').length, 4);
  assert.deepEqual(audits(w, 'merch.set_status')[2].detail, { from: 'paid', to: 'cancelled', total_cents: 5000, refund_needed: true });
  assert.equal(audits(w, 'merch.set_status')[2].actor_id, w.staff.id);
  // Not allowed: shipping a cancelled, refunded or pending order; cancelling a shipped one; made-up statuses.
  for (const [o, to] of [[o4, 'fulfilled'], [o6, 'fulfilled'], [o3, 'cancelled'], [o6, 'paid']]) {
    const bad = await call(w, 'merch.set_status', { id: o.id, status: to });
    assert.equal(bad.status, 409, o.status + ' -> ' + to);
    assert.equal(bad.body.error, 'bad_transition');
  }
  assert.equal((await call(w, 'merch.set_status', { id: o3.id, status: 'refunded' })).status, 400);
  assert.equal((await call(w, 'merch.set_status', { id: 'nope', status: 'fulfilled' })).status, 400);
  assert.equal((await call(w, 'merch.set_status', { id: '10000000-0000-4000-8000-000000000099', status: 'fulfilled' })).status, 404);
  assert.equal((await call(w, 'merch.set_status', { id: o3.id, status: 'fulfilled' })).body.unchanged, true);
  assert.equal(audits(w, 'merch.set_status').length, 4, 'refused and unchanged calls are not audited as changes');
  r = await call(w, 'merch.note', { id: o3.id, note: '  Left at the front desk.  ' });
  assert.equal(o3.notes, 'Left at the front desk.');
  assert.deepEqual(audits(w, 'merch.note')[0].detail, { length: 23 }, 'the audit log does not hold the note text');
});

test('staff: set a price and open pre-orders; an item cannot be opened without a price; audited', async () => {
  const w = staffWorld();
  const sticker = w.db.tables.merch_items[2];
  let r = await call(w, 'merch.save_item', { slug: 'sticker', preorder_open: true });
  assert.deepEqual([r.status, r.body.error], [422, 'price_needed']);
  for (const bad of [0, 0.5, -3, 1000.01, 'abc', 12.345]) assert.equal((await call(w, 'merch.save_item', { slug: 'sticker', price_dollars: bad })).body.error, 'bad_price', String(bad));
  assert.equal(sticker.price_cents, null);
  r = await call(w, 'merch.save_item', { slug: 'sticker', price_dollars: '4.50', preorder_open: false });
  assert.deepEqual([sticker.price_cents, sticker.preorder_open, r.body.item.orderable], [450, false, false]);
  r = await call(w, 'merch.save_item', { slug: 'sticker', preorder_open: true });
  assert.deepEqual([sticker.preorder_open, r.body.item.orderable], [true, true]);
  // Clearing the price while open is refused; clearing and closing together works.
  assert.equal((await call(w, 'merch.save_item', { slug: 'sticker', price_dollars: '' })).body.error, 'price_needed');
  r = await call(w, 'merch.save_item', { slug: 'sticker', price_dollars: null, preorder_open: false });
  assert.deepEqual([sticker.price_cents, sticker.preorder_open], [null, false]);
  assert.equal((await call(w, 'merch.save_item', { slug: 'no-such' })).status, 404);
  assert.equal((await call(w, 'merch.save_item', { slug: 'Bad Slug!' })).status, 400);
  const a = audits(w, 'merch.save_item');
  assert.equal(a.length, 3);
  assert.deepEqual(a[0].detail, { price_from: null, price_to: 450, open_from: false, open_to: false });
  assert.deepEqual([a[0].target_table, a[0].target_id, a[0].actor_email], ['merch_items', 'sticker', 'staffy@example.com']);
  const s = await call(w, 'merch.settings');
  assert.equal(s.body.items.length, 4);
  assert.deepEqual(s.body.items.map((i) => i.orderable), [true, true, false, false]);
});

test('staff: sales tax and flat shipping are saved, validated and audited', async () => {
  const w = staffWorld();
  const row = w.db.tables.merch_settings[0];
  for (const bad of [{ tax_rate_percent: -1, shipping_dollars: 0 }, { tax_rate_percent: 25, shipping_dollars: 0 }, { tax_rate_percent: 9.755, shipping_dollars: 0 }, { tax_rate_percent: '', shipping_dollars: 0 }, { shipping_dollars: 5 }]) {
    assert.equal((await call(w, 'merch.save_settings', bad)).body.error, 'bad_tax_rate', JSON.stringify(bad));
  }
  for (const bad of [-1, 101, 5.555, '', null]) assert.equal((await call(w, 'merch.save_settings', { tax_rate_percent: 0, shipping_dollars: bad })).body.error, 'bad_shipping', String(bad));
  assert.deepEqual([row.merch_tax_rate_bps, row.merch_shipping_cents], [0, 0]);
  const r = await call(w, 'merch.save_settings', { tax_rate_percent: '9.75', shipping_dollars: '6' });
  assert.equal(r.status, 200);
  assert.deepEqual([row.merch_tax_rate_bps, row.merch_shipping_cents], [975, 600]);
  assert.deepEqual(r.body.settings, { tax_rate_bps: 975, tax_rate_percent: 9.75, shipping_cents: 600 });
  assert.deepEqual(audits(w, 'merch.save_settings')[0].detail, { tax_bps_from: 0, tax_bps_to: 975, shipping_from: 0, shipping_to: 600 });
});

test('staff: before db/merch.sql is applied the screens say so instead of failing', async () => {
  const w = staffWorld();
  delete w.db.tables.merch_orders; delete w.db.tables.merch_items; delete w.db.tables.merch_settings;
  const o = await call(w, 'merch.orders', {});
  assert.deepEqual([o.status, o.body.table_missing, o.body.total], [200, true, 0]);
  const s = await call(w, 'merch.settings');
  assert.deepEqual([s.status, s.body.table_missing, s.body.items.length], [200, true, 0]);
  assert.equal((await call(w, 'merch.save_item', { slug: 'hat', price_dollars: 5 })).body.error, 'table_missing');
});

/* ------------------------------------------------------------------ the files */
test('db/merch.sql: seeded closed with no price, RLS on, orders reachable only by the server key', () => {
  const sql = read('db/merch.sql');
  for (const t of ['merch_items', 'merch_settings', 'merch_orders']) {
    assert.match(sql, new RegExp('create table if not exists ' + t + ' '));
    assert.match(sql, new RegExp('alter table ' + t + '\\s+enable row level security'));
  }
  const seed = sql.slice(sql.indexOf('insert into merch_items'), sql.indexOf('on conflict (slug) do nothing'));
  assert.equal((seed.match(/null, false,/g) || []).length, 4, 'four items, each with no price and pre-orders closed');
  for (const slug of ["'hat'", "'shirt'", "'sticker'", "'patches'"]) assert.ok(seed.includes(slug));
  assert.ok(seed.includes('{S,M,L,XL,2XL}'));
  assert.match(sql, /merch_tax_rate_bps\s+integer not null default 0/);
  assert.match(sql, /merch_shipping_cents integer not null default 0/);
  assert.match(sql, /revoke all on merch_orders from anon, authenticated/);
  assert.ok(!/grant[^;]*merch_orders[^;]*to (anon|authenticated)/.test(sql.replace(/merch_items, merch_settings, merch_orders to service_role/, '')));
  assert.ok(!/create policy [a-z_]+ on merch_orders/.test(sql));
  assert.ok(!/\binsert into (donations|donors)\b/.test(sql));
});

test('merch page and scripts: honest wording, no secret, no em dash, falls back to "not available yet"', () => {
  const page = read('merch.html'), js = read('js/merch.js'), css = read('css/merch.css'), staffJs = read('js/admin-merch.js');
  assert.equal((page.match(/<b>Not available yet\.<\/b>/g) || []).length, 4, 'every item still says not available yet in the HTML');
  assert.match(page, /<section class="mx-order" id="preorder"[^>]* hidden>/, 'the pre-order section starts hidden');
  assert.ok(page.includes('id="notify"'), 'the tell-me sign-up is still there');
  for (const say of ['have not been produced yet', 'charged the full amount today', 'cannot promise a ship date', 'cancel and get a full refund at any time before your order ships', 'info@lajdf.com', 'a purchase, not a donation', 'not tax-deductible', 'United States only']) {
    assert.ok(page.includes(say), say);
  }
  for (const [name, text] of [['merch.html', page], ['js/merch.js', js], ['css/merch.css', css], ['js/admin-merch.js', staffJs], ['api/merch-order.js', read('api/merch-order.js')], ['api/_lib/merch.js', read('api/_lib/merch.js')], ['db/merch.sql', read('db/merch.sql')]]) {
    assert.ok(!/[–—]/.test(text), name + ' has an en or em dash');
    assert.ok(!/sb_secret_|service_role key=|SQUARE_ACCESS_TOKEN\s*=\s*['"]/.test(text), name);
  }
  assert.ok(!/SQUARE_APPLICATION_ID\s*[:=]\s*['"]/.test(js), 'the page reuses js/config.js, no second copy of the Square ids');
  assert.match(js, /if \(!c \|\| !c\.open\) return;/);
  assert.ok(page.indexOf('src="js/config.js') < page.indexOf('src="js/square-pay.js') && page.indexOf('src="js/square-pay.js') < page.indexOf('src="js/merch.js'));
  const adminPage = read('admin.html');
  assert.ok(adminPage.includes('data-nav="merch"') && adminPage.includes('js/admin-merch.js'));
});
