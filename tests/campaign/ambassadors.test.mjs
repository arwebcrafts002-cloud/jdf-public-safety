// Lane campaign: the year-end campaign and the ambassador program, offline. The database, Square and email are in-memory
// fakes; nothing reaches a real service. Run: node --test tests/campaign/
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { FakeDb, FakeSquare, install, mockRes, setEnv, webhookReq, paymentEvent, require } from '../a/harness.mjs';
import { makeFakeDb, makeSender, makeRes, uuid } from '../c/fake-db.mjs';

setEnv();
const A = require('../../api/_lib/ambassadors.js');
const api = require('../../api/ambassadors.js');
const admin = require('../../api/admin-tools.js');
const intake = require('../../api/intake.js');
const pay = require('../../api/square-pay.js');
const hook = require('../../api/square-webhook.js');
const settings = require('../../api/donation-settings.js');
const ROOT = new URL('../../', import.meta.url);
const read = (f) => fs.readFileSync(new URL(f, ROOT), 'utf8');

const NOW = new Date('2026-12-01T20:00:00.000Z');
const CAMPAIGN = () => ({ slug: 'year-end-2026', title: 'Year-end campaign 2026', goal_cents: 25000000, starts_at: '2026-11-22T08:00:00.000Z', ends_at: '2027-01-01T07:59:59.000Z', offline_cents: 0, offline_donors: 0, active: true });
const day = (d) => new Date(NOW.getTime() - d * 86400e3).toISOString();

/* ------------------------------------------------------------------ the math */
test('totals: completed gifts in the window, after refunds and covered fees, plus the offline amount', () => {
  const c = Object.assign(CAMPAIGN(), { offline_cents: 50000, offline_donors: 2 });
  const sum = A.summarize(c, [
    { id: 'g1', amount_cents: 18000, status: 'completed', paid_at: day(1), donor_id: 'd1', ambassador_id: 'a1' },
    { id: 'g2', amount_cents: 36088, fee_covered: true, fee_cents: 1088, status: 'completed', paid_at: day(2), donor_id: 'd2', ambassador_id: 'a1' },
    { id: 'g3', amount_cents: 61800, refunded_cents: 11800, status: 'partially_refunded', paid_at: day(3), donor_id: 'd1' },
    { id: 'g4', amount_cents: 99900, refunded_cents: 99900, status: 'refunded', paid_at: day(3), donor_id: 'd3' },   // fully refunded: not counted
    { id: 'g5', amount_cents: 18000, status: 'pending', paid_at: day(1), donor_id: 'd4' },                          // not paid yet
    { id: 'g6', amount_cents: 18000, status: 'failed', paid_at: day(1), donor_id: 'd5' },
    { id: 'g7', amount_cents: 18000, status: 'completed', paid_at: '2026-11-22T07:59:59.000Z', donor_id: 'd6' },    // one second before the start
    { id: 'g8', amount_cents: 18000, status: 'completed', paid_at: '2027-01-01T08:00:00.000Z', donor_id: 'd7' },    // after Dec 31 23:59:59 LA
    { id: 'g9', amount_cents: 18000, status: 'completed', paid_at: '2026-11-22T08:00:00.000Z', donor_email: 'X@Example.org' },   // exactly the start
    { id: 'g10', amount_cents: 3600, status: 'completed', paid_at: '2027-01-01T07:59:59.000Z', donor_email: 'x@example.org', ambassador_id: 'a2' },   // the last second
  ]);
  assert.equal(sum.online_cents, 18000 + 35000 + 50000 + 18000 + 3600);
  assert.equal(sum.offline_cents, 50000);
  assert.equal(sum.raised_cents, sum.online_cents + 50000);
  assert.equal(sum.gifts, 5);
  assert.equal(sum.donors, 3 + 2, 'd1, d2 and one email (case-insensitive), plus two offline donors');
  assert.deepEqual(sum.by.a1, { raised_cents: 53000, gifts: 2, last_gift_at: day(1) });
  assert.equal(sum.by.a2.raised_cents, 3600);
  const v = A.campaignView(c, sum, NOW);
  assert.equal(v.percent, Math.floor(sum.raised_cents * 100 / 25000000));
  assert.equal(v.days_left, 31);
  assert.equal(v.open, true);
  assert.equal(A.daysLeft(c, '2027-01-02T00:00:00Z'), 0);
});

