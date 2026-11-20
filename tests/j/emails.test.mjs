// Lane J: the email redesign. Locks in what must not change (subjects, merge tags, optional rows, legal lines)
// and the design rules (original shield only, email-safe markup, one action, dark mode, no stat boxes).
// Run: node --test tests/j/emails.test.mjs        (plain node, no network, no dependencies, sends nothing)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const E = require('../../api/_lib/email.js');
const T = require('../../api/_lib/templates.js');
const src = (n) => fs.readFileSync(path.join(root, 'emails', n + '.html'), 'utf8');
const NAMES = fs.readdirSync(path.join(root, 'emails')).filter((f) => f.endsWith('.html')).map((f) => f.slice(0, -5)).sort();
const BADGE = /^https:\/\/www\.lajdf\.com\/images\/(email|icon)-shield\.png$/;   // tools/email-catalog.mjs LOGO: the original shield made small (168x227), or the flat one (square)
const DASH = new RegExp('[' + String.fromCharCode(0x2013, 0x2014) + ']');

// Subject and merge tags of every template before the redesign (commit 75544ca). Content stays; only the look changes.
const FROZEN = {
  'annual-giving-statement': { subject: 'Your {{year}} giving statement from JDF Public Safety', tags: ['body_html', 'deductible_total', 'donor_address', 'donor_email', 'first_name', 'full_name', 'gift_count', 'goods_note', 'goods_total', 'mailing_address', 'signer_name', 'signer_title', 'statement_date', 'tax_statement', 'total_amount', 'year'] },
  'campaign-sponsor-a-patrol-day': { subject: 'Sponsor a day of patrol before the High Holidays', tags: ['body_html', 'donate_url', 'first_name', 'mailing_address', 'phase1_percent', 'phase1_raised', 'preferences_url', 'signer_name', 'signer_title', 'unsubscribe_url'] },
  'donation-receipt': { subject: 'Official donation receipt {{receipt_id}} from JDF Public Safety', tags: ['account_cta', 'amount', 'date', 'dedication', 'fee_note', 'first_name', 'frequency', 'fund', 'mailing_address', 'manage_url', 'receipt_id', 'receipt_url', 'signer_name', 'signer_title', 'tax_statement'] },
  'internal-staff-notification': { subject: '[JDF] New {{event_type}}: {{summary}}', tags: ['admin_url', 'amount', 'anonymous', 'category', 'contact_email', 'contact_name', 'contact_phone', 'dedication', 'details', 'event_type', 'frequency', 'location', 'mailing_address', 'receipt_id', 'session_name', 'sms_consent', 'source_page', 'submitted_at', 'summary'] },
  'founders-welcome': { subject: 'Welcome, Founder No. {{founder_number}}', tags: ['first_name', 'founder_number', 'mailing_address', 'signer_name', 'signer_title'] },
  'member-approved': { subject: 'You&#x27;re approved, {{first_name}}', tags: ['first_name', 'mailing_address', 'schedule_url', 'signer_name', 'signer_title'] },
  'monthly-donor-welcome': { subject: 'Your monthly gift is set up. Thank you, {{first_name}}.', tags: ['amount', 'date', 'first_name', 'fund', 'goods_statement', 'mailing_address', 'manage_url', 'next_charge_date', 'payment_method', 'receipt_id', 'recognition', 'signer_name', 'signer_title', 'tax_statement'] },
  'monthly-safety-briefing': { subject: '{{month}} safety briefing from JDF Public Safety', tags: ['body_html', 'briefing_intro', 'coverage_note', 'donate_url', 'hotline_calls', 'k9_sweeps', 'mailing_address', 'month', 'patrol_hours', 'phase1_percent', 'phase1_raised', 'preferences_url', 'signer_name', 'signer_title', 'training_audience', 'training_date', 'training_location', 'training_title', 'training_url', 'unsubscribe_url'] },
  'newsletter-confirm': { subject: 'Please confirm your email for JDF Public Safety', tags: ['confirm_url', 'first_name', 'mailing_address'] },
  'newsletter-welcome': { subject: 'You&#x27;re on the list. Here is what JDF does.', tags: ['first_name', 'mailing_address', 'preferences_url', 'signer_name', 'signer_title', 'site_url', 'training_url', 'unsubscribe_url'] },
  'report-concern-confirmation': { subject: 'We received your report ({{reference_id}})', tags: ['category', 'first_name', 'location', 'mailing_address', 'reference_id', 'reporter_visibility', 'signer_name', 'signer_title', 'submitted_at'] },
  'training-reminder': { subject: 'Class reminder and location: {{session_name}}', tags: ['arrival_notes', 'cancel_url', 'first_name', 'hours_before', 'mailing_address', 'reference_id', 'schedule_url', 'session_date', 'session_length', 'session_location', 'session_name', 'session_time', 'session_type', 'signer_name', 'signer_title'] },
  'training-session-cancelled': { subject: 'Class cancelled: {{session_name}}', tags: ['first_name', 'mailing_address', 'reason', 'reference_id', 'schedule_url', 'session_date', 'session_name', 'session_time', 'session_type', 'signer_name', 'signer_title'] },
  'training-session-changed': { subject: 'Class update: {{session_name}}', tags: ['cancel_url', 'changes', 'first_name', 'mailing_address', 'reference_id', 'schedule_url', 'seat_status', 'session_date', 'session_length', 'session_name', 'session_time', 'session_type', 'signer_name', 'signer_title'] },
  'training-signup-confirmation': { subject: 'You&#x27;re signed up: {{session_name}}', tags: ['area', 'arrival_notes', 'calendar_url', 'cancel_url', 'first_name', 'mailing_address', 'party_size', 'reference_id', 'schedule_url', 'session_date', 'session_length', 'session_location', 'session_name', 'session_time', 'session_type', 'signer_name', 'signer_title', 'signup_type'] },
  'training-waitlist': { subject: 'You&#x27;re on the waitlist: {{session_name}}', tags: ['cancel_url', 'first_name', 'mailing_address', 'reference_id', 'schedule_url', 'session_date', 'session_length', 'session_name', 'session_time', 'session_type', 'signer_name', 'signer_title'] },
  'year-end-impact': { subject: 'What your support did this year', tags: ['body_html', 'donate_url', 'first_name', 'last_gift_date', 'mailing_address', 'phase1_percent', 'phase1_raised', 'preferences_url', 'signer_name', 'signer_title', 'unsubscribe_url', 'year', 'year_added_days', 'year_k9_sweeps', 'year_patrol_hours'] },
};
const THANKS_TAGS = ['amount', 'date', 'first_name', 'fund', 'mailing_address', 'manage_url', 'next_charge_date', 'receipt_id', 'receipt_url', 'signer_name', 'signer_title', 'tax_statement'];   // lane V: the long legal block moved into the PDF
const THANKS_SUBJECTS = {
  '02': 'Hours on the street, every month.', '03': 'Someone who knows the neighborhood picks up.', '04': 'A more prepared community.',
  '05': 'Teams that check before people arrive.', '06': 'The friendly face on the sidewalk.', '07': 'The streets in between.',
  '08': 'Before anything happens.', '09': 'Coverage that follows the calendar.', '10': 'Funded together, protecting everyone.',
  '11': 'Trained to help until help arrives.', '12': 'One neighborhood, done properly.',
};
// Lane preorder: the merch pre-order confirmation (an order confirmation, not a receipt).
FROZEN['merch-order-confirmation'] = { subject: 'Your JDF merch pre-order {{order_ref}}', tags: ['body_html', 'delivery', 'delivery_line', 'first_name', 'mailing_address', 'order_date', 'order_ref', 'ship_to', 'shipping', 'signer_name', 'signer_title', 'subtotal', 'tax', 'total'] };   // lane campaign2: delivery, delivery_line (pickup)
// Lane match2: confirm linking a second email to a member's giving.
FROZEN['link-email-confirm'] = { subject: 'Confirm linking this email to a JDF account', tags: ['confirm_url', 'mailing_address', 'member_hint'] };
// Lane campaign: the ambassador's "a gift through your link" email.
FROZEN['ambassador-new-gift'] = { subject: '{{donor_name}} just gave {{gift_amount}} through your link', tags: ['account_url', 'campaign_line', 'donor_name', 'first_name', 'gift_amount', 'gift_count', 'gift_type', 'goal', 'mailing_address', 'page_url', 'raised', 'signer_name', 'signer_title'] };
FROZEN['ambassador-invite-staff'] = { subject: "You're invited to be a JDF Public Safety ambassador", tags: ['first_name', 'goal', 'join_url', 'mailing_address', 'note', 'optout_url', 'reason_line', 'signer_name', 'signer_title'] };
FROZEN['ambassador-invite-member'] = { subject: '{{inviter_first}} invited you to be a JDF Public Safety ambassador', tags: ['first_name', 'goal', 'inviter_first', 'join_url', 'mailing_address', 'note', 'optout_url', 'reason_line', 'signer_name', 'signer_title'] };
for (const [n, s] of Object.entries(THANKS_SUBJECTS)) FROZEN['monthly-thanks-' + n] = { subject: s + ' Thank you, {{first_name}}.', tags: THANKS_TAGS };

