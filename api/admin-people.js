/**
 * POST /api/admin-people   { action: '<name>', ...params }
 * Header: Authorization: Bearer <the staff member's Supabase access token>
 *
 * The server side of admin-people.html (the CRM). One profile per person, found by lower-cased email: members,
 * donors, subscribers, class attendees, contact and help-widget messages, concern reports (db/crm.sql).
 *
 * Every call, before anything else, re-checks the caller with THEIR OWN token (api/_lib/email.js requireStaff):
 * Supabase Auth must accept the token, is_staff() must be true when run as that caller, and their email must be
 * confirmed. Only then does the action run, with the server's secret key (which never leaves this function).
 *
 * Actions
 *   list         filters: q, tags[], match ('any' or 'all', default 'all'), amount_min, amount_max (dollars),
 *                from, to (Los Angeles days), fund, sort, dir, limit, offset. Answers one page of the filtered,
 *                sorted list plus `total` and `tag_options` (every tag with how many people carry it).
 *                emails[] (up to 15,000) keeps only those people: "Export selected" in the staff app.
 *                format: 'csv' answers with a CSV of the whole filtered list (limit and offset are ignored).
 *                format: 'emails' answers { emails, total }: every matching address, for "select all matching".
 *                When a date range or fund is given, amounts and "has given" are measured inside that range.
 *   tags.list    every staff tag in use with how many people carry it (suggestions for the profile tag editor)
 *   tags.bulk    { op: 'add'|'remove', tags[] (1 to 10), emails[] (1 to 1,000) }  staff tags on many people
 *                at once. More than 1,000 people is refused (the staff app sends 1,000 at a time). Audited
 *                with counts only. Automatic tags (Donor, Member, ...) cannot be added.
 *   emails       { email, limit?, offset? }  email_sends rows sent to this person, newest first (date, template,
 *                subject, status) plus `total`; with limit, one page of them
 *   email.get    { id }     one sent email: saved html, or rebuilt from saved data, or "preview not available"
 *   get          { email }  the whole profile: gifts, subscriptions, classes, messages, concern reports, note.
 *   tag.add      { email, tag }      a free staff tag
 *   tag.remove   { email, tag }
 *   note.save    { email, note }
 *   merge        { from, into }      the two emails are one person from now on; both histories show
 *   unmerge      { from }
 *   reveal.get / reveal.set { hours }  the class address reveal window (training_settings, default 48)
 *   duplicates.list { email?, limit? }  possible duplicates for staff to check: the same normalized name, the same
 *                phone or one Square customer id under two emails (lane AE, findDuplicates). Never merges anything.
 *   people.duplicates / people.merge { keep, merge } / people.merge_certain  duplicate donor records and the donor merge (lane dedupe).
 *
 * Never logged: names, emails, notes, message text. Staff actions are written to staff_audit (db/admin.sql)
 * without addresses or note text.
 *
 * Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY.
 */
'use strict';
const emailLib = require('./_lib/email.js');
const TN = require('./training-notify.js').lib;
const AT = require('./admin-tools.js').lib;
const PM = require('./_lib/pay-method.js');   // lane AD: how the donor paid
const DG = require('./donor-giving.js').lib;   // personFilter / isMine: case-insensitive email match, re-checked exactly

