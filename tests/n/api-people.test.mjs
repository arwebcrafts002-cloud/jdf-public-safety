// Lane N: /api/admin-people additions (member status filter, more sorts, Emails sent + exact preview). Offline.
import test from 'node:test';
import assert from 'node:assert/strict';
import { require, makeDb, mockRes, setEnv, req, uuid } from '../g/fake.mjs';

const handler = require('../../api/admin-people.js');
const L = handler.lib;
const staff = async () => ({ ok: true, userId: '00000000-0000-4000-8000-0000000000aa', email: 'staff@example.org' });
const notStaff = async () => ({ ok: false, status: 403, error: 'not_staff' });
const run = async (db, body, requireStaff = staff) => { setEnv(); const res = mockRes(); await handler(req(body), res, { ctx: { db }, requireStaff }); return res; };
const P = (email, extra = {}) => Object.assign({ email, name: '', tags: [], staff_tags: [], gifts: 0, lifetime_cents: 0, this_year_cents: 0, active_monthly_cents: 0, merged_from: [], member_status: null }, extra);

test('people: filter by member status, including "no account"', () => {
  const people = [P('a@x.org', { member_status: 'approved' }), P('b@x.org', { member_status: 'pending' }), P('c@x.org', { member_status: 'blocked' }), P('d@x.org')];
  const ids = (f) => L.filterPeople(people, f, null).map((p) => p.email).sort();
  assert.deepEqual(ids({ status: 'pending' }), ['b@x.org']);
  assert.deepEqual(ids({ status: 'approved' }), ['a@x.org']);
  assert.deepEqual(ids({ status: 'none' }), ['d@x.org']);
  assert.deepEqual(ids({ status: 'all' }), ['a@x.org', 'b@x.org', 'c@x.org', 'd@x.org']);
  assert.deepEqual(ids({ status: 'pending', tags: [] }), ['b@x.org']);
});

test('people: every column sorts (name, email, tags, gifts, lifetime, last gift, member status)', () => {
  const people = [
    P('a@x.org', { name: 'Zed', tags: ['Donor'], gifts: 1, lifetime_cents: 100, last_gift_at: '2026-01-01T00:00:00Z', member_status: 'pending' }),
    P('b@x.org', { name: 'Amy', tags: ['Newsletter'], gifts: 9, lifetime_cents: 900, last_gift_at: '2026-03-01T00:00:00Z', member_status: 'approved' }),
    P('c@x.org', { name: 'Moe', tags: [], gifts: 3, lifetime_cents: 300, last_gift_at: '2026-02-01T00:00:00Z' }),
  ];
  const by = (sort, dir) => L.filterPeople(people, { sort, dir }, null).map((p) => p.name);
  assert.deepEqual(by('name', 'asc'), ['Amy', 'Moe', 'Zed']);
  assert.deepEqual(by('email', 'desc'), ['Moe', 'Amy', 'Zed']);
  assert.deepEqual(by('gifts', 'desc'), ['Amy', 'Moe', 'Zed']);
  assert.deepEqual(by('lifetime', 'asc'), ['Zed', 'Moe', 'Amy']);
  assert.deepEqual(by('last_gift', 'desc'), ['Amy', 'Moe', 'Zed']);
  assert.deepEqual(by('status', 'asc'), ['Moe', 'Amy', 'Zed']);
  assert.deepEqual(by('tags', 'asc'), ['Moe', 'Zed', 'Amy']);
});

test('the people list action passes the status filter and sort through', async () => {
  const db = makeDb({ people: [P('a@x.org', { member_status: 'pending' }), P('b@x.org', { member_status: 'approved' })], staff_audit: [] });
  const r = await run(db, { action: 'list', status: 'pending', sort: 'name' });
  assert.equal(r.code, 200);
  assert.deepEqual(r.body.rows.map((p) => p.email), ['a@x.org']);
});

