// Lane V: GET /api/receipt and the email attachment plumbing. Offline (fake database, fake Resend).
import test from 'node:test';
import assert from 'node:assert/strict';
import { require, makeDb, setEnv } from '../g/fake.mjs';
import { parsePdf, allText } from './pdfparse.mjs';

const handler = require('../../api/receipt.js');
const R = require('../../api/_lib/receipt-pdf.js');
const E = require('../../api/_lib/email.js');

const MINE = '11111111-0000-4000-8000-000000000001', MONTHLY = '11111111-0000-4000-8000-000000000002', REFUNDED = '11111111-0000-4000-8000-000000000003', PENDING = '11111111-0000-4000-8000-000000000004', THEIRS = '22222222-0000-4000-8000-000000000001';
const INTENT = 'Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MDEy', INTENT_MONTHLY = 'bW9udGhseW1vbnRobHltb250aGx5MTIzNDU2';
function world() {
  setEnv({ SITE_URL: 'https://www.lajdf.com' });
  const db = makeDb({
    donors: [{ id: 'd1', email: 'dana@example.org', first_name: 'Dana', last_name: 'Cohen', phone: '(310) 555-0100' }, { id: 'd2', email: 'zed@example.org', first_name: 'Zed' }],
    donations: [
      { id: MINE, donor_id: 'd1', donor_email: 'dana@example.org', paid_at: '2026-03-01T20:00:00Z', amount_cents: 18000, status: 'completed', frequency: 'once', fund: 'k9', dedication_type: 'honor', dedication_name: 'Rivka Cohen', ship_address1: '1 Main St', ship_city: 'Los Angeles', ship_state: 'CA', ship_postal: '90035' },
      { id: MONTHLY, donor_id: 'd1', donor_email: 'dana@example.org', paid_at: '2026-04-01T20:00:00Z', amount_cents: 3600, status: 'completed', frequency: 'monthly', fund: 'general', subscription_id: 'sub-1' },
      { id: REFUNDED, donor_id: 'd1', donor_email: 'dana@example.org', paid_at: '2026-05-01T20:00:00Z', amount_cents: 5000, refunded_cents: 5000, status: 'refunded', frequency: 'once', fund: 'general' },
      { id: PENDING, donor_id: 'd1', donor_email: 'dana@example.org', paid_at: '2026-06-01T20:00:00Z', amount_cents: 5000, status: 'pending', frequency: 'once', fund: 'general' },
      { id: THEIRS, donor_id: 'd2', donor_email: 'zed@example.org', paid_at: '2026-02-01T20:00:00Z', amount_cents: 999900, status: 'completed', frequency: 'once', fund: 'general' },
    ],
    donation_intents: [{ id: 'i1', public_token: INTENT, matched_donation: MINE }, { id: 'i2', public_token: INTENT_MONTHLY, matched_subscription: 'sub-1' }],
    funds: [{ slug: 'k9', label: 'K-9 explosive detection' }, { slug: 'general', label: 'Where it is needed most' }], people_merges: [],
  });
  db.users['tok-dana'] = { id: '00000000-0000-4000-8000-0000000000d1', email: 'Dana@Example.org', email_confirmed_at: '2026-01-01T00:00:00Z' };
  db.users['tok-zed'] = { id: '00000000-0000-4000-8000-0000000000d2', email: 'zed@example.org', email_confirmed_at: '2026-01-01T00:00:00Z' };
  db.users['tok-new'] = { id: '00000000-0000-4000-8000-0000000000d3', email: 'dana@example.org', email_confirmed_at: null };
  return db;
}
function get(db, query, token, method = 'GET') {
  const res = { code: 200, headers: {}, body: null, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; this.statusCode = c; return this; }, json(b) { this.body = b; return this; }, end(b) { this.body = b === undefined ? null : b; this.statusCode = this.statusCode || this.code; return this; } };
  res.statusCode = 200;
  const req = { method, query, headers: token ? { authorization: 'Bearer ' + token } : {} };
  return handler(req, res, { ctx: { db } }).then(() => { res.code = res.statusCode; return res; });
}
const isPdf = (r) => r.code === 200 && r.headers['Content-Type'] === 'application/pdf' && Buffer.isBuffer(r.body) && r.body.subarray(0, 5).toString() === '%PDF-';
const is404 = (r) => r.code === 404 && /text\/html/.test(r.headers['Content-Type']) && !Buffer.isBuffer(r.body) && /could not find/.test(r.body);

