// Lane V offline tests: the PDF writer, the receipt and statement PDFs, signed download tokens.
// Run: node --test tests/v/      (plain node, no deps, no network). If qpdf or pdftotext exist on the machine they are used too.
import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { parsePdf, pageText, allText, inflateImage } from './pdfparse.mjs';
const require = createRequire(import.meta.url);
const { PDF, textWidth, wrapText, decodePng, toWinAnsi } = require('../../api/_lib/pdf.js');
const R = require('../../api/_lib/receipt-pdf.js');
const S = require('../../api/_lib/statement.js');
const LOGO = require('../../api/_lib/receipt-logo.js');

/** A real PNG (RGBA 2x2, one pixel half transparent) built by hand. */
function tinyPng(ctype = 6) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (t, d) => { const b = Buffer.concat([Buffer.from(t), d]); const o = Buffer.alloc(4); o.writeUInt32BE(b.length - 4); const c = Buffer.alloc(4); c.writeUInt32BE(crc(b)); return Buffer.concat([o, b, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(2, 0); ihdr.writeUInt32BE(2, 4); ihdr[8] = 8; ihdr[9] = ctype;
  const px = [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 0], [0, 0, 0, 128]];   // red, green, fully transparent blue, half transparent black
  const rows = [0, 1].map((y) => Buffer.concat([Buffer.from([y === 0 ? 0 : 2]), Buffer.from(px.slice(y * 2, y * 2 + 2).flatMap((p, i) => (y === 0 ? p : p.map((v, k) => (v - px[i][k] + 256) & 255)))) ]));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}

test('writer: a valid file with correct xref offsets, one page, fonts, an image', () => {
  const doc = new PDF({ title: 'T (1)', author: 'A', subject: 'S' });
  const img = doc.addImage(tinyPng());
  const p = doc.addPage();
  p.rect(0, 0, 612, 90, { fill: '#0b1329' }).image(img, 54, 15, 60, 60).text(54, 120, 'Hello (world) \\ back', { size: 12, bold: true }).line(54, 130, 558, 130);
  const buf = doc.toBuffer();
  const x = parsePdf(buf);
  assert.deepEqual(x.errors, []);
  assert.equal(x.pages.length, 1);
  assert.match(x.pages[0].dict, /\/MediaBox \[0 0 612 792\]/);
  assert.equal(pageText(x.pages[0].content), 'Hello (world) \\ back');
  assert.equal(x.images.length, 1);
  assert.equal(inflateImage(x.images[0]).length, 2 * 2 * 3, 'RGB, three bytes a pixel');
  assert.ok(/\/BaseFont \/Helvetica /.test(buf.toString('latin1')) && /\/BaseFont \/Helvetica-Bold /.test(buf.toString('latin1')));
  assert.ok(buf.toString('latin1').endsWith('%%EOF\n'));
});

test('PNG with alpha is composited onto white (or the given background) as RGB', () => {
  const w = decodePng(tinyPng());
  assert.deepEqual([...w.rgb], [255, 0, 0, 0, 255, 0, 255, 255, 255, 127, 127, 127].map((v, i) => (i >= 9 ? Math.round((0 * 128 + 255 * 127) / 255) : v)));
  const n = decodePng(tinyPng(), [11, 19, 41]);
  assert.deepEqual([...n.rgb.subarray(6, 9)], [11, 19, 41], 'fully transparent pixel shows the background');
  assert.throws(() => decodePng(Buffer.from('nope')));
});

test('the embedded logo decodes, is square, and has no transparency left', () => {
  const l = decodePng(LOGO.png);
  assert.equal(l.width, l.height); assert.ok(l.width >= 120 && l.width <= 400);
  assert.equal(l.rgb.length, l.width * l.height * 3);
});

test('JPEG images are embedded with DCTDecode', () => {
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x10, 0x00, 0x20, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]);
  const doc = new PDF(); const im = doc.addImage(jpg); doc.addPage().image(im, 0, 0, 32, 16);
  const x = parsePdf(doc.toBuffer());
  assert.deepEqual(x.errors, []);
  assert.match(x.images[0].dict, /\/Width 32 \/Height 16 \/ColorSpace \/DeviceRGB \/BitsPerComponent 8 \/Filter \/DCTDecode/);
});

