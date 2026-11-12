// Offline tests: Los Angeles date handling and the address-reveal rule. Run: node --test tests/c/
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const T = require('../../api/training-notify.js').lib;
const A = require('../../api/admin-tools.js').lib;
const U = require('../../js/staff-app.js');

const iso = (d) => (d ? d.toISOString() : d);
const H = 3600e3;

test('laToUtc: winter (PST, UTC-8) and summer (PDT, UTC-7)', () => {
  assert.equal(iso(T.laToUtc('2026-12-03', '18:30')), '2026-12-04T02:30:00.000Z');
  assert.equal(iso(T.laToUtc('2026-07-04', '09:00')), '2026-07-04T16:00:00.000Z');
  assert.equal(iso(T.laToUtc('2027-01-01', '00:00')), '2027-01-01T08:00:00.000Z');
});

test('laToUtc: the day clocks spring forward (8 March 2026)', () => {
  assert.equal(iso(T.laToUtc('2026-03-08', '01:30')), '2026-03-08T09:30:00.000Z', 'before the jump is still PST');
  assert.equal(iso(T.laToUtc('2026-03-08', '02:30')), '2026-03-08T10:30:00.000Z', 'a time that does not exist moves forward to 03:30 PDT');
  assert.equal(iso(T.laToUtc('2026-03-08', '03:00')), '2026-03-08T10:00:00.000Z', 'after the jump is PDT');
  assert.equal(iso(T.laToUtc('2026-03-08', '18:00')), '2026-03-09T01:00:00.000Z');
});

test('laToUtc: the day clocks fall back (1 November 2026)', () => {
  assert.equal(iso(T.laToUtc('2026-11-01', '00:30')), '2026-11-01T07:30:00.000Z');
  assert.equal(iso(T.laToUtc('2026-11-01', '01:30')), '2026-11-01T08:30:00.000Z', 'a repeated time means the first one (PDT)');
  assert.equal(iso(T.laToUtc('2026-11-01', '02:00')), '2026-11-01T10:00:00.000Z', 'after the change is PST');
  assert.equal(iso(T.laToUtc('2026-11-01', '18:00')), '2026-11-02T02:00:00.000Z');
});

test('laToUtc: rejects impossible input', () => {
  for (const [d, t] of [['2026-02-30', '09:00'], ['2026-13-01', '09:00'], ['2026-06-01', '24:00'], ['2026-06-01', '9:00'], ['06/01/2026', '09:00'], ['', ''], [null, null]]) {
    assert.equal(T.laToUtc(d, t), null, d + ' ' + t);
  }
  assert.ok(T.laToUtc('2028-02-29', '10:00'), 'leap day is fine');
});

test('laWall turns an instant back into the Los Angeles date and time staff typed', () => {
  for (const [d, t] of [['2026-12-03', '18:30'], ['2026-07-04', '09:00'], ['2026-11-01', '01:30'], ['2026-03-08', '03:15'], ['2026-12-31', '23:59']]) {
    const w = T.laWall(T.laToUtc(d, t));
    assert.equal(w.date + ' ' + w.time, d + ' ' + t);
  }
});

test('nextDay and dateRange (whole Los Angeles days, both ends included)', () => {
  assert.equal(T.nextDay('2026-12-31'), '2027-01-01');
  assert.equal(T.nextDay('2028-02-28'), '2028-02-29');
  assert.deepEqual(A.dateRange('2026-11-01', '2026-11-30'), { from: '2026-11-01T07:00:00.000Z', to: '2026-12-01T08:00:00.000Z' });
  assert.deepEqual(A.dateRange('', 'junk'), { from: null, to: null });
  const r = A.dateRange('2026-11-11', '2026-11-11');
  assert.ok(A.inRange('2026-11-12T07:59:00Z', r), '11:59 PM on the 11th in LA is inside');
  assert.ok(!A.inRange('2026-11-12T08:00:00Z', r), 'midnight on the 12th in LA is outside');
  assert.ok(!A.inRange('2026-11-11T07:59:00Z', r), '11:59 PM on the 10th in LA is outside');
});

test('date and time wording in emails', () => {
  assert.equal(T.fmtDate('2026-12-04T02:30:00Z'), 'Thursday, December 3, 2026');
  assert.equal(T.fmtTime('2026-12-04T02:30:00Z'), '6:30 PM');
  assert.equal(T.fmtStamp('2026-07-04T16:00:00Z'), 'Saturday, July 4, 2026 at 9:00 AM');
  assert.equal(T.fmtLength(90), '1 hour 30 minutes');
  assert.equal(T.fmtLength(60), '1 hour');
  assert.equal(T.fmtLength(45), '45 minutes');
  assert.equal(T.fmtLength(121), '2 hours 1 minute');
  assert.equal(T.lengthMinutes({ starts_at: '2026-12-04T02:30:00Z', ends_at: '2026-12-04T04:00:00Z' }), 90);
});

