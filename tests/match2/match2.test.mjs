// Lane match2: the Square sync matches donors like a new gift does, "Gave with another email? Link it", and the staff
// alternate-email list. Offline: fake Square, fake database, fake mail. Run: node --test tests/match2/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { require, makeDb, mockRes, setEnv, req } from '../g/fake.mjs';

const sync = require('../../api/admin-square-sync.js');
const giving = require('../../api/donor-giving.js');
const people = require('../../api/admin-people.js');
const LE = require('../../api/_lib/link-email.js');
const L = sync.lib;

/* ------------------------------------------------------------------ shared fakes */
// The fake database cannot read array-contains (cs.) or gt.; answer those here, like tests/dedupe does.
function withExtras(db) {
  const orig = db.rest;
  db.rest = async (p, o = {}) => {
    if (p.includes('alternate_emails=cs.')) {
      const want = decodeURIComponent(p.split('alternate_emails=cs.')[1].split('&')[0]).replace(/^\{"|"\}$/g, '');
      db.log.push({ method: 'GET', path: p });
      return JSON.parse(JSON.stringify(db.t.donors.filter((d) => (d.alternate_emails || []).includes(want))));
    }
    const m = /&expires_at=gt\.([^&]+)/.exec(p);
    if (m) {
      const id = /id=eq\.([^&]+)/.exec(p)[1];
      const row = db.t.link_email_tokens.find((r) => r.id === decodeURIComponent(id));
      if (!row || row.used_at || row.expires_at <= decodeURIComponent(m[1])) return [];
      return orig(p.replace(m[0], ''), o);
    }
    return orig(p, o);
  };
  return db;
}
const mergeRpcs = (calls) => ({
  merge_donors: (b, t) => {
    calls.push(['merge_donors', b]);
    const k = t.donors.find((d) => d.id === b.p_keep), d = t.donors.find((x) => x.id === b.p_drop);
    t.donations.forEach((g) => { if (g.donor_id === d.id) g.donor_id = k.id; });
    k.alternate_emails = Array.from(new Set((k.alternate_emails || []).concat(d.alternate_emails || [], [d.email])));
    t.donors.splice(t.donors.indexOf(d), 1);
    return { keep: k.id, drop: d.id, moved: {} };
  },
  merge_people: (b) => { calls.push(['merge_people', b]); return b.p_into; },
  person_key: (b) => b.p,
});

/* ------------------------------------------------------------------ 1. Square sync */
function fakeSquare({ payments = [], customers = {}, subscriptions = [] } = {}) {
  const fetchFn = async (url, init) => {
    const u = new URL(url), method = init.method;
    const ok = (json) => ({ ok: true, status: 200, json: async () => json });
    if (u.pathname === '/v2/payments') {
      const b = u.searchParams.get('begin_time'), e = u.searchParams.get('end_time');
      return ok({ payments: payments.filter((p) => p.created_at >= b && p.created_at < e) });
    }
    let m;
    if ((m = /^\/v2\/customers\/(.+)$/.exec(u.pathname))) return customers[m[1]] ? ok({ customer: customers[m[1]] }) : { ok: false, status: 404, json: async () => ({}) };
    if (u.pathname === '/v2/subscriptions/search' && method === 'POST') return ok({ subscriptions });
    return { ok: false, status: 404, json: async () => ({}) };
  };
  return L.squareReader({ token: 'tok', environment: 'sandbox', version: '2026-01-01', fetchFn });
}
const pay = (id, extra = {}) => Object.assign({ id, status: 'COMPLETED', amount_money: { amount: 3600, currency: 'USD' }, buyer_email_address: 'new@example.org', created_at: '2024-05-05T10:00:00Z', order_id: 'O' + id, customer_id: 'C1' }, extra);
const opts = (o = {}) => Object.assign({ since: '2024-01-01', until: '2025-01-01', write: true, budgetMs: 60000, now: new Date('2026-11-12T00:00:00Z') }, o);
const A = '11111111-1111-4111-8111-111111111111';
const syncDb = () => withExtras(makeDb({
  donors: [{ id: A, email: 'dana@example.org', first_name: 'Dana', last_name: 'Cohen', phone: '(310) 555-0142', alternate_emails: ['old@example.net'], square_customer_id: 'SQ-DANA' }],
  donations: [], subscriptions: [], funds: [], staff_audit: [],
}));

