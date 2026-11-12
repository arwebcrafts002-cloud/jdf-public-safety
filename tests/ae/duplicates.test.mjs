// Lane AE: possible duplicates for staff (api/admin-people.js duplicates.list).
// Run: node --test tests/ae/*.test.mjs     Plain node, no network: the database is lane G's in-memory fake (tests/g/fake.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, mockRes, setEnv, req, require } from '../g/fake.mjs';

const handler = require('../../api/admin-people.js');
const L = handler.lib;
const staff = async () => ({ ok: true, userId: 'staff-1', email: 'staff@example.org' });
const call = async (db, body, requireStaff = staff) => { const res = mockRes(); await handler(req(body), res, { ctx: { db }, requireStaff }); return res; };

test('names: case, accents, punctuation, initials, titles, suffixes and nicknames are ignored; one word is not enough', () => {
  assert.equal(L.nameKey("Dr. Robert J. O'Brien Jr."), 'robert obrien');
  assert.equal(L.nameKey('bob obrien'), 'robert obrien');
  assert.equal(L.nameKey('BOBBY  O’BRIEN'), 'robert obrien');
  assert.equal(L.nameKey('José Núñez'), 'jose nunez');
  assert.equal(L.nameKey('Liz Cohen'), L.nameKey('Elizabeth Cohen'));
  assert.equal(L.nameKey('Dave & Sarah Levi'), 'david levi');
  for (const weak of ['Dana', '', null, 'The Cohen Family', 'J. Cohen', '   ']) assert.equal(L.nameKey(weak), '', String(weak));
  assert.notEqual(L.nameKey('Dana Cohen'), L.nameKey('Dana Levi'));
});

test('phones: digits only, a leading US 1 and an extension ignored, short or repeated numbers never match', () => {
  assert.equal(L.phoneKey('+1 (310) 555-0142'), '3105550142');
  assert.equal(L.phoneKey('310.555.0142 ext. 12'), '3105550142');
  assert.equal(L.phoneKey('3105550142x9'), '3105550142');
  assert.equal(L.phoneKey('+972 52 123 4567'), '972521234567');
  for (const weak of ['555-0142', '0000000000', '1111111111', '', null, 'none']) assert.equal(L.phoneKey(weak), '', String(weak));
});

const P = (email, name, extra = {}) => Object.assign({ email, name, phone: '', gifts: 0, lifetime_cents: 0, last_gift_at: null, member_status: null, profile_id: null }, extra);

test('pairs: same name, same phone, same Square customer, each between two different people', () => {
  const people = [
    P('bob@work.example', 'Bob Smith', { gifts: 2, lifetime_cents: 5000, last_gift_at: '2026-10-01T00:00:00Z' }),
    P('robert@home.example', 'Robert Smith', { profile_id: 'u1', member_status: 'approved' }),
    P('carol@x.example', 'Carol Jones', { phone: '(310) 555 0199' }),
    P('cj@y.example', 'C Jones', { phone: '+1 310-555-0199' }),
    P('dan@z.example', 'Dan Lee'),
    P('daniel.lee@z.example', 'Daniel Lee'),
    P('solo@x.example', 'Noa Haddad'),
  ];
  const donors = [{ id: 'd1', email: 'DAN@z.example', first_name: 'Dan', last_name: 'Lee', square_customer_id: 'SQ-1' }];
  const links = [{ donor_email: 'daniel.lee@z.example', square_customer_id: 'SQ-1' }];
  const pairs = L.findDuplicates({ people, donors, links, merges: [] });
  const key = (p) => [p.a.email, p.b.email].sort().join(' + ');
  const by = Object.fromEntries(pairs.map((p) => [key(p), p]));
  assert.deepEqual(Object.keys(by).sort(), ['bob@work.example + robert@home.example', 'carol@x.example + cj@y.example', 'dan@z.example + daniel.lee@z.example']);
  assert.deepEqual(by['carol@x.example + cj@y.example'].reasons, ['phone']);
  assert.equal(by['carol@x.example + cj@y.example'].strength, 'strong');
  assert.deepEqual(by['dan@z.example + daniel.lee@z.example'].reasons, ['square', 'name']);
  const bob = by['bob@work.example + robert@home.example'];
  assert.deepEqual(bob.reasons, ['name']);
  assert.equal(bob.strength, 'name', 'a name alone is never "strong"');
  assert.equal(bob.into, 'robert@home.example', 'the member account keeps its address');
  assert.equal(bob.from, 'bob@work.example');
  assert.equal(pairs[pairs.length - 1], bob, 'name-only pairs come last');
  assert.ok(!pairs.some((p) => p.a.email === 'solo@x.example' || p.b.email === 'solo@x.example'));
});