test('the seeded window: Nov 22 00:00 to Dec 31 23:59:59, Los Angeles time', () => {
  const sql = read('db/ambassadors.sql');
  assert.match(sql, /'year-end-2026', 'Year-end campaign 2026', 25000000,/);
  assert.match(sql, /timestamptz '2026-12-31 23:59:59 America\/Los_Angeles'/);
  assert.equal(A.laToUtc('2026-12-31', '23:59:59').toISOString(), '2027-01-01T07:59:59.000Z');
  assert.equal(A.laToUtc('2026-11-22', '00:00:00').toISOString(), '2026-11-22T08:00:00.000Z');
  assert.equal(A.laToUtc('2026-07-04', '00:00:00').toISOString(), '2026-07-04T07:00:00.000Z', 'summer time');
  assert.ok(!/insert into (donations|ambassadors)\b/.test(sql), 'no amounts or ambassadors are seeded');
});

test('leaderboard: approved and opted in only, most raised first, safe fields only', () => {
  const ambs = [
    { id: 'a1', slug: 'dana', display_name: 'Dana', status: 'approved', show_on_leaderboard: true, approved_at: day(5), profile_id: 'p1', staff_note: 'x' },
    { id: 'a2', slug: 'eli', display_name: 'Eli', status: 'approved', show_on_leaderboard: false, approved_at: day(5) },
    { id: 'a3', slug: 'noa', display_name: 'Noa', status: 'pending', show_on_leaderboard: true },
    { id: 'a4', slug: 'micah', display_name: 'Micah', status: 'approved', show_on_leaderboard: true, approved_at: day(4) },
    { id: 'a5', slug: 'rina', display_name: 'Rina', status: 'paused', show_on_leaderboard: true },
    { id: 'a6', slug: 'avi', display_name: 'Avi', status: 'approved', show_on_leaderboard: true, approved_at: day(3) },
  ];
  const sum = { by: { a1: { raised_cents: 18000, gifts: 1 }, a2: { raised_cents: 900000, gifts: 9 }, a4: { raised_cents: 36000, gifts: 1 }, a5: { raised_cents: 1, gifts: 1 } } };
  const lb = A.leaderboard(ambs, sum);
  assert.deepEqual(lb.map((r) => r.slug), ['micah', 'dana', 'avi']);
  assert.deepEqual(lb[0], { rank: 1, slug: 'micah', display_name: 'Micah', photo_url: null, goal_cents: null, raised_cents: 36000, gifts: 1 });
  assert.equal(A.publicCard(ambs[2], sum), null, 'a pending ambassador has no public card');
  assert.equal(A.publicCard(ambs[4], sum), null, 'a paused ambassador has no public card');
  assert.deepEqual(Object.keys(A.publicCard(ambs[0], sum)).sort(), ['bio', 'display_name', 'gifts', 'goal_cents', 'photo_url', 'raised_cents', 'slug']);
  assert.equal(A.publicCard(Object.assign({}, ambs[0], { bio: 'hello', bio_hidden: true }), sum).bio, '', 'a hidden bio is not shown');
});

test('input: names, bios, goals and photo links are checked; slugs are tidy', () => {
  assert.equal(A.slugify('  Dana Cohén!! '), 'dana-cohen');
  assert.equal(A.slugify('A'), 'a-jdf');
  assert.equal(A.slugify('!!!'), 'friend');
  assert.ok(A.SLUG_RE.test(A.slugify('The Very Long Name Of Someone Who Raises A Lot Of Money')));
  const ok = A.cleanProfile({ display_name: ' Dana ', bio: 'Line one\r\n\r\n\r\n\r\nLine two', goal_dollars: '5,000', photo_url: 'https://example.org/me.jpg', show_on_leaderboard: false });
  assert.deepEqual(ok, { display_name: 'Dana', bio: 'Line one\n\nLine two', goal_cents: 500000, photo_url: 'https://example.org/me.jpg', show_on_leaderboard: false });
  const bad = (b) => { try { A.cleanProfile(b); return []; } catch (e) { return e.extra.fields; } };
  assert.deepEqual(bad({ display_name: 'D' }), ['display_name']);
  assert.deepEqual(bad({ display_name: 'Dana', bio: 'x'.repeat(601) }), ['bio']);
  assert.deepEqual(bad({ display_name: 'Dana', goal_dollars: '5' }), ['goal']);
  assert.deepEqual(bad({ display_name: 'Dana', goal_dollars: '10.50' }), ['goal']);
  for (const u of ['http://example.org/a.jpg', 'javascript:alert(1)', 'data:image/png;base64,AAA', 'https://user:pw@example.org/a.jpg', 'https://example.org/a b.jpg']) {
    assert.deepEqual(bad({ display_name: 'Dana', photo_url: u }), ['photo_url'], u);
  }
  assert.equal(A.cleanProfile({ display_name: 'Dana', bio: 'x'.repeat(600) }).bio.length, 600);
});

