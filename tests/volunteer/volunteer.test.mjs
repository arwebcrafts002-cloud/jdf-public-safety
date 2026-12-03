// Volunteer application and get-involved forms through /api/intake. Offline: fetch is stubbed, nothing leaves the machine.
// Run: node --test tests/volunteer/
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const intake = require('../../api/intake.js');
const read = (f) => fs.readFileSync(new URL('../../' + f, import.meta.url), 'utf8');

function world(env = {}) {
  Object.assign(process.env, { SUPABASE_URL: 'https://fake-db.test', SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_test' }, env);
  for (const k of ['TURNSTILE_SECRET_KEY', 'VERCEL', 'REQUIRE_ORIGIN']) if (!(k in env)) delete process.env[k];
  if (!env.RESEND_API_KEY) { delete process.env.RESEND_API_KEY; delete process.env.STAFF_NOTIFY_TO; delete process.env.EMAIL_FROM; }
  const calls = [];
  globalThis.fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), opts, body: typeof opts.body === 'string' ? JSON.parse(opts.body) : opts.body });
    if (String(url).includes('turnstile')) return new Response(JSON.stringify({ success: false }), { status: 200 });
    return new Response('', { status: 201 });
  };
  return calls;
}
const mockRes = () => ({ code: 200, body: null, headers: {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; }, setHeader(k, v) { this.headers[k] = v; } });
const post = async (body, headers = {}) => { const res = mockRes(); await intake({ method: 'POST', headers, body }, res); return res; };

const VOL = {
  type: 'volunteer', page: '/volunteer', name: 'Test Applicant', email: 'Applicant@Example.org', phone: '555 000 0000', age: '31–45',
  neighborhood: 'Pico-Robertson', shul: 'Test shul, Rabbi Test', why_volunteer: 'To help.', interests: 'Bike patrol.', meaning: 'Community.',
  days: ['Monday', 'Sunday'], times: ['Evening'], frequency: 'Once a week', experience: 'No', follow_direction: 'Yes',
  scenario_suspicious: 'Call 911 & tell the <team leader>.', scenario_disagree: 'Follow it, raise it later.', scenario_confidential: 'Say nothing.',
  tense_response: 'Stay calm, avoid unnecessary confrontation, notify the team leader and follow instructions.',
  scenario_missed_shift: 'Tell the team leader early.', primary_responsibility: 'Observe and report.', acknowledgment: 'yes', signature: 'Test Applicant',
  website: '', cf_turnstile: 'x',
};
const GI = { type: 'get_involved', page: '/get-involved', name: 'Test Helper', email: 'helper@example.org', interests: ['Help at events', 'Not sure yet'], about: 'Hi' };

test('volunteer application is stored in contact_messages with every answer in payload', async () => {
  const calls = world();
  const r = await post(VOL);
  assert.equal(r.code, 200);
  const ins = calls.find((c) => c.url.includes('/rest/v1/'));
  assert.match(ins.url, /\/rest\/v1\/contact_messages$/);
  const rec = ins.body;
  assert.equal(rec.email, 'applicant@example.org');
  assert.equal(rec.name, 'Test Applicant');
  assert.equal(rec.message, 'Volunteer application');
  assert.equal(rec.payload.days, 'Monday, Sunday');
  assert.equal(rec.payload.tense_response, VOL.tense_response);
  for (const k of ['type', 'website', 'cf_turnstile']) assert.ok(!(k in rec.payload), k + ' not stored');
});

test('get-involved is stored with interests in the summary line', async () => {
  const calls = world();
  const r = await post(GI);
  assert.equal(r.code, 200);
  const rec = calls.find((c) => c.url.includes('/rest/v1/')).body;
  assert.equal(rec.message, 'Get involved: Help at events, Not sure yet');
  assert.equal(rec.payload.about, 'Hi');
});

test('missing required answers are refused and nothing is stored', async () => {
  for (const [base, key] of [[VOL, 'scenario_disagree'], [VOL, 'acknowledgment'], [VOL, 'days'], [VOL, 'email'], [GI, 'interests'], [GI, 'name']]) {
    const calls = world();
    const b = { ...base }; delete b[key];
    const r = await post(b);
    assert.equal(r.code, 422, key);
    assert.ok(!calls.some((c) => c.url.includes('/rest/v1/')), key);
  }
  const calls = world();
  assert.equal((await post({ ...VOL, days: [] })).code, 422);
  assert.equal((await post({ ...VOL, email: 'not-an-email' })).code, 422);
  assert.equal(calls.length, 0);
});

test('payload caps: 50 keys, 3000 characters each', () => {
  const b = { ...VOL, why_volunteer: 'x'.repeat(5000) };
  for (let i = 0; i < 80; i++) b['extra' + i] = 'v';
  const rec = intake._test.row('volunteer', b, {}, null);
  assert.equal(rec.payload.why_volunteer.length, 3000);
  assert.ok(Object.keys(rec.payload).length <= 50);
});

