// Lane R: server-side paging in /api/admin-people and /api/admin-tools. Sorting, filters and search run over every
// row before the page is cut; the answer carries the total; a CSV ignores limit and offset. Offline, in-memory
// stand-ins for the database (tests/g/fake.mjs, tests/c/fake-db.mjs). Run: node --test tests/r/
import test from 'node:test';
import assert from 'node:assert/strict';
import { require, makeDb, mockRes, setEnv, req } from '../g/fake.mjs';
import { makeFakeDb, makeSender, makeRes, uuid } from '../c/fake-db.mjs';

const peopleApi = require('../../api/admin-people.js');
const toolsApi = require('../../api/admin-tools.js');

const staff = async () => ({ ok: true, userId: '00000000-0000-4000-8000-0000000000aa', email: 'staff@example.org' });
const notStaff = async () => ({ ok: false, status: 403, error: 'not_staff' });
const runPeople = async (db, body, requireStaff = staff) => { setEnv(); const res = mockRes(); await peopleApi(req(body), res, { ctx: { db }, requireStaff }); return res; };

const pad = (n) => String(n).padStart(3, '0');
const NAMES = ['Zed', 'Amy', 'Moe', 'Kai', 'Bea', 'Lou', 'Ida', 'Rex', 'Una', 'Fay', 'Gus', 'Hal'];
// 312 people: every 3rd is a donor, every 5th is waiting for approval; names repeat so ties need the email tie-break.
function people312() {
  return Array.from({ length: 312 }, (_, i) => ({
    email: 'p' + pad(i) + '@x.org', name: NAMES[i % NAMES.length] + ' ' + pad(i), phone: '', tags: i % 3 === 0 ? ['Donor'] : ['Newsletter'], staff_tags: [], merged_from: [],
    gifts: i % 3 === 0 ? 1 : 0, lifetime_cents: i % 3 === 0 ? (i * 37) % 5000 * 100 : 0, this_year_cents: 0, active_monthly_cents: 0, funds: [], member_status: i % 5 === 0 ? 'pending' : null,
    last_gift_at: i % 3 === 0 ? '2026-0' + (1 + (i % 9)) + '-01T00:00:00Z' : null, first_gift_at: null, note: i === 7 ? 'private' : '',
  }));
}

/* ---------------- People ---------------- */
test('people list: 25 per page, total of every match, page 2 is rows 26 to 50 of the whole sorted list', async () => {
  const all = people312();
  const db = makeDb({ people: all, staff_audit: [] });
  const sorted = all.slice().sort((a, b) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1));
  const r = await runPeople(db, { action: 'list', sort: 'name', dir: 'asc', limit: 25, offset: 25 });
  assert.equal(r.code, 200);
  assert.equal(r.body.total, 312);
  assert.equal(r.body.rows.length, 25);
  assert.deepEqual([r.body.offset, r.body.limit], [25, 25]);
  assert.deepEqual(r.body.rows.map((p) => p.email), sorted.slice(25, 50).map((p) => p.email), 'the sort covers all 312, not one page');
  assert.equal(r.body.totals.people, 312);
  assert.ok(r.body.rows.every((p) => p.note === undefined), 'notes never go to the list');
});

test('people list: a filter and a search apply to every row before the page is cut', async () => {
  const all = people312();
  const db = makeDb({ people: all, staff_audit: [] });
  const donors = all.filter((p) => p.tags.includes('Donor'));
  const r = await runPeople(db, { action: 'list', tags: ['Donor'], sort: 'lifetime', dir: 'desc', limit: 25, offset: 50 });
  assert.equal(r.body.total, donors.length);
  const want = donors.slice().sort((a, b) => b.lifetime_cents - a.lifetime_cents || (a.email < b.email ? -1 : 1)).slice(50, 75).map((p) => p.email);
  assert.deepEqual(r.body.rows.map((p) => p.email), want);
  assert.equal(r.body.totals.lifetime_cents, donors.reduce((s, p) => s + p.lifetime_cents, 0), 'totals cover every match, not the page');
  const s = await runPeople(db, { action: 'list', q: 'p30', limit: 25 });
  assert.deepEqual(s.body.rows.map((p) => p.email).sort(), ['p300@x.org', 'p301@x.org', 'p302@x.org', 'p303@x.org', 'p304@x.org', 'p305@x.org', 'p306@x.org', 'p307@x.org', 'p308@x.org', 'p309@x.org']);
  assert.equal(s.body.total, 10);
  const st = await runPeople(db, { action: 'list', status: 'pending', limit: 50, offset: 50 });
  assert.equal(st.body.total, all.filter((p) => p.member_status === 'pending').length);
  assert.equal(st.body.rows.length, st.body.total - 50);
});

