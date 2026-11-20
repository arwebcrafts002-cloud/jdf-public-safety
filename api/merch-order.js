/**
 * GET  /api/merch-order   The merch catalogue for merch.html: which items can be pre-ordered, their prices and sizes,
 *                         the flat shipping charge and the tax rate. No buyer data of any kind.
 * POST /api/merch-order   Places and pays for a pre-order with a card token from Square's card form (js/merch.js).
 *
 * A merch order is a PURCHASE, not a gift. This file never writes donations, donors or donation_intents, and no tax
 * receipt is made. The Square webhook recognises a merch payment by its order row and keeps it out of the donation
 * path (api/_lib/merch.js onPaymentEvent).
 *
 * POST body (JSON):
 *   items            [{ slug, size, qty }]. Prices are NOT read from the request: they come from merch_items.
 *   buyer            { name, email, phone? }
 *   delivery         'ship' (default) or 'pickup'. Pickup: no address is needed or stored, and shipping is 0, set
 *                    here from this choice (never from a number the browser sends). db/merch-pickup.sql.
 *   ship             { address1, address2?, city, state, postal }   United States only; ignored for pickup
 *   token            one-time card token from the browser (never a card number)
 *   verificationToken  optional, from payments.verifyBuyer()
 *   idempotencyKey   UUID made by the browser once per attempt. A retry with the same key cannot charge twice.
 *   expectedTotalCents  what the page showed. If the server's total differs (a price, shipping or tax changed while
 *                    the page was open) nothing is charged and the new totals go back, so nobody pays an amount they
 *                    did not see.
 *   company          honeypot; a filled value is answered as success and nothing happens.
 *
 * Flow: validate -> price from the database -> store the order as 'pending' -> Square order + payment ->
 *   'paid' when Square answers COMPLETED (the answer comes from Square to this server, never from the browser) ->
 *   confirmation email, once. If this request dies after the charge, the webhook finds the pending order by the
 *   payment's reference_id and finishes the same steps. A definite decline removes the pending order.
 *
 * Protections, the same as api/square-pay.js: JSON only, our own Origin only (requestGuard), server-side amounts,
 * Square idempotency, and safe error text. Plus: quantity caps, a per-email hourly limit, and the honeypot.
 *
 * Environment variables: none new. SQUARE_ACCESS_TOKEN, SQUARE_LOCATION_ID, SQUARE_ENVIRONMENT, SQUARE_API_VERSION,
 * SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (SUPABASE_SECRET_KEY also accepted), and the email variables.
 */
'use strict';
const crypto = require('node:crypto');
const M = require('./_lib/merch.js');
const pay = require('./square-pay.js')._test;   // requestGuard and donorError: one definition for donations and merch

const sbHeaders = (key, bearer) => Object.assign(
  { apikey: key },
  bearer ? { Authorization: 'Bearer ' + bearer } : (String(key).startsWith('sb_') ? {} : { Authorization: 'Bearer ' + key })
);
const dbKey = () => process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;