test('staff page quick ranges (Los Angeles calendar)', () => {
  assert.deepEqual(U.rangeFor('month', '2026-11-11'), { from: '2026-11-01', to: '2026-11-11' });
  assert.deepEqual(U.rangeFor('last-month', '2026-11-11'), { from: '2026-10-01', to: '2026-10-31' });
  assert.deepEqual(U.rangeFor('last-month', '2027-01-05'), { from: '2026-12-01', to: '2026-12-31' });
  assert.deepEqual(U.rangeFor('last-month', '2028-03-10'), { from: '2028-02-01', to: '2028-02-29' });
  assert.deepEqual(U.rangeFor('year', '2026-11-11'), { from: '2026-01-01', to: '2026-11-11' });
  assert.deepEqual(U.rangeFor('all', '2026-11-11'), { from: '', to: '' });
});

/* ---------------- reveal rule ---------------- */
// The session as the database returns it: reveal_at = starts_at - address_reveal_hours() (24).
const session = (startsAt, extra) => Object.assign({ id: 's1', status: 'scheduled', starts_at: startsAt, reveal_at: new Date(new Date(startsAt).getTime() - 24 * H).toISOString() }, extra);
const seat = (status, extra) => Object.assign({ id: 'r1', status, profiles: { status: 'approved', email: 'm@example.com' } }, extra);
const start = '2026-12-04T02:30:00.000Z';
const at = (offsetHours) => new Date(new Date(start).getTime() + offsetHours * H);

test('reveal: the address is hidden until 24 hours before class, then visible', () => {
  const s = session(start);
  assert.equal(T.revealHours(s), 24);
  assert.equal(T.locationVisible(s, seat('confirmed'), at(-24 * 5)), false, 'five days before');
  assert.equal(T.locationVisible(s, seat('confirmed'), at(-24 - 1 / 60)), false, 'one minute before the window');
  assert.equal(T.locationVisible(s, seat('confirmed'), at(-24)), true, 'exactly 24 hours before');
  assert.equal(T.locationVisible(s, seat('confirmed'), at(-1)), true, 'one hour before');
  assert.equal(T.locationVisible(s, seat('confirmed'), at(2)), true, 'during class');
  assert.equal(T.locationVisible(s, seat('confirmed'), at(24)), false, 'a day after the start');
});

test('reveal: only a confirmed seat, a scheduled class and an approved member', () => {
  const s = session(start), now = at(-2);
  assert.equal(T.locationVisible(s, seat('waitlist'), now), false, 'waitlist');
  assert.equal(T.locationVisible(s, seat('cancelled'), now), false, 'cancelled seat');
  assert.equal(T.locationVisible(s, null, now), false, 'no seat');
  assert.equal(T.locationVisible(session(start, { status: 'cancelled' }), seat('confirmed'), now), false, 'cancelled class');
  assert.equal(T.locationVisible(session(start, { status: 'draft' }), seat('confirmed'), now), false, 'draft class');
  assert.equal(T.locationVisible(s, seat('confirmed', { profiles: { status: 'blocked' } }), now), false, 'blocked member');
  assert.equal(T.locationVisible(session(start, { reveal_at: null }), seat('confirmed'), now), false, 'no reveal time from the database means no address');
});

test('reveal: the number comes from the database, not from JavaScript', () => {
  // If address_reveal_hours() were changed to 48, the server follows reveal_at without any code change.
  const s = session(start, { reveal_at: new Date(new Date(start).getTime() - 48 * H).toISOString() });
  assert.equal(T.revealHours(s), 48);
  assert.equal(T.locationVisible(s, seat('confirmed'), at(-30)), true);
  assert.match(T.calendarUrl(s), /48%20hours/);
});

test('reminder is due once, inside the window, before class', () => {
  const s = session(start);
  assert.equal(T.reminderDue(s, seat('confirmed'), at(-25)), false);
  assert.equal(T.reminderDue(s, seat('confirmed'), at(-23)), true);
  assert.equal(T.reminderDue(s, seat('confirmed', { reminder_sent_at: at(-23).toISOString() }), at(-22)), false, 'already sent');
  assert.equal(T.reminderDue(s, seat('confirmed'), at(0.5)), false, 'class has started');
  assert.equal(T.reminderDue(s, seat('waitlist'), at(-2)), false);
});

