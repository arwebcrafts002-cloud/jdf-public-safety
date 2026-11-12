// Lane X: /api/admin-people tag filtering (tags[] with match any/all), "export selected", "select all matching",
// and the bulk tag action (staff only, audited, 1,000 people per call). Offline: in-memory database (tests/g/fake.mjs).
//   node --test tests/x/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { require, makeDb, mockRes, setEnv, req } from '../g/fake.mjs';

const handler = require('../../api/admin-people.js');
const L = handler.lib;
const STAFF_ID = '00000000-0000-4000-8000-0000000000aa';
const staff = async () => ({ ok: true, userId: STAFF_ID, email: 'staff@x.org' });
const notStaff = async () => ({ ok: false, status: 403, error: 'not_staff' });
const run = async (db, body, rs = staff) => { setEnv(); const res = mockRes(); await handler(req(body), res, { ctx: { db }, requireStaff: rs }); return res; };
const P = (email, extra = {}) => Object.assign({ email, name: '', phone: '', tags: [], staff_tags: [], gifts: 0, lifetime_cents: 0, this_year_cents: 0, active_monthly_cents: 0,
  funds: [], classes: 0, merged_from: [], member_status: null, note: '' }, extra);

// Five people. ann: Donor + Board contact + VIP; bob: Donor + VIP; cy: Board contact; dee: member, no staff tags; eve: nothing.
function world(extra = {}) {
  const people = [
    P('ann@x.org', { name: 'Ann', tags: ['Donor'], staff_tags: ['Board contact', 'VIP'], lifetime_cents: 500, merged_from: ['ann.old@x.org'] }),
    P('bob@x.org', { name: 'Bob', tags: ['Donor', 'Monthly donor'], staff_tags: ['VIP'], lifetime_cents: 900 }),
    P('cy@x.org', { name: 'Cy', staff_tags: ['Board contact'] }),
    P('dee@x.org', { name: 'Dee', tags: ['Member: approved'], member_status: 'approved' }),
    P('eve@x.org', { name: 'Eve' }),
  ];
  const tags = [];
  people.forEach((p) => p.staff_tags.forEach((t) => tags.push({ email: p.email, tag: t })));
  return makeDb(Object.assign({ people, people_tags: tags, people_merges: [{ from_email: 'ann.old@x.org', into_email: 'ann@x.org' }], staff_audit: [] }, extra),
    { rpcs: { person_key: (b) => (b.p === 'ann.old@x.org' ? 'ann@x.org' : String(b.p).toLowerCase()) } });
}
const emails = (r) => r.body.rows.map((p) => p.email).sort();
const tagRows = (db) => db.t.people_tags.map((r) => r.email + '|' + r.tag).sort();

/* ---------------- filtering ---------------- */
test('matchTags: any needs one tag, all needs every tag, none chosen matches everyone', () => {
  const ann = P('a', { tags: ['Donor'], staff_tags: ['VIP'] });
  assert.ok(L.matchTags(ann, ['VIP', 'Board contact'], 'any'));
  assert.ok(!L.matchTags(ann, ['VIP', 'Board contact'], 'all'));
  assert.ok(L.matchTags(ann, ['vip', 'donor'], 'all'), 'letter case does not matter');
  assert.ok(L.matchTags(ann, [], 'any') && L.matchTags(ann, [], 'all'));
  assert.ok(L.matchTags(P('d', { tags: ['Member: pending'] }), ['member'], 'all'), '"member" still covers every member status');
  assert.ok(!L.matchTags(ann, ['VIP', 'Board contact'], undefined), 'no match given: all (the behaviour before lane X)');
});

