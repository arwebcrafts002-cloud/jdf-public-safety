// Lane AC: the pure helpers of js/gallery.js (public page) and js/admin-gallery.js (staff view). Plain node.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const G = require('../../js/gallery.js');
const A = require('../../js/admin-gallery.js');

const rows = [
  { id: 'a', album: 'patrol' }, { id: 'b', album: 'training' }, { id: 'c', album: 'patrol' }, { id: 'd', album: 'events' },
];

test('public: album filter and counts', () => {
  assert.deepEqual(G.ALBUMS.map((a) => a[1]), ['All', 'Patrol', 'Training', 'Community', 'Events']);
  assert.deepEqual(G.filterByAlbum(rows, 'patrol').map((r) => r.id), ['a', 'c']);
  assert.equal(G.filterByAlbum(rows, 'all').length, 4);
  assert.deepEqual(G.albumCounts(rows), { all: 4, patrol: 2, training: 1, community: 0, events: 1 });
  assert.equal(G.albumName('community'), 'Community');
});

test('public: dates, wrapping, swipes and links', () => {
  assert.equal(G.fmtDate('2026-11-03'), 'November 3, 2026');
  assert.equal(G.fmtDate(''), '');
  assert.equal(G.step(0, 5, -1), 4);
  assert.equal(G.step(4, 5, 1), 0);
  assert.equal(G.step(2, 5, 1), 3);
  assert.equal(G.step(0, 0, 1), 0);
  assert.equal(G.swipeDir(-80, 10), 1, 'swipe left: next');
  assert.equal(G.swipeDir(80, -5), -1, 'swipe right: previous');
  assert.equal(G.swipeDir(20, 0), 0, 'too short');
  assert.equal(G.swipeDir(60, 70), 0, 'mostly vertical: a scroll, not a swipe');
  assert.equal(G.safeHref('https://example.com/x'), 'https://example.com/x');
  assert.equal(G.safeHref('javascript:alert(1)'), '');
  assert.equal(G.safeHref('data:text/html,x'), '');
});

test('public: remembered image links are reused only while they have time left', () => {
  const now = 1000000;
  const cache = { a: { u: 'U-a', e: now + 3600 }, b: { u: 'U-b', e: now + 60 } };
  const r = G.pickCached(cache, ['a', 'b', 'c', 'c', null], now);
  assert.deepEqual(r.have, { a: 'U-a' });
  assert.deepEqual(r.need, ['b', 'c']);
  assert.match(G.photoQuery(6), /&limit=6$/);
  assert.ok(!/limit/.test(G.photoQuery(0)));
});

test('staff: picking files', () => {
  assert.equal(A.checkPick({ name: 'a.jpg', type: 'image/jpeg', size: 1000 }), '');
  assert.equal(A.checkPick({ name: 'a.webp', type: 'image/webp', size: 1000 }), '');
  assert.equal(A.checkPick({ name: 'a.png', type: '', size: 1000 }), '', 'no type from the browser: the extension decides');
  assert.equal(A.checkPick({ name: 'a.heic', type: 'image/heic', size: 1000 }), 'type');
  assert.equal(A.checkPick({ name: 'a.gif', type: 'image/gif', size: 1000 }), 'type');
  assert.equal(A.checkPick({ name: 'a.jpg', type: 'image/jpeg', size: 8 * 1024 * 1024 }), '', '8 MB exactly is fine');
  assert.equal(A.checkPick({ name: 'a.jpg', type: 'image/jpeg', size: 8 * 1024 * 1024 + 1 }), 'size');
  assert.equal(A.checkPick({ name: 'a.jpg', type: 'image/jpeg', size: 0 }), 'empty');
  const s = A.splitPicks([{ name: 'ok.jpg', type: 'image/jpeg', size: 5 }, { name: 'no.pdf', type: 'application/pdf', size: 5 }]);
  assert.deepEqual([s.ok.length, s.bad.length, s.bad[0].reason], [1, 1, 'type']);
});

test('staff: resize never enlarges and keeps the shape', () => {
  assert.deepEqual(A.fitSize(4032, 3024, 2000), { width: 2000, height: 1500 });
  assert.deepEqual(A.fitSize(3024, 4032, 2000), { width: 1500, height: 2000 });
  assert.deepEqual(A.fitSize(1200, 800, 2000), { width: 1200, height: 800 });
  assert.deepEqual(A.fitSize(4032, 3024, 800), { width: 800, height: 600 });
  assert.equal(A.MAX_EDGE, 2000);
});

test('staff: reorder by arrows and by drop', () => {
  const ids = ['a', 'b', 'c', 'd'];
  assert.deepEqual(A.moveBy(ids, 'c', -1), ['a', 'c', 'b', 'd']);
  assert.deepEqual(A.moveBy(ids, 'a', -1), ids, 'already first');
  assert.deepEqual(A.moveBy(ids, 'd', 5), ids, 'clamped at the end');
  assert.deepEqual(A.moveTo(ids, 'd', 'a', false), ['d', 'a', 'b', 'c']);
  assert.deepEqual(A.moveTo(ids, 'a', 'c', true), ['b', 'c', 'a', 'd']);
  assert.deepEqual(A.moveTo(ids, 'a', 'a', true), ids);
});

test('staff: status, reasons, filters and the bulk message', () => {
  assert.deepEqual(A.statusOf({ published: true, consent_confirmed: true, alt: 'x' }), ['Public', 'ok']);
  assert.deepEqual(A.statusOf({ consent_confirmed: false }), ['Needs permission', 'wait']);
  assert.deepEqual(A.statusOf({ consent_confirmed: true, alt: ' ' }), ['Needs alt text', 'wait']);
  assert.deepEqual(A.statusOf({ consent_confirmed: true, alt: 'x' }), ['Not public', 'muted']);
  assert.equal(A.whyNot({ consent_confirmed: false, alt: '' }), 'Before it can be published: tick the permission box and add alt text.');
  assert.equal(A.whyNot({ consent_confirmed: true, alt: 'x' }), '');
  const list = [{ id: 1, album: 'patrol', published: true, consent_confirmed: true }, { id: 2, album: 'events', published: false, consent_confirmed: false }];
  assert.deepEqual(A.filterRows(list, { show: 'public' }).map((r) => r.id), [1]);
  assert.deepEqual(A.filterRows(list, { show: 'consent' }).map((r) => r.id), [2]);
  assert.deepEqual(A.filterRows(list, { album: 'events', show: 'hidden' }).map((r) => r.id), [2]);
  assert.equal(A.bulkText({ changed: 3, skipped: [{}, {}] }, true), 'Published 3 photos. 2 photos not published: tick the permission box and add alt text first.');
  assert.equal(A.bulkText({ changed: 1, skipped: [] }, false), 'Took down 1 photo.');
  assert.equal(A.CONSENT_TEXT, 'I have permission to publish everyone in this photo');
});
