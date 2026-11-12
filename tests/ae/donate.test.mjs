// Lane AE: the donate flow, the thank-you account card and the account page prefill.
// Run: node --test tests/ae/*.test.mjs     Plain node, no network, no browser (tests/ae/browser.mjs drives the real pages).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const DASH = new RegExp('[' + String.fromCharCode(0x2013, 0x2014) + ']');

/* js/donate.js run with no form on the page: only its helpers. */
function donateHelpers() {
  const window = { __JDF_TEST__: {} };
  vm.runInNewContext(read('js/donate.js'), { window, document: { getElementById: () => null }, URL, URLSearchParams });
  return window.__JDF_TEST__.donate;
}

test('signed-in member: the session the member app stored is read for the email only', () => {
  const D = donateHelpers();
  assert.equal(D.sessionKey('https://tzxfibpdqpxdoedyoclj.supabase.co'), 'sb-tzxfibpdqpxdoedyoclj-auth-token');
  assert.equal(D.sessionKey('not a url'), '');
  const now = 1_800_000_000;
  const s = { access_token: 'tok', refresh_token: 'r', expires_at: now + 600, user: { email: ' Dana@Example.org ', user_metadata: { full_name: 'Dana Cohen', phone: '(310) 555-0142' } } };
  assert.deepEqual(JSON.parse(JSON.stringify(D.sessionFrom(JSON.stringify(s), now))), { email: 'dana@example.org', token: 'tok', name: 'Dana Cohen', phone: '(310) 555-0142' });
  // An expired access token with a refresh token: still signed in, but the token is not sent.
  assert.equal(D.sessionFrom(JSON.stringify(Object.assign({}, s, { expires_at: now - 5 })), now).token, '');
  assert.equal(D.sessionFrom(JSON.stringify(Object.assign({}, s, { expires_at: now - 5, refresh_token: '' })), now), null, 'expired and no refresh token: signed out');
  assert.equal(D.sessionFrom(JSON.stringify({ currentSession: s }), now).email, 'dana@example.org', 'older layout');
  for (const bad of [null, '', '{', '{}', JSON.stringify({ user: { email: 'nope' }, refresh_token: 'r' }), JSON.stringify({ user: {}, refresh_token: 'r' })]) assert.equal(D.sessionFrom(bad, now), null, String(bad));
  assert.deepEqual(JSON.parse(JSON.stringify(D.splitName('Dana  Ruth Cohen'))), { first: 'Dana', last: 'Ruth Cohen' });
  assert.deepEqual(JSON.parse(JSON.stringify(D.splitName(''))), { first: '', last: '' });
});

test('thank-you handoff: only for this gift token, only for a few hours', () => {
  const D = donateHelpers();
  const at = 1_800_000_000_000;
  const raw = JSON.stringify({ t: 'tok_abcdefghijklmnopqrstu', email: 'Dana@Example.org', first_name: 'Dana', last_name: 'Cohen', phone: '', frequency: 'monthly', signed_in: false, at });
  const h = D.handoffFrom(raw, 'tok_abcdefghijklmnopqrstu', at + 60_000);
  assert.equal(h.email, 'dana@example.org'); assert.equal(h.frequency, 'monthly'); assert.equal(h.first_name, 'Dana');
  assert.equal(D.handoffFrom(raw, 'another_token_abcdefghij', at + 60_000), null, 'another gift');
  assert.equal(D.handoffFrom(raw, 'tok_abcdefghijklmnopqrstu', at + 7 * 3600_000), null, 'too old');
  assert.equal(D.handoffFrom(raw, '', at), null);
  assert.equal(D.handoffFrom('nonsense', 'tok_abcdefghijklmnopqrstu', at), null);
  assert.equal(D.signupUrl('dana+gift@example.org'), 'account.html#signup?email=dana%2Bgift%40example.org');
  assert.equal(D.signupUrl('nope'), 'account.html#signup');
});

