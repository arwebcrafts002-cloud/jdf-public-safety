// Lane N: the staff app's browser files and pure helpers. Offline. Run: node --test tests/n/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const read = (f) => fs.readFileSync(new URL('../../' + f, import.meta.url), 'utf8');
const U = require('../../js/staff-app.js');
const MINE = ['admin.html', 'admin-donations.html', 'admin-people.html', 'admin-email.html', 'css/staff-app.css', 'js/staff-app.js', 'js/admin-people.js', 'js/admin-donations.js',
  'js/admin-messages.js', 'js/admin-classes.js', 'js/admin-settings.js', 'js/admin-email.js', 'js/admin-redirect.js', 'db/staff-app.sql', 'api/admin-tools.js', 'api/admin-people.js'];

test('the staff shell has no public site chrome and carries the eight sections', () => {
  const h = read('admin.html');
  for (const bad of ['site-header', 'site-footer', 'p-hero', 'mobile-nav', 'js/widget.js', 'js/main.js', 'css/style.css', 'sticky-bar', 'Staff <span>tools']) assert.ok(!h.includes(bad), 'admin.html must not contain ' + bad);
  for (const r of ['dashboard', 'people', 'donations', 'classes', 'approvals', 'messages', 'email', 'settings']) assert.ok(h.includes('href="#' + r + '" data-nav="' + r + '"'), r);
  assert.ok(h.includes('images/icon-shield.png'), 'the flat shield (small logo rule, Brandon 13 Nov)');
  assert.match(h, /View site/); assert.match(h, /id="signout"/); assert.match(h, /robots" content="noindex/);
  assert.match(read('js/staff-app.js'), /signOut\(\)\.then\(function \(\) \{ location\.href = 'index\.html'/, 'sign out returns to the public home page');
});

test('every id the scripts look up exists in admin.html (composer) or is built by the view that uses it', () => {
  const h = read('admin.html'), js = read('js/admin-email.js');
  for (const id of new Set([...js.matchAll(/\$\('#([\w-]+)'\)/g)].map((m) => m[1]))) assert.ok(h.includes('id="' + id + '"'), '#' + id);
  const core = read('js/staff-app.js');
  for (const id of new Set([...core.matchAll(/\$\('#([\w-]+)'\)/g)].map((m) => m[1]))) {
    assert.ok(h.includes('id="' + id + '"') || core.includes('id="' + id + '"') || core.includes("id=\\\"" + id), '#' + id + ' in core');
  }
});

test('the old staff URLs forward to the right view', () => {
  for (const [f, to] of [['admin-donations.html', 'donations'], ['admin-people.html', 'people'], ['admin-email.html', 'email']]) {
    const h = read(f);
    assert.ok(h.includes('data-to="' + to + '"') && h.includes('url=admin.html#' + to) && h.includes('js/admin-redirect.js'), f);
    assert.ok(!h.includes('site-header'));
  }
  assert.match(read('js/admin-redirect.js'), /location\.replace\('admin\.html#'/);
});

test('old tab names in bookmarks land on their new home', () => {
  const p = (h) => U.parseHash(h);
  assert.deepEqual(p('#members'), { route: 'approvals', sub: '', q: {} });
  assert.deepEqual(p('#reports'), { route: 'messages', sub: '', q: { type: 'concern' } });
  assert.deepEqual(p('#widget').q, { type: 'widget' });
  assert.deepEqual(p('#founders'), { route: 'donations', sub: 'founders', q: {} });
  assert.deepEqual(p('#statements'), { route: 'donations', sub: 'statements', q: {} });
  assert.deepEqual(p('#square'), { route: 'settings', sub: 'square', q: {} });
  assert.deepEqual(p('#subscribers').q, { tag: 'Newsletter' });
  assert.equal(p('').route, 'dashboard'); assert.equal(p('#nonsense').route, 'dashboard'); assert.equal(p('#classes').route, 'classes');
});

test('hash routes round-trip, including an email in the path and filters', () => {
  const h = U.buildHash('people', 'dana+x@example.org', { tag: 'Monthly donor', q: '', sort: 'name' });
  assert.equal(h, '#people/dana%2Bx%40example.org?tag=Monthly%20donor&sort=name');
  assert.deepEqual(U.parseHash(h), { route: 'people', sub: 'dana+x@example.org', q: { tag: 'Monthly donor', sort: 'name' } });
  assert.deepEqual(U.parseHash('#donations?from=2026-11-01&to=2026-11-12').q, { from: '2026-11-01', to: '2026-11-12' });
});

test('sorting: a click on the same column flips, a new column starts where it says', () => {
  assert.deepEqual(U.nextSort({ sort: 'name', dir: 'asc' }, 'name'), { sort: 'name', dir: 'desc' });
  assert.deepEqual(U.nextSort({ sort: 'name', dir: 'desc' }, 'name'), { sort: 'name', dir: 'asc' });
  assert.deepEqual(U.nextSort({ sort: 'name', dir: 'asc' }, 'lifetime', 'desc'), { sort: 'lifetime', dir: 'desc' });
});

test('chart geometry: tidy maximum, bars inside the plot, zero months have no height', () => {
  assert.equal(U.niceMax(4320), 5000); assert.equal(U.niceMax(0), 100); assert.equal(U.niceMax(10), 10); assert.equal(U.niceMax(1200), 2000);
  const series = [{ month: '2026-09', label: 'Sep', cents: 0 }, { month: '2026-10', label: 'Oct', cents: 250000 }, { month: '2026-11', label: 'Nov', cents: 500000 }];
  const L = U.chartLayout(series, 400, 200, 40, 20);
  assert.equal(L.max, 5000);
  assert.equal(L.bars[0].h, 0); assert.equal(L.bars[2].h, 180); assert.equal(L.bars[1].h, 90);
  for (const b of L.bars) { assert.ok(b.x >= 40 && b.x + b.w <= 400); assert.equal(b.y + b.h, 180); }
  assert.deepEqual(L.ticks.map((t) => t.label), ['$0', '$2.5k', '$5k']);
});

test('demo mode is limited to localhost, and no invented data ships in the site files', () => {
  const core = read('js/staff-app.js');
  assert.match(core, /var DEMO = \/\^\(localhost\|127\\\.0\\\.0\\\.1\|\\\[::1\\\]\)\$\/\.test\(location\.hostname\) && /);
  assert.ok(!/DEMO\s*=\s*true/.test(core));
  for (const f of MINE.filter((x) => x.endsWith('.js') || x.endsWith('.html'))) assert.ok(!/example\.org|Sample Reporter|Demo Staff/.test(read(f)) || f.startsWith('api/') , f + ' holds sample data');
  assert.ok(!fs.existsSync(new URL('../../js/admin-demo.js', import.meta.url)));
});

test('no em dash or en dash, and no secret key, in the files this lane owns', () => {
  for (const f of MINE.concat(['docs/lanes/N-REPORT.md'])) {
    if (!fs.existsSync(new URL('../../' + f, import.meta.url))) continue;
    const s = read(f);
    assert.ok(!/[–—]/.test(s), f + ' has a dash');
    if (!f.startsWith('api/')) assert.ok(!/sb_secret_|service_role|SERVICE_ROLE/.test(s), f + ' mentions a secret key');
  }
});

test('db/staff-app.sql: only ALTERs and indexes, idempotent, nothing granted to anon, RLS untouched', () => {
  const sql = read('db/staff-app.sql').replace(/--.*$/gm, '');
  assert.match(sql, /alter table email_sends add column if not exists data jsonb/);
  assert.match(sql, /alter table email_sends add column if not exists html text/);
  assert.match(sql, /length\(html\) <= 200000/);
  assert.match(sql, /contact_messages add column if not exists read_at/);
  assert.match(sql, /concern_reports\s+add column if not exists read_at/);
  assert.ok(!/create table|drop |disable row level|to anon|grant /i.test(sql), 'no new tables, drops, anon grants');
});

test('logSend saves the merge data and the rendered html, capped at 200 KB', () => {
  const src = read('api/_lib/email.js');
  assert.match(src, /HTML_CAP = 200000/);
  assert.match(src, /data: args\.campaignId \? null : data, html: r\.html/);
});
