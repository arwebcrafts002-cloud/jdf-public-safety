/**
 * Training emails, and the date and address-reveal rules they follow.
 *
 * POST /api/training-notify   { session_id }                       a member just registered
 * POST /api/training-notify   { session_id, event: 'cancelled' }   a member just cancelled: email whoever got the seat
 *   A member whose account is still pending may call the first form too: their row is 'requested' (no seat,
 *   db/class-requests.sql) and they get the "request received" email (never an address) plus a staff alert.
 *   Header: Authorization: Bearer <the member's Supabase access token>
 * GET  /api/training-notify                                         scheduled job: reminders and promotion emails
 *   Header: Authorization: Bearer <CRON_SECRET>  (Vercel Cron sends this itself once CRON_SECRET is set)
 *
 * This file is also the shared training library for /api/admin-tools (module.exports.lib).
 *
 * The address rule
 *   A class address is in the private table session_locations. The database shows it to a member only from
 *   address_reveal_hours() before class (db/training.sql, ADDRESS_REVEAL_HOURS = 24), and only with a
 *   confirmed seat. This file never has its own copy of that number: it reads each session's reveal_at from
 *   the database. An address goes into exactly two kinds of email, both to the attendee alone:
 *     - the confirmation (or the "you have a seat" promotion email), and only if the class is already
 *       inside the reveal window;
 *     - the reminder, sent once the window opens.
 *   Request-received, new-class-date, change and cancellation emails, waitlist emails, staff alerts and logs never contain it.
 *
 * Email goes through lane B's shared library: sendTemplate({ template, to, data, idempotencyKey })
 * in ./_lib/email.js, which never throws. It is loaded with import() so this CommonJS file works whether
 * that library is written as an ES module or as CommonJS.
 *
 * Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, RESEND_API_KEY + EMAIL_FROM (used by the email library),
 *      STAFF_NOTIFY_TO (optional), CRON_SECRET (for the scheduled job), SITE_URL (optional, for links).
 */
'use strict';
const crypto = require('node:crypto');

const TZ = 'America/Los_Angeles';
const HOUR = 3600 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const one = (x) => (Array.isArray(x) ? x[0] : x) || null;

/* ------------------------------------------------------------------ */
/* Dates. Classes happen in Los Angeles; servers run in UTC.          */
/* ------------------------------------------------------------------ */
const partsFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
});

// Wall-clock date and time in Los Angeles for an instant: { date: 'YYYY-MM-DD', time: 'HH:MM' }.
function laWall(d) {
  const o = {};
  for (const p of partsFmt.formatToParts(new Date(d))) o[p.type] = p.value;
  return { date: o.year + '-' + o.month + '-' + o.day, time: String(Number(o.hour) % 24).padStart(2, '0') + ':' + o.minute, sec: Number(o.second) };
}

function laOffsetMs(ms) {
  const w = laWall(ms);
  const [y, m, d] = w.date.split('-').map(Number);
  const [h, mi] = w.time.split(':').map(Number);
  return Date.UTC(y, m - 1, d, h, mi, w.sec) - Math.floor(ms / 1000) * 1000;
}

// 'YYYY-MM-DD' + 'HH:MM' typed by staff in Los Angeles time -> the UTC instant (a Date), or null if invalid.
// Daylight saving: a time that does not exist (the skipped hour in March) moves forward an hour, and a time
// that happens twice (the repeated hour in November) means the first one.
function laToUtc(date, time) {
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ''));
  const tm = /^(\d{2}):(\d{2})$/.exec(String(time || ''));
  if (!dm || !tm) return null;
  const y = +dm[1], mo = +dm[2], d = +dm[3], h = +tm[1], mi = +tm[2];
  if (h > 23 || mi > 59) return null;
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const g = new Date(guess);
  if (g.getUTCFullYear() !== y || g.getUTCMonth() !== mo - 1 || g.getUTCDate() !== d) return null;
  const c1 = guess - laOffsetMs(guess);
  const c2 = guess - laOffsetMs(c1);
  const want = dm[0] + ' ' + tm[0];
  const wall = (ms) => { const w = laWall(ms); return w.date + ' ' + w.time; };
  if (wall(c2) === want) return new Date(c2);
  if (wall(c1) === want) return new Date(c1);
  return new Date(Math.max(c1, c2));
}

// Next calendar day of a 'YYYY-MM-DD' string.
function nextDay(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ''));
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3] + 1));
  return d.toISOString().slice(0, 10);
}

