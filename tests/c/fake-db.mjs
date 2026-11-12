// A tiny in-memory stand-in for the Supabase REST API, just enough for the lane C tests.
// It understands the filters the server code uses (eq, neq, is.null, not.is.null, in, gt, gte, lt, lte),
// attaches the embedded rows the code selects, and computes reveal_at the way db/training.sql does.
// It does NOT run the SQL triggers (waitlist promotion etc.); tools/portal-rls-test.mjs tests those live.

export const REVEAL_HOURS = 24; // stands in for address_reveal_hours() in db/training.sql

const clone = (x) => JSON.parse(JSON.stringify(x));
let seq = 0;
export const uuid = () => {
  seq++;
  const h = seq.toString(16).padStart(12, '0');
  return '00000000-0000-4000-8000-' + h;
};

function parseQuery(path) {
  const [table, qs = ''] = path.split('?');
  const filters = [];
  for (const part of qs.split('&').filter(Boolean)) {
    const i = part.indexOf('=');
    const k = decodeURIComponent(part.slice(0, i)), v = decodeURIComponent(part.slice(i + 1));
    if (['select', 'order', 'limit', 'offset', 'on_conflict'].includes(k)) continue;
    filters.push([k, v]);
  }
  return { table, filters, onConflict: (/on_conflict=([a-z_]+)/.exec(qs) || [])[1] };
}

const asTime = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v) ? new Date(v).getTime() : v);
function test(row, [k, v]) {
  const val = row[k];
  if (v === 'is.null') return val === null || val === undefined;
  if (v === 'not.is.null') return !(val === null || val === undefined);
  const dot = v.indexOf('.');
  const op = v.slice(0, dot), arg = v.slice(dot + 1);
  if (op === 'eq') return String(val) === arg;
  if (op === 'neq') return String(val) !== arg;
  if (op === 'in') return arg.replace(/^\(|\)$/g, '').split(',').includes(String(val));
  const a = asTime(val), b = asTime(arg);
  if (op === 'gt') return a > b;
  if (op === 'gte') return a >= b;
  if (op === 'lt') return a < b;
  if (op === 'lte') return a <= b;
  throw new Error('fake-db: unsupported filter ' + k + '=' + v);
}

// `missingColumns` ({ table: ['col'] }) makes a select of that column fail the way PostgREST does (42703),
// to test the code that copes with another lane's SQL not being applied yet.
export function makeFakeDb(seed = {}, missingColumns = {}) {
  const t = Object.assign({ training_tracks: [], training_sessions: [], session_locations: [], registrations: [], profiles: [], profile_notes: [], staff_audit: [] }, clone(seed));
  const users = {}; // token -> auth user
  const authUsersList = [];
  const log = [];

  function embed(table, row) {
    const r = clone(row);
    if (table === 'training_sessions') {
      r.training_tracks = clone(t.training_tracks.find((x) => x.id === row.track_id) || null);
      r.session_locations = clone(t.session_locations.find((x) => x.session_id === row.id) || null);
      r.reveal_at = new Date(new Date(row.starts_at).getTime() - REVEAL_HOURS * 3600e3).toISOString();
      r.registrations = t.registrations.filter((x) => x.session_id === row.id).map((x) => embed('registrations', x));
    }
    if (table === 'registrations') {
      r.profiles = clone(t.profiles.find((p) => p.id === row.user_id) || null);
      const s = t.training_sessions.find((x) => x.id === row.session_id);
      r.training_sessions = s ? { starts_at: s.starts_at, status: s.status } : null;
    }
    if (table === 'profiles') r.profile_notes = clone(t.profile_notes.find((n) => n.profile_id === row.id) || null);
    if (table === 'donations') r.donors = clone((t.donors || []).find((d) => d.id === row.donor_id) || null);
    return r;
  }

  async function rest(path, o = {}) {
    const method = o.method || 'GET';
    log.push({ method, path, body: o.body === undefined ? undefined : clone(o.body) });
    if (path.startsWith('rpc/')) {
      if (path === 'rpc/address_reveal_hours') return REVEAL_HOURS;
      throw Object.assign(new Error('rpc'), { code: 'PGRST202', status: 404 });
    }
    const { table, filters, onConflict } = parseQuery(path);
    if (!t[table]) throw Object.assign(new Error('missing'), { code: 'PGRST205', status: 404, object: table });
    const match = (row) => filters.every((f) => test(row, f));
    if (method === 'GET') {
      const sel = (/[?&]select=([^&]*)/.exec(path) || [])[1] || '';
      const gone = (missingColumns[table] || []).find((c) => new RegExp('(^|,)' + c + '(,|$|\\()').test(decodeURIComponent(sel)));
      if (gone) throw Object.assign(new Error('db 400 42703'), { code: '42703', status: 400, object: gone });
      return t[table].filter(match).map((r) => embed(table, r));
    }
    if (method === 'PATCH') {
      const hit = t[table].filter(match);
      for (const r of hit) Object.assign(r, clone(o.body));
      if (table === 'training_sessions') for (const r of hit) r.updated_at = new Date(Date.now() + log.length).toISOString();
      return /representation/.test(o.prefer || '') ? hit.map((r) => embed(table, r)) : null;
    }
    if (method === 'POST') {
      const rows = Array.isArray(o.body) ? o.body : [o.body];
      const out = [];
      for (const b of rows) {
        const key = onConflict && b[onConflict] !== undefined ? t[table].find((x) => x[onConflict] === b[onConflict]) : null;
        if (key) { Object.assign(key, clone(b)); out.push(key); continue; }
        const row = Object.assign({ id: uuid(), created_at: new Date().toISOString(), updated_at: new Date().toISOString() }, clone(b));
        t[table].push(row); out.push(row);
      }
      return /representation/.test(o.prefer || '') ? out.map((r) => embed(table, r)) : null;
    }
    if (method === 'DELETE') { t[table] = t[table].filter((r) => !match(r)); return null; }
    throw new Error('fake-db: method ' + method);
  }

  return {
    tables: t, log, users,
    addUser(token, user) { users[token] = user; authUsersList.push(user); },
    rest,
    restAll: (path) => rest(path),
    authUser: async (token) => users[token] || null,
    authAdmin: async (path) => {
      const id = path.replace(/^users\//, '');
      return authUsersList.find((u) => u.id === id) || null;
    },
    authUsers: async () => authUsersList.slice(),
  };
}

// Captures every email the code tries to send. `fail` makes chosen templates fail.
export function makeSender(fail = []) {
  const sent = [];
  const fn = async (args) => {
    sent.push(clone(args));
    if (fail.includes(args.template)) return { ok: false, error: 'test_failure' };
    return { ok: true, id: 'test-' + sent.length };
  };
  fn.sent = sent;
  return fn;
}

// Minimal Vercel-style response object.
export function makeRes() {
  const res = { statusCode: 200, headers: {}, body: undefined };
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; return res; };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  res.send = (b) => { res.body = b; return res; };
  return res;
}
