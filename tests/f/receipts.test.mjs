// Offline tests for lane F: receipt wording, 12-month thank-you rotation, optional rows, annual statement.
// Run: node --test tests/f/      (no network, no dependencies; renders every template into tests/f/out/, not committed)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parsePdf, allText } from '../v/pdfparse.mjs';
import { require, FakeDb, FakeSquare, install, mockRes, setEnv, webhookReq, paymentEvent } from '../a/harness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const hook = require('../../api/square-webhook.js');
const S = require('../../api/_lib/statement.js');
const RP = require('../../api/_lib/receipt-pdf.js');
const E = require('../../api/_lib/email.js');
const T = require('../../api/_lib/templates.js');

const NO_GOODS = 'No goods or services were provided in exchange for this contribution';
/** Text of the receipt PDF the webhook attached to a sent email (lane V: the legal receipt is the PDF). */
const pdfText = (m) => { assert.ok(m.attachments && m.attachments.length === 1, 'one PDF attached'); const buf = Buffer.from(m.attachments[0].content, 'base64'); const x = parsePdf(buf); assert.deepEqual(x.errors, []); assert.equal(x.pages.length, 1); return allText(x).replace(/\s+/g, ' '); };
const call = async (fn, req) => { const res = mockRes(); await fn(req, res); return res; };

function world(extraEnv) {
  setEnv();
  Object.assign(process.env, extraEnv || {});   // after setEnv, which clears STAFF_NOTIFY_TO
  const db = new FakeDb(); const square = new FakeSquare();
  const restore = install({ db, square });
  const sent = [];
  hook._test._setSend(async (a) => { sent.push(a); return { ok: true, id: 'e' + sent.length }; });
  db.t.donors.push({ id: 'd1', email: 'dana@example.org', first_name: 'Dana', last_name: 'Cohen', phone: '(310) 555-0100', sms_consent: false });
  return { db, square, sent, restore };
}
const render = (name, data) => E.renderTemplate(name, data, { overrides: {} });
const pay = (id, extra = {}) => ({ id, status: 'COMPLETED', amount_money: { amount: 3600, currency: 'USD' }, customer_id: 'C1', order_id: 'O' + id, created_at: new Date().toISOString(), card_details: { card: { card_brand: 'VISA', last_4: '4242' } }, ...extra });

/** A one-time gift row already recorded by the pay step, paid by Square's event for payment `pid`. */
async function oneTime(w, row, pid) {
  w.db.t.donations.push({ id: 'aaaaaaaa-0000-4000-8000-00000000000' + pid.slice(-1), square_payment_id: pid, donor_id: 'd1', donor_email: 'dana@example.org', frequency: 'once', status: 'pending', ...row });
  const r = await call(hook, webhookReq(paymentEvent(pay(pid, { amount_money: { amount: row.amount_cents, currency: 'USD' }, customer_id: undefined }), 'ev' + pid)));
  assert.equal(r.code, 200);
}
const LEVEL = { slug: 'founder', name: 'Founders Club', items: 'Numbered challenge coin, lapel pin and plaque', min_cents: 360000 };

test('a normal gift says no goods or services, and drops the goods rows', async () => {
  const w = world();
  try {
    await oneTime(w, { amount_cents: 18000, tier: null }, 'PN1');
    const m = w.sent.find((s) => s.template === 'donation-receipt');
    assert.ok(m, 'receipt sent');
    assert.match(m.data.goods_statement, new RegExp(NO_GOODS));
    assert.equal(m.data.goods_value, ''); assert.equal(m.data.deductible_amount, '');
    assert.equal(m.data.signer_name, 'Leah Rosen'); assert.equal(m.data.signer_title, 'Donor Relations Coordinator');
    assert.match(m.data.receipt_id, /^JDF-[0-9A-F]{8}$/); assert.equal(m.data.donor_phone, '(310) 555-0100');
    const r = await render('donation-receipt', m.data);
    assert.ok(!/fair market value/.test(r.html), 'the short email carries no goods wording');
    const t = pdfText(m);                    // lane V: the goods statement lives in the PDF
    assert.ok(t.includes(NO_GOODS)); assert.ok(!/fair market value/.test(t));
    assert.ok(!t.includes('Estimated value of items') && !t.includes('Deductible amount'));
    assert.equal(m.attachments[0].filename, 'JDF-receipt-' + m.data.receipt_id.slice(4) + '.pdf');
    assert.match(m.data.receipt_url, /^https:\/\/www\.lajdf\.com\/api\/receipt\?t=d[A-Za-z0-9_-]{44}$/);
    assert.equal(RP.parseReceiptToken(m.data.receipt_url.split('t=')[1]), w.db.t.donations[0].id, 'the link is for this gift');
  } finally { w.restore(); }
});