test('sign-up answers: an existing account is recognised whichever way Supabase says it', () => {
  const D = donateHelpers();
  assert.equal(D.signupOutcome({ data: { user: { id: 'x', identities: [] }, session: null }, error: null }), 'exists');
  assert.equal(D.signupOutcome({ data: {}, error: { message: 'User already registered', status: 422 } }), 'exists');
  assert.equal(D.signupOutcome({ data: {}, error: { message: 'x', code: 'user_already_exists' } }), 'exists');
  assert.equal(D.signupOutcome({ data: { user: { id: 'x', identities: [{ id: 'i' }] }, session: null }, error: null }), 'confirm');
  assert.equal(D.signupOutcome({ data: { user: { id: 'x' }, session: { access_token: 't' } }, error: null }), 'signed_in');
  assert.equal(D.signupOutcome({ data: {}, error: { message: 'For security purposes, you can only request this after 30 seconds', status: 429 } }), 'slow');
  assert.equal(D.signupOutcome({ data: {}, error: { message: 'Password should be at least 10 characters' } }), 'password');
  assert.equal(D.signupOutcome({ data: {}, error: { message: 'boom' } }), 'error');
  assert.equal(D.signupOutcome(null), 'error');
});

test('donate.html step 2: email first, then name, then phone; the sign-in password is never sent with the gift', () => {
  const h = read('donate.html');
  const pane2 = h.slice(h.indexOf('data-pane="2"'), h.indexOf('data-pane="3"'));
  const at = (id) => pane2.indexOf('id="' + id + '"');
  assert.ok(at('g-email') > 0 && at('g-email') < at('g-first') && at('g-first') < at('g-last') && at('g-last') < at('g-phone'), 'order: email, first, last, phone');
  assert.match(pane2, /Have an account\? <button type="button" class="d-link" id="d-signin-open"/);
  const pw = /<input id="g-pw"[^>]*>/.exec(pane2)[0];
  assert.ok(!/\sname=/.test(pw), 'the password field has no name, so FormData never includes it');
  assert.match(pw, /type="password"/);
  for (const id of ['g-first', 'g-last', 'g-email', 'g-phone']) assert.equal((h.match(new RegExp('id="' + id + '"', 'g')) || []).length, 1, id + ' once (tests and autofill use the ids)');
});

test('donate.html review: an inline Change for amount and once/monthly, wired to the live total', () => {
  const h = read('donate.html');
  const pane3 = h.slice(h.indexOf('data-pane="3"'), h.indexOf('<noscript>'));
  assert.match(pane3, /<button type="button" class="d-change" id="d-change" aria-expanded="false" aria-controls="d-edit">Change<\/button>/);
  assert.match(pane3, /<div class="d-edit" id="d-edit" role="group" aria-label="Change your gift" hidden>/);
  assert.match(pane3, /class="d-edit-freq"/); assert.match(pane3, /class="d-edit-amt"/);
  const js = read('js/donate.js');
  assert.match(js, /function setEdit\(on, quiet\)/);
  assert.match(js, /function reviewChanged\(\)[\s\S]{0,400}summary\(\);[\s\S]{0,300}applyMethod/, 'a change redraws the total, fee and button, and the payment choices');
  assert.match(js, /impact\(\);\n    reviewChanged\(\);\n  \}/, 'every amount change reaches the review');
  assert.match(js, /if \(n !== 3\) setEdit\(false, true\)/, 'leaving the review puts the controls back on step 1');
  assert.match(js, /if \(me\) o\.email = me\.email;/, 'a signed-in member always gives with the account email');
});

test('privacy: the donate page never asks whether an address has an account', () => {
  const js = read('js/donate.js');
  for (const bad of ['/auth/v1/admin', 'signInWithOtp', 'resetPasswordForEmail', "from('profiles')", 'rpc(']) assert.ok(!js.includes(bad), bad);
  // The only account calls are the visitor's own sign-in (password) and the thank-you sign-up.
  assert.equal((js.match(/db\.auth\.\w+/g) || []).sort().join(','), 'db.auth.signInWithPassword,db.auth.signUp');
  for (const f of ['js/donate.js', 'donate.html', 'thank-you.html', 'js/portal.js']) {
    const s = read(f);
    assert.ok(!/sb_secret_|service_role|SUPABASE_SERVICE_ROLE_KEY|SECRET_KEY/.test(s), f + ': no secret');
  }
});