test('pairs: a merged address is already one person; big groups (shared office line, common name) are skipped', () => {
  const people = [P('a@x.example', 'Ruth Adler'), P('b@x.example', 'Ruth Adler')];
  // a@x was merged into b@x: the view has one row, and the donor row under the old address belongs to b@x.
  const merged = L.findDuplicates({ people: [people[1]], donors: [{ id: 'd', email: 'a@x.example', first_name: 'Ruth', last_name: 'Adler' }], merges: [{ from_email: 'a@x.example', into_email: 'b@x.example' }] });
  assert.equal(merged.length, 0);
  const many = [];
  for (let i = 0; i <= L.DUP_GROUP_MAX; i++) many.push(P('office' + i + '@x.example', 'Person ' + String.fromCharCode(65 + i) + 'x', { phone: '310-555-0100' }));
  assert.equal(L.findDuplicates({ people: many }).length, 0, (L.DUP_GROUP_MAX + 1) + ' people on one phone: skipped');
  assert.equal(L.findDuplicates({ people: many.slice(0, 3) }).length, 3, '3 people on one phone: 3 pairs');
});

test('pairs: same name but different phone numbers on file is flagged so staff look twice', () => {
  const r = L.findDuplicates({ people: [P('a@x.example', 'Eli Moreau', { phone: '310-555-0101' }), P('b@y.example', 'Eli Moreau', { phone: '310-555-0102' })] });
  assert.equal(r.length, 1);
  assert.deepEqual(r[0].reasons, ['name']);
  assert.deepEqual(r[0].differs, ['phone']);
});

function world(extra = {}) {
  return makeDb(Object.assign({
    people: [
      P('dana@example.org', 'Dana Cohen', { phone: '(310) 555-0142', gifts: 3, lifetime_cents: 54000, last_gift_at: '2026-11-01T18:00:00Z', profile_id: 'u-dana', member_status: 'approved' }),
      P('dcohen@work.example', 'D. Cohen', { phone: '310-555-0142', gifts: 1, lifetime_cents: 1800, last_gift_at: '2025-04-01T18:00:00Z' }),
      P('michael@example.org', 'Michael Banerjee'),
      P('mike.banerjee@example.net', 'Mike Banerjee', { gifts: 1, lifetime_cents: 3600 }),
      P('other@example.org', 'Talia Okafor'),
    ],
    people_merges: [],
    donors: [
      { id: 'd1', email: 'dana@example.org', first_name: 'Dana', last_name: 'Cohen', phone: '(310) 555-0142', square_customer_id: 'CUST-D' },
      { id: 'd2', email: 'dcohen@work.example', first_name: 'D', last_name: 'Cohen', phone: '310-555-0142', square_customer_id: null },
    ],
    donations: [{ id: 'g1', donor_id: 'd2', donor_email: 'dcohen@work.example', square_customer_id: 'CUST-D', paid_at: '2025-04-01T18:00:00Z' }],
    subscriptions: [],
  }, extra), { rpcs: { person_key: (b, t) => { const e = String(b.p).toLowerCase(); const m = (t.people_merges || []).find((x) => x.from_email === e); return m ? m.into_email : e; } } });
}

