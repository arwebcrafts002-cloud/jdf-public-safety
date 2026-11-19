/**
 * POST /api/square-pay   Charges a card token from the embedded Square card form (js/square-pay.js).
 * GET  /api/square-pay?t=TOKEN   Status of one gift, for thank-you.html. TOKEN is the unguessable
 *                                receipt token that /api/intake made. It shows only that donor's own gift.
 *
 * Tested against the Square SANDBOX (see docs/lanes/A-REPORT.md for exactly what was and was not proven).
 * Zero npm dependencies: plain fetch against the Square REST API.
 *
 * POST body (JSON):
 *   token           one-time card token from the browser (never a card number)
 *   intentId        id returned by /api/intake. The amount, frequency, fund and donor details are read
 *                   from that stored row, NOT from this request. A browser cannot change what is charged.
 *   verificationToken  SCA token from payments.verifyBuyer() in the browser (js/square-pay.js). Sent to Square with
 *                   the payment (one-time) or the saved card (monthly) so 3-D Secure challenges are honored.
 *   idempotencyKey  UUID made by the browser once per attempt. A retry with the same key cannot charge twice.
 *   amount          optional, dollars. Only checked: if it differs from the stored intent the request is refused.
 *   savedCardId     (lane AF) INSTEAD of token: pay with a card the signed-in donor saved. Needs the donor's Supabase
 *                   token in Authorization; a guest gets 401. The card must be an enabled card stored under a Square
 *                   customer whose email is the signed-in, confirmed email AND the gift's email (api/donor-cards.js
 *                   ownedCard). Amount, fee and idempotency work exactly as for a new card.
 *   saveCard        (lane AF) true with a new card token on a one-time gift: after the payment succeeds, keep the card on
 *                   file for this signed-in donor. Ignored (card not kept) for guests, bank, wallets and monthly gifts
 *                   (a monthly gift always stores its card on file, and that card appears in the donor's saved cards).
 *
 * Flow, one-time: order (line item "Donation: <fund>") -> payment against that order -> record the
 *   donation as status 'pending'. Only the Square webhook (api/square-webhook.js) moves it to
 *   'completed' (paid), sends the receipt, alerts staff and assigns a Founders seat.
 * Flow, monthly: customer -> card on file -> a static-price plan variation for exactly this amount
 *   (created once per amount, cached in square_plan_variations) -> subscription. Square bills the
 *   first month at once; the webhook records that payment like any other.
 *
 * Environment variables:
 *   SQUARE_ACCESS_TOKEN, SQUARE_LOCATION_ID, SQUARE_ENVIRONMENT ('sandbox'|'production'), SQUARE_API_VERSION
 *   SQUARE_SUBSCRIPTION_PLAN_ID   optional; reuse an existing plan for the monthly variations
 *   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (SUPABASE_SECRET_KEY also accepted)
 *
 * What goes back to the browser: ok, token (thank-you handle), status, frequency, intentId. Never a raw
 * Square error, never card details.
 */
const catalogLib = require('./donation-settings.js');
const fees = require('./_lib/fees.js');
const cards = require('./donor-cards.js');   // lane AF: saved cards (signed-in donors only). Ownership is checked there.