test('a founder gift with items states the fair market value and the deductible amount, never "no goods"', async () => {
  const w = world({ STAFF_NOTIFY_TO: 'staff@example.org' });
  hook._test._setTokenBenefits(false);   // lane G: by default items are token benefits and the receipt says no goods; this tests the item-listing path
  try {
    w.db.t.giving_levels.push({ ...LEVEL, fmv_cents: 4500 });
    await oneTime(w, { amount_cents: 360000, tier: 'founder', merch_opt_out: false }, 'PF1');
    const m = w.sent.find((s) => s.template === 'donation-receipt');
    assert.equal(m.data.goods_value, '$45.00'); assert.equal(m.data.deductible_amount, '$3,555.00');
    assert.match(m.data.goods_statement, /estimated fair market value of \$45\.00/);
    assert.ok(!m.data.goods_statement.includes(NO_GOODS));
    const r = await render('donation-receipt', m.data);
    assert.ok(!r.html.includes(NO_GOODS), 'receipt html must not claim no goods');
    const t = pdfText(m);                    // lane V: item value and deductible amount are on the PDF
    assert.ok(!t.includes(NO_GOODS), 'receipt PDF must not claim no goods');
    assert.ok(t.includes('Estimated value of items') && t.includes('$45.00') && t.includes('$3,555.00'));
    assert.ok(t.includes('No portion of your contribution is deductible to the extent that goods or services were received'));
    const staff = w.sent.find((s) => s.template === 'internal-staff-notification');
    assert.ok(!/NEEDS ATTENTION/.test(staff.data.summary));
  } finally { hook._test._setTokenBenefits(true); w.restore(); }
});

test('founder gift with items and no fair market value yet: says to be confirmed and flags staff', async () => {
  const w = world({ STAFF_NOTIFY_TO: 'staff@example.org' });
  hook._test._setTokenBenefits(false);   // lane G: by default items are token benefits and the receipt says no goods; this tests the item-listing path
  try {
    w.db.t.giving_levels.push({ ...LEVEL, fmv_cents: null });
    await oneTime(w, { amount_cents: 360000, tier: 'founder', merch_opt_out: false }, 'PF2');
    const m = w.sent.find((s) => s.template === 'donation-receipt');
    assert.match(m.data.goods_statement, /estimated fair market value to be confirmed/);
    assert.ok(!m.data.goods_statement.includes(NO_GOODS));
    assert.equal(m.data.deductible_amount, '');
    assert.match(w.sent.find((s) => s.template === 'internal-staff-notification').data.summary, /NEEDS ATTENTION/);
  } finally { hook._test._setTokenBenefits(true); w.restore(); }
});

test('founder gift where the donor opted out of items says no goods', async () => {
  const w = world();
  try {
    w.db.t.giving_levels.push({ ...LEVEL, fmv_cents: 4500 });
    await oneTime(w, { amount_cents: 360000, tier: 'founder', merch_opt_out: true }, 'PF3');
    assert.match(w.sent.find((s) => s.template === 'donation-receipt').data.goods_statement, new RegExp(NO_GOODS));
  } finally { w.restore(); }
});

test('monthly rotation: payment 2 -> 02, 12 -> 12, 13 -> 02 (pure function)', () => {
  const t = hook._test.thanksTemplate;
  assert.equal(t(2), 'monthly-thanks-02'); assert.equal(t(3), 'monthly-thanks-03');
  assert.equal(t(12), 'monthly-thanks-12'); assert.equal(t(13), 'monthly-thanks-02');
  assert.equal(t(14), 'monthly-thanks-03'); assert.equal(t(23), 'monthly-thanks-12'); assert.equal(t(24), 'monthly-thanks-02');
  for (let n = 2; n < 60; n++) assert.ok(T.templates[t(n)], 'template exists for payment ' + n);
});

