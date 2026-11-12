// Lane AC: an in-memory stand-in for the parts of Supabase the gallery uses. No network, no dependencies.
//   REST (PostgREST subset): select, filters eq / neq / in / is / or, order, limit, offset, insert, update, delete,
//     with the row rules of db/gallery.sql for visitors (anon): published photos WITH consent, published press items.
//     The check constraint "public needs consent and alt text" and the unique storage paths are enforced too.
//   Auth: GET /auth/v1/user with a bearer token from `users`.
//   Storage, bucket "gallery" (private): batch signed links (anon only for published files), signed upload links
//     (server key only, 8 MB, JPEG / PNG / WebP, never overwrite), list, delete, and serving a signed link.
// Used by tests/ac/api.test.mjs (through `fetch`) and tests/ac/demo-server.mjs (through `handle`).
import crypto from 'node:crypto';

export const SERVICE_KEY = 'sb_secret_fake_for_tests';
export const ANON_KEY = 'sb_publishable_demo';
const MAX_BYTES = 8 * 1024 * 1024;
const TYPES = ['image/jpeg', 'image/png', 'image/webp'];

const DEFAULTS = {
  gallery_photos: () => ({ id: crypto.randomUUID(), thumb_path: null, caption: '', alt: '', album: 'community', taken_on: null, width: null, height: null, published: false, sort: 1000,
    consent_confirmed: false, consent_confirmed_by: null, consent_confirmed_at: null, created_by: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), published_at: null }),
  press_items: () => ({ id: crypto.randomUUID(), published_on: null, thumbnail_path: null, published: false, created_by: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString() }),
  staff_audit: () => ({ id: crypto.randomUUID(), created_at: new Date().toISOString() }),
};