test('thank-you.html: the account card, prefilled email, Create account or Maybe later; config loads before donate.js', () => {
  const h = read('thank-you.html');
  assert.match(h, /<section class="d-ac" id="ty-acct" aria-labelledby="ty-acct-h" hidden>/);
  assert.match(h, /Create your account to view receipts and manage your gift/);
  assert.match(h, /id="ty-ac-email" type="email"/); assert.match(h, /id="ty-ac-pw" type="password" autocomplete="new-password" minlength="10"/);
  assert.match(h, />Create account<\/button>/); assert.match(h, />Maybe later<\/button>/);
  assert.ok(h.indexOf('src="js/config.js"') > 0 && h.indexOf('src="js/config.js"') < h.indexOf('src="js/donate.js"'));
  const js = read('js/donate.js');
  assert.match(js, /Manage or change your monthly gift any time/);
  assert.match(js, /You already have an account\.<\/b> Sign in/);
  assert.match(js, /emailRedirectTo: location\.origin \+ '\/account\.html'/, 'the usual confirmation email, back to the account page');
});

test('no em or en dashes in what this lane wrote', () => {
  for (const f of ['donate.html', 'thank-you.html', 'js/donate.js', 'css/donate.css', 'js/portal.js', 'js/admin-people.js', 'api/admin-people.js', 'api/square-webhook.js'])
    assert.ok(!DASH.test(read(f)), f);
});

/* js/portal.js with a fake page: only the prefill reading and the address clean-up run. */
function portalWith(search, hash) {
  const calls = [];
  const window = {
    __JDF_TEST__: {}, JDF_CONFIG: { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_ANON_KEY: 'k' },
    supabase: { createClient: () => ({ auth: {} }) }, JDF_APP: { enter() {}, update() {} },
  };
  const document = { body: { getAttribute: () => 'none' }, querySelector: () => null, querySelectorAll: () => [] };
  const location = { search, hash, pathname: '/account.html', origin: 'https://www.lajdf.com' };
  const history = { replaceState: (a, b, url) => calls.push(url) };
  vm.runInNewContext(read('js/portal.js'), { window, document, location, history, URLSearchParams, URL, setTimeout, Promise, fetch: () => Promise.reject(new Error('no network')) });
  return { P: window.__JDF_TEST__.portal, calls };
}

test('account page: ?email= or #signup?email= prefills, then leaves the address bar', () => {
  const a = portalWith('', '#signup?email=Dana%2Bgift%40Example.org');
  assert.deepEqual(JSON.parse(JSON.stringify(a.P.prefillEmail('', '#signup?email=Dana%2Bgift%40Example.org'))), { email: 'dana+gift@example.org', signup: true });
  assert.deepEqual(a.calls, ['/account.html#signup']);
  const b = portalWith('?email=dana%40example.org', '#giving');
  assert.deepEqual(JSON.parse(JSON.stringify(b.P.prefillEmail('?email=dana%40example.org', '#giving'))), { email: 'dana@example.org', signup: false });
  assert.deepEqual(b.calls, ['/account.html#giving']);
  const c = portalWith('?go=classes&email=dana%40example.org', '');
  assert.deepEqual(c.calls, ['/account.html?go=classes']);
  for (const bad of ['?email=%3Cscript%3E', '?email=nope', '?email=' + 'a'.repeat(250) + '%40example.org']) {
    const d = portalWith(bad, '');
    assert.equal(d.P.prefillEmail(bad, '').email, '', bad);
    assert.deepEqual(d.calls, [], bad + ': nothing to clean');
  }
  assert.equal(portalWith('', '#signup').P.prefillEmail('', '#signup').signup, true);
  const js = read('js/portal.js');
  assert.match(js, /if \(prefill\.email\) \{ \$\('#su-email'\)\.value = prefill\.email; \$\('#si-email'\)\.value = prefill\.email; \}/);
});