test('monthly rotation through the webhook: payment 1 receipt + welcome, 2 -> 02, 12 -> 12, 13 -> 02, key = payment id', async () => {
  const w = world();
  try {
    w.db.t.subscriptions.push({ id: 'sub-1', status: 'active', fund: 'general', donor_id: 'd1', donor_email: 'dana@example.org', square_customer_id: 'C1', amount_cents: 3600, created_at: new Date().toISOString() });
    for (let k = 1; k <= 13; k++) {
      const r = await call(hook, webhookReq(paymentEvent(pay('PM' + k), 'evM' + k)));
      assert.equal(r.code, 200);
    }
    const byPay = (k) => w.sent.filter((s) => s.idempotencyKey === 'PM' + k).map((s) => s.template);
    assert.deepEqual(byPay(1), ['donation-receipt']);
    assert.equal(w.sent.filter((s) => s.template === 'monthly-donor-welcome').length, 1);
    assert.deepEqual(byPay(2), ['monthly-thanks-02']);
    assert.deepEqual(byPay(3), ['monthly-thanks-03']);
    assert.deepEqual(byPay(12), ['monthly-thanks-12']);
    assert.deepEqual(byPay(13), ['monthly-thanks-02']);
    assert.equal(w.sent.filter((s) => s.template === 'donation-receipt').length, 1, 'renewals do not also send the plain receipt');
    const m = w.sent.find((s) => s.idempotencyKey === 'PM2');
    assert.match(m.data.goods_statement, new RegExp(NO_GOODS)); assert.equal(m.data.frequency, 'Monthly gift');
    for (const k of [1, 2, 3, 12, 13]) { const mk = w.sent.find((x) => x.idempotencyKey === 'PM' + k && /receipt|thanks/.test(x.template)); const tk = pdfText(mk); assert.ok(tk.includes('OFFICIAL DONATION RECEIPT') && tk.includes('Monthly gift') && tk.includes(NO_GOODS), 'payment ' + k + ' has its own receipt PDF'); }
    assert.ok(!w.sent.find((x) => x.template === 'monthly-donor-welcome').attachments, 'the welcome carries no PDF');
    const r = await render(m.template, m.data);
    assert.ok(r.html.includes('42-2805708') && r.html.includes('JDF-') && r.html.includes('$36.00'));
  } finally { w.restore(); }
});

test('empty optional rows vanish; filled ones show (email: fund, gift type, dedication; PDF: the rest)', async () => {
  const base = { first_name: 'Sarah', full_name: 'Sarah Levi', donor_email: 'sarah@example.com', amount: '$180.00', date: 'November 10, 2026', receipt_id: 'JDF-ABCD1234', frequency: 'One-time gift', goods_statement: S.NO_GOODS, signer_name: 'Leah Rosen', signer_title: 'Founder', receipt_url: 'https://www.lajdf.com/api/receipt?t=dX' };
  const bare = await render('donation-receipt', base);
  for (const label of ['Dedication', 'Fund']) assert.ok(!bare.html.includes('>' + label + '<'), label + ' row should be gone');
  assert.ok(!bare.html.includes('{{') && bare.html.includes('>Gift type<') && bare.html.includes('Download your receipt'));
  assert.ok(!/Tax note/.test(bare.html));
  const full = await render('donation-receipt', { ...base, dedication: 'In honor of Abe', fund: 'K-9 explosive detection', tax_statement: 'Accountant sentence.' });
  for (const label of ['Dedication', 'Fund', 'Gift type']) assert.ok(full.html.includes('>' + label + '<'), label + ' row should show');
  assert.ok(full.html.includes('Accountant sentence.') && !bare.html.includes('Accountant sentence.'));
  // the PDF drops the same way
  const pb = allText(parsePdf(RP.buildReceiptPdf(base)));
  for (const label of ['Phone', 'Mailing address', 'Dedication', 'Fund', 'Payment method', 'Estimated value of items', 'Deductible amount', 'Receipt date']) assert.ok(!pb.includes(label), label + ' line should be gone from the PDF');
  const pf = allText(parsePdf(RP.buildReceiptPdf({ ...base, donor_phone: '(310) 555-0100', donor_address: '1 Main St', dedication: 'In honor of Abe', fund: 'K-9 explosive detection', payment_method: 'Visa ending 4242', tax_statement: 'Accountant sentence.' })));
  for (const label of ['Phone', 'Mailing address', 'Dedication', 'Fund', 'Payment method', 'Accountant sentence.']) assert.ok(pf.includes(label), label + ' should show on the PDF');
});

