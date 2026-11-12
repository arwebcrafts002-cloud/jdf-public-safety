// Shared helpers for lane QA2. Staging only. Go slowly: 1 to 2 s between requests.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, '..', '..');
export const OUT = path.join(ROOT, 'qa-out');
export const BASE = 'https://jdf-preview.vercel.app';
const require = createRequire(path.join(HERE, 'package.json'));
export const { chromium } = require('playwright');
fs.mkdirSync(OUT, { recursive: true });
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const pause = () => sleep(1000 + Math.random() * 1000);
export const WIDTHS = [1440, 390];

// Collects console output, page errors and failed requests for one page.
export function watch(page, sink, label) {
  page.on('console', (m) => {
    const t = m.type();
    if (t === 'error' || t === 'warning' || /Content-Security-Policy|Report Only/i.test(m.text()))
      sink.push({ label, kind: 'console.' + t, text: m.text().slice(0, 600), at: m.location().url });
  });
  page.on('pageerror', (e) => sink.push({ label, kind: 'pageerror', text: String(e.message).slice(0, 600) }));
  page.on('requestfailed', (r) => sink.push({ label, kind: 'requestfailed', text: r.method() + ' ' + r.url().slice(0, 200) + ' ' + (r.failure() || {}).errorText }));
  page.on('response', async (r) => { if (r.status() >= 400) { let b = ''; if (/\/api\//.test(r.url())) b = ' body=' + (await r.text().catch(() => '')).slice(0, 300); sink.push({ label, kind: 'http' + r.status(), text: r.request().method() + ' ' + r.url().slice(0, 200) + b, server: r.headers()['server'], vercel: r.headers()['x-vercel-mitigated'] }); } });
}
export const save = (name, data) => fs.writeFileSync(path.join(OUT, name), JSON.stringify(data, null, 2));
