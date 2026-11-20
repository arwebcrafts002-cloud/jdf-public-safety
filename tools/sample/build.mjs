// Sample mode: builds sample-data/*.json, the static answers js/sample-mode.js gives in the browser.
//   node tools/sample/build.mjs            (needs Chrome for the staff screens; set CHROME=... if it is not found)
//
// How: the invented world (tools/sample/world.mjs) is loaded into the in-memory fake databases the tests use, and the
// REAL api handlers answer against it, so every sample answer has exactly the shape the live site sends. The staff app
// is opened in headless Chrome (admin.html?demo=1 on this local server) and every screen is visited; each request it
// makes is recorded with its answer. The public and member answers are asked for directly.
// Nothing here touches the network: fetch only reaches this machine's own local server and Chrome.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { buildWorld, WORLD_NOW, FOUNDERS_TAKEN, SAMPLE_TOKENS, INVITE_TOKEN, FUND_LABELS } from './world.mjs';
import { writeAvatars } from './avatars.mjs';
import { makeFakeDb, makeSender } from '../../tests/c/fake-db.mjs';
import { makeDb as makePeopleDb } from '../../tests/g/fake.mjs';
import { makeFakeStorage } from '../../tests/voices/fake-storage.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = path.join(ROOT, 'sample-data');
const require = createRequire(import.meta.url);
Object.assign(process.env, { SUPABASE_URL: 'https://demo.invalid', SUPABASE_SERVICE_ROLE_KEY: 'demo-not-a-key', RESEND_API_KEY: 'demo', EMAIL_FROM: 'JDF <demo@example.org>', MAILING_ADDRESS: '100 Example Street, Los Angeles, CA', SITE_URL: 'https://www.lajdf.com' });
const realFetch = globalThis.fetch;
globalThis.fetch = async (u, o) => {   // only this machine (Chrome's DevTools port); never Supabase, Resend or Square
  if (/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(String(u))) return realFetch(u, o);
  throw new Error('sample build: no network (' + String(u).slice(0, 40) + ')');
};
const RealDate = Date;   // the handlers read the time from ctx.now(); a few read new Date() directly: pin those too
const FIXED = WORLD_NOW.getTime(), started = RealDate.now();
globalThis.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(FIXED + (RealDate.now() - started)); } static now() { return FIXED + (RealDate.now() - started); } };

const toolsHandler = require('../../api/admin-tools.js');
const peopleHandler = require('../../api/admin-people.js');
const campaignHandler = require('../../api/email-campaign.js');
const ambassadorsHandler = require('../../api/ambassadors.js');
const testimonialsHandler = require('../../api/testimonials.js');
const settingsApi = require('../../api/donation-settings.js');
const E = require('../../api/_lib/email.js');

