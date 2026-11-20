import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const A = require('../../api/_lib/auto-merge.js');
const D = require('../../api/_lib/dedupe.js');

const donor = (id, email, first, last, phone, sq) => ({ id, email, first_name: first, last_name: last, phone, square_customer_id: sq || '', alternate_emails: [], alternate_phones: [], created_at: '2026-11-01T00:00:00Z' });
const U = (n) => '00000000-0000-4000-8000-00000000000' + n;

test('auto-merge: same phone and same name merges; same phone with different names does not; same name alone does not', () => {
  const groups = D.findGroups({ donors: [
    donor(U(1), 'a@example.org', 'Sam', 'Levi', '5615550000'), donor(U(2), 'b@example.org', 'Sam', 'Levi', '15615550000'),
    donor(U(3), 'c@example.org', 'Ari', 'Cohen', '3105550000'), donor(U(4), 'd@example.org', 'Dana', 'Cohen', '3105550000'),
    donor(U(5), 'e@example.org', 'Noa', 'Katz', ''), donor(U(6), 'f@example.org', 'Noa', 'Katz', ''),
  ] });
  const auto = A.autoGroups(groups);
  const ids = auto.map((g) => g.members.map((m) => m.id).sort().join(','));
  assert.deepEqual(ids, [U(1) + ',' + U(2)]);
});

test('auto-merge: same Square customer merges; a merge keeps the member account and is audited', async () => {
  const calls = [];
  const sb = async (path, opts) => {
    calls.push([path, opts && opts.body]);
    if (path.startsWith('/rest/v1/donors')) return { ok: true, data: [donor(U(1), 'x@example.org', 'A', 'B', '', 'SQ1'), donor(U(2), 'y@example.org', 'C', 'D', '', 'SQ1')] };
    if (path.startsWith('/rest/v1/profiles')) return { ok: true, data: [{ id: 'p1', email: 'y@example.org' }] };
    return { ok: true, data: {} };
  };
  const out = await A.run(sb);
  assert.equal(out.merged, 1);
  const merge = calls.find((c) => c[0] === '/rest/v1/rpc/merge_donors');
  assert.equal(merge[1].p_keep, U(2));
  assert.ok(calls.some((c) => c[0] === '/rest/v1/staff_audit' && c[1].action === 'people.donor_merge_auto'));
});

test('auto-merge: a database failure never throws', async () => {
  const out = await A.run(async () => { throw new Error('down'); });
  assert.deepEqual(out, { merged: 0, groups: 0 });
});
