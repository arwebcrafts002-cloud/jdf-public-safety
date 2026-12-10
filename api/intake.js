/**
 * POST /api/intake
 * One endpoint for every form on the site. Stores the submission in Postgres
 * (Supabase REST) and emails staff through Resend.
 *
 * Zero npm dependencies: Vercel runs this file as a Node serverless function
 * next to the static site.
 *
 * Environment variables (Vercel > Project > Settings > Environment Variables):
 *   SUPABASE_URL                 https://xxxx.supabase.co
 *   SUPABASE_SERVICE_ROLE_KEY    server-side only, never shipped to the browser
 *   RESEND_API_KEY               optional; without it nothing is emailed
 *   EMAIL_FROM                   e.g. "JDF Public Safety <info@lajdf.com>"
 *   STAFF_NOTIFY_TO              comma-separated staff inboxes
 *
 * If the database variables are missing the endpoint answers 503, and the
 * site tells the visitor to call or email instead. It never pretends.
 *
 * Donation intents (type 'donation_intent'): the amount, fund and level are validated and
 * recomputed here against the server's catalog (api/donation-settings.js); the browser's values
 * for them are never trusted. The answer carries { intentId, token }: the intent id is what
 * /api/square-pay charges, and the token is the unguessable handle for the thank-you page.
 * Staff are not emailed for an intent (it is not a gift yet); the Square webhook alerts staff when
 * the money has actually moved.
 */
const crypto = require('node:crypto');
const catalogLib = require('./donation-settings.js');
const fees = require('./_lib/fees.js');

// Supabase keys: a new secret key (sb_secret_...) goes on the apikey header only.
// A legacy service_role JWT goes on both headers. `bearer` is a signed-in user's token.
const sbHeaders = (key, bearer) => Object.assign(
  { apikey: key },
  bearer ? { Authorization: 'Bearer ' + bearer } : (String(key).startsWith('sb_') ? {} : { Authorization: 'Bearer ' + key })
);

const TYPES = {
  donation_intent: 'donation_intents',
  report: 'concern_reports',
  contact: 'contact_messages',
  volunteer: 'contact_messages',
  get_involved: 'contact_messages',
  volunteer_role: 'contact_messages',
  newsletter: 'subscribers',
  donor_feedback: 'contact_messages',   // 9 Dec: optional note on the thank-you page after a gift
};

const clean = (v, max = 2000) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
const email = (v) => {
  const e = clean(v, 254);
  return e && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) ? e.toLowerCase() : undefined;
};

/* Giving levels come from the catalog: the giving_levels table through loadCatalog() in
   api/donation-settings.js, or its defaults if the table cannot be read. Nothing about the levels is
   hard-coded here, so staff edits to giving_levels (minimums and on/off on admin-donations.html; the
   `shirt` flag in the Supabase dashboard) apply to the next gift, after the catalog's 30-second cache.
   The level is always recomputed here from the amount; the browser's value is never trusted. Levels
   apply to one-time gifts only. Whether a founding seat is actually still open is decided when the
   gift is paid, by assign_founder_number() in db/founders.sql, not here. */
const SHIRT_SIZES = ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL'];
const MERCH_FIELDS = ['tier', 'merch_opt_out', 'shirt_size', 'ship_name', 'ship_address1', 'ship_address2', 'ship_city', 'ship_state', 'ship_postal', 'wall_display_name'];
// Columns added by later SQL files. If one is not in the database yet the row is stored without it.
const OPTIONAL_COLUMNS = MERCH_FIELDS.concat(['fund', 'public_token', 'fee_covered', 'fee_cents']);   // fee columns: db/payments.sql

// Levels with a usable minimum, highest first.
function levelsOf(cat) {
  return ((cat && cat.levels) || [])
    .filter((l) => l && typeof l.slug === 'string' && Number.isFinite(Number(l.min_cents)) && Number(l.min_cents) > 0)
    .sort((x, y) => Number(y.min_cents) - Number(x.min_cents));
}

