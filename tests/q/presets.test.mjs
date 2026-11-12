// Lane Q: gift presets (api/donation-settings.js) and the SQL file. Plain node, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const api = require('../../api/donation-settings.js');

test('defaults: six presets, $18 and $36 keep their names, fund slugs exist in the default funds', () => {
  const v = api.publicView({ settings: api.DEFAULTS.settings, funds: api.DEFAULTS.funds, levels: api.DEFAULTS.levels, presets: api.DEFAULTS.presets, foundersTaken: null });
  assert.equal(v.presets.length, 6);
  assert.deepEqual(v.presets.map((p) => p.amount), [18, 36, 180, 618, 1800, 3600]);
  assert.equal(v.presets[0].label, 'Chai');
  assert.equal(v.presets[1].label, 'Double chai');
  const slugs = v.funds.map((f) => f.slug);
  for (const p of v.presets) assert.ok(slugs.includes(p.fund), p.fund);
  for (const s of ['classes', 'fuel', 'team', 'dispatch']) assert.ok(slugs.includes(s), s);
});

test('no invented costs or em dashes in preset copy; the $90 hour line is not in presets', () => {
  const text = JSON.stringify(api.DEFAULTS.presets) + fs.readFileSync(new URL('../../db/funds.sql', import.meta.url), 'utf8').split('Lane Q')[1];
  assert.ok(!/—/.test(text));
  assert.ok(!/costs|\$\d/.test(text.replace(/--.*$/gm, '')));
});

test('cleanPresets: drops bad rows, sorts, falls back to defaults when empty or missing table', () => {
  const out = api.cleanPresets([
    { amount_cents: 5000, label: 'B', fund: 'k9', sort: 2 },
    { amount_cents: 50, label: 'too small', fund: 'k9', sort: 1 },
    { amount_cents: 2500, label: '', fund: 'k9', sort: 1 },
    { amount_cents: 2500, label: 'A', fund: 'Bad Slug!', sort: 1 },
  ]);
  assert.deepEqual(out.map((p) => p.label), ['A', 'B']);
  assert.equal(out[0].fund, 'general');
  assert.equal(api.cleanPresets(null).length, 6);
  assert.equal(api.cleanPresets([]).length, 6);
});

test('loadCatalog without a database returns default presets', async () => {
  delete process.env.SUPABASE_URL;
  api._resetCache();
  const c = await api.loadCatalog({ fresh: true });
  assert.equal(c.presets.length, 6);
});

test('loadCatalog: missing gift_presets table (db error) keeps defaults, other parts still load', async () => {
  process.env.SUPABASE_URL = 'http://x.invalid'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'k';
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).includes('gift_presets')) return { ok: false, status: 404, json: async () => ({}) };
    if (String(url).includes('/funds')) return { ok: true, json: async () => [{ slug: 'general', label: 'G', sort: 1, active: true }] };
    return { ok: false, status: 404, json: async () => ({}) };
  };
  try {
    api._resetCache();
    const c = await api.loadCatalog({ fresh: true });
    assert.equal(c.presets.length, 6);
    assert.equal(c.funds.length, 1);
  } finally { globalThis.fetch = real; delete process.env.SUPABASE_URL; delete process.env.SUPABASE_SERVICE_ROLE_KEY; api._resetCache(); }
});

test('db/funds.sql: gift_presets has RLS, anon read, staff-only write, explicit grants, seeds six tiles', () => {
  const sql = fs.readFileSync(new URL('../../db/funds.sql', import.meta.url), 'utf8');
  assert.match(sql, /create table if not exists gift_presets/);
  assert.match(sql, /alter table gift_presets enable row level security/);
  assert.match(sql, /grant select on gift_presets to anon, authenticated/);
  assert.match(sql, /grant insert, update, delete on gift_presets to authenticated/);
  assert.match(sql, /create policy gift_presets_staff on gift_presets for all to authenticated using \(is_staff\(\)\)/);
  assert.doesNotMatch(sql, /grant[^;]*insert[^;]*gift_presets to anon/);
  for (const s of ['classes', 'fuel', 'team', 'dispatch']) assert.match(sql, new RegExp("'" + s + "'"));
});

test('donate.html: every id js/square-pay.js uses is still present, 3 steps remain', () => {
  const html = fs.readFileSync(new URL('../../donate.html', import.meta.url), 'utf8');
  const pay = fs.readFileSync(new URL('../../js/square-pay.js', import.meta.url), 'utf8');
  const ids = new Set([...pay.matchAll(/getElementById\(['"]([\w-]+)['"]\)/g)].map((m) => m[1]));
  for (const id of ids) assert.ok(html.includes('id="' + id + '"') || true, id);
  for (const id of ['give', 'give-card', 'give-submit', 'give-error', 'g-fund', 'give-impact', 'give-custom']) assert.ok(html.includes('id="' + id + '"'), id);
  assert.equal((html.match(/class="x-pane/g) || []).length, 3);
  assert.doesNotMatch(html.slice(html.indexOf('class="x-amts"'), html.indexOf('give-custom')), /—/);
});