test('list: Match any is the union, Match all the intersection, and no match keeps the old "all"', async () => {
  const db = world();
  assert.deepEqual(emails(await run(db, { action: 'list', tags: ['Board contact', 'VIP'], match: 'any' })), ['ann@x.org', 'bob@x.org', 'cy@x.org']);
  assert.deepEqual(emails(await run(db, { action: 'list', tags: ['Board contact', 'VIP'], match: 'all' })), ['ann@x.org']);
  assert.deepEqual(emails(await run(db, { action: 'list', tags: ['Board contact', 'VIP'] })), ['ann@x.org']);
  assert.deepEqual(emails(await run(db, { action: 'list', tags: ['donor', 'board contact'], match: 'any' })), ['ann@x.org', 'bob@x.org', 'cy@x.org'], 'automatic and staff tags mix');
  assert.deepEqual(emails(await run(db, { action: 'list', tag: 'VIP' })), ['ann@x.org', 'bob@x.org'], 'the older single tag still works');
  assert.deepEqual(emails(await run(db, { action: 'list', tags: ['VIP', '', '  '], match: 'any' })), ['ann@x.org', 'bob@x.org'], 'blank tags are ignored');
  const r = await run(db, { action: 'list', tags: ['VIP'], match: 'nonsense' });
  assert.equal(r.body.match, 'all', 'an unknown match is "all"');
});

test('list: the tag filter works with search, status and paging, and the total covers every match', async () => {
  const db = world();
  const r = await run(db, { action: 'list', tags: ['Board contact', 'VIP'], match: 'any', limit: 2, offset: 0, sort: 'name', dir: 'asc' });
  assert.equal(r.body.total, 3);
  assert.deepEqual(r.body.rows.map((p) => p.name), ['Ann', 'Bob']);
  const r2 = await run(db, { action: 'list', tags: ['Board contact', 'VIP'], match: 'any', limit: 2, offset: 2, sort: 'name', dir: 'asc' });
  assert.deepEqual(r2.body.rows.map((p) => p.name), ['Cy']);
  assert.deepEqual(emails(await run(db, { action: 'list', tags: ['Board contact', 'VIP'], match: 'any', q: 'cy' })), ['cy@x.org']);
});

test('list: tag_options lists every tag with how many people carry it (automatic first, then staff A to Z)', async () => {
  const r = await run(world(), { action: 'list', limit: 1 });
  const by = Object.fromEntries(r.body.tag_options.map((o) => [o.value, o]));
  assert.equal(by.donor.count, 2); assert.equal(by.donor.auto, true);
  assert.equal(by['monthly donor'].count, 1);
  assert.equal(by.member.count, 1); assert.equal(by['Member: approved'].count, 1); assert.equal(by['Member: blocked'].count, 0);
  assert.equal(by.VIP.count, 2); assert.equal(by.VIP.auto, false);
  assert.equal(by['Board contact'].count, 2);
  const staffTags = r.body.tag_options.filter((o) => !o.auto).map((o) => o.value);
  assert.deepEqual(staffTags, ['Board contact', 'VIP']);
  assert.ok(r.body.tag_options.findIndex((o) => !o.auto) > r.body.tag_options.findLastIndex((o) => o.auto), 'automatic tags come first');
  assert.deepEqual(r.body.all_tags, L.DERIVED, 'all_tags and staff_tags stay for older screens');
  assert.deepEqual(r.body.staff_tags, ['Board contact', 'VIP']);
});

test('list: emails[] keeps only those people ("Export selected"), including an address joined into a profile', async () => {
  const db = world();
  assert.deepEqual(emails(await run(db, { action: 'list', emails: ['BOB@x.org', 'ann.old@x.org', 'not-an-email'] })), ['ann@x.org', 'bob@x.org']);
  assert.deepEqual(emails(await run(db, { action: 'list', emails: [] })), [], 'an empty selection is nobody, never everyone');
  const csv = await run(db, { action: 'list', emails: ['cy@x.org', 'eve@x.org'], format: 'csv' });
  assert.equal(csv.code, 200);
  const lines = csv.body.trim().split('\r\n');
  assert.equal(lines.length, 3, 'a header and the two selected people');
  assert.ok(lines.some((l) => l.startsWith('cy@x.org')) && lines.some((l) => l.startsWith('eve@x.org')));
  const a = db.t.staff_audit.at(-1);
  assert.equal(a.action, 'people.export'); assert.equal(a.detail.count, 2); assert.equal(a.detail.selected, true);
  assert.ok(!/cy@|eve@/.test(JSON.stringify(a)), 'the export audit holds no address of the people exported');
  const big = await run(db, { action: 'list', emails: Array.from({ length: 15001 }, (_, i) => 'p' + i + '@x.org') });
  assert.equal(big.code, 413); assert.equal(big.body.error, 'too_many_rows');
});

