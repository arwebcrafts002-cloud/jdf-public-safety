// Lane dedupe: duplicate donors. Run: node --test tests/dedupe/*.test.mjs   Plain node, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeDb, mockRes, setEnv, req, require } from '../g/fake.mjs';

const M = require('../../api/_lib/donor-match.js');
const DD = require('../../api/_lib/dedupe.js');
const handler = require('../../api/admin-people.js');
const staff = async () => ({ ok: true, userId: 'staff-1', email: 'staff@example.org' });
const call = async (db, body, requireStaff = staff) => { setEnv(); const res = mockRes(); await handler(req(body), res, { ctx: { db }, requireStaff }); return res; };

const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222', C = '33333333-3333-4333-8333-333333333333';

// The fake database cannot read array contains (cs.); answer that one query here.
const sbOf = (db) => async (method, path, body, prefer) => {
  if (path.includes('alternate_emails=cs.')) {
    const want = decodeURIComponent(path.split('alternate_emails=cs.')[1].split('&')[0]).replace(/^\{"|"\}$/g, '');
    return db.t.donors.filter((d) => (d.alternate_emails || []).includes(want)).map((d) => JSON.parse(JSON.stringify(d)));
  }
  return db.rest(path, { method, body, prefer });
};
const withCs = (db) => { const orig = db.rest; db.rest = async (p, o) => (p.includes('alternate_emails=cs.') ? sbOf(db)('GET', p) : orig(p, o)); return db; };
const world = () => withCs(makeDb({
  donors: [
    { id: A, email: 'brandon@example.org', first_name: 'Brandon', last_name: 'Ostfeld', phone: '(310) 555-0142', sms_consent: false, square_customer_id: 'SQ-1', alternate_emails: ['old@example.net'], created_at: '2026-01-01T00:00:00Z' },
    { id: B, email: 'bostfeld@example.com', first_name: 'brandon', last_name: ' OSTFELD', phone: '', sms_consent: false, created_at: '2026-02-01T00:00:00Z' },
  ],
  donations: [{ id: 'g1', donor_id: A, donor_email: 'brandon@example.org', amount_cents: 5000, status: 'completed' }, { id: 'g2', donor_id: B, donor_email: 'bostfeld@example.com', amount_cents: 2500, status: 'completed', founder_number: 4 }],
  subscriptions: [{ id: 's1', donor_id: B, donor_email: 'bostfeld@example.com', square_customer_id: 'SQ-9', amount_cents: 1000 }],
  people: [
    { email: 'brandon@example.org', gifts: 1, lifetime_cents: 5000, last_gift_at: '2026-05-01T00:00:00Z', member_status: null, profile_id: null },
    { email: 'bostfeld@example.com', gifts: 1, lifetime_cents: 2500, last_gift_at: '2026-04-01T00:00:00Z', member_status: 'approved', profile_id: 'u1' },
  ],
  people_merges: [], staff_audit: [],
}));

test('normalizers: email lower-cased and trimmed only, phone US 10 digits, name case and spacing', () => {
  assert.equal(M.normEmail('  Brandon.O+tag@Gmail.com '), 'brandon.o+tag@gmail.com', 'dots and +tags are not stripped');
  assert.equal(M.normEmail('nope'), '');
  assert.equal(M.normPhone('+1 (310) 555-0142'), '3105550142');
  assert.equal(M.normPhone('555-0142'), '');
  assert.equal(M.normName(' Brandon ', 'OSTFELD  '), 'brandon ostfeld');
  assert.equal(M.normName('Brandon', ''), '');
});

