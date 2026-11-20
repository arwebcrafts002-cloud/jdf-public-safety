// Offline tests for lane B. Run: node tests/b/email.test.mjs   (no network, no dependencies)
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { install, mockRes, env } from './fake.mjs';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
let pass = 0, fail = 0;
const ok = (c, name) => { if (c) pass++; else { fail++; console.log('FAIL: ' + name); } };
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name + ' (got ' + JSON.stringify(a) + ')');

const SAMPLE = {
  member_hint: 's***@example.org',   // lane match2: link-email-confirm
  order_ref: 'M-4F2A91C7', order_date: 'November 19, 2026', subtotal: '$70.00', shipping: '$6.00', tax: '', total: '$76.00', ship_to: 'Sample Buyer, 123 Example Street, Los Angeles, CA 90035', delivery: 'Ship to me', delivery_line: 'We will ship them once they are made.',   // merch pre-order confirmation (sample prices)
  receipt_url: 'https://www.lajdf.com/api/receipt?t=dSAMPLE',
  donor_name: 'Sample', gift_amount: '$180', gift_type: 'a gift', raised: '$1,260', gift_count: '7', goal: '$5,000', campaign_line: 'Together, the year-end campaign has raised $000,000 of $250,000.', page_url: 'https://www.lajdf.com/give?a=sample-ambassador', account_url: 'https://www.lajdf.com/account.html#ambassador',   // ambassador gift email (sample figures)
  inviter_first: 'Dana', note: 'You would be great at this.', reason_line: 'You got this email because Dana invited you.', join_url: 'https://www.lajdf.com/ambassador-join?t=sample', optout_url: 'https://www.lajdf.com/api/ambassadors?optout=sample',   // lane invite: the two ambassador invitation emails
  tax_statement: 'Sample tax statement.',
  fee_note: 'Includes $0.88 to cover processing',
  first_name: 'Sarah', amount: '$180.00', date: 'November 10, 2026', receipt_id: 'JDF-2026-000123', frequency: 'One-time', payment_method: 'Visa ending 4242',
  dedication: 'In honor of our grandparents', recognition: 'Anonymous, as you asked', display_name: 'Sarah L.', next_charge_date: 'December 10, 2026',
  phase1_percent: '50', phase1_raised: '$140,000', month: 'November', year: '2026', reference_id: 'RPT-2026-0457', submitted_at: 'Nov 10, 2026, 9:42 PM',
  category: 'Suspicious vehicle', location: 'Pico Blvd near Robertson', reporter_visibility: 'Named', signup_type: 'Training', session_name: 'Self-defense for women, level 1',
  session_date: 'Sunday, December 6', session_time: '10:00 AM', session_location: '[Location sent to confirmed participants]', party_size: '1', event_type: 'donation',
  summary: '$180.00 one-time gift', contact_name: 'Sarah L.', contact_email: 'sarah@example.com', contact_phone: '(310) 555-0100', sms_consent: 'No', anonymous: 'Yes',
  source_page: '/donate', details: 'n/a', last_gift_date: 'December 14, 2025', training_title: 'Situational awareness workshop', training_date: 'Sunday, December 6, 10:00 AM',
  training_location: '[Location sent to confirmed participants]', training_audience: 'Adults, all levels', patrol_hours: '1,200', k9_sweeps: '90', hotline_calls: '40',
  coverage_note: 'Holiday coverage is on.', briefing_intro: 'Here is the month.', year_patrol_hours: '12,000', year_k9_sweeps: '900', year_added_days: '30',
  admin_url: 'https://www.lajdf.com/admin', manage_url: 'https://www.lajdf.com/account', calendar_url: 'https://www.lajdf.com/cal', cancel_url: 'https://www.lajdf.com/cancel',
  receipt_date: 'November 10, 2026', full_name: 'Sarah Levi', donor_email: 'sarah@example.com', donor_phone: '(310) 555-0100', donor_address: '123 Example St, Los Angeles, CA 90035',
  fund: 'Patrol hours on the street', goods_statement: 'No goods or services were provided in exchange for this contribution.', goods_value: '$45.00', deductible_amount: '$135.00',
  signer_name: 'Leah Rosen', signer_title: 'Founder', year: '2025', statement_date: 'January 15, 2026', gift_count: '3', total_amount: '$540.00', goods_total: '$45.00',
  deductible_total: '$495.00', goods_note: 'Some gifts included thank-you items.',
  confirm_url: 'https://www.lajdf.com/api/email-confirm?t=abc', unsubscribe_url: 'https://www.lajdf.com/api/email-unsubscribe?t=abc', preferences_url: 'https://www.lajdf.com/api/email-unsubscribe?t=abc',
  // training emails (lane C tags; lane H templates)
  session_type: 'Self-defense for women', session_length: '2 hours', area: 'Pico-Robertson', schedule_url: 'https://www.lajdf.com/trainings.html',
  arrival_notes: 'Use the side door. Sample notes only.', hours_before: '48', seat_status: 'Your seat is still confirmed.',
  founder_number: '7',
  account_cta: 'Create your account to view and manage your gifts',
  changes: 'New date and time: Sunday, December 13, 2026 at 10:00 AM (Pacific).\nNew length: 2 hours.', reason: 'The instructor is unwell.',
};