test('people list: sizes 50 and 100, the cap, and a stale page past the end', async () => {
  const db = makeDb({ people: people312(), staff_audit: [] });
  assert.equal((await runPeople(db, { action: 'list', limit: 50 })).body.rows.length, 50);
  assert.equal((await runPeople(db, { action: 'list', limit: 100, offset: 300 })).body.rows.length, 12);
  assert.equal((await runPeople(db, { action: 'list', limit: 100000 })).body.rows.length, 200, 'never more than 200 at once');
  const past = await runPeople(db, { action: 'list', limit: 25, offset: 2500 });
  assert.equal(past.body.offset, 300, 'the last page');
  assert.equal(past.body.rows.length, 12);
  const none = await runPeople(db, { action: 'list', q: 'nobody-matches', limit: 25, offset: 75 });
  assert.deepEqual([none.body.total, none.body.offset, none.body.rows.length], [0, 0, 0]);
});

test('people CSV: every row that matches the filters, whatever the page', async () => {
  const db = makeDb({ people: people312(), staff_audit: [] });
  const r = await runPeople(db, { action: 'list', tags: ['Donor'], format: 'csv', limit: 25, offset: 50 });
  assert.equal(r.code, 200);
  assert.match(r.headers['Content-Type'], /text\/csv/);
  const lines = String(r.body).trim().split('\r\n');
  assert.equal(lines.length - 1, 104, 'all 104 donors, not one page');
  const all = await runPeople(db, { action: 'list', format: 'csv', limit: 25 });
  assert.equal(String(all.body).trim().split('\r\n').length - 1, 312);
});

test('people list is staff only', async () => {
  const db = makeDb({ people: people312(), staff_audit: [] });
  assert.equal((await runPeople(db, { action: 'list', limit: 25 }, notStaff)).code, 403);
});

/* ---------------- Emails sent on a profile ---------------- */
function emailWorld(n) {
  const sends = Array.from({ length: n }, (_, i) => ({ id: uuid(), created_at: '2026-' + String(1 + (i % 10)).padStart(2, '0') + '-' + String(1 + (i % 27)).padStart(2, '0') + 'T10:00:00Z',
    template: 'monthly-safety-briefing', to_email: 'dana@x.org', subject: 'Briefing ' + i, status: 'sent', error: null, is_test: false, data: null, html: i % 2 ? '<p>x</p>' : null }));
  sends.push({ id: uuid(), created_at: '2026-11-11T10:00:00Z', template: 'donation-receipt', to_email: 'someone@x.org', subject: 'Not hers', status: 'sent', error: null, is_test: false, data: null, html: null });
  return { sends, db: makeDb({ people: [{ email: 'dana@x.org', name: 'Dana', tags: [], staff_tags: [] }], people_merges: [], email_sends: sends, staff_audit: [] }, { rpcs: { person_key: (b) => String(b.p).toLowerCase() } }) };
}

test('emails: the 10 most recent first, then pages of the rest; total counts every email', async () => {
  const w = emailWorld(37);
  const newest = w.sends.filter((s) => s.to_email === 'dana@x.org').sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  const ten = await runPeople(w.db, { action: 'emails', email: 'dana@x.org', limit: 10 });
  assert.equal(ten.code, 200);
  assert.equal(ten.body.total, 37);
  assert.deepEqual(ten.body.emails.map((e) => e.subject), newest.slice(0, 10).map((s) => s.subject), 'newest first');
  const p2 = await runPeople(w.db, { action: 'emails', email: 'dana@x.org', limit: 25, offset: 25 });
  assert.deepEqual([p2.body.emails.length, p2.body.total, p2.body.offset], [12, 37, 25]);
  assert.deepEqual(p2.body.emails.map((e) => e.subject), newest.slice(25).map((s) => s.subject));
  assert.ok(p2.body.emails.every((e) => !('html' in e)), 'no message body in the list');
  const every = await runPeople(w.db, { action: 'emails', email: 'dana@x.org' });
  assert.equal(every.body.emails.length, 37, 'without a limit: every email, as before');
  assert.equal(every.body.total, 37);
});

