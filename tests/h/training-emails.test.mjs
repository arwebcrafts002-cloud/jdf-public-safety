// Lane H: the training email templates, rendered with the data lane C's code really sends.
// Run: node --test tests/h/        (plain node, no network, no dependencies, sends nothing)
//
// The training code (api/training-notify.js) runs against lane C's in-memory database (tests/c/fake-db.mjs),
// with the address reveal set to 48 hours (the new staff-setting default) instead of the fake's 24, and every
// email it tries to send is captured and rendered through the real email library (api/_lib/email.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { makeFakeDb, makeSender, uuid } from '../c/fake-db.mjs';

const require = createRequire(import.meta.url);
const DASH = new RegExp('[' + String.fromCharCode(0x2013, 0x2014) + ']'); // en and em dash
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const E = require('../../api/_lib/email.js');
const TPL = require('../../api/_lib/templates.js');
const T = require('../../api/training-notify.js').lib;

const H = 3600e3;
const REVEAL = 48;
const NOW = new Date('2026-11-11T20:00:00.000Z');
const SECRETS = ['Secret Venue 77', '999 Hidden Road', 'Knock twice at the blue gate'];
const ENV = { SUPABASE_URL: 'https://example.invalid', SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_test', RESEND_API_KEY: 'test', EMAIL_FROM: 'JDF <test@example.org>', STAFF_NOTIFY_TO: 'staff@example.org', SITE_URL: 'https://example.org' };
const NAMES = ['training-signup-confirmation', 'training-waitlist', 'training-reminder', 'training-session-changed', 'training-session-cancelled'];

// Merge tags lane C passes (docs/lanes/C-REPORT.md, ORCHESTRATOR TODO 4, and baseData() in api/training-notify.js).
const BASE = ['first_name', 'session_name', 'session_type', 'session_date', 'session_time', 'session_length', 'area', 'reference_id', 'schedule_url', 'cancel_url', 'site_url'];
const EXTRA = {
  'training-signup-confirmation': ['signup_type', 'party_size', 'calendar_url', 'session_location', 'arrival_notes'],
  'training-waitlist': [],
  'training-reminder': ['session_location', 'arrival_notes', 'hours_before'],
  'training-session-changed': ['changes', 'seat_status'],
  'training-session-cancelled': ['reason'],
};
const DEFAULTS = ['signer_name', 'signer_title', 'mailing_address', 'site_url', 'logo_url']; // filled by the email library itself

const src = (n) => fs.readFileSync(path.join(root, 'emails', n + '.html'), 'utf8');
const render = (n, data) => E.renderTemplate(n, data, { overrides: {} });
const hasSecret = (s) => SECRETS.some((x) => String(s).includes(x));
const preheader = (html) => (/<div style="display:none[^>]*>([\s\S]*?)<\/div>/.exec(html) || [])[1] || '';

// Every object with starts_at and reveal_at gets a 48-hour reveal, as address_reveal_hours() would give.
function reveal48(db) {
  const rest = db.rest;
  const fix = (x) => {
    if (Array.isArray(x)) x.forEach(fix);
    else if (x && typeof x === 'object') {
      if (x.starts_at && Object.prototype.hasOwnProperty.call(x, 'reveal_at')) x.reveal_at = new Date(new Date(x.starts_at).getTime() - REVEAL * H).toISOString();
      for (const v of Object.values(x)) if (v && typeof v === 'object') fix(v);
    }
    return x;
  };
  db.rest = async (...a) => fix(await rest(...a));
  return db;
}

function world() {
  const track = { id: uuid(), slug: 'self-defense-women', name: 'Self-defense for women', audience: 'Women', sort: 7 };
  const p = (name) => ({ id: uuid(), email: name + '@example.com', full_name: name[0].toUpperCase() + name.slice(1) + ' Tester', phone: '555', status: 'approved', role: 'member' });
  const m1 = p('alma'), m2 = p('ben');
  const sess = (hoursAhead) => ({ id: uuid(), track_id: track.id, title: null, starts_at: new Date(NOW.getTime() + hoursAhead * H).toISOString(), ends_at: new Date(NOW.getTime() + (hoursAhead + 2) * H).toISOString(), capacity: 1, price_cents: 0, status: 'scheduled', area: 'Pico-Robertson', updated_at: NOW.toISOString() });
  const far = sess(6 * 24), near = sess(30); // far: outside a 48-hour window; near: inside it (but outside 24)
  const loc = (s) => ({ session_id: s.id, venue: SECRETS[0], address: SECRETS[1], arrival_notes: SECRETS[2] });
  const reg = (s, m, status) => ({ id: uuid(), session_id: s.id, user_id: m.id, status, created_at: NOW.toISOString(), notified_at: null, promoted_at: null, reminder_sent_at: null });
  const db = reveal48(makeFakeDb({
    training_tracks: [track], profiles: [m1, m2], training_sessions: [far, near], session_locations: [loc(far), loc(near)],
    registrations: [reg(far, m1, 'confirmed'), reg(near, m1, 'confirmed'), reg(far, m2, 'waitlist'), reg(near, m2, 'waitlist')],
  }));
  return { db, far, near, m1, m2 };
}

function ctxFor(w, now) {
  const send = makeSender();
  return { ctx: T.makeCtx(ENV, { db: w.db, send, now: () => now || NOW }), sent: send.sent };
}

/* ------------------------------------------------------------------ */
/* The template files themselves                                      */
/* ------------------------------------------------------------------ */
test('all five training templates exist, are built into templates.js, and are transactional', () => {
  for (const n of NAMES) {
    assert.ok(fs.existsSync(path.join(root, 'emails', n + '.html')), n + ' exists');
    assert.equal(TPL.templates[n] && TPL.templates[n].html, src(n).replace(/\r\n/g, '\n'), n + ' is current in api/_lib/templates.js (run node tools/build-templates.mjs)');
    assert.ok(!E.MARKETING_TEMPLATES.has(n), n + ' is not marketing');
    assert.ok(!/unsubscribe_url|preferences_url/.test(src(n)), n + ' has no unsubscribe link');
    assert.match(src(n), /It is not a marketing email\./, n + ' says it is transactional');
  }
});

test('brand (lane J design): original shield in the navy masthead, gold rule, white sheet, 911 first', () => {
  for (const n of NAMES) {
    const h = src(n);
    assert.ok(/src=\"https:\/\/www\.lajdf\.com\/images\/(email|icon)-shield\.png\"/.test(h), n + ' masthead uses the shield from tools/email-catalog.mjs');
    assert.ok(!h.includes('jdf-email-header') && !h.includes('images/logo.png'), n + ' has no old header image or footer logo');
    for (const c of ['#0b1329', '#d97706', '#ffffff']) assert.ok(h.includes(c), n + ' uses ' + c);
    const foot = h.slice(h.lastIndexOf('<table role="presentation" class="wrap" width="600"'));
    assert.ok(!foot.includes('bgcolor="#0b1329"'), n + ' footer sits quietly on the canvas');
    assert.match(foot, /911 comes first\./, n + ' footer keeps 911 first');
  }
});

test('copy: no hard-coded 24 hours, no em or en dashes', () => {
  for (const n of NAMES) {
    const h = src(n);
    assert.ok(!/\b24[\s-]*(hours?|hrs?|h)\b/i.test(h) && !/twenty[\s-]*four/i.test(h), n + ' must not hard-code 24 hours');
    assert.ok(!DASH.test(h), n + ' has no en or em dash');
  }
});

test('merge tags: each template uses only tags lane C passes (or the library fills)', () => {
  for (const n of NAMES) {
    const allowed = new Set([...BASE, ...EXTRA[n], ...DEFAULTS]);
    const extra = E.tagsOf(src(n)).filter((t) => !allowed.has(t));
    assert.deepEqual(extra, [], n + ' uses tags nobody fills');
    for (const t of EXTRA[n]) assert.ok(E.tagsOf(src(n)).includes(t), n + ' shows {{' + t + '}}');
  }
});

test('location tags appear only in the confirmation and the reminder', () => {
  for (const n of ['training-waitlist', 'training-session-changed', 'training-session-cancelled']) {
    const tags = E.tagsOf(src(n));
    assert.ok(!tags.includes('session_location') && !tags.includes('arrival_notes') && !tags.includes('area'), n + ' carries no location tag');
  }
  assert.match(src('training-reminder'), /Do not share this location\./);
  assert.match(src('training-signup-confirmation'), /Do not share the class location\./);
});

/* ------------------------------------------------------------------ */
/* Rendered with what the training code actually sends               */
/* ------------------------------------------------------------------ */
test('end to end: every email the training code sends renders completely, the address only where allowed', async () => {
  const w = world();
  const all = [];
  const run = async (fn, now) => { const { ctx, sent } = ctxFor(w, now); await fn(ctx); all.push(...sent); return sent; };

  // 1. alma registers for both classes: far (no address yet) and near (inside the 48-hour window).
  const far = await run((c) => T.confirmRegistration(c, w.far.id, w.m1.id));
  const near = await run((c) => T.confirmRegistration(c, w.near.id, w.m1.id));
  // 2. ben joins both waitlists.
  const wl = await run((c) => T.confirmRegistration(c, w.far.id, w.m2.id));
  // 3. about four days later the far class is inside its window: its reminder is due.
  const rem = await run((c) => T.sendDueReminders(c), new Date(new Date(w.far.starts_at).getTime() - 40 * H));
  // 4. staff change the near class (time and location), then cancel the far class with and without a reason.
  const chg = await run(async (c) => T.sendChangeNotices(c, await T.getSession(w.db, w.near.id), ['time', 'location']));
  const can = await run(async (c) => T.sendCancelNotices(c, await T.getSession(w.db, w.far.id), 'The instructor is unwell.'));
  const can2 = await run(async (c) => T.sendCancelNotices(c, await T.getSession(w.db, w.far.id), ''));

  const member = all.filter((e) => e.template !== 'internal-staff-notification');
  assert.deepEqual([...new Set(member.map((e) => e.template))].sort(), NAMES.slice().sort(), 'every training template was exercised');

  for (const e of member) {
    const r = await render(e.template, e.data);
    const where = e.template + ' to ' + e.to;
    assert.ok(!/\{\{/.test(r.html + r.subject + r.text), where + ': no unfilled tags');
    assert.ok(!DASH.test(r.html + r.text + r.subject), where + ': no dashes');
    assert.ok(!hasSecret(r.subject) && !hasSecret(preheader(r.html)), where + ': never an address in the subject or preview line');
    assert.ok(!/href="#"/.test(r.html), where + ': every link has a real target');
    assert.ok(!/\b24[\s-]*hours?\b/i.test(r.html + r.text), where + ': no 24 hours with a 48-hour setting');
    const allowed = e.template === 'training-reminder' || (e.template === 'training-signup-confirmation' && e.data.session_location.includes(SECRETS[1]));
    if (!allowed) assert.ok(!hasSecret(r.html) && !hasSecret(r.text), where + ': must not carry the address');
  }

  // far confirmation: no address, says when it comes, from the database's number.
  const fc = far.find((e) => e.to === w.m1.email);
  const fr = await render(fc.template, fc.data);
  assert.ok(!hasSecret(fr.html) && !hasSecret(fr.text));
  assert.match(fr.text, /Location Emailed to you 48 hours before class/);
  assert.ok(!/Arrival notes/.test(fr.text), 'empty arrival notes row is dropped');
  assert.match(fr.text, /Seat confirmed/i);
  assert.match(fr.text, /General area Pico-Robertson/);
  assert.match(fr.html, /href="https:\/\/calendar\.google\.com\/calendar\/render\?[^"]*"[^>]*>Add to calendar</, 'calendar link is a real link');
  assert.ok(!hasSecret(decodeURIComponent(fc.data.calendar_url)), 'the calendar link has no location');

  // near confirmation inside the window: the address, the arrival notes and the do-not-share line.
  const nc = near.find((e) => e.to === w.m1.email);
  const nr = await render(nc.template, nc.data);
  for (const s of SECRETS) assert.ok(nr.text.includes(s), 'inside the window the confirmation has ' + s);
  assert.match(nr.text, /Do not share the class location\./);

  // waitlist: no location at all, says how a seat comes.
  const wm = wl.find((e) => e.to === w.m2.email);
  assert.equal(wm.template, 'training-waitlist');
  const wr = await render(wm.template, wm.data);
  assert.ok(!hasSecret(wr.html) && !/Pico-Robertson<\/td>/.test(wr.html));
  assert.match(wr.text, /On the waitlist/);
  assert.match(wr.subject, /waitlist/i);

  // reminder: the address, the notes, the hours from the database, and the do-not-share line.
  assert.equal(rem.length, 1);
  const rr = await render(rem[0].template, rem[0].data);
  for (const s of SECRETS) assert.ok(rr.html.includes(s) && rr.text.includes(s), 'reminder has ' + s);
  assert.match(rr.text, /Do not share this location\./);
  assert.match(rr.text, /48 hours before the start/);
  assert.match(rr.subject, /^Class reminder and location: /);

  // change notice: each change on its own line, the seat status, no address.
  const cm = chg.find((e) => e.to === w.m1.email), cw = chg.find((e) => e.to === w.m2.email);
  const cr = await render(cm.template, cm.data), cwr = await render(cw.template, cw.data);
  const lines = cm.data.changes.split('\n');
  assert.equal(lines.length, 2);
  for (const l of lines) assert.ok(cr.text.split('\n').includes(l), 'change line on its own line: ' + l);
  assert.match(cr.html, /white-space:pre-line;">New date and time/);
  assert.match(cr.text, /Your seat is still confirmed\./);
  assert.match(cwr.text, /You are still on the waitlist\./);

  // cancellation: the reason when given, nothing at all when not.
  const c1 = await render(can[0].template, can[0].data), c2 = await render(can2[0].template, can2[0].data);
  assert.match(c1.text, /A note from our team: The instructor is unwell\./);
  assert.ok(!/A note from our team/.test(c2.text), 'empty reason: the note row is dropped');
  assert.match(c2.subject, /^Class cancelled: /);
});

test('optional rows: empty hours_before and arrival_notes drop cleanly from the reminder', async () => {
  const data = { first_name: 'Dana', session_name: 'Awareness', session_type: '', session_date: 'Sunday, December 6, 2026', session_time: '10:00 AM to 12:00 PM (Pacific)', session_length: '', area: '', reference_id: 'T-ABC', schedule_url: 'https://www.lajdf.com/trainings.html', cancel_url: 'https://www.lajdf.com/trainings.html', session_location: 'Hall, 1 Main St', arrival_notes: '', hours_before: '' };
  const r = await render('training-reminder', data);
  assert.ok(!/hours before the start/.test(r.text), 'no sentence with a blank number');
  assert.ok(!/Arrival notes/.test(r.text) && !/Class type/.test(r.text) && !/Length/.test(r.text));
  assert.match(r.text, /Location Hall, 1 Main St/);
  assert.match(r.text, /Do not share this location\./);
  const noLoc = await render('training-reminder', Object.assign({}, data, { session_location: '' }));
  assert.ok(/>Location<\/td>/.test(r.html) && !/>Location<\/td>/.test(noLoc.html), 'an empty location row is dropped');
  assert.match(noLoc.text, /Location missing or unclear\? Reply to this email or call \(213\) 260-0061/);
});

test('merge values stay escaped in the new templates', async () => {
  const evil = '<img src=x onerror=alert(1)>';
  const r = await render('training-session-changed', { first_name: evil, session_name: 'S', session_date: 'D', session_time: 'T', reference_id: 'R', schedule_url: 'javascript:alert(1)', cancel_url: 'https://x.org', changes: evil + '\nline two', seat_status: evil });
  assert.ok(!r.html.includes('<img src=x') && r.html.includes('&lt;img src=x'));
  assert.ok(!/href="javascript:/i.test(r.html));
  const c = await render('training-session-cancelled', { first_name: 'A', session_name: 'S', session_date: 'D', session_time: 'T', reference_id: 'R', schedule_url: 'https://x.org', reason: '</div></td></tr><tr><td>' + evil });
  assert.ok(!c.html.includes('<img src=x') && c.html.includes('&lt;/div&gt;'));
});
