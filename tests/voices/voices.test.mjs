// Lane voices: testimonials, media uploads, the campaign video and ambassador photos, offline.
// Supabase is an in-memory fake; Storage is a stubbed fetch (tests/voices/fake-storage.mjs). Nothing reaches the network.
// Run: node --test tests/voices/
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { makeFakeDb, makeRes, uuid } from '../c/fake-db.mjs';
import { makeFakeStorage } from './fake-storage.mjs';

const require = createRequire(import.meta.url);
Object.assign(process.env, { SUPABASE_URL: 'https://demo.invalid', SUPABASE_SERVICE_ROLE_KEY: 'demo-not-a-key' });
const S = require('../../api/_lib/storage.js');
const M = require('../../api/_lib/media.js');
const admin = require('../../api/admin-tools.js');
const ambApi = require('../../api/ambassadors.js');
const pub = require('../../api/testimonials.js');
const ROOT = new URL('../../', import.meta.url);
const read = (f) => fs.readFileSync(new URL(f, ROOT), 'utf8');
const NOW = new Date('2026-12-01T20:00:00.000Z');
const PUBLIC = 'https://demo.invalid/storage/v1/object/public/media/';

/* ------------------------------------------------------------------ storage.js */
test('storage: paths are random ids, never file names, and kinds are limited', () => {
  const a = S.newPath('testimonial_video', 'video/mp4'), b = S.newPath('testimonial_video', 'video/mp4');
  assert.match(a, /^testimonials\/[0-9a-f]{32}\.mp4$/);
  assert.notEqual(a, b);
  assert.match(S.newPath('campaign_poster', 'image/png'), /^campaign\/[0-9a-f]{32}\.png$/);
  const id = uuid();
  assert.match(S.newPath('ambassador_photo', 'image/jpeg', id), new RegExp('^ambassadors/' + id + '/[0-9a-f]{32}\\.jpg$'));
  assert.throws(() => S.newPath('ambassador_photo', 'video/mp4', id), /bad_type/);
  assert.throws(() => S.newPath('nope', 'image/png'), /bad_type/);
});

test('storage: file rules (type and size) per kind', () => {
  const MB = 1024 * 1024;
  assert.equal(S.checkFile('testimonial_video', 'video/quicktime', 50 * MB), '');
  assert.equal(S.checkFile('testimonial_video', 'video/mp4', 50 * MB + 1), 'too_big');
  assert.equal(S.checkFile('testimonial_video', 'image/png', 10), 'bad_type');
  assert.equal(S.checkFile('testimonial_poster', 'image/webp', 8 * MB), '');
  assert.equal(S.checkFile('testimonial_poster', 'video/mp4', 10), 'bad_type');
  assert.equal(S.checkFile('ambassador_photo', 'image/jpeg', 5 * MB), '');
  assert.equal(S.checkFile('ambassador_photo', 'image/jpeg', 5 * MB + 1), 'too_big');
  assert.equal(S.checkFile('ambassador_photo', 'image/jpeg', 0), 'empty');
  assert.equal(S.checkFile('ambassador_photo', 'image/svg+xml', 10), 'bad_type');
  assert.equal(S.checkFile('whatever', 'image/jpeg', 10), 'bad_kind');
});

test('storage: ambassador paths only validate inside that ambassador\'s own folder', () => {
  const mine = uuid(), other = uuid(), hex = 'a'.repeat(32);
  assert.ok(S.pathOk('ambassador_photo', 'ambassadors/' + mine + '/' + hex + '.jpg', mine));
  assert.ok(!S.pathOk('ambassador_photo', 'ambassadors/' + other + '/' + hex + '.jpg', mine));
  assert.ok(!S.pathOk('ambassador_photo', 'ambassadors/' + mine + '/../x/' + hex + '.jpg', mine));
  assert.ok(!S.pathOk('ambassador_photo', 'testimonials/' + hex + '.jpg', mine));
  assert.ok(!S.pathOk('testimonial_video', 'testimonials/' + hex + '.jpg'), 'a video path must end in a video type');
  assert.ok(S.pathOk('testimonial_video', 'testimonials/' + hex + '.mov'));
  assert.ok(!S.pathOk('testimonial_video', 'campaign/' + hex + '.mp4'), 'another folder is not this kind');
  assert.ok(!S.pathOk('testimonial_video', 'testimonials/../' + hex + '.mp4'));
});

