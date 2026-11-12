/**
 * POST /api/admin-gallery   { action: '<name>', ...params }
 * Header: Authorization: Bearer <the staff member's Supabase access token>
 *
 * The server side of the staff app's "Photos and press" view (js/admin-gallery.js). Staff only.
 *
 * Every call, before anything else:
 *   1. Supabase Auth checks the token (signature, expiry) and says whose it is.
 *   2. That person's profile is re-read with the server key: role 'staff', status 'approved', and a confirmed email
 *      address. Anything else is refused (403). Nothing the browser says about itself is trusted.
 * Only then does the action run, with the server's secret key, which never leaves this function.
 *
 * Files never pass through here. For an upload the staff app asks for one-time signed upload links (one exact path
 * each, in the private `gallery` bucket), sends the resized JPEGs straight to Supabase Storage, then calls
 * photos.create, which checks that each file really arrived (size and type) before a row is written.
 *
 * Publishing rules (also enforced by a check constraint in db/gallery.sql):
 *   - a photo can be public only when staff ticked "I have permission to publish everyone in this photo"
 *     (consent_confirmed) and it has alt text;
 *   - unticking consent unpublishes the photo at once;
 *   - a caption or alt text that looks like a street address is refused (no training or home addresses).
 *
 * Actions
 *   photos.list                         every photo (published or not) with short-lived links to view it
 *   photos.upload_urls   { files: [{ size, thumb_size, type }] }          up to 20 per call
 *   photos.create        { items: [{ path, thumb_path, width, height, caption, alt, album, taken_on }] }
 *   photos.discard       { paths }      remove uploaded files that never became a photo (a failed batch)
 *   photos.update        { id, caption?, alt?, album?, taken_on?, consent_confirmed?, published? }
 *   photos.publish       { ids, published }       bulk; photos without consent or alt text are skipped and listed
 *   photos.reorder       { ids }        the new order, first shown first
 *   photos.delete        { id }         the row and both files
 *   press.list
 *   press.upload_url     { size, type } a signed upload link for one thumbnail (JPEG)
 *   press.save           { id?, headline, outlet, url, published_on, thumbnail_path, published }
 *   press.delete         { id }
 *
 * Never logged: captions, names, links, file names. Errors log only the action and a short code.
 * Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY. No other variable is needed.
 */
'use strict';
const crypto = require('node:crypto');

/* ------------------------------------------------------------------ */
/* Settings (one constant each)                                       */
/* ------------------------------------------------------------------ */
const BUCKET = 'gallery';
const ALBUMS = ['patrol', 'training', 'community', 'events'];
const MAX_BYTES = 8 * 1024 * 1024;          // per file, the same as the bucket's limit in db/gallery.sql
const UPLOAD_TYPES = ['image/jpeg'];         // the staff app re-encodes every jpg, png or webp to JPEG first
const STORED_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const BATCH_MAX = 20;                        // photos per upload_urls / create call
const VIEW_TTL = 60 * 60;                    // seconds a staff view link lasts
const TEXT_MAX = 300;                        // caption and alt text
const TZ = 'America/Los_Angeles';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PHOTO_PATH = /^photos\/(\d{4})\/([0-9a-f-]{36})\.jpg$/;
const THUMB_PATH = /^photos\/(\d{4})\/([0-9a-f-]{36})-sm\.jpg$/;
const PRESS_PATH = /^press\/([0-9a-f-]{36})\.jpg$/;
const YMD = /^\d{4}-\d{2}-\d{2}$/;
// The same street-address test the class editor uses for "area" (api/training-notify.js).
const ADDRESSY = /\d+\s+[a-z0-9 .'-]*\b(st|street|ave|avenue|blvd|boulevard|dr|drive|rd|road|way|ln|lane|pl|place|ct|court|suite|ste)\b/i;

class Refuse extends Error {
  constructor(status, code, extra) { super(code); this.status = status; this.code = code; this.extra = extra || {}; }
}

/* ------------------------------------------------------------------ */
/* Pure helpers (exported for the offline tests)                      */
/* ------------------------------------------------------------------ */
// One line of plain text: control characters become spaces, runs of spaces collapse, trimmed, capped.
function cleanText(v, max) {
  if (v === null || v === undefined) return '';
  return String(v).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max || TEXT_MAX);
}
const looksLikeAddress = (s) => ADDRESSY.test(String(s || ''));

