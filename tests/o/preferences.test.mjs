// Lane O: /api/donor-preferences (newsletter and text alerts on the Profile section). Offline, fake database.
import test from 'node:test';
import assert from 'node:assert/strict';
import { require, makeDb, mockRes, setEnv, req } from '../g/fake.mjs';

const prefs = require('../../api/donor-preferences.js');
const ME = 'tok-dana', NOPHONE = 'tok-pat', UNCONFIRMED = 'tok-new', WILD = 'tok-wild';
const UID = { dana: '00000000-0000-4000-8000-0000000000d1', pat: '00000000-0000-4000-8000-0000000000d2', wild: '00000000-0000-4000-8000-0000000000d4' };

function world(extra = {}, opts = {}) {
  const db = makeDb(Object.assign({
    subscribers: [
      { id: 'sub-dana', email: 'dana@example.org', status: 'confirmed', confirmed_at: '2026-01-01T00:00:00Z', unsubscribed_at: null },
      { id: 'sub-lookalike', email: 'axb@x.org', status: 'confirmed', confirmed_at: '2026-01-01T00:00:00Z', unsubscribed_at: null },
    ],
    donors: [
      { id: 'd1', email: 'dana@example.org', first_name: 'Dana', last_name: 'Cohen', phone: '310', sms_consent: false },
      { id: 'd9', email: 'axb@x.org', first_name: 'Ax', phone: '1', sms_consent: true },
    ],
    profiles: [
      { id: UID.dana, full_name: 'Dana Cohen', phone: '(310) 555-0142' },
      { id: UID.pat, full_name: 'Pat Rivera Lopez', phone: null },
      { id: UID.wild, full_name: 'A B', phone: '(213) 555-0100' },
    ],
  }, extra), Object.assign({ unique: { subscribers: ['email'] } }, opts));
  db.users[ME] = { id: UID.dana, email: 'Dana@Example.org', email_confirmed_at: '2026-01-01T00:00:00Z' };
  db.users[NOPHONE] = { id: UID.pat, email: 'pat@example.org', email_confirmed_at: '2026-01-01T00:00:00Z' };
  db.users[UNCONFIRMED] = { id: UID.pat, email: 'dana@example.org', email_confirmed_at: null };
  db.users[WILD] = { id: UID.wild, email: 'a_b@x.org', email_confirmed_at: '2026-01-01T00:00:00Z' };
  return db;
}
const post = async (db, token, body) => { setEnv(); const res = mockRes(); await prefs(req(body, token ? 'Bearer ' + token : ''), res, { ctx: { db } }); return res; };

test('get: the newsletter row and the alerts consent of the signed-in email', async () => {
  const db = world();
  const r = await post(db, ME, { action: 'get' });
  assert.equal(r.code, 200);
  assert.deepEqual([r.body.newsletter, r.body.alerts, r.body.phone_on_file], [true, false, true]);
  assert.equal(r.headers['Cache-Control'], 'no-store');
});

test('refused without a token, with a bad token, and until the email is confirmed (nothing is read)', async () => {
  const db = world();
  assert.equal((await post(db, '', { action: 'get' })).code, 401);
  assert.equal((await post(db, 'garbage', { action: 'get' })).code, 401);
  const un = await post(db, UNCONFIRMED, { action: 'set', newsletter: false });
  assert.equal(un.code, 403); assert.equal(un.body.error, 'email_not_confirmed');
  assert.ok(!db.log.some((l) => /subscribers|donors/.test(l.path)), 'no row read or written');
  assert.equal(db.t.subscribers.find((s) => s.id === 'sub-dana').status, 'confirmed');
});

test('newsletter off: unsubscribed exactly like the unsubscribe link; on again: confirmed', async () => {
  const db = world();
  const off = await post(db, ME, { action: 'set', newsletter: false });
  assert.equal(off.body.newsletter, false);
  const row = db.t.subscribers.find((s) => s.id === 'sub-dana');
  assert.equal(row.status, 'unsubscribed'); assert.ok(row.unsubscribed_at);
  const on = await post(db, ME, { action: 'set', newsletter: true });
  assert.equal(on.body.newsletter, true);
  assert.equal(row.status, 'confirmed'); assert.equal(row.unsubscribed_at, null); assert.equal(row.confirmed_at, '2026-01-01T00:00:00Z', 'first confirmation date kept');
});