test('a signed token downloads that gift\'s receipt as an attachment PDF', async () => {
  const db = world();
  const t = R.receiptToken(MINE);
  const r = await get(db, { t });
  assert.ok(isPdf(r));
  assert.equal(r.headers['Content-Disposition'], 'attachment; filename="JDF-receipt-11111111.pdf"');
  assert.match(r.headers['Cache-Control'], /no-store/); assert.equal(r.headers['Content-Length'], String(r.body.length));
  assert.match(r.headers['X-Robots-Tag'], /noindex/);
  const x = parsePdf(r.body); assert.deepEqual(x.errors, []);
  const t2 = allText(x).replace(/\s+/g, ' ');
  for (const s of ['$180.00', 'March 1, 2026', 'K-9 explosive detection', 'One-time gift', 'In honor of Rivka Cohen', 'Dana Cohen', 'dana@example.org', '(310) 555-0100', '1 Main St, Los Angeles, CA 90035', 'JDF-11111111', '42-2805708', 'David Sinai'])
    assert.ok(t2.includes(s), 'missing ' + s);
  assert.ok(!t2.includes('999900') && !t2.includes('Zed'), 'nobody else\'s data');
});

test('the thank-you page\'s intent token works too, one-time and monthly (first payment)', async () => {
  const db = world();
  const one = await get(db, { t: INTENT }); assert.ok(isPdf(one)); assert.match(one.headers['Content-Disposition'], /JDF-receipt-11111111\.pdf/);
  const mon = await get(db, { t: INTENT_MONTHLY }); assert.ok(isPdf(mon));
  assert.ok(allText(parsePdf(mon.body)).includes('Monthly gift'));
});

test('anything else is the same 404 page: guessed, tampered, other donor\'s id, refunded, pending, malformed, empty', async () => {
  const db = world();
  const good = R.receiptToken(MINE);
  const cases = [
    {}, { t: '' }, { t: 'x' }, { t: 'd' + 'A'.repeat(44) }, { t: good.slice(0, -1) + (good.endsWith('A') ? 'B' : 'A') }, { t: R.receiptToken(MINE, 'another-secret') },
    { t: R.receiptToken(REFUNDED) }, { t: R.receiptToken(PENDING) }, { t: R.receiptToken('99999999-0000-4000-8000-000000000009') },
    { t: 'A'.repeat(300) }, { t: 'nonexistent-intent-token-0123456789' }, { t: THEIRS }, { id: MINE }, { id: 'not-a-uuid' }, { t: ['a', 'b'] }, { t: { $ne: 1 } },
  ];
  for (const q of cases) { const r = await get(db, q); assert.ok(r.code === 404 || r.code === 401, JSON.stringify(q) + ' -> ' + r.code); assert.ok(!Buffer.isBuffer(r.body), JSON.stringify(q)); }
  for (const q of [{}, { t: 'x' }, { t: R.receiptToken(REFUNDED) }, { t: R.receiptToken(PENDING) }]) assert.ok(is404(await get(db, q)));
});

test('methods: only GET and HEAD; HEAD sends no body', async () => {
  const db = world();
  assert.equal((await get(db, { t: R.receiptToken(MINE) }, '', 'POST')).code, 405);
  const h = await get(db, { t: R.receiptToken(MINE) }, '', 'HEAD'); assert.equal(h.code, 200); assert.equal(h.body, null);
});

test('not configured: 503 and no database call', async () => {
  const db = world(); delete process.env.SUPABASE_URL;
  assert.equal((await get(db, { t: R.receiptToken(MINE) })).code, 503); assert.equal(db.log.length, 0);
});

test('signed in: my own gift by id; a stranger\'s id, an unconfirmed email or no sign-in never gives a receipt', async () => {
  const db = world();
  const mine = await get(db, { id: MINE }, 'tok-dana'); assert.ok(isPdf(mine));
  assert.ok(allText(parsePdf(mine.body)).includes('dana@example.org'));
  assert.ok(isPdf(await get(db, { id: MONTHLY }, 'tok-dana')));
  assert.ok(is404(await get(db, { id: THEIRS }, 'tok-dana')), 'another donor\'s gift');
  assert.ok(is404(await get(db, { id: REFUNDED }, 'tok-dana')));
  assert.ok(is404(await get(db, { id: PENDING }, 'tok-dana')));
  assert.ok(is404(await get(db, { id: MINE }, 'tok-zed')), 'the other way round');
  assert.equal((await get(db, { id: MINE }, '')).code, 401);
  assert.equal((await get(db, { id: MINE }, 'garbage')).code, 401);
  assert.equal((await get(db, { id: MINE }, 'tok-new')).code, 401, 'unconfirmed email');
});

