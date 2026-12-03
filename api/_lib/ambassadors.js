/**
 * The year-end campaign and the ambassador program: the shared rules. Not an endpoint (files in api/_lib are modules).
 * Used by api/ambassadors.js (public totals, leaderboard, an ambassador's card, a member's own application, and the
 * attribution of a gift to an ambassador), api/square-webhook.js (the "someone gave through your link" email) and
 * api/admin-tools.js (the staff Ambassadors screen). Tables: db/ambassadors.sql.
 *
 * `db` everywhere is { rest(path, { method, body, prefer }) -> rows }, the same shape as api/training-notify.js makeDb.
 * api/square-webhook.js passes an adapter over its own sb() helper.
 *
 * Totals are always computed, never stored: completed gifts (after refunds, without a processing fee the donor chose
 * to cover) whose paid_at is inside the campaign window, plus the offline amount staff enter. Nothing is seeded.
 *
 * What is public: the campaign's goal, dates, total, gift and donor counts, and for APPROVED ambassadors only their
 * slug, display name, bio (unless staff hid it; the card only), photo link (https only), own goal, total and gift count. The "Recent gifts" list shows
 * each gift's amount and time with "First L." only for a donor who did not choose anonymous, else "Anonymous".
 * Never an email address, a full last name, an account or gift id, an address, a dedication or a staff note.
 */
'use strict';

const CAMPAIGN = 'year-end-2026';
const TZ = 'America/Los_Angeles';
const STATUSES = ['pending', 'approved', 'paused', 'rejected'];
const COUNTED = ['completed', 'partially_refunded'];
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const BIO_MAX = 600;
const LEADERBOARD_MAX = 10;
// The public page lists every approved, opted-in ambassador ("Ambassador teams": the top ten, then "See all"). A ceiling
// keeps one answer small whatever happens; past it the smallest teams are left off.
const LEADERBOARD_ALL = 300;
const RECENT_MAX = 10;        // the "Recent gifts" list on the year-end page and on each ambassador's page
const SUPPORT_EMAIL = 'info@lajdf.com';
// D1: campaign emails are signed by this role, never by a real person.
const SIGNER = { name: 'Leah Rosen', title: 'Donor Relations Coordinator' };
const ATTRIBUTE_WINDOW_MS = 24 * 3600e3;   // a gift's details can be credited to an ambassador only while fresh

const enc = encodeURIComponent;
const site = () => String(process.env.SITE_URL || 'https://www.lajdf.com').replace(/\/+$/, '');
const money = (c) => { c = Math.round(Number(c) || 0); return '$' + (c / 100).toLocaleString('en-US', { minimumFractionDigits: c % 100 ? 2 : 0, maximumFractionDigits: 2 }); };
const oneLine = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');
const isMissing = (e) => /PGRST205|42P01|42703|PGRST204/.test(String((e && (e.code || '')) + ' ' + (e && e.message || '')));
const tableMissing = (e) => /PGRST205|42P01/.test(String((e && (e.code || '')) + ' ' + (e && e.message || '')));
const pageUrl = (slug) => site() + '/give?a=' + enc(slug);

class Bad extends Error {
  constructor(status, code, extra) { super(code); this.status = status; this.code = code; this.extra = extra || {}; }
}

/* ------------------------------------------------------------------ time (Los Angeles) */
function laOffsetMin(ms) {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: TZ, timeZoneName: 'shortOffset' }).formatToParts(new Date(ms)).find((x) => x.type === 'timeZoneName');
  const m = /GMT([+-])(\d+)(?::(\d+))?/.exec(p ? p.value : '');
  return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] || 0)) : -480;
}
/** 'YYYY-MM-DD' and 'HH:MM:SS' in Los Angeles -> Date. */
function laToUtc(ymd, hms) {
  const [y, mo, d] = String(ymd).split('-').map(Number), [h, mi, s] = String(hms || '00:00:00').split(':').map(Number);
  const guess = Date.UTC(y, mo - 1, d, h || 0, mi || 0, s || 0);
  let t = guess - laOffsetMin(guess) * 60000;
  const again = guess - laOffsetMin(t) * 60000;
  if (again !== t) t = again;
  return new Date(t);
}
const laDay = (iso) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
const longDay = (iso) => new Date(iso).toLocaleDateString('en-US', { timeZone: TZ, month: 'long', day: 'numeric', year: 'numeric' });

/** Whole days left until the campaign ends (0 once it has ended). The last day counts as one. */
function daysLeft(c, now) {
  const ms = new Date(c.ends_at).getTime() - (now ? new Date(now).getTime() : Date.now());
  return ms <= 0 ? 0 : Math.ceil(ms / 86400e3);
}

/* ------------------------------------------------------------------ the math */
/** What a gift adds to a total: the amount, less refunds, less a processing fee the donor covered. Never below 0. */
function netCents(d) {
  const amt = Number(d.amount_cents) || 0;
  const ref = Math.min(Math.max(Number(d.refunded_cents) || 0, 0), amt);
  const fee = d.fee_covered === true ? Math.max(Number(d.fee_cents) || 0, 0) : 0;
  return Math.max(0, amt - ref - fee);
}
const counted = (d) => COUNTED.includes(String(d.status || '').toLowerCase()) && netCents(d) > 0;
function inWindow(d, c) {
  if (!d.paid_at) return false;
  const t = new Date(d.paid_at).getTime();
  return t >= new Date(c.starts_at).getTime() && t <= new Date(c.ends_at).getTime();
}

/**
 * Adds up a campaign. `donations` may hold rows outside the window or not completed: they are skipped here too, so the
 * result never depends on how well the database filtered. Returns
 *   { online_cents, offline_cents, raised_cents, gifts, donors, by: { <ambassador id>: { raised_cents, gifts, last_gift_at } } }
 */