/* ---------------- session input and change wording ---------------- */
const now = new Date('2026-11-11T20:00:00Z');
const good = { track_id: '00000000-0000-4000-8000-000000000001', title: ' Self-defense for women ', date: '2026-12-03', start: '18:30', length_minutes: 90, capacity: 12, price: '0', status: 'scheduled', area: 'Pico-Robertson', venue: 'Hall', address: '1 Example St', arrival_notes: '' };

test('parseSessionInput: a good session', () => {
  const p = T.parseSessionInput(good, now);
  assert.deepEqual(p.errors, []);
  assert.equal(p.session.starts_at, '2026-12-04T02:30:00.000Z');
  assert.equal(p.session.ends_at, '2026-12-04T04:00:00.000Z');
  assert.equal(p.session.title, 'Self-defense for women');
  assert.equal(p.session.price_cents, 0);
  assert.equal(p.location.address, '1 Example St');
  assert.ok(!('address' in p.session) && !('venue' in p.session), 'the address never goes on the public session row');
});

test('parseSessionInput: refuses bad input', () => {
  const bad = (patch) => T.parseSessionInput(Object.assign({}, good, patch), now).errors;
  assert.deepEqual(bad({ track_id: 'x' }), ['type']);
  assert.deepEqual(bad({ date: '2026-02-30' }), ['date']);
  assert.deepEqual(bad({ length_minutes: 5 }), ['length']);
  assert.deepEqual(bad({ capacity: 0 }), ['capacity']);
  assert.deepEqual(bad({ capacity: 2.5 }), ['capacity']);
  assert.deepEqual(bad({ price: '-1' }), ['price']);
  assert.deepEqual(bad({ venue: '' }), ['location']);
  assert.deepEqual(bad({ venue: '', address: '', status: 'draft' }), [], 'a draft may wait for its location');
  assert.deepEqual(bad({ area: '123 Main Street' }), ['area'], 'an address typed into the public area field is refused');
  assert.deepEqual(bad({ date: '2026-11-01' }), ['past']);
});

test('parseSessionInput: a session that already started can still be corrected without moving it', () => {
  const p = T.parseSessionInput(Object.assign({}, good, { date: '2026-11-10' }), now, { existingStartsAt: T.laToUtc('2026-11-10', '18:30').toISOString() });
  assert.deepEqual(p.errors, []);
});

test('sessionChanges and the change email wording (never the address)', () => {
  const before = { title: 'A', track_id: 't1', starts_at: start, ends_at: '2026-12-04T04:00:00.000Z', session_locations: { venue: 'Hall', address: '1 Example St', arrival_notes: 'Gate B' } };
  const same = JSON.parse(JSON.stringify(before));
  assert.deepEqual(T.sessionChanges(before, same), []);
  const after = Object.assign(JSON.parse(JSON.stringify(before)), {
    title: 'B', track_id: 't2', starts_at: '2026-12-05T02:30:00.000Z', ends_at: '2026-12-05T05:00:00.000Z',
    session_locations: { venue: 'Secret Venue 77', address: '999 Hidden Road', arrival_notes: 'Knock twice' },
    training_tracks: { name: 'Self-defense for kids' }, reveal_at: '2026-12-04T02:30:00.000Z',
  });
  const changes = T.sessionChanges(before, after);
  assert.deepEqual(changes, ['time', 'length', 'title', 'type', 'location']);
  const text = T.changeLines(changes, after).join(' ');
  assert.match(text, /Friday, December 4, 2026 at 6:30 PM/);
  assert.match(text, /2 hours 30 minutes/);
  assert.match(text, /Self-defense for kids/);
  assert.match(text, /24 hours before class/);
  for (const secret of ['Secret Venue 77', '999 Hidden Road', 'Knock twice']) assert.ok(!text.includes(secret), 'change email leaks ' + secret);
});

test('calendar link has the time but never a location', () => {
  const s = session(start, { title: 'Awareness', ends_at: '2026-12-04T04:00:00.000Z', session_locations: { venue: 'Secret Venue 77', address: '999 Hidden Road' } });
  const u = T.calendarUrl(s);
  assert.match(u, /dates=20261204T023000Z\/20261204T040000Z/);
  assert.ok(!/location=/i.test(u) && !u.includes('Hidden') && !u.includes('Secret'));
});