test('sync: an address a staff merge folded into a donor does not make a second donor', async () => {
  const db = syncDb();
  const square = fakeSquare({ payments: [pay('P1', { buyer_email_address: 'Old@Example.net', customer_id: undefined })] });
  const out = await L.runImport({ square, db, options: opts() });
  assert.equal(out.counts.donors_created, 0);
  assert.equal(db.t.donors.length, 1, 'no new person');
  assert.equal(db.t.donations[0].donor_id, A, 'the gift joins the merged person');
});

test('sync: the Square customer id matches even when the email is new', async () => {
  const db = syncDb();
  const square = fakeSquare({ payments: [pay('P1', { buyer_email_address: 'work@example.com', customer_id: 'SQ-DANA' })], customers: { 'SQ-DANA': { id: 'SQ-DANA', given_name: 'D.', family_name: 'C.' } } });
  await L.runImport({ square, db, options: opts() });
  assert.equal(db.t.donors.length, 1);
  assert.equal(db.t.donations[0].donor_id, A);
  assert.equal(db.t.donors[0].first_name, 'Dana', 'an existing name is never overwritten');
});

test('sync: phone plus the same full name matches; a phone alone does not', async () => {
  const db = syncDb();
  const square = fakeSquare({
    payments: [pay('P1', { buyer_email_address: 'dc@example.com', customer_id: 'C-A', created_at: '2024-05-05T10:00:00Z' }), pay('P2', { buyer_email_address: 'other@example.com', customer_id: 'C-B', created_at: '2024-06-05T10:00:00Z' })],
    customers: {
      'C-A': { id: 'C-A', given_name: 'dana', family_name: 'COHEN', phone_number: '+1 310-555-0142' },
      'C-B': { id: 'C-B', given_name: 'Someone', family_name: 'Else', phone_number: '310 555 0142' },
    },
  });
  const out = await L.runImport({ square, db, options: opts() });
  assert.equal(out.counts.donors_created, 1, 'only the stranger is created');
  assert.equal(db.t.donations.find((g) => g.square_payment_id === 'P1').donor_id, A);
  const stranger = db.t.donors.find((d) => d.email === 'other@example.com');
  assert.ok(stranger && db.t.donations.find((g) => g.square_payment_id === 'P2').donor_id === stranger.id);
});

test('sync: a dry run counts the same and writes nothing; two addresses of one new customer are one new person', async () => {
  const db = syncDb();
  const square = fakeSquare({ payments: [pay('P1', { buyer_email_address: 'old@example.net', customer_id: undefined }), pay('P2', { buyer_email_address: 'n1@example.org', customer_id: 'C-N', created_at: '2024-06-01T00:00:00Z' }), pay('P3', { buyer_email_address: 'n2@example.org', customer_id: 'C-N', created_at: '2024-07-01T00:00:00Z' })] });
  const snap = JSON.stringify(db.t);
  const dry = await L.runImport({ square, db, options: opts({ write: false }) });
  assert.equal(JSON.stringify(db.t), snap, 'nothing written');
  assert.equal(dry.counts.donors_created, 1);
  const real = await L.runImport({ square, db, options: opts() });
  assert.equal(real.counts.donors_created, 1);
  assert.equal(db.t.donors.length, 2);
  const newId = db.t.donors.find((d) => d.email === 'n1@example.org').id;
  assert.deepEqual(db.t.donations.filter((g) => g.square_payment_id !== 'P1').map((g) => g.donor_id), [newId, newId]);
});

test('sync: a monthly gift found by a merged address links to the merged donor', async () => {
  const db = syncDb();
  const square = fakeSquare({
    subscriptions: [{ id: 'SUB1', customer_id: 'C-X', status: 'ACTIVE', price_override_money: { amount: 3600, currency: 'USD' }, invoice_ids: [] }],
    customers: { 'C-X': { id: 'C-X', email_address: 'old@example.net' } },
  });
  await L.runImport({ square, db, options: opts({ state: { phase: 'subscriptions', from: '2024-01-01', cursor: null } }) });
  assert.equal(db.t.subscriptions.length, 1);
  assert.equal(db.t.subscriptions[0].donor_id, A);
});

