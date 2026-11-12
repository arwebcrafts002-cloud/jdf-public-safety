// LIVE, opt-in: runs /api/admin-tools in this process against the real Supabase project, read-only.
//   JDF_ENV_FILE=.env.lane node tests/c/admin-live.mjs
// Creates one temporary staff account and one member account, calls only read actions, prints status codes
// and row COUNTS (never row contents), then deletes both accounts. Sends no email (no email key is set).
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const env = {};
for (const raw of fs.readFileSync(process.env.JDF_ENV_FILE || '.env.lane', 'utf8').split(/\r?\n/)) {
  const l = raw.trim(), i = l.indexOf('=');
  if (l && !l.startsWith('#') && i > 0) env[l.slice(0, i).trim()] = l.slice(i + 1).trim();
}
if (!env.SUPABASE_URL || !env.SUPABASE_SECRET_KEY || !env.SUPABASE_PUBLISHABLE_KEY) { console.error('JDF_ENV_FILE must point at the lane env file'); process.exit(1); }
for (const k of ['RESEND_API_KEY', 'EMAIL_FROM', 'STAFF_NOTIFY_TO', 'CRON_SECRET']) delete process.env[k];
process.env.SUPABASE_URL = env.SUPABASE_URL;
process.env.SUPABASE_SERVICE_ROLE_KEY = env.SUPABASE_SECRET_KEY;
const handler = require('../../api/admin-tools.js');

const tag = 'zz-live-' + Date.now();
let pass = 0, fail = 0;
const check = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (extra ? '   ' + extra : '')); };
const sb = async (path, o = {}) => {
  const r = await fetch(env.SUPABASE_URL + path, { method: o.method || 'GET', headers: Object.assign({ apikey: o.key || env.SUPABASE_SECRET_KEY, 'Content-Type': 'application/json' }, o.prefer ? { Prefer: o.prefer } : {}), body: o.body ? JSON.stringify(o.body) : undefined });
  const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { /* */ }
  return { status: r.status, json: j };
};
async function call(token, body) {
  const res = { statusCode: 200, headers: {}, body: null, setHeader(k, v) { this.headers[k.toLowerCase()] = v; return this; }, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; }, send(b) { this.body = b; return this; } };
  await handler({ method: 'POST', headers: token ? { authorization: 'Bearer ' + token } : {}, body }, res);
  return res;
}
const users = [];
async function makeUser(label, role) {
  const email = tag + '-' + label + '@example.com', password = 'Live-' + Math.random().toString(36).slice(2) + 'Aa1!';
  const c = await sb('/auth/v1/admin/users', { method: 'POST', body: { email, password, email_confirm: true, user_metadata: { full_name: 'Live ' + label } } });
  if (!c.json || !c.json.id) throw new Error('create ' + label + ' HTTP ' + c.status);
  users.push(c.json.id);
  await sb('/rest/v1/profiles?id=eq.' + c.json.id, { method: 'PATCH', prefer: 'return=minimal', body: role ? { role, status: 'approved' } : { status: 'approved' } });
  const login = await sb('/auth/v1/token?grant_type=password', { method: 'POST', key: env.SUPABASE_PUBLISHABLE_KEY, body: { email, password } });
  if (!login.json || !login.json.access_token) throw new Error('login ' + label + ' HTTP ' + login.status);
  return login.json.access_token;
}

