/**
 * POST /api/admin-square-sync   { action, ... }      (staff only)
 * Header: Authorization: Bearer <the staff member's Supabase access token>
 *
 * Brings JDF's past Square payments into the database so every donor, old and new, has one history.
 * The same code runs from the command line: tools/square-import.mjs.
 *
 * READ-ONLY ON SQUARE. Every Square call is a GET, plus the one POST Square requires for searching
 * subscriptions (/v2/subscriptions/search, which reads). Nothing is created, changed, refunded or cancelled in
 * Square. NO EMAIL IS SENT, and every imported row is marked receipt_sent_at so the webhook can never send a
 * receipt for an old payment.
 *
 * IDEMPOTENT. Rows are keyed by donations.square_payment_id. A payment already in the database is never
 * overwritten (the webhook's row wins); the only change to an existing row is a larger refund total from Square.
 * Running it twice, or two people running it at once, inserts nothing the second time.
 *
 * FOUNDERS SEATS. Imported gifts are marked source = 'square-import'. assign_founder_number() ignores them, so
 * importing never hands out a seat. Past giving earns a seat only when staff confirm: action 'founders.assign'
 * with confirm: true (or the CLI's --assign-founders --confirm).
 *
 * Actions
 *   import           { since?: 'YYYY-MM-DD', until?: 'YYYY-MM-DD', dry_run?: true, state?: {...}, budget_ms? }
 *                    Works for about 40 seconds and answers { done, state, counts }. If not done, call again with the
 *                    returned state. dry_run defaults to TRUE: nothing is written until the caller says dry_run: false.
 *   founders.preview { }  who would qualify for a seat from imported giving (nothing is changed)
 *   founders.assign  { confirm: true }  assign those seats, oldest qualifying gift first
 *
 * Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY; SQUARE_ACCESS_TOKEN, SQUARE_ENVIRONMENT ('sandbox' or production),
 *      SQUARE_API_VERSION, SQUARE_LOCATION_ID (optional: without it every location is read).
 */
'use strict';
const emailLib = require('./_lib/email.js');
const TN = require('./training-notify.js').lib;
const DM = require('./_lib/donor-match.js');

/** donor-match.js wants sb(method, path, body, prefer); the sync has db.rest(path, { method, body, prefer }). */
const dmSb = (db) => (method, path, body, prefer) => db.rest(path, { method, body, prefer });

