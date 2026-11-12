// Lane AC: offline tests for api/admin-gallery.js against tests/ac/fake-supabase.mjs. Plain node, no network.
//   node --test tests/ac/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { makeSupabase, SERVICE_KEY, ANON_KEY } from './fake-supabase.mjs';

const require = createRequire(import.meta.url);
const handler = require('../../api/admin-gallery.js');
const L = handler.lib;

const STAFF = '11111111-1111-4111-8111-111111111111', MEMBER = '22222222-2222-4222-8222-222222222222', PENDING = '33333333-3333-4333-8333-333333333333';
const NOW = new Date('2026-11-12T20:00:00Z');
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000, 7)]);

function world() {
  const sb = makeSupabase({
    users: {
      'tok-staff': { id: STAFF, email: 'staff@example.org', email_confirmed_at: '2026-01-01T00:00:00Z' },
      'tok-member': { id: MEMBER, email: 'member@example.org', email_confirmed_at: '2026-01-01T00:00:00Z' },
      'tok-unconfirmed': { id: PENDING, email: 'new.staff@example.org', email_confirmed_at: null },
    },
    tables: { profiles: [
      { id: STAFF, email: 'staff@example.org', full_name: 'Staff Person', role: 'staff', status: 'approved' },
      { id: MEMBER, email: 'member@example.org', full_name: 'Member Person', role: 'member', status: 'approved' },
      { id: PENDING, email: 'new.staff@example.org', full_name: 'New Staff', role: 'staff', status: 'approved' },
    ] },
  });
  const env = { SUPABASE_URL: sb.origin, SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY };
  async function call(body, token = 'tok-staff', method = 'POST') {
    let status = 0, out = null;
    const res = { setHeader() {}, status(c) { status = c; return this; }, json(b) { out = b; return this; } };
    await handler({ method, headers: token ? { authorization: 'Bearer ' + token } : {}, body }, res, { env, fetch: sb.fetch, now: () => NOW });
    return { status, body: out };
  }
  // The browser's part of an upload: send the bytes to the signed link.
  async function put(url, bytes = JPEG, type = 'image/jpeg') {
    const r = await sb.fetch(url, { method: 'PUT', headers: { 'content-type': type, 'x-upsert': 'false' }, body: bytes });
    return r.status;
  }
  async function addPhotos(n, extra = {}) {
    const u = await call({ action: 'photos.upload_urls', files: Array.from({ length: n }, () => ({ type: 'image/jpeg', size: JPEG.length, thumb_size: JPEG.length })) });
    assert.equal(u.status, 200, JSON.stringify(u.body));
    for (const x of u.body.uploads) { assert.equal(await put(x.upload_url), 200); assert.equal(await put(x.thumb_upload_url), 200); }
    const c = await call({ action: 'photos.create', items: u.body.uploads.map((x) => Object.assign({ path: x.path, thumb_path: x.thumb_path, width: 2000, height: 1500 }, extra)) });
    assert.equal(c.status, 200, JSON.stringify(c.body));
    return c.body.rows;
  }
  return { sb, env, call, put, addPhotos };
}

test('sign-in and staff checks come first, on every call', async () => {
  const w = world();
  assert.deepEqual((await w.call({ action: 'photos.list' }, null)).body, { ok: false, error: 'not_signed_in' });
  assert.equal((await w.call({ action: 'photos.list' }, 'tok-nobody')).status, 401);
  assert.deepEqual((await w.call({ action: 'photos.list' }, 'tok-member')).body, { ok: false, error: 'not_staff' });
  assert.equal((await w.call({ action: 'photos.list' }, 'tok-unconfirmed')).status, 403, 'staff whose email is not confirmed are refused');
  assert.equal((await w.call({ action: 'nope' })).body.error, 'unknown_action');
  assert.equal((await w.call({ action: 'photos.list' }, 'tok-staff', 'GET')).status, 405);
  // A member's token never reaches a write, even with a valid-looking action.
  const before = w.sb.log.length;
  await w.call({ action: 'photos.delete', id: STAFF }, 'tok-member');
  assert.ok(!w.sb.log.slice(before).some((l) => /DELETE/.test(l)), 'no delete was attempted for a member');
  let status = 0;
  await handler({ method: 'POST', headers: {}, body: {} }, { setHeader() {}, status(c) { status = c; return this; }, json() { return this; } }, { env: {} });
  assert.equal(status, 503, 'not_configured without the server key');
});