test('list: format "emails" answers every matching address and nothing else, ignoring the page', async () => {
  const r = await run(world(), { action: 'list', tags: ['Board contact', 'VIP'], match: 'any', format: 'emails', limit: 1, offset: 1 });
  assert.equal(r.code, 200);
  assert.deepEqual(r.body.emails.sort(), ['ann@x.org', 'bob@x.org', 'cy@x.org']);
  assert.equal(r.body.total, 3);
  assert.deepEqual(Object.keys(r.body).sort(), ['emails', 'ok', 'total'], 'no names, notes or amounts');
});

/* ---------------- bulk tags ---------------- */
test('tags.bulk add: new rows only, existing spelling kept, joined address counts as its profile, unknown and bad addresses counted', async () => {
  const db = world();
  const r = await run(db, { action: 'tags.bulk', op: 'add', tags: ['board contact', 'Volunteer', 'volunteer'], emails: ['ann.old@x.org', 'bob@x.org', 'eve@x.org', 'EVE@x.org', 'ghost@x.org', 'nope'] });
  assert.equal(r.code, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.tags, ['Board contact', 'Volunteer'], '"board contact" uses the spelling already in use; duplicates dropped');
  assert.equal(r.body.people, 3); assert.equal(r.body.changed, 3);
  assert.equal(r.body.added, 5, 'ann: Volunteer; bob: Board contact, Volunteer; eve: both');
  assert.equal(r.body.already, 1, 'ann already had Board contact');
  assert.equal(r.body.not_found, 1); assert.equal(r.body.invalid, 1);
  assert.deepEqual(tagRows(db), ['ann@x.org|Board contact', 'ann@x.org|VIP', 'ann@x.org|Volunteer', 'bob@x.org|Board contact', 'bob@x.org|VIP', 'bob@x.org|Volunteer',
    'cy@x.org|Board contact', 'eve@x.org|Board contact', 'eve@x.org|Volunteer']);
  assert.ok(db.t.people_tags.filter((x) => x.tag === 'Volunteer').every((x) => x.created_by === STAFF_ID), 'every new row records who added it');
  assert.ok(!db.t.people_tags.some((x) => x.email === 'ghost@x.org' || x.email === 'ann.old@x.org'), 'no row for an unknown or joined address');
  const post = db.log.filter((x) => x.method === 'POST' && x.path.startsWith('people_tags'));
  assert.equal(post.length, 1); assert.match(post[0].path, /on_conflict=email,tag/);
});

test('tags.bulk is audited once per call with the tags and counts, never the addresses', async () => {
  const db = world();
  await run(db, { action: 'tags.bulk', op: 'add', tags: ['Volunteer'], emails: ['cy@x.org', 'dee@x.org'] });
  await run(db, { action: 'tags.bulk', op: 'remove', tags: ['VIP'], emails: ['ann@x.org', 'cy@x.org'] });
  const rows = db.t.staff_audit.filter((a) => a.action === 'people.tags_bulk');
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0].detail, { op: 'add', tags: ['Volunteer'], people: 2, changed: 2, rows: 2, not_found: 0 });
  assert.deepEqual(rows[1].detail, { op: 'remove', tags: ['VIP'], people: 2, changed: 1, rows: 1, not_found: 0 });
  for (const a of rows) {
    assert.equal(a.actor_id, STAFF_ID); assert.equal(a.target_table, 'people'); assert.equal(a.target_id, null);
    assert.ok(!JSON.stringify(a.detail).includes('@'), 'no address in the audit detail');
  }
});

