// Lane X: the staff app's tag helpers (js/staff-app.js) and static checks on the People view. Offline.
//   node --test tests/x/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const read = (f) => fs.readFileSync(new URL('../../' + f, import.meta.url), 'utf8');
const U = require('../../js/staff-app.js');
const API = require('../../api/admin-people.js').lib;

test('buildFilters: the older single tag gives the same request as before', () => {
  assert.deepEqual(U.buildFilters({ q: ' ann ', tag: 'Donor', fund: '', amount_min: '50' }), { q: 'ann', amount_min: '50', tags: ['Donor'] });
});

test('buildFilters: several tags always carry the match; one tag does not need it', () => {
  assert.deepEqual(U.buildFilters({ tags: ['VIP', 'Board contact'] }), { tags: ['VIP', 'Board contact'], match: 'any' }, 'Match any is the default');
  assert.deepEqual(U.buildFilters({ tags: ['VIP', 'Board contact'], match: 'all' }), { tags: ['VIP', 'Board contact'], match: 'all' });
  assert.deepEqual(U.buildFilters({ tags: ['VIP'], match: 'all' }), { tags: ['VIP'] });
  assert.deepEqual(U.buildFilters({ tags: 'VIP,Board contact,vip', match: 'any' }), { tags: ['VIP', 'Board contact'], match: 'any' }, 'the address-bar form, one of each');
  assert.deepEqual(U.buildFilters({ tags: [], tag: '' }), {});
  assert.equal(U.TAG_MATCH_DEFAULT, 'any');
});

test('readTags: tags=a,b and match from the address bar, plus the older tag=Donor', () => {
  assert.deepEqual(U.readTags({}), { tags: [], match: 'any' });
  assert.deepEqual(U.readTags({ tag: 'Donor' }), { tags: ['Donor'], match: 'any' });
  assert.deepEqual(U.readTags({ tags: 'VIP,Board contact', match: 'all' }), { tags: ['VIP', 'Board contact'], match: 'all' });
  assert.deepEqual(U.readTags({ tags: 'VIP', tag: 'vip', match: 'bogus' }), { tags: ['VIP'], match: 'any' });
});

test('the tag filter round-trips through the address bar with the other filters and the page', () => {
  const q = Object.assign({ q: 'smith', status: 'approved' }, U.tagsHash(['donor', 'Board contact', 'Member: approved'], 'all'), U.pageHash({ page: 2, size: 50 }));
  const h = U.buildHash('people', '', q);
  assert.equal(h, '#people?q=smith&status=approved&tags=donor%2CBoard%20contact%2CMember%3A%20approved&match=all&page=3&size=50');
  const back = U.parseHash(h);
  assert.deepEqual(U.readTags(back.q), { tags: ['donor', 'Board contact', 'Member: approved'], match: 'all' });
  assert.deepEqual(U.readPage(back.q), { page: 2, size: 50 });
  assert.equal(U.buildHash('people', '', U.tagsHash(['VIP'], 'any')), '#people?tags=VIP', 'the default match is left out');
  assert.equal(U.buildHash('people', '', U.tagsHash([], 'all')), '#people', 'no tags, no match');
  assert.deepEqual(U.readTags(U.parseHash('#people?tag=Monthly%20donor&sort=monthly&dir=desc').q).tags, ['Monthly donor'], 'Dashboard links still land on the filter');
  assert.deepEqual(U.readTags(U.parseHash('#subscribers').q).tags, ['Newsletter'], 'the old #subscribers bookmark too');
});

test('the browser and the server clean tags the same way and agree on the automatic tags', () => {
  const samples = [' Board  contact ', 'a<b>c', 'x'.repeat(60), 'tab\there', 'quote"s', 'comma,separated', '(paren)', 'back\\slash', '', 'Ünïcode tag', '   '];
  for (const s of samples) assert.equal(U.cleanTagText(s), API.cleanTag(s), JSON.stringify(s));
  assert.deepEqual(U.AUTO_TAGS, API.DERIVED);
  for (const t of ['Donor', 'Member: pending', 'Founders Club #4', 'Board contact', 'Members committee', 'newsletter', 'VIP']) assert.equal(U.isAutoTag(t), API.isAutomatic(t), t);
  assert.equal(U.BULK_CHUNK, API.BULK_MAX, 'the browser sends no more people per call than the server takes');
  assert.equal(U.BULK_TAGS_MAX, API.BULK_TAGS_MAX);
});