test('upload: signed links per file, checked on arrival, rows start unpublished and without consent', async () => {
  const w = world();
  const tooMany = await w.call({ action: 'photos.upload_urls', files: Array.from({ length: L.BATCH_MAX + 1 }, () => ({ type: 'image/jpeg', size: 10, thumb_size: 10 })) });
  assert.equal(tooMany.body.error, 'too_many');
  assert.equal((await w.call({ action: 'photos.upload_urls', files: [{ type: 'image/gif', size: 10, thumb_size: 10 }] })).body.error, 'bad_type');
  assert.equal((await w.call({ action: 'photos.upload_urls', files: [{ type: 'image/jpeg', size: L.MAX_BYTES + 1, thumb_size: 10 }] })).body.error, 'too_big');
  assert.equal((await w.call({ action: 'photos.upload_urls', files: [] })).body.error, 'no_files');

  const u = await w.call({ action: 'photos.upload_urls', files: [{ type: 'image/jpeg', size: JPEG.length, thumb_size: JPEG.length }] });
  const x = u.body.uploads[0];
  assert.match(x.path, /^photos\/2026\/[0-9a-f-]{36}\.jpg$/);
  assert.equal(x.thumb_path, x.path.replace('.jpg', '-sm.jpg'));
  assert.ok(x.upload_url.startsWith(w.sb.origin + '/storage/v1/object/upload/sign/gallery/' + x.path + '?token='));
  // Creating before the file arrived is refused.
  assert.equal((await w.call({ action: 'photos.create', items: [{ path: x.path, thumb_path: x.thumb_path }] })).body.error, 'upload_missing');
  assert.equal(await w.put(x.upload_url), 200);
  assert.equal(await w.put(x.upload_url), 400, 'a signed upload link works once');
  assert.equal(await w.put(x.thumb_upload_url, JPEG, 'text/html'), 415, 'the bucket refuses non-images');
  assert.equal(await w.put(x.thumb_upload_url), 200);
  // Paths the server did not issue, or a thumbnail that does not belong to the photo, are refused.
  assert.equal((await w.call({ action: 'photos.create', items: [{ path: '../secret.jpg' }] })).body.error, 'bad_path');
  assert.equal((await w.call({ action: 'photos.create', items: [{ path: x.path, thumb_path: 'photos/2026/00000000-0000-4000-8000-000000000000-sm.jpg' }] })).body.error, 'bad_path');
  assert.equal((await w.call({ action: 'photos.create', items: [{ path: x.path, thumb_path: x.thumb_path, caption: 'Class at 1234 Main Street' }] })).body.error, 'looks_like_address');
  const c = await w.call({ action: 'photos.create', items: [{ path: x.path, thumb_path: x.thumb_path, width: 2000, height: 1333, album: 'training', taken_on: '2026-11-01', published: true, consent_confirmed: true }] });
  assert.equal(c.status, 200);
  const row = c.body.rows[0];
  assert.equal(row.published, false, 'never published on upload');
  assert.equal(row.consent_confirmed, false, 'consent is ticked per photo, never on upload');
  assert.equal(row.album, 'training');
  assert.equal(row.created_by, undefined, 'created_by is stored but not echoed by the select');
  assert.equal(w.sb.T.gallery_photos[0].created_by, STAFF);
  assert.ok(row.thumb_url && row.full_url, 'staff get view links');
  assert.deepEqual(row.problems, ['needs_consent', 'needs_alt']);
});