/* ------------------------------------------------------------------ public read and member actions (api/ambassadors.js) */
function apiWorld(extra) {
  const p = (name, status) => ({ id: uuid(), email: name + '@example.org', full_name: name[0].toUpperCase() + name.slice(1) + ' Sample', phone: '(310) 555-0100', role: 'member', status });
  const dana = p('dana', 'approved'), eli = p('eli', 'pending'), unconfirmed = p('newbie', 'pending'), blocked = p('blocked', 'blocked'), staff = Object.assign(p('staffy', 'approved'), { role: 'staff' });
  const amb = { id: uuid(), profile_id: dana.id, slug: 'dana-sample', display_name: 'Dana', bio: 'JDF made our block safer.', bio_hidden: false, photo_url: null, goal_cents: 500000, status: 'approved', show_on_leaderboard: true, staff_note: 'met at shul', created_at: day(9), approved_at: day(8) };
  const db = makeFakeDb(Object.assign({
    profiles: [dana, eli, unconfirmed, blocked, staff], campaigns: [CAMPAIGN()], ambassadors: [amb], staff_audit: [],
    donations: [
      { id: uuid(), amount_cents: 18000, refunded_cents: 0, status: 'completed', paid_at: day(2), donor_id: 'd1', donor_email: 'donor1@example.org', ambassador_id: amb.id },
      { id: uuid(), amount_cents: 36000, refunded_cents: 0, status: 'completed', paid_at: day(1), donor_id: 'd2', donor_email: 'donor2@example.org' },
    ],
    donation_intents: [],
  }, extra || {}));
  db.addUser('t-dana', { id: dana.id, email: dana.email, email_confirmed_at: day(30) });
  db.addUser('t-eli', { id: eli.id, email: eli.email, email_confirmed_at: day(30) });
  db.addUser('t-new', { id: unconfirmed.id, email: unconfirmed.email, email_confirmed_at: null });
  db.addUser('t-blocked', { id: blocked.id, email: blocked.email, email_confirmed_at: day(30) });
  db.addUser('t-staff', { id: staff.id, email: staff.email, email_confirmed_at: day(30) });
  return { db, dana, eli, staff, amb: db.tables.ambassadors[0] };   // the fake copies its seed: use the stored row
}
async function get(w, query) {
  const res = makeRes();
  await api({ method: 'GET', headers: {}, query: query || {} }, res, { ctx: { db: w.db, now: () => NOW } });
  return { status: res.statusCode, body: res.body, headers: res.headers };
}
async function post(w, body, token) {
  const res = makeRes();
  const headers = { 'content-type': 'application/json', origin: 'https://www.lajdf.com' };
  if (token) headers.authorization = 'Bearer ' + token;
  await api({ method: 'POST', headers, body }, res, { ctx: { db: w.db, now: () => NOW } });
  return { status: res.statusCode, body: res.body };
}

test('public read: real totals, the leaderboard and a card, and never an email, account id or staff note', async () => {
  const w = apiWorld();
  const r = await get(w, { a: 'dana-sample' });
  assert.equal(r.status, 200);
  assert.equal(r.body.campaign.raised_cents, 54000);
  assert.equal(r.body.campaign.goal_cents, 25000000);
  assert.equal(r.body.campaign.gifts, 2);
  assert.equal(r.body.campaign.donors, 2);
  assert.deepEqual(r.body.leaderboard, [{ rank: 1, slug: 'dana-sample', display_name: 'Dana', photo_url: null, goal_cents: 500000, raised_cents: 18000, gifts: 1 }]);
  assert.equal(r.body.ambassador.raised_cents, 18000);
  assert.equal(r.body.ambassador.bio, 'JDF made our block safer.');
  const text = JSON.stringify(r.body);
  for (const leak of ['@', w.dana.id, 'profile_id', 'met at shul', 'staff_note', 'donor1', 'd1']) assert.ok(!text.includes(leak), 'public answer leaks ' + leak);
  assert.match(r.headers['cache-control'], /s-maxage=30/);
  assert.equal((await get(w, { a: 'nobody-here' })).body.ambassador, null);
  assert.equal((await get(w, { a: '<script>' })).body.ambassador, null);
  w.amb.status = 'paused';
  const p = await get(w, { a: 'dana-sample' });
  assert.equal(p.body.ambassador, null, 'a paused link shows the general page');
  assert.deepEqual(p.body.leaderboard, []);
});