test('prevention: a gift matches an existing donor by email (any case), merged address, Square customer, then phone plus name', async () => {
  const db = world(), sb = sbOf(db);
  assert.equal((await M.ensureDonor(sb, { email: ' BRANDON@Example.org ', first_name: 'B' })).id, A);
  assert.equal((await M.ensureDonor(sb, { email: 'Old@Example.net' })).id, A, 'an address merged into a donor lands on that donor');
  assert.equal((await M.ensureDonor(sb, { email: 'brand.new@example.org' }, 'SQ-1')).id, A, 'same Square customer');
  assert.equal((await M.ensureDonor(sb, { email: 'other@example.org', first_name: 'Brandon', last_name: 'Ostfeld', phone: '310-555-0142' })).id, A, 'same phone and name');
  assert.equal(db.t.donors.length, 2, 'nothing was created');
  // phone alone, or a phone with a different name, never matches
  const x = await M.ensureDonor(sb, { email: 'someone@example.org', first_name: 'Dana', last_name: 'Cohen', phone: '310-555-0142' });
  assert.notEqual(x.id, A);
  const y = await M.ensureDonor(sb, { email: 'z@example.org', phone: '310-555-0142' });
  assert.notEqual(y.id, A);
  // gmail dots are NOT folded
  const g1 = await M.ensureDonor(sb, { email: 'a.b@gmail.com' }), g2 = await M.ensureDonor(sb, { email: 'ab@gmail.com' });
  assert.notEqual(g1.id, g2.id);
  assert.equal(db.t.donors.length, 6);
});

test('prevention: an existing donor is never renamed, blanks are filled, the Square customer is remembered', async () => {
  const db = world(), sb = sbOf(db);
  const d = await M.ensureDonor(sb, { email: 'bostfeld@example.com', first_name: 'Other', last_name: 'Name', phone: '310-555-0100' }, 'SQ-77');
  assert.equal(d.id, B);
  const row = db.t.donors.find((r) => r.id === B);
  assert.equal(row.first_name, 'brandon');
  assert.equal(row.phone, '310-555-0100');
  assert.equal(row.square_customer_id, 'SQ-77');
});

test('detection: grouping by email, Square customer, phone and name, strongest reason only', () => {
  const donors = [
    { id: A, email: 'a@x.org', first_name: 'Ann', last_name: 'Lee', phone: '310-555-0111', square_customer_id: 'S1' },
    { id: B, email: 'A@X.org', first_name: 'Ann', last_name: 'Lee', phone: '(310) 555 0111', square_customer_id: 'S1' },
    { id: C, email: 'c@x.org', first_name: 'ann', last_name: 'LEE', phone: '' },
    { id: 'd', email: 'd@x.org', first_name: 'Dee', last_name: 'Ray', phone: '213-555-0100' },
    { id: 'e', email: 'e@x.org', first_name: 'Eve', last_name: 'Ray', phone: '213-555-0100' },
    { id: 'f', email: 'f@x.org', first_name: 'Solo', last_name: 'Person' },
  ];
  const groups = DD.findGroups({ donors, people: [] });
  const by = Object.fromEntries(groups.map((g) => [g.reason, g]));
  assert.deepEqual(groups.map((g) => g.reason), ['email', 'phone', 'name']);
  assert.equal(by.email.confidence, 'certain');
  assert.equal(by.phone.confidence, 'high');
  assert.equal(by.name.confidence, 'possible');
  assert.deepEqual(by.phone.members.map((m) => m.id).sort(), ['d', 'e']);
  assert.ok(by.name.members.some((m) => m.id === C), 'the same name with another email is a possible duplicate');
});

test('detection: suggested keep is the record with an account, then the latest gift', async () => {
  const db = world();
  const r = await call(db, { action: 'people.duplicates' });
  assert.equal(r.code, 200);
  assert.equal(r.body.groups.length, 1);
  const g = r.body.groups[0];
  assert.equal(g.reason, 'name');
  assert.equal(g.keep, B, 'the one with the member account');
  assert.equal(g.members.find((m) => m.id === B).has_account, true);
  assert.equal(r.body.certain, 0);
});

test('merge: staff only', async () => {
  const db = world();
  const r = await call(db, { action: 'people.merge', keep: A, merge: B }, async () => ({ ok: false, status: 403, error: 'not_staff' }));
  assert.equal(r.code, 403);
  assert.equal(db.log.filter((l) => l.path.startsWith('rpc/merge_donors')).length, 0);
});

