// Lane AF test world: the shared fake database (tests/a/harness.mjs) plus a fake Supabase Auth and a fake Square that
// understands customers, cards (card on file), payments, orders, subscriptions. Plain node, no network.
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { FakeDb, DB_URL, mockRes, setEnv } from '../a/harness.mjs';
export const require = createRequire(import.meta.url);
export { mockRes, setEnv };

export const UUID = () => crypto.randomUUID();
export const KEY = () => crypto.randomUUID();

export class FakeSquareCards {
  constructor() {
    this.calls = []; this.customers = new Map(); this.cards = new Map(); this.payments = new Map(); this.byKey = new Map();
    this.subs = []; this.n = 0; this.failDisable = false; this.lastPayment = null; this.lastSub = null;
  }
  addCustomer(email, id = 'CUST' + (++this.n)) { this.customers.set(id, { id, email_address: email }); return id; }
  addCard(customerId, o = {}) {
    const id = o.id || 'ccof:CARD' + (++this.n);
    const c = { id, customer_id: customerId, enabled: true, card_brand: 'VISA', last_4: '4242', exp_month: 12, exp_year: 2099, ...o };
    this.cards.set(id, c); return c;
  }
  handle(method, url, bodyText) {
    const u = new URL(url), path = u.pathname, body = bodyText ? JSON.parse(bodyText) : {};
    this.calls.push(method + ' ' + path + u.search);
    const ok = (json) => ({ status: 200, json });
    const err = (status, code, category = 'INVALID_REQUEST_ERROR') => ({ status, json: { errors: [{ category, code }] } });
    if (path === '/v2/customers/search') {
      const want = String(body.query.filter.email_address.exact).toLowerCase();
      return ok({ customers: [...this.customers.values()].filter((c) => c.email_address.toLowerCase() === want) });
    }
    if (path === '/v2/customers' && method === 'POST') { const id = this.addCustomer(body.email_address); return ok({ customer: this.customers.get(id) }); }
    let m = /^\/v2\/customers\/(.+)$/.exec(path);
    if (m && method === 'GET') return this.customers.has(m[1]) ? ok({ customer: this.customers.get(m[1]) }) : err(404, 'NOT_FOUND');
    if (path === '/v2/cards' && method === 'GET') {
      const cid = u.searchParams.get('customer_id');
      return ok({ cards: [...this.cards.values()].filter((c) => c.customer_id === cid && c.enabled) });
    }
    if (path === '/v2/cards' && method === 'POST') {
      if (this.byKey.has('card' + body.idempotency_key)) return ok({ card: this.byKey.get('card' + body.idempotency_key) });
      if (!this.customers.has(body.card.customer_id)) return err(404, 'NOT_FOUND');
      let src = body.source_id;
      if (src === 'cnon:card-nonce-declined') return { status: 402, json: { errors: [{ category: 'PAYMENT_METHOD_ERROR', code: 'GENERIC_DECLINE' }] } };
      if (this.payments.has(src)) src = 'cnon:from-payment';
      else if (!/^cnon:/.test(src)) return err(400, 'INVALID_VALUE');
      const c = this.addCard(body.card.customer_id, { last_4: src === 'cnon:from-payment' ? '1111' : '4242' });
      this.byKey.set('card' + body.idempotency_key, c);
      return ok({ card: c });
    }
    m = /^\/v2\/cards\/([^/]+)\/disable$/.exec(path);
    if (m && method === 'POST') {
      if (this.failDisable) return err(500, 'INTERNAL_SERVER_ERROR', 'API_ERROR');
      const c = this.cards.get(decodeURIComponent(m[1])); if (!c) return err(404, 'NOT_FOUND');
      c.enabled = false; return ok({ card: c });
    }
    m = /^\/v2\/cards\/([^/]+)$/.exec(path);
    if (m && method === 'GET') { const c = this.cards.get(decodeURIComponent(m[1])); return c ? ok({ card: c }) : err(404, 'NOT_FOUND'); }
    if (path === '/v2/orders') return ok({ order: { id: 'ORD' + (++this.n), ...body.order } });
    if (path === '/v2/payments' && method === 'POST') {
      if (this.byKey.has('pay' + body.idempotency_key)) return ok({ payment: this.byKey.get('pay' + body.idempotency_key) });
      this.lastPayment = body;
      const card = this.cards.get(body.source_id);
      if (/^ccof:/.test(body.source_id)) {
        if (!card || !card.enabled) return err(404, 'NOT_FOUND');
        if (body.customer_id !== card.customer_id) return err(400, 'CUSTOMER_NOT_FOUND');   // Square requires the card's own customer
      } else if (body.source_id === 'cnon:card-nonce-declined') return { status: 402, json: { errors: [{ category: 'PAYMENT_METHOD_ERROR', code: 'GENERIC_DECLINE' }] } };
      const p = { id: 'PAY' + (++this.n), status: 'COMPLETED', amount_money: body.amount_money, order_id: body.order_id, customer_id: body.customer_id, reference_id: body.reference_id, receipt_url: 'https://squareup.com/receipt/x', created_at: new Date().toISOString(), card_details: { card: { card_brand: 'VISA', last_4: card ? card.last_4 : '1111' } } };
      this.payments.set(p.id, p); this.byKey.set('pay' + body.idempotency_key, p);
      return ok({ payment: p });
    }
    if (path === '/v2/catalog/object') return ok({ catalog_object: { id: body.object.type === 'SUBSCRIPTION_PLAN' ? 'PLAN1' : 'VAR1' } });
    if (path === '/v2/subscriptions/search') {
      const ids = body.query.filter.customer_ids || [];
      return ok({ subscriptions: this.subs.filter((s) => ids.includes(s.customer_id)) });
    }
    if (path === '/v2/subscriptions' && method === 'POST') {
      this.lastSub = body;
      const s = { id: 'SUB' + (++this.n), status: 'ACTIVE', customer_id: body.customer_id, card_id: body.card_id };
      this.subs.push(s); return ok({ subscription: s });
    }
    return err(404, 'NOT_FOUND');
  }
}

