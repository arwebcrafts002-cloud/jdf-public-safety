// Lane AC: static checks for the gallery page, the home strip, the staff wiring, the shell entry and the SQL.
// Plain node, no dependencies (python is used once, to run tools/apply-shell.py's own apply()).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const DASH = String.fromCharCode(8212);
const MINE = ['gallery.html', 'js/gallery.js', 'css/gallery.css', 'js/admin-gallery.js', 'api/admin-gallery.js', 'db/gallery.sql',
  'tests/ac/api.test.mjs', 'tests/ac/static.test.mjs', 'tests/ac/ui.test.mjs', 'tests/ac/fake-supabase.mjs', 'tests/ac/demo-server.mjs', 'tests/ac/shots.mjs'];
const grab = (h, a, z) => h.slice(h.indexOf(a), h.indexOf(z) + z.length).replace(/\s+/g, ' ');
const body = (h) => h.slice(h.indexOf('<main'), h.indexOf('</main>') + 7);

test('no em dashes, and every script parses', () => {
  for (const f of MINE) if (fs.existsSync(path.join(root, f))) assert.ok(!read(f).includes(DASH) && !read(f).includes('&' + 'mdash;') && !read(f).includes('&' + '#8212;'), f + ': em dash');
  for (const f of ['js/gallery.js', 'js/admin-gallery.js', 'api/admin-gallery.js', 'js/staff-app.js']) {
    const r = spawnSync(process.execPath, ['--check', path.join(root, f)], { encoding: 'utf8' });
    assert.equal(r.status, 0, f + ': ' + r.stderr);
  }
});

test('gallery.html: shared shell, structure, 911, scripts', () => {
  const h = read('gallery.html'), idx = read('index.html'), b = body(h);
  assert.match(h, /<title>Photos and Press \| JDF Public Safety<\/title>/);
  assert.match(h, /<link rel="canonical" href="https:\/\/www\.lajdf\.com\/gallery">/);
  // Same header and footer as every other public page today (lane D's rule). The new menu entry arrives on all
  // pages together when tools/apply-shell.py is run after the merge (see docs/lanes/AC-REPORT.md).
  assert.equal(grab(h, '<a class="skip-link"', '</header>'), grab(idx, '<a class="skip-link"', '</header>'));
  assert.equal(grab(h, '<footer class="site-footer">', '</footer>'), grab(idx, '<footer class="site-footer">', '</footer>'));
  assert.ok(h.indexOf('css/gallery.css') < h.indexOf('css/site-shell.css'), 'site-shell.css stays last');
  assert.match(b, /<h1 id="g-title">Photos and <span>press<\/span><\/h1>/);
  assert.match(b, /id="g-filters" role="group" aria-label="Show photos from"/);
  assert.match(b, /<ul class="g-grid" id="g-grid" aria-busy="true">/);
  assert.match(b, /<h2 id="press-heading">In the news<\/h2>/);
  assert.match(b, /class="x-911"[\s\S]*href="tel:911"/);
  assert.match(b, /href="donate\.html"/);
  assert.equal((b.match(/<div[\s>]/g) || []).length, (b.match(/<\/div>/g) || []).length, 'div balance');
  assert.equal((b.match(/<section[\s>]/g) || []).length, (b.match(/<\/section>/g) || []).length, 'section balance');
  assert.match(h, /<dialog class="g-lb" id="g-lb" aria-label="Photo viewer"/);
  for (const id of ['g-lb-img', 'g-lb-cap', 'g-lb-meta', 'g-lb-count', 'g-grid', 'g-empty', 'g-more', 'g-status', 'g-press', 'g-press-empty']) assert.ok(h.includes('id="' + id + '"'), id);
  for (const c of ['g-lb-close', 'g-lb-prev', 'g-lb-next', 'g-lb-stage']) assert.ok(h.includes(c), c);
  const cfgAt = h.indexOf('<script src="js/config.js"'), galAt = h.indexOf('<script src="js/gallery.js"');
  assert.ok(cfgAt > 0 && cfgAt < galAt, 'config before gallery');
  assert.ok(!/\b\d+\s+[A-Za-z]+\s+(Street|St|Avenue|Ave|Blvd|Boulevard)\b/.test(b), 'no street address on the page');
  assert.match(read('js/gallery.js'), /'Photos coming soon\.'/, 'empty state text');
});

test('home strip: hidden until 3 photos, small body edit, styles only when shown', () => {
  const idx = read('index.html'), g = read('js/gallery.js');
  assert.match(idx, /<section class="section g-strip" id="recent-photos" aria-labelledby="recent-photos-heading" hidden>/);
  assert.match(idx, /<a href="gallery\.html" class="g-strip-all">/);
  assert.match(idx, /<script src="js\/gallery\.js" defer><\/script>/);
  assert.ok(!/css\/gallery\.css/.test(idx.slice(0, idx.indexOf('</head>'))), 'no stylesheet in the home head');
  assert.ok(idx.indexOf('id="recent-photos"') < idx.indexOf('class="x-911"'), '911 band stays the last section');
  assert.match(g, /var STRIP_MIN = 3;/);
  assert.match(g, /rows\.length < STRIP_MIN\) return;/);
  assert.match(g, /strip\.hidden = false/);
});

test('public reads ask only for published rows with consent, through the publishable key', () => {
  const g = read('js/gallery.js');
  assert.match(g, /published=eq\.true&consent_confirmed=eq\.true/);
  const G = require('../../js/gallery.js');
  assert.match(G.pressQuery(), /^press_items\?select=[^&]*&published=eq\.true&/);
  assert.match(G.photoQuery(0), /^gallery_photos\?select=[^&]*&published=eq\.true&consent_confirmed=eq\.true&/);
  assert.ok(!/service_role|sb_secret/i.test(g + read('js/admin-gallery.js')), 'no server key in browser code');
  assert.match(g, /rel: 'noopener noreferrer'/);
  assert.match(g, /DEMO = \/\^\(localhost\|127\\\.0\\\.0\\\.1\|\\\[::1\\\]\)\$\/\.test\(location\.hostname\)/, 'demo mode only on localhost');
});

