// Lane O: the member app (account.html, trainings.html, js/portal.js, js/member-app.js, css/member-app.css). Offline.
// Run: node --test tests/o/
// The browser half (clicking through every section, at 1440 and 390) is tests/o/shots.mjs; it needs Playwright.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const read = (f) => fs.readFileSync(new URL('../../' + f, import.meta.url), 'utf8');
const html = read('account.html'), portal = read('js/portal.js'), shell = read('js/member-app.js'), css = read('css/member-app.css');
const DASHES = new RegExp('[\\u2013\\u2014]|&mdash;|&#8212;|&ndash;|&#8211;');

test('account.html has every element js/portal.js and js/member-app.js look up by id', () => {
  for (const js of [portal, shell]) {
    for (const id of new Set([...js.matchAll(/\$\('#([\w-]+)'\)/g)].map((m) => m[1]))) assert.ok(html.includes('id="' + id + '"'), '#' + id + ' is in account.html');
  }
  for (const v of ['offline', 'auth', 'newpw', 'me']) assert.match(html, new RegExp('data-view="' + v + '"'));
  for (const p of ['home', 'classes', 'giving', 'profile']) assert.match(html, new RegExp('data-panel="' + p + '"'));
  // The forms portal.js reads by name.
  for (const n of ['email', 'password', 'full_name', 'phone', 'current']) assert.match(html, new RegExp('name="' + n + '"'));
});

test('signed in, the public shell is gone: no shared header, footer, sticky bar or help widget on the page', () => {
  assert.ok(!/class="site-header"|class="site-footer"/.test(html), 'no public header or footer markup');
  assert.ok(!/js\/(main|motion|widget)\.js/.test(html), 'the scripts that draw the public menu, sticky bar and help widget are not loaded');
  const order = ['js/vendor/supabase.js', 'js/config.js', 'js/member-app.js', 'js/portal.js'].map((s) => html.indexOf('<script src="' + s + '"') > 0 ? html.indexOf('<script src="' + s + '"') : html.indexOf('<script src="' + s + '?v='));
  assert.ok(order.every((i, k) => i > 0 && (k === 0 || i > order[k - 1])), 'Supabase, config, member-app, then portal');
  assert.match(html, /css\/member-app\.css/);
});

test('app bar: original shield, "JDF Members", Home, Classes, My giving, Ambassador, Profile, name, Back to site, Sign out; phone tab bar', () => {
  const bar = html.slice(html.indexOf('<header class="m-bar"'), html.indexOf('</header>', html.indexOf('<header class="m-bar"')));
  assert.match(bar, /src="images\/icon-shield\.png[^"]*"/);
  assert.match(bar, /<span>JDF Members<\/span>/);
  assert.deepEqual([...bar.matchAll(/data-route="(\w+)">([^<]+)</g)].map((m) => m[2]), ['Home', 'Classes', 'My giving', 'Ambassador', 'Profile']);   // lane campaign added Ambassador
  assert.match(bar, /id="m-name"/); assert.match(bar, /<a href="index\.html"( class="m-back")?>Back to site<\/a>/); assert.match(bar, /data-signout>Sign out</);
  const tabs = html.slice(html.indexOf('<nav class="m-tabs"'), html.indexOf('</nav>', html.indexOf('<nav class="m-tabs"')));
  assert.deepEqual([...tabs.matchAll(/data-route="(\w+)"/g)].map((m) => m[1]), ['home', 'classes', 'giving', 'ambassador', 'profile']);
  assert.match(css, /\.m-tabs \{\s*display: grid;[^}]*position: fixed;[^}]*bottom: 0/, 'phone tab bar fixed at the bottom');
  assert.match(css, /\.m-bar \.m-nav \{ display: none; \}/, 'phone hides the top navigation');
});

