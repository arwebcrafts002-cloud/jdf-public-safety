// Lane N: logSend stores what was sent. Offline: fetch is replaced. Run: node --test tests/n/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
Object.assign(process.env, { SUPABASE_URL: 'https://fake-db.test', SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_fake' });
const E = require('../../api/_lib/email.js');

function stub(handler) {
  const real = globalThis.fetch, calls = [];
  globalThis.fetch = async (url, o) => { const body = o && o.body ? JSON.parse(o.body) : null; calls.push({ url: String(url), body }); const r = handler(body, calls.length); return { ok: r.ok, status: r.status, headers: { get: () => null }, text: async () => JSON.stringify(r.data || null), json: async () => r.data }; };
  return { calls, restore: () => { globalThis.fetch = real; } };
}

test('logSend keeps the merge data and the html', async () => {
  const s = stub(() => ({ ok: true, status: 201 }));
  try {
    await E.logSend({ template: 'donation-receipt', to_email: 'a@x.org', subject: 'S', status: 'sent', data: { first_name: 'Dana' }, html: '<p>hi</p>' });
    assert.equal(s.calls.length, 1);
    assert.deepEqual(s.calls[0].body.data, { first_name: 'Dana' });
    assert.equal(s.calls[0].body.html, '<p>hi</p>');
  } finally { s.restore(); }
});

test('logSend never stores more than 200 KB of html (it keeps the data to rebuild from)', async () => {
  const s = stub(() => ({ ok: true, status: 201 }));
  try {
    await E.logSend({ template: 't', to_email: 'a@x.org', status: 'sent', data: { a: 1 }, html: 'x'.repeat(200001) });
    assert.equal(s.calls[0].body.html, null);
    assert.deepEqual(s.calls[0].body.data, { a: 1 });
    await E.logSend({ template: 't', to_email: 'a@x.org', status: 'sent', html: 'x'.repeat(200000) });
    assert.equal(s.calls[1].body.html.length, 200000);
  } finally { s.restore(); }
});

test('logSend still records the send when db/staff-app.sql has not been applied (no data/html columns)', async () => {
  const s = stub((body, n) => (n === 1 ? { ok: false, status: 400, data: { code: 'PGRST204', message: "Could not find the 'html' column of 'email_sends' in the schema cache" } } : { ok: true, status: 201 }));
  try {
    await E.logSend({ template: 't', to_email: 'a@x.org', subject: 'S', status: 'sent', data: { a: 1 }, html: '<p>x</p>' });
    assert.equal(s.calls.length, 2);
    assert.ok(!('html' in s.calls[1].body) && !('data' in s.calls[1].body));
    assert.equal(s.calls[1].body.subject, 'S');
  } finally { s.restore(); }
});