test('staff app: sidebar link, route, title and script tag', () => {
  const a = read('admin.html'), s = read('js/staff-app.js');
  assert.match(a, /<a href="#gallery" data-nav="gallery">Photos and press<\/a>/);
  assert.match(a, /<script src="js\/admin-gallery\.js" defer><\/script>/);
  assert.ok(a.indexOf('js/staff-app.js') < a.indexOf('js/admin-gallery.js'));
  assert.match(s, /var ROUTES = \[[^\]]*'gallery'/);
  assert.match(s, /gallery: 'Photos and press'/);
  const v = read('js/admin-gallery.js');
  assert.match(v, /S\.register\('gallery'/);
  assert.match(v, /I have permission to publish everyone in this photo/);
  assert.match(v, /\/api\/admin-gallery/);
});

test('shell tool: Photos and Press under About and in the footer; applying it changes only those lines', () => {
  const t = read('tools/apply-shell.py');
  const about = t.slice(t.indexOf("('drop', 'About'"), t.indexOf("('drop', 'Programs'"));
  assert.match(about, /\('Photos and Press', 'gallery\.html', '[^']+'\)/);
  assert.match(t, /<a href="\{p\}gallery\.html">Photos and Press<\/a>/);
  assert.match(read('sitemap.xml'), /<loc>https:\/\/www\.lajdf\.com\/gallery<\/loc>/);
  const py = process.platform === 'win32' ? 'python' : 'python3';
  const code = 'import importlib.util,sys\nspec=importlib.util.spec_from_file_location("s",sys.argv[1])\nm=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)\nsys.stdout.buffer.write(m.apply(sys.argv[2]).encode("utf-8"))';
  // -B: do not leave a tools/__pycache__ folder behind.
  const r = spawnSync(py, ['-B', '-c', code, path.join(root, 'tools/apply-shell.py'), path.join(root, 'gallery.html')], { encoding: 'utf8' });
  if (r.error) { console.log('python not available; skipped the apply check'); return; }
  assert.equal(r.status, 0, r.stderr);
  const before = read('gallery.html').split('\n'), after = r.stdout.replace(/\r\n/g, '\n').split('\n');
  const added = after.filter((l) => !before.includes(l)), removed = before.filter((l) => !after.includes(l));
  // Before the rollout the tool adds exactly the three new lines; after it, nothing changes. Either way nothing else moves.
  assert.equal(removed.length, 0, 'nothing removed: ' + removed.join(' | '));
  assert.ok(added.length === 3 || added.length === 0, 'menu, phone menu and footer: ' + added.join(' | '));
  assert.ok(added.every((l) => /gallery\.html/.test(l) && /Photos and Press/.test(l)));
  assert.equal((r.stdout.match(/>Photos and Press</g) || []).length, 3, 'desktop menu, phone menu and footer after applying');
});

test('db/gallery.sql: private bucket, row rules, grants, consent backstop', () => {
  const s = read('db/gallery.sql');
  for (const t of ['gallery_photos', 'press_items']) {
    assert.match(s, new RegExp('create table if not exists ' + t));
    assert.match(s, new RegExp('alter table ' + t + '\\s+enable row level security'));
  }
  for (const c of ['id', 'storage_path', 'caption', 'alt', 'album', 'taken_on', 'published', 'sort', 'consent_confirmed', 'created_by']) assert.match(s.slice(s.indexOf('create table if not exists gallery_photos'), s.indexOf('create table if not exists press_items')), new RegExp('\\n  ' + c + '\\s'), 'gallery_photos.' + c);
  for (const c of ['id', 'headline', 'outlet', 'url', 'published_on', 'thumbnail_path', 'published']) assert.match(s.slice(s.indexOf('create table if not exists press_items')), new RegExp('\\n  ' + c + '\\s'), 'press_items.' + c);
  assert.match(s, /check \(album in \('patrol', 'training', 'community', 'events'\)\)/);
  assert.match(s, /constraint gallery_photos_publish_rules check \(not published or \(consent_confirmed and char_length\(btrim\(alt\)\) > 0\)\)/);
  assert.match(s, /insert into storage\.buckets \(id, name, public, file_size_limit, allowed_mime_types\)\s+values \('gallery', 'gallery', false, 8388608, array\['image\/jpeg', 'image\/png', 'image\/webp'\]\)/);
  assert.match(s, /on conflict \(id\) do update/);
  assert.match(s, /create policy gallery_files_public_read on storage\.objects for select to anon, authenticated/);
  assert.match(s, /p\.published and p\.consent_confirmed/);
  assert.ok(!/on storage\.objects for (insert|update|delete|all)/.test(s), 'no write policy on storage for the browser');
  assert.match(s, /create policy gallery_photos_read_anon on gallery_photos for select to anon using \(published and consent_confirmed\)/);
  assert.match(s, /create policy press_items_read_anon on press_items for select to anon using \(published\)/);
  assert.match(s, /grant select on gallery_photos, press_items to anon, authenticated;/);
  assert.match(s, /revoke insert, update, delete, truncate on gallery_photos, press_items from anon, authenticated;/);
  assert.match(s, /grant select, insert, update, delete on gallery_photos, press_items to service_role;/);
  assert.ok(!/grant (insert|update|delete|all)[^;]*to (anon|authenticated)/.test(s), 'no write grant to the browser roles');
  assert.ok(!/drop table|truncate table/i.test(s));
});
