/**
 * POST /api/admin-tools   { action: '<name>', ...params }
 * Header: Authorization: Bearer <the staff member's Supabase access token>
 *
 * The one server endpoint behind admin.html and admin-donations.html.
 *
 * Every call, before anything else:
 *   1. Supabase Auth checks the token (signature, expiry) and says whose it is.
 *   2. That person's profile is re-read with the server key: role 'staff', status 'approved', and a confirmed
 *      email address. Anything else is refused (403). Nothing from the browser is trusted for this.
 * Only then does the action run, with the server's secret key, which never leaves this function.
 *
 * Actions (see ACTIONS at the bottom): me, tracks.list, sessions.list, sessions.attendees, sessions.save, sessions.cancel, sessions.calendar,
 * registrations.remove, reminders.run, members.list, members.set_status, members.note, reports.list,
 * reports.set_status, messages.list, subscribers.list, donations.list, donors.list, settings.get,
 * settings.save_funds, settings.save_levels, settings.save_link, founders.review, founders.release, statements.run,
 * requests.list, interest.list, sessions.announce (class requests and the interest list, db/class-requests.sql).
 * Every *.list action accepts format: 'csv' and then answers with a CSV file instead of JSON.
 * Paging (lane R): donations.list, inbox.list, members.list, sessions.list (+ attendees_limit), sessions.attendees and
 * founders.review take limit and offset (and sort, dir where the table sorts) and answer one page plus `total`, after
 * filtering and sorting every matching row. A CSV ignores limit and offset and holds every matching row.
 *
 * Never logged: addresses, names, emails, message text. Errors log only the action and a short code.
 * Staff actions are written to staff_audit (db/admin.sql) without addresses or message bodies.
 *
 * Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (+ the email variables used by training-notify.js).
 */
'use strict';
const T = require('./training-notify.js').lib;
const PM = require('./_lib/pay-method.js');   // lane AD: how the donor paid

/* ------------------------------------------------------------------ */
/* Lane A's donation settings tables. Each role is matched against a   */
/* short list of likely column names, so a rename in db/funds.sql only */
/* needs a name added here. Seen on the JDF project, 12 Nov 2026:      */
/*   funds (slug, label, description, sort, active)                    */
/*   giving_levels (slug, name, min_cents, items, shirt, sort, active) */
/*   donation_settings (id = true, founder_min_cents, ...); the hosted */
/*   link column hosted_checkout_url is added by db/admin.sql.         */
/* ------------------------------------------------------------------ */
const ENABLED = ['enabled', 'active', 'is_active', 'is_enabled', 'visible', 'shown'];
const SORT = ['sort', 'sort_order', 'position', 'display_order', 'order_index'];
const FUND_COLS = { key: ['slug', 'code', 'key', 'id'], label: ['label', 'name', 'title', 'display_name'], enabled: ENABLED, sort: SORT };
const LEVEL_COLS = {
  key: ['slug', 'code', 'tier', 'key', 'id'], label: ['label', 'name', 'title'],
  cents: ['min_cents', 'amount_cents', 'minimum_cents', 'min_amount_cents', 'threshold_cents'],
  dollars: ['min_amount', 'amount', 'minimum', 'min_dollars', 'amount_dollars'],
  description: ['description', 'items', 'blurb', 'summary', 'perks'], enabled: ENABLED, sort: SORT,
};
const SETTINGS_COLS = {
  key: ['id', 'singleton', 'one_row', 'lock'],
  url: ['hosted_checkout_url', 'square_hosted_url', 'hosted_link', 'square_link_url', 'fallback_checkout_url', 'checkout_url'],
};
const LOCKED_LEVEL_AMOUNTS = ['founder'];   // the founder minimum is also in assign_founder_number(); change both together
const CHECKOUT_HOSTS = [/^checkout\.square\.site$/, /^square\.link$/, /^([a-z0-9-]+\.)*square\.site$/, /^([a-z0-9-]+\.)*squareup\.com$/, /^([a-z0-9-]+\.)*squareupsandbox\.com$/];

const has = (row, c) => !!row && Object.prototype.hasOwnProperty.call(row, c);
const pickCol = (rows, list) => { const r = (rows || [])[0]; return (r && list.find((c) => has(r, c))) || null; };
function detect(rows, spec) { const out = {}; for (const k of Object.keys(spec)) out[k] = pickCol(rows, spec[k]); return out; }

/* ------------------------------------------------------------------ */
/* Pure helpers (exported for the offline tests)                      */
/* ------------------------------------------------------------------ */
const YMD = /^\d{4}-\d{2}-\d{2}$/;
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const lower = (v) => String(v == null ? '' : v).toLowerCase();

// 'from' and 'to' are Los Angeles calendar days, both included. Returns ISO bounds or nulls.
function dateRange(from, to) {
  const a = YMD.test(String(from || '')) ? T.laToUtc(from, '00:00') : null;
  const b = YMD.test(String(to || '')) ? T.laToUtc(T.nextDay(to), '00:00') : null;
  return { from: a ? a.toISOString() : null, to: b ? b.toISOString() : null };
}

function inRange(iso, r) {
  if (!iso) return !r.from && !r.to;
  const t = new Date(iso).getTime();
  return (!r.from || t >= new Date(r.from).getTime()) && (!r.to || t < new Date(r.to).getTime());
}

function matches(q, ...fields) {
  const needle = lower(q).trim();
  if (!needle) return true;
  return fields.some((f) => lower(f).includes(needle));
}

