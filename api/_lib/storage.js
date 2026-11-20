/**
 * Supabase Storage for the public `media` bucket (db/media.sql): testimonial videos and posters, the campaign video and
 * poster, and ambassador photos. Isolated here so the REST shape lives in ONE place.
 *
 * Nothing passes through our servers. The API asks Storage for a one-time signed upload link for one exact path, the
 * browser sends the file straight to it, and the API then checks the file arrived and records its public URL.
 *
 * Storage REST used (all with the service key):
 *   POST /storage/v1/object/upload/sign/media/<path>   -> { url: "/object/upload/sign/media/<path>?token=..." }  (a PUT target)
 *   POST /storage/v1/object/list/media                 -> [{ name, metadata: { size, mimetype } }]               (does the file exist)
 *   DELETE /storage/v1/object/media                    { prefixes: [path] }
 *   public read: GET /storage/v1/object/public/media/<path>    (no key; the bucket is public)
 * The upload link's field name is not documented precisely; this reads `url`, `signedUrl` or `signedURL`, and accepts a
 * relative path with or without the /storage/v1 prefix, or a full address on the same host. Not verified against a live
 * project (see the lane report).
 *
 * Paths are random ids, never file names: <folder>/<32 hex>.<ext>, and for ambassador photos ambassadors/<id>/<32 hex>.jpg.
 */
'use strict';
const crypto = require('crypto');

const BUCKET = 'media';
const MB = 1024 * 1024;
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'video/mp4': 'mp4', 'video/quicktime': 'mov' };
const IMAGE = ['image/jpeg', 'image/png', 'image/webp'], VIDEO = ['video/mp4', 'video/quicktime'];

// What each kind of upload may be. The bucket itself allows 50 MB and these five types; these are the tighter rules.
const KINDS = {
  testimonial_video: { folder: 'testimonials', types: VIDEO, max: 50 * MB },
  testimonial_poster: { folder: 'testimonials', types: IMAGE, max: 8 * MB },
  campaign_video: { folder: 'campaign', types: VIDEO, max: 50 * MB },
  campaign_poster: { folder: 'campaign', types: IMAGE, max: 8 * MB },
  ambassador_photo: { folder: 'ambassadors', types: IMAGE, max: 5 * MB },
};

class StorageError extends Error {
  constructor(code, status) { super(code); this.code = code; this.status = status || 502; }
}

const randomId = () => crypto.randomBytes(16).toString('hex');

/** A new random path for a kind. `scope` (an ambassador id) puts the file in that person's own folder. */
function newPath(kind, type, scope) {
  const k = KINDS[kind];
  if (!k || !EXT[type] || !k.types.includes(type)) throw new StorageError('bad_type', 422);
  return k.folder + '/' + (scope ? scope + '/' : '') + randomId() + '.' + EXT[type];
}

/** Why a file is not allowed: '' when it is. */
function checkFile(kind, type, size) {
  const k = KINDS[kind];
  if (!k) return 'bad_kind';
  if (!k.types.includes(String(type || '').toLowerCase())) return 'bad_type';
  const n = Number(size);
  if (!(n > 0)) return 'empty';
  if (n > k.max) return 'too_big';
  return '';
}

const PATH_RE = /^(testimonials|campaign)\/[0-9a-f]{32}\.(jpg|png|webp|mp4|mov)$/;
const AMB_PATH_RE = /^ambassadors\/[0-9a-f-]{36}\/[0-9a-f]{32}\.(jpg|png|webp)$/;
/** Is this a path this module made for `kind`? (Shape only; the file is checked with info().) */
function pathOk(kind, path, scope) {
  const k = KINDS[kind];
  if (!k || typeof path !== 'string' || path.length > 200) return false;
  const ext = (path.split('.').pop() || '');
  const types = k.types.map((t) => EXT[t]);
  if (!types.includes(ext)) return false;
  if (kind === 'ambassador_photo') return AMB_PATH_RE.test(path) && !!scope && path.startsWith('ambassadors/' + scope + '/');
  return PATH_RE.test(path) && path.startsWith(k.folder + '/');
}

