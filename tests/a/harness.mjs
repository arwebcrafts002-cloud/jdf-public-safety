// Test harness for lane A. Plain node, no dependencies.
//   * FakeDb: an in-memory stand-in for the few PostgREST queries our API files use. The real Supabase is
//     shared with production and we may not change its schema, so tables added by db/funds.sql and
//     db/square.sql (square_events, fund, public_token ...) can only be exercised against this fake.
//   * FakeSquare: canned Square responses for the offline tests.
//   * install(): replaces global fetch, routing the fake database URL to FakeDb and Square either to
//     FakeSquare (offline) or to the real sandbox (live tests).
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

export const require = createRequire(import.meta.url);
export const DB_URL = 'https://fake-db.test';

const uuid = () => crypto.randomUUID();

export class FakeDb {
  constructor() {
    this.t = {
      donors: [], donations: [], donation_intents: [], subscriptions: [], square_events: [], square_plan_variations: [],
      funds: [], giving_levels: [], donation_settings: [],
    };
    this.unique = {
      donors: ['email'], donations: ['square_payment_id', 'idempotency_key'], subscriptions: ['square_subscription_id'],
      square_events: ['event_id'], square_plan_variations: ['amount_cents'], donation_intents: ['public_token'],
    };
    this.defaults = {
      donors: () => ({ id: uuid(), sms_consent: false }),
      donations: () => ({ id: uuid(), currency: 'USD', frequency: 'once', status: 'completed', is_anonymous: false, receipt_sent_at: null, paid_at: new Date().toISOString(), fund: 'general', founder_number: null, merch_opt_out: true, refunded_cents: 0, fulfilment_status: 'none' }),
      donation_intents: () => ({ id: uuid(), created_at: new Date().toISOString(), matched_donation: null, matched_subscription: null, fund: 'general' }),
      subscriptions: () => ({ id: uuid(), status: 'active', fund: 'general', created_at: new Date().toISOString() }),
      square_events: () => ({ received_at: new Date().toISOString(), processed_at: null }),
    };
    this.log = [];
  }

  filterRows(table, params) {
    let rows = this.t[table].slice();
    for (const [k, v] of params) {
      if (['select', 'order', 'limit', 'on_conflict'].includes(k)) continue;
      const m = /^(eq|neq|is|gte)\.(.*)$/.exec(v);
      if (!m) continue;
      const [, op, val] = m;
      rows = rows.filter((r) => {
        const x = r[k];
        if (op === 'eq') return String(x) === val;
        if (op === 'neq') return String(x) !== val;
        if (op === 'is') return val === 'null' ? x == null : true;
        if (op === 'gte') return String(x) >= val;
        return true;
      });
    }
    const order = params.get('order');
    if (order) {
      const [col, dir] = order.split('.');
      rows.sort((a, b) => (a[col] < b[col] ? -1 : a[col] > b[col] ? 1 : 0) * (dir === 'desc' ? -1 : 1));
    }
    if (params.get('limit')) rows = rows.slice(0, Number(params.get('limit')));
    return rows;
  }

  findConflict(table, row) {
    for (const col of this.unique[table] || []) {
      if (row[col] != null) { const hit = this.t[table].find((r) => r[col] === row[col]); if (hit) return hit; }
    }
    return null;
  }

  rpc(name, body) {
    const don = this.t.donations;
    if (name === 'founders_taken') return don.filter((d) => d.founder_number != null).length;
    if (name === 'assign_founder_number') {
      const d = don.find((x) => x.id === body.p_donation);
      if (!d || d.status !== 'completed' || d.frequency !== 'once' || d.amount_cents < 360000) return null;
      if (d.founder_number) return d.founder_number;
      for (let n = 1; n <= 20; n++) if (!don.some((x) => x.founder_number === n)) { d.founder_number = n; d.tier = 'founder'; return n; }
      return null;
    }
    throw new Error('no rpc ' + name);
  }

  handle(method, url, headers, bodyText) {
    const u = new URL(url);
    const path = u.pathname.replace('/rest/v1/', '');
    const params = u.searchParams;
    const body = bodyText ? JSON.parse(bodyText) : undefined;
    const prefer = (headers.Prefer || headers.prefer || '');
    this.log.push(method + ' ' + path);
    if (path.startsWith('rpc/')) return { status: 200, json: this.rpc(path.slice(4), body || {}) };
    if (!this.t[path]) return { status: 404, json: { code: 'PGRST205', message: 'no table ' + path } };
    const table = path;
    if (method === 'GET') return { status: 200, json: this.filterRows(table, params) };
    if (method === 'POST') {
      const row = Object.assign({}, (this.defaults[table] || (() => ({})))(), body);
      const hit = this.findConflict(table, row);
      if (hit) {
        if (prefer.includes('ignore-duplicates')) return { status: 201, json: [] };
        if (prefer.includes('merge-duplicates')) { Object.assign(hit, body); return { status: 201, json: [hit] }; }
        return { status: 409, json: { code: '23505' } };
      }
      this.t[table].push(row);
      return { status: 201, json: prefer.includes('return=minimal') ? null : [row] };
    }
    if (method === 'PATCH') {
      const rows = this.filterRows(table, params);
      rows.forEach((r) => Object.assign(r, body));
      return { status: 200, json: prefer.includes('return=minimal') ? null : rows };
    }
    return { status: 405, json: {} };
  }
}

