/**
 * POST /api/donor-cards   { action: 'list' | 'save' | 'remove', ... }
 * Header: Authorization: Bearer <the signed-in person's Supabase access token>
 *
 * Saved payment methods for signed-in donors (lane AF). Square holds every card (Cards API, "card on file");
 * this site keeps only a pointer and the display facts (db/saved-cards.sql: brand, last four, expiry).
 *
 *   list     { }                                  the member's cards: [{ id, brand, last4, exp_month, exp_year, expired, label }]
 *   save     { token, verificationToken?, idempotencyKey }   store a new card from a Web Payments SDK card token
 *   remove   { id, confirm? }                     disable the card at Square, then mark the row
 *
 * Who may do what (never trust the browser):
 *   - The token is checked with Supabase Auth on EVERY call, and the email must be CONFIRMED.
 *   - A card belongs to a member only if the Square customer it is stored under has that member's email
 *     (re-read from Square on every use, compared exactly, case-insensitively), and no other member's row claims it.
 *     A card id from the browser is never used until that check passes.
 *   - Guests (no or invalid token) get 401 and nothing else.
 *
 * Square calls (Cards API, version from SQUARE_API_VERSION; fields marked VERIFY were not seen in a live response):
 *   POST /v2/customers/search        find the member's customer by exact email
 *   POST /v2/customers               make one if there is none
 *   GET  /v2/cards?customer_id=...   list the customer's cards (also the cards the monthly gift stored)
 *   GET  /v2/cards/{id}              ownership re-check
 *   POST /v2/cards                   save a card from a card token (source_id = cnon:...) or from a payment (source_id = payment id)
 *   POST /v2/cards/{id}/disable      remove
 *   POST /v2/subscriptions/search    is this card paying a monthly gift? (warn before removing)
 *
 * square-pay.js uses `lib` below for the saved-card charge path.
 * Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_SECRET_KEY), SQUARE_ACCESS_TOKEN, SQUARE_LOCATION_ID,
 *      SQUARE_ENVIRONMENT, SQUARE_API_VERSION.
 */
'use strict';
const TN = require('./training-notify.js').lib;
const PM = require('./_lib/pay-method.js');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CARD_ID = /^[A-Za-z0-9:_-]{8,120}$/;
const SOURCE_TOKEN = /^[A-Za-z0-9:_-]{8,400}$/;
const MAX_CARDS = 5;
const lower = (v) => String(v == null ? '' : v).trim().toLowerCase();
const q = encodeURIComponent;

class Refuse extends Error {
  constructor(status, code, message) { super(code); this.status = status; this.code = code; this.donorMessage = message; }
}

const dbKey = () => process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;
function makeCtx(extra) {
  return TN.makeCtx(Object.assign({}, process.env, { SUPABASE_SERVICE_ROLE_KEY: dbKey() }), extra);
}
const squareConfigured = () => ['SQUARE_ACCESS_TOKEN', 'SQUARE_LOCATION_ID', 'SQUARE_ENVIRONMENT', 'SQUARE_API_VERSION'].every((k) => process.env[k]);

/** Square REST call. Never throws on an HTTP error; a network failure rejects. */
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

/** The signed-in member, or a Refuse. Needs a valid token and a confirmed email. */
async function verifyMember(ctx, token) {
  if (!token || token.length > 4096) throw new Refuse(401, 'not_signed_in');
  const user = await ctx.db.authUser(token);
  if (!user || !UUID.test(String(user.id)) || !user.email) throw new Refuse(401, 'not_signed_in');
  if (!user.email_confirmed_at) throw new Refuse(403, 'email_not_confirmed');
  const meta = user.user_metadata || {};
  return { id: String(user.id).toLowerCase(), email: lower(user.email), name: typeof meta.full_name === 'string' ? meta.full_name.trim().slice(0, 120) : '' };
}
const bearerOf = (req) => String((req && req.headers && (req.headers.authorization || req.headers.Authorization)) || '').replace(/^Bearer\s+/i, '').trim();

/**
 * Every Square customer whose email is EXACTLY the member's. Two sources, both re-checked here (neither is trusted to be exact):
 * Square's search, and the customers this member's own saved-card rows already name (Square's search can lag a moment
 * behind a customer that was just made, which would otherwise hide a card saved a second ago).
 */