/* ---------------- admin-tools lists ---------------- */
const NOW = new Date('2026-11-12T20:00:00.000Z');
Object.assign(process.env, { SUPABASE_URL: 'https://example.invalid', SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_test', RESEND_API_KEY: 'test', EMAIL_FROM: 'JDF <test@example.org>' });

function toolsWorld(seed = {}) {
  const staffP = { id: uuid(), email: 'staffy@example.com', full_name: 'Staffy', phone: '', status: 'approved', role: 'staff', created_at: '2025-01-01T00:00:00Z' };
  const db = makeFakeDb(Object.assign({ profiles: [staffP], donations: [], donors: [], people: [], subscribers: [], concern_reports: [], contact_messages: [] }, seed));
  db.addUser('t-staff', { id: staffP.id, email: staffP.email, email_confirmed_at: NOW.toISOString() });
  return { db, staffP };
}
async function call(w, action, params = {}, token = 't-staff') {
  const res = makeRes();
  await toolsApi({ method: 'POST', headers: token ? { authorization: 'Bearer ' + token } : {}, body: Object.assign({ action }, params) }, res, { ctx: { db: w.db, send: makeSender(), now: () => NOW } });
  return { status: res.statusCode, body: res.body, headers: res.headers };
}
const gift = (i, extra = {}) => Object.assign({ id: uuid(), paid_at: new Date(Date.UTC(2026, 0, 1) + i * 3600e3 * 17).toISOString(), amount_cents: ((i * 7919) % 400 + 1) * 100, currency: 'USD',
  frequency: i % 4 ? 'once' : 'monthly', status: 'completed', is_anonymous: false, dedication_type: null, dedication_name: null, donor_id: null, receipt_sent_at: null,
  fund: ['general', 'k9', 'patrol'][i % 3], source: 'website', donor_email: 'd' + pad(i) + '@x.org' }, extra);

test('donations.list: page 2 of the sort over every gift; totals and the CSV cover every match', async () => {
  const rows = Array.from({ length: 120 }, (_, i) => gift(i));
  const w = toolsWorld({ donations: rows });
  const byAmount = rows.slice().sort((a, b) => b.amount_cents - a.amount_cents || (a.paid_at < b.paid_at ? 1 : -1));
  const r = await call(w, 'donations.list', { sort: 'amount', dir: 'desc', limit: 25, offset: 25 });
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 120);
  assert.deepEqual(r.body.rows.map((d) => d.id), byAmount.slice(25, 50).map((d) => d.id));
  assert.equal(r.body.totals.count, 120, 'the totals strip is for every match');
  const k9 = await call(w, 'donations.list', { fund: 'k9', limit: 25, offset: 25 });
  assert.equal(k9.body.total, 40); assert.equal(k9.body.rows.length, 15); assert.ok(k9.body.rows.every((d) => d.fund === 'k9'));
  const csv = await call(w, 'donations.list', { fund: 'k9', format: 'csv', limit: 25, offset: 25 });
  assert.match(csv.headers['content-type'], /text\/csv/);
  assert.equal(String(csv.body).trim().split('\r\n').length - 1, 40, 'the CSV has all 40 k9 gifts');
  assert.equal((await call(w, 'donations.list', { limit: 25, offset: 999 })).body.offset, 100, 'past the end: the last page');
  assert.equal((await call(w, 'donations.list', {})).body.rows.length, 100, 'no limit: the old default of 100');
});

test('inbox.list: pages over every message after type, read and search filters; CSV has them all', async () => {
  const msgs = Array.from({ length: 60 }, (_, i) => ({ id: uuid(), created_at: new Date(Date.UTC(2026, 9, 1) + i * 3600e3).toISOString(), name: 'N' + pad(i), email: 'n' + i + '@x.org', phone: '',
    message: i % 2 ? 'class question' : 'donation question', page: 'contact.html', payload: i % 3 ? {} : { source: 'help-widget' }, read_at: i % 4 ? '2026-11-01T00:00:00Z' : null }));
  const w = toolsWorld({ contact_messages: msgs });
  const r = await call(w, 'inbox.list', { limit: 25, offset: 25 });
  assert.equal(r.body.total, 60); assert.equal(r.body.rows.length, 25);
  const newest = msgs.slice().sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  assert.deepEqual(r.body.rows.map((x) => x.id), newest.slice(25, 50).map((x) => x.id));
  const unread = await call(w, 'inbox.list', { read: 'unread', limit: 25 });
  assert.equal(unread.body.total, 15);
  const q = await call(w, 'inbox.list', { q: 'class', sort: 'name', dir: 'asc', limit: 10, offset: 10 });
  const classNames = msgs.filter((m) => m.message.includes('class')).map((m) => m.name).sort();
  assert.equal(q.body.total, 30);
  assert.deepEqual(q.body.rows.map((x) => x.name), classNames.slice(10, 20));
  const csv = await call(w, 'inbox.list', { q: 'class', format: 'csv', limit: 10, offset: 10 });
  assert.equal(String(csv.body).trim().split('\r\n').length - 1, 30);
});

function membersWorld() {
  const w = toolsWorld();
  for (let i = 0; i < 70; i++) {
    const p = { id: uuid(), email: 'm' + pad(i) + '@x.org', full_name: NAMES[i % NAMES.length] + ' ' + pad(i), phone: '', status: i % 2 ? 'pending' : 'approved', role: 'member', created_at: new Date(Date.UTC(2026, 0, 1) + i * 86400e3).toISOString() };
    w.db.tables.profiles.push(p);
    w.db.addUser('t-' + i, { id: p.id, email: p.email, email_confirmed_at: i % 3 ? NOW.toISOString() : null });
  }
  return w;
}

test('members.list (Approvals): sort and paging on the server, counts for every account', async () => {
  const w = membersWorld();
  const pending = w.db.tables.profiles.filter((p) => p.status === 'pending');
  const byName = pending.slice().sort((a, b) => (a.full_name.toLowerCase() < b.full_name.toLowerCase() ? -1 : 1));
  const r = await call(w, 'members.list', { status: 'pending', sort: 'name', dir: 'asc', limit: 25, offset: 25 });
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 35);
  assert.deepEqual(r.body.members.map((m) => m.email), byName.slice(25).map((p) => p.email));
  assert.equal(r.body.counts.total, 71, 'counts are not cut by the page');
  assert.equal(r.body.counts.pending, 35);
  const newest = await call(w, 'members.list', { status: 'pending', limit: 25 });
  assert.deepEqual(newest.body.members.map((m) => m.email), pending.slice().sort((a, b) => (a.created_at < b.created_at ? 1 : -1)).slice(0, 25).map((p) => p.email), 'newest first by default');
  // pending = odd i; email confirmed unless i is a multiple of 3: 35 pending, 12 of them unconfirmed
  const ready = await call(w, 'members.list', { status: 'pending', ready: true, limit: 25 });
  assert.equal(ready.body.total, 23);
  assert.ok(ready.body.members.every((m) => m.status === 'pending' && m.email_confirmed));
  const conf = await call(w, 'members.list', { sort: 'confirmed', dir: 'desc', limit: 100 });
  assert.equal(conf.body.members.length, 71);
  const flags = conf.body.members.map((m) => (m.email_confirmed ? 1 : 0));
  assert.deepEqual(flags, flags.slice().sort((a, b) => b - a), 'every confirmed account before every unconfirmed one');
  const old = await call(w, 'members.list', {});
  assert.equal(old.body.members.length, 71, 'no limit: every account, as before');
  assert.equal(old.body.total, undefined);
});