const tidy = (s) => String(s).replace(/[  ]/g, ' ');
const fmtDate = (d) => tidy(new Date(d).toLocaleDateString('en-US', { timeZone: TZ, weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }));
const fmtTime = (d) => tidy(new Date(d).toLocaleTimeString('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }));
const fmtStamp = (d) => fmtDate(d) + ' at ' + fmtTime(d);

function fmtLength(min) {
  if (!(min > 0)) return '';
  const h = Math.floor(min / 60), m = min % 60;
  return [h ? h + (h === 1 ? ' hour' : ' hours') : '', m ? m + (m === 1 ? ' minute' : ' minutes') : ''].filter(Boolean).join(' ');
}

function lengthMinutes(s) {
  if (!s || !s.ends_at || !s.starts_at) return null;
  return Math.round((new Date(s.ends_at) - new Date(s.starts_at)) / 60000);
}

/* ------------------------------------------------------------------ */
/* The reveal rule (mirrors locations_read_registered in training.sql) */
/* ------------------------------------------------------------------ */
// reveal_at always comes from the database (the computed column), never from a number in JavaScript.
function revealAt(session) { return session && session.reveal_at ? new Date(session.reveal_at) : null; }

function revealHours(session) {
  const r = revealAt(session);
  return r ? Math.round((new Date(session.starts_at) - r) / HOUR) : null;
}

// Would the database show this member the address right now? The database is what actually enforces it;
// the server asks the same question before it puts an address in an email.
function locationVisible(session, reg, now) {
  const r = revealAt(session);
  if (!r || !session || session.status !== 'scheduled' || !reg || reg.status !== 'confirmed') return false;
  const p = one(reg.profiles);
  if (p && p.status && p.status !== 'approved') return false;
  const t = now.getTime(), start = new Date(session.starts_at).getTime();
  return t >= r.getTime() && t < start + 24 * HOUR;
}

// A reminder (the email that carries the address) is due once the window is open and before class starts.
function reminderDue(session, reg, now) {
  return locationVisible(session, reg, now) && !reg.reminder_sent_at && now.getTime() < new Date(session.starts_at).getTime();
}

/* ------------------------------------------------------------------ */
/* Staff input for a session                                          */
/* ------------------------------------------------------------------ */
const ADDRESSY = /\d+\s+[a-z0-9 .'-]*\b(st|street|ave|avenue|blvd|boulevard|dr|drive|rd|road|way|ln|lane|pl|place|ct|court|suite|ste)\b/i;

// Returns { errors: [field...], session: {...columns}, location: {...} }. `existingStartsAt` lets staff fix a
// session that has already started without tripping the "must be in the future" rule.
function parseSessionInput(b, now, opts) {
  b = b || {};
  const o = opts || {};
  const errors = [];
  const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const track_id = str(b.track_id, 40);
  if (!UUID.test(track_id)) errors.push('type');
  const starts = laToUtc(b.date, b.start);
  if (!starts || starts.getUTCFullYear() < 2024 || starts.getUTCFullYear() > 2100) errors.push('date');
  const len = Number(b.length_minutes);
  if (!Number.isInteger(len) || len < 15 || len > 720) errors.push('length');
  const cap = Number(b.capacity);
  if (!Number.isInteger(cap) || cap < 1 || cap > 500) errors.push('capacity');
  const price = b.price === '' || b.price == null ? 0 : Number(b.price);
  if (!(price >= 0 && price <= 10000)) errors.push('price');
  const status = b.status === 'draft' ? 'draft' : 'scheduled';
  const venue = str(b.venue, 160), address = str(b.address, 240), notes = str(b.arrival_notes, 500), area = str(b.area, 80);
  if (status === 'scheduled' && (!venue || !address)) errors.push('location');
  if (area && ADDRESSY.test(area)) errors.push('area');
  const sameStart = starts && o.existingStartsAt && new Date(o.existingStartsAt).getTime() === starts.getTime();
  if (starts && !sameStart && starts.getTime() <= now.getTime()) errors.push('past');
  return {
    errors,
    session: {
      track_id,
      title: str(b.title, 120) || null,
      starts_at: starts ? starts.toISOString() : null,
      ends_at: starts && len > 0 ? new Date(starts.getTime() + len * 60000).toISOString() : null,
      capacity: cap,
      price_cents: Math.round(price * 100),
      area: area || null,
      status,
    },
    location: { venue: venue || null, address: address || null, arrival_notes: notes || null },
  };
}

// What changed between two versions of a session, in words that matter to an attendee.
function sessionChanges(before, after) {
  const t = (x) => (x ? new Date(x).getTime() : null);
  const lb = one(before.session_locations) || before, la = one(after.session_locations) || after;
  const out = [];
  if (t(before.starts_at) !== t(after.starts_at)) out.push('time');
  if (lengthMinutes(before) !== lengthMinutes(after)) out.push('length');
  if ((before.title || '') !== (after.title || '')) out.push('title');
  if ((before.track_id || '') !== (after.track_id || '')) out.push('type');
  if ((lb.venue || '') !== (la.venue || '') || (lb.address || '') !== (la.address || '') || (lb.arrival_notes || '') !== (la.arrival_notes || '')) out.push('location');
  return out;
}

// Plain sentences for the change email. Never includes the venue, the address or the arrival notes.
function changeLines(changes, s) {
  const h = revealHours(s);
  const lines = [];
  if (changes.includes('time')) lines.push('New date and time: ' + fmtStamp(s.starts_at) + ' (Pacific).');
  if (changes.includes('length') && lengthMinutes(s)) lines.push('New length: ' + fmtLength(lengthMinutes(s)) + '.');
  if (changes.includes('title')) lines.push('New name: ' + sessionName(s) + '.');
  if (changes.includes('type')) lines.push('New class type: ' + ((one(s.training_tracks) || {}).name || 'see your schedule') + '.');
  if (changes.includes('location')) {
    lines.push('The location has changed. For everyone\'s safety the address is not in this email. ' +
      (h ? 'It is in your reminder, sent ' + h + ' hours before class, and on your schedule page from then.' : 'It is in your reminder before class.'));
  }
  return lines;
}

function utcStamp(d) { return new Date(d).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, ''); }

// "Add to calendar" link. Deliberately has no location.
function calendarUrl(s) {
  const start = new Date(s.starts_at), end = s.ends_at ? new Date(s.ends_at) : new Date(start.getTime() + HOUR);
  const h = revealHours(s);
  return 'https://calendar.google.com/calendar/render?action=TEMPLATE' +
    '&text=' + encodeURIComponent(sessionName(s) + ' (JDF training)') +
    '&dates=' + utcStamp(start) + '/' + utcStamp(end) +
    '&details=' + encodeURIComponent('JDF Public Safety training.' + (h ? ' The location is emailed to you ' + h + ' hours before class.' : ''));
}

const sessionName = (s) => (s && (s.title || (one(s.training_tracks) || {}).name)) || 'JDF training';

/* ------------------------------------------------------------------ */
/* Supabase (plain fetch, server key; never sent to a browser)        */
/* ------------------------------------------------------------------ */
// A new secret key (sb_secret_...) goes on the apikey header only. A legacy service_role JWT goes on both
// headers. `bearer` is a signed-in user's token.
const sbHeaders = (key, bearer) => Object.assign(
  { apikey: key },
  bearer ? { Authorization: 'Bearer ' + bearer } : (String(key).startsWith('sb_') ? {} : { Authorization: 'Bearer ' + key })
);

// An error that carries only a status, a Postgres/PostgREST code and (for "missing" errors) the name of the
// table or column. Never row data, so it is safe to log and to show staff.
function dbError(status, text) {
  let j = {};
  try { j = JSON.parse(text); } catch (e) { /* not json */ }
  const err = new Error('db ' + status + (j.code ? ' ' + j.code : ''));
  err.status = status;
  err.code = j.code || '';
  const msg = String(j.message || '');
  const m = /table '(?:public\.)?([a-z0-9_]+)'/i.exec(msg) || /relation "?(?:public\.)?([a-z0-9_]+)"? does not exist/i.exec(msg) ||
    /column (?:[a-z0-9_]+\.)?"?([a-z0-9_]+)"? does not exist/i.exec(msg) || /find the '([a-z0-9_]+)' column/i.exec(msg);
  err.object = m ? m[1] : '';
  return err;
}

function makeDb(env) {
  const base = String(env.SUPABASE_URL || '').replace(/\/+$/, '');
  const key = env.SUPABASE_SERVICE_ROLE_KEY;

  async function rest(path, o) {
    o = o || {};
    const headers = Object.assign(sbHeaders(key), { 'Content-Type': 'application/json' });
    if (o.prefer) headers.Prefer = o.prefer;
    const res = await fetch(base + '/rest/v1/' + path, { method: o.method || 'GET', headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
    const text = await res.text();
    if (!res.ok) throw dbError(res.status, text);
    return text ? JSON.parse(text) : null;
  }

  // Every row of a query, 1000 at a time (the API's page size). The query must have an order.
  async function restAll(path, cap) {
    const max = cap || 20000, out = [];
    for (let off = 0; off < max; off += 1000) {
      const rows = await rest(path + (path.includes('?') ? '&' : '?') + 'limit=1000&offset=' + off);
      out.push(...rows);
      if (rows.length < 1000) break;
    }
    return out;
  }

  // The signed-in user behind a token, checked by Supabase Auth (signature and expiry). null if not valid.
  async function authUser(token) {
    const res = await fetch(base + '/auth/v1/user', { headers: sbHeaders(key, token) });
    if (res.status === 401 || res.status === 403 || res.status === 400 || res.status === 404) return null;
    if (!res.ok) throw dbError(res.status, '');
    return res.json();
  }

  async function authAdmin(path) {
    const res = await fetch(base + '/auth/v1/admin/' + path, { headers: sbHeaders(key) });
    const text = await res.text();
    if (!res.ok) throw dbError(res.status, text);
    return text ? JSON.parse(text) : null;
  }

  // POST to Supabase Auth with the server key, e.g. authPost('invite?redirect_to=...', { email }).
  async function authPost(path, body) {
    const res = await fetch(base + '/auth/v1/' + path, { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, sbHeaders(key)), body: JSON.stringify(body || {}) });
    const text = await res.text();
    if (!res.ok) throw dbError(res.status, text);
    return text ? JSON.parse(text) : null;
  }

  // Every auth user, for the member list (email confirmed? last sign-in?).
  async function authUsers() {
    const out = [];
    for (let page = 1; page <= 50; page++) {
      const r = await authAdmin('users?page=' + page + '&per_page=1000');
      const users = Array.isArray(r) ? r : (r && r.users) || [];
      out.push(...users);
      if (users.length < 1000) break;
    }
    return out;
  }

  return { rest, restAll, authUser, authAdmin, authUsers, authPost };
}

/* ------------------------------------------------------------------ */
/* Email                                                              */
/* ------------------------------------------------------------------ */
let emailLib = null;
let senderOverride = null;   // tests only

async function sendTemplate(args) {
  if (senderOverride) return senderOverride(args);
  let fn;
  try {
    if (!emailLib) emailLib = await import('./_lib/email.js');
    fn = emailLib.sendTemplate || (emailLib.default && emailLib.default.sendTemplate);
  } catch (e) {
    return { ok: false, error: 'email_library_missing' };
  }
  if (typeof fn !== 'function') return { ok: false, error: 'email_library_missing' };
  try {
    const r = await fn(args);
    return r && typeof r === 'object' ? r : { ok: false, error: 'email_bad_result' };
  } catch (e) {
    return { ok: false, error: 'email_threw' };
  }
}

function setSender(fn) { senderOverride = fn || null; }

const emailConfigured = (env) => !!(senderOverride || (env.RESEND_API_KEY && env.EMAIL_FROM));

function makeCtx(env, extra) {
  return Object.assign({ env, db: makeDb(env), send: sendTemplate, now: () => new Date() }, extra || {});
}

const siteUrl = (env) => String(env.SITE_URL || 'https://www.lajdf.com').replace(/\/+$/, '');

function tally() { return { sent: 0, failed: 0, skipped: 0, errors: {} }; }
function fail(t, code) { t.failed++; t.errors[code] = (t.errors[code] || 0) + 1; }

/* ------------------------------------------------------------------ */
/* Training emails                                                    */
/* ------------------------------------------------------------------ */
const SESSION_SELECT = 'id,title,status,starts_at,ends_at,capacity,price_cents,area,track_id,created_at,updated_at,cancelled_at,reveal_at,' +
  'training_tracks(name,audience),session_locations(venue,address,arrival_notes)';
const REG_SELECT = 'id,session_id,user_id,status,created_at,notified_at,promoted_at,reminder_sent_at,profiles(email,full_name,status)';

async function getSession(db, id) {
  if (!UUID.test(String(id))) return null;
  const r = await db.rest('training_sessions?select=' + SESSION_SELECT + '&id=eq.' + id);
  return r[0] || null;
}

function firstName(p) { const n = String((p && p.full_name) || '').trim().split(/\s+/)[0]; return n || 'there'; }
const refId = (reg) => 'T-' + String(reg.id).slice(0, 8).toUpperCase();

// Merge tags every training email shares. No address here.
function baseData(env, s, reg) {
  const p = one(reg.profiles) || {};
  const site = siteUrl(env);
  return {
    first_name: firstName(p),
    session_name: sessionName(s),
    session_type: (one(s.training_tracks) || {}).name || '',
    session_date: fmtDate(s.starts_at),
    session_time: fmtTime(s.starts_at) + (s.ends_at ? ' to ' + fmtTime(s.ends_at) : '') + ' (Pacific)',
    session_length: fmtLength(lengthMinutes(s)),
    area: s.area || '',
    reference_id: refId(reg),
    schedule_url: site + '/trainings.html',
    cancel_url: site + '/trainings.html',
    site_url: site,
  };
}

// The address merge tags. Only ever called for the attendee's own confirmation or reminder.
function addressData(s) {
  const l = one(s.session_locations) || {};
  return { session_location: [l.venue, l.address].filter(Boolean).join(', '), arrival_notes: l.arrival_notes || '' };
}

function laterText(s) {
  const h = revealHours(s), r = revealAt(s);
  return h && r ? 'Emailed to you ' + h + ' hours before class (' + fmtStamp(r) + ')' : 'Emailed to you before class';
}

const memberEmail = (reg) => String((one(reg.profiles) || {}).email || '').trim();
const memberOk = (reg) => { const p = one(reg.profiles); return !!(p && p.status === 'approved' && memberEmail(reg)); };

// Set a "sent" stamp only if it is still empty. Returns true for the one caller that wins.
async function claim(db, regId, field, filters, extraBody) {
  const body = Object.assign({ [field]: new Date().toISOString() }, extraBody || {});
  const rows = await db.rest('registrations?id=eq.' + regId + '&' + field + '=is.null' + (filters || ''), { method: 'PATCH', body, prefer: 'return=representation' });
  return Array.isArray(rows) && rows.length > 0;
}

async function release(db, regId, fields) {
  const body = {};
  for (const f of fields) body[f] = null;
  await db.rest('registrations?id=eq.' + regId, { method: 'PATCH', body, prefer: 'return=minimal' }).catch(() => {});
}

// The seat email: a fresh confirmation, or "you have a seat" after the waitlist. Carries the address only
// when the class is already inside the reveal window; then it also counts as the reminder.
async function sendSeatEmail(ctx, s, reg, promoted, t) {
  const now = ctx.now();
  const reveal = locationVisible(s, reg, now);
  const alsoReminder = reveal ? { reminder_sent_at: now.toISOString() } : null;
  if (!(await claim(ctx.db, reg.id, 'notified_at', '&status=eq.confirmed', alsoReminder))) { t.skipped++; return false; }
  const data = Object.assign(baseData(ctx.env, s, reg), {
    signup_type: promoted ? 'Waitlist seat' : 'Seat',
    party_size: '1',
    calendar_url: calendarUrl(s),
  }, reveal ? addressData(s) : { session_location: laterText(s), arrival_notes: '' });
  const key = promoted ? 'training-promoted:' + reg.id + ':' + reg.promoted_at : 'training-confirm:' + reg.id + ':' + reg.created_at;
  const r = await ctx.send({ template: 'training-signup-confirmation', to: memberEmail(reg), data, idempotencyKey: key });
  if (r && r.ok) { t.sent++; return true; }
  await release(ctx.db, reg.id, reveal ? ['notified_at', 'reminder_sent_at'] : ['notified_at']);
  fail(t, (r && r.error) || 'email_failed');
  return false;
}

// Staff alert. Never contains an address.
async function staffAlert(ctx, info) {
  const to = String(ctx.env.STAFF_NOTIFY_TO || '').split(',').map((x) => x.trim()).filter(Boolean);
  for (const addr of to) {
    await ctx.send({
      template: 'internal-staff-notification',
      to: addr,
      data: {
        event_type: info.event_type, summary: info.summary, session_name: info.session_name || '',
        contact_name: info.contact_name || '', contact_email: info.contact_email || '',
        submitted_at: fmtStamp(ctx.now()), admin_url: siteUrl(ctx.env) + '/admin.html' + (info.admin_path || '#classes'),
      },
      idempotencyKey: 'staff:' + info.key + ':' + addr,
    });
  }
}

async function sendWaitlistEmail(ctx, s, reg, t) {
  if (!(await claim(ctx.db, reg.id, 'notified_at', '&status=eq.waitlist'))) { t.skipped++; return false; }
  const r = await ctx.send({ template: 'training-waitlist', to: memberEmail(reg), data: baseData(ctx.env, s, reg), idempotencyKey: 'training-waitlist:' + reg.id + ':' + reg.created_at });
  if (r && r.ok) { t.sent++; return true; }
  await release(ctx.db, reg.id, ['notified_at']);
  fail(t, (r && r.error) || 'email_failed');
  return false;
}

// A member whose account is still pending asked for a seat (db/class-requests.sql: status 'requested', no seat).
// They get "we have your request" (no address, ever: they hold no seat) and staff get an alert. notified_at
// marks it sent; approval (on_profile_approved) clears it again, so the confirmation that follows is sent too.
const pendingOk = (reg) => { const p = one(reg.profiles); return !!(p && p.status === 'pending' && memberEmail(reg)); };

async function requestReceived(ctx, s, reg) {
  const t = tally();
  if (!pendingOk(reg)) return { status: 403, error: 'not_allowed' };
  if (!(await claim(ctx.db, reg.id, 'notified_at', '&status=eq.requested'))) return { status: 200, already_sent: true };
  const classes = siteUrl(ctx.env) + '/account.html#classes';
  const data = Object.assign(baseData(ctx.env, s, reg), { schedule_url: classes, cancel_url: classes });
  const r = await ctx.send({ template: 'training-request-received', to: memberEmail(reg), data, idempotencyKey: 'training-request:' + reg.id + ':' + reg.created_at });
  if (!(r && r.ok)) {
    await release(ctx.db, reg.id, ['notified_at']);
    fail(t, (r && r.error) || 'email_failed');
    return { status: 502, error: 'email_failed', tally: t };
  }
  t.sent++;
  const p = one(reg.profiles) || {};
  await staffAlert(ctx, {
    event_type: 'Class request (account pending)', key: 'request:' + reg.id + ':' + reg.created_at,
    summary: (p.full_name || p.email) + ' asked for a seat in ' + sessionName(s) + ', ' + fmtStamp(s.starts_at) + '. Their account is waiting for approval, so the request holds no seat yet. Approve or block them under Approvals.',
    session_name: sessionName(s), contact_name: p.full_name || '', contact_email: p.email || '', admin_path: '#approvals?status=pending',
  });
  return { status: 200, tally: t };
}

// Seat and waitlist emails still owed: rows with notified_at empty. This is how members whose requests turned
// into seats on approval (on_profile_approved sets notified_at = null) hear about it. Safe to call any time: each
// row is claimed before its email goes out, so nothing is sent twice. `userId` limits it to one member.
async function flushConfirmations(ctx, userId) {
  const t = tally();
  if (!emailConfigured(ctx.env)) { t.errors.email_not_configured = 1; return t; }
  const q = 'registrations?select=' + REG_SELECT + '&status=in.(confirmed,waitlist)&notified_at=is.null' +
    (userId && UUID.test(String(userId)) ? '&user_id=eq.' + userId : '') + '&order=created_at&limit=500';
  const regs = await ctx.db.rest(q);
  const cache = {};
  for (const reg of regs) {
    const s = cache[reg.session_id] || (cache[reg.session_id] = await getSession(ctx.db, reg.session_id));
    if (!s || s.status !== 'scheduled' || new Date(s.starts_at) <= ctx.now() || !memberOk(reg)) { t.skipped++; continue; }
    if (reg.status === 'confirmed') await sendSeatEmail(ctx, s, reg, !!reg.promoted_at, t);
    else await sendWaitlistEmail(ctx, s, reg, t);
  }
  return t;
}

/* ---------- "A new class date was posted", to the interest list (db/class-requests.sql, class_interest) ---------- */
// Everyone on the interest list whose account is pending or approved (never blocked), and who is not already
// registered for this session, gets one email per session. The idempotency key is session + member, and
// email_sends is the record (the email library refuses a key it has already sent). No address, ever.
const ANNOUNCE_PREFIX = 'training-new-date:';
const announceKey = (sessionId, userId) => ANNOUNCE_PREFIX + sessionId + ':' + userId;

async function announcePlan(ctx, sessionId) {
  const s = await getSession(ctx.db, sessionId);
  if (!s) return { error: 'not_found' };
  if (s.status !== 'scheduled' || new Date(s.starts_at) <= ctx.now()) return { error: 'session_not_open' };
  let pub = null;
  try { pub = ((await ctx.db.rest('training_sessions?select=publish_at&id=eq.' + sessionId))[0] || {}).publish_at || null; } catch (e) { /* db/calendar.sql not applied */ }
  if (pub && new Date(pub) > ctx.now()) return { error: 'not_published_yet' };
  const [interest, regs] = await Promise.all([
    ctx.db.restAll('class_interest?select=user_id,created_at&order=created_at'),
    ctx.db.rest('registrations?select=user_id,status&session_id=eq.' + sessionId + '&status=neq.cancelled'),
  ]);
  const ids = interest.map((x) => x.user_id).filter((id) => UUID.test(String(id)));
  const profiles = {};
  for (let i = 0; i < ids.length; i += 200) {
    const rows = await ctx.db.rest('profiles?select=id,email,full_name,status&id=in.(' + ids.slice(i, i + 200).join(',') + ')');
    for (const p of rows) profiles[p.id] = p;
  }
  const head = ANNOUNCE_PREFIX + sessionId + ':';
  let sentBefore = new Set();
  try {
    const rows = await ctx.db.restAll('email_sends?select=idempotency_key&status=eq.sent&idempotency_key=like.' + encodeURIComponent(head + '*') + '&order=idempotency_key');
    sentBefore = new Set(rows.map((r) => String(r.idempotency_key).slice(head.length)));
  } catch (e) { /* no email log yet: the email library still refuses a repeat key */ }
  const registered = new Set(regs.map((r) => r.user_id));
  const plan = { session: s, to: [], blocked: 0, registered: 0, already: 0, no_email: 0 };
  for (const id of ids) {
    const p = profiles[id];
    if (!p || !['pending', 'approved'].includes(p.status)) { plan.blocked++; continue; }
    if (registered.has(id)) { plan.registered++; continue; }
    if (sentBefore.has(id)) { plan.already++; continue; }
    if (!String(p.email || '').trim()) { plan.no_email++; continue; }
    plan.to.push(p);
  }
  return plan;
}

// opts.preview: counts only, sends nothing. opts.budgetMs: stop before the function runs out of time; `remaining`
// says how many are left, and running it again picks up there (whoever was already emailed is skipped).
async function announceSession(ctx, sessionId, opts) {
  const o = opts || {};
  if (!UUID.test(String(sessionId || ''))) return { error: 'bad_id' };
  const plan = await announcePlan(ctx, sessionId);
  if (plan.error) return { error: plan.error };
  const counts = { recipients: plan.to.length, already_sent: plan.already, already_registered: plan.registered, not_eligible: plan.blocked + plan.no_email };
  if (o.preview) return Object.assign({ preview: true }, counts);
  const t = tally();
  if (!emailConfigured(ctx.env)) { t.errors.email_not_configured = 1; return Object.assign({ tally: t, remaining: plan.to.length }, counts); }
  const s = plan.session, site = siteUrl(ctx.env), started = Date.now(), budget = o.budgetMs || 8000;
  let i = 0;
  for (; i < plan.to.length; i++) {
    if (Date.now() - started > budget) break;
    const p = plan.to[i];
    const data = {
      first_name: firstName(p), session_name: sessionName(s), session_type: (one(s.training_tracks) || {}).name || '',
      session_date: fmtDate(s.starts_at), session_time: fmtTime(s.starts_at) + (s.ends_at ? ' to ' + fmtTime(s.ends_at) : '') + ' (Pacific)',
      session_length: fmtLength(lengthMinutes(s)), area: s.area || '', classes_url: site + '/account.html#classes', site_url: site,
    };
    const r = await ctx.send({ template: 'training-new-date', to: String(p.email).trim(), data, idempotencyKey: announceKey(s.id, p.id) });
    if (r && r.ok) { if (r.duplicate) t.skipped++; else t.sent++; } else fail(t, (r && r.error) || 'email_failed');
  }
  return Object.assign({ tally: t, remaining: plan.to.length - i }, counts);
}

// A member registered (called by the member's own browser, identity already checked).
async function confirmRegistration(ctx, sessionId, userId) {
  const t = tally();
  const regs = await ctx.db.rest('registrations?select=' + REG_SELECT + '&session_id=eq.' + sessionId + '&user_id=eq.' + userId);
  const reg = regs[0];
  if (!reg || reg.status === 'cancelled') return { status: 404, error: 'no_registration' };
  const s = await getSession(ctx.db, sessionId);
  if (!s || s.status !== 'scheduled' || new Date(s.starts_at) <= ctx.now()) return { status: 404, error: 'no_session' };
  if (reg.status === 'requested') return requestReceived(ctx, s, reg);
  if (!memberOk(reg)) return { status: 403, error: 'not_approved' };

  if (reg.status === 'confirmed') {
    await sendSeatEmail(ctx, s, reg, !!reg.promoted_at, t);
  } else {
    await sendWaitlistEmail(ctx, s, reg, t);
  }
  if (!t.sent && !t.failed) return { status: 200, already_sent: true };
  if (t.sent) {
    const p = one(reg.profiles) || {};
    await staffAlert(ctx, {
      event_type: 'Training registration', key: 'reg:' + reg.id + ':' + reg.created_at,
      summary: (p.full_name || p.email) + ' is ' + (reg.status === 'confirmed' ? 'confirmed' : 'on the waitlist') + ' for ' + sessionName(s) + ', ' + fmtStamp(s.starts_at) + '.',
      session_name: sessionName(s), contact_name: p.full_name || '', contact_email: p.email || '',
    });
  }
  return t.failed ? { status: 502, error: 'email_failed', tally: t } : { status: 200, tally: t };
}

// Email every member promoted from the waitlist who has not been told yet. Safe to call any time, from
// anywhere: it only ever emails seats the database itself promoted, once each.
async function flushPromotions(ctx, sessionId) {
  const t = tally();
  if (!emailConfigured(ctx.env)) { t.errors.email_not_configured = 1; return t; }
  const q = 'registrations?select=' + REG_SELECT + '&status=eq.confirmed&promoted_at=not.is.null&notified_at=is.null' +
    (sessionId ? '&session_id=eq.' + sessionId : '') + '&order=promoted_at&limit=500';
  const regs = await ctx.db.rest(q);
  const cache = {};
  for (const reg of regs) {
    const s = cache[reg.session_id] || (cache[reg.session_id] = await getSession(ctx.db, reg.session_id));
    if (!s || s.status !== 'scheduled' || new Date(s.starts_at) <= ctx.now() || !memberOk(reg)) { t.skipped++; continue; }
    await sendSeatEmail(ctx, s, reg, true, t);
  }
  return t;
}

// Reminders: once a class is inside its reveal window, each confirmed member gets one email with the address.
async function sendDueReminders(ctx, sessionId) {
  const t = tally();
  if (!emailConfigured(ctx.env)) { t.errors.email_not_configured = 1; return t; }
  const now = ctx.now();
  let q = 'training_sessions?select=' + SESSION_SELECT + '&status=eq.scheduled&starts_at=gt.' + now.toISOString() +
    '&starts_at=lte.' + new Date(now.getTime() + 30 * 24 * HOUR).toISOString() + '&order=starts_at&limit=200';
  if (sessionId) q += '&id=eq.' + sessionId;
  const sessions = (await ctx.db.rest(q)).filter((s) => revealAt(s) && revealAt(s) <= now);
  for (const s of sessions) {
    const regs = await ctx.db.rest('registrations?select=' + REG_SELECT + '&session_id=eq.' + s.id + '&status=eq.confirmed&reminder_sent_at=is.null&order=created_at');
    for (const reg of regs) {
      if (!memberOk(reg) || !reminderDue(s, reg, now)) { t.skipped++; continue; }
      if (!(await claim(ctx.db, reg.id, 'reminder_sent_at', '&status=eq.confirmed'))) { t.skipped++; continue; }
      const data = Object.assign(baseData(ctx.env, s, reg), addressData(s), { hours_before: String(revealHours(s) || '') });
      const r = await ctx.send({ template: 'training-reminder', to: memberEmail(reg), data, idempotencyKey: 'training-reminder:' + reg.id + ':' + s.starts_at });
      if (r && r.ok) t.sent++; else { await release(ctx.db, reg.id, ['reminder_sent_at']); fail(t, (r && r.error) || 'email_failed'); }
    }
  }
  return t;
}

async function activeRegs(ctx, sessionId) {
  // Requests from pending accounts (db/class-requests.sql) hear about changes and cancellations too. Never an address.
  const regs = await ctx.db.rest('registrations?select=' + REG_SELECT + '&session_id=eq.' + sessionId + '&status=in.(confirmed,waitlist,requested)&order=created_at');
  return regs.filter((r) => (r.status === 'requested' ? pendingOk(r) : memberOk(r)));
}

// Staff changed a session. No address in this email, ever.
async function sendChangeNotices(ctx, s, changes) {
  const t = tally();
  if (!emailConfigured(ctx.env)) { t.errors.email_not_configured = 1; return t; }
  const lines = changeLines(changes, s);
  if (!lines.length) return t;
  for (const reg of await activeRegs(ctx, s.id)) {
    const data = Object.assign(baseData(ctx.env, s, reg), {
      changes: lines.join('\n'),
      seat_status: reg.status === 'confirmed' ? 'Your seat is still confirmed.' : reg.status === 'requested' ? 'Your request is still on file. It becomes a seat, or a place on the waitlist, when your account is approved.' : 'You are still on the waitlist.',
    });
    const r = await ctx.send({ template: 'training-session-changed', to: memberEmail(reg), data, idempotencyKey: 'training-change:' + reg.id + ':' + s.updated_at });
    if (r && r.ok) t.sent++; else fail(t, (r && r.error) || 'email_failed');
  }
  return t;
}

// Staff cancelled a session. No address.
async function sendCancelNotices(ctx, s, reason) {
  const t = tally();
  if (!emailConfigured(ctx.env)) { t.errors.email_not_configured = 1; return t; }
  for (const reg of await activeRegs(ctx, s.id)) {
    const data = Object.assign(baseData(ctx.env, s, reg), { reason: String(reason || '').slice(0, 300) });
    const r = await ctx.send({ template: 'training-session-cancelled', to: memberEmail(reg), data, idempotencyKey: 'training-cancel:' + reg.id });
    if (r && r.ok) t.sent++; else fail(t, (r && r.error) || 'email_failed');
  }
  return t;
}

/* ------------------------------------------------------------------ */
/* Endpoint                                                           */
/* ------------------------------------------------------------------ */
function cronAuthorized(req, env) {
  const want = String(env.CRON_SECRET || '');
  const got = String((req.headers && req.headers.authorization) || '').replace(/^Bearer\s+/i, '');
  if (!want || !got) return false;
  const a = crypto.createHash('sha256').update(got).digest(), b = crypto.createHash('sha256').update(want).digest();
  return crypto.timingSafeEqual(a, b);
}

// `opts.ctx` lets the offline tests supply a fake database, sender and clock. Vercel never passes it.
async function handler(req, res, opts) {
  res.setHeader('Cache-Control', 'no-store');
  const env = process.env;
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return res.status(503).json({ ok: false, error: 'not_configured' });
  const ctx = makeCtx(env, opts && opts.ctx);

  try {
    if (req.method === 'GET') {
      if (!env.CRON_SECRET) return res.status(503).json({ ok: false, error: 'cron_not_configured' });
      if (!cronAuthorized(req, env)) return res.status(401).json({ ok: false, error: 'unauthorized' });
      const promotions = await flushPromotions(ctx);
      const reminders = await sendDueReminders(ctx);
      return res.status(200).json({ ok: true, promotions, reminders });
    }
    if (req.method !== 'POST') { res.setHeader('Allow', 'GET, POST'); return res.status(405).json({ ok: false }); }
    if (!emailConfigured(env)) return res.status(503).json({ ok: false, error: 'email_not_configured' });

    const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    let body = req.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
    body = body || {};
    const sessionId = typeof body.session_id === 'string' ? body.session_id : '';
    const event = body.event === 'cancelled' ? 'cancelled' : 'registered';
    if (!token || token.length > 4096 || !UUID.test(sessionId)) return res.status(400).json({ ok: false, error: 'bad_request' });

    const user = await ctx.db.authUser(token);
    if (!user || !UUID.test(String(user.id))) return res.status(401).json({ ok: false, error: 'not_signed_in' });
    // The member must still be approved, or pending for a seat request (db/class-requests.sql). A blocked member
    // gets nothing, even with an old token.
    const prof = await ctx.db.rest('profiles?select=status&id=eq.' + user.id);
    const pst = prof[0] && prof[0].status;
    if (!user.email_confirmed_at || !(pst === 'approved' || (pst === 'pending' && event === 'registered'))) return res.status(403).json({ ok: false, error: 'not_approved' });

    if (event === 'cancelled') {
      // The database already moved the next member up; this only sends the email they are owed.
      await flushPromotions(ctx, sessionId);
      return res.status(200).json({ ok: true });
    }
    const out = await confirmRegistration(ctx, sessionId, user.id);
    if (out.error) return res.status(out.status).json({ ok: false, error: out.error });
    return res.status(200).json(out.already_sent ? { ok: true, already_sent: true } : { ok: true });
  } catch (err) {
    console.error('training-notify failed', String((err && err.message) || '').slice(0, 40));
    return res.status(502).json({ ok: false, error: 'failed' });
  }
}

module.exports = handler;
module.exports.lib = {
  TZ, HOUR, UUID, one, laWall, laToUtc, nextDay, fmtDate, fmtTime, fmtStamp, fmtLength, lengthMinutes,
  revealAt, revealHours, locationVisible, reminderDue, parseSessionInput, sessionChanges, changeLines, calendarUrl,
  sessionName, sbHeaders, dbError, makeDb, makeCtx, sendTemplate, setSender, emailConfigured, siteUrl,
  SESSION_SELECT, REG_SELECT, getSession, confirmRegistration, flushPromotions, sendDueReminders,
  sendChangeNotices, sendCancelNotices, staffAlert, baseData, addressData, cronAuthorized,
  requestReceived, flushConfirmations, announcePlan, announceSession, announceKey, ANNOUNCE_PREFIX,
};