function tierFor(cents, frequency, cat) {
  if (frequency !== 'once') return null;
  const hit = levelsOf(cat).find((l) => cents >= Number(l.min_cents));
  return hit ? hit.slug : null;
}

// Does this level include a shirt? Read from the level's `shirt` column, not a fixed list.
function levelHasShirt(slug, cat) {
  const l = levelsOf(cat).find((x) => x.slug === slug);
  return !!(l && l.shirt);
}

function merch(b, cents, frequency, cat) {
  const tier = tierFor(cents, frequency, cat);
  const optOut = !tier || b.merch_opt_out !== false;       // items ship only on an explicit "false"
  // Validate the whole value before any trimming to length, so 'California' is not cut down to a valid-looking 'CA'.
  const raw = (v) => (typeof v === 'string' ? v.trim() : '');
  const state = raw(b.ship_state);
  const postal = raw(b.ship_postal);
  const size = raw(b.shirt_size).toUpperCase();
  const out = {
    tier,
    merch_opt_out: optOut,
    shirt_size: !optOut && levelHasShirt(tier, cat) && SHIRT_SIZES.includes(size) ? size : null,
    ship_name: optOut ? null : clean(b.ship_name, 120) || null,
    ship_address1: optOut ? null : clean(b.ship_address1, 160) || null,
    ship_address2: optOut ? null : clean(b.ship_address2, 160) || null,
    ship_city: optOut ? null : clean(b.ship_city, 80) || null,
    ship_state: !optOut && state && /^[A-Za-z]{2}$/.test(state) ? state.toUpperCase() : null,
    ship_postal: !optOut && postal && /^\d{5}(-\d{4})?$/.test(postal) ? postal : null,
    wall_display_name: tier === 'founder' ? (b.anonymous ? 'Anonymous founder' : clean(b.wall_display_name, 80) || null) : null,
  };
  // An incomplete address is stored as given (invalid parts become null) and never
  // rejected: the donor is already on their way to checkout, and staff can follow up.
  return out;
}

/** Whole dollars and cents only, within the catalog limits. Returns cents or null. */
function centsFrom(v, cat) {
  const n = typeof v === 'string' ? Number(v.replace(/[$,\s]/g, '')) : Number(v);
  if (!Number.isFinite(n)) return null;
  const cents = Math.round(n * 100);
  if (Math.abs(n * 100 - cents) > 1e-6) return null;      // no fractions of a cent
  return cents >= cat.settings.min_cents && cents <= cat.settings.max_cents ? cents : null;
}

/** The fund is the donor's choice if it is on offer; a one-time gift at the founder level that left the
    fund on "general" goes to the founders fund (docs/ref/DONATION-DESIGN.md). */
function fundFor(b, tier, cat) {
  const wanted = typeof b.fund === 'string' ? b.fund.trim().toLowerCase() : 'general';
  const offered = cat.funds.map((f) => f.slug);
  let fund = offered.includes(wanted) && wanted !== 'founders' ? wanted : 'general';
  if (tier === 'founder' && fund === 'general' && offered.includes('founders')) fund = 'founders';
  return fund;
}

/* Volunteer application (volunteer.html) and the short get-involved form (get-involved.html). Both are stored in
   contact_messages: the answers go in payload. Required fields are checked here; the browser's checks are a courtesy. */
const VOLUNTEER_REQUIRED = ['name', 'email', 'phone', 'age', 'neighborhood', 'shul', 'why_volunteer', 'interests', 'meaning',
  'days', 'times', 'frequency', 'experience', 'follow_direction', 'scenario_suspicious', 'scenario_disagree',
  'scenario_confidential', 'tense_response', 'scenario_missed_shift', 'primary_responsibility', 'acknowledgment', 'signature'];