test('square-import tool shares the same code (no exact-email create left)', () => {
  assert.match(fs.readFileSync('tools/square-import.mjs', 'utf8'), /admin-square-sync\.js/);
  const src = fs.readFileSync('api/admin-square-sync.js', 'utf8');
  assert.match(src, /donor-match\.js/);
  assert.doesNotMatch(src, /donors\?select=id&email=eq\./, 'no exact-email-only lookup remains');
});

/* ------------------------------------------------------------------ 2. link another email */
const ME = 'tok-dana', STRANGER = 'tok-zed', UNCONF = 'tok-new';
const DANA = '00000000-0000-4000-8000-0000000000d1', ZED = '00000000-0000-4000-8000-0000000000d2';
const NOW = new Date('2026-11-19T12:00:00Z');
function world(extra = {}) {
  const calls = [];
  const db = withExtras(makeDb(Object.assign({
    donors: [
      { id: 'd1', email: 'dana@example.org', first_name: 'Dana', last_name: 'Cohen', alternate_emails: [] },
      { id: 'd9', email: 'other@example.com', first_name: 'D', last_name: 'C', alternate_emails: [] },
    ],
    donations: [{ id: 'g9', donor_id: 'd9', donor_email: 'other@example.com', amount_cents: 5000, status: 'completed' }],
    profiles: [{ id: DANA, full_name: 'Dana Cohen' }],
    link_email_tokens: [], staff_audit: [], people_merges: [],
  }, extra), { rpcs: mergeRpcs(calls) }));
  db.users[ME] = { id: DANA, email: 'Dana@Example.org', email_confirmed_at: '2026-01-01T00:00:00Z' };
  db.users[STRANGER] = { id: ZED, email: 'zed@example.org', email_confirmed_at: '2026-01-01T00:00:00Z' };
  db.users[UNCONF] = { id: '00000000-0000-4000-8000-0000000000d3', email: 'dana@example.org', email_confirmed_at: null };
  db.calls = calls;
  return db;
}
function mail() { const sent = []; return { sent, send: async (m) => { sent.push(m); return { ok: true, id: 'e' + sent.length }; } }; }
let clock = NOW;
const post = async (db, token, body, extra = {}) => { setEnv(); const res = mockRes(); await giving(req(body, 'Bearer ' + token), res, { ctx: Object.assign({ db, now: () => clock }, extra) }); return res; };
const tokenOf = (m) => /link_email=([0-9a-f]{64})/.exec(m.data.confirm_url)[1];
const ask = async (db, M, email = 'other@example.com', token = ME) => post(db, token, { action: 'link_email_request', email }, { send: M.send });

test('link request: the link goes only to the other address, only a hash is stored, and the answer reveals nothing', async () => {
  clock = NOW;
  const db = world(), M = mail();
  const withGifts = await ask(db, M, 'other@example.com');
  const noGifts = await ask(db, M, 'nobody@example.net');
  assert.equal(withGifts.code, 200);
  assert.deepEqual(withGifts.body, noGifts.body, 'same answer whether or not that address has gifts or a donor record');
  assert.deepEqual(M.sent.map((m) => m.to), ['other@example.com', 'nobody@example.net']);
  assert.ok(M.sent.every((m) => m.template === 'link-email-confirm'));
  const tok = tokenOf(M.sent[0]);
  const row = db.t.link_email_tokens[0];
  assert.equal(row.token_hash, LE.hash(tok)); assert.notEqual(row.token_hash, tok);
  assert.ok(!JSON.stringify(db.t).includes(tok), 'the token itself is never stored');
  assert.equal(new Date(row.expires_at) - new Date(row.created_at), 24 * 3600 * 1000);
  assert.ok(!JSON.stringify(M.sent[0]).includes('5000') && !/gift/i.test(JSON.stringify(M.sent[0].data)), 'the mail says nothing about gifts');
  assert.equal(M.sent[0].data.member_hint, 'd***@example.org');
  assert.ok(db.t.staff_audit.some((a) => a.action === 'member.link_email_request' && a.actor_id === DANA));
});