test('duplicates.list: staff only, read only, strongest first, and filtered to one profile', async () => {
  setEnv();
  const db = world();
  const denied = await call(db, { action: 'duplicates.list' }, async () => ({ ok: false, status: 403, error: 'not_staff' }));
  assert.equal(denied.code, 403);

  const r = await call(db, { action: 'duplicates.list' });
  assert.equal(r.code, 200, JSON.stringify(r.body));
  assert.equal(r.body.total, 2);
  assert.equal(r.body.strong, 1);
  const [first, second] = r.body.pairs;
  assert.deepEqual([first.a.email, first.b.email].sort(), ['dana@example.org', 'dcohen@work.example']);
  assert.deepEqual(first.reasons, ['square', 'phone']);
  assert.equal(first.into, 'dana@example.org');
  assert.equal(first.a.has_account || first.b.has_account, true);
  assert.deepEqual(second.reasons, ['name']);
  assert.equal(second.strength, 'name');
  assert.ok(!('note' in first.a), 'no staff note text in the pair');
  assert.ok(!db.log.some((l) => l.method !== 'GET' && !l.path.startsWith('rpc/')), 'listing never writes: nothing is merged automatically');

  const one = await call(db, { action: 'duplicates.list', email: 'MIKE.Banerjee@example.net' });
  assert.equal(one.body.total, 1);
  assert.deepEqual([one.body.pairs[0].a.email, one.body.pairs[0].b.email].sort(), ['michael@example.org', 'mike.banerjee@example.net']);
  const none = await call(db, { action: 'duplicates.list', email: 'other@example.org' });
  assert.deepEqual(none.body.pairs, []);
  const bad = await call(db, { action: 'duplicates.list', email: 'not an email' });
  assert.equal(bad.code, 400);
  const lim = await call(db, { action: 'duplicates.list', limit: 1 });
  assert.equal(lim.body.pairs.length, 1); assert.equal(lim.body.total, 2);
});

test('duplicates.list: works before db/square.sql (no square_customer_id column) and without gift links', async () => {
  setEnv();
  const db = makeDb({ people: [P('a@x.example', 'Ruth Adler', { phone: '3105550111' }), P('b@y.example', 'Ruthie Adler', { phone: '13105550111' })], people_merges: [], donors: [{ id: 'd1', email: 'a@x.example', first_name: 'Ruth', last_name: 'Adler', phone: '' }] },
    { rpcs: { person_key: (b) => String(b.p).toLowerCase() }, missing: { donors: ['square_customer_id'], donations: true, subscriptions: true } });
  const r = await call(db, { action: 'duplicates.list' });
  assert.equal(r.code, 200, JSON.stringify(r.body));
  assert.equal(r.body.total, 1);
  assert.deepEqual(r.body.pairs[0].reasons, ['phone']);
});

test('Merge from a suggestion is the existing merge: both histories kept, the pair disappears', async () => {
  setEnv();
  const db = world();
  // merge_people as in db/crm.sql: the old address becomes an alias, nothing in the source tables moves.
  const rpcs = {
    person_key: (b, t) => { const e = String(b.p).toLowerCase(); const m = t.people_merges.find((x) => x.from_email === e); return m ? m.into_email : e; },
    merge_people: (b, t) => {
      t.people_merges.push({ from_email: b.p_from, into_email: b.p_into });
      const gone = t.people.find((p) => p.email === b.p_from);
      const keep = t.people.find((p) => p.email === b.p_into);
      keep.gifts += gone.gifts; keep.lifetime_cents += gone.lifetime_cents;
      t.people = t.people.filter((p) => p !== gone);
      return b.p_into;
    },
  };
  const db2 = makeDb(db.t, { rpcs });
  const before = (await call(db2, { action: 'duplicates.list' })).body.pairs[0];
  const m = await call(db2, { action: 'merge', from: before.from, into: before.into });
  assert.equal(m.code, 200, JSON.stringify(m.body));
  assert.equal(db2.t.donations.length, 1, 'the gift row is untouched');
  assert.equal(db2.t.donors.length, 2, 'both donor rows are kept');
  const after = await call(db2, { action: 'duplicates.list' });
  assert.equal(after.body.total, 1, 'only the name-only pair is left');
  assert.ok(!after.body.pairs.some((p) => [p.a.email, p.b.email].includes('dcohen@work.example')));
});
