// Lane T: one source of amounts, compact Founders page, training path, merch notify, account sign-up link. Plain node.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const read = (f) => fs.readFileSync(new URL('../../' + f, import.meta.url), 'utf8');
const main = (f) => { const h = read(f); return h.slice(h.indexOf('<main'), h.indexOf('</main>')); };

test('founders: no 20 plaques or shields, one seat line, honest wall line, only the founder level', () => {
  const m = main('founders.html'), js = read('js/founders.js');
  assert.match(m, /data-f-marks/); assert.match(m, /Names appear here with each founder's permission/);
  assert.ok(!/f-seats|f-wall"|Reserved for founder|class="f-tier"/.test(m + js));
  for (const w of ['Numbered founder challenge coin', 'Founder lapel pin', 'Founders Wall plaque']) assert.ok(m.includes(w), w);
  assert.ok(!/\$180|\$360|\$618|\$1,800/.test(m), 'no second list of amounts');
  assert.match(js, /\/api\/donation-settings/);
});
test('donate: sponsor list is secondary under Larger gifts', () => {
  const m = main('donate.html');
  assert.ok(m.indexOf('Larger gifts') > 0 && m.indexOf('Larger gifts') < m.indexOf('Sponsor a named capability'));
  assert.ok(!/class="x-fund"/.test(m));
});
test('training: three steps, classes, dates line, one CTA pair, no public locations', () => {
  const m = main('training.html');
  for (const w of ['Create an account', 'Staff approve you', 'Register for a class', 'Dates are posted for approved members', 'Already a member? Sign in', 'Self-defense for women', 'Self-defense for kids', 'Situational awareness', 'Firearms safety', 'special forces']) assert.ok(m.includes(w), w);
  assert.match(m, /href="account\.html#signup"/);
});
test('merch: notify form posts to the existing subscribe endpoint', () => {
  const m = main('merch.html');
  assert.match(m, /Tell me when merch is available/); assert.match(m, /\/api\/email-subscribe/);
});
test('account: New here link and #signup handled', () => {
  assert.match(read('account.html'), /New here\? <a[^>]*data-go-signup[^>]*>Create an account/);
  assert.match(read('js/portal.js'), /location\.hash === '#signup'/);
});
test('no em dashes in lane T pages', () => {
  for (const f of ['donate.html', 'founders.html', 'training.html', 'merch.html', 'account.html', 'js/founders.js']) assert.ok(!/—/.test(read(f)), f);
});