const GET_INVOLVED_REQUIRED = ['name', 'email', 'interests'];
// 3 Dec: the short per-role forms reached from the /volunteer landing page (events, skills). `role` names the form.
const ROLE_REQUIRED = ['name', 'email', 'phone', 'role'];
const ROLES = ['Events and outreach', 'Share your skills'];
const SKIP_KEYS = ['type', 'page', 'website', 'cf_turnstile'];
const answer = (v) => {
  if (Array.isArray(v)) v = v.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()).join(', ');
  else if (typeof v === 'boolean') v = v ? 'yes' : '';
  return typeof v === 'string' && v.trim() ? v.trim().slice(0, 3000) : undefined;
};
function answers(b) {
  const out = {};
  for (const k of Object.keys(b).filter((x) => !SKIP_KEYS.includes(x)).slice(0, 50)) {
    const v = answer(b[k]);
    if (v !== undefined) out[k.slice(0, 40)] = v;
  }
  return out;
}

function row(type, b, meta, cat) {
  if (type === 'volunteer' || type === 'get_involved' || type === 'volunteer_role') {
    const a = answers(b);
    const required = type === 'volunteer' ? VOLUNTEER_REQUIRED : type === 'volunteer_role' ? ROLE_REQUIRED : GET_INVOLVED_REQUIRED;
    if (!email(b.email) || required.some((k) => !a[k])) return null;
    if (type === 'volunteer_role' && !ROLES.includes(a.role)) return null;
    delete a.email;
    return {
      name: clean(b.name, 160),
      email: email(b.email),
      phone: clean(b.phone, 40),
      message: type === 'volunteer' ? 'Volunteer application' : type === 'volunteer_role' ? 'Volunteer: ' + a.role : ('Get involved: ' + a.interests).slice(0, 6000),
      payload: a,
      ...meta,
    };
  }
  if (type === 'donation_intent') {
    const cents = centsFrom(b.amount, cat);
    if (!email(b.email) || cents === null) return null;
    const frequency = b.frequency === 'monthly' && cat.settings.monthly_enabled !== false ? 'monthly' : 'once';
    const m = merch(b, cents, frequency, cat);
    if (!m) return null;
    // Cover the fee (lane AB). amount_cents stays the GIFT. The fee is worked out here from the gift and the chosen
    // method; the browser's own total is never read. api/square-pay.js recomputes it again from the real token type.
    // Bank transfers are one-time only: a monthly gift is always priced as a card.
    const method = b.payment_method === 'ach' && frequency === 'once' ? 'ach' : 'card';
    const feeCovered = b.cover_fee === true;
    return {
      ...m,
      fee_covered: feeCovered,
      fee_cents: feeCovered ? fees.feeFor(method, cents) : 0,
      fund: fundFor(b, m.tier, cat),
      public_token: crypto.randomBytes(24).toString('base64url'),
      first_name: clean(b.first_name, 80),
      last_name: clean(b.last_name, 80),
      email: email(b.email),
      phone: clean(b.phone, 40),
      amount_cents: cents,
      frequency,
      dedication_type: ['honor', 'memory'].includes(b.dedication_type) ? b.dedication_type : null,
      dedication_name: clean(b.dedication_name, 160),
      is_anonymous: !!b.anonymous,
      newsletter_opt_in: !!b.newsletter,
      sms_consent: !!b.sms_consent,
      ...meta,
    };
  }
  if (type === 'report') {
    if (!clean(b.description)) return null;
    return {
      reporter_name: clean(b.reporter_name, 160),
      reporter_email: email(b.reporter_email),
      reporter_phone: clean(b.reporter_phone, 40),
      concern_type: clean(b.concern_type, 80),
      location: clean(b.location, 300),
      incident_datetime: clean(b.incident_datetime, 40),
      description: clean(b.description, 6000),
      ...meta,
    };
  }
  if (type === 'contact') {
    if (!email(b.email || b.reporter_email) || !clean(b.message || b.description)) return null;
    const rest = {};
    for (const k of Object.keys(b).slice(0, 20)) {
      if (k !== 'type' && k !== 'page' && k !== 'website' && typeof b[k] === 'string') rest[k.slice(0, 40)] = b[k].slice(0, 500);
    }
    return {
      name: clean(b.name || b.reporter_name, 160),
      email: email(b.email || b.reporter_email),
      phone: clean(b.phone || b.reporter_phone, 40),
      message: clean(b.message || b.description, 6000),
      payload: rest,
      ...meta,
    };
  }
  if (type === 'newsletter') {
    if (!email(b.email)) return null;
    return { email: email(b.email), first_name: clean(b.first_name, 80), source: clean(b.page, 120), ...meta };
  }
  return null;
}

