// Lane G: checks on the files themselves (SQL rules, page markup, copy rules). Offline.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { require, makeDb, mockRes, setEnv, req } from './fake.mjs';

const read = (f) => fs.readFileSync(new URL('../../' + f, import.meta.url), 'utf8');
const body = (html) => html.slice(html.indexOf('<main'), html.indexOf('</main>'));

test('db/crm.sql: every new table has RLS on, a staff-only policy, and explicit grants at the bottom', () => {
  const sql = read('db/crm.sql');
  const tables = [...sql.matchAll(/create table if not exists (\w+)/g)].map((m) => m[1]);
  assert.deepEqual(tables.sort(), ['people_merges', 'people_notes', 'people_tags']);
  for (const t of tables) {
    assert.match(sql, new RegExp('alter table ' + t + ' +enable row level security'), t + ' RLS');
    assert.match(sql, new RegExp('create policy \\w+\\s+on ' + t + '\\s+for all to authenticated using \\(is_staff\\(\\)\\) with check \\(is_staff\\(\\)\\)'), t + ' staff policy');
  }
  const grants = sql.slice(sql.indexOf('-- ---------- grants'));
  assert.match(grants, /revoke all on people from public, anon, authenticated;/, 'the people view is not exposed to browsers');
  assert.match(grants, /grant select on people to service_role/);
  assert.match(grants, /revoke all on people_merges, people_tags, people_notes from anon/);
  assert.match(grants, /grant execute on function staff_people\(\) to authenticated/);
  assert.ok(!/grant [^;]*\bpeople\b[^;]*to (anon|authenticated|public)/.test(sql.replace(/staff_people/g, '')), 'no grant on the view to browsers');
  assert.ok(!sql.includes('description'), 'concern report text is not in the view');
});

test('db/crm.sql: the view returns one row per person (grouped CTEs joined on one key) with the derived tags', () => {
  const sql = read('db/crm.sql');
  for (const tag of ['Donor', 'Monthly donor', 'Founders Club', "'Member: '", 'Class attendee', 'Newsletter', 'Alerts opt-in']) assert.ok(sql.includes(tag), tag);
  assert.match(sql, /group by k/); assert.ok(!/union all/i.test(sql), 'union (distinct) so a person is never listed twice');
  assert.match(sql, /status = 'confirmed'/, 'newsletter = confirmed only');
});

test('db/training.sql: the reveal hours are a staff setting, default 48, read by the one function', () => {
  const sql = read('db/training.sql');
  assert.match(sql, /address_reveal_hours integer not null default 48 check \(address_reveal_hours between 1 and 336\)/);
  assert.match(sql, /select coalesce\(\(select t\.address_reveal_hours from training_settings t limit 1\), 48\)/);
  assert.match(sql, /alter table training_settings enable row level security/);
  assert.match(sql, /create policy training_settings_staff on training_settings for all to authenticated using \(is_staff\(\)\)/);
  assert.ok(!/select 24/.test(sql));
  assert.match(sql, /now\(\) >= s\.starts_at - make_interval\(hours => address_reveal_hours\(\)\)/, 'the location policy still uses the function');
});

test('db/founders.sql: monthly rule, threshold from donation_settings, imports excluded, old signature dropped', () => {
  const sql = read('db/founders.sql');
  assert.match(sql, /drop function if exists assign_founder_number\(uuid\)/);
  assert.match(sql, /create or replace function assign_founder_number\(p_donation uuid, p_include_imported boolean default false\)/);
  assert.match(sql, /founders_total, founder_min_cents from donation_settings/);
  assert.match(sql, /d\.frequency = 'monthly' and d\.subscription_id is not null/);
  assert.match(sql, /sum\(x\.amount_cents\)/); assert.match(sql, /d\.source = 'square-import' and not p_include_imported/);
  assert.match(sql, /grant execute on function assign_founder_number\(uuid, boolean\) to service_role/);
  assert.match(sql, /revoke all on function assign_founder_number\(uuid, boolean\) from anon, authenticated/);
});

test('db/funds.sql: hats, shirts and patches are off every level; founders keep coin, pin and plaque', () => {
  const sql = read('db/funds.sql');
  const ins = sql.slice(sql.indexOf('insert into giving_levels'), sql.indexOf('-- Estimated fair market value'));
  const first = ins.slice(0, ins.indexOf('on conflict'));
  const items = [...first.matchAll(/'([^']*)'/g)].map((m) => m[1]).join(' | ');
  assert.ok(!/\b(hat|shirt|patch)/i.test(items), 'no hat, shirt or patch in the default level items');
  assert.match(first, /Numbered challenge coin, lapel pin and Founders Wall plaque/);
  assert.ok(!/true, \d+\)/.test(first), 'no level asks for a shirt size');
});

test('merch.html: as written it is coming soon, Supporter wording, no prices; the pre-order form is hidden; 911 shell intact', () => {
  const html = read('merch.html'), main = body(html);
  assert.match(main, /Coming soon/); assert.match(main, /Supporter hat/); assert.match(main, /Supporter shirt/); assert.match(main, /Supporter sticker/); assert.match(main, /Supporter patch set/);
  assert.ok(!/\$\s?\d/.test(main), 'no prices'); assert.ok(!/add to cart|checkout|buy now/i.test(main), 'no checkout');
  // Lane T: the "tell me when merch is available" newsletter sign-up, and the only inline script is its handler.
  // Lane preorder: one more form, the pre-order checkout, inside a section that is hidden until staff set a price and
  // open pre-orders (js/merch.js shows it only when /api/merch-order says an item can be ordered). No price is in the HTML.
  assert.equal((main.match(/<form/g) || []).length, 2); assert.match(main, /<form class="m-notify"/);
  assert.match(main, /<section class="mx-order" id="preorder"[^>]* hidden>[\s\S]*<form class="mx-col mx-form"[\s\S]*<\/section>/); assert.match(main, /\/api\/email-subscribe/);
  assert.equal((main.match(/<script/g) || []).length, 1);
  assert.match(html, /Call 911/i); assert.ok(!/—/.test(html));
  assert.ok(!/js\/donate\.js/.test(html), 'the donation script is not on the merch page');
});

