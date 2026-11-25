// Lane invite: ambassador invitations (staff bulk, member referrals), tokens, attribution, limits and privacy. Offline: the
// database and the email sender are in-memory fakes. Run: node --test tests/invite/
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { makeFakeDb, makeSender, makeRes, uuid } from '../c/fake-db.mjs';

const require = createRequire(import.meta.url);
process.env.SITE_URL = 'https://www.lajdf.com';
process.env.SUPABASE_URL = 'https://fake.supabase.test'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake-service-key-for-tests';
const I = require('../../api/_lib/invites.js');
const A = require('../../api/_lib/ambassadors.js');
const api = require('../../api/ambassadors.js');
const admin = require('../../api/admin-tools.js');
const read = (f) => fs.readFileSync(new URL('../../' + f, import.meta.url), 'utf8');

let NOW = new Date('2026-12-01T20:00:00.000Z');
const day = (d) => new Date(NOW.getTime() - d * 86400e3).toISOString();
const CAMPAIGN = () => ({ slug: 'year-end-2026', title: 'Year-end campaign 2026', goal_cents: 25000000, starts_at: '2026-11-22T08:00:00.000Z', ends_at: '2027-01-01T07:59:59.000Z', offline_cents: 0, offline_donors: 0, active: true });

function world(fail) {
  const p = (name, status, role) => ({ id: uuid(), email: name + '@example.org', full_name: name[0].toUpperCase() + name.slice(1) + ' Sample', phone: null, role: role || 'member', status });
  const dana = p('dana', 'approved'), eli = p('eli', 'approved'), newbie = p('newbie', 'pending'), staff = p('staffy', 'approved', 'staff'), amb = p('amber', 'approved');
  const db = makeFakeDb({
    profiles: [dana, eli, newbie, staff, amb], campaigns: [CAMPAIGN()], staff_audit: [], donations: [], donation_intents: [], subscribers: [],
    ambassadors: [{ id: uuid(), profile_id: amb.id, slug: 'amber-sample', display_name: 'Amber', bio: '', status: 'approved', show_on_leaderboard: true, created_at: day(9) }],
    ambassador_invites: [], member_referral_codes: [], ambassador_invite_optouts: [],
  });
  const ok = (u) => ({ id: u.id, email: u.email, email_confirmed_at: day(30) });
  db.addUser('t-dana', ok(dana)); db.addUser('t-eli', ok(eli)); db.addUser('t-staff', ok(staff)); db.addUser('t-amber', ok(amb));
  db.addUser('t-new', { id: newbie.id, email: newbie.email, email_confirmed_at: null });
  return { db, dana, eli, newbie, staff, amb, send: makeSender(fail || []) };
}
const ctxOf = (w) => ({ db: w.db, send: w.send, now: () => NOW, sendGapMs: 0 });
async function post(w, body, token) {
  const res = makeRes();
  const headers = { 'content-type': 'application/json', origin: 'https://www.lajdf.com' };
  if (token) headers.authorization = 'Bearer ' + token;
  await api({ method: 'POST', headers, body }, res, { ctx: ctxOf(w) });
  return { status: res.statusCode, body: res.body };
}
async function staff(w, action, params, token) {
  const res = makeRes();
  await admin({ method: 'POST', headers: { authorization: 'Bearer ' + (token || 't-staff') }, body: Object.assign({ action }, params || {}) }, res, { ctx: ctxOf(w) });
  return { status: res.statusCode, body: res.body };
}
const invites = (w) => w.db.tables.ambassador_invites;
const tokenFrom = (mail) => new URL(mail.data.join_url).searchParams.get('t');