test('tags.bulk remove: letter case ignored, rows under a joined address go too, other tags and people untouched', async () => {
  const db = world();
  db.t.people_tags.push({ email: 'ann.old@x.org', tag: 'vip' });   // an old row still under the joined address
  db.t.people[0].staff_tags = ['Board contact', 'VIP', 'vip'];
  const r = await run(db, { action: 'tags.bulk', op: 'remove', tags: ['Vip'], emails: ['ann@x.org', 'cy@x.org', 'eve@x.org'] });
  assert.equal(r.code, 200, JSON.stringify(r.body));
  assert.equal(r.body.people, 3); assert.equal(r.body.changed, 1); assert.equal(r.body.removed, 2); assert.equal(r.body.not_had, 2);
  assert.deepEqual(tagRows(db), ['ann@x.org|Board contact', 'bob@x.org|VIP', 'cy@x.org|Board contact'], 'bob was not selected and keeps VIP');
});

test('tags.bulk remove when no one has the tag writes nothing', async () => {
  const db = world();
  const r = await run(db, { action: 'tags.bulk', op: 'remove', tags: ['Unknown tag'], emails: ['ann@x.org'] });
  assert.equal(r.code, 200);
  assert.equal(r.body.removed, 0); assert.equal(r.body.changed, 0);
  assert.equal(db.log.filter((x) => x.method === 'DELETE').length, 0);
});

test('tags.bulk refuses: automatic tags, more than 1,000 people, more than 10 tags, no people, no tags, a bad op', async () => {
  const db = world();
  const ask = (b) => run(db, Object.assign({ action: 'tags.bulk' }, b));
  let r = await ask({ op: 'add', tags: ['Donor'], emails: ['eve@x.org'] }); assert.equal(r.code, 400); assert.equal(r.body.error, 'tag_is_automatic');
  r = await ask({ op: 'add', tags: ['Member: approved'], emails: ['eve@x.org'] }); assert.equal(r.body.error, 'tag_is_automatic');
  r = await ask({ op: 'add', tags: ['Founders Club #3'], emails: ['eve@x.org'] }); assert.equal(r.body.error, 'tag_is_automatic');
  r = await ask({ op: 'add', tags: ['X'], emails: Array.from({ length: 1001 }, (_, i) => 'p' + i + '@x.org') }); assert.equal(r.code, 413); assert.equal(r.body.error, 'too_many_people'); assert.equal(r.body.max, 1000);
  r = await ask({ op: 'add', tags: Array.from({ length: 11 }, (_, i) => 'T' + i), emails: ['eve@x.org'] }); assert.equal(r.code, 400); assert.equal(r.body.error, 'too_many_tags');
  r = await ask({ op: 'add', tags: ['X'], emails: [] }); assert.equal(r.body.error, 'no_people');
  r = await ask({ op: 'add', tags: ['X'] }); assert.equal(r.body.error, 'no_people');
  r = await ask({ op: 'add', tags: ['  ', '<>'], emails: ['eve@x.org'] }); assert.equal(r.body.error, 'bad_tag');
  r = await ask({ op: 'add', tags: 'X', emails: ['eve@x.org'] }); assert.equal(r.code, 400);
  r = await ask({ op: 'rename', tags: ['X'], emails: ['eve@x.org'] }); assert.equal(r.body.error, 'bad_request');
  assert.equal(db.log.filter((x) => x.method !== 'GET').length, 0, 'nothing was written');
});

test('tags.bulk and tags.list are staff only: a non-staff token writes and reads nothing', async () => {
  const db = world();
  const r = await run(db, { action: 'tags.bulk', op: 'add', tags: ['Volunteer'], emails: ['eve@x.org'] }, notStaff);
  assert.equal(r.code, 403); assert.equal(r.body.error, 'not_staff');
  const l = await run(db, { action: 'tags.list' }, notStaff);
  assert.equal(l.code, 403);
  assert.equal(db.log.length, 0, 'the database was not touched');
});