try {
  const staff = await makeUser('staff', 'staff');
  const member = await makeUser('member');
  check('no token is refused', (await call(null, { action: 'me' })).statusCode === 401);
  check('a made-up token is refused', (await call('not-a-real-token', { action: 'me' })).statusCode === 401);
  check('a real member token is refused (403)', (await call(member, { action: 'donations.list' })).statusCode === 403);
  const me = await call(staff, { action: 'me' });
  check('a real staff token is accepted', me.statusCode === 200 && me.body.ok, 'HTTP ' + me.statusCode);
  console.log('      reveal_hours from the database: ' + me.body.reveal_hours + ' (null until db/training.sql is re-applied)');

  const read = async (name, body, test) => {
    const r = await call(staff, body);
    const ok = test(r);
    const n = r.body && typeof r.body === 'object' ? ['total', 'rows', 'members', 'sessions', 'tracks'].filter((k) => k in r.body).map((k) => k + '=' + (Array.isArray(r.body[k]) ? r.body[k].length : r.body[k])).join(' ') : '';
    check(name, ok, 'HTTP ' + r.statusCode + (r.body && r.body.error ? ' ' + r.body.error + (r.body.column ? ' (' + r.body.column + ')' : '') : '') + (n ? '  ' + n : ''));
    return r;
  };
  await read('tracks.list', { action: 'tracks.list' }, (r) => r.statusCode === 200 && r.body.tracks.length >= 5);
  const mem = await read('members.list (profiles + notes + Supabase Auth admin list)', { action: 'members.list', q: tag }, (r) => r.statusCode === 200 && r.body.members.length === 2);
  if (mem.body && mem.body.members) check('members.list knows the test accounts confirmed their email', mem.body.members.every((m) => m.email_confirmed));
  await read('donations.list (real columns, totals)', { action: 'donations.list' }, (r) => r.statusCode === 200 && typeof r.body.totals.net_cents === 'number');
  await read('donors.list', { action: 'donors.list' }, (r) => r.statusCode === 200);
  await read('subscribers.list', { action: 'subscribers.list', status: 'all' }, (r) => r.statusCode === 200);
  await read('reports.list', { action: 'reports.list', status: 'all' }, (r) => r.statusCode === 200);
  await read('messages.list contact', { action: 'messages.list', kind: 'contact' }, (r) => r.statusCode === 200);
  await read('messages.list help widget', { action: 'messages.list', kind: 'widget' }, (r) => r.statusCode === 200);
  const csv = await call(staff, { action: 'subscribers.list', status: 'all', format: 'csv' });
  check('CSV export answers with a CSV file', csv.statusCode === 200 && /^text\/csv/.test(csv.headers['content-type'] || '') && String(csv.body).startsWith('﻿Email,'));
  const s = await read('settings.get (lane A tables)', { action: 'settings.get' }, (r) => r.statusCode === 200);
  if (s.body && s.body.funds) {
    console.log('      funds: ' + (s.body.funds.missing ? 'table missing' : s.body.funds.rows.length + ' rows, columns ' + JSON.stringify(s.body.funds.cols)));
    console.log('      levels: ' + (s.body.levels.missing ? 'table missing' : s.body.levels.rows.length + ' rows, columns ' + JSON.stringify(s.body.levels.cols)));
    console.log('      settings: ' + (s.body.settings.missing ? 'table missing' : 'columns ' + JSON.stringify(s.body.settings.cols) + (s.body.settings.cols.url ? '' : '  (hosted link column not added yet: db/admin.sql)')));
  }
  const sess = await call(staff, { action: 'sessions.list', scope: 'all' });
  if (sess.statusCode === 200) check('sessions.list', true, 'sessions=' + sess.body.sessions.length);
  else console.log('INFO  sessions.list answers HTTP ' + sess.statusCode + ' ' + (sess.body && sess.body.error) + ' (' + (sess.body && sess.body.column) + '): expected until db/training.sql is re-applied');
} catch (e) {
  fail++; console.log('ERROR ' + e.message);
} finally {
  for (const id of users) await sb('/auth/v1/admin/users/' + id, { method: 'DELETE' });
  await sb('/rest/v1/staff_audit?actor_id=in.(' + users.join(',') + ')', { method: 'DELETE', prefer: 'return=minimal' }).catch(() => {});
  const left = await sb('/rest/v1/profiles?select=id&email=like.' + tag + '*');
  console.log('\ncleanup: test profiles left = ' + (left.json ? left.json.length : '?'));
  console.log(pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
}
