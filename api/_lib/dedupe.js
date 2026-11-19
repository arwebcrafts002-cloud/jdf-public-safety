/**
 * Duplicate donors: detection (pure) and the staff merge (lane dedupe). Not an endpoint; api/admin-people.js calls it.
 *
 * Detection groups DONOR rows that are probably one person, strongest reason first:
 *   email    the same normalized email (a donor's address or one of its alternates)          certain
 *   square   the same Square customer id                                                      certain
 *   person   two donor rows whose addresses the People list already treats as one person     certain
 *   phone    the same phone, digits only (US 10-digit)                                        high
 *   name     the same full name, case and spacing ignored                                     possible
 * A group is listed under its strongest reason only. Nothing here merges anything: staff click Merge.
 * A group of more than GROUP_MAX donors for phone or name (a shared office line, a very common name) is skipped.
 */
'use strict';
const M = require('./donor-match.js');

const GROUP_MAX = 8;
const ORDER = ['email', 'square', 'person', 'phone', 'name'];
const CONFIDENCE = { email: 'certain', square: 'certain', person: 'certain', phone: 'high', name: 'possible' };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The donor to keep: one with a member account, then the most recent gift, then the most given, then the oldest. */
function keepRank(m) {
  return [m.has_account ? 1 : 0, m.last_gift_at || '', Number(m.lifetime_cents) || 0, Number(m.gifts) || 0];
}
function pickKeep(members) {
  const sorted = members.slice().sort((a, b) => {
    const x = keepRank(a), y = keepRank(b);
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] > y[i] ? -1 : 1;
    const la = a.email === M.lower(a.email) ? 0 : 1, lb = b.email === M.lower(b.email) ? 0 : 1;   // a tidy lower-case address first
    if (la !== lb) return la - lb;
    const ca = String(a.created_at || ''), cb = String(b.created_at || '');
    return ca !== cb ? (ca < cb ? -1 : 1) : String(a.id) < String(b.id) ? -1 : 1;   // then the older record
  });
  return sorted[0];
}

/**
 * o.donors  [{ id, email, first_name, last_name, phone, square_customer_id, alternate_emails, alternate_phones, created_at }]
 * o.people  rows of the people view [{ email, gifts, lifetime_cents, last_gift_at, member_status, profile_id }]
 * o.merges  [{ from_email, into_email }]   (people_merges)
 * Returns [{ id, reason, confidence, key, keep, members: [view] }], strongest first, then by most given.
 */
function findGroups(o) {
  o = o || {};
  const alias = {};
  (o.merges || []).forEach((m) => { alias[M.lower(m.from_email)] = M.lower(m.into_email); });
  const person = (e) => { let x = M.lower(e), n = 0; while (alias[x] && n++ < 10) x = alias[x]; return x; };
  const byPerson = new Map((o.people || []).filter((p) => p && p.email).map((p) => [person(p.email), p]));
  const view = (d) => {
    const p = byPerson.get(person(d.email)) || {};
    return {
      id: d.id, email: d.email, name: [d.first_name, d.last_name].filter(Boolean).join(' ').trim(), phone: d.phone || '',
      alternate_emails: d.alternate_emails || [], alternate_phones: d.alternate_phones || [],
      gifts: Number(p.gifts) || 0, lifetime_cents: Number(p.lifetime_cents) || 0, last_gift_at: p.last_gift_at || null,
      has_account: !!(p.profile_id || p.member_status), created_at: d.created_at || null,
    };
  };
  const donors = (o.donors || []).filter((d) => d && d.id && d.email);
  const keys = { email: new Map(), square: new Map(), person: new Map(), phone: new Map(), name: new Map() };
  const put = (kind, k, d) => { if (!k) return; if (!keys[kind].has(k)) keys[kind].set(k, new Map()); keys[kind].get(k).set(d.id, d); };
  for (const d of donors) {
    const addrs = [d.email].concat(d.alternate_emails || []).map(M.normEmail).filter(Boolean);
    new Set(addrs).forEach((a) => put('email', a, d));
    put('square', String(d.square_customer_id || '').trim(), d);
    put('person', person(d.email), d);
    new Set([M.normPhone(d.phone)].concat((d.alternate_phones || []).map(M.normPhone)).filter(Boolean)).forEach((p) => put('phone', p, d));
    put('name', M.normName(d.first_name, d.last_name), d);
  }
  const covered = new Set();   // pairs already inside a stronger group
  const pairId = (a, b) => (a < b ? a + '|' + b : b + '|' + a);
  const out = [];
  for (const kind of ORDER) {
    keys[kind].forEach((map, k) => {
      const ds = Array.from(map.values());
      if (ds.length < 2) return;
      if ((kind === 'phone' || kind === 'name') && ds.length > GROUP_MAX) return;
      const pairs = [];
      for (let i = 0; i < ds.length; i++) for (let j = i + 1; j < ds.length; j++) pairs.push(pairId(ds[i].id, ds[j].id));
      if (pairs.every((p) => covered.has(p))) return;
      pairs.forEach((p) => covered.add(p));
      const members = ds.map(view);
      const keep = pickKeep(members);
      out.push({ id: kind + ':' + k, reason: kind, confidence: CONFIDENCE[kind], key: k, keep: keep.id, members });
    });
  }
  const top = (g) => Math.max.apply(null, g.members.map((m) => m.lifetime_cents));
  out.sort((a, b) => ORDER.indexOf(a.reason) - ORDER.indexOf(b.reason) || top(b) - top(a) || (a.id < b.id ? -1 : 1));
  return out;
}

/**
 * Merge one donor into another, server side, in one database transaction (rpc merge_donors, db/dedupe.sql).
 * keep / drop are donor ids. Returns the function's summary. Throws Error with .refuse = code for a caller mistake.
 */
async function mergeDonors(ctx, keepId, dropId) {
  const bad = (code) => Object.assign(new Error(code), { refuse: code });
  if (!UUID.test(String(keepId || '')) || !UUID.test(String(dropId || ''))) throw bad('bad_id');
  if (String(keepId).toLowerCase() === String(dropId).toLowerCase()) throw bad('same_donor');
  try {
    return await ctx.db.rest('rpc/merge_donors', { method: 'POST', body: { p_keep: keepId, p_drop: dropId, p_by: ctx.staff.id } });
  } catch (e) {
    const msg = String((e && (e.message || e.code)) || '');
    if (/same_donor/.test(msg)) throw bad('same_donor');
    if (/not_found/.test(msg)) throw bad('not_found');
    if (e && e.code === 'PGRST202') throw Object.assign(new Error('function_missing'), { refuse: 'function_missing', status: 409 });
    throw e;
  }
}

module.exports = { findGroups, pickKeep, mergeDonors, GROUP_MAX, UUID };
