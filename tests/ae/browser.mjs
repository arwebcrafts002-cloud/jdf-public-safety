// Lane AE: drives the real pages in Chromium, checks the behaviour, and takes the screenshots in docs/lanes/identity-shots/.
// Run: PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core [CHROMIUM_PATH=/path/to/chrome] node tests/ae/browser.mjs
// Local only. Every /api call is answered here and every request off localhost is blocked, so nothing reaches
// Supabase, Square or Resend. Square's card field cannot load offline: a plain stand-in box is drawn in its place.
// The staff screens use lane N's demo server (invented data) with three invented duplicate pairs added.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { start as startStaffDemo } from '../n/demo-server.mjs';
import { makeDb } from '../g/fake.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const out = path.join(root, 'docs/lanes/identity-shots');
fs.mkdirSync(out, { recursive: true });
const PW = process.env.PLAYWRIGHT_CORE || '/tmp/p-pw/node_modules/playwright-core';
const pw = await import(pathToFileURL(path.join(PW, 'index.mjs')).href).catch(() => createRequire(import.meta.url)(PW));
const chromium = pw.chromium || pw.default.chromium;

const results = [];
const check = (ok, what) => { results.push((ok ? 'ok   ' : 'FAIL ') + what); };

/* ---------------------------------------------------------------- the public site, static */
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.ico': 'image/x-icon', '.json': 'application/json' };
const site = http.createServer((req, res) => {
  const u = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const f = path.join(root, u === '/' ? 'index.html' : u);
  if (!f.startsWith(root) || u.startsWith('/api/') || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('{}'); }
  res.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(f).pipe(res);
}).listen(0, '127.0.0.1');
await new Promise((r) => site.once('listening', r));
const base = 'http://localhost:' + site.address().port;

const SESSION_KEY = 'sb-tzxfibpdqpxdoedyoclj-auth-token';   // js/config.js: the staging Supabase project on localhost
const memberSession = (email) => JSON.stringify({ access_token: 'member-token', refresh_token: 'r', expires_at: Math.floor(Date.now() / 1000) + 3600, token_type: 'bearer',
  user: { id: 'u-1', email, user_metadata: { full_name: 'Dana Cohen', phone: '(310) 555-0142' } } });

// Square's Web Payments SDK, as far as the donate page uses it. Draws a plain stand-in for the card field.
const fakeSquare = () => {
  const reject = () => Promise.reject(new Error('not on this device'));
  window.Square = { payments: () => ({
    card: () => Promise.resolve({
      attach: (el) => { el.insertAdjacentHTML('beforeend', '<div style="display:flex;gap:18px;color:#94a3b8;font:15px Inter,Arial,sans-serif;padding:24px 4px"><span style="flex:1">Card number</span><span>MM/YY</span><span>CVV</span><span>ZIP</span></div>'); return Promise.resolve(); },
      tokenize: () => Promise.resolve({ status: 'OK', token: 'cnon:fake' }), destroy: () => Promise.resolve(),
    }),
    ach: () => Promise.resolve({ tokenize: reject, addEventListener() {} }), paymentRequest: () => ({}), applePay: reject, googlePay: reject, cashAppPay: reject,
    verifyBuyer: () => Promise.resolve({ token: 'verf:fake' }),
  }) };
};
// The Supabase client, as far as the donate and thank-you pages use it. window.__sb holds what it was asked.
const fakeSupabase = () => {
  window.__sb = { calls: [] };
  window.supabase = { createClient: () => ({ auth: {
    signInWithPassword: (a) => { window.__sb.calls.push(['in', a.email]); return Promise.resolve(a.password === 'right-password-1'
      ? { data: { session: { access_token: 'fresh', refresh_token: 'r', expires_at: Math.floor(Date.now() / 1000) + 3600, user: { email: a.email, user_metadata: { full_name: 'Avi Levin' } } } }, error: null }
      : { data: { session: null }, error: { message: 'Invalid login credentials' } }); },
    signUp: (a) => { window.__sb.calls.push(['up', a.email, a.options && a.options.emailRedirectTo, a.options && a.options.data]); return Promise.resolve(/taken/.test(a.email)
      ? { data: { user: { id: 'x', identities: [] }, session: null }, error: null }
      : { data: { user: { id: 'y', identities: [{ id: 'i' }] }, session: null }, error: null }); },
  } }) };
};

