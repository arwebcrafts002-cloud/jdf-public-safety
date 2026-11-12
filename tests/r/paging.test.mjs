// Lane R: paging helpers in the staff app (js/staff-app.js) and on the server (api/admin-tools.js), plus static
// checks on every list view. Offline, plain node. Run: node --test tests/r/
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const U = require('../../js/staff-app.js');
const A = require('../../api/admin-tools.js').lib;
const read = (f) => fs.readFileSync(new URL('../../' + f, import.meta.url), 'utf8');

/* ---------------- browser helpers ---------------- */
test('page sizes are 25, 50 and 100; 25 is the default', () => {
  assert.deepEqual(U.PAGE_SIZES, [25, 50, 100]);
  assert.equal(U.PAGE_SIZE, 25);
});

test('the page in the address bar is 1-based, in code 0-based; bad values fall back', () => {
  assert.deepEqual(U.readPage({}), { page: 0, size: 25 });
  assert.deepEqual(U.readPage({ page: '2' }), { page: 1, size: 25 });
  assert.deepEqual(U.readPage({ page: '3', size: '50' }), { page: 2, size: 50 });
  assert.deepEqual(U.readPage({ page: '0', size: '7' }), { page: 0, size: 25 }, 'a size that is not offered');
  assert.deepEqual(U.readPage({ page: '-4', size: '100' }), { page: 0, size: 100 });
  assert.deepEqual(U.readPage({ page: 'x', size: 'abc' }), { page: 0, size: 25 });
  assert.deepEqual(U.readPage({ gpage: '2', gsize: '100', page: '9' }, 'g'), { page: 1, size: 100 }, 'a prefix keeps two lists apart');
});

test('a first page with the default size leaves the address short', () => {
  assert.deepEqual(U.pageHash({ page: 0, size: 25 }), { page: '', size: '' });
  assert.deepEqual(U.pageHash({ page: 1, size: 25 }), { page: '2', size: '' });
  assert.deepEqual(U.pageHash({ page: 4, size: 100 }), { page: '5', size: '100' });
  assert.deepEqual(U.pageHash({ page: 1, size: 50 }, 'e'), { epage: '2', esize: '50' });
  // round trip through the hash
  const h = U.buildHash('people', '', Object.assign({ tag: 'Donor' }, U.pageHash({ page: 1, size: 50 })));
  assert.equal(h, '#people?tag=Donor&page=2&size=50');
  assert.deepEqual(U.readPage(U.parseHash(h).q), { page: 1, size: 50 });
  assert.equal(U.buildHash('people', '', Object.assign({ tag: 'Donor' }, U.pageHash({ page: 0, size: 25 }))), '#people?tag=Donor');
});

test('"Showing 26 to 50 of 312" and where the arrows can go', () => {
  const p2 = U.pageInfo(1, 25, 312);
  assert.equal(p2.text, 'Showing 26 to 50 of 312');
  assert.deepEqual([p2.from, p2.to, p2.pages, p2.prev, p2.next], [26, 50, 13, true, true]);
  const first = U.pageInfo(0, 25, 312);
  assert.equal(first.text, 'Showing 1 to 25 of 312'); assert.equal(first.prev, false); assert.equal(first.next, true);
  const last = U.pageInfo(12, 25, 312);
  assert.equal(last.text, 'Showing 301 to 312 of 312'); assert.equal(last.next, false);
  assert.equal(U.pageInfo(99, 25, 312).page, 12, 'a page past the end shows the last page');
  assert.equal(U.pageInfo(0, 100, 1312).text, 'Showing 1 to 100 of 1,312');
  const one = U.pageInfo(0, 25, 3);
  assert.equal(one.text, 'Showing 1 to 3 of 3'); assert.equal(one.next, false); assert.equal(one.pages, 1);
  const none = U.pageInfo(0, 25, 0);
  assert.equal(none.text, ''); assert.equal(none.next, false); assert.equal(none.prev, false);
});

