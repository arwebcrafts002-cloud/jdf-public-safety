// Lane AF: drives the real donate and account pages in Chromium, checks the saved-card behaviour, takes the screenshots in
// docs/lanes/saved-card-shots/.   Run: PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core node tests/af/browser.mjs
// Local only. Every /api call is answered here (a fake donor-cards and square-pay) and every request off localhost is
// blocked, so nothing reaches Supabase or Square. Square's card field is a plain stand-in; verifyBuyer is a stub that
// records what it was asked. The member app uses its own ?demo=1 mode (js/member-app.js).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const out = path.join(root, 'docs/lanes/saved-card-shots');
fs.mkdirSync(out, { recursive: true });
const PW = process.env.PLAYWRIGHT_CORE || '/tmp/p-pw/node_modules/playwright-core';
const pw = await import(pathToFileURL(path.join(PW, 'index.mjs')).href).catch(() => createRequire(import.meta.url)(PW));
const chromium = pw.chromium || pw.default.chromium;
const results = [];
const check = (ok, what) => { results.push((ok ? 'ok   ' : 'FAIL ') + what); };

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

const SESSION_KEY = 'sb-tzxfibpdqpxdoedyoclj-auth-token';
const memberSession = (email) => JSON.stringify({ access_token: 'member-token', refresh_token: 'r', expires_at: Math.floor(Date.now() / 1000) + 3600, token_type: 'bearer',
  user: { id: 'u-1', email, user_metadata: { full_name: 'Dana Cohen', phone: '(310) 555-0142' } } });

const fakeSquare = () => {
  const reject = () => Promise.reject(new Error('not on this device'));
  window.__verify = [];
  window.Square = { payments: () => ({
    card: () => Promise.resolve({
      attach: (el) => { el.insertAdjacentHTML('beforeend', '<div style="display:flex;gap:18px;color:#94a3b8;font:15px Inter,Arial,sans-serif;padding:24px 4px"><span style="flex:1">Card number</span><span>MM/YY</span><span>CVV</span><span>ZIP</span></div>'); return Promise.resolve(); },
      tokenize: () => Promise.resolve({ status: 'OK', token: 'cnon:fake-token-0000000000' }), destroy: () => Promise.resolve(),
    }),
    ach: () => Promise.resolve({ tokenize: reject, addEventListener() {} }), paymentRequest: () => ({}), applePay: reject, googlePay: reject, cashAppPay: reject,
    verifyBuyer: (src, d) => { window.__verify.push({ src, intent: d.intent, amount: d.amount }); sessionStorage.setItem('af-verify', JSON.stringify(window.__verify)); return Promise.resolve({ token: 'verf:fake' }); },
  }) };
};
// The Supabase client as far as the donate page uses it: getSession returns the stored session.
const fakeSupabase = () => {
  window.supabase = { createClient: () => ({ auth: { getSession: () => Promise.resolve({ data: { session: JSON.parse(localStorage.getItem('sb-tzxfibpdqpxdoedyoclj-auth-token')) } }) } }) };
};