// 'YYYY-MM-DD' that is a real day between 1990 and tomorrow (Los Angeles), or null for blank. undefined = invalid.
function cleanDate(v, today) {
  if (v === null || v === undefined || v === '') return null;
  const s = String(v).trim();
  if (!YMD.test(s)) return undefined;
  const d = new Date(s + 'T12:00:00Z');
  if (isNaN(d) || d.toISOString().slice(0, 10) !== s) return undefined;
  if (s < '1990-01-01') return undefined;
  if (today && s > nextDay(today)) return undefined;
  return s;
}
function nextDay(ymd) { const d = new Date(ymd + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); }
function laToday(now) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now || new Date());
}

// A press link: http or https, a real host name, no user name or password in it. Returns the normalized URL or ''.
function cleanUrl(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s || s.length > 1000) return '';
  let u;
  try { u = new URL(s); } catch (e) { return ''; }
  if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password) return '';
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(u.hostname)) return '';
  const out = u.href;
  return out.length <= 1000 && /^https?:\/\/[^\s<>"]+$/.test(out) ? out : '';
}

// Why a photo cannot be public yet: [] when it can.
function publishProblems(row) {
  const out = [];
  if (!row || !row.consent_confirmed) out.push('needs_consent');
  if (!row || !cleanText(row.alt)) out.push('needs_alt');
  return out;
}

// The thumbnail path that belongs to a photo path ('photos/2026/<id>.jpg' -> 'photos/2026/<id>-sm.jpg').
function thumbFor(path) { const m = PHOTO_PATH.exec(String(path || '')); return m ? 'photos/' + m[1] + '/' + m[2] + '-sm.jpg' : null; }

// New sort values for an ordering: 10, 20, 30 ... Returns only the rows whose value changes.
function reorderPlan(ids, rows) {
  const cur = {};
  (rows || []).forEach((r) => { cur[r.id] = r.sort; });
  const out = [];
  ids.forEach((id, i) => { const want = (i + 1) * 10; if (Object.prototype.hasOwnProperty.call(cur, id) && cur[id] !== want) out.push({ id, sort: want }); });
  return out;
}

// What staff edit on a photo, cleaned. Returns { patch, errors }. `row` is the photo as stored now.
function photoPatch(body, row, today) {
  const patch = {}, errors = [];
  if (body.caption !== undefined) patch.caption = cleanText(body.caption);
  if (body.alt !== undefined) patch.alt = cleanText(body.alt);
  if (body.album !== undefined) {
    const a = String(body.album || '').toLowerCase();
    if (ALBUMS.includes(a)) patch.album = a; else errors.push('album');
  }
  if (body.taken_on !== undefined) {
    const d = cleanDate(body.taken_on, today);
    if (d === undefined) errors.push('taken_on'); else patch.taken_on = d;
  }
  if (body.consent_confirmed !== undefined) patch.consent_confirmed = body.consent_confirmed === true;
  if (body.published !== undefined) patch.published = body.published === true;
  if ((patch.caption && looksLikeAddress(patch.caption)) || (patch.alt && looksLikeAddress(patch.alt))) errors.push('address');
  const next = Object.assign({}, row, patch);
  // No consent: never public, whatever else was asked.
  if (!next.consent_confirmed) { if (row.published || patch.published) patch.published = false; next.published = false; }
  return { patch, next, errors };
}

