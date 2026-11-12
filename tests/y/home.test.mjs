// Lane Y offline checks: home story, header actions, create-account route, merch. Plain node.
import fs from 'node:fs';
let fail = 0; const ok = (c, m) => { if (!c) { fail++; console.log('FAIL', m); } };
const rd = f => fs.readFileSync(f, 'utf8');
const idx = rd('index.html'), merch = rd('merch.html'), join = rd('join.html'), deck = rd('docs/ref/pitch-deck-text.txt').replace(/\s+/g, ' ');
const flat = t => t.replace(/<[^>]+>/g, ' ').replace(/&middot;/g, '.').replace(/\s+/g, ' ');
// order of the story
const order = ['class="h-hero"', 'id="zone"', 'id="threat"', 'id="gap"', 'id="protect"', 'id="mission"', 'id="compare"', 'id="founders"', 'id="get-involved"', 'class="x-911"'];
const pos = order.map(k => idx.indexOf(k)); ok(pos.every((p, i) => p > 0 && (i === 0 || p > pos[i - 1])), 'home sections present and in story order');
// hero
ok(/images\/jdf-shield-original\.png" alt="JDF Public Safety shield"/.test(idx) && /href="donate\.html" class="btn gold">Donate</.test(idx) && /href="#protect"[^>]*>How we protect</.test(idx), 'hero: shield, Donate, How we protect');
ok(!/Protecting our community|Strengthening our future/.test(idx), 'hero: old headline gone');
// mission, vision and values word for word from the deck
const text = flat(idx);
for (const w of ['To protect lives, deter crime, and strengthen the resilience of the communities we serve through visible, professional, and coordinated public safety operations that complement the work of law enforcement rather than attempting to replace it.',
  'To be recognized as one of the leading nonprofit community protection organizations in the United States: continuously staffed, professionally accountable, and trusted equally by the residents we protect and by the law enforcement agencies and public agencies we work alongside every day.']) {
  ok(text.includes(w), 'mission/vision verbatim on Home'); ok(deck.includes(w), 'mission/vision matches deck');
}
for (const v of ['Presence over reaction', 'Coordination, never substitution', 'Accountability to the donor', 'Professional standards']) ok(text.includes(v), 'value: ' + v);
// no financials from the deck
for (const bad of ['249,000', '332,050', '782,060', '9.58', '1,200,844', '89.2', '89%', '32,364', '647,276', 'raise', 'sponsorship']) ok(!new RegExp(bad, 'i').test(idx), 'no deck financials on Home: ' + bad);
// facts used are in the deck
for (const n of ['6,274', '817', '202', '8,555', '5.2', '66', '80', '54%']) ok(deck.includes(n) && idx.includes(n), 'stat ' + n);
// 911 first and complement LAPD
ok(/Call 911 first/.test(idx) && /never replaces/.test(idx) && /class="x-911"/.test(idx), 'home: 911 first and complements LAPD');
// newsletter form
ok(/id="newsletter"/.test(idx) && /fetch\('\/api\/email-subscribe', \{ method: 'POST', headers: \{ 'Content-Type': 'application\/json' \}/.test(idx) && /name="company"/.test(idx), 'home: newsletter posts JSON to /api/email-subscribe with honeypot');
// header actions
const hd = idx.slice(idx.indexOf('<header'), idx.indexOf('</header>'));
const right = hd.slice(hd.indexOf('class="nav-right"'), hd.indexOf('class="hamburger"'));
ok((right.match(/<a /g) || []).length === 2 && /class="nav-911"[^>]*>911</.test(right) && /class="top-cta">Donate</.test(right), 'header right: only a plain 911 link and Donate');
ok(!/Sign in/.test(right) && !/Report a Concern/.test(right), 'header right: no Sign in, no Report a Concern');
const menu = hd.slice(hd.indexOf('class="main-nav"'), hd.indexOf('class="nav-right"'));
const gi = menu.slice(menu.indexOf('Get Involved'), menu.indexOf('menu-4'));
for (const [t, h] of [['Donate', 'donate.html'], ['Founders Club', 'founders.html'], ['Create an account', 'join.html'], ['Member sign in', 'account.html'], ['Newsletter', '#newsletter'], ['Merch', 'merch.html'], ['Volunteer', 'contact.html']]) ok(new RegExp(`href="[^"]*${h}[^"]*" class="dropdown-link"><span class="dropdown-title">${t}<`).test(gi), `Get Involved menu: ${t}`);
const ct = menu.slice(menu.indexOf('>Contact<'));
ok(/report-concern\.html/.test(ct) && !/report-concern/.test(gi), 'Report a Concern sits under Contact, not Get Involved');
ok(/footer-col">\s*<h4>Contact<\/h4>[\s\S]*report-concern\.html/.test(idx) && /Member sign in/.test(idx.slice(idx.indexOf('<footer'))), 'footer: Contact column and Member sign in');
const css = rd('css/site-shell.css'); const n911 = (css.match(/\.nav-911[^{]*\{[^}]*\}/g) || []).join('');
ok(!/border-radius|background:\s*#|border:\s*1px/.test(n911.replace(/background: none|border: 0/g, '')), '911 in the nav has no pill, border or fill');
// every "create an account" link goes to the route
for (const f of fs.readdirSync('.').filter(x => x.endsWith('.html') && !/^admin/.test(x) && x !== 'account.html')) for (const m of rd(f).matchAll(/<a [^>]*href="([^"]+)"[^>]*>\s*Create an account/g)) ok(/(^|\/)join\.html$/.test(m[1]) || /account\.html#signup/.test(m[1]), `${f}: Create an account -> ${m[1]}`);
// join route
ok(/account\.html#signup/.test(join) && /location\.replace\('account\.html#signup'\)/.test(join) && /http-equiv="refresh"/.test(join), 'join.html forwards to account.html#signup');
ok(/data-tab="signup"/.test(rd('account.html')) && /location\.hash === '#signup'/.test(rd('js/portal.js')), 'account.html opens the sign-up tab on #signup');
// merch
ok((merch.match(/Not available yet\./g) || []).length === 4 && (merch.match(/Create an account and we will tell you when it is/g) || []).length === 4, 'merch: each of 4 items says Not available yet and offers create-account');
ok(/\/api\/email-subscribe/.test(merch), 'merch: newsletter option kept');
// no em dashes
for (const f of ['index.html', 'merch.html', 'join.html', 'css/home.css', 'tools/apply-shell.py']) ok(!/—|&mdash;/.test(rd(f)), `${f}: em dash`);
// calm: only one infinite animation in motion.css, none added by home.css
ok(!/infinite/.test(rd('css/home.css')), 'home.css: no looping animation');
console.log(fail ? `${fail} FAILED` : 'all lane Y checks passed'); process.exit(fail ? 1 : 0);
