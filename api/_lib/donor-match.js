/**
 * Find the donor row a gift belongs to, or make one (lane dedupe). Not an endpoint.
 *
 *   const M = require('./_lib/donor-match.js');
 *   const donor = await M.ensureDonor(sb, { email, first_name, last_name, phone, sms_consent }, squareCustomerId);
 *   // donor is { id, email, ... } and is always an existing row when one matches.
 *
 * `sb(method, path, body, prefer)` is the caller's own Supabase REST helper (service key, throws on a non-2xx).
 *
 * Order of matching (the first hit wins; a new donor is created only when nothing matches):
 *   1. the normalized email (lower-cased and trimmed; gmail dots and +tags are NOT stripped) against donors.email
 *      or donors.alternate_emails (db/dedupe.sql: the addresses of donors merged into this one)
 *   2. the Square customer id (donors.square_customer_id, then the customer id on a monthly gift)
 *   3. the phone (digits only, US 10-digit) AND the same full name (case and spacing ignored)
 * An existing donor is never renamed: blank fields are filled in, nothing is overwritten.
 */
'use strict';

const lower = (v) => String(v == null ? '' : v).trim().toLowerCase();
const EMAIL_RE = /^[^\s@<>(),;:"\\]+@[^\s@<>(),;:"\\]+\.[^\s@<>(),;:"\\]{2,}$/;

/** Lower-case and trim. Nothing else: "a.b+x@gmail.com" stays as typed. '' when it is not an address. */
function normEmail(v) {
  const e = lower(v);
  return e && e.length <= 254 && EMAIL_RE.test(e) ? e : '';
}

/** Digits only; a leading US 1 and an extension are dropped. '' unless exactly 10 digits are left. */
function normPhone(v) {
  let d = String(v == null ? '' : v).split(/x|ext|#/i)[0].replace(/\D/g, '');
  if (d.length === 11 && d[0] === '1') d = d.slice(1);
  if (d.length !== 10 || /^(\d)\1+$/.test(d)) return '';
  return d;
}

/** "  Brandon   OSTFELD " -> "brandon ostfeld". '' unless there is a first and a last name. */
function normName(first, last) {
  const f = lower(first).replace(/\s+/g, ' '), l = lower(last).replace(/\s+/g, ' ');
  return f && l ? f + ' ' + l : '';
}
/** A single full-name string ("Brandon Ostfeld") for the staff detection: first word + last word. */
function nameOf(full) {
  const t = lower(full).replace(/\s+/g, ' ').split(' ').filter(Boolean);
  return t.length >= 2 ? t[0] + ' ' + t[t.length - 1] : '';
}

const q = encodeURIComponent;
const COLS = 'id,email,first_name,last_name,phone,sms_consent,square_customer_id,alternate_emails,alternate_phones';
const COLS_OLD = 'id,email,first_name,last_name,phone,sms_consent,square_customer_id';   // before db/dedupe.sql
const COLS_OLDER = 'id,email,first_name,last_name,phone,sms_consent';                     // before db/square.sql

const isMissingColumn = (e) => /42703|PGRST204|does not exist|Could not find/i.test(String((e && (e.code || e.message)) || ''));

/** Runs a GET for donors with the richest column list the database has. */
async function getDonors(sb, filter) {
  let last;
  for (const cols of [COLS, COLS_OLD, COLS_OLDER]) {
    try { return (await sb('GET', 'donors?select=' + cols + '&' + filter)) || []; } catch (e) { last = e; if (!isMissingColumn(e)) throw e; }
  }
  throw last;
}

/** Match an existing donor. Returns the row or null. Never creates anything. */
async function findDonor(sb, f, squareCustomerId) {
  f = f || {};
  const email = normEmail(f.email);
  if (email) {
    // ilike treats _ and % as wildcards, so the hit is re-checked exactly.
    const esc = email.replace(/[%*,()"\\]/g, '');
    let rows = [];
    try { rows = await getDonors(sb, 'email=ilike.' + q(esc) + '&limit=5'); } catch (e) { if (!isMissingColumn(e)) throw e; }
    let hit = rows.find((d) => lower(d.email) === email);
    if (hit) return hit;
    try {
      rows = await sb('GET', 'donors?select=' + COLS + '&alternate_emails=cs.' + q('{"' + email.replace(/(["\\])/g, '\\$1') + '"}') + '&limit=5');
      hit = (rows || []).find((d) => (d.alternate_emails || []).map(lower).includes(email));
      if (hit) return hit;
    } catch (e) { if (!isMissingColumn(e)) throw e; }   // db/dedupe.sql not applied yet: no alternates to look in
  }
  const sq = String(squareCustomerId == null ? '' : squareCustomerId).trim();
  if (sq) {
    try {
      const rows = await getDonors(sb, 'square_customer_id=eq.' + q(sq) + '&order=created_at.asc&limit=1');
      if (rows[0]) return rows[0];
    } catch (e) { if (!isMissingColumn(e)) throw e; }
    try {
      const subs = await sb('GET', 'subscriptions?select=donor_id&donor_id=not.is.null&square_customer_id=eq.' + q(sq) + '&order=created_at.asc&limit=1');
      if (subs && subs[0] && subs[0].donor_id) {
        const rows = await getDonors(sb, 'id=eq.' + q(subs[0].donor_id) + '&limit=1');
        if (rows[0]) return rows[0];
      }
    } catch (e) { if (!isMissingColumn(e) && !/PGRST205|42P01/.test(String((e && (e.code || e.message)) || ''))) throw e; }
  }
  const phone = normPhone(f.phone), name = normName(f.first_name, f.last_name);
  if (phone && name) {
    // Narrow by last name in the database, then compare phone and full name exactly here.
    const lastEsc = lower(f.last_name).replace(/[%*,()"\\_]/g, '');
    if (lastEsc) {
      const rows = await getDonors(sb, 'last_name=ilike.' + q(lastEsc) + '&phone=not.is.null&limit=200').catch((e) => { if (isMissingColumn(e)) return []; throw e; });
      const hit = rows.find((d) => normName(d.first_name, d.last_name) === name && (normPhone(d.phone) === phone || (d.alternate_phones || []).includes(phone)));
      if (hit) return hit;
    }
  }
  return null;
}

/**
 * The donor for this gift: an existing match (blank fields filled, a Square customer id remembered) or a new row.
 * Returns the row ({ id, email, ... }) or null when there is no usable email AND nothing else matched.
 */
async function ensureDonor(sb, f, squareCustomerId) {
  f = f || {};
  const hit = await findDonor(sb, f, squareCustomerId);
  if (hit) {
    const patch = {};
    if (!lower(hit.first_name) && f.first_name) patch.first_name = f.first_name;
    if (!lower(hit.last_name) && f.last_name) patch.last_name = f.last_name;
    if (!lower(hit.phone) && f.phone) patch.phone = f.phone;
    if (f.sms_consent === true && hit.sms_consent !== true) patch.sms_consent = true;
    if (squareCustomerId && !hit.square_customer_id) patch.square_customer_id = squareCustomerId;
    if (Object.keys(patch).length) {
      try { await sb('PATCH', 'donors?id=eq.' + q(hit.id), patch, 'return=minimal'); Object.assign(hit, patch); } catch (e) { if (!isMissingColumn(e)) throw e; }
    }
    return hit;
  }
  const email = normEmail(f.email);
  if (!email) return null;
  const row = { email, first_name: f.first_name, last_name: f.last_name, phone: f.phone, sms_consent: f.sms_consent };
  if (squareCustomerId) row.square_customer_id = squareCustomerId;
  Object.keys(row).forEach((k) => (row[k] === undefined || row[k] === null) && delete row[k]);
  const rows = await sb('POST', 'donors?on_conflict=email', row, 'resolution=merge-duplicates,return=representation');
  return rows && rows[0] ? rows[0] : null;
}

module.exports = { ensureDonor, findDonor, normEmail, normPhone, normName, nameOf, lower };
