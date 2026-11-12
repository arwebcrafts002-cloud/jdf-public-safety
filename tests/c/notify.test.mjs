// Offline tests: who gets which training email, and where the class address may (and may not) appear.
// Run: node --test tests/c/
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { makeFakeDb, makeSender, makeRes, uuid } from './fake-db.mjs';
const require = createRequire(import.meta.url);
const handler = require('../../api/training-notify.js');
const T = handler.lib;

const H = 3600e3;
const NOW = new Date('2026-11-11T20:00:00.000Z');
const SECRETS = ['Secret Venue 77', '999 Hidden Road', 'Knock twice'];
const ENV = { SUPABASE_URL: 'https://example.invalid', SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_test', RESEND_API_KEY: 'test', EMAIL_FROM: 'JDF <test@example.org>', STAFF_NOTIFY_TO: 'staff1@example.org, staff2@example.org', SITE_URL: 'https://example.org' };
const ALL_SENT = [];   // every email from every test in this file, checked at the end

function world() {
  const track = { id: uuid(), slug: 'self-defense-women', name: 'Self-defense for women', audience: 'Women', sort: 7 };
  const p = (name, status, role) => ({ id: uuid(), email: name + '@example.com', full_name: name[0].toUpperCase() + name.slice(1) + ' Tester', phone: '555', status, role: role || 'member' });
  const m1 = p('alma', 'approved'), m2 = p('ben', 'approved'), m3 = p('cyd', 'blocked'), m4 = p('dee', 'approved');
  const sess = (hoursAhead, extra) => Object.assign({ id: uuid(), track_id: track.id, title: null, starts_at: new Date(NOW.getTime() + hoursAhead * H).toISOString(), ends_at: new Date(NOW.getTime() + (hoursAhead + 1.5) * H).toISOString(), capacity: 2, price_cents: 0, status: 'scheduled', area: 'Pico-Robertson', updated_at: NOW.toISOString() }, extra);
  const far = sess(5 * 24), near = sess(3);
  const loc = (s) => ({ session_id: s.id, venue: SECRETS[0], address: SECRETS[1], arrival_notes: SECRETS[2] });
  const reg = (s, m, status, extra) => Object.assign({ id: uuid(), session_id: s.id, user_id: m.id, status, created_at: NOW.toISOString(), notified_at: null, promoted_at: null, reminder_sent_at: null }, extra);
  const db = makeFakeDb({
    training_tracks: [track], profiles: [m1, m2, m3, m4], training_sessions: [far, near], session_locations: [loc(far), loc(near)],
    registrations: [reg(far, m1, 'confirmed'), reg(near, m1, 'confirmed'), reg(near, m2, 'waitlist'), reg(near, m3, 'confirmed'), reg(far, m2, 'waitlist')],
  });
  return { db, far, near, m1, m2, m3, m4, reg: (s, m) => db.tables.registrations.find((r) => r.session_id === s.id && r.user_id === m.id), addReg: (r) => db.tables.registrations.push(r), mk: reg };
}

function ctxFor(w, opts = {}) {
  const send = makeSender(opts.fail || []);
  const env = Object.assign({}, ENV, opts.env || {});
  const ctx = T.makeCtx(env, { db: w.db, send: async (a) => { ALL_SENT.push(a); return send(a); }, now: () => opts.now || NOW });
  return { ctx, sent: send.sent };
}

const text = (o) => JSON.stringify(o);
const hasSecret = (o) => SECRETS.some((s) => text(o).includes(s));

test('confirmation more than 24 hours ahead: no address, says when it will come', async () => {
  const w = world(), { ctx, sent } = ctxFor(w);
  const out = await T.confirmRegistration(ctx, w.far.id, w.m1.id);
  assert.equal(out.status, 200);
  const member = sent.filter((e) => e.to === w.m1.email);
  assert.equal(member.length, 1);
  assert.equal(member[0].template, 'training-signup-confirmation');
  assert.ok(!hasSecret(member[0]), 'address leaked into an early confirmation');
  assert.match(member[0].data.session_location, /^Emailed to you 24 hours before class/);
  assert.equal(member[0].data.first_name, 'Alma');
  assert.match(member[0].data.session_time, /\(Pacific\)$/);
  assert.ok(member[0].idempotencyKey.startsWith('training-confirm:'));
  const r = w.reg(w.far, w.m1);
  assert.ok(r.notified_at, 'claimed');
  assert.equal(r.reminder_sent_at, null, 'the reminder is still owed');

  const staff = sent.filter((e) => e.template === 'internal-staff-notification');
  assert.deepEqual(staff.map((e) => e.to).sort(), ['staff1@example.org', 'staff2@example.org']);
  assert.ok(staff.every((e) => !hasSecret(e)), 'address leaked into a staff alert');

  const again = await T.confirmRegistration(ctx, w.far.id, w.m1.id);
  assert.equal(again.already_sent, true);
  assert.equal(sent.length, 3, 'a replay sends nothing');
});

test('confirmation inside the window carries the address and counts as the reminder', async () => {
  const w = world(), { ctx, sent } = ctxFor(w);
  await T.confirmRegistration(ctx, w.near.id, w.m1.id);
  const mail = sent.find((e) => e.to === w.m1.email);
  assert.equal(mail.data.session_location, SECRETS[0] + ', ' + SECRETS[1]);
  assert.equal(mail.data.arrival_notes, SECRETS[2]);
  assert.ok(w.reg(w.near, w.m1).reminder_sent_at, 'no second email with the same address');
  const rem = await T.sendDueReminders(ctx);
  assert.ok(!sent.some((e) => e.template === 'training-reminder' && e.to === w.m1.email));
  assert.equal(rem.failed, 0);
});

test('joining the waitlist: waitlist email, never an address', async () => {
  const w = world(), { ctx, sent } = ctxFor(w);
  await T.confirmRegistration(ctx, w.near.id, w.m2.id);
  const mail = sent.find((e) => e.to === w.m2.email);
  assert.equal(mail.template, 'training-waitlist');
  assert.ok(!hasSecret(mail));
});

test('a failed send releases the claim so it can be retried', async () => {
  const w = world(), { ctx } = ctxFor(w, { fail: ['training-signup-confirmation'] });
  const out = await T.confirmRegistration(ctx, w.far.id, w.m1.id);
  assert.equal(out.status, 502);
  assert.equal(w.reg(w.far, w.m1).notified_at, null);
});

test('a blocked member gets nothing', async () => {
  const w = world(), { ctx, sent } = ctxFor(w);
  const out = await T.confirmRegistration(ctx, w.near.id, w.m3.id);
  assert.equal(out.status, 403);
  assert.equal(sent.length, 0);
});

test('promotion from the waitlist: one "you have a seat" email, address only inside the window', async () => {
  const w = world(), { ctx, sent } = ctxFor(w);
  // The database promoted ben on both sessions (db/training.sql promote_waitlist sets these fields).
  Object.assign(w.reg(w.near, w.m2), { status: 'confirmed', promoted_at: NOW.toISOString(), notified_at: null });
  Object.assign(w.reg(w.far, w.m2), { status: 'confirmed', promoted_at: NOW.toISOString(), notified_at: null });
  const t = await T.flushPromotions(ctx);
  assert.equal(t.sent, 2);
  const near = sent.find((e) => e.to === w.m2.email && e.data.session_date === T.fmtDate(w.near.starts_at));
  const far = sent.find((e) => e.to === w.m2.email && e.data.session_date === T.fmtDate(w.far.starts_at));
  assert.equal(near.template, 'training-signup-confirmation');
  assert.equal(near.data.signup_type, 'Waitlist seat');
  assert.ok(near.data.session_location.includes(SECRETS[1]), 'inside the window the promoted member gets the address');
  assert.ok(!hasSecret(far), 'five days out the promoted member does not');
  assert.ok(near.idempotencyKey.startsWith('training-promoted:'));
  const again = await T.flushPromotions(ctx);
  assert.equal(again.sent, 0, 'each promotion is emailed once');
});

test('reminders: once, only inside the window, only confirmed and approved', async () => {
  const w = world(), { ctx, sent } = ctxFor(w);
  const t = await T.sendDueReminders(ctx);
  const rem = sent.filter((e) => e.template === 'training-reminder');
  assert.deepEqual(rem.map((e) => e.to), [w.m1.email], 'only alma on the near class; not the waitlist, not the blocked member, not the far class');
  assert.ok(rem[0].data.session_location.includes(SECRETS[1]));
  assert.equal(rem[0].data.hours_before, '24');
  assert.equal(t.sent, 1);
  await T.sendDueReminders(ctx);
  assert.equal(sent.filter((e) => e.template === 'training-reminder').length, 1, 'not twice');

  // Four days later the far class is inside its window.
  const later = ctxFor(w, { now: new Date(new Date(w.far.starts_at).getTime() - 10 * H) });
  await T.sendDueReminders(later.ctx);
  assert.deepEqual(later.sent.filter((e) => e.template === 'training-reminder').map((e) => e.to), [w.m1.email]);
});

test('change notices go to confirmed and waitlisted members, never with the address', async () => {
  const w = world(), { ctx, sent } = ctxFor(w);
  const s = await T.getSession(w.db, w.near.id);
  const t = await T.sendChangeNotices(ctx, s, ['time', 'location']);
  assert.deepEqual(sent.map((e) => e.to).sort(), [w.m1.email, w.m2.email], 'blocked member skipped');
  assert.ok(sent.every((e) => e.template === 'training-session-changed' && !hasSecret(e)));
  assert.match(sent[0].data.changes, /New date and time/);
  assert.match(sent[0].data.changes, /location has changed/);
  assert.equal(t.sent, 2);
});

test('cancellation notices: reason included, no address', async () => {
  const w = world(), { ctx, sent } = ctxFor(w);
  const s = await T.getSession(w.db, w.near.id);
  await T.sendCancelNotices(ctx, s, 'Instructor is ill');
  assert.equal(sent.length, 2);
  assert.ok(sent.every((e) => e.template === 'training-session-cancelled' && e.data.reason === 'Instructor is ill' && !hasSecret(e)));
});

test('without email configured nothing is attempted and staff are told', async () => {
  const w = world(), { ctx, sent } = ctxFor(w, { env: { RESEND_API_KEY: '' } });
  const a = await T.flushPromotions(ctx), b = await T.sendDueReminders(ctx);
  assert.equal(sent.length, 0);
  assert.ok(a.errors.email_not_configured && b.errors.email_not_configured);
  assert.equal(w.reg(w.near, w.m1).reminder_sent_at, null, 'nothing claimed');
});

/* ---------------- the endpoint ---------------- */
Object.assign(process.env, { SUPABASE_URL: ENV.SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY: ENV.SUPABASE_SERVICE_ROLE_KEY, RESEND_API_KEY: 'test', EMAIL_FROM: ENV.EMAIL_FROM });

async function call(w, req, opts = {}) {
  const res = makeRes();
  const sender = makeSender();
  await handler(Object.assign({ headers: {} }, req), res, { ctx: { db: w.db, send: async (a) => { ALL_SENT.push(a); return sender(a); }, now: () => NOW } });
  return { res, sent: sender.sent };
}

test('endpoint: a member token is required and checked', async () => {
  const w = world();
  w.db.addUser('tok-alma', { id: w.m1.id, email: w.m1.email, email_confirmed_at: NOW.toISOString() });
  w.db.addUser('tok-cyd', { id: w.m3.id, email: w.m3.email, email_confirmed_at: NOW.toISOString() });
  w.db.addUser('tok-dee-unconfirmed', { id: w.m4.id, email: w.m4.email, email_confirmed_at: null });
  assert.equal((await call(w, { method: 'POST', body: { session_id: w.far.id } })).res.statusCode, 400);
  assert.equal((await call(w, { method: 'POST', headers: { authorization: 'Bearer nope' }, body: { session_id: w.far.id } })).res.statusCode, 401);
  assert.equal((await call(w, { method: 'POST', headers: { authorization: 'Bearer tok-cyd' }, body: { session_id: w.near.id } })).res.statusCode, 403);
  assert.equal((await call(w, { method: 'POST', headers: { authorization: 'Bearer tok-dee-unconfirmed' }, body: { session_id: w.near.id } })).res.statusCode, 403);
  assert.equal((await call(w, { method: 'POST', headers: { authorization: 'Bearer tok-alma' }, body: { session_id: 'not-a-uuid' } })).res.statusCode, 400);
  const ok = await call(w, { method: 'POST', headers: { authorization: 'Bearer tok-alma' }, body: JSON.stringify({ session_id: w.far.id }) });
  assert.equal(ok.res.statusCode, 200);
  assert.equal(ok.sent.filter((e) => e.to === w.m1.email).length, 1);
  // alma asking about a session she holds no seat in gets a 404, not someone else's email
  const none = await call(w, { method: 'POST', headers: { authorization: 'Bearer tok-alma' }, body: { session_id: uuid() } });
  assert.equal(none.res.statusCode, 404);
});

test('endpoint: after a member cancels, whoever the database promoted is emailed', async () => {
  const w = world();
  w.db.addUser('tok-alma', { id: w.m1.id, email: w.m1.email, email_confirmed_at: NOW.toISOString() });
  Object.assign(w.reg(w.near, w.m1), { status: 'cancelled' });
  Object.assign(w.reg(w.near, w.m2), { status: 'confirmed', promoted_at: NOW.toISOString() });
  const r = await call(w, { method: 'POST', headers: { authorization: 'Bearer tok-alma' }, body: { session_id: w.near.id, event: 'cancelled' } });
  assert.equal(r.res.statusCode, 200);
  assert.deepEqual(r.sent.map((e) => e.to), [w.m2.email]);
});

test('endpoint: the scheduled job needs CRON_SECRET', async () => {
  const w = world();
  delete process.env.CRON_SECRET;
  assert.equal((await call(w, { method: 'GET' })).res.statusCode, 503);
  process.env.CRON_SECRET = 'cron-test-secret';
  assert.equal((await call(w, { method: 'GET', headers: { authorization: 'Bearer wrong' } })).res.statusCode, 401);
  assert.equal((await call(w, { method: 'GET' })).res.statusCode, 401);
  const ok = await call(w, { method: 'GET', headers: { authorization: 'Bearer cron-test-secret' } });
  assert.equal(ok.res.statusCode, 200);
  assert.equal(ok.res.body.reminders.sent, 1);
  assert.equal((await call(w, { method: 'PUT' })).res.statusCode, 405);
  delete process.env.CRON_SECRET;
});

test('across every email in this file, the address appears only in the attendee\'s confirmation or reminder', () => {
  assert.ok(ALL_SENT.length > 20, 'the tests above sent mail');
  const leaks = ALL_SENT.filter((e) => hasSecret(e) && !['training-signup-confirmation', 'training-reminder'].includes(e.template));
  assert.deepEqual(leaks.map((e) => e.template), []);
  assert.ok(ALL_SENT.filter(hasSecret).every((e) => /@example\.com$/.test(e.to)), 'never to a staff inbox');
});