async function insert(table, record, depth) {
  const wantRow = table === 'donation_intents';
  const res = await fetch(process.env.SUPABASE_URL + '/rest/v1/' + table + (table === 'subscribers' ? '?on_conflict=email' : ''), {
    method: 'POST',
    headers: {
      ...sbHeaders(process.env.SUPABASE_SERVICE_ROLE_KEY),
      'Content-Type': 'application/json',
      Prefer: table === 'subscribers' ? 'resolution=ignore-duplicates,return=minimal' : (wantRow ? 'return=representation' : 'return=minimal'),
    },
    body: JSON.stringify(record),
  });
  if (res.ok) {
    if (!wantRow) return null;
    const rows = await res.json().catch(() => []);
    return rows && rows[0] ? rows[0] : null;
  }
  const text = await res.text();
  // A later SQL file (db/founders.sql, db/funds.sql) is not applied yet, so a column does not exist.
  // Store the gift without that column rather than lose the donor's details.
  if (wantRow && (depth || 0) < 12 && /PGRST204|42703/.test(text)) {
    const m = /'([a-z_0-9]+)' column|column "?([a-z_0-9]+)"?/i.exec(text);
    const col = m && (m[1] || m[2]);
    if (col && OPTIONAL_COLUMNS.includes(col) && col in record) {
      const slim = Object.assign({}, record);
      delete slim[col];
      console.error('intake: column ' + col + ' missing, stored without it. Run db/founders.sql and db/funds.sql.');
      return insert(table, slim, (depth || 0) + 1);
    }
  }
  throw new Error('db ' + res.status + ': ' + text);
}

const SUBJECTS = { volunteer: '[JDF site] New bike patrol application', get_involved: '[JDF site] New get-involved request', volunteer_role: '[JDF site] New volunteer sign-up' };

async function notifyStaff(type, record) {
  if (type === 'report') record = { notice: 'A new concern report was submitted. Read it in the database; contents are not emailed.', concern_type: record.concern_type };
  if (!process.env.RESEND_API_KEY || !process.env.STAFF_NOTIFY_TO || !process.env.EMAIL_FROM) return;
  const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
  let entries = Object.entries(record);
  // Volunteer and get-involved: every answer goes in the email, escaped.
  if ((type === 'volunteer' || type === 'get_involved' || type === 'volunteer_role') && record.payload && typeof record.payload === 'object') entries = entries.concat(Object.entries(record.payload));
  const lines = entries
    .filter(([, v]) => v !== null && v !== undefined && v !== '' && typeof v !== 'object')
    .map(([k, v]) => '<tr><td style="padding:4px 12px 4px 0;color:#64748b">' + esc(k) + '</td><td style="padding:4px 0"><b>' + esc(v) + '</b></td></tr>')
    .join('');
  await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + process.env.RESEND_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: process.env.EMAIL_FROM,
      to: process.env.STAFF_NOTIFY_TO.split(',').map((s) => s.trim()).filter(Boolean),
      subject: SUBJECTS[type] || '[JDF site] New ' + type.replace('_', ' '),
      html: '<table style="font:14px/1.5 Arial,sans-serif">' + lines + '</table>',
    }),
  }).catch(() => {});
}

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


