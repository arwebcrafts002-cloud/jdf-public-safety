// Lane teams (19 Nov 2026): the "Ambassador teams" board on /give (photo or initials, raised toward each ambassador's
// OWN goal, supporters, the top ten then "See all"), the ambassador page's goal, recent gifts (real names, one row per
// donor, the ticker), the varied gift levels with the Founders Club row, the member goal field, and the sample fixtures.
// Offline: in-memory fakes only. Run: node --test tests/teams/
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { makeFakeDb, makeRes, uuid } from '../c/fake-db.mjs';
import { setEnv } from '../a/harness.mjs';

setEnv();

const require = createRequire(import.meta.url);
const A = require('../../api/_lib/ambassadors.js');
const api = require('../../api/ambassadors.js');
const settings = require('../../api/donation-settings.js');
const read = (f) => fs.readFileSync(new URL('../../' + f, import.meta.url), 'utf8');

const NOW = new Date('2026-12-01T20:00:00.000Z');
const hrs = (h) => new Date(NOW.getTime() - h * 3600e3).toISOString();
const CAMPAIGN = { slug: 'year-end-2026', title: 'Year-end campaign 2026', goal_cents: 25000000, starts_at: '2026-11-21T08:00:00.000Z', ends_at: '2027-01-01T07:59:59.000Z', offline_cents: 0, offline_donors: 0, active: true };

function world() {
  const ambs = [], donations = [], donors = [];
  for (let i = 0; i < 14; i++) {
    const a = { id: uuid(), profile_id: uuid(), slug: 'amb-' + i, display_name: 'Ambassador ' + i, bio: 'Why ' + i, status: 'approved', show_on_leaderboard: true,
      goal_cents: i % 3 === 0 ? null : (i + 1) * 100000, photo_url: i === 0 ? 'https://example.org/a.jpg' : i === 1 ? 'http://example.org/b.jpg' : i === 2 ? 'javascript:alert(1)' : null,
      staff_note: 'private note ' + i, created_at: hrs(500), approved_at: hrs(400) };
    ambs.push(a);
    for (let k = 0; k <= i; k++) {
      const d = { id: uuid(), first_name: 'Donor' + i + 'x' + k, last_name: 'Private', email: 'd' + i + 'x' + k + '@example.org' };
      donors.push(d);
      donations.push({ id: uuid(), amount_cents: 18000, refunded_cents: 0, status: 'completed', paid_at: hrs(10 + i + k), donor_id: d.id, donor_email: d.email, is_anonymous: false, ambassador_id: a.id });
    }
  }
  ambs.push({ id: uuid(), profile_id: uuid(), slug: 'hidden-one', display_name: 'Hidden One', status: 'approved', show_on_leaderboard: false, created_at: hrs(500) });
  ambs.push({ id: uuid(), profile_id: uuid(), slug: 'paused-one', display_name: 'Paused One', status: 'paused', show_on_leaderboard: true, created_at: hrs(500) });
  return { db: makeFakeDb({ campaigns: [CAMPAIGN], ambassadors: ambs, donors, donations, profiles: [], donation_intents: [] }), ambs };
}
async function get(db, query) {
  const res = makeRes();
  await api({ method: 'GET', headers: {}, query: query || {} }, res, { ctx: { db, now: () => NOW } });
  return res.body;
}