const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});   // CHROMIUM_PATH: a Chromium that matches if playwright-core's own is missing
async function newPage(opts = {}) {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1280, height: 1000 }, deviceScaleFactor: opts.scale || 1 });
  const page = await ctx.newPage();
  const log = [];
  page.on('pageerror', (e) => log.push('pageerror ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) log.push('console ' + m.text().slice(0, 160)); });
  page.__log = log;
  page.__intake = [];
  await page.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.hostname !== 'localhost' && u.hostname !== '127.0.0.1') return route.abort();
    if (!u.pathname.startsWith('/api/')) return route.continue();
    const json = (status, body) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (u.pathname === '/api/intake') {
      page.__intake.push({ body: JSON.parse(route.request().postData() || '{}'), auth: route.request().headers().authorization || '' });
      return json(200, { ok: true, intentId: '11111111-1111-4111-8111-111111111111', token: 'tok_ae_demo_000000000000001' });
    }
    if (u.pathname === '/api/square-pay' && route.request().method() === 'POST') return json(200, { ok: true, token: 'tok_ae_demo_000000000000001', status: 'pending' });
    if (u.pathname === '/api/square-pay') {
      const monthly = (opts.gift || {}).frequency === 'monthly';
      return json(200, Object.assign({ ok: true, amount: monthly ? 36 : 180, feeCents: 0, method: 'card', frequency: monthly ? 'monthly' : 'once', fund: 'Where it is needed most', status: 'paid', founderNumber: null, receiptSent: true }, opts.gift || {}));
    }
    return json(404, { ok: false });
  });
  if (opts.square !== false) await page.addInitScript(fakeSquare);
  if (opts.supabase) await page.addInitScript(fakeSupabase);
  if (opts.session) await page.addInitScript(([k, v]) => localStorage.setItem(k, v), [SESSION_KEY, opts.session]);
  if (opts.handoff) await page.addInitScript((h) => sessionStorage.setItem('jdf-gift-donor', h), JSON.stringify(opts.handoff));
  return page;
}
const text = (page, sel) => page.locator(sel).first().innerText().catch(() => '');
// Screenshots only: the sticky site header would sit on top of an element scrolled into view.
const shot = async (page, sel, name) => {
  await page.addStyleTag({ content: '.site-header{position:absolute !important}.x-progress{display:none !important}' });
  await page.waitForTimeout(450);
  await page.locator(sel).first().screenshot({ path: path.join(out, name) });
};

