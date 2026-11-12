// Lane W: the calendar's pure helpers (js/calendar.js). Offline, no dependencies. Run: node --test tests/w/
// The component itself (month, week, list, dialog, keyboard, phone layout) is checked in a browser by tests/w/shots.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const C = require('../../js/calendar.js');
const U = C.util;
const H = 3600e3;

test('Los Angeles days: an evening class belongs to its Los Angeles date, across the end of daylight saving', () => {
  assert.equal(U.ymdOf('2026-11-14T03:00:00Z'), '2026-11-13', '7 pm Friday in Los Angeles is Saturday in UTC');
  assert.deepEqual(U.laParts('2026-11-01T08:30:00Z'), { ymd: '2026-11-01', min: 90 }, '1:30 am, daylight time');
  assert.deepEqual(U.laParts('2026-11-01T09:30:00Z'), { ymd: '2026-11-01', min: 90 }, '1:30 am again, standard time');
  assert.equal(U.timeShort('2026-11-14T02:30:00Z'), '6:30pm');
  assert.equal(U.timeShort('2026-11-14T18:00:00Z'), '10am');
  assert.equal(U.timeText('2026-11-14T02:30:00Z'), '6:30 PM');
});

test('calendar arithmetic: weeks start on Sunday, months have 4 to 6 rows, month steps keep the day where they can', () => {
  const nov = U.monthWeeks('2026-11-12');
  assert.equal(nov.length, 5);
  assert.deepEqual([nov[0][0], nov[4][6]], ['2026-11-01', '2026-12-05']);
  assert.equal(U.monthWeeks('2026-02-10').length, 4, 'February 2026 starts on a Sunday and has 28 days');
  assert.equal(U.monthWeeks('2026-08-01').length, 6, 'August 2026 starts on a Saturday');
  assert.equal(U.startOfWeek('2026-11-12'), '2026-11-08');
  assert.equal(U.addMonths('2026-12-31', 1), '2027-01-01');
  assert.equal(U.shiftMonthKeepDay('2026-01-31', 1), '2026-02-28');
  assert.equal(U.addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(U.weekTitle('2026-11-12'), 'Nov 8 to 14, 2026');
  assert.equal(U.weekTitle('2026-12-30'), 'Dec 27 to Jan 2, 2026 to 2027');
  assert.equal(U.monthTitle('2026-11-12'), 'November 2026');
  assert.equal(U.longDay('2026-11-13'), 'Friday, November 13');
  assert.equal(U.lengthText(90), '1 hour 30 minutes');
});

test('who it is for and the type, read from a class type when a session has none yet', () => {
  assert.equal(C.audienceFrom('Self-defense for women', 'Women'), 'women');
  assert.equal(C.audienceFrom('Self-defense for kids', 'Kids'), 'kids');
  assert.equal(C.audienceFrom('Martial arts', 'Kids and women'), 'everyone', 'two groups: everyone');
  assert.equal(C.audienceFrom('Self-defense', 'Adults'), 'everyone');
  assert.equal(C.audienceFrom('Self-defense for men', ''), 'men', '"men" is not found inside "women"');
  assert.equal(C.audienceFrom('Self-defense for women', ''), 'women');
  assert.equal(C.categoryFrom('Self-defense for kids'), 'self-defense');
  assert.equal(C.categoryFrom('awareness Awareness'), 'situational-awareness');
  assert.equal(C.categoryFrom('Firearms safety'), 'firearms-safety');
  assert.equal(C.categoryFrom('Martial arts'), 'martial-arts');
  assert.equal(C.categoryFrom('Ongoing training'), 'other');
});

test('a member row and a staff row become the same event shape', () => {
  const m = C.fromMember({ id: 's1', title: null, starts_at: '2026-11-14T02:30:00Z', ends_at: '2026-11-14T04:00:00Z', capacity: 12, price_cents: 0, area: 'Pico-Robertson', reveal_at: '2026-11-12T02:30:00Z', training_tracks: { name: 'Self-defense for women', audience: 'Women' } },
    { taken: 9, reg: { status: 'confirmed' }, loc: null });
  assert.equal(m.title, 'Self-defense for women');
  assert.deepEqual([m.audience, m.category, m.day, m.seatsLeft, m.mine, m.status], ['women', 'self-defense', '2026-11-13', 3, 'confirmed', 'scheduled']);
  const own = C.fromMember({ id: 's2', starts_at: '2026-11-20T18:00:00Z', capacity: 8, audience: 'teens', category: 'martial-arts', training_tracks: { name: 'Self-defense for kids', audience: 'Kids' } });
  assert.deepEqual([own.audience, own.category, own.endMs - own.startMs], ['teens', 'martial-arts', H], 'a session\'s own values win; no end time means one hour');
  const s = C.fromStaff({ id: 'x', name: 'Teen martial arts', track_name: 'Self-defense for kids', audience: 'Kids', audience_key: 'teens', category: 'martial-arts', status: 'scheduled', publish_at: '2026-11-20T17:00:00Z', starts_at: '2026-11-26T00:00:00Z', ends_at: '2026-11-26T01:00:00Z', capacity: 12, confirmed: 3, waitlist: 1, price_cents: 0 });
  assert.deepEqual([s.audience, s.category, s.taken, s.waitlist, s.publishAt], ['teens', 'martial-arts', 3, 1, '2026-11-20T17:00:00Z']);
});

test('states and filters: draft, scheduled to post later, published, cancelled', () => {
  const now = new Date('2026-11-12T20:00:00Z');
  const ev = (o) => U.norm(Object.assign({ id: 'e', start: '2026-11-25T00:00:00Z', audience: 'women', category: 'self-defense' }, o));
  assert.equal(U.stateOf(ev({ status: 'draft' }), now), 'draft');
  assert.equal(U.stateOf(ev({ status: 'cancelled', publishAt: '2026-11-20T00:00:00Z' }), now), 'cancelled');
  assert.equal(U.stateOf(ev({ publishAt: '2026-11-20T00:00:00Z' }), now), 'later');
  assert.equal(U.stateOf(ev({ publishAt: '2026-11-01T00:00:00Z' }), now), 'published');
  assert.equal(U.stateOf(ev({}), now), 'published');
  const hidden = { audience: { kids: true }, category: { 'firearms-safety': true }, state: { cancelled: true } };
  assert.equal(U.matches(ev({}), hidden, 'member', now), true);
  assert.equal(U.matches(ev({ audience: 'kids' }), hidden, 'member', now), false);
  assert.equal(U.matches(ev({ category: 'firearms-safety' }), hidden, 'member', now), false);
  assert.equal(U.matches(ev({ status: 'cancelled' }), hidden, 'staff', now), false, 'staff status filter');
  assert.equal(U.matches(ev({ status: 'cancelled' }), hidden, 'member', now), true, 'members have no status filter (they never get those rows)');
  assert.equal(U.norm({ id: 1, start: '2026-11-25T00:00:00Z', audience: 'pirates', category: 'juggling' }).audience, 'everyone', 'unknown values fall back');
});

/* ---------------- the address rule in calendar files and links ---------------- */
const start = Date.parse('2026-11-14T02:30:00Z');
const place = { venue: 'Hall, East', address: '1 Main St; Unit 2', arrival_notes: 'Bring water' };
const seat = (o) => U.norm(Object.assign({ id: 's1', title: 'Self-defense for women', start: '2026-11-14T02:30:00Z', end: '2026-11-14T04:00:00Z', audience: 'women', category: 'self-defense',
  mine: 'confirmed', place, revealAt: new Date(start - 48 * H).toISOString() }, o));

test('placeFor: an address only for a confirmed seat, from the reveal time until a day after class', () => {
  const inside = new Date(start - 2 * H), before = new Date(start - 49 * H);
  assert.equal(U.placeFor(seat({}), inside), 'Hall, East, 1 Main St; Unit 2');
  assert.equal(U.placeFor(seat({}), before), '', 'before the reveal time');
  assert.equal(U.placeFor(seat({}), new Date(start + 25 * H)), '', 'a day after class');
  assert.equal(U.placeFor(seat({ mine: 'waitlist' }), inside), '', 'waitlist');
  assert.equal(U.placeFor(seat({ mine: null }), inside), '', 'no seat');
  assert.equal(U.placeFor(seat({ place: null }), inside), '', 'the database returned no location');
  assert.equal(U.placeFor(seat({ revealAt: null }), inside), '', 'reveal time unknown: no address');
  assert.equal(U.placeFor(seat({ status: 'cancelled' }), inside), '');
});

test('.ics: valid lines, UTC times, escaped text, folded at 75 octets, an address only when placeFor allows it', () => {
  const now = new Date(start - 2 * H);
  const ics = U.toICS(seat({ title: 'Self-defense, level 1; women' }), { now, url: 'https://example.org/account.html#classes' });
  assert.ok(ics.endsWith('\r\n') && !/[^\r]\n/.test(ics), 'CRLF line endings');
  for (const line of ics.split('\r\n')) assert.ok(Buffer.byteLength(line, 'utf8') <= 75, 'line too long: ' + line);
  const unfolded = ics.replace(/\r\n /g, '');
  assert.match(unfolded, /^BEGIN:VCALENDAR\r\nVERSION:2\.0\r\n/);
  assert.match(unfolded, /\r\nDTSTART:20261114T023000Z\r\nDTEND:20261114T040000Z\r\n/);
  assert.match(unfolded, /\r\nSUMMARY:Self-defense\\, level 1\\; women\r\n/);
  assert.match(unfolded, /\r\nLOCATION:Hall\\, East\\, 1 Main St\\; Unit 2\r\n/);
  assert.match(unfolded, /UID:s1@lajdf\.com/);
  assert.match(unfolded, /Please do not share or post this location\./);
  const early = U.toICS(seat({}), { now: new Date(start - 72 * H) });
  assert.ok(!/LOCATION|Main St|Hall/.test(early), 'before the reveal time: no address anywhere in the file');
  assert.match(early.replace(/\r\n /g, ''), /shared only with confirmed seats/);
  const other = U.toICS(seat({ mine: null }), { now });
  assert.ok(!/LOCATION|Main St|Hall|Bring water/.test(other), 'no seat: no address, no arrival notes');
  assert.equal(U.icsFold('x'.repeat(80)), 'x'.repeat(75) + '\r\n ' + 'x'.repeat(5));
  assert.equal(U.icsName(seat({})), 'jdf-2026-11-13-self-defense-for-women.ics');
});

test('Google Calendar link: the same rule', () => {
  const now = new Date(start - 2 * H);
  const yes = U.googleUrl(seat({}), { now });
  assert.ok(yes.startsWith('https://calendar.google.com/calendar/render?action=TEMPLATE&text=Self-defense%20for%20women&dates=20261114T023000Z/20261114T040000Z'));
  assert.match(yes, /&location=Hall%2C%20East%2C%201%20Main%20St%3B%20Unit%202/);
  assert.ok(!/location=/.test(U.googleUrl(seat({ mine: 'waitlist' }), { now })));
  assert.ok(!/location=|Main/.test(U.googleUrl(seat({}), { now: new Date(start - 72 * H) })));
});

/* ---------------- remembered filters ---------------- */
test('filters are remembered per viewer; a broken or blocked storage never breaks the calendar', () => {
  const box = {};
  const storage = { getItem: (k) => (k in box ? box[k] : null), setItem: (k, v) => { box[k] = String(v); } };
  const key = U.prefsKey('member', 'user-1');
  assert.equal(key, 'jdf.calendar.v1.member.user-1');
  assert.notEqual(U.prefsKey('member', 'user-2'), key, 'one key per viewer');
  assert.deepEqual(U.loadPrefs(storage, key, 'member'), { hidden: { audience: {}, category: {}, state: {} }, view: null });
  assert.deepEqual(U.loadPrefs(storage, U.prefsKey('staff', 's'), 'staff').hidden.state, { cancelled: true }, 'staff: cancelled hidden at first');
  U.savePrefs(storage, key, { view: 'list', hidden: { audience: { kids: true }, category: { other: true, 'martial-arts': false }, state: {} } });
  assert.deepEqual(U.loadPrefs(storage, key, 'member'), { hidden: { audience: { kids: true }, category: { other: true }, state: {} }, view: 'list' });
  box[key] = '{"hidden":{"audience":["kids","<script>"],"category":"nope","state":["draft"]},"view":"agenda"}';
  assert.deepEqual(U.loadPrefs(storage, key, 'member'), { hidden: { audience: { kids: true }, category: {}, state: {} }, view: null }, 'unknown values dropped; members have no status filter');
  box[key] = '{not json';
  assert.equal(U.loadPrefs(storage, key, 'member').view, null);
  const blocked = { getItem() { throw new Error('SecurityError'); }, setItem() { throw new Error('QuotaExceededError'); } };
  assert.doesNotThrow(() => U.savePrefs(blocked, key, { view: 'month', hidden: { audience: {}, category: {}, state: {} } }));
  assert.equal(U.loadPrefs(blocked, key, 'member').view, null);
  assert.equal(U.loadPrefs(null, key, 'member').view, null);
});

test('week layout: overlapping sessions share the width; separate ones get all of it', () => {
  const e = (id, a, b) => U.norm({ id, start: a, end: b });
  const L = U.layoutDay([e('a', '2026-11-14T02:00:00Z', '2026-11-14T03:30:00Z'), e('b', '2026-11-14T02:30:00Z', '2026-11-14T03:00:00Z'), e('c', '2026-11-14T04:00:00Z', '2026-11-14T05:00:00Z')]);
  const by = Object.fromEntries(L.map((x) => [x.ev.id, x]));
  assert.deepEqual([by.a.col, by.a.n, by.b.col, by.b.n, by.c.col, by.c.n], [0, 2, 1, 2, 0, 1]);
});

test('escaping: event text never becomes markup', () => {
  assert.equal(U.esc('<img src=x onerror=alert(1)>"\''), '&lt;img src=x onerror=alert(1)&gt;&quot;&#39;');
});