const CARDS = [
  { id: 'ccof:visa-4242', brand: 'Visa', last4: '4242', exp_month: 12, exp_year: 2028, expired: false, label: 'Visa ending 4242' },
  { id: 'ccof:mc-5454', brand: 'Mastercard', last4: '5454', exp_month: 7, exp_year: 2029, expired: false, label: 'Mastercard ending 5454' },
];
const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
async function newPage(opts = {}) {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1280, height: 1000 } });
  const page = await ctx.newPage();
  const log = [];
  page.on('pageerror', (e) => log.push('pageerror ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) log.push('console ' + m.text().slice(0, 160)); });
  page.__log = log; page.__pay = []; page.__cardsCalls = []; page.__intake = [];
  await page.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.hostname !== 'localhost' && u.hostname !== '127.0.0.1') return route.abort();
    if (!u.pathname.startsWith('/api/')) return route.continue();
    const json = (status, body) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    const req = route.request(), body = JSON.parse(req.postData() || '{}');
    if (u.pathname === '/api/intake') { page.__intake.push({ body, auth: req.headers().authorization || '' }); return json(200, { ok: true, intentId: '11111111-1111-4111-8111-111111111111', token: 'tok_af_demo_000000000000001' }); }
    if (u.pathname === '/api/donor-cards') {
      page.__cardsCalls.push({ body, auth: req.headers().authorization || '' });
      if (opts.cardsDown) return json(503, { ok: false, error: 'not_configured' });
      return json(200, { ok: true, cards: opts.noCards ? [] : CARDS });
    }
    if (u.pathname === '/api/square-pay' && req.method() === 'POST') {
      page.__pay.push({ body, auth: req.headers().authorization || '' });
      if (opts.payRefuse) return json(422, { ok: false, error: 'invalid_fields', message: 'That saved card could not be used. Please choose another card.' });
      return json(200, { ok: true, token: 'tok_af_demo_000000000000001', status: 'pending', cardSaved: !!body.saveCard });
    }
    if (u.pathname === '/api/square-pay') return json(200, { ok: true, amount: 36, feeCents: 0, method: 'card', frequency: 'once', fund: 'Where it is needed most', status: 'paid', founderNumber: null, receiptSent: true });
    return json(404, { ok: false });
  });
  await page.addInitScript(fakeSquare);
  if (opts.session) { await page.addInitScript(fakeSupabase); await page.addInitScript(([k, v]) => localStorage.setItem(k, v), [SESSION_KEY, opts.session]); }
  return page;
}
const text = (page, sel) => page.locator(sel).first().innerText().catch(() => '');
const shot = async (page, sel, name) => {
  await page.addStyleTag({ content: '.site-header{position:absolute !important}.x-progress{display:none !important}' });
  await page.waitForTimeout(450);
  await page.locator(sel).first().screenshot({ path: path.join(out, name) });
};
async function toStep3(page, url = '/donate.html?demo=1&amount=36') {
  await page.goto(base + url);
  await page.click('[data-pane="1"] [data-next="2"]');
  await page.fill('#g-first', 'Dana'); await page.fill('#g-last', 'Cohen');
  if (!(await page.$eval('#g-email', (e) => e.readOnly))) await page.fill('#g-email', 'guest@example.org');
  await page.click('[data-pane="2"] [data-next="3"]');
  await page.waitForSelector('#give-card div', { state: 'attached' });
}

/* ================================================================ 1. a guest never sees saved cards */
{
  const page = await newPage();
  await toStep3(page);
  await page.waitForTimeout(500);
  check(!(await page.isVisible('#d-saved')), 'guest: no saved-cards list');
  check(!(await page.isVisible('#d-save-wrap')), 'guest: no "Save this card" box');
  check(page.__cardsCalls.length === 0, 'guest: /api/donor-cards is never called');
  await page.click('#give-submit');
  await page.waitForURL(/thank-you\.html/);
  const p = page.__pay[0];
  check(p && p.body.token === 'cnon:fake-token-0000000000' && p.body.savedCardId === undefined && p.body.saveCard === undefined && p.auth === '', 'guest: pays with the new card token, no savedCardId, no saveCard, no Authorization header');
  check(page.__log.length === 0, 'guest: no script errors ' + page.__log.join('; '));
  await page.context().close();
}

/* ================================================================ 2. signed in with saved cards: one click gives */
{
  const page = await newPage({ session: memberSession('dana@example.org') });
  await toStep3(page);
  await page.waitForSelector('#d-saved:not([hidden])');
  const labels = await page.$$eval('#d-saved-opts label', (ls) => ls.map((l) => l.innerText.replace(/\s+/g, ' ').trim()));
  check(labels.length === 3 && /^Visa ending 4242/.test(labels[0]) && /^Mastercard ending 5454/.test(labels[1]) && labels[2] === 'Use a different card', 'saved cards listed above "Use a different card": ' + labels.join(' | '));
  check(await page.$eval('#d-saved-opts input', (r) => r.checked), 'the first saved card is already chosen');
  check(!(await page.isVisible('#d-card-wrap')) && !(await page.isVisible('#d-pay')) && !(await page.isVisible('#d-save-wrap')), 'with a saved card chosen: no card form, no payment-method choice, no save box');
  check(/Give \$36/i.test(await text(page, "#give-submit")) && /Visa ending 4242 is charged/.test(await text(page, '#s-notice')), 'button and notice name the card: ' + (await text(page, '#give-submit')) + ' / ' + (await text(page, '#s-notice')));
  check(page.__cardsCalls.length === 1 && page.__cardsCalls[0].auth === 'Bearer member-token' && page.__cardsCalls[0].body.action === 'list', 'the list is asked for with the member token');
  await shot(page, '#give', 'step3-saved-cards-1280.png');
  await page.click('#give-submit');
  await page.waitForURL(/thank-you\.html/);
  const p = page.__pay[0];
  check(p && p.body.savedCardId === 'ccof:visa-4242' && p.body.token === undefined && p.auth === 'Bearer member-token', 'one click: savedCardId sent (no card token), with the member token');
  check(JSON.parse(await page.evaluate(() => sessionStorage.getItem('af-verify') || '[]')).length === 1, 'verifyBuyer was run');
  check(page.__intake[0].body.email === 'dana@example.org' && !('saved_card' in page.__intake[0].body) && !('save_card' in page.__intake[0].body), 'the stored gift is under the account email and carries no saved-card fields');
  check(page.__log.length === 0, 'signed in: no script errors ' + page.__log.join('; '));
  await page.context().close();
}