test('changing rows per page keeps the first row that was on screen', () => {
  assert.equal(U.resizePage(3, 25, 50), 1);   // rows 76..100 -> page 2 of 50 (51..100)
  assert.equal(U.resizePage(1, 50, 25), 2);   // rows 51..100 -> rows 51..75
  assert.equal(U.resizePage(5, 25, 100), 1);
  assert.equal(U.resizePage(0, 100, 25), 0);
});

test('Previous, Next and rows per page change the state; a disabled button does nothing', () => {
  const btn = (n, disabled) => ({ type: 'click', target: { closest: (s) => (s === 'button[data-page]' ? { disabled: !!disabled, getAttribute: () => String(n) } : null) } });
  const sel = (v) => ({ type: 'change', target: { closest: (s) => (s === 'select[data-size]' ? { value: String(v) } : null) } });
  const st = { page: 0, size: 25 };
  assert.equal(U.pageEvent(btn(1), st), true); assert.equal(st.page, 1);
  assert.equal(U.pageEvent(btn(1), st), true); assert.equal(st.page, 2);
  assert.equal(U.pageEvent(btn(-1), st), true); assert.equal(st.page, 1);
  assert.equal(U.pageEvent(btn(1, true), st), false); assert.equal(st.page, 1);
  assert.equal(U.pageEvent(btn(-1), { page: 0, size: 25 }), true, 'never below the first page');
  assert.equal(U.pageEvent(sel(50), st), true); assert.deepEqual(st, { page: 0, size: 50 });
  assert.equal(U.pageEvent(sel(50), st), false, 'same size: nothing to do');
  assert.equal(U.pageEvent(sel(37), st), false, 'a size that is not offered');
  assert.equal(U.pageEvent({ type: 'click', target: { closest: () => null } }, st), false);
});

test('the browser follows the server when it moves a stale page back to the last one', () => {
  const st = { page: 9, size: 25 };
  assert.equal(U.settlePage(st, { offset: 300 }), true); assert.equal(st.page, 12);
  assert.equal(U.settlePage(st, { offset: 300 }), false);
  assert.equal(U.settlePage(st, {}), false, 'an older server without an offset changes nothing');
});

/* ---------------- server helpers ---------------- */
const nums = (n) => Array.from({ length: n }, (_, i) => i + 1);
test('pageOf: one page plus the total; limits are capped; an offset past the end goes to the last page', () => {
  const rows = nums(312);
  const p = A.pageOf(rows, { limit: 25, offset: 25 });
  assert.deepEqual([p.rows[0], p.rows.at(-1), p.rows.length, p.total, p.offset, p.limit], [26, 50, 25, 312, 25, 25]);
  assert.equal(A.pageOf(rows, {}).limit, 25, 'default 25');
  assert.equal(A.pageOf(rows, {}, { def: 100 }).limit, 100, 'an older default can be kept');
  assert.equal(A.pageOf(rows, { limit: 5000 }, { max: 100 }).limit, 100, 'capped');
  assert.equal(A.pageOf(rows, { limit: -3 }).limit, 25);
  assert.equal(A.pageOf(rows, { limit: 'abc', offset: 'x' }).offset, 0);
  const past = A.pageOf(rows, { limit: 25, offset: 900 });
  assert.deepEqual([past.offset, past.rows[0], past.rows.length], [300, 301, 12]);
  const empty = A.pageOf([], { limit: 25, offset: 50 });
  assert.deepEqual([empty.offset, empty.total, empty.rows.length], [0, 0, 0]);
  assert.equal(A.wantsPage({}), false); assert.equal(A.wantsPage({ limit: '' }), false); assert.equal(A.wantsPage({ limit: 25 }), true); assert.equal(A.wantsPage(undefined), false);
});