function splitTop(s) {   // split on commas that are not inside parentheses or quotes
  const out = []; let depth = 0, q = false, cur = '';
  for (const ch of s) {
    if (ch === '"') q = !q;
    if (!q && ch === '(') depth++;
    if (!q && ch === ')') depth--;
    if (!q && depth === 0 && ch === ',') { out.push(cur); cur = ''; } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}
const unq = (v) => (v.startsWith('"') && v.endsWith('"') ? v.slice(1, -1) : v);
const asVal = (v) => (v === 'true' ? true : v === 'false' ? false : v === 'null' ? null : v);
function test(row, col, op, val) {
  const v = row[col];
  if (op === 'eq') { const w = asVal(val); return typeof w === 'boolean' || w === null ? v === w : String(v) === w; }
  if (op === 'neq') return String(v) !== val;
  if (op === 'is') return val === 'null' ? v === null || v === undefined : v === asVal(val);
  if (op === 'in') return splitTop(val.replace(/^\(|\)$/g, '')).map(unq).includes(String(v));
  throw new Error('fake: unsupported op ' + op);
}
function cond(expr) {   // 'col.op.value'
  const a = expr.indexOf('.'), b = expr.indexOf('.', a + 1);
  const col = expr.slice(0, a), op = expr.slice(a + 1, b), val = expr.slice(b + 1);
  return (row) => test(row, col, op, val);
}
function parseQuery(sp) {
  const filters = [];
  let order = null, limit = null, offset = 0, select = '*';
  for (const [k, v] of sp) {
    if (k === 'select') select = v;
    else if (k === 'order') order = v;
    else if (k === 'limit') limit = Number(v);
    else if (k === 'offset') offset = Number(v);
    else if (k === 'or') { const parts = splitTop(v.replace(/^\(|\)$/g, '')).map(cond); filters.push((r) => parts.some((p) => p(r))); }
    else if (k === 'on_conflict' || k === 'columns') { /* ignored */ }
    else { const i = v.indexOf('.'); const op = v.slice(0, i), val = v.slice(i + 1); filters.push((r) => test(r, k, op, val)); }
  }
  return { filters, order, limit, offset, select };
}
function sortRows(rows, order) {
  if (!order) return rows;
  const keys = order.split(',').map((o) => { const p = o.split('.'); return { col: p[0], desc: p[1] === 'desc', nullsLast: p.includes('nullslast') || (p[1] !== 'desc' && !p.includes('nullsfirst')) }; });
  return rows.slice().sort((x, y) => {
    for (const k of keys) {
      const a = x[k.col], b = y[k.col];
      if (a === b) continue;
      if (a === null || a === undefined) return k.nullsLast ? 1 : -1;
      if (b === null || b === undefined) return k.nullsLast ? -1 : 1;
      const c = a < b ? -1 : 1;
      return k.desc ? -c : c;
    }
    return 0;
  });
}
const pick = (row, select) => (select === '*' ? Object.assign({}, row) : Object.fromEntries(select.split(',').map((c) => c.trim()).filter(Boolean).map((c) => [c, row[c] === undefined ? null : row[c]])));

// Raw image bytes from a body that is either the file itself or multipart/form-data (what supabase-js sends).
function fileFromBody(buf, type) {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(type || '');
  if (!m) return { bytes: buf, mimetype: String(type || '').split(';')[0].trim() };
  const boundary = Buffer.from('--' + (m[1] || m[2]));
  let at = 0;
  while ((at = buf.indexOf(boundary, at)) >= 0) {
    const headEnd = buf.indexOf('\r\n\r\n', at);
    if (headEnd < 0) break;
    const head = buf.slice(at, headEnd).toString('utf8');
    const next = buf.indexOf(boundary, headEnd);
    if (/filename=/i.test(head) && next > 0) {
      const ct = (/content-type:\s*([^\r\n]+)/i.exec(head) || [])[1] || 'application/octet-stream';
      return { bytes: buf.slice(headEnd + 4, next - 2), mimetype: ct.trim() };
    }
    at = headEnd;
  }
  return { bytes: Buffer.alloc(0), mimetype: '' };
}

export function makeSupabase(opts = {}) {
  const origin = opts.origin || 'https://fake.supabase.test';
  const T = { gallery_photos: [], press_items: [], profiles: [], staff_audit: [] };
  Object.assign(T, opts.tables || {});
  const users = Object.assign({}, opts.users || {});
  const files = new Map();       // path -> { bytes, mimetype }
  const signed = new Map();      // token -> path
  const uploads = new Map();     // token -> path
  const log = [];                // every request: 'METHOD /path'

  function role(h) {
    const key = h.apikey || '', bearer = String(h.authorization || '').replace(/^Bearer\s+/i, '');
    if (key === SERVICE_KEY || bearer === SERVICE_KEY) return 'service';
    if (key === ANON_KEY) return 'anon';
    return null;
  }
  // Row level security as written in db/gallery.sql (anon); the server key sees everything.
  function visible(table, r, who) {
    if (who === 'service') return true;
    if (table === 'gallery_photos') return !!(r.published && r.consent_confirmed);
    if (table === 'press_items') return !!r.published;
    return false;
  }
  function checkRow(table, r) {
    if (table === 'gallery_photos') {
      if (r.published && !(r.consent_confirmed && String(r.alt || '').trim())) return { status: 400, body: { code: '23514', message: 'new row violates check constraint "gallery_photos_publish_rules"' } };
      if (!/^photos\/[0-9]{4}\/[0-9a-f-]{36}\.jpg$/.test(r.storage_path || '')) return { status: 400, body: { code: '23514', message: 'storage_path check' } };
      if (!['patrol', 'training', 'community', 'events'].includes(r.album)) return { status: 400, body: { code: '23514', message: 'album check' } };
    }
    if (table === 'press_items' && !/^https?:\/\/[^\s<>"]+$/.test(r.url || '')) return { status: 400, body: { code: '23514', message: 'url check' } };
    return null;
  }
  function unique(table, r, self) {
    const cols = table === 'gallery_photos' ? ['storage_path', 'thumb_path'] : table === 'press_items' ? ['thumbnail_path'] : [];
    for (const c of cols) if (r[c] && T[table].some((x) => x !== self && x[c] === r[c])) return { status: 409, body: { code: '23505', message: 'duplicate key value violates unique constraint' } };
    return null;
  }
  const json = (status, body, headers) => ({ status, headers: Object.assign({ 'content-type': 'application/json' }, headers || {}), body: body === undefined ? '' : JSON.stringify(body) });

  function rest(method, url, h, text) {
    const table = url.pathname.replace('/rest/v1/', '');
    const who = role(h);
    if (!who) return json(401, { message: 'Invalid API key' });
    if (!T[table]) return json(404, { code: 'PGRST205', message: "Could not find the table 'public." + table + "' in the schema cache" });
    if (who === 'anon' && method !== 'GET') return json(401, { code: '42501', message: 'permission denied for table ' + table });
    const q = parseQuery(url.searchParams);
    const ret = /return=representation/.test(h.prefer || '');
    const match = () => T[table].filter((r) => visible(table, r, who) && q.filters.every((f) => f(r)));
    if (method === 'GET') {
      let rows = sortRows(match(), q.order).slice(q.offset);
      if (q.limit !== null) rows = rows.slice(0, q.limit);
      return json(200, rows.map((r) => pick(r, q.select)));
    }
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch (e) { return json(400, { message: 'bad json' }); }
    if (method === 'POST') {
      const list = Array.isArray(body) ? body : [body], made = [];
      for (const b of list) {
        const r = Object.assign((DEFAULTS[table] || (() => ({})))(), b);
        const bad = checkRow(table, r) || unique(table, r, null) || (made.some((m) => m.storage_path && m.storage_path === r.storage_path) ? { status: 409, body: { code: '23505' } } : null);
        if (bad) return json(bad.status, bad.body);
        made.push(r);
      }
      T[table].push(...made);
      return ret ? json(201, made.map((r) => pick(r, q.select))) : json(201);
    }
    if (method === 'PATCH') {
      const rows = match();
      for (const r of rows) {
        const next = Object.assign({}, r, body);
        const bad = checkRow(table, next) || unique(table, next, r);
        if (bad) return json(bad.status, bad.body);
      }
      rows.forEach((r) => Object.assign(r, body));
      return ret ? json(200, rows.map((r) => pick(r, q.select))) : json(204);
    }
    if (method === 'DELETE') {
      const rows = match();
      T[table] = T[table].filter((r) => !rows.includes(r));
      return ret ? json(200, rows.map((r) => pick(r, q.select))) : json(204);
    }
    return json(405, { message: 'method' });
  }

  // May this caller see (and get a link for) the file at `path`?
  function fileVisible(path, who) {
    if (who === 'service') return true;
    return T.gallery_photos.some((p) => p.published && p.consent_confirmed && (p.storage_path === path || p.thumb_path === path)) ||
      T.press_items.some((x) => x.published && x.thumbnail_path === path);
  }

  function storage(method, url, h, raw) {
    const p = url.pathname.replace('/storage/v1/', '');
    const who = role(h);
    let m;
    if (method === 'GET' && (m = /^object\/sign\/gallery\/(.+)$/.exec(p))) {
      const path = decodeURIComponent(m[1]), t = url.searchParams.get('token');
      if (!t || signed.get(t) !== path || !files.has(path)) return json(400, { statusCode: '400', error: 'InvalidSignature', message: 'invalid signature' });
      const f = files.get(path);
      return { status: 200, headers: { 'content-type': f.mimetype, 'cache-control': 'max-age=3600' }, body: f.bytes };
    }
    if (method === 'PUT' && (m = /^object\/upload\/sign\/gallery\/(.+)$/.exec(p))) {
      const path = decodeURIComponent(m[1]), t = url.searchParams.get('token');
      if (!t || uploads.get(t) !== path) return json(400, { statusCode: '400', error: 'InvalidSignature', message: 'invalid signature' });
      const f = fileFromBody(raw, h['content-type']);
      if (!TYPES.includes(f.mimetype)) return json(415, { statusCode: '415', error: 'invalid_mime_type', message: 'mime type ' + f.mimetype + ' is not supported' });
      if (f.bytes.length > MAX_BYTES || !f.bytes.length) return json(413, { statusCode: '413', error: 'Payload too large', message: 'The object exceeded the maximum allowed size' });
      if (files.has(path)) return json(400, { statusCode: '409', error: 'Duplicate', message: 'The resource already exists' });
      files.set(path, { bytes: f.bytes, mimetype: f.mimetype });
      uploads.delete(t);
      return json(200, { Key: 'gallery/' + path });
    }
    if (!who) return json(400, { statusCode: '403', error: 'Unauthorized', message: 'Invalid Compact JWS' });
    if (method === 'POST' && p === 'object/sign/gallery') {
      const b = JSON.parse(raw.toString('utf8') || '{}');
      return json(200, (b.paths || []).map((path) => {
        if (!files.has(path) || !fileVisible(path, who)) return { error: 'Either the object does not exist or you do not have access to it', path, signedURL: null };
        const t = crypto.randomBytes(12).toString('hex'); signed.set(t, path);
        return { error: null, path, signedURL: '/object/sign/gallery/' + path + '?token=' + t };
      }));
    }
    if (method === 'POST' && (m = /^object\/upload\/sign\/gallery\/(.+)$/.exec(p))) {
      if (who !== 'service') return json(400, { statusCode: '403', error: 'Unauthorized', message: 'new row violates row-level security policy' });
      const path = decodeURIComponent(m[1]), t = crypto.randomBytes(12).toString('hex'); uploads.set(t, path);
      return json(200, { url: '/object/upload/sign/gallery/' + path + '?token=' + t });
    }
    if (method === 'POST' && p === 'object/list/gallery') {
      if (who !== 'service') return json(200, []);
      const b = JSON.parse(raw.toString('utf8') || '{}'), prefix = String(b.prefix || '').replace(/\/$/, '');
      const out = [];
      for (const [path, f] of files) {
        const i = path.lastIndexOf('/'), folder = path.slice(0, i), name = path.slice(i + 1);
        if (folder === prefix && name.startsWith(b.search || '')) out.push({ name, id: path, metadata: { size: f.bytes.length, mimetype: f.mimetype } });
      }
      return json(200, out);
    }
    if (method === 'DELETE' && p === 'object/gallery') {
      if (who !== 'service') return json(200, []);
      const b = JSON.parse(raw.toString('utf8') || '{}'), gone = [];
      for (const path of b.prefixes || []) if (files.delete(path)) gone.push({ name: path });
      return json(200, gone);
    }
    return json(400, { statusCode: '404', error: 'not_found', message: 'Bucket not found' });
  }

  // One request. h: lower-cased headers. raw: Buffer of the body.
  function handle(method, href, h, raw) {
    const url = new URL(href, origin);
    log.push(method + ' ' + url.pathname);
    raw = raw || Buffer.alloc(0);
    if (url.pathname === '/auth/v1/user') {
      const t = String(h.authorization || '').replace(/^Bearer\s+/i, '');
      const u = users[t];
      return u ? json(200, u) : json(401, { message: 'invalid JWT' });
    }
    if (url.pathname.startsWith('/rest/v1/')) return rest(method, url, h, raw.toString('utf8'));
    if (url.pathname.startsWith('/storage/v1/')) return storage(method, url, h, raw);
    return json(404, { message: 'not found' });
  }

  // A fetch() for code under test. Only `origin` is answered; anything else is refused loudly.
  async function fetchImpl(input, init = {}) {
    const href = String(input);
    if (!(opts.origins || [origin]).some((o) => href.startsWith(o + '/'))) throw new Error('fake supabase: refused a request to ' + href.slice(0, 60));
    const h = {};
    Object.entries(init.headers || {}).forEach(([k, v]) => { h[k.toLowerCase()] = String(v); });
    let raw = Buffer.alloc(0);
    if (init.body instanceof Uint8Array) raw = Buffer.from(init.body);
    else if (typeof init.body === 'string') raw = Buffer.from(init.body);
    else if (init.body && typeof init.body.arrayBuffer === 'function') raw = Buffer.from(await init.body.arrayBuffer());
    const r = handle(init.method || 'GET', href, h, raw);
    const buf = Buffer.isBuffer(r.body) ? r.body : Buffer.from(r.body || '');
    return { ok: r.status >= 200 && r.status < 300, status: r.status, headers: { get: (k) => r.headers[String(k).toLowerCase()] || null },
      text: async () => buf.toString('utf8'), json: async () => JSON.parse(buf.toString('utf8')), arrayBuffer: async () => buf };
  }

  return { origin, T, users, files, log, handle, fetch: fetchImpl,
    putFile: (path, bytes, mimetype) => files.set(path, { bytes: Buffer.from(bytes), mimetype: mimetype || 'image/jpeg' }) };
}