function summarize(c, donations) {
  const out = { online_cents: 0, offline_cents: Math.max(0, Number(c.offline_cents) || 0), raised_cents: 0, gifts: 0, donors: 0, by: {} };
  const who = new Set();
  for (const d of donations || []) {
    if (!counted(d) || !inWindow(d, c)) continue;
    const n = netCents(d);
    out.online_cents += n;
    out.gifts++;
    who.add(d.donor_id ? 'd:' + d.donor_id : d.donor_email ? 'e:' + String(d.donor_email).toLowerCase() : 'g:' + d.id);
    if (d.ambassador_id) {
      const a = out.by[d.ambassador_id] || (out.by[d.ambassador_id] = { raised_cents: 0, gifts: 0, last_gift_at: null });
      a.raised_cents += n; a.gifts++;
      if (!a.last_gift_at || d.paid_at > a.last_gift_at) a.last_gift_at = d.paid_at;
    }
  }
  out.donors = who.size + Math.max(0, Number(c.offline_donors) || 0);
  out.raised_cents = out.online_cents + out.offline_cents;
  return out;
}

/** Public figures only: real gifts plus the team's starting amount (db/ambassador-start.sql). Staff views use statsOf. */
const startOf = (a) => Math.max(0, Math.round(Number(a && a.public_start_cents) || 0));
/** Display-only supporters staff list on a team (db/ambassador-supporters.sql): [{ name, amount_cents, at }]. Public only. */
const shownSupporters = (a) => (Array.isArray(a && a.public_supporters) ? a.public_supporters : [])
  .filter((g) => g && typeof g.name === 'string' && g.name.trim() && Number.isFinite(Number(g.amount_cents)) && isFinite(Date.parse(g.at)))
  .map((g) => ({ name: oneLine(g.name, 40), amount_cents: Math.max(0, Math.round(Number(g.amount_cents))), at: new Date(Date.parse(g.at)).toISOString() }));
const startGifts = (a) => shownSupporters(a).length;
const statsOf = (sum, id) => (sum && sum.by[id]) || { raised_cents: 0, gifts: 0, last_gift_at: null };

/** A photo link the public page may show: https only (photoOk), else null. */
const publicPhoto = (u) => (u && photoOk(u) ? String(u) : null);
/** An ambassador's own goal, whole cents above zero, else null. */
const publicGoal = (g) => { const n = Math.round(Number(g) || 0); return n > 0 ? n : null; };

/**
 * The public leaderboard ("Ambassador teams"): approved ambassadors who agreed to be listed, most raised first. Each row:
 * { rank, slug, display_name, photo_url (https or null), goal_cents (their own goal or null), raised_cents, gifts }.
 * Never an email, an account id or a staff note.
 */
function leaderboard(ambassadors, sum, max) {
  return (ambassadors || [])
    .filter((a) => a.status === 'approved' && a.show_on_leaderboard !== false)
    .map((a) => { const s = statsOf(sum, a.id); return { slug: a.slug, display_name: a.display_name, photo_url: publicPhoto(a.photo_url), goal_cents: publicGoal(a.goal_cents), raised_cents: s.raised_cents + startOf(a), gifts: s.gifts + startGifts(a), _at: a.approved_at || a.created_at || '' }; })
    .sort((x, y) => (y.raised_cents - x.raised_cents) || (y.gifts - x.gifts) || (x._at < y._at ? -1 : x._at > y._at ? 1 : 0) || x.display_name.localeCompare(y.display_name))
    .slice(0, max || LEADERBOARD_MAX)
    .map((r, i) => ({ rank: i + 1, slug: r.slug, display_name: r.display_name, photo_url: r.photo_url, goal_cents: r.goal_cents, raised_cents: r.raised_cents, gifts: r.gifts }));
}

/** An approved ambassador's public card. null for anyone not approved. */
function publicCard(a, sum) {
  if (!a || a.status !== 'approved') return null;
  const s = statsOf(sum, a.id);
  return { slug: a.slug, display_name: a.display_name, bio: a.bio_hidden ? '' : (a.bio || ''), photo_url: publicPhoto(a.photo_url), goal_cents: publicGoal(a.goal_cents), raised_cents: s.raised_cents + startOf(a), gifts: s.gifts + startGifts(a) };
}

function campaignView(c, sum, now) {
  const t = now ? new Date(now).getTime() : Date.now();
  return {
    slug: c.slug, title: c.title, goal_cents: Number(c.goal_cents) || 0, raised_cents: sum.raised_cents, gifts: sum.gifts, donors: sum.donors,
    percent: c.goal_cents > 0 ? Math.floor(sum.raised_cents * 100 / Number(c.goal_cents)) : 0,
    starts_at: c.starts_at, ends_at: c.ends_at, days_left: daysLeft(c, now), active: c.active !== false,
    open: c.active !== false && t >= new Date(c.starts_at).getTime() && t <= new Date(c.ends_at).getTime(),
    video_url: c.video_url || null, poster_url: c.poster_url || null,   // lane voices: the year-end video (db/media.sql)
  };
}

/* ------------------------------------------------------------------ reading */
async function loadCampaign(db, slug) {
  try { return (await db.rest('campaigns?select=*&slug=eq.' + enc(slug || CAMPAIGN) + '&limit=1'))[0] || null; }
  catch (e) { if (tableMissing(e)) return null; throw e; }
}