/* ---------------- the world in the fake databases ---------------- */
const W = buildWorld();
const D = W.D0;
const nowFn = () => new Date();
const tools = makeFakeDb({
  profiles: D.profiles, training_tracks: D.tracks, training_sessions: D.sessions, session_locations: D.locations, registrations: D.registrations,
  donations: W.gifts, donors: W.donors, subscriptions: D.subscriptions, subscribers: D.subscribers, people: W.people,
  concern_reports: D.concerns, contact_messages: D.contact.concat(D.widget), profile_notes: [],
  funds: Object.keys(FUND_LABELS).map((slug, i) => ({ slug, label: FUND_LABELS[slug], description: null, sort: (i + 1) * 10, active: true })),
  giving_levels: [['founder', 'Founders Club', 1800000, 10], ['shield', 'Shield', 180000, 20], ['guardian', 'Guardian', 61800, 30], ['supporter', 'Supporter', 36000, 40], ['friend', 'Friend', 18000, 50]]
    .map((l) => ({ slug: l[0], name: l[1], min_cents: l[2], items: 'Sticker and thank-you card', shirt: false, sort: l[3], active: true })),
  donation_settings: [{ id: true, founder_min_cents: 1800000, hosted_checkout_url: null }],
  staff_audit: [],
  merch_items: [['hat', 'Supporter hat', 'Navy, structured, gold button and brim piping.', 3000, true, []], ['shirt', 'Supporter shirt', 'Navy tee with gold trim.', 2500, true, ['S', 'M', 'L', 'XL', '2XL']],
    ['sticker', 'Supporter sticker', 'Die-cut vinyl for a window, laptop or car.', 500, false, []], ['patches', 'Supporter patch set', 'Embroidered patches with the JDF shield.', null, false, []]]
    .map((m, i) => ({ slug: m[0], name: m[1], description: m[2], price_cents: m[3], preorder_open: m[4], has_sizes: m[5].length > 0, sizes: m[5], sort: (i + 1) * 10, active: true })),
  merch_settings: [{ id: true, merch_tax_rate_bps: 0, merch_shipping_cents: 0 }],
  campaigns: [W.campaign], ambassadors: W.ambRows, donation_intents: [], testimonials: W.testimonials,
  ambassador_invites: W.invites, member_referral_codes: [W.referral], ambassador_invite_optouts: [], merch_orders: W.merchOrders,
});
const staffUser = { id: D.staffId, email: W.staff.email, email_confirmed_at: WORLD_NOW.toISOString(), last_sign_in_at: WORLD_NOW.toISOString() };
tools.addUser(SAMPLE_TOKENS.staff, staffUser);
tools.addUser(SAMPLE_TOKENS.ambassador, { id: W.dana.id, email: W.dana.email, email_confirmed_at: W.dana.created_at, last_sign_in_at: WORLD_NOW.toISOString() });
const second = D.profiles.find((p) => p.email === 'second.staff@example.org');
if (second) tools.addUser('second', { id: second.id, email: second.email, email_confirmed_at: WORLD_NOW.toISOString(), last_sign_in_at: WORLD_NOW.toISOString() });
for (const m of D.members) tools.addUser('m-' + m.profile.id, { id: m.profile.id, email: m.profile.email, email_confirmed_at: m.confirmed ? m.profile.created_at : null, last_sign_in_at: m.confirmed ? m.profile.created_at : null });

const peopleDb = makePeopleDb({
  people: W.people.concat([W.dup.person]), people_merges: [], people_tags: [{ email: D.donors[0].email, tag: 'Board contact' }, { email: D.donors[3].email, tag: 'Event volunteer' }], people_notes: [],
  donors: W.donors.concat([W.dup.donor]), donations: W.gifts.concat([W.dup.gift]), subscriptions: D.subscriptions, profiles: D.profiles, registrations: D.registrations, training_sessions: D.sessions,
  contact_messages: D.contact.concat(D.widget), concern_reports: D.concerns, subscribers: D.subscribers.map((s) => Object.assign({}, s, { status: s.confirmed_at && !s.unsubscribed_at ? 'confirmed' : s.status })),
  funds: Object.keys(FUND_LABELS).map((slug) => ({ slug, label: FUND_LABELS[slug] })), email_sends: D.sends, training_settings: [{ id: true, address_reveal_hours: 24 }], staff_audit: [],
}, { rpcs: { person_key: (b) => String(b.p).toLowerCase(), merge_donors: () => ({}) } });

const campaigns = [
  { id: '99999999-0000-4000-8000-000000000001', name: 'November briefing', template: 'monthly-safety-briefing', subject: 'November safety briefing', body_md: 'Hello {{first_name}},\n\nSample text.', merge: {}, status: 'sent', scheduled_at: null, started_at: D.iso(D.daysAgo(9)), sent_at: D.iso(D.daysAgo(9)), recipient_count: 214, sent_count: 214, failed_count: 0, created_at: D.iso(D.daysAgo(12)), updated_at: D.iso(D.daysAgo(9)) },
  { id: '99999999-0000-4000-8000-000000000002', name: 'Year-end appeal, last week', template: 'monthly-safety-briefing', subject: 'One week left to give before December 31', body_md: 'Draft text.', merge: {}, status: 'draft', scheduled_at: null, started_at: null, sent_at: null, recipient_count: 0, sent_count: 0, failed_count: 0, created_at: D.iso(D.daysAgo(1)), updated_at: D.iso(D.daysAgo(1)) },
];
const staffReq = async () => ({ ok: true, userId: D.staffId, email: W.staff.email });
E.requireStaff = staffReq;
E.confirmedCount = async () => 214;
E.emailConfigured = () => true;
E.sb = async (p) => (/email_campaigns/.test(p) ? { ok: true, status: 200, data: campaigns } : { ok: true, status: 200, data: [] });
const ctx = { db: tools, send: makeSender(), now: nowFn, storage: makeFakeStorage({ autoUpload: true }).storage, sendGapMs: 0 };