test('text: metrics, wrapping, WinAnsi, no overflow past the width', () => {
  assert.equal(textWidth('Hello', 10, false), (722 + 556 + 222 + 222 + 556) / 100);
  assert.ok(textWidth('Hello', 10, true) > textWidth('Hello', 10, false));
  const lines = wrapText('The quick brown fox jumps over the lazy dog and keeps running far away', 120, 10, false);
  assert.ok(lines.length >= 3 && lines.every((l) => textWidth(l, 10, false) <= 120.01));
  assert.equal(wrapText('a\nb', 100, 10).length, 2);
  assert.ok(wrapText('x'.repeat(200), 100, 10).every((l) => textWidth(l, 10) <= 100.01), 'a very long word is split');
  assert.deepEqual(toWinAnsi('é’—€漢'), [0xe9, 0x92, 0x97, 0x80, 63]);
  const doc = new PDF(); doc.addPage().text(10, 10, 'Café ’ok’');
  const x = parsePdf(doc.toBuffer()); assert.deepEqual(x.errors, []);
  assert.match(x.pages[0].content, /\(Caf\\351 \\222ok\\222\) Tj/);
});

test('multi-page documents keep correct offsets', () => {
  const doc = new PDF(); for (let i = 0; i < 5; i++) doc.addPage().text(10, 10, 'page ' + (i + 1));
  const x = parsePdf(doc.toBuffer());
  assert.deepEqual(x.errors, []); assert.equal(x.pages.length, 5);
  assert.deepEqual(x.pages.map((p) => pageText(p.content)), ['page 1', 'page 2', 'page 3', 'page 4', 'page 5']);
});

const DATA = { receipt_id: 'JDF-AAAAAAAA', receipt_date: 'November 13, 2026', date: 'November 12, 2026', amount: '$360.00', fund: 'K-9 explosive detection', frequency: 'One-time gift',
  payment_method: 'Visa ending 4242', dedication: 'In honor of Rivka Cohen', full_name: 'Dana Cohen', donor_email: 'dana@example.org', donor_phone: '(310) 555-0100',
  donor_address: '123 Sample Street, Los Angeles, CA 90035', goods_statement: S.NO_GOODS };

test('receipt PDF: one page, valid, every required fact and the legal block word for word', () => {
  const buf = R.buildReceiptPdf(DATA);
  const x = parsePdf(buf);
  assert.deepEqual(x.errors, []); assert.equal(x.pages.length, 1); assert.equal(x.images.length, 1);   // the shield only: no handwritten signature
  const t = allText(x);
  for (const s of ['OFFICIAL DONATION RECEIPT', 'JDF-AAAAAAAA', 'November 13, 2026', 'November 12, 2026', '$360.00', 'K-9 explosive detection', 'One-time gift', 'Visa ending 4242', 'In honor of Rivka Cohen',
    'Dana Cohen', 'dana@example.org', '(310) 555-0100', '123 Sample Street, Los Angeles, CA 90035',
    'JEWISH DEFENSE FEDERATION', 'Doing business as JDF and JDF Public Safety', 'EIN 42-2805708', 'PO Box 24036, Los Angeles, CA 90024',
    'No goods or services were provided in exchange for this contribution.', 'Leah Rosen', 'Donor Relations Coordinator', 'JDF Public Safety', '911 comes first'])
    assert.ok(t.includes(s), 'missing: ' + s);
  // wrapped legal text: compare with whitespace collapsed
  const flat = t.replace(/\s+/g, ' ');
  for (const s of ['501(c)(3)', '170(b)(1)(A)(vi)', 'No portion of your contribution is deductible to the extent that goods or services were received in return. This receipt is provided for your records to substantiate your charitable contribution as required by the IRS. Please keep it.'])
    assert.ok(flat.includes(s), 'missing: ' + s);
  assert.ok(!/[–—]/.test(buf.toString('latin1') + t), 'no dashes in the copy');
  assert.ok(!/â\u0080/.test(t));
});