test('tags.bulk: 1,000 people is fine; the inserts and the deletes are sent in pieces with short addresses', async () => {
  const people = Array.from({ length: 1000 }, (_, i) => P('person' + String(i).padStart(4, '0') + '@x.org'));
  const db = makeDb({ people, people_tags: [], people_merges: [], staff_audit: [] });
  const all = people.map((p) => p.email);
  const add = await run(db, { action: 'tags.bulk', op: 'add', tags: ['Volunteer', 'Call back'], emails: all });
  assert.equal(add.code, 200, JSON.stringify(add.body));
  assert.equal(add.body.added, 2000); assert.equal(db.t.people_tags.length, 2000);
  assert.equal(db.log.filter((x) => x.method === 'POST' && x.path.startsWith('people_tags')).length, 2, '1,000 rows per insert');
  people.forEach((p) => { p.staff_tags = ['Call back', 'Volunteer']; });
  db.t.people.forEach((p) => { p.staff_tags = ['Call back', 'Volunteer']; });
  const rm = await run(db, { action: 'tags.bulk', op: 'remove', tags: ['Volunteer'], emails: all.slice(0, 250) });
  assert.equal(rm.body.removed, 250);
  const dels = db.log.filter((x) => x.method === 'DELETE');
  assert.equal(dels.length, 3, '100 people per delete');
  assert.ok(dels.every((x) => x.path.length < 8000), 'each delete address stays short: ' + Math.max(...dels.map((x) => x.path.length)));
  assert.equal(db.t.people_tags.filter((x) => x.tag === 'Volunteer').length, 750);
  assert.equal(db.t.people_tags.filter((x) => x.tag === 'Call back').length, 1000);
});

test('tags.list: every staff tag in use, A to Z, with how many people carry it', async () => {
  const db = world();
  db.t.people_tags.push({ email: 'eve@x.org', tag: 'call back' });
  const r = await run(db, { action: 'tags.list' });
  assert.equal(r.code, 200);
  assert.deepEqual(r.body.tags, [
    { value: 'Board contact', count: 2, auto: false }, { value: 'call back', count: 1, auto: false }, { value: 'VIP', count: 2, auto: false },
  ]);
});

test('planBulk (pure) agrees with the action', () => {
  const people = [{ email: 'a@x.org', staff_tags: ['VIP'] }, { email: 'b@x.org', staff_tags: [] }];
  const add = L.planBulk('add', ['vip', 'New'], ['a@x.org', 'b@x.org', 'c@x.org'], people, []);
  assert.deepEqual(add.tags, ['VIP', 'New']);
  assert.deepEqual(add.rows, [{ email: 'a@x.org', tag: 'New' }, { email: 'b@x.org', tag: 'VIP' }, { email: 'b@x.org', tag: 'New' }]);
  assert.equal(add.already, 1); assert.equal(add.changed, 2); assert.equal(add.not_found, 1);
  const rm = L.planBulk('remove', ['VIP'], ['a@x.org', 'b@x.org'], people, [{ from_email: 'old@x.org', into_email: 'a@x.org' }]);
  assert.deepEqual(rm.del, { emails: ['a@x.org', 'old@x.org'], tags: ['VIP'] });
  assert.equal(rm.removed, 1); assert.equal(rm.not_had, 1);
});

test('the single tag actions are unchanged', async () => {
  const db = world();
  let r = await run(db, { action: 'tag.add', email: 'eve@x.org', tag: 'Volunteer' });
  assert.equal(r.code, 200);
  r = await run(db, { action: 'tag.add', email: 'eve@x.org', tag: 'Newsletter' });
  assert.equal(r.body.error, 'tag_is_automatic');
  r = await run(db, { action: 'tag.remove', email: 'eve@x.org', tag: 'Volunteer' });
  assert.equal(r.code, 200);
  assert.ok(!db.t.people_tags.some((x) => x.email === 'eve@x.org'));
});

test('cleanTagList and isAutomatic', () => {
  assert.deepEqual(L.cleanTagList([' Board  contact ', 'board contact', 'a<b>', '', null, 'x'.repeat(50)]), ['Board contact', 'a b', 'x'.repeat(40)]);
  assert.deepEqual(L.cleanTagList('not a list'), []);
  for (const t of ['Donor', 'monthly donor', 'Member: blocked', 'Founders Club #12', 'Newsletter', 'Alerts opt-in', 'Class attendee']) assert.ok(L.isAutomatic(t), t);
  for (const t of ['Board contact', 'Donor relations', 'Members committee', 'VIP']) assert.ok(!L.isAutomatic(t), t);
});