test('sortBy: any known column, a stable tie-break, unknown columns fall back', () => {
  const rows = [{ id: 1, n: 'b', v: 2 }, { id: 2, n: 'a', v: 2 }, { id: 3, n: 'c', v: 1 }];
  const sorts = { n: (x) => x.n, v: (x) => x.v };
  const tie = (a, c) => a.id - c.id;
  assert.deepEqual(A.sortBy(rows, sorts, { sort: 'n', dir: 'asc' }, 'v', 'desc', tie).map((x) => x.id), [2, 1, 3]);
  assert.deepEqual(A.sortBy(rows, sorts, { sort: 'v', dir: 'desc' }, 'n', 'asc', tie).map((x) => x.id), [1, 2, 3]);
  assert.deepEqual(A.sortBy(rows, sorts, { sort: 'bogus', dir: 'asc' }, 'v', 'desc', tie).map((x) => x.id), [1, 2, 3], 'falls back with its own direction');
  assert.deepEqual(A.sortBy(rows, sorts, { sort: 'constructor' }, 'n', 'asc', tie).map((x) => x.id), [2, 1, 3], 'no prototype keys');
  assert.deepEqual(rows.map((x) => x.id), [1, 2, 3], 'the input is not changed');
});

/* ---------------- static checks on the list views ---------------- */
const VIEWS = ['js/admin-people.js', 'js/admin-donations.js', 'js/admin-messages.js', 'js/admin-classes.js'];
test('no list view keeps a fixed page of 100 rows, and each asks the server for one page', () => {
  for (const f of VIEWS.concat(['js/admin-email.js'])) assert.ok(!/PAGE\s*=\s*100/.test(read(f)), f + ' still has PAGE = 100');
  const calls = {
    'js/admin-people.js': [/S\.people\('list', Object\.assign\(\{\}, filters, \{ limit: st\.size, offset: st\.page \* st\.size \}\)\)/, /S\.people\('emails', es\.all \? \{ email: email, limit: es\.size, offset: es\.page \* es\.size \} : \{ email: email, limit: RECENT \}\)/],
    'js/admin-donations.js': [/S\.call\('donations\.list', Object\.assign\(params\(\), \{ limit: st\.size, offset: st\.page \* st\.size \}\)\)/, /S\.call\('founders\.review', \{ sort: st\.sort, dir: st\.dir, limit: st\.size, offset: st\.page \* st\.size \}\)/],
    'js/admin-messages.js': [/S\.call\('inbox\.list', Object\.assign\(params\(\), \{ limit: st\.size, offset: st\.page \* st\.size \}\)\)/],
    'js/admin-classes.js': [/S\.call\('members\.list', Object\.assign\(\{\}, p, \{ sort: st\.sort, dir: st\.dir, limit: st\.size, offset: st\.page \* st\.size \}\)\)/,
      /S\.call\('sessions\.list', \{ scope: st\.scope, limit: st\.size, offset: st\.page \* st\.size, attendees_limit: u\.PAGE_SIZE \}\)/, /S\.call\('sessions\.attendees', \{ id: id, limit: a\.size, offset: a\.page \* a\.size \}\)/],
  };
  for (const f of Object.keys(calls)) for (const re of calls[f]) assert.match(read(f), re, f);
});