test('pickerItems: search by the words staff see, offer a new tag only when it is new and not automatic', () => {
  const opts = [{ value: 'donor', count: 3, auto: true }, { value: 'monthly donor', count: 1, auto: true }, { value: 'Board contact', count: 2, auto: false }];
  assert.deepEqual(U.pickerItems(opts, '', false).items.map((o) => o.value), ['donor', 'monthly donor', 'Board contact']);
  assert.deepEqual(U.pickerItems(opts, 'DON', false).items.map((o) => o.value), ['donor', 'monthly donor']);
  assert.deepEqual(U.pickerItems(opts, 'board', true), { items: [opts[2]], create: 'board', automatic: false });
  assert.equal(U.pickerItems(opts, 'board contact', true).create, '', 'an existing tag in other letter case is not new');
  assert.equal(U.pickerItems(opts, 'Volunteer', false).create, '', 'no new tags in the filter');
  assert.deepEqual(U.pickerItems(opts, 'Newsletter', true), { items: [], create: '', automatic: true });
  assert.equal(U.pickerItems(opts, '  Call <back> ', true).create, 'Call back', 'cleaned as the server will save it');
  assert.equal(U.tagLabel('member'), 'Member (any status)'); assert.equal(U.tagLabel('donor'), 'Donor'); assert.equal(U.tagLabel('VIP'), 'VIP');
});

test('canonTag: an existing tag keeps its spelling', () => {
  const opts = [{ value: 'donor' }, { value: 'Board contact' }];
  assert.equal(U.canonTag('Donor', opts), 'donor');
  assert.equal(U.canonTag('board CONTACT', opts), 'Board contact');
  assert.equal(U.canonTag('New one', opts), 'New one');
});

test('makeSelection: single rows across pages, the header box, and "everyone who matches" with rows left out', () => {
  const s = U.makeSelection(), page1 = ['a', 'b', 'c'], page2 = ['d', 'e'];
  assert.equal(s.count(), 0); assert.equal(s.pageState(page1), 'none');
  s.set('a', true); s.set('b', true);
  assert.equal(s.pageState(page1), 'some');
  s.setMany(page1, true);
  assert.equal(s.pageState(page1), 'all'); assert.equal(s.pageState(page2), 'none');
  s.set('d', true);
  assert.equal(s.count(), 4); assert.deepEqual(s.emails().sort(), ['a', 'b', 'c', 'd'], 'picks on other pages are kept');
  s.set('b', false); assert.equal(s.count(), 3); assert.ok(!s.has('b'));
  s.selectAll(312);
  assert.ok(s.all && s.has('zzz')); assert.equal(s.count(), 312); assert.deepEqual(s.emails(), [], 'everyone who matches is asked of the server');
  s.set('e', false); s.set('a', false);
  assert.equal(s.count(), 310); assert.deepEqual(s.left().sort(), ['a', 'e']); assert.equal(s.pageState(page2), 'some');
  s.set('e', true); assert.equal(s.count(), 311);
  s.clear(); assert.equal(s.count(), 0); assert.ok(!s.all); assert.equal(s.pageState([]), 'none');
});

test('chunks: 2,345 people go as 1,000, 1,000 and 345', () => {
  const ids = Array.from({ length: 2345 }, (_, i) => i);
  assert.deepEqual(U.chunks(ids, U.BULK_CHUNK).map((c) => c.length), [1000, 1000, 345]);
  assert.deepEqual(U.chunks([], 1000), []);
});

test('bulkSummary: what staff read after a bulk change', () => {
  assert.equal(U.bulkSummary({ op: 'add', tags: ['Volunteer'], people: 25, changed: 25, not_found: 0 }), 'Added Volunteer to 25 people.');
  assert.equal(U.bulkSummary({ op: 'add', tags: ['Volunteer', 'Call back'], people: 25, changed: 24, not_found: 0 }), 'Added Volunteer and Call back to 24 people. 1 person already had them.');
  assert.equal(U.bulkSummary({ op: 'add', tags: ['A', 'B', 'C'], people: 1, changed: 1, not_found: 0 }), 'Added A, B and C to 1 person.');
  assert.equal(U.bulkSummary({ op: 'remove', tags: ['VIP'], people: 1312, changed: 1300, not_found: 2 }), 'Removed VIP from 1,300 people. 12 people did not have it. 2 people could not be found. Reload the list.');
});