test('receipt PDF carries the facts from the IRS letter and Brandon\'s template', async () => {
  const t = allText(parsePdf(RP.buildReceiptPdf({ full_name: 'A B', donor_email: 'a@b.org', amount: '$18.00', date: 'x', receipt_id: 'JDF-1', goods_statement: S.NO_GOODS }))).replace(/\s+/g, ' ');
  for (const x of ['OFFICIAL DONATION RECEIPT', 'JEWISH DEFENSE FEDERATION', 'Doing business as JDF and JDF Public Safety', '42-2805708', 'PO Box 24036, Los Angeles, CA 90024', 'Section 501(c)(3)', '170(b)(1)(A)(vi)', 'May 21, 2026', 'substantiate your charitable contribution as required by the IRS', 'Please keep it', 'Leah Rosen', 'Donor Relations Coordinator'])
    assert.ok(t.toLowerCase().includes(x.toLowerCase()), 'missing: ' + x);
  const r = await render('donation-receipt', { first_name: 'A', full_name: 'A B', donor_email: 'a@b.org', amount: '$18.00', date: 'x', receipt_id: 'JDF-1', signer_name: S.SIGNER.name, signer_title: S.SIGNER.title });
  assert.match(r.subject, /receipt/i); assert.ok(/images\/(email|icon)-shield\.png/.test(r.html) && r.html.includes('42-2805708'));
});

test('goodsInfo edge cases', () => {
  assert.equal(S.goodsInfo({ amountCents: 100, items: '' }).statement, S.NO_GOODS);
  const g = S.goodsInfo({ amountCents: 1000, items: 'A pin', fmvCents: 5000 });
  assert.equal(g.deductibleCents, 0); assert.equal(g.goods_value, '$10.00');           // value never exceeds the gift
});

test('annual statement data: counts the year, nets refunds, flags unknown item value', () => {
  const rows = [
    { id: 'a1111111-x', paid_at: '2026-02-01T20:00:00Z', amount_cents: 18000, status: 'completed', fund: 'k9', frequency: 'once' },
    { id: 'b2222222-x', paid_at: '2026-03-01T20:00:00Z', amount_cents: 3600, status: 'completed', fund: 'general', frequency: 'monthly' },
    { id: 'c3333333-x', paid_at: '2026-04-01T20:00:00Z', amount_cents: 10000, status: 'partially_refunded', refunded_cents: 4000, fund: 'general', frequency: 'once' },
    { id: 'd4444444-x', paid_at: '2026-05-01T20:00:00Z', amount_cents: 5000, status: 'refunded', refunded_cents: 5000, fund: 'general', frequency: 'once' },
    { id: 'e5555555-x', paid_at: '2026-05-02T20:00:00Z', amount_cents: 5000, status: 'pending', fund: 'general', frequency: 'once' },
    { id: 'f6666666-x', paid_at: '2025-12-31T20:00:00Z', amount_cents: 7700, status: 'completed', fund: 'general', frequency: 'once' },
  ];
  const st = S.buildStatement(rows, { year: 2026, donor: { first_name: 'Dana', last_name: 'Cohen', email: 'd@x.org' }, funds: { k9: 'K-9 explosive detection' } });
  assert.equal(st.totals.count, 3); assert.equal(st.totals.totalCents, 18000 + 3600 + 6000);
  assert.equal(st.data.total_amount, '$276.00'); assert.equal(st.data.goods_total, ''); assert.equal(st.data.deductible_total, '');
  assert.ok(st.data.body_html.includes('K-9 explosive detection') && st.data.body_html.includes('JDF-A1111111') && !st.data.body_html.includes('JDF-D4444444'));
  assert.match(st.data.goods_note, /No goods or services/);
  // with a founder gift (items, value known, then unknown)
  const f = { id: 'f7777777-x', paid_at: '2026-06-01T20:00:00Z', amount_cents: 360000, status: 'completed', fund: 'founders', frequency: 'once', tier: 'founder', merch_opt_out: false };
  const a = S.buildStatement([f], { year: 2026, levels: { founder: { items: 'Coin and pin', fmv_cents: 4500 } } });
  assert.equal(a.data.goods_total, '$45.00'); assert.equal(a.data.deductible_total, '$3,555.00');
  const b = S.buildStatement([f], { year: 2026, levels: { founder: { items: 'Coin and pin', fmv_cents: null } } });
  assert.equal(b.data.deductible_total, ''); assert.match(b.data.goods_note, /to be confirmed/);
  // hostile text is escaped
  const e = S.buildStatement([{ ...rows[0], fund: '<script>x</script>' }], { year: 2026 });
  assert.ok(!e.data.body_html.includes('<script>'));
  assert.equal(S.buildStatement([], { year: 2026 }).data.body_html, '');
});

