/**
 * POST /api/donor-giving   { action: 'summary' | 'receipt' | 'statement', ... }
 * Header: Authorization: Bearer <the signed-in person's Supabase access token>
 *
 * The data behind "My giving" on account.html. One account per person: a donor uses the same login as a member.
 *
 * Who sees what. The token is checked with Supabase Auth on every call. The person's email must be CONFIRMED
 * (a stranger who signs up with someone else's address cannot read their gifts). Gifts, subscriptions and receipts
 * are found by that email (and by any address staff merged into it, db/crm.sql), so gifts made before the person
 * had an account appear as soon as the email is confirmed. Nothing is ever looked up by an id from the browser
 * alone: a receipt id is first checked to be one of THIS person's gifts. The database tables themselves stay
 * closed to the browser; this function reads them with the server key.
 *
 *   summary    { }          gifts, the year's total, monthly subscriptions, years available, Founders seat
 *   receipt    { id }       { html }: the receipt for one gift, drawn from the same template as the emailed receipt
 *   statement  { year }     { html, totals }: the annual giving statement, from api/_lib/statement.js
 *   link_email_request { email }   emails a single-use link to ANOTHER address; link_email_confirm { token } links it (api/_lib/link-email.js)
 *
 * Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY. Templates come from api/_lib/email.js (renderTemplate).
 */
'use strict';
const emailLib = require('./_lib/email.js');
const S = require('./_lib/statement.js');
const TN = require('./training-notify.js').lib;
const LE = require('./_lib/link-email.js');

const TZ = 'America/Los_Angeles';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const lower = (v) => String(v == null ? '' : v).trim().toLowerCase();
const COUNTED = ['completed', 'partially_refunded', 'refunded'];
const money = S.money;

class Refuse extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}

