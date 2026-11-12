// Lane G: the People (CRM) server code. Offline. node --test tests/g/
import test from 'node:test';
import assert from 'node:assert/strict';
import { require, makeDb, mockRes, setEnv, req } from './fake.mjs';

const handler = require('../../api/admin-people.js');
const L = handler.lib;
const util = require('../../js/admin-people.js');

const P = (email, extra = {}) => Object.assign({ email, name: '', phone: '', tags: [], staff_tags: [], gifts: 0, lifetime_cents: 0, this_year_cents: 0, active_monthly_cents: 0, funds: [], classes: 0,
  newsletter: false, alerts_opt_in: false, messages: 0, concerns: 0, note: '', merged_from: [] }, extra);
const staff = async () => ({ ok: true, userId: '00000000-0000-4000-8000-0000000000aa', email: 'staff@example.org' });
const notStaff = async () => ({ ok: false, status: 403, error: 'not_staff' });
const run = async (db, body, requireStaff = staff) => { setEnv(); const res = mockRes(); await handler(req(body), res, { ctx: { db }, requireStaff }); return res; };

test('email normalising and tag cleaning', () => {
  assert.equal(L.normEmail('  Dana@Example.ORG '), 'dana@example.org');
  assert.equal(L.normEmail('not an email'), '');
  assert.equal(L.cleanTag('  Board\u0000 contact, (VIP) '), 'Board contact VIP');
  assert.equal(L.cleanTag('x'.repeat(80)).length, 40);
});

test('tag filter matches derived tags exactly, by prefix, and staff tags', () => {
  const p = P('a@x.org', { tags: ['Donor', 'Member: approved', 'Founders Club'], staff_tags: ['Board contact'] });
  assert.ok(L.hasTag(p, 'Donor') && L.hasTag(p, 'member') && L.hasTag(p, 'Member: approved') && L.hasTag(p, 'Founders Club') && L.hasTag(p, 'board contact'));
  assert.ok(!L.hasTag(p, 'Monthly donor') && !L.hasTag(p, 'Member: blocked'));
});

test('filters: tag, amount range, search, sort; never duplicates', () => {
  const people = [
    P('a@x.org', { name: 'Ann', tags: ['Donor'], gifts: 2, lifetime_cents: 50000 }),
    P('b@x.org', { name: 'Bob', tags: ['Donor', 'Monthly donor'], gifts: 12, lifetime_cents: 360000, active_monthly_cents: 30000 }),
    P('c@x.org', { name: 'Cy', tags: ['Member: pending'] }),
  ];
  assert.deepEqual(L.filterPeople(people, { tags: ['Donor'] }).map((p) => p.email), ['b@x.org', 'a@x.org']);        // most given first
  assert.deepEqual(L.filterPeople(people, { tags: ['Donor', 'Monthly donor'] }).map((p) => p.email), ['b@x.org']);  // all tags
  assert.deepEqual(L.filterPeople(people, { amount_min: 1000 }).map((p) => p.email), ['b@x.org']);
  assert.deepEqual(L.filterPeople(people, { amount_min: 100, amount_max: 1000 }).map((p) => p.email), ['a@x.org']);
  assert.deepEqual(L.filterPeople(people, { q: 'cy' }).map((p) => p.email), ['c@x.org']);
  assert.deepEqual(L.filterPeople(people, { sort: 'name', dir: 'asc' }).map((p) => p.name), ['Ann', 'Bob', 'Cy']);
  assert.equal(new Set(L.filterPeople(people, {}).map((p) => p.email)).size, 3);
});

test('date range and fund: counted in Los Angeles days, refunds netted, failed gifts ignored', () => {
  const gifts = [
    { k: 'a@x.org', paid_at: '2026-03-01T07:59:00Z', fund: 'k9', amount_cents: 10000, refunded_cents: 0, status: 'completed' },        // 28 Feb 23:59 in LA: outside March
    { k: 'a@x.org', paid_at: '2026-03-01T08:01:00Z', fund: 'k9', amount_cents: 20000, refunded_cents: 5000, status: 'partially_refunded' },
    { k: 'a@x.org', paid_at: '2026-03-10T12:00:00Z', fund: 'patrol', amount_cents: 99900, refunded_cents: 0, status: 'completed' },
    { k: 'a@x.org', paid_at: '2026-03-11T12:00:00Z', fund: 'k9', amount_cents: 70000, refunded_cents: 0, status: 'failed' },
    { k: 'b@x.org', paid_at: '2026-03-12T12:00:00Z', fund: 'k9', amount_cents: 5000, refunded_cents: 5000, status: 'refunded' },
  ];
  const r = L.rangeTotals(gifts, { from: '2026-03-01', to: '2026-03-31', fund: 'k9' });
  assert.deepEqual(r, { 'a@x.org': { cents: 15000, count: 1 } });
  const people = [P('a@x.org', { lifetime_cents: 999999 }), P('b@x.org'), P('c@x.org')];
  const rows = L.filterPeople(people, { amount_min: 100 }, r);
  assert.deepEqual(rows.map((p) => [p.email, p.range_cents]), [['a@x.org', 15000]]);
  assert.equal(L.filterPeople(people, {}, r).length, 1, 'with a range, only people who gave in it');
});

