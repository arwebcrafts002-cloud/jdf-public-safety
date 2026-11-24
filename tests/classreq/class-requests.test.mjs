// Offline tests: class requests from pending accounts, approval turning them into seats (and the confirmation email),
// the class interest list, and "Email the interest list" (db/class-requests.sql). No network, no real email.
// Run: node --test tests/classreq/
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { makeFakeDb, makeSender, makeRes, uuid } from '../c/fake-db.mjs';
const require = createRequire(import.meta.url);
const notify = require('../../api/training-notify.js');
const T = notify.lib;
const admin = require('../../api/admin-tools.js');
const A = admin.lib;

const H = 3600e3;
const NOW = new Date('2026-11-24T20:00:00.000Z');
const SECRETS = ['Secret Venue 77', '999 Hidden Road', 'Knock twice'];
Object.assign(process.env, { SUPABASE_URL: 'https://example.invalid', SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_test', RESEND_API_KEY: 'test', EMAIL_FROM: 'JDF <test@example.org>', SITE_URL: 'https://example.org', STAFF_NOTIFY_TO: 'staff1@example.org, staff2@example.org' });
const hasSecret = (o) => SECRETS.some((s) => JSON.stringify(o).includes(s));

// The fake database, plus the two things it does not do on its own: the on_profile_approved trigger, and PostgREST's
// `like` filter on email_sends.idempotency_key.
function world() {
  const track = { id: uuid(), slug: 'civilian', name: 'Civilian self-defense', audience: 'Adults', sort: 1 };
  const p = (name, status, role) => ({ id: uuid(), email: name + '@example.com', full_name: name[0].toUpperCase() + name.slice(1) + ' Tester', phone: '555', status, role: role || 'member', created_at: NOW.toISOString() });
  const staff = p('staffy', 'approved', 'staff'), appr = p('alma', 'approved'), pend = p('pat', 'pending'), pend2 = p('quinn', 'pending'), blk = p('cyd', 'blocked'), other = p('ben', 'approved');
  const sess = (hours, extra) => Object.assign({ id: uuid(), track_id: track.id, title: null, starts_at: new Date(NOW.getTime() + hours * H).toISOString(), ends_at: new Date(NOW.getTime() + (hours + 2) * H).toISOString(), capacity: 2, price_cents: 0, status: 'scheduled', area: 'Pico-Robertson', updated_at: NOW.toISOString() }, extra);
  const far = sess(10 * 24), full = sess(12 * 24, { capacity: 1 }), draft = sess(20 * 24, { status: 'draft' });
  const loc = (s) => ({ session_id: s.id, venue: SECRETS[0], address: SECRETS[1], arrival_notes: SECRETS[2] });
  const reg = (s, m, status, extra) => Object.assign({ id: uuid(), session_id: s.id, user_id: m.id, status, created_at: new Date(NOW.getTime() - H).toISOString(), notified_at: null, promoted_at: null, reminder_sent_at: null }, extra);
  const db = makeFakeDb({
    training_tracks: [track], profiles: [staff, appr, pend, pend2, blk, other], training_sessions: [far, full, draft], session_locations: [loc(far), loc(full), loc(draft)],
    registrations: [
      reg(far, pend, 'requested'), reg(full, pend, 'requested', { created_at: new Date(NOW.getTime() - 2 * H).toISOString() }),
      reg(full, other, 'confirmed', { notified_at: NOW.toISOString() }), reg(far, appr, 'confirmed', { notified_at: NOW.toISOString() }),
    ],
    class_interest: [
      { user_id: appr.id, programs: ['civilian', 'women'], level: 'some', note: 'Weekends please', created_at: NOW.toISOString(), updated_at: NOW.toISOString() },
      { user_id: pend.id, programs: ['civilian'], level: 'new', note: '=cmd()', created_at: NOW.toISOString(), updated_at: NOW.toISOString() },
      { user_id: pend2.id, programs: ['kids'], level: 'not_sure', note: '', created_at: NOW.toISOString(), updated_at: NOW.toISOString() },
      { user_id: blk.id, programs: ['civilian'], level: 'new', note: '', created_at: NOW.toISOString(), updated_at: NOW.toISOString() },
    ],
    email_sends: [],
  });
  const confirmed = NOW.toISOString();
  for (const [tok, prof] of [['t-staff', staff], ['t-appr', appr], ['t-pend', pend], ['t-pend2', pend2], ['t-blk', blk]]) db.addUser(tok, { id: prof.id, email: prof.email, email_confirmed_at: confirmed });

  const rest = db.rest;
  db.rest = async (path, o = {}) => {
    if (path.startsWith('email_sends?') && /idempotency_key=like\./.test(path)) {
      const pat = decodeURIComponent(/idempotency_key=like\.([^&]*)/.exec(path)[1]).replace(/\*$/, '');
      return db.tables.email_sends.filter((r) => r.status === 'sent' && String(r.idempotency_key || '').startsWith(pat));
    }
    const out = await rest(path, o);
    // on_profile_approved: requests become seats (or waitlist), oldest first, notified_at cleared.
    const m = /^profiles\?id=eq\.([0-9a-f-]+)/.exec(path);
    if (m && o.method === 'PATCH' && o.body && o.body.status === 'approved') {
      const mine = db.tables.registrations.filter((r) => r.user_id === m[1] && r.status === 'requested').sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
      for (const r of mine) {
        const s = db.tables.training_sessions.find((x) => x.id === r.session_id);
        if (!s || s.status !== 'scheduled' || new Date(s.starts_at) <= NOW) continue;
        const taken = db.tables.registrations.filter((x) => x.session_id === s.id && x.status === 'confirmed').length;
        Object.assign(r, { status: taken < s.capacity ? 'confirmed' : 'waitlist', notified_at: null, created_at: new Date(NOW.getTime() + db.log.length).toISOString() });
      }
    }
    return out;
  };
  db.restAll = (path) => db.rest(path);
  return { db, track, staff, appr, pend, pend2, blk, other, far, full, draft, reg: (s, mm) => db.tables.registrations.find((r) => r.session_id === s.id && r.user_id === mm.id) };
}

// A sender that also writes email_sends the way api/_lib/email.js does, and refuses a key it already sent.
function loggingSender(w, fail = []) {
  const inner = makeSender(fail);
  const fn = async (a) => {
    const prior = a.idempotencyKey && w.db.tables.email_sends.find((r) => r.idempotency_key === a.idempotencyKey && r.status === 'sent');
    if (prior) return { ok: true, id: prior.resend_id, duplicate: true };
    const r = await inner(a);
    w.db.tables.email_sends.push({ id: uuid(), template: a.template, to_email: a.to, status: r.ok ? 'sent' : 'failed', resend_id: r.id || null, idempotency_key: a.idempotencyKey || null });
    return r;
  };
  fn.sent = inner.sent;
  return fn;
}

const ctxFor = (w, send) => T.makeCtx(process.env, { db: w.db, send: send || loggingSender(w), now: () => NOW });

async function callAdmin(w, action, params = {}, token = 't-staff', send) {
  const res = makeRes(), sender = send || loggingSender(w);
  await admin({ method: 'POST', headers: { authorization: 'Bearer ' + token }, body: Object.assign({ action }, params) }, res, { ctx: { db: w.db, send: sender, now: () => NOW } });
  return { status: res.statusCode, body: res.body, headers: res.headers, sent: sender.sent };
}
async function callNotify(w, token, body, send) {
  const res = makeRes(), sender = send || loggingSender(w);
  await notify({ method: 'POST', headers: { authorization: 'Bearer ' + token }, body }, res, { ctx: { db: w.db, send: sender, now: () => NOW } });
  return { status: res.statusCode, body: res.body, sent: sender.sent };
}

/* ---------------- request received ---------------- */
test('a pending member asks for a seat: "request received" to them, an alert to staff, never an address', async () => {
  const w = world();
  const r = await callNotify(w, 't-pend', { session_id: w.far.id });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const mine = r.sent.filter((e) => e.to === w.pend.email);
  assert.equal(mine.length, 1);
  assert.equal(mine[0].template, 'training-request-received');
  assert.ok(mine[0].idempotencyKey.startsWith('training-request:'));
  assert.match(mine[0].data.schedule_url, /\/account\.html#classes$/);
  assert.equal(mine[0].data.session_location, undefined, 'no location tag at all');
  const staff = r.sent.filter((e) => e.template === 'internal-staff-notification');
  assert.deepEqual(staff.map((e) => e.to).sort(), ['staff1@example.org', 'staff2@example.org']);
  assert.match(staff[0].data.summary, /waiting for approval/);
  assert.match(staff[0].data.admin_url, /admin\.html#approvals\?status=pending$/);
  assert.ok(!hasSecret(r.sent), 'address leaked');
  assert.ok(w.reg(w.far, w.pend).notified_at, 'claimed');
  assert.equal(w.reg(w.far, w.pend).status, 'requested', 'still no seat');

  const again = await callNotify(w, 't-pend', { session_id: w.far.id });
  assert.equal(again.body.already_sent, true);
  assert.equal(again.sent.length, 0, 'a replay sends nothing');
});

test('who may call it: blocked never; pending only for a registration, not for the cancel event', async () => {
  const w = world();
  w.db.tables.registrations.push({ id: uuid(), session_id: w.far.id, user_id: w.blk.id, status: 'requested', created_at: NOW.toISOString(), notified_at: null });
  assert.equal((await callNotify(w, 't-blk', { session_id: w.far.id })).status, 403);
  assert.equal((await callNotify(w, 't-pend', { session_id: w.far.id, event: 'cancelled' })).status, 403);
  // A pending member with no request on that session gets nothing.
  const none = await callNotify(w, 't-pend2', { session_id: w.far.id });
  assert.equal(none.status, 404);
  assert.equal(none.sent.length, 0);
});

test('a failed request email is released so the next try sends it', async () => {
  const w = world();
  const bad = loggingSender(w, ['training-request-received']);
  const r = await callNotify(w, 't-pend', { session_id: w.far.id }, bad);
  assert.equal(r.status, 502);
  assert.equal(w.reg(w.far, w.pend).notified_at, null);
  assert.ok(!r.sent.some((e) => e.template === 'internal-staff-notification'), 'no staff alert for an unsent request');
  const ok = await callNotify(w, 't-pend', { session_id: w.far.id });
  assert.equal(ok.status, 200);
});

/* ---------------- approval -> seats -> confirmation emails ---------------- */
test('approving a pending member sends the approved email and the confirmations for the seats their requests became', async () => {
  const w = world();
  await callNotify(w, 't-pend', { session_id: w.far.id });   // request email first (sets notified_at; the trigger clears it)
  const r = await callAdmin(w, 'members.set_status', { id: w.pend.id, status: 'approved' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.email, 'sent');
  assert.equal(w.reg(w.far, w.pend).status, 'confirmed');
  assert.equal(w.reg(w.full, w.pend).status, 'waitlist', 'the full class gives a waitlist place');
  const mine = r.sent.filter((e) => e.to === w.pend.email).map((e) => e.template).sort();
  assert.deepEqual(mine, ['member-approved', 'training-signup-confirmation', 'training-waitlist']);
  assert.equal(r.body.emails.confirmations.sent, 2);
  assert.ok(!hasSecret(r.sent), 'both classes are outside the reveal window: no address');
  assert.ok(w.reg(w.far, w.pend).notified_at && w.reg(w.full, w.pend).notified_at, 'both claimed');

  // The hourly job (and any later call) finds nothing left to send.
  const again = await T.flushConfirmations(ctxFor(w));
  assert.equal(again.sent, 0);
});

test('backstop: a confirmation that failed at approval goes out on the next flush (staff "Send reminders due now"), once', async () => {
  const w = world();
  const bad = loggingSender(w, ['training-signup-confirmation']);
  const r = await callAdmin(w, 'members.set_status', { id: w.pend.id, status: 'approved' }, 't-staff', bad);
  assert.equal(r.body.emails.confirmations.failed, 1);
  assert.equal(w.reg(w.far, w.pend).notified_at, null, 'released for a retry');
  const send = loggingSender(w);
  const t1 = await T.flushConfirmations(ctxFor(w, send));
  assert.equal(t1.sent, 1);
  assert.equal(send.sent[0].template, 'training-signup-confirmation');
  const t2 = await T.flushConfirmations(ctxFor(w, send));
  assert.equal(t2.sent, 0);
  const run = await callAdmin(w, 'reminders.run', {});
  assert.equal(run.body.emails.confirmations.sent, 0, 'the staff button runs the same backstop, and finds nothing left');
});

test('flushConfirmations never emails a pending, blocked or past registration', async () => {
  const w = world();
  w.db.tables.registrations.push({ id: uuid(), session_id: w.far.id, user_id: w.blk.id, status: 'confirmed', created_at: NOW.toISOString(), notified_at: null });
  const send = loggingSender(w);
  const t = await T.flushConfirmations(ctxFor(w, send));
  assert.equal(t.sent, 0);
  assert.equal(send.sent.length, 0);
});

/* ---------------- staff views ---------------- */
test('roster: requested rows come last, are counted apart, and carry the member id for "Approve account"', async () => {
  const w = world();
  const r = await callAdmin(w, 'sessions.list', { scope: 'upcoming' });
  const full = r.body.sessions.find((s) => s.id === w.full.id);
  assert.equal(full.confirmed, 1);
  assert.equal(full.requested, 1);
  assert.deepEqual(full.registrations.map((x) => x.status), ['confirmed', 'requested']);
  assert.equal(full.registrations[1].user_id, w.pend.id);
  assert.equal(full.registrations[1].member_status, 'pending');
  const csv = await callAdmin(w, 'sessions.list', { id: w.full.id, format: 'csv' });
  assert.match(csv.body, /requested \(account pending\)/);
});

test('requests.list: pending accounts with open requests, with their interest answers', async () => {
  const w = world();
  const r = await callAdmin(w, 'requests.list');
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 1);
  assert.equal(r.body.open_requests, 2);
  const m = r.body.rows[0];
  assert.equal(m.id, w.pend.id);
  assert.equal(m.email_confirmed, true);
  assert.deepEqual(m.interest.programs, ['Civilian self-defense']);
  assert.ok(!hasSecret(r.body), 'no address in the staff list either');
});

test('members.list counts pending accounts with class requests and can filter to them', async () => {
  const w = world();
  const r = await callAdmin(w, 'members.list', { status: 'pending', requests: true, limit: 25 });
  assert.equal(r.body.counts.with_requests, 1);
  assert.deepEqual(r.body.members.map((m) => m.id), [w.pend.id]);
  assert.equal(r.body.members[0].open_requests, 2);
});

test('interest.list: every row with account status; filter by program; CSV export, formula-safe', async () => {
  const w = world();
  const all = await callAdmin(w, 'interest.list', {});
  assert.equal(all.body.total, 4);
  assert.equal(all.body.counts.by_program.civilian, 3);
  assert.equal(all.body.rows.find((r) => r.user_id === w.blk.id).status, 'blocked');
  const kids = await callAdmin(w, 'interest.list', { program: 'kids' });
  assert.deepEqual(kids.body.rows.map((r) => r.user_id), [w.pend2.id]);
  const csv = await callAdmin(w, 'interest.list', { program: 'civilian', format: 'csv' });
  assert.match(csv.headers['content-type'], /text\/csv/);
  assert.match(csv.body, /Name,Email,Phone,Account status,Programs,Level,Note/);
  assert.equal(csv.body.trim().split('\r\n').length, 4, 'header + 3 rows');
  assert.match(csv.body, /'=cmd\(\)/, 'a note that looks like a formula is defused');
  assert.equal((await callAdmin(w, 'interest.list', {}, 't-appr')).status, 403, 'members cannot read it');
});

test('dashboard: open requests and the interest list size', async () => {
  const w = world();
  const r = await callAdmin(w, 'dashboard.stats');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.requests.open, 2);
  assert.equal(r.body.requests.interest, 4);
  assert.equal(r.body.requests.accounts, 1);
  assert.deepEqual(Object.keys(r.body.approvals).sort(), ['pending', 'ready'], 'the approvals block keeps its shape');
});

/* ---------------- "Email the interest list" ---------------- */
test('announce: preview counts; send goes to pending and approved, never blocked or already registered, once per session', async () => {
  const w = world();
  const pv = await callAdmin(w, 'sessions.announce', { id: w.full.id, preview: true });
  assert.equal(pv.status, 200);
  // On the list: appr (approved, not registered for `full`), pend (requested `full`: registered), pend2 (pending), blk (blocked).
  assert.deepEqual([pv.body.recipients, pv.body.already_registered, pv.body.not_eligible, pv.body.already_sent], [2, 1, 1, 0]);
  assert.equal(pv.sent.length, 0, 'a preview sends nothing');

  const r = await callAdmin(w, 'sessions.announce', { id: w.full.id });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.sent.map((e) => e.to).sort(), [w.appr.email, w.pend2.email].sort());
  assert.ok(r.sent.every((e) => e.template === 'training-new-date'));
  assert.ok(r.sent.every((e) => e.idempotencyKey === T.announceKey(w.full.id, e.to === w.appr.email ? w.appr.id : w.pend2.id)));
  assert.ok(r.sent.every((e) => /\/account\.html#classes$/.test(e.data.classes_url)));
  assert.ok(!hasSecret(r.sent), 'no address in an announcement');
  assert.equal(r.body.emails.announcement.sent, 2);
  assert.equal(r.body.remaining, 0);
  assert.ok(w.db.tables.staff_audit.some((a) => a.action === 'sessions.announce'));

  const again = await callAdmin(w, 'sessions.announce', { id: w.full.id });
  assert.equal(again.sent.length, 0, 'pressing it twice emails nobody twice');
  assert.equal(again.body.already_sent, 2);

  // A different session is its own announcement.
  const other = await callAdmin(w, 'sessions.announce', { id: w.far.id, preview: true });
  assert.equal(other.body.recipients, 1, 'pend2 only: appr holds a seat, pend requested it, blk is blocked');
});

test('announce refuses drafts, cancelled and past sessions, and bad ids', async () => {
  const w = world();
  assert.equal((await callAdmin(w, 'sessions.announce', { id: w.draft.id })).body.error, 'session_not_open');
  assert.equal((await callAdmin(w, 'sessions.announce', { id: 'nope' })).status, 400);
  assert.equal((await callAdmin(w, 'sessions.announce', { id: uuid() })).status, 404);
  assert.equal((await callAdmin(w, 'sessions.announce', { id: w.full.id }, 't-pend')).status, 403, 'members cannot send it');
});

/* ---------------- change and cancel notices reach requests, without an address ---------------- */
test('cancelling a class tells members with an open request too, with no address', async () => {
  const w = world();
  const r = await callAdmin(w, 'sessions.cancel', { id: w.far.id, reason: 'Instructor away' });
  const to = r.sent.filter((e) => e.template === 'training-session-cancelled').map((e) => e.to).sort();
  assert.deepEqual(to, [w.appr.email, w.pend.email].sort());
  assert.ok(!hasSecret(r.sent));
});

/* ---------------- templates and browser files ---------------- */
test('the two new templates exist, have no location tag, put 911 first in the footer, and no dashes', () => {
  for (const f of ['training-request-received', 'training-new-date']) {
    const h = fs.readFileSync(new URL('../../emails/' + f + '.html', import.meta.url), 'utf8');
    assert.ok(!/session_location|arrival_notes/.test(h), f + ': no address tags');
    assert.match(h, /911 comes first/);
    assert.ok(!/[–—]/.test(h), f + ': no en or em dash');
    assert.ok(require('../../api/_lib/templates.js').templates[f], f + ': shipped in api/_lib/templates.js');
  }
});

test('staff files: no em dash, the new actions are wired', () => {
  const js = fs.readFileSync(new URL('../../js/admin-classes.js', import.meta.url), 'utf8');
  assert.ok(!/[–—]/.test(js));
  for (const a of ["'sessions.announce'", "'interest.list'", "'requests.list'", 'Requested, account pending', 'Approve account']) assert.ok(js.includes(a), a);
  for (const a of ['requests.list', 'interest.list', 'sessions.announce']) assert.ok(A.ACTIONS[a], a);
});