test('same gates as contact: Turnstile and Origin', async () => {
  world({ TURNSTILE_SECRET_KEY: 'secret' });
  assert.equal((await post(VOL)).code, 403);
  assert.equal((await post(GI)).code, 403);
  world();
  const r = await post(VOL, { origin: 'https://evil.example', 'content-type': 'application/json' });
  assert.equal(r.code, 403);
  assert.equal(r.body.error, 'bad_origin');
  world();
  assert.equal((await post({ ...VOL, website: 'spam' })).code, 200);
});

test('staff email lists every answer, escaped, with the right subject', async () => {
  const env = { RESEND_API_KEY: 're_test', STAFF_NOTIFY_TO: 'staff@example.org', EMAIL_FROM: 'JDF <info@example.org>' };
  let calls = world(env);
  await post(VOL);
  let mail = calls.find((c) => c.url.includes('resend')).body;
  assert.equal(mail.subject, '[JDF site] New bike patrol application');
  for (const s of ['Pico-Robertson', 'Monday, Sunday', 'Observe and report.', 'Call 911 &amp; tell the &lt;team leader&gt;.', 'scenario_missed_shift']) assert.ok(mail.html.includes(s), s);
  assert.ok(!mail.html.includes('<team leader>'));
  calls = world(env);
  await post(GI);
  mail = calls.find((c) => c.url.includes('resend')).body;
  assert.equal(mail.subject, '[JDF site] New get-involved request');
  assert.ok(mail.html.includes('Help at events, Not sure yet'));
});

test('report type is unchanged: stored in concern_reports, contents never emailed', async () => {
  const calls = world({ RESEND_API_KEY: 're_test', STAFF_NOTIFY_TO: 'staff@example.org', EMAIL_FROM: 'JDF <info@example.org>' });
  const r = await post({ type: 'report', description: 'Secret details here', location: 'Hidden place' });
  assert.equal(r.code, 200);
  assert.ok(calls.find((c) => c.url.includes('/rest/v1/concern_reports')));
  const mail = calls.find((c) => c.url.includes('resend')).body;
  assert.equal(mail.subject, '[JDF site] New report');
  assert.ok(!mail.html.includes('Secret details') && !mail.html.includes('Hidden place'));
});

test('pages: 911 line, no em dashes, field names match the server, share URL, header matches contact.html', () => {
  const hdr = (s) => s.slice(s.indexOf('<header'), s.indexOf('</header>'));
  const ftr = (s) => s.slice(s.indexOf('<footer'), s.indexOf('</footer>'));
  const contact = read('contact.html');
  for (const f of ['volunteer.html', 'bike-patrol.html', 'volunteer-events.html', 'volunteer-skills.html', 'get-involved.html']) {
    const s = read(f);
    assert.ok(s.includes('In an emergency, call 911.'), f);
    assert.ok(!s.includes('—'), f + ' has an em dash');
    assert.equal(hdr(s), hdr(contact)); assert.equal(ftr(s), ftr(contact));
    assert.ok(s.includes('js/volunteer.js') && s.includes('js/turnstile.js'));
    assert.ok(!s.includes('class="jdf-form'), 'main.js must not also handle this form');
  }
  const v = read('bike-patrol.html');
  assert.ok(v.includes('https://www.lajdf.com/bike-patrol'));
  for (const k of ['age', 'days', 'times', 'tense_response', 'scenario_missed_shift', 'acknowledgment', 'signature', 'screening']) assert.ok(v.includes('name="' + k + '"'), k);
  const sm = read('sitemap.xml');
  assert.ok(['/volunteer<', '/get-involved<', '/bike-patrol<', '/volunteer-events<', '/volunteer-skills<'].every((u) => sm.includes(u)));
});

test('3 Dec: /volunteer is a landing page; each way to help opens its own form', async () => {
  const l = read('volunteer.html');
  assert.ok(!l.includes('<form'), 'the landing page has no form of its own');
  for (const h of ['bike-patrol.html', 'volunteer-events.html', 'volunteer-skills.html', 'give.html#ambassadors', 'get-involved.html']) assert.ok(l.includes('href="' + h + '"'), h);
  for (const [f, role] of [['volunteer-events.html', 'Events and outreach'], ['volunteer-skills.html', 'Share your skills']]) {
    const s = read(f);
    assert.ok(s.includes('data-v-intake="volunteer_role"') && s.includes('name="role" value="' + role + '"'), f);
  }
  const calls = world();
  const ok = await post({ type: 'volunteer_role', role: 'Share your skills', name: 'Dana Cohen', email: 'dana@example.org', phone: '310 555 0100', skills: ['Legal'], experience: 'Attorney.' });
  assert.equal(ok.code, 200);
  const row = calls.find((c) => c.url.includes('contact_messages')).body;
  assert.equal(row.message, 'Volunteer: Share your skills');
  assert.equal(row.payload.skills, 'Legal');
  world();
  assert.notEqual((await post({ type: 'volunteer_role', role: 'Made up', name: 'A', email: 'a@example.org', phone: '1' })).code, 200, 'unknown role refused');
  world();
  assert.notEqual((await post({ type: 'volunteer_role', role: 'Events and outreach', name: 'A', email: 'a@example.org' })).code, 200, 'phone required');
});