// Fee and ambassador columns come from db/payments.sql and db/ambassadors.sql; read without them if not applied.
// is_anonymous is in db/schema.sql, so every variant can read it (lane campaign2: the recent gifts list).
const DON_COLS = [
  'id,amount_cents,refunded_cents,status,paid_at,donor_id,donor_email,is_anonymous,ambassador_id,fee_covered,fee_cents',
  'id,amount_cents,refunded_cents,status,paid_at,donor_id,donor_email,is_anonymous,ambassador_id',
  'id,amount_cents,refunded_cents,status,paid_at,donor_id,donor_email,is_anonymous',
];
/** Completed gifts inside the campaign window (optionally one ambassador's), 1000 at a time. */
async function campaignDonations(db, c, ambassadorId) {
  for (let i = 0; i < DON_COLS.length; i++) {
    if (ambassadorId && !DON_COLS[i].includes('ambassador_id')) return [];
    try {
      const out = [];
      const base = 'donations?select=' + DON_COLS[i] + '&status=in.(' + COUNTED.join(',') + ')&paid_at=gte.' + enc(new Date(c.starts_at).toISOString()) +
        '&paid_at=lte.' + enc(new Date(c.ends_at).toISOString()) + (ambassadorId ? '&ambassador_id=eq.' + ambassadorId : '') + '&order=paid_at.asc,id.asc';
      for (let off = 0; off < 100000; off += 1000) {
        const rows = (await db.rest(base + '&limit=1000&offset=' + off)) || [];
        out.push(...rows);
        if (rows.length < 1000) break;
      }
      return out;
    } catch (e) {
      if (!isMissing(e) || i === DON_COLS.length - 1) throw e;
    }
  }
  return [];
}

async function allAmbassadors(db) {
  try { return { rows: (await db.rest('ambassadors?select=*&order=created_at.asc')) || [] }; }
  catch (e) { if (tableMissing(e)) return { rows: [], missing: true }; throw e; }
}
async function ambassadorBySlug(db, slug) {
  if (!SLUG_RE.test(String(slug || ''))) return null;
  try { return (await db.rest('ambassadors?select=*&slug=eq.' + slug + '&limit=1'))[0] || null; }
  catch (e) { if (tableMissing(e)) return null; throw e; }
}

/* ------------------------------------------------------------------ recent gifts (lane campaign2) */
/**
 * The newest gifts for the "Recent gifts" list: completed, never refunded (not even in part), paid inside the campaign
 * window, newest first, ONE row per donor (their most recent gift), so someone who gave several times shows once.
 * `ambassadorId` limits it to gifts made through that ambassador's link. Offline amounts are not gifts and are never listed.
 */
// A donor is the same person by donor record OR by email address (either match counts), so repeat gifts collapse.
const donorKeys = (d) => [d.donor_id ? 'd:' + d.donor_id : '', d.donor_email ? 'e:' + String(d.donor_email).trim().toLowerCase() : ''].filter(Boolean).concat(d.donor_id || d.donor_email ? [] : ['g:' + d.id]);
// One sort key for every gift: paid_at as a real instant (Date.parse), never a string compare. Rows can carry
// differently written timestamps ("...+00:00", "...Z", with or without fractions, imported rows), and comparing those
// as text put gifts out of order. Ties break on id, so the order is total and stable.
const giftTime = (d) => { const t = Date.parse(d && d.paid_at); return isFinite(t) ? t : -Infinity; };
const newestFirst = (x, y) => (giftTime(y) - giftTime(x)) || (String(x.id) < String(y.id) ? 1 : String(x.id) > String(y.id) ? -1 : 0);
function pickRecent(c, donations, ambassadorId, max) {
  const seen = new Set();
  return (donations || [])
    .filter((d) => String(d.status || '').toLowerCase() === 'completed' && !(Number(d.refunded_cents) > 0) && netCents(d) > 0 && inWindow(d, c) &&
      (!ambassadorId || d.ambassador_id === ambassadorId))
    .sort(newestFirst)
    .filter((d) => { const ks = donorKeys(d); if (ks.some((k) => seen.has(k))) return false; ks.forEach((k) => seen.add(k)); return true; })
    .slice(0, max || RECENT_MAX);
}

