// Lane sample: sample mode (js/sample-mode.js, sample-data/*.json, sample.html).
// Off by default; when on, the site's /api calls and every Supabase call are answered in the browser and never reach the
// network; writes answer with a fake success; the sample figures add up; no real names in the sample data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const SM = require('../../js/sample-mode.js');
const fixture = (n) => JSON.parse(read('sample-data/' + n + '.json'));

function memStore() { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), _m: m }; }
function fakeWindow(search, pathname) {
  const calls = [];
  const el = () => ({ style: { setProperty() {} }, classList: { add() {}, remove() {} }, setAttribute() {}, appendChild() {}, insertBefore() {}, addEventListener() {}, querySelector: () => null });
  const realFetch = async (u) => {
    calls.push(String(u));
    const m = /^\/sample-data\/(\w+)\.json/.exec(String(u));
    if (m) return new Response(read('sample-data/' + m[1] + '.json'), { status: 200, headers: { 'Content-Type': 'application/json' } });
    return new Response('{"ok":true,"real":true}', { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const doc = { readyState: 'loading', addEventListener() {}, documentElement: el(), head: el(), body: null, createElement: el, getElementById: () => null };
  const win = { location: { search, pathname: pathname || '/give', hash: '', origin: 'https://www.lajdf.com', href: 'https://www.lajdf.com' + (pathname || '/give') + search }, document: doc,
    sessionStorage: memStore(), localStorage: memStore(), fetch: realFetch, addEventListener() {} };
  return { win, calls, realFetch };
}
// install() reads storage through the global window; point it at the fake one for the call.
function installOn(w) { const prev = globalThis.window; globalThis.window = w; try { return SM.install(w); } finally { globalThis.window = prev; } }

test('off by default: no flag means no fetch shim, no banner, nothing changed', () => {
  const { win, realFetch } = fakeWindow('');
  const on = installOn(win);
  assert.equal(on, false);
  assert.equal(win.fetch, realFetch, 'fetch is untouched');
  assert.equal(win.JDFSample.on, false);
  assert.equal(win.supabase, undefined);
  assert.equal(SM.flagFrom('?a=dana-cohen'), '');
  assert.equal(SM.flagFrom('?sample=1'), 'on');
  assert.equal(SM.flagFrom('?x=1&sample=0'), 'off');
});

test('?sample=1 turns it on for the tab; ?sample=0 turns it off and puts back what the pages stored', () => {
  const { win } = fakeWindow('?sample=1');
  win.localStorage.setItem('jdf_ambassador', 'before');
  assert.equal(installOn(win), true);
  assert.notEqual(win.fetch, undefined);
  assert.equal(win.sessionStorage.getItem('jdf_sample'), '1');
  win.localStorage.setItem('jdf_ambassador', '{"s":"dana-cohen"}');   // a sample page remembered a slug
  // the next page in the same tab, without the flag: still on
  const next = fakeWindow('');
  next.win.sessionStorage = win.sessionStorage; next.win.localStorage = win.localStorage;
  assert.equal(installOn(next.win), true);
  // and off again
  const off = fakeWindow('?sample=0');
  off.win.sessionStorage = win.sessionStorage; off.win.localStorage = win.localStorage;
  assert.equal(installOn(off.win), false);
  assert.equal(win.sessionStorage.getItem('jdf_sample'), null);
  assert.equal(win.localStorage.getItem('jdf_ambassador'), 'before');
});

test('when on, no /api or Supabase request leaves the browser; only the sample files are fetched', async () => {
  const { win, calls } = fakeWindow('?sample=1');
  installOn(win);
  const j = async (p, o) => (await win.fetch(p, o)).json();
  const give = await j('/api/ambassadors');
  assert.equal(give.campaign.raised_cents, 9640000);
  const dana = await j('/api/ambassadors?a=dana-cohen');
  assert.equal(dana.ambassador.display_name, 'Dana Cohen');
  assert.equal((await j('/api/donation-settings')).founders.taken, 7);
  assert.equal((await j('/api/testimonials')).testimonials.length, 2);
  assert.deepEqual(await j('https://tzxfibpdqpxdoedyoclj.supabase.co/rest/v1/gallery_photos?select=*'), []);
  await j('https://tzxfibpdqpxdoedyoclj.supabase.co/auth/v1/token?grant_type=password', { method: 'POST', body: '{}' });
  const intake = await j('/api/intake', { method: 'POST', body: JSON.stringify({ amount: 180 }) });
  assert.equal(intake.ok, true);
  const pay = await win.fetch('/api/square-pay', { method: 'POST', body: '{}' });
  assert.equal(pay.status, 403);
  assert.ok(calls.length > 0 && calls.every((u) => /^\/sample-data\/(public|member|staff)\.json/.test(u)), 'only sample files were fetched: ' + calls.join(', '));
  // anything else still goes to the network as before (fonts, images, other sites)
  await win.fetch('https://fonts.googleapis.com/css2');
  assert.equal(calls[calls.length - 1], 'https://fonts.googleapis.com/css2');
});

test('the Supabase client is a stand-in: only the sample logins sign in, and nothing reaches Supabase Auth', async () => {
  const { win, calls } = fakeWindow('?sample=1', '/account');
  installOn(win);
  const db = win.supabase.createClient('https://tzxfibpdqpxdoedyoclj.supabase.co', 'key');
  assert.equal((await db.auth.getSession()).data.session, null);
  const bad = await db.auth.signInWithPassword({ email: 'someone@lajdf.com', password: 'sample' });
  assert.ok(bad.error);
  const good = await db.auth.signInWithPassword({ email: 'sample.ambassador@example.org', password: 'sample' });
  assert.equal(good.error, null);
  assert.equal(good.data.session.user.email, 'sample.ambassador@example.org');
  const p = await db.from('profiles').select('*').eq('id', good.data.session.user.id).maybeSingle();
  assert.equal(p.data.full_name, 'Dana Cohen');
  const up = await db.auth.signUp({ email: 'new@example.org', password: 'x'.repeat(12) });
  assert.ok(up.error && !up.data.session, 'no accounts are made');
  await db.auth.signOut();
  assert.equal((await db.auth.getSession()).data.session, null);
  assert.equal(calls.length, 0);
});

test('writes answer with a fake success and the "nothing was saved" note; staff answers need the staff login', async () => {
  const toasts = [];
  let account = '';
  const real = [];
  const shim = SM.makeShim({ realFetch: async (u) => { real.push(u); return new Response('{}'); }, origin: 'https://www.lajdf.com', now: () => Date.now(), account: () => account,
    toast: (t) => toasts.push(t), member: () => null, load: async (n) => fixture(n) });
  const call = async (p, body) => { const r = await shim.fetch(p, { method: 'POST', body: JSON.stringify(body) }); return { status: r.status, j: await r.json() }; };
  assert.equal((await call('/api/admin-tools', { action: 'me' })).status, 401);
  account = 'ambassador';
  assert.equal((await call('/api/admin-tools', { action: 'me' })).j.error, 'not_staff');
  const me = await call('/api/ambassadors', { action: 'me' });
  assert.equal(me.j.ambassador.raised_cents, 864000);
  assert.equal(me.j.ambassador.gifts, 23);
  assert.equal(me.j.campaign.days_left, SM.DAYS_LEFT);
  const upd = await call('/api/ambassadors', { action: 'update', bio: 'New words' });
  assert.equal(upd.j.ok, true); assert.equal(upd.j.ambassador.bio, 'New words');
  const inv = await call('/api/ambassadors', { action: 'invite_send', people: [{ name: 'Pat', email: 'pat@example.org' }] });
  assert.equal(inv.j.results[0].result, 'sent');
  assert.equal(inv.j.people[0].email, 'pat@example.org');
  account = 'staff';
  const stats = await call('/api/admin-tools', { action: 'dashboard.stats' });
  assert.equal(stats.j.ok, true); assert.equal(stats.j.founders.taken, 7);
  for (const body of [{ action: 'ambassadors.set_status', id: 'x', status: 'approved' }, { action: 'invites.send', people: [] }, { action: 'merch.set_status', id: 'x', status: 'fulfilled' }, { action: 'campaign.save', goal_dollars: 1 }]) {
    const r = await call('/api/admin-tools', body);
    assert.equal(r.j.ok, true, body.action);
  }
  assert.equal((await call('/api/admin-people', { action: 'merge', from: 'a@example.org', into: 'b@example.org' })).j.ok, true);
  // a list with a filter that was not recorded still answers (the first list), without the "saved" note
  const n = toasts.length;
  const list = await call('/api/admin-tools', { action: 'ambassadors.list', q: 'zzz', limit: 25, offset: 0 });
  assert.ok(Array.isArray(list.j.rows) && list.j.rows.length > 0);
  assert.equal(toasts.length, n);
  assert.ok(toasts.filter((t) => /nothing was saved|no invitation was sent/i.test(t)).length >= 6);
  const csv = await shim.fetch('/api/admin-tools', { method: 'POST', body: JSON.stringify({ action: 'donations.list', format: 'csv' }) });
  assert.match(csv.headers.get('content-type'), /text\/csv/);
  assert.equal(real.length, 0);
});

test('timestamps move with the day it is shown; the campaign end date stays put', () => {
  const s = SM.shiftTimes({ at: '2026-12-06T10:00:00.000Z', ends_at: '2027-01-01T07:59:59.000Z', list: [{ paid_at: '2026-12-05T10:00:00.000Z' }], day: '2026-12-06' }, -86400e3);
  assert.equal(s.at, '2026-12-05T10:00:00.000Z');
  assert.equal(s.list[0].paid_at, '2026-12-04T10:00:00.000Z');
  assert.equal(s.ends_at, '2027-01-01T07:59:59.000Z');
  assert.equal(s.day, '2026-12-06');
  assert.equal(SM.canon({ b: 1, a: { d: 2, c: [1, { f: 1, e: 2 }] } }), '{"a":{"c":[1,{"e":2,"f":1}],"d":2},"b":1}');
});

test('the sample figures add up: $96,400 of $250,000 from 312 donors, a leaderboard inside it, Dana at $8,640 from 23', () => {
  const pub = fixture('public').responses;
  const g = pub['GET /api/ambassadors'].body;
  assert.equal(g.campaign.goal_cents, 25000000);
  assert.equal(g.campaign.raised_cents, 9640000);
  assert.equal(g.campaign.donors, 312);
  assert.ok(g.campaign.gifts >= g.campaign.donors);
  assert.ok(g.leaderboard.length >= 10 && g.leaderboard.length <= 12);
  const board = g.leaderboard.reduce((s, r) => s + r.raised_cents, 0);
  assert.ok(board <= g.campaign.raised_cents, 'leaderboard total is inside the campaign total');
  for (let i = 1; i < g.leaderboard.length; i++) assert.ok(g.leaderboard[i - 1].raised_cents >= g.leaderboard[i].raised_cents);
  const dana = pub['GET /api/ambassadors?a=dana-cohen'].body.ambassador;
  assert.equal(dana.raised_cents, 864000); assert.equal(dana.gifts, 23); assert.equal(dana.goal_cents, 1000000);
  assert.equal(g.recent.length, 10);
  assert.ok(g.recent.every((r) => r.name === 'Anonymous' || /^\p{L}+ \p{Lu}\.$/u.test(r.name)), 'names are "First L." or Anonymous');
  assert.ok(g.recent.some((r) => r.name === 'Anonymous') && g.recent.some((r) => r.name !== 'Anonymous'));
  assert.ok(g.recent.every((r) => r.amount_cents >= 18000 && r.amount_cents <= 1800000), 'recent gifts use the $180 to $18,000 presets');
  const span = Date.parse(g.recent[0].at) - Date.parse(g.recent[9].at);
  assert.ok(span <= 86400e3, 'the newest ten are from the last day');
  const f = pub['GET /api/donation-settings'].body.founders;
  assert.deepEqual([f.taken, f.total], [7, 18]);
  const t = pub['GET /api/testimonials'].body.testimonials;
  assert.equal(t.length, 2);
  assert.ok(t.every((x) => x.kind === 'quote' && /\(sample\)$/.test(x.person_label) && /^Sample quote/.test(x.quote)));
  // the staff side agrees
  const staff = fixture('staff').responses;
  assert.equal(staff['POST /api/admin-tools {"action":"dashboard.stats"}'].body.founders.taken, 7);
  const amb = staff['POST /api/admin-tools {"action":"ambassadors.list","limit":25,"offset":0}'].body.rows;
  for (const s of ['pending', 'approved', 'paused']) assert.ok(amb.some((a) => a.status === s), 'an ambassador who is ' + s);
  assert.ok(staff['POST /api/admin-people {"action":"people.duplicates"}'].body.groups.length >= 1, 'a duplicate pair to merge');
});

test('no real people, places or businesses in the sample data', () => {
  const all = ['public', 'member', 'staff'].map((n) => read('sample-data/' + n + '.json')).join('\n') + read('sample.html') + read('tools/sample/world.mjs');
  for (const bad of [/Ostfeld/i, /Sinai/i, /\bJared\b/, /\bArmand?\b/, /Pico/i, /Robertson/i, /Beverlywood/i, /\bDavid\b/, /\bBrandon\b/, /Demo Staff/, /\d{2,5} [A-Z][a-z]+ (Street|Ave|Avenue|Blvd|Boulevard|Road|Drive)\b/]) {
    assert.ok(!bad.test(all), 'sample data mentions ' + bad);
  }
  const emails = all.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi) || [];
  assert.ok(emails.every((e) => /@example\.(org|net)$/i.test(e) || /^info@lajdf\.com$/i.test(e)), 'only example addresses: ' + Array.from(new Set(emails.filter((e) => !/@example\.(org|net)$/i.test(e)))).join(', '));
  assert.ok(!/—/.test(read('sample.html') + read('js/sample-mode.js')), 'no em dashes');
});

test('the pages load the switch first; the hub is kept out of search', () => {
  for (const f of ['give.html', 'ambassador-join.html', 'account.html', 'admin.html', 'flyer.html', 'founders.html', 'index.html', 'donate.html', 'sample.html']) {
    const h = read(f), i = h.indexOf('js/sample-mode.js'), scripts = [...h.matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]);
    assert.ok(i > 0, f + ' loads js/sample-mode.js');
    assert.match(scripts[0], /^js\/sample-mode\.js/, f + ': sample-mode.js is the first script');
  }
  assert.match(read('sample.html'), /<meta name="robots" content="noindex, nofollow">/);
  assert.ok(!/sample/.test(read('sitemap.xml')));
  assert.match(read('robots.txt'), /^Disallow: \/sample$/m);
  assert.match(read('tools/apply-shell.py'), /'sample\.html'/);
  const sm = read('js/sample-mode.js');
  assert.match(sm, /name = 'robots'; robots\.content = 'noindex, nofollow'/);
  assert.match(sm, /Sample data\. Nothing here is real\. Giving is turned off\./);
  assert.match(sm, /Giving is turned off in sample mode/);
  assert.ok(!/fonts\.googleapis|supabase\.co\/|squareup/.test(sm.replace(/supabase\\\.\(co\|in\|net\)/, '')), 'the switch itself calls nothing outside the site');
});
