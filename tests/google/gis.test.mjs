// Google sign-in through Google Identity Services + signInWithIdToken (24 Nov 2026). Static checks only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = (p) => readFileSync(new URL('../../' + p, import.meta.url), 'utf8');

test('portal.js uses GIS with the nonce flow and keeps the redirect fallback', () => {
  const js = read('js/portal.js');
  assert.match(js, /accounts\.google\.com\/gsi\/client/);
  assert.match(js, /signInWithIdToken\(\{ provider: 'google', token: resp\.credential, nonce: raw \}\)/);
  assert.match(js, /nonce: hashed/);
  assert.match(js, /signInWithOAuth\(\{ provider: 'google'/);
  assert.match(js, /text: 'continue_with'/);
  assert.match(js, /GOOGLE_ONE_TAP = false/);
  assert.match(js, /if \(gbtn && !app\.demo\) googleGis/);
});

test('the CSP allows accounts.google.com where GIS needs it', () => {
  const csp = JSON.parse(read('vercel.json')).headers.flatMap((h) => h.headers).find((h) => /Content-Security-Policy/.test(h.key)).value;
  for (const d of ['script-src', 'frame-src', 'connect-src', 'style-src']) {
    assert.match(csp, new RegExp(d + " [^;]*https://accounts\.google\.com"), d);
  }
});