test('every list shows the pager and keeps its page in the address bar', () => {
  for (const f of VIEWS) {
    const s = read(f);
    assert.ok(/u\.showPager\(/.test(s) || /u\.pager\(/.test(s), f + ' draws the pager');
    assert.match(s, /u\.readPage\(q/, f + ' reads the page from the address bar');
    assert.match(s, /u\.pageHash\(/, f + ' writes the page to the address bar');
  }
  for (const id of ['pp-pager', 'dn-pager', 'fs-pager', 'ms-pager', 'ap-pager', 'cl-pager']) assert.ok(VIEWS.some((f) => read(f).includes('<div id="' + id + '"></div>')), id);
  assert.match(read('js/admin-email.js'), /U\.showPager\(pagerBox, paging, lastList\.length, 'Campaign pages'\)/);
  assert.match(read('js/admin-email.js'), /U\.readPage\(\(h && h\.q\) \|\| \{\}\)/);
  assert.match(read('js/staff-app.js'), /JDFStaffEmail\.show\(\{ token: token, onDenied: function \(\) \{ showGate\('denied'\); \}, q: p\.q \}\)/);
});

test('a new page is a history entry; filters and sorting replace the current one', () => {
  const core = read('js/staff-app.js');
  assert.match(core, /if \(push\) history\.pushState\(null, '', h\); else history\.replaceState\(null, '', h\);/);
  assert.match(core, /function bindPager\(root, st, reload, top\) \{[\s\S]*?reload\(true\);/);
  assert.match(core, /state\.page = 0;\s*reload\(\);/, 'a new sort starts at page 1 and does not add history');
  assert.match(core, /window\.addEventListener\('hashchange', route\)/, 'Back re-draws the list from the address bar');
});

test('the pager markup: count, rows per page 25/50/100, Previous and Next with arrows', () => {
  const core = read('js/staff-app.js');
  assert.match(core, /Rows per page <select data-size>/);
  assert.match(core, /<span aria-hidden="true">&larr;<\/span> Previous/);
  assert.match(core, /Next <span aria-hidden="true">&rarr;<\/span>/);
  assert.match(core, /text: total \? 'Showing ' \+ n\(from\) \+ ' to ' \+ n\(to\) \+ ' of ' \+ n\(total\)/);
  const css = read('css/staff-app.css');
  for (const c of ['.pager .pg-ctl', '.pager .pg-size', '.panel .pager', '.more {']) assert.ok(css.includes(c), c);
});

test('CSV downloads never pass a page: they hold every row that matches the filters', () => {
  for (const f of VIEWS) {
    for (const m of read(f).matchAll(/format: 'csv'[^)]*\)/g)) assert.ok(!/limit|offset/.test(m[0]), f + ': ' + m[0]);
  }
});

test('the profile shows the 10 most recent gifts and emails, then "Show all"', () => {
  const s = read('js/admin-people.js');
  assert.match(s, /var RECENT = 10;/);
  assert.match(s, /gifts\.slice\(0, RECENT\)/);
  assert.match(s, /data-more="\$\{kind\}">Show all \$\{total\} \$\{kind\}/);
  assert.match(s, /Show only the \$\{RECENT\} most recent/);
  assert.match(s, /put\(ctx\.el, html`<div class="pf"><\/div>`\);/, 'profile listeners live on a wrapper made for this visit');
});

test('the Settings view is left alone (another lane owns its panel)', () => {
  const s = read('js/admin-settings.js');
  assert.ok(!/pager|readPage|pageHash/.test(s));
});

const DASH = new RegExp('[' + String.fromCharCode(0x2013, 0x2014) + ']');
test('no em dash or en dash, and no secret, in the files lane R touched', () => {
  const files = ['js/staff-app.js', 'js/admin-people.js', 'js/admin-donations.js', 'js/admin-messages.js', 'js/admin-classes.js', 'js/admin-email.js', 'css/staff-app.css',
    'api/admin-tools.js', 'api/admin-people.js', 'tests/n/demo-data.mjs', 'tests/r/paging.test.mjs', 'tests/r/api.test.mjs', 'tests/r/browser.mjs'];
  if (fs.existsSync(new URL('../../docs/lanes/R-REPORT.md', import.meta.url))) files.push('docs/lanes/R-REPORT.md');
  for (const f of files) {
    if (!fs.existsSync(new URL('../../' + f, import.meta.url))) continue;
    const s = read(f);
    assert.ok(!DASH.test(s), f + ' has a dash');
    assert.ok(!/sb_secret_[A-Za-z0-9]{10,}|re_[A-Za-z0-9]{20,}|eyJ[A-Za-z0-9_-]{30,}/.test(s), f + ' holds something that looks like a key');
  }
  for (const f of ['js/staff-app.js', 'js/admin-people.js', 'js/admin-donations.js', 'js/admin-messages.js', 'js/admin-classes.js', 'js/admin-email.js']) {
    assert.ok(!/service_role|SERVICE_ROLE/.test(read(f)), f + ' mentions the server key');
    assert.ok(!/example\.org|Demo Staff/.test(read(f)), f + ' holds demo data');
  }
});