test('publishing needs the permission tick and alt text; unticking takes a photo down at once', async () => {
  const w = world();
  const [p] = await w.addPhotos(1);
  let r = await w.call({ action: 'photos.update', id: p.id, published: true });
  assert.equal(r.status, 409); assert.equal(r.body.error, 'needs_consent');
  r = await w.call({ action: 'photos.update', id: p.id, consent_confirmed: true, published: true });
  assert.equal(r.body.error, 'needs_alt');
  r = await w.call({ action: 'photos.update', id: p.id, alt: 'Two patrol officers talk with a neighbor', caption: 'Pico-Robertson, evening patrol', consent_confirmed: true });
  assert.equal(r.status, 200);
  assert.equal(r.body.row.consent_confirmed, true);
  assert.equal(w.sb.T.gallery_photos[0].consent_confirmed_by, STAFF, 'who confirmed permission is recorded');
  r = await w.call({ action: 'photos.update', id: p.id, published: true });
  assert.equal(r.body.row.published, true);
  assert.ok(w.sb.T.gallery_photos[0].published_at);
  r = await w.call({ action: 'photos.update', id: p.id, alt: '   ' });
  assert.equal(r.body.error, 'needs_alt', 'a public photo cannot lose its alt text');
  r = await w.call({ action: 'photos.update', id: p.id, alt: 'Meet at 100 Example Street' });
  assert.equal(r.body.error, 'looks_like_address');
  r = await w.call({ action: 'photos.update', id: p.id, consent_confirmed: false });
  assert.equal(r.body.row.published, false, 'unticking consent unpublishes');
  assert.equal(r.body.unpublished, true);
  assert.equal(w.sb.T.gallery_photos[0].consent_confirmed_by, null);
  r = await w.call({ action: 'photos.update', id: p.id, album: 'parade' });
  assert.deepEqual([r.body.error, r.body.fields], ['invalid', ['album']]);
  r = await w.call({ action: 'photos.update', id: p.id, taken_on: '2027-01-01' });
  assert.deepEqual(r.body.fields, ['taken_on'], 'no dates in the future');
  assert.equal((await w.call({ action: 'photos.update', id: 'not-a-uuid' })).body.error, 'bad_id');
  assert.equal((await w.call({ action: 'photos.update', id: '44444444-4444-4444-8444-444444444444' })).status, 404);
  const audit = w.sb.T.staff_audit.map((a) => a.action);
  assert.ok(audit.includes('gallery.photos.update') && audit.includes('gallery.photos.create'));
  assert.ok(!JSON.stringify(w.sb.T.staff_audit).includes('neighbor'), 'the audit log holds no captions or alt text');
});

test('bulk publish skips photos without consent or alt text, and says which', async () => {
  const w = world();
  const rows = await w.addPhotos(3);
  await w.call({ action: 'photos.update', id: rows[0].id, alt: 'A', consent_confirmed: true });
  await w.call({ action: 'photos.update', id: rows[1].id, consent_confirmed: true });
  const r = await w.call({ action: 'photos.publish', ids: rows.map((x) => x.id), published: true });
  assert.equal(r.body.changed, 1);
  assert.deepEqual(r.body.skipped.map((s) => s.reason).sort(), ['needs_alt', 'needs_consent']);
  assert.equal(w.sb.T.gallery_photos.filter((x) => x.published).length, 1);
  const off = await w.call({ action: 'photos.publish', ids: rows.map((x) => x.id), published: false });
  assert.equal(off.body.changed, 1);
  assert.equal((await w.call({ action: 'photos.publish', ids: ['x'] })).body.error, 'no_photos');
});