test('public read before db/ambassadors.sql is applied: an empty campaign, not an error', async () => {
  const w = apiWorld();
  delete w.db.tables.campaigns; delete w.db.tables.ambassadors;
  const r = await get(w, {});
  assert.deepEqual([r.status, r.body.ok, r.body.campaign], [200, true, null]);
});

test('apply: signed in with a confirmed email only; starts pending; slug made unique; edits stay pending', async () => {
  const w = apiWorld();
  assert.equal((await post(w, { action: 'apply', display_name: 'Eli' })).status, 401);
  assert.equal((await post(w, { action: 'apply', display_name: 'Eli' }, 't-bogus')).status, 401);
  assert.equal((await post(w, { action: 'apply', display_name: 'Newbie' }, 't-new')).body.error, 'email_not_confirmed');
  assert.equal((await post(w, { action: 'apply', display_name: 'Blocked' }, 't-blocked')).body.error, 'not_allowed');
  assert.equal((await post(w, { action: 'apply', display_name: 'E' }, 't-eli')).body.error, 'invalid_fields');
  const r = await post(w, { action: 'apply', display_name: 'Dana Sample', bio: 'Why I give.', goal_dollars: 1800, show_on_leaderboard: true, status: 'approved', profile_id: w.dana.id }, 't-eli');
  assert.equal(r.status, 200);
  assert.equal(r.body.ambassador.status, 'pending', 'the browser cannot make itself approved');
  assert.equal(r.body.ambassador.slug, 'dana-sample-2', 'the taken slug gets a number');
  const row = w.db.tables.ambassadors.find((a) => a.slug === 'dana-sample-2');
  assert.equal(row.profile_id, w.eli.id, 'the profile comes from the token, never the body');
  assert.equal(row.goal_cents, 180000);
  // A second send while pending updates the application instead of making another.
  const again = await post(w, { action: 'apply', display_name: 'Eli S', bio: 'Updated.' }, 't-eli');
  assert.equal(again.body.updated, true);
  assert.equal(w.db.tables.ambassadors.filter((a) => a.profile_id === w.eli.id).length, 1);
  assert.equal((await post(w, { action: 'apply', display_name: 'Dana again' }, 't-dana')).body.error, 'exists');
  const me = await post(w, { action: 'me' }, 't-dana');
  assert.equal(me.body.ambassador.raised_cents, 18000);
  assert.equal(me.body.ambassador.link, 'https://www.lajdf.com/give?a=dana-sample');
  assert.ok(!JSON.stringify(me.body).includes('met at shul'), 'a member never sees the staff note');
  const up = await post(w, { action: 'update', bio: 'New words.', slug: 'other-name' }, 't-dana');
  assert.equal(up.body.ambassador.bio, 'New words.');
  assert.equal(up.body.ambassador.slug, 'dana-sample', 'an approved link never changes from the member side');
  assert.equal(up.body.ambassador.status, 'approved');
  assert.equal((await post(w, { action: 'update', bio: 'x'.repeat(601) }, 't-dana')).body.error, 'invalid_fields');
  w.amb.status = 'rejected';
  assert.equal((await post(w, { action: 'update', bio: 'Back' }, 't-dana')).body.error, 'rejected');
});