// RFC 4180 CSV with a byte-order mark (so Excel reads UTF-8). A cell that starts with = + - @ or a tab is
// prefixed with ' so a spreadsheet never runs it as a formula (CSV injection from a public form).
function csvCell(v) {
  if (v === null || v === undefined) return '';
  let s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function toCsv(columns, rows) {
  const head = columns.map((c) => csvCell(c[1])).join(',');
  const body = rows.map((r) => columns.map((c) => csvCell(typeof c[0] === 'function' ? c[0](r) : r[c[0]])).join(','));
  return '﻿' + [head].concat(body).join('\r\n') + '\r\n';
}

const NOT_COUNTED = ['failed', 'canceled', 'cancelled', 'pending', 'voided', 'void', 'declined'];
const counted = (d) => !NOT_COUNTED.includes(lower(d.status));

// Totals over donation rows. Failed, pending and cancelled payments are not counted; refunds are subtracted.
function donationTotals(rows) {
  const t = { count: 0, gross_cents: 0, refunded_cents: 0, net_cents: 0, by_fund: [] };
  const funds = {};
  for (const d of rows) {
    if (!counted(d)) continue;
    const amt = Number(d.amount_cents) || 0, ref = Math.min(Number(d.refunded_cents) || 0, amt);
    const f = d.fund || '(not recorded)';
    const b = funds[f] || (funds[f] = { fund: f, count: 0, gross_cents: 0, refunded_cents: 0, net_cents: 0 });
    for (const x of [t, b]) { x.count++; x.gross_cents += amt; x.refunded_cents += ref; x.net_cents += amt - ref; }
  }
  t.by_fund = Object.values(funds).sort((a, b) => b.net_cents - a.net_cents);
  return t;
}

// Member list filters: status, role, email confirmed, free text, joined between two LA days.
function filterMembers(list, f) {
  f = f || {};
  const r = dateRange(f.from, f.to);
  return list.filter((m) =>
    (!f.status || f.status === 'all' || m.status === f.status) &&
    (!f.role || f.role === 'all' || m.role === f.role) &&
    (!f.confirmed || f.confirmed === 'any' || (f.confirmed === 'yes') === !!m.email_confirmed) &&
    (!f.ready || (m.status === 'pending' && m.email_confirmed)) &&
    (!f.requests || m.open_requests > 0) &&
    inRange(m.created_at, r) &&
    matches(f.q, m.full_name, m.email, m.phone));
}

/* Paging (lane R). The staff app shows 25 rows per page by default (25, 50 or 100). Every list action
   filters and sorts ALL matching rows first, then answers one page plus the total, so sorting, filters
   and search never apply to one page only. CSV exports run before paging and hold every matching row. */
const PAGE_DEFAULT = 25;

// A list action pages only when the caller asks (limit given); older callers still get every row.
const wantsPage = (b) => !!b && b.limit !== undefined && b.limit !== null && b.limit !== '';

// One page of rows that are already filtered and sorted: { rows, total, offset, limit }. limit is capped at
// opts.max; an offset past the end moves to the last page, so a stale bookmark still shows rows.
function pageOf(rows, b, opts) {
  opts = opts || {};
  const total = rows.length, want = parseInt(b && b.limit, 10);
  const limit = Math.min(opts.max || 100, want > 0 ? want : opts.def || PAGE_DEFAULT);
  let offset = Math.max(0, parseInt(b && b.offset, 10) || 0);
  if (offset >= total) offset = total ? Math.floor((total - 1) / limit) * limit : 0;
  return { rows: rows.slice(offset, offset + limit), total, offset, limit };
}

// Sort a copy of `rows` by b.sort (a key of `sorts`) and b.dir; an unknown or missing sort uses `fallback`
// in `fallbackDir`. `tie` breaks ties so the order (and so every page) is stable.
function sortBy(rows, sorts, b, fallback, fallbackDir, tie) {
  const known = !!(b && b.sort && Object.prototype.hasOwnProperty.call(sorts, b.sort));
  const key = known ? sorts[b.sort] : sorts[fallback];
  const dir = (known ? b.dir : fallbackDir) === 'asc' ? 1 : -1;
  return rows.slice().sort((a, c) => { const x = key(a), y = key(c); return (x < y ? -1 : x > y ? 1 : 0) * dir || (tie ? tie(a, c) : 0); });
}

function checkoutUrlOk(u) {
  let url;
  try { url = new URL(String(u || '')); } catch (e) { return false; }
  return url.protocol === 'https:' && !url.username && !url.password && String(u).length <= 500 &&
    CHECKOUT_HOSTS.some((re) => re.test(url.hostname.toLowerCase()));
}

const stamp = () => new Date().toISOString().slice(0, 10);

/* ------------------------------------------------------------------ */
/* Plumbing                                                           */
/* ------------------------------------------------------------------ */
class Refuse extends Error {
  constructor(status, code, extra) { super(code); this.status = status; this.code = code; this.extra = extra || {}; }
}

async function verifyStaff(db, token) {
  if (!token || token.length > 4096) return { status: 401, error: 'not_signed_in' };
  const user = await db.authUser(token);
  if (!user || !T.UUID.test(String(user.id))) return { status: 401, error: 'not_signed_in' };
  const rows = await db.rest('profiles?select=id,email,full_name,role,status&id=eq.' + user.id);
  const p = rows[0];
  if (!p || p.role !== 'staff' || p.status !== 'approved' || !user.email_confirmed_at) return { status: 403, error: 'not_staff' };
  return { staff: { id: p.id, email: p.email || user.email || '', full_name: p.full_name || '' } };
}

async function audit(ctx, action, table, id, detail) {
  try {
    await ctx.db.rest('staff_audit', {
      method: 'POST', prefer: 'return=minimal',
      body: { actor_id: ctx.staff.id, actor_email: ctx.staff.email, action, target_table: table || null, target_id: id == null ? null : String(id), detail: detail || null },
    });
  } catch (e) { /* audit table not created yet (db/admin.sql); the action itself already succeeded */ }
}

// Select with optional columns: if one does not exist yet (another lane's SQL not applied), drop it and retry.
async function selectFlexible(ctx, table, required, optional, rest, cap) {
  let opt = optional.slice();
  for (let i = 0; i <= optional.length; i++) {
    try {
      const rows = await ctx.db.restAll(table + '?select=' + required.concat(opt).join(',') + (rest || ''), cap);
      return { rows, missing: optional.filter((c) => !opt.includes(c)) };
    } catch (e) {
      const gone = e.code === '42703' || e.code === 'PGRST204' || e.code === 'PGRST200' || e.code === 'PGRST100' ? opt.find((c) => c.split('(')[0] === e.object || c.startsWith(e.object + '(')) : null;
      if (!gone) throw e;
      opt = opt.filter((c) => c !== gone);
    }
  }
  throw new Refuse(502, 'column_missing');
}

async function tableOrMissing(ctx, path) {
  try { return { rows: await ctx.db.restAll(path) }; } catch (e) {
    if (e.code === 'PGRST205' || e.code === '42P01') return { rows: [], missing: true };
    throw e;
  }
}

function csvReply(name, columns, rows) {
  if (rows.length > 15000) throw new Refuse(413, 'too_many_rows');
  return { csv: toCsv(columns, rows), filename: 'jdf-' + name + '-' + stamp() + '.csv', count: rows.length };
}

const fmtWhen = (iso) => (iso ? T.fmtDate(iso) + ', ' + T.fmtTime(iso) : '');
const dollars = (c) => (Number(c) || 0) / 100;

/* ------------------------------------------------------------------ */
/* Classes                                                            */
/* ------------------------------------------------------------------ */
const ADMIN_SESSION_SELECT = T.SESSION_SELECT +
  ',registrations(id,user_id,status,created_at,promoted_at,notified_at,reminder_sent_at,profiles(full_name,email,phone,status))';

/* ---------- Calendar (lane W, db/calendar.sql): who it is for, what kind, when members first see it ---------- */
const AUDIENCE_LABELS = { everyone: 'Everyone', women: 'Women', men: 'Men', kids: 'Kids', teens: 'Teens', seniors: 'Seniors' };
const CATEGORY_KEYS = ['self-defense', 'situational-awareness', 'firearms-safety', 'martial-arts', 'community-event', 'other'];
const CAL_COLS = ',audience,category,publish_at';
const colMissing = (e) => !!e && ['42703', 'PGRST204'].includes(e.code);
const calKey = (v, keys) => { const k = String(v).trim().toLowerCase().replace(/[\s_]+/g, '-'); return keys.includes(k) ? k : null; };
const laShort = (iso) => new Date(iso).toLocaleDateString('en-US', { timeZone: T.TZ, month: 'short', day: 'numeric' });

// The three calendar fields of a save. A field that is not sent is left as it is. publish_at: '' or null means
// "members see it as soon as it is scheduled"; 'YYYY-MM-DDTHH:MM' is Los Angeles time (what the staff form sends);
// a full ISO time with a zone is taken as is. It must be before the class starts.
function parseCalendarInput(b, startsAt) {
  const errors = [], fields = {};
  for (const [name, keys] of [['audience', Object.keys(AUDIENCE_LABELS)], ['category', CATEGORY_KEYS]]) {
    if (b[name] === undefined) continue;
    if (b[name] === null || b[name] === '') { fields[name] = null; continue; }
    const k = calKey(b[name], keys);   // the key ('women', 'self-defense') or its label ('Women', 'Self-defense')
    if (k) fields[name] = k; else errors.push(name);
  }
  if (b.publish_at !== undefined) {
    const v = b.publish_at == null ? '' : String(b.publish_at).trim();
    if (!v) fields.publish_at = null;
    else {
      const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(:\d{2}(\.\d+)?)?$/.exec(v);
      let d = m ? T.laToUtc(m[1], m[2]) : null;
      if (!m && /(Z|[+-]\d{2}:?\d{2})$/i.test(v) && !isNaN(Date.parse(v))) d = new Date(v);
      if (!d || isNaN(d.getTime()) || d.getUTCFullYear() < 2024 || d.getUTCFullYear() > 2100 || (startsAt && d.getTime() >= new Date(startsAt).getTime())) errors.push('publish');
      else fields.publish_at = d.toISOString();
    }
  }
  return { errors, fields };
}

// Sessions with the calendar columns; if db/calendar.sql is not applied yet, without them (ctx.calMissing says so).
async function sessionRows(ctx, suffix, limit) {
  try { return await ctx.db.restAll('training_sessions?select=' + ADMIN_SESSION_SELECT + CAL_COLS + suffix, limit); } catch (e) {
    if (!colMissing(e)) throw e;
    ctx.calMissing = true;
    return ctx.db.restAll('training_sessions?select=' + ADMIN_SESSION_SELECT + suffix, limit);
  }
}

// Write a session row with the calendar fields. Without the columns, the rest is still saved, EXCEPT a future publish
// time: dropping that would show the session to members now, so that save is refused instead.
async function writeSession(ctx, path, opts, extra) {
  if (!Object.keys(extra).length) return ctx.db.rest(path, opts);
  try { return await ctx.db.rest(path, Object.assign({}, opts, { body: Object.assign({}, opts.body, extra) })); } catch (e) {
    if (!colMissing(e)) throw e;
    if (extra.publish_at && new Date(extra.publish_at) > ctx.now()) throw new Refuse(409, 'column_missing', { column: 'publish_at' });
    ctx.calMissing = true;
    return ctx.db.rest(path, opts);
  }
}

async function sessionPublishAt(ctx, id) {
  try { const r = await ctx.db.rest('training_sessions?select=publish_at&id=eq.' + id); return r[0] ? r[0].publish_at || null : null; } catch (e) {
    if (colMissing(e)) return null;
    throw e;
  }
}

// Staff calendar: every session (draft, scheduled, scheduled to post later, cancelled) that starts between two
// Los Angeles days, both included, at most about three months at a time. No attendee names: counts only.
async function sessionsCalendar(ctx, b) {
  const now = ctx.now();
  if (!YMD.test(String(b.from || '')) || !YMD.test(String(b.to || ''))) throw new Refuse(400, 'bad_request');
  const from = T.laToUtc(b.from, '00:00'), to = T.laToUtc(T.nextDay(b.to), '00:00');
  if (!from || !to || to <= from || to - from > 100 * 24 * T.HOUR) throw new Refuse(400, 'bad_request');
  const rows = await sessionRows(ctx, '&starts_at=gte.' + from.toISOString() + '&starts_at=lt.' + to.toISOString() + '&order=starts_at', 1000);
  return { sessions: rows.map((s) => Object.assign(sessionView(s, now), { registrations: [] })), from: b.from, to: b.to, calendar_fields: !ctx.calMissing };
}

const SEAT_RANK = { confirmed: 0, waitlist: 1, requested: 2 };

function sessionView(s, now) {
  const regs = (s.registrations || []).filter((r) => r.status !== 'cancelled');
  // Confirmed seats first, then the waitlist, then requests from accounts still waiting for approval; each oldest first.
  regs.sort((a, b) => (SEAT_RANK[a.status] - SEAT_RANK[b.status]) || (new Date(a.created_at) - new Date(b.created_at)));
  const wall = T.laWall(s.starts_at);
  const loc = T.one(s.session_locations) || {};
  const track = T.one(s.training_tracks) || {};
  const r = T.revealAt(s);
  const pub = s.publish_at ? T.laWall(s.publish_at) : null;
  return {
    id: s.id, title: s.title, name: T.sessionName(s), track_id: s.track_id, track_name: track.name || '',
    // audience: the label shown to staff (the session's own, else its class type's). audience_key and category are the
    // calendar values (null until set, or until db/calendar.sql is applied). published: members can see it now.
    audience: AUDIENCE_LABELS[s.audience] || track.audience || '', audience_key: s.audience || null, category: s.category || null,
    publish_at: s.publish_at || null, publish_local: pub ? pub.date + 'T' + pub.time : '', publish_text: s.publish_at ? T.fmtStamp(s.publish_at) : '',
    publish_short: s.publish_at ? laShort(s.publish_at) : '', published: s.status === 'scheduled' && (!s.publish_at || new Date(s.publish_at) <= now),
    status: s.status, starts_at: s.starts_at, ends_at: s.ends_at, capacity: s.capacity, price_cents: s.price_cents, area: s.area,
    date: wall.date, start: wall.time, length_minutes: T.lengthMinutes(s),
    date_text: T.fmtDate(s.starts_at), time_text: T.fmtTime(s.starts_at) + (s.ends_at ? ' to ' + T.fmtTime(s.ends_at) : ''),
    length_text: T.fmtLength(T.lengthMinutes(s)),
    reveal_at: r ? r.toISOString() : null, reveal_text: r ? T.fmtStamp(r) : '', revealed: !!r && now >= r,
    past: new Date(s.starts_at) <= now, updated_at: s.updated_at, cancelled_at: s.cancelled_at,
    venue: loc.venue || '', address: loc.address || '', arrival_notes: loc.arrival_notes || '',
    confirmed: regs.filter((x) => x.status === 'confirmed').length,
    waitlist: regs.filter((x) => x.status === 'waitlist').length,
    requested: regs.filter((x) => x.status === 'requested').length,
    registrations: regs.map((x) => {
      const p = T.one(x.profiles) || {};
      return { id: x.id, user_id: x.user_id, status: x.status, created_at: x.created_at, promoted: !!x.promoted_at, emailed: !!x.notified_at, reminded: !!x.reminder_sent_at,
        full_name: p.full_name || '', email: p.email || '', phone: p.phone || '', member_status: p.status || '' };
    }),
  };
}

const SCOPES = {
  upcoming: (now) => '&status=eq.scheduled&starts_at=gt.' + new Date(now.getTime() - 6 * T.HOUR).toISOString() + '&order=starts_at',
  drafts: () => '&status=eq.draft&order=starts_at',
  past: (now) => '&status=neq.cancelled&starts_at=lte.' + now.toISOString() + '&order=starts_at.desc',
  cancelled: () => '&status=eq.cancelled&order=starts_at.desc',
  all: () => '&order=starts_at.desc',
};

async function sessionsList(ctx, b) {
  const now = ctx.now();
  if (b.format === 'csv') {
    // Attendee list for one session. No address in it.
    if (!T.UUID.test(String(b.id || ''))) throw new Refuse(400, 'bad_id');
    const one = await ctx.db.rest('training_sessions?select=' + ADMIN_SESSION_SELECT + '&id=eq.' + b.id);
    if (!one[0]) throw new Refuse(404, 'not_found');
    const s = sessionView(one[0], now);
    await audit(ctx, 'export', 'registrations', b.id, { count: s.registrations.length });
    return csvReply('attendees', [['full_name', 'Name'], ['email', 'Email'], ['phone', 'Phone'], [(r) => (r.status === 'requested' ? 'requested (account pending)' : r.status), 'Seat'], [(r) => (r.promoted ? 'yes' : ''), 'From waitlist'], ['created_at', 'Registered']], s.registrations);
  }
  const scope = Object.prototype.hasOwnProperty.call(SCOPES, b.scope) ? b.scope : 'upcoming';
  const rows = await sessionRows(ctx, SCOPES[scope](now), 2000);
  const all = rows.map((s) => sessionView(s, now));
  const out = { sessions: all, scope };
  if (wantsPage(b)) { const p = pageOf(all, b, { max: 100 }); Object.assign(out, { sessions: p.rows, total: p.total, offset: p.offset, limit: p.limit }); }
  // attendees_limit: each session carries only its first attendees (confirmed first); the counts and
  // registrations_total still cover everyone. The next pages come from sessions.attendees.
  const per = parseInt(b.attendees_limit, 10);
  if (per > 0) out.sessions = out.sessions.map((s) => Object.assign({}, s, { registrations: s.registrations.slice(0, Math.min(100, per)), registrations_total: s.registrations.length }));
  return out;
}

// One page of one session's attendees (confirmed seats first, then the waitlist, each oldest first).
async function sessionsAttendees(ctx, b) {
  if (!T.UUID.test(String(b.id || ''))) throw new Refuse(400, 'bad_id');
  const one = await ctx.db.rest('training_sessions?select=' + ADMIN_SESSION_SELECT + '&id=eq.' + b.id);
  if (!one[0]) throw new Refuse(404, 'not_found');
  const s = sessionView(one[0], ctx.now());
  const p = pageOf(s.registrations, b, { max: 100 });
  return { id: s.id, rows: p.rows, total: p.total, offset: p.offset, limit: p.limit, confirmed: s.confirmed, waitlist: s.waitlist };
}

async function tracksList(ctx) {
  return { tracks: await ctx.db.rest('training_tracks?select=id,slug,name,audience&order=sort,name') };
}

async function saveLocation(ctx, id, loc) {
  await ctx.db.rest('session_locations?on_conflict=session_id', {
    method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal', body: Object.assign({ session_id: id }, loc),
  });
}

async function sessionsSave(ctx, b) {
  const now = ctx.now();
  if (!b.id) {
    const p = T.parseSessionInput(b, now);
    const cal = parseCalendarInput(b, p.session.starts_at);
    if (p.errors.length || cal.errors.length) throw new Refuse(422, 'invalid', { fields: p.errors.concat(cal.errors) });
    const made = await writeSession(ctx, 'training_sessions', { method: 'POST', prefer: 'return=representation', body: p.session }, cal.fields);
    const id = made[0].id;
    try { await saveLocation(ctx, id, p.location); } catch (e) {
      await ctx.db.rest('training_sessions?id=eq.' + id, { method: 'DELETE', prefer: 'return=minimal' }).catch(() => {});
      throw e;
    }
    await audit(ctx, 'sessions.create', 'training_sessions', id, { starts_at: p.session.starts_at, status: p.session.status, capacity: p.session.capacity, publish_at: cal.fields.publish_at || null });
    return Object.assign({ id, created: true }, ctx.calMissing ? { calendar_saved: false } : {});
  }

  if (!T.UUID.test(String(b.id))) throw new Refuse(400, 'bad_id');
  const before = await T.getSession(ctx.db, b.id);
  if (!before) throw new Refuse(404, 'not_found');
  if (before.status === 'cancelled') throw new Refuse(409, 'session_cancelled');
  const p = T.parseSessionInput(b, now, { existingStartsAt: before.starts_at });
  const cal = parseCalendarInput(b, p.session.starts_at);
  if (p.errors.length || cal.errors.length) throw new Refuse(422, 'invalid', { fields: p.errors.concat(cal.errors) });
  if (before.status === 'scheduled' && p.session.status === 'draft') {
    const active = await ctx.db.rest('registrations?select=id&session_id=eq.' + b.id + '&status=in.(confirmed,waitlist,requested)&limit=1');
    if (active.length) throw new Refuse(409, 'has_registrations');
  }
  // Moving the publish time into the future hides a session members can see now. Not once anyone holds a seat in it.
  if (before.status === 'scheduled' && cal.fields.publish_at && new Date(cal.fields.publish_at) > now) {
    const was = await sessionPublishAt(ctx, b.id);
    if (!was || new Date(was) <= now) {
      const active = await ctx.db.rest('registrations?select=id&session_id=eq.' + b.id + '&status=in.(confirmed,waitlist)&limit=1');
      if (active.length) throw new Refuse(409, 'already_visible');
    }
  }

  // Always write the session row, even when only the location changed, so updated_at moves on and the
  // change email gets a fresh idempotency key.
  await writeSession(ctx, 'training_sessions?id=eq.' + b.id, { method: 'PATCH', prefer: 'return=minimal', body: p.session }, cal.fields);
  await saveLocation(ctx, b.id, p.location);
  const after = await T.getSession(ctx.db, b.id);
  const changes = T.sessionChanges(before, after);

  // The old reminder no longer describes the class: send a fresh one when the window opens (now, if it is open).
  if (changes.includes('time') || changes.includes('location')) {
    await ctx.db.rest('registrations?session_id=eq.' + b.id + '&status=eq.confirmed', { method: 'PATCH', prefer: 'return=minimal', body: { reminder_sent_at: null } });
  }
  const emails = {};
  if (b.notify !== false && after.status === 'scheduled' && before.status === 'scheduled' && changes.length) emails.changes = await T.sendChangeNotices(ctx, after, changes);
  if (after.status === 'scheduled') {
    emails.promotions = await T.flushPromotions(ctx, b.id);   // more seats may have moved people up
    emails.reminders = await T.sendDueReminders(ctx, b.id);
  }
  const confirmed = (await ctx.db.rest('registrations?select=id&session_id=eq.' + b.id + '&status=eq.confirmed')).length;
  await audit(ctx, 'sessions.update', 'training_sessions', b.id, { changes, notify: b.notify !== false, status: after.status, capacity: after.capacity });
  return Object.assign({ id: b.id, changes, emails, over_capacity: confirmed > after.capacity }, ctx.calMissing ? { calendar_saved: false } : {});
}

async function sessionsCancel(ctx, b) {
  if (!T.UUID.test(String(b.id))) throw new Refuse(400, 'bad_id');
  const changed = await ctx.db.rest('training_sessions?id=eq.' + b.id + '&status=neq.cancelled', { method: 'PATCH', prefer: 'return=representation', body: { status: 'cancelled' } });
  if (!changed.length) return { already_cancelled: true };
  const s = await T.getSession(ctx.db, b.id);
  const notify = b.notify !== false && changed[0] && new Date(s.starts_at) > ctx.now();
  const emails = notify ? { cancellations: await T.sendCancelNotices(ctx, s, str(b.reason, 300)) } : {};
  await audit(ctx, 'sessions.cancel', 'training_sessions', b.id, { notify, reason_given: !!str(b.reason, 300) });
  return { emails };
}

async function registrationsRemove(ctx, b) {
  if (!T.UUID.test(String(b.id))) throw new Refuse(400, 'bad_id');
  const rows = await ctx.db.rest('registrations?id=eq.' + b.id + '&status=neq.cancelled', { method: 'PATCH', prefer: 'return=representation', body: { status: 'cancelled' } });
  if (!rows.length) return { already_removed: true };
  // The database has already given the seat to the next member on the waitlist; tell them.
  const emails = { promotions: await T.flushPromotions(ctx, rows[0].session_id) };
  await audit(ctx, 'registrations.remove', 'registrations', b.id, { session_id: rows[0].session_id, was: 'active' });
  return { emails };
}

async function remindersRun(ctx, b) {
  const id = T.UUID.test(String(b.session_id || '')) ? b.session_id : undefined;
  const promotions = await T.flushPromotions(ctx, id);
  // Backstop for approvals: a seat confirmation that did not go out when the account was approved (members.set_status).
  const confirmations = id ? undefined : await T.flushConfirmations(ctx);
  const reminders = await T.sendDueReminders(ctx, id);
  return { emails: confirmations ? { promotions, confirmations, reminders } : { promotions, reminders } };
}

/* ------------------------------------------------------------------ */
/* Members                                                            */
/* ------------------------------------------------------------------ */
async function membersList(ctx, b) {
  const [profiles, users, regs] = await Promise.all([
    ctx.db.restAll('profiles?select=id,email,full_name,phone,status,role,created_at,approved_at,profile_notes(note,updated_at)&order=created_at.desc'),
    ctx.db.authUsers(),
    ctx.db.restAll('registrations?select=user_id,status,training_sessions(starts_at,status)&status=in.(confirmed,waitlist,requested)&order=id', 20000),
  ]);
  const auth = {};
  for (const u of users) auth[u.id] = u;
  const now = ctx.now();
  const upcoming = {}, requests = {};
  for (const r of regs) {
    const s = T.one(r.training_sessions);
    if (!s || s.status !== 'scheduled' || new Date(s.starts_at) <= now) continue;
    const into = r.status === 'requested' ? requests : upcoming;
    into[r.user_id] = (into[r.user_id] || 0) + 1;
  }
  const all = profiles.map((p) => {
    const u = auth[p.id] || {};
    const n = T.one(p.profile_notes) || {};
    return { id: p.id, email: p.email || u.email || '', full_name: p.full_name || '', phone: p.phone || '', status: p.status, role: p.role,
      created_at: p.created_at, approved_at: p.approved_at, email_confirmed: !!u.email_confirmed_at, last_sign_in_at: u.last_sign_in_at || null,
      note: n.note || '', note_updated_at: n.updated_at || null, upcoming_seats: upcoming[p.id] || 0, open_requests: requests[p.id] || 0, is_me: p.id === ctx.staff.id };
  });
  const counts = { total: all.length, pending: 0, ready: 0, approved: 0, blocked: 0, staff: 0, with_requests: 0 };
  for (const m of all) {
    counts[m.status] = (counts[m.status] || 0) + 1;
    if (m.status === 'pending' && m.email_confirmed) counts.ready++;
    if (m.status === 'pending' && m.open_requests) counts.with_requests++;
    if (m.role === 'staff') counts.staff++;
  }
  let rows = filterMembers(all, b);
  if (!wantsPage(b) && !b.sort) return { members: rows, counts };   // older callers: every row, newest account first
  rows = sortMembers(rows, b);
  if (!wantsPage(b)) return { members: rows, counts };
  const p = pageOf(rows, b, { max: 100 });
  return { members: p.rows, total: p.total, offset: p.offset, limit: p.limit, counts };
}

const MEMBER_SORTS = {
  created_at: (m) => m.created_at || '', name: (m) => lower(m.full_name || m.email), email: (m) => lower(m.email),
  confirmed: (m) => (m.email_confirmed ? 1 : 0), status: (m) => m.status || '', seats: (m) => m.upcoming_seats || 0,
  requests: (m) => m.open_requests || 0,
};
// Approvals table order: any column, newest account first when nothing is chosen.
function sortMembers(rows, b) {
  return sortBy(rows, MEMBER_SORTS, b, 'created_at', 'desc', (a, c) => (a.created_at < c.created_at ? 1 : a.created_at > c.created_at ? -1 : a.id < c.id ? -1 : 1));
}

async function sendApproved(ctx, id, m, approvedAt) {
  if (!m.email) return 'no_address';
  const first = String(m.full_name || '').trim().split(/\s+/)[0] || 'there';
  try {
    const r = await ctx.send({
      template: 'member-approved', to: m.email, idempotencyKey: 'approved:' + id + ':' + approvedAt,
      data: { first_name: first, schedule_url: T.siteUrl(ctx.env) + '/trainings.html' },
    });
    return r && r.ok ? 'sent' : 'not_sent';
  } catch (e) { return 'not_sent'; }
}

async function membersSetStatus(ctx, b) {
  const status = ['approved', 'blocked', 'pending'].includes(b.status) ? b.status : null;
  if (!status || !T.UUID.test(String(b.id))) throw new Refuse(400, 'bad_request');
  if (b.id === ctx.staff.id) throw new Refuse(409, 'self');
  const rows = await ctx.db.rest('profiles?select=id,status,role,email,full_name&id=eq.' + b.id);
  const m = rows[0];
  if (!m) throw new Refuse(404, 'not_found');
  if (m.role === 'staff' && status !== 'approved') throw new Refuse(409, 'staff_account');
  if (status === 'approved') {
    const u = await ctx.db.authAdmin('users/' + b.id);
    if (!u || !u.email_confirmed_at) throw new Refuse(409, 'email_not_confirmed');
  }
  if (m.status === status) return { unchanged: true };
  const approvedAt = ctx.now().toISOString();
  await ctx.db.rest('profiles?id=eq.' + b.id, {
    method: 'PATCH', prefer: 'return=minimal',
    body: { status, approved_at: status === 'approved' ? approvedAt : null },
  });
  const out = {};
  // Approving: tell the member, once. The key carries approved_at, so a re-approval later (a new timestamp) can send again, a repeat of this one cannot.
  if (status === 'approved') {
    out.email = await sendApproved(ctx, b.id, m, approvedAt);
    // The database (on_profile_approved, db/class-requests.sql) has just turned this member's class requests into
    // seats or waitlist places with notified_at empty. Send those confirmations now; the hourly job is the backstop.
    out.emails = { confirmations: await T.flushConfirmations(ctx, b.id) };
  }
  // Blocking cancels the member's seats in the database, which moves waitlisted members up. Tell them.
  if (status === 'blocked') out.emails = { promotions: await T.flushPromotions(ctx) };
  await audit(ctx, 'members.set_status', 'profiles', b.id, { from: m.status, to: status });
  return out;
}

async function membersNote(ctx, b) {
  if (!T.UUID.test(String(b.id))) throw new Refuse(400, 'bad_id');
  const note = typeof b.note === 'string' ? b.note.slice(0, 4000) : '';
  const row = { profile_id: b.id, note: note.trim() || null, updated_at: ctx.now().toISOString(), updated_by: ctx.staff.id };
  const save = (body) => ctx.db.rest('profile_notes?on_conflict=profile_id', { method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal', body });
  try { await save(row); } catch (e) {
    if (e.object !== 'updated_by') throw e;          // db/training.sql not re-run yet
    delete row.updated_by; await save(row);
  }
  await audit(ctx, 'members.note', 'profile_notes', b.id, { length: note.length });
  return {};
}

/* ------------------------------------------------------------------ */
/* Inbox: concern reports, contact messages, help widget, subscribers */
/* ------------------------------------------------------------------ */
const REPORT_STATUSES = ['new', 'reviewing', 'escalated', 'closed'];

async function reportsList(ctx, b) {
  const r = dateRange(b.from, b.to);
  let q = 'concern_reports?select=id,created_at,concern_type,location,incident_datetime,description,reporter_name,reporter_email,reporter_phone,status,handled_by,page&order=created_at.desc';
  if (r.from) q += '&created_at=gte.' + r.from;
  if (r.to) q += '&created_at=lt.' + r.to;
  if (REPORT_STATUSES.includes(b.status)) q += '&status=eq.' + b.status;
  else if (b.status === 'open') q += '&status=neq.closed';
  const rows = (await ctx.db.restAll(q)).filter((x) => matches(b.q, x.description, x.location, x.concern_type, x.reporter_name, x.reporter_email));
  if (b.format === 'csv') {
    await audit(ctx, 'export', 'concern_reports', null, { count: rows.length });
    return csvReply('concern-reports', [['created_at', 'Received'], ['status', 'Status'], ['concern_type', 'Type'], ['location', 'Where'], ['incident_datetime', 'When'],
      ['description', 'Description'], ['reporter_name', 'Reporter name'], ['reporter_email', 'Reporter email'], ['reporter_phone', 'Reporter phone'], ['handled_by', 'Handled by']], rows);
  }
  return { rows: rows.slice(0, 500), total: rows.length };
}

async function reportsSetStatus(ctx, b) {
  if (!T.UUID.test(String(b.id)) || !REPORT_STATUSES.includes(b.status)) throw new Refuse(400, 'bad_request');
  const rows = await ctx.db.rest('concern_reports?id=eq.' + b.id, {
    method: 'PATCH', prefer: 'return=representation', body: { status: b.status, handled_by: (ctx.staff.full_name || ctx.staff.email).slice(0, 120) },
  });
  if (!rows.length) throw new Refuse(404, 'not_found');
  await audit(ctx, 'reports.set_status', 'concern_reports', b.id, { to: b.status });
  return {};
}

const MSG_SKIP = ['name', 'email', 'phone', 'message', 'description', 'website', 'type', 'page', 'source', 'topic', 'reporter_name', 'reporter_email', 'reporter_phone'];

function messageView(m) {
  const p = m.payload && typeof m.payload === 'object' ? m.payload : {};
  const details = Object.keys(p).filter((k) => !MSG_SKIP.includes(k) && typeof p[k] === 'string' && p[k].trim()).map((k) => k + ': ' + p[k]).join('; ');
  return { id: m.id, created_at: m.created_at, name: m.name || '', email: m.email || '', phone: m.phone || '', topic: typeof p.topic === 'string' ? p.topic : '',
    message: m.message || '', page: m.page || '', details, source: p.source === 'help-widget' ? 'help-widget' : 'contact' };
}

async function messagesList(ctx, b) {
  const kind = b.kind === 'widget' ? 'help-widget' : 'contact';
  const r = dateRange(b.from, b.to);
  let q = 'contact_messages?select=id,created_at,name,email,phone,message,page,payload&order=created_at.desc';
  if (r.from) q += '&created_at=gte.' + r.from;
  if (r.to) q += '&created_at=lt.' + r.to;
  const rows = (await ctx.db.restAll(q)).map(messageView)
    .filter((m) => m.source === kind && matches(b.q, m.name, m.email, m.phone, m.message, m.topic, m.details));
  if (b.format === 'csv') {
    await audit(ctx, 'export', 'contact_messages', null, { kind, count: rows.length });
    return csvReply(kind === 'help-widget' ? 'help-widget' : 'contact-messages', [['created_at', 'Received'], ['topic', 'Topic'], ['name', 'Name'], ['email', 'Email'],
      ['phone', 'Phone'], ['message', 'Message'], ['details', 'Other fields'], ['page', 'Page']], rows);
  }
  return { rows: rows.slice(0, 500), total: rows.length };
}

async function subscribersList(ctx, b) {
  const r = dateRange(b.from, b.to);
  let q = 'subscribers?select=id,email,first_name,source,page,confirmed_at,unsubscribed_at,created_at&order=created_at.desc';
  if (r.from) q += '&created_at=gte.' + r.from;
  if (r.to) q += '&created_at=lt.' + r.to;
  const all = (await ctx.db.restAll(q)).filter((s) => matches(b.q, s.email, s.first_name, s.source));
  const state = (s) => (s.unsubscribed_at ? 'unsubscribed' : s.confirmed_at ? 'confirmed' : 'unconfirmed');
  const counts = { total: all.length, active: 0, confirmed: 0, unconfirmed: 0, unsubscribed: 0 };
  for (const s of all) { counts[state(s)]++; if (!s.unsubscribed_at) counts.active++; }
  const f = b.status;
  const rows = all.filter((s) => !f || f === 'all' || (f === 'active' ? !s.unsubscribed_at : state(s) === f)).map((s) => Object.assign({ state: state(s) }, s));
  if (b.format === 'csv') {
    await audit(ctx, 'export', 'subscribers', null, { count: rows.length, status: f || 'all' });
    return csvReply('subscribers', [['email', 'Email'], ['first_name', 'First name'], ['state', 'Status'], ['source', 'Source'], ['created_at', 'Signed up'],
      ['confirmed_at', 'Confirmed'], ['unsubscribed_at', 'Unsubscribed']], rows);
  }
  return { rows: rows.slice(0, 1000), total: rows.length, counts };
}

/* ------------------------------------------------------------------ */
/* Donations and donors                                               */
/* ------------------------------------------------------------------ */
const DON_REQUIRED = ['id', 'paid_at', 'amount_cents', 'currency', 'frequency', 'status', 'is_anonymous', 'dedication_type', 'dedication_name', 'donor_id', 'receipt_sent_at'];
const DON_OPTIONAL = ['fund', 'donor_email', 'source', 'refunded_cents', 'tier', 'founder_number', 'square_payment_id', 'subscription_id', 'payment_label', 'payment_method', 'fee_cents', 'fee_covered', 'donors(first_name,last_name,email,phone)'];

function donationView(d) {
  const donor = T.one(d.donors) || {};
  const fee = Number(d.fee_cents) || 0, covered = d.fee_covered === true && fee > 0;
  return {
    // Lane AD: how they paid, and whether they covered the processing fee (db/payments.sql).
    payment_label: PM.labelForRow(d), payment_method: d.payment_method || '', payment_kind: PM.kindOfRow(d), fee_cents: fee, fee_covered: covered,
    fee_note: covered ? 'Includes ' + '$' + dollars(fee).toFixed(2) + ' to cover processing' : '',
    id: d.id, paid_at: d.paid_at, amount_cents: d.amount_cents, refunded_cents: d.refunded_cents || 0, currency: d.currency, frequency: d.frequency,
    status: d.status, fund: d.fund || '', source: d.source || '', tier: d.tier || '', founder_number: d.founder_number || null,
    is_anonymous: !!d.is_anonymous, dedication: d.dedication_type ? d.dedication_type + ': ' + (d.dedication_name || '') : '',
    donor_name: [donor.first_name, donor.last_name].filter(Boolean).join(' '), donor_email: donor.email || d.donor_email || '', donor_phone: donor.phone || '',
    square_payment_id: d.square_payment_id || '', receipt_sent: !!d.receipt_sent_at, counted: counted(d),
  };
}

const DON_SORTS = {
  paid_at: (d) => Date.parse(d.paid_at) || 0, amount: (d) => Number(d.amount_cents) || 0, donor: (d) => lower(d.donor_name || d.donor_email), fund: (d) => lower(d.fund),
  frequency: (d) => d.frequency || '', status: (d) => lower(d.status), source: (d) => lower(d.source), method: (d) => lower(d.payment_label),
};

// Donations table filters: method (card | applepay | googlepay | wallet | cashapp | ach | none), fund, once/monthly, status (counted | refunded | an exact status), source, free text.
function filterDonations(rows, b) {
  b = b || {};
  const fund = str(b.fund, 40), source = str(b.source, 40), status = lower(b.status), method = lower(b.method);
  return rows.filter((d) =>
    (!method || method === 'all' || (method === 'none' ? !d.payment_kind : d.payment_kind === method)) &&
    (!fund || fund === 'all' || (fund === '(not recorded)' ? !d.fund : d.fund === fund)) &&
    (!b.frequency || b.frequency === 'all' || d.frequency === b.frequency) &&
    (!source || source === 'all' || (source === '(none)' ? !d.source : d.source === source)) &&
    (!status || status === 'all' || (status === 'counted' ? d.counted : status === 'refunded' ? d.refunded_cents > 0 : lower(d.status) === status)) &&
    matches(b.q, d.donor_name, d.donor_email, d.dedication));
}

function sortDonations(rows, b) {
  const key = DON_SORTS[b && b.sort] || DON_SORTS.paid_at, dir = b && b.dir === 'asc' ? 1 : -1;
  return rows.slice().sort((a, c) => { const x = key(a), y = key(c); return (x < y ? -1 : x > y ? 1 : 0) * dir || ((Date.parse(c.paid_at) || 0) - (Date.parse(a.paid_at) || 0)); });
}

async function donationsList(ctx, b) {
  const r = dateRange(b.from, b.to);
  let rest = '&order=paid_at.desc';
  if (r.from) rest += '&paid_at=gte.' + r.from;
  if (r.to) rest += '&paid_at=lt.' + r.to;
  const { rows: raw, missing } = await selectFlexible(ctx, 'donations', DON_REQUIRED, DON_OPTIONAL, rest, 20000);
  const rows = sortDonations(filterDonations(raw.map(donationView), b), b);
  const totals = donationTotals(rows);
  const funds = Array.from(new Set(raw.map((d) => d.fund || '(not recorded)'))).sort();
  const sources = Array.from(new Set(raw.map((d) => d.source || '(none)'))).sort();
  if (b.format === 'csv') {
    await audit(ctx, 'export', 'donations', null, { count: rows.length });
    return csvReply('donations', [['paid_at', 'Paid'], ['donor_name', 'Donor'], ['donor_email', 'Email'], ['donor_phone', 'Phone'], ['fund', 'Fund'],
      [(d) => dollars(d.amount_cents).toFixed(2), 'Amount'], [(d) => dollars(d.refunded_cents).toFixed(2), 'Refunded'], ['currency', 'Currency'], ['frequency', 'Frequency'],
      ['payment_label', 'Paid with'], ['fee_note', 'Processing fee'], ['status', 'Status'], ['source', 'Source'], ['tier', 'Level'], ['founder_number', 'Founder seat'], [(d) => (d.is_anonymous ? 'yes' : ''), 'Anonymous'],
      ['dedication', 'Dedication'], ['square_payment_id', 'Square payment']], rows);
  }
  const p = pageOf(rows, b, { def: 100, max: 500 });
  return { rows: p.rows, total: p.total, offset: p.offset, limit: p.limit, totals, funds, sources, missing_columns: missing };
}

async function donorsList(ctx, b) {
  const [donors, gifts, subs] = await Promise.all([
    ctx.db.restAll('donors?select=id,email,first_name,last_name,phone,sms_consent,created_at&order=created_at.desc'),
    selectFlexible(ctx, 'donations', ['donor_id', 'amount_cents', 'status', 'paid_at', 'frequency'], ['donor_email', 'refunded_cents'], '&order=paid_at.desc', 50000),
    tableOrMissing(ctx, 'subscriptions?select=donor_id,donor_email,status,amount_cents&order=created_at.desc'),
  ]);
  const byId = {}, byEmail = {};
  const rows = donors.map((d) => {
    const row = { id: d.id, name: [d.first_name, d.last_name].filter(Boolean).join(' '), email: d.email, phone: d.phone || '', sms_consent: !!d.sms_consent,
      created_at: d.created_at, gifts: 0, total_cents: 0, first_gift: null, last_gift: null, monthly_active: false };
    byId[d.id] = row; byEmail[lower(d.email)] = row;
    return row;
  });
  for (const g of gifts.rows) {
    const row = byId[g.donor_id] || byEmail[lower(g.donor_email)];
    if (!row || !counted(g)) continue;
    row.gifts++;
    row.total_cents += (Number(g.amount_cents) || 0) - Math.min(Number(g.refunded_cents) || 0, Number(g.amount_cents) || 0);
    if (!row.last_gift || g.paid_at > row.last_gift) row.last_gift = g.paid_at;
    if (!row.first_gift || g.paid_at < row.first_gift) row.first_gift = g.paid_at;
  }
  for (const s of subs.rows) {
    const row = byId[s.donor_id] || byEmail[lower(s.donor_email)];
    if (row && lower(s.status) === 'active') row.monthly_active = true;
  }
  const out = rows.filter((d) => matches(b.q, d.name, d.email, d.phone)).sort((a, c) => c.total_cents - a.total_cents);
  if (b.format === 'csv') {
    await audit(ctx, 'export', 'donors', null, { count: out.length });
    return csvReply('donors', [['name', 'Name'], ['email', 'Email'], ['phone', 'Phone'], ['gifts', 'Gifts'], [(d) => dollars(d.total_cents).toFixed(2), 'Total given'],
      ['first_gift', 'First gift'], ['last_gift', 'Last gift'], [(d) => (d.monthly_active ? 'yes' : ''), 'Monthly active'], [(d) => (d.sms_consent ? 'yes' : ''), 'SMS consent'], ['created_at', 'Added']], out);
  }
  return { rows: out.slice(0, 1000), total: out.length, subscriptions_table: !subs.missing };
}

/* ------------------------------------------------------------------ */
/* Donation settings (lane A's tables)                                */
/* ------------------------------------------------------------------ */
async function loadSettings(ctx) {
  const [funds, levels, settings] = await Promise.all([
    tableOrMissing(ctx, 'funds?select=*'), tableOrMissing(ctx, 'giving_levels?select=*'), tableOrMissing(ctx, 'donation_settings?select=*'),
  ]);
  const fc = detect(funds.rows, FUND_COLS), lc = detect(levels.rows, LEVEL_COLS), sc = detect(settings.rows, SETTINGS_COLS);
  const bySort = (cols) => (a, b) => (Number(a[cols.sort]) || 0) - (Number(b[cols.sort]) || 0);
  if (fc.sort) funds.rows.sort(bySort(fc)); if (lc.sort) levels.rows.sort(bySort(lc));
  return { funds, levels, settings, fc, lc, sc };
}

async function settingsGet(ctx) {
  const { funds, levels, settings, fc, lc, sc } = await loadSettings(ctx);
  return {
    funds: { missing: !!funds.missing, cols: fc, rows: funds.rows.map((r) => ({ key: r[fc.key], label: r[fc.label] || r[fc.key], enabled: fc.enabled ? r[fc.enabled] !== false : true, sort: fc.sort ? r[fc.sort] : null })) },
    levels: {
      missing: !!levels.missing, cols: lc, locked: LOCKED_LEVEL_AMOUNTS,
      rows: levels.rows.map((r) => ({
        key: r[lc.key], label: r[lc.label] || r[lc.key], description: lc.description ? r[lc.description] || '' : null,
        amount_dollars: lc.cents ? (Number(r[lc.cents]) || 0) / 100 : lc.dollars ? Number(r[lc.dollars]) || 0 : null,
        enabled: lc.enabled ? r[lc.enabled] !== false : true, sort: lc.sort ? r[lc.sort] : null,
      })),
    },
    settings: { missing: !!settings.missing, cols: sc, hosted_checkout_url: settings.rows[0] && sc.url ? settings.rows[0][sc.url] || '' : '' },
  };
}

const keyFilter = (col, val) => col + '=eq.' + encodeURIComponent(String(val));

async function settingsSaveFunds(ctx, b) {
  const { funds, fc } = await loadSettings(ctx);
  if (funds.missing) throw new Refuse(409, 'table_missing', { table: 'funds' });
  if (!fc.key || (!fc.enabled && !fc.sort)) throw new Refuse(409, 'columns_unknown', { table: 'funds' });
  const known = new Set(funds.rows.map((r) => String(r[fc.key])));
  const list = Array.isArray(b.funds) ? b.funds.slice(0, 100) : [];
  if (!list.length || list.some((f) => !known.has(String(f.key)))) throw new Refuse(400, 'bad_request');
  if (fc.enabled && !list.some((f) => f.enabled)) throw new Refuse(422, 'one_fund_needed');
  if (fc.enabled && list.some((f) => String(f.key) === 'general' && !f.enabled)) throw new Refuse(422, 'general_fund_needed');
  for (let i = 0; i < list.length; i++) {
    const body = {};
    if (fc.enabled) body[fc.enabled] = !!list[i].enabled;
    if (fc.sort) body[fc.sort] = (i + 1) * 10;
    await ctx.db.rest('funds?' + keyFilter(fc.key, list[i].key), { method: 'PATCH', prefer: 'return=minimal', body });
  }
  await audit(ctx, 'settings.save_funds', 'funds', null, { order: list.map((f) => f.key), off: list.filter((f) => !f.enabled).map((f) => f.key) });
  return {};
}

async function settingsSaveLevels(ctx, b) {
  const { levels, lc } = await loadSettings(ctx);
  if (levels.missing) throw new Refuse(409, 'table_missing', { table: 'giving_levels' });
  if (!lc.key) throw new Refuse(409, 'columns_unknown', { table: 'giving_levels' });
  const current = {};
  for (const r of levels.rows) current[String(r[lc.key])] = r;
  const list = Array.isArray(b.levels) ? b.levels.slice(0, 50) : [];
  if (!list.length || list.some((l) => !current[String(l.key)])) throw new Refuse(400, 'bad_request');
  const bad = [];
  list.forEach((l, i) => {
    const label = str(l.label, 60), amt = Number(l.amount_dollars);
    if (lc.label && !label) bad.push(i + ':label');
    if ((lc.cents || lc.dollars) && !(amt >= 1 && amt <= 250000)) bad.push(i + ':amount');
  });
  if (bad.length) throw new Refuse(422, 'invalid', { fields: bad });
  const notes = [];
  for (let i = 0; i < list.length; i++) {
    const l = list[i], key = String(l.key), body = {};
    if (lc.label) body[lc.label] = str(l.label, 60);
    if (lc.description && typeof l.description === 'string') body[lc.description] = str(l.description, 300) || null;
    if (lc.enabled) body[lc.enabled] = !!l.enabled;
    if (lc.sort) body[lc.sort] = (i + 1) * 10;
    const amt = Math.round(Number(l.amount_dollars) * 100);
    if (LOCKED_LEVEL_AMOUNTS.includes(key)) { const was = lc.cents ? Number(current[key][lc.cents]) : Number(current[key][lc.dollars]) * 100; if (was !== amt) notes.push('founder_amount_locked'); }
    else if (lc.cents) body[lc.cents] = amt;
    else if (lc.dollars) body[lc.dollars] = amt / 100;
    await ctx.db.rest('giving_levels?' + keyFilter(lc.key, key), { method: 'PATCH', prefer: 'return=minimal', body });
  }
  await audit(ctx, 'settings.save_levels', 'giving_levels', null, { order: list.map((l) => l.key) });
  return { notes };
}

async function settingsSaveLink(ctx, b) {
  const url = str(b.url, 500);
  if (!checkoutUrlOk(url)) throw new Refuse(422, 'bad_url');
  const { settings, sc } = await loadSettings(ctx);
  if (settings.missing) throw new Refuse(409, 'table_missing', { table: 'donation_settings' });
  const row = settings.rows[0];
  const col = sc.url || SETTINGS_COLS.url[0];
  if (row) {
    if (!sc.url) throw new Refuse(409, 'columns_unknown', { table: 'donation_settings' });
    if (sc.key) await ctx.db.rest('donation_settings?' + keyFilter(sc.key, row[sc.key]), { method: 'PATCH', prefer: 'return=minimal', body: { [col]: url } });
    else throw new Refuse(409, 'columns_unknown', { table: 'donation_settings' });
  } else {
    await ctx.db.rest('donation_settings', { method: 'POST', prefer: 'return=minimal', body: { [col]: url } });
  }
  await audit(ctx, 'settings.save_link', 'donation_settings', null, { host: new URL(url).hostname });
  return {};
}

/* ------------------------------------------------------------------ */
/* Founders seats to review (security lane L7, db/founders.sql)        */
/* ------------------------------------------------------------------ */
// The database functions founder_seats_to_review() and release_founder_seat() check is_staff(), which needs the
// staff member's own login. This endpoint uses the server key, so it does the same two steps itself, with the
// same conditions, and writes an audit row. The release only touches a gift that is still fully refunded.
const nameOf = (d) => [d && d.first_name, d && d.last_name].filter(Boolean).join(' ');

const SEAT_SORTS = {
  seat: (x) => Number(x.founder_number) || 0, donor: (x) => lower(x.donor_name || x.donor_email), amount: (x) => Number(x.amount_cents) || 0, refunded_at: (x) => x.refunded_at || '',
};

async function foundersReview(ctx, b) {
  b = b || {};
  const rows = await ctx.db.restAll('donations?select=id,founder_number,amount_cents,refunded_cents,donor_email,refunded_at,donors(first_name,last_name,email)&status=eq.refunded&founder_number=not.is.null&order=founder_number.asc');
  const seats = sortBy(rows.map((d) => {
    const donor = T.one(d.donors) || {};
    return { donation_id: d.id, founder_number: d.founder_number, amount_cents: d.amount_cents, refunded_cents: d.refunded_cents || 0,
      donor_name: nameOf(donor), donor_email: donor.email || d.donor_email || '', refunded_at: d.refunded_at || null };
  }), SEAT_SORTS, b, 'seat', 'asc', (a, c) => a.founder_number - c.founder_number);
  if (!wantsPage(b)) return { seats };
  const p = pageOf(seats, b, { max: 100 });
  return { seats: p.rows, total: p.total, offset: p.offset, limit: p.limit };
}

async function foundersRelease(ctx, b) {
  if (!T.UUID.test(String(b.donation_id))) throw new Refuse(400, 'bad_id');
  if (b.confirm !== true) throw new Refuse(400, 'confirm_required');
  const q = '&status=eq.refunded&founder_number=not.is.null';
  const before = (await ctx.db.rest('donations?select=id,founder_number&id=eq.' + b.donation_id + q))[0];
  if (!before) throw new Refuse(409, 'seat_not_releasable');
  const hit = await ctx.db.rest('donations?id=eq.' + b.donation_id + q, {
    method: 'PATCH', prefer: 'return=representation', body: { founder_number: null, fulfilment_status: 'none' },
  });
  if (!hit || !hit.length) throw new Refuse(409, 'seat_not_releasable');
  await audit(ctx, 'founders.release', 'donations', b.donation_id, { seat: before.founder_number });
  return { released: true };
}

/* ------------------------------------------------------------------ */
/* Year-end giving statements                                          */
/* ------------------------------------------------------------------ */
const STATEMENT_BATCH = 25;          // emails per call
const STATEMENT_BUDGET_MS = 7000;    // stop starting new sends after this long; the page calls again from `next`
const STMT_REQUIRED = ['id', 'paid_at', 'amount_cents', 'status', 'donor_id'];
const STMT_OPTIONAL = ['fund', 'frequency', 'tier', 'merch_opt_out', 'refunded_cents', 'donor_email', 'donors(first_name,last_name,email)'];

function statementYear(v) {
  const y = Number(v);
  if (!Number.isInteger(y) || y < 2000 || y > 2100) throw new Refuse(400, 'bad_year');
  return y;
}

// One entry per donor email with at least one counted gift in `year`, in a fixed order (so `next` is stable).
async function statementPlan(ctx, year) {
  const S = require('./_lib/statement.js');
  const rest = '&paid_at=gte.' + (year - 1) + '-12-31T00:00:00Z&paid_at=lt.' + (year + 1) + '-01-02T00:00:00Z&order=paid_at.asc';
  const { rows } = await selectFlexible(ctx, 'donations', STMT_REQUIRED, STMT_OPTIONAL, rest, 50000);
  const by = {};
  for (const r of rows) {
    const donor = T.one(r.donors) || {};
    const email = lower(donor.email || r.donor_email).trim();
    if (!email || !email.includes('@')) continue;
    (by[email] = by[email] || { email, donor: { email, first_name: donor.first_name || '', last_name: donor.last_name || '' }, rows: [] }).rows.push(r);
  }
  let levels = {}, funds = {};
  for (const cols of ['slug,items,fmv_cents', 'slug,items']) {
    try { (await ctx.db.restAll('giving_levels?select=' + cols + '&order=slug.asc')).forEach((l) => { levels[l.slug] = l; }); break; } catch (e) { levels = {}; }
  }
  try { (await ctx.db.restAll('funds?select=slug,label&order=slug.asc')).forEach((f) => { funds[f.slug] = f.label; }); } catch (e) { funds = {}; }
  const list = [];
  for (const k of Object.keys(by).sort()) {
    const st = S.buildStatement(by[k].rows, { year, donor: by[k].donor, levels, funds, now: ctx.now().toISOString() });
    if (st.gifts.length) list.push({ email: k, statement: st });
  }
  return list;
}

async function statementsRun(ctx, b) {
  const year = statementYear(b.year);
  const plan = await statementPlan(ctx, year);
  if (b.mode !== 'send') return { year, donors: plan.length, dry_run: true, email_configured: T.emailConfigured(ctx.env) };
  // Real sends need the number typed by staff to match what the dry run counts right now.
  if (Number(b.confirm_count) !== plan.length || !plan.length) throw new Refuse(409, 'count_mismatch', { donors: plan.length });
  if (!T.emailConfigured(ctx.env)) throw new Refuse(503, 'email_not_configured');
  const start = Math.max(0, Math.min(plan.length, Number.parseInt(b.offset, 10) || 0));
  const t0 = Date.now();
  let i = start, sent = 0, failed = 0;
  while (i < plan.length && i - start < STATEMENT_BATCH && (i === start || Date.now() - t0 < STATEMENT_BUDGET_MS)) {
    const { email, statement } = plan[i];
    let r;
    try { r = await ctx.send({ template: 'annual-giving-statement', to: email, data: statement.data, idempotencyKey: 'statement:' + year + ':' + email }); } catch (e) { r = { ok: false }; }
    if (r && r.ok) sent++; else failed++;
    i++;
  }
  const done = i >= plan.length;
  await audit(ctx, 'statements.send', 'donations', null, { year, from: start, to: i, total: plan.length, sent, failed });
  return { year, total: plan.length, sent, failed, next: done ? null : i, done };
}

/* ------------------------------------------------------------------ */
/* Lane N: the staff app. Dashboard, one Messages inbox, staff list.   */
/* ------------------------------------------------------------------ */
const FOUNDERS_SEATS = 18;
const LA_TZ = 'America/Los_Angeles';
const laYmd = (iso) => new Date(iso).toLocaleDateString('en-CA', { timeZone: LA_TZ });   // YYYY-MM-DD in Los Angeles
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function lastMonths(thisMonth, n) {            // ['2026-01', ... thisMonth], oldest first
  let y = +thisMonth.slice(0, 4), m = +thisMonth.slice(5, 7);
  const out = [];
  for (let i = 0; i < n; i++) { out.unshift(y + '-' + String(m).padStart(2, '0')); m--; if (m === 0) { m = 12; y--; } }
  return out;
}

/**
 * Every dashboard number, from rows already read. Pure, so it is unit tested.
 *   d.gifts       donationView rows (any status; uncounted ones are ignored), at least back to the start of the
 *                 12-month chart and of this year
 *   d.people      rows of the people view (first_gift_at, active_monthly_cents)
 *   d.founders    seats taken
 *   d.sessions    sessionView rows of upcoming scheduled classes
 *   d.pending, d.ready   accounts waiting for approval, and how many of those have a confirmed email
 *   d.unread, d.readTracking   unread Messages inbox rows
 *   d.subscribers rows of the subscribers table
 *   d.signups     recent sign-ups [{ kind, name, email, at }]
 */
function buildDashboard(d, now) {
  const today = laYmd(now), month = today.slice(0, 7), year = today.slice(0, 4);
  const months = lastMonths(month, 12);
  const byMonth = {};
  months.forEach((k) => { byMonth[k] = 0; });
  let monthCents = 0, monthCount = 0, yearCents = 0, yearCount = 0;
  const counted_ = (d.gifts || []).filter((g) => counted(g) && g.paid_at);
  for (const g of counted_) {
    const amt = Number(g.amount_cents) || 0, net = amt - Math.min(Number(g.refunded_cents) || 0, amt);
    const day = laYmd(g.paid_at), k = day.slice(0, 7);
    if (k in byMonth) byMonth[k] += net;
    if (k === month) { monthCents += net; monthCount++; }
    if (day.slice(0, 4) === year) { yearCents += net; yearCount++; }
  }
  const people = d.people || [];
  const monthly = people.filter((p) => Number(p.active_monthly_cents) > 0);
  const sessions = d.sessions || [];
  const subs = (d.subscribers || []).filter((s) => !s.unsubscribed_at && s.confirmed_at);
  return {
    today, month_from: month + '-01', year_from: year + '-01-01',
    giving: {
      month_cents: monthCents, month_count: monthCount, year_cents: yearCents, year_count: yearCount,
      new_donors_month: people.filter((p) => p.first_gift_at && laYmd(p.first_gift_at).slice(0, 7) === month).length,
      monthly_donors: monthly.length, monthly_cents: monthly.reduce((s, p) => s + (Number(p.active_monthly_cents) || 0), 0),
      series: months.map((k) => ({ month: k, label: MONTH_NAMES[+k.slice(5, 7) - 1], cents: byMonth[k] })),
    },
    founders: { taken: Number(d.founders) || 0, total: FOUNDERS_SEATS },
    classes: {
      upcoming: sessions.length, seats_filled: sessions.reduce((s, x) => s + x.confirmed, 0), seats_total: sessions.reduce((s, x) => s + x.capacity, 0),
      next: sessions.slice(0, 5).map((s) => ({ id: s.id, name: s.name, date_text: s.date_text, time_text: s.time_text, confirmed: s.confirmed, capacity: s.capacity, waitlist: s.waitlist })),
    },
    approvals: { pending: d.pending || 0, ready: d.ready || 0 },
    requests: { open: d.openRequests || 0, accounts: d.withRequests || 0, interest: d.interest || 0 },
    messages: { unread: d.unread || 0, read_tracking: d.readTracking !== false },
    newsletter: { subscribers: subs.length },
    recent_gifts: counted_.slice().sort((a, b) => (Date.parse(b.paid_at) || 0) - (Date.parse(a.paid_at) || 0)).slice(0, 8).map((g) => ({
      id: g.id, paid_at: g.paid_at, donor_name: g.donor_name, donor_email: g.donor_email, amount_cents: g.amount_cents, fund: g.fund, frequency: g.frequency, is_anonymous: !!g.is_anonymous })),
    recent_signups: (d.signups || []).slice().sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 8),
    missing: d.missing || [],
  };
}

// Run one read; if its table is not in the database yet, use the fallback and remember the name.
async function soft(missing, name, fn, fallback) {
  try { return await fn(); } catch (e) {
    if (e && ['PGRST205', '42P01', '42703', 'PGRST204', 'PGRST200'].includes(e.code)) { missing.push(name); return fallback; }
    throw e;
  }
}

async function dashboardStats(ctx) {
  const now = ctx.now();
  const missing = [];
  const today = laYmd(now), month = today.slice(0, 7);
  const first = lastMonths(month, 12)[0] + '-01', yearStart = today.slice(0, 4) + '-01-01';
  const sinceIso = T.laToUtc(first < yearStart ? first : yearStart, '00:00').toISOString();
  const [gifts, people, founders, sessions, profiles, subs, inbox, users, interest, requested] = await Promise.all([
    soft(missing, 'donations', async () => (await selectFlexible(ctx, 'donations', DON_REQUIRED, DON_OPTIONAL, '&order=paid_at.desc&paid_at=gte.' + sinceIso, 50000)).rows.map(donationView), []),
    soft(missing, 'people', () => ctx.db.restAll('people?select=email,name,first_gift_at,active_monthly_cents&order=email', 100000), []),
    soft(missing, 'founders', async () => {
      // founders_taken() counts seats held back by JDF (donation_settings.founders_reserved) as well as paid seats
      try { const n = await ctx.db.rest('rpc/founders_taken', { method: 'POST', body: {} }); if (typeof n === 'number') return n; } catch (e) { /* fall back */ }
      return (await ctx.db.restAll('donations?select=id&founder_number=not.is.null', 1000)).length;
    }, 0),
    soft(missing, 'training_sessions', async () => (await ctx.db.restAll('training_sessions?select=' + ADMIN_SESSION_SELECT + SCOPES.upcoming(now), 500)).map((s) => sessionView(s, now)), []),
    soft(missing, 'profiles', () => ctx.db.restAll('profiles?select=id,email,full_name,status,role,created_at&order=created_at.desc', 100000), []),
    soft(missing, 'subscribers', () => ctx.db.restAll('subscribers?select=id,email,first_name,confirmed_at,unsubscribed_at,created_at&order=created_at.desc', 100000), []),
    soft(missing, 'messages', () => loadInbox(ctx), { rows: [], readTracking: true }),
    soft(missing, 'auth', () => ctx.db.authUsers(), []),
    soft(missing, 'class_interest', () => ctx.db.restAll('class_interest?select=user_id&order=user_id', 100000), []),
    soft(missing, 'class_requests', () => ctx.db.restAll('registrations?select=user_id,training_sessions(starts_at,status)&status=eq.requested&order=id', 20000), []),
  ]);
  const confirmed = {};
  for (const u of users) if (u.email_confirmed_at) confirmed[u.id] = true;
  const pending = profiles.filter((p) => p.status === 'pending' && p.role !== 'staff');
  const pendingIds = new Set(pending.map((p) => p.id));
  const openReq = requested.filter((r) => { const s = T.one(r.training_sessions); return s && s.status === 'scheduled' && new Date(s.starts_at) > now && pendingIds.has(r.user_id); });
  const signups = profiles.slice(0, 8).map((p) => ({ kind: 'Account', name: p.full_name || '', email: p.email || '', at: p.created_at }))
    .concat(subs.slice(0, 8).map((s) => ({ kind: 'Newsletter', name: s.first_name || '', email: s.email, at: s.created_at })));
  return buildDashboard({
    gifts, people, founders, sessions, pending: pending.length, ready: pending.filter((p) => confirmed[p.id]).length,
    unread: inbox.rows.filter((r) => !r.read).length, readTracking: inbox.readTracking, subscribers: subs, signups, missing,
    openRequests: openReq.length, withRequests: new Set(openReq.map((r) => r.user_id)).size, interest: interest.length,
  }, now);
}

/* ---------- one inbox: concern reports + contact messages + help widget ---------- */
const INBOX_KINDS = ['concern', 'contact', 'widget'];

async function loadInbox(ctx) {
  const [rep, msg] = await Promise.all([
    selectFlexible(ctx, 'concern_reports', ['id', 'created_at', 'concern_type', 'location', 'incident_datetime', 'description', 'reporter_name', 'reporter_email', 'reporter_phone', 'status', 'handled_by', 'page'], ['read_at'], '&order=created_at.desc', 20000),
    selectFlexible(ctx, 'contact_messages', ['id', 'created_at', 'name', 'email', 'phone', 'message', 'page', 'payload'], ['read_at'], '&order=created_at.desc', 20000),
  ]);
  const readTracking = !msg.missing.includes('read_at');
  const rows = [];
  for (const x of rep.rows) {
    rows.push({ key: 'concern:' + x.id, kind: 'concern', id: x.id, created_at: x.created_at, name: x.reporter_name || '', email: x.reporter_email || '', phone: x.reporter_phone || '',
      topic: x.concern_type || 'Concern report', body: x.description || '', location: x.location || '', incident: x.incident_datetime || '', page: x.page || '', details: '',
      status: x.status, handled_by: x.handled_by || '', read: !!x.read_at || x.status !== 'new' });
  }
  for (const m of msg.rows) {
    const v = messageView(m);
    rows.push({ key: v.source === 'help-widget' ? 'widget:' + v.id : 'contact:' + v.id, kind: v.source === 'help-widget' ? 'widget' : 'contact', id: v.id, created_at: v.created_at, name: v.name, email: v.email, phone: v.phone,
      topic: v.topic, body: v.message, location: '', incident: '', page: v.page, details: v.details, status: '', handled_by: '', read: readTracking ? !!m.read_at : true });
  }
  rows.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  return { rows, readTracking };
}

const INBOX_SORTS = { created_at: (r) => r.created_at, name: (r) => lower(r.name || r.email), kind: (r) => r.kind, topic: (r) => lower(r.topic), status: (r) => (r.read ? 1 : 0) };

// Inbox filters: type, read state, free text, received between two LA days; sort by a column.
function filterInbox(rows, f) {
  f = f || {};
  const r = dateRange(f.from, f.to);
  let out = rows.filter((x) =>
    (!f.type || f.type === 'all' || x.kind === f.type) &&
    (!f.read || f.read === 'all' || (f.read === 'unread') === !x.read) &&
    inRange(x.created_at, r) &&
    matches(f.q, x.name, x.email, x.phone, x.topic, x.body, x.location, x.details));
  const key = INBOX_SORTS[f.sort];
  if (key) {
    const dir = f.dir === 'asc' ? 1 : -1;
    out = out.slice().sort((a, b) => { const p = key(a), q = key(b); return (p < q ? -1 : p > q ? 1 : 0) * dir || (a.created_at < b.created_at ? 1 : -1); });
  }
  return out;
}

async function inboxList(ctx, b) {
  const all = await loadInbox(ctx);
  const rows = filterInbox(all.rows, b);
  if (b.format === 'csv') {
    await audit(ctx, 'export', 'inbox', null, { count: rows.length });
    return csvReply('messages', [['created_at', 'Received'], ['kind', 'Type'], ['topic', 'Topic'], ['name', 'Name'], ['email', 'Email'], ['phone', 'Phone'], ['body', 'Message'],
      ['location', 'Where'], ['incident', 'When'], ['status', 'Report status'], [(x) => (x.read ? 'read' : 'unread'), 'Read'], ['page', 'Page']], rows);
  }
  const p = pageOf(rows, b, { def: 100, max: 300 });
  const count = (fn) => all.rows.filter(fn).length;
  return {
    rows: p.rows, total: p.total, offset: p.offset, limit: p.limit, read_tracking: all.readTracking,
    counts: { all: all.rows.length, unread: count((x) => !x.read), concern: count((x) => x.kind === 'concern'), contact: count((x) => x.kind === 'contact'), widget: count((x) => x.kind === 'widget') },
  };
}

async function inboxMark(ctx, b) {
  if (!INBOX_KINDS.includes(b.kind) || !T.UUID.test(String(b.id))) throw new Refuse(400, 'bad_request');
  const table = b.kind === 'concern' ? 'concern_reports' : 'contact_messages';
  const body = b.read === false ? { read_at: null, read_by: null } : { read_at: ctx.now().toISOString(), read_by: ctx.staff.id };
  let rows;
  try {
    rows = await ctx.db.rest(table + '?id=eq.' + b.id, { method: 'PATCH', prefer: 'return=representation', body });
  } catch (e) {
    if (e.code === '42703' || e.code === 'PGRST204') throw new Refuse(409, 'column_missing', { column: 'read_at' });
    throw e;
  }
  if (!rows.length) throw new Refuse(404, 'not_found');
  return {};
}

async function staffList(ctx) {
  const [profiles, users] = await Promise.all([
    ctx.db.restAll('profiles?select=id,email,full_name,status,created_at&role=eq.staff&order=created_at'),
    ctx.db.authUsers().catch(() => []),
  ]);
  const auth = {};
  for (const u of users) auth[u.id] = u;
  return { staff: profiles.map((p) => ({ id: p.id, name: p.full_name || '', email: p.email || (auth[p.id] || {}).email || '', status: p.status, created_at: p.created_at,
    last_sign_in_at: (auth[p.id] || {}).last_sign_in_at || null, is_me: p.id === ctx.staff.id })) };
}

// Give an email address staff access. An existing account is promoted; a new address is invited by email
// (Supabase Auth sends the invitation, the person chooses a password, then lands in the staff back end).
// Every change is written to staff_audit with who made it.
async function staffAdd(ctx, b) {
  const email = String(b.email || '').trim().toLowerCase();
  const name = String(b.full_name || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (email.length > 254 || !/^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$/.test(email)) throw new Refuse(400, 'bad_email');
  const find = () => ctx.db.rest('profiles?select=id,email,full_name,role,status&email=eq.' + encodeURIComponent(email));
  let p = (await find())[0], invited = false;
  if (p && p.role === 'staff' && p.status === 'approved') return { unchanged: true };
  if (!p) {
    const redirect = T.siteUrl(ctx.env) + '/account.html?next=staff';
    const u = await ctx.db.authPost('invite?redirect_to=' + encodeURIComponent(redirect), { email, data: { full_name: name } });
    invited = true;
    const id = u && (u.id || (u.user && u.user.id));
    p = (await find())[0] || (id ? { id, email } : null);
    if (!p || !T.UUID.test(String(p.id))) throw new Refuse(502, 'invite_failed');
  }
  const patch = { role: 'staff', status: 'approved', approved_at: ctx.now().toISOString() };
  if (name && !p.full_name) patch.full_name = name;
  await ctx.db.rest('profiles?id=eq.' + p.id, { method: 'PATCH', prefer: 'return=minimal', body: patch });
  let confirmed = false;
  if (!invited) { try { const u = await ctx.db.authAdmin('users/' + p.id); confirmed = !!(u && u.email_confirmed_at); } catch (e) { /* shown as not confirmed */ } }
  await audit(ctx, 'staff.add', 'profiles', p.id, { email, invited });
  return { invited, email_confirmed: confirmed };
}

// Take staff access away. The person keeps their member account.
async function staffRemove(ctx, b) {
  if (!T.UUID.test(String(b.id))) throw new Refuse(400, 'bad_id');
  if (b.id === ctx.staff.id) throw new Refuse(409, 'self');
  const p = (await ctx.db.rest('profiles?select=id,email,role&id=eq.' + b.id))[0];
  if (!p) throw new Refuse(404, 'not_found');
  if (p.role !== 'staff') return { unchanged: true };
  await ctx.db.rest('profiles?id=eq.' + b.id, { method: 'PATCH', prefer: 'return=minimal', body: { role: 'member' } });
  await audit(ctx, 'staff.remove', 'profiles', b.id, { email: p.email || '' });
  return {};
}

/* ------------------------------------------------------------------ */
/* Class requests and the interest list (db/class-requests.sql)       */
/* ------------------------------------------------------------------ */
const PROGRAMS = { civilian: 'Civilian self-defense', women: 'Women', firearms: 'Firearms safety', kids: 'Kids', not_sure: 'Not sure yet' };
const LEVELS = { new: 'New to this', some: 'Some training', experienced: 'Experienced', not_sure: 'Not sure' };

// Pending accounts that asked for a seat in an upcoming class: who, which classes, and their interest-list answers.
// Approving one (members.set_status) turns the requests into seats or waitlist places and emails them.
async function requestsList(ctx) {
  const now = ctx.now();
  const regs = await ctx.db.restAll('registrations?select=id,user_id,session_id,status,created_at,profiles(full_name,email,phone,status),training_sessions(id,title,starts_at,status,capacity)&status=eq.requested&order=created_at', 20000);
  const by = {};
  for (const r of regs) {
    const s = T.one(r.training_sessions), p = T.one(r.profiles) || {};
    if (!s || s.status !== 'scheduled' || new Date(s.starts_at) <= now) continue;
    const m = by[r.user_id] || (by[r.user_id] = { id: r.user_id, full_name: p.full_name || '', email: p.email || '', phone: p.phone || '', status: p.status || '', requests: [], first_at: r.created_at });
    m.requests.push({ id: r.id, session_id: r.session_id, name: s.title || 'Training session', starts_at: s.starts_at, date_text: T.fmtDate(s.starts_at) + ', ' + T.fmtTime(s.starts_at), requested_at: r.created_at });
  }
  const ids = Object.keys(by);
  if (ids.length) {
    const [users, interest] = await Promise.all([
      ctx.db.authUsers().catch(() => []),
      ctx.db.restAll('class_interest?select=user_id,programs,level&user_id=in.(' + ids.join(',') + ')&order=user_id').catch(() => []),
    ]);
    for (const u of users) if (by[u.id]) by[u.id].email_confirmed = !!u.email_confirmed_at;
    for (const i of interest) if (by[i.user_id]) by[i.user_id].interest = { programs: (i.programs || []).map((x) => PROGRAMS[x] || x), level: LEVELS[i.level] || '' };
  }
  const rows = Object.values(by).filter((m) => m.status === 'pending').sort((a, b) => (a.first_at < b.first_at ? -1 : 1));
  return { rows, total: rows.length, open_requests: rows.reduce((n, m) => n + m.requests.length, 0) };
}

const INTEREST_SORTS = { created_at: (r) => r.created_at || '', updated_at: (r) => r.updated_at || '', name: (r) => lower(r.full_name || r.email), status: (r) => r.status || '', level: (r) => r.level || '' };

// The class interest list: name, email, account status, programs, level, note, dates. Filter by program, status, text.
async function interestList(ctx, b) {
  const rows0 = await ctx.db.restAll('class_interest?select=user_id,programs,level,note,created_at,updated_at&order=created_at.desc', 20000);
  const ids = rows0.map((r) => r.user_id).filter((id) => T.UUID.test(String(id)));
  const prof = {};
  for (let i = 0; i < ids.length; i += 200) {
    for (const p of await ctx.db.rest('profiles?select=id,email,full_name,phone,status&id=in.(' + ids.slice(i, i + 200).join(',') + ')')) prof[p.id] = p;
  }
  const all = rows0.map((r) => {
    const p = prof[r.user_id] || {};
    return { user_id: r.user_id, full_name: p.full_name || '', email: p.email || '', phone: p.phone || '', status: p.status || '',
      programs: r.programs || [], program_labels: (r.programs || []).map((x) => PROGRAMS[x] || x), level: r.level || '', level_label: LEVELS[r.level] || '',
      note: r.note || '', created_at: r.created_at, updated_at: r.updated_at };
  });
  const counts = { total: all.length, by_program: {}, by_status: {} };
  for (const k of Object.keys(PROGRAMS)) counts.by_program[k] = 0;
  for (const r of all) {
    for (const k of r.programs) counts.by_program[k] = (counts.by_program[k] || 0) + 1;
    counts.by_status[r.status || 'none'] = (counts.by_status[r.status || 'none'] || 0) + 1;
  }
  const program = Object.prototype.hasOwnProperty.call(PROGRAMS, b.program) ? b.program : '';
  const status = ['pending', 'approved', 'blocked'].includes(b.status) ? b.status : '';
  let rows = all.filter((r) => (!program || r.programs.includes(program)) && (!status || r.status === status) && matches(b.q, r.full_name, r.email, r.phone, r.note));
  rows = sortBy(rows, INTEREST_SORTS, b, 'created_at', 'desc', (x, y) => (x.user_id < y.user_id ? -1 : 1));
  if (b.format === 'csv') {
    await audit(ctx, 'export', 'class_interest', null, { count: rows.length, program: program || null });
    return csvReply('class-interest', [['full_name', 'Name'], ['email', 'Email'], ['phone', 'Phone'], ['status', 'Account status'],
      [(r) => r.program_labels.join('; '), 'Programs'], ['level_label', 'Level'], ['note', 'Note'], ['created_at', 'Joined the list'], ['updated_at', 'Last updated']], rows);
  }
  const out = { rows, counts, programs: PROGRAMS, levels: LEVELS };
  if (wantsPage(b)) { const p = pageOf(rows, b, { max: 100 }); Object.assign(out, { rows: p.rows, total: p.total, offset: p.offset, limit: p.limit }); } else out.total = rows.length;
  return out;
}

// "Email the interest list" for one session. preview: true answers the counts and sends nothing.
async function sessionsAnnounce(ctx, b) {
  if (!T.UUID.test(String(b.id || ''))) throw new Refuse(400, 'bad_id');
  const out = await T.announceSession(ctx, b.id, { preview: b.preview === true, budgetMs: 8000 });
  if (out.error === 'not_found') throw new Refuse(404, 'not_found');
  if (out.error) throw new Refuse(409, out.error);
  if (!out.preview) await audit(ctx, 'sessions.announce', 'training_sessions', b.id, { sent: out.tally.sent, failed: out.tally.failed, remaining: out.remaining });
  return out.preview ? out : Object.assign({}, out, { emails: { announcement: out.tally } });
}

/* ------------------------------------------------------------------ */
/* Endpoint                                                           */
/* ------------------------------------------------------------------ */
async function me(ctx) {
  let hours = null;
  try { hours = Number(await ctx.db.rest('rpc/address_reveal_hours', { method: 'POST', body: {} })) || null; } catch (e) { /* db/training.sql not re-run yet */ }
  return { staff: { id: ctx.staff.id, email: ctx.staff.email, name: ctx.staff.full_name }, email_configured: T.emailConfigured(ctx.env), reveal_hours: hours };
}

const ACTIONS = {
  me,
  'tracks.list': tracksList,
  'sessions.list': sessionsList,
  'sessions.attendees': sessionsAttendees,
  'sessions.save': sessionsSave,
  'sessions.cancel': sessionsCancel,
  'sessions.calendar': sessionsCalendar,
  'registrations.remove': registrationsRemove,
  'reminders.run': remindersRun,
  'members.list': membersList,
  'members.set_status': membersSetStatus,
  'members.note': membersNote,
  'reports.list': reportsList,
  'reports.set_status': reportsSetStatus,
  'messages.list': messagesList,
  'subscribers.list': subscribersList,
  'donations.list': donationsList,
  'donors.list': donorsList,
  'settings.get': settingsGet,
  'settings.save_funds': settingsSaveFunds,
  'settings.save_levels': settingsSaveLevels,
  'settings.save_link': settingsSaveLink,
  'founders.review': foundersReview,
  'founders.release': foundersRelease,
  'statements.run': statementsRun,
  'dashboard.stats': dashboardStats,
  'inbox.list': inboxList,
  'inbox.mark': inboxMark,
  'staff.list': staffList,
  'staff.add': staffAdd,
  'staff.remove': staffRemove,
  'requests.list': requestsList,
  'interest.list': interestList,
  'sessions.announce': sessionsAnnounce,
};

// Lane preorder: the staff Merch screen (orders, mark shipped, cancel, prices, tax and shipping). The actions live in
// api/_lib/merch.js and use this file's own staff check, audit log, CSV and paging helpers.
Object.assign(ACTIONS, require('./_lib/merch.js').adminActions({ Refuse, audit, csvReply, pageOf, wantsPage, dateRange, inRange, matches, UUID: T.UUID }));

// Lane campaign: the staff Ambassadors screen (applications, approve / pause / reject, edit or hide a bio) and the
// year-end campaign settings (goal, dates, offline amount). The actions live in api/_lib/ambassadors.js.
Object.assign(ACTIONS, require('./_lib/ambassadors.js').adminActions({ Refuse, audit, csvReply, pageOf, wantsPage, matches }));

// Lane voices: testimonials and the upload links for them and the campaign video (api/_lib/media.js, api/_lib/storage.js).
Object.assign(ACTIONS, require('./_lib/media.js').adminActions({ Refuse, audit }));

// Lane invite: staff bulk invitations to become ambassadors (preview, send, list, resend, revoke). api/_lib/invites.js.
Object.assign(ACTIONS, require('./_lib/invites.js').adminActions({ Refuse, audit, pageOf, wantsPage, matches }));

async function handler(req, res, opts) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).json({ ok: false, error: 'method_not_allowed' }); }
  const env = process.env;
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return res.status(503).json({ ok: false, error: 'not_configured' });

  const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = null; } }
  if (!body || typeof body !== 'object' || Array.isArray(body)) body = {};
  const action = String(body.action || '');
  const ctx = T.makeCtx(env, opts && opts.ctx);

  try {
    const who = await verifyStaff(ctx.db, token);
    if (who.error) return res.status(who.status).json({ ok: false, error: who.error });
    ctx.staff = who.staff;
    if (!Object.prototype.hasOwnProperty.call(ACTIONS, action)) return res.status(400).json({ ok: false, error: 'unknown_action' });
    const out = await ACTIONS[action](ctx, body);
    if (out && typeof out.csv === 'string') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="' + out.filename + '"');
      return res.status(200).send(out.csv);
    }
    return res.status(200).json(Object.assign({ ok: true }, out));
  } catch (err) {
    if (err instanceof Refuse) return res.status(err.status).json(Object.assign({ ok: false, error: err.code }, err.extra));
    if (err && (err.code === 'PGRST205' || err.code === '42P01')) return res.status(409).json({ ok: false, error: 'table_missing', table: err.object || '' });
    if (err && (err.code === '42703' || err.code === 'PGRST204')) return res.status(409).json({ ok: false, error: 'column_missing', column: err.object || '' });
    if (err && err.code === '23503') return res.status(409).json({ ok: false, error: 'linked_row_missing' });
    console.error('admin-tools failed', action.slice(0, 40), String((err && err.message) || '').slice(0, 40));
    return res.status(502).json({ ok: false, error: 'failed' });
  }
}

module.exports = handler;
module.exports.lib = {
  ACTIONS, FUND_COLS, LEVEL_COLS, SETTINGS_COLS, dateRange, inRange, matches, csvCell, toCsv, donationTotals, filterMembers,
  checkoutUrlOk, detect, verifyStaff, sessionView, messageView, donationView, counted, parseCalendarInput,
  buildDashboard, filterInbox, lastMonths, filterDonations, sortDonations,
  PAGE_DEFAULT, wantsPage, pageOf, sortBy, sortMembers, SEAT_SORTS, SEAT_RANK, PROGRAMS, LEVELS,
};