test('visitors (anon key) see only published photos with consent, and can sign links only for those files', async () => {
  const w = world();
  const rows = await w.addPhotos(3);
  await w.call({ action: 'photos.update', id: rows[0].id, alt: 'Shown', consent_confirmed: true, published: true });
  // Simulate a database edit that skipped the API: published without consent. The row rules must still hide it.
  const sneaky = w.sb.T.gallery_photos.find((x) => x.id === rows[1].id);
  sneaky.published = true; sneaky.alt = 'x';
  const anon = { apikey: ANON_KEY };
  const list = await (await w.sb.fetch(w.sb.origin + '/rest/v1/gallery_photos?select=id,storage_path&published=eq.true', { headers: anon })).json();
  assert.deepEqual(list.map((x) => x.id), [rows[0].id]);
  const paths = w.sb.T.gallery_photos.flatMap((x) => [x.storage_path, x.thumb_path]);
  const signed = await (await w.sb.fetch(w.sb.origin + '/storage/v1/object/sign/gallery', { method: 'POST', headers: Object.assign({ 'content-type': 'application/json' }, anon), body: JSON.stringify({ expiresIn: 60, paths }) })).json();
  const ok = signed.filter((s) => s.signedURL).map((s) => s.path).sort();
  assert.deepEqual(ok, [rows[0].storage_path, rows[0].thumb_path].sort());
  const img = await w.sb.fetch(w.sb.origin + '/storage/v1' + signed.find((s) => s.signedURL).signedURL);
  assert.equal(img.status, 200);
  assert.equal((await w.sb.fetch(w.sb.origin + '/rest/v1/gallery_photos', { method: 'PATCH', headers: anon, body: '{"published":true}' })).status, 401, 'visitors cannot write');
});

test('reorder writes only what moved; delete removes the row and both files', async () => {
  const w = world();
  const rows = await w.addPhotos(4);
  const list = (await w.call({ action: 'photos.list' })).body.rows.map((x) => x.id);
  assert.deepEqual(list, rows.map((x) => x.id), 'new photos keep the order they were picked in, on top');
  const want = [list[2], list[0], list[1], list[3]];
  let r = await w.call({ action: 'photos.reorder', ids: want });
  assert.equal(r.status, 200);
  assert.deepEqual((await w.call({ action: 'photos.list' })).body.rows.map((x) => x.id), want);
  r = await w.call({ action: 'photos.reorder', ids: want });
  assert.equal(r.body.changed, 0, 'the same order again changes nothing');
  assert.equal((await w.call({ action: 'photos.reorder', ids: [want[0], want[0]] })).body.error, 'bad_request');
  const victim = w.sb.T.gallery_photos.find((x) => x.id === want[0]);
  assert.ok(w.sb.files.has(victim.storage_path) && w.sb.files.has(victim.thumb_path));
  r = await w.call({ action: 'photos.delete', id: victim.id });
  assert.equal(r.body.files_removed, true);
  assert.ok(!w.sb.files.has(victim.storage_path) && !w.sb.files.has(victim.thumb_path));
  assert.equal(w.sb.T.gallery_photos.length, 3);
  const counts = (await w.call({ action: 'photos.list' })).body.counts;
  assert.deepEqual(counts, { total: 3, published: 0, needs_consent: 3 });
});

test('discard removes only files that no photo or press item uses', async () => {
  const w = world();
  const [kept] = await w.addPhotos(1);
  w.sb.putFile('photos/2026/55555555-5555-4555-8555-555555555555.jpg', JPEG);
  const r = await w.call({ action: 'photos.discard', paths: [kept.storage_path, 'photos/2026/55555555-5555-4555-8555-555555555555.jpg', '../../etc/passwd'] });
  assert.equal(r.body.removed, 1);
  assert.ok(w.sb.files.has(kept.storage_path), 'a file in use stays');
  assert.ok(!w.sb.files.has('photos/2026/55555555-5555-4555-8555-555555555555.jpg'));
});

