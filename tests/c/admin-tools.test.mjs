// Offline tests: /api/admin-tools (staff check on every call, classes, members, lists, CSV, settings)
// and the browser files (no secret key, no em dash). Run: node --test tests/c/
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { makeFakeDb, makeSender, makeRes, uuid } from './fake-db.mjs';
const require = createRequire(import.meta.url);
const handler = require('../../api/admin-tools.js');
const A = handler.lib;
const T = require('../../api/training-notify.js').lib;

const H = 3600e3;
const NOW = new Date('2026-11-11T20:00:00.000Z');
const SECRETS = ['Secret Venue 77', '999 Hidden Road', 'Knock twice'];
Object.assign(process.env, { SUPABASE_URL: 'https://example.invalid', SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_test', RESEND_API_KEY: 'test', EMAIL_FROM: 'JDF <test@example.org>', SITE_URL: 'https://example.org' });
delete process.env.STAFF_NOTIFY_TO;

function world(seedExtra = {}, missing = {}) {
  const track = { id: uuid(), slug: 'self-defense-kids', name: 'Self-defense for kids', audience: 'Kids', sort: 6 };
  const p = (name, status, role) => ({ id: uuid(), email: name + '@example.com', full_name: name + ' Tester', phone: '555', status, role: role || 'member', created_at: NOW.toISOString() });
  const staff = p('staffy', 'approved', 'staff'), other = p('otherstaff', 'approved', 'staff'), blockedStaff = p('exstaff', 'blocked', 'staff');
  const m1 = p('alma', 'approved'), m2 = p('ben', 'approved'), pend = p('pat', 'pending'), unconf = p('uma', 'pending');
  const near = { id: uuid(), track_id: track.id, title: 'Kids class', starts_at: new Date(NOW.getTime() + 3 * H).toISOString(), ends_at: new Date(NOW.getTime() + 4.5 * H).toISOString(), capacity: 1, price_cents: 0, status: 'scheduled', area: 'Pico-Robertson', updated_at: NOW.toISOString() };
  const db = makeFakeDb(Object.assign({
    training_tracks: [track], profiles: [staff, other, blockedStaff, m1, m2, pend, unconf], training_sessions: [near],
    session_locations: [{ session_id: near.id, venue: SECRETS[0], address: SECRETS[1], arrival_notes: SECRETS[2] }],
    registrations: [
      { id: uuid(), session_id: near.id, user_id: m1.id, status: 'confirmed', created_at: NOW.toISOString(), notified_at: NOW.toISOString(), promoted_at: null, reminder_sent_at: NOW.toISOString() },
      { id: uuid(), session_id: near.id, user_id: m2.id, status: 'waitlist', created_at: NOW.toISOString(), notified_at: NOW.toISOString(), promoted_at: null, reminder_sent_at: null },
    ],
  }, seedExtra), missing);
  const confirmed = NOW.toISOString();
  for (const [tok, prof, conf] of [['t-staff', staff, confirmed], ['t-other', other, confirmed], ['t-blocked-staff', blockedStaff, confirmed], ['t-member', m1, confirmed], ['t-m2', m2, confirmed], ['t-pend', pend, confirmed], ['t-unconf', unconf, null]]) {
    db.addUser(tok, { id: prof.id, email: prof.email, email_confirmed_at: conf, last_sign_in_at: confirmed });
  }
  return { db, track, staff, other, m1, m2, pend, unconf, near };
}

async function call(w, action, params = {}, token = 't-staff', extra = {}) {
  const res = makeRes(), sender = makeSender();
  const req = { method: extra.method || 'POST', headers: token ? { authorization: 'Bearer ' + token } : {}, body: Object.assign({ action }, params) };
  await handler(req, res, { ctx: { db: w.db, send: sender, now: () => NOW } });
  return { status: res.statusCode, body: res.body, headers: res.headers, sent: sender.sent };
}

const hasSecret = (o) => SECRETS.some((s) => JSON.stringify(o).includes(s));

/* ---------------- who may call it ---------------- */
test('staff check: every call re-verifies the token and the profile', async () => {
  const w = world();
  assert.equal((await call(w, 'me', {}, 't-staff', { method: 'GET' })).status, 405);
  assert.equal((await call(w, 'me', {}, null)).status, 401, 'no token');
  assert.equal((await call(w, 'me', {}, 'forged')).status, 401, 'token Supabase does not recognise');
  assert.equal((await call(w, 'me', {}, 't-member')).status, 403, 'approved member is not staff');
  assert.equal((await call(w, 'donations.list', {}, 't-member')).body.error, 'not_staff');
  assert.equal((await call(w, 'me', {}, 't-blocked-staff')).status, 403, 'blocked staff');
  const unconfirmedStaff = world();
  unconfirmedStaff.db.addUser('t-staff-unconf', { id: unconfirmedStaff.staff.id, email: 'x', email_confirmed_at: null });
  assert.equal((await call(unconfirmedStaff, 'me', {}, 't-staff-unconf')).status, 403, 'staff without a confirmed email');
  const me = await call(w, 'me');
  assert.equal(me.status, 200);
  assert.equal(me.body.staff.email, 'staffy@example.com');
  assert.equal(me.body.reveal_hours, 24, 'the number shown to staff comes from the database');
  assert.equal(me.headers['cache-control'], 'no-store');
  assert.equal((await call(w, 'drop.everything')).status, 400);
  // A demoted account loses access on its very next call, with the same token.
  w.db.tables.profiles.find((x) => x.id === w.staff.id).role = 'member';
  assert.equal((await call(w, 'me')).status, 403);
});

test('the browser files hold no secret key and no em dash', () => {
  const files = ['js/staff-app.js', 'js/admin-people.js', 'js/admin-donations.js', 'js/admin-messages.js', 'js/admin-classes.js', 'js/admin-settings.js', 'js/portal.js', 'admin.html', 'trainings.html', 'account.html', 'css/portal.css'];
  const EM_DASH = String.fromCharCode(0x2014);
  for (const f of files) {
    const s = fs.readFileSync(new URL('../../' + f, import.meta.url), 'utf8');
    assert.ok(!/sb_secret_|service_role|SERVICE_ROLE|SUPABASE_SECRET/.test(s), f + ' mentions a secret key');
    assert.ok(!s.includes(EM_DASH), f + ' has an em dash');
  }
  for (const f of ['api/admin-tools.js', 'api/training-notify.js', 'db/training.sql', 'db/admin.sql', 'docs/lanes/C-REPORT.md']) {
    assert.ok(!fs.readFileSync(new URL('../../' + f, import.meta.url), 'utf8').includes(EM_DASH), f + ' has an em dash');
  }
});

/* ---------------- classes ---------------- */
test('sessions: add one; the address goes only to the private table', async () => {
  const w = world();
  const r = await call(w, 'sessions.save', { track_id: w.track.id, title: 'Women, level 1', date: '2026-12-03', start: '18:30', length_minutes: 90, capacity: 10, price: '0', status: 'scheduled', area: 'Beverlywood', venue: 'V', address: 'A 1', arrival_notes: '' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const s = w.db.tables.training_sessions.find((x) => x.id === r.body.id);
  assert.equal(s.starts_at, '2026-12-04T02:30:00.000Z');
  assert.ok(!('address' in s) && !('venue' in s));
  assert.equal(w.db.tables.session_locations.find((x) => x.session_id === s.id).address, 'A 1');
  assert.equal(w.db.tables.staff_audit.at(-1).action, 'sessions.create');
  assert.ok(!hasSecret(w.db.tables.staff_audit), 'audit log holds no address');
  const bad = await call(w, 'sessions.save', { track_id: w.track.id, date: '2026-12-03', start: '18:30', length_minutes: 90, capacity: 10, status: 'scheduled', area: '42 Elm Street', venue: '', address: '' });
  assert.equal(bad.status, 422);
  assert.deepEqual(bad.body.fields.sort(), ['area', 'location']);
});

test('sessions: list for staff includes the location, reveal time and attendees', async () => {
  const w = world();
  const r = await call(w, 'sessions.list', { scope: 'upcoming' });
  const s = r.body.sessions[0];
  assert.equal(s.address, SECRETS[1], 'staff see every address');
  assert.equal(s.revealed, true);
  assert.equal(s.confirmed, 1);
  assert.equal(s.waitlist, 1);
  assert.equal(s.registrations[0].status, 'confirmed', 'confirmed seats listed first');
  const csv = await call(w, 'sessions.list', { id: w.near.id, format: 'csv' });
  assert.match(csv.headers['content-type'], /^text\/csv/);
  assert.ok(csv.body.includes('alma@example.com') && !hasSecret(csv.body), 'attendee CSV has no address');
});

test('sessions: an edit emails attendees without the address, then a fresh reminder with it', async () => {
  const w = world();
  const s = (await call(w, 'sessions.list')).body.sessions[0];
  const edit = Object.assign({}, s, { id: s.id, start: '22:00', price: 0, address: 'New Secret 5', notify: true });
  const r = await call(w, 'sessions.save', edit);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.changes, ['time', 'location']);
  const changeMails = r.sent.filter((e) => e.template === 'training-session-changed');
  assert.deepEqual(changeMails.map((e) => e.to).sort(), ['alma@example.com', 'ben@example.com']);
  assert.ok(changeMails.every((e) => !JSON.stringify(e).includes('New Secret 5') && !hasSecret(e)));
  const rem = r.sent.filter((e) => e.template === 'training-reminder');
  assert.deepEqual(rem.map((e) => e.to), ['alma@example.com'], 'the confirmed member gets a new reminder; the waitlist does not');
  assert.ok(rem[0].data.session_location.includes('New Secret 5'));
  assert.equal(r.body.emails.changes.sent, 2);

  const quiet = await call(w, 'sessions.save', Object.assign({}, edit, { capacity: 1 }));
  assert.deepEqual(quiet.body.changes, [], 'saving without a visible change');
  assert.equal(quiet.sent.length, 0);

  const nomail = await call(w, 'sessions.save', Object.assign({}, edit, { title: 'Renamed', notify: false }));
  assert.deepEqual(nomail.body.changes, ['title']);
  assert.equal(nomail.sent.filter((e) => e.template === 'training-session-changed').length, 0, 'staff unticked the email box');
});

test('sessions: cannot turn a session with registrations back into a draft', async () => {
  const w = world();
  const s = (await call(w, 'sessions.list')).body.sessions[0];
  const r = await call(w, 'sessions.save', Object.assign({}, s, { price: 0, status: 'draft' }));
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'has_registrations');
});

test('sessions: cancel emails everyone once, without the address', async () => {
  const w = world();
  const r = await call(w, 'sessions.cancel', { id: w.near.id, reason: 'Venue unavailable' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.sent.map((e) => e.template + ' ' + e.to).sort(), ['training-session-cancelled alma@example.com', 'training-session-cancelled ben@example.com']);
  assert.ok(r.sent.every((e) => !hasSecret(e) && e.data.reason === 'Venue unavailable'));
  const again = await call(w, 'sessions.cancel', { id: w.near.id });
  assert.equal(again.body.already_cancelled, true);
  assert.equal(again.sent.length, 0);
  assert.equal((await call(w, 'sessions.save', { id: w.near.id })).body.error, 'session_cancelled');
});

test('registrations: staff remove a seat; the promoted member is emailed', async () => {
  const w = world();
  const regs = w.db.tables.registrations;
  // The SQL trigger does the promotion; the fake database does not run triggers, so stage its result.
  const r = await call(w, 'registrations.remove', { id: regs[0].id });
  assert.equal(r.status, 200);
  assert.equal(regs[0].status, 'cancelled');
  Object.assign(regs[1], { status: 'confirmed', promoted_at: NOW.toISOString(), notified_at: null });
  const run = await call(w, 'reminders.run', { session_id: w.near.id });
  assert.deepEqual(run.sent.map((e) => e.template + ' ' + e.to), ['training-signup-confirmation ben@example.com']);
  assert.equal(run.sent[0].data.signup_type, 'Waitlist seat');
  assert.equal((await call(w, 'registrations.remove', { id: regs[0].id })).body.already_removed, true);
});

/* ---------------- members ---------------- */
test('members: list with filters and counts', async () => {
  const w = world();
  const all = await call(w, 'members.list', {});
  assert.equal(all.body.counts.total, 7);
  assert.equal(all.body.counts.ready, 1, 'pat is pending with a confirmed email; uma has not confirmed');
  assert.equal(all.body.counts.staff, 3);
  const ready = await call(w, 'members.list', { status: 'pending', confirmed: 'yes' });
  assert.deepEqual(ready.body.members.map((m) => m.email), ['pat@example.com']);
  const search = await call(w, 'members.list', { q: 'ALMA' });
  assert.deepEqual(search.body.members.map((m) => m.email), ['alma@example.com']);
  assert.equal(search.body.members[0].upcoming_seats, 1);
  assert.equal(all.body.members.find((m) => m.email === 'staffy@example.com').is_me, true);
});

test('members: approve, block, unblock, with the guard rails', async () => {
  const w = world();
  const prof = (m) => w.db.tables.profiles.find((x) => x.id === m.id);
  assert.equal((await call(w, 'members.set_status', { id: w.unconf.id, status: 'approved' })).body.error, 'email_not_confirmed');
  assert.equal((await call(w, 'members.set_status', { id: w.staff.id, status: 'blocked' })).body.error, 'self');
  assert.equal((await call(w, 'members.set_status', { id: w.other.id, status: 'blocked' })).body.error, 'staff_account');
  assert.equal((await call(w, 'members.set_status', { id: w.pend.id, status: 'staff' })).status, 400, 'role cannot be set here');
  assert.equal((await call(w, 'members.set_status', { id: w.pend.id, status: 'approved' })).status, 200);
  assert.equal(prof(w.pend).status, 'approved');
  assert.ok(prof(w.pend).approved_at);
  assert.equal((await call(w, 'members.set_status', { id: w.pend.id, status: 'blocked' })).status, 200);
  assert.equal(prof(w.pend).status, 'blocked');
  assert.equal((await call(w, 'members.set_status', { id: w.pend.id, status: 'pending' })).status, 200, 'unblock');
  assert.equal(prof(w.pend).status, 'pending');
  assert.deepEqual(w.db.tables.staff_audit.filter((a) => a.action === 'members.set_status').map((a) => a.detail.to), ['approved', 'blocked', 'pending']);
});

test('members: staff notes are saved with who wrote them', async () => {
  const w = world();
  assert.equal((await call(w, 'members.note', { id: w.m1.id, note: 'Vouched for by the rabbi.' })).status, 200);
  assert.equal((await call(w, 'members.note', { id: w.m1.id, note: 'Updated.' })).status, 200);
  const notes = w.db.tables.profile_notes.filter((n) => n.profile_id === w.m1.id);
  assert.equal(notes.length, 1);
  assert.equal(notes[0].note, 'Updated.');
  assert.equal(notes[0].updated_by, w.staff.id);
  assert.ok(!JSON.stringify(w.db.tables.staff_audit).includes('rabbi'), 'audit log does not copy the note');
});

/* ---------------- inbox lists and CSV ---------------- */
test('reports, contact messages and help widget messages, with CSV that cannot run formulas', async () => {
  const w = world({
    concern_reports: [
      { id: uuid(), created_at: '2026-11-10T18:00:00Z', concern_type: 'Suspicious vehicle', location: 'Near the school', incident_datetime: '2026-11-10T09:00', description: '=HYPERLINK("http://evil","click")', reporter_name: null, reporter_email: null, reporter_phone: null, status: 'new', handled_by: null, page: '/report-concern' },
      { id: uuid(), created_at: '2026-10-01T18:00:00Z', concern_type: 'Other', location: 'x', incident_datetime: '', description: 'old, "quoted"\nline two', reporter_name: 'R', reporter_email: 'r@example.com', reporter_phone: '1', status: 'closed', handled_by: 'S', page: '/' },
    ],
    contact_messages: [
      { id: uuid(), created_at: '2026-11-09T18:00:00Z', name: 'Wid', email: 'w@example.com', phone: null, message: 'How do I give monthly?', page: '/donate', payload: { source: 'help-widget', topic: 'Donations and receipts', message: 'How do I give monthly?' } },
      { id: uuid(), created_at: '2026-11-08T18:00:00Z', name: 'Con', email: 'c@example.com', phone: '2', message: 'Coverage request', page: '/contact', payload: { topic: 'Request coverage', organization: 'Shul' } },
    ],
  });
  const open = await call(w, 'reports.list', { status: 'open' });
  assert.equal(open.body.total, 1);
  const nov = await call(w, 'reports.list', { status: 'all', from: '2026-11-01', to: '2026-11-30' });
  assert.equal(nov.body.total, 1);
  const csv = await call(w, 'reports.list', { status: 'all', format: 'csv' });
  assert.ok(csv.body.startsWith('﻿Received,Status,'));
  assert.ok(csv.body.includes('"\'=HYPERLINK(""http://evil"",""click"")"'), 'formula neutralised and quoted');
  assert.ok(csv.body.includes('"old, ""quoted""\nline two"'));
  assert.match(csv.headers['content-disposition'], /attachment; filename="jdf-concern-reports-\d{4}-\d{2}-\d{2}\.csv"/);
  assert.equal(w.db.tables.staff_audit.at(-1).action, 'export');

  const id = w.db.tables.concern_reports[0].id;
  assert.equal((await call(w, 'reports.set_status', { id, status: 'reviewing' })).status, 200);
  assert.equal(w.db.tables.concern_reports[0].handled_by, 'staffy Tester');
  assert.equal((await call(w, 'reports.set_status', { id, status: 'deleted' })).status, 400);

  const widget = await call(w, 'messages.list', { kind: 'widget' });
  assert.deepEqual(widget.body.rows.map((m) => [m.name, m.topic]), [['Wid', 'Donations and receipts']]);
  const contact = await call(w, 'messages.list', { kind: 'contact' });
  assert.deepEqual(contact.body.rows.map((m) => [m.name, m.topic, m.details]), [['Con', 'Request coverage', 'organization: Shul']]);
});

test('subscribers: status filters and counts; only named columns are exported', async () => {
  const w = world({ subscribers: [
    { id: uuid(), email: 'a@example.com', first_name: 'A', source: 'footer', page: '/', confirmed_at: '2026-11-02T00:00:00Z', unsubscribed_at: null, created_at: '2026-11-01T00:00:00Z', unsubscribe_token: 'SECRET-TOKEN' },
    { id: uuid(), email: 'b@example.com', first_name: 'B', source: 'donate', page: '/', confirmed_at: null, unsubscribed_at: null, created_at: '2026-11-03T00:00:00Z', unsubscribe_token: 'SECRET-TOKEN' },
    { id: uuid(), email: 'c@example.com', first_name: 'C', source: 'footer', page: '/', confirmed_at: '2026-10-02T00:00:00Z', unsubscribed_at: '2026-10-05T00:00:00Z', created_at: '2026-10-01T00:00:00Z', unsubscribe_token: 'SECRET-TOKEN' },
  ] });
  const active = await call(w, 'subscribers.list', { status: 'active' });
  assert.deepEqual(active.body.rows.map((s) => s.email).sort(), ['a@example.com', 'b@example.com']);
  assert.deepEqual(active.body.counts, { total: 3, active: 2, confirmed: 1, unconfirmed: 1, unsubscribed: 1 });
  const csv = await call(w, 'subscribers.list', { status: 'all', format: 'csv' });
  assert.ok(!csv.body.includes('SECRET-TOKEN'));
  // The fake database returns every column; the server must still pick only the ones it names.
  assert.ok(w.db.log.some((l) => /subscribers\?select=id,email,first_name,source,page,confirmed_at,unsubscribed_at,created_at/.test(l.path)));
});

/* ---------------- donations ---------------- */
const gift = (o) => Object.assign({ id: uuid(), paid_at: '2026-11-05T20:00:00Z', amount_cents: 18000, currency: 'USD', frequency: 'once', status: 'completed', is_anonymous: false, dedication_type: null, dedication_name: null, donor_id: null, receipt_sent_at: null, fund: 'general', donor_email: 'd@example.com', source: 'embedded', refunded_cents: 0, tier: null, founder_number: null, square_payment_id: 'sq', subscription_id: null }, o);

test('donations: totals by fund, refunds subtracted, failed payments not counted, date range in LA time', async () => {
  const donorId = uuid();
  const w = world({
    donors: [{ id: donorId, email: 'd@example.com', first_name: 'Dana', last_name: 'Giver', phone: '1', sms_consent: false, created_at: '2026-01-01T00:00:00Z' }],
    donations: [
      gift({ donor_id: donorId, fund: 'k9', amount_cents: 36000 }),
      gift({ donor_id: donorId, fund: 'k9', amount_cents: 61800, refunded_cents: 10000 }),
      gift({ fund: 'general', amount_cents: 18000, donor_email: 'x@example.com' }),
      gift({ fund: 'general', amount_cents: 99900, status: 'failed' }),
      gift({ fund: 'patrol', amount_cents: 50000, paid_at: '2026-12-01T07:30:00Z', donor_email: 'p@example.com' }), // 11:30 PM Nov 30 in LA
      gift({ fund: 'patrol', amount_cents: 50000, paid_at: '2026-12-01T08:30:00Z', donor_email: 'p@example.com' }), // 12:30 AM Dec 1 in LA
    ],
    subscriptions: [],
  });
  const r = await call(w, 'donations.list', { from: '2026-11-01', to: '2026-11-30', status: 'counted' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const t = r.body.totals;
  assert.equal(t.count, 4);
  assert.equal(t.gross_cents, 36000 + 61800 + 18000 + 50000);
  assert.equal(t.refunded_cents, 10000);
  assert.equal(t.net_cents, t.gross_cents - 10000);
  assert.deepEqual(t.by_fund.map((b) => [b.fund, b.net_cents]), [['k9', 87800], ['patrol', 50000], ['general', 18000]]);
  const byDonor = await call(w, 'donations.list', { q: 'dana' });
  assert.equal(byDonor.body.total, 2);
  const k9 = await call(w, 'donations.list', { fund: 'k9' });
  assert.equal(k9.body.totals.net_cents, 87800);
  const all = await call(w, 'donations.list', { status: 'all' });
  assert.equal(all.body.total, 6);
  assert.equal(all.body.totals.count, 5, 'the failed payment is listed but not counted');
  const csv = await call(w, 'donations.list', { format: 'csv' });
  assert.ok(csv.body.split('\r\n')[0].includes('Fund') && csv.body.includes('618.00'));

  const donors = await call(w, 'donors.list', {});
  assert.equal(donors.body.rows[0].email, 'd@example.com');
  assert.equal(donors.body.rows[0].total_cents, 36000 + 61800 - 10000);
  assert.equal(donors.body.rows[0].gifts, 2);
});

test('donations: works before the fund column exists (lane A not applied yet)', async () => {
  const w = world({ donations: [gift({ fund: undefined })], donors: [] }, { donations: ['fund'] });
  const r = await call(w, 'donations.list', {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.missing_columns, ['fund']);
  assert.equal(r.body.totals.by_fund[0].fund, '(not recorded)');
  const missingTable = world();
  delete missingTable.db.tables.donations;
  const m = await call(missingTable, 'donations.list', {});
  assert.equal(m.status, 409);
  assert.equal(m.body.error, 'table_missing');
});

/* ---------------- donation settings ---------------- */
test('settings: funds on and off and their order, matched to whatever column names lane A chose', async () => {
  const w = world({
    funds: [
      { code: 'general', name: 'Where it is needed most', active: true, position: 1 },
      { code: 'k9', name: 'K-9 explosive detection', active: false, position: 2 },
      { code: 'patrol', name: 'Patrol hours on the street', active: true, position: 3 },
    ],
    giving_levels: [
      { slug: 'friend', label: 'Friend', min_cents: 18000, enabled: true, sort: 1, description: 'x' },
      { slug: 'founder', label: 'Founder', min_cents: 360000, enabled: true, sort: 2, description: 'y' },
    ],
    donation_settings: [{ id: 1, hosted_checkout_url: 'https://checkout.square.site/merchant/OLD' }],
  });
  const g = await call(w, 'settings.get');
  assert.deepEqual(g.body.funds.cols, { key: 'code', label: 'name', enabled: 'active', sort: 'position' });
  assert.deepEqual(g.body.funds.rows.map((r) => r.key), ['general', 'k9', 'patrol']);
  assert.equal(g.body.levels.rows[0].amount_dollars, 180);

  const save = await call(w, 'settings.save_funds', { funds: [{ key: 'general', enabled: true }, { key: 'patrol', enabled: false }, { key: 'k9', enabled: true }] });
  assert.equal(save.status, 200, JSON.stringify(save.body));
  const f = Object.fromEntries(w.db.tables.funds.map((r) => [r.code, r]));
  assert.deepEqual([f.general.position, f.patrol.position, f.k9.position], [10, 20, 30]);
  assert.deepEqual([f.general.active, f.patrol.active, f.k9.active], [true, false, true]);
  assert.equal((await call(w, 'settings.save_funds', { funds: [{ key: 'general', enabled: false }, { key: 'k9', enabled: true }, { key: 'patrol', enabled: true }] })).body.error, 'general_fund_needed');
  assert.equal((await call(w, 'settings.save_funds', { funds: [{ key: 'invented', enabled: true }] })).status, 400);

  const lv = await call(w, 'settings.save_levels', { levels: [{ key: 'founder', label: 'Founders Club', amount_dollars: 1000, enabled: true }, { key: 'friend', label: 'Friend of JDF', amount_dollars: 200, enabled: true, description: 'New text' }] });
  assert.equal(lv.status, 200, JSON.stringify(lv.body));
  assert.deepEqual(lv.body.notes, ['founder_amount_locked']);
  const L = Object.fromEntries(w.db.tables.giving_levels.map((r) => [r.slug, r]));
  assert.equal(L.founder.min_cents, 360000, 'the founder minimum also decides Founders seats, so it is not changed here');
  assert.equal(L.founder.label, 'Founders Club');
  assert.equal(L.friend.min_cents, 20000);
  assert.equal(L.friend.description, 'New text');
  assert.deepEqual([L.founder.sort, L.friend.sort], [10, 20]);
  assert.equal((await call(w, 'settings.save_levels', { levels: [{ key: 'friend', label: '', amount_dollars: 0, enabled: true }] })).status, 422);

  assert.equal((await call(w, 'settings.save_link', { url: 'https://evil.example.com/pay' })).body.error, 'bad_url');
  assert.equal((await call(w, 'settings.save_link', { url: 'http://checkout.square.site/merchant/X' })).body.error, 'bad_url');
  assert.equal((await call(w, 'settings.save_link', { url: 'https://square.link/u/AbC123' })).status, 200);
  assert.equal(w.db.tables.donation_settings[0].hosted_checkout_url, 'https://square.link/u/AbC123');
});

test('settings: tables not created yet are reported, not guessed', async () => {
  const w = world();
  const g = await call(w, 'settings.get');
  assert.equal(g.status, 200);
  assert.equal(g.body.funds.missing, true);
  assert.equal(g.body.levels.missing, true);
  assert.equal(g.body.settings.missing, true);
  assert.equal((await call(w, 'settings.save_funds', { funds: [{ key: 'general', enabled: true }] })).body.error, 'table_missing');
  assert.equal((await call(w, 'settings.save_link', { url: 'https://square.link/u/x' })).body.error, 'table_missing');
});

/* ---------------- pure helpers ---------------- */
test('csvCell, checkoutUrlOk, filterMembers', () => {
  assert.equal(A.csvCell('=1+1'), "'=1+1");
  assert.equal(A.csvCell('+cmd'), "'+cmd");
  assert.equal(A.csvCell('-x'), "'-x");
  assert.equal(A.csvCell('@SUM(A1)'), "'@SUM(A1)");
  assert.equal(A.csvCell(-5), '-5', 'numbers are left alone');
  assert.equal(A.csvCell(null), '');
  assert.equal(A.csvCell('a,b'), '"a,b"');
  for (const u of ['https://checkout.square.site/merchant/M/checkout/C', 'https://square.link/u/abc', 'https://sandbox.squareupsandbox.com/x']) assert.ok(A.checkoutUrlOk(u), u);
  for (const u of ['http://square.link/u/abc', 'https://square.link.evil.com/x', 'https://user:pw@square.link/x', 'javascript:alert(1)', 'https://evilsquare.site.com/', '']) assert.ok(!A.checkoutUrlOk(u), u);
  const list = [{ status: 'pending', email_confirmed: true, role: 'member', full_name: 'A', email: 'a@x', created_at: '2026-11-05T20:00:00Z' }, { status: 'approved', email_confirmed: true, role: 'staff', full_name: 'B', email: 'b@x', created_at: '2026-10-05T20:00:00Z' }];
  assert.equal(A.filterMembers(list, { ready: true }).length, 1);
  assert.equal(A.filterMembers(list, { role: 'staff' })[0].full_name, 'B');
  assert.equal(A.filterMembers(list, { from: '2026-11-01' }).length, 1);
});

test('settings: lane A\'s real columns (as found on the project, 12 Nov 2026)', async () => {
  const w = world({
    funds: [
      { slug: 'general', label: 'Where it is needed most', description: null, sort: 10, active: true },
      { slug: 'k9', label: 'K-9 explosive detection', description: null, sort: 30, active: true },
      { slug: 'patrol', label: 'Patrol hours on the street', description: null, sort: 20, active: true },
    ],
    giving_levels: [
      { slug: 'friend', name: 'Friend', min_cents: 18000, items: 'Sticker and thank-you card', shirt: false, sort: 50, active: true },
      { slug: 'founder', name: 'Founders Club', min_cents: 360000, items: 'Numbered challenge coin', shirt: true, sort: 10, active: true },
    ],
    donation_settings: [{ id: true, founders_total: 20, founder_min_cents: 360000, min_cents: 100, max_cents: 5000000, monthly_enabled: true, hosted_checkout_url: 'https://checkout.square.site/merchant/MLJ5PH61AXA6B/checkout/ELKW6BQBBVY4ELAI3QT67YUJ' }],
  });
  const g = (await call(w, 'settings.get')).body;
  assert.deepEqual(g.funds.cols, { key: 'slug', label: 'label', enabled: 'active', sort: 'sort' });
  assert.deepEqual(g.funds.rows.map((r) => r.key), ['general', 'patrol', 'k9'], 'shown in their saved order');
  assert.deepEqual(g.levels.cols, { key: 'slug', label: 'name', cents: 'min_cents', dollars: null, description: 'items', enabled: 'active', sort: 'sort' });
  assert.deepEqual(g.levels.rows.map((r) => [r.key, r.amount_dollars]), [['founder', 3600], ['friend', 180]]);
  assert.equal(g.settings.cols.key, 'id');
  assert.match(g.settings.hosted_checkout_url, /^https:\/\/checkout\.square\.site\//);
  assert.equal((await call(w, 'settings.save_funds', { funds: [{ key: 'general', enabled: true }, { key: 'k9', enabled: false }, { key: 'patrol', enabled: true }] })).status, 200);
  assert.deepEqual(w.db.tables.funds.map((f) => [f.slug, f.sort, f.active]), [['general', 10, true], ['k9', 20, false], ['patrol', 30, true]]);
  assert.equal((await call(w, 'settings.save_levels', { levels: [{ key: 'founder', label: 'Founders Club', amount_dollars: 3600, enabled: true, description: 'Coin and pin' }, { key: 'friend', label: 'Friend', amount_dollars: 180, enabled: false }] })).status, 200);
  assert.deepEqual(w.db.tables.giving_levels.map((l) => [l.slug, l.items, l.active]), [['friend', 'Sticker and thank-you card', false], ['founder', 'Coin and pin', true]]);
  assert.equal((await call(w, 'settings.save_link', { url: 'https://square.link/u/NewLink' })).status, 200);
  assert.equal(w.db.tables.donation_settings[0].hosted_checkout_url, 'https://square.link/u/NewLink');
  assert.ok(w.db.log.some((l) => l.method === 'PATCH' && l.path === 'donation_settings?id=eq.true'));
});