test('merge: refuses a donor merged into itself (by id and by email)', async () => {
  const db = world();
  let r = await call(db, { action: 'people.merge', keep: A, merge: A });
  assert.equal(r.code, 400); assert.equal(r.body.error, 'same_donor');
  r = await call(db, { action: 'people.merge', keep: 'brandon@example.org', merge: 'BRANDON@example.org' });
  assert.equal(r.code, 400);
  r = await call(db, { action: 'people.merge', keep: 'brandon@example.org', merge: 'old@example.net' });   // alternate of the same donor
  assert.equal(r.code, 400); assert.equal(r.body.error, 'same_donor');
  assert.equal(db.log.filter((l) => l.path.startsWith('rpc/merge_donors')).length, 0);
});

test('merge: calls the database function once, and audits both ids and both emails', async () => {
  const calls = [];
  const db = withCs(makeDb(world().t, { rpcs: { merge_donors: (b) => { calls.push(b); return { moved: { donations: 1 }, alternate_emails: ['bostfeld@example.com'] }; } } }));
  const r = await call(db, { action: 'people.merge', keep: A, merge: B });
  assert.equal(r.code, 200, JSON.stringify(r.body));
  assert.deepEqual(calls, [{ p_keep: A, p_drop: B, p_by: 'staff-1' }]);
  const a = db.t.staff_audit[0];
  assert.equal(a.action, 'people.donor_merge');
  assert.equal(a.actor_id, 'staff-1');
  assert.deepEqual([a.detail.keep_id, a.detail.merge_id, a.detail.keep_email, a.detail.merge_email], [A, B, 'brandon@example.org', 'bostfeld@example.com']);
});

test('merge all certain: merges same-email and same-customer groups only, never a name or phone match', async () => {
  const merged = [];
  const t = world().t;
  t.donors.push({ id: C, email: 'Brandon@Example.org', first_name: '', last_name: '' });   // same email, other case: certain
  t.people.push();
  const db = withCs(makeDb(t, { rpcs: { merge_donors: (b) => { merged.push([b.p_keep, b.p_drop]); return { moved: {} }; } } }));
  const r = await call(db, { action: 'people.merge_certain' });
  assert.equal(r.code, 200, JSON.stringify(r.body));
  assert.equal(r.body.merged, 1);
  assert.equal(merged.length, 1);
  assert.ok(merged[0].includes(A) && merged[0].includes(C) && !merged[0].includes(B), 'the Brandon Ostfeld name match with another email was NOT merged');
  assert.ok(db.t.staff_audit.some((x) => x.action === 'people.donor_merge_certain'));
});

test('db/dedupe.sql: security definer, service role only, repoints every donor_id table, never touches auth.users', () => {
  const sql = fs.readFileSync(new URL('../../db/dedupe.sql', import.meta.url), 'utf8');
  assert.match(sql, /function merge_donors\(p_keep uuid, p_drop uuid[^)]*\)[\s\S]*security definer/);
  assert.match(sql, /grant execute on function merge_donors[^;]*to service_role/);
  assert.match(sql, /revoke execute on function merge_donors[^;]*from public, anon, authenticated/);
  assert.match(sql, /raise exception 'same_donor'/);
  assert.match(sql, /column_name = 'donor_id'/);
  assert.match(sql, /alternate_emails/); assert.match(sql, /alternate_phones/);
  assert.match(sql, /delete from donors where id = p_drop/);
  assert.ok(!/auth\.users/i.test(sql.replace(/--.*$/gm, '')), 'auth.users is never touched');
  assert.ok(!/[–—]/.test(sql), 'no em or en dashes');
});

test('no em or en dashes in the new UI and server code', () => {
  for (const f of ['../../js/admin-people.js', '../../api/_lib/dedupe.js', '../../api/_lib/donor-match.js']) {
    const txt = fs.readFileSync(new URL(f, import.meta.url), 'utf8');
    assert.ok(!/[–—]/.test(txt), f);
  }
});