test('storage: asks Storage for a signed upload link with the service key, and builds the public URL', async () => {
  const fs_ = makeFakeStorage({ autoUpload: true });
  const path = 'testimonials/' + 'b'.repeat(32) + '.mp4';
  const url = await fs_.storage.signedUpload(path);
  assert.equal(url, 'https://demo.invalid/storage/v1/object/upload/sign/media/' + path + '?token=tok');
  const c = fs_.calls[0];
  assert.deepEqual([c.method, c.path], ['POST', '/object/upload/sign/media/' + path]);
  assert.equal(c.headers.apikey, 'demo-not-a-key');
  assert.equal(fs_.storage.publicUrl(path), PUBLIC + path);
  assert.equal(fs_.storage.pathOfUrl(PUBLIC + path), path);
  assert.equal(fs_.storage.pathOfUrl('https://example.org/x.mp4'), '', 'a pasted link is not ours');
});

test('storage: tolerates the other shapes the signed link can come in, and refuses another host', async () => {
  const mk = (body) => S.make({ SUPABASE_URL: 'https://demo.invalid', SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_x' }, async () => ({ ok: true, status: 200, text: async () => JSON.stringify(body) }));
  assert.equal(await mk({ signedUrl: '/storage/v1/object/upload/sign/media/p?token=t' }).signedUpload('p'), 'https://demo.invalid/storage/v1/object/upload/sign/media/p?token=t');
  assert.equal(await mk({ signedURL: 'object/upload/sign/media/p?token=t' }).signedUpload('p'), 'https://demo.invalid/storage/v1/object/upload/sign/media/p?token=t');
  assert.equal(await mk({ url: 'https://demo.invalid/storage/v1/object/upload/sign/media/p?token=t' }).signedUpload('p'), 'https://demo.invalid/storage/v1/object/upload/sign/media/p?token=t');
  await assert.rejects(mk({ url: 'https://evil.example/x' }).signedUpload('p'), /storage_failed/);
  await assert.rejects(mk({}).signedUpload('p'), /storage_failed/);
  // New-style keys go in apikey only (no Authorization header).
  const seen = [];
  await S.make({ SUPABASE_URL: 'https://demo.invalid', SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_x' }, async (u, o) => { seen.push(o.headers); return { ok: true, status: 200, text: async () => '{"url":"/object/x"}' }; }).signedUpload('p');
  assert.deepEqual(Object.keys(seen[0]).sort(), ['Content-Type', 'apikey']);
});

test('storage: confirm needs the file to be there and to fit the kind', async () => {
  const f = makeFakeStorage(), p = 'testimonials/' + 'c'.repeat(32) + '.mp4';
  await assert.rejects(f.storage.confirm('testimonial_video', p), (e) => e.code === 'upload_missing' && e.status === 409);
  f.markUploaded(p, { size: 1000, mimetype: 'video/mp4' });
  assert.equal(await f.storage.confirm('testimonial_video', p), PUBLIC + p);
  f.markUploaded(p, { size: 60 * 1024 * 1024, mimetype: 'video/mp4' });
  await assert.rejects(f.storage.confirm('testimonial_video', p), /bad_file/);
  f.markUploaded(p, { size: 10, mimetype: 'text/html' });
  await assert.rejects(f.storage.confirm('testimonial_video', p), /bad_file/);
  await assert.rejects(f.storage.confirm('testimonial_video', '../etc/passwd'), /bad_path/);
});

/* ------------------------------------------------------------------ staff */
function world(extra) {
  const staff = { id: uuid(), email: 'staffy@example.org', full_name: 'Staffy Sample', role: 'staff', status: 'approved' };
  const member = { id: uuid(), email: 'member@example.org', full_name: 'Member Sample', role: 'member', status: 'approved' };
  const db = makeFakeDb(Object.assign({
    profiles: [staff, member], staff_audit: [], testimonials: [],
    campaigns: [{ slug: 'year-end-2026', title: 'Year-end campaign 2026', goal_cents: 25000000, starts_at: '2026-11-22T08:00:00.000Z', ends_at: '2027-01-01T07:59:59.000Z', offline_cents: 0, offline_donors: 0, active: true }],
    ambassadors: [], donations: [],
  }, extra || {}));
  db.addUser('t-staff', { id: staff.id, email: staff.email, email_confirmed_at: '2026-01-01T00:00:00Z' });
  db.addUser('t-member', { id: member.id, email: member.email, email_confirmed_at: '2026-01-01T00:00:00Z' });
  return { db, staff, member, fs: makeFakeStorage() };
}
async function staff(w, action, params, token) {
  const res = makeRes();
  await admin({ method: 'POST', headers: { authorization: 'Bearer ' + (token || 't-staff') }, body: Object.assign({ action }, params || {}) }, res, { ctx: { db: w.db, now: () => NOW, storage: w.fs.storage } });
  return { status: res.statusCode, body: res.body };
}
const audits = (w, action) => w.db.tables.staff_audit.filter((a) => a.action === action);
// Staff asks for a link, the "browser" uploads (markUploaded), and the path comes back for saving.
async function upload(w, kind, type, size) {
  const r = await staff(w, 'media.upload_url', { kind, type, size: size || 5000 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  w.fs.markUploaded(r.body.path, { size: size || 5000, mimetype: type });
  return r.body;
}

test('staff only: members cannot reach any media or testimonial action', async () => {
  const w = world();
  for (const [a, p] of [['media.upload_url', { kind: 'testimonial_video', type: 'video/mp4', size: 10 }], ['testimonials.list', {}], ['testimonials.save', { kind: 'quote', person_label: 'Dana', quote: 'x' }], ['testimonials.reorder', { ids: [uuid()] }], ['testimonials.delete', { id: uuid() }]]) {
    assert.equal((await staff(w, a, p, 't-member')).status, 403, a);
    assert.equal((await staff(w, a, p, 't-nobody')).status, 401, a);
  }
  assert.equal(w.fs.calls.length, 0, 'no upload link was made for a non-staff caller');
});

test('staff: upload links only for allowed kinds, types and sizes, with random paths', async () => {
  const w = world();
  const ok = await staff(w, 'media.upload_url', { kind: 'testimonial_video', type: 'video/quicktime', size: 20 * 1024 * 1024 });
  assert.equal(ok.status, 200);
  assert.match(ok.body.path, /^testimonials\/[0-9a-f]{32}\.mov$/);
  assert.match(ok.body.upload_url, /^https:\/\/demo\.invalid\/storage\/v1\/object\/upload\/sign\/media\/testimonials\//);
  assert.equal(ok.body.public_url, PUBLIC + ok.body.path);
  assert.equal((await staff(w, 'media.upload_url', { kind: 'testimonial_video', type: 'video/mp4', size: 51 * 1024 * 1024 })).body.error, 'too_big');
  assert.equal((await staff(w, 'media.upload_url', { kind: 'campaign_poster', type: 'video/mp4', size: 10 })).body.error, 'bad_type');
  assert.equal((await staff(w, 'media.upload_url', { kind: 'ambassador_photo', type: 'image/jpeg', size: 10 })).body.error, 'bad_kind', 'staff use the ambassador edit, not a photo link');
  assert.equal(w.fs.calls.length, 1);
});

test('staff: the first testimonial, step by step, audited without the quote text', async () => {
  const w = world();
  const v = await upload(w, 'testimonial_video', 'video/mp4', 8 * 1024 * 1024), po = await upload(w, 'testimonial_poster', 'image/jpeg');
  let r = await staff(w, 'testimonials.save', { kind: 'video', person_label: 'Rabbi, local synagogue', quote: 'They are always there for us.', video_path: v.path, poster_path: po.path });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const row = r.body.row;
  assert.deepEqual([row.kind, row.published, row.consent_confirmed, row.video_url, row.poster_url], ['video', false, false, PUBLIC + v.path, PUBLIC + po.path]);
  assert.deepEqual(row.problems, ['consent']);
  assert.equal(audits(w, 'testimonials.add').length, 1);
  assert.ok(!JSON.stringify(w.db.tables.staff_audit).includes('always there'), 'the quote is not in the audit log');
  // Not public yet.
  assert.deepEqual((await pubGet(w)).body.testimonials, []);
  // Publishing without consent is refused; with consent it works.
  r = await staff(w, 'testimonials.set_published', { id: row.id, published: true });
  assert.equal(r.status, 422); assert.equal(r.body.error, 'cannot_publish'); assert.deepEqual(r.body.problems, ['consent']);
  r = await staff(w, 'testimonials.set_published', { id: row.id, published: true, consent_confirmed: true });
  assert.equal(r.status, 200); assert.equal(r.body.row.published, true);
  assert.equal(audits(w, 'testimonials.publish').length, 1);
  const shown = (await pubGet(w)).body.testimonials;
  assert.equal(shown.length, 1);
  assert.deepEqual(Object.keys(shown[0]).sort(), ['id', 'kind', 'person_label', 'poster_url', 'quote', 'video_url']);
  // Taking it down.
  r = await staff(w, 'testimonials.set_published', { id: row.id, published: false });
  assert.equal(r.body.row.published, false);
  assert.deepEqual((await pubGet(w)).body.testimonials, []);
  assert.equal(audits(w, 'testimonials.unpublish').length, 1);
});

test('staff: consent is enforced by the server in every path', async () => {
  const w = world();
  // Save with published=true and no consent: stored as not published.
  let r = await staff(w, 'testimonials.save', { kind: 'quote', person_label: 'Dana', quote: 'Good people.', published: true });
  assert.equal(r.status, 200); assert.equal(r.body.row.published, false);
  const id = r.body.row.id;
  // Consent then publish in one save.
  r = await staff(w, 'testimonials.save', { id, consent_confirmed: true, published: true });
  assert.equal(r.body.row.published, true);
  // Removing consent takes it down at once.
  r = await staff(w, 'testimonials.save', { id, consent_confirmed: false });
  assert.deepEqual([r.body.row.published, r.body.row.consent_confirmed], [false, false]);
  assert.deepEqual((await pubGet(w)).body.testimonials, []);
  // A row forced public in the table without consent is still never returned.
  w.db.tables.testimonials[0].published = true;
  assert.deepEqual((await pubGet(w)).body.testimonials, []);
});

test('staff: a video needs a video and a quote needs words before it can be published; labels are required', async () => {
  const w = world();
  assert.equal((await staff(w, 'testimonials.save', { kind: 'video', person_label: 'A', quote: '' })).body.error, 'invalid_fields');
  assert.equal((await staff(w, 'testimonials.save', { kind: 'bogus', person_label: 'Abe' })).body.error, 'invalid_fields');
  let r = await staff(w, 'testimonials.save', { kind: 'video', person_label: 'Sarah', consent_confirmed: true, published: true });
  assert.equal(r.status, 422); assert.deepEqual(r.body.problems, ['video']);
  r = await staff(w, 'testimonials.save', { kind: 'quote', person_label: 'Sarah', consent_confirmed: true, published: true });
  assert.deepEqual(r.body.problems, ['quote']);
  assert.equal(w.db.tables.testimonials.length, 0, 'nothing half-saved');
});

test('staff: an upload that never arrived, or a path from elsewhere, is refused and nothing is recorded', async () => {
  const w = world();
  const link = await staff(w, 'media.upload_url', { kind: 'testimonial_video', type: 'video/mp4', size: 100 });   // never markUploaded
  let r = await staff(w, 'testimonials.save', { kind: 'video', person_label: 'Sarah', video_path: link.body.path });
  assert.equal(r.status, 409); assert.equal(r.body.error, 'upload_missing');
  r = await staff(w, 'testimonials.save', { kind: 'video', person_label: 'Sarah', video_path: 'ambassadors/' + uuid() + '/' + 'a'.repeat(32) + '.jpg' });
  assert.equal(r.status, 422);
  r = await staff(w, 'testimonials.save', { kind: 'video', person_label: 'Sarah', video_path: 'testimonials/' + 'a'.repeat(32) + '.jpg' });
  assert.equal(r.status, 422, 'an image path cannot be the video');
  assert.equal(w.db.tables.testimonials.length, 0);
});

test('staff: order, edit, replace a video (old file removed) and delete (files removed)', async () => {
  const w = world();
  const ids = [];
  for (const n of ['One', 'Two', 'Three']) ids.push((await staff(w, 'testimonials.save', { kind: 'quote', person_label: n, quote: n + ' says thanks.' })).body.row.id);
  assert.deepEqual((await staff(w, 'testimonials.list')).body.rows.map((x) => x.person_label), ['One', 'Two', 'Three'], 'new ones go last');
  assert.equal((await staff(w, 'testimonials.reorder', { ids: [ids[2], ids[0], ids[1]] })).status, 200);
  assert.deepEqual((await staff(w, 'testimonials.list')).body.rows.map((x) => x.person_label), ['Three', 'One', 'Two']);
  assert.equal(audits(w, 'testimonials.reorder').length, 1);
  assert.equal((await staff(w, 'testimonials.reorder', { ids: [ids[0], ids[0]] })).status, 400);
  assert.equal((await staff(w, 'testimonials.reorder', { ids: ['x'] })).status, 400);
  // Replace a video.
  const v1 = await upload(w, 'testimonial_video', 'video/mp4'), v2 = await upload(w, 'testimonial_video', 'video/mp4');
  const vid = (await staff(w, 'testimonials.save', { kind: 'video', person_label: 'Rina', video_path: v1.path })).body.row;
  await staff(w, 'testimonials.save', { id: vid.id, video_path: v2.path });
  assert.deepEqual(w.fs.deleted, [v1.path], 'the replaced file is removed');
  const noChange = await staff(w, 'testimonials.save', { id: vid.id, person_label: 'Rina' });
  assert.equal(noChange.body.unchanged, true);
  assert.equal((await staff(w, 'testimonials.delete', { id: vid.id })).status, 200);
  assert.ok(w.fs.deleted.includes(v2.path));
  assert.equal(w.db.tables.testimonials.length, 3);
  assert.equal(audits(w, 'testimonials.delete').length, 1);
});

/* ------------------------------------------------------------------ public read */
async function pubGet(w, env) {
  const res = makeRes();
  await pub({ method: 'GET', headers: {}, query: {} }, res, { ctx: { db: w.db } });
  return { status: res.statusCode, body: res.body, headers: res.headers };
}

test('public: only published rows with consent, in order, safe fields; empty and missing table give an empty list', async () => {
  const w = world();
  const row = (o) => Object.assign({ id: uuid(), kind: 'quote', person_label: 'Dana', quote: 'Thank you.', video_url: null, poster_url: null, sort: 10, published: true, consent_confirmed: true, created_at: '2026-11-01T00:00:00Z', created_by: uuid(), updated_at: '2026-11-01T00:00:00Z' }, o);
  w.db.tables.testimonials.push(row({ person_label: 'Second', sort: 20 }), row({ person_label: 'First', sort: 10 }), row({ person_label: 'Draft', published: false }), row({ person_label: 'NoConsent', consent_confirmed: false }),
    row({ kind: 'video', person_label: 'Video', sort: 30, video_url: PUBLIC + 'testimonials/' + 'a'.repeat(32) + '.mp4', poster_url: PUBLIC + 'testimonials/' + 'b'.repeat(32) + '.jpg' }), row({ kind: 'video', person_label: 'NoFile', video_url: null, sort: 40 }));
  const r = await pubGet(w);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.testimonials.map((t) => t.person_label), ['First', 'Second', 'Video']);
  assert.ok(!JSON.stringify(r.body).includes('created_by') && !JSON.stringify(r.body).includes('consent'), 'no internal fields');
  assert.match(r.headers['cache-control'], /s-maxage/);
  assert.deepEqual((await pubGet(world())).body, { ok: true, testimonials: [] });
  const none = makeFakeDb({ profiles: [] });
  const res = makeRes(); await pub({ method: 'GET', headers: {}, query: {} }, res, { ctx: { db: none } });
  assert.deepEqual(res.body, { ok: true, testimonials: [] }, 'table not created yet');
  const post = makeRes(); await pub({ method: 'POST', headers: {} }, post, { ctx: { db: w.db } });
  assert.equal(post.statusCode, 405);
});

/* ------------------------------------------------------------------ the campaign video */
test('campaign video: staff upload and save, the public campaign carries it, removing it restores nothing but null', async () => {
  const w = world();
  const v = await upload(w, 'campaign_video', 'video/mp4', 30 * 1024 * 1024), po = await upload(w, 'campaign_poster', 'image/jpeg');
  let r = await staff(w, 'campaign.save', { video_path: v.path, poster_path: po.path });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.campaign.video_url, r.body.campaign.poster_url], [PUBLIC + v.path, PUBLIC + po.path]);
  assert.equal(audits(w, 'campaign.save').length, 1);
  // The public endpoint returns them with the campaign.
  const res = makeRes();
  await ambApi({ method: 'GET', headers: {}, query: {} }, res, { ctx: { db: w.db, now: () => NOW } });
  assert.deepEqual([res.body.campaign.video_url, res.body.campaign.poster_url], [PUBLIC + v.path, PUBLIC + po.path]);
  // A wrong-kind path is refused.
  const t = await upload(w, 'testimonial_video', 'video/mp4');
  assert.equal((await staff(w, 'campaign.save', { video_path: t.path })).status, 422, 'a testimonials path is not a campaign video');
  // Replace and remove.
  const v2 = await upload(w, 'campaign_video', 'video/mp4');
  await staff(w, 'campaign.save', { video_path: v2.path });
  assert.ok(w.fs.deleted.includes(v.path));
  r = await staff(w, 'campaign.save', { clear_video: true });
  assert.equal(r.body.campaign.video_url, null);
  assert.equal(w.db.tables.campaigns[0].video_url, null);
  // Settings with no media still save as before.
  r = await staff(w, 'campaign.save', { goal_dollars: 300000 });
  assert.equal(r.status, 200); assert.equal(r.body.campaign.goal_cents, 30000000);
});

test('campaign with no video: the public campaign has null video fields', async () => {
  const w = world();
  const res = makeRes();
  await ambApi({ method: 'GET', headers: {}, query: {} }, res, { ctx: { db: w.db, now: () => NOW } });
  assert.deepEqual([res.body.campaign.video_url, res.body.campaign.poster_url], [null, null]);
});

/* ------------------------------------------------------------------ ambassador photos (members) */
function ambWorld() {
  const w = world();
  const dana = { id: uuid(), email: 'dana@example.org', full_name: 'Dana Sample', role: 'member', status: 'approved' };
  const eli = { id: uuid(), email: 'eli@example.org', full_name: 'Eli Sample', role: 'member', status: 'approved' };
  const nobody = { id: uuid(), email: 'nobody@example.org', full_name: 'No One', role: 'member', status: 'approved' };
  w.db.tables.profiles.push(dana, eli, nobody);
  w.db.tables.ambassadors.push({ id: uuid(), profile_id: dana.id, slug: 'dana-sample', display_name: 'Dana', bio: '', status: 'approved', photo_url: null, show_on_leaderboard: true, created_at: '2026-11-25T00:00:00Z' },
    { id: uuid(), profile_id: eli.id, slug: 'eli-sample', display_name: 'Eli', bio: '', status: 'rejected', photo_url: null, show_on_leaderboard: true, created_at: '2026-11-25T00:00:00Z' });
  for (const [t, p] of [['t-dana', dana], ['t-eli', eli], ['t-nobody', nobody]]) w.db.addUser(t, { id: p.id, email: p.email, email_confirmed_at: '2026-01-01T00:00:00Z' });
  w.dana = w.db.tables.ambassadors[0]; w.eli = w.db.tables.ambassadors[1];
  return w;
}
async function member(w, body, token) {
  const res = makeRes();
  await ambApi({ method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://www.lajdf.com', authorization: 'Bearer ' + token }, body }, res, { ctx: { db: w.db, now: () => NOW, storage: w.fs.storage } });
  return { status: res.statusCode, body: res.body };
}

test('member photo: link for the member\'s own ambassador row only, images only, 5 MB, then recorded', async () => {
  const w = ambWorld();
  assert.equal((await member(w, { action: 'photo_upload', type: 'image/jpeg', size: 1000 }, '')).status, 401);
  assert.equal((await member(w, { action: 'photo_upload', type: 'image/jpeg', size: 1000 }, 't-nobody')).body.error, 'not_found', 'no ambassador page yet');
  assert.equal((await member(w, { action: 'photo_upload', type: 'image/jpeg', size: 1000 }, 't-eli')).body.error, 'rejected');
  assert.equal((await member(w, { action: 'photo_upload', type: 'video/mp4', size: 1000 }, 't-dana')).body.error, 'bad_type');
  assert.equal((await member(w, { action: 'photo_upload', type: 'image/jpeg', size: 5 * 1024 * 1024 + 1 }, 't-dana')).body.error, 'too_big');
  assert.equal(w.fs.calls.length, 0, 'no link was made for any refused request');
  const r = await member(w, { action: 'photo_upload', type: 'image/jpeg', size: 90000 }, 't-dana');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.body.path, new RegExp('^ambassadors/' + w.dana.id + '/[0-9a-f]{32}\\.jpg$'));
  // Not saved until the file is there.
  assert.equal((await member(w, { action: 'photo_save', path: r.body.path }, 't-dana')).body.error, 'upload_missing');
  assert.equal(w.dana.photo_url, null);
  w.fs.markUploaded(r.body.path, { size: 90000, mimetype: 'image/jpeg' });
  const s = await member(w, { action: 'photo_save', path: r.body.path }, 't-dana');
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.equal(s.body.photo_url, PUBLIC + r.body.path);
  assert.equal(w.dana.photo_url, PUBLIC + r.body.path);
  assert.equal(s.body.ambassador.photo_url, PUBLIC + r.body.path);
});

test('member photo: another ambassador\'s folder, a testimonials path or a traversal cannot be recorded', async () => {
  const w = ambWorld();
  const hex = 'd'.repeat(32);
  for (const path of ['ambassadors/' + w.eli.id + '/' + hex + '.jpg', 'testimonials/' + hex + '.jpg', 'ambassadors/' + w.dana.id + '/../' + hex + '.jpg', 'ambassadors/' + w.dana.id + '/' + hex + '.mp4', '']) {
    w.fs.markUploaded(path, { size: 10, mimetype: 'image/jpeg' });
    const r = await member(w, { action: 'photo_save', path }, 't-dana');
    assert.equal(r.status, 422, path);
  }
  assert.equal(w.dana.photo_url, null);
  assert.equal(w.eli.photo_url, null);
  // A replaced photo is removed from storage.
  const a = await member(w, { action: 'photo_upload', type: 'image/jpeg', size: 10 }, 't-dana'); w.fs.markUploaded(a.body.path, { size: 10, mimetype: 'image/jpeg' });
  await member(w, { action: 'photo_save', path: a.body.path }, 't-dana');
  const b = await member(w, { action: 'photo_upload', type: 'image/jpeg', size: 10 }, 't-dana'); w.fs.markUploaded(b.body.path, { size: 10, mimetype: 'image/jpeg' });
  await member(w, { action: 'photo_save', path: b.body.path }, 't-dana');
  assert.deepEqual(w.fs.deleted, [a.body.path]);
});

/* ------------------------------------------------------------------ the SQL */
test('db/media.sql: public bucket with limits, client writes blocked, consent before publish, campaign columns', () => {
  const sql = read('db/media.sql');
  assert.match(sql, /insert into storage\.buckets[\s\S]*'media', 'media', true, 52428800, array\['image\/jpeg', 'image\/png', 'image\/webp', 'video\/mp4', 'video\/quicktime'\]/);
  assert.match(sql, /on conflict \(id\) do update/);
  for (const op of ['insert', 'update', 'delete']) assert.match(sql, new RegExp('create policy media_no_client_' + op + ' on storage\\.objects as restrictive for ' + op));
  assert.match(sql, /create table if not exists testimonials/);
  assert.match(sql, /check \(kind in \('video', 'quote'\)\)/);
  assert.match(sql, /check \(not published or consent_confirmed\)/);
  assert.match(sql, /alter table testimonials enable row level security/);
  assert.match(sql, /revoke all on testimonials from anon, authenticated/);
  assert.match(sql, /add column if not exists video_url text/);
  assert.match(sql, /add column if not exists poster_url text/);
  assert.ok(!/create policy [a-z_]+ on testimonials/.test(sql), 'no client policy on testimonials');
  assert.ok(!sql.includes('—'), 'no em dash');
});

/* ------------------------------------------------------------------ the page pieces (run in a stub browser) */
function stubDom(fetchImpl, withMount = true) {
  class El {
    constructor(tag) { this.tag = tag; this.children = []; this.className = ''; this.textContent = ''; this.attrs = {}; this.listeners = {}; this.parent = null; }
    appendChild(c) { c.parent = this; this.children.push(c); return c; }
    replaceChild(n, o) { const i = this.children.indexOf(o); this.children[i] = n; n.parent = this; return o; }
    setAttribute(k, v) { this.attrs[k] = v; }
    addEventListener(t, f) { this.listeners[t] = f; }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); }
    find(pred, out = []) { this.children.forEach((c) => { if (pred(c)) out.push(c); c.find(pred, out); }); return out; }
  }
  const mount = new El('div');
  const document = { querySelector: (s) => (s === '[data-voices]' && withMount ? mount : null), createElement: (t) => new El(t) };
  const ctx = vm.createContext({ document, window: { fetch: fetchImpl }, fetch: fetchImpl, console });
  return { mount, ctx, run: () => vm.runInContext(read('js/voices.js'), ctx) };
}
const settle = () => new Promise((r) => setTimeout(r, 20));
const okJson = (body) => async () => ({ ok: true, json: async () => body });

test('voices.js: draws nothing when there are none, when the request fails, or when rows are unusable', async () => {
  for (const f of [okJson({ ok: true, testimonials: [] }), async () => { throw new Error('offline'); }, async () => ({ ok: false }),
    okJson({ ok: true, testimonials: [{ kind: 'video', person_label: 'A', video_url: 'http://insecure.example/v.mp4' }, { kind: 'quote', person_label: 'B', quote: '' }, { kind: 'video', video_url: 'https://x.example/v.mp4' }] })]) {
    const d = stubDom(f); d.run(); await settle();
    assert.equal(d.mount.children.length, 0);
    assert.equal(d.mount.attrs.role, undefined, 'no empty landmark');
  }
  const none = stubDom(okJson({ ok: true, testimonials: [{ kind: 'quote', person_label: 'Dana', quote: 'Hi' }] }), false); none.run(); await settle();   // no mount on the page: no crash
});

test('voices.js: video cards and quotes, tap to play inline, https only', async () => {
  const rows = [{ id: '1', kind: 'video', person_label: 'Rabbi, local synagogue', quote: 'Grateful.', video_url: 'https://cdn.example/v.mp4', poster_url: 'https://cdn.example/p.jpg' },
    { id: '2', kind: 'quote', person_label: 'Sarah', quote: 'They showed up.' }, { id: '3', kind: 'video', person_label: 'Bad poster', video_url: 'https://cdn.example/w.mp4', poster_url: 'javascript:alert(1)' }];
  const d = stubDom(okJson({ ok: true, testimonials: rows })); d.run(); await settle();
  assert.equal(d.mount.attrs.role, 'region');
  const heads = d.mount.find((c) => c.tag === 'h2'); assert.equal(heads[0].textContent, 'Community voices');
  const cards = d.mount.find((c) => c.className.includes('v-card'));
  assert.equal(cards.length, 3);
  assert.ok(cards[1].className.includes('v-quote'));
  const imgs = d.mount.find((c) => c.tag === 'img'); assert.equal(imgs.length, 1, 'a non-https poster is never used');
  const btn = d.mount.find((c) => c.tag === 'button')[0];
  assert.equal(btn.attrs['aria-label'], 'Play the video from Rabbi, local synagogue');
  btn.listeners.click();
  const vid = d.mount.find((c) => c.tag === 'video')[0];
  assert.equal(vid.src, 'https://cdn.example/v.mp4'); assert.equal(vid.controls, true); assert.equal(vid.playsInline, true);
  assert.ok(!d.mount.find((c) => c.tag === 'button' && c === btn).length, 'the play button is replaced by the player');
  const src = read('js/voices.js'); assert.ok(!/innerHTML/.test(src), 'text is never set as HTML');
});

test('pages: the mount sits below the hero on give and after the threat section on the home page; script and style are linked', () => {
  const give = read('give.html'), home = read('index.html');
  assert.ok(give.indexOf('data-voices') > give.indexOf('id="g-video"') && give.indexOf('data-voices') < give.indexOf('<section class="g-does"'), 'below the hero meter, above the next section');
  assert.ok(home.indexOf('data-voices') > home.indexOf('id="threat"') && home.indexOf('data-voices') < home.indexOf('id="gap"'), 'after the threat section');
  for (const html of [give, home]) { assert.match(html, /href="css\/voices\.css"/); assert.match(html, /src="js\/voices\.js"/); assert.equal((html.match(/data-voices/g) || []).length, 1); }
  assert.match(give, /Video coming soon/, 'the slot keeps its label when there is no video');
});

test('give.js: the video slot plays the campaign video, and keeps "Video coming soon" without one', async () => {
  const src = read('js/give.js');
  assert.match(src, /j\.campaign\.video_url/);
  assert.match(src, /function video\(override, posterUrl\)/);
  assert.match(src, /mp4\|webm\|mov/);
});

test('staff app: Testimonials is a screen, linked, and the campaign tab can upload', () => {
  assert.match(read('admin.html'), /href="#testimonials" data-nav="testimonials"/);
  assert.match(read('admin.html'), /js\/admin-testimonials\.js/);
  assert.match(read('js/staff-app.js'), /'gallery', 'testimonials', 'settings'\]/);
  assert.match(read('js/admin-testimonials.js'), /S\.register\('testimonials'/);
  const camp = read('js/admin-ambassadors.js');
  assert.match(camp, /id="cs-video"/); assert.match(camp, /video_path: media\.video_path/);
});

test('member app: an Upload photo button resizes to 800 px JPEG and uses the photo_upload and photo_save actions', () => {
  const src = read('js/member-app.js');
  assert.match(read('account.html'), />Upload photo</); assert.match(src, /800/); assert.match(src, /image\/jpeg/);
  assert.match(src, /action: 'photo_upload'/); assert.match(src, /action: 'photo_save'/);
});

test('copy rules: no em dashes in anything this lane wrote', () => {
  for (const f of ['api/_lib/storage.js', 'api/_lib/media.js', 'api/testimonials.js', 'js/voices.js', 'css/voices.css', 'js/admin-testimonials.js', 'db/media.sql']) assert.ok(!read(f).includes('—'), f);
});