/* 9 Dec 2026 (Brandon): after a gift, the thank-you page asks two optional questions: why they gave, and any feedback or
   questions. The gift's private thank-you token proves it comes from the donor, so no bot check is needed; one note per gift.
   Stored in contact_messages (payload.kind = 'donor_feedback') and emailed to staff with Reply-To set to the donor. */
async function donorFeedback(body, meta) {
  const t = typeof body.t === 'string' ? body.t.trim() : '';
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(t)) return { status: 422, error: 'invalid_fields' };
  const why = clean(body.why, 3000), feedback = clean(body.feedback, 3000);
  if (!why && !feedback) return { status: 422, error: 'empty' };
  const H = sbHeaders(process.env.SUPABASE_SERVICE_ROLE_KEY);
  const base = process.env.SUPABASE_URL + '/rest/v1/';
  const r = await fetch(base + 'donation_intents?select=id,first_name,last_name,email,amount_cents,frequency,fund&public_token=eq.' + encodeURIComponent(t) + '&limit=1', { headers: H });
  const it = r.ok ? (await r.json())[0] : null;
  if (!it) return { status: 404, error: 'not_found' };
  const dup = await fetch(base + 'contact_messages?select=id&payload->>intent_id=eq.' + encodeURIComponent(it.id) + '&limit=1', { headers: H });
  if (dup.ok && (await dup.json()).length) return { status: 200, already: true };
  const share = body.share === true;
  const name = [it.first_name, it.last_name].filter(Boolean).join(' ');
  const amount = '$' + (Number(it.amount_cents || 0) / 100).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 }) + (it.frequency === 'monthly' ? ' monthly' : '');
  await insert('contact_messages', {
    name: name || null, email: it.email || null, message: [why && 'Why I gave: ' + why, feedback && 'Feedback or questions: ' + feedback].filter(Boolean).join('\n\n'),
    payload: { kind: 'donor_feedback', intent_id: it.id, why, feedback, share_ok: share, amount, fund: it.fund || null }, ...meta,
  });
  if (process.env.RESEND_API_KEY && process.env.STAFF_NOTIFY_TO && process.env.EMAIL_FROM) {
    const esc = (x) => String(x).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
    const tr = (k, v) => v ? '<tr><td style="padding:6px 14px 6px 0;color:#64748b;vertical-align:top;white-space:nowrap">' + k + '</td><td style="padding:6px 0">' + esc(v).replace(/\n/g, '<br>') + '</td></tr>' : '';
    await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + process.env.RESEND_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: process.env.EMAIL_FROM,
        to: process.env.STAFF_NOTIFY_TO.split(',').map((x) => x.trim()).filter(Boolean),
        ...(it.email ? { reply_to: it.email } : {}),
        subject: '[JDF site] Donor note from ' + (name || 'a donor') + ' (' + amount + ')',
        html: '<table style="font:14px/1.55 Arial,sans-serif;color:#0f172a">' + tr('Donor', name) + tr('Email', it.email) + tr('Gift', amount) +
          tr('Why they gave', why) + tr('Feedback or questions', feedback) +
          tr('OK to share?', share ? 'Yes, with first name only' : 'No, keep private') + '</table>' +
          '<p style="font:13px Arial,sans-serif;color:#64748b">Reply to this email to answer the donor directly.</p>',
      }),
    }).catch(() => {});
  }
  return { status: 200 };
}