const WINDOW_DAYS = 365;
const DEFAULT_SINCE = '2020-01-01';
const SOURCE = 'square-import';
const EMAIL_RE = /^[^\s@<>(),;:"\\]+@[^\s@<>(),;:"\\]+\.[^\s@<>(),;:"\\]{2,}$/;
const POST_ALLOWED = ['/v2/subscriptions/search'];   // searches that only read

class Refuse extends Error {
  constructor(status, code, extra) { super(code); this.status = status; this.code = code; this.extra = extra || {}; }
}

/* ------------------------------------------------------------------ Square, read-only */
function squareBase(environment) {
  return String(environment).toLowerCase() === 'sandbox' ? 'https://connect.squareupsandbox.com' : 'https://connect.squareup.com';
}

/**
 * A Square client that can only read. get(path, query) is a GET. search(path, body) is a POST and is allowed only
 * for the paths in POST_ALLOWED. Anything else throws before a request is made.
 */
function squareReader({ token, environment, version, fetchFn }) {
  const f = fetchFn || fetch;
  const base = squareBase(environment);
  async function call(method, path, query, body) {
    if (method === 'POST' && !POST_ALLOWED.includes(path)) throw new Error('read-only client: POST ' + path + ' is not allowed');
    if (method !== 'GET' && method !== 'POST') throw new Error('read-only client: ' + method + ' is not allowed');
    const qs = query ? '?' + Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&') : '';
    for (let attempt = 0; ; attempt++) {
      const res = await f(base + path + (qs === '?' ? '' : qs), {
        method,
        headers: { Authorization: 'Bearer ' + token, 'Square-Version': version, 'Content-Type': 'application/json' },
        body: method === 'POST' ? JSON.stringify(body || {}) : undefined,
      });
      if ((res.status === 429 || res.status >= 500) && attempt < 4) { await new Promise((r) => setTimeout(r, 500 * 2 ** attempt)); continue; }
      let json = {};
      try { json = await res.json(); } catch (e) { /* empty body */ }
      if (!res.ok) {
        const e = new Error('square ' + res.status + ' ' + ((json.errors && json.errors[0] && json.errors[0].code) || ''));
        e.status = res.status; e.code = (json.errors && json.errors[0] && json.errors[0].code) || '';
        throw e;
      }
      return json;
    }
  }
  return { get: (path, query) => call('GET', path, query), search: (path, body) => call('POST', path, null, body), base };
}

/* ------------------------------------------------------------------ pure helpers (tested offline) */
const lower = (v) => String(v == null ? '' : v).trim().toLowerCase();
const cents = (m) => (m && Number.isFinite(Number(m.amount)) ? Number(m.amount) : 0);
const goodEmail = (e) => { const x = lower(e); return x && x.length <= 254 && EMAIL_RE.test(x) ? x : ''; };

/** A Square payment as a donations row. null when it should not be imported. */
function paymentToDonation(p, ctx) {
  ctx = ctx || {};
  if (!p || !p.id || String(p.status).toUpperCase() !== 'COMPLETED') return null;
  const amount = cents(p.amount_money);
  if (amount <= 0 || (p.amount_money.currency && p.amount_money.currency !== 'USD')) return null;
  const refunded = Math.min(cents(p.refunded_money), amount);
  const email = goodEmail(p.buyer_email_address) || goodEmail(ctx.customer && ctx.customer.email_address);
  let fund = 'general';
  const m = /^Donation:\s*(.+)$/i.exec(String(p.note || '').split('\n')[0].trim());
  if (m && ctx.fundsByLabel && ctx.fundsByLabel[lower(m[1])]) fund = ctx.fundsByLabel[lower(m[1])];
  const row = {
    square_payment_id: p.id, amount_cents: amount, currency: 'USD', frequency: 'once',
    status: refunded >= amount ? 'refunded' : refunded > 0 ? 'partially_refunded' : 'completed',
    refunded_cents: refunded, paid_at: p.created_at || new Date().toISOString(),
    square_order_id: p.order_id || null, square_customer_id: p.customer_id || null, receipt_url: p.receipt_url || null,
    source: SOURCE, fund, is_anonymous: false, merch_opt_out: true,
    receipt_sent_at: (ctx.now || new Date()).toISOString(),   // marks it "already handled": the webhook sends no receipt for it
  };
  if (refunded > 0) row.refunded_at = p.updated_at || row.paid_at;
  if (email) row.donor_email = email;
  return row;
}

/** Name and phone from a Square customer. */
function customerFields(c) {
  if (!c) return {};
  return { first_name: c.given_name || null, last_name: c.family_name || null, phone: null, email: goodEmail(c.email_address), square_customer_id: c.id };
}

/** "YYYY-MM-DD" plus n days, UTC. */
function addDays(ymd, n) { const d = new Date(ymd + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
const today = () => new Date().toISOString().slice(0, 10);

function blankCounts() {
  return { windows: 0, scanned: 0, not_completed: 0, already_in_database: 0, to_insert: 0, inserted: 0, refund_updates: 0,
    no_email: 0, donors_created: 0, donors_updated: 0, subscriptions_seen: 0, subscriptions_created: 0, linked_to_subscription: 0, errors: 0 };
}
function addCounts(a, b) { const o = Object.assign({}, a); for (const k of Object.keys(b || {})) o[k] = (o[k] || 0) + b[k]; return o; }

/* ------------------------------------------------------------------ the import */
const inList = (values) => '(' + values.map((v) => '"' + String(v).replace(/(["\\])/g, '\\$1') + '"').join(',') + ')';
const q = encodeURIComponent;

async function loadFunds(db) {
  const byLabel = {};
  try { (await db.rest('funds?select=slug,label')).forEach((f) => { byLabel[lower(f.label)] = f.slug; }); } catch (e) { /* funds table optional */ }
  return byLabel;
}

/** Customers (names) by id, fetched on demand and remembered for this run. */
function customerLookup(square) {
  const cache = new Map();
  return async function (id) {
    if (!id) return null;
    if (!cache.has(id)) {
      let c = null;
      try { c = (await square.get('/v2/customers/' + encodeURIComponent(id))).customer || null; } catch (e) { if (e.status !== 404) throw e; }
      cache.set(id, c);
    }
    return cache.get(id);
  };
}

/** One page of payments: write what is new. Returns the counts for the page. */
async function importPage({ payments, db, customer, fundsByLabel, write, now }) {
  const n = blankCounts();
  n.scanned = payments.length;
  const done = payments.filter((p) => String(p.status).toUpperCase() === 'COMPLETED');
  n.not_completed = payments.length - done.length;
  if (!done.length) return n;

  const existingRows = await db.rest('donations?select=id,square_payment_id,status,amount_cents,refunded_cents&square_payment_id=in.' + q(inList(done.map((p) => p.id))));
  const have = new Map(existingRows.map((r) => [r.square_payment_id, r]));
  const fresh = [];
  for (const p of done) {
    const row = have.get(p.id);
    if (!row) { fresh.push(p); continue; }
    n.already_in_database++;
    // Only ever grow the refund total on a row that is already there.
    const refunded = Math.min(cents(p.refunded_money), cents(p.amount_money));
    if (refunded > (row.refunded_cents || 0) && ['completed', 'partially_refunded'].includes(row.status)) {
      n.refund_updates++;
      if (write) {
        await db.rest('donations?id=eq.' + row.id, { method: 'PATCH', prefer: 'return=minimal', body: {
          refunded_cents: refunded, status: refunded >= cents(p.amount_money) ? 'refunded' : 'partially_refunded', refunded_at: new Date().toISOString() } });
      }
    }
  }
  if (!fresh.length) return n;

  const customers = new Map();
  for (const p of fresh) if (p.customer_id && !customers.has(p.customer_id)) customers.set(p.customer_id, await customer(p.customer_id));
  const rows = [];
  for (const p of fresh) {
    const row = paymentToDonation(p, { customer: customers.get(p.customer_id), fundsByLabel, now });
    if (row) rows.push(row);
  }
  n.to_insert = rows.length;
  n.no_email = rows.filter((r) => !r.donor_email).length;

  // Donors: one per PERSON, found the way api/_lib/donor-match.js finds them for a new gift (email, including the
  // addresses of donors a staff merge combined; then the Square customer id; then phone plus name), so a sync never
  // re-creates someone a merge folded away. Only a person nothing matches is created. Never overwrite a name.
  const emails = Array.from(new Set(rows.map((r) => r.donor_email).filter(Boolean)));
  const donorIds = new Map();
  if (emails.length) {
    const sb = dmSb(db);
    const found = await db.rest('donors?select=id,email,first_name,last_name,square_customer_id&email=in.' + q(inList(emails)));
    const byEmail = new Map(found.map((d) => [lower(d.email), d]));
    const create = [], sameAs = new Map(), patched = new Set();
    for (const email of emails) {
      const src = rows.find((r) => r.donor_email === email);
      const c = customers.get(src.square_customer_id) || null;
      const f = customerFields(c);
      let d = byEmail.get(email);
      if (!d) d = await DM.findDonor(sb, { email, first_name: f.first_name, last_name: f.last_name, phone: c && c.phone_number }, src.square_customer_id);
      if (d) {
        donorIds.set(email, d.id);
        const patch = {};
        if (!d.first_name && !d.last_name && (f.first_name || f.last_name)) { patch.first_name = f.first_name; patch.last_name = f.last_name; }
        if (!d.square_customer_id && src.square_customer_id) patch.square_customer_id = src.square_customer_id;
        if (Object.keys(patch).length && !patched.has(d.id)) {
          patched.add(d.id);
          n.donors_updated++;
          if (write) await db.rest('donors?id=eq.' + d.id, { method: 'PATCH', prefer: 'return=minimal', body: patch });
        }
      } else {
        // Two addresses of one Square customer in the same slice are one new person, not two.
        const twin = src.square_customer_id && create.find((x) => x.square_customer_id === src.square_customer_id);
        if (twin) sameAs.set(email, twin.email);
        else create.push({ email, first_name: f.first_name || null, last_name: f.last_name || null, square_customer_id: src.square_customer_id || null });
      }
    }
    n.donors_created = create.length;
    if (create.length && write) {
      const made = await db.rest('donors?on_conflict=email', { method: 'POST', prefer: 'resolution=ignore-duplicates,return=representation', body: create });
      (made || []).forEach((d) => donorIds.set(lower(d.email), d.id));
      const missing = create.filter((c) => !donorIds.has(c.email));
      if (missing.length) (await db.rest('donors?select=id,email&email=in.' + q(inList(missing.map((c) => c.email))))).forEach((d) => donorIds.set(lower(d.email), d.id));
      sameAs.forEach((to, email) => { if (donorIds.has(to)) donorIds.set(email, donorIds.get(to)); });
    }
  }
  for (const r of rows) if (r.donor_email && donorIds.has(r.donor_email)) r.donor_id = donorIds.get(r.donor_email);

  if (write && rows.length) {
    // Same keys in every object (PostgREST needs that for a bulk insert).
    const cols = Array.from(new Set(rows.flatMap((r) => Object.keys(r))));
    const body = rows.map((r) => Object.fromEntries(cols.map((c) => [c, r[c] === undefined ? null : r[c]])));
    const out = await db.rest('donations?on_conflict=square_payment_id', { method: 'POST', prefer: 'resolution=ignore-duplicates,return=representation', body });
    n.inserted = (out || []).length;
  }
  return n;
}

/** Monthly gifts: make sure each Square subscription has a row, and link its imported payments to it. */
async function importSubscriptionsPage({ page, square, db, customer, write }) {
  const n = blankCounts();
  const subs = page.subscriptions || [];
  n.subscriptions_seen = subs.length;
  for (const s of subs) {
    const cust = await customer(s.customer_id);
    const email = goodEmail(cust && cust.email_address);
    let row = (await db.rest('subscriptions?select=id,donor_id,status&square_subscription_id=eq.' + q(s.id)))[0];
    if (!row) {
      let amount = cents(s.price_override_money);
      if (!amount && s.plan_variation_id) {
        try {
          const v = (await square.get('/v2/catalog/object/' + encodeURIComponent(s.plan_variation_id))).object;
          const ph = v && v.subscription_plan_variation_data && v.subscription_plan_variation_data.phases;
          amount = cents(ph && ph[0] && ph[0].pricing && ph[0].pricing.price);
        } catch (e) { /* amount unknown: the row is skipped below */ }
      }
      if (amount >= 100) {
        n.subscriptions_created++;
        if (write) {
          const donor = email || s.customer_id ? await DM.findDonor(dmSb(db), { email, first_name: cust && cust.given_name, last_name: cust && cust.family_name, phone: cust && cust.phone_number }, s.customer_id) : null;
          const made = await db.rest('subscriptions?on_conflict=square_subscription_id', { method: 'POST', prefer: 'resolution=ignore-duplicates,return=representation', body: {
            square_subscription_id: s.id, square_customer_id: s.customer_id || null, amount_cents: amount, donor_email: email || null,
            donor_id: donor ? donor.id : null, status: lower(s.status || 'active'),
            canceled_at: s.canceled_date ? new Date(s.canceled_date + 'T00:00:00Z').toISOString() : null } });
          row = (made || [])[0] || (await db.rest('subscriptions?select=id,donor_id,status&square_subscription_id=eq.' + q(s.id)))[0];
        }
      }
    }
    // Which payments belong to it: the order of each of its invoices.
    for (const invoiceId of (s.invoice_ids || []).slice(0, 200)) {
      let orderId = null;
      try { orderId = ((await square.get('/v2/invoices/' + encodeURIComponent(invoiceId))).invoice || {}).order_id; } catch (e) { continue; }
      if (!orderId) continue;
      const hit = await db.rest('donations?select=id&source=eq.' + SOURCE + '&subscription_id=is.null&square_order_id=eq.' + q(orderId));
      n.linked_to_subscription += hit.length;
      if (write && hit.length && row) {
        await db.rest('donations?source=eq.' + SOURCE + '&subscription_id=is.null&square_order_id=eq.' + q(orderId), { method: 'PATCH', prefer: 'return=minimal',
          body: { frequency: 'monthly', subscription_id: row.id, donor_id: row.donor_id || undefined } });
      }
    }
  }
  return n;
}

/**
 * One slice of the import, up to options.budgetMs. Returns { done, state, counts }.
 * state = { phase: 'payments' | 'subscriptions' | 'done', from, cursor } and is passed back in to continue.
 */
async function runImport({ square, db, options }) {
  const o = Object.assign({ since: DEFAULT_SINCE, until: today(), write: false, budgetMs: 40000, locationId: '', now: new Date() }, options || {});
  const started = Date.now();
  const state = Object.assign({ phase: 'payments', from: o.since, cursor: null }, o.state || {});
  let counts = blankCounts();
  const fundsByLabel = await loadFunds(db);
  const customer = customerLookup(square);

  // Every call makes progress: at least one page is read before the time budget is looked at.
  let first = true;
  const more = () => first || Date.now() - started < o.budgetMs;
  while (state.phase === 'payments' && more()) {
    first = false;
    const to = addDays(state.from, WINDOW_DAYS) > o.until ? addDays(o.until, 1) : addDays(state.from, WINDOW_DAYS);
    const res = await square.get('/v2/payments', {
      begin_time: state.from + 'T00:00:00Z', end_time: to + 'T00:00:00Z', sort_order: 'ASC', limit: 100,
      cursor: state.cursor || undefined, location_id: o.locationId || undefined,
    });
    counts = addCounts(counts, await importPage({ payments: res.payments || [], db, customer, fundsByLabel, write: o.write, now: o.now }));
    if (res.cursor) state.cursor = res.cursor;
    else {
      counts.windows++;
      state.cursor = null;
      if (to > o.until) { state.phase = 'subscriptions'; state.from = null; state.sub_cursor = null; }
      else state.from = to;
    }
  }
  while (state.phase === 'subscriptions' && more()) {
    first = false;
    const page = await square.search('/v2/subscriptions/search', { cursor: state.sub_cursor || undefined, limit: 100, query: o.locationId ? { filter: { location_ids: [o.locationId] } } : undefined });
    counts = addCounts(counts, await importSubscriptionsPage({ page, square, db, customer, write: o.write }));
    if (page.cursor) state.sub_cursor = page.cursor; else state.phase = 'done';
  }
  return { done: state.phase === 'done', state, counts };
}

/* ------------------------------------------------------------------ Founders from history (staff confirm) */
/**
 * Which imported gifts would earn a seat. Pure: takes donation rows and the rules.
 *   rows   [{ id, paid_at, amount_cents, frequency, status, subscription_id, founder_number, donor_email }]
 * One-time: a gift at or above `min`. Monthly: the payment at which completed monthly gifts on one subscription reach `min`.
 * One candidate per subscription and per person, oldest first. Rows that already have a seat are left out.
 */
function founderCandidates(rows, min) {
  const done = rows.filter((r) => r.status === 'completed').sort((a, b) => (a.paid_at < b.paid_at ? -1 : a.paid_at > b.paid_at ? 1 : 0));
  const seated = new Set(rows.filter((r) => r.founder_number != null).map((r) => lower(r.donor_email)));
  const bySub = new Map(), out = [];
  for (const r of done) {
    if (r.founder_number != null) continue;
    let hit = false;
    if (r.frequency === 'once') hit = r.amount_cents >= min;
    else if (r.frequency === 'monthly' && r.subscription_id) {
      const s = (bySub.get(r.subscription_id) || 0) + r.amount_cents;
      bySub.set(r.subscription_id, s);
      hit = s >= min && !rows.some((x) => x.subscription_id === r.subscription_id && x.founder_number != null);
    }
    const who = lower(r.donor_email);
    if (hit && (!who || !seated.has(who))) { out.push(r); if (who) seated.add(who); }
  }
  return out;
}

async function minimumCents(db) {
  try { const s = (await db.rest('donation_settings?select=founder_min_cents,founders_total&limit=1'))[0]; if (s) return { min: s.founder_min_cents || 1800000, total: s.founders_total == null ? 18 : s.founders_total }; } catch (e) { /* table optional */ }
  return { min: 1800000, total: 18 };
}

async function foundersPreview(db) {
  const { min, total } = await minimumCents(db);
  const rows = await db.restAll('donations?select=id,paid_at,amount_cents,frequency,status,subscription_id,founder_number,donor_email,source&order=paid_at.asc', 200000);
  const imported = rows.filter((r) => r.source === SOURCE);
  // Candidates are imported gifts only, but seats already given to anyone count for the one-per-person rule.
  const cand = founderCandidates(rows, min).filter((r) => r.source === SOURCE);
  const taken = rows.filter((r) => r.founder_number != null).length;
  return { minimum_cents: min, seats_total: total, seats_taken: taken, seats_open: Math.max(0, total - taken), imported_gifts: imported.length,
    candidates: cand.map((r) => ({ donation_id: r.id, email: r.donor_email || '', paid_at: r.paid_at, amount_cents: r.amount_cents, frequency: r.frequency })) };
}

async function foundersAssign(db) {
  const pre = await foundersPreview(db);
  const results = [];
  for (const c of pre.candidates) {
    if (results.filter((r) => r.seat).length >= pre.seats_open) break;
    const seat = await db.rest('rpc/assign_founder_number', { method: 'POST', body: { p_donation: c.donation_id, p_include_imported: true } });
    results.push({ donation_id: c.donation_id, email: c.email, seat: typeof seat === 'number' ? seat : null });
  }
  return { assigned: results.filter((r) => r.seat).length, considered: results.length, results };
}

/* ------------------------------------------------------------------ endpoint */
async function audit(ctx, action, detail) {
  try {
    await ctx.db.rest('staff_audit', { method: 'POST', prefer: 'return=minimal',
      body: { actor_id: ctx.staff.id, actor_email: ctx.staff.email, action, target_table: 'donations', target_id: null, detail: detail || null } });
  } catch (e) { /* audit table optional */ }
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
  const action = String(body.action || '');
  const ctx = TN.makeCtx(env, opts && opts.ctx);

  try {
    const who = await ((opts && opts.requireStaff) || emailLib.requireStaff)(req);
    if (!who.ok) return res.status(who.status).json({ ok: false, error: who.error });
    ctx.staff = { id: who.userId, email: who.email };

    if (action === 'import') {
      const square = (opts && opts.square) || (env.SQUARE_ACCESS_TOKEN && env.SQUARE_API_VERSION
        ? squareReader({ token: env.SQUARE_ACCESS_TOKEN, environment: env.SQUARE_ENVIRONMENT, version: env.SQUARE_API_VERSION }) : null);
      if (!square) return res.status(503).json({ ok: false, error: 'square_not_configured' });
      const ymd = (v, d) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : d);
      const write = body.dry_run === false;
      const out = await runImport({ square, db: ctx.db, options: {
        since: ymd(body.since, DEFAULT_SINCE), until: ymd(body.until, today()), write, locationId: env.SQUARE_LOCATION_ID || '',
        budgetMs: Math.min(40000, Math.max(1000, Number(body.budget_ms) || 40000)), state: body.state && typeof body.state === 'object' ? body.state : undefined } });
      if (write && out.done) await audit(ctx, 'square.import', { environment: String(env.SQUARE_ENVIRONMENT || 'production'), inserted: out.counts.inserted });
      return res.status(200).json(Object.assign({ ok: true, dry_run: !write, environment: String(env.SQUARE_ENVIRONMENT || 'production') }, out));
    }
    if (action === 'founders.preview') return res.status(200).json(Object.assign({ ok: true }, await foundersPreview(ctx.db)));
    if (action === 'founders.assign') {
      if (body.confirm !== true) throw new Refuse(400, 'confirm_required');
      const out = await foundersAssign(ctx.db);
      await audit(ctx, 'square.founders_assign', { assigned: out.assigned });
      return res.status(200).json(Object.assign({ ok: true }, out));
    }
    return res.status(400).json({ ok: false, error: 'unknown_action' });
  } catch (err) {
    if (err instanceof Refuse) return res.status(err.status).json(Object.assign({ ok: false, error: err.code }, err.extra));
    if (err && (err.code === 'PGRST205' || err.code === '42P01')) return res.status(409).json({ ok: false, error: 'table_missing', table: err.object || '' });
    if (err && (err.code === '42703' || err.code === 'PGRST204')) return res.status(409).json({ ok: false, error: 'column_missing', column: err.object || '' });
    console.error('admin-square-sync failed', action.slice(0, 30), String((err && err.message) || '').slice(0, 60));
    return res.status(502).json({ ok: false, error: 'failed' });
  }
}

module.exports = handler;
module.exports.lib = { squareReader, paymentToDonation, customerFields, runImport, importPage, importSubscriptionsPage, founderCandidates, foundersPreview, foundersAssign,
  blankCounts, addCounts, addDays, POST_ALLOWED, SOURCE, DEFAULT_SINCE };