test('link request: signed in and confirmed only; own address and junk refused; 3 an hour per member', async () => {
  clock = NOW;
  const db = world(), M = mail();
  assert.equal((await post(db, 'nope', { action: 'link_email_request', email: 'a@b.org' }, { send: M.send })).code, 401);
  assert.equal((await post(db, UNCONF, { action: 'link_email_request', email: 'a@b.org' }, { send: M.send })).code, 403);
  assert.equal((await ask(db, M, 'not an email')).body.error, 'bad_email');
  assert.equal((await ask(db, M, 'DANA@example.org')).body.error, 'same_email');
  for (const e of ['a@x.org', 'b@x.org', 'c@x.org']) assert.equal((await ask(db, M, e)).code, 200);
  const fourth = await ask(db, M, 'd@x.org');
  assert.equal(fourth.code, 429); assert.equal(fourth.body.error, 'rate_limited');
  assert.equal(M.sent.length, 3);
  assert.equal((await ask(db, M, 'd@x.org', STRANGER)).code, 200, 'the limit is per member');
  clock = new Date(NOW.getTime() + 61 * 60 * 1000);
  assert.equal((await ask(db, M, 'd@x.org')).code, 200, 'an hour later it is open again');
});

test('link request: a failed email leaves no usable token behind', async () => {
  clock = NOW;
  const db = world();
  const res = await ask(db, { send: async () => ({ ok: false, error: 'email not configured' }) });
  assert.equal(res.code, 502); assert.equal(db.t.link_email_tokens.length, 0);
});

test('link confirm, no separate donor: the address is added to alternate_emails and the CRM joins it; audited', async () => {
  clock = NOW;
  const db = world(), M = mail();
  await ask(db, M, 'nobody@example.net');
  const res = await post(db, ME, { action: 'link_email_confirm', token: tokenOf(M.sent[0]) });
  assert.equal(res.code, 200); assert.equal(res.body.how, 'added'); assert.equal(res.body.email, 'nobody@example.net');
  assert.deepEqual(db.t.donors.find((d) => d.id === 'd1').alternate_emails, ['nobody@example.net']);
  assert.ok(db.calls.some(([n, b]) => n === 'merge_people' && b.p_from === 'nobody@example.net' && b.p_into === 'dana@example.org'));
  assert.ok(!db.calls.some(([n]) => n === 'merge_donors'));
  const a = db.t.staff_audit.find((x) => x.action === 'member.link_email');
  assert.ok(a && a.actor_id === DANA && a.detail.result === 'added' && a.detail.other_email === 'nobody@example.net');
});

test('link confirm, a separate donor exists: it is merged into the member with merge_donors', async () => {
  clock = NOW;
  const db = world(), M = mail();
  await ask(db, M, 'other@example.com');
  const res = await post(db, ME, { action: 'link_email_confirm', token: tokenOf(M.sent[0]) });
  assert.equal(res.body.how, 'merged');
  const call = db.calls.find(([n]) => n === 'merge_donors');
  assert.deepEqual([call[1].p_keep, call[1].p_drop, call[1].p_by], ['d1', 'd9', DANA]);
  assert.equal(db.t.donors.length, 1);
  assert.equal(db.t.donations[0].donor_id, 'd1', 'the gift now belongs to the member');
  assert.equal(db.t.staff_audit.find((x) => x.action === 'member.link_email').detail.merged_donor, 'd9');
});

