// Lane W: the calendar SQL, the page wiring, the member demo data and the copy rules. Offline. Run: node --test tests/w/
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const read = (f) => fs.readFileSync(new URL('../../' + f, import.meta.url), 'utf8');
const sql = read('db/calendar.sql'), code = sql.replace(/--.*$/gm, '');
const PUBLISHED = /status = 'scheduled'\s+and \(publish_at is null or publish_at <= now\(\)\)/;

test('db/calendar.sql: three columns with checked values, no new table, nothing for visitors', () => {
  for (const c of ['audience   text', 'category   text', 'publish_at timestamptz']) assert.ok(code.includes('alter table training_sessions add column if not exists ' + c), c);
  assert.match(code, /audience in \('everyone', 'women', 'men', 'kids', 'teens', 'seniors'\)/);
  assert.match(code, /category in \('self-defense', 'situational-awareness', 'firearms-safety', 'martial-arts', 'community-event', 'other'\)/);
  assert.ok(!/create table|drop table|drop column|disable row level|truncate/i.test(code), 'only changes to what exists');
  assert.ok(!/grant[^;]*\bto anon\b/i.test(code), 'nothing granted to visitors');
  assert.match(code, /revoke execute on function session_availability\(\), register_for_session\(uuid\) from public, anon;/);
  assert.match(code, /if not exists \(select 1 from pg_constraint where conname = 'training_sessions_audience_check'\)/, 'safe to run twice');
  assert.match(code, /where t\.id = s\.track_id and s\.audience is null;/, 'backfill never overwrites a value staff chose');
});

test('db/calendar.sql: members see and book only published sessions, enforced in the policy and the functions', () => {
  const policy = code.slice(code.indexOf('create policy sessions_read_members'), code.indexOf(';', code.indexOf('create policy sessions_read_members')));
  assert.match(policy, /for select to authenticated/);
  assert.match(policy, /is_staff\(\) or \(is_approved\(\) and status = 'scheduled'/, 'staff see everything; members only scheduled');
  assert.match(policy, /\(publish_at is null or publish_at <= now\(\)\)/, 'and only once published');
  assert.match(code, /drop policy if exists sessions_read_members on training_sessions;/);
  const reg = code.slice(code.indexOf('create or replace function register_for_session'), code.indexOf('end $$;', code.indexOf('create or replace function register_for_session')));
  assert.match(reg, /where id = p_session and status = 'scheduled' and starts_at > now\(\)\s+and \(publish_at is null or publish_at <= now\(\)\)\s+for update;/);
  assert.match(reg, /raise exception 'session_unavailable'/);
  assert.match(reg, /signup_count >= 3/, 'the QA L5 limit from db/training.sql is kept');
  assert.match(reg, /security definer set search_path = public/);
  const avail = code.slice(code.indexOf('create or replace function session_availability'), code.indexOf('$$;', code.indexOf('create or replace function session_availability')));
  assert.match(avail, /s\.status = 'scheduled' and \(s\.publish_at is null or s\.publish_at <= now\(\)\)/);
  assert.ok(!/session_locations/.test(code), 'the address rule is not touched');
});

test('the member page: calendar container, stylesheet and script in the right order; location rule unchanged', () => {
  const html = read('account.html'), portal = read('js/portal.js');
  assert.match(html, /<link rel="stylesheet" href="css\/calendar\.css">/);
  const order = ['js/member-app.js', 'js/calendar.js', 'js/portal.js'].map((s) => html.indexOf('<script src="' + s + '"') > 0 ? html.indexOf('<script src="' + s + '"') : html.indexOf('<script src="' + s + '?v='));
  assert.ok(order.every((i, k) => i > 0 && (k === 0 || i > order[k - 1])), 'member-app, calendar, then portal');
  const classes = html.slice(html.indexOf('data-panel="classes"'), html.indexOf('data-panel="giving"'));
  assert.ok(classes.includes('id="p-cal"') && classes.includes('id="p-cal-wrap" hidden'), 'inside the Classes section, hidden until mounted');
  assert.match(portal, /var CAL_COLS = ',audience,category,publish_at';/);
  assert.ok(!/venue|address/.test(portal.match(/var CAL_COLS = [^;]+;/)[0]), 'the calendar columns never include a location');
  assert.match(portal, /sessions = sessions\.filter\(function \(s\) \{ return !s\.publish_at \|\| new Date\(s\.publish_at\) <= new Date\(\); \}\);/);
  assert.match(portal, /var cal = approved && window\.JDFCalendar && \$\('#p-cal'\)/, 'only approved members get the calendar');
  assert.match(portal, /return locationHtml\(s, mr \|\| null, calSeen\.loc\[s\.id\] \|\| null\)/, 'the dialog uses the one location template');
  assert.equal((portal.match(/loc\.(venue|address)/g) || []).length, 2, 'venue and address still appear in exactly one template');
});

test('the staff page: stylesheet and script, calendar before the classes view; save sends the new fields', () => {
  const html = read('admin.html'), js = read('js/admin-classes.js');
  assert.match(html, /<link rel="stylesheet" href="css\/calendar\.css">/);
  const order = ['js/staff-app.js', 'js/calendar.js', 'js/admin-classes.js'].map((s) => html.indexOf('<script src="' + s + '"') > 0 ? html.indexOf('<script src="' + s + '"') : html.indexOf('<script src="' + s + '?v='));
  assert.ok(order.every((i, k) => i > 0 && (k === 0 || i > order[k - 1])));
  assert.match(js, /'arrival_notes', 'audience', 'category', 'publish_at'\]\.forEach/);
  assert.match(js, /<input name="publish_at" type="datetime-local">/);
  assert.match(js, /S\.call\('sessions\.calendar', range\)/);
  assert.match(js, /listEls: \[\$\('#cl-list'\), \$\('#cl-scope-wrap'\)\]/, 'the existing list is the List view');
  assert.match(read('api/admin-tools.js'), /'sessions\.calendar': sessionsCalendar,/);
});