test('CSV: the filtered list, formula-looking cells are neutralised, notes are not exported', () => {
  const rows = [P('a@x.org', { name: '=HYPERLINK("http://evil")', tags: ['Donor', 'Founders Club'], founder_number: 7, lifetime_cents: 123456, note: 'secret note' })];
  const csv = require('../../api/admin-tools.js').lib.toCsv(L.CSV_COLUMNS, rows);
  assert.ok(csv.includes("'=HYPERLINK"), 'formula neutralised');
  assert.ok(csv.includes('Donor; Founders Club') && csv.includes('1234.56') && csv.includes(',7,'));
  assert.ok(!csv.includes('secret note'));
});

test('endpoint: a non-staff caller gets 403 and the database is never read', async () => {
  const db = makeDb({ people: [P('a@x.org')] });
  const res = await run(db, { action: 'list' }, notStaff);
  assert.equal(res.code, 403); assert.equal(res.body.error, 'not_staff');
  assert.equal(db.log.length, 0);
});

test('endpoint: staff list (paged, note text withheld), csv, unknown action', async () => {
  const db = makeDb({ people: [P('a@x.org', { name: 'Ann', lifetime_cents: 100, note: 'private' }), P('b@x.org', { lifetime_cents: 200 })], donations: [], donors: [], people_merges: [], staff_audit: [] });
  const res = await run(db, { action: 'list', limit: 1 });
  assert.equal(res.code, 200); assert.equal(res.body.total, 2); assert.equal(res.body.rows.length, 1);
  assert.equal(res.body.rows[0].email, 'b@x.org'); assert.equal(res.body.rows[0].note, undefined);
  const csv = await run(db, { action: 'list', format: 'csv', amount_min: 1.5 });
  assert.equal(csv.code, 200); assert.ok(csv.body.startsWith('﻿Email,Name')); assert.ok(csv.body.includes('b@x.org') && !csv.body.includes('a@x.org'));
  assert.ok(db.t.staff_audit.some((a) => a.action === 'people.export'));
  assert.equal((await run(db, { action: 'nope' })).code, 400);
});

test('tags and notes: stored under the canonical email, automatic tag names refused, audit has no text', async () => {
  const db = makeDb({ people_tags: [], people_notes: [], staff_audit: [] }, { rpcs: { person_key: (b) => (b.p === 'old@x.org' ? 'new@x.org' : b.p) } });
  assert.equal((await run(db, { action: 'tag.add', email: 'OLD@x.org', tag: 'Board contact' })).code, 200);
  assert.deepEqual(db.t.people_tags.map((r) => [r.email, r.tag]), [['old@x.org'.replace('old', 'new'), 'Board contact']].map((x) => x));
  assert.equal((await run(db, { action: 'tag.add', email: 'a@x.org', tag: 'Donor' })).body.error, 'tag_is_automatic');
  assert.equal((await run(db, { action: 'tag.add', email: 'a@x.org', tag: 'Member: approved' })).body.error, 'tag_is_automatic');
  assert.equal((await run(db, { action: 'tag.add', email: 'bad', tag: 'x' })).body.error, 'bad_email');
  assert.equal((await run(db, { action: 'note.save', email: 'a@x.org', note: 'called them, very kind' })).code, 200);
  assert.equal(db.t.people_notes[0].note, 'called them, very kind');
  assert.ok(db.t.staff_audit.every((a) => !JSON.stringify(a).includes('very kind')));
  assert.equal((await run(db, { action: 'tag.remove', email: 'new@x.org', tag: 'Board contact' })).code, 200);
  assert.equal(db.t.people_tags.length, 0);
});