/* ================================================================ 1. review: change the gift in place */
{
  const page = await newPage();
  await page.goto(base + '/donate.html?demo=1');
  await page.click('.x-amt[data-amt="180"]');
  await page.click('[data-pane="1"] [data-next="2"]');
  const order = await page.$$eval('[data-pane="2"] input:not([type=checkbox]):not([type=password])', (els) => els.slice(0, 4).map((e) => e.id));
  check(order.join(',') === 'g-email,g-first,g-last,g-phone', 'step 2: email first, then name, then phone (' + order.join(',') + ')');
  check(await page.isVisible('#d-signin-open') && /Have an account\? Sign in/.test(await text(page, '#d-acct')), 'step 2 signed out: "Have an account? Sign in"');
  await page.fill('#g-email', 'dana@example.org'); await page.fill('#g-first', 'Dana'); await page.fill('#g-last', 'Cohen');
  await page.click('[data-pane="2"] [data-next="3"]');
  await page.waitForSelector('#give-card div');
  check(/\$180/.test(await text(page, '#s-total')) && /Give \$180/i.test(await text(page, '#give-submit')), 'review: $180 total and button');
  await page.click('#d-change');
  check(await page.isVisible('#d-edit') && (await page.$('#d-edit .x-amts')) !== null && (await page.$('#d-edit .x-freq')) !== null && (await page.$('#d-edit .x-custom')) !== null, 'Change opens the amounts, Other amount and once/monthly in place');
  check(await page.evaluate(() => document.activeElement && document.activeElement.matches('.x-amt[aria-pressed="true"]')), 'Change: focus on the chosen amount');
  await page.click('#d-edit .x-amt[data-amt="36"]');
  check(/\$36/.test(await text(page, '#s-total')) && /Give \$36/i.test(await text(page, '#give-submit')), 'Change: picking $36 updates total and button at once');
  await page.check('#g-cover', { force: true });
  const fee1 = await text(page, '#s-fee');
  check(/\+ \$\d+\.\d\d/.test(fee1) && /Give \$3\d\.\d\d/i.test(await text(page, '#give-submit')), 'cover the fee: fee line and button include it (' + fee1 + ')');
  await page.fill('#give-custom', '50');
  await page.waitForTimeout(100);
  const fee2 = await text(page, '#s-fee');
  check(/\$5\d\.\d\d/.test(await text(page, '#s-total')) && fee2 !== fee1, 'Other amount: total and fee follow as you type (' + fee2 + ')');
  check(/the full \$50\b/.test(await text(page, '#g-cover-text')), 'cover-the-fee sentence follows the new amount');
  await page.click('#d-edit [data-freq="monthly"]');
  await page.waitForTimeout(350);
  check(/monthly/i.test(await text(page, '#give-submit')) && /\/ month/.test(await text(page, '#s-total')), 'Monthly: button and total say monthly');
  check(await page.isDisabled('input[name="pay_method"][value="ach"]'), 'Monthly: bank transfer turned off (card only)');
  await page.click('#d-edit [data-freq="once"]');
  await page.fill('#give-custom', '');
  await page.click('#d-edit .x-amt[data-amt="36"]');
  await page.click('#d-edit [data-freq="monthly"]');
  await page.waitForTimeout(400);
  await shot(page, '#give', 'review-change-open.png');
  await page.fill('#give-custom', '');
  await page.evaluate(() => { document.querySelectorAll('.x-amt').forEach((b) => b.setAttribute('aria-pressed', 'false')); });
  await page.fill('#give-custom', '0');
  await page.click('#d-edit-done');
  check(await page.isVisible('#d-edit-err') && await page.isVisible('#d-edit'), 'Done with no amount: says so and stays open');
  await page.fill('#give-custom', '72');
  await page.click('#d-edit-done');
  check(!(await page.isVisible('#d-edit')) && await page.evaluate(() => document.activeElement && document.activeElement.id === 'd-change'), 'Done: closes, focus back on Change');
  check(/\$7\d/.test(await text(page, '#s-total')), 'the new amount is kept after Done');
  await page.click('[data-pane="3"] .x-back');
  await page.click('[data-pane="2"] .x-back');
  check(await page.evaluate(() => !!document.querySelector('[data-pane="1"] .x-amts') && !!document.querySelector('[data-pane="1"] .x-freq') && !!document.querySelector('[data-pane="1"] .x-custom') && document.getElementById('give-custom').value === '72'), 'Back to step 1: the controls are home, with the changed gift');
  await page.setViewportSize({ width: 390, height: 900 });
  await page.click('[data-pane="1"] [data-next="2"]'); await page.click('[data-pane="2"] [data-next="3"]');
  await page.click('#d-change');
  await shot(page, '#give', 'review-change-open-390.png');
  check(page.__log.length === 0, 'review: no script errors ' + page.__log.join('; '));
  await page.context().close();
}

/* ================================================================ 2. a signed-in member gives */
{
  const page = await newPage({ session: memberSession('dana@example.org') });
  await page.goto(base + '/donate.html?demo=1');
  await page.click('[data-pane="1"] [data-next="2"]');
  check(await page.inputValue('#g-email') === 'dana@example.org' && await page.$eval('#g-email', (e) => e.readOnly), 'signed in: the account email is filled in and locked');
  check(/Signed in as dana@example\.org/.test(await text(page, '#d-acct')), 'signed in: "Signed in as dana@example.org"');
  check(await page.inputValue('#g-first') === 'Dana' && await page.inputValue('#g-last') === 'Cohen', 'signed in: name from the account');
  await shot(page, '#give', 'details-signed-in.png');
  await page.$eval('#g-email', (e) => { e.value = 'other@example.net'; });   // even if the field were changed by hand
  await page.click('[data-pane="2"] [data-next="3"]');
  await page.waitForSelector('#give-card div');
  check(/dana@example\.org/.test(await text(page, '#s-email')), 'review: receipt to the account email');
  await page.click('#give-submit');
  await page.waitForURL(/thank-you\.html/);
  const sent = page.__intake[0] || { body: {} };
  check(sent.body.email === 'dana@example.org', 'the gift is stored with the account email (' + sent.body.email + ')');
  check(sent.auth === 'Bearer member-token', 'the member token goes with it, so the server can tie the gift to the account');
  check(!('password' in sent.body) && !Object.keys(sent.body).some((k) => /pw|pass/i.test(k)), 'no password field in the gift details');
  await page.waitForSelector('#thanks-sum:not([hidden])');
  check(!(await page.isVisible('#ty-acct')) && await page.isVisible('#ty-mine'), 'thank-you, signed in: no account offer, a link to My giving instead');
  await page.goto(base + '/donate.html?demo=1');
  await page.click('[data-pane="1"] [data-next="2"]');
  await page.click('#d-not-me');
  check(!(await page.$eval('#g-email', (e) => e.readOnly)) && await page.inputValue('#g-email') === '' && await page.isVisible('#d-signin-open'), '"Not you?" unlocks the email for someone else');
  await page.context().close();
}