const RECEIPTS = ['donation-receipt', 'monthly-donor-welcome', 'annual-giving-statement', ...Object.keys(THANKS_SUBJECTS).map((n) => 'monthly-thanks-' + n)];
const firstRow = (html, at) => html.slice(at, html.indexOf('</tr>', at) + 5); // what dropEmptyRows sees as "the row"
const all = (re, s) => [...s.matchAll(re)];

test('29 templates, built into templates.js, with the same subjects and merge tags as before', () => {
  assert.deepEqual(NAMES, Object.keys(FROZEN).sort());
  for (const n of NAMES) {
    const h = src(n);
    assert.equal(T.templates[n].html, h.replace(/\r\n/g, '\n'), n + ': run node tools/build-templates.mjs');
    assert.equal(/<title>([\s\S]*?)<\/title>/.exec(h)[1], FROZEN[n].subject, n + ': subject');
    assert.deepEqual(E.tagsOf(h), FROZEN[n].tags, n + ': merge tags');
  }
});

test('logo: the new JDF shield only, never squashed, with alt text', () => {
  for (const n of NAMES) {
    const h = src(n);
    const imgs = all(/<img\b[^>]*>/g, h).map((m) => m[0]).filter((t) => !/signature-david\.png/.test(t));   // plus the signer's signature where there is one
    assert.equal(imgs.length, 1, n + ': one image, the shield');
    const img = imgs[0];
    const srcUrl = / src="([^"]+)"/.exec(img)[1];
    assert.match(srcUrl, BADGE, n + ': shield url');
    const w = Number(/ width="(\d+)"/.exec(img)[1]), ht = Number(/ height="(\d+)"/.exec(img)[1]);
    const ratio = /email-shield/.test(srcUrl) ? 227 / 168 : 1;
    assert.ok(Math.abs(ht - w * ratio) < 1, n + ': ' + w + 'x' + ht + ' keeps the shape of the image file, never squashed');
    assert.match(img, /style="[^"]*height:auto/, n + ': height:auto so clients keep the exact ratio');
    assert.match(img, /alt="JDF Public Safety shield"/, n + ': alt text');
    assert.ok(!/images\/logo|logo\.png|jdf-email-header|jdf-official-badge/.test(h), n + ': no rejected draft or old logos');
  }
});