/** Fake Supabase Auth: tokens map to users. */
export class FakeAuth {
  constructor() { this.users = {}; }
  add(token, o = {}) {
    const user = { id: o.id || UUID(), email: o.email || 'dana@example.org', email_confirmed_at: o.confirmed === false ? null : '2026-01-01T00:00:00Z', user_metadata: { full_name: o.name || 'Dana Cohen' } };
    this.users[token] = user; return user;
  }
}

export function world(config = {}) {
  setEnv();
  require('../../api/donation-settings.js')._resetCache();
  const db = new FakeDb(); const square = new FakeSquareCards(); const auth = new FakeAuth();
  db.t.member_payment_methods = []; db.t.profiles = [];
  db.unique.member_payment_methods = ['square_card_id'];
  db.defaults.member_payment_methods = () => ({ id: UUID(), created_at: new Date().toISOString(), disabled_at: null });
  const real = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url), headers = opts.headers || {};
    let r;
    if (u.startsWith(DB_URL + '/auth/v1/user')) {
      const tok = String(headers.Authorization || '').replace(/^Bearer\s+/i, '');
      r = auth.users[tok] ? { status: 200, json: auth.users[tok] } : { status: 401, json: { msg: 'invalid' } };
    } else if (u.startsWith(DB_URL)) r = db.handle(opts.method || 'GET', u, headers, opts.body);
    else if (u.includes('squareup')) {
      if (config.realSquare) return real(url, opts);   // live sandbox run (tests/af/live-sandbox.mjs)
      r = square.handle(opts.method || 'GET', u, opts.body);
    } else throw new Error('unexpected network call to ' + u);
    const text = r.json === null || r.json === undefined ? '' : JSON.stringify(r.json);
    return new Response(text, { status: r.status, headers: { 'content-type': 'application/json' } });
  };
  return { db, square, auth, restore: () => { globalThis.fetch = real; } };
}

export const call = async (fn, req) => { const res = mockRes(); await fn(req, res); return res; };
export const withAuth = (token, body, extra = {}) => ({ method: 'POST', headers: Object.assign({ authorization: token ? 'Bearer ' + token : undefined }, extra), body });