test('receipt PDF: optional lines vanish, nothing says "undefined", a Founders gift shows item value and deductible amount', () => {
  const bare = allText(parsePdf(R.buildReceiptPdf({ receipt_id: 'JDF-1', amount: '$18.00', date: 'x', full_name: 'A B', donor_email: 'a@b.org', goods_statement: S.NO_GOODS })));
  for (const l of ['Phone', 'Mailing address', 'Dedication', 'Payment method', 'Estimated value of items', 'Deductible amount']) assert.ok(!bare.includes(l), l + ' should be gone');
  assert.ok(!/undefined|null|NaN/.test(bare));
  const g = S.goodsInfo({ amountCents: 360000, items: 'Numbered challenge coin, lapel pin and Founders Wall plaque', fmvCents: 4500 });
  const f = parsePdf(R.buildReceiptPdf(Object.assign({}, DATA, { amount: '$3,600.00', fund: 'Founders Club', goods_statement: g.statement, goods_value: g.goods_value, deductible_amount: g.deductible_amount })));
  assert.equal(f.pages.length, 1); assert.deepEqual(f.errors, []);
  const t = allText(f); const flat = t.replace(/\s+/g, ' ');
  assert.ok(t.includes('Estimated value of items') && t.includes('$45.00') && t.includes('$3,555.00'));
  assert.ok(flat.includes('estimated fair market value of $45.00') && !flat.includes('No goods or services were provided'));
  assert.ok(flat.includes('No portion of your contribution is deductible to the extent that goods or services were received'));
  const unk = allText(parsePdf(R.buildReceiptPdf(Object.assign({}, DATA, S.goodsInfo({ amountCents: 360000, items: 'Coin', fmvCents: null }), { goods_statement: S.goodsInfo({ amountCents: 360000, items: 'Coin', fmvCents: null }).statement })))).replace(/\s+/g, ' ');
  assert.ok(unk.includes('estimated fair market value to be confirmed'));
});