test('merge: calls the database function with both addresses and the staff id; refuses the same person', async () => {
  const calls = [];
  const db = makeDb({ staff_audit: [] }, { rpcs: { merge_people: (b) => { calls.push(b); return b.p_into; } } });
  const ok = await run(db, { action: 'merge', from: 'Old@X.org', into: 'new@x.org' });
  assert.equal(ok.code, 200); assert.equal(ok.body.email, 'new@x.org');
  assert.deepEqual(calls[0], { p_from: 'old@x.org', p_into: 'new@x.org', p_by: '00000000-0000-4000-8000-0000000000aa' });
  assert.equal((await run(db, { action: 'merge', from: 'a@x.org', into: 'A@x.org' })).body.error, 'same_person');
  assert.equal((await run(db, { action: 'merge', from: 'x', into: 'a@x.org' })).body.error, 'bad_email');
});

test('reveal hours: whole hours 1 to 336 only, saved with the staff id', async () => {
  const db = makeDb({ training_settings: [{ id: true, address_reveal_hours: 48 }], staff_audit: [] });
  assert.equal((await run(db, { action: 'reveal.get' })).body.hours, 48);
  for (const bad of [0, 337, 1.5, 'abc', null]) assert.equal((await run(db, { action: 'reveal.set', hours: bad })).body.error, 'bad_hours', String(bad));
  const ok = await run(db, { action: 'reveal.set', hours: 36 });
  assert.equal(ok.code, 200); assert.equal(db.t.training_settings[0].address_reveal_hours, 36);
});

test('profile: collects every address of the person; concern report text is never returned', async () => {
  const db = makeDb({
    people: [P('new@x.org', { name: 'Dana', lifetime_cents: 5000, gifts: 2, merged_from: ['old@x.org'] })],
    people_merges: [{ from_email: 'old@x.org', into_email: 'new@x.org' }],
    donors: [{ id: 'd1', email: 'old@x.org', first_name: 'Dana', last_name: 'C' }],
    donations: [
      { id: 'g1', donor_id: 'd1', donor_email: null, paid_at: '2026-01-01T00:00:00Z', amount_cents: 2000, status: 'completed', frequency: 'once', fund: 'k9' },
      { id: 'g2', donor_id: null, donor_email: 'new@x.org', paid_at: '2026-02-01T00:00:00Z', amount_cents: 3000, status: 'completed', frequency: 'once', fund: 'general' },
      { id: 'g3', donor_id: 'other', donor_email: 'zed@x.org', paid_at: '2026-02-01T00:00:00Z', amount_cents: 9000, status: 'completed', frequency: 'once', fund: 'general' },
    ],
    subscriptions: [], profiles: [], registrations: [], training_sessions: [],
    contact_messages: [{ id: 'm1', created_at: '2026-01-02T00:00:00Z', name: 'Dana', email: 'old@x.org', message: 'hello', payload: { source: 'help-widget', topic: 'general' } }],
    concern_reports: [{ id: 'c1', created_at: '2026-01-03T00:00:00Z', concern_type: 'suspicious', status: 'new', reporter_email: 'new@x.org', description: 'SENSITIVE DETAILS' }],
    subscribers: [], funds: [{ slug: 'k9', label: 'K-9 explosive detection' }],
  }, { rpcs: { person_key: (b) => (b.p === 'old@x.org' ? 'new@x.org' : b.p) } });
  const res = await run(db, { action: 'get', email: 'old@x.org' });
  assert.equal(res.code, 200);
  assert.deepEqual(res.body.addresses.sort(), ['new@x.org', 'old@x.org']);
  assert.deepEqual(res.body.gifts.map((g) => g.id).sort(), ['g1', 'g2'], 'gifts of both addresses, nobody else');
  assert.equal(res.body.gifts.find((g) => g.id === 'g1').fund_label, 'K-9 explosive detection');
  assert.equal(res.body.messages[0].source, 'help-widget');
  assert.equal(res.body.concerns.length, 1);
  assert.ok(!JSON.stringify(res.body).includes('SENSITIVE DETAILS'));
});

test('browser helpers', () => {
  assert.deepEqual(util.rangeFor('last-month', '2026-01-15'), { from: '2025-12-01', to: '2025-12-31' });
  assert.deepEqual(util.rangeFor('year', '2026-11-12'), { from: '2026-01-01', to: '2026-11-12' });
  assert.deepEqual(util.buildFilters({ q: ' ann ', tag: 'Donor', fund: '', amount_min: '50' }), { q: 'ann', amount_min: '50', tags: ['Donor'] });
  assert.equal(util.tagKind('Member: blocked'), 'bad');
});