test('the board lists EVERY approved, opted-in ambassador (not just ten) with photo (https only), own goal, raised and supporters', async () => {
  const w = world();
  const b = await get(w.db);
  assert.equal(b.leaderboard.length, 14, 'all fourteen, so "See all ambassadors" has the rest');
  assert.ok(!b.leaderboard.some((r) => /hidden-one|paused-one/.test(r.slug)), 'not the opted-out or the paused');
  for (const r of b.leaderboard) assert.deepEqual(Object.keys(r).sort(), ['display_name', 'gifts', 'goal_cents', 'photo_url', 'raised_cents', 'rank', 'slug']);
  const by = Object.fromEntries(b.leaderboard.map((r) => [r.slug, r]));
  assert.equal(by['amb-0'].photo_url, 'https://example.org/a.jpg');
  assert.equal(by['amb-1'].photo_url, null, 'an http photo is never sent');
  assert.equal(by['amb-2'].photo_url, null);
  assert.equal(by['amb-0'].goal_cents, null);
  assert.equal(by['amb-4'].goal_cents, 500000);
  assert.equal(by['amb-13'].gifts, 14);
  assert.equal(b.leaderboard[0].slug, 'amb-13', 'most raised first');
  const text = JSON.stringify(b);
  for (const leak of ['@', 'private note', 'profile_id', w.ambs[0].id, w.ambs[0].profile_id]) assert.ok(!text.includes(leak), 'leaks ' + leak);
  const card = (await get(w.db, { a: 'amb-1' })).ambassador;
  assert.equal(card.photo_url, null, 'the card drops an http photo too');
  assert.equal(card.goal_cents, 200000);
  assert.ok(A.LEADERBOARD_ALL >= 100 && A.LEADERBOARD_MAX === 10);
});

test('recent gifts: real names (no cutoff date), one row per donor by record OR email, anonymous kept', async () => {
  const dana = { id: uuid(), first_name: 'Dana', last_name: 'Cohen', email: 'dana@example.org' };
  const dana2 = { id: uuid(), first_name: 'Dana', last_name: 'Cohen', email: 'DANA@example.org' };   // a second donor row, same address
  const shy = { id: uuid(), first_name: 'Shy', last_name: 'Person', email: 'shy@example.org' };
  const g = (over) => Object.assign({ id: uuid(), amount_cents: 1800, refunded_cents: 0, status: 'completed', is_anonymous: false }, over);
  const donations = [
    g({ paid_at: '2026-11-21T12:00:00.000Z', donor_id: dana.id, donor_email: dana.email }),   // before the old cutoff: now named
    ...Array.from({ length: 6 }, (_, i) => g({ paid_at: hrs(30 + i), donor_id: dana2.id, donor_email: dana2.email })),
    g({ paid_at: hrs(2), donor_id: dana.id, donor_email: dana.email, amount_cents: 36000 }),
    g({ paid_at: hrs(3), donor_id: shy.id, donor_email: shy.email, is_anonymous: true }),
    g({ paid_at: hrs(4), donor_id: shy.id, donor_email: shy.email }),
  ];
  const db = makeFakeDb({ campaigns: [CAMPAIGN], ambassadors: [], donors: [dana, dana2, shy], donations, profiles: [], donation_intents: [] });
  const r = await get(db);
  assert.deepEqual(r.recent.map((x) => [x.name, x.amount_cents]), [['Dana Cohen', 36000], ['Anonymous', 1800]], 'Dana once (her newest gift), Shy once (newest gift was anonymous)');
  const early = A.publicGift({ paid_at: '2026-11-21T12:00:00.000Z', donor_id: dana.id, is_anonymous: false, amount_cents: 1800, refunded_cents: 0 }, { [dana.id]: 'Dana C.' });
  assert.equal(early.name, 'Dana C.', 'gifts from before 20 Nov show the name too');
  assert.ok(!/NAMES_SHOWN_FROM/.test(read('api/_lib/ambassadors.js')));
});