/* ------------------------------------------------------------------ */
/* Supabase (REST, Auth, Storage) with the server key                 */
/* ------------------------------------------------------------------ */
function dbError(status, text) {
  let j = {};
  try { j = JSON.parse(text); } catch (e) { /* not json */ }
  const err = new Error('db ' + status + (j.code ? ' ' + j.code : ''));
  err.status = status; err.code = j.code || j.error || '';
  const msg = String(j.message || '');
  const m = /table '(?:public\.)?([a-z0-9_]+)'/i.exec(msg) || /relation "?(?:public\.)?([a-z0-9_]+)"? does not exist/i.exec(msg) || /column (?:[a-z0-9_]+\.)?"?([a-z0-9_]+)"? does not exist/i.exec(msg);
  err.object = m ? m[1] : '';
  err.storage = /bucket/i.test(msg) && /not found/i.test(msg) ? 'bucket_missing' : '';
  return err;
}

function makeDb(env, fetchImpl) {
  const f = fetchImpl || globalThis.fetch;
  const base = String(env.SUPABASE_URL || '').replace(/\/+$/, '');
  const key = String(env.SUPABASE_SERVICE_ROLE_KEY || '');
  // New-style keys (sb_secret_...) go in apikey only; an older JWT key also goes in Authorization.
  const head = (bearer) => Object.assign({ apikey: key }, bearer ? { Authorization: 'Bearer ' + bearer } : (key.startsWith('sb_') ? {} : { Authorization: 'Bearer ' + key }));

  async function call(url, o) {
    o = o || {};
    const headers = Object.assign(head(o.bearer), o.body === undefined ? {} : { 'Content-Type': 'application/json' });
    if (o.prefer) headers.Prefer = o.prefer;
    const res = await f(url, { method: o.method || 'GET', headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
    const text = await res.text();
    if (!res.ok) throw dbError(res.status, text);
    return text ? JSON.parse(text) : null;
  }
  const rest = (path, o) => call(base + '/rest/v1/' + path, o);
  const storage = (path, o) => call(base + '/storage/v1/' + path, o);

  async function authUser(token) {
    const res = await f(base + '/auth/v1/user', { headers: head(token) });
    if (res.status === 400 || res.status === 401 || res.status === 403 || res.status === 404) return null;
    if (!res.ok) throw dbError(res.status, '');
    return res.json();
  }

  // Short-lived links to view files. Answers { path: url } for the paths that exist.
  async function signMany(paths, ttl) {
    const list = Array.from(new Set((paths || []).filter(Boolean)));
    const out = {};
    for (let i = 0; i < list.length; i += 100) {
      const r = await storage('object/sign/' + BUCKET, { method: 'POST', body: { expiresIn: ttl || VIEW_TTL, paths: list.slice(i, i + 100) } });
      (Array.isArray(r) ? r : []).forEach((x) => { if (x && x.path && x.signedURL && !x.error) out[x.path] = base + '/storage/v1' + (x.signedURL.startsWith('/') ? '' : '/') + x.signedURL; });
    }
    return out;
  }
  // A one-time upload link for one exact path (valid for two hours, Supabase's default). Never overwrites.
  async function uploadUrl(path) {
    const r = await storage('object/upload/sign/' + BUCKET + '/' + path, { method: 'POST', body: {} });
    const u = r && (r.url || r.signedUrl || r.signedURL);
    if (!u) throw new Refuse(502, 'storage_failed');
    return base + '/storage/v1' + (u.startsWith('/') ? '' : '/') + u;
  }
  // What Storage holds at one path: { size, mimetype } or null.
  async function fileInfo(path) {
    const i = path.lastIndexOf('/'), folder = path.slice(0, i), name = path.slice(i + 1);
    const r = await storage('object/list/' + BUCKET, { method: 'POST', body: { prefix: folder, search: name, limit: 20, offset: 0 } });
    const hit = (Array.isArray(r) ? r : []).find((x) => x && x.name === name);
    if (!hit) return null;
    const m = hit.metadata || {};
    return { size: Number(m.size || m.contentLength || 0), mimetype: String(m.mimetype || m.contentType || '') };
  }
  async function removeFiles(paths) {
    const list = (paths || []).filter(Boolean);
    if (!list.length) return;
    await storage('object/' + BUCKET, { method: 'DELETE', body: { prefixes: list } });
  }
  return { base, rest, storage, authUser, signMany, uploadUrl, fileInfo, removeFiles };
}

/* ------------------------------------------------------------------ */
/* Staff check and audit                                              */
/* ------------------------------------------------------------------ */
async function verifyStaff(db, token) {
  if (!token || token.length > 4096) return { status: 401, error: 'not_signed_in' };
  const user = await db.authUser(token);
  if (!user || !UUID.test(String(user.id))) return { status: 401, error: 'not_signed_in' };
  const rows = await db.rest('profiles?select=id,email,full_name,role,status&id=eq.' + user.id);
  const p = rows && rows[0];
  if (!p || p.role !== 'staff' || p.status !== 'approved' || !user.email_confirmed_at) return { status: 403, error: 'not_staff' };
  return { staff: { id: p.id, email: p.email || user.email || '' } };
}

async function audit(ctx, action, table, id, detail) {
  try {
    await ctx.db.rest('staff_audit', { method: 'POST', prefer: 'return=minimal',
      body: { actor_id: ctx.staff.id, actor_email: ctx.staff.email, action: 'gallery.' + action, target_table: table, target_id: id == null ? null : String(id), detail: detail || null } });
  } catch (e) { /* the audit table is optional (db/admin.sql); the action itself already succeeded */ }
}

/* ------------------------------------------------------------------ */
/* Photos                                                             */
/* ------------------------------------------------------------------ */
const PHOTO_COLS = 'id,storage_path,thumb_path,caption,alt,album,taken_on,width,height,published,sort,consent_confirmed,consent_confirmed_at,created_at,updated_at,published_at';

async function allPhotos(ctx) {
  const out = [];
  for (let off = 0; off < 10000; off += 1000) {
    const rows = await ctx.db.rest('gallery_photos?select=' + PHOTO_COLS + '&order=sort.asc,created_at.desc&limit=1000&offset=' + off);
    out.push(...rows);
    if (rows.length < 1000) break;
  }
  return out;
}
async function onePhoto(ctx, id) {
  if (!UUID.test(String(id || ''))) throw new Refuse(400, 'bad_id');
  const rows = await ctx.db.rest('gallery_photos?select=' + PHOTO_COLS + '&id=eq.' + id);
  if (!rows || !rows[0]) throw new Refuse(404, 'not_found');
  return rows[0];
}
function photoView(r, links) {
  return Object.assign({}, r, { thumb_url: links[r.thumb_path] || links[r.storage_path] || null, full_url: links[r.storage_path] || null, problems: publishProblems(r) });
}

async function photosList(ctx) {
  const rows = await allPhotos(ctx);
  let links = {};
  try { links = await ctx.db.signMany(rows.reduce((a, r) => a.concat([r.thumb_path, r.storage_path]), []), VIEW_TTL); } catch (e) { if (e.storage !== 'bucket_missing' && e.status !== 404) throw e; }
  const view = rows.map((r) => photoView(r, links));
  return {
    rows: view, albums: ALBUMS, max_bytes: MAX_BYTES, batch_max: BATCH_MAX,
    counts: { total: view.length, published: view.filter((r) => r.published).length, needs_consent: view.filter((r) => !r.consent_confirmed).length },
  };
}

async function photosUploadUrls(ctx, b) {
  const files = Array.isArray(b.files) ? b.files : [];
  if (!files.length) throw new Refuse(400, 'no_files');
  if (files.length > BATCH_MAX) throw new Refuse(400, 'too_many', { max: BATCH_MAX });
  const year = laToday(ctx.now()).slice(0, 4), out = [];
  files.forEach((f, i) => {
    const type = String((f && f.type) || '').toLowerCase();
    if (!UPLOAD_TYPES.includes(type)) throw new Refuse(400, 'bad_type', { index: i });
    for (const s of [f.size, f.thumb_size]) if (!(Number(s) > 0) || Number(s) > MAX_BYTES) throw new Refuse(400, 'too_big', { index: i, max: MAX_BYTES });
  });
  for (let i = 0; i < files.length; i++) {
    const id = crypto.randomUUID(), path = 'photos/' + year + '/' + id + '.jpg', thumb = thumbFor(path);
    out.push({ path, thumb_path: thumb, upload_url: await ctx.db.uploadUrl(path), thumb_upload_url: await ctx.db.uploadUrl(thumb) });
  }
  return { uploads: out, max_bytes: MAX_BYTES };
}

// The file at `path` is really there, an image, and within the limit.
async function checkFile(ctx, path) {
  const info = await ctx.db.fileInfo(path);
  if (!info) throw new Refuse(409, 'upload_missing');
  if (info.size > MAX_BYTES) throw new Refuse(400, 'too_big', { max: MAX_BYTES });
  if (info.mimetype && !STORED_TYPES.includes(info.mimetype.toLowerCase())) throw new Refuse(400, 'bad_type');
}

async function photosCreate(ctx, b) {
  const items = Array.isArray(b.items) ? b.items : [];
  if (!items.length) throw new Refuse(400, 'no_files');
  if (items.length > BATCH_MAX) throw new Refuse(400, 'too_many', { max: BATCH_MAX });
  const today = laToday(ctx.now()), rows = [];
  for (const it of items) {
    const path = String((it && it.path) || ''), thumb = it && it.thumb_path ? String(it.thumb_path) : null;
    if (!PHOTO_PATH.test(path) || (thumb && thumb !== thumbFor(path))) throw new Refuse(400, 'bad_path');
    const x = photoPatch({ caption: it.caption, alt: it.alt, album: it.album || 'community', taken_on: it.taken_on }, {}, today);
    if (x.errors.includes('address')) throw new Refuse(400, 'looks_like_address');
    if (x.errors.length) throw new Refuse(400, 'invalid', { fields: x.errors });
    await checkFile(ctx, path);
    if (thumb) await checkFile(ctx, thumb);
    const w = Math.round(Number(it.width)), h = Math.round(Number(it.height));
    rows.push(Object.assign({ storage_path: path, thumb_path: thumb, width: w > 0 && w <= 10000 ? w : null, height: h > 0 && h <= 10000 ? h : null,
      album: 'community', caption: '', alt: '', published: false, consent_confirmed: false, created_by: ctx.staff.id }, x.patch));
  }
  // New photos go to the top of the order, in the order they were picked.
  const first = await ctx.db.rest('gallery_photos?select=sort&order=sort.asc&limit=1');
  const top = first && first[0] ? Number(first[0].sort) || 0 : 1000;
  rows.forEach((r, i) => { r.sort = top - (rows.length - i) * 10; });
  const saved = await ctx.db.rest('gallery_photos?select=' + PHOTO_COLS, { method: 'POST', prefer: 'return=representation', body: rows });
  await audit(ctx, 'photos.create', 'gallery_photos', null, { count: saved.length });
  let links = {};
  try { links = await ctx.db.signMany(saved.reduce((a, r) => a.concat([r.thumb_path, r.storage_path]), []), VIEW_TTL); } catch (e) { /* the list reload signs them again */ }
  return { rows: saved.map((r) => photoView(r, links)) };
}

async function photosDiscard(ctx, b) {
  const paths = (Array.isArray(b.paths) ? b.paths : []).map(String).filter((p) => PHOTO_PATH.test(p) || THUMB_PATH.test(p) || PRESS_PATH.test(p)).slice(0, BATCH_MAX * 2);
  if (!paths.length) return { removed: 0 };
  // Only files that no photo or press item points at.
  const inList = paths.map((p) => '"' + p + '"').join(',');
  const used = new Set();
  (await ctx.db.rest('gallery_photos?select=storage_path,thumb_path&or=(storage_path.in.(' + inList + '),thumb_path.in.(' + inList + '))')).forEach((r) => { used.add(r.storage_path); used.add(r.thumb_path); });
  (await ctx.db.rest('press_items?select=thumbnail_path&thumbnail_path=in.(' + inList + ')')).forEach((r) => used.add(r.thumbnail_path));
  const gone = paths.filter((p) => !used.has(p));
  await ctx.db.removeFiles(gone);
  return { removed: gone.length };
}

async function photosUpdate(ctx, b) {
  const row = await onePhoto(ctx, b.id);
  const x = photoPatch(b, row, laToday(ctx.now()));
  if (x.errors.includes('address')) throw new Refuse(400, 'looks_like_address');
  if (x.errors.length) throw new Refuse(400, 'invalid', { fields: x.errors });
  // An explicit request to publish is refused (not quietly ignored) when permission or alt text is missing.
  // A photo that is already public and stays public must keep its alt text too.
  if (b.published === true || x.next.published) {
    const p = publishProblems(Object.assign({}, row, x.patch));
    if (p.length) throw new Refuse(409, p[0]);
  }
  const patch = x.patch;
  if (patch.consent_confirmed === true && !row.consent_confirmed) { patch.consent_confirmed_by = ctx.staff.id; patch.consent_confirmed_at = ctx.now().toISOString(); }
  if (patch.consent_confirmed === false) { patch.consent_confirmed_by = null; patch.consent_confirmed_at = null; }
  if (patch.published === true && !row.published) patch.published_at = ctx.now().toISOString();
  patch.updated_at = ctx.now().toISOString();
  const saved = await ctx.db.rest('gallery_photos?id=eq.' + row.id + '&select=' + PHOTO_COLS, { method: 'PATCH', prefer: 'return=representation', body: patch });
  if (!saved || !saved[0]) throw new Refuse(404, 'not_found');
  const what = [];
  if (patch.consent_confirmed !== undefined && patch.consent_confirmed !== row.consent_confirmed) what.push(patch.consent_confirmed ? 'consent_confirmed' : 'consent_removed');
  if (saved[0].published !== row.published) what.push(saved[0].published ? 'published' : 'unpublished');
  await audit(ctx, 'photos.update', 'gallery_photos', row.id, what.length ? { changes: what } : null);
  let links = {};
  try { links = await ctx.db.signMany([saved[0].thumb_path, saved[0].storage_path], VIEW_TTL); } catch (e) { /* shown again on reload */ }
  return { row: photoView(saved[0], links), unpublished: row.published && !saved[0].published };
}

async function photosPublish(ctx, b) {
  const ids = (Array.isArray(b.ids) ? b.ids : []).map(String).filter((id) => UUID.test(id)).slice(0, 1000);
  if (!ids.length) throw new Refuse(400, 'no_photos');
  const on = b.published === true;
  const rows = await ctx.db.rest('gallery_photos?select=' + PHOTO_COLS + '&id=in.(' + ids.join(',') + ')');
  const skipped = [], go = [];
  rows.forEach((r) => {
    if (!!r.published === on) return;
    const p = on ? publishProblems(r) : [];
    if (p.length) skipped.push({ id: r.id, reason: p[0] }); else go.push(r.id);
  });
  if (go.length) {
    const now = ctx.now().toISOString();
    await ctx.db.rest('gallery_photos?id=in.(' + go.join(',') + ')', { method: 'PATCH', prefer: 'return=minimal', body: on ? { published: true, published_at: now, updated_at: now } : { published: false, updated_at: now } });
    await audit(ctx, on ? 'photos.publish' : 'photos.unpublish', 'gallery_photos', null, { count: go.length });
  }
  return { changed: go.length, skipped };
}

async function photosReorder(ctx, b) {
  const ids = (Array.isArray(b.ids) ? b.ids : []).map(String);
  if (!ids.length || ids.length > 5000 || ids.some((id) => !UUID.test(id)) || new Set(ids).size !== ids.length) throw new Refuse(400, 'bad_request');
  const rows = await allPhotos(ctx);
  const plan = reorderPlan(ids, rows);
  for (let i = 0; i < plan.length; i += 8) {
    await Promise.all(plan.slice(i, i + 8).map((p) => ctx.db.rest('gallery_photos?id=eq.' + p.id, { method: 'PATCH', prefer: 'return=minimal', body: { sort: p.sort } })));
  }
  if (plan.length) await audit(ctx, 'photos.reorder', 'gallery_photos', null, { moved: plan.length });
  return { changed: plan.length };
}

async function photosDelete(ctx, b) {
  const row = await onePhoto(ctx, b.id);
  await ctx.db.rest('gallery_photos?id=eq.' + row.id, { method: 'DELETE', prefer: 'return=minimal' });
  let filesRemoved = true;
  try { await ctx.db.removeFiles([row.storage_path, row.thumb_path]); } catch (e) { filesRemoved = false; }
  await audit(ctx, 'photos.delete', 'gallery_photos', row.id, { was_published: !!row.published });
  return { deleted: row.id, files_removed: filesRemoved };
}

/* ------------------------------------------------------------------ */
/* Press                                                              */
/* ------------------------------------------------------------------ */
const PRESS_COLS = 'id,headline,outlet,url,published_on,thumbnail_path,published,created_at,updated_at';

async function pressList(ctx) {
  const rows = await ctx.db.rest('press_items?select=' + PRESS_COLS + '&order=published_on.desc.nullslast,created_at.desc&limit=1000');
  let links = {};
  try { links = await ctx.db.signMany(rows.map((r) => r.thumbnail_path), VIEW_TTL); } catch (e) { if (e.storage !== 'bucket_missing' && e.status !== 404) throw e; }
  return { rows: rows.map((r) => Object.assign({}, r, { thumb_url: links[r.thumbnail_path] || null })) };
}

async function pressUploadUrl(ctx, b) {
  if (!UPLOAD_TYPES.includes(String(b.type || '').toLowerCase())) throw new Refuse(400, 'bad_type');
  if (!(Number(b.size) > 0) || Number(b.size) > MAX_BYTES) throw new Refuse(400, 'too_big', { max: MAX_BYTES });
  const path = 'press/' + crypto.randomUUID() + '.jpg';
  return { path, upload_url: await ctx.db.uploadUrl(path) };
}

// Cleaned press fields: { row, errors }.
function pressFields(b, today) {
  const errors = [];
  const row = { headline: cleanText(b.headline, 300), outlet: cleanText(b.outlet, 120), url: cleanUrl(b.url), published: b.published === true };
  if (!row.headline) errors.push('headline');
  if (!row.outlet) errors.push('outlet');
  if (!row.url) errors.push('url');
  const d = cleanDate(b.published_on, today);
  if (d === undefined) errors.push('published_on'); else row.published_on = d;
  const t = b.thumbnail_path ? String(b.thumbnail_path) : null;
  if (t && !PRESS_PATH.test(t)) errors.push('thumbnail'); else row.thumbnail_path = t;
  return { row, errors };
}

async function pressSave(ctx, b) {
  const x = pressFields(b, laToday(ctx.now()));
  if (x.errors.length) throw new Refuse(400, 'invalid', { fields: x.errors });
  let old = null;
  if (b.id !== undefined && b.id !== null && b.id !== '') {
    if (!UUID.test(String(b.id))) throw new Refuse(400, 'bad_id');
    const rows = await ctx.db.rest('press_items?select=' + PRESS_COLS + '&id=eq.' + b.id);
    old = rows && rows[0];
    if (!old) throw new Refuse(404, 'not_found');
  }
  if (x.row.thumbnail_path && (!old || old.thumbnail_path !== x.row.thumbnail_path)) await checkFile(ctx, x.row.thumbnail_path);
  x.row.updated_at = ctx.now().toISOString();
  let saved;
  if (old) saved = await ctx.db.rest('press_items?id=eq.' + old.id + '&select=' + PRESS_COLS, { method: 'PATCH', prefer: 'return=representation', body: x.row });
  else saved = await ctx.db.rest('press_items?select=' + PRESS_COLS, { method: 'POST', prefer: 'return=representation', body: Object.assign({ created_by: ctx.staff.id }, x.row) });
  if (!saved || !saved[0]) throw new Refuse(404, 'not_found');
  if (old && old.thumbnail_path && old.thumbnail_path !== saved[0].thumbnail_path) { try { await ctx.db.removeFiles([old.thumbnail_path]); } catch (e) { /* an orphan file is harmless: it is never signed */ } }
  await audit(ctx, old ? 'press.update' : 'press.create', 'press_items', saved[0].id, { published: saved[0].published });
  let links = {};
  try { links = await ctx.db.signMany([saved[0].thumbnail_path], VIEW_TTL); } catch (e) { /* shown again on reload */ }
  return { row: Object.assign({}, saved[0], { thumb_url: links[saved[0].thumbnail_path] || null }) };
}

async function pressDelete(ctx, b) {
  if (!UUID.test(String(b.id || ''))) throw new Refuse(400, 'bad_id');
  const rows = await ctx.db.rest('press_items?id=eq.' + b.id + '&select=' + PRESS_COLS, { method: 'DELETE', prefer: 'return=representation' });
  if (!rows || !rows[0]) throw new Refuse(404, 'not_found');
  if (rows[0].thumbnail_path) { try { await ctx.db.removeFiles([rows[0].thumbnail_path]); } catch (e) { /* harmless orphan */ } }
  await audit(ctx, 'press.delete', 'press_items', rows[0].id, null);
  return { deleted: rows[0].id };
}

/* ------------------------------------------------------------------ */
/* Endpoint                                                           */
/* ------------------------------------------------------------------ */
const ACTIONS = {
  'photos.list': photosList,
  'photos.upload_urls': photosUploadUrls,
  'photos.create': photosCreate,
  'photos.discard': photosDiscard,
  'photos.update': photosUpdate,
  'photos.publish': photosPublish,
  'photos.reorder': photosReorder,
  'photos.delete': photosDelete,
  'press.list': pressList,
  'press.upload_url': pressUploadUrl,
  'press.save': pressSave,
  'press.delete': pressDelete,
};

// opts (tests and the local demo only): { env, fetch, now }
async function handler(req, res, opts) {
  opts = opts || {};
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).json({ ok: false, error: 'method_not_allowed' }); }
  const env = opts.env || process.env;
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return res.status(503).json({ ok: false, error: 'not_configured' });

  const token = String((req.headers && req.headers.authorization) || '').replace(/^Bearer\s+/i, '').trim();
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = null; } }
  if (!body || typeof body !== 'object' || Array.isArray(body)) body = {};
  const action = String(body.action || '');
  const ctx = { env, db: makeDb(env, opts.fetch), now: opts.now || (() => new Date()) };

  try {
    const who = await verifyStaff(ctx.db, token);
    if (who.error) return res.status(who.status).json({ ok: false, error: who.error });
    ctx.staff = who.staff;
    if (!Object.prototype.hasOwnProperty.call(ACTIONS, action)) return res.status(400).json({ ok: false, error: 'unknown_action' });
    const out = await ACTIONS[action](ctx, body);
    return res.status(200).json(Object.assign({ ok: true }, out));
  } catch (err) {
    if (err instanceof Refuse) return res.status(err.status).json(Object.assign({ ok: false, error: err.code }, err.extra));
    if (err && (err.code === 'PGRST205' || err.code === '42P01')) return res.status(409).json({ ok: false, error: 'table_missing', table: err.object || '' });
    if (err && (err.code === '42703' || err.code === 'PGRST204')) return res.status(409).json({ ok: false, error: 'column_missing', column: err.object || '' });
    if (err && err.storage === 'bucket_missing') return res.status(409).json({ ok: false, error: 'bucket_missing' });
    if (err && err.code === '23514') return res.status(409).json({ ok: false, error: 'needs_consent' });   // gallery_photos_publish_rules
    console.error('admin-gallery failed', action.slice(0, 40), String((err && err.message) || '').slice(0, 40));
    return res.status(502).json({ ok: false, error: 'failed' });
  }
}

module.exports = handler;
module.exports.lib = {
  BUCKET, ALBUMS, MAX_BYTES, BATCH_MAX, UPLOAD_TYPES, PHOTO_PATH, THUMB_PATH, PRESS_PATH, ACTIONS,
  cleanText, looksLikeAddress, cleanDate, cleanUrl, publishProblems, thumbFor, reorderPlan, photoPatch, pressFields, laToday, makeDb, verifyStaff, Refuse,
};