const { verifyTurnstile, clientIp } = require('./_lib/turnstile');

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ ok: false, error: 'method_not_allowed' });
  }
  const blocked = requestGuard(req);
  if (blocked) return res.status(blocked.status).json({ ok: false, error: blocked.error });

  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch (e) { body = null; }
  }
  if (!body || typeof body !== 'object') return res.status(400).json({ ok: false, error: 'bad_json' });

  // Honeypot: a hidden field people never see. Bots fill it; answer OK and store nothing.
  if (typeof body.website === 'string' && body.website.trim()) return res.status(200).json({ ok: true });

  const table = Object.prototype.hasOwnProperty.call(TYPES, body.type) ? TYPES[body.type] : null;
  if (!table) return res.status(400).json({ ok: false, error: 'unknown_type' });
  if (body.type === 'donor_feedback') {
    if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return res.status(503).json({ ok: false, error: 'storage_not_configured' });
    try {
      const out = await donorFeedback(body, { page: clean(body.page, 120), user_agent: clean(req.headers['user-agent'], 300) });
      return res.status(out.status).json(out.status === 200 ? { ok: true } : { ok: false, error: out.error });
    } catch (err) {
      console.error('donor feedback failed', String(err && err.message).slice(0, 12));
      return res.status(502).json({ ok: false, error: 'storage_failed' });
    }
  }
  // Bot check on public forms. Gifts are not checked here: /api/square-pay has its own limits and Square's fraud checks.
  if (body.type !== 'donation_intent' && !(await verifyTurnstile(body.cf_turnstile, clientIp(req)))) return res.status(403).json({ ok: false, error: 'bot_check_failed' });

  const meta = { page: clean(body.page, 120), user_agent: clean(req.headers['user-agent'], 300) };
  let cat = null;
  if (body.type === 'donation_intent') {
    cat = await catalogLib.loadCatalog().catch(() => null) || { ...catalogLib.DEFAULTS, source: 'defaults', foundersTaken: null };
    const asked = Number(typeof body.amount === 'string' ? body.amount.replace(/[$,\s]/g, '') : body.amount);
    if (Number.isFinite(asked) && asked * 100 > cat.settings.max_cents) {
      return res.status(422).json({ ok: false, error: 'amount_too_large', message: 'Online gifts go up to $' + (cat.settings.max_cents / 100).toLocaleString('en-US') + '. For a larger gift, please call (213) 260-0061.' });
    }
  }
  const record = row(body.type, body, meta, cat);
  // A signed-in member gives with their account email, so the gift lands on their profile (never blocks a gift).
  if (record && body.type === 'donation_intent' && /^Bearer\s+\S+/.test(String(req.headers.authorization || '')) && process.env.SUPABASE_URL) {
    try {
      const key = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
      const r = await fetch(process.env.SUPABASE_URL + '/auth/v1/user', { headers: { apikey: key, Authorization: req.headers.authorization } });
      const u = r.ok ? await r.json() : null;
      if (u && u.email && u.email_confirmed_at) record.email = String(u.email).toLowerCase();
    } catch (e) { /* keep the typed email */ }
  }
  if (!record) return res.status(422).json({ ok: false, error: 'invalid_fields' });

  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return res.status(503).json({ ok: false, error: 'storage_not_configured' });
  }

  try {
    if (body.type === 'newsletter') {
      // Double opt-in through the email library instead of a direct insert.
      await require('./_lib/email.js').startSubscription({
        email: record.email, firstName: record.first_name, source: 'newsletter', page: record.source, userAgent: meta.user_agent,
      });
      return res.status(200).json({ ok: true });
    }
    const stored = await insert(table, record);
    if (body.type === 'donation_intent' && record.newsletter_opt_in) {
      // Double opt-in: pending row plus a confirmation email (lane B library).
      await require('./_lib/email.js').startSubscription({
        email: record.email, firstName: record.first_name, source: 'donate', page: meta.page, userAgent: meta.user_agent,
      }).catch(() => {});
    }
    if (body.type === 'donation_intent') {
      // Staff hear about the gift from the Square webhook once it is paid, not about an unpaid intent.
      return res.status(200).json({ ok: true, intentId: stored && stored.id ? stored.id : null, token: stored && stored.public_token ? stored.public_token : null });
    }
    await notifyStaff(body.type, record);
    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error('intake failed', String(err && err.message).slice(0, 12));
    return res.status(502).json({ ok: false, error: 'storage_failed' });
  }
};

module.exports._test = { donorFeedback, requestGuard, row, notifyStaff, centsFrom, fundFor, tierFor, levelHasShirt };