/* ================================================================ 3. sign in on step 2, gift kept */
{
  const page = await newPage({ supabase: true });
  await page.goto(base + '/donate.html?demo=1&amount=618');
  await page.click('[data-pane="1"] [data-next="2"]');
  await page.click('#d-signin-open');
  check(await page.isVisible('#g-pw'), 'Sign in opens a password field under the email');
  await page.fill('#g-email', 'avi@example.org');
  await shot(page, '#give', 'details-sign-in-open.png');
  await page.fill('#g-email', '');
  await page.fill('#g-pw', 'whatever');
  await page.click('#d-signin-go');
  check(/Enter your email above first/.test(await text(page, '#d-signin-msg')), 'sign in without an email: asks for it');
  await page.fill('#g-email', 'avi@example.org');
  await page.fill('#g-pw', 'wrong-password');
  await page.press('#g-pw', 'Enter');
  await page.waitForTimeout(150);
  check(await page.isVisible('[data-pane="2"]'), 'Enter in the password field signs in, it does not jump to the review');
  const wrong = await text(page, '#d-signin-msg');
  check(/do not match an account/.test(wrong) && !/no account|not registered|not found/i.test(wrong), 'wrong password: the same answer whether or not the address has an account');
  await page.fill('#g-pw', 'right-password-1');
  await page.click('#d-signin-go');
  await page.waitForSelector('#d-acct-in:not([hidden])');
  check(/Signed in as avi@example\.org/.test(await text(page, '#d-acct')) && await page.inputValue('#g-first') === 'Avi', 'signed in on the page: locked email, name filled in');
  check(await page.inputValue('#g-pw') === '', 'the password is cleared from the page');
  await page.click('[data-pane="2"] [data-next="3"]');
  check(/\$618/.test(await text(page, '#s-total')), 'the gift ($618) is kept through sign-in');
  await page.context().close();
}