test('give.html: teams board right after the hero, then recent gifts; the way in keeps #ambassadors; the card has its own goal and Give button', () => {
  const g = read('give.html');
  const at = (x) => { const i = g.indexOf(x); assert.ok(i > 0, x); return i; };
  assert.ok(at('class="g-hero"') < at('id="teams"') && at('id="teams"') < at('data-voices') && at('data-voices') < at('g-need') && at('g-need') < at('id="ambassadors"') && at('id="ambassadors"') < at('id="g-recent"'));
  assert.match(g, /<h2 id="g-teams-h" class="g-teams-h">Ambassador teams<\/h2>/);
  assert.match(g, /Each ambassador leads a team of supporters\. Tap a team to see it\./);
  assert.match(g, /Be the first ambassador\./);
  for (const id of ['g-lb', 'g-teams-all', 'g-teams-btn', 'g-teams-grid', 'g-teams-first', 'g-amb-goal-k', 'g-amb-pct', 'g-amb-gifts', 'g-amb-give', 'g-ticker', 'g-recent-more', 'g-ledger-seats']) at('id="' + id + '"');
  assert.ok(at('id="ambassadors"') < at('class="g-levels"'), 'Lead a team sits high on the page (Brandon, 3 Dec); the hero link still lands on it');
  assert.match(g, /href="#ambassadors" class="g-textlink">Become an ambassador/);
  assert.match(g, /class="g-live"><i aria-hidden="true"><\/i>Live<\/p>/);
  assert.match(g, /css\/give\.css\?v=\d+/); assert.match(g, /js\/give\.js\?v=\d+/); assert.match(g, /js\/sample-mode\.js\?v=2/);
});