test('newsletter on with no row yet: one confirmed row for this email, with its own unsubscribe token', async () => {
  const db = world();
  const r = await post(db, NOPHONE, { action: 'set', newsletter: true });
  assert.equal(r.code, 200); assert.equal(r.body.newsletter, true);
  const rows = db.t.subscribers.filter((s) => s.email === 'pat@example.org');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'confirmed'); assert.equal(rows[0].source, 'account'); assert.equal(rows[0].first_name, 'Pat');
  assert.match(rows[0].unsubscribe_token, /^[0-9a-f]{48}$/);
  await post(db, NOPHONE, { action: 'set', newsletter: true });
  assert.equal(db.t.subscribers.filter((s) => s.email === 'pat@example.org').length, 1, 'idempotent');
});

test('alerts need a phone: refused with nothing changed at all, even the newsletter in the same request', async () => {
  const db = world();
  const r = await post(db, NOPHONE, { action: 'set', alerts: true, newsletter: true });
  assert.equal(r.code, 400); assert.equal(r.body.error, 'phone_needed');
  assert.ok(!db.t.donors.some((d) => d.email === 'pat@example.org'));
  assert.ok(!db.t.subscribers.some((s) => s.email === 'pat@example.org'));
});

test('alerts on and off: the donor row\'s sms_consent, created from the profile when there is none', async () => {
  const db = world();
  assert.equal((await post(db, ME, { action: 'set', alerts: true })).body.alerts, true);
  assert.equal(db.t.donors.find((d) => d.id === 'd1').sms_consent, true);
  assert.equal(db.t.donors.find((d) => d.id === 'd1').phone, '310', 'an existing phone is not overwritten');
  assert.equal((await post(db, ME, { action: 'set', alerts: false })).body.alerts, false);
  assert.equal(db.t.donors.find((d) => d.id === 'd1').sms_consent, false);
  // No donors row yet: one is made from the profile (the same row the webhook would create at a first gift).
  const db2 = world({ donors: [] });
  await post(db2, ME, { action: 'set', alerts: true });
  assert.deepEqual(db2.t.donors.map((d) => [d.email, d.first_name, d.last_name, d.phone, d.sms_consent]), [['dana@example.org', 'Dana', 'Cohen', '(310) 555-0142', true]]);
});

test('an underscore in the email never reaches a lookalike address (ilike wildcards re-checked)', async () => {
  const db = world();
  const g = await post(db, WILD, { action: 'get' });
  assert.deepEqual([g.body.newsletter, g.body.alerts], [false, false], 'axb@x.org is somebody else');
  await post(db, WILD, { action: 'set', newsletter: false, alerts: false });
  assert.equal(db.t.subscribers.find((s) => s.id === 'sub-lookalike').status, 'confirmed', 'the lookalike stays subscribed');
  assert.equal(db.t.donors.find((d) => d.id === 'd9').sms_consent, true, 'and keeps their alerts');
});

test('only two booleans are accepted from the browser', async () => {
  const db = world();
  assert.equal((await post(db, ME, { action: 'set', newsletter: 'yes' })).code, 400);
  assert.equal((await post(db, ME, { action: 'set', alerts: 1 })).code, 400);
  assert.equal((await post(db, ME, { action: 'delete' })).code, 400);
  const r = await post(db, ME, { action: 'set', email: 'zed@example.org', newsletter: false });
  assert.equal(r.code, 200);
  assert.ok(!db.t.subscribers.some((s) => s.email === 'zed@example.org'), 'an email in the body is ignored');
  setEnv(); const res = mockRes(); await prefs({ method: 'GET', headers: {} }, res, { ctx: { db } }); assert.equal(res.code, 405);
  delete process.env.SUPABASE_SERVICE_ROLE_KEY; const r2 = mockRes(); await prefs(req({}), r2, { ctx: { db } }); assert.equal(r2.code, 503);
});

test('works before db/email.sql adds subscribers.status (falls back to confirmed_at and unsubscribed_at)', async () => {
  const db = world({ subscribers: [{ id: 'sub-dana', email: 'dana@example.org', confirmed_at: '2026-01-01T00:00:00Z', unsubscribed_at: null }] }, { missing: { subscribers: ['status'] } });
  // The fake checks unknown columns on reads only; make writes with the new columns fail the way PostgREST does.
  const rest = db.rest;
  db.rest = async (path, o = {}) => {
    if (/^subscribers/.test(path) && o.body && ('status' in o.body || 'updated_at' in o.body || 'unsubscribe_token' in o.body)) throw Object.assign(new Error('no column'), { code: 'PGRST204' });
    return rest(path, o);
  };
  assert.equal((await post(db, ME, { action: 'get' })).body.newsletter, true);
  assert.equal((await post(db, ME, { action: 'set', newsletter: false })).body.newsletter, false);
  assert.ok(db.t.subscribers[0].unsubscribed_at);
  assert.equal((await post(db, NOPHONE, { action: 'set', newsletter: true })).body.newsletter, true);
});