/* ================================================================ 4. thank-you: create your account (once and monthly) */
const handoff = (freq) => ({ t: 'tok_ae_demo_000000000000001', email: 'dana@example.org', first_name: 'Dana', last_name: 'Cohen', phone: '', frequency: freq, signed_in: false, at: Date.now() });
for (const freq of ['once', 'monthly']) {
  const page = await newPage({ supabase: true, handoff: handoff(freq), gift: freq === 'monthly' ? { frequency: 'monthly', amount: 36 } : {} });
  await page.goto(base + '/thank-you.html?t=tok_ae_demo_000000000000001&demo=1');
  await page.waitForSelector('#ty-acct:not([hidden])');
  check(await page.inputValue('#ty-ac-email') === 'dana@example.org', freq + ': the email is filled in');
  const h = await text(page, '#ty-acct-h');
  if (freq === 'monthly') {
    check(h === 'Manage or change your monthly gift any time' && await page.$eval('#ty-acct', (e) => e.classList.contains('is-monthly')), 'monthly: the stronger card');
    check(await page.evaluate(() => document.getElementById('thanks-sum').nextElementSibling === document.getElementById('ty-acct')), 'monthly: right under the gift');
  } else check(h === 'Create your account to view receipts and manage your gift', 'once: "Create your account to view receipts and manage your gift"');
  await shot(page, '.d-thanks', 'thank-you-account-' + freq + '.png');
  await page.setViewportSize({ width: 390, height: 900 });
  await shot(page, '.d-thanks', 'thank-you-account-' + freq + '-390.png');
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.fill('#ty-ac-pw', 'short');
  await page.click('#ty-ac-go');
  check(/at least 10 characters/.test(await text(page, '#ty-ac-msg')), freq + ': short password refused before anything is sent');
  if (freq === 'once') {
    await page.fill('#ty-ac-email', 'taken@example.org');
    await page.fill('#ty-ac-pw', 'a-good-password');
    await page.click('#ty-ac-go');
    await page.waitForSelector('#ty-ac-done:not([hidden])');
    check(/You already have an account\. Sign in/.test(await text(page, '#ty-ac-done')) && /account\.html\?email=taken%40example\.org#giving/.test(await page.getAttribute('#ty-ac-done a', 'href')), 'existing account: "You already have an account. Sign in", with the address');
  } else {
    await page.fill('#ty-ac-pw', 'a-good-password');
    await page.click('#ty-ac-go');
    await page.waitForSelector('#ty-ac-done:not([hidden])');
    const calls = await page.evaluate(() => window.__sb.calls);
    const up = calls.find((c) => c[0] === 'up');
    check(up && up[1] === 'dana@example.org' && /\/account\.html$/.test(up[2]) && up[3].full_name === 'Dana Cohen', 'Create account: Supabase sign-up, confirmation back to the account page, name from the gift');
    check(/Check your email/.test(await text(page, '#ty-ac-done')), 'new account: check your email to confirm');
    await shot(page, '.d-thanks', 'thank-you-account-monthly-sent.png');
  }
  check(page.__log.length === 0, freq + ': no script errors ' + page.__log.join('; '));
  await page.context().close();
}
{
  const page = await newPage({ supabase: true, handoff: handoff('once') });
  await page.goto(base + '/thank-you.html?t=tok_ae_demo_000000000000001');
  await page.waitForSelector('#ty-acct:not([hidden])');
  await page.click('#ty-ac-later');
  check(!(await page.isVisible('#ty-acct')), 'Maybe later hides the card');
  await page.reload();
  await page.waitForSelector('#thanks-sum:not([hidden])');
  check(!(await page.isVisible('#ty-acct')), 'Maybe later is remembered for this gift in this tab');
  check(await page.evaluate(() => !window.__sb.calls.length), 'nothing was sent to Supabase');
  await page.context().close();
}

/* ================================================================ 5. the account page prefill */
{
  const page = await newPage({ square: false });
  await page.goto(base + '/account.html?demo=1&signed=out#signup?email=dana%2Bgift%40example.org');
  await page.waitForSelector('#p-signup:not([hidden])');
  check(await page.inputValue('#su-email') === 'dana+gift@example.org' && await page.inputValue('#si-email') === 'dana+gift@example.org', 'account.html#signup?email=: the Create account form opens with the address');
  check(!/email=/.test(page.url()), 'the address is taken out of the address bar (' + new URL(page.url()).search + new URL(page.url()).hash + ')');
  await page.goto(base + '/account.html?demo=1&signed=out&email=dana%40example.org#giving');
  await page.waitForSelector('#p-signin:not([hidden])');
  check(await page.inputValue('#si-email') === 'dana@example.org', 'account.html?email=: the sign-in form has the address');
  await page.context().close();
}

/* ================================================================ 6. staff: possible duplicates */
{
  const demo = await startStaffDemo(0);
  const W = demo.world, t = JSON.parse(JSON.stringify(W.peopleDb.t));
  const person = (email) => t.people.find((p) => p.email === email);
  const d0 = W.D.donors[0], d3 = W.D.donors[3], d15 = W.D.donors[15];
  const row = (email, name, extra) => Object.assign({}, person(d3.email), { email, name, phone: '', tags: ['Donor'], staff_tags: [], founder_number: null, member_status: null, profile_id: null, gifts: 1, lifetime_cents: 3600,
    this_year_cents: 0, first_gift_at: '2025-03-02T18:00:00.000Z', last_gift_at: '2025-03-02T18:00:00.000Z', active_monthly_cents: 0, subscriptions: 0, funds: ['general'], classes: 0, newsletter: false, alerts_opt_in: false,
    messages: 0, widget_messages: 0, concerns: 0, note: '', merged_from: [] }, extra || {});
  // Invented pairs: same phone and name; one Square customer under two emails; a nickname only.
  person(d0.email).phone = '(310) 555-0142';
  t.donors.find((d) => d.id === d0.id).phone = '(310) 555-0142';
  t.people.push(row('dana.b@work.example.net', d0.first_name + ' ' + d0.last_name, { phone: '310.555.0142' }));
  t.donors.find((d) => d.id === d3.id).square_customer_id = 'CUST-DEMO-3';
  t.people.push(row('msoto.home@example.net', 'M. ' + d3.last_name, { gifts: 2, lifetime_cents: 10000 }));
  t.donations.push({ id: '99999999-aaaa-4aaa-8aaa-000000000001', donor_id: null, donor_email: 'msoto.home@example.net', square_customer_id: 'CUST-DEMO-3', paid_at: '2025-06-01T18:00:00.000Z', amount_cents: 5000, refunded_cents: 0, status: 'completed', frequency: 'once', fund: 'general' });
  t.people.push(row('joshua.' + d15.last_name.toLowerCase() + '@example.net', 'Joshua ' + d15.last_name));
  const rpcs = {
    person_key: (b, tt) => { const e = String(b.p).toLowerCase(); const m = tt.people_merges.find((x) => x.from_email === e); return m ? m.into_email : e; },
    merge_people: (b, tt) => {
      tt.people_merges.push({ from_email: b.p_from, into_email: b.p_into });
      const gone = tt.people.find((p) => p.email === b.p_from), keep = tt.people.find((p) => p.email === b.p_into);
      keep.gifts += gone.gifts; keep.lifetime_cents += gone.lifetime_cents; keep.merged_from = (keep.merged_from || []).concat(b.p_from);
      tt.people.splice(tt.people.indexOf(gone), 1);
      return b.p_into;
    },
    unmerge_people: () => true,
  };
  W.peopleDb = makeDb(t, { rpcs });

  const ctx = await browser.newContext({ viewport: { width: 1360, height: 980 } });
  const page = await ctx.newPage();
  const log = [];
  page.on('pageerror', (e) => log.push('pageerror ' + e.message));
  page.on('dialog', (d) => d.accept());
  await page.route('**/*', (r) => { const h = new URL(r.request().url()).hostname; return h === 'localhost' || h === '127.0.0.1' ? r.continue() : r.abort(); });
  await page.goto(demo.url + '/admin.html?demo=1#people');
  await page.waitForSelector('#pp-dups:not([hidden])');
  const head = await text(page, '#pp-dups-h');
  check(/Possible duplicates/.test(head) && /3 pairs to check/.test(head), 'People: "Possible duplicates" with the count (' + head.replace(/\s+/g, ' ') + ')');
  check(!(await page.isVisible('#pp-dups-b')), 'the panel starts closed, so the list stays first');
  await page.click('#pp-dups-t');
  const rows = await page.$$eval('#pp-dups-b tbody tr', (trs) => trs.map((tr) => tr.innerText.replace(/\s+/g, ' ')));
  check(rows.length === 3, 'three pairs listed');
  check(/Same phone number/.test(rows.join(' ')) && /Same Square customer/.test(rows.join(' ')) && /Name only: check before merging/.test(rows.join(' ')), 'each pair says why; a name-only pair says to check first');
  check(/Keeps dana\./.test(rows[0]) || /Keeps dana\./.test(rows.join(' ')), 'the member account keeps its address');
  await shot(page, '#pp-dups', 'staff-duplicates-panel.png');
  await page.screenshot({ path: path.join(out, 'staff-people-with-duplicates.png') });
  await page.goto(demo.url + '/admin.html?demo=1#people/' + encodeURIComponent('joshua.' + d15.last_name.toLowerCase() + '@example.net'));
  await page.waitForSelector('#pf-dups .pf-dup');
  const sug = await text(page, '#pf-dups');
  check(new RegExp('This may be the same person as ' + d15.first_name + ' ' + d15.last_name).test(sug) && /Merge/.test(sug), 'profile: "This may be the same person as ' + d15.first_name + ' ' + d15.last_name + '" with Merge');
  await shot(page, '#pf-merge-panel', 'staff-profile-may-be-same-person.png');
  await page.goto(demo.url + '/admin.html?demo=1#people/' + encodeURIComponent('dana.b@work.example.net'));
  await page.waitForSelector('#pf-dups .pf-dup');
  await page.click('#pf-dups [data-dup-merge]');
  await page.waitForFunction((e) => location.hash === '#people/' + encodeURIComponent(e), d0.email);
  await page.waitForSelector('#pf-merge-panel');
  check(/dana\.b@work\.example\.net/.test(await text(page, '#pf-merge-panel')), 'Merge: the other address is now joined to the member profile (both histories kept)');
  await page.goto(demo.url + '/admin.html?demo=1#people');
  await page.waitForSelector('#pp-dups:not([hidden])');
  check(/2 pairs to check/.test(await text(page, '#pp-dups-h')), 'after the merge the pair is gone from the panel');
  check(log.length === 0, 'staff: no script errors ' + log.join('; '));
  await ctx.close();
  await demo.close();
}

await browser.close();
site.close();
console.log(results.join('\n'));
const failed = results.filter((r) => r.startsWith('FAIL')).length;
console.log('\n' + (results.length - failed) + ' passed, ' + failed + ' failed. Screenshots: ' + path.relative(root, out));
process.exit(failed ? 1 : 0);