export class FakeSquare {
  constructor() { this.calls = []; this.payments = new Map(); this.byKey = new Map(); this.orders = new Map(); this.n = 0; }
  handle(method, url, headers, bodyText) {
    const path = new URL(url).pathname;
    const body = bodyText ? JSON.parse(bodyText) : {};
    this.calls.push(method + ' ' + path);
    const ok = (json) => ({ status: 200, json });
    if (path === '/v2/orders') {
      const id = 'ORD' + (++this.n);
      const order = { id, ...body.order };
      this.orders.set(id, order);
      return ok({ order });
    }
    if (path === '/v2/payments' && method === 'POST') {
      if (this.byKey.has(body.idempotency_key)) return ok({ payment: this.byKey.get(body.idempotency_key) });
      if (body.source_id === 'cnon:card-nonce-declined') {
        return { status: 402, json: { errors: [{ category: 'PAYMENT_METHOD_ERROR', code: 'GENERIC_DECLINE', detail: 'Card declined.' }] } };
      }
      const p = { id: 'PAY' + (++this.n), status: 'COMPLETED', amount_money: body.amount_money, order_id: body.order_id, reference_id: body.reference_id, buyer_email_address: body.buyer_email_address, receipt_url: 'https://squareup.com/receipt/x', created_at: new Date().toISOString(), card_details: { card: { card_brand: 'VISA', last_4: '1111' } } };
      this.payments.set(p.id, p);
      this.byKey.set(body.idempotency_key, p);
      return ok({ payment: p });
    }
    if (path.startsWith('/v2/payments/')) return ok({ payment: this.payments.get(path.split('/').pop()) });
    if (path === '/v2/customers/search') return ok({});
    if (path === '/v2/customers') return ok({ customer: { id: 'CUST1' } });
    if (path === '/v2/cards') return ok({ card: { id: 'ccof:CARD1' } });
    if (path === '/v2/catalog/object') return ok({ catalog_object: { id: body.object.type === 'SUBSCRIPTION_PLAN' ? 'PLAN1' : 'VAR' + body.object.subscription_plan_variation_data.phases[0].pricing.price.amount } });
    if (path === '/v2/subscriptions') return ok({ subscription: { id: 'SUB' + (++this.n), status: 'ACTIVE', plan_variation_id: body.plan_variation_id } });
    return { status: 404, json: { errors: [{ code: 'NOT_FOUND' }] } };
  }
}

/** Installs a fetch that routes by host. Returns restore(). */
export function install({ db, square, realSquare }) {
  const real = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    const headers = opts.headers || {};
    let r;
    if (u.startsWith(DB_URL)) r = db.handle(opts.method || 'GET', u, headers, opts.body);
    else if (u.includes('squareup')) {
      if (realSquare) return real(url, opts);
      r = square.handle(opts.method || 'GET', u, headers, opts.body);
    } else throw new Error('unexpected network call to ' + u);
    const text = r.json === null || r.json === undefined ? '' : JSON.stringify(r.json);
    return new Response(text, { status: r.status, headers: { 'content-type': 'application/json' } });
  };
  return () => { globalThis.fetch = real; };
}

export function mockRes() {
  return {
    code: 200, body: null, headers: {},
    status(c) { this.code = c; return this; },
    json(b) { this.body = b; return this; },
    setHeader(k, v) { this.headers[k] = v; },
  };
}

export function setEnv(extra = {}) {
  Object.assign(process.env, {
    SUPABASE_URL: DB_URL, SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_test',
    SQUARE_ACCESS_TOKEN: 'tok', SQUARE_LOCATION_ID: 'LOC', SQUARE_ENVIRONMENT: 'sandbox', SQUARE_API_VERSION: '2026-09-16',
    SQUARE_WEBHOOK_SIGNATURE_KEY: 'test-key', SQUARE_WEBHOOK_URL: 'https://example.com/hook',
  }, extra);
  delete process.env.RECEIPT_TAX_STATEMENT;
  delete process.env.STAFF_NOTIFY_TO;
}

export const sign = (body, url, key) => crypto.createHmac('sha256', key).update(url + body, 'utf8').digest('base64');

export function webhookReq(event, { key = process.env.SQUARE_WEBHOOK_SIGNATURE_KEY, url = process.env.SQUARE_WEBHOOK_URL, tamper } = {}) {
  const raw = JSON.stringify(event);
  return { method: 'POST', rawBody: Buffer.from(tamper ? raw + ' ' : raw, 'utf8'), headers: { 'x-square-hmacsha256-signature': sign(raw, url, key) } };
}

export const paymentEvent = (payment, eventId, type = 'payment.updated') => ({ merchant_id: 'M', type, event_id: eventId, data: { type: 'payment', id: payment.id, object: { payment } } });