/** Names as people typed them, made tidy: "dana" or "DANA" -> "Dana". Letters, marks, spaces, apostrophes, dots, hyphens. */
function tidyName(v) {
  let s = oneLine(String(v == null ? '' : v).replace(/<[^>]*>/g, ' '), 60).replace(/[^\p{L}\p{M}' .-]+/gu, ' ').replace(/\s+/g, ' ').trim();
  if (s && (s === s.toUpperCase() || s === s.toLowerCase())) s = s.toLowerCase().replace(/(^|[\s'-])(\p{L})/gu, (m, p, ch) => p + ch.toUpperCase());
  return s;
}
/** "First Last" from a donor's names (Brandon, 3 Dec 2026: full first and last name), "First" with no last name,
 *  '' with no usable first name. A last name that looks like an email address shows only its initial. */
function publicName(first, last) {
  const f = (tidyName(first).split(' ')[0] || '').replace(/^[.'-]+|[.'-]+$/g, '').slice(0, 24);
  if (!f || !/\p{L}/u.test(f)) return '';
  const raw = String(last == null ? '' : last);
  if (/@/.test(raw)) { const i = (tidyName(raw).match(/\p{L}/u) || [''])[0]; return i ? f + ' ' + i.toUpperCase() + '.' : f; }
  const l = tidyName(raw).replace(/\./g, ' ').replace(/\s+/g, ' ').trim().replace(/^['-]+|['-]+$/g, '').slice(0, 30).trim();
  return l && /\p{L}/u.test(l) ? f + ' ' + l : f;
}

/** donor id -> "First Last" for the non-anonymous gifts given. A failed read leaves every gift Anonymous. Never throws. */
async function donorNames(db, gifts) {
  const ids = Array.from(new Set((gifts || []).filter((d) => d.is_anonymous === false && UUID.test(String(d.donor_id || ''))).map((d) => d.donor_id)));
  const out = {};
  if (!ids.length) return out;
  try {
    const rows = (await db.rest('donors?select=id,first_name,last_name&id=in.(' + ids.join(',') + ')')) || [];
    rows.forEach((r) => { const n = publicName(r.first_name, r.last_name); if (n) out[r.id] = n; });
  } catch (e) { /* names are optional: everyone shows as Anonymous */ }
  return out;
}

/**
 * One public line: { name, amount_cents, at }. "Anonymous" unless the donor clearly chose to be named (is_anonymous
 * false) AND a first name is on file. The time is cut to the minute. Nothing else: no id, email, last name, address,
 * dedication or ambassador. (Brandon, 19 Nov: real names show for every gift whose donor did not tick anonymous; the
 * earlier cutoff date is gone.)
 */
function publicGift(d, names) {
  const t = new Date(d.paid_at).getTime();
  const named = d.is_anonymous === false && names && names[d.donor_id];
  return { name: named || 'Anonymous', amount_cents: netCents(d), at: new Date(t - (t % 60000)).toISOString() };
}

/** Everything the year-end page shows. `slug` (optional) adds that ambassador's card when approved. */
async function publicState(db, slug, now) {
  const c = await loadCampaign(db);
  if (!c) return { ok: true, campaign: null, leaderboard: [], ambassador: null, recent: [] };
  const [dons, ambs] = await Promise.all([campaignDonations(db, c), allAmbassadors(db)]);
  const sum = summarize(c, dons);
  const amb = slug ? ambs.rows.find((a) => a.slug === String(slug).toLowerCase()) : null;
  const card = amb ? publicCard(amb, sum) : null;
  const all = pickRecent(c, dons), mine = card ? pickRecent(c, dons, amb.id) : [];
  const names = await donorNames(db, all.concat(mine));
  if (card) card.recent = mine.map((d) => publicGift(d, names)).concat(shownSupporters(amb)).sort((x, y) => (x.at < y.at ? 1 : x.at > y.at ? -1 : 0)).slice(0, RECENT_MAX);
  return { ok: true, campaign: campaignView(c, sum, now), leaderboard: leaderboard(ambs.rows, sum, LEADERBOARD_ALL), ambassador: card, recent: all.map((d) => publicGift(d, names)) };
}

/* ------------------------------------------------------------------ input */
function slugify(name) {
  const s = String(name || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30).replace(/-+$/g, '');
  return s.length >= 3 ? s : (s ? s + '-jdf' : 'friend');
}

function photoOk(u) {
  let url;
  try { url = new URL(String(u)); } catch (e) { return false; }
  return url.protocol === 'https:' && !url.username && !url.password && String(u).length <= 500 && !/[\s"'<>]/.test(String(u));
}

function cleanBio(v) {
  if (typeof v !== 'string') return '';
  return v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, ' ').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * The fields a member (or staff) may set. `partial` true: only the fields present are checked and returned.
 * Throws Bad(422, 'invalid_fields', { fields }) naming what is wrong.
 */
function cleanProfile(body, partial) {
  const b = body || {}, out = {}, bad = [];
  const has = (k) => !partial || Object.prototype.hasOwnProperty.call(b, k);
  if (has('display_name')) {
    out.display_name = oneLine(b.display_name, 80);
    if (out.display_name.length < 2) bad.push('display_name');
  }
  if (has('bio')) {
    out.bio = cleanBio(b.bio);
    if (out.bio.length > BIO_MAX) bad.push('bio');
  }
  if (has('goal_dollars')) {
    const v = b.goal_dollars;
    if (v === '' || v === null || v === undefined) out.goal_cents = null;
    else {
      const n = Number(String(v).replace(/[$,\s]/g, ''));
      if (!Number.isFinite(n) || n < 10 || n > 1000000 || Math.round(n) !== n) bad.push('goal');
      else out.goal_cents = n * 100;
    }
  }
  if (has('photo_url')) {
    const p = typeof b.photo_url === 'string' ? b.photo_url.trim() : '';
    if (!p) out.photo_url = null;
    else if (!photoOk(p)) bad.push('photo_url');
    else out.photo_url = p;
  }
  if (has('show_on_leaderboard')) out.show_on_leaderboard = b.show_on_leaderboard !== false;
  if (bad.length) throw new Bad(422, 'invalid_fields', { fields: bad });
  return out;
}

/** A free slug: the wanted one if valid and free, else the display name's, then -2 ... -9, then a random tail. */
async function freeSlug(db, wanted, name, selfId) {
  const base = wanted && SLUG_RE.test(wanted) ? wanted : slugify(name);
  const tries = [base];
  for (let n = 2; n <= 9; n++) tries.push(base.slice(0, 36) + '-' + n);
  for (let n = 0; n < 3; n++) tries.push(base.slice(0, 33) + '-' + Math.random().toString(36).slice(2, 6));
  for (const s of tries) {
    if (!SLUG_RE.test(s)) continue;
    const hit = (await db.rest('ambassadors?select=id&slug=eq.' + s + '&limit=1'))[0];
    if (!hit || hit.id === selfId) return s;
  }
  throw new Bad(409, 'slug_taken');
}

/* ------------------------------------------------------------------ a member's own record */
/** What a member sees about their own ambassador record. No staff note. */
function ownView(a, sum) {
  if (!a) return null;
  const s = statsOf(sum, a.id);
  return {
    slug: a.slug, display_name: a.display_name, bio: a.bio || '', bio_hidden: !!a.bio_hidden, photo_url: a.photo_url || null, goal_cents: a.goal_cents || null,
    status: a.status, show_on_leaderboard: a.show_on_leaderboard !== false, created_at: a.created_at, approved_at: a.approved_at || null,
    raised_cents: s.raised_cents, gifts: s.gifts, last_gift_at: s.last_gift_at, link: pageUrl(a.slug),
  };
}

async function mine(db, profileId) {
  try { return (await db.rest('ambassadors?select=*&profile_id=eq.' + profileId + '&limit=1'))[0] || null; }
  catch (e) { if (tableMissing(e)) throw new Bad(503, 'not_configured'); throw e; }
}

async function memberState(db, me, now) {
  const a = await mine(db, me.id);
  const c = await loadCampaign(db);
  let sum = null;
  if (c && a) sum = summarize(c, await campaignDonations(db, c, a.id));
  return { ambassador: ownView(a, sum), campaign: c ? { title: c.title, goal_cents: Number(c.goal_cents), ends_at: c.ends_at, days_left: daysLeft(c, now) } : null };
}

async function apply(db, me, body, now) {
  if (me.status === 'blocked') throw new Bad(403, 'not_allowed');
  const have = await mine(db, me.id);
  const fields = cleanProfile(body, false);
  const at = new Date(now || Date.now()).toISOString();
  if (have) {
    if (have.status === 'rejected') throw new Bad(409, 'rejected');
    if (have.status !== 'pending') throw new Bad(409, 'exists');
    // Still pending: a second send just updates the application.
    const slug = body.slug ? await freeSlug(db, String(body.slug).toLowerCase(), fields.display_name, have.id) : have.slug;
    const rows = await db.rest('ambassadors?id=eq.' + have.id, { method: 'PATCH', prefer: 'return=representation', body: Object.assign({}, fields, { slug, updated_at: at }) });
    return { ambassador: ownView(rows[0] || have, null), updated: true };
  }
  const slug = await freeSlug(db, body.slug ? String(body.slug).toLowerCase() : '', fields.display_name, null);
  // Lane invite: the invitation or referral link this application came through (api/_lib/invites.js). Never blocks an application.
  const from = await require('./invites.js').attribution(db, me, body, now || Date.now());
  // Brandon, 25 Nov 2026: someone who joins through an invitation or a member's referral link is approved at once.
  // Everyone else still waits for staff. Staff can pause or hide anyone afterwards.
  const invited = !!(from && (from.invite_id || from.referred_by));
  const row = Object.assign({ profile_id: me.id, slug, status: invited ? 'approved' : 'pending', created_at: at, updated_at: at }, invited ? { approved_at: at } : {}, fields, from);
  try {
    const made = await db.rest('ambassadors', { method: 'POST', prefer: 'return=representation', body: row });
    if (invited) await require('./invites.js').markApproved(db, made[0] || row, now || Date.now());
    return { ambassador: ownView(made[0] || row, null), created: true, auto_approved: invited };
  } catch (e) {
    if (/23505/.test(String(e.code || e.message))) throw new Bad(409, 'exists');
    throw e;
  }
}

async function update(db, me, body, now) {
  const have = await mine(db, me.id);
  if (!have) throw new Bad(404, 'not_found');
  if (have.status === 'rejected') throw new Bad(409, 'rejected');
  const fields = cleanProfile(body, true);
  // The link is fixed once approved: it may already be on people's phones.
  if (body.slug && have.status === 'pending') fields.slug = await freeSlug(db, String(body.slug).toLowerCase(), fields.display_name || have.display_name, have.id);
  if (!Object.keys(fields).length) return { ambassador: ownView(have, null), unchanged: true };
  fields.updated_at = new Date(now || Date.now()).toISOString();
  const rows = await db.rest('ambassadors?id=eq.' + have.id, { method: 'PATCH', prefer: 'return=representation', body: fields });
  const c = await loadCampaign(db);
  const sum = c ? summarize(c, await campaignDonations(db, c, have.id)) : null;
  return { ambassador: ownView(rows[0] || Object.assign({}, have, fields), sum) };
}

/* ------------------------------------------------------------------ attribution */
/**
 * Credits a gift's stored details (donation_intents, made by /api/intake a moment earlier) to an ambassador, BY SLUG
 * ONLY: the slug must belong to an APPROVED ambassador. Nothing else the browser sends is used. The intent must be
 * fresh (24 hours), not yet paid, and not already credited, so a gift is never moved from one ambassador to another.
 * Returns { attributed: true, name } or { attributed: false, reason }.
 */
async function attribute(db, body, now) {
  const intentId = String((body && body.intentId) || ''), slug = String((body && body.slug) || '').toLowerCase();
  if (!UUID.test(intentId) || !SLUG_RE.test(slug)) throw new Bad(422, 'invalid_fields');
  const a = await ambassadorBySlug(db, slug);
  if (!a || a.status !== 'approved') return { attributed: false, reason: 'unknown_ambassador' };
  let it;
  try { it = (await db.rest('donation_intents?select=id,ambassador_id,matched_donation,matched_subscription,created_at&id=eq.' + intentId + '&limit=1'))[0]; }
  catch (e) { if (isMissing(e)) throw new Bad(503, 'not_configured'); throw e; }
  if (!it) return { attributed: false, reason: 'not_found' };
  if (it.ambassador_id) return { attributed: it.ambassador_id === a.id, reason: it.ambassador_id === a.id ? undefined : 'already_credited', name: it.ambassador_id === a.id ? a.display_name : undefined };
  if (it.matched_donation || it.matched_subscription) return { attributed: false, reason: 'already_paid' };
  const t = now ? new Date(now).getTime() : Date.now();
  if (!it.created_at || t - new Date(it.created_at).getTime() > ATTRIBUTE_WINDOW_MS) return { attributed: false, reason: 'too_old' };
  const hit = await db.rest('donation_intents?id=eq.' + intentId + '&ambassador_id=is.null&matched_donation=is.null&matched_subscription=is.null', { method: 'PATCH', prefer: 'return=representation', body: { ambassador_id: a.id } });
  return hit && hit.length ? { attributed: true, name: a.display_name } : { attributed: false, reason: 'changed' };
}

/** The ambassador a monthly gift was started through, or null (column or row missing: null). Never throws. */
async function subscriptionAmbassador(db, subscriptionId) {
  if (!UUID.test(String(subscriptionId || ''))) return null;
  try { const r = (await db.rest('subscriptions?select=ambassador_id&id=eq.' + subscriptionId + '&limit=1'))[0]; return (r && r.ambassador_id) || null; }
  catch (e) { return null; }
}

/* ------------------------------------------------------------------ the email */
function giftEmailData(a, profile, donation, donor, stats, campaign, campaignSum) {
  const first = String((profile && profile.full_name) || a.display_name || '').trim().split(/\s+/)[0] || 'there';
  const donorName = donation.is_anonymous ? 'An anonymous donor' : ((donor && String(donor.first_name || '').trim()) || 'A donor');
  return {
    first_name: first,
    donor_name: donorName,
    gift_amount: money(netCents(donation)),
    gift_type: donation.frequency === 'monthly' ? 'a monthly gift' : 'a gift',
    raised: money(stats.raised_cents),
    gift_count: String(stats.gifts),
    gifts_word: stats.gifts === 1 ? 'gift' : 'gifts',
    goal: a.goal_cents ? money(a.goal_cents) : '',
    campaign_line: campaign && campaignSum ? 'Together, the year-end campaign has raised ' + money(campaignSum.raised_cents) + ' of ' + money(campaign.goal_cents) + '.' : '',
    page_url: pageUrl(a.slug),
    account_url: site() + '/account.html#ambassador',
    signer_name: SIGNER.name, signer_title: SIGNER.title,
  };
}

/**
 * Emails the ambassador once per completed, attributed gift. The claim is one conditional UPDATE on
 * donations.ambassador_notified_at, so two webhook deliveries cannot both send; sendTemplate also gets an idempotency
 * key. A failed send releases the claim so the next payment event for the gift tries again. Never throws.
 * Returns 'none' | 'already' | 'sent' | 'email_unavailable' | 'failed' | 'skipped'.
 */
async function notifyGift(db, send, donation, now) {
  try {
    if (!donation || !donation.ambassador_id || donation.status !== 'completed' || !UUID.test(String(donation.id))) return 'none';
    if (donation.ambassador_notified_at) return 'already';
    const claimed = await db.rest('donations?id=eq.' + donation.id + '&ambassador_notified_at=is.null', { method: 'PATCH', prefer: 'return=representation', body: { ambassador_notified_at: new Date(now || Date.now()).toISOString() } });
    if (!claimed || !claimed.length) return 'already';
    const d = claimed[0];
    const release = () => db.rest('donations?id=eq.' + d.id, { method: 'PATCH', prefer: 'return=minimal', body: { ambassador_notified_at: null } }).catch(() => {});
    const a = (await db.rest('ambassadors?select=*&id=eq.' + d.ambassador_id + '&limit=1'))[0];
    if (!a || a.status === 'rejected') return 'skipped';   // the claim stays: nobody to tell
    if (!a.profile_id) return 'skipped';                   // a staff-made team with no account (3 Dec): nobody to email
    const p = (await db.rest('profiles?select=email,full_name&id=eq.' + a.profile_id + '&limit=1'))[0];
    if (!p || !p.email) return 'skipped';
    const donor = !d.is_anonymous && d.donor_id ? (await db.rest('donors?select=first_name&id=eq.' + d.donor_id + '&limit=1').catch(() => []))[0] : null;
    const c = await loadCampaign(db);
    let stats = { raised_cents: netCents(d), gifts: 1 }, csum = null;
    if (c) {
      const all = await campaignDonations(db, c);
      csum = summarize(c, all);
      stats = statsOf(csum, a.id);
      if (!inWindow(d, c)) stats = { raised_cents: stats.raised_cents, gifts: stats.gifts };   // a gift outside the window still gets its email
    }
    const r = await send({ template: 'ambassador-new-gift', to: p.email, data: giftEmailData(a, p, d, donor, stats, c, csum), idempotencyKey: 'amb-gift-' + d.id });
    if (!r || !r.ok) {
      await release();
      const why = String((r && r.error) || '');
      if (/not configured|library missing|email_library_missing/i.test(why)) return 'email_unavailable';
      console.error('ambassadors: gift email not sent: ' + why.slice(0, 80));
      return 'failed';
    }
    return 'sent';
  } catch (e) {
    console.error('ambassadors: notify failed: ' + String(e && e.message).slice(0, 80));
    return 'failed';
  }
}

/* ------------------------------------------------------------------ staff (api/admin-tools.js) */
function staffView(a, sum, profile) {
  const s = statsOf(sum, a.id);
  return {
    id: a.id, slug: a.slug, display_name: a.display_name, bio: a.bio || '', bio_hidden: !!a.bio_hidden, photo_url: a.photo_url || '',
    goal_cents: a.goal_cents || null, status: a.status, show_on_leaderboard: a.show_on_leaderboard !== false, staff_note: a.staff_note || '',
    created_at: a.created_at, approved_at: a.approved_at || null, email: (profile && profile.email) || '', full_name: (profile && profile.full_name) || '',
    phone: (profile && profile.phone) || '', raised_cents: s.raised_cents, gifts: s.gifts, last_gift_at: s.last_gift_at, link: pageUrl(a.slug),
  };
}

function campaignStaffView(c, sum, now) {
  if (!c) return null;
  return Object.assign(campaignView(c, sum, now), {
    online_cents: sum.online_cents, offline_cents: sum.offline_cents, offline_donors: Number(c.offline_donors) || 0,
    start_day: laDay(c.starts_at), end_day: laDay(c.ends_at), updated_at: c.updated_at || null,
  });
}

/**
 * The staff actions, built with api/admin-tools.js's own helpers (staff check, audit, CSV, paging), the same way as
 * api/_lib/merch.js. Returns { 'ambassadors.list': fn, ... } to merge into ACTIONS.
 */
function adminActions(h) {
  const { Refuse, audit, csvReply, pageOf, wantsPage, matches } = h;
  const refuse = (e) => { if (e instanceof Bad) throw new Refuse(e.status, e.code, e.extra); throw e; };

  async function world(ctx) {
    const [c, ambs] = await Promise.all([loadCampaign(ctx.db), allAmbassadors(ctx.db)]);
    const sum = c ? summarize(c, await campaignDonations(ctx.db, c)) : summarize({ starts_at: 0, ends_at: 0 }, []);
    let profiles = {};
    const ids = ambs.rows.map((a) => a.profile_id).filter((x) => UUID.test(String(x)));
    if (ids.length) {
      for (let i = 0; i < ids.length; i += 100) {
        ((await ctx.db.rest('profiles?select=id,email,full_name,phone&id=in.(' + ids.slice(i, i + 100).join(',') + ')')) || []).forEach((p) => { profiles[p.id] = p; });
      }
    }
    return { c, ambs, sum, profiles };
  }

  async function list(ctx, b) {
    const w = await world(ctx);
    const status = STATUSES.includes(b.status) ? b.status : '';
    const views = w.ambs.rows.map((a) => staffView(a, w.sum, w.profiles[a.profile_id]));
    const label = await require('./invites.js').invitedByLabels(ctx.db, w.ambs.rows);   // lane invite: "Invited by <name>" or "Invited by staff"
    views.forEach((v) => { v.invited_by = label[v.id] || ''; });
    const rows = views.filter((v) => (!status || v.status === status) && matches(b.q, v.display_name, v.email, v.full_name, v.slug))
      .sort((x, y) => (x.status === 'pending' ? 0 : 1) - (y.status === 'pending' ? 0 : 1) || (y.raised_cents - x.raised_cents) || (x.created_at < y.created_at ? 1 : -1));
    if (b.format === 'csv') {
      await audit(ctx, 'export', 'ambassadors', null, { count: rows.length, status: status || 'all' });
      const d = (c) => ((Number(c) || 0) / 100).toFixed(2);
      return csvReply('ambassadors', [
        ['display_name', 'Display name'], ['full_name', 'Account name'], ['email', 'Email'], ['phone', 'Phone'], ['status', 'Status'], ['slug', 'Link name'], ['link', 'Personal link'],
        [(r) => d(r.raised_cents), 'Raised'], ['gifts', 'Gifts'], ['last_gift_at', 'Last gift'], [(r) => (r.goal_cents ? d(r.goal_cents) : ''), 'Goal'],
        [(r) => (r.show_on_leaderboard ? 'yes' : 'no'), 'On leaderboard'], ['created_at', 'Applied'], ['approved_at', 'Approved'], ['invited_by', 'Invited by'],
      ], rows);
    }
    const counts = { all: views.length };
    STATUSES.forEach((s) => { counts[s] = views.filter((v) => v.status === s).length; });
    const p = wantsPage(b) ? pageOf(rows, b, { max: 100 }) : { rows, total: rows.length, offset: 0, limit: rows.length };
    const credited = views.reduce((n, v) => n + v.raised_cents, 0);
    return { rows: p.rows, total: p.total, offset: p.offset, limit: p.limit, counts, table_missing: !!w.ambs.missing, campaign: campaignStaffView(w.c, w.sum, ctx.now()), credited_cents: credited };
  }

  async function one(ctx, id) {
    if (!UUID.test(String(id || ''))) throw new Refuse(400, 'bad_id');
    let a;
    try { a = (await ctx.db.rest('ambassadors?select=*&id=eq.' + id))[0]; }
    catch (e) { if (tableMissing(e)) throw new Refuse(409, 'table_missing', { table: 'ambassadors' }); throw e; }
    if (!a) throw new Refuse(404, 'not_found');
    return a;
  }

  async function setStatus(ctx, b) {
    const a = await one(ctx, b.id);
    const to = STATUSES.includes(b.status) ? b.status : null;
    if (!to) throw new Refuse(400, 'bad_request');
    if (a.status === to) return { unchanged: true };
    const now = ctx.now().toISOString(), body = { status: to, updated_at: now };
    if (to === 'approved' && !a.approved_at) { body.approved_at = now; body.approved_by = ctx.staff.id; }
    const hit = await ctx.db.rest('ambassadors?id=eq.' + a.id + '&status=eq.' + a.status, { method: 'PATCH', prefer: 'return=representation', body });
    if (!hit || !hit.length) throw new Refuse(409, 'bad_transition', { from: 'changed', to });
    await audit(ctx, 'ambassadors.set_status', 'ambassadors', a.id, { from: a.status, to, slug: a.slug });
    if (to === 'approved') await require('./invites.js').markApproved(ctx.db, a, ctx.now());
    return { ambassador: staffView(hit[0], null, null) };
  }

  // Edit what the public sees, or hide the bio. Fields not sent are left alone. The audit records WHICH fields changed,
  // never the bio's text.
  async function edit(ctx, b) {
    const a = await one(ctx, b.id);
    let fields;
    try { fields = cleanProfile(b, true); } catch (e) { refuse(e); }
    if (b.goal_dollars !== undefined && fields.goal_cents === undefined) fields.goal_cents = null;
    if (Object.prototype.hasOwnProperty.call(b, 'bio_hidden')) fields.bio_hidden = b.bio_hidden === true;
    if (Object.prototype.hasOwnProperty.call(b, 'staff_note')) fields.staff_note = oneLine(String(b.staff_note || ''), 1000) || null;
    if (b.slug !== undefined && String(b.slug).toLowerCase() !== a.slug) {
      const s = String(b.slug).toLowerCase();
      if (!SLUG_RE.test(s)) throw new Refuse(422, 'invalid_fields', { fields: ['slug'] });
      try { fields.slug = await freeSlug(ctx.db, s, a.display_name, a.id); } catch (e) { refuse(e); }
      if (fields.slug !== s) throw new Refuse(409, 'slug_taken');
    }
    const changed = Object.keys(fields).filter((k) => JSON.stringify(fields[k]) !== JSON.stringify(a[k] === undefined ? null : a[k]));
    if (!changed.length) return { unchanged: true };
    fields.updated_at = ctx.now().toISOString();
    const hit = await ctx.db.rest('ambassadors?id=eq.' + a.id, { method: 'PATCH', prefer: 'return=representation', body: fields });
    await audit(ctx, 'ambassadors.edit', 'ambassadors', a.id, { fields: changed, slug: fields.slug || a.slug });
    return { ambassador: staffView((hit && hit[0]) || Object.assign({}, a, fields), null, null) };
  }

  async function campaignGet(ctx) {
    const c = await loadCampaign(ctx.db);
    if (!c) return { table_missing: true, campaign: null };
    return { campaign: campaignStaffView(c, summarize(c, await campaignDonations(ctx.db, c)), ctx.now()) };
  }

  // Goal (dollars), start and end days (Los Angeles; the campaign runs from 00:00 on the start day to 23:59:59 on the
  // end day), the offline amount and offline donor count, title, and on/off.
  async function campaignSave(ctx, b) {
    let c;
    try { c = await loadCampaign(ctx.db); } catch (e) { throw e; }
    if (!c) throw new Refuse(409, 'table_missing', { table: 'campaigns' });
    const body = {}, bad = [];
    const dollars = (v, min, max) => { const n = Number(String(v).replace(/[$,\s]/g, '')); return Number.isFinite(n) && n >= min && n <= max && Math.abs(Math.round(n * 100) - n * 100) < 1e-6 ? Math.round(n * 100) : null; };
    if (b.goal_dollars !== undefined) { const g = dollars(b.goal_dollars, 1, 1000000000); if (g === null) bad.push('goal'); else body.goal_cents = g; }
    if (b.offline_dollars !== undefined) { const o = b.offline_dollars === '' ? 0 : dollars(b.offline_dollars, 0, 1000000000); if (o === null) bad.push('offline'); else body.offline_cents = o; }
    if (b.offline_donors !== undefined) { const n = b.offline_donors === '' ? 0 : Number(b.offline_donors); if (!Number.isInteger(n) || n < 0 || n > 1000000) bad.push('offline_donors'); else body.offline_donors = n; }
    if (b.title !== undefined) { const t = oneLine(String(b.title), 120); if (t.length < 2) bad.push('title'); else body.title = t; }
    const ymd = /^\d{4}-\d{2}-\d{2}$/;
    if (b.start_day !== undefined) { if (!ymd.test(String(b.start_day))) bad.push('start'); else body.starts_at = laToUtc(b.start_day, '00:00:00').toISOString(); }
    if (b.end_day !== undefined) { if (!ymd.test(String(b.end_day))) bad.push('end'); else body.ends_at = laToUtc(b.end_day, '23:59:59').toISOString(); }
    if (b.active !== undefined) body.active = b.active === true;
    // Lane voices: the year-end video and poster, uploaded straight to Storage; here only checked and recorded.
    const media = await require('./media.js').campaignPatch(ctx, b, c, Refuse);
    const oldMedia = media._old; delete media._old;
    Object.assign(body, media);
    const starts = body.starts_at || c.starts_at, ends = body.ends_at || c.ends_at;
    if (!bad.includes('start') && !bad.includes('end') && new Date(ends) <= new Date(starts)) bad.push('end');
    if (bad.length) throw new Refuse(422, 'invalid_fields', { fields: bad });
    const changed = Object.keys(body).filter((k) => String(body[k]) !== String(c[k]) && !(/_at$/.test(k) && new Date(body[k]).getTime() === new Date(c[k]).getTime()));
    if (!changed.length) return { unchanged: true };
    body.updated_at = ctx.now().toISOString();
    const hit = await ctx.db.rest('campaigns?slug=eq.' + enc(c.slug), { method: 'PATCH', prefer: 'return=representation', body });
    const detail = {};
    changed.forEach((k) => { detail[k] = { from: c[k] === undefined ? null : c[k], to: body[k] }; });
    await audit(ctx, 'campaign.save', 'campaigns', c.slug, detail);
    await require('./media.js').dropOld(ctx, oldMedia);
    const now = (hit && hit[0]) || Object.assign({}, c, body);
    return { campaign: campaignStaffView(now, summarize(now, await campaignDonations(ctx.db, now)), ctx.now()) };
  }

  return { 'ambassadors.list': list, 'ambassadors.set_status': setStatus, 'ambassadors.edit': edit, 'campaign.get': campaignGet, 'campaign.save': campaignSave };
}

module.exports = {
  CAMPAIGN, STATUSES, SLUG_RE, UUID, BIO_MAX, LEADERBOARD_MAX, LEADERBOARD_ALL, SIGNER, SUPPORT_EMAIL, ATTRIBUTE_WINDOW_MS, Bad,
  money, netCents, counted, inWindow, summarize, leaderboard, publicCard, campaignView, daysLeft, laToUtc, laDay, longDay,
  loadCampaign, campaignDonations, allAmbassadors, ambassadorBySlug, publicState, RECENT_MAX, pickRecent, publicName, publicGift, donorNames,
  slugify, photoOk, cleanBio, cleanProfile, freeSlug, ownView, memberState, apply, update, attribute, subscriptionAmbassador,
  giftEmailData, notifyGift, staffView, adminActions, isMissing, tableMissing, pageUrl, mine,
};
