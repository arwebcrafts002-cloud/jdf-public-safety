// The email catalog, the generated outputs and the staff Templates tab stay in step with emails/*.html.
//   node --test tests/email/templates.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CATALOG, AUTH, GROUPS, STATUS_LABEL, MAST, LOGO } from '../../tools/email-catalog.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8').replace(/\r\n/g, '\n');
const manifest = JSON.parse(read('admin-email-previews/manifest.json'));
const files = fs.readdirSync(path.join(root, 'emails')).filter((f) => f.endsWith('.html')).map((f) => f.slice(0, -5)).sort();

test('everything generated is current (node tools/build-templates.mjs --check)', () => {
  const r = spawnSync(process.execPath, [path.join(root, 'tools/build-templates.mjs'), '--check'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr || r.stdout);
});

test('the catalog lists every template file, each with a group, a recipient, a trigger and a status', () => {
  assert.deepEqual(CATALOG.map((c) => c.id).sort(), files);
  for (const c of CATALOG.concat(AUTH)) {
    assert.ok(GROUPS.includes(c.group), c.id + ': group');
    assert.ok(STATUS_LABEL[c.status], c.id + ': status');
    assert.ok(c.name && c.to && c.trigger.length > 20, c.id + ': name, recipient and trigger');
    assert.ok(fs.existsSync(path.join(root, c.file)), c.id + ': ' + c.file + ' exists');
  }
  assert.deepEqual(manifest.emails.map((e) => e.id), CATALOG.concat(AUTH).map((c) => c.id), 'manifest order follows the catalog');
});

test('a "live" email really has a sender in api/, and "template only" really has none', () => {
  const api = fs.readdirSync(path.join(root, 'api')).filter((f) => f.endsWith('.js')).map((f) => read('api/' + f)).join('\n') + read('api/_lib/email.js') + read('api/_lib/statement.js') + read('api/_lib/merch.js') + read('api/_lib/ambassadors.js') + read('api/_lib/link-email.js');
  for (const c of CATALOG) {
    const named = api.includes("'" + c.id + "'") || (/^monthly-thanks-\d\d$/.test(c.id) && api.includes("'monthly-thanks-'"));
    if (c.status === 'template') assert.ok(!named, c.id + ' is marked template only but api/ names it');
    else assert.ok(named, c.id + ' is marked ' + c.status + ' but nothing in api/ names it');
  }
});

test('one masthead in every email: the shield from the catalog, the legal name, never squashed', () => {
  assert.ok(fs.existsSync(path.join(root, 'images', path.basename(LOGO.url))), 'the logo file is in images/');
  for (const f of files.map((n) => 'emails/' + n + '.html').concat(AUTH.map((a) => a.file))) {
    const h = read(f);
    assert.ok(h.includes(MAST), f + ': masthead matches tools/email-catalog.mjs');
    assert.equal(h.split('class="mast"').length - 1, 1, f + ': one masthead');
    assert.match(h, /\.badge\{width:\d+px !important;height:auto !important;\}/, f + ': the shield keeps its shape on a phone');
  }
});

test('no stale content: no deleted pages, no old domains, no dashes, lajdf.com mailboxes only', () => {
  for (const f of files.map((n) => 'emails/' + n + '.html').concat(AUTH.map((a) => a.file))) {
    const h = read(f);
    assert.ok(!/operational-(procedures|models)/.test(h), f + ': no link to a deleted page');
    assert.ok(!/jdfpublicsafety\.org|jdf-safety\.vercel\.app|jdf-preview/.test(h), f + ': no old domain');
    assert.ok(!/[–—]/.test(h), f + ': no en or em dash');
    for (const m of h.matchAll(/[\w.+-]+@[\w-]+(?:\.[a-z]+)+/gi)) assert.match(m[0], /@lajdf\.com$/, f + ': ' + m[0]);
    assert.ok(!/\b20 (founding )?seats\b|twenty (founding )?seats/i.test(h), f + ': no seat count in an email');
  }
  assert.ok(!/\[Tax-deductibility/.test(read('emails/year-end-impact.html')), 'year-end-impact carries the real tax line');
});

test('Supabase Auth emails: Supabase tags only, a button and a copyable link', () => {
  for (const a of AUTH) {
    const h = read(a.file);
    assert.ok(!/\{\{\w+\}\}/.test(h), a.id + ': none of our merge tags (Supabase would reject the template)');
    assert.equal(h.split('{{ .ConfirmationURL }}').length - 1, 3, a.id + ': the link is on the button, and shown once as a link to copy');
    assert.equal((h.match(/<td class="btn"/g) || []).length, 1, a.id + ': one button');
    assert.match(h, new RegExp('<title>' + a.subject.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '</title>'), a.id + ': subject in the title');
    for (const t of h.match(/\{\{[^}]*\}\}/g)) assert.match(t, /^\{\{ \.(ConfirmationURL|Email|NewEmail) \}\}$/, a.id + ': ' + t);
  }
});

test('previews: rendered, sample data only, images from this site', () => {
  for (const e of manifest.emails) {
    const p = JSON.parse(read('admin-email-previews/' + e.id + '.json'));
    assert.ok(p.html.length > 3000 && p.subject === e.subject, e.id + ': rendered');
    assert.ok(!/\{\{/.test(p.html + p.subject), e.id + ': no unfilled tag');
    assert.ok(p.html.includes('src="/images/' + path.basename(LOGO.url) + '"') && !/src="https?:/.test(p.html), e.id + ': images are local');
    assert.ok(!/<script\b|\son\w+=/i.test(p.html), e.id + ': no script');
    for (const m of p.html.matchAll(/[\w.+-]+@[\w-]+(?:\.[a-z]+)+/gi)) assert.match(m[0], /@(lajdf\.com|example\.org)$/, e.id + ': ' + m[0]);
    assert.ok(e.trigger && e.to && e.file && e.source, e.id + ': manifest fields');
  }
});

test('staff app: a read-only Templates tab on the Email page, fed by the preview files', () => {
  const js = read('js/admin-email.js'), css = read('css/staff-app.css');
  assert.match(js, /href="#email\/templates"/);
  assert.match(js, /admin-email-previews\/manifest\.json/);
  assert.match(js, /id="et-frame"[^>]*sandbox=""/, 'the preview frame runs no scripts');
  assert.match(js, /\.srcdoc = p\.html/, 'srcdoc, because the site sends X-Frame-Options: DENY');
  assert.match(css, /\.et-frame \{/);
  const tabCode = js.slice(js.indexOf('TEMPLATES TAB'), js.indexOf('window.JDFStaffEmail'));
  assert.ok(!/api\(|rawApi\(|method: 'POST'/.test(tabCode), 'the tab calls no API and can send nothing');
});

test('deployment: previews ship, stay out of the sitemap, and emails/ still does not ship', () => {
  const ign = read('.vercelignore').split('\n').map((l) => l.trim());
  assert.ok(ign.includes('emails/'), 'emails/ stays out of the deployment');
  assert.ok(!ign.some((l) => /admin-email-previews|^\*\.json$/.test(l)), 'admin-email-previews/ is deployed');
  assert.ok(!read('sitemap.xml').includes('admin-email-previews'));
});