test('give.js: rows link to the team, show their own goal or just "raised", supporters, photos only https or this site', () => {
  const j = read('js/give.js');
  assert.match(j, /href="give\.html\?a=' \+ encodeURIComponent\(r\.slug\)/);
  assert.match(j, /raised' \+ \(r\.goal_cents \? ' of ' \+ usd\(r\.goal_cents\) \+ ' goal' : ''\)/);
  assert.match(j, /' supporter' : ' supporters'/);
  assert.match(j, /x\.protocol === 'https:' \|\| x\.origin === location\.origin/);
  assert.match(j, /var BOARD_TOP = window\.matchMedia && window\.matchMedia\('\(max-width: 640px\)'\)\.matches \? 3 : 4;/);
  assert.match(j, /'See all ' \+ rows\.length \+ ' ambassadors'/);
  // the ticker: paused on hover and focus, never under reduced motion
  assert.match(j, /if \(reduce \|\| !window\.setInterval\) return;/);
  for (const ev of ['mouseenter', 'mouseleave', 'focusin', 'focusout']) assert.ok(j.includes("'" + ev + "'"), ev);
  const rm = read('css/give.css').split('prefers-reduced-motion: reduce) { .g-bar i')[1] || '';
  assert.ok(/\.g-live i \{ animation: none; \}/.test(rm) && /\.g-meter\.is-live \.g-bar i::after \{ animation: none; display: none; \}/.test(rm), 'no pulse or shimmer under reduced motion');
  // the hero meter: count-up (final value at once under reduced motion), a running countdown to Dec 31 in Los Angeles
  assert.match(j, /if \(reduce \|\| !window\.requestAnimationFrame \|\| to <= 0\) \{ el\.textContent = fmt\(to\); return; \}/);
  assert.match(j, /return d \+ 'd ' \+ two\(h\) \+ 'h ' \+ two\(m\) \+ 'm ' \+ two\(s\) \+ 's';/);
  assert.match(j, /var END = Date\.parse\('2027-01-01T07:59:59Z'\);/);
  assert.match(read('give.html'), /<dt>Ends Dec 31<\/dt><dd id="g-days" class="g-count" role="timer"/);
  assert.ok(!/[–—]/.test(j + read('give.html') + read('css/give.css')), 'no en or em dashes');
});

test('gift levels: varied lines in all three places, the same text in db/presets-labels.sql, the Founders row stands out', () => {
  const want = { 180: 'Two hours of armed patrol', 360: 'Helps keep 24/7 dispatch answering', 618: 'Sponsor a self-defense class', 1800: 'Helps equip a patrol unit',
    3600: 'Helps fund K-9 explosive detection sweeps', 18000: 'Claim a Founders Club seat', 52000: 'Sponsors a patrol unit for a season' };
  const v = settings.publicView({ settings: settings.DEFAULTS.settings, funds: settings.DEFAULTS.funds, levels: settings.DEFAULTS.levels, presets: settings.DEFAULTS.presets, foundersTaken: null });
  assert.deepEqual(Object.fromEntries(v.presets.map((p) => [p.amount, p.label])), want);
  const sql = read('db/presets-labels.sql'), donate = read('donate.html'), give = read('give.html');
  for (const p of settings.DEFAULTS.presets) {
    assert.ok(sql.includes("(" + p.amount_cents + ", '" + p.label + "', '" + p.fund + "', '" + p.impact + "')"), 'sql has ' + p.label);
    assert.ok(donate.includes('data-amt="' + p.amount_cents / 100 + '" data-fund="' + p.fund + '" data-impact="' + p.impact + '"'), 'donate.html has ' + p.label);
    assert.ok(donate.includes('<span>' + p.label + '</span>'), 'donate.html tile ' + p.label);
  }
  assert.ok(!/insert|delete|drop/i.test(sql.replace(/--.*$/gm, '')), 'labels only: nothing added or removed');
  assert.match(sql, /is distinct from/, 'a second run changes nothing');
  assert.ok((give.match(/hours of (armed )?patrol/g) || []).length <= 3, 'far fewer "hours of patrol" lines on /give');
  assert.match(give, /<li class="is-founders"><a href="donate\.html\?amount=18000&amp;tier=founder" data-give>/);
  assert.match(give, /<a class="g-ledger-more" href="founders\.html">/);
  assert.match(read('js/give.js'), /\$\('g-ledger-seats'\)/);
});

test('member Ambassador tab: the goal is explained, $1,800 suggested for a new application, never forced on an existing page', () => {
  const html = read('account.html'), js = read('js/portal.js');
  assert.match(html, /Set your own goal\. It shows on your page and the leaderboard\./);
  assert.match(html, /id="a-goal-use" hidden>Use \$1,800<\/button>/);
  assert.match(js, /\(a \? '' : GOAL_SUGGESTED\)/);
  assert.match(js, /var GOAL_SUGGESTED = '1800';/);
});

test('sample fixtures: all eleven teams have their own goal ($1,800 to $25,000), a few abstract photos that exist, the board is high up', () => {
  const pub = JSON.parse(read('sample-data/public.json')).responses;
  const lb = pub['GET /api/ambassadors'].body.leaderboard;
  assert.equal(lb.length, 11);
  for (const r of lb) assert.ok(r.goal_cents >= 180000 && r.goal_cents <= 2500000, r.display_name + ' goal');
  assert.ok(new Set(lb.map((r) => r.goal_cents)).size >= 8, 'varied goals');
  const photos = lb.filter((r) => r.photo_url);
  assert.ok(photos.length >= 3 && photos.length < lb.length, 'a few with photos, the rest initials');
  for (const r of photos) {
    const m = /^https:\/\/www\.lajdf\.com\/sample-data\/avatars\/([a-z-]+\.png)$/.exec(r.photo_url);
    assert.ok(m, r.photo_url);
    const png = fs.readFileSync(new URL('../../sample-data/avatars/' + m[1], import.meta.url));
    assert.deepEqual([...png.slice(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], m[1] + ' is a PNG');
    assert.ok(png.length < 40000, m[1] + ' is small');
  }
  // js/sample-mode.js serves them from the page's own origin
  const SM = require('../../js/sample-mode.js');
  const out = SM.localPhotos({ leaderboard: [{ photo_url: photos[0].photo_url }, { photo_url: 'https://example.org/x.jpg' }] }, 'http://localhost:8080');
  assert.match(out.leaderboard[0].photo_url, /^http:\/\/localhost:8080\/sample-data\/avatars\//);
  assert.equal(out.leaderboard[1].photo_url, 'https://example.org/x.jpg');
  assert.match(read('tools/sample/avatars.mjs'), /NOT pictures of anyone/);
});

test('a team starting amount shows publicly only, never in staff figures or the campaign total (3 Dec)', () => {
  const src = read('api/_lib/ambassadors.js');
  assert.match(src, /raised_cents: s\.raised_cents \+ startOf\(a\), gifts: s\.gifts \+ startGifts\(a\), _at:/);
  assert.equal((src.match(/startOf\(a\)/g) || []).length, 2, 'leaderboard and public card only');
});