const inList = (values) => '(' + values.map((v) => '"' + String(v).replace(/(["\\])/g, '\\$1') + '"').join(',') + ')';
const q = encodeURIComponent;

/** The signed-in person, or a Refuse. Needs a confirmed email. */
async function verifyDonor(ctx, token) {
  if (!token || token.length > 4096) throw new Refuse(401, 'not_signed_in');
  const user = await ctx.db.authUser(token);
  if (!user || !UUID.test(String(user.id)) || !user.email) throw new Refuse(401, 'not_signed_in');
  if (!user.email_confirmed_at) throw new Refuse(403, 'email_not_confirmed');
  return { id: user.id, email: lower(user.email) };
}

/** Every address that is this person: their own plus any staff merged into it (db/crm.sql; absent = just their own). */
async function addresses(ctx, email) {
  let key = email;
  try { const r = await ctx.db.rest('rpc/person_key', { method: 'POST', body: { p: email } }); if (typeof r === 'string' && r) key = r; } catch (e) { /* crm.sql not applied yet */ }
  let more = [];
  try { more = (await ctx.db.rest('people_merges?select=from_email&into_email=eq.' + q(key))).map((r) => r.from_email); } catch (e) { /* same */ }
  return Array.from(new Set([email, key].concat(more)));
}

/** Rows are matched on an email column case-insensitively (old rows may hold capitals), then re-checked EXACTLY in
    JavaScript: ilike treats _ and % as wildcards, and a wildcard must never pull in a stranger's row. */
function personFilter(emails, donorIds) {
  const conds = emails.map((e) => 'donor_email.ilike.' + inList([e]).slice(1, -1)).concat(donorIds.length ? ['donor_id.in.(' + donorIds.join(',') + ')'] : []);
  return '&or=' + q('(' + conds.join(',') + ')');
}
const isMine = (r, emails, donorIds) => (r.donor_email && emails.includes(lower(r.donor_email))) || (r.donor_id && donorIds.includes(r.donor_id));

const PM = require('./_lib/pay-method.js');   // lane AD: how the donor paid
const GIFT_COLS = 'id,paid_at,amount_cents,refunded_cents,status,frequency,fund,tier,merch_opt_out,founder_number,subscription_id,donor_id,donor_email,' +
  'is_anonymous,dedication_type,dedication_name,ship_address1,ship_address2,ship_city,ship_state,ship_postal,receipt_url';

async function myDonors(ctx, emails) {
  const rows = await ctx.db.rest('donors?select=id,email,first_name,last_name,phone&or=' + q('(' + emails.map((e) => 'email.ilike.' + inList([e]).slice(1, -1)).join(',') + ')'));
  return rows.filter((d) => emails.includes(lower(d.email)));
}

async function myGifts(ctx, emails, donors) {
  const ids = donors.map((d) => d.id);
  // payment_label and payment_method come from db/payments.sql (lane AD); read without them until it is applied.
  const run = (cols) => ctx.db.restAll('donations?select=' + cols + '&order=paid_at.desc' + personFilter(emails, ids), 5000);
  const rows = await run(GIFT_COLS + ',payment_label,payment_method').catch((e) => (e && (e.code === '42703' || e.code === 'PGRST204') ? run(GIFT_COLS) : Promise.reject(e)));
  return rows.filter((r) => COUNTED.includes(r.status) && isMine(r, emails, ids));
}

async function fundLabels(ctx) {
  const out = {};
  try { (await ctx.db.rest('funds?select=slug,label')).forEach((f) => { out[f.slug] = f.label; }); } catch (e) { /* funds table optional */ }
  return out;
}

const net = (g) => Math.max(0, (Number(g.amount_cents) || 0) - Math.min(Number(g.refunded_cents) || 0, Number(g.amount_cents) || 0));
const laYear = (iso) => Number(new Date(iso).toLocaleDateString('en-US', { timeZone: TZ, year: 'numeric' }));

function giftView(g, funds) {
  return {
    id: g.id, paid_at: g.paid_at, amount_cents: g.amount_cents, refunded_cents: g.refunded_cents || 0, net_cents: net(g),
    status: g.status, frequency: g.frequency, fund: g.fund, fund_label: funds[g.fund] || S.fundLabel(g.fund), founder_number: g.founder_number || null,
    receipt_id: S.receiptId(g.id), year: laYear(g.paid_at),
  };
}

async function summary(ctx, me) {
  const emails = await addresses(ctx, me.email);
  const donors = await myDonors(ctx, emails);
  const [gifts, funds] = await Promise.all([myGifts(ctx, emails, donors), fundLabels(ctx)]);
  let subs = [];
  try {
    const ids = donors.map((d) => d.id);
    const filter = personFilter(emails, ids);
    const cols = 'id,square_subscription_id,donor_id,donor_email,amount_cents,status,fund,created_at,canceled_at';
    subs = (await ctx.db.rest('subscriptions?select=' + cols + ',pending_amount_cents&order=created_at.desc&limit=50' + filter)
      .catch((e) => (e.code === '42703' ? ctx.db.rest('subscriptions?select=' + cols + '&order=created_at.desc&limit=50' + filter) : Promise.reject(e))))
      .filter((r) => isMine(r, emails, ids));
  } catch (e) { if (e.code !== 'PGRST205' && e.code !== '42P01') throw e; }
  const thisYear = laYear(Date.now());
  const views = gifts.map((g) => giftView(g, funds));
  const years = Array.from(new Set(views.map((v) => v.year))).sort((a, b) => b - a);
  const sum = (arr) => arr.reduce((s, v) => s + v.net_cents, 0);
  return {
    email: me.email, name: donors.map((d) => [d.first_name, d.last_name].filter(Boolean).join(' ')).find(Boolean) || '',
    gifts: views, years, this_year: thisYear,
    year_total_cents: sum(views.filter((v) => v.year === thisYear)), lifetime_cents: sum(views),
    founder_number: gifts.map((g) => g.founder_number).filter((n) => n != null).sort((a, b) => a - b)[0] || null,
    subscriptions: await Promise.all(subs.map(async (s) => {
      const live = await liveState(ctx, s);
      const v = Object.assign({}, s, { fund_label: funds[s.fund] || S.fundLabel(s.fund), active: lower(s.status) === 'active' && !s.canceled_at }, live);
      delete v.square_subscription_id;     // the browser only ever uses our own row id
      delete v.donor_email; delete v.donor_id;
      return v;
    })),
  };
}

/** What Square says about a live subscription right now: paused? a change scheduled? Read-only, and never fatal. */
async function liveState(ctx, s) {
  const get = ctx.squareGet || (process.env.SQUARE_ACCESS_TOKEN && process.env.SQUARE_API_VERSION ? squareGet : null);
  if (!get || !s.square_subscription_id || ['canceled', 'deactivated'].includes(lower(s.status))) return {};
  try {
    const sub = (await get('/v2/subscriptions/' + encodeURIComponent(s.square_subscription_id))).subscription;
    if (!sub) return {};
    const next = (sub.actions || []).slice().sort((a, b) => String(a.effective_date).localeCompare(String(b.effective_date)))[0];
    return {
      square_status: lower(sub.status), paused: lower(sub.status) === 'paused', charged_through: sub.charged_through_date || null,
      canceled_date: sub.canceled_date || null, next_change: next ? { type: lower(next.type), date: next.effective_date || null } : null,
    };
  } catch (e) { return {}; }
}
async function squareGet(path) {
  const base = lower(process.env.SQUARE_ENVIRONMENT) === 'sandbox' ? 'https://connect.squareupsandbox.com' : 'https://connect.squareup.com';
  const res = await fetch(base + path, { headers: { Authorization: 'Bearer ' + process.env.SQUARE_ACCESS_TOKEN, 'Square-Version': process.env.SQUARE_API_VERSION } });
  if (!res.ok) throw new Error('square ' + res.status);
  return res.json();
}

function address(g) {
  const line2 = [g.ship_city, [g.ship_state, g.ship_postal].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  return [g.ship_address1, g.ship_address2, line2].filter(Boolean).join(', ');
}

/** The receipt for one gift. Same facts and wording the webhook puts in the emailed receipt. */
async function receipt(ctx, me, b) {
  if (!UUID.test(String(b.id || ''))) throw new Refuse(400, 'bad_id');
  const emails = await addresses(ctx, me.email);
  const donors = await myDonors(ctx, emails);
  const gifts = await myGifts(ctx, emails, donors);
  const g = gifts.find((x) => x.id === b.id);
  if (!g || g.status === 'refunded') throw new Refuse(404, 'not_found');
  const funds = await fundLabels(ctx);
  const donor = donors.find((d) => d.id === g.donor_id) || donors[0] || {};
  const full = [donor.first_name, donor.last_name].filter(Boolean).join(' ');
  const monthly = g.frequency === 'monthly';
  // Items are token benefits (see ITEMS_ARE_TOKEN_BENEFITS in api/square-webhook.js): the receipt says no goods or services.
  const goods = S.goodsInfo({ amountCents: g.amount_cents, items: '', fmvCents: null });
  const data = {
    first_name: donor.first_name || '', amount: money(g.amount_cents), date: S.longDate(g.paid_at), receipt_date: S.longDate(g.paid_at),
    frequency: monthly ? 'Monthly gift' : 'One-time gift', payment_method: PM.labelForRow(g), receipt_id: S.receiptId(g.id),
    fund: funds[g.fund] || S.fundLabel(g.fund), full_name: full || me.email, donor_email: me.email, donor_phone: donor.phone || '',
    donor_address: address(g), dedication: g.dedication_type && g.dedication_name ? (g.dedication_type === 'honor' ? 'In honor of ' : 'In memory of ') + g.dedication_name : '',
    display_name: g.is_anonymous ? '' : full, recognition: g.is_anonymous ? 'Anonymous, as you asked' : (full ? 'Listed as ' + full : ''),
    goods_statement: goods.statement, goods_value: goods.goods_value, deductible_amount: goods.deductible_amount,
    signer_name: S.SIGNER.name, signer_title: S.SIGNER.title,
  };
  if (process.env.RECEIPT_TAX_STATEMENT) data.tax_statement = process.env.RECEIPT_TAX_STATEMENT;
  if (g.refunded_cents) data.goods_statement = goods.statement + ' A refund of ' + money(g.refunded_cents) + ' was made on this gift.';
  const r = await (ctx.render || emailLib.renderTemplate)('donation-receipt', data);
  return { html: r.html, receipt_id: data.receipt_id };
}

async function statement(ctx, me, b) {
  const year = parseInt(b.year, 10);
  if (!Number.isInteger(year) || year < 2000 || year > laYear(Date.now())) throw new Refuse(400, 'bad_year');
  const emails = await addresses(ctx, me.email);
  const donors = await myDonors(ctx, emails);
  const [gifts, funds] = await Promise.all([myGifts(ctx, emails, donors), fundLabels(ctx)]);
  const donor = donors[0] || {};
  const st = S.buildStatement(gifts, { year, donor: { first_name: donor.first_name, last_name: donor.last_name, email: me.email, address: address(gifts.find(address) || {}) }, levels: {}, funds });
  const r = await (ctx.render || emailLib.renderTemplate)('annual-giving-statement', st.data);
  return { html: r.html, year, totals: st.totals, gift_count: st.gifts.length };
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
    const me = await verifyDonor(ctx, token);
    const action = String(body.action || 'summary');
    const out = action === 'summary' ? await summary(ctx, me)
      : action === 'receipt' ? await receipt(ctx, me, body)
      : action === 'statement' ? await statement(ctx, me, body)
      : action === 'link_email_request' ? await LE.request(ctx, me, body, Refuse)     // lane match2: "Gave with another email?"
      : action === 'link_email_confirm' ? await LE.confirm(ctx, me, body, Refuse) : null;
    if (!out) return res.status(400).json({ ok: false, error: 'unknown_action' });
    return res.status(200).json(Object.assign({ ok: true }, out));
  } catch (err) {
    if (err instanceof Refuse) return res.status(err.status).json({ ok: false, error: err.code });
    console.error('donor-giving failed', String((err && err.message) || '').slice(0, 60));
    return res.status(502).json({ ok: false, error: 'failed' });
  }
}

module.exports = handler;
module.exports.lib = { personFilter, isMine, verifyDonor, addresses, summary, receipt, statement, giftView, net, inList, Refuse };