/* ================================================================ 3. the verification asks Square to CHARGE the saved card */
{
  const page = await newPage({ session: memberSession('dana@example.org') });
  await toStep3(page);
  await page.waitForSelector('#d-saved:not([hidden])');
  await page.check('#d-saved-opts input[value="ccof:mc-5454"]', { force: true });
  await page.click('#give-submit');
  await page.waitForURL(/thank-you\.html/);
  const v = JSON.parse(await page.evaluate(() => sessionStorage.getItem('af-verify') || '[]'));
  check(v.length === 1 && v[0].src === 'ccof:mc-5454' && v[0].intent === 'CHARGE' && v[0].amount === '36.00', 'verifyBuyer(cardId, { intent: CHARGE, amount 36.00 }) for the chosen saved card: ' + JSON.stringify(v));
  await page.context().close();
}

/* ================================================================ 4. a different card, with the optional save box */
{
  const page = await newPage({ session: memberSession('dana@example.org') });
  await toStep3(page);
  await page.waitForSelector('#d-saved:not([hidden])');
  await page.check('#d-saved-opts input[value=""]', { force: true });
  await page.waitForSelector('#d-card-wrap:not([hidden])');
  check(await page.isVisible('#d-save-wrap') && !(await page.isChecked('#g-save')), '"Use a different card": the card form and an UNTICKED "Save this card" box');
  check(/Save this card for faster giving next time/.test(await text(page, '#d-save-wrap')), 'save box wording: ' + (await text(page, '#d-save-wrap')).slice(0, 90));
  await shot(page, '#give', 'step3-new-card-save-box-1280.png');
  await page.click('#give-submit');
  await page.waitForURL(/thank-you\.html/);
  let p = page.__pay[0];
  check(p.body.token === 'cnon:fake-token-0000000000' && p.body.saveCard === undefined, 'box left unticked: the card is NOT saved (saveCard not sent)');
  await page.goto(base + '/donate.html?demo=1&amount=36');
  await page.click('[data-pane="1"] [data-next="2"]'); await page.click('[data-pane="2"] [data-next="3"]');
  await page.waitForSelector('#d-saved:not([hidden])');
  await page.check('#d-saved-opts input[value=""]', { force: true });
  await page.check('#g-save', { force: true });
  await page.click('#give-submit');
  await page.waitForURL(/thank-you\.html/);
  p = page.__pay[page.__pay.length - 1];
  check(p.body.saveCard === true && p.auth === 'Bearer member-token' && p.body.savedCardId === undefined, 'box ticked: saveCard true, with the member token');
  await page.context().close();
}

/* ================================================================ 5. monthly: a note instead of the box; saved cards still offered */
{
  const page = await newPage({ session: memberSession('dana@example.org') });
  await toStep3(page, '/donate.html?demo=1&amount=36');
  await page.click('#d-change'); await page.click('#d-edit [data-freq="monthly"]'); await page.click('#d-edit-done');
  await page.waitForSelector('#d-saved:not([hidden])');
  await page.check('#d-saved-opts input[value=""]', { force: true });
  check(!(await page.isVisible('#d-save-wrap')) && await page.isVisible('#d-save-note'), 'monthly, new card: no checkbox, a note that the card stays on file for the monthly gift');
  await page.context().close();
}

