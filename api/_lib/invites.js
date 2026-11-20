/**
 * Ambassador invitations and member referrals: the shared rules. Not an endpoint (files in api/_lib are modules).
 * Used by api/ambassadors.js (a member's own referral link and invites, the landing page's token check, the opt-out
 * link), api/_lib/ambassadors.js (an application carries the invite and the referrer) and api/admin-tools.js (the staff
 * Invite tab). Tables: db/invites.sql.
 *
 * The rules in one place
 *   * A token is 24 random bytes. Only its SHA-256 is stored. It works for 30 days after the last send, joins ONE
 *     account (the first to claim it) and stops working when staff revoke the invitation or the address opts out.
 *   * Staff send in chunks of STAFF_PER_CALL people, one email at a time with SEND_GAP_MS between them (the email provider
 *     allows two requests a second), and the result is per row. Every chunk is audited (counts and invite ids, no address).
 *   * A member needs a confirmed email, may invite 10 people at once and 20 a day (rolling 24 hours), and cannot invite
 *     the same address twice in 7 days. Whatever the address is (already an ambassador, opted out, invited by someone else
 *     a day ago) the member sees the same thing: the invitation was sent. Their list shows only invited, joined or approved.
 *   * Every invitation email says who invited the person and carries a link to stop invitations to that address.
 */
'use strict';
const crypto = require('node:crypto');
const A = require('./ambassadors.js');

const TOKEN_DAYS = 30;
const RECENT_DAYS = 7;
const MEMBER_PER_DAY = 20;
const MEMBER_PER_REQUEST = 10;
const STAFF_PER_CALL = 15;
const STAFF_MAX_ROWS = 500;
const SEND_GAP_MS = 600;
const NOTE_MEMBER_MAX = 280;
const NOTE_STAFF_MAX = 500;
const DAY = 86400e3;
const TOKEN_RE = /^[A-Za-z0-9_-]{20,64}$/;
const CODE_RE = /^[a-z0-9]{8,16}$/;
const EMAIL_RE = /^[^\s@,;:<>()"\\[\]]+@[^\s@,;:<>()"\\[\]]+\.[a-z]{2,}$/i;
const enc = encodeURIComponent;
const oneLine = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');
const site = () => String(process.env.SITE_URL || 'https://www.lajdf.com').replace(/\/+$/, '');
const sleep = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());
const iso = (d) => new Date(d).toISOString();

const validEmail = (e) => typeof e === 'string' && e.length <= 254 && EMAIL_RE.test(e) && !/\.\./.test(e) && !/^\.|\.@|@\./.test(e);
const normEmail = (e) => String(e || '').trim().toLowerCase();
const firstOf = (name) => String(name || '').trim().split(/\s+/)[0] || '';
const newToken = () => crypto.randomBytes(24).toString('base64url');
const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const joinUrl = (t) => site() + '/ambassador-join?t=' + enc(t);
const referralUrl = (code) => site() + '/ambassador-join?r=' + enc(code);
const optoutUrl = (t) => site() + '/api/ambassadors?optout=' + enc(t);
const missingTable = (e) => A.tableMissing(e);