const EMAIL_RE = /^[^\s@<>(),;:"\\]+@[^\s@<>(),;:"\\]+\.[^\s@<>(),;:"\\]{2,}$/;
const TZ = 'America/Los_Angeles';
const PAY_COLS = ',payment_label,payment_method,fee_cents,fee_covered';   // db/payments.sql, lane AD
const PAGE_MAX = 200;
const DERIVED = ['donor', 'monthly donor', 'founders club', 'member', 'class attendee', 'newsletter', 'alerts opt-in'];
const MEMBER_TAGS = ['Member: approved', 'Member: pending', 'Member: blocked'];
const BULK_MAX = 1000;        // people per tags.bulk call
const BULK_TAGS_MAX = 10;     // tags per tags.bulk call
const FILTER_TAGS_MAX = 20;   // tags in one list filter
const LIST_EMAILS_MAX = 15000; // emails[] on list (Export selected); the same cap as a CSV
const DELETE_CHUNK = 100;     // emails per DELETE request, so the address stays short

class Refuse extends Error {
  constructor(status, code, extra) { super(code); this.status = status; this.code = code; this.extra = extra || {}; }
}

/* ------------------------------------------------------------------ pure helpers (exported for tests) */
const lower = (v) => String(v == null ? '' : v).trim().toLowerCase();
const normEmail = (v) => { const e = lower(v); return e.length <= 254 && EMAIL_RE.test(e) ? e : ''; };
const dollars = (c) => (Number(c) || 0) / 100;
const cleanTag = (v) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f<>"\\,()]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);

/** PostgREST in.(...) list with every value quoted. */
function inList(values) {
  return '(' + values.map((v) => '"' + String(v).replace(/(["\\])/g, '\\$1') + '"').join(',') + ')';
}

/** A tag filter matches a derived tag exactly or by its prefix ("Member" matches "Member: approved"), or a staff tag. */
function hasTag(p, tag) {
  const t = lower(tag);
  if (!t) return true;
  return (p.tags || []).concat(p.staff_tags || []).some((x) => { const y = lower(x); return y === t || y.startsWith(t + ':') || y.startsWith(t + ' #'); });
}

/** Does this person carry the tags? match 'any': at least one of them; anything else: every one. No tags: yes. */
function matchTags(p, tags, match) {
  if (!tags || !tags.length) return true;
  return match === 'any' ? tags.some((t) => hasTag(p, t)) : tags.every((t) => hasTag(p, t));
}

/** Tags set automatically from the data (Donor, Member: approved, Founders Club #3, ...) cannot be added by staff. */
function isAutomatic(tag) {
  return DERIVED.includes(lower(tag).split(':')[0].replace(/ #.*$/, ''));
}

/** Clean a list of staff tags: each one through cleanTag, blanks dropped, one of each (letter case ignored, first spelling kept). */
function cleanTagList(list) {
  const seen = new Set(), out = [];
  for (const v of Array.isArray(list) ? list : []) {
    const t = cleanTag(v);
    if (!t || seen.has(lower(t))) continue;
    seen.add(lower(t)); out.push(t);
  }
  return out;
}

/**
 * Every tag a filter can use, with how many people carry it (the same matching as the filter):
 * the automatic tags (as in DERIVED, plus the three member statuses), then every staff tag, A to Z.
 * [{ value, count, auto }]
 */
function tagOptions(people) {
  const staff = Array.from(new Set(people.flatMap((p) => p.staff_tags || []))).sort((a, b) => lower(a).localeCompare(lower(b)) || (a < b ? -1 : 1));
  const values = DERIVED.slice(0, 4).concat(MEMBER_TAGS, DERIVED.slice(4));
  const lists = people.map((p) => (p.tags || []).concat(p.staff_tags || []).map(lower));
  const count = (v) => {
    const t = lower(v);
    let n = 0;
    for (const l of lists) if (l.some((y) => y === t || y.startsWith(t + ':') || y.startsWith(t + ' #'))) n++;
    return n;
  };
  return values.map((v) => ({ value: v, count: count(v), auto: true })).concat(staff.map((v) => ({ value: v, count: count(v), auto: false })));
}

function laDay(iso) {
  return new Date(iso).toLocaleDateString('en-CA', { timeZone: TZ });   // YYYY-MM-DD
}

/** Net kept amount of a gift row. Only completed and partially refunded gifts count. */
function netCents(d) {
  const st = lower(d.status);
  if (st !== 'completed' && st !== 'partially_refunded') return 0;
  const amt = Number(d.amount_cents) || 0;
  return Math.max(0, amt - Math.min(Number(d.refunded_cents) || 0, amt));
}

/**
 * Totals per person inside a date range and/or fund, from raw donation rows.
 *   gifts   [{ k (canonical email), paid_at, fund, amount_cents, refunded_cents, status }]
 * Returns { [k]: { cents, count } } counting only gifts inside [from, to] (LA days, inclusive) and fund.
 */
function rangeTotals(gifts, f) {
  const out = {};
  for (const g of gifts) {
    if (!g.k) continue;
    const n = netCents(g);
    if (n <= 0) continue;
    if (f.fund && g.fund !== f.fund) continue;
    const day = laDay(g.paid_at);
    if (f.from && day < f.from) continue;
    if (f.to && day > f.to) continue;
    const r = out[g.k] || (out[g.k] = { cents: 0, count: 0 });
    r.cents += n; r.count++;
  }
  return out;
}

const SORTS = {
  lifetime: (p) => p.lifetime_cents, this_year: (p) => p.this_year_cents, last_gift: (p) => p.last_gift_at || '',
  first_gift: (p) => p.first_gift_at || '', name: (p) => lower(p.name || p.email), email: (p) => p.email, monthly: (p) => p.active_monthly_cents,
  range: (p) => p.range_cents || 0,
  gifts: (p) => p.gifts || 0, status: (p) => p.member_status || '', tags: (p) => (p.tags || []).join(', ').toLowerCase(),
};

/**
 * Filter and sort people. `rng` is rangeTotals() output or null (no date/fund filter).
 * Returns new row objects (range_cents and range_gifts added when rng is set).
 */
function filterPeople(people, f, rng) {
  f = f || {};
  const tags = (Array.isArray(f.tags) ? f.tags : f.tag ? [f.tag] : []).filter(Boolean);
  const min = f.amount_min === '' || f.amount_min == null ? null : Math.round(Number(f.amount_min) * 100);
  const max = f.amount_max === '' || f.amount_max == null ? null : Math.round(Number(f.amount_max) * 100);
  let out = people.map((p) => (rng ? Object.assign({}, p, { range_cents: (rng[p.email] || {}).cents || 0, range_gifts: (rng[p.email] || {}).count || 0 }) : p));
  out = out.filter((p) => {
    if (f.emails && !f.emails.has(p.email) && !(p.merged_from || []).some((e) => f.emails.has(e))) return false;
    if (!AT.matches(f.q, p.email, p.name, p.phone, (p.staff_tags || []).join(' '), (p.merged_from || []).join(' '))) return false;
    if (!matchTags(p, tags, f.match)) return false;
    if (f.status && f.status !== 'all' && (f.status === 'none' ? !!p.member_status : p.member_status !== f.status)) return false;
    if (f.first_from && (!p.first_gift_at || laDay(p.first_gift_at) < f.first_from)) return false;   // new donors: first gift on or after this day
    if (rng && !p.range_gifts) return false;
    const amount = rng ? p.range_cents : p.lifetime_cents;
    if (min !== null && Number.isFinite(min) && amount < min) return false;
    if (max !== null && Number.isFinite(max) && amount > max) return false;
    return true;
  });
  const key = SORTS[f.sort] || (rng ? SORTS.range : SORTS.lifetime);
  const dir = f.dir === 'asc' ? 1 : -1;
  out.sort((a, b) => { const x = key(a), y = key(b); return (x < y ? -1 : x > y ? 1 : 0) * dir || (a.email < b.email ? -1 : 1); });
  return out;
}

const CSV_COLUMNS = [
  ['email', 'Email'], ['name', 'Name'], ['phone', 'Phone'],
  ['member_status', 'Member status'], [(p) => (p.tags || []).join('; '), 'Tags'], [(p) => (p.staff_tags || []).join('; '), 'Staff tags'],
  [(p) => (p.founder_number == null ? '' : p.founder_number), 'Founders seat'],
  ['gifts', 'Gifts'], [(p) => dollars(p.lifetime_cents).toFixed(2), 'Lifetime given'], [(p) => dollars(p.this_year_cents).toFixed(2), 'Given this year'],
  [(p) => (p.range_cents === undefined ? '' : dollars(p.range_cents).toFixed(2)), 'Given in filter range'],
  ['first_gift_at', 'First gift'], ['last_gift_at', 'Last gift'], [(p) => dollars(p.active_monthly_cents).toFixed(2), 'Active monthly'],
  [(p) => (p.funds || []).join('; '), 'Funds'], ['classes', 'Classes'], [(p) => (p.newsletter ? 'yes' : ''), 'Newsletter'],
  [(p) => (p.alerts_opt_in ? 'yes' : ''), 'Alerts opt-in'], ['messages', 'Messages'], ['concerns', 'Concern reports'],
];

/* ------------------------------------------------------------------ plumbing */
async function audit(ctx, action, id, detail) {
  try {
    await ctx.db.rest('staff_audit', {
      method: 'POST', prefer: 'return=minimal',
      body: { actor_id: ctx.staff.id, actor_email: ctx.staff.email, action, target_table: 'people', target_id: id == null ? null : String(id), detail: detail || null },
    });
  } catch (e) { /* the audit table is created by db/admin.sql; the action already succeeded */ }
}

async function keyOf(ctx, email) {
  const e = normEmail(email);
  if (!e) throw new Refuse(400, 'bad_email');
  const r = await ctx.db.rest('rpc/person_key', { method: 'POST', body: { p: e } });
  return typeof r === 'string' && r ? r : e;
}

/** canonical email -> every address that now belongs to that person. */
async function addressesOf(ctx, key) {
  const rows = await ctx.db.rest('people_merges?select=from_email&into_email=eq.' + encodeURIComponent(key));
  return [key].concat((rows || []).map((r) => r.from_email));
}

async function allGiftsWithKeys(ctx, f) {
  let q = 'donations?select=donor_id,donor_email,paid_at,fund,amount_cents,refunded_cents,status&order=paid_at.desc';
  if (f.fund) q += '&fund=eq.' + encodeURIComponent(f.fund);
  const [rows, donors, merges] = await Promise.all([
    ctx.db.restAll(q, 100000),
    ctx.db.restAll('donors?select=id,email&order=id', 100000),
    ctx.db.restAll('people_merges?select=from_email,into_email&order=from_email', 100000),
  ]);
  const alias = {}; merges.forEach((m) => { alias[m.from_email] = m.into_email; });
  const byId = {}; donors.forEach((d) => { byId[d.id] = d.email; });
  return rows.map((r) => {
    const e = lower(r.donor_email || byId[r.donor_id] || '');
    return Object.assign({}, r, { k: alias[e] || e });
  });
}

/* ------------------------------------------------------------------ actions */
/** The list filters from a request body. Tags: tags[] (or one `tag`), up to 20; match 'any' or 'all' (the default). */
function listFilters(b) {
  const f = {
    q: typeof b.q === 'string' ? b.q.slice(0, 100) : '',
    tags: (Array.isArray(b.tags) ? b.tags : (b.tag ? [b.tag] : [])).map((t) => String(t == null ? '' : t).trim().slice(0, 60)).filter(Boolean).slice(0, FILTER_TAGS_MAX),
    match: b.match === 'any' ? 'any' : 'all',
    amount_min: b.amount_min, amount_max: b.amount_max, fund: typeof b.fund === 'string' ? b.fund.slice(0, 30) : '',
    sort: b.sort, dir: b.dir, status: typeof b.status === 'string' ? b.status.slice(0, 20) : '',
  };
  f.from = /^\d{4}-\d{2}-\d{2}$/.test(String(b.from || '')) ? b.from : '';
  f.to = /^\d{4}-\d{2}-\d{2}$/.test(String(b.to || '')) ? b.to : '';
  f.first_from = /^\d{4}-\d{2}-\d{2}$/.test(String(b.first_from || '')) ? b.first_from : '';
  // emails[]: only these people ("Export selected"). An empty list selects nobody.
  if (Array.isArray(b.emails)) {
    if (b.emails.length > LIST_EMAILS_MAX) throw new Refuse(413, 'too_many_rows');
    f.emails = new Set(b.emails.map(normEmail).filter(Boolean));
  }
  return f;
}

async function list(ctx, b) {
  const f = listFilters(b);
  const people = await ctx.db.restAll('people?select=*&order=email', 100000);
  const rng = (f.from || f.to || f.fund) ? rangeTotals(await allGiftsWithKeys(ctx, f), f) : null;
  const rows = filterPeople(people, f, rng);

  if (b.format === 'csv') {
    if (rows.length > LIST_EMAILS_MAX) throw new Refuse(413, 'too_many_rows');
    await audit(ctx, 'people.export', null, { count: rows.length, selected: !!f.emails, filtered: !!(f.q || f.status || f.first_from || f.tags.length || f.from || f.to || f.fund || f.amount_min || f.amount_max) });
    return { csv: AT.toCsv(CSV_COLUMNS, rows), filename: 'jdf-people-' + new Date().toISOString().slice(0, 10) + '.csv', count: rows.length };
  }
  // Every matching address and nothing else: the staff app's "select all that match", taken when a bulk action starts.
  if (b.format === 'emails') {
    if (rows.length > LIST_EMAILS_MAX) throw new Refuse(413, 'too_many_rows');
    return { emails: rows.map((p) => p.email), total: rows.length };
  }
  // One page of the filtered, sorted list (an offset past the end moves to the last page); totals cover every match.
  const page = AT.pageOf(rows, b, { def: 100, max: PAGE_MAX });
  const sum = (fn) => rows.reduce((s, p) => s + fn(p), 0);
  return {
    rows: page.rows.map((p) => Object.assign({}, p, { note: undefined, has_note: !!p.note })),
    total: page.total, offset: page.offset, limit: page.limit,
    totals: { people: rows.length, lifetime_cents: sum((p) => p.lifetime_cents), range_cents: rng ? sum((p) => p.range_cents) : null, monthly_cents: sum((p) => p.active_monthly_cents) },
    ranged: !!rng, match: f.match,
    all_tags: DERIVED.slice(),
    staff_tags: Array.from(new Set(people.flatMap((p) => p.staff_tags || []))).sort(),
    tag_options: tagOptions(people),
  };
}

async function get(ctx, b) {
  const key = await keyOf(ctx, b.email);
  const person = (await ctx.db.rest('people?select=*&email=eq.' + encodeURIComponent(key)))[0];
  if (!person) throw new Refuse(404, 'not_found');
  const emails = await addressesOf(ctx, key);
  const list_ = inList(emails);
  const emailOr = (col) => '&or=' + encodeURIComponent('(' + emails.map((e) => col + '.ilike.' + inList([e]).slice(1, -1)).join(',') + ')');
  // alternate_emails comes from db/dedupe.sql (lane match2 shows it on the profile); read without it until that is applied.
  const donorCols = 'id,email,first_name,last_name,phone,sms_consent,created_at';
  const donors = (await ctx.db.rest('donors?select=' + donorCols + ',alternate_emails' + emailOr('email')).catch((e) => {
    if (e && (e.code === '42703' || e.code === 'PGRST204')) return ctx.db.rest('donors?select=' + donorCols + emailOr('email'));
    throw e;
  })).filter((d) => emails.includes(lower(d.email)));
  const donorIds = donors.map((d) => d.id);
  // Gifts and subscriptions belong to a person by the email on the row or by the donor row with that email.
  const byPerson = DG.personFilter(emails, donorIds);
  const giftFilter = byPerson, subFilter = byPerson;
  const profiles = await ctx.db.rest('profiles?select=id,email,full_name,phone,status,role,created_at&email=in.' + encodeURIComponent(list_));
  const profileIds = profiles.map((p) => p.id);
  const giftRows = (extra) => ctx.db.rest('donations?select=id,donor_id,paid_at,amount_cents,refunded_cents,status,frequency,fund,tier,founder_number,source,receipt_sent_at,subscription_id,dedication_type,dedication_name,is_anonymous,donor_email' + extra + '&order=paid_at.desc&limit=500' + giftFilter);
  const [gifts, subs, regs, msgs, concerns, subscribers] = await Promise.all([
    // payment_label, payment_method, fee_* come from db/payments.sql (lane AD); receipt_url from an older update. Read with fewer columns until applied.
    giftRows(',receipt_url' + PAY_COLS).catch((e) => { if (e.code === '42703') return giftRows(',receipt_url').catch((e2) => { if (e2.code === '42703') return giftRows(''); throw e2; }); throw e; }),
    ctx.db.rest('subscriptions?select=id,square_subscription_id,donor_id,amount_cents,pending_amount_cents,status,fund,created_at,canceled_at,donor_email&order=created_at.desc&limit=100' + subFilter).catch((e) => {
      if (e.code === '42703') return ctx.db.rest('subscriptions?select=id,square_subscription_id,donor_id,amount_cents,status,fund,created_at,canceled_at,donor_email&order=created_at.desc&limit=100' + subFilter);
      throw e;
    }),
    profileIds.length
      ? ctx.db.rest('registrations?select=status,payment_status,created_at,training_sessions(title,starts_at,status)&user_id=in.(' + profileIds.join(',') + ')&order=created_at.desc&limit=200')
      : Promise.resolve([]),
    ctx.db.rest('contact_messages?select=id,created_at,name,email,message,payload&email=in.' + encodeURIComponent(list_) + '&order=created_at.desc&limit=100'),
    // Concern report TEXT is never copied into the CRM: date, type and status only. Open the report on admin.html.
    ctx.db.rest('concern_reports?select=id,created_at,concern_type,status&reporter_email=in.' + encodeURIComponent(list_) + '&order=created_at.desc&limit=100'),
    ctx.db.rest('subscribers?select=email,status,confirmed_at,created_at&email=in.' + encodeURIComponent(list_)),
  ]);
  const funds = {};
  try { (await ctx.db.rest('funds?select=slug,label')).forEach((x) => { funds[x.slug] = x.label; }); } catch (e) { /* funds table optional */ }
  return {
    person: Object.assign({}, person, { note: person.note || '' }),
    addresses: emails,
    gifts: gifts.filter((g) => DG.isMine(g, emails, donorIds)).map((g) => Object.assign({}, g, { net_cents: netCents(g), fund_label: funds[g.fund] || g.fund, payment_label: PM.labelForRow(g), payment_method: g.payment_method || '', fee_cents: Number(g.fee_cents) || 0, fee_covered: g.fee_covered === true && Number(g.fee_cents) > 0 })),
    subscriptions: subs.filter((x) => DG.isMine(x, emails, donorIds)),
    classes: regs.map((r) => ({ status: r.status, payment_status: r.payment_status, registered_at: r.created_at, title: r.training_sessions && r.training_sessions.title, starts_at: r.training_sessions && r.training_sessions.starts_at, session_status: r.training_sessions && r.training_sessions.status })),
    messages: msgs.map((m) => ({ id: m.id, at: m.created_at, name: m.name, email: m.email, source: (m.payload && m.payload.source) || 'contact', topic: (m.payload && m.payload.topic) || '', message: m.message || (m.payload && m.payload.message) || '' })),
    concerns,
    newsletter: subscribers,
    donors: donors.map((d) => ({ id: d.id, email: d.email, name: [d.first_name, d.last_name].filter(Boolean).join(' '), phone: d.phone, sms_consent: !!d.sms_consent, alternate_emails: (d.alternate_emails || []).map(lower) })),
  };
}

/* ------------------------------------------------------------------ Emails sent to a person (db/staff-app.sql) */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NO_PREVIEW = 'Preview not available for emails sent before 13 Nov 2026.';

/** Does this email_sends.to_email (one or several comma separated addresses) include one of `emails`? */
function sentTo(toEmail, emails) {
  const want = new Set(emails.map(lower));
  return String(toEmail || '').split(',').some((x) => want.has(lower(x)));
}

/** Every email_sends row for any address of this person, newest first: date, template, subject, status. No message body. */
async function emailsList(ctx, b) {
  const key = await keyOf(ctx, b.email);
  const emails = await addressesOf(ctx, key);
  const q = (cols) => ctx.db.restAll('email_sends?select=' + cols + '&or=' + encodeURIComponent('(' + emails.map((e) => 'to_email.ilike.*' + e.replace(/[(),"*\\]/g, '') + '*').join(',') + ')') + '&order=created_at.desc', 500);
  let rows;
  try { rows = await q('id,created_at,template,to_email,subject,status,error,is_test,html'); } catch (e) {
    if (e.code !== '42703') throw e;
    rows = await q('id,created_at,template,to_email,subject,status,error,is_test');   // db/staff-app.sql not applied yet
  }
  const all = rows.filter((r) => sentTo(r.to_email, emails)).map((r) => ({
    id: r.id, at: r.created_at, template: r.template, subject: r.subject || '', status: r.status, error: r.error || '', test: !!r.is_test,
    saved: typeof r.html === 'string' && r.html.length > 0,
  }));
  // limit/offset: the profile asks for the 10 most recent first, then pages through "Show all".
  if (!AT.wantsPage(b)) return { emails: all, total: all.length };
  const page = AT.pageOf(all, b, { max: 100 });
  return { emails: page.rows, total: page.total, offset: page.offset, limit: page.limit };
}

/** One sent email, as it went out. Older rows: re-render from the saved merge data; with neither, say so. */
async function emailGet(ctx, b) {
  if (!UUID_RE.test(String(b.id || ''))) throw new Refuse(400, 'bad_id');
  const get = (cols) => ctx.db.rest('email_sends?select=' + cols + '&id=eq.' + b.id);
  let row;
  try { row = (await get('id,created_at,template,to_email,subject,status,error,is_test,data,html'))[0]; } catch (e) {
    if (e.code !== '42703') throw e;
    row = (await get('id,created_at,template,to_email,subject,status,error,is_test'))[0];
  }
  if (!row) throw new Refuse(404, 'not_found');
  const meta = { id: row.id, at: row.created_at, template: row.template, to: row.to_email, subject: row.subject || '', status: row.status, error: row.error || '', test: !!row.is_test };
  if (typeof row.html === 'string' && row.html) return Object.assign(meta, { available: true, source: 'saved', html: row.html });
  if (row.data && typeof row.data === 'object') {
    try {
      const r = await emailLib.renderTemplate(row.template, row.data, { subject: row.subject || undefined });
      return Object.assign(meta, { available: true, source: 'rebuilt', html: r.html, note: 'Rebuilt from the details saved with this email. The wording can differ slightly if the template was edited since it was sent.' });
    } catch (e) { /* unknown template or bad data: fall through */ }
  }
  return Object.assign(meta, { available: false, source: 'none', html: '', note: NO_PREVIEW });
}

/**
 * What a bulk tag change will do, worked out from the people list before anything is written (pure).
 *   op      'add' | 'remove'
 *   tags    cleaned staff tags (cleanTagList)
 *   emails  normalized addresses from the request
 *   people  [{ email, staff_tags }] from the people view (email is the person's canonical address)
 *   merges  [{ from_email, into_email }]
 * An address that was joined into another profile counts as that profile. Letter case is ignored when comparing
 * tags: adding "board contact" where "Board contact" already exists uses the existing spelling, and removing
 * "VIP" also removes "vip". Returns { tags, people, changed, rows (add: new rows), already (add), del (remove:
 * { emails, tags } to delete), removed (remove), not_had (remove), not_found }.
 */
function planBulk(op, tags, emails, people, merges) {
  const alias = {};
  (merges || []).forEach((m) => { alias[m.from_email] = m.into_email; });
  const byEmail = new Map(people.map((p) => [p.email, p]));
  const keys = Array.from(new Set(emails.map((e) => alias[e] || e)));
  const found = keys.filter((k) => byEmail.has(k));
  const out = { tags: tags.slice(), people: found.length, changed: 0, not_found: keys.length - found.length };
  if (op === 'add') {
    const spelling = new Map();
    people.forEach((p) => (p.staff_tags || []).forEach((t) => { if (!spelling.has(lower(t))) spelling.set(lower(t), t); }));
    out.tags = tags.map((t) => spelling.get(lower(t)) || t);
    out.rows = []; out.already = 0;
    for (const k of found) {
      const have = new Set((byEmail.get(k).staff_tags || []).map(lower));
      let n = 0;
      for (const t of out.tags) { if (have.has(lower(t))) out.already++; else { out.rows.push({ email: k, tag: t }); n++; } }
      if (n) out.changed++;
    }
    return out;
  }
  const want = new Set(tags.map(lower)), delEmails = [], delTags = new Set();
  out.removed = 0; out.not_had = 0;
  for (const k of found) {
    const hit = (byEmail.get(k).staff_tags || []).filter((t) => want.has(lower(t)));
    const hitLower = new Set(hit.map(lower));
    out.not_had += tags.filter((t) => !hitLower.has(lower(t))).length;
    if (!hit.length) continue;
    out.removed += hit.length; out.changed++;
    hit.forEach((t) => delTags.add(t));
    // Rows can still sit under an address that was joined into this profile: delete those too.
    delEmails.push(k);
    for (const from of Object.keys(alias)) if (alias[from] === k) delEmails.push(from);
  }
  out.del = { emails: delEmails, tags: Array.from(delTags) };
  return out;
}

/** Every staff tag in use, A to Z, with how many people carry it: the suggestions in the profile tag editor. */
async function tagsList(ctx) {
  const rows = await ctx.db.restAll('people_tags?select=email,tag&order=tag,email', 100000);
  const by = new Map();
  for (const r of rows) {
    const t = String(r.tag || '');
    if (!t) continue;
    if (!by.has(t)) by.set(t, new Set());
    by.get(t).add(lower(r.email));
  }
  const tags = Array.from(by.keys()).sort((a, b) => lower(a).localeCompare(lower(b)) || (a < b ? -1 : 1));
  return { tags: tags.map((t) => ({ value: t, count: by.get(t).size, auto: false })) };
}

/** Staff tags on many people at once: { op: 'add'|'remove', tags[], emails[] }. At most 1,000 people per call. */
async function tagsBulk(ctx, b) {
  const op = b.op === 'add' || b.op === 'remove' ? b.op : '';
  if (!op) throw new Refuse(400, 'bad_request');
  if (!Array.isArray(b.tags) || b.tags.length > BULK_TAGS_MAX) throw new Refuse(400, 'too_many_tags', { max: BULK_TAGS_MAX });
  const tags = cleanTagList(b.tags);
  if (!tags.length) throw new Refuse(400, 'bad_tag');
  if (op === 'add' && tags.some(isAutomatic)) throw new Refuse(400, 'tag_is_automatic');
  if (!Array.isArray(b.emails) || !b.emails.length) throw new Refuse(400, 'no_people');
  if (b.emails.length > BULK_MAX) throw new Refuse(413, 'too_many_people', { max: BULK_MAX });
  const emails = Array.from(new Set(b.emails.map(normEmail).filter(Boolean)));
  const invalid = b.emails.length - b.emails.map(normEmail).filter(Boolean).length;

  const [people, merges] = await Promise.all([
    ctx.db.restAll('people?select=email,staff_tags&order=email', 100000),
    ctx.db.restAll('people_merges?select=from_email,into_email&order=from_email', 100000),
  ]);
  const plan = planBulk(op, tags, emails, people, merges);
  if (op === 'add') {
    const rows = plan.rows.map((r) => ({ email: r.email, tag: r.tag, created_by: ctx.staff.id }));
    for (let i = 0; i < rows.length; i += 1000) {
      await ctx.db.rest('people_tags?on_conflict=email,tag', { method: 'POST', prefer: 'resolution=ignore-duplicates,return=minimal', body: rows.slice(i, i + 1000) });
    }
  } else if (plan.del.emails.length) {
    for (let i = 0; i < plan.del.emails.length; i += DELETE_CHUNK) {
      const chunk = plan.del.emails.slice(i, i + DELETE_CHUNK);
      await ctx.db.rest('people_tags?email=in.' + encodeURIComponent(inList(chunk)) + '&tag=in.' + encodeURIComponent(inList(plan.del.tags)), { method: 'DELETE', prefer: 'return=minimal' });
    }
  }
  const result = op === 'add'
    ? { op, tags: plan.tags, people: plan.people, changed: plan.changed, added: plan.rows.length, already: plan.already, not_found: plan.not_found, invalid }
    : { op, tags: plan.tags, people: plan.people, changed: plan.changed, removed: plan.removed, not_had: plan.not_had, not_found: plan.not_found, invalid };
  // One audit row per call: the tags and the counts, never the addresses (people_tags.created_by records who added each tag).
  await audit(ctx, 'people.tags_bulk', null, { op, tags: plan.tags, people: plan.people, changed: plan.changed, rows: op === 'add' ? plan.rows.length : plan.removed, not_found: plan.not_found + invalid });
  return result;
}

async function tagAdd(ctx, b) {
  const key = await keyOf(ctx, b.email);
  const tag = cleanTag(b.tag);
  if (!tag) throw new Refuse(400, 'bad_tag');
  if (isAutomatic(tag)) throw new Refuse(400, 'tag_is_automatic');
  await ctx.db.rest('people_tags?on_conflict=email,tag', { method: 'POST', prefer: 'resolution=ignore-duplicates,return=minimal', body: { email: key, tag, created_by: ctx.staff.id } });
  await audit(ctx, 'people.tag_add', key, { tag });
  return { email: key, tag };
}

async function tagRemove(ctx, b) {
  const key = await keyOf(ctx, b.email);
  const tag = cleanTag(b.tag);
  if (!tag) throw new Refuse(400, 'bad_tag');
  await ctx.db.rest('people_tags?email=eq.' + encodeURIComponent(key) + '&tag=eq.' + encodeURIComponent(tag), { method: 'DELETE', prefer: 'return=minimal' });
  await audit(ctx, 'people.tag_remove', key, { tag });
  return { email: key, tag };
}

async function noteSave(ctx, b) {
  const key = await keyOf(ctx, b.email);
  const note = typeof b.note === 'string' ? b.note.slice(0, 8000) : '';
  await ctx.db.rest('people_notes?on_conflict=email', { method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal', body: { email: key, note, updated_at: new Date().toISOString(), updated_by: ctx.staff.id } });
  await audit(ctx, 'people.note', key, { length: note.length });   // never the text
  return { email: key };
}

async function merge(ctx, b) {
  const from = normEmail(b.from), into = normEmail(b.into);
  if (!from || !into) throw new Refuse(400, 'bad_email');
  if (from === into) throw new Refuse(400, 'same_person');
  let survivor;
  try {
    survivor = await ctx.db.rest('rpc/merge_people', { method: 'POST', body: { p_from: from, p_into: into, p_by: ctx.staff.id } });
  } catch (e) {
    if (e.code === 'P0001') throw new Refuse(400, 'same_person');
    throw e;
  }
  await audit(ctx, 'people.merge', survivor, { from_domain: from.split('@')[1], into_domain: into.split('@')[1] });
  return { email: survivor };
}

async function unmerge(ctx, b) {
  const from = normEmail(b.from);
  if (!from) throw new Refuse(400, 'bad_email');
  const r = await ctx.db.rest('rpc/unmerge_people', { method: 'POST', body: { p_from: from } });
  await audit(ctx, 'people.unmerge', from, null);
  return { undone: r === true };
}

async function revealGet(ctx) {
  const row = (await ctx.db.rest('training_settings?select=address_reveal_hours,updated_at&limit=1'))[0];
  return { hours: row ? row.address_reveal_hours : 48, updated_at: row ? row.updated_at : null };
}

async function revealSet(ctx, b) {
  const hours = Number(b.hours);
  if (!Number.isInteger(hours) || hours < 1 || hours > 336) throw new Refuse(400, 'bad_hours');
  await ctx.db.rest('training_settings?id=eq.true', { method: 'PATCH', prefer: 'return=minimal', body: { address_reveal_hours: hours, updated_at: new Date().toISOString(), updated_by: ctx.staff.id } });
  await audit(ctx, 'settings.reveal_hours', 'training_settings', { hours });
  return { hours };
}

/* ------------------------------------------------------------------ Lane AE: possible duplicates
 * One person under two email addresses. Found three ways, and only between two DIFFERENT people (an address that was
 * merged is already part of its person):
 *   name     the same normalized name. Letter case, accents, punctuation, initials, titles and suffixes are ignored,
 *            a common nickname is read as the full name (Bob = Robert), and only the first and last word count.
 *            A single word ("Dana") is too weak and gives no match.
 *   phone    the same phone number, digits only (a leading US 1 and an extension ignored, at least 10 digits).
 *   square   one Square customer id seen with both addresses.
 * Nothing is merged here. Staff press Merge, which is the existing merge (both histories kept, can be separated).
 * A match on the name alone is marked strength 'name' so the screen says to check first. A group with more than
 * DUP_GROUP_MAX people (a shared office line, a very common name) is skipped: it says little about any one pair.
 */
const DUP_GROUP_MAX = 8;
const DUP_LIMIT_MAX = 200;
const NICKNAMES = {
  bob: 'robert', bobby: 'robert', rob: 'robert', robby: 'robert', robbie: 'robert', bill: 'william', billy: 'william', will: 'william', willy: 'william',
  mike: 'michael', mikey: 'michael', mick: 'michael', dave: 'david', davey: 'david', davy: 'david', jim: 'james', jimmy: 'james', joe: 'joseph', joey: 'joseph',
  sam: 'samuel', sammy: 'samuel', ben: 'benjamin', benny: 'benjamin', benji: 'benjamin', dan: 'daniel', danny: 'daniel', steve: 'steven', stephen: 'steven',
  tom: 'thomas', tommy: 'thomas', tony: 'anthony', chris: 'christopher', matt: 'matthew', nick: 'nicholas', nicky: 'nicholas', alex: 'alexander',
  andy: 'andrew', drew: 'andrew', ed: 'edward', eddie: 'edward', ted: 'edward', rick: 'richard', ricky: 'richard', rich: 'richard', richie: 'richard',
  dick: 'richard', johnny: 'john', jack: 'john', jon: 'jonathan', jonny: 'jonathan', josh: 'joshua', jake: 'jacob', zach: 'zachary', zack: 'zachary',
  nate: 'nathan', larry: 'lawrence', jerry: 'gerald', ron: 'ronald', ronnie: 'ronald', don: 'donald', donnie: 'donald', ken: 'kenneth', kenny: 'kenneth',
  greg: 'gregory', jeff: 'jeffrey', pat: 'patrick', pete: 'peter', phil: 'philip', phillip: 'philip', tim: 'timothy', timmy: 'timothy', sue: 'susan',
  susie: 'susan', liz: 'elizabeth', lizzie: 'elizabeth', beth: 'elizabeth', betsy: 'elizabeth', betty: 'elizabeth', kate: 'katherine', katie: 'katherine',
  kathy: 'katherine', cathy: 'katherine', catherine: 'katherine', kathryn: 'katherine', jen: 'jennifer', jenny: 'jennifer', becky: 'rebecca',
  becca: 'rebecca', debbie: 'deborah', deb: 'deborah', debra: 'deborah', abby: 'abigail', maggie: 'margaret', meg: 'margaret', peggy: 'margaret',
  patty: 'patricia', trish: 'patricia', sandy: 'sandra', vicky: 'victoria', judy: 'judith', yossi: 'yosef', yoni: 'yonatan', shmuli: 'shmuel',
};
const NAME_SKIP = new Set(['mr', 'mrs', 'ms', 'miss', 'mx', 'dr', 'rabbi', 'rav', 'jr', 'sr', 'ii', 'iii', 'iv', 'md', 'phd', 'esq', 'the', 'and', 'family']);

/** "Dr. Robert J. O'Brien Jr." and "bob obrien" both give "robert obrien". '' when there is no first AND last name. */
function nameKey(v) {
  const s = String(v == null ? '' : v).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/['’`.]/g, '').replace(/[^a-z]+/g, ' ').trim();
  const t = s ? s.split(' ').filter((w) => w.length > 1 && !NAME_SKIP.has(w)) : [];
  if (t.length < 2) return '';
  return (NICKNAMES[t[0]] || t[0]) + ' ' + t[t.length - 1];
}

/** "+1 (310) 555-0142 ext. 9" gives "3105550142". '' for anything shorter than 10 digits or a run of one digit. */
function phoneKey(v) {
  let d = String(v == null ? '' : v).split(/x|ext|#/i)[0].replace(/\D/g, '');
  if (d.length === 11 && d[0] === '1') d = d.slice(1);
  if (d.length < 10 || d.length > 15 || /^(\d)\1+$/.test(d)) return '';
  return d;
}

/** The address to keep when two people are joined: a member account first, then the most recent gift, then the most given. */
function survivorOf(a, b) {
  const rank = (p) => [p.profile_id || p.member_status ? 1 : 0, p.last_gift_at || '', Number(p.lifetime_cents) || 0, Number(p.gifts) || 0];
  const x = rank(a), y = rank(b);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] > y[i] ? [a, b] : [b, a];
  return a.email < b.email ? [a, b] : [b, a];
}

/**
 * Possible duplicate pairs, strongest first (pure).
 *   people  rows of the people view (email is the canonical address)
 *   donors  [{ id, email, first_name, last_name, phone, square_customer_id? }]
 *   merges  [{ from_email, into_email }]
 *   links   [{ donor_email?, donor_id?, square_customer_id }] from gifts and monthly gifts
 * Returns [{ a, b, reasons ['square'|'phone'|'name'], strength 'strong'|'name', differs ['phone']?, into, from }].
 */
function findDuplicates(o) {
  o = o || {};
  const alias = {};
  (o.merges || []).forEach((m) => { alias[lower(m.from_email)] = lower(m.into_email); });
  const key = (e) => { const x = lower(e); return alias[x] || x; };
  const byKey = new Map((o.people || []).filter((p) => p && p.email).map((p) => [lower(p.email), p]));
  const facts = new Map();
  const add = (k, name, phone, sq) => {
    if (!k || !byKey.has(k)) return;
    if (!facts.has(k)) facts.set(k, { name: new Set(), phone: new Set(), square: new Set() });
    const f = facts.get(k), n = nameKey(name), p = phoneKey(phone), s = String(sq == null ? '' : sq).trim();
    if (n) f.name.add(n);
    if (p) f.phone.add(p);
    if (s) f.square.add(s);
  };
  byKey.forEach((p, k) => add(k, p.name, p.phone, ''));
  const donorEmail = {};
  (o.donors || []).forEach((d) => { donorEmail[d.id] = d.email; add(key(d.email), [d.first_name, d.last_name].filter(Boolean).join(' '), d.phone, d.square_customer_id); });
  (o.links || []).forEach((l) => add(key(l.donor_email || donorEmail[l.donor_id] || ''), '', '', l.square_customer_id));

  const pairs = new Map();
  for (const reason of ['square', 'phone', 'name']) {
    const groups = new Map();
    facts.forEach((f, k) => f[reason].forEach((v) => { if (!groups.has(v)) groups.set(v, new Set()); groups.get(v).add(k); }));
    groups.forEach((set) => {
      const ks = Array.from(set).sort();
      if (ks.length < 2 || ks.length > DUP_GROUP_MAX) return;
      for (let i = 0; i < ks.length; i++) for (let j = i + 1; j < ks.length; j++) {
        const id = ks[i] + '\n' + ks[j];
        if (!pairs.has(id)) pairs.set(id, { a: ks[i], b: ks[j], reasons: new Set() });
        pairs.get(id).reasons.add(reason);
      }
    });
  }
  const view = (p) => ({ email: p.email, name: p.name || '', phone: p.phone || '', gifts: Number(p.gifts) || 0, lifetime_cents: Number(p.lifetime_cents) || 0,
    last_gift_at: p.last_gift_at || null, member_status: p.member_status || null, has_account: !!(p.profile_id || p.member_status) });
  const out = Array.from(pairs.values()).map((pr) => {
    const A = byKey.get(pr.a), B = byKey.get(pr.b);
    const reasons = ['square', 'phone', 'name'].filter((r) => pr.reasons.has(r));
    const fa = facts.get(pr.a).phone, fb = facts.get(pr.b).phone;
    const differs = !pr.reasons.has('phone') && fa.size && fb.size ? ['phone'] : [];
    const [into, from] = survivorOf(A, B);
    return { a: view(A), b: view(B), reasons, strength: reasons.some((r) => r !== 'name') ? 'strong' : 'name', differs, into: into.email, from: from.email };
  });
  const top = (p) => Math.max(p.a.lifetime_cents, p.b.lifetime_cents);
  out.sort((x, y) => (x.strength === y.strength ? 0 : x.strength === 'strong' ? -1 : 1) || y.reasons.length - x.reasons.length ||
    x.differs.length - y.differs.length || top(y) - top(x) || (x.a.email + x.b.email < y.a.email + y.b.email ? -1 : 1));
  return out;
}

/** Donor rows, with the Square customer id when db/square.sql has added it. */
async function dupDonors(ctx) {
  try { return await ctx.db.restAll('donors?select=id,email,first_name,last_name,phone,square_customer_id&order=id', 100000); } catch (e) {
    if (e.code !== '42703' && e.code !== 'PGRST204') throw e;
    return ctx.db.restAll('donors?select=id,email,first_name,last_name,phone&order=id', 100000);
  }
}
/** Square customer ids seen on gifts and monthly gifts. Missing columns or tables just mean no links. */
async function dupLinks(ctx) {
  const soft = (p) => p.catch(() => []);
  const [g, s] = await Promise.all([
    soft(ctx.db.restAll('donations?select=donor_email,donor_id,square_customer_id&square_customer_id=not.is.null&order=paid_at.desc', 100000)),
    soft(ctx.db.restAll('subscriptions?select=donor_email,donor_id,square_customer_id&square_customer_id=not.is.null&order=created_at.desc', 100000)),
  ]);
  return (g || []).concat(s || []);
}

/** duplicates.list  { email?, limit? }  pairs to check (all, or only those that include this person), strongest first. */
async function duplicatesList(ctx, b) {
  const [people, merges, donors, links] = await Promise.all([
    ctx.db.restAll('people?select=email,name,phone,gifts,lifetime_cents,last_gift_at,member_status,profile_id&order=email', 100000),
    ctx.db.restAll('people_merges?select=from_email,into_email&order=from_email', 100000),
    dupDonors(ctx),
    dupLinks(ctx),
  ]);
  let pairs = findDuplicates({ people, merges, donors, links });
  if (b.email !== undefined && b.email !== null && b.email !== '') {
    const k = await keyOf(ctx, b.email);
    pairs = pairs.filter((p) => p.a.email === k || p.b.email === k);
  }
  const n = Number(b.limit);
  const limit = Number.isInteger(n) && n >= 1 ? Math.min(n, DUP_LIMIT_MAX) : 50;
  return { pairs: pairs.slice(0, limit), total: pairs.length, strong: pairs.filter((p) => p.strength === 'strong').length };
}


/* ------------------------------------------------------------------ Lane dedupe: duplicate donors and the donor merge
 *   people.duplicates     groups of donor records that are probably one person (certain / high / possible), each with
 *                         the suggested record to keep. Read only.
 *   people.merge          { keep, merge }  donor ids (or emails): the second record is folded into the first, in one
 *                         database transaction (db/dedupe.sql merge_donors). Refuses a record merged into itself.
 *   people.merge_certain  every group the server is CERTAIN about (same email, same Square customer): staff pressed
 *                         "Merge all certain duplicates". Phone and same-name groups are never merged here.
 * Each merge is audited with both donor ids and both emails.
 */
const DD = require('./_lib/dedupe.js');
const DM = require('./_lib/donor-match.js');
const MERGE_CERTAIN_MAX = 100;

async function dedupeLoad(ctx) {
  const [donors, people, merges] = await Promise.all([
    ctx.db.restAll('donors?select=id,email,first_name,last_name,phone,square_customer_id,alternate_emails,alternate_phones,created_at&order=created_at', 100000)
      .catch((e) => { if (e && (e.code === '42703' || e.code === 'PGRST204')) return dupDonors(ctx); throw e; }),
    ctx.db.restAll('people?select=email,gifts,lifetime_cents,last_gift_at,member_status,profile_id&order=email', 100000),
    ctx.db.restAll('people_merges?select=from_email,into_email&order=from_email', 100000).catch(() => []),
  ]);
  return { donors, people, merges };
}

async function peopleDuplicates(ctx, b) {
  const groups = DD.findGroups(await dedupeLoad(ctx));
  return { groups, total: groups.length, certain: groups.filter((g) => g.confidence === 'certain').length };
}

/** A donor id or an email -> the donor row (matched like a new gift is: email, then a merged address), or null. */
async function donorRef(ctx, v) {
  const s = String(v == null ? '' : v).trim();
  if (DD.UUID.test(s)) return (await ctx.db.rest('donors?select=id,email&id=eq.' + s + '&limit=1'))[0] || null;
  const e = normEmail(s);
  if (!e) throw new Refuse(400, 'bad_id');
  const sb = (method, path, body, prefer) => ctx.db.rest(path, { method, body, prefer });
  return DM.findDonor(sb, { email: e });
}

async function doMerge(ctx, keepRow, dropRow) {
  let out;
  try { out = await DD.mergeDonors(ctx, keepRow.id, dropRow.id); } catch (e) {
    if (e && e.refuse) throw new Refuse(e.status || 400, e.refuse);
    throw e;
  }
  await audit(ctx, 'people.donor_merge', keepRow.id, { keep_id: keepRow.id, merge_id: dropRow.id, keep_email: keepRow.email, merge_email: dropRow.email, moved: (out && out.moved) || {} });
  return out;
}

async function peopleMerge(ctx, b) {
  const keepRef = String(b.keep == null ? '' : b.keep).trim(), dropRef = String(b.merge == null ? '' : b.merge).trim();
  if (!keepRef || !dropRef) throw new Refuse(400, 'bad_id');
  if (keepRef.toLowerCase() === dropRef.toLowerCase()) throw new Refuse(400, 'same_donor');
  const [keep, drop] = await Promise.all([donorRef(ctx, keepRef), donorRef(ctx, dropRef)]);
  if (!keep || !drop) {
    // One of them has no donor record (a member, a subscriber): join the two addresses as one person instead.
    const into = normEmail(keep ? keep.email : keepRef), from = normEmail(drop ? drop.email : dropRef);
    if (!from || !into) throw new Refuse(404, 'not_found');
    if (from === into) throw new Refuse(400, 'same_donor');
    const out = await merge(ctx, { from, into });
    return { merged: true, kind: 'alias', email: out.email };
  }
  if (keep.id === drop.id) throw new Refuse(400, 'same_donor');
  const out = await doMerge(ctx, keep, drop);
  return { merged: true, kind: 'donor', keep: keep.id, merge: drop.id, moved: (out && out.moved) || {}, alternate_emails: (out && out.alternate_emails) || [] };
}

async function peopleMergeCertain(ctx, b) {
  let groups = DD.findGroups(await dedupeLoad(ctx)).filter((g) => g.confidence === 'certain');
  let merged = 0, failed = 0;
  const gone = new Set();
  outer: for (const g of groups) {
    const keep = g.members.find((m) => m.id === g.keep) || g.members[0];
    for (const m of g.members) {
      if (m.id === keep.id || gone.has(m.id) || gone.has(keep.id)) continue;
      if (merged >= MERGE_CERTAIN_MAX) break outer;
      try { await doMerge(ctx, { id: keep.id, email: keep.email }, { id: m.id, email: m.email }); merged++; gone.add(m.id); } catch (e) {
        if (e instanceof Refuse && e.code === 'function_missing') throw e;
        failed++;
      }
    }
  }
  await audit(ctx, 'people.donor_merge_certain', null, { merged, failed });
  return { merged, failed, more: merged >= MERGE_CERTAIN_MAX };
}

/* ------------------------------------------------------------------ Lane match2: alternate emails on a profile
 *   people.alternate_remove  { donor, email }  take one address out of a donor's alternate_emails (db/dedupe.sql). The
 *                            address then no longer matches that donor for a NEW gift; gifts already moved stay where
 *                            they are, and a CRM join of the two addresses is separate ("Separate again"). Audited.
 */
async function alternateRemove(ctx, b) {
  const id = String(b.donor == null ? '' : b.donor).trim();
  if (!UUID_RE.test(id)) throw new Refuse(400, 'bad_id');
  const email = normEmail(b.email);
  if (!email) throw new Refuse(400, 'bad_email');
  const d = (await ctx.db.rest('donors?select=id,email,alternate_emails&id=eq.' + id + '&limit=1'))[0];
  if (!d) throw new Refuse(404, 'not_found');
  const alts = (d.alternate_emails || []).map(lower);
  if (!alts.includes(email)) throw new Refuse(404, 'not_an_alternate');
  await ctx.db.rest('donors?id=eq.' + id, { method: 'PATCH', prefer: 'return=minimal', body: { alternate_emails: alts.filter((x) => x !== email) } });
  await audit(ctx, 'people.alternate_remove', id, { donor_id: id, donor_email: d.email, removed: email });
  return { removed: email, alternate_emails: alts.filter((x) => x !== email) };
}

const ACTIONS = {
  list, get, emails: emailsList, 'email.get': emailGet, 'tag.add': tagAdd, 'tag.remove': tagRemove, 'tags.bulk': tagsBulk, 'tags.list': tagsList, 'note.save': noteSave, merge, unmerge,
  'reveal.get': revealGet, 'reveal.set': revealSet,
};
ACTIONS['duplicates.list'] = duplicatesList;   // lane AE
ACTIONS['people.duplicates'] = peopleDuplicates;   // lane dedupe
ACTIONS['people.merge'] = peopleMerge;
ACTIONS['people.merge_certain'] = peopleMergeCertain;
ACTIONS['people.alternate_remove'] = alternateRemove;   // lane match2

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
    console.error('admin-people failed', action.slice(0, 40), String((err && err.message) || '').slice(0, 40));
    return res.status(502).json({ ok: false, error: 'failed' });
  }
}

module.exports = handler;
module.exports.lib = { sentTo, NO_PREVIEW, normEmail, cleanTag, inList, hasTag, netCents, rangeTotals, filterPeople, CSV_COLUMNS, ACTIONS, laDay, DERIVED,
  matchTags, isAutomatic, cleanTagList, tagOptions, planBulk, listFilters, BULK_MAX, BULK_TAGS_MAX, MEMBER_TAGS };
// Lane AE: possible duplicates (pure parts, for tests).
Object.assign(module.exports.lib, { nameKey, phoneKey, survivorOf, findDuplicates, DUP_GROUP_MAX });