test('sign out ends the session and returns to the public home page', () => {
  assert.match(portal, /function signOut\(\) \{\s*var home = function \(\) \{ location\.href = 'index\.html'; \};\s*db\.auth\.signOut\(\)\.then\(home, home\);/);
  assert.match(portal, /\$\$\('\[data-signout\]'\)\.forEach\(function \(b\) \{ b\.addEventListener\('click', signOut\); \}\)/);
});

test('the 911 line is visible in both states, and on the forwarding page', () => {
  const foots = [...html.matchAll(/<footer class="m-foot[^"]*" data-shell="(in|out)">([\s\S]*?)<\/footer>/g)];
  assert.deepEqual(foots.map((m) => m[1]).sort(), ['in', 'out']);
  for (const f of foots) assert.match(f[2], /In an emergency, call <a href="tel:911">911<\/a> first\./);
  assert.match(html.slice(0, html.indexOf('<main')), /href="tel:911"[^>]*>Call 911</, 'signed out: Call 911 in the bar');
  assert.match(read('trainings.html'), /href="tel:911"/);
});

test('a route name is only ever the id of a zero-height anchor at the top, so #classes or #giving never scrolls the page', () => {
  for (const r of ['home', 'classes', 'giving', 'profile']) {
    assert.equal((html.match(new RegExp('id="' + r + '"', 'g')) || []).length, 1, r);
    assert.ok(html.includes('<span class="m-anchor" id="' + r + '"></span>'), r + ' is an anchor, not a section');
  }
  assert.ok(html.indexOf('class="m-anchor"') < html.indexOf('data-panel="home"'), 'anchors sit above every section');
  assert.match(css, /\.m-app \.m-anchor \{ display: block; height: 0; scroll-margin-top: 400px; \}/);
});

test('the class location rule is unchanged: only what session_locations returns is drawn, and Home never prints it', () => {
  // The schedule query never asks for a venue or address; locations come only from the session_locations table,
  // whose policy (db/training.sql) returns a row only for an approved member's confirmed seat inside the window.
  assert.match(portal, /var COLS = 'id,title,starts_at,ends_at,capacity,price_cents,area,training_tracks\(name,audience\)';/);
  assert.match(portal, /db\.from\('session_locations'\)\.select\('session_id,venue,address,arrival_notes'\)/);
  assert.equal((portal.match(/loc\.(venue|address)/g) || []).length, 2, 'venue and address appear in exactly one template');
  const home = portal.slice(portal.indexOf("app.update('classes', {"), portal.indexOf('}, function () {', portal.indexOf("app.update('classes', {")));
  assert.ok(home.length > 100 && !/\.address|\.venue|arrival_notes/.test(home), 'what Home gets carries no address');
  assert.ok(!/venue|\.address|address:|arrival/.test(shell.slice(shell.indexOf("'use strict'"), shell.indexOf('/* ---------------- demo data'))), 'the shell itself never touches an address');
  // Only an approved member sees the schedule or can register; the database enforces it, the page explains it.
  assert.match(portal, /if \(!approved\) \{ list\.innerHTML = '<p class="p-empty">The schedule appears here once your account is approved\.<\/p>'; \}/);
});

test('existing behaviour kept: sign-in stays on the page, waitlist and too-many-attempts messages, staff link, emails notified', () => {
  const acct = portal.slice(portal.indexOf('function account()'), portal.indexOf('function giving('));
  assert.ok(!/location\.href = 'trainings\.html'/.test(acct));
  assert.match(acct, /start\(r\.data\.session\);/);
  assert.ok(portal.includes('too_many_attempts') && portal.includes('Please contact JDF to join this class.'));
  assert.match(portal, /The session is full\. You are on the waitlist, and we will email you if a seat opens\./);
  assert.match(portal, /notify\(c, 'cancelled'\);/); assert.match(portal, /notify\(r\);/);
  assert.match(portal, /if \(me\.role === 'staff'\) \$\('#p-admin-link'\)\.hidden = false;/);
  assert.match(portal, /db\.rpc\('update_my_profile', \{ p_full_name: name, p_phone: phone \}\)/);
  assert.match(portal, /emailRedirectTo: location\.origin \+ '\/account\.html'/);
  // Every call to our /api uses the token of the moment, not one captured at page load.
  assert.match(portal, /function api\(path, body\) \{\s*return db\.auth\.getSession\(\)/);
});

test('copy rules: no em or en dashes, no secret keys, in every file this lane owns', () => {
  for (const f of ['account.html', 'trainings.html', 'js/portal.js', 'js/member-app.js', 'css/member-app.css', 'css/portal.css', 'api/donor-preferences.js', 'api/donor-giving.js', 'api/donor-subscription.js']) {
    const s = read(f);
    assert.ok(!DASHES.test(s), f + ' has a dash');
    if (!f.startsWith('api/')) assert.ok(!/sb_secret_|service_role|SERVICE_ROLE/.test(s), f + ' mentions a secret key');
  }
});

/* ---------------- trainings.html forwards ---------------- */
function forward(search, hash) {
  const s = read('trainings.html');
  const code = s.match(/<script>([\s\S]*?)<\/script>/)[1];
  let to = null;
  vm.runInNewContext(code, { location: { search, hash, replace: (u) => { to = u; } } });
  return to;
}
test('trainings.html: every old link lands on account.html#classes, and an email sign-in link keeps its data', () => {
  assert.equal(forward('', ''), 'account.html#classes');
  assert.equal(forward('?demo=1', ''), 'account.html?demo=1#classes');
  assert.equal(forward('?code=abc', ''), 'account.html?code=abc#classes', 'a PKCE code in the query is passed on');
  assert.equal(forward('', '#access_token=t&refresh_token=r&type=signup'), 'account.html?go=classes#access_token=t&refresh_token=r&type=signup');
  assert.equal(forward('', '#error=access_denied&error_description=expired'), 'account.html?go=classes#error=access_denied&error_description=expired');
  assert.equal(forward('?x=1', '#type=recovery&access_token=t'), 'account.html?x=1&go=classes#type=recovery&access_token=t');
  const t = read('trainings.html');
  assert.match(t, /<noscript><meta http-equiv="refresh" content="0; url=account\.html#classes"><\/noscript>/);
  assert.ok(!/portal\.js|supabase|config\.js/.test(t.replace(/<!--[\s\S]*?-->/g, '')), 'loads nothing else');
  assert.match(portal, /if \(page === 'trainings'\) \{ location\.replace\('account\.html#classes'\); return; \}/, 'an old cached trainings.html that still runs portal.js forwards too');
});

/* ---------------- member-app.js: demo gate and the sample data ---------------- */
function loadShell(hostname, search) {
  const sentinel = { createClient: () => 'REAL' };
  const el = { classList: { add() {}, contains: () => false } };
  const ctx = {
    document: { body: el, documentElement: el, querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, getElementById: () => null },
    location: { hostname, search, hash: '', pathname: '/account.html' }, history: { replaceState() {} },
    matchMedia: () => ({ matches: true }), addEventListener() {}, scrollTo() {}, fetch: () => 'REAL_FETCH', supabase: sentinel,
    Intl, Date, URLSearchParams, Promise, setTimeout, JSON, Number, String, Math, Object, Array, console,
  };
  ctx.window = ctx;
  vm.runInNewContext(shell, ctx);
  return { app: ctx.JDF_APP, ctx, sentinel };
}

test('demo mode only on localhost or 127.0.0.1 with ?demo=1; anywhere else the real client and fetch are untouched', () => {
  const allowed = loadShell('example.org', '').app._demoAllowed;
  assert.equal(allowed('localhost', '?demo=1'), true);
  assert.equal(allowed('127.0.0.1', '?x=2&demo=1'), true);
  for (const [h, s] of [['www.lajdf.com', '?demo=1'], ['lajdf.com', '?demo=1'], ['jdf-preview.vercel.app', '?demo=1'], ['localhost.evil.example', '?demo=1'], ['localhost', ''], ['localhost', '?demo=10'], ['localhost', '?nodemo=1']]) {
    assert.equal(allowed(h, s), false, h + s);
  }
  const prod = loadShell('www.lajdf.com', '?demo=1');
  assert.equal(prod.app.demo, false);
  assert.equal(prod.ctx.supabase, prod.sentinel, 'production keeps the real Supabase client');
  assert.equal(prod.ctx.fetch(), 'REAL_FETCH', 'production keeps the real fetch');
  const local = loadShell('127.0.0.1', '?demo=1');
  assert.equal(local.app.demo, true);
  assert.notEqual(local.ctx.supabase, local.sentinel, 'localhost demo swaps in the sample client');
});

test('demo sample data keeps the real rules: schedule for approved members only, a venue only for a confirmed seat inside 48 hours', async () => {
  const { app } = loadShell('example.org', '');
  const f = app._fake({ now: Date.now() });
  const plain = (x) => JSON.parse(JSON.stringify(x));   // arrays from the vm realm
  const venues = () => plain(f.rows('session_locations').map((l) => l.session_id));
  assert.deepEqual(venues(), ['s1'], 'confirmed seat tomorrow: shown; waitlist seat: not shown');
  assert.equal((await f.client.rpc('register_for_session', { p_session: 's3' })).data, 'confirmed');
  assert.deepEqual(venues(), ['s1'], 'a confirmed seat eight days away: not yet');
  assert.equal((await f.client.rpc('register_for_session', { p_session: 's2' })).data, 'waitlist', 'a full session puts you on the waitlist');
  await f.client.rpc('cancel_registration', { p_session: 's1' });
  assert.deepEqual(venues(), [], 'cancelled: the venue is gone');
  const p = app._fake({ now: Date.now(), as: 'pending' });
  assert.deepEqual(plain(p.rows('training_sessions')), [], 'pending: no schedule');
  assert.equal((await p.client.rpc('register_for_session', { p_session: 's1' })).error.message, 'not_approved');
  assert.deepEqual(plain(p.rows('session_locations')), []);
  const gate = await app._fake({ signedIn: false }).client.auth.getSession();
  assert.equal(gate.data.session, null, '&signed=out starts at the sign-in screen');
});

test('demo receipts, statement and monthly actions answer like the real endpoints', async () => {
  const f = loadShell('example.org', '').app._fake({ now: Date.now() });
  const call = async (u, b) => (await f.api(u, { body: JSON.stringify(b) })).body;
  const s = await call('/api/donor-giving', { action: 'summary' });
  assert.equal(s.gifts.length, 11); assert.ok(s.year_total_cents > 0 && s.lifetime_cents >= s.year_total_cents);
  assert.match((await call('/api/donor-giving', { action: 'receipt', id: s.gifts[0].id })).html, /Demo: sample data/);
  const sub = s.subscriptions[0].id;
  assert.equal((await call('/api/donor-subscription', { action: 'change_amount', subscription_id: sub, amount_cents: 3600 })).error, 'same_amount');
  assert.equal((await call('/api/donor-subscription', { action: 'change_amount', subscription_id: sub, amount_cents: 5000 })).amount_cents, 5000);
  assert.equal((await call('/api/donor-subscription', { action: 'pause', subscription_id: 'someone-else' })).error, 'not_found');
  assert.equal((await call('/api/donor-preferences', { action: 'set', alerts: true })).alerts, true);
});