test('sentTo: matches one address among several, ignoring case', () => {
  assert.ok(L.sentTo('Dana@X.org', ['dana@x.org']));
  assert.ok(L.sentTo('a@x.org, dana@x.org', ['dana@x.org']));
  assert.ok(!L.sentTo('bigdana@x.org', ['dana@x.org']), 'a longer address that merely contains it is not a match');
  assert.ok(!L.sentTo('', ['dana@x.org']));
});

const SENDS = (extra = []) => [
  { id: uuid(), created_at: '2026-11-10T10:00:00Z', template: 'donation-receipt', to_email: 'new@x.org', subject: 'Your receipt', status: 'sent', error: null, is_test: false, data: { first_name: 'Dana' }, html: '<p>Thank you, Dana. SAVED</p>' },
  { id: uuid(), created_at: '2026-11-01T10:00:00Z', template: 'member-approved', to_email: 'old@x.org', subject: 'You are approved', status: 'sent', error: null, is_test: false, data: null, html: null },
  { id: uuid(), created_at: '2026-10-01T10:00:00Z', template: 'donation-receipt', to_email: 'someone-else@x.org', subject: 'Not yours', status: 'sent', error: null, is_test: false, data: null, html: '<p>other</p>' },
  { id: uuid(), created_at: '2026-10-15T10:00:00Z', template: 'training-reminder', to_email: 'new@x.org, staff@example.org', subject: 'Reminder', status: 'failed', error: 'resend 422', is_test: false, data: null, html: null },
].concat(extra);
const world = (sends = SENDS()) => makeDb({
  people: [P('new@x.org', { name: 'Dana' })], people_merges: [{ from_email: 'old@x.org', into_email: 'new@x.org' }], email_sends: sends, staff_audit: [],
}, { rpcs: { person_key: (b) => (b.p === 'old@x.org' ? 'new@x.org' : b.p) } });

test('emails: every send to any address of the person, newest first, no bodies', async () => {
  const r = await run(world(), { action: 'emails', email: 'old@x.org' });
  assert.equal(r.code, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.emails.map((e) => e.subject), ['Your receipt', 'You are approved', 'Reminder']);
  assert.deepEqual(r.body.emails.map((e) => e.status), ['sent', 'sent', 'failed']);
  assert.deepEqual(r.body.emails.map((e) => e.saved), [true, false, false]);
  assert.ok(!JSON.stringify(r.body).includes('SAVED'), 'the list never carries message bodies');
  assert.ok(r.body.emails.every((e) => !('html' in e) && !('data' in e)));
});

test('emails: a stranger who only shares a prefix is not included', async () => {
  const db = world(SENDS([{ id: uuid(), created_at: '2026-11-11T10:00:00Z', template: 'x', to_email: 'xnew@x.org', subject: 'Not Dana', status: 'sent', is_test: false }]));
  const r = await run(db, { action: 'emails', email: 'new@x.org' });
  assert.ok(!r.body.emails.some((e) => e.subject === 'Not Dana'));
});

test('emails: works before db/staff-app.sql (no html column)', async () => {
  const db = makeDb({ people: [P('new@x.org')], people_merges: [], email_sends: SENDS(), staff_audit: [] },
    { missing: { email_sends: ['html'] }, rpcs: { person_key: (b) => b.p } });
  const r = await run(db, { action: 'emails', email: 'new@x.org' });
  assert.equal(r.code, 200);
  assert.equal(r.body.emails.length, 2);
  assert.ok(r.body.emails.every((e) => e.saved === false));
});

test('email.get: the exact saved message', async () => {
  const db = world();
  const id = db.t.email_sends[0].id;
  const r = await run(db, { action: 'email.get', id });
  assert.equal(r.code, 200);
  assert.equal(r.body.available, true);
  assert.equal(r.body.source, 'saved');
  assert.ok(r.body.html.includes('SAVED'));
  assert.equal(r.body.subject, 'Your receipt');
});

