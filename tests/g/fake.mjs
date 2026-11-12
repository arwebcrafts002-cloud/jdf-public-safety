// A small in-memory stand-in for the Supabase REST API, enough for the lane G tests.
// Understands select filters eq, neq, in, is.null, not.is.null, gte, lte, or=(...), order, limit; POST (single or array,
// on_conflict, ignore/merge duplicates), PATCH and DELETE; rpc handlers are supplied by the test.
// The real SQL (db/crm.sql, db/founders.sql) cannot run here: it is reviewed, and checked live where the tables exist.
import { createRequire } from 'node:module';
export const require = createRequire(import.meta.url);

const clone = (x) => JSON.parse(JSON.stringify(x));
let seq = 0;
export const uuid = () => '00000000-0000-4000-8000-' + (++seq).toString(16).padStart(12, '0');

function splitTop(s) {            // split on commas that are not inside parentheses or quotes
  const out = []; let depth = 0, q = false, cur = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\' && q) { cur += c + s[++i]; continue; }
    if (c === '"') q = !q;
    if (!q && c === '(') depth++;
    if (!q && c === ')') depth--;
    if (!q && depth === 0 && c === ',') { out.push(cur); cur = ''; } else cur += c;
  }
  if (cur) out.push(cur);
  return out;
}
const unquote = (v) => (v.startsWith('"') ? v.slice(1, -1).replace(/\\(["\\])/g, '$1') : v);
const list = (arg) => splitTop(arg.replace(/^\(|\)$/g, '')).map(unquote);

function test(row, col, cond) {
  const val = row[col];
  if (cond === 'is.null') return val === null || val === undefined;
  if (cond === 'not.is.null') return !(val === null || val === undefined);
  const dot = cond.indexOf('.');
  const op = cond.slice(0, dot), arg = cond.slice(dot + 1);
  if (op === 'eq') return String(val) === arg;
  if (op === 'neq') return String(val) !== arg;
  if (op === 'in') return list(arg).includes(String(val));
  if (op === 'ilike') return new RegExp('^' + unquote(arg).split(/[%*]/).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/_/g, '.')).join('.*') + '$', 'i').test(String(val == null ? '' : val));
  if (op === 'gte') return String(val) >= arg;
  if (op === 'lte') return String(val) <= arg;
  throw new Error('fake: unsupported ' + col + '=' + cond);
}

export function makeDb(seed = {}, { rpcs = {}, unique = {}, missing = {} } = {}) {
  const t = clone(seed);
  const uniq = Object.assign({ donations: ['square_payment_id'], donors: ['email'], subscriptions: ['square_subscription_id'], people_tags: ['email+tag'], people_notes: ['email'] }, unique);
  const log = [];
  const users = {};   // token -> auth user

  function filter(table, qs) {
    let rows = (t[table] || []).slice();
    const p = new URLSearchParams(qs);
    for (const [k, v] of p) {
      if (['select', 'order', 'limit', 'offset', 'on_conflict'].includes(k)) continue;
      if (k === 'or') {
        const conds = splitTop(v.replace(/^\(|\)$/g, '')).map((c) => { const d = c.indexOf('.'); return [c.slice(0, d), c.slice(d + 1)]; });
        rows = rows.filter((r) => conds.some(([col, cond]) => test(r, col, cond)));
      } else rows = rows.filter((r) => test(r, k, v));
    }
    const order = p.get('order');
    if (order) { const [col, dir] = order.split('.'); rows.sort((a, b) => (a[col] < b[col] ? -1 : a[col] > b[col] ? 1 : 0) * (dir === 'desc' ? -1 : 1)); }
    if (p.get('limit')) rows = rows.slice(Number(p.get('offset') || 0), Number(p.get('offset') || 0) + Number(p.get('limit')));
    return rows;
  }
  const keyOf = (table, row) => (uniq[table] || []).map((c) => c.split('+').map((x) => row[x]).join('|'));
  function conflict(table, row) {
    const ks = keyOf(table, row);
    return (t[table] || []).find((r) => keyOf(table, r).some((k, i) => k !== '' && k === ks[i] && !k.split('|').includes('undefined')));
  }

  async function rest(path, o = {}) {
    const method = o.method || 'GET';
    log.push({ method, path, body: o.body === undefined ? undefined : clone(o.body) });
    if (path.startsWith('rpc/')) {
      const f = rpcs[path.slice(4)];
      if (!f) throw Object.assign(new Error('rpc'), { code: 'PGRST202', status: 404 });
      return f(o.body || {}, t);
    }
    const [table, qs = ''] = path.split('?');
    if (!t[table] || (missing[table] === true)) throw Object.assign(new Error('missing table'), { code: 'PGRST205', status: 404, object: table });
    const sel = new URLSearchParams(qs).get('select') || '';
    for (const col of missing[table] || []) if (Array.isArray(missing[table]) && sel.split(',').includes(col)) throw Object.assign(new Error('missing column'), { code: '42703', status: 400, object: col });
    const prefer = o.prefer || '';
    if (method === 'GET') {
      const cols = sel && sel !== '*' && !sel.includes('(') ? sel.split(',') : null;   // plain column lists are projected, like PostgREST
      return clone(filter(table, qs)).map((r) => {
        if (table === 'registrations') r.training_sessions = clone((t.training_sessions || []).find((s) => s.id === r.session_id) || null);
        return cols ? Object.fromEntries(cols.filter((c) => c in r).map((c) => [c, r[c]])) : r;
      });
    }
    if (method === 'POST') {
      const bodies = Array.isArray(o.body) ? o.body : [o.body];
      const out = [];
      for (const b of bodies) {
        const row = Object.assign({ id: uuid() }, clone(b));
        const hit = conflict(table, row);
        if (hit) {
          if (prefer.includes('ignore-duplicates')) continue;
          if (prefer.includes('merge-duplicates')) { Object.assign(hit, clone(b)); out.push(clone(hit)); continue; }
          throw Object.assign(new Error('dup'), { code: '23505', status: 409 });
        }
        t[table].push(row); out.push(clone(row));
      }
      return prefer.includes('return=minimal') ? null : out;
    }
    if (method === 'PATCH') { const rows = filter(table, qs); rows.forEach((r) => Object.assign(r, clone(o.body))); return prefer.includes('return=minimal') ? null : clone(rows); }
    if (method === 'DELETE') { const gone = new Set(filter(table, qs)); t[table] = t[table].filter((r) => !gone.has(r)); return null; }
    throw new Error('fake: method ' + method);
  }
  async function restAll(path) { return rest(path); }
  async function authUser(token) { return users[token] || null; }
  return { rest, restAll, authUser, authAdmin: async () => null, authUsers: async () => [], t, log, users };
}

export function mockRes() {
  return { code: 200, body: null, headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; }, send(b) { this.body = b; return this; } };
}
export function setEnv(extra = {}) {
  for (const k of ['SQUARE_ACCESS_TOKEN', 'SQUARE_ENVIRONMENT', 'SQUARE_API_VERSION', 'SQUARE_LOCATION_ID', 'STAFF_NOTIFY_TO', 'RECEIPT_TAX_STATEMENT']) delete process.env[k];
  Object.assign(process.env, { SUPABASE_URL: 'https://fake-db.test', SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_fake' }, extra);
}
export const req = (body, token = 'Bearer t') => ({ method: 'POST', headers: { authorization: token }, body });