function classesWorld() {
  const w = toolsWorld();
  const track = { id: uuid(), slug: 'k', name: 'Kids', audience: 'Kids', sort: 1 };
  w.db.tables.training_tracks.push(track);
  const sessions = Array.from({ length: 30 }, (_, i) => ({ id: uuid(), track_id: track.id, title: 'Class ' + pad(i), starts_at: new Date(NOW.getTime() + (i + 1) * 86400e3).toISOString(),
    ends_at: new Date(NOW.getTime() + (i + 1) * 86400e3 + 5400e3).toISOString(), capacity: 40, price_cents: 0, status: 'scheduled', area: 'Pico', updated_at: NOW.toISOString() }));
  w.db.tables.training_sessions.push(...sessions);
  sessions.forEach((s) => w.db.tables.session_locations.push({ session_id: s.id, venue: 'Hall', address: 'Secret 1' }));
  const big = sessions[0];
  for (let i = 0; i < 42; i++) {
    const p = { id: uuid(), email: 'a' + pad(i) + '@x.org', full_name: 'Att ' + pad(i), phone: '', status: 'approved', role: 'member', created_at: '2026-01-01T00:00:00Z' };
    w.db.tables.profiles.push(p);
    w.db.tables.registrations.push({ id: uuid(), session_id: big.id, user_id: p.id, status: i < 40 ? 'confirmed' : 'waitlist', created_at: new Date(Date.UTC(2026, 9, 1) + i * 60e3).toISOString() });
  }
  return { w, big, sessions };
}