test('link confirm: an address already folded into the member is a no-op, a member with no donor row gets one', async () => {
  clock = NOW;
  const db = world({ donors: [{ id: 'd1', email: 'dana@example.org', first_name: 'Dana', alternate_emails: ['other@example.com'] }] }), M = mail();
  assert.deepEqual((await ask(db, M)).body, { ok: true, sent: true });
  assert.equal(M.sent.length, 0, 'nothing to confirm, nothing sent');
  const db2 = world({ donors: [{ id: 'd9', email: 'other@example.com', first_name: 'D', last_name: 'C', alternate_emails: [] }] }), M2 = mail();
  await ask(db2, M2);
  const res = await post(db2, ME, { action: 'link_email_confirm', token: tokenOf(M2.sent[0]) });
  assert.equal(res.body.how, 'merged');
  assert.ok(db2.calls.find(([n]) => n === 'merge_donors')[1].p_keep !== 'd9', 'the member got a donor row to keep');
});

test('link confirm: a link works once', async () => {
  clock = NOW;
  const db = world(), M = mail();
  await ask(db, M);
  const t = tokenOf(M.sent[0]);
  assert.equal((await post(db, ME, { action: 'link_email_confirm', token: t })).code, 200);
  const again = await post(db, ME, { action: 'link_email_confirm', token: t });
  assert.equal(again.code, 410); assert.equal(again.body.error, 'link_used');
  assert.equal(db.calls.filter(([n]) => n === 'merge_donors').length, 1);
});

test('link confirm: a link expires after 24 hours', async () => {
  clock = NOW;
  const db = world(), M = mail();
  await ask(db, M);
  const t = tokenOf(M.sent[0]);
  clock = new Date(NOW.getTime() + 24 * 3600 * 1000 + 1000);
  const res = await post(db, ME, { action: 'link_email_confirm', token: t });
  assert.equal(res.code, 410); assert.equal(res.body.error, 'link_expired');
  assert.equal(db.calls.length, 0);
  assert.equal(db.t.link_email_tokens[0].used_at, undefined);
});

test('link confirm: another member cannot use the link, and it is not spent by the attempt', async () => {
  clock = NOW;
  const db = world(), M = mail();
  await ask(db, M);
  const t = tokenOf(M.sent[0]);
  const bad = await post(db, STRANGER, { action: 'link_email_confirm', token: t });
  assert.equal(bad.code, 403); assert.equal(bad.body.error, 'wrong_member');
  assert.equal(db.calls.length, 0); assert.equal(db.t.donors.length, 2);
  assert.equal((await post(db, ME, { action: 'link_email_confirm', token: t })).code, 200, 'the right member still can');
});

test('link confirm: junk, unknown and unsigned tokens are refused', async () => {
  clock = NOW;
  const db = world();
  assert.equal((await post(db, ME, { action: 'link_email_confirm', token: 'abc' })).body.error, 'bad_token');
  assert.equal((await post(db, ME, { action: 'link_email_confirm', token: 'a'.repeat(64) })).code, 404);
  assert.equal((await post(db, 'nope', { action: 'link_email_confirm', token: 'a'.repeat(64) })).code, 401);
  assert.equal((await post(db, UNCONF, { action: 'link_email_confirm', token: 'a'.repeat(64) })).code, 403);
});

test('link confirm: if the merge cannot run, the link is not spent', async () => {
  clock = NOW;
  const db = world(), M = mail();
  db.t.donations = db.t.donations;   // keep
  await ask(db, M);
  const t = tokenOf(M.sent[0]);
  const orig = db.rest;
  db.rest = async (p, o) => { if (p === 'rpc/merge_donors') throw Object.assign(new Error('x'), { code: 'PGRST202' }); return orig(p, o); };
  const res = await post(db, ME, { action: 'link_email_confirm', token: t });
  assert.equal(res.code, 409); assert.equal(res.body.error, 'function_missing');
  assert.equal(db.t.link_email_tokens[0].used_at, null);
});