/* ---------------- static checks on the People view ---------------- */
const people = read('js/admin-people.js');
test('the People view keeps the lane R contract: one page from the server, the pager, and CSVs without a page', () => {
  assert.match(people, /S\.people\('list', Object\.assign\(\{\}, filters, \{ limit: st\.size, offset: st\.page \* st\.size \}\)\)/);
  for (const m of people.matchAll(/format: 'csv'[^)]*\)/g)) assert.ok(!/limit|offset/.test(m[0]), m[0]);
  assert.match(people, /put\(ctx\.el, html`<div class="pf"><\/div>`\);/);
  assert.match(people, /<div id="pp-pager"><\/div>/);
});

test('the tag filter is a multi-select with search, chips and Match any / Match all, and is kept in the address bar', () => {
  assert.match(people, /<select multiple id="pp-tag" class="sr-only" tabindex="-1" aria-hidden="true"><\/select>/, 'the picker keeps its choice in a select multiple (lane R tests set it)');
  assert.match(people, /class="tp-q"[^>]*type|type="search" class="tp-q"/);
  assert.match(people, /data-chip="\$\{t\}" aria-label="Remove \$\{u\.tagLabel\(t\)\} from the filter"/);
  assert.match(people, />Match any<\/label>/); assert.match(people, />Match all<\/label>/);
  assert.match(people, /u\.tagsHash\(st\.tags, st\.match\)/);
  assert.match(people, /u\.readTags\(q\)/);
});

test('bulk actions: a box per row, select the page, select all who match, Add tags, Remove tags, Export selected', () => {
  assert.match(people, /<input type="checkbox" id="pp-all" aria-label="Select everyone on this page">/);
  assert.match(people, /data-pick="\$\{p\.email\}"/);
  for (const k of ['add', 'remove', 'export', 'clear', 'all']) assert.ok(people.includes('data-bulk="' + k + '"'), k);
  assert.match(people, /S\.people\('tags\.bulk', \{ op: op, tags: tags, emails: parts\[i\+\+\] \}\)/);
  assert.match(people, /u\.chunks\(ids, u\.BULK_CHUNK\)/);
  assert.match(people, /format: 'emails'/);
  assert.match(people, /emails: ids, format: 'csv'/);
});

test('the profile tag editor is the same picker, with existing tags suggested and new ones allowed', () => {
  assert.match(people, /id: 'pf-tp', options: tagCache \|\| asOptions\(mine\), selected: mine, allowNew: true, foot: 'save'/);
  assert.match(people, /S\.people\('tags\.list', \{\}\)/);
  assert.ok(!people.includes('id="tag-form"'), 'the old one-tag text box is gone');
});

test('the styles for the new pieces exist', () => {
  const css = read('css/staff-app.css');
  for (const c of ['.sr-only {', '.tp-pop {', '.tp-opt {', '.tp-new {', '.chip {', '.seg {', '.bulk {', '.bulk + .tbl-wrap', 'dialog.dlg {', '.tbl tbody tr.picked td', '.tp-inline .tp-pop']) assert.ok(css.includes(c), c);
});

const DASH = new RegExp('[' + String.fromCharCode(0x2013, 0x2014) + ']');
test('no em dash or en dash, no secret, no demo data in the files lane X touched', () => {
  const files = ['js/staff-app.js', 'js/admin-people.js', 'css/staff-app.css', 'api/admin-people.js', 'tests/x/api.test.mjs', 'tests/x/ui.test.mjs', 'tests/x/demo.mjs', 'tests/x/browser.mjs', 'docs/lanes/X-REPORT.md'];
  for (const f of files) {
    if (!fs.existsSync(new URL('../../' + f, import.meta.url))) continue;
    const s = read(f);
    assert.ok(!DASH.test(s), f + ' has a dash');
    assert.ok(!/sb_secret_[A-Za-z0-9]{10,}|re_[A-Za-z0-9]{20,}|eyJ[A-Za-z0-9_-]{30,}/.test(s), f + ' holds something that looks like a key');
  }
  for (const f of ['js/staff-app.js', 'js/admin-people.js']) {
    assert.ok(!/service_role|SERVICE_ROLE/.test(read(f)), f + ' mentions the server key');
    assert.ok(!/example\.org|Demo Staff/.test(read(f)), f + ' holds demo data');
  }
});