/* ------------------------------------------------------------------ parsing what staff paste */
function splitFields(line) {
  const delim = line.includes('\t') ? '\t' : line.includes(',') ? ',' : line.includes(';') ? ';' : null;
  if (!delim) return [line.trim()];
  const out = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) { if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true;
    else if (ch === delim) { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}
const cleanName = (s) => oneLine(String(s || '').replace(/[<>"]/g, ' '), 80);

/**
 * Pasted text or an uploaded CSV -> [{ line, name, email, problems }]. One person per line: "Name, email", "email",
 * "Name<TAB>email", "Name <email>", "email, Name", or quoted CSV. A first line that names the columns is skipped.
 * Problems found here: missing_email, bad_email, duplicate (a repeat of an earlier line), too_many (past the 500 cap).
 */
function parseBulk(text) {
  const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
  const rows = [], seen = new Set();
  let first = true;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (!raw.trim()) continue;
    if (first) {
      first = false;
      if (!raw.includes('@') && /e-?mail/i.test(raw) && /(name|e-?mail)/i.test(raw)) continue;   // a header row
    }
    const fields = splitFields(raw);
    let email = '', rest = [];
    const at = fields.findIndex((f) => f.includes('@'));
    if (at >= 0) {
      const m = /[^\s<>"',;]+@[^\s<>"',;]+/.exec(fields[at]);
      email = m ? m[0] : fields[at];
      const leftover = fields[at].replace(email, ' ');
      rest = fields.filter((_, k) => k !== at).concat(leftover.trim() ? [leftover] : []);
      if (fields.length === 1) rest = leftover.trim() ? [leftover] : [];
    } else rest = fields;
    const row = { line: i + 1, name: cleanName(rest.filter(Boolean).join(' ')), email: normEmail(email).replace(/[.,;]+$/, ''), problems: [] };
    if (!email) row.problems.push('missing_email');
    else if (!validEmail(row.email)) row.problems.push('bad_email');
    if (row.problems.length === 0) {
      if (seen.has(row.email)) row.problems.push('duplicate'); else seen.add(row.email);
    }
    if (rows.length >= STAFF_MAX_ROWS) { row.problems.push('too_many'); }
    rows.push(row);
    if (rows.length >= STAFF_MAX_ROWS + 50) break;
  }
  return rows;
}

/* ------------------------------------------------------------------ checks against the database */
async function safeRows(db, path) {
  try { return (await db.rest(path)) || []; } catch (e) { if (missingTable(e) || A.isMissing(e)) return []; throw e; }
}
const chunk = (a, n) => { const o = []; for (let i = 0; i < a.length; i += n) o.push(a.slice(i, i + n)); return o; };

/**
 * Adds to each row what the database says about its address: `ambassador` (already applied or an ambassador),
 * `recent` (an invitation in the last 7 days, with who sent it), `suppressed` (opted out of invitations or unsubscribed).
 * Rows that already have problems are left as they are. Never throws for a table that is not there yet, except the
 * invitations table itself (the caller shows "apply db/invites.sql").
 */
async function look(db, rows, now) {
  const emails = Array.from(new Set(rows.filter((r) => !r.problems.length && validEmail(r.email)).map((r) => r.email)));
  const info = {};
  emails.forEach((e) => { info[e] = { ambassador: false, recent: null, suppressed: false }; });
  const since = iso(new Date(now).getTime() - RECENT_DAYS * DAY);
  for (const part of chunk(emails, 40)) {
    const list = part.map(enc).join(',');
    const profiles = await safeRows(db, 'profiles?select=id,email&email=in.(' + list + ')');
    const byId = {};
    profiles.forEach((p) => { byId[p.id] = normEmail(p.email); });
    const ids = Object.keys(byId);
    if (ids.length) {
      const ambs = await safeRows(db, 'ambassadors?select=profile_id&profile_id=in.(' + ids.join(',') + ')');
      ambs.forEach((a) => { const e = byId[a.profile_id]; if (info[e]) info[e].ambassador = true; });
    }
    const inv = await db.rest('ambassador_invites?select=email,invited_by_member,invited_by_staff,created_at,status&email=in.(' + list + ')&created_at=gte.' + enc(since));
    (inv || []).filter((x) => x.status !== 'revoked').forEach((x) => { if (info[x.email]) info[x.email].recent = x; });
    (await safeRows(db, 'ambassador_invite_optouts?select=email&email=in.(' + list + ')')).forEach((x) => { if (info[normEmail(x.email)]) info[normEmail(x.email)].suppressed = true; });
    (await safeRows(db, 'subscribers?select=email,status,unsubscribed_at&email=in.(' + list + ')')).forEach((x) => {
      if ((x.status === 'unsubscribed' || x.unsubscribed_at) && info[normEmail(x.email)]) info[normEmail(x.email)].suppressed = true;
    });
  }
  return rows.map((r) => Object.assign({}, r, { info: info[r.email] || null }));
}

/** Staff view of a looked-up row: the problem codes a person can act on. */
function staffProblems(r) {
  const p = r.problems.slice();
  if (r.info) {
    if (r.info.ambassador) p.push('already_ambassador');
    if (r.info.recent) p.push('recently_invited');
    if (r.info.suppressed) p.push('suppressed');
  }
  return p;
}

/* ------------------------------------------------------------------ one invitation */
async function createInvite(db, f, now) {
  const token = newToken();
  const at = iso(now);
  const row = {
    email: f.email, name: f.name || null, note: f.note || null,
    invited_by_staff: f.staffId || null, invited_by_member: f.memberId || null, referral_code: f.code || null,
    token_hash: hashToken(token), status: f.skip ? 'skipped' : 'sent', skip_reason: f.skip || null, send_count: 0, created_at: at,
  };
  const made = await db.rest('ambassador_invites', { method: 'POST', prefer: 'return=representation', body: row });
  return { row: (made && made[0]) || row, token };
}

function inviteEmail(row, token, inviter) {
  const byMember = !!inviter;
  const first = firstOf(row.name);
  const who = byMember ? (inviter.first || 'A friend') : '';
  return {
    template: byMember ? 'ambassador-invite-member' : 'ambassador-invite-staff',
    subject: byMember ? who + ' invited you to be a JDF Public Safety ambassador' : 'You\'re invited to be a JDF Public Safety ambassador',
    data: {
      first_name: first || 'there', inviter_first: who, note: row.note || '', goal: '$250,000',
      reason_line: byMember ? 'You got this email because ' + who + ' invited you.' : 'You got this email because JDF Public Safety staff invited you.',
      join_url: joinUrl(token), optout_url: optoutUrl(token), site_url: site(),
      signer_name: A.SIGNER.name, signer_title: A.SIGNER.title,
    },
  };
}

/**
 * Sends (or resends) one invitation and records the outcome on its row. `token` is the plain token for the link.
 * Returns { ok, error? }. Never throws.
 */
async function deliver(ctx, row, token, inviter) {
  const m = inviteEmail(row, token, inviter);
  const n = (Number(row.send_count) || 0) + 1;
  let r;
  try { r = await ctx.send({ template: m.template, to: row.email, subject: m.subject, data: m.data, idempotencyKey: 'amb-invite-' + row.id + '-' + n }); }
  catch (e) { r = { ok: false, error: 'send failed' }; }
  const at = iso(ctx.now());
  const ok = !!(r && r.ok);
  const patch = ok
    ? { status: row.status === 'failed' || row.status === 'skipped' ? 'sent' : row.status, skip_reason: null, send_error: null, send_count: n, last_sent_at: at, sent_at: row.sent_at || at }
    : { status: row.status === 'skipped' || !row.sent_at ? 'failed' : row.status, send_error: oneLine(String((r && r.error) || 'send failed'), 200) };
  try { await ctx.db.rest('ambassador_invites?id=eq.' + row.id, { method: 'PATCH', prefer: 'return=minimal', body: patch }); } catch (e) { /* the email result still stands */ }
  Object.assign(row, patch);
  return ok ? { ok: true } : { ok: false, error: patch.send_error };
}

/* ------------------------------------------------------------------ states */
/** What an invitation has reached, from its own row and the application it led to. */
function effective(inv, amb) {
  if (inv.revoked_at || inv.status === 'revoked') return 'revoked';
  if (amb) return amb.status === 'approved' ? 'approved' : 'applied';
  if (inv.status === 'approved' || inv.approved_at) return 'approved';
  if (inv.status === 'applied') return 'applied';
  if (inv.joined_profile_id || inv.status === 'joined') return 'joined';
  if (inv.status === 'skipped') return 'skipped';
  if (inv.status === 'failed') return 'failed';
  if (inv.opened_at || inv.status === 'opened') return 'opened';
  return 'sent';
}
/** What the inviting member sees: invited, joined or approved. Nothing else. */
const memberStatus = (s) => (s === 'approved' ? 'approved' : s === 'applied' || s === 'joined' ? 'joined' : 'invited');
const expiresAt = (inv) => new Date(new Date(inv.last_sent_at || inv.sent_at || inv.created_at).getTime() + TOKEN_DAYS * DAY);

/** The invitation a token opens, if it still works. { inv } or { error: 'not_found' | 'revoked' | 'expired' | 'used' }. */
async function byToken(db, token, now, profileId) {
  if (!TOKEN_RE.test(String(token || ''))) return { error: 'not_found' };
  let inv;
  try { inv = (await db.rest('ambassador_invites?select=*&token_hash=eq.' + hashToken(token) + '&limit=1'))[0]; }
  catch (e) { if (missingTable(e)) return { error: 'not_found' }; throw e; }
  if (!inv) return { error: 'not_found' };
  if (inv.revoked_at || inv.status === 'revoked') return { error: 'revoked', inv };
  if (inv.status === 'skipped' || !inv.sent_at) return { error: 'not_found' };
  if (new Date(now).getTime() > expiresAt(inv).getTime()) return { error: 'expired', inv };
  if (inv.joined_profile_id && inv.joined_profile_id !== profileId) return { error: 'used', inv };
  return { inv };
}

async function inviterFirst(db, inv) {
  if (!inv.invited_by_member) return '';
  const p = (await safeRows(db, 'profiles?select=full_name&id=eq.' + inv.invited_by_member + '&limit=1'))[0];
  return firstOf(p && p.full_name);
}

/** The landing page's public check: what to prefill and who invited. Marks the first open. */
async function joinContext(db, body, now) {
  const at = iso(now);
  if (body.token) {
    const r = await byToken(db, String(body.token), now, null);
    if (r.error && r.error !== 'used') return { valid: false, reason: r.error === 'not_found' ? 'not_found' : r.error };
    const inv = r.inv;
    if (r.error === 'used') return { valid: false, reason: 'used' };
    if (!inv.opened_at) {
      try { await db.rest('ambassador_invites?id=eq.' + inv.id + '&opened_at=is.null', { method: 'PATCH', prefer: 'return=minimal', body: { opened_at: at, status: inv.status === 'sent' ? 'opened' : inv.status } }); } catch (e) { /* not worth failing the page */ }
    }
    return { valid: true, kind: 'invite', name: inv.name || '', email: inv.email, from: inv.invited_by_member ? await inviterFirst(db, inv) || 'A JDF member' : 'JDF Public Safety' };
  }
  if (body.code) {
    const code = String(body.code).toLowerCase();
    if (!CODE_RE.test(code)) return { valid: false, reason: 'not_found' };
    const c = (await safeRows(db, 'member_referral_codes?select=profile_id&code=eq.' + code + '&limit=1'))[0];
    if (!c) return { valid: false, reason: 'not_found' };
    const p = (await safeRows(db, 'profiles?select=full_name&id=eq.' + c.profile_id + '&limit=1'))[0];
    return { valid: true, kind: 'referral', name: '', email: '', from: firstOf(p && p.full_name) || 'A JDF member' };
  }
  return { valid: false, reason: 'not_found' };
}

/** A signed-in member claims a token: the invitation is now theirs (account created). One person only. */
async function claim(db, me, token, now) {
  const r = await byToken(db, token, now, me.id);
  if (r.error) return { claimed: false, reason: r.error };
  const inv = r.inv;
  if (inv.joined_profile_id === me.id) return { claimed: true, again: true };
  const at = iso(now);
  const hit = await db.rest('ambassador_invites?id=eq.' + inv.id + '&joined_profile_id=is.null&revoked_at=is.null', {
    method: 'PATCH', prefer: 'return=representation', body: { joined_profile_id: me.id, joined_at: at, status: 'joined', opened_at: inv.opened_at || at },
  });
  if (!hit || !hit.length) return { claimed: false, reason: 'used' };
  return { claimed: true };
}

/**
 * Called while an application is created (api/_lib/ambassadors.js apply). Returns the columns to store on the new
 * ambassadors row: { invite_id, referred_by } (either may be missing). A token wins over a referral code. Never throws:
 * a missing table or a bad token simply means no attribution, and the application goes ahead.
 */
async function attribution(db, me, body, now) {
  const out = {};
  try {
    const token = body && typeof body.invite_token === 'string' ? body.invite_token : '';
    if (token) {
      const c = await claim(db, me, token, now);
      if (c.claimed) {
        const inv = (await db.rest('ambassador_invites?select=*&token_hash=eq.' + hashToken(token) + '&limit=1'))[0];
        if (inv) {
          out.invite_id = inv.id;
          if (inv.invited_by_member && inv.invited_by_member !== me.id) out.referred_by = inv.invited_by_member;
          await db.rest('ambassador_invites?id=eq.' + inv.id, { method: 'PATCH', prefer: 'return=minimal', body: { status: 'applied', applied_at: iso(now) } });
          return out;
        }
      }
    }
    const code = body && typeof body.referral_code === 'string' ? body.referral_code.toLowerCase() : '';
    if (CODE_RE.test(code)) {
      const c = (await db.rest('member_referral_codes?select=profile_id&code=eq.' + code + '&limit=1'))[0];
      if (c && c.profile_id !== me.id) out.referred_by = c.profile_id;
    }
  } catch (e) { /* attribution is a bonus; never block an application on it */ }
  return out;
}

/** Staff approval: stamp the invitation so its row says approved even if the application is later edited. */
async function markApproved(db, ambassador, now) {
  if (!ambassador || !ambassador.invite_id) return;
  try { await db.rest('ambassador_invites?id=eq.' + ambassador.invite_id, { method: 'PATCH', prefer: 'return=minimal', body: { status: 'approved', approved_at: iso(now) } }); } catch (e) { /* ignore */ }
}

/* ------------------------------------------------------------------ a member's referral link and invites */
const CODE_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';   // no look-alikes (i l o 0 1)
function newCode() {
  const b = crypto.randomBytes(10);
  let s = '';
  for (let i = 0; i < 10; i++) s += CODE_ALPHABET[b[i] % CODE_ALPHABET.length];
  return s;
}

async function referralCode(db, me, now) {
  const find = async () => (await db.rest('member_referral_codes?select=code&profile_id=eq.' + me.id + '&limit=1'))[0];
  let have;
  try { have = await find(); } catch (e) { if (missingTable(e)) throw new A.Bad(503, 'not_configured'); throw e; }
  if (have) return have.code;
  for (let i = 0; i < 4; i++) {
    try {
      const made = await db.rest('member_referral_codes', { method: 'POST', prefer: 'return=representation', body: { profile_id: me.id, code: newCode(), created_at: iso(now) } });
      if (made && made[0]) return made[0].code;
    } catch (e) {
      if (/23505/.test(String(e.code || e.message))) { have = await find(); if (have) return have.code; continue; }   // a parallel call made it, or the code collided
      throw e;
    }
  }
  throw new A.Bad(503, 'not_configured');
}

/** The member's own page data: their link, how many invites are left today, and the people they invited. */
async function memberOverview(db, me, now) {
  const code = await referralCode(db, me, now);
  const rows = await db.rest('ambassador_invites?select=id,email,name,status,revoked_at,joined_profile_id,approved_at,created_at,sent_at,opened_at,last_sent_at&invited_by_member=eq.' + me.id);
  const ids = rows.filter((r) => r.joined_profile_id).map((r) => r.joined_profile_id);
  const amb = {};
  if (ids.length) (await safeRows(db, 'ambassadors?select=profile_id,status&profile_id=in.(' + Array.from(new Set(ids)).join(',') + ')')).forEach((a) => { amb[a.profile_id] = a; });
  const dayAgo = new Date(now).getTime() - DAY;
  const used = rows.filter((r) => new Date(r.created_at).getTime() >= dayAgo).length;
  const people = rows.filter((r) => !r.revoked_at && r.status !== 'revoked')
    .sort((a, b) => (a.created_at < b.created_at ? 1 : -1)).slice(0, 100)
    .map((r) => ({ name: r.name || '', email: r.email, status: memberStatus(effective(r, amb[r.joined_profile_id])), invited_at: r.created_at }));
  let referred = 0;
  try { referred = (await db.rest('ambassadors?select=id,invite_id&referred_by=eq.' + me.id)).filter((a) => !a.invite_id).length; } catch (e) { /* column not there yet */ }
  return {
    code, link: referralUrl(code), referred_through_link: referred, people,
    limits: { per_day: MEMBER_PER_DAY, per_request: MEMBER_PER_REQUEST, left_today: Math.max(0, MEMBER_PER_DAY - used) },
  };
}

/**
 * A member invites up to 10 people. Returns { results: [{ email, result }], left_today }. result is one of
 * 'sent' (also shown when nothing was mailed because of who the address is), 'already_invited' (by this member in the last
 * 7 days), 'invalid', 'limit', 'failed'. The answer never depends on whether the address has an account.
 */
async function memberInvite(ctx, me, body) {
  const { db } = ctx, now = ctx.now();
  if (me.status === 'blocked') throw new A.Bad(403, 'not_allowed');
  const people = Array.isArray(body.people) ? body.people : null;
  if (!people || !people.length) throw new A.Bad(422, 'invalid_fields', { fields: ['people'] });
  if (people.length > MEMBER_PER_REQUEST) throw new A.Bad(422, 'too_many', { max: MEMBER_PER_REQUEST });
  const note = oneLine(String(body.note || ''), NOTE_MEMBER_MAX);
  const myEmail = normEmail(me.email);

  let rows = people.map((p, i) => {
    const email = normEmail(p && p.email);
    const row = { line: i + 1, name: cleanName(p && p.name), email, problems: [] };
    if (!validEmail(email) || email === myEmail) row.problems.push('bad_email');
    return row;
  });
  const seen = new Set();
  rows.forEach((r) => { if (!r.problems.length) { if (seen.has(r.email)) r.problems.push('duplicate'); else seen.add(r.email); } });
  rows = await look(db, rows, now);

  const dayAgo = iso(new Date(now).getTime() - DAY);
  let used;
  try { used = (await db.rest('ambassador_invites?select=id&invited_by_member=eq.' + me.id + '&created_at=gte.' + enc(dayAgo))).length; }
  catch (e) { if (missingTable(e)) throw new A.Bad(503, 'not_configured'); throw e; }
  if (used >= MEMBER_PER_DAY) throw new A.Bad(429, 'daily_limit', { per_day: MEMBER_PER_DAY, left_today: 0 });

  const code = await referralCode(db, me, now);
  const inviter = { first: firstOf(me.full_name) };
  const results = [];
  let lastSend = 0;
  for (const r of rows) {
    if (r.problems.includes('bad_email')) { results.push({ email: r.email, result: 'invalid' }); continue; }
    if (r.problems.includes('duplicate')) { results.push({ email: r.email, result: 'already_invited' }); continue; }
    if (r.info && r.info.recent && r.info.recent.invited_by_member === me.id) { results.push({ email: r.email, result: 'already_invited' }); continue; }
    if (used >= MEMBER_PER_DAY) { results.push({ email: r.email, result: 'limit' }); continue; }
    used++;
    const skip = r.info && r.info.ambassador ? 'already_ambassador' : r.info && r.info.suppressed ? 'opted_out' : r.info && r.info.recent ? 'recent' : '';
    const made = await createInvite(db, { email: r.email, name: r.name, note, memberId: me.id, code, skip }, now);
    if (skip) { results.push({ email: r.email, result: 'sent' }); continue; }
    const wait = lastSend + (ctx.sendGapMs === undefined ? SEND_GAP_MS : ctx.sendGapMs) - Date.now();
    if (lastSend && wait > 0) await sleep(wait);
    const d = await deliver(ctx, made.row, made.token, inviter);
    lastSend = Date.now();
    results.push({ email: r.email, result: d.ok ? 'sent' : 'failed' });
  }
  const sent = results.filter((x) => x.result === 'sent').length;
  await auditMember(db, me, 'member.invite_send', { count: people.length, sent, failed: results.filter((x) => x.result === 'failed').length });
  return { results, left_today: Math.max(0, MEMBER_PER_DAY - used) };
}

async function auditMember(db, me, action, detail) {
  try { await db.rest('staff_audit', { method: 'POST', prefer: 'return=minimal', body: { actor_id: me.id, actor_email: me.email || null, action, target_table: 'ambassador_invites', target_id: null, detail } }); } catch (e) { /* the log table may not exist yet */ }
}

/** The link at the bottom of every invitation. Stops invitations to that address and revokes the open ones. */
async function optOut(db, token, now) {
  if (!TOKEN_RE.test(String(token || ''))) return { ok: false };
  let inv;
  try { inv = (await db.rest('ambassador_invites?select=id,email&token_hash=eq.' + hashToken(token) + '&limit=1'))[0]; }
  catch (e) { if (missingTable(e)) return { ok: false }; throw e; }
  if (!inv) return { ok: false };
  try { await db.rest('ambassador_invite_optouts?on_conflict=email', { method: 'POST', prefer: 'resolution=ignore-duplicates,return=minimal', body: { email: inv.email, created_at: iso(now) } }); }
  catch (e) { if (!/23505/.test(String(e.code || e.message))) throw e; }
  await db.rest('ambassador_invites?email=eq.' + enc(inv.email) + '&revoked_at=is.null&joined_profile_id=is.null', { method: 'PATCH', prefer: 'return=minimal', body: { status: 'revoked', revoked_at: iso(now) } });
  return { ok: true };
}

/* ------------------------------------------------------------------ staff (api/admin-tools.js) */
const STAFF_STATUS = ['sent', 'opened', 'joined', 'applied', 'approved', 'revoked', 'failed', 'skipped'];

/** "Invited by <name>" for each application: through an invitation, or a member's referral link, or staff. */
async function invitedByLabels(db, ambRows) {
  const out = {};
  const withInvite = ambRows.filter((a) => a.invite_id), withRef = ambRows.filter((a) => a.referred_by && !a.invite_id);
  if (!withInvite.length && !withRef.length) return out;
  const invs = {};
  for (const part of chunk(Array.from(new Set(withInvite.map((a) => a.invite_id))), 80)) {
    (await safeRows(db, 'ambassador_invites?select=id,invited_by_staff,invited_by_member&id=in.(' + part.join(',') + ')')).forEach((i) => { invs[i.id] = i; });
  }
  const who = new Set();
  Object.values(invs).forEach((i) => { if (i.invited_by_member) who.add(i.invited_by_member); });
  withRef.forEach((a) => who.add(a.referred_by));
  const names = {};
  for (const part of chunk(Array.from(who), 80)) (await safeRows(db, 'profiles?select=id,full_name,email&id=in.(' + part.join(',') + ')')).forEach((p) => { names[p.id] = p.full_name || p.email || 'a member'; });
  withInvite.forEach((a) => {
    const i = invs[a.invite_id];
    out[a.id] = !i ? 'Invited' : i.invited_by_member ? 'Invited by ' + (names[i.invited_by_member] || 'a member') : 'Invited by staff';
  });
  withRef.forEach((a) => { out[a.id] = 'Invited by ' + (names[a.referred_by] || 'a member') + ' (referral link)'; });
  return out;
}

function adminActions(h) {
  const { Refuse, audit, pageOf, wantsPage, matches } = h;
  const refuse = (e) => { if (e instanceof A.Bad) throw new Refuse(e.status, e.code, e.extra); throw e; };

  const problemsOf = (rows) => rows.map((r) => ({ line: r.line, name: r.name, email: r.email, problems: staffProblems(r), ok: staffProblems(r).length === 0 }));

  async function preview(ctx, b) {
    const text = String(b.text || '');
    if (text.length > 200000) throw new Refuse(413, 'too_big');
    const rows = await look(ctx.db, parseBulk(text), ctx.now());
    const out = problemsOf(rows);
    return { rows: out, ok_count: out.filter((r) => r.ok).length, problem_count: out.filter((r) => !r.ok).length, max: STAFF_MAX_ROWS, per_call: STAFF_PER_CALL };
  }

  async function send(ctx, b) {
    const people = Array.isArray(b.people) ? b.people : null;
    if (!people || !people.length) throw new Refuse(422, 'invalid_fields', { fields: ['people'] });
    if (people.length > STAFF_PER_CALL) throw new Refuse(422, 'too_many', { max: STAFF_PER_CALL });
    const note = oneLine(String(b.note || ''), NOTE_STAFF_MAX);
    const now = ctx.now();
    // Check again here: the browser's preview is a convenience, never the rule.
    const seen = new Set();
    let rows = people.map((p, i) => {
      const email = normEmail(p && p.email);
      const row = { line: i + 1, name: cleanName(p && p.name), email, problems: [] };
      if (!validEmail(email)) row.problems.push('bad_email'); else if (seen.has(email)) row.problems.push('duplicate'); else seen.add(email);
      return row;
    });
    rows = await look(ctx.db, rows, now);
    const results = [], ids = [];
    let lastSend = 0, sent = 0, failed = 0, skipped = 0;
    for (const r of rows) {
      const probs = staffProblems(r);
      if (probs.length) { skipped++; results.push({ email: r.email, name: r.name, result: 'skipped', problems: probs }); continue; }
      const made = await createInvite(ctx.db, { email: r.email, name: r.name, note, staffId: ctx.staff.id }, now);
      ids.push(made.row.id);
      const wait = lastSend + (ctx.sendGapMs === undefined ? SEND_GAP_MS : ctx.sendGapMs) - Date.now();
      if (lastSend && wait > 0) await sleep(wait);
      const d = await deliver(ctx, made.row, made.token, null);
      lastSend = Date.now();
      if (d.ok) sent++; else failed++;
      results.push({ email: r.email, name: r.name, result: d.ok ? 'sent' : 'failed', id: made.row.id, error: d.ok ? undefined : d.error });
    }
    await audit(ctx, 'invites.send', 'ambassador_invites', null, { count: people.length, sent, failed, skipped, with_note: !!note, invite_ids: ids });
    return { results, sent, failed, skipped };
  }

  async function worldRows(ctx) {
    const invs = await ctx.db.restAll('ambassador_invites?select=*&order=created_at.desc', 20000);
    const profileIds = new Set();
    invs.forEach((i) => { [i.invited_by_staff, i.invited_by_member, i.joined_profile_id].forEach((x) => { if (x) profileIds.add(x); }); });
    const names = {};
    for (const part of chunk(Array.from(profileIds), 80)) (await safeRows(ctx.db, 'profiles?select=id,full_name,email&id=in.(' + part.join(',') + ')')).forEach((p) => { names[p.id] = p; });
    const joined = Array.from(new Set(invs.map((i) => i.joined_profile_id).filter(Boolean)));
    const amb = {};
    for (const part of chunk(joined, 80)) (await safeRows(ctx.db, 'ambassadors?select=profile_id,status&profile_id=in.(' + part.join(',') + ')')).forEach((a) => { amb[a.profile_id] = a; });
    return { invs, names, amb };
  }

  const nameOf = (names, id) => (id && names[id] ? (names[id].full_name || names[id].email || '') : '');

  async function list(ctx, b) {
    const w = await worldRows(ctx);
    const now = ctx.now();
    const views = w.invs.map((i) => {
      const st = effective(i, w.amb[i.joined_profile_id]);
      return {
        id: i.id, email: i.email, name: i.name || '', status: st, skip_reason: i.skip_reason || '', send_error: i.send_error || '',
        invited_by: i.invited_by_member ? 'Member: ' + (nameOf(w.names, i.invited_by_member) || 'a member') : 'Staff' + (nameOf(w.names, i.invited_by_staff) ? ': ' + nameOf(w.names, i.invited_by_staff) : ''),
        by_member: !!i.invited_by_member, sent_at: i.sent_at, last_sent_at: i.last_sent_at, send_count: i.send_count || 0, created_at: i.created_at, opened_at: i.opened_at,
        joined_at: i.joined_at, applied_at: i.applied_at, approved_at: i.approved_at, revoked_at: i.revoked_at,
        expires_at: i.sent_at ? expiresAt(i).toISOString() : null, expired: !!i.sent_at && new Date(now).getTime() > expiresAt(i).getTime(),
        _member: i.invited_by_member || '',
      };
    });
    const status = STAFF_STATUS.includes(b.status) ? b.status : '';
    const rows = views.filter((v) => (!status || v.status === status) && matches(b.q, v.email, v.name, v.invited_by));
    const counts = { all: views.length };
    STAFF_STATUS.forEach((s) => { counts[s] = views.filter((v) => v.status === s).length; });
    // Staff only: who invites, and how many of those became approved ambassadors.
    const by = {};
    views.forEach((v) => {
      if (!v._member) return;
      const m = by[v._member] || (by[v._member] = { member_id: v._member, name: nameOf(w.names, v._member) || 'A member', invites: 0, approved: 0 });
      if (v.status !== 'skipped') m.invites++;
      if (v.status === 'approved') m.approved++;
    });
    const leaders = Object.values(by).sort((x, y) => (y.approved - x.approved) || (y.invites - x.invites)).slice(0, 10);
    const p = wantsPage(b) ? pageOf(rows, b, { max: 100 }) : { rows, total: rows.length, offset: 0, limit: rows.length };
    return { rows: p.rows.map((r) => { const o = Object.assign({}, r); delete o._member; return o; }), total: p.total, offset: p.offset, limit: p.limit, counts, leaders };
  }

  async function one(ctx, id) {
    if (!A.UUID.test(String(id || ''))) throw new Refuse(400, 'bad_id');
    const r = (await ctx.db.rest('ambassador_invites?select=*&id=eq.' + id + '&limit=1'))[0];
    if (!r) throw new Refuse(404, 'not_found');
    return r;
  }

  async function resend(ctx, b) {
    const inv = await one(ctx, b.id);
    const amb = inv.joined_profile_id ? (await safeRows(ctx.db, 'ambassadors?select=profile_id,status&profile_id=eq.' + inv.joined_profile_id + '&limit=1'))[0] : null;
    const st = effective(inv, amb);
    if (['revoked', 'applied', 'approved'].includes(st)) throw new Refuse(409, 'bad_transition', { status: st });
    const last = inv.last_sent_at ? new Date(inv.last_sent_at).getTime() : 0;
    if (last && ctx.now().getTime() - last < 10 * 60e3) throw new Refuse(429, 'too_soon');
    if ((await look(ctx.db, [{ line: 1, name: '', email: inv.email, problems: [] }], ctx.now())).some((r) => r.info && r.info.suppressed)) throw new Refuse(409, 'suppressed');
    // A new token for the new email: the old link stops working. The first send of a failed or skipped row is the same path.
    const token = newToken();
    await ctx.db.rest('ambassador_invites?id=eq.' + inv.id, { method: 'PATCH', prefer: 'return=minimal', body: { token_hash: hashToken(token) } });
    let inviter = null;
    if (inv.invited_by_member) inviter = { first: await inviterFirst(ctx.db, inv) };
    const d = await deliver(ctx, inv, token, inviter);
    await audit(ctx, 'invites.resend', 'ambassador_invites', inv.id, { ok: d.ok, send_count: inv.send_count });
    if (!d.ok) throw new Refuse(502, 'send_failed', { detail: d.error });
    return { ok_sent: true, last_sent_at: inv.last_sent_at };
  }

  async function revoke(ctx, b) {
    const inv = await one(ctx, b.id);
    if (inv.revoked_at || inv.status === 'revoked') return { unchanged: true };
    if (['applied', 'approved'].includes(inv.status)) throw new Refuse(409, 'bad_transition', { status: inv.status });
    const hit = await ctx.db.rest('ambassador_invites?id=eq.' + inv.id + '&revoked_at=is.null', { method: 'PATCH', prefer: 'return=representation', body: { status: 'revoked', revoked_at: ctx.now().toISOString() } });
    if (!hit || !hit.length) return { unchanged: true };
    await audit(ctx, 'invites.revoke', 'ambassador_invites', inv.id, { from: inv.status });
    return { revoked: true };
  }

  return {
    'invites.preview': (ctx, b) => preview(ctx, b).catch(refuse),
    'invites.send': (ctx, b) => send(ctx, b).catch(refuse),
    'invites.list': (ctx, b) => list(ctx, b).catch(refuse),
    'invites.resend': (ctx, b) => resend(ctx, b).catch(refuse),
    'invites.revoke': (ctx, b) => revoke(ctx, b).catch(refuse),
  };
}

module.exports = {
  TOKEN_DAYS, RECENT_DAYS, MEMBER_PER_DAY, MEMBER_PER_REQUEST, STAFF_PER_CALL, STAFF_MAX_ROWS, SEND_GAP_MS, NOTE_MEMBER_MAX, NOTE_STAFF_MAX,
  validEmail, normEmail, parseBulk, look, staffProblems, newToken, hashToken, joinUrl, referralUrl, optoutUrl,
  createInvite, inviteEmail, deliver, effective, memberStatus, expiresAt, byToken, joinContext, claim, attribution, markApproved,
  referralCode, memberOverview, memberInvite, optOut, invitedByLabels, adminActions,
};