test('POST is JSON from our own site only', async () => {
  const w = apiWorld();
  const res = makeRes();
  await api({ method: 'POST', headers: { 'content-type': 'text/plain', origin: 'https://www.lajdf.com' }, body: '{}' }, res, { ctx: { db: w.db, now: () => NOW } });
  assert.equal(res.statusCode, 415);
  const res2 = makeRes();
  await api({ method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example' }, body: {} }, res2, { ctx: { db: w.db, now: () => NOW } });
  assert.equal(res2.statusCode, 403);
});

/* ------------------------------------------------------------------ attribution */
test('attribution: by slug, approved ambassadors only, fresh unpaid gifts only, never moved', async () => {
  const w = apiWorld();
  const intent = (extra) => { const it = Object.assign({ id: crypto.randomUUID(), created_at: new Date(NOW.getTime() - 60e3).toISOString(), ambassador_id: null, matched_donation: null, matched_subscription: null }, extra); w.db.tables.donation_intents.push(it); return it; };
  const it = intent();
  let r = await post(w, { action: 'attribute', intentId: it.id, slug: 'dana-sample' });
  assert.deepEqual([r.body.ok, r.body.attributed, r.body.name], [true, true, 'Dana']);
  assert.equal(it.ambassador_id, w.amb.id);
  // An ambassador id from the browser is never used, only the slug.
  const it2 = intent();
  r = await post(w, { action: 'attribute', intentId: it2.id, slug: 'nobody', ambassador_id: w.amb.id });
  assert.equal(r.body.attributed, false); assert.equal(it2.ambassador_id, null);
  for (const st of ['pending', 'paused', 'rejected']) {
    w.amb.status = st;
    r = await post(w, { action: 'attribute', intentId: it2.id, slug: 'dana-sample' });
    assert.equal(r.body.attributed, false, st); assert.equal(it2.ambassador_id, null, st);
  }
  w.amb.status = 'approved';
  const other = { id: uuid(), profile_id: w.eli.id, slug: 'eli-sample', display_name: 'Eli', status: 'approved', show_on_leaderboard: true };
  w.db.tables.ambassadors.push(other);
  r = await post(w, { action: 'attribute', intentId: it.id, slug: 'eli-sample' });
  assert.deepEqual([r.body.attributed, r.body.reason, it.ambassador_id], [false, 'already_credited', w.amb.id], 'a credited gift is never moved');
  const paid = intent({ matched_donation: uuid() });
  assert.equal((await post(w, { action: 'attribute', intentId: paid.id, slug: 'eli-sample' })).body.reason, 'already_paid');
  const old = intent({ created_at: new Date(NOW.getTime() - 25 * 3600e3).toISOString() });
  assert.equal((await post(w, { action: 'attribute', intentId: old.id, slug: 'eli-sample' })).body.reason, 'too_old');
  assert.equal((await post(w, { action: 'attribute', intentId: 'not-a-uuid', slug: 'eli-sample' })).status, 422);
  assert.equal((await post(w, { action: 'attribute', intentId: crypto.randomUUID(), slug: 'eli-sample' })).body.reason, 'not_found');
});

/* ------------------------------------------------------------------ staff (api/admin-tools.js) */
async function staff(w, action, params, token) {
  const res = makeRes();
  await admin({ method: 'POST', headers: { authorization: 'Bearer ' + (token || 't-staff') }, body: Object.assign({ action }, params || {}) }, res, { ctx: { db: w.db, send: makeSender(), now: () => NOW } });
  return { status: res.statusCode, body: res.body };
}
const audits = (w, action) => w.db.tables.staff_audit.filter((a) => a.action === action);

test('staff only: members cannot list, approve, edit or change the campaign', async () => {
  const w = apiWorld();
  for (const [action, params] of [['ambassadors.list', {}], ['ambassadors.set_status', { id: w.amb.id, status: 'approved' }], ['ambassadors.edit', { id: w.amb.id, bio_hidden: true }], ['campaign.get', {}], ['campaign.save', { offline_dollars: 100 }]]) {
    assert.equal((await staff(w, action, params, 't-dana')).status, 403, action);
    assert.equal((await staff(w, action, params, 't-nobody')).status, 401, action);
  }
  assert.equal(w.amb.bio_hidden, false);
  assert.equal(w.db.tables.campaigns[0].offline_cents, 0);
});

test('staff: list with totals, approve, pause, reject, edit and hide a bio; every change audited', async () => {
  const w = apiWorld();
  const pending = { id: uuid(), profile_id: w.eli.id, slug: 'eli-sample', display_name: 'Eli', bio: 'Hello', status: 'pending', show_on_leaderboard: true, created_at: day(1) };
  w.db.tables.ambassadors.push(pending);
  let r = await staff(w, 'ambassadors.list', {});
  assert.equal(r.status, 200);
  assert.equal(r.body.rows[0].slug, 'eli-sample', 'pending applications first');
  assert.equal(r.body.rows[0].email, 'eli@example.org', 'staff see the email');
  assert.equal(r.body.rows[1].raised_cents, 18000);
  assert.deepEqual([r.body.counts.pending, r.body.counts.approved], [1, 1]);
  assert.equal(r.body.campaign.raised_cents, 54000);
  r = await staff(w, 'ambassadors.list', { status: 'approved', limit: 25, offset: 0 });
  assert.deepEqual(r.body.rows.map((x) => x.slug), ['dana-sample']);
  r = await staff(w, 'ambassadors.set_status', { id: pending.id, status: 'approved' });
  assert.equal(r.status, 200);
  assert.deepEqual([pending.status, pending.approved_at, pending.approved_by], ['approved', NOW.toISOString(), w.staff.id]);
  await staff(w, 'ambassadors.set_status', { id: pending.id, status: 'paused' });
  await staff(w, 'ambassadors.set_status', { id: pending.id, status: 'rejected' });
  assert.equal(pending.status, 'rejected');
  assert.equal((await staff(w, 'ambassadors.set_status', { id: pending.id, status: 'banana' })).status, 400);
  assert.equal((await staff(w, 'ambassadors.set_status', { id: 'nope', status: 'approved' })).status, 400);
  assert.equal((await staff(w, 'ambassadors.set_status', { id: pending.id, status: 'rejected' })).body.unchanged, true);
  assert.deepEqual(audits(w, 'ambassadors.set_status').map((a) => a.detail.to), ['approved', 'paused', 'rejected']);
  assert.equal(audits(w, 'ambassadors.set_status')[0].actor_id, w.staff.id);
  r = await staff(w, 'ambassadors.edit', { id: w.amb.id, bio_hidden: true, display_name: 'Dana S.' });
  assert.equal(r.status, 200);
  assert.deepEqual([w.amb.bio_hidden, w.amb.display_name, w.amb.bio], [true, 'Dana S.', 'JDF made our block safer.']);
  assert.deepEqual(audits(w, 'ambassadors.edit')[0].detail.fields.sort(), ['bio_hidden', 'display_name']);
  assert.ok(!JSON.stringify(audits(w, 'ambassadors.edit')).includes('block safer'), 'the audit log never holds the bio text');
  assert.equal((await get(w, { a: 'dana-sample' })).body.ambassador.bio, '', 'the hidden bio is gone from the public page');
  assert.equal((await staff(w, 'ambassadors.edit', { id: w.amb.id, slug: 'eli-sample' })).body.error, 'slug_taken');
  assert.equal((await staff(w, 'ambassadors.edit', { id: w.amb.id, photo_url: 'http://x.org/a.jpg' })).body.error, 'invalid_fields');
  const csv = await staff(w, 'ambassadors.list', { format: 'csv' });
  assert.match(csv.body, /Display name,Account name,Email/);
  assert.equal(audits(w, 'export')[0].target_table, 'ambassadors');
});

test('staff: campaign settings (goal, dates, offline amount) validated, saved and audited', async () => {
  const w = apiWorld();
  for (const [p, f] of [[{ goal_dollars: 0 }, 'goal'], [{ goal_dollars: 'abc' }, 'goal'], [{ offline_dollars: -5 }, 'offline'], [{ offline_donors: 1.5 }, 'offline_donors'], [{ start_day: '2026-13-45x' }, 'start'], [{ start_day: '2027-02-01' }, 'end']]) {
    const r = await staff(w, 'campaign.save', p);
    assert.equal(r.status, 422, JSON.stringify(p)); assert.deepEqual(r.body.fields, [f], JSON.stringify(p));
  }
  const r = await staff(w, 'campaign.save', { goal_dollars: '300,000', offline_dollars: '12500.50', offline_donors: 4, start_day: '2026-11-15', end_day: '2026-12-31' });
  assert.equal(r.status, 200);
  const c = w.db.tables.campaigns[0];
  assert.deepEqual([c.goal_cents, c.offline_cents, c.offline_donors, c.starts_at, c.ends_at], [30000000, 1250050, 4, '2026-11-15T08:00:00.000Z', '2027-01-01T07:59:59.000Z']);
  assert.equal(r.body.campaign.raised_cents, 54000 + 1250050);
  assert.equal(r.body.campaign.donors, 2 + 4);
  const a = audits(w, 'campaign.save')[0];
  assert.deepEqual(a.detail.goal_cents, { from: 25000000, to: 30000000 });
  assert.equal(a.target_id, 'year-end-2026');
  assert.equal((await staff(w, 'campaign.save', { goal_dollars: 300000 })).body.unchanged, true);
  assert.equal((await get(w, {})).body.campaign.raised_cents, 54000 + 1250050, 'the public total includes the offline amount');
});

/* ------------------------------------------------------------------ the whole path: give through a link, get one email */
class Db extends FakeDb {
  constructor() {
    super();
    Object.assign(this.t, { campaigns: [CAMPAIGN()], ambassadors: [], profiles: [] });
    this.t.campaigns[0].starts_at = new Date(Date.now() - 5 * 86400e3).toISOString();
    this.t.campaigns[0].ends_at = new Date(Date.now() + 30 * 86400e3).toISOString();
  }
}
function payWorld() {
  setEnv();
  settings._resetCache();
  const db = new Db(), square = new FakeSquare();
  const restore = install({ db, square });
  const sender = makeSender();
  hook._test._setSend(sender);
  const profile = { id: crypto.randomUUID(), email: 'ambassador@example.org', full_name: 'Talia Sample' };
  db.t.profiles.push(profile);
  const amb = { id: crypto.randomUUID(), profile_id: profile.id, slug: 'talia', display_name: 'Talia', bio: '', status: 'approved', show_on_leaderboard: true, goal_cents: 100000, created_at: new Date().toISOString() };
  db.t.ambassadors.push(amb);
  return { db, square, sender, restore, amb };
}
const call = async (fn, req) => { const res = mockRes(); await fn(req, res); return res; };
const json = { 'content-type': 'application/json' };
const donorOf = (extra) => Object.assign({ type: 'donation_intent', amount: 180, frequency: 'once', first_name: 'Dana', last_name: 'Cohen', email: 'dana@example.org' }, extra);

test('end to end: a gift through a link is credited, and the ambassador is emailed once', async () => {
  const w = payWorld();
  try {
    const it = await call(intake, { method: 'POST', headers: {}, body: donorOf({}) });
    assert.equal(it.code, 200);
    const attr = await call(api, { method: 'POST', headers: json, body: { action: 'attribute', intentId: it.body.intentId, slug: 'talia' } });
    assert.equal(attr.body.attributed, true);
    const p = await call(pay, { method: 'POST', headers: json, body: { token: 'cnon:card-nonce-ok', intentId: it.body.intentId, idempotencyKey: crypto.randomUUID() } });
    assert.equal(p.code, 200);
    const d = w.db.t.donations[0];
    assert.equal(d.ambassador_id, w.amb.id, 'square-pay copies the credit onto the donation');
    const payment = w.square.payments.get(d.square_payment_id);
    const ev = paymentEvent(Object.assign({}, payment, { location_id: 'LOC' }), 'ev-a1');
    assert.equal((await call(hook, webhookReq(ev))).code, 200);
    const mails = () => w.sender.sent.filter((s) => s.template === 'ambassador-new-gift');
    assert.equal(mails().length, 1);
    const m = mails()[0];
    assert.equal(m.to, 'ambassador@example.org');
    assert.equal(m.idempotencyKey, 'amb-gift-' + d.id);
    assert.equal(m.data.donor_name, 'Dana', 'first name only');
    assert.ok(!JSON.stringify(m).includes('Cohen') && !JSON.stringify(m).includes('dana@example.org'), 'no surname or email of the donor');
    assert.deepEqual([m.data.gift_amount, m.data.raised, m.data.gift_count, m.data.goal], ['$180', '$180', '1', '$1,000']);
    assert.equal(m.data.page_url, 'https://www.lajdf.com/give?a=talia');
    assert.equal(m.data.signer_name, 'Leah Rosen');
    // Square delivers again (a new event id) and a later update arrives: still one email.
    await call(hook, webhookReq(paymentEvent(Object.assign({}, payment, { location_id: 'LOC' }), 'ev-a2')));
    await call(hook, webhookReq(paymentEvent(Object.assign({}, payment, { location_id: 'LOC' }), 'ev-a1')));
    assert.equal(mails().length, 1, 'once per donation');
    assert.ok(d.ambassador_notified_at);
  } finally { w.restore(); }
});

test('end to end: anonymous gifts say "An anonymous donor"; a gift with no link sends nothing; a failed send is retried', async () => {
  const w = payWorld();
  try {
    const it = await call(intake, { method: 'POST', headers: {}, body: donorOf({ is_anonymous: true, anonymous: true }) });
    w.db.t.donation_intents[0].is_anonymous = true;
    w.db.t.donation_intents[0].ambassador_id = w.amb.id;
    const fails = makeSender(['ambassador-new-gift']);
    hook._test._setSend(fails);
    const pay1 = { id: 'PAYANON1', status: 'COMPLETED', amount_money: { amount: 18000, currency: 'USD' }, reference_id: it.body.intentId, buyer_email_address: 'dana@example.org', location_id: 'LOC', created_at: new Date().toISOString() };
    await call(hook, webhookReq(paymentEvent(pay1, 'ev-b1')));
    const d = w.db.t.donations.find((x) => x.square_payment_id === 'PAYANON1');
    assert.equal(d.ambassador_id, w.amb.id, 'the webhook copies the credit from the intent');
    assert.equal(d.ambassador_notified_at, null, 'a failed send releases the claim');
    hook._test._setSend(w.sender);
    await call(hook, webhookReq(paymentEvent(pay1, 'ev-b2')));
    const m = w.sender.sent.filter((s) => s.template === 'ambassador-new-gift');
    assert.equal(m.length, 1);
    assert.equal(m[0].data.donor_name, 'An anonymous donor');
    // No link: no ambassador email at all.
    const it2 = await call(intake, { method: 'POST', headers: {}, body: donorOf({ email: 'other@example.org' }) });
    await call(hook, webhookReq(paymentEvent({ id: 'PAYPLAIN', status: 'COMPLETED', amount_money: { amount: 18000, currency: 'USD' }, reference_id: it2.body.intentId, buyer_email_address: 'other@example.org', location_id: 'LOC', created_at: new Date().toISOString() }, 'ev-b3')));
    assert.equal(w.db.t.donations.find((x) => x.square_payment_id === 'PAYPLAIN').ambassador_id, undefined);
    assert.equal(w.sender.sent.filter((s) => s.template === 'ambassador-new-gift').length, 1);
  } finally { w.restore(); }
});

test('end to end: before db/ambassadors.sql is applied, gifts and receipts are untouched', async () => {
  const w = payWorld();
  try {
    delete w.db.t.ambassadors; delete w.db.t.campaigns;
    const it = await call(intake, { method: 'POST', headers: {}, body: donorOf({}) });
    const attr = await call(api, { method: 'POST', headers: json, body: { action: 'attribute', intentId: it.body.intentId, slug: 'talia' } });
    assert.equal(attr.body.attributed, false);
    const p = await call(pay, { method: 'POST', headers: json, body: { token: 'cnon:card-nonce-ok', intentId: it.body.intentId, idempotencyKey: crypto.randomUUID() } });
    assert.equal(p.code, 200);
    const d = w.db.t.donations[0];
    assert.equal(d.ambassador_id, undefined);
    await call(hook, webhookReq(paymentEvent(Object.assign({}, w.square.payments.get(d.square_payment_id), { location_id: 'LOC' }), 'ev-c1')));
    assert.equal(w.sender.sent.filter((s) => s.template === 'donation-receipt').length, 1);
  } finally { w.restore(); }
});

/* ------------------------------------------------------------------ the files */
test('db/ambassadors.sql: RLS on, applications reachable only by the server key, idempotent', () => {
  const sql = read('db/ambassadors.sql');
  for (const t of ['campaigns', 'ambassadors']) {
    assert.match(sql, new RegExp('create table if not exists ' + t + ' '));
    assert.match(sql, new RegExp('alter table ' + t + '\\s+enable row level security'));
  }
  assert.match(sql, /revoke all on ambassadors from anon, authenticated/);
  assert.ok(!/create policy [a-z_]+ on ambassadors/.test(sql));
  assert.match(sql, /on conflict \(slug\) do nothing/);
  for (const t of ['donations', 'donation_intents', 'subscriptions']) assert.match(sql, new RegExp('alter table ' + t + '\\s+add column if not exists ambassador_id'));
  assert.match(sql, /check \(char_length\(bio\) <= 600\)/);
});

test('campaign files: no em dash, no founder name, no neighborhood names, no secrets', () => {
  const files = ['give.html', 'css/give.css', 'js/give.js', 'account.html', 'js/portal.js', 'js/member-app.js', 'css/member-app.css', 'js/admin-ambassadors.js',
    'api/ambassadors.js', 'api/_lib/ambassadors.js', 'db/ambassadors.sql', 'emails/ambassador-new-gift.html'];
  for (const f of files) {
    const t = read(f);
    assert.ok(!/[–—]/.test(t), f + ' has an en or em dash');
    assert.ok(!/Sinai|David/.test(t), f + ' names the founder');
    assert.ok(!/Pico|Beverlywood|Zone 1|Century City|San Fernando|La Cienega|Roxbury/.test(t), f + ' names a neighborhood or a zone');
    assert.ok(!/sb_secret_|service_role key=|SQUARE_ACCESS_TOKEN\s*=\s*['"]/.test(t), f);
  }
});