test('js/calendar.js only draws what it is given: no database, no network, no address lookups', () => {
  const c = read('js/calendar.js');
  assert.ok(!/supabase|\.rpc\(|db\.from\(|fetch\(|XMLHttpRequest|session_locations/.test(c));
  assert.ok(!/innerHTML\s*=\s*[^;]*\+\s*(ev|e|s)\.(title|area|trackName)\b(?!\))/.test(c), 'text goes through esc()');
  assert.match(c, /try \{\s*var raw = storage \? storage\.getItem\(key\)/, 'localStorage read is wrapped');
  assert.match(c, /if \(storage\) storage\.setItem\(key/);
});

test('member demo data keeps the publish rule: drafts and not-yet-published sessions never reach a member', async () => {
  const shell = read('js/member-app.js');
  const el = { classList: { add() {}, contains: () => false } };
  const ctx = {
    document: { body: el, documentElement: el, querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, getElementById: () => null },
    location: { hostname: 'example.org', search: '', hash: '', pathname: '/account.html' }, history: { replaceState() {} },
    matchMedia: () => ({ matches: true }), addEventListener() {}, scrollTo() {}, fetch: () => null, supabase: {},
    Intl, Date, URLSearchParams, Promise, setTimeout, JSON, Number, String, Math, Object, Array, console,
  };
  ctx.window = ctx;
  vm.runInNewContext(shell, ctx);
  const f = ctx.JDF_APP._fake({ now: Date.now() });
  const ids = JSON.parse(JSON.stringify(f.rows('training_sessions').map((s) => s.id)));
  assert.deepEqual(ids, ['s1', 's2', 's3', 's4', 's5'], 'the draft (s6) and the later one (s7) are not listed');
  assert.ok(f.sessions.some((s) => s.id === 's6' && s.status === 'draft') && f.sessions.some((s) => s.id === 's7' && s.publish_at));
  assert.equal((await f.client.rpc('register_for_session', { p_session: 's7' })).error.message, 'session_unavailable');
  assert.equal((await f.client.rpc('register_for_session', { p_session: 's6' })).error.message, 'session_unavailable');
  const avail = JSON.parse(JSON.stringify((await f.client.rpc('session_availability')).data.map((a) => a.session_id)));
  assert.deepEqual(avail, ['s1', 's2', 's3', 's4', 's5']);
  assert.ok(f.rows('training_sessions').every((s) => s.audience && s.category), 'every listed session carries who it is for and its type');
});

test('copy rules: no em or en dashes, no secret keys, in every file this lane wrote or touched', () => {
  const files = ['js/calendar.js', 'css/calendar.css', 'db/calendar.sql', 'tests/w/calendar.test.mjs', 'tests/w/api.test.mjs', 'tests/w/static.test.mjs', 'tests/w/shots.mjs', 'tests/w/demo-server.mjs',
    'js/portal.js', 'js/member-app.js', 'js/admin-classes.js', 'api/admin-tools.js', 'account.html', 'admin.html', 'tools/portal-rls-test.mjs', 'docs/lanes/W-REPORT.md'];
  for (const f of files) {
    if (!fs.existsSync(new URL('../../' + f, import.meta.url))) continue;
    const s = read(f);
    assert.ok(!/[\u2013\u2014]/.test(s), f + ' has a dash');
    if (!f.startsWith('tests/')) assert.ok(!/&mdash;|&ndash;|&#8212;|&#8211;/.test(s), f + ' has a dash entity');
    // Browser files may not even name the server key; SQL names the service_role ROLE, which is not a secret.
    if (/^(js|css)\/|\.html$/.test(f)) assert.ok(!/sb_secret_|service_role|SERVICE_ROLE/.test(s), f + ' mentions a secret key');
    assert.ok(!/sb_secret_[A-Za-z0-9]{8,}|eyJ[A-Za-z0-9_-]{20,}\./.test(s), f + ' holds what looks like a real key');
  }
});