test('press: validated links and fields, thumbnails checked, replaced thumbnails removed', async () => {
  const w = world();
  let r = await w.call({ action: 'press.save', headline: '', outlet: '', url: 'javascript:alert(1)', published_on: '2026-13-01' });
  assert.deepEqual(r.body.fields, ['headline', 'outlet', 'url', 'published_on']);
  r = await w.call({ action: 'press.save', headline: 'H', outlet: 'O', url: 'https://user:pw@example.com/x' });
  assert.deepEqual(r.body.fields, ['url'], 'no credentials in a link');
  const t = await w.call({ action: 'press.upload_url', type: 'image/jpeg', size: JPEG.length });
  assert.match(t.body.path, /^press\/[0-9a-f-]{36}\.jpg$/);
  r = await w.call({ action: 'press.save', headline: 'A story', outlet: 'Example Daily', url: 'https://example.com/a', thumbnail_path: t.body.path, published: true });
  assert.equal(r.body.error, 'upload_missing', 'a thumbnail must have arrived');
  assert.equal(await w.put(t.body.upload_url), 200);
  r = await w.call({ action: 'press.save', headline: '  A   story ', outlet: 'Example Daily', url: 'https://example.com/a', published_on: '2026-11-03', thumbnail_path: t.body.path, published: true });
  assert.equal(r.status, 200);
  assert.equal(r.body.row.headline, 'A story');
  assert.ok(r.body.row.thumb_url);
  const id = r.body.row.id;
  const t2 = await w.call({ action: 'press.upload_url', type: 'image/jpeg', size: JPEG.length });
  await w.put(t2.body.upload_url);
  r = await w.call({ action: 'press.save', id, headline: 'A story', outlet: 'Example Daily', url: 'https://example.com/a', thumbnail_path: t2.body.path, published: false });
  assert.equal(r.body.row.published, false);
  assert.ok(!w.sb.files.has(t.body.path), 'the old thumbnail is removed');
  const anon = await (await w.sb.fetch(w.sb.origin + '/rest/v1/press_items?select=id', { headers: { apikey: ANON_KEY } })).json();
  assert.equal(anon.length, 0, 'a hidden press item is not public');
  assert.equal((await w.call({ action: 'press.list' })).body.rows.length, 1);
  r = await w.call({ action: 'press.delete', id });
  assert.equal(r.status, 200);
  assert.ok(!w.sb.files.has(t2.body.path));
  assert.equal((await w.call({ action: 'press.delete', id })).status, 404);
});

test('pure helpers', () => {
  assert.equal(L.cleanText(' a \n\t b  '), 'a b');
  assert.equal(L.cleanText('x'.repeat(400)).length, 300);
  assert.ok(L.looksLikeAddress('Class at 1234 W Pico Blvd'));
  assert.ok(!L.looksLikeAddress('Pico-Robertson, evening patrol'));
  assert.equal(L.cleanDate('', '2026-11-12'), null);
  assert.equal(L.cleanDate('2026-11-13', '2026-11-12'), '2026-11-13', 'tomorrow is allowed (time zones)');
  assert.equal(L.cleanDate('2026-11-14', '2026-11-12'), undefined);
  assert.equal(L.cleanDate('2026-02-30', '2026-11-12'), undefined);
  assert.equal(L.cleanUrl('https://example.com/a b'), 'https://example.com/a%20b');
  assert.equal(L.cleanUrl('ftp://example.com'), '');
  assert.equal(L.cleanUrl('https://localhost/x'), '');
  assert.deepEqual(L.publishProblems({ consent_confirmed: true, alt: 'x' }), []);
  assert.equal(L.thumbFor('photos/2026/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg'), 'photos/2026/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa-sm.jpg');
  assert.equal(L.thumbFor('press/x.jpg'), null);
  assert.deepEqual(L.reorderPlan(['b', 'a'], [{ id: 'a', sort: 10 }, { id: 'b', sort: 20 }]), [{ id: 'b', sort: 10 }, { id: 'a', sort: 20 }]);
  assert.equal(L.laToday(new Date('2026-11-13T05:00:00Z')), '2026-11-12', 'Los Angeles day');
});