/* ---------------- calling a handler ---------------- */
async function call(pathname, { method = 'POST', body, query = {}, token } = {}) {
  let status = 200, out = null; const headers = {};
  const res = { setHeader: (k, v) => { headers[k.toLowerCase()] = v; }, status(c) { status = c; return this; }, json(b) { out = b; }, send(b) { out = b; } };
  const req = { method, query, body: body || {}, headers: { 'content-type': 'application/json', origin: 'http://localhost', host: 'localhost', authorization: token ? 'Bearer ' + token : '' } };
  if (pathname === '/api/admin-tools') await toolsHandler(req, res, { ctx });
  else if (pathname === '/api/admin-people') await peopleHandler(req, res, { ctx: { db: peopleDb }, requireStaff: staffReq });
  else if (pathname === '/api/email-campaign') await campaignHandler(req, res);
  else if (pathname === '/api/ambassadors') await ambassadorsHandler(req, res, { ctx });
  else if (pathname === '/api/testimonials') await testimonialsHandler(req, res, { ctx: { db: tools } });
  else { status = 404; out = { ok: false, error: 'not_in_sample' }; }
  return { status, body: out, type: headers['content-type'] || 'application/json' };
}

/* ---------------- the request key: path + body with keys sorted (js/sample-mode.js computes the same) ---------------- */
function canon(v) {
  if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
  return JSON.stringify(v === undefined ? null : v);
}
const keyOf = (pathname, method, body, search) => method + ' ' + pathname + (search || '') + (method === 'GET' ? '' : ' ' + canon(body || {}));

