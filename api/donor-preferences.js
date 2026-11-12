/**
 * POST /api/donor-preferences   { action: 'get' }  or  { action: 'set', newsletter?: boolean, alerts?: boolean }
 * Header: Authorization: Bearer <the signed-in person's Supabase access token>
 *
 * The "Email and alerts" box on the Profile section of account.html. Answers { ok, newsletter, alerts, phone_on_file }.
 *
 * What the two switches are, in the tables that already exist (no new table, no new column):
 *   newsletter   the person's row in `subscribers` (db/schema.sql, db/email.sql). On = status 'confirmed'. Off =
 *                status 'unsubscribed' with unsubscribed_at, exactly what the unsubscribe link does. Turning it on here
 *                needs no confirmation email: the address is the account's own, already confirmed with Supabase Auth,
 *                which is the same proof the double opt-in link gives.
 *   alerts       `donors.sms_consent`, the donate form's "text me urgent community safety alerts" box, which is what the
 *                staff People page counts as "Alerts opt-in" (db/crm.sql). Turning it on needs a phone number on the
 *                member's profile; a person with no donors row yet gets one (email, name, phone, consent), the same
 *                row the webhook would create at their first gift.
 *
 * Who can change what. The token is checked with Supabase Auth on every call and the email must be CONFIRMED (the
 * same rule as api/donor-giving.js). Only rows whose email is EXACTLY that address are read or written: no address
 * comes from the browser, and ilike wildcards (_ and %) are re-checked in JavaScript so they can never reach a
 * stranger's row. The browser sends two booleans, nothing else is taken from it.
 *
 * Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY.
 */
'use strict';
const crypto = require('node:crypto');
const TN = require('./training-notify.js').lib;
const G = require('./donor-giving.js').lib;

const lower = (v) => String(v == null ? '' : v).trim().toLowerCase();
const q = encodeURIComponent;
const Refuse = G.Refuse;
// An unknown column (db/email.sql not applied yet): PostgREST says 42703 on a select, PGRST204 on a write.
const missingColumn = (e) => e && (e.code === '42703' || e.code === 'PGRST204');

/** Rows of `table` whose `col` is exactly this email (case-insensitive match in the database, exact check here). */
async function exactRows(ctx, table, cols, email) {
  const rows = await ctx.db.rest(table + '?select=' + cols + '&email=ilike.' + q(G.inList([email]).slice(1, -1)));
  return (rows || []).filter((r) => lower(r.email) === email);
}

async function readSubscriber(ctx, email) {
  try { return (await exactRows(ctx, 'subscribers', 'id,email,status,confirmed_at,unsubscribed_at', email))[0] || null; } catch (e) {
    if (missingColumn(e)) return (await exactRows(ctx, 'subscribers', 'id,email,confirmed_at,unsubscribed_at', email))[0] || null;
    throw e;
  }
}
const isSubscribed = (s) => !!s && (s.status ? s.status === 'confirmed' && !s.unsubscribed_at : !!s.confirmed_at && !s.unsubscribed_at);

async function readMe(ctx, me) {
  const [sub, donors, prof] = await Promise.all([
    readSubscriber(ctx, me.email),
    exactRows(ctx, 'donors', 'id,email,phone,sms_consent', me.email),
    ctx.db.rest('profiles?select=full_name,phone&id=eq.' + q(me.id)).then((r) => (r && r[0]) || {}, () => ({})),
  ]);
  return { sub, donors, prof };
}

/** PATCH, retried without the columns db/email.sql adds if they are not there yet. */
async function patch(ctx, path, body, legacy) {
  try { return await ctx.db.rest(path, { method: 'PATCH', prefer: 'return=minimal', body }); } catch (e) {
    if (missingColumn(e) && legacy) return ctx.db.rest(path, { method: 'PATCH', prefer: 'return=minimal', body: legacy });
    throw e;
  }
}