// QA H2/M3: browser-only JSON endpoint. Cross-site form posts (text/plain, urlencoded, multipart) are refused, and
// an Origin that is not one of our sites is refused. A real browser always sends Origin on a POST; on Vercel a
// missing Origin or Content-Type is therefore refused too. Off Vercel (local tests) both may be absent.
const ALLOWED_ORIGINS = ['https://www.lajdf.com', 'https://lajdf.com', 'https://jdf-preview.vercel.app'];
const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
function requestGuard(req) {
  const h = (req && req.headers) || {};
  const strict = !!process.env.VERCEL || process.env.REQUIRE_ORIGIN === '1';
  const origin = h.origin;
  if (origin ? !(ALLOWED_ORIGINS.includes(origin) || LOCAL_ORIGIN.test(origin)) : strict) return { status: 403, error: 'bad_origin' };
  const ct = String(h['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (ct ? ct !== 'application/json' : (strict || !req.body || typeof req.body !== 'object' || Buffer.isBuffer(req.body))) return { status: 415, error: 'json_only' };
  return null;
}

const sbHeaders = (key, bearer) => Object.assign(
  { apikey: key },
  bearer ? { Authorization: 'Bearer ' + bearer } : (String(key).startsWith('sb_') ? {} : { Authorization: 'Bearer ' + key })
);
const dbKey = () => process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TOKEN_RE = /^[A-Za-z0-9_-]{20,64}$/;
const lower = (v) => String(v == null ? '' : v).trim().toLowerCase();
const clean = (v, max = 200) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);

function squareBase() {
  return process.env.SQUARE_ENVIRONMENT === 'sandbox' ? 'https://connect.squareupsandbox.com' : 'https://connect.squareup.com';
}

async function square(method, path, body) {
  const res = await fetch(squareBase() + path, {
    method,
    headers: {
      Authorization: 'Bearer ' + process.env.SQUARE_ACCESS_TOKEN,
      'Square-Version': process.env.SQUARE_API_VERSION,
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = {};
  try { json = await res.json(); } catch (e) { /* empty or non-JSON body */ }
  return { ok: res.ok, status: res.status, json, errors: json.errors || [] };
}

// Turn Square's error list into something safe to show a donor. Returns null when the error is not a
// card problem (then the caller says "we could not complete the payment", never Square's own text).
const DECLINE_CODES = [
  'CARD_DECLINED', 'GENERIC_DECLINE', 'CVV_FAILURE', 'ADDRESS_VERIFICATION_FAILURE', 'INVALID_EXPIRATION',
  'CARD_EXPIRED', 'INSUFFICIENT_FUNDS', 'TRANSACTION_LIMIT', 'CARD_NOT_SUPPORTED', 'INVALID_CARD', 'INVALID_CARD_DATA',
  'CARD_TOKEN_EXPIRED', 'CARD_TOKEN_USED', 'PAN_FAILURE', 'CARD_DECLINED_VERIFICATION_REQUIRED', 'CARD_DECLINED_CALL_ISSUER',
  'PAYMENT_LIMIT_EXCEEDED', 'INVALID_POSTAL_CODE', 'BAD_EXPIRATION',
  // bank transfer (ACH) refusals
  'ACCOUNT_UNUSABLE', 'INVALID_ACCOUNT', 'BUYER_REFUSED_PAYMENT',
];
function donorError(errors, method) {
  const e = (errors && errors[0]) || {};
  const declined = e.category === 'PAYMENT_METHOD_ERROR' || DECLINE_CODES.includes(e.code);
  if (!declined) return null;
  const messages = {
    CVV_FAILURE: 'The security code did not match. Please check it and try again.',
    ADDRESS_VERIFICATION_FAILURE: 'The ZIP code did not match the card. Please check it and try again.',
    INVALID_POSTAL_CODE: 'The ZIP code did not match the card. Please check it and try again.',
    INVALID_EXPIRATION: 'The expiry date is not valid. Please check it and try again.',
    BAD_EXPIRATION: 'The expiry date is not valid. Please check it and try again.',
    CARD_EXPIRED: 'That card has expired. Please use another card.',
    INSUFFICIENT_FUNDS: 'The card was declined for insufficient funds. Please use another card.',
    CARD_NOT_SUPPORTED: 'That card type is not supported. Please use another card.',
  };
  if (method === 'ach') {
    const bank = {
      INSUFFICIENT_FUNDS: 'The bank account does not have enough funds. Please use another account or a card.',
      ACCOUNT_UNUSABLE: 'That bank account cannot be used for this payment. Please use another account or a card.',
      INVALID_ACCOUNT: 'That bank account could not be verified. Please use another account or a card.',
      BUYER_REFUSED_PAYMENT: 'The bank transfer was not authorized. Please try again or use a card.',
    };
    return bank[e.code] || 'The bank transfer was declined. Please try another account or use a card.';
  }
  return messages[e.code] || 'Your card was declined. Please try another card or contact your bank.';
}

// ---------- Supabase (service key; server only) ----------------------------
async function sb(method, path, body, prefer) {
  const res = await fetch(process.env.SUPABASE_URL + '/rest/v1/' + path, {
    method,
    headers: { ...sbHeaders(dbKey()), 'Content-Type': 'application/json', Prefer: prefer || 'return=representation' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error('db ' + res.status + ': ' + (await res.text()));
  const text = await res.text();
  return text ? JSON.parse(text) : [];
}

async function upsertDonor(d, squareCustomerId) {
  const row = { email: d.email, first_name: d.first_name, last_name: d.last_name, phone: d.phone };
  if (squareCustomerId) row.square_customer_id = squareCustomerId;
  Object.keys(row).forEach((k) => (row[k] === undefined || row[k] === null) && delete row[k]);
  const rows = await sb('POST', 'donors?on_conflict=email', row, 'resolution=merge-duplicates,return=representation');
  return rows[0] && rows[0].id;
}

// Level and thank-you-item columns copied from the intent onto the donation (same names in both tables).
// Lane campaign: ambassador_id (db/ambassadors.sql) is copied too. It is on the intent only when /api/ambassadors credited
// the gift to an APPROVED ambassador by slug; a null or missing value is never sent, so this works before that SQL is applied.
const COPY = ['tier', 'merch_opt_out', 'shirt_size', 'ship_name', 'ship_address1', 'ship_address2', 'ship_city', 'ship_state', 'ship_postal', 'wall_display_name', 'ambassador_id'];
const copyFrom = (intent) => {
  const o = {};
  COPY.forEach((k) => { if (intent[k] !== undefined && intent[k] !== null) o[k] = intent[k]; });
  return o;
};

/**
 * What is charged. The gift is the stored intent's amount_cents; the fee is recomputed here from the gift and the
 * real token type, and only if the intent says the donor ticked "cover the fee". Nothing the browser sends is used.
 * Returns { gift, fee, total, method }.
 */
function priceOf(intent, token) {
  const gift = Number(intent.amount_cents);
  const method = fees.methodOfToken(token);
  const fee = intent.fee_covered === true ? fees.feeFor(method, gift) : 0;
  return { gift, fee, total: gift + fee, method };
}

const fundLabel = (cat, slug) => {
  const f = cat.funds.find((x) => x.slug === slug);
  return f ? f.label : 'Where it is needed most';
};

// ---------- One-time gift ---------------------------------------------------
async function payOnce(input) {
  const { intent, cents, key, cat } = input;   // cents = the TOTAL to charge (gift + fee when covered)
  const label = fundLabel(cat, intent.fund || 'general');
  // The fund shows on the Square payment as the order's line item name and in the payment note.
  const order = await square('POST', '/v2/orders', {
    idempotency_key: key + ':o',
    order: {
      location_id: process.env.SQUARE_LOCATION_ID,
      reference_id: intent.id,
      line_items: [{ name: 'Donation: ' + label, quantity: '1', base_price_money: { amount: cents, currency: 'USD' } }],
    },
  });
  if (!order.ok) return { error: order };
  const orderId = order.json.order && order.json.order.id;

  const r = await square('POST', '/v2/payments', {
    source_id: input.token,
    idempotency_key: key,                              // Square limit: 45 characters; a UUID is 36
    amount_money: { amount: cents, currency: 'USD' },
    location_id: process.env.SQUARE_LOCATION_ID,
    order_id: orderId,
    autocomplete: true,
    verification_token: input.verificationToken || undefined,   // QA H2: SCA / buyer verification
    customer_id: input.customerId || undefined,        // lane AF: required for a saved card, and for keeping the new card
    buyer_email_address: intent.email,
    note: 'JDF website donation. Fund: ' + label,
    reference_id: intent.id,                           // the webhook finds the intent from this (max 40 chars; a UUID is 36)
  });
  if (!r.ok) return { error: r };
  return { payment: r.json.payment || {} };
}

// ---------- Monthly gift ----------------------------------------------------
async function findOrCreateCustomer(intent, key) {
  const found = await square('POST', '/v2/customers/search', {
    query: { filter: { email_address: { exact: intent.email } } }, limit: 1,
  });
  if (found.ok && found.json.customers && found.json.customers[0]) return { id: found.json.customers[0].id };
  const made = await square('POST', '/v2/customers', {
    idempotency_key: key + ':c',
    given_name: intent.first_name, family_name: intent.last_name, email_address: intent.email,
    // Phone is left out on purpose: Square rejects the whole request if the format is not valid.
  });
  if (!made.ok) return { error: made };
  return { id: made.json.customer.id };
}

/**
 * Monthly approach (chosen, and why): ONE plan ("JDF Monthly Giving") and one STATIC-price plan variation
 * per distinct amount, created the first time that amount is used and remembered in square_plan_variations.
 * The price lives in the variation itself, so what Square bills is the catalog price, with no reliance on
 * how price_override_money is honored. Square's catalog upsert is idempotent per key, so two donors choosing
 * a new amount at the same moment get the same variation.
 */
async function ensureVariation(cents) {
  try {
    const rows = await sb('GET', 'square_plan_variations?select=variation_id&amount_cents=eq.' + cents);
    if (rows[0]) return { id: rows[0].variation_id };
  } catch (e) { /* table not created yet: fall through, the idempotent upsert below is still correct */ }

  let planId = process.env.SQUARE_SUBSCRIPTION_PLAN_ID;
  if (!planId) {
    try {
      const any = await sb('GET', 'square_plan_variations?select=plan_id&limit=1');
      planId = any[0] && any[0].plan_id;
    } catch (e) { /* ignore */ }
  }
  if (!planId) {
    const plan = await square('POST', '/v2/catalog/object', {
      idempotency_key: 'jdf-monthly-plan-v1',
      object: { type: 'SUBSCRIPTION_PLAN', id: '#plan', subscription_plan_data: { name: 'JDF Monthly Giving' } },
    });
    if (!plan.ok) return { error: plan };
    planId = plan.json.catalog_object.id;
  }
  const label = '$' + (cents / 100).toLocaleString('en-US', { minimumFractionDigits: cents % 100 ? 2 : 0 });
  const v = await square('POST', '/v2/catalog/object', {
    idempotency_key: 'jdf-monthly-var-' + cents,
    object: {
      type: 'SUBSCRIPTION_PLAN_VARIATION', id: '#variation',
      subscription_plan_variation_data: {
        name: 'Monthly gift ' + label, subscription_plan_id: planId,
        phases: [{ cadence: 'MONTHLY', ordinal: 0, pricing: { type: 'STATIC', price: { amount: cents, currency: 'USD' } } }],
      },
    },
  });
  if (!v.ok) return { error: v };
  const id = v.json.catalog_object.id;
  try {
    await sb('POST', 'square_plan_variations', { amount_cents: cents, plan_id: planId, variation_id: id }, 'resolution=ignore-duplicates,return=minimal');
  } catch (e) { console.error('square-pay: could not cache plan variation', String(e.message).slice(0, 60)); }
  return { id };
}

async function payMonthly(input) {
  const { intent, cents, key } = input;
  let customer, card;
  if (input.saved) {
    // Lane AF: a card the signed-in donor already saved (ownership was checked): no new card, the subscription uses it.
    customer = { id: input.saved.customerId };
    card = { json: { card: { id: input.saved.cardId } } };
  } else {
    customer = await findOrCreateCustomer(intent, key);
    if (customer.error) return { error: customer.error };

    // A card token works once. For monthly it is spent on saving the card; the subscription then charges
    // the saved card. Do not also call /v2/payments.
    card = await square('POST', '/v2/cards', {
      idempotency_key: key + ':k',
      source_id: input.token,
      verification_token: input.verificationToken || undefined,
      card: { customer_id: customer.id, cardholder_name: [intent.first_name, intent.last_name].filter(Boolean).join(' ') || undefined },
    });
    if (!card.ok) return { error: card };
  }

  const variation = await ensureVariation(cents);
  if (variation.error) return { error: variation.error };

  const sub = await square('POST', '/v2/subscriptions', {
    idempotency_key: key + ':s',
    location_id: process.env.SQUARE_LOCATION_ID,
    plan_variation_id: variation.id,
    customer_id: customer.id,
    card_id: card.json.card.id,
    timezone: 'America/Los_Angeles',
  });
  if (!sub.ok) return { error: sub };
  return { subscription: sub.json.subscription || {}, customerId: customer.id };
}

// ---------- GET: status for the thank-you page ------------------------------
async function status(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const t = String((req.query && req.query.t) || '');
  if (!TOKEN_RE.test(t)) return res.status(404).json({ ok: false, error: 'not_found' });
  try {
    const q = (cols) => sb('GET', 'donation_intents?select=' + cols + '&public_token=eq.' + encodeURIComponent(t) + '&limit=1');
    // fee_cents and payment_method come from db/payments.sql; read without them if it is not applied yet.
    const rows = await q('id,amount_cents,fee_cents,frequency,fund,matched_donation,matched_subscription').catch(() => q('id,amount_cents,frequency,fund,matched_donation,matched_subscription'));
    const it = rows[0];
    if (!it) return res.status(404).json({ ok: false, error: 'not_found' });
    const cat = await catalogLib.loadCatalog().catch(() => ({ funds: catalogLib.DEFAULTS.funds }));
    const out = { ok: true, amount: (it.amount_cents + (Number(it.fee_cents) || 0)) / 100, feeCents: Number(it.fee_cents) || 0, method: 'card', frequency: it.frequency, fund: fundLabel(cat, it.fund), status: 'not_paid', founderNumber: null, receiptSent: false };
    let don = null;
    if (it.matched_donation) {
      don = (await sb('GET', 'donations?select=status,founder_number,receipt_sent_at,payment_method&id=eq.' + it.matched_donation).catch(() => sb('GET', 'donations?select=status,founder_number,receipt_sent_at&id=eq.' + it.matched_donation)))[0];
    } else if (it.matched_subscription) {
      out.status = 'pending';
      don = (await sb('GET', 'donations?select=status,receipt_sent_at&subscription_id=eq.' + it.matched_subscription + '&order=paid_at.asc&limit=1'))[0];
    }
    if (don) {
      out.status = don.status === 'completed' ? 'paid' : (['refunded', 'partially_refunded'].includes(don.status) ? 'refunded' : (['failed', 'canceled'].includes(don.status) ? 'failed' : 'pending'));
      out.founderNumber = don.founder_number || null;
      out.receiptSent = !!don.receipt_sent_at;
      if (don.payment_method) out.method = don.payment_method;
    }
    return res.status(200).json(out);
  } catch (err) {
    console.error('square-pay status failed', String(err && err.message).slice(0, 60));
    return res.status(500).json({ ok: false });
  }
}

// ---------- Handler ---------------------------------------------------------
async function handler(req, res) {
  const env = process.env;
  if (req.method === 'GET') {
    if (!env.SUPABASE_URL || !dbKey()) return res.status(503).json({ ok: false, error: 'not_configured' });
    return status(req, res);
  }
  if (req.method !== 'POST') { res.setHeader('Allow', 'GET, POST'); return res.status(405).json({ ok: false, error: 'method_not_allowed' }); }

  const blocked = requestGuard(req);
  if (blocked) return res.status(blocked.status).json({ ok: false, error: blocked.error });

  const needed = ['SQUARE_ACCESS_TOKEN', 'SQUARE_LOCATION_ID', 'SQUARE_ENVIRONMENT', 'SQUARE_API_VERSION', 'SUPABASE_URL'];
  if (needed.some((k) => !env[k]) || !dbKey()) return res.status(503).json({ ok: false, error: 'not_configured' });

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = null; } }
  if (!body || typeof body !== 'object') return res.status(400).json({ ok: false, error: 'bad_json' });

  const savedCardId = clean(body.savedCardId, 120);
  const token = savedCardId || clean(body.token, 400);   // a saved card id works as the source in place of a card token
  const key = clean(body.idempotencyKey, 36);
  const verificationToken = clean(body.verificationToken, 400);
  const intentId = clean(body.intentId, 36);
  if (!token || !key || !UUID.test(key) || !intentId || !UUID.test(intentId)) {
    return res.status(422).json({ ok: false, error: 'invalid_fields', message: 'Please check your details and try again.' });
  }

  // Lane AF: a saved card is for a signed-in donor only. The Supabase token is checked here, before anything is read or charged.
  const cardCtx = cards.lib.makeCtx();
  let member = null;
  if (savedCardId) {
    try { member = await cards.lib.verifyMember(cardCtx, cards.lib.bearerOf(req)); }
    catch (err) {
      if (err instanceof cards.lib.Refuse) return res.status(err.status).json({ ok: false, error: err.code, message: 'Please sign in to give with a saved card.' });
      console.error('square-pay: could not check the sign-in', String(err && err.message).slice(0, 60));
      return res.status(502).json({ ok: false, error: 'payment_failed' });
    }
    if (!cards.lib.CARD_ID.test(savedCardId)) return res.status(422).json({ ok: false, error: 'invalid_fields', message: 'That saved card could not be used. Please choose another card.' });
  }

  // 1. What is being given comes from the stored, already validated intent. Never from this request.
  let intent, cat;
  try {
    intent = (await sb('GET', 'donation_intents?select=*&id=eq.' + intentId))[0];
    cat = await catalogLib.loadCatalog();
  } catch (err) {
    console.error('square-pay: could not read the intent', String(err.message).slice(0, 80));
    return res.status(502).json({ ok: false, error: 'storage_failed' });
  }
  if (!intent) return res.status(422).json({ ok: false, error: 'invalid_fields', message: 'We could not find your gift details. Please go back and start again.' });
  const gift = Number(intent.amount_cents);
  const frequency = intent.frequency === 'monthly' ? 'monthly' : 'once';
  if (!Number.isInteger(gift) || gift < cat.settings.min_cents || gift > cat.settings.max_cents) {
    return res.status(422).json({ ok: false, error: 'invalid_fields', message: 'Online gifts can be between $' + cat.settings.min_cents / 100 + ' and $' + (cat.settings.max_cents / 100).toLocaleString('en-US') + '. For a larger gift, please call (213) 260-0061.' });
  }
  const price = priceOf(intent, token);
  const cents = price.total;
  // Bank transfers cannot back a Square subscription (Subscriptions API: cards on file only).
  if (price.method === 'ach' && frequency === 'monthly') {
    return res.status(422).json({ ok: false, error: 'invalid_fields', message: 'Monthly gifts are by card only. Please choose a card, or give once by bank transfer.' });
  }
  if (body.amount !== undefined && body.amount !== null && Math.round(Number(body.amount) * 100) !== cents) {
    return res.status(422).json({ ok: false, error: 'invalid_fields', message: 'The amount changed. Please go back and start again.' });
  }
  if (frequency === 'monthly' && cat.settings.monthly_enabled === false) return res.status(503).json({ ok: false, error: 'not_configured' });

  const done = (extra) => res.status(200).json(Object.assign({ ok: true, frequency, token: intent.public_token || null, intentId: intent.id, status: 'pending' }, extra));

  // 2. Replay and double-submit guards: a gift already attached to this intent, or to this attempt key,
  //    is never charged again.
  try {
    if (intent.matched_donation || intent.matched_subscription) return done({ replay: true });
    const prior = await sb('GET', 'donations?select=id&idempotency_key=eq.' + key + '&limit=1');
    if (prior[0]) return done({ replay: true });
  } catch (err) { /* if the guard cannot be read, Square's own idempotency key below still prevents a second charge */ }

  const input = { token, key, cents, intent, cat, verificationToken };
  let keep = null;   // lane AF: { me, customerId } when a new card is to be kept after a successful one-time gift
  if (savedCardId) {
    // The gift must be the signed-in donor's own (the donate page forces the account email); then the card must be theirs.
    if (lower(intent.email) !== member.email) return res.status(422).json({ ok: false, error: 'invalid_fields', message: 'A saved card can only be used for a gift made with your account email. Please start again.' });
    try {
      const owned = await cards.lib.ownedCard(cardCtx, member, savedCardId);
      input.saved = { cardId: savedCardId, customerId: owned.customerId };
      input.customerId = owned.customerId;
    } catch (err) {
      if (err instanceof cards.lib.Refuse) {
        if (err.status === 502) return res.status(502).json({ ok: false, error: 'payment_failed' });   // Square could not confirm ownership: nothing was charged
        return res.status(422).json({ ok: false, error: 'invalid_fields', message: err.donorMessage || 'That saved card could not be used. Please choose another card.' });
      }
      console.error('square-pay: saved card check failed', String(err && err.message).slice(0, 60));
      return res.status(502).json({ ok: false, error: 'unknown_outcome' });
    }
  } else if (body.saveCard === true && frequency === 'once' && price.method === 'card' && !body.wallet) {
    // "Save this card for faster giving": only for a signed-in, confirmed donor giving with their own account email.
    try {
      const me = await cards.lib.verifyMember(cardCtx, cards.lib.bearerOf(req));
      if (me.email === lower(intent.email)) {
        input.customerId = await cards.lib.ensureCustomer(me, cardCtx);
        keep = { me };
      }
    } catch (err) { keep = null; input.customerId = undefined; /* not signed in, or Square could not say: the gift goes ahead and no card is kept */ }
  }
  // Keep the stored intent honest about the fee actually charged (the donor may have switched method after it was stored).
  if (intent.fee_covered === true && Number(intent.fee_cents) !== price.fee) {
    await sb('PATCH', 'donation_intents?id=eq.' + intent.id, { fee_cents: price.fee }, 'return=minimal').catch(() => {});
  }
  let result;
  try {
    result = frequency === 'monthly' ? await payMonthly(input) : await payOnce(input);
  } catch (err) {
    // Network failure talking to Square: the outcome is unknown. The browser keeps the same
    // idempotency key, so pressing the button again is safe.
    console.error('square-pay: request to Square failed', err && err.message);
    return res.status(502).json({ ok: false, error: 'unknown_outcome' });
  }

  if (result.error) {
    const message = donorError(result.error.errors, price.method);
    console.error('square-pay: Square refused', result.error.status, JSON.stringify(result.error.errors.map((e) => ({ category: e.category, code: e.code }))));
    if (message) return res.status(402).json({ ok: false, error: 'card_declined', message });
    return res.status(502).json({ ok: false, error: 'payment_failed' });
  }

  // 3. The money has moved (or the subscription exists). From here on a database problem must NOT be
  //    reported to the donor as a failed payment: log it, the webhook fills in the record.
  //    Status is written as 'pending' and never 'completed': only the webhook says a gift is paid.
  let recorded = true;
  try {
    const donorId = await upsertDonor(intent, result.customerId || (result.payment && result.payment.customer_id));
    const walletId = !savedCardId && /^(applepay|googlepay|cashapp)$/.test(String(body.wallet || '')) && price.method !== 'ach' ? body.wallet : null;   // which wallet the donor used (receipt label)
    const feeCols = { fee_covered: price.fee > 0, fee_cents: price.fee, payment_method: walletId || price.method };
    const shared = {
      donor_id: donorId, donor_email: intent.email, is_anonymous: !!intent.is_anonymous,
      dedication_type: intent.dedication_type, dedication_name: intent.dedication_name, fund: intent.fund || 'general',
    };
    if (frequency === 'once') {
      const p = result.payment;
      const mine = Object.assign({
        square_payment_id: p.id, square_order_id: p.order_id || null, amount_cents: cents, currency: 'USD', frequency: 'once',
        status: 'pending', idempotency_key: key, receipt_url: p.receipt_url || null, source: 'embedded',
        paid_at: p.created_at || new Date().toISOString(),
      }, shared, copyFrom(intent), feeCols);
      // ignore-duplicates: if the webhook got there first its row (and its status) must not be overwritten.
      // db/payments.sql adds the fee columns; if it is not applied yet the row is stored without them rather than lost.
      let rows;
      try { rows = await sb('POST', 'donations?on_conflict=square_payment_id', mine, 'resolution=ignore-duplicates,return=representation'); }
      catch (e) {
        if (!/PGRST204|42703/.test(String(e.message))) throw e;
        Object.keys(feeCols).forEach((k) => delete mine[k]);
        console.error('square-pay: fee columns missing, stored without them. Run db/payments.sql.');
        rows = await sb('POST', 'donations?on_conflict=square_payment_id', mine, 'resolution=ignore-duplicates,return=representation');
      }
      if (!rows[0]) {
        // The webhook's row exists. Fill in what only this request knows, but never touch status.
        const patch = Object.assign({ idempotency_key: key, source: 'embedded', frequency: 'once' }, shared, copyFrom(intent), feeCols);
        rows = await sb('PATCH', 'donations?square_payment_id=eq.' + encodeURIComponent(p.id), patch, 'return=representation');
      }
      if (rows[0]) await sb('PATCH', 'donation_intents?id=eq.' + intent.id, { matched_donation: rows[0].id }, 'return=minimal');
    } else {
      const s = result.subscription;
      const rows = await sb('POST', 'subscriptions?on_conflict=square_subscription_id', {
        donor_id: donorId, square_subscription_id: s.id, square_customer_id: result.customerId, amount_cents: cents,
        status: String(s.status || 'ACTIVE').toLowerCase(), is_anonymous: !!intent.is_anonymous,
        dedication_type: intent.dedication_type, dedication_name: intent.dedication_name,
        donor_email: intent.email, idempotency_key: key, fund: intent.fund || 'general', intent_id: intent.id,
        ambassador_id: intent.ambassador_id || undefined,   // lane campaign: every month of this gift credits the ambassador
      }, 'resolution=merge-duplicates,return=representation');
      if (rows[0]) await sb('PATCH', 'donation_intents?id=eq.' + intent.id, { matched_subscription: rows[0].id }, 'return=minimal');
    }
  } catch (err) {
    recorded = false;
    console.error('square-pay: PAID BUT NOT RECORDED. key=' + key + ' ' + (err && err.message));
  }

  // Lane AF: keep the new card for next time. Best effort: the gift is already paid and never reported as failed for this.
  let cardSaved = false;
  if (keep && result.payment && result.payment.id && String(result.payment.status || '').toUpperCase() === 'COMPLETED') {
    cardSaved = await cards.lib.saveCardFromPayment(cardCtx, keep.me, input.customerId, result.payment, key);
  }

  return done({ recorded, cardSaved, receiptUrl: frequency === 'once' ? (result.payment.receipt_url || null) : null });
}

module.exports = handler;
module.exports._test = { requestGuard, donorError, DECLINE_CODES, fundLabel, priceOf };
