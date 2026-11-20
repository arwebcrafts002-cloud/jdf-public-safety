// Lane N: new /api/admin-tools actions (dashboard, one Messages inbox, donations table, staff list). Offline.
// Run: node --test tests/n/
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { makeFakeDb, makeSender, makeRes, uuid } from '../c/fake-db.mjs';
const require = createRequire(import.meta.url);
const handler = require('../../api/admin-tools.js');
const A = handler.lib;

const NOW = new Date('2026-11-12T20:00:00.000Z');       // 12 Nov 2026, noon in Los Angeles
Object.assign(process.env, { SUPABASE_URL: 'https://example.invalid', SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_test', RESEND_API_KEY: 'test', EMAIL_FROM: 'JDF <test@example.org>' });

const gift = (id, paid_at, cents, extra = {}) => Object.assign({ id, paid_at, amount_cents: cents, refunded_cents: 0, status: 'completed', frequency: 'once', fund: 'general', currency: 'USD',
  is_anonymous: false, dedication_type: null, dedication_name: null, donor_id: null, receipt_sent_at: null, donor_email: id + '@example.org', source: 'website', counted: true,
  donor_name: 'Donor ' + id }, extra);

function world(seed = {}, missing = {}) {
  const profile = (name, status, role = 'member', at = '2026-11-10T10:00:00Z') => ({ id: uuid(), email: name + '@example.com', full_name: name + ' T', phone: '', status, role, created_at: at });
  const staff = profile('staffy', 'approved', 'staff'), pend = profile('pat', 'pending'), unconf = profile('uma', 'pending'), ok = profile('alma', 'approved');
  const track = { id: uuid(), slug: 'k', name: 'Kids', audience: 'Kids', sort: 1 };
  const near = { id: uuid(), track_id: track.id, title: 'Kids class', starts_at: '2026-11-20T02:00:00Z', ends_at: '2026-11-20T03:30:00Z', capacity: 10, price_cents: 0, status: 'scheduled', area: 'Pico', updated_at: NOW.toISOString() };
  const db = makeFakeDb(Object.assign({
    profiles: [staff, pend, unconf, ok], training_tracks: [track], training_sessions: [near], session_locations: [{ session_id: near.id, venue: 'V', address: 'A' }],
    registrations: [{ id: uuid(), session_id: near.id, user_id: ok.id, status: 'confirmed', created_at: NOW.toISOString() }, { id: uuid(), session_id: near.id, user_id: pend.id, status: 'waitlist', created_at: NOW.toISOString() }],
    donations: [], donors: [], people: [], subscribers: [], concern_reports: [], contact_messages: [],
  }, seed), missing);
  const t = NOW.toISOString();
  db.addUser('t-staff', { id: staff.id, email: staff.email, email_confirmed_at: t, last_sign_in_at: t });
  db.addUser('t-ok', { id: ok.id, email: ok.email, email_confirmed_at: t });
  db.addUser('t-pend', { id: pend.id, email: pend.email, email_confirmed_at: t });
  db.addUser('t-unconf', { id: unconf.id, email: unconf.email, email_confirmed_at: null });
  return { db, staff, pend, unconf, ok };
}
async function call(w, action, params = {}, token = 't-staff') {
  const res = makeRes();
  await handler({ method: 'POST', headers: token ? { authorization: 'Bearer ' + token } : {}, body: Object.assign({ action }, params) }, res, { ctx: { db: w.db, send: makeSender(), now: () => NOW } });
  return { status: res.statusCode, body: res.body, headers: res.headers };
}

/* ---------------- pure: the dashboard numbers ---------------- */
test('dashboard numbers: month and year in Los Angeles time, refunds netted, failed gifts ignored', () => {
  const gifts = [
    gift('a', '2026-11-03T18:00:00Z', 10000),
    gift('b', '2026-11-05T18:00:00Z', 5000, { refunded_cents: 2000, status: 'partially_refunded' }),
    gift('c', '2026-11-06T18:00:00Z', 99900, { status: 'failed' }),
    gift('d', '2026-11-01T06:30:00Z', 7000),      // 31 Oct 23:30 in Los Angeles (PDT): October, not November
    gift('e', '2026-02-10T18:00:00Z', 20000),
    gift('f', '2025-12-20T18:00:00Z', 30000),     // last year: in the 12 month chart, not in "this year"
  ];
  const d = A.buildDashboard({ gifts, people: [], founders: 0, sessions: [] }, NOW);
  assert.equal(d.giving.month_cents, 13000);
  assert.equal(d.giving.month_count, 2);
  assert.equal(d.giving.year_cents, 13000 + 7000 + 20000);
  assert.equal(d.giving.year_count, 4);
  const s = Object.fromEntries(d.giving.series.map((x) => [x.month, x.cents]));
  assert.equal(d.giving.series.length, 12);
  assert.equal(d.giving.series[0].month, '2025-12');
  assert.equal(d.giving.series[11].month, '2026-11');
  assert.equal(s['2026-10'], 7000);
  assert.equal(s['2025-12'], 30000);
  assert.equal(d.month_from, '2026-11-01');
  assert.equal(d.year_from, '2026-01-01');
});

test('dashboard: monthly donors, new donors this month, founders, classes, approvals, unread, newsletter', () => {
  const people = [
    { email: 'a@x', first_gift_at: '2026-11-02T18:00:00Z', active_monthly_cents: 2500 },
    { email: 'b@x', first_gift_at: '2026-06-02T18:00:00Z', active_monthly_cents: 5000 },
    { email: 'c@x', first_gift_at: null, active_monthly_cents: 0 },
  ];
  const sessions = [{ id: '1', name: 'A', date_text: 'Nov 20', time_text: '6 PM', confirmed: 4, capacity: 10, waitlist: 1 }, { id: '2', name: 'B', date_text: 'Dec 1', time_text: '6 PM', confirmed: 6, capacity: 12, waitlist: 0 }];
  const subs = [{ confirmed_at: 'x', unsubscribed_at: null }, { confirmed_at: 'x', unsubscribed_at: 'y' }, { confirmed_at: null, unsubscribed_at: null }];
  const d = A.buildDashboard({ gifts: [], people, founders: 7, sessions, pending: 3, ready: 2, unread: 5, subscribers: subs, signups: [{ kind: 'Account', at: '2026-11-01' }, { kind: 'Newsletter', at: '2026-11-09' }] }, NOW);
  assert.equal(d.giving.new_donors_month, 1);
  assert.equal(d.giving.monthly_donors, 2);
  assert.equal(d.giving.monthly_cents, 7500);
  assert.deepEqual(d.founders, { taken: 7, total: 18 });
  assert.deepEqual([d.classes.upcoming, d.classes.seats_filled, d.classes.seats_total], [2, 10, 22]);
  assert.deepEqual(d.approvals, { pending: 3, ready: 2 });
  assert.equal(d.messages.unread, 5);
  assert.equal(d.newsletter.subscribers, 1, 'confirmed and not unsubscribed');
  assert.equal(d.recent_signups[0].kind, 'Newsletter', 'newest first');
});

test('lastMonths crosses a year boundary', () => {
  assert.deepEqual(A.lastMonths('2026-02', 4), ['2025-11', '2025-12', '2026-01', '2026-02']);
});

/* ---------------- pure: inbox and donation tables ---------------- */
const row = (kind, id, at, extra = {}) => Object.assign({ key: kind + ':' + id, kind, id, created_at: at, name: '', email: '', phone: '', topic: '', body: '', location: '', details: '', read: false }, extra);
test('inbox filters: type, read state, search, dates, sort', () => {
  const rows = [
    row('concern', '1', '2026-11-10T10:00:00Z', { name: 'Reporter', body: 'Loose dog near school', read: false }),
    row('contact', '2', '2026-11-09T10:00:00Z', { name: 'Dana', email: 'dana@x.org', body: 'Class question', read: true }),
    row('widget', '3', '2026-11-08T10:00:00Z', { name: 'Eli', body: 'How do I donate monthly?', read: false }),
  ];
  assert.deepEqual(A.filterInbox(rows, { type: 'concern' }).map((r) => r.id), ['1']);
  assert.deepEqual(A.filterInbox(rows, { read: 'unread' }).map((r) => r.id), ['1', '3']);
  assert.deepEqual(A.filterInbox(rows, { read: 'read' }).map((r) => r.id), ['2']);
  assert.deepEqual(A.filterInbox(rows, { q: 'DONATE' }).map((r) => r.id), ['3']);
  assert.deepEqual(A.filterInbox(rows, { from: '2026-11-09', to: '2026-11-09' }).map((r) => r.id), ['2']);
  assert.deepEqual(A.filterInbox(rows, { sort: 'name', dir: 'asc' }).map((r) => r.id), ['2', '3', '1']);
  assert.deepEqual(A.filterInbox(rows, { sort: 'kind', dir: 'desc' }).map((r) => r.kind), ['widget', 'contact', 'concern']);
});

test('donations table: filters by fund, once/monthly, status, source; sorts by any column', () => {
  const rows = [
    gift('a', '2026-11-03T18:00:00Z', 10000, { fund: 'k9', source: 'website', donor_name: 'Zed' }),
    gift('b', '2026-11-04T18:00:00Z', 2500, { fund: 'general', frequency: 'monthly', source: 'square-import', donor_name: 'Amy' }),
    gift('c', '2026-11-05T18:00:00Z', 5000, { fund: 'general', status: 'refunded', refunded_cents: 5000, counted: true, source: '' }),
    gift('d', '2026-11-06T18:00:00Z', 7000, { status: 'failed', counted: false }),
  ];
  const ids = (b) => A.sortDonations(A.filterDonations(rows, b), b).map((r) => r.id);
  assert.deepEqual(ids({ fund: 'k9' }), ['a']);
  assert.deepEqual(ids({ frequency: 'monthly' }), ['b']);
  assert.deepEqual(ids({ status: 'counted' }), ['c', 'b', 'a'].filter((x) => x !== 'c' || true).sort((p, q) => (rows.find((r) => r.id === q).paid_at < rows.find((r) => r.id === p).paid_at ? -1 : 1)).filter((x) => x !== 'd'));
  assert.deepEqual(ids({ status: 'failed' }), ['d']);
  assert.deepEqual(ids({ status: 'refunded' }), ['c']);
  assert.deepEqual(ids({ source: 'square-import' }), ['b']);
  assert.deepEqual(ids({ source: '(none)' }), ['c']);
  assert.deepEqual(ids({ sort: 'amount', dir: 'desc' }), ['a', 'd', 'c', 'b']);
  assert.deepEqual(ids({ sort: 'donor', dir: 'asc' }), ['b', 'c', 'd', 'a'].sort((p, q) => rows.find((r) => r.id === p).donor_name.localeCompare(rows.find((r) => r.id === q).donor_name)));
  assert.deepEqual(ids({ sort: 'bogus' }), ['d', 'c', 'b', 'a'], 'unknown sort falls back to newest first');
});

/* ---------------- the endpoint ---------------- */
test('new actions refuse a member and a visitor', async () => {
  const w = world();
  for (const a of ['dashboard.stats', 'inbox.list', 'inbox.mark', 'staff.list']) {
    assert.equal((await call(w, a, {}, 't-ok')).status, 403, a + ' member');
    assert.equal((await call(w, a, {}, null)).status, 401, a + ' visitor');
  }
});

test('dashboard.stats: one call, real rows, pending vs ready to approve', async () => {
  const w = world({
    donations: [
      { id: uuid(), paid_at: '2026-11-03T18:00:00Z', amount_cents: 10000, currency: 'USD', frequency: 'once', status: 'completed', is_anonymous: false, dedication_type: null, dedication_name: null, donor_id: 'd1', receipt_sent_at: null, fund: 'general', founder_number: 3 },
      { id: uuid(), paid_at: '2026-10-03T18:00:00Z', amount_cents: 5000, currency: 'USD', frequency: 'monthly', status: 'completed', is_anonymous: false, dedication_type: null, dedication_name: null, donor_id: 'd1', receipt_sent_at: null, fund: 'general' },
    ],
    donors: [{ id: 'd1', email: 'donor@example.org', first_name: 'Dee', last_name: 'Nor' }],
    people: [{ email: 'donor@example.org', name: 'Dee Nor', first_gift_at: '2026-10-03T18:00:00Z', active_monthly_cents: 5000 }],
    subscribers: [{ id: uuid(), email: 's@example.org', first_name: 'S', confirmed_at: '2026-11-01T00:00:00Z', unsubscribed_at: null, created_at: '2026-11-01T00:00:00Z' }],
    concern_reports: [{ id: uuid(), created_at: '2026-11-11T00:00:00Z', concern_type: 'Suspicious', description: 'x', status: 'new', read_at: null }, { id: uuid(), created_at: '2026-11-10T00:00:00Z', concern_type: 'Other', description: 'y', status: 'closed', read_at: null }],
    contact_messages: [{ id: uuid(), created_at: '2026-11-11T01:00:00Z', name: 'N', email: 'n@x.org', message: 'hi', payload: {}, read_at: null }],
  });
  const r = await call(w, 'dashboard.stats');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const d = r.body;
  assert.equal(d.giving.month_cents, 10000);
  assert.equal(d.giving.year_cents, 15000);
  assert.equal(d.giving.monthly_donors, 1);
  assert.equal(d.giving.monthly_cents, 5000);
  assert.equal(d.founders.taken, 1);
  assert.equal(d.classes.upcoming, 1);
  assert.equal(d.classes.seats_filled, 1);
  assert.deepEqual(d.approvals, { pending: 2, ready: 1 }, 'pat confirmed, uma not');
  assert.equal(d.messages.unread, 2, 'the new report and the new message; the closed report counts as read');
  assert.equal(d.newsletter.subscribers, 1);
  assert.equal(d.recent_gifts[0].donor_name, 'Dee Nor');
  assert.ok(!JSON.stringify(d).includes('V'.repeat(0) + 'address'), 'no class address in the dashboard');
  assert.equal(JSON.stringify(d).includes('"venue"'), false);
});

test('dashboard.stats: a missing table does not break it, and is named', async () => {
  const w = world();
  delete w.db.tables.subscribers;
  const r = await call(w, 'dashboard.stats');
  assert.equal(r.status, 200);
  assert.ok(r.body.missing.includes('subscribers'));
  assert.equal(r.body.newsletter.subscribers, 0);
});

test('inbox: one list for reports, contact and widget; unread count; mark read and unread', async () => {
  const cid = uuid(), mid = uuid(), wid = uuid();
  const w = world({
    concern_reports: [{ id: cid, created_at: '2026-11-11T10:00:00Z', concern_type: 'Suspicious activity', location: 'Pico', description: 'A van', reporter_name: 'R', reporter_email: 'r@x.org', status: 'new', read_at: null }],
    contact_messages: [
      { id: mid, created_at: '2026-11-10T10:00:00Z', name: 'Dana', email: 'dana@x.org', message: 'Question', payload: { topic: 'Classes' }, read_at: null },
      { id: wid, created_at: '2026-11-09T10:00:00Z', name: 'Eli', email: 'eli@x.org', message: 'Donate?', payload: { source: 'help-widget' }, read_at: '2026-11-09T11:00:00Z' },
    ],
  });
  const all = await call(w, 'inbox.list');
  assert.equal(all.status, 200);
  assert.deepEqual(all.body.rows.map((x) => x.kind), ['concern', 'contact', 'widget'], 'newest first');
  assert.deepEqual(all.body.counts, { all: 3, unread: 2, concern: 1, contact: 1, widget: 1 });
  assert.equal((await call(w, 'inbox.list', { type: 'widget' })).body.rows.length, 1);
  assert.equal((await call(w, 'inbox.list', { read: 'unread' })).body.total, 2);
  const m = await call(w, 'inbox.mark', { kind: 'contact', id: mid, read: true });
  assert.equal(m.status, 200);
  assert.ok(w.db.tables.contact_messages.find((x) => x.id === mid).read_at);
  assert.equal(w.db.tables.contact_messages.find((x) => x.id === mid).read_by, w.staff.id);
  assert.equal((await call(w, 'inbox.list', { read: 'unread' })).body.total, 1);
  await call(w, 'inbox.mark', { kind: 'contact', id: mid, read: false });
  assert.equal(w.db.tables.contact_messages.find((x) => x.id === mid).read_at, null);
  assert.equal((await call(w, 'inbox.mark', { kind: 'concern', id: cid, read: true })).status, 200);
  assert.equal((await call(w, 'inbox.mark', { kind: 'bogus', id: cid })).body.error, 'bad_request');
  assert.equal((await call(w, 'inbox.mark', { kind: 'contact', id: uuid() })).body.error, 'not_found');
});

test('inbox: before db/staff-app.sql the list still works and says read tracking is off', async () => {
  const w = world({ contact_messages: [{ id: uuid(), created_at: '2026-11-10T10:00:00Z', name: 'Dana', message: 'Hi', payload: {} }] }, { contact_messages: ['read_at'] });
  const r = await call(w, 'inbox.list');
  assert.equal(r.status, 200);
  assert.equal(r.body.read_tracking, false);
  assert.equal(r.body.counts.unread, 0);
});

test('inbox CSV: formula-looking text is neutralised', async () => {
  const w = world({ contact_messages: [{ id: uuid(), created_at: '2026-11-10T10:00:00Z', name: '=HYPERLINK("x")', email: 'a@x.org', message: 'Hi', payload: {} }] });
  const res = makeRes();
  await handler({ method: 'POST', headers: { authorization: 'Bearer t-staff' }, body: { action: 'inbox.list', format: 'csv' } }, res, { ctx: { db: w.db, send: makeSender(), now: () => NOW } });
  assert.match(res.headers['content-type'], /text\/csv/);
  assert.ok(String(res.body).includes("'=HYPERLINK"));
});

test('donations.list: sort, page and filter go to the server; sources are listed', async () => {
  const mk = (n, cents, extra = {}) => Object.assign({ id: uuid(), paid_at: '2026-11-0' + n + 'T18:00:00Z', amount_cents: cents, currency: 'USD', frequency: 'once', status: 'completed', is_anonymous: false, dedication_type: null, dedication_name: null, donor_id: null, receipt_sent_at: null, fund: 'general', source: 'website', donor_email: 'd' + n + '@x.org' }, extra);
  const w = world({ donations: [mk(1, 100), mk(2, 900, { source: 'square-import' }), mk(3, 500, { frequency: 'monthly' })] });
  const r = await call(w, 'donations.list', { sort: 'amount', dir: 'desc', limit: 2 });
  assert.deepEqual(r.body.rows.map((x) => x.amount_cents), [900, 500]);
  assert.equal(r.body.total, 3);
  assert.deepEqual(r.body.sources, ['square-import', 'website']);
  assert.equal((await call(w, 'donations.list', { sort: 'amount', dir: 'desc', limit: 2, offset: 2 })).body.rows[0].amount_cents, 100);
  assert.equal((await call(w, 'donations.list', { source: 'square-import' })).body.total, 1);
  assert.equal((await call(w, 'donations.list', { frequency: 'monthly' })).body.totals.gross_cents, 500);
});

test('staff.list: staff accounts only', async () => {
  const w = world();
  const r = await call(w, 'staff.list');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.staff.map((s) => s.email), ['staffy@example.com']);
  assert.equal(r.body.staff[0].is_me, true);
});

test('staff.add and staff.remove: staff only, promote an existing account, invite a new address, never yourself', async () => {
  const w = world();
  for (const a of ['staff.add', 'staff.remove']) {
    assert.equal((await call(w, a, { email: 'x@example.com' }, 't-ok')).status, 403, a + ' member');
    assert.equal((await call(w, a, { email: 'x@example.com' }, null)).status, 401, a + ' visitor');
  }
  assert.equal((await call(w, 'staff.add', { email: 'not an email' })).status, 400);
  // an existing, confirmed member is promoted in place
  let r = await call(w, 'staff.add', { email: ' Alma@Example.com ' });
  assert.equal(r.status, 200);
  assert.equal(r.body.invited, false);
  assert.equal(r.body.email_confirmed, true);
  let list = (await call(w, 'staff.list')).body.staff;
  assert.deepEqual(list.map((s) => s.email).sort(), ['alma@example.com', 'staffy@example.com']);
  assert.equal((await call(w, 'staff.add', { email: 'alma@example.com' })).body.unchanged, true);
  // staff cannot remove their own access; removing someone else returns them to a member
  const me = list.find((s) => s.is_me), alma = list.find((s) => !s.is_me);
  assert.equal((await call(w, 'staff.remove', { id: me.id })).status, 409);
  assert.equal((await call(w, 'staff.remove', { id: alma.id })).status, 200);
  list = (await call(w, 'staff.list')).body.staff;
  assert.deepEqual(list.map((s) => s.email), ['staffy@example.com']);
  // a new address is invited through Supabase Auth, then marked staff
  const invites = [];
  w.db.authPost = async (path, body) => { invites.push({ path, body }); const id = uuid(); w.db.tables.profiles.push({ id, email: body.email, full_name: '', phone: '', status: 'pending', role: 'member', created_at: NOW.toISOString() }); return { id, email: body.email }; };
  r = await call(w, 'staff.add', { email: 'new@example.com', full_name: 'New Person' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.invited, true);
  assert.equal(invites.length, 1);
  assert.match(invites[0].path, /^invite\?redirect_to=.*account\.html%3Fnext%3Dstaff$/);
  const np = w.db.tables.profiles.find((p) => p.email === 'new@example.com');
  assert.equal(np.role, 'staff'); assert.equal(np.status, 'approved'); assert.equal(np.full_name, 'New Person');
});