test('email-safe markup: tables and inline styles, 600 px, no external CSS or scripts, preheader, Outlook and dark mode', () => {
  for (const n of NAMES) {
    const h = src(n);
    assert.ok(!/<link\b|<script\b|@import|@font-face|url\(/i.test(h), n + ': nothing external');
    assert.ok(!/display:\s*(flex|grid)|position:\s*(absolute|fixed)|float:/i.test(h), n + ': no layout CSS that mail clients drop');
    assert.match(h, /<table role="presentation" class="wrap sh" width="600"/, n + ': 600 px sheet');
    assert.match(h, /<body[^>]*>\n<div style="display:none;[^"]*mso-hide:all;">[^<]{20,}/, n + ': preheader right after <body>');
    assert.match(h, /<meta name="color-scheme" content="light dark">/, n + ': color-scheme');
    assert.match(h, /@media \(prefers-color-scheme:dark\)\{/, n + ': dark mode styles');
    assert.match(h, /<!--\[if mso\]>/, n + ': Outlook conditionals');
    for (const m of all(/font-family:([^;"]+)/g, h)) assert.match(m[1], /sans-serif|inherit/, n + ': font stack has a fallback: ' + m[1]);
    assert.ok(!DASH.test(h), n + ': no en or em dash');
    assert.ok(!/&bull;/.test(h), n + ': bullets as &#8226; (the text converter does not decode &bull;)');
  }
});

test('one clear action: at most one button per email, and it is bulletproof', () => {
  for (const n of NAMES) {
    const h = src(n);
    const btns = all(/<td class="btn"[^>]*>/g, h);
    assert.ok(btns.length <= 1, n + ': ' + btns.length + ' buttons');
    for (const b of btns) assert.match(b[0], /bgcolor="#e59a0e"[^>]*mso-padding-alt/, n + ': cell carries colour and Outlook padding');
  }
});

test('what looked cheap is gone: no stat boxes, no dashed or rounded grey boxes, no navy footer', () => {
  for (const n of NAMES) {
    const h = src(n);
    assert.ok(!/width="33%"/.test(h), n + ': no three-up stat boxes');
    assert.ok(!/dashed/.test(h), n + ': no dashed boxes');
    assert.ok(!/border:1px solid #e2e8f0;border-radius/.test(h), n + ': no default grey rounded boxes');
    const foot = h.slice(h.lastIndexOf('<table role="presentation" class="wrap" width="600"'));
    assert.ok(!/bgcolor="#0b1329"/.test(foot), n + ': footer sits quietly on the canvas');
    assert.match(foot, /911 comes first\. JDF coordinates with LAPD and never replaces it\./, n + ': 911 line in the footer');
    assert.match(foot, /\{\{mailing_address\}\}/, n + ': postal address in the footer');
  }
});

test('optional rows keep the shape the email library drops (dropEmptyRows)', () => {
  for (const n of NAMES) {
    const h = src(n).replace(/\r\n/g, '\n');
    for (const m of all(/<tr data-optional="1">/g, h)) {
      const row = firstRow(h, m.index);
      assert.match(row, /^<tr data-optional="1"><td class="px"/, n + ': optional row starts with <td class="px"');
      assert.ok(!/<table/.test(row) && /\{\{\w+\}\}/.test(row), n + ': optional row has a tag and no nested table');
    }
    for (const m of all(/<tr><td width="38%"/g, h)) assert.ok(!/<table/.test(firstRow(h, m.index)), n + ': key/value row has no nested table');
    // a non-optional <tr><td class="px"> would swallow the first key/value row after it
    assert.ok(!/<tr><td class="px"/.test(h), n + ': gutters use class="gut", not "px"');
  }
});

test('rendered with every optional value empty, rows drop cleanly and the markup stays balanced', async () => {
  const required = { first_name: 'A', amount: '$1.00', date: 'd', receipt_id: 'JDF-1', full_name: 'A B', goods_statement: 'g', frequency: 'One-time', event_type: 'donation', summary: 's', contact_name: 'c', submitted_at: 't', reference_id: 'R-1', session_name: 'S', session_date: 'D', session_time: 'T', year: '2026', total_amount: '$1.00', gift_count: '1', statement_date: 'x', changes: 'c', seat_status: 's', confirm_url: 'https://x.org/c' };
  const count = (s, re) => (s.match(re) || []).length;
  for (const n of NAMES) {
    const r = await E.renderTemplate(n, required, { overrides: {} });
    for (const t of ['table', 'tr', 'td']) assert.equal(count(r.html, new RegExp('<' + t + '\\b', 'g')), count(r.html, new RegExp('</' + t + '>', 'g')), n + ': <' + t + '> balanced');
    assert.ok(!/data-optional/.test(r.html), n + ': empty optional rows are gone');
    assert.ok(!/\{\{/.test(r.html), n + ': no unfilled tag');
    assert.ok(!/&(bull|nbsp|#\d+);/.test(r.text), n + ': plain text has no leftover entities');
  }
});

test('receipts read as official documents: the legal block word for word where it lives (PDF for gifts, email for statements)', async () => {
  // Lane V: the donation receipt and the monthly thank-yous are SHORT emails with the official receipt attached as a PDF.
  // The full legal block is checked word for word in tests/v (the PDF text). The statement and the welcome keep it in the email.
  const SHORT = ['donation-receipt', ...Object.keys(THANKS_SUBJECTS).map((n) => 'monthly-thanks-' + n)];
  for (const n of RECEIPTS.filter((x) => !SHORT.includes(x))) {
    const h = src(n);
    for (const s of ['JEWISH DEFENSE FEDERATION', 'Doing business as JDF and JDF Public Safety', 'EIN <strong', '42-2805708', 'PO Box 24036, Los Angeles, CA 90024',
      'Section 501(c)(3)', 'of the Internal Revenue Code and a public charity under', '170(b)(1)(A)(vi)', 'Contributions are deductible under Section 170. Exemption effective May 21, 2026.',
      '{{signer_name}}', '{{signer_title}}, JDF Public Safety', '{{tax_statement}}'])
      assert.ok(h.includes(s), n + ': ' + s);
  }
  for (const n of RECEIPTS.filter((x) => !SHORT.includes(x) && x !== 'annual-giving-statement')) assert.ok(src(n).includes('{{goods_statement}}'), n + ': goods statement');
  for (const n of RECEIPTS.filter((x) => x !== 'monthly-donor-welcome' && !SHORT.includes(x)))
    assert.ok(src(n).includes('No portion of your contribution is deductible to the extent that goods or services were received in return. This receipt is provided for your records to substantiate your charitable contribution as required by the IRS. Please keep it.'), n + ': IRS line');
  for (const n of SHORT) {
    const h = src(n);
    assert.ok(h.includes('is attached to this email as a PDF') || /receipt is attached/i.test(h), n + ': says the receipt is attached');
    assert.ok(h.includes('href="{{receipt_url}}"') && h.includes('>Download your receipt<'), n + ': download button');
    assert.ok(h.includes('is a 501(c)(3) nonprofit, EIN 42-2805708. Keep the PDF for your tax records.'), n + ': one short tax line');
    assert.ok(h.includes('{{tax_statement}}') && h.includes('{{receipt_id}}') && h.includes('{{amount}}') && h.includes('{{date}}') && h.includes('{{fund}}'), n + ': amount, date, fund, receipt number');
    assert.ok(h.includes('911 comes first. JDF coordinates with LAPD and never replaces it.'), n + ': 911 line');
    assert.ok(!h.includes('JEWISH DEFENSE FEDERATION') && !h.includes('{{goods_statement}}') && !h.includes('substantiate'), n + ': the legal block is in the PDF, not the email');
    assert.ok(src(n).length < 40000, n + ': short');
  }
  const r = src('donation-receipt');
  assert.ok(r.indexOf('Official donation receipt') < r.indexOf('<h1') && r.indexOf('Receipt No. {{receipt_id}}') < r.indexOf('<h1'), 'receipt opens as a document: title and number first');
  assert.ok(r.includes('Thank you, {{first_name}}.'), 'receipt thank-you line');
});

test('911 comes first on the report confirmation', () => {
  const h = src('report-concern-confirmation');
  const i911 = h.indexOf('Emergency or crime in progress? Call 911 first.');
  assert.ok(i911 > 0 && i911 < h.indexOf('<h1') && i911 < h.indexOf('Report received'), '911 notice is the first thing under the masthead');
  assert.ok(/If anyone is in danger right now, call 911 first/.test(h), 'and in the preview line');
});

test('a deliverable screenshot exists for every template, 600 px at 2x', () => {
  const dir = path.join(root, 'docs', 'lanes', 'email-shots');
  for (const n of [...NAMES, 'donation-receipt-founder']) {
    const f = path.join(dir, n + '.png');
    assert.ok(fs.existsSync(f), n + '.png missing (node tests/j/shots.mjs)');
    const b = fs.readFileSync(f);
    assert.equal(b.readUInt32BE(16), 1200, n + '.png is 1200 px wide (600 at 2x)');
    assert.ok(b.readUInt32BE(20) > 1000, n + '.png is full height');
  }
});
