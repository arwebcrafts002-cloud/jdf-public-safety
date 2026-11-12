// Lane W: /api/admin-tools and the calendar fields (audience, category, publish_at), the staff calendar range, and
// what happens before db/calendar.sql is applied. Offline: the in-memory database of lane C (tests/c/fake-db.mjs).
// Run: node --test tests/w/
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { makeFakeDb, makeSender, makeRes, uuid } from '../c/fake-db.mjs';
const require = createRequire(import.meta.url);
const handler = require('../../api/admin-tools.js');
const A = handler.lib;
const T = require('../../api/training-notify.js').lib;

const H = 3600e3;
const NOW = new Date('2026-11-12T20:00:00.000Z');
Object.assign(process.env, { SUPABASE_URL: 'https://example.invalid', SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_test', RESEND_API_KEY: 'test', EMAIL_FROM: 'JDF <test@example.org>', SITE_URL: 'https://example.org' });
delete process.env.STAFF_NOTIFY_TO;

function world(missing = {}, wrap) {
  const track = { id: uuid(), slug: 'self-defense-women', name: 'Self-defense for women', audience: 'Women', sort: 7 };
  const p = (name, status, role) => ({ id: uuid(), email: name + '@example.com', full_name: name + ' Tester', phone: '555', status, role: role || 'member', created_at: NOW.toISOString() });
  const staff = p('staffy', 'approved', 'staff'), m1 = p('alma', 'approved');
  const sess = (o) => Object.assign({ id: uuid(), track_id: track.id, title: null, capacity: 10, price_cents: 0, status: 'scheduled', area: 'Pico-Robertson', updated_at: NOW.toISOString(), cancelled_at: null }, o);
  const booked = sess({ title: 'Booked class', starts_at: new Date(NOW.getTime() + 5 * 24 * H).toISOString(), ends_at: new Date(NOW.getTime() + (5 * 24 + 1.5) * H).toISOString() });
  const empty = sess({ title: 'Empty class', starts_at: new Date(NOW.getTime() + 9 * 24 * H).toISOString(), ends_at: new Date(NOW.getTime() + (9 * 24 + 1) * H).toISOString() });
  const draft = sess({ title: 'Draft night', status: 'draft', starts_at: new Date(NOW.getTime() + 3 * 24 * H).toISOString(), ends_at: new Date(NOW.getTime() + (3 * 24 + 2) * H).toISOString(), audience: 'everyone', category: 'community-event' });
  const later = sess({ title: 'Teen martial arts', starts_at: new Date(NOW.getTime() + 13 * 24 * H).toISOString(), ends_at: new Date(NOW.getTime() + (13 * 24 + 1) * H).toISOString(), audience: 'teens', category: 'martial-arts', publish_at: new Date(NOW.getTime() + 8 * 24 * H).toISOString() });
  const gone = sess({ title: 'Cancelled walk', status: 'cancelled', starts_at: new Date(NOW.getTime() + 7 * 24 * H).toISOString(), ends_at: new Date(NOW.getTime() + (7 * 24 + 1) * H).toISOString() });
  const far = sess({ title: 'Far away', starts_at: new Date(NOW.getTime() + 200 * 24 * H).toISOString(), ends_at: new Date(NOW.getTime() + (200 * 24 + 1) * H).toISOString() });
  const all = [booked, empty, draft, later, gone, far];
  const db = makeFakeDb({
    training_tracks: [track], profiles: [staff, m1], training_sessions: all,
    session_locations: all.map((s) => ({ session_id: s.id, venue: 'Hall', address: '1 Secret St', arrival_notes: '' })),
    registrations: [{ id: uuid(), session_id: booked.id, user_id: m1.id, status: 'confirmed', created_at: NOW.toISOString(), notified_at: NOW.toISOString(), promoted_at: null, reminder_sent_at: null }],
  }, missing);
  db.addUser('t-staff', { id: staff.id, email: staff.email, email_confirmed_at: NOW.toISOString() });
  db.addUser('t-member', { id: m1.id, email: m1.email, email_confirmed_at: NOW.toISOString() });
  return { db: wrap ? wrap(db) : db, raw: db, track, booked, empty, draft, later, gone, far };
}

async function call(w, action, params = {}, token = 't-staff') {
  const res = makeRes(), sender = makeSender();
  await handler({ method: 'POST', headers: { authorization: 'Bearer ' + token }, body: Object.assign({ action }, params) }, res, { ctx: { db: w.db, send: sender, now: () => NOW } });
  return { status: res.statusCode, body: res.body, sent: sender.sent };
}
const base = (w, o) => Object.assign({ track_id: w.track.id, date: '2026-12-03', start: '18:30', length_minutes: 90, capacity: 12, price: '0', status: 'scheduled', area: 'Beverlywood', venue: 'V', address: 'A 1', arrival_notes: '' }, o);

test('parseCalendarInput: keys or labels, Los Angeles publish time, before the class, nothing sent = nothing changed', () => {
  const start = T.laToUtc('2026-12-03', '18:30').toISOString();
  const ok = A.parseCalendarInput({ audience: 'Women', category: 'Situational awareness', publish_at: '2026-12-01T09:00' }, start);
  assert.deepEqual(ok, { errors: [], fields: { audience: 'women', category: 'situational-awareness', publish_at: '2026-12-01T17:00:00.000Z' } });
  assert.deepEqual(A.parseCalendarInput({}, start), { errors: [], fields: {} }, 'fields not sent are left alone');
  assert.deepEqual(A.parseCalendarInput({ audience: '', category: null, publish_at: '' }, start).fields, { audience: null, category: null, publish_at: null }, 'empty clears');
  assert.deepEqual(A.parseCalendarInput({ audience: 'adults', category: 'yoga' }, start).errors, ['audience', 'category']);
  assert.deepEqual(A.parseCalendarInput({ publish_at: '2026-12-03T18:30' }, start).errors, ['publish'], 'at the start time is too late');
  assert.deepEqual(A.parseCalendarInput({ publish_at: 'next tuesday' }, start).errors, ['publish']);
  assert.equal(A.parseCalendarInput({ publish_at: '2026-11-20T17:00:00.000Z' }, start).fields.publish_at, '2026-11-20T17:00:00.000Z', 'a full ISO time is taken as is');
  assert.equal(A.parseCalendarInput({ publish_at: '2026-07-01T09:00' }, start).fields.publish_at, '2026-07-01T16:00:00.000Z', 'summer: daylight time');
});

test('save: a new session keeps who it is for, its type and its publish time; the list says it is not published yet', async () => {
  const w = world();
  const r = await call(w, 'sessions.save', base(w, { audience: 'women', category: 'self-defense', publish_at: '2026-12-01T09:00' }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.calendar_saved, undefined);
  const row = w.raw.tables.training_sessions.find((s) => s.id === r.body.id);
  assert.deepEqual([row.audience, row.category, row.publish_at], ['women', 'self-defense', '2026-12-01T17:00:00.000Z']);
  assert.equal(w.raw.tables.staff_audit.at(-1).detail.publish_at, '2026-12-01T17:00:00.000Z');
  const v = (await call(w, 'sessions.list', { scope: 'upcoming' })).body.sessions.find((s) => s.id === r.body.id);
  assert.deepEqual([v.audience, v.audience_key, v.category, v.published, v.publish_local, v.publish_short], ['Women', 'women', 'self-defense', false, '2026-12-01T09:00', 'Dec 1']);
  assert.match(v.publish_text, /Tuesday, December 1, 2026 at 9:00/);
  const bad = await call(w, 'sessions.save', base(w, { audience: 'adults', publish_at: '2026-12-05T09:00' }));
  assert.equal(bad.status, 422);
  assert.deepEqual(bad.body.fields.sort(), ['audience', 'publish']);
});

test('save: a session members already hold seats in cannot be hidden behind a later publish time', async () => {
  const w = world();
  const s = (await call(w, 'sessions.list')).body.sessions.find((x) => x.id === w.booked.id);
  const hide = await call(w, 'sessions.save', Object.assign({}, s, { price: 0, publish_at: '2026-11-15T09:00' }));
  assert.equal(hide.status, 409);
  assert.equal(hide.body.error, 'already_visible');
  assert.equal(w.raw.tables.training_sessions.find((x) => x.id === w.booked.id).publish_at, undefined, 'nothing written');
  const e = (await call(w, 'sessions.list')).body.sessions.find((x) => x.id === w.empty.id);
  const ok = await call(w, 'sessions.save', Object.assign({}, e, { price: 0, publish_at: '2026-11-15T09:00', audience: 'kids' }));
  assert.equal(ok.status, 200, 'nobody is registered: staff may move it back to "scheduled to post"');
  assert.equal(w.raw.tables.training_sessions.find((x) => x.id === w.empty.id).publish_at, '2026-11-15T17:00:00.000Z');
  // Moving an already-later publish time to another later time is fine even with nobody registered or not.
  const l = (await call(w, 'sessions.list')).body.sessions.find((x) => x.id === w.later.id);
  assert.equal((await call(w, 'sessions.save', Object.assign({}, l, { price: 0, publish_at: '2026-11-22T09:00' }))).status, 200);
  // Publishing now (empty) is always allowed.
  assert.equal((await call(w, 'sessions.save', Object.assign({}, l, { price: 0, publish_at: '' }))).status, 200);
  assert.equal(w.raw.tables.training_sessions.find((x) => x.id === w.later.id).publish_at, null);
});

test('sessions.calendar: every state in the range, counts but no attendee details, staff only, bounded range', async () => {
  const w = world();
  const r = await call(w, 'sessions.calendar', { from: '2026-11-01', to: '2026-12-05' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const names = r.body.sessions.map((s) => s.title).sort();
  assert.deepEqual(names, ['Booked class', 'Cancelled walk', 'Draft night', 'Empty class', 'Teen martial arts'], 'drafts, later and cancelled included; outside the range not');
  assert.ok(r.body.sessions.every((s) => Array.isArray(s.registrations) && s.registrations.length === 0), 'no attendee names or emails');
  const booked = r.body.sessions.find((s) => s.title === 'Booked class');
  assert.equal(booked.confirmed, 1);
  const later = r.body.sessions.find((s) => s.title === 'Teen martial arts');
  assert.deepEqual([later.published, later.audience_key, later.category], [false, 'teens', 'martial-arts']);
  assert.equal(r.body.calendar_fields, true);
  assert.equal((await call(w, 'sessions.calendar', { from: '2026-11-01', to: '2027-03-01' })).status, 400, 'more than about three months at once');
  assert.equal((await call(w, 'sessions.calendar', { from: '2026-12-01', to: '2026-11-01' })).status, 400);
  assert.equal((await call(w, 'sessions.calendar', { from: 'x', to: '2026-11-01' })).status, 400);
  assert.equal((await call(w, 'sessions.calendar', { from: '2026-11-01', to: '2026-11-30' }, 't-member')).status, 403, 'a member cannot read the staff calendar');
});

test('before db/calendar.sql is applied: lists and saves still work, and a future publish time is never dropped silently', async () => {
  const cols = ['audience', 'category', 'publish_at'];
  // Reads of the new columns fail like PostgREST (42703); writes that carry them fail like PostgREST (PGRST204).
  const wrap = (db) => Object.assign({}, db, {
    rest: async (path, o = {}) => {
      if (o.body && typeof o.body === 'object' && cols.some((c) => c in o.body)) throw Object.assign(new Error('column'), { code: 'PGRST204', status: 400 });
      return db.rest(path, o);
    },
  });
  const plain = world({ training_sessions: cols });
  const strip = (t) => t.training_sessions.forEach((s) => cols.forEach((c) => delete s[c]));
  strip(plain.raw.tables);
  const w = Object.assign(plain, { db: wrap(plain.raw) });
  const list = await call(w, 'sessions.list', { scope: 'upcoming' });
  assert.equal(list.status, 200, JSON.stringify(list.body));
  assert.ok(list.body.sessions.length >= 2 && list.body.sessions.every((s) => s.audience_key === null && s.publish_at === null));
  const cal = await call(w, 'sessions.calendar', { from: '2026-11-01', to: '2026-12-05' });
  assert.equal(cal.status, 200);
  assert.equal(cal.body.calendar_fields, false);
  const saved = await call(w, 'sessions.save', base(w, { audience: 'women', category: 'self-defense', publish_at: '' }));
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.calendar_saved, false, 'staff are told the new fields were not kept');
  const refused = await call(w, 'sessions.save', base(w, { publish_at: '2026-12-01T09:00' }));
  assert.equal(refused.status, 409, 'a future publish time cannot be dropped: it would publish the session now');
  assert.deepEqual([refused.body.error, refused.body.column], ['column_missing', 'publish_at']);
});

test('the staff dashboard is untouched by the new columns (it never selects them)', async () => {
  const w = world({ training_sessions: ['audience', 'category', 'publish_at'] });
  const d = await call(w, 'dashboard.stats');
  assert.equal(d.status, 200);
  assert.ok(!d.body.missing.includes('training_sessions'));
});