test('every template renders with sample data into tests/f/out/ (and the statement renders with real data)', async () => {
  fs.mkdirSync(path.join(here, 'out'), { recursive: true });
  const st = S.buildStatement([
    { id: 'a1111111-x', paid_at: '2026-02-01T20:00:00Z', amount_cents: 18000, status: 'completed', fund: 'k9', frequency: 'once' },
    { id: 'b2222222-x', paid_at: '2026-03-01T20:00:00Z', amount_cents: 3600, status: 'completed', fund: 'general', frequency: 'monthly' },
    { id: 'f7777777-x', paid_at: '2026-06-01T20:00:00Z', amount_cents: 360000, status: 'completed', fund: 'founders', frequency: 'once', tier: 'founder', merch_opt_out: false },
  ], { year: 2026, now: '2027-01-15T18:00:00Z', donor: { first_name: 'Dana', last_name: 'Cohen', email: 'dana@example.org', address: '123 Example St, Los Angeles, CA 90035' }, levels: { founder: { items: 'Numbered challenge coin and lapel pin', fmv_cents: 4500 } }, funds: { k9: 'K-9 explosive detection', founders: 'Founders Club' } });
  const sample = {
    first_name: 'Dana', full_name: 'Dana Cohen', donor_email: 'dana@example.org', donor_phone: '(310) 555-0100', donor_address: '123 Example St, Los Angeles, CA 90035',
    amount: '$180.00', date: 'November 10, 2026', receipt_date: 'November 10, 2026', receipt_id: 'JDF-4F2A91C7', frequency: 'One-time gift', payment_method: 'Visa ending 4242',
    fund: 'K-9 explosive detection', dedication: 'In honor of our grandparents', recognition: 'Listed as Dana Cohen', next_charge_date: 'December 10, 2026',
    goods_statement: S.NO_GOODS, goods_value: '', deductible_amount: '', signer_name: S.SIGNER.name, signer_title: S.SIGNER.title,
    tax_statement: '', manage_url: 'mailto:info@lajdf.com', ...st.data,
  };
  const out = {};
  for (const name of Object.keys(T.templates)) {
    if (!/^(donation-receipt|monthly-donor-welcome|monthly-thanks-\d\d|annual-giving-statement)$/.test(name)) continue;
    const r = await render(name, name === 'annual-giving-statement' ? { ...sample, ...st.data } : sample);
    fs.writeFileSync(path.join(here, 'out', name + '.html'), r.html); fs.writeFileSync(path.join(here, 'out', name + '.txt'), r.text);
    assert.ok(!/\{\{/.test(r.html + r.subject), name + ': unfilled tag');
    assert.ok(!/[–—]/.test(r.html + r.text + r.subject), name + ': dash');
    assert.ok(r.html.includes('42-2805708') && (/^(donation-receipt|monthly-thanks-\d\d)$/.test(name) || r.html.includes('JEWISH DEFENSE FEDERATION')), name + ': legal block (short tax line in the short emails, the full block in the PDF)');
    assert.ok(r.html.includes('911 comes first'), name + ': 911 line');
    out[name] = r;
  }
  assert.equal(Object.keys(out).length, 14);
  // the 11 monthly thank-yous are different from each other
  const heads = new Set(), subjects = new Set();
  for (let n = 2; n <= 12; n++) { const r = out['monthly-thanks-' + String(n).padStart(2, '0')]; heads.add(/<h1[^>]*>([^<]+)</.exec(r.html)[1]); subjects.add(r.subject); }
  assert.equal(heads.size, 11); assert.equal(subjects.size, 11);
  // a founder gift renders goods text in the receipt file used for the screenshot
  const founder = await render('donation-receipt', { ...sample, amount: '$3,600.00', fund: 'Founders Club', ...S.goodsInfo({ amountCents: 360000, items: 'Numbered challenge coin and lapel pin', fmvCents: 4500 }) , goods_statement: S.goodsInfo({ amountCents: 360000, items: 'Numbered challenge coin and lapel pin', fmvCents: 4500 }).statement });
  fs.writeFileSync(path.join(here, 'out', 'donation-receipt-founder.html'), founder.html);
  assert.ok(!founder.html.includes(NO_GOODS));
  assert.ok(out['annual-giving-statement'].html.includes('$3,771.00'));
  assert.ok(out['annual-giving-statement'].html.includes('Total for 2026'));
});