async function customersFor(email, ctx, me) {
  const r = await square('POST', '/v2/customers/search', { query: { filter: { email_address: { exact: email } } }, limit: 10 });
  if (!r.ok) throw new Refuse(502, 'square_failed');
  const out = (r.json.customers || []).filter((c) => c && c.id && lower(c.email_address) === email);
  if (ctx && me) {
    let ids = [];
    try { ids = (await ctx.db.rest('member_payment_methods?select=square_customer_id&profile_id=eq.' + q(me.id))).map((x) => x.square_customer_id); } catch (e) { /* table not applied yet */ }
    for (const id of Array.from(new Set(ids))) {
      if (out.some((c) => c.id === id) || !CARD_ID.test(String(id))) continue;
      const g = await square('GET', '/v2/customers/' + q(id));
      if (g.ok && g.json.customer && lower(g.json.customer.email_address) === email) out.push(g.json.customer);
    }
  }
  return out;
}

/** The member's Square customer: the oldest exact-email match, or a new one. */
async function ensureCustomer(me, ctx) {
  const found = await customersFor(me.email, ctx, me);
  if (found[0]) return found[0].id;
  const parts = me.name.split(/\s+/).filter(Boolean);
  const made = await square('POST', '/v2/customers', {
    idempotency_key: 'jdf-m-' + me.id,   // 42 characters; Square allows 45
    given_name: parts[0] || undefined, family_name: parts.slice(1).join(' ') || undefined, email_address: me.email,
  });
  if (!made.ok || !made.json.customer) throw new Refuse(502, 'square_failed');
  return made.json.customer.id;
}

const expired = (c, now) => {
  const y = Number(c.exp_year), m = Number(c.exp_month), d = now || new Date();
  return !!(y && m) && (y < d.getUTCFullYear() || (y === d.getUTCFullYear() && m < d.getUTCMonth() + 1));
};
/** A Square card object as the browser may see it. No customer id, no fingerprint, no billing address. */
function view(c, now) {
  const brand = PM.brandName(c.card_brand);
  const last4 = /^\d{4}$/.test(String(c.last_4 || '')) ? String(c.last_4) : '';
  const out = { id: c.id, brand, last4, exp_month: Number(c.exp_month) || null, exp_year: Number(c.exp_year) || null };
  out.expired = expired(out, now);
  out.label = (brand || 'Card') + (last4 ? ' ending ' + last4 : '');
  return out;
}

/** Remember the card (pointer plus display facts only). Best effort: the table may not be applied yet. */
async function recordCard(ctx, me, customerId, c) {
  try {
    const rows = await ctx.db.rest('member_payment_methods?select=id,profile_id&square_card_id=eq.' + q(c.id));
    const facts = { brand: PM.brandName(c.card_brand) || null, last4: /^\d{4}$/.test(String(c.last_4 || '')) ? String(c.last_4) : null, exp_month: Number(c.exp_month) || null, exp_year: Number(c.exp_year) || null };
    if (rows[0]) {
      if (rows[0].profile_id !== me.id) return false;
      await ctx.db.rest('member_payment_methods?id=eq.' + rows[0].id, { method: 'PATCH', body: Object.assign({ disabled_at: null }, facts), prefer: 'return=minimal' });
      return true;
    }
    await ctx.db.rest('member_payment_methods', { method: 'POST', body: Object.assign({ profile_id: me.id, square_customer_id: customerId, square_card_id: c.id }, facts), prefer: 'return=minimal' });
    return true;
  } catch (e) {
    console.error('donor-cards: could not record a card', String(e && e.message).slice(0, 40));
    return true;   // the card is still the member's (Square is the source of truth); only the pointer row is missing
  }
}

/** True when ANOTHER member's row already claims this card. */
async function claimedByOther(ctx, me, cardId) {
  try {
    const rows = await ctx.db.rest('member_payment_methods?select=profile_id&square_card_id=eq.' + q(cardId));
    return !!(rows[0] && rows[0].profile_id !== me.id);
  } catch (e) { return false; }   // table not applied yet: Square's customer email is still checked
}

/**
 * The ownership check. Returns { customerId, card } (card = Square's card object) for an ENABLED card that belongs to
 * this member, or throws Refuse (404 card_not_found; 409 card_expired). Always re-reads Square.
 * `allowDisabled`: for remove, so a half-finished removal can be completed.
 */