const NOUNSUB = Object.assign({}, SAMPLE); delete NOUNSUB.unsubscribe_url; delete NOUNSUB.preferences_url;
env();
const fake = install();
const E = require('../../api/_lib/email.js');
const T = require('../../api/_lib/templates.js');

/* ---- 1. templates: ship in the module, match emails/, render clean ---- */
const files = fs.readdirSync(path.join(root, 'emails')).filter((f) => f.endsWith('.html')).map((f) => f.slice(0, -5)).sort();
eq(Object.keys(T.templates).sort(), files, 'templates.js has every emails/*.html');
for (const n of files) ok(fs.readFileSync(path.join(root, 'emails', n + '.html'), 'utf8') === T.templates[n].html, 'templates.js is up to date for ' + n + ' (run tools/build-templates.mjs)');
fs.mkdirSync(path.join(here, 'out'), { recursive: true });
for (const n of files) {
  const r = await E.renderTemplate(n, Object.assign({ body_html: E.markdownToHtml('Hello **there**.') }, SAMPLE), { overrides: {} });
  fs.writeFileSync(path.join(here, 'out', n + '.html'), r.html);
  fs.writeFileSync(path.join(here, 'out', n + '.txt'), r.text);
  ok(!/\{\{/.test(r.html) && !/\{\{/.test(r.subject) && !/\{\{/.test(r.text), n + ': no unfilled tags');
  ok(!/[–—]/.test(r.html + r.text + r.subject), n + ': no dashes');
  ok(r.text.length > 200 && !/<[a-z]/i.test(r.text), n + ': plain-text part is text');
  // The masthead shield comes from tools/email-catalog.mjs (LOGO): the original shield made small (email-shield.png), or the flat one (icon-shield.png). Never the old badge or the rejected drafts.
  ok(/src=\"https:\/\/www\.lajdf\.com\/images\/(email|icon)-shield\.png\"/.test(r.html) && !r.html.includes('jdf-official-badge') && !r.html.includes('jdf-safety.vercel.app') && !r.html.includes('/images/logo'), n + ': logo url');
  ok(/<title>[^<]+<\/title>/.test(r.html) && r.subject.length > 3, n + ': subject');
  ok(/#0b1329/.test(r.html) && /#d97706/.test(r.html), n + ': brand navy and gold');
  if (E.MARKETING_TEMPLATES.has(n)) ok(r.html.includes('api/email-unsubscribe?t=abc') && /Unsubscribe/.test(r.text), n + ': unsubscribe link');
  const hasPreheaderLeak = /display:none/.test(r.text);
  ok(!hasPreheaderLeak, n + ': preheader markup not in text');
}
// every tag used by every template is covered by the sample (so staging sends are complete)
for (const n of files) for (const t of E.tagsOf(T.templates[n].html)) ok(t in SAMPLE || t === 'body_html' || E.SYSTEM_TAGS.has(t) || t === 'logo_url', n + ': sample covers {{' + t + '}}');

/* ---- 2. escaping ---- */
{
  const evil = '<script>alert(1)</script>"><img src=x onerror=alert(1)>';
  const r = await E.renderTemplate('donation-receipt', Object.assign({}, SAMPLE, { first_name: evil, dedication: evil, site_url: 'javascript:alert(1)' }), { overrides: {} });
  ok(!r.html.includes('<script>') && !r.html.includes('<img src=x') && r.html.includes('&lt;script&gt;'), 'merge values are HTML-escaped');
  ok(!/href="javascript:/i.test(r.html), 'javascript: urls neutralized');
  const s = await E.renderTemplate('donation-receipt', Object.assign({}, SAMPLE, { first_name: 'A\r\nBcc: x@y.z' }), { overrides: {}, subject: 'Hi {{first_name}}' });
  ok(!/[\r\n]/.test(s.subject), 'no header injection through subject');
  const nested = await E.renderTemplate('donation-receipt', Object.assign({}, SAMPLE, { first_name: '{{amount}}' }), { overrides: {} });
  ok(nested.html.includes('Thank you, {{amount}}.'), 'values are not re-expanded');
  const raw = await E.renderTemplate('year-end-impact', Object.assign({}, SAMPLE, { body_html: '<p>ok</p>', first_name: '<b>x</b>' }), { overrides: {} });
  ok(raw.html.includes('<p>ok</p>') && !raw.html.includes('<b>x</b>'), 'only body_html carries HTML');
  // optional key/value rows drop when empty
  const d = await E.renderTemplate('donation-receipt', Object.assign({}, SAMPLE, { dedication: '' }), { overrides: {} });
  ok(!d.html.includes('>Dedication<') && d.html.includes('>Fund<'), 'empty optional row is dropped');
  const st = await E.renderTemplate('internal-staff-notification', Object.assign({}, SAMPLE, { category: '', location: '', details: '', session_name: '', source_page: '' }), { overrides: {} });
  ok(!st.html.includes('Report category') && st.html.includes('>Amount<'), 'staff notification drops rows that do not apply');
  const noBody = await E.renderTemplate('year-end-impact', SAMPLE, { overrides: {} });
  ok(!noBody.html.includes('{{body_html}}'), 'body slot disappears when empty');
  // override
  const ov = await E.renderTemplate('newsletter-welcome', SAMPLE, { overrides: { 'newsletter-welcome': { subject: 'Welcome {{first_name}}', html: '<html><head><title>x</title></head><body>Custom {{first_name}}</body></html>' } } });
  ok(ov.subject === 'Welcome Sarah' && ov.html.includes('Custom Sarah'), 'email_templates override applies');
}

/* ---- 3. markdown safety ---- */
{
  const h = E.markdownToHtml('# Title\n\nHi {{first_name}}, **bold** and *it* [ok](https://lajdf.com/a?b=1&c=2) [bad](javascript:alert(1)) <script>x</script>\n\n- a\n- b\n\n1. one\n2. two');
  ok(h.includes('<h2') && h.includes('<strong>bold</strong>') && h.includes('<em>it</em>') && h.includes('<ul') && h.includes('<ol'), 'markdown basics');
  ok(h.includes('href="https://lajdf.com/a?b=1&amp;c=2"'), 'markdown link kept and escaped');
  ok(!/javascript:/.test(h) && !h.includes('<script>') && h.includes('&lt;script&gt;'), 'markdown strips javascript: and html');
  ok(!/<img/.test(E.markdownToHtml('<img src=x onerror=alert(1)>')), 'markdown cannot inject tags');
  ok(E.personalizeBody(h, '<i>Al</i>').includes('&lt;i&gt;Al'), 'first name in body is escaped');
  ok(E.markdownToHtml('[x](https://a.com/"onmouseover="alert(1))').indexOf('"onmouseover') === -1, 'markdown link cannot break out of href');
}

/* ---- 4. sendTemplate ---- */
{
  const keep = process.env.RESEND_API_KEY; delete process.env.RESEND_API_KEY;
  eq(await E.sendTemplate({ template: 'donation-receipt', to: 'a@b.org', data: SAMPLE }), { ok: false, error: 'email not configured' }, 'no key -> not configured');
  process.env.RESEND_API_KEY = keep;
  ok((await E.sendTemplate({ template: 'nope', to: 'a@b.org' })).ok === false, 'unknown template');
  ok((await E.sendTemplate({ template: 'donation-receipt', to: 'not-an-email' })).error === 'invalid recipient', 'bad recipient');
  ok((await E.sendTemplate()).ok === false, 'no args does not throw');

  fake.calls.resend.length = 0;
  const r = await E.sendTemplate({ template: 'donation-receipt', to: 'donor@example.org', data: SAMPLE, idempotencyKey: 'receipt-1', replyTo: 'info@lajdf.com' });
  ok(r.ok && r.id, 'transactional send ok');
  const c = fake.calls.resend[0];
  eq(c.headers['Idempotency-Key'], 'receipt-1', 'Idempotency-Key header');
  ok(!c.body.headers && c.body.text && c.body.html && c.body.reply_to === 'info@lajdf.com', 'transactional: text part, no unsubscribe headers');
  ok(fake.db.email_sends.some((x) => x.idempotency_key === 'receipt-1' && x.status === 'sent' && x.resend_id === r.id), 'logged to email_sends');
  const dup = await E.sendTemplate({ template: 'donation-receipt', to: 'donor@example.org', data: SAMPLE, idempotencyKey: 'receipt-1' });
  ok(dup.ok && dup.duplicate && fake.calls.resend.length === 1, 'same key does not send twice');

  // staff notification defaults to STAFF_NOTIFY_TO (comma list)
  process.env.STAFF_NOTIFY_TO = 'a@x.org, b@x.org';
  fake.calls.resend.length = 0;
  await E.sendTemplate({ template: 'internal-staff-notification', data: SAMPLE, idempotencyKey: 'n1' });
  eq(fake.calls.resend[0].body.to, ['a@x.org', 'b@x.org'], 'staff notification recipients');

  // marketing needs a subscriber with a token
  const miss = await E.sendTemplate({ template: 'monthly-safety-briefing', to: 'stranger@example.org', data: NOUNSUB });
  ok(!miss.ok && /unsubscribe/.test(miss.error), 'marketing without subscriber refused');
  fake.db.subscribers.push({ id: 's-1', email: 'sub@example.org', status: 'confirmed', unsubscribe_token: 'ab'.repeat(24), unsubscribed_at: null });
  fake.calls.resend.length = 0;
  const m = await E.sendTemplate({ template: 'monthly-safety-briefing', to: 'sub@example.org', data: NOUNSUB, idempotencyKey: 'm1' });
  ok(m.ok, 'marketing send ok');
  const h = fake.calls.resend[0].body.headers;
  ok(h['List-Unsubscribe'].startsWith('<https://www.lajdf.com/api/email-unsubscribe?t=' + 'ab'.repeat(24) + '>'), 'List-Unsubscribe header');
  eq(h['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click', 'List-Unsubscribe-Post header');
  ok(fake.calls.resend[0].body.html.includes('t=' + 'ab'.repeat(24)), 'unsubscribe link in body');
  fake.db.subscribers[0].status = 'unsubscribed';
  ok((await E.sendTemplate({ template: 'monthly-safety-briefing', to: 'sub@example.org', data: NOUNSUB })).error === 'recipient unsubscribed', 'unsubscribed recipient refused');
  fake.db.subscribers[0].status = 'confirmed';
  delete process.env.MAILING_ADDRESS;
  ok((await E.sendTemplate({ template: 'monthly-safety-briefing', to: 'sub@example.org', data: NOUNSUB })).error === 'MAILING_ADDRESS not configured', 'marketing needs mailing address');
  env();

  // failures never throw and are logged
  globalThis.__resendFail = true;
  const f = await E.sendTemplate({ template: 'donation-receipt', to: 'donor@example.org', data: SAMPLE, idempotencyKey: 'fail-1' });
  ok(f.ok === false && /resend 422/.test(f.error) && fake.db.email_sends.some((x) => x.idempotency_key === 'fail-1' && x.status === 'failed'), 'resend error returned and logged');
  globalThis.__resendFail = false;
  const realFetch = globalThis.fetch; globalThis.fetch = async () => { throw new Error('network down'); };
  let threw = false, rr; try { rr = await E.sendTemplate({ template: 'donation-receipt', to: 'donor@example.org', data: SAMPLE }); } catch (e) { threw = true; }
  ok(!threw && rr.ok === false, 'network failure does not throw');
  globalThis.fetch = realFetch;
}

/* ---- 5. subscribe / confirm / unsubscribe flow ---- */
const call = async (mod, req) => { const res = mockRes(); await require('../../api/' + mod + '.js')(Object.assign({ method: 'GET', headers: {}, query: {} }, req), res); return res; };
let confirmTok, unsubTok;
{
  fake.db.subscribers.length = 0; fake.calls.resend.length = 0;
  eq((await call('email-subscribe', { method: 'GET' })).code, 405, 'subscribe GET refused');
  eq((await call('email-subscribe', { method: 'POST', body: { email: 'bad' } })).code, 400, 'subscribe rejects bad email');
  const bot = await call('email-subscribe', { method: 'POST', body: { email: 'bot@example.org', company: 'x' } });
  ok(bot.code === 200 && !fake.db.subscribers.length, 'honeypot does nothing');
  const s = await call('email-subscribe', { method: 'POST', body: { email: 'New@Example.org', first_name: 'Nina' } });
  eq(s.code, 200, 'subscribe ok');
  const row = fake.db.subscribers[0];
  ok(row.email === 'new@example.org' && row.status === 'pending' && row.confirm_token.length >= 32 && row.unsubscribe_token.length >= 32 && row.confirm_token !== row.unsubscribe_token, 'pending row with distinct unguessable tokens');
  eq(fake.calls.resend.length, 1, 'one confirmation email');
  const mail = fake.calls.resend[0].body;
  ok(mail.to[0] === 'new@example.org' && mail.html.includes('/api/email-confirm?t=' + row.confirm_token) && !mail.headers, 'confirmation email has the confirm link, no unsubscribe headers');
  await call('email-subscribe', { method: 'POST', body: { email: 'new@example.org' } });
  eq(fake.calls.resend.length, 1, 'repeat sign-up within 10 minutes sends nothing more');
  ok((await call('email-campaign', { method: 'GET' })).code === 401, 'composer needs a login');

  // not confirmed yet -> not in the audience
  ok((await E.confirmedCount()) === 0, 'pending is not in the audience');
  confirmTok = row.confirm_token; unsubTok = row.unsubscribe_token;
  eq((await call('email-confirm', { query: { t: 'zzz' } })).code, 400, 'confirm rejects malformed token');
  eq((await call('email-confirm', { query: { t: 'f'.repeat(48) } })).code, 404, 'confirm unknown token');
  const c1 = await call('email-confirm', { query: { t: confirmTok } });
  ok(c1.code === 200 && fake.db.subscribers[0].status === 'confirmed' && fake.db.subscribers[0].confirmed_at, 'confirm flips to confirmed');
  eq(fake.calls.resend.length, 2, 'welcome email sent once');
  ok(fake.calls.resend[1].body.headers['List-Unsubscribe-Post'] === 'List-Unsubscribe=One-Click', 'welcome email is marketing-style with unsubscribe headers');
  await call('email-confirm', { query: { t: confirmTok } });
  eq(fake.calls.resend.length, 2, 'second click sends no second welcome');
  eq(await E.confirmedCount(), 1, 'confirmed counts');
  // unsubscribe: GET, POST one-click
  const u0 = await call('email-unsubscribe', { query: { t: 'nothex!' } });
  eq(u0.code, 400, 'unsubscribe rejects malformed');
  const u1 = await call('email-unsubscribe', { method: 'POST', query: { t: unsubTok }, body: 'List-Unsubscribe=One-Click' });
  ok(u1.code === 200 && fake.db.subscribers[0].status === 'unsubscribed' && fake.db.subscribers[0].unsubscribed_at, 'one-click POST unsubscribes');
  eq(await E.confirmedCount(), 0, 'unsubscribed leaves the audience');
  const u2 = await call('email-unsubscribe', { query: { t: unsubTok } });
  ok(u2.code === 200 && /unsubscribed/i.test(u2.body), 'GET unsubscribe page, idempotent');
  eq((await call('email-confirm', { query: { t: confirmTok } })).code, 200, 'old confirm link after unsubscribe does not re-subscribe');
  eq(fake.db.subscribers[0].status, 'unsubscribed', 'still unsubscribed');
  // re-subscribe restarts double opt-in
  fake.db.subscribers[0].confirm_sent_at = null;
  await call('email-subscribe', { method: 'POST', body: { email: 'new@example.org' } });
  ok(fake.db.subscribers[0].status === 'pending' && fake.db.subscribers[0].confirm_token !== confirmTok, 're-subscribe goes back to pending with a new token');
}

/* ---- 6. composer API: staff only, test goes to self, confirmation count ---- */
let campId;
{
  fake.db.subscribers.length = 0;
  for (let i = 0; i < 230; i++) fake.db.subscribers.push({ id: '00000000-0000-4000-9000-' + String(i).padStart(12, '0'), email: 'p' + i + '@example.org', first_name: i % 2 ? 'Pat' : null, status: 'confirmed', unsubscribed_at: null, unsubscribe_token: String(i + 1).padStart(48, 'a') });
  fake.db.subscribers.push({ id: '00000000-0000-4000-9000-ffffffffffff', email: 'pending@example.org', status: 'pending', unsubscribed_at: null, unsubscribe_token: 'c'.repeat(48) });
  const asMember = { headers: { authorization: 'Bearer member-token' } }, asStaff = { headers: { authorization: 'Bearer staff-token' } };
  eq((await call('email-campaign', asMember)).code, 403, 'member is not staff');
  eq((await call('email-campaign', { headers: { authorization: 'Bearer junk' } })).code, 401, 'bad token');
  const list = await call('email-campaign', asStaff);
  ok(list.code === 200 && list.body.audience.confirmed === 230 && list.body.templates.length === 3, 'staff list: audience counts confirmed only');
  const body = { action: 'save', name: 'Dec', template: 'monthly-safety-briefing', subject: 'December briefing', body_md: 'Hello {{first_name}},\n\n**Stay alert.**' };
  eq((await call('email-campaign', Object.assign({ method: 'POST', body }, asMember))).code, 403, 'member cannot save');
  const sv = await call('email-campaign', Object.assign({ method: 'POST', body }, asStaff));
  ok(sv.code === 200 && sv.body.campaign.status === 'draft', 'save draft'); campId = sv.body.campaign.id;
  const pv = await call('email-campaign', Object.assign({ method: 'POST', body: { action: 'preview', template: 'monthly-safety-briefing', subject: 'S', body_md: 'x <b>y</b>' } }, asStaff));
  ok(pv.body.html.includes('x &lt;b&gt;y') && pv.body.missing.includes('patrol_hours'), 'preview escapes and lists missing fields');
  fake.calls.resend.length = 0;
  const ts = await call('email-campaign', Object.assign({ method: 'POST', body: { action: 'test', id: campId, to: 'victim@example.org' } }, asStaff));
  ok(ts.code === 200 && fake.calls.resend.length === 1 && fake.calls.resend[0].body.to.length === 1 && fake.calls.resend[0].body.to[0] === 'staff@example.org', 'test goes only to the staff member, ignoring any `to`');
  ok(fake.calls.resend[0].body.subject.startsWith('[TEST]'), 'test is marked');
  // send gates
  const send = (extra) => call('email-campaign', Object.assign({ method: 'POST', body: Object.assign({ action: 'send', id: campId }, extra) }, asStaff));
  eq((await send({})).body.error, 'unfilled_tags', 'cannot send with empty numbers');
  const merge = { phase1_percent: '50', phase1_raised: '$1', month: 'December', patrol_hours: '1', k9_sweeps: '1', hotline_calls: '1', coverage_note: 'n', briefing_intro: 'i', training_title: 't', training_date: 'd', training_location: 'l', training_audience: 'a' };
  await call('email-campaign', Object.assign({ method: 'POST', body: Object.assign({}, body, { id: campId, merge }) }, asStaff));
  eq((await send({})).body.error, 'confirm_count_mismatch', 'send needs the explicit confirmation count');
  eq((await send({ confirm_count: 5 })).body.error, 'confirm_count_mismatch', 'wrong count refused');
  eq(fake.calls.resendBatch.length, 0, 'nothing sent yet');
  const t0 = Date.now();
  const go = await send({ confirm_count: 230 });
  ok(go.body.ok && go.body.done && go.body.sent === 230 && go.body.failed === 0, 'send reaches all 230 confirmed: ' + JSON.stringify(go.body));
  eq(fake.calls.resendBatch.length, 3, 'batches of 100 (100,100,30)');
  eq(fake.calls.resendBatch.map((b) => b.body.length), [100, 100, 30], 'batch sizes');
  ok(Date.now() - t0 >= 1000, 'rate limit: batches spaced');
  const all = fake.calls.resendBatch.flatMap((b) => b.body);
  ok(all.every((m) => m.headers['List-Unsubscribe-Post'] === 'List-Unsubscribe=One-Click' && /unsubscribe\?t=/.test(m.headers['List-Unsubscribe']) && m.text && !m.to.includes('pending@example.org')), 'every message has unsubscribe headers; pending excluded');
  ok(new Set(all.map((m) => m.to[0])).size === 230, 'each person once');
  ok(all.some((m) => m.html.includes('Hello Pat,')) && all.some((m) => m.html.includes('Hello neighbor,')), 'first name personalization with fallback');
  ok(fake.calls.resendBatch.every((b) => b.headers['Idempotency-Key']), 'batch idempotency keys');
  const camp = fake.db.email_campaigns[0];
  ok(camp.status === 'sent' && camp.sent_count === 230, 'campaign marked sent');
  eq((await send({ confirm_count: 230 })).body.error, 'not_a_draft', 'cannot send twice');
  eq((await call('email-campaign', Object.assign({ method: 'POST', body: Object.assign({}, body, { id: campId }) }, asStaff))).body.error, 'not_a_draft', 'sent campaign cannot be edited');
}

/* ---- 6b. templates with placeholders cannot reach the audience ---- */
{
  const asStaff = { headers: { authorization: 'Bearer staff-token' } };
  const ph = await E.findPlaceholders('campaign-sponsor-a-patrol-day');
  ok(ph.length >= 1, 'campaign-sponsor-a-patrol-day still has a placeholder note: ' + ph.join(' | '));
  const mk = await call('email-campaign', Object.assign({ method: 'POST', body: { action: 'save', template: 'campaign-sponsor-a-patrol-day', subject: 'Year', body_md: 'x', merge: { year: '2026', phase1_percent: '1', phase1_raised: '1', last_gift_date: '1', year_patrol_hours: '1', year_k9_sweeps: '1', year_added_days: '1' } } }, asStaff));
  const r = await call('email-campaign', Object.assign({ method: 'POST', body: { action: 'send', id: mk.body.campaign.id, confirm_count: 228 } }, asStaff));
  eq(r.body.error, 'template_placeholders', 'send refused while a placeholder note remains');
  await call('email-campaign', Object.assign({ method: 'POST', body: { action: 'delete', id: mk.body.campaign.id } }, asStaff));
}

/* ---- 7. unsubscribe honored on the very next send, resume without duplicates, cron ---- */
{
  const asStaff = { headers: { authorization: 'Bearer staff-token' } };
  const merge = { phase1_percent: '50', phase1_raised: '$1', month: 'D', patrol_hours: '1', k9_sweeps: '1', hotline_calls: '1', coverage_note: 'n', briefing_intro: 'i', training_title: 't', training_date: 'd', training_location: 'l', training_audience: 'a' };
  const mk = await call('email-campaign', Object.assign({ method: 'POST', body: { action: 'save', template: 'monthly-safety-briefing', subject: 'Second', body_md: 'Two', merge } }, asStaff));
  const id2 = mk.body.campaign.id;
  // unsubscribe two people, then schedule
  for (const s of fake.db.subscribers.slice(0, 2)) await call('email-unsubscribe', { query: { t: s.unsubscribe_token } });
  const n = await E.confirmedCount(); eq(n, 228, 'two unsubscribed');
  eq((await call('email-campaign', Object.assign({ method: 'POST', body: { action: 'schedule', id: id2, confirm_count: n, scheduled_at: new Date(Date.now() - 1000).toISOString() } }, asStaff))).body.error, 'schedule_in_future', 'schedule must be in the future');
  const sch = await call('email-campaign', Object.assign({ method: 'POST', body: { action: 'schedule', id: id2, confirm_count: n, scheduled_at: new Date(Date.now() + 3 * 60000).toISOString() } }, asStaff));
  eq(sch.body.campaign.status, 'scheduled', 'scheduled');
  // cron
  eq((await call('email-cron', { headers: {} })).code, 401, 'cron without secret refused');
  eq((await call('email-cron', { headers: { authorization: 'Bearer wrong-wrong-wrong-wrong' } })).code, 401, 'cron wrong secret refused');
  const auth = { headers: { authorization: 'Bearer ' + process.env.CRON_SECRET } };
  const before = fake.calls.resendBatch.length;
  const early = await call('email-cron', auth);
  ok(early.code === 200 && early.body.results.length === 0 && fake.calls.resendBatch.length === before, 'cron does not send before the scheduled time');
  fake.db.email_campaigns.find((c) => c.id === id2).scheduled_at = new Date(Date.now() - 1000).toISOString();
  const due = await call('email-cron', auth);
  ok(due.code === 200 && due.body.results[0].done && due.body.results[0].sent === 228, 'cron sends the due campaign to 228: ' + JSON.stringify(due.body));
  const sent2 = fake.calls.resendBatch.slice(before).flatMap((b) => b.body).map((m) => m.to[0]);
  ok(!sent2.includes(fake.db.subscribers[0].email) && !sent2.includes(fake.db.subscribers[1].email), 'unsubscribed people skipped on the very next send');
  const again = await call('email-cron', auth);
  eq(again.body.results.length, 0, 'cron does not resend a sent campaign');

  // budget exhaustion: campaign left in sending resumes where it stopped, no duplicates
  const mk2 = await call('email-campaign', Object.assign({ method: 'POST', body: { action: 'save', template: 'monthly-safety-briefing', subject: 'Third', body_md: 'Three', merge } }, asStaff));
  const id3 = mk2.body.campaign.id;
  const claimed = await E.claimCampaign(id3, 'draft');
  const b0 = fake.calls.resendBatch.length;
  const part = await E.runCampaign(claimed, 300);
  ok(!part.done && fake.calls.resendBatch.length - b0 >= 1 && fake.calls.resendBatch.length - b0 < 3, 'small budget stops early');
  ok(fake.db.email_campaigns.find((c) => c.id === id3).lock_until === null && fake.db.email_campaigns.find((c) => c.id === id3).status === 'sending', 'lock released, still sending');
  const resumed = await call('email-cron', auth);
  ok(resumed.body.results[0] && resumed.body.results[0].done, 'cron finishes a half-sent campaign');
  const third = fake.db.email_sends.filter((x) => x.campaign_id === id3 && x.status === 'sent');
  eq(third.length, 228, 'exactly 228 sent');
  eq(new Set(third.map((x) => x.subscriber_id)).size, 228, 'no subscriber mailed twice across the resume');
}

/* ---- 8. repo hygiene ---- */
{
  for (const f of ['api/_lib/email.js', 'api/email-subscribe.js', 'api/email-confirm.js', 'api/email-unsubscribe.js', 'api/email-campaign.js', 'api/email-cron.js', 'js/admin-email.js', 'admin-email.html', 'db/email.sql']) {
    const t = fs.readFileSync(path.join(root, f), 'utf8');
    ok(!/[–—]/.test(t), f + ': no em/en dashes');
    ok(!/re_[A-Za-z0-9]{20,}|sb_secret_[A-Za-z0-9]{10,}|eyJ[A-Za-z0-9_-]{30,}/.test(t), f + ': no secrets');
  }
  const sql = fs.readFileSync(path.join(root, 'db/email.sql'), 'utf8');
  for (const t of ['email_templates', 'email_campaigns', 'email_sends']) ok(new RegExp('alter table ' + t + '\\s+enable row level security').test(sql) && new RegExp('grant [^;]*' + t).test(sql), 'sql: ' + t + ' has RLS and grants');
  ok(!/to anon/.test(sql.replace(/revoke[^;]*;/g, '')), 'sql: nothing granted to anon');
  // The composer now lives inside the staff app shell (admin.html); admin-email.html only forwards to it.
  const adm = fs.readFileSync(path.join(root, 'admin.html'), 'utf8');
  ok(adm.includes('id="e-form"') && adm.includes('js/admin-email.js'), 'admin.html hosts the email composer');
  ok(/data-to="email"/.test(fs.readFileSync(path.join(root, 'admin-email.html'), 'utf8')), 'admin-email.html forwards to #email');
}

fake.restore();
console.log(pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);

// Orchestrator: the optional tax row disappears when RECEIPT_TAX_STATEMENT is unset.
{
  const r1 = await E.render('donation-receipt', { ...SAMPLE, tax_statement: '' }, { overrides: {} });
  ok(!/data-optional/.test(r1.html) && !/Sample tax statement/.test(r1.html), 'receipt: empty tax row dropped');
  const r2 = await E.render('donation-receipt', SAMPLE, { overrides: {} });
  ok(/Sample tax statement/.test(r2.html), 'receipt: tax row shown when set');
}