test('annual statement: signed-in donors get their own year; the token (if given) must be theirs', async () => {
  const db = world();
  const st = await get(db, { year: '2026' }, 'tok-dana');
  assert.ok(isPdf(st)); assert.equal(st.headers['Content-Disposition'], 'attachment; filename="JDF-giving-statement-2026.pdf"');
  const t = allText(parsePdf(st.body)).replace(/\s+/g, ' ');
  assert.ok(t.includes('ANNUAL GIVING STATEMENT 2026') && t.includes('Total for 2026 (2 gifts)') && t.includes('$216.00'), t.slice(0, 400));
  assert.ok(!t.includes('9,999') && !t.includes('JDF-22222222'), 'only my gifts');
  assert.ok(isPdf(await get(db, { year: '2026', t: R.receiptToken(MINE) }, 'tok-dana')));
  assert.ok(is404(await get(db, { year: '2026', t: R.receiptToken(THEIRS) }, 'tok-dana')), 'token of a stranger\'s gift');
  assert.ok(is404(await get(db, { year: '2026', t: R.receiptToken(MINE) }, 'tok-zed')), 'my token, their login');
  assert.equal((await get(db, { year: '2026' }, '')).code, 401);
  assert.ok(is404(await get(db, { year: '1999' }, 'tok-dana')));
  assert.ok(is404(await get(db, { year: '2026abc' }, 'tok-dana')));
  const zed = await get(db, { year: '2026' }, 'tok-zed'); assert.ok(isPdf(zed)); assert.ok(allText(parsePdf(zed.body)).includes('$9,999.00') && !allText(parsePdf(zed.body)).includes('JDF-11111111'));
});

test('sendTemplate: attachments go to Resend as { filename, content: base64 }; without them the payload is unchanged', async () => {
  setEnv({ RESEND_API_KEY: 're_test', EMAIL_FROM: 'JDF <info@example.org>' }); delete process.env.SUPABASE_URL;
  const real = globalThis.fetch; const calls = [];
  globalThis.fetch = async (url, opts) => { calls.push({ url: String(url), body: JSON.parse(opts.body) }); return new Response(JSON.stringify({ id: 'em_1' }), { status: 200 }); };
  try {
    const pdf = R.buildReceiptPdf({ receipt_id: 'JDF-1', amount: '$1.00', date: 'x', full_name: 'A', donor_email: 'a@b.org' });
    const data = { first_name: 'A', amount: '$1.00', date: 'x', receipt_id: 'JDF-1', fund: 'General', frequency: 'One-time gift', receipt_url: 'https://www.lajdf.com/api/receipt?t=dX' };
    const a = await E.sendTemplate({ template: 'donation-receipt', to: 'a@b.org', data, idempotencyKey: 'k1', attachments: [{ filename: 'JDF-receipt-1.pdf', content: pdf }, { filename: '', content: 'x' }, null, { filename: 'a"/b.pdf', content: pdf.toString('base64') }] });
    assert.deepEqual(a, { ok: true, id: 'em_1' });
    const att = calls[0].body.attachments;
    assert.equal(att.length, 2); assert.equal(att[0].filename, 'JDF-receipt-1.pdf'); assert.equal(att[1].filename, 'ab.pdf');
    assert.ok(Buffer.from(att[0].content, 'base64').equals(pdf) && att[0].content === att[1].content);
    assert.ok(calls[0].body.html.includes('Download your receipt') && calls[0].body.html.includes('api/receipt?t=dX') && calls[0].body.html.includes('attached to this email as a PDF'));
    await E.sendTemplate({ template: 'donation-receipt', to: 'a@b.org', data, idempotencyKey: 'k2' });
    assert.ok(!('attachments' in calls[1].body), 'backward compatible');
    await E.sendTemplate({ template: 'donation-receipt', to: 'a@b.org', data, idempotencyKey: 'k3', attachments: 'nope' });
    assert.ok(!('attachments' in calls[2].body));
  } finally { globalThis.fetch = real; }
});
