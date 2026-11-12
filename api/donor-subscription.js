/**
 * POST /api/donor-subscription   { action: 'change_amount' | 'pause' | 'resume' | 'cancel', subscription_id, amount_cents? }
 * Header: Authorization: Bearer <the signed-in person's Supabase access token>
 *
 * Lets a monthly donor manage their own gift from "My giving" (account.html).
 *
 * Checks, on every call and in this order
 *   1. The token is valid (Supabase Auth) and the person's email is CONFIRMED.
 *   2. The subscription is one of THEIRS: the row's email, or its donor, matches the signed-in email (or an address
 *      staff merged into it). A subscription id that belongs to anybody else answers 404, the same as one that does
 *      not exist. The id the browser sends is our own row id, never trusted as a Square id.
 *   3. The action makes sense for the subscription's state.
 * Only then does it call Square, with the subscription id from OUR row.
 *
 * What each action does in Square (all on that one subscription, same customer, same saved card)
 *   change_amount  finds or creates a static-price plan variation for the new amount (the same one api/square-pay.js
 *                  uses) and schedules a SwapPlan. Square applies it from the next billing date; until then the old
 *                  amount is billed. The new amount is stored as pending_amount_cents so the webhook can match the
 *                  next payment to this subscription. Limits: donation_settings.min_cents to max_cents.
 *   pause          Square pauses billing from the next billing date.
 *   resume         resumes a paused subscription.
 *   cancel         Square cancels at the end of the period already paid for. Nothing is refunded.
 *
 * Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SQUARE_ACCESS_TOKEN, SQUARE_ENVIRONMENT, SQUARE_API_VERSION,
 *      STAFF_NOTIFY_TO (optional: staff get a short alert when a donor changes or ends a monthly gift).
 */
'use strict';
const TN = require('./training-notify.js').lib;
const G = require('./donor-giving.js').lib;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const lower = (v) => String(v == null ? '' : v).trim().toLowerCase();
const q = encodeURIComponent;
const Refuse = G.Refuse;

