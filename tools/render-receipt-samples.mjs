// Renders sample receipts and a statement into docs/lanes/receipt-samples/ (fake donor, fake ids).
// usage: node tools/render-receipt-samples.mjs   then, on a Mac: sips -s format png <file>.pdf --out <file>.png
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const R = require('../api/_lib/receipt-pdf.js');
const S = require('../api/_lib/statement.js');
const out = path.join(root, 'docs', 'lanes', 'receipt-samples');
fs.mkdirSync(out, { recursive: true });

const base = { receipt_date: 'November 13, 2026', payment_method: 'Visa ending 4242', full_name: 'Dana Cohen (SAMPLE)', donor_email: 'dana@example.org', donor_phone: '(310) 555-0100',
  donor_address: '123 Sample Street, Los Angeles, CA 90035', fund: 'Where it is needed most', dedication: '' };
const normal = Object.assign({}, base, { receipt_id: 'JDF-AAAAAAAA', date: 'November 12, 2026', amount: '$360.00', frequency: 'One-time gift', dedication: 'In honor of Rivka Cohen',
  goods_statement: S.NO_GOODS });
const goods = S.goodsInfo({ amountCents: 360000, items: 'Numbered challenge coin, lapel pin and Founders Wall plaque', fmvCents: 18000 });
const founder = Object.assign({}, base, { receipt_id: 'JDF-BBBBBBBB', date: 'November 12, 2026', amount: '$3,600.00', frequency: 'One-time gift', fund: 'Founders Club',
  goods_statement: goods.statement, goods_value: goods.goods_value, deductible_amount: goods.deductible_amount });
fs.writeFileSync(path.join(out, 'receipt-normal-gift.pdf'), R.buildReceiptPdf(normal));
fs.writeFileSync(path.join(out, 'receipt-founders-gift.pdf'), R.buildReceiptPdf(founder));

const rows = [];
for (let m = 1; m <= 12; m++) rows.push({ id: (0x4f2a9100 + m * 7919).toString(16) + '-0000-4000-8000-000000000000', paid_at: '2026-' + String(m).padStart(2, '0') + '-15T20:00:00Z', amount_cents: 5000, status: 'completed', fund: 'general', frequency: 'monthly' });
rows.push({ id: 'aaaaaaaa-0000-4000-8000-000000000001', paid_at: '2026-11-12T20:00:00Z', amount_cents: 36000, status: 'completed', fund: 'k9', frequency: 'once' });
const st = S.buildStatement(rows, { year: 2026, donor: { first_name: 'Dana', last_name: 'Cohen (SAMPLE)', email: 'dana@example.org' }, funds: { general: 'Where it is needed most', k9: 'K-9 explosive detection' }, now: '2026-12-31T20:00:00Z' });
fs.writeFileSync(path.join(out, 'statement-2026.pdf'), R.buildStatementPdf(st));
console.log('rendered to', out);