/* ---------------- a local server for the crawl: static files + the handlers, recording every answer ---------------- */
const staff = {};
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2' };
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) {
      let raw = ''; for await (const c of req) raw += c;
      const body = raw ? JSON.parse(raw) : {};
      const r = await call(url.pathname, { method: req.method, body, query: Object.fromEntries(url.searchParams), token: SAMPLE_TOKENS.staff });
      if (/json/.test(r.type) || typeof r.body === 'object') staff[keyOf(url.pathname, req.method, body, req.method === 'GET' ? url.search : '')] = { status: r.status, body: r.body };
      res.statusCode = r.status; res.setHeader('Content-Type', 'application/json');
      return res.end(typeof r.body === 'string' ? r.body : JSON.stringify(r.body));
    }
    let file = decodeURIComponent(url.pathname);
    if (file === '/') file = '/admin.html';
    const full = path.join(ROOT, file);
    if (!full.startsWith(ROOT) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) { res.statusCode = 404; return res.end('not found'); }
    res.setHeader('Content-Type', MIME[path.extname(full)] || 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-store');
    res.end(fs.readFileSync(full));
  } catch (e) { res.statusCode = 500; res.end(String(e && e.stack || e)); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = 'http://localhost:' + server.address().port;

const ROUTES = ['dashboard', 'people', 'donations', 'donations/founders', 'donations/statements', 'merch', 'merch/items', 'ambassadors', 'ambassadors/invite', 'ambassadors/campaign',
  'classes', 'approvals', 'messages', 'email', 'gallery', 'gallery/press', 'testimonials', 'settings', 'settings/classes', 'settings/staff', 'settings/square'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const { launch } = await import('../../tests/j/cdp.mjs');
const b = await launch();
try {
  await b.evaluate('location.href = ' + JSON.stringify(base + '/admin.html?demo=1#dashboard') + '; 1');
  await sleep(2500);
  for (const r of ROUTES) { await b.evaluate('location.hash = ' + JSON.stringify('#' + r) + '; 1'); await sleep(1100); }
  // the duplicates screen and a few profiles, as staff would open them from People
  await b.evaluate('location.hash = "#people"; 1'); await sleep(900);
  const dupBtn = await b.evaluate('(function(){var x=[].slice.call(document.querySelectorAll("button,a")).find(function(e){return /duplicate/i.test(e.textContent)}); if(x){x.click(); return x.textContent.trim();} return "";})()');
  await sleep(1500);
  process.stdout.write('duplicates control: ' + JSON.stringify(dupBtn) + '\n');
} finally { await b.close(); }

/* ---------------- more staff answers: every person's profile and the first pages of the long lists ---------------- */
const recorded = Object.keys(staff);
const sample = (re) => recorded.filter((k) => re.test(k)).map((k) => ({ k, body: JSON.parse(k.slice(k.indexOf(' {'))) }));
const emails = Array.from(new Set(W.people.map((p) => p.email).concat([W.dup.person.email])));
for (const email of emails) {   // what a profile asks for when it opens (js/admin-people.js profile())
  for (const body of [{ action: 'get', email }, { action: 'emails', email, limit: 10 }, { action: 'duplicates.list', email, limit: 10 }]) {
    const r = await call('/api/admin-people', { body }); staff[keyOf('/api/admin-people', 'POST', body)] = { status: r.status, body: r.body };
  }
}
for (const [pathName, re] of [['/api/admin-people', /^POST \/api\/admin-people \{"action":"list"/], ['/api/admin-tools', /^POST \/api\/admin-tools \{"action":"donations.list"/]]) {
  for (const s of sample(re)) {
    const pg = s.body.page != null ? 'page' : s.body.offset != null ? 'offset' : null;
    if (!pg) continue;
    for (let i = 1; i < 6; i++) {
      const body = Object.assign({}, s.body); body[pg] = pg === 'page' ? Number(s.body.page) + i : Number(s.body.offset) + i * Number(s.body.limit || s.body.size || 25);
      const r = await call(pathName, { body, token: SAMPLE_TOKENS.staff }); staff[keyOf(pathName, 'POST', body)] = { status: r.status, body: r.body };
    }
  }
}

// Filters staff will click in a demo: each status tab, each class's attendee list, each email campaign.
const variant = async (pathName, action, field, values) => {
  const s = sample(new RegExp('^POST ' + pathName.replace(/\//g, '\\/') + ' \\{"action":"' + action.replace('.', '\\.') + '"'))[0];
  if (!s) return;
  for (const v of values) { const body = Object.assign({}, s.body, { [field]: v }); const r = await call(pathName, { body, token: SAMPLE_TOKENS.staff }); staff[keyOf(pathName, 'POST', body)] = { status: r.status, body: r.body }; }
};
await variant('/api/admin-tools', 'ambassadors.list', 'status', ['pending', 'approved', 'paused', 'rejected']);
await variant('/api/admin-tools', 'invites.list', 'status', ['sent', 'opened', 'joined', 'applied', 'approved', 'revoked']);
await variant('/api/admin-tools', 'members.list', 'status', ['approved', 'blocked', 'all', 'ready', 'staff']);
await variant('/api/admin-tools', 'donations.list', 'status', ['completed', 'refunded', 'failed']);
for (const s of D.sessions) {
  const body = { action: 'sessions.attendees', id: s.id, limit: 25, offset: 0 };
  const r = await call('/api/admin-tools', { body, token: SAMPLE_TOKENS.staff }); staff[keyOf('/api/admin-tools', 'POST', body)] = { status: r.status, body: r.body };
}
for (const c of campaigns) { const r = await call('/api/email-campaign', { method: 'GET', query: { id: c.id } }); staff[keyOf('/api/email-campaign', 'GET', null, '?id=' + c.id)] = { status: r.status, body: r.body }; }

// The photo screens: the sample has no photos (api/admin-gallery.js needs real file storage); empty lists of the real shape.
const G = require('../../api/admin-gallery.js').lib;
staff[keyOf('/api/admin-gallery', 'POST', { action: 'photos.list' })] = { status: 200, body: { ok: true, rows: [], albums: G.ALBUMS, max_bytes: G.MAX_BYTES, batch_max: G.BATCH_MAX, counts: { total: 0, published: 0, needs_consent: 0 } } };
staff[keyOf('/api/admin-gallery', 'POST', { action: 'press.list' })] = { status: 200, body: { ok: true, rows: [] } };

/* ---------------- public and member answers ---------------- */
const pub = {};
const put = (store, pathname, method, body, search, r) => { store[keyOf(pathname, method, body, search)] = { status: r.status, body: r.body }; };
let r = await call('/api/ambassadors', { method: 'GET' }); put(pub, '/api/ambassadors', 'GET', null, '', r);
for (const a of W.ambRows) { const q = '?a=' + a.slug; r = await call('/api/ambassadors', { method: 'GET', query: { a: a.slug } }); put(pub, '/api/ambassadors', 'GET', null, q, r); }
r = await call('/api/testimonials', { method: 'GET' }); put(pub, '/api/testimonials', 'GET', null, '', r);
const cat = { source: 'database', funds: settingsApi.DEFAULTS.funds, presets: settingsApi.DEFAULTS.presets, levels: settingsApi.DEFAULTS.levels, settings: Object.assign({}, settingsApi.DEFAULTS.settings), foundersTaken: FOUNDERS_TAKEN };
put(pub, '/api/donation-settings', 'GET', null, '', { status: 200, body: settingsApi.publicView(cat) });
const join = { action: 'join_context', token: INVITE_TOKEN };
r = await call('/api/ambassadors', { body: join }); put(pub, '/api/ambassadors', 'POST', join, '', r);
const joinR = { action: 'join_context', code: W.referral.code };
r = await call('/api/ambassadors', { body: joinR }); put(pub, '/api/ambassadors', 'POST', joinR, '', r);

const member = {};
for (const body of [{ action: 'me' }, { action: 'referral' }]) { r = await call('/api/ambassadors', { body, token: SAMPLE_TOKENS.ambassador }); put(member, '/api/ambassadors', 'POST', body, '', r); }

/* ---------------- write ---------------- */
const meta = { generated_at: WORLD_NOW.toISOString(), note: 'Invented sample data for sample mode (js/sample-mode.js). Built by tools/sample/build.mjs. Nothing here is real.' };
const accounts = {
  ambassador: { email: W.dana.email, id: W.dana.id, profile: { id: W.dana.id, email: W.dana.email, full_name: W.dana.full_name, phone: W.dana.phone, status: 'approved', role: 'member' } },
  staff: { email: W.staff.email, id: W.staff.id, profile: { id: W.staff.id, email: W.staff.email, full_name: W.staff.full_name, phone: '', status: 'approved', role: 'staff' } },
};
fs.mkdirSync(OUT, { recursive: true });
console.log('avatars (abstract images, no people): ' + JSON.stringify(writeAvatars()));
const write = (name, obj) => { fs.writeFileSync(path.join(OUT, name), JSON.stringify(obj) + '\n'); return fs.statSync(path.join(OUT, name)).size; };
const sizes = {
  'public.json': write('public.json', Object.assign({}, meta, { responses: pub })),
  'member.json': write('member.json', Object.assign({}, meta, { accounts, responses: member })),
  'staff.json': write('staff.json', Object.assign({}, meta, { responses: staff })),
};
const c = pub['GET /api/ambassadors'].body.campaign;
console.log('campaign: ' + c.raised_cents / 100 + ' of ' + c.goal_cents / 100 + ', ' + c.donors + ' donors, ' + c.gifts + ' gifts');
console.log('staff answers: ' + Object.keys(staff).length + '; sizes ' + JSON.stringify(sizes));
server.close();