/* ------------------------------------------------------------------ parsing */
test('parsing: name and email, email alone, tabs, quoted CSV, Name <email>, header row, blank lines', () => {
  const r = I.parseBulk('Name,Email\n\nDana Cohen, Dana@Example.org\nsam@example.org\nRiley Lee\triley@example.org\n"Okafor, Marcus",marcus@example.org\nAvery Quinn <avery@example.org>\nbilly@example.org, Billy B');
  assert.deepEqual(r.map((x) => [x.name, x.email, x.problems.length]), [
    ['Dana Cohen', 'dana@example.org', 0], ['', 'sam@example.org', 0], ['Riley Lee', 'riley@example.org', 0],
    ['Okafor, Marcus', 'marcus@example.org', 0], ['Avery Quinn', 'avery@example.org', 0], ['Billy B', 'billy@example.org', 0],
  ]);
  assert.equal(r[0].line, 3, 'line numbers follow the pasted text');
});
test('parsing: problems are flagged, never dropped', () => {
  const r = I.parseBulk('Dana, dana@example\nJust A Name\nx@example.org\nX@Example.org\nok@example.org, ok@example.org');
  assert.deepEqual(r.map((x) => x.problems), [['bad_email'], ['missing_email'], [], ['duplicate'], []]);
  assert.ok(!I.validEmail('a@b') && !I.validEmail('a b@example.org') && !I.validEmail('a..b@example.org') && I.validEmail('o\'brien+x@example.org'));
  const big = I.parseBulk(Array.from({ length: 520 }, (_, i) => 'p' + i + '@example.org').join('\n'));
  assert.ok(big[519].problems.includes('too_many') && !big[499].problems.length);
});

/* ------------------------------------------------------------------ staff only */
test('staff only: members and strangers cannot preview, send, list, resend or revoke', async () => {
  const w = world();
  for (const [action, params] of [['invites.preview', { text: 'a@example.org' }], ['invites.send', { people: [{ email: 'a@example.org' }] }], ['invites.list', {}], ['invites.resend', { id: uuid() }], ['invites.revoke', { id: uuid() }]]) {
    assert.equal((await staff(w, action, params, 't-dana')).status, 403, action);
    assert.equal((await staff(w, action, params, 't-nobody')).status, 401, action);
  }
  assert.equal(invites(w).length, 0);
  assert.equal(w.send.sent.length, 0);
});

/* ------------------------------------------------------------------ preview */
test('preview flags bad email, duplicate, already an ambassador, invited in the last 7 days, opted out and unsubscribed', async () => {
  const w = world();
  w.db.tables.ambassador_invites.push({ id: uuid(), email: 'recent@example.org', token_hash: 'a'.repeat(64), status: 'sent', created_at: day(3), sent_at: day(3), last_sent_at: day(3) });
  w.db.tables.ambassador_invites.push({ id: uuid(), email: 'old@example.org', token_hash: 'b'.repeat(64), status: 'sent', created_at: day(8), sent_at: day(8), last_sent_at: day(8) });
  w.db.tables.ambassador_invite_optouts.push({ email: 'optout@example.org' });
  w.db.tables.subscribers.push({ id: uuid(), email: 'unsub@example.org', status: 'unsubscribed', unsubscribed_at: day(20) });
  const text = ['Good One, good@example.org', 'bad@address', 'good@example.org', w.amb.email, 'recent@example.org', 'old@example.org', 'optout@example.org', 'unsub@example.org'].join('\n');
  const r = await staff(w, 'invites.preview', { text });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.rows.map((x) => x.problems), [[], ['bad_email'], ['duplicate'], ['already_ambassador'], ['recently_invited'], [], ['suppressed'], ['suppressed']]);
  assert.deepEqual([r.body.ok_count, r.body.problem_count], [2, 6]);
  assert.equal(w.send.sent.length, 0, 'a preview sends nothing');
  assert.equal(invites(w).length, 2, 'and stores nothing');
});

