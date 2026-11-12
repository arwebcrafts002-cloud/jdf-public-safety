// Lane Z: offline checks that the white-background pass holds. Plain node, no dependencies.
import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const read = f => fs.readFileSync(f, 'utf8');

test('shared header and footer are light', () => {
  const css = read('css/site-shell.css');
  assert.match(css, /body \.site-header \{ background: #fff;/);
  assert.match(css, /body \.site-footer \{ background: #f7f8fb;/);
  assert.ok(!/body \.site-header \{ background: rgba\(11,19,41/.test(css), 'no navy header rule left');
});

test('the last light layer neutralises the dark sections (x-dark, 911 band, banners, heroes)', () => {
  const css = read('css/site-shell.css');
  const z = css.slice(css.indexOf('LANE Z'));
  for (const sel of ['.x-dark', '.x-911', '.f-banner', '.f-hero', '.x-give-hero', '.d-ty-next', '.hero::before', '.x-map', '.x-panels'])
    assert.ok(z.includes(sel), sel + ' is overridden in the Lane Z layer');
  assert.match(z, /body \.x-911 \{ background: #fff;/, '911 band is a light band');
  assert.match(z, /--z-red/, '911 band uses a red accent');
});

test('staff sidebar and member top bar are light, gold active marker', () => {
  const staff = read('css/staff-app.css'), member = read('css/member-app.css');
  assert.match(staff, /\.side \{ background: #fff;/);
  assert.match(staff, /\.nav a\[aria-current="page"\] \{[^}]*inset 3px 0 0 #e59a0e/);
  assert.match(member, /\.m-bar \{[^}]*background: #fff/s);
  assert.match(member, /\.m-gate-bar \{[^}]*background: #fff/s);
});

test('every email has a white header band and a gold rule, and no navy fills remain', () => {
  for (const f of fs.readdirSync('emails').filter(f => f.endsWith('.html'))) {
    const h = read('emails/' + f);
    assert.match(h, /<td class="mast" bgcolor="#ffffff"/, f + ': white mast');
    assert.ok(!/bgcolor="#0b1329"/.test(h), f + ': no navy bgcolor');
    assert.match(h, /bgcolor="#d97706" height="[34]"/, f + ': thin gold rule');
  }
});

test('templates.js is in step with emails/', () => {
  const { templates } = require('../../api/_lib/templates.js');
  for (const f of fs.readdirSync('emails').filter(f => f.endsWith('.html'))) assert.equal(templates[f.slice(0, -5)].html, read('emails/' + f).replace(/\r\n/g, '\n'), f + ' rebuilt');
});

test('receipt PDF header has no navy band', () => {
  const src = read('api/_lib/receipt-pdf.js');
  assert.ok(!/fill: NAVY \}\);\s*\n\s*page\.rect\(0, 84/.test(src));
  assert.match(src, /background: \[255, 255, 255\]/);
});

test('no em or en dashes were added to the CSS layer', () => {
  assert.ok(!/[–—]/.test(read('css/site-shell.css')));
});