test('receipt PDF stays on ONE page with the longest realistic values, and long names wrap', () => {
  const long = Object.assign({}, DATA, { dedication: 'In memory of ' + 'A very long dedication name '.repeat(4), donor_address: '1234 A Very Long Street Name Apartment 5B, Los Angeles, CA 90035-1234 ' + 'x'.repeat(30), full_name: 'Alexandra Bartholomew Montgomery-Featherstonehaugh', tax_statement: 'The accountant approved this sentence about deductibility for the donor.' });
  const x = parsePdf(R.buildReceiptPdf(long));
  assert.equal(x.pages.length, 1); assert.deepEqual(x.errors, []);
  const ys = [...x.pages[0].content.matchAll(/ Td \(/g)].length; assert.ok(ys > 20);
  // nothing drawn below the footer line (y < 40 in PDF space = 752 from the top) except the footer's own two lines
  const lows = [...x.pages[0].content.matchAll(/ (\d+(?:\.\d+)?) (\d+(?:\.\d+)?) Td /g)].map((m) => Number(m[2])).filter((v) => v < 14);
  assert.equal(lows.length, 0, 'text runs off the bottom');
  const issuerBottom = x.pages[0].content.match(/([\d.]+) ([\d.]+) 330 ([\d.]+) re f/);
  assert.ok(issuerBottom && Number(issuerBottom[2]) > 44, 'the issuer panel clears the footer');
});

test('statement PDF: totals, a table, pages continue and stay valid with many gifts', () => {
  const rows = []; for (let m = 0; m < 70; m++) rows.push({ id: String(m).padStart(8, '0') + '-0000-4000-8000-000000000000', paid_at: '2026-' + String((m % 12) + 1).padStart(2, '0') + '-15T20:00:00Z', amount_cents: 5000 + m * 100, status: 'completed', fund: 'general', frequency: 'monthly' });
  const st = S.buildStatement(rows, { year: 2026, donor: { first_name: 'Dana', last_name: 'Cohen', email: 'dana@example.org' }, now: '2027-01-02T20:00:00Z' });
  const x = parsePdf(R.buildStatementPdf(st));
  assert.deepEqual(x.errors, []); assert.ok(x.pages.length >= 3);
  const t = allText(x);
  assert.ok(t.includes('ANNUAL GIVING STATEMENT 2026') && t.includes(st.data.total_amount) && t.includes('Total for 2026 (70 gifts)') && t.includes('Leah Rosen') && t.includes('JEWISH DEFENSE FEDERATION'));
  assert.equal((t.match(/JDF-00000000|JDF-000000\d\d/g) || []).length, 70, 'every gift is listed once');
  const none = parsePdf(R.buildStatementPdf(S.buildStatement([], { year: 2026, donor: { email: 'a@b.org' } })));
  assert.deepEqual(none.errors, []); assert.ok(allText(none).includes('No gifts were recorded for 2026.'));
});

test('download tokens: round trip, wrong secret, tampering, wrong length, no secret', () => {
  const id = '11111111-0000-4000-8000-0000000000ab';
  const t = R.receiptToken(id, 'secret-1');
  assert.match(t, /^d[A-Za-z0-9_-]{44}$/);
  assert.equal(R.parseReceiptToken(t, 'secret-1'), id);
  assert.equal(R.parseReceiptToken(t, 'secret-2'), null);
  const other = R.receiptToken('11111111-0000-4000-8000-0000000000ac', 'secret-1');
  assert.equal(R.parseReceiptToken(t.slice(0, 23) + other.slice(23), 'secret-1'), null, 'mac of another id does not work');
  assert.equal(R.parseReceiptToken(other.slice(0, 23) + t.slice(23), 'secret-1'), null);
  for (const bad of ['', 'd', t.slice(0, 40), t + 'a', 'x' + t.slice(1), t.replace(/.$/, t.endsWith('A') ? 'B' : 'A')]) assert.equal(R.parseReceiptToken(bad, 'secret-1'), null);
  assert.equal(R.receiptToken('not-a-uuid', 'k'), '');
  assert.equal(R.receiptToken(id, ''), '');
  const keep = { ...process.env }; delete process.env.RECEIPT_LINK_SECRET; delete process.env.SUPABASE_SERVICE_ROLE_KEY; delete process.env.SUPABASE_SECRET_KEY;
  assert.equal(R.downloadUrl(id), ''); Object.assign(process.env, keep);
  process.env.SITE_URL = 'https://example.org/'; assert.equal(R.downloadUrl(id, 'k'), 'https://example.org/api/receipt?t=' + R.receiptToken(id, 'k')); delete process.env.SITE_URL;
  assert.equal(R.receiptFileName('JDF-AB12CD34'), 'JDF-receipt-AB12CD34.pdf');
  assert.equal(R.receiptFileName('../../x"'), 'JDF-receipt-x.pdf');
});

test('external parsers, when this machine has them (qpdf --check, pdftotext, macOS CoreGraphics via sips)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jdf-pdf-'));
  try {
    const f = path.join(dir, 'receipt.pdf'); fs.writeFileSync(f, R.buildReceiptPdf(DATA));
    const have = (cmd) => spawnSync('which', [cmd]).status === 0;
    if (have('qpdf')) assert.equal(spawnSync('qpdf', ['--check', f]).status, 0, 'qpdf --check');
    if (have('pdftotext')) assert.match(spawnSync('pdftotext', [f, '-']).stdout.toString(), /OFFICIAL DONATION RECEIPT/);
    if (process.platform === 'darwin' && have('sips')) {
      const png = path.join(dir, 'r.png'); const r = spawnSync('sips', ['-s', 'format', 'png', f, '--out', png], { env: { ...process.env, CG_PDF_VERBOSE: '1' } });
      assert.equal(r.status, 0); assert.ok(fs.statSync(png).size > 10000, 'CoreGraphics rendered the page');
      assert.ok(!/unexpected|error|invalid/i.test(r.stderr.toString() + r.stdout.toString()), 'CoreGraphics logged no complaint: ' + r.stderr.toString());
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