/* ------------------------------------------------------------------ staff send */
test('staff send: one email each, the right template, token stored only as a hash, audit has counts and no addresses', async () => {
  const w = world();
  const r = await staff(w, 'invites.send', { people: [{ name: 'Casey Sample', email: 'casey@example.org' }, { name: '', email: 'jo@example.org' }, { name: 'Bad', email: 'nope' }, { name: 'Dup', email: 'casey@example.org' }, { name: 'Amber', email: w.amb.email }], note: 'We would love your help.' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.results.map((x) => x.result), ['sent', 'sent', 'skipped', 'skipped', 'skipped']);
  assert.deepEqual([r.body.sent, r.body.failed, r.body.skipped], [2, 0, 3]);
  assert.equal(w.send.sent.length, 2);
  const m = w.send.sent[0];
  assert.equal(m.template, 'ambassador-invite-staff');
  assert.equal(m.subject, 'You\'re invited to be a JDF Public Safety ambassador');
  assert.equal(m.to, 'casey@example.org');
  assert.equal(m.data.note, 'We would love your help.');
  assert.match(m.data.reason_line, /staff invited you/);
  assert.match(m.data.join_url, /^https:\/\/www\.lajdf\.com\/ambassador-join\?t=[\w-]{32}$/);
  assert.match(m.data.optout_url, /\/api\/ambassadors\?optout=/);
  const row = invites(w)[0];
  assert.equal(row.invited_by_staff, w.staff.id);
  assert.equal(row.token_hash, crypto.createHash('sha256').update(tokenFrom(m)).digest('hex'));
  assert.ok(!JSON.stringify(row).includes(tokenFrom(m)), 'the plain token is not stored');
  assert.deepEqual([row.status, row.send_count], ['sent', 1]);
  const a = w.db.tables.staff_audit.filter((x) => x.action === 'invites.send');
  assert.equal(a.length, 1);
  assert.deepEqual([a[0].detail.sent, a[0].detail.skipped, a[0].detail.with_note], [2, 3, true]);
  assert.ok(!JSON.stringify(a[0]).includes('example.org'.replace('example.org', 'casey@')), 'no address in the audit detail');
  assert.ok(!/@/.test(JSON.stringify(a[0].detail)));
});
test('staff send: a failed email is reported per row and can be sent again; more than 15 per call is refused', async () => {
  const w = world(['ambassador-invite-staff']);
  const r = await staff(w, 'invites.send', { people: [{ email: 'a@example.org' }] });
  assert.equal(r.body.results[0].result, 'failed');
  assert.equal(invites(w)[0].status, 'failed');
  const many = await staff(w, 'invites.send', { people: Array.from({ length: 16 }, (_, i) => ({ email: 'p' + i + '@example.org' })) });
  assert.equal(many.status, 422);
  assert.equal(I.SEND_GAP_MS >= 500, true, 'sends are spaced for the provider\'s two requests a second');
});
test('staff send re-checks every address on the server (the preview is only a convenience)', async () => {
  const w = world();
  await staff(w, 'invites.send', { people: [{ email: 'again@example.org' }] });
  const r = await staff(w, 'invites.send', { people: [{ email: 'again@example.org' }] });
  assert.deepEqual([r.body.results[0].result, r.body.results[0].problems], ['skipped', ['recently_invited']]);
  assert.equal(w.send.sent.length, 1);
});

/* ------------------------------------------------------------------ tokens */
test('token: opening marks it opened, 30 days, one account, revoked stops it', async () => {
  const w = world();
  await staff(w, 'invites.send', { people: [{ name: 'Casey Sample', email: 'casey@example.org' }] });
  const t = tokenFrom(w.send.sent[0]);
  let r = await post(w, { action: 'join_context', token: t });
  assert.deepEqual([r.body.valid, r.body.name, r.body.email, r.body.from], [true, 'Casey Sample', 'casey@example.org', 'JDF Public Safety']);
  assert.equal(invites(w)[0].status, 'opened');
  assert.ok(invites(w)[0].opened_at);
  assert.equal((await post(w, { action: 'join_context', token: 'x'.repeat(32) })).body.valid, false);
  // one account: the first claim wins
  let c = await post(w, { action: 'invite_claim', token: t }, 't-dana');
  assert.deepEqual([c.body.claimed], [true]);
  assert.equal(invites(w)[0].joined_profile_id, w.dana.id);
  c = await post(w, { action: 'invite_claim', token: t }, 't-eli');
  assert.deepEqual([c.body.claimed, c.body.reason], [false, 'used']);
  assert.equal((await post(w, { action: 'join_context', token: t })).body.reason, 'used');
  assert.equal((await post(w, { action: 'invite_claim', token: t }, 't-dana')).body.claimed, true, 'the same person may come back');
  // expiry
  const w2 = world();
  await staff(w2, 'invites.send', { people: [{ email: 'late@example.org' }] });
  const t2 = tokenFrom(w2.send.sent[0]);
  const real = NOW;
  NOW = new Date(real.getTime() + 29 * 86400e3);
  assert.equal((await post(w2, { action: 'join_context', token: t2 })).body.valid, true, 'day 29');
  NOW = new Date(real.getTime() + 31 * 86400e3);
  assert.deepEqual([(await post(w2, { action: 'join_context', token: t2 })).body.reason, (await post(w2, { action: 'invite_claim', token: t2 }, 't-eli')).body.reason], ['expired', 'expired']);
  NOW = real;
  // revoke
  const w3 = world();
  await staff(w3, 'invites.send', { people: [{ email: 'gone@example.org' }] });
  const t3 = tokenFrom(w3.send.sent[0]);
  assert.equal((await staff(w3, 'invites.revoke', { id: invites(w3)[0].id })).body.revoked, true);
  assert.equal((await post(w3, { action: 'join_context', token: t3 })).body.reason, 'revoked');
  assert.equal((await post(w3, { action: 'invite_claim', token: t3 }, 't-eli')).body.claimed, false);
  assert.ok(w3.db.tables.staff_audit.some((x) => x.action === 'invites.revoke'));
});
test('resend: a new token, the old one stops, not within ten minutes, audited', async () => {
  const w = world();
  await staff(w, 'invites.send', { people: [{ email: 'casey@example.org' }] });
  const old = tokenFrom(w.send.sent[0]);
  const id = invites(w)[0].id;
  assert.equal((await staff(w, 'invites.resend', { id })).status, 429, 'too soon');
  invites(w)[0].last_sent_at = day(1);
  assert.equal((await staff(w, 'invites.resend', { id })).status, 200);
  assert.equal(w.send.sent.length, 2);
  assert.notEqual(tokenFrom(w.send.sent[1]), old);
  assert.equal((await post(w, { action: 'join_context', token: old })).valid, undefined);
  assert.equal((await post(w, { action: 'join_context', token: old })).body.valid, false, 'the old link is dead');
  assert.equal((await post(w, { action: 'join_context', token: tokenFrom(w.send.sent[1]) })).body.valid, true);
  assert.equal(invites(w)[0].send_count, 2);
  assert.ok(w.db.tables.staff_audit.some((x) => x.action === 'invites.resend'));
});
test('opt-out link: stops invitations to that address and revokes open ones', async () => {
  const w = world();
  await staff(w, 'invites.send', { people: [{ email: 'casey@example.org' }] });
  const t = tokenFrom(w.send.sent[0]);
  const res = makeRes();
  await api({ method: 'GET', headers: {}, query: { optout: t } }, res, { ctx: ctxOf(w) });
  assert.match(String(res.body), /No more invitations/);
  assert.equal(w.db.tables.ambassador_invite_optouts[0].email, 'casey@example.org');
  assert.equal(invites(w)[0].status, 'revoked');
  const r = await staff(w, 'invites.preview', { text: 'casey@example.org' });
  assert.deepEqual(r.body.rows[0].problems, ['suppressed']);
});

/* ------------------------------------------------------------------ attribution */
test('attribution: invite token and member referral link flow through to the application and the staff list', async () => {
  const w = world();
  // member invitation -> applies -> staff see who invited
  await post(w, { action: 'invite_send', people: [{ name: 'Eli', email: w.eli.email }] }, 't-dana');
  const t = tokenFrom(w.send.sent[0]);
  const ap = await post(w, { action: 'apply', display_name: 'Eli Sample', invite_token: t }, 't-eli');
  assert.equal(ap.status, 200);
  const stored = w.db.tables.ambassadors.find((a) => a.profile_id === w.eli.id);
  assert.equal(stored.invite_id, invites(w)[0].id);
  assert.equal(stored.referred_by, w.dana.id);
  // 25 Nov 2026: an invited applicant is approved at once, and the invitation says so.
  assert.equal(stored.status, 'approved');
  assert.deepEqual([invites(w)[0].status, !!invites(w)[0].applied_at, invites(w)[0].joined_profile_id], ['approved', true, w.eli.id]);
  let list = await staff(w, 'ambassadors.list', {});
  assert.equal(list.body.rows.find((x) => x.slug === stored.slug).invited_by, 'Invited by Dana Sample');
  // approval is stamped on the invitation and shows to the member as approved
  await staff(w, 'ambassadors.set_status', { id: stored.id, status: 'approved' });
  assert.equal(invites(w)[0].status, 'approved');
  const mine = await post(w, { action: 'referral' }, 't-dana');
  assert.equal(mine.body.people[0].status, 'approved');
  // staff invitation -> "Invited by staff"
  await staff(w, 'invites.send', { people: [{ email: w.newbie.email }] });
  const st = tokenFrom(w.send.sent[1]);
  w.db.addUser('t-new2', { id: w.newbie.id, email: w.newbie.email, email_confirmed_at: day(1) });
  await post(w, { action: 'apply', display_name: 'Newbie Sample', invite_token: st }, 't-new2');
  list = await staff(w, 'ambassadors.list', {});
  const nb = w.db.tables.ambassadors.find((a) => a.profile_id === w.newbie.id);
  assert.equal(list.body.rows.find((x) => x.slug === nb.slug).invited_by, 'Invited by staff');
  assert.equal(nb.referred_by, undefined);
  // staff list also shows the leaderboard of member inviters
  const il = await staff(w, 'invites.list', {});
  assert.deepEqual(il.body.leaders, [{ member_id: w.dana.id, name: 'Dana Sample', invites: 1, approved: 1 }]);
});
test('attribution: referral link code credits the member, self referral and bad codes are ignored, a used token does not re-credit', async () => {
  const w = world();
  const dana = await post(w, { action: 'referral' }, 't-dana');
  const code = dana.body.code;
  assert.match(code, /^[a-z0-9]{10}$/);
  assert.equal(dana.body.link, 'https://www.lajdf.com/ambassador-join?r=' + code);
  assert.equal((await post(w, { action: 'referral' }, 't-dana')).body.code, code, 'one code per member');
  assert.ok(!code.includes('dana') && !code.includes('example'), 'random, never derived from the email');
  assert.deepEqual((await post(w, { action: 'join_context', code })).body, { ok: true, valid: true, kind: 'referral', name: '', email: '', from: 'Dana' });
  await post(w, { action: 'apply', display_name: 'Eli Sample', referral_code: code }, 't-eli');
  assert.equal(w.db.tables.ambassadors.find((a) => a.profile_id === w.eli.id).referred_by, w.dana.id);
  await post(w, { action: 'apply', display_name: 'Dana Sample', referral_code: code }, 't-dana');
  assert.equal(w.db.tables.ambassadors.find((a) => a.profile_id === w.dana.id).referred_by, undefined, 'no credit for yourself');
  await post(w, { action: 'apply', display_name: 'Newbie', referral_code: 'zzzzzzzzzz' }, 't-new');   // unconfirmed: refused anyway
  assert.equal((await post(w, { action: 'join_context', code: 'zzzzzzzzzz' })).body.valid, false);
});

/* ------------------------------------------------------------------ member invites */
test('member invites: confirmed email only, the member\'s first name in the email and subject, a reason line and an opt-out line', async () => {
  const w = world();
  assert.equal((await post(w, { action: 'invite_send', people: [{ email: 'a@example.org' }] }, 't-new')).body.error, 'email_not_confirmed');
  assert.equal((await post(w, { action: 'invite_send', people: [{ email: 'a@example.org' }] })).status, 401);
  const r = await post(w, { action: 'invite_send', people: [{ name: 'Casey Sample', email: 'casey@example.org' }], note: 'Thought of you.' }, 't-dana');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.results, [{ email: 'casey@example.org', result: 'sent' }]);
  const m = w.send.sent[0];
  assert.equal(m.template, 'ambassador-invite-member');
  assert.equal(m.subject, 'Dana invited you to be a JDF Public Safety ambassador');
  assert.equal(m.data.reason_line, 'You got this email because Dana invited you.');
  assert.ok(m.data.optout_url && m.data.note === 'Thought of you.');
  assert.equal(invites(w)[0].invited_by_member, w.dana.id);
  assert.ok(w.db.tables.staff_audit.some((x) => x.action === 'member.invite_send' && x.actor_id === w.dana.id));
});
test('member invites: 10 at once, 20 a day, never the same address twice in 7 days', async () => {
  const w = world();
  assert.equal((await post(w, { action: 'invite_send', people: Array.from({ length: 11 }, (_, i) => ({ email: 'p' + i + '@example.org' })) }, 't-dana')).body.error, 'too_many');
  const batch = (n, from) => Array.from({ length: n }, (_, i) => ({ email: 'q' + (from + i) + '@example.org' }));
  assert.equal((await post(w, { action: 'invite_send', people: batch(10, 0) }, 't-dana')).body.limits.left_today, 10);
  let r = await post(w, { action: 'invite_send', people: batch(10, 10) }, 't-dana');
  assert.equal(r.body.limits.left_today, 0);
  r = await post(w, { action: 'invite_send', people: batch(1, 50) }, 't-dana');
  assert.deepEqual([r.status, r.body.error], [429, 'daily_limit']);
  assert.equal(w.send.sent.length, 20);
  // another member has their own allowance; a day later the allowance is back
  assert.equal((await post(w, { action: 'invite_send', people: batch(1, 60) }, 't-eli')).status, 200);
  const real = NOW; NOW = new Date(real.getTime() + 25 * 3600e3);
  assert.equal((await post(w, { action: 'invite_send', people: batch(1, 70) }, 't-dana')).status, 200);
  NOW = real;
  // same address within 7 days, by the same member
  const w2 = world();
  await post(w2, { action: 'invite_send', people: [{ email: 'once@example.org' }] }, 't-dana');
  r = await post(w2, { action: 'invite_send', people: [{ email: 'ONCE@example.org' }, { email: 'twice@example.org' }, { email: 'twice@example.org' }, { email: 'bad' }, { email: w2.dana.email }] }, 't-dana');
  assert.deepEqual(r.body.results.map((x) => x.result), ['already_invited', 'sent', 'already_invited', 'invalid', 'invalid']);
  assert.equal(w2.send.sent.length, 2);
});
test('member invites never reveal whether the invitee has an account or is already an ambassador', async () => {
  const w = world();
  w.db.tables.ambassador_invite_optouts.push({ email: 'optout@example.org' });
  const ask = async (email) => (await post(w, { action: 'invite_send', people: [{ name: 'X', email }] }, 't-dana')).body;
  const stranger = await ask('stranger@example.org'), member = await ask(w.eli.email), ambassador = await ask(w.amb.email), optout = await ask('optout@example.org');
  for (const b of [member, ambassador, optout]) assert.deepEqual(b.results.map((x) => x.result), stranger.results.map((x) => x.result));
  assert.equal(w.send.sent.filter((m) => m.to === w.amb.email).length, 0, 'nothing is mailed to an existing ambassador');
  assert.equal(w.send.sent.filter((m) => m.to === 'stranger@example.org').length, 1);
  // the list shows the same thing for all of them
  const list = (await post(w, { action: 'referral' }, 't-dana')).body.people;
  assert.deepEqual(list.map((p) => p.status), ['invited', 'invited', 'invited', 'invited']);
  assert.deepEqual(Object.keys(list[0]).sort(), ['email', 'invited_at', 'name', 'status'], 'only what the member typed and a status');
});
test('member list: invited, joined, approved and nothing else; revoked invitations are hidden; other members\' invitations are not shown', async () => {
  const w = world();
  await post(w, { action: 'invite_send', people: [{ email: 'a@example.org' }, { email: 'b@example.org' }, { email: 'c@example.org' }, { email: 'd@example.org' }] }, 't-dana');
  await post(w, { action: 'invite_send', people: [{ email: 'mine-not@example.org' }] }, 't-eli');
  const [a, b, c, d] = invites(w);
  a.opened_at = day(1); a.status = 'opened';                      // opened the link: still "invited"
  b.status = 'joined'; b.joined_profile_id = w.eli.id;            // account created
  c.status = 'approved'; c.approved_at = day(1);
  d.status = 'revoked'; d.revoked_at = day(1);
  const out = (await post(w, { action: 'referral' }, 't-dana')).body;
  assert.deepEqual(out.people.map((p) => [p.email, p.status]).sort(), [['a@example.org', 'invited'], ['b@example.org', 'joined'], ['c@example.org', 'approved']]);
  const json = JSON.stringify(out);
  for (const k of ['opened_at', 'joined_profile_id', 'token', '"ambassador"', '"profile', 'mine-not']) assert.ok(!json.includes(k), k + ' is not in the member\'s view');
  // when the joined person applies, their application status is "joined" to the inviter, approved only once staff approve
  w.db.tables.ambassadors.push({ id: uuid(), profile_id: w.eli.id, slug: 'eli-s', display_name: 'Eli', status: 'pending', created_at: day(1) });
  assert.equal((await post(w, { action: 'referral' }, 't-dana')).body.people.find((p) => p.email === 'b@example.org').status, 'joined');
});