test('email.get: an older row with merge data is rebuilt from its template', async () => {
  const id = uuid();
  const db = world(SENDS([{ id, created_at: '2026-11-12T00:00:00Z', template: 'member-approved', to_email: 'new@x.org', subject: 'You are approved', status: 'sent', is_test: false,
    data: { first_name: 'Dana', schedule_url: 'https://example.org/trainings.html' }, html: null }]));
  const r = await run(db, { action: 'email.get', id });
  assert.equal(r.code, 200);
  assert.equal(r.body.available, true);
  assert.equal(r.body.source, 'rebuilt');
  assert.ok(r.body.html.includes('Dana'), 'merge data filled in');
  assert.ok(!r.body.html.includes('{{'), 'no unfilled tags');
  assert.match(r.body.note, /Rebuilt/);
});

test('email.get: nothing saved says so in the words the brief gives', async () => {
  const db = world();
  const r = await run(db, { action: 'email.get', id: db.t.email_sends[1].id });
  assert.equal(r.code, 200);
  assert.equal(r.body.available, false);
  assert.equal(r.body.html, '');
  assert.equal(r.body.note, 'Preview not available for emails sent before 13 Nov 2026.');
});

test('email.get: a bad id, an unknown id, and a non-staff caller', async () => {
  const db = world();
  assert.equal((await run(db, { action: 'email.get', id: 'nope' })).body.error, 'bad_id');
  assert.equal((await run(db, { action: 'email.get', id: uuid() })).body.error, 'not_found');
  assert.equal((await run(db, { action: 'email.get', id: db.t.email_sends[0].id }, notStaff)).code, 403);
  assert.equal((await run(db, { action: 'emails', email: 'new@x.org' }, notStaff)).code, 403);
});

test('profile: gifts carry the receipt link when the column exists, and the profile still loads without it', async () => {
  const seed = (cols) => ({
    people: [P('new@x.org', { name: 'Dana', profile_id: 'p1' })], people_merges: [], donors: [], subscriptions: [], profiles: [], registrations: [], contact_messages: [], concern_reports: [], subscribers: [], funds: [], staff_audit: [],
    donations: [{ id: uuid(), donor_id: null, donor_email: 'new@x.org', paid_at: '2026-11-01T00:00:00Z', amount_cents: 2500, refunded_cents: 0, status: 'completed', frequency: 'once', fund: 'general', ...cols }],
  });
  const withCol = await run(makeDb(seed({ receipt_url: 'https://squareup.com/receipt/x' }), { rpcs: { person_key: (b) => b.p } }), { action: 'get', email: 'new@x.org' });
  assert.equal(withCol.code, 200, JSON.stringify(withCol.body));
  assert.equal(withCol.body.gifts[0].receipt_url, 'https://squareup.com/receipt/x');
  const without = await run(makeDb(seed({}), { missing: { donations: ['receipt_url'] }, rpcs: { person_key: (b) => b.p } }), { action: 'get', email: 'new@x.org' });
  assert.equal(without.code, 200, JSON.stringify(without.body));
  assert.equal(without.body.gifts.length, 1);
});

test('people: "new donors" filter keeps people whose first gift is on or after the day (Los Angeles)', () => {
  const people = [
    P('new@x.org', { first_gift_at: '2026-11-03T18:00:00Z' }),
    P('edge@x.org', { first_gift_at: '2026-11-01T06:30:00Z' }),   // 31 Oct 23:30 in Los Angeles
    P('old@x.org', { first_gift_at: '2025-05-03T18:00:00Z' }),
    P('never@x.org'),
  ];
  assert.deepEqual(L.filterPeople(people, { first_from: '2026-11-01' }, null).map((p) => p.email), ['new@x.org']);
  assert.deepEqual(L.filterPeople(people, { first_from: '2026-10-31', sort: 'first_gift', dir: 'desc' }, null).map((p) => p.email), ['new@x.org', 'edge@x.org']);
});