test('sessions.list: a page of sessions, each with its first attendees and the full count', async () => {
  const { w, big } = classesWorld();
  const r = await call(w, 'sessions.list', { scope: 'upcoming', limit: 25, offset: 25, attendees_limit: 25 });
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.total, r.body.sessions.length, r.body.offset], [30, 5, 25]);
  const first = await call(w, 'sessions.list', { scope: 'upcoming', limit: 25, attendees_limit: 25 });
  const s = first.body.sessions.find((x) => x.id === big.id);
  assert.equal(s.registrations.length, 25);
  assert.equal(s.registrations_total, 42);
  assert.deepEqual([s.confirmed, s.waitlist], [40, 2], 'counts cover everyone');
  assert.ok(s.registrations.every((x) => x.status === 'confirmed'), 'confirmed seats first');
  const old = await call(w, 'sessions.list', { scope: 'upcoming' });
  assert.equal(old.body.sessions.length, 30, 'no limit: every session, as before');
  assert.equal(old.body.sessions.find((x) => x.id === big.id).registrations.length, 42);
  const csv = await call(w, 'sessions.list', { id: big.id, format: 'csv', limit: 25 });
  assert.equal(String(csv.body).trim().split('\r\n').length - 1, 42, 'the attendee CSV has everyone');
  assert.ok(!String(csv.body).includes('Secret'), 'and no address');
});

test('sessions.attendees: one page of one class, waitlist after the confirmed seats; staff only', async () => {
  const { w, big } = classesWorld();
  const p2 = await call(w, 'sessions.attendees', { id: big.id, limit: 25, offset: 25 });
  assert.equal(p2.status, 200);
  assert.deepEqual([p2.body.total, p2.body.rows.length, p2.body.offset, p2.body.confirmed, p2.body.waitlist], [42, 17, 25, 40, 2]);
  assert.deepEqual(p2.body.rows.slice(-2).map((x) => x.status), ['waitlist', 'waitlist']);
  assert.equal(p2.body.rows[0].email, 'a025@x.org', 'oldest seat first');
  assert.ok(!JSON.stringify(p2.body).includes('Secret'), 'no class address in the attendee list');
  const fifty = await call(w, 'sessions.attendees', { id: big.id, limit: 50 });
  assert.equal(fifty.body.rows.length, 42);
  assert.equal((await call(w, 'sessions.attendees', { id: 'nope', limit: 25 })).body.error, 'bad_id');
  assert.equal((await call(w, 'sessions.attendees', { id: uuid(), limit: 25 })).status, 404);
  assert.equal((await call(w, 'sessions.attendees', { id: big.id }, null)).status, 401);
});

test('founders.review: sort and paging; without a limit the old answer', async () => {
  const donations = Array.from({ length: 30 }, (_, i) => ({ id: uuid(), status: 'refunded', founder_number: 30 - i, amount_cents: 360000 + i * 100, refunded_cents: 360000, refunded_at: '2026-0' + (1 + (i % 9)) + '-02T10:00:00Z', donor_id: null, donor_email: 'f' + pad(i) + '@x.org' }));
  donations.push({ id: uuid(), status: 'completed', founder_number: 99, amount_cents: 360000, donor_id: null, donor_email: 'keep@x.org' });
  const w = toolsWorld({ donations });
  const r = await call(w, 'founders.review', { sort: 'seat', dir: 'asc', limit: 25, offset: 25 });
  assert.deepEqual([r.body.total, r.body.seats.length], [30, 5]);
  assert.deepEqual(r.body.seats.map((x) => x.founder_number), [26, 27, 28, 29, 30]);
  const amt = await call(w, 'founders.review', { sort: 'amount', dir: 'desc', limit: 25 });
  assert.equal(amt.body.seats[0].amount_cents, 360000 + 29 * 100);
  const old = await call(w, 'founders.review');
  assert.equal(old.body.seats.length, 30);
  assert.deepEqual(old.body.seats.slice(0, 3).map((x) => x.founder_number), [1, 2, 3], 'seat order as before');
});

test('the new paging actions refuse a visitor', async () => {
  const w = toolsWorld();
  for (const a of ['members.list', 'sessions.list', 'sessions.attendees', 'founders.review', 'donations.list', 'inbox.list']) {
    assert.equal((await call(w, a, { limit: 25 }, null)).status, 401, a);
  }
});