test('founders.html: hats, shirts and patches are not part of any level; coin, pin and plaque are', () => {
  const main = body(read('founders.html'));
  const tiers = main.slice(main.indexOf('id="founder-level"'), main.indexOf('id="tiers"')); // Lane T: one founder level, not five tiles
  assert.ok(!/hat|shirt|patch set/i.test(tiers.replace(/Hats, shirts and patches are not part of any level/, '')), 'no hat, shirt or patch in a level');
  assert.match(tiers, /Numbered founder challenge coin/); assert.match(tiers, /Founder lapel pin/); assert.match(tiers, /Founders Wall plaque/);
  assert.match(main, /href="merch\.html"/); assert.ok(!/—/.test(main));
  assert.ok(!/Supporter hat|Supporter shirt/.test(main.slice(main.indexOf('FOUNDER ITEMS'), main.indexOf('FOUNDERS WALL'))), 'merch mock-ups moved to merch.html');
});

test('account.html and js/portal.js agree on every element the My giving section uses', () => {
  const html = read('account.html'), js = read('js/portal.js');
  const giving = js.slice(js.indexOf('function giving('), js.indexOf('/* ---------------- trainings.html'));
  for (const id of new Set([...giving.matchAll(/\$\('#([\w-]+)'\)/g)].map((m) => m[1]))) assert.ok(html.includes('id="' + id + '"'), '#' + id + ' is in account.html');
  assert.match(html, /data-view="me"/); assert.ok(!/—/.test(html));
  assert.ok(!/location\.href = 'trainings\.html'/.test(js.slice(js.indexOf('function account()'), js.indexOf('function giving('))), 'sign in stays on the account page');
});

test('the staff app carries People, the reveal setting and the old People URL forwards to it', () => {
  const admin = read('admin.html'), js = read('js/admin-people.js') + read('js/admin-classes.js');
  assert.match(admin, /href="#people" data-nav="people"/); assert.match(js, /name="hours" min="1" max="336"/); assert.match(js, /reveal\.set/);
  assert.match(read('admin-people.html'), /data-to="people"/); assert.match(read('admin-people.html'), /js\/admin-redirect\.js/);
  for (const f of ['admin.html', 'admin-people.html', 'js/admin-people.js', 'css/staff-app.css', 'merch.html']) assert.ok(!/—/.test(read(f)), 'no em dash in ' + f);
});

test('ownership rule for wildcards: an email with an underscore never pulls in a lookalike', async () => {
  const giving = require('../../api/donor-giving.js');
  const db = makeDb({
    donors: [], people_merges: [], funds: [], subscriptions: [],
    donations: [
      { id: '11111111-0000-4000-8000-000000000001', donor_id: null, donor_email: 'a_b@x.org', paid_at: '2026-01-01T00:00:00Z', amount_cents: 1000, status: 'completed', frequency: 'once', fund: 'general' },
      { id: '11111111-0000-4000-8000-000000000002', donor_id: null, donor_email: 'axb@x.org', paid_at: '2026-01-01T00:00:00Z', amount_cents: 999999, status: 'completed', frequency: 'once', fund: 'general' },
    ],
  });
  db.users.t = { id: '00000000-0000-4000-8000-0000000000d1', email: 'a_b@x.org', email_confirmed_at: '2026-01-01T00:00:00Z' };
  setEnv(); const res = mockRes(); await giving(req({ action: 'summary' }, 'Bearer t'), res, { ctx: { db } });
  assert.deepEqual(res.body.gifts.map((g) => g.net_cents), [1000]);
});

test('webhook: asks the database for a Founders seat on monthly payments too, and survives a seat error', async () => {
  const h = await import('../a/harness.mjs');
  const hook = h.require('../../api/square-webhook.js');
  h.setEnv();
  const db = new h.FakeDb(), sq = new h.FakeSquare(), restore = h.install({ db, square: sq });
  const calls = [];
  db.rpc = (name, b) => { calls.push([name, b]); if (calls.length === 2) throw new Error('seat db down'); return calls.length === 1 ? 4 : null; };
  hook._test._setSend(async () => ({ ok: true, id: 'e' }));
  try {
    db.t.donors.push({ id: 'd1', email: 'dana@example.org', first_name: 'Dana', last_name: 'C' });
    db.t.subscriptions.push({ id: 'sub-1', status: 'active', fund: 'general', donor_id: 'd1', donor_email: 'dana@example.org', square_customer_id: 'C1', amount_cents: 3600, created_at: new Date().toISOString() });
    const pay = (id) => ({ id, status: 'COMPLETED', amount_money: { amount: 3600, currency: 'USD' }, customer_id: 'C1', order_id: 'O' + id, created_at: new Date().toISOString() });
    for (const id of ['PX1', 'PX2']) { const res = h.mockRes(); await hook(h.webhookReq(h.paymentEvent(pay(id), 'ev' + id)), res); assert.equal(res.code, 200, id); }
    assert.equal(calls.length, 2); assert.ok(calls.every(([n]) => n === 'assign_founder_number'));
    const first = db.t.donations.find((d) => d.square_payment_id === 'PX1');
    assert.equal(first.frequency, 'monthly', 'the rpc was asked about a MONTHLY gift');
  } finally { restore(); }
});