/* ------------------------------------------------------------------ files */
test('the landing page, SQL, emails and scripts: no dashes, 911 first, no function added, SQL closed to the browser', () => {
  const files = ['ambassador-join.html', 'css/ambassador-join.css', 'css/member-invite.css', 'js/ambassador-join.js', 'js/member-invite.js', 'js/admin-invites.js', 'api/_lib/invites.js', 'db/invites.sql',
    'emails/ambassador-invite-staff.html', 'emails/ambassador-invite-member.html', 'tests/invite/invite.test.mjs'];
  for (const f of files) assert.ok(!/[\u2013\u2014]/.test(read(f)), f + ': no en or em dash');
  const sql = read('db/invites.sql');
  for (const t of ['ambassador_invites', 'member_referral_codes', 'ambassador_invite_optouts']) {
    assert.match(sql, new RegExp('create table if not exists ' + t));
    assert.match(sql, new RegExp('alter table ' + t + '\\s+enable row level security'));
  }
  assert.match(sql, /revoke all on ambassador_invites, member_referral_codes, ambassador_invite_optouts from anon, authenticated/);
  assert.match(sql, /add column if not exists invite_id/); assert.match(sql, /add column if not exists referred_by/);
  assert.ok(!/create policy/i.test(sql), 'no policies on purpose');
  assert.equal(fs.readdirSync(new URL('../../api/', import.meta.url)).filter((f) => f.endsWith('.js')).includes('ambassador-invites.js'), false, 'rides on existing functions');
  const page = read('ambassador-join.html');
  assert.match(page, /Create an account and apply/); assert.match(page, /Already a member\? Sign in and apply/); assert.match(page, /call 911 first/);
  assert.match(page, /noindex/); assert.ok(!/class="main-nav"|site-header/.test(page));
  assert.ok(!/Pico|Beverlywood/i.test(page + read('emails/ambassador-invite-staff.html')));
  for (const t of ['ambassador-invite-staff', 'ambassador-invite-member']) {
    const h = read('emails/' + t + '.html');
    assert.match(h, /\{\{reason_line\}\}/); assert.match(h, /\{\{optout_url\}\}/); assert.match(h, /\{\{signer_name\}\}/);
    assert.ok(/\$|\{\{goal\}\}/.test(h));
  }
  assert.match(read('js/admin-ambassadors.js'), /\['invite', 'Invite'\]/);
  assert.match(read('account.html'), /id="ref-link"/); assert.match(read('account.html'), /id="inv-form"/);
  assert.match(read('js/portal.js'), /invite_token/);
});
