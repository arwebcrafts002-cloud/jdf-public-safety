// Lane J: render every email template with the sample data from tests/b/email.test.mjs (and the founder receipt
// variant from tests/f/) and save a 600 px wide, 2x, full-height PNG of each.
//
//   node tests/j/shots.mjs                       -> docs/lanes/email-shots/<name>.png (light mode, the committed set)
//   node tests/j/shots.mjs --dark --out <dir>    -> same, with prefers-color-scheme: dark (Apple Mail, iOS)
//   node tests/j/shots.mjs --width 375 --out <dir> --only donation-receipt,newsletter-confirm
//
// Images under https://www.lajdf.com/images/ are swapped for the local files in images/ so the shield shows
// without the network. Nothing is sent; the rendered HTML goes to a temp folder that is removed afterwards.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launch } from './cdp.mjs';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i > 0 ? process.argv[i + 1] : d; };
const OUT = path.resolve(root, arg('out', 'docs/lanes/email-shots'));
const WIDTH = Number(arg('width', 600));
const DARK = process.argv.includes('--dark');
const ONLY = arg('only', '') ? arg('only').split(',') : null;

// The sample object is read out of tests/b/email.test.mjs so the screenshots always use the same data as the tests.
const bsrc = fs.readFileSync(path.join(root, 'tests/b/email.test.mjs'), 'utf8');
const m = /const SAMPLE = (\{[\s\S]*?\n\});/.exec(bsrc);
if (!m) throw new Error('SAMPLE not found in tests/b/email.test.mjs');
const SAMPLE = new Function('return ' + m[1])();

process.env.SITE_URL = 'https://www.lajdf.com';
for (const k of ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_SECRET_KEY', 'MAILING_ADDRESS']) delete process.env[k];
const E = require('../../api/_lib/email.js');
const S = require('../../api/_lib/statement.js');
const T = require('../../api/_lib/templates.js');

// The annual statement carries a gift table in body_html, built by statement.js. Use the same fixture as tests/f.
const st = S.buildStatement([
  { id: 'a1111111-x', paid_at: '2026-02-01T20:00:00Z', amount_cents: 18000, status: 'completed', fund: 'k9', frequency: 'once' },
  { id: 'b2222222-x', paid_at: '2026-03-01T20:00:00Z', amount_cents: 3600, status: 'completed', fund: 'general', frequency: 'monthly' },
  { id: 'f7777777-x', paid_at: '2026-06-01T20:00:00Z', amount_cents: 360000, status: 'completed', fund: 'founders', frequency: 'once', tier: 'founder', merch_opt_out: false },
], { year: 2026, now: '2027-01-15T18:00:00Z', donor: { first_name: 'Dana', last_name: 'Cohen', email: 'dana@example.org', address: '123 Example St, Los Angeles, CA 90035' }, levels: { founder: { items: 'Numbered challenge coin and lapel pin', fmv_cents: 4500 } }, funds: { k9: 'K-9 explosive detection', founders: 'Founders Club' } });

// The founder receipt from tests/f: a $3,600 gift with thank-you items whose value is known.
const fSample = {
  first_name: 'Dana', full_name: 'Dana Cohen', donor_email: 'dana@example.org', donor_phone: '(310) 555-0100', donor_address: '123 Example St, Los Angeles, CA 90035',
  amount: '$180.00', date: 'November 10, 2026', receipt_date: 'November 10, 2026', receipt_id: 'JDF-4F2A91C7', frequency: 'One-time gift', payment_method: 'Visa ending 4242',
  fund: 'K-9 explosive detection', dedication: 'In honor of our grandparents', recognition: 'Listed as Dana Cohen', next_charge_date: 'December 10, 2026',
  goods_statement: S.NO_GOODS, goods_value: '', deductible_amount: '', signer_name: S.SIGNER.name, signer_title: S.SIGNER.title,
  tax_statement: '', manage_url: 'mailto:info@lajdf.com',
};
const goods = S.goodsInfo({ amountCents: 360000, items: 'Numbered challenge coin and lapel pin', fmvCents: 4500 });
const FOUNDER = { ...fSample, amount: '$3,600.00', fund: 'Founders Club', ...goods, goods_statement: goods.statement };

const jobs = [];
for (const name of Object.keys(T.templates).sort()) {
  let data = Object.assign({ body_html: E.markdownToHtml('Hello **there**.') }, SAMPLE);
  if (name === 'annual-giving-statement') data = Object.assign({}, SAMPLE, st.data);
  if (name === 'merch-order-confirmation') data.body_html = require('../../api/_lib/merch.js').itemsHtml([{ name: 'Supporter hat', size: null, qty: 1, unit_cents: 3000 }, { name: 'Supporter shirt', size: 'L', qty: 2, unit_cents: 2000 }]);   // sample items and prices
  jobs.push({ file: name, template: name, data });
}
jobs.push({ file: 'donation-receipt-founder', template: 'donation-receipt', data: FOUNDER });

const localImages = pathToFileURL(path.join(root, 'images')).href + '/';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jdf-shots-'));
const b = await launch();
let n = 0;
try {
  for (const j of jobs) {
    if (ONLY && !ONLY.includes(j.file)) continue;
    const r = await E.renderTemplate(j.template, j.data, { overrides: {} });
    const html = r.html.split('https://www.lajdf.com/images/').join(localImages);
    const f = path.join(tmp, j.file + '.html');
    fs.writeFileSync(f, html);
    const size = await b.shot(pathToFileURL(f).href, path.join(OUT, j.file + '.png'), { width: WIDTH, scale: 2, dark: DARK });
    console.log(j.file.padEnd(34) + WIDTH + ' x ' + size.height + (DARK ? ' (dark)' : ''));
    n++;
  }
} finally {
  await b.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(n + ' screenshots in ' + path.relative(root, OUT));