/* ------------------------------------------------------------------ Square */
function squareBase() {
  return lower(process.env.SQUARE_ENVIRONMENT) === 'sandbox' ? 'https://connect.squareupsandbox.com' : 'https://connect.squareup.com';
}
async function squareHttp(method, path, body) {
  const res = await fetch(squareBase() + path, {
    method,
    headers: { Authorization: 'Bearer ' + process.env.SQUARE_ACCESS_TOKEN, 'Square-Version': process.env.SQUARE_API_VERSION, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = {};
  try { json = await res.json(); } catch (e) { /* empty body */ }
  return { ok: res.ok, status: res.status, json, errors: json.errors || [] };
}

/**
 * The plan variation for a monthly amount, created the first time that amount is used. Same plan, same idempotency
 * key and same cache table as api/square-pay.js, so a donor changing to an amount somebody already gives gets the
 * very same variation.
 */
async function ensureVariation(ctx, cents) {
  try {
    const rows = await ctx.db.rest('square_plan_variations?select=variation_id&amount_cents=eq.' + cents);
    if (rows && rows[0]) return { id: rows[0].variation_id };
  } catch (e) { /* cache table optional */ }
  let planId = ctx.env.SQUARE_SUBSCRIPTION_PLAN_ID;
  if (!planId) {
    try { const any = await ctx.db.rest('square_plan_variations?select=plan_id&limit=1'); planId = any && any[0] && any[0].plan_id; } catch (e) { /* ignore */ }
  }
  if (!planId) {
    const plan = await ctx.square('POST', '/v2/catalog/object', {
      idempotency_key: 'jdf-monthly-plan-v1',
      object: { type: 'SUBSCRIPTION_PLAN', id: '#plan', subscription_plan_data: { name: 'JDF Monthly Giving' } },
    });
    if (!plan.ok) return { error: plan };
    planId = plan.json.catalog_object.id;
  }
  const label = '$' + (cents / 100).toLocaleString('en-US', { minimumFractionDigits: cents % 100 ? 2 : 0 });
  const v = await ctx.square('POST', '/v2/catalog/object', {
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
  try { await ctx.db.rest('square_plan_variations', { method: 'POST', prefer: 'resolution=ignore-duplicates,return=minimal', body: { amount_cents: cents, plan_id: planId, variation_id: id } }); } catch (e) { /* cache only */ }
  return { id };
}

async function limits(ctx) {
  let min = 100, max = 5000000;
  try {
    const s = (await ctx.db.rest('donation_settings?select=min_cents,max_cents,monthly_enabled&limit=1'))[0];
    if (s) { min = Math.max(100, s.min_cents || 100); max = s.max_cents || max; }
  } catch (e) { /* settings table optional */ }
  return { min, max };
}

/* ------------------------------------------------------------------ ownership */
async function ownedSubscription(ctx, me, id) {
  if (!UUID.test(String(id || ''))) throw new Refuse(404, 'not_found');
  const emails = await G.addresses(ctx, me.email);
  const row = (await ctx.db.rest('subscriptions?select=id,square_subscription_id,donor_id,donor_email,amount_cents,status,canceled_at,fund&id=eq.' + id))[0];
  if (!row || !row.square_subscription_id) throw new Refuse(404, 'not_found');
  let mine = row.donor_email && emails.includes(lower(row.donor_email));
  if (!mine && row.donor_id) {
    const d = (await ctx.db.rest('donors?select=email&id=eq.' + row.donor_id))[0];
    mine = !!d && emails.includes(lower(d.email));
  }
  if (!mine) throw new Refuse(404, 'not_found');        // someone else's: indistinguishable from "no such subscription"
  return row;
}

/* ------------------------------------------------------------------ actions */
// Square refuses a change the subscription's state does not allow (for example pausing one that is already ending):
// that is the donor's situation, not a server fault, so it is a 409 the page can explain.
const squareFail = (r) => {
  if (r && r.status === 404) return new Refuse(404, 'not_found');
  if (r && r.status === 400 && (r.errors || []).some((e) => e.code === 'BAD_REQUEST' || e.code === 'INVALID_DATE' || e.code === 'CONFLICT')) return new Refuse(409, 'cannot_now');
  return new Refuse(502, 'square_failed');
};

async function staffAlert(ctx, me, summary) {
  if (!ctx.env.STAFF_NOTIFY_TO) return;
  try {
    await ctx.send({
      template: 'internal-staff-notification', idempotencyKey: 'donor-sub-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8), replyTo: me.email,
      data: { event_type: 'monthly gift change', summary, contact_name: me.email, contact_email: me.email, contact_phone: '', sms_consent: '', anonymous: '',
        amount: '', frequency: 'Monthly gift', dedication: '', receipt_id: '', submitted_at: new Date().toLocaleString('en-US', { timeZone: 'America/Los_Angeles' }), source_page: 'account' },
    });
  } catch (e) { /* an alert must never undo the change */ }
}

async function changeAmount(ctx, me, b, sub) {
  const cents = Number(b.amount_cents);
  const lim = await limits(ctx);
  if (!Number.isInteger(cents) || cents < lim.min || cents > lim.max) throw new Refuse(400, 'bad_amount');
  if (lower(sub.status) !== 'active' || sub.canceled_at) throw new Refuse(409, 'not_active');
  if (cents === sub.amount_cents) throw new Refuse(400, 'same_amount');
  const variation = await ensureVariation(ctx, cents);
  if (variation.error) throw squareFail(variation.error);
  const r = await ctx.square('POST', '/v2/subscriptions/' + encodeURIComponent(sub.square_subscription_id) + '/swap-plan', { new_plan_variation_id: variation.id });
  if (!r.ok) throw squareFail(r);
  // pending_amount_cents is added by db/crm.sql. If it is not there yet the change is still made in Square.
  await ctx.db.rest('subscriptions?id=eq.' + sub.id, { method: 'PATCH', prefer: 'return=minimal', body: { pending_amount_cents: cents } }).catch(() => {});
  await staffAlert(ctx, me, 'A donor changed their monthly gift from $' + sub.amount_cents / 100 + ' to $' + cents / 100 + ' (takes effect at the next billing date)');
  return { amount_cents: cents, effective: 'next_billing' };
}

async function pause(ctx, me, b, sub) {
  if (lower(sub.status) !== 'active' || sub.canceled_at) throw new Refuse(409, 'not_active');
  const r = await ctx.square('POST', '/v2/subscriptions/' + encodeURIComponent(sub.square_subscription_id) + '/pause', { pause_reason: 'Paused by the donor on the JDF website' });
  if (!r.ok) throw squareFail(r);
  await staffAlert(ctx, me, 'A donor paused their $' + sub.amount_cents / 100 + ' monthly gift (from the next billing date)');
  return { effective: 'next_billing' };
}

async function resume(ctx, me, b, sub) {
  const r = await ctx.square('POST', '/v2/subscriptions/' + encodeURIComponent(sub.square_subscription_id) + '/resume', { resume_change_timing: 'IMMEDIATE' });
  if (!r.ok) throw squareFail(r);
  await staffAlert(ctx, me, 'A donor resumed their $' + sub.amount_cents / 100 + ' monthly gift');
  return { effective: 'now' };
}

async function cancel(ctx, me, b, sub) {
  if (sub.canceled_at || ['canceled', 'deactivated'].includes(lower(sub.status))) throw new Refuse(409, 'already_canceled');
  const r = await ctx.square('POST', '/v2/subscriptions/' + encodeURIComponent(sub.square_subscription_id) + '/cancel', {});
  if (!r.ok) throw squareFail(r);
  const s = (r.json && r.json.subscription) || {};
  // Square keeps billing nothing after the paid period; canceled_at makes the CRM and "My giving" stop calling it active now.
  await ctx.db.rest('subscriptions?id=eq.' + sub.id, { method: 'PATCH', prefer: 'return=minimal', body: { canceled_at: new Date().toISOString(), pending_amount_cents: null } }).catch(() => {});
  await staffAlert(ctx, me, 'A donor cancelled their $' + sub.amount_cents / 100 + ' monthly gift');
  return { effective: 'end_of_period', canceled_date: s.canceled_date || null };
}

const ACTIONS = { change_amount: changeAmount, pause, resume, cancel };

async function handler(req, res, opts) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).json({ ok: false, error: 'method_not_allowed' }); }
  const env = process.env;
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return res.status(503).json({ ok: false, error: 'not_configured' });
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = null; } }
  if (!body || typeof body !== 'object' || Array.isArray(body)) body = {};
  const ctx = TN.makeCtx(env, Object.assign({ square: squareHttp }, opts && opts.ctx));
  const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
  try {
    const me = await G.verifyDonor(ctx, token);
    const action = String(body.action || '');
    if (!Object.prototype.hasOwnProperty.call(ACTIONS, action)) return res.status(400).json({ ok: false, error: 'unknown_action' });
    if (!env.SQUARE_ACCESS_TOKEN && !(opts && opts.ctx && opts.ctx.square)) return res.status(503).json({ ok: false, error: 'square_not_configured' });
    const sub = await ownedSubscription(ctx, me, body.subscription_id);
    const out = await ACTIONS[action](ctx, me, body, sub);
    return res.status(200).json(Object.assign({ ok: true }, out));
  } catch (err) {
    if (err instanceof Refuse) return res.status(err.status).json({ ok: false, error: err.code });
    console.error('donor-subscription failed', String((err && err.message) || '').slice(0, 60));
    return res.status(502).json({ ok: false, error: 'failed' });
  }
}

module.exports = handler;
module.exports.lib = { ownedSubscription, ensureVariation, limits, ACTIONS };