async function ownedCard(ctx, me, cardId, opts) {
  if (!CARD_ID.test(String(cardId || ''))) throw new Refuse(404, 'card_not_found');
  const r = await square('GET', '/v2/cards/' + q(cardId));
  if (r.status === 404 || (r.status === 400 && !r.json.card)) throw new Refuse(404, 'card_not_found');
  if (!r.ok || !r.json.card) throw new Refuse(502, 'square_failed');
  const card = r.json.card;
  if (card.id !== cardId || !card.customer_id) throw new Refuse(404, 'card_not_found');
  if (card.enabled === false && !(opts && opts.allowDisabled)) throw new Refuse(404, 'card_not_found');
  const cu = await square('GET', '/v2/customers/' + q(card.customer_id));
  if (cu.status === 404) throw new Refuse(404, 'card_not_found');
  if (!cu.ok || !cu.json.customer) throw new Refuse(502, 'square_failed');
  if (lower(cu.json.customer.email_address) !== me.email) throw new Refuse(404, 'card_not_found');   // same answer as "no such card"
  if (await claimedByOther(ctx, me, cardId)) throw new Refuse(404, 'card_not_found');
  if (expired(card.exp_year ? { exp_year: card.exp_year, exp_month: card.exp_month } : {}) && !(opts && opts.allowExpired)) {
    throw new Refuse(409, 'card_expired', 'That card has expired. Please use another card.');
  }
  return { customerId: card.customer_id, card };
}

/** Enabled cards across the member's exact-email customers, newest first; the rows are brought in line with Square. */
async function listCards(ctx, me) {
  const customers = await customersFor(me.email, ctx, me);
  const cards = [];
  for (const cu of customers) {
    const r = await square('GET', '/v2/cards?customer_id=' + q(cu.id));   // disabled cards are left out unless include_disabled=true
    if (!r.ok) throw new Refuse(502, 'square_failed');
    for (const c of r.json.cards || []) if (c && c.id && c.enabled !== false && !cards.some((x) => x.c.id === c.id)) cards.push({ c, customerId: cu.id });
  }
  const mine = [];
  for (const x of cards) if (await recordCard(ctx, me, x.customerId, x.c)) mine.push(x.c);
  // A row marked enabled whose card Square no longer lists (disabled in the Square dashboard) is closed.
  try {
    const rows = await ctx.db.rest('member_payment_methods?select=square_card_id&disabled_at=is.null&profile_id=eq.' + q(me.id));
    const live = new Set(mine.map((c) => c.id));
    for (const row of rows) if (!live.has(row.square_card_id) && customers.length) {
      await ctx.db.rest('member_payment_methods?square_card_id=eq.' + q(row.square_card_id) + '&profile_id=eq.' + q(me.id), { method: 'PATCH', body: { disabled_at: new Date().toISOString() }, prefer: 'return=minimal' });
    }
  } catch (e) { /* table not applied yet */ }
  mine.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
  return mine.map((c) => view(c));
}

function cardError(r) {
  const decline = require('./square-pay.js')._test.donorError;
  return decline(r.errors, 'card') || null;
}

/** save: a card token (never a card number) becomes a card on file under the member's customer. */
async function saveCard(ctx, me, body) {
  const token = typeof body.token === 'string' ? body.token.trim() : '';
  const key = typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '';
  const vt = typeof body.verificationToken === 'string' && body.verificationToken.trim() ? body.verificationToken.trim().slice(0, 400) : undefined;
  if (!SOURCE_TOKEN.test(token) || /^(bauth|bnon):/.test(token) || !UUID.test(key)) throw new Refuse(422, 'invalid_fields', 'Please check the card details and try again.');
  const existing = await listCards(ctx, me).catch(() => []);
  if (existing.length >= MAX_CARDS) throw new Refuse(409, 'too_many_cards', 'You can keep up to ' + MAX_CARDS + ' cards. Remove one first.');
  const customerId = await ensureCustomer(me, ctx);
  const r = await square('POST', '/v2/cards', {
    idempotency_key: key, source_id: token, verification_token: vt,
    card: { customer_id: customerId, cardholder_name: me.name || undefined },
  });
  if (!r.ok || !r.json.card) {
    console.error('donor-cards: Square refused to save a card', r.status, JSON.stringify(r.errors.map((e) => ({ category: e.category, code: e.code }))));
    const m = cardError(r);
    if (m) throw new Refuse(402, 'card_declined', m);
    throw new Refuse(502, 'square_failed');
  }
  await recordCard(ctx, me, customerId, r.json.card);
  return { card: view(r.json.card) };
}