/* ================================================================ 6. a refused saved card falls back to the normal card form */
{
  const page = await newPage({ session: memberSession('dana@example.org'), payRefuse: true });
  await toStep3(page);
  await page.waitForSelector('#d-saved:not([hidden])');
  await page.click('#give-submit');
  await page.waitForSelector('#give-error:not([hidden])');
  check(/could not be used/.test(await text(page, '#give-error')) && !(await page.isVisible('#d-saved')) && await page.isVisible('#d-card-wrap'), 'refused saved card: message shown, list removed, normal card form offered');
  await page.context().close();
}

/* ================================================================ 7. signed in, no saved cards, or cards switched off: nothing changes except the save box */
{
  const page = await newPage({ session: memberSession('dana@example.org'), noCards: true });
  await toStep3(page);
  await page.waitForTimeout(500);
  check(!(await page.isVisible('#d-saved')) && await page.isVisible('#d-card-wrap') && await page.isVisible('#d-save-wrap'), 'signed in, no cards yet: normal form plus the optional save box');
  await page.context().close();
  const p2 = await newPage({ session: memberSession('dana@example.org'), cardsDown: true });
  await toStep3(p2);
  await p2.waitForTimeout(500);
  check(!(await p2.isVisible('#d-saved')) && await p2.isVisible('#d-card-wrap'), 'cards API unavailable: the normal card form, no error');
  await p2.context().close();
}

/* ================================================================ 8. mobile screenshot of step 3 */
{
  const page = await newPage({ session: memberSession('dana@example.org'), viewport: { width: 390, height: 900 } });
  await toStep3(page);
  await page.waitForSelector('#d-saved:not([hidden])');
  await shot(page, '#give', 'step3-saved-cards-390.png');
  check(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'mobile: no sideways scroll');
  await page.context().close();
}

/* ================================================================ 9. member app, Payment methods card (demo mode) */
{
  const page = await newPage({ viewport: { width: 1280, height: 1100 } });
  await page.goto(base + '/account.html?demo=1#giving');
  await page.waitForSelector('#g-cards li b');
  check(/Visa ending 4242/.test(await text(page, '#g-cards')) && /Expires 12\/28/.test(await text(page, '#g-cards')), 'My giving: Payment methods lists Visa ending 4242');
  await shot(page, '#g-methods', 'account-payment-methods-1280.png');
  await page.click('#g-card-add');
  check(await page.isVisible('#g-card-form'), 'Add a card opens the card form');
  await shot(page, '#g-methods', 'account-add-a-card-1280.png');
  await page.click('#g-card-save');
  await page.waitForSelector('#g-cards li:nth-child(2)');
  check(/Mastercard ending 5454/.test(await text(page, '#g-cards')) && /was saved/.test(await text(page, '#g-cards-msg')), 'Save card adds it to the list');
  await page.click('#g-cards li:nth-child(2) [data-card-remove]');
  check(await page.isVisible('[data-card-remove-yes]'), 'Remove asks "Yes, remove" first');
  await page.click('[data-card-remove-no]');
  check((await page.$$('#g-cards li')).length === 2, 'Keep it leaves the card');
  await page.click('#g-cards li:nth-child(2) [data-card-remove]'); await page.click('[data-card-remove-yes]');
  await page.waitForFunction(() => document.querySelectorAll('#g-cards li').length === 1);
  check(/The card was removed/.test(await text(page, '#g-cards-msg')), 'Remove: the card leaves the list');
  page.once('dialog', (d) => d.dismiss());
  await page.click('#g-cards li:nth-child(1) [data-card-remove]'); await page.click('[data-card-remove-yes]');
  await page.waitForTimeout(400);
  check((await page.$$('#g-cards li')).length === 1 && /kept/.test(await text(page, '#g-cards-msg')), 'a card that pays the monthly gift asks again, and "Cancel" keeps it');
  check(page.__log.length === 0, 'account: no script errors ' + page.__log.join('; '));
  await page.setViewportSize({ width: 390, height: 900 });
  await shot(page, '#g-methods', 'account-payment-methods-390.png');
  await page.context().close();
}

await browser.close(); site.close();
console.log(results.join('\n'));
const bad = results.filter((r) => r.startsWith('FAIL')).length;
console.log(bad ? bad + ' FAILED' : 'all ' + results.length + ' browser checks passed');
process.exit(bad ? 1 : 0);
