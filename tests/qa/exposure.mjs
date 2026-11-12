// Lane QA: what the public deployment exposes, and how the API answers bad input.
// Uses the Playwright install in tests/qa (or node's fetch with --plain). Read-only: every request is a GET, an OPTIONS,
// or a POST that the endpoint rejects before it stores, charges or emails anything.
//   - /api/intake probes use invalid fields or an unknown type (answered 400/422, nothing stored)
//   - /api/square-webhook probes carry no valid signature (answered 401/503, nothing processed)
//   - /api/training-notify probes carry no real token (answered 400/401/503)
//   - /api/square-pay gets an empty body on STAGING only (answered 422/503 before Square is called)
// Requests are paced. If the Vercel Security Checkpoint answers anyway, the probe passes it again
// (browser mode) or waits Retry-After (--plain) and tries once more, and says so.
//
// Usage (from the repo root): node tests/qa/exposure.mjs [--hosts staging,production,bare] [--plain] [--pace ms]
//                                                       [--include-secret-paths]
// Writes qa-out/exposure.json and prints a table.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = path.join(ROOT, 'qa-out');
fs.mkdirSync(OUT, { recursive: true });
const HOSTS = { staging: 'https://jdf-preview.vercel.app', production: 'https://www.lajdf.com', bare: 'https://lajdf.com' };
const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i > 0 ? process.argv[i + 1] : d; };
const hostKeys = arg('hosts', 'staging,production').split(',');
const PACE = Number(arg('pace', '1200'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) JDF-QA-lane/1.0';

const INCLUDE_SECRET = process.argv.includes('--include-secret-paths');
const SECRET_RE = /^\/\.(env|git)/;
const SENSITIVE = [
  '/db/schema.sql', '/db/grants.sql', '/db/training.sql', '/db/founders.sql', '/db/square.sql', '/db/',
  '/docs/', '/docs/SQUARE-SETUP.md', '/docs/ref/OPEN-QUESTIONS.md', '/docs/ref/DONATION-DESIGN.md', '/docs/lanes/QA-REPORT.md',
  '/tools/lib.mjs', '/tools/portal-rls-test.mjs', '/tools/build_emails.py', '/tools/email_page.tpl.html',
  '/emails/donation-receipt.html', '/emails/donation-receipt', '/emails/',
  '/.env', '/.env.lane', '/.env.local', '/.env.production',
  '/images/logo/src/current-site-logo.png', '/images/logo/src/logo-tall-dark-background.jpg',
  '/package.json', '/package-lock.json', '/vercel.json', '/.vercelignore', '/.gitignore', '/.git/config', '/.git/HEAD',
  '/api/_lib/email.js', '/api/_lib/email', '/api/intake.js', '/api/square-webhook.js',
  '/tests/qa/static-audit.mjs', '/tests/qa/browser-pass.mjs', '/qa-out/', '/README.md', '/CLAUDE.md', '/code-repo.txt',
];

// Transport. Default: a Playwright browser context that has passed the Vercel Security
// Checkpoint once per host (plain HTTP clients get challenged after about 20 to 30 requests and
// stay challenged). --plain uses node's fetch instead, which shows the checkpoint behaviour.
const PLAIN = process.argv.includes('--plain');
let browser = null, bctx = null;
const passed = new Set();
async function viaBrowser(url, opts) {
  if (!bctx) {
    const { createRequire } = await import('node:module');
    const require = createRequire(path.join(path.dirname(fileURLToPath(import.meta.url)), 'package.json'));
    browser = await require('playwright').chromium.launch();
    bctx = await browser.newContext();
  }
  const origin = new URL(url).origin;
  if (!passed.has(origin)) {
    const page = await bctx.newPage();
    await page.goto(origin + '/', { waitUntil: 'load', timeout: 45000 }).catch(() => {});
    await page.waitForFunction(() => !/Security Checkpoint/i.test(document.title), null, { timeout: 30000 }).catch(() => {});
    await page.close();
    passed.add(origin);
  }
  const r = await bctx.request.fetch(url, { method: opts.method || 'GET', headers: opts.headers, data: opts.body, maxRedirects: 0, failOnStatusCode: false, timeout: 30000 });
  return { status: r.status(), headers: r.headers(), text: await r.text().catch(() => '') };
}
async function viaFetch(url, opts) {
  const r = await fetch(url, { redirect: 'manual', ...opts, headers: { 'User-Agent': UA, ...(opts.headers || {}) } });
  return { status: r.status, headers: Object.fromEntries(r.headers), text: await r.text().catch(() => '') };
}

async function req(url, opts = {}, hops = 0, chain = []) {
  let r;
  try {
    r = await (PLAIN ? viaFetch : viaBrowser)(url, opts);
  } catch (e) {
    return { error: String((e.cause && e.cause.code) || e.message).slice(0, 160), chain };
  }
  const text = r.text;
  const h = r.headers;
  if (r.status === 403 && /Security Checkpoint/i.test(text)) return { status: 403, challenged: true, retryAfter: Number(h['retry-after'] || 30), chain };
  if (r.status >= 300 && r.status < 400 && h.location && hops < 5 && (!opts.method || opts.method === 'GET')) {
    const next = new URL(h.location, url).href;
    return req(next, opts, hops + 1, [...chain, r.status + ' ' + next]);
  }
  return { status: r.status, headers: h, length: text.length, type: h['content-type'] || '', snippet: text.slice(0, 160).replace(/\s+/g, ' '), chain };
}

async function paced(url, opts) {
  await sleep(PACE);
  let r = await req(url, opts);
  if (r.challenged) {
    // Browser mode: pass the checkpoint again. Plain mode: wait out Retry-After.
    if (!PLAIN) passed.delete(new URL(url).origin); else await sleep((r.retryAfter + 5) * 1000);
    r = await req(url, opts);
    r.wasChallenged = true;
  }
  return r;
}

const SEC_HEADERS = ['strict-transport-security', 'content-security-policy', 'x-frame-options', 'x-content-type-options', 'referrer-policy', 'permissions-policy', 'cross-origin-opener-policy', 'x-robots-tag', 'cache-control', 'access-control-allow-origin'];
const pick = (h) => Object.fromEntries(SEC_HEADERS.map((k) => [k, h && h[k] !== undefined ? h[k] : null]));

const results = { ranAt: new Date().toISOString(), hosts: {} };
for (const hk of hostKeys) {
  const base = HOSTS[hk];
  const R = (results.hosts[hk] = { base, paths: {}, headers: {}, api: {}, redirects: {} });

  // 1. API behaviour on bad input (no side effects; see header comment).
  // The bare domain serves the same deployment as www, so its API is not probed twice.
  if (hk !== 'bare') {
  const evil = { Origin: 'https://evil.example' };
  const api = async (name, p, opts) => { const r = await paced(base + p, opts); R.api[name] = { status: r.status, body: (r.snippet || '').slice(0, 140), acao: r.headers ? r.headers['access-control-allow-origin'] || null : null, challenged: !!r.wasChallenged }; };
  await api('intake GET', '/api/intake');
  await api('intake OPTIONS preflight from another site', '/api/intake', { method: 'OPTIONS', headers: { ...evil, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' } });
  await api('intake POST text/plain from another site, invalid fields', '/api/intake', { method: 'POST', headers: { ...evil, 'Content-Type': 'text/plain' }, body: JSON.stringify({ type: 'contact' }) });
  await api('intake POST unknown type', '/api/intake', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'nope' }) });
  await api('intake POST bad JSON', '/api/intake', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{not json' });
  await api('intake POST prototype key', '/api/intake', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"type":"__proto__"}' });
  await api('square-webhook POST unsigned', '/api/square-webhook', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"type":"payment.updated","data":{"object":{}}}' });
  await api('square-webhook POST forged signature', '/api/square-webhook', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-square-hmacsha256-signature': 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=' }, body: '{"type":"payment.updated","data":{"object":{}}}' });
  await api('square-webhook GET', '/api/square-webhook');
  await api('training-notify POST no token', '/api/training-notify', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  await api('training-notify POST junk token', '/api/training-notify', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer not-a-real-token' }, body: JSON.stringify({ session_id: '00000000-0000-0000-0000-000000000000' }) });
  if (hk === 'staging') await api('square-pay POST empty body (staging only)', '/api/square-pay', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  await api('square-pay GET', '/api/square-pay');
  await api('unknown API route', '/api/does-not-exist');
  }

  // 2. Security headers on a page, a member page and an API answer
  for (const p of ['/', '/account', '/donate', '/api/health']) {
    const r = await paced(base + p);
    R.headers[p] = { status: r.status, ...pick(r.headers) };
    if (p === '/api/health') R.health = r.snippet;
  }

  // 3. Redirect hygiene
  const httpUrl = base.replace('https://', 'http://') + '/';
  const r1 = await paced(httpUrl, { redirect: 'manual' });
  R.redirects.http = { chain: r1.chain, status: r1.status };
  const r2 = await paced(base + '/about.html');
  R.redirects.htmlSuffix = { chain: r2.chain, status: r2.status };
  const r3 = await paced(base + '/grants');
  R.redirects.legacyGrants = { chain: r3.chain, status: r3.status };
  const r4 = await paced(base + '/this-page-does-not-exist');
  R.redirects.notFound = { status: r4.status, snippet: (r4.snippet || '').slice(0, 80) };

  // 4. Sensitive paths. Requests for .env and .git files make the Vercel firewall flag the IP
  // (every later request is challenged, browser included), so they run only with
  // --include-secret-paths, and last.
  for (const p of SENSITIVE.filter((x) => INCLUDE_SECRET || !SECRET_RE.test(x))) {
    const r = await paced(base + p);
    R.paths[p] = { status: r.status, final: r.chain.length ? r.chain[r.chain.length - 1] : null, type: r.type, length: r.length, challenged: !!(r.challenged || r.wasChallenged), error: r.error };
    process.stdout.write(`${hk} ${String(r.status).padEnd(4)} ${p}${r.chain.length ? '  -> ' + r.chain.join(' -> ') : ''}${r.wasChallenged ? '  (checkpoint, retried)' : ''}\n`);
  }

}

if (browser) await browser.close();
fs.writeFileSync(path.join(OUT, 'exposure.json'), JSON.stringify(results, null, 2));
for (const [hk, R] of Object.entries(results.hosts)) {
  console.log('\n== ' + hk + ' headers');
  for (const [p, h] of Object.entries(R.headers)) console.log('  ' + p + ' ' + JSON.stringify(h));
  console.log('== ' + hk + ' health ' + R.health);
  console.log('== ' + hk + ' redirects ' + JSON.stringify(R.redirects));
  console.log('== ' + hk + ' api');
  for (const [n, a] of Object.entries(R.api)) console.log('  ' + String(a.status).padEnd(4) + n + '  ' + a.body + (a.acao ? '  ACAO=' + a.acao : '') + (a.challenged ? '  (checkpoint, retried)' : ''));
}