/** After a one-time gift paid with a NEW card the member chose to keep: store the card used by that payment. Never throws. */
async function saveCardFromPayment(ctx, me, customerId, payment, key) {
  const paymentId = payment && payment.id;
  try {
    // Already on file (same brand, last four and expiry)? Do not keep a second copy of it.
    const used = (payment.card_details && payment.card_details.card) || {};
    if (used.last_4) {
      const have = await listCards(ctx, me);
      if (have.some((c) => c.last4 === String(used.last_4) && c.brand === PM.brandName(used.card_brand) && (!used.exp_year || c.exp_year === Number(used.exp_year)) && (!used.exp_month || c.exp_month === Number(used.exp_month)))) return true;
    }
    const r = await square('POST', '/v2/cards', {   // source_id = a payment id: VERIFY in the sandbox (tests/af/live-sandbox.mjs)
      idempotency_key: String(key).slice(0, 40) + ':k', source_id: paymentId,
      card: { customer_id: customerId, cardholder_name: me.name || undefined },
    });
    if (!r.ok || !r.json.card) { console.error('donor-cards: could not keep the card', r.status, JSON.stringify(r.errors.map((e) => ({ code: e.code })))); return false; }
    await recordCard(ctx, me, customerId, r.json.card);
    return true;
  } catch (e) { console.error('donor-cards: could not keep the card', String(e && e.message).slice(0, 40)); return false; }
}

/** Is this card the one paying an active monthly gift? Fails closed (throws) if Square cannot say. */
async function paysMonthly(customerId, cardId) {
  const r = await square('POST', '/v2/subscriptions/search', { query: { filter: { customer_ids: [customerId] } } });
  if (!r.ok) throw new Refuse(502, 'square_failed');
  return (r.json.subscriptions || []).some((s) => s && s.card_id === cardId && /^(ACTIVE|PENDING|PAUSED)$/i.test(String(s.status || '')));
}

/** remove: disable at Square first, then mark the row. */
async function removeCard(ctx, me, body) {
  const { customerId, card } = await ownedCard(ctx, me, body.id, { allowDisabled: true, allowExpired: true });
  if (card.enabled !== false) {
    if (!body.confirm && await paysMonthly(customerId, card.id)) {
      throw new Refuse(409, 'card_pays_monthly', 'This card pays your monthly gift. If you remove it, your next monthly payment will fail until you add another card. Remove it anyway?');
    }
    const r = await square('POST', '/v2/cards/' + q(card.id) + '/disable', {});
    if (!r.ok) { console.error('donor-cards: Square refused to disable a card', r.status); throw new Refuse(502, 'square_failed'); }
  }
  try {
    await ctx.db.rest('member_payment_methods?square_card_id=eq.' + q(card.id) + '&profile_id=eq.' + q(me.id), { method: 'PATCH', body: { disabled_at: new Date().toISOString() }, prefer: 'return=minimal' });
  } catch (e) { console.error('donor-cards: card disabled at Square but the row was not marked', String(e && e.message).slice(0, 40)); }
  return { removed: true };
}

async function handler(req, res, opts) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).json({ ok: false, error: 'method_not_allowed' }); }
  if (!process.env.SUPABASE_URL || !dbKey() || !squareConfigured()) return res.status(503).json({ ok: false, error: 'not_configured' });
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = null; } }
  if (!body || typeof body !== 'object' || Array.isArray(body)) body = {};
  const ctx = makeCtx(opts && opts.ctx);
  try {
    const me = await verifyMember(ctx, bearerOf(req));
    const action = String(body.action || 'list');
    let out;
    if (action === 'list') out = { cards: await listCards(ctx, me) };
    else if (action === 'save') out = await saveCard(ctx, me, body);
    else if (action === 'remove') out = await removeCard(ctx, me, body);
    else return res.status(400).json({ ok: false, error: 'unknown_action' });
    return res.status(200).json(Object.assign({ ok: true }, out));
  } catch (err) {
    if (err instanceof Refuse) return res.status(err.status).json({ ok: false, error: err.code, message: err.donorMessage });
    console.error('donor-cards failed', String((err && err.message) || '').slice(0, 60));
    return res.status(502).json({ ok: false, error: 'failed' });
  }
}

module.exports = handler;
module.exports.lib = { Refuse, makeCtx, square, verifyMember, bearerOf, customersFor, ensureCustomer, ownedCard, listCards, saveCard, saveCardFromPayment, removeCard, paysMonthly, view, expired, recordCard, CARD_ID };
