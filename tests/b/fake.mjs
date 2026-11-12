// In-memory stand-in for Supabase REST + Resend, installed as global fetch. Test use only.
export function install() {
  const db = { subscribers: [], email_sends: [], email_campaigns: [], email_templates: [] };
  const calls = { resend: [], resendBatch: [] };
  const users = { 'staff-token': { id: '11111111-1111-1111-1111-111111111111', email: 'staff@example.org', email_confirmed_at: 'x', staff: true },
                  'member-token': { id: '22222222-2222-2222-2222-222222222222', email: 'member@example.org', email_confirmed_at: 'x', staff: false } };
  let uid = 1;
  const newId = () => '00000000-0000-4000-8000-' + String(uid++).padStart(12, '0');
  const match = (row, key, cond) => {
    const [op, ...rest] = cond.split('.'); const val = rest.join('.');
    const v = row[key];
    if (op === 'eq') return String(v) === val;
    if (op === 'neq') return String(v) !== val;
    if (op === 'is') return val === 'null' ? v == null : v != null;
    if (op === 'gt') return String(v) > val;
    if (op === 'lt') return v != null && String(v) < val;
    if (op === 'lte') return v != null && String(v) <= val;
    if (op === 'in') return val.replace(/^\(|\)$/g, '').split(',').includes(String(v));
    return true;
  };
  const filter = (rows, params) => {
    let out = rows;
    for (const [k, c] of params) {
      if (['select', 'order', 'limit', 'or', 'on_conflict'].includes(k)) continue;
      out = out.filter((r) => match(r, k, c));
    }
    return out;
  };
  const real = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    url = String(url);
    const json = (status, data, headers = {}) => new Response(data === undefined ? '' : JSON.stringify(data), { status, headers });
    if (url.startsWith('https://api.resend.com')) {
      const body = JSON.parse(opts.body);
      const rec = { url, headers: opts.headers, body };
      if (url.endsWith('/emails/batch')) { calls.resendBatch.push(rec); return json(200, { data: body.map(() => ({ id: 're_' + newId() })) }); }
      calls.resend.push(rec);
      if (globalThis.__resendFail) return json(422, { message: 'bad' });
      return json(200, { id: 're_' + newId() });
    }
    if (!url.startsWith('https://fake.supabase.co')) throw new Error('unexpected fetch ' + url);
    const u = new URL(url);
    const bearer = (opts.headers.Authorization || '').replace('Bearer ', '');
    if (u.pathname === '/auth/v1/user') { const x = users[bearer]; return x ? json(200, x) : json(401, {}); }
    if (u.pathname === '/rest/v1/rpc/is_staff') { const x = users[bearer]; return json(200, !!(x && x.staff)); }
    const table = u.pathname.replace('/rest/v1/', '');
    if (!db[table]) return json(404, {});
    const params = [...u.searchParams.entries()];
    const method = opts.method || 'GET';
    if (method === 'GET') {
      let rows = filter(db[table], params);
      const order = u.searchParams.get('order'); if (order) { const [c, d] = order.split('.'); rows = [...rows].sort((a, b) => (a[c] > b[c] ? 1 : -1) * (d === 'desc' ? -1 : 1)); }
      const total = rows.length;
      const lim = u.searchParams.get('limit'); if (lim) rows = rows.slice(0, Number(lim));
      return json(200, rows, { 'content-range': '0-' + Math.max(0, rows.length - 1) + '/' + total });
    }
    if (method === 'POST') {
      const body = JSON.parse(opts.body); const list = Array.isArray(body) ? body : [body]; const ins = [];
      for (const r of list) {
        const row = Object.assign({ id: newId(), created_at: new Date().toISOString() }, r);
        if (table === 'subscribers') {
          if (db.subscribers.some((x) => x.email === row.email)) { if (String(opts.headers.Prefer).includes('ignore-duplicates')) continue; return json(409, {}); }
          row.status = row.status || 'pending'; row.unsubscribe_token = row.unsubscribe_token || String(uid++).padStart(48, '0'); row.unsubscribed_at = null; row.confirmed_at = null;
        }
        if (table === 'email_sends' && row.campaign_id && row.status === 'sent' && db.email_sends.some((x) => x.campaign_id === row.campaign_id && x.subscriber_id === row.subscriber_id && x.status === 'sent')) {
          if (String(opts.headers.Prefer).includes('ignore-duplicates')) continue; return json(409, {});
        }
        if (table === 'email_campaigns') Object.assign(row, { status: 'draft', merge: {}, sent_count: 0, failed_count: 0, lock_until: null }, r);
        db[table].push(row); ins.push(row);
      }
      return json(201, String(opts.headers.Prefer).includes('representation') ? ins : undefined);
    }
    if (method === 'PATCH' || method === 'DELETE') {
      const rows = filter(db[table], params).filter((r) => {
        const or = u.searchParams.get('or'); if (!or) return true;
        const m = /lock_until\.is\.null,lock_until\.lt\.(.+)\)$/.exec(or); return !m || r.lock_until == null || r.lock_until < m[1];
      });
      if (method === 'PATCH') for (const r of rows) Object.assign(r, JSON.parse(opts.body));
      else db[table] = db[table].filter((r) => !rows.includes(r));
      return json(200, String(opts.headers.Prefer).includes('representation') ? rows : undefined);
    }
    return json(400, {});
  };
  return { db, calls, restore: () => { globalThis.fetch = real; } };
}
export function mockRes() {
  const r = { code: 200, headers: {}, body: undefined, setHeader(k, v) { r.headers[k] = v; }, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; }, send(b) { r.body = b; return r; } };
  return r;
}
export const env = (extra = {}) => {
  Object.assign(process.env, { SUPABASE_URL: 'https://fake.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_fake', RESEND_API_KEY: 're_fake', EMAIL_FROM: 'JDF <news@lajdf.com>', MAILING_ADDRESS: '1 Test Way, Los Angeles, CA 90035', CRON_SECRET: 'cron-secret-0123456789' }, extra);
};