async function setNewsletter(ctx, me, on, sub, prof) {
  const now = new Date().toISOString();
  if (sub) {
    if (on === isSubscribed(sub)) return;
    if (on) return patch(ctx, 'subscribers?id=eq.' + q(sub.id), { status: 'confirmed', confirmed_at: sub.confirmed_at || now, unsubscribed_at: null, updated_at: now }, { confirmed_at: sub.confirmed_at || now, unsubscribed_at: null });
    return patch(ctx, 'subscribers?id=eq.' + q(sub.id), { status: 'unsubscribed', unsubscribed_at: now, updated_at: now }, { unsubscribed_at: now });
  }
  if (!on) return;
  const first = String(prof.full_name || '').trim().split(/\s+/)[0].slice(0, 80) || null;
  const row = { email: me.email, first_name: first, source: 'account', page: '/account', confirmed_at: now };
  try {
    await ctx.db.rest('subscribers?on_conflict=email', { method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal',
      body: Object.assign({}, row, { status: 'confirmed', unsubscribe_token: crypto.randomBytes(24).toString('hex'), confirm_token: null }) });
  } catch (e) {
    if (!missingColumn(e)) throw e;
    await ctx.db.rest('subscribers?on_conflict=email', { method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal', body: row });
  }
}

async function setAlerts(ctx, me, on, donors, prof) {
  if (on === donors.some((d) => d.sms_consent)) return;
  if (!on) {
    for (const d of donors) if (d.sms_consent) await ctx.db.rest('donors?id=eq.' + q(d.id), { method: 'PATCH', prefer: 'return=minimal', body: { sms_consent: false } });
    return;
  }
  const phone = String(prof.phone || '').trim() || (donors.find((d) => d.phone) || {}).phone;
  if (!phone) throw new Refuse(400, 'phone_needed');
  if (donors.length) {
    for (const d of donors) await ctx.db.rest('donors?id=eq.' + q(d.id), { method: 'PATCH', prefer: 'return=minimal', body: d.phone ? { sms_consent: true } : { sms_consent: true, phone } });
    return;
  }
  const parts = String(prof.full_name || '').trim().split(/\s+/).filter(Boolean);
  await ctx.db.rest('donors?on_conflict=email', { method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal',
    body: { email: me.email, first_name: (parts[0] || '').slice(0, 80) || null, last_name: parts.slice(1).join(' ').slice(0, 80) || null, phone: phone.slice(0, 40), sms_consent: true } });
}

async function handler(req, res, opts) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).json({ ok: false, error: 'method_not_allowed' }); }
  const env = process.env;
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return res.status(503).json({ ok: false, error: 'not_configured' });
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = null; } }
  if (!body || typeof body !== 'object' || Array.isArray(body)) body = {};
  const ctx = TN.makeCtx(env, opts && opts.ctx);
  const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
  try {
    const me = await G.verifyDonor(ctx, token);
    const action = String(body.action || 'get');
    if (action !== 'get' && action !== 'set') return res.status(400).json({ ok: false, error: 'unknown_action' });
    if (action === 'set') {
      if ((body.newsletter !== undefined && typeof body.newsletter !== 'boolean') || (body.alerts !== undefined && typeof body.alerts !== 'boolean')) {
        return res.status(400).json({ ok: false, error: 'bad_request' });
      }
      const before = await readMe(ctx, me);
      // Alerts first: it is the one that can be refused (no phone), and then nothing at all is changed.
      if (typeof body.alerts === 'boolean') await setAlerts(ctx, me, body.alerts, before.donors, before.prof);
      if (typeof body.newsletter === 'boolean') await setNewsletter(ctx, me, body.newsletter, before.sub, before.prof);
    }
    const now = await readMe(ctx, me);
    return res.status(200).json({ ok: true, newsletter: isSubscribed(now.sub), alerts: now.donors.some((d) => d.sms_consent), phone_on_file: !!String(now.prof.phone || '').trim() });
  } catch (err) {
    if (err instanceof Refuse) return res.status(err.status).json({ ok: false, error: err.code });
    console.error('donor-preferences failed', String((err && err.message) || '').slice(0, 60));
    return res.status(502).json({ ok: false, error: 'failed' });
  }
}

module.exports = handler;
module.exports.lib = { readMe, setNewsletter, setAlerts, isSubscribed };