async function sb(method, path, body, prefer) {
  const res = await fetch(process.env.SUPABASE_URL + '/rest/v1/' + path, {
    method,
    headers: { ...sbHeaders(dbKey()), 'Content-Type': 'application/json', Prefer: prefer || 'return=representation' },
    body: body !== undefined && body !== null ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error('db ' + res.status + ': ' + (await res.text()));
  const text = await res.text();
  return text ? JSON.parse(text) : [];
}

async function square(method, path, body) {
  const base = process.env.SQUARE_ENVIRONMENT === 'sandbox' ? 'https://connect.squareupsandbox.com' : 'https://connect.squareup.com';
  const res = await fetch(base + path, {
    method,
    headers: { Authorization: 'Bearer ' + process.env.SQUARE_ACCESS_TOKEN, 'Square-Version': process.env.SQUARE_API_VERSION, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = {};
  try { json = await res.json(); } catch (e) { /* empty or non-JSON body */ }
  return { ok: res.ok, status: res.status, json, errors: json.errors || [] };
}

let sendFn = null;
async function send(args) {
  try {
    const fn = sendFn || require('./_lib/email.js').sendTemplate;
    return (await fn(args)) || { ok: false, error: 'no result' };
  } catch (e) { return { ok: false, error: 'send threw' }; }
}

const clean = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);

/** The signed-in buyer's profile id, or null. Only links the order to an account; a bad or missing token is ignored. */
async function profileOf(req) {
  const tok = String((req.headers && req.headers.authorization) || '').replace(/^Bearer\s+/i, '').trim();
  if (!tok || tok.length > 4096) return null;
  try {
    const res = await fetch(process.env.SUPABASE_URL + '/auth/v1/user', { headers: sbHeaders(dbKey(), tok) });
    if (!res.ok) return null;
    const u = await res.json();
    if (!u || !M.UUID.test(String(u.id))) return null;
    const p = await sb('GET', 'profiles?select=id&id=eq.' + u.id + '&limit=1');
    return p[0] ? p[0].id : null;
  } catch (e) { return null; }
}

const MESSAGES = {
  empty_cart: 'Your pre-order is empty. Add an item and try again.',
  invalid_items: 'We could not read your pre-order. Please refresh the page and try again.',
  not_orderable: 'One of these items is not open for pre-order right now. Please refresh the page.',
  bad_size: 'Please choose a size.',
  bad_quantity: 'You can pre-order up to ' + M.MAX_QTY + ' of each item. For more, write to ' + M.SUPPORT_EMAIL + '.',
  invalid_fields: 'Please check your name, email and shipping address, or choose pickup.',
};

async function catalogue(req, res) {
  try {
    const c = await M.loadCatalog(sb);
    res.setHeader('Cache-Control', 'public, s-maxage=30, stale-while-revalidate=60');
    return res.status(200).json(M.publicView(c));
  } catch (err) {
    console.error('merch-order: catalogue failed', String(err && err.message).slice(0, 40));
    return res.status(500).json({ ok: false });
  }
}

async function handler(req, res) {
  const env = process.env;
  if (req.method === 'GET') {
    // Nothing configured: an empty catalogue, so the page stays exactly as it is ("not available yet").
    if (!env.SUPABASE_URL || !dbKey()) return res.status(200).json({ ok: true, open: false, items: [], shipping_cents: 0, tax_rate_bps: 0, max_qty: M.MAX_QTY });
    return catalogue(req, res);
  }
  if (req.method !== 'POST') { res.setHeader('Allow', 'GET, POST'); return res.status(405).json({ ok: false, error: 'method_not_allowed' }); }
  res.setHeader('Cache-Control', 'no-store');

  const blocked = pay.requestGuard(req);
  if (blocked) return res.status(blocked.status).json({ ok: false, error: blocked.error });

  const needed = ['SQUARE_ACCESS_TOKEN', 'SQUARE_LOCATION_ID', 'SQUARE_ENVIRONMENT', 'SQUARE_API_VERSION', 'SUPABASE_URL'];
  if (needed.some((k) => !env[k]) || !dbKey()) return res.status(503).json({ ok: false, error: 'not_configured' });

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = null; } }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return res.status(400).json({ ok: false, error: 'bad_json' });

  // Honeypot: a bot that fills the hidden field is told all is well. Nothing is stored or charged.
  if (typeof body.company === 'string' && body.company.trim()) return res.status(200).json({ ok: true, status: 'pending', orderRef: null });

  const token = clean(body.token, 400), key = clean(body.idempotencyKey, 36), verificationToken = clean(body.verificationToken, 400);
  const refuse = (code, extra) => res.status(422).json(Object.assign({ ok: false, error: code, message: MESSAGES[code] || MESSAGES.invalid_items }, extra || {}));
  if (!token || !key || !M.UUID.test(key)) return refuse('invalid_fields');
  // A merch order is paid by card. Bank-transfer tokens and saved cards belong to the donation form.
  if (/^(bauth|bnon):/.test(token) || /^ccof:/.test(token)) return refuse('invalid_fields', { message: 'Merch pre-orders are paid by card. Please enter a card.' });

  let buyer;
  try { buyer = M.parseBuyer(body); } catch (e) {
    if (e instanceof M.Bad) return refuse(e.code, e.extra);
    throw e;
  }

  // 1. A retry of the same attempt: the stored order decides, not the request. Nothing is priced or charged twice.
  let order = null;
  try {
    order = (await sb('GET', 'merch_orders?select=*&idempotency_key=eq.' + key + '&limit=1'))[0] || null;
  } catch (err) {
    if (M.tableMissing(err)) return res.status(503).json({ ok: false, error: 'not_configured' });
    console.error('merch-order: could not read orders', String(err.message).slice(0, 60));
    return res.status(502).json({ ok: false, error: 'storage_failed' });
  }
  const done = (o, extra) => res.status(200).json(Object.assign({ ok: true, status: o.status === 'pending' ? 'pending' : 'paid', orderRef: M.orderRef(o.id), totalCents: o.total_cents, email: o.email }, extra));
  if (order && order.email !== buyer.email) return refuse('invalid_fields');   // somebody else's key
  if (order && order.status !== 'pending') {
    if (order.status === 'paid' || order.status === 'fulfilled') return done(order, { replay: true });
    return refuse('invalid_items', { message: 'That pre-order was cancelled. Please refresh the page and start again.' });
  }

  if (!order) {
    // 2. What is being bought, and for how much, comes from the database. Never from this request.
    let priced;
    try {
      const catalog = await M.loadCatalog(sb);
      if (catalog.missing) return res.status(503).json({ ok: false, error: 'not_configured' });
      priced = M.priceOrder(catalog, body.items, buyer.delivery);   // pickup: shipping is 0, decided here
    } catch (e) {
      if (e instanceof M.Bad) return refuse(e.code, e.extra);
      console.error('merch-order: could not read the catalogue', String(e.message).slice(0, 60));
      return res.status(502).json({ ok: false, error: 'storage_failed' });
    }
    if (body.expectedTotalCents !== undefined && body.expectedTotalCents !== null && Number(body.expectedTotalCents) !== priced.total_cents) {
      return res.status(409).json({ ok: false, error: 'price_changed', message: 'A price, the shipping charge or the tax changed while this page was open. Nothing was charged. Please check the new total and try again.',
        totals: { subtotal_cents: priced.subtotal_cents, shipping_cents: priced.shipping_cents, tax_cents: priced.tax_cents, total_cents: priced.total_cents } });
    }

    // 3. Too many orders from one address in an hour is refused before any card is touched.
    try {
      const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();
      const recent = await sb('GET', 'merch_orders?select=id&email=eq.' + encodeURIComponent(buyer.email) + '&created_at=gte.' + encodeURIComponent(since) + '&limit=' + (M.ORDERS_PER_HOUR + 1));
      if (recent.length >= M.ORDERS_PER_HOUR) return res.status(429).json({ ok: false, error: 'too_many', message: 'Too many orders from this email address in the last hour. Please wait, or write to ' + M.SUPPORT_EMAIL + '.' });
    } catch (err) { /* the limit is a courtesy; the firewall and Square still stand */ }

    // 4. Store the order BEFORE charging, so a charge can never exist without an order to match it to.
    const row = Object.assign({ id: crypto.randomUUID(), status: 'pending', idempotency_key: key, currency: 'USD', profile_id: await profileOf(req) }, buyer, priced);
    const store = (r) => sb('POST', 'merch_orders?on_conflict=idempotency_key', r, 'resolution=ignore-duplicates,return=representation');
    try {
      let made;
      try { made = await store(row); }
      catch (err) {
        // db/merch-pickup.sql not applied yet (no delivery column): a shipped order is stored as before; a pickup
        // order cannot be (the address columns are still required), so it is refused before any charge.
        if (!/PGRST204|42703/.test(String(err && err.message))) throw err;
        if (buyer.delivery === 'pickup') return res.status(503).json({ ok: false, error: 'pickup_unavailable', message: 'Pickup is not available yet. Nothing was charged. Please choose shipping, or write to ' + M.SUPPORT_EMAIL + '.' });
        const old = Object.assign({}, row); delete old.delivery;
        made = await store(old);
      }
      order = made[0] || (await sb('GET', 'merch_orders?select=*&idempotency_key=eq.' + key + '&limit=1'))[0];   // two requests at once: both use the one stored order
    } catch (err) {
      console.error('merch-order: could not store the order', String(err.message).slice(0, 80));
      return res.status(502).json({ ok: false, error: 'storage_failed' });
    }
    if (!order) return res.status(502).json({ ok: false, error: 'storage_failed' });
    if (order.status !== 'pending') return done(order, { replay: true });
  }

  // 5. Charge exactly the stored total. Square's idempotency key makes a repeat of this call return the first result.
  let result;
  try {
    const so = await square('POST', '/v2/orders', {
      idempotency_key: key + ':o',
      order: { location_id: env.SQUARE_LOCATION_ID, reference_id: order.id, line_items: M.squareLineItems(order) },
    });
    if (!so.ok) result = { error: so };
    else {
      const r = await square('POST', '/v2/payments', {
        source_id: token,
        idempotency_key: key,
        amount_money: { amount: order.total_cents, currency: 'USD' },
        location_id: env.SQUARE_LOCATION_ID,
        order_id: so.json.order && so.json.order.id,
        autocomplete: true,
        verification_token: verificationToken || undefined,
        // No buyer_email_address and no customer_id on purpose: the webhook's donation matching keys on those.
        note: 'JDF merch pre-order ' + M.orderRef(order.id) + (M.isPickup(order) ? ' (pickup)' : '') + '. A purchase, not a donation.',
        reference_id: order.id,   // the webhook finds the order from this
      });
      result = r.ok ? { payment: r.json.payment || {} } : { error: r };
    }
  } catch (err) {
    // The outcome is unknown. The order stays pending; the same key makes a retry safe, and the webhook settles it.
    console.error('merch-order: request to Square failed', err && err.message);
    return res.status(502).json({ ok: false, error: 'unknown_outcome' });
  }

  if (result.error) {
    const message = pay.donorError(result.error.errors, 'card');
    console.error('merch-order: Square refused', result.error.status, JSON.stringify(result.error.errors.map((e) => ({ category: e.category, code: e.code }))));
    if (result.error.status >= 500) return res.status(502).json({ ok: false, error: 'unknown_outcome' });
    // A definite refusal: nothing was charged, so the pending order is removed and a new attempt starts clean.
    await sb('DELETE', 'merch_orders?id=eq.' + order.id + '&status=eq.pending&square_payment_id=is.null', null, 'return=minimal').catch(() => {});
    if (message) return res.status(402).json({ ok: false, error: 'card_declined', message });
    return res.status(502).json({ ok: false, error: 'payment_failed' });
  }

  // 6. The money has moved. A database or email problem from here on is NOT a failed payment: log it, and the
  //    webhook completes the record from the payment's reference_id.
  let recorded = true, now = order;
  try {
    now = await M.applyPayment(sb, order, result.payment);
    if (now.status === 'paid') await M.notifyOnce(sb, send, now);
  } catch (err) {
    recorded = false;
    console.error('merch-order: PAID BUT NOT RECORDED. order=' + M.orderRef(order.id) + ' ' + (err && err.message));
  }
  const paid = String(result.payment.status || '').toUpperCase() === 'COMPLETED';
  return res.status(200).json({ ok: true, status: paid ? 'paid' : 'pending', orderRef: M.orderRef(order.id), totalCents: order.total_cents, email: order.email, recorded });
}

module.exports = handler;
module.exports._test = { _setSend: (fn) => { sendFn = fn; }, MESSAGES };