test('link: no new function (it rides on api/donor-giving.js), the table is closed to the browser, the template is registered', async () => {
  const sql = fs.readFileSync('db/link-email.sql', 'utf8');
  assert.match(sql, /token_hash\s+text not null unique/);
  assert.match(sql, /interval '24 hours'/);
  assert.match(sql, /enable row level security/);
  assert.match(sql, /revoke all on link_email_tokens from public, anon, authenticated/);
  const cat = fs.readFileSync('tools/email-catalog.mjs', 'utf8');
  assert.match(cat, /T\('link-email-confirm'/);
  const html = fs.readFileSync('emails/link-email-confirm.html', 'utf8');
  assert.match(html, /\{\{confirm_url\}\}/); assert.match(html, /call 911 first/i);
  for (const f of ['emails/link-email-confirm.html', 'api/_lib/link-email.js', 'db/link-email.sql', 'js/member-app.js']) assert.ok(!/[–—]/.test(fs.readFileSync(f, 'utf8').replace(/<!--[\s\S]*?-->/g, '')), f + ': no dashes');
  const fns = fs.readdirSync('api').filter((f) => f.endsWith('.js'));
  assert.ok(!fns.includes('link-email.js') && fns.includes('donor-giving.js'), 'linking rides on api/donor-giving.js, no function of its own');
  const js = fs.readFileSync('js/member-app.js', 'utf8');
  assert.match(js, /link_email_request/); assert.match(js, /link_email_confirm/);
});

/* ------------------------------------------------------------------ 3. staff: alternate emails */
const staff = async () => ({ ok: true, userId: '00000000-0000-4000-8000-0000000000aa', email: 'staff@example.org' });
const runStaff = async (db, body) => { setEnv(); const res = mockRes(); await people(req(body), res, { ctx: { db }, requireStaff: staff }); return res; };
const staffDb = () => makeDb({
  people: [{ email: 'dana@example.org', name: 'Dana Cohen', lifetime_cents: 5000, gifts: 1, merged_from: [] }], people_merges: [],
  donors: [{ id: A, email: 'dana@example.org', first_name: 'Dana', last_name: 'Cohen', alternate_emails: ['old@example.net', 'work@example.com'] }],
  donations: [], subscriptions: [], profiles: [], registrations: [], training_sessions: [], contact_messages: [], concern_reports: [], subscribers: [], funds: [], staff_audit: [],
}, { rpcs: { person_key: (b) => b.p } });

test('staff profile lists the alternate emails; staff can remove one and it is audited', async () => {
  const db = staffDb();
  const prof = await runStaff(db, { action: 'get', email: 'dana@example.org' });
  assert.equal(prof.code, 200);
  assert.deepEqual(prof.body.donors[0].alternate_emails, ['old@example.net', 'work@example.com']);
  assert.equal(prof.body.donors[0].id, A);
  const res = await runStaff(db, { action: 'people.alternate_remove', donor: A, email: 'Old@Example.net' });
  assert.equal(res.code, 200); assert.deepEqual(res.body.alternate_emails, ['work@example.com']);
  assert.deepEqual(db.t.donors[0].alternate_emails, ['work@example.com']);
  const a = db.t.staff_audit.find((x) => x.action === 'people.alternate_remove');
  assert.ok(a && a.target_id === A && a.detail.removed === 'old@example.net' && a.actor_email === 'staff@example.org');
});

test('removing an alternate: bad ids, unknown addresses, the main address and non-staff are refused', async () => {
  const db = staffDb();
  assert.equal((await runStaff(db, { action: 'people.alternate_remove', donor: 'x', email: 'a@b.org' })).body.error, 'bad_id');
  assert.equal((await runStaff(db, { action: 'people.alternate_remove', donor: A, email: 'nope' })).body.error, 'bad_email');
  assert.equal((await runStaff(db, { action: 'people.alternate_remove', donor: A, email: 'zzz@example.org' })).code, 404);
  assert.equal((await runStaff(db, { action: 'people.alternate_remove', donor: A, email: 'dana@example.org' })).code, 404, 'the main address is not an alternate');
  assert.deepEqual(db.t.donors[0].alternate_emails.length, 2);
  setEnv(); const res = mockRes();
  await people(req({ action: 'people.alternate_remove', donor: A, email: 'old@example.net' }), res, { ctx: { db }, requireStaff: async () => ({ ok: false, status: 403, error: 'not_staff' }) });
  assert.equal(res.code, 403); assert.equal(db.t.donors[0].alternate_emails.length, 2);
  const src = fs.readFileSync('js/admin-people.js', 'utf8');
  assert.match(src, /data-alt-remove/); assert.match(src, /people\.alternate_remove/);
});