function make(env, fetchImpl) {
  const f = fetchImpl || globalThis.fetch;
  const base = String(env.SUPABASE_URL || '').replace(/\/+$/, '');
  const key = String(env.SUPABASE_SERVICE_ROLE_KEY || '');
  // New-style keys (sb_secret_...) go in apikey only; an older JWT key also goes in Authorization.
  const head = () => Object.assign({ apikey: key }, key.startsWith('sb_') ? {} : { Authorization: 'Bearer ' + key });
  const api = base + '/storage/v1';

  async function call(path, o) {
    o = o || {};
    const headers = Object.assign(head(), o.body === undefined ? {} : { 'Content-Type': 'application/json' });
    const res = await f(api + path, { method: o.method || 'GET', headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
    const text = await res.text();
    let j = null;
    try { j = text ? JSON.parse(text) : null; } catch (e) { j = null; }
    if (!res.ok) {
      const msg = String((j && (j.message || j.error)) || '');
      throw new StorageError(/bucket/i.test(msg) && /not found/i.test(msg) ? 'bucket_missing' : 'storage_failed', res.status === 404 ? 404 : 502);
    }
    return j;
  }

  // The browser's PUT target for one exact path. Never overwrites (the browser sends x-upsert: false).
  async function signedUpload(path) {
    const r = await call('/object/upload/sign/' + BUCKET + '/' + path, { method: 'POST', body: {} });
    const u = r && (r.url || r.signedUrl || r.signedURL);
    if (typeof u !== 'string' || !u) throw new StorageError('storage_failed', 502);
    if (/^https?:\/\//i.test(u)) {
      if (new URL(u).host !== new URL(base).host) throw new StorageError('storage_failed', 502);
      return u;
    }
    const rel = u.startsWith('/') ? u : '/' + u;
    return base + (rel.startsWith('/storage/v1/') ? '' : '/storage/v1') + rel;
  }

  // What Storage holds at one path: { size, mimetype } or null.
  async function info(path) {
    const i = path.lastIndexOf('/');
    const r = await call('/object/list/' + BUCKET, { method: 'POST', body: { prefix: path.slice(0, i), search: path.slice(i + 1), limit: 20, offset: 0 } });
    const hit = (Array.isArray(r) ? r : []).find((x) => x && x.name === path.slice(i + 1));
    if (!hit) return null;
    const m = hit.metadata || {};
    return { size: Number(m.size || m.contentLength || 0), mimetype: String(m.mimetype || m.contentType || '') };
  }

  async function remove(paths) {
    const list = (paths || []).filter(Boolean);
    if (list.length) await call('/object/' + BUCKET, { method: 'DELETE', body: { prefixes: list } });
  }

  const publicUrl = (path) => api + '/object/public/' + BUCKET + '/' + path;
  // Our own public address back to its path ('' for anything else, e.g. a pasted link).
  const pathOfUrl = (url) => {
    const p = api + '/object/public/' + BUCKET + '/';
    return typeof url === 'string' && url.startsWith(p) ? url.slice(p.length) : '';
  };

  /**
   * Check an upload arrived and is what was asked for, then return its public URL. Throws StorageError
   * 'upload_missing' (409) when it is not there, 'bad_file' when its size or type is outside the kind's rules.
   */
  async function confirm(kind, path, scope) {
    if (!pathOk(kind, path, scope)) throw new StorageError('bad_path', 422);
    const i = await info(path);
    if (!i) throw new StorageError('upload_missing', 409);
    const k = KINDS[kind];
    if ((i.size && i.size > k.max) || (i.mimetype && !k.types.includes(i.mimetype.toLowerCase()))) throw new StorageError('bad_file', 422);
    return publicUrl(path);
  }

  return { signedUpload, info, remove, publicUrl, pathOfUrl, confirm, base };
}

/** The storage helper for a request context (tests and the demo pass ctx.storage). */
const forCtx = (ctx) => ctx.storage || make(ctx.env || process.env, ctx.fetch);

module.exports = { BUCKET, KINDS, EXT, StorageError, newPath, checkFile, pathOk, make, forCtx };
