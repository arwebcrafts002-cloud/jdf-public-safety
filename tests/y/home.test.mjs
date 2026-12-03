// Lane Y offline checks: home story, header actions, create-account route, merch. Plain node.
import fs from 'node:fs';
let fail = 0; const ok = (c, m) => { if (!c) { fail++; console.log('FAIL', m); } };
const rd = f => fs.readFileSync(f, 'utf8');
const idx = rd('index.html'), merch = rd('merch.html'), join = rd('join.html'), deck = rd('docs/ref/pitch-deck-text.txt').replace(/\s+/g, ' ');
const flat = t => t.replace(/<[^>]+>/g, ' ').replace(/&middot;/g, '.').replace(/\s+/g, ' ');
// order of the story
const order = ['class="h-hero"', 'id="zone"', 'id="threat"', 'id="gap"', 'id="compare"', 'id="protect"', 'id="mission"', 'id="founders"', 'id="get-involved"', 'class="x-911"'];
const pos = order.map(k => idx.indexOf(k)); ok(pos.every((p, i) => p > 0 && (i === 0 || p > pos[i - 1])), 'home sections present and in story order');
// hero
ok(/<main id="main" class="calm home">/.test(idx), 'home: scoped main.home');
// 19 Nov rebuild: the shield is images/jdf-shield-800 (hidden on phones), and the hero Donate goes to the give page.
ok(/class="h-hero-mark">[\s\S]{0,400}<img src="images\/jdf-shield-800\.png"[^>]* alt="JDF Public Safety shield"/.test(idx) && fs.existsSync('images/jdf-shield-800.png') && /@media \(max-width: \d+px\) \{[^@]*body \.h-hero-mark \{ display: none; \}/.test(rd('css/home.css')), 'hero: shield is jdf-shield-800, hidden on phones');
ok(/href="give\.html" class="btn gold">Donate</.test(idx) && /href="#protect"[^>]*>How we protect</.test(idx), 'hero: shield, Donate, How we protect');
ok(!/Protecting our community|Strengthening our future/.test(idx), 'hero: old headline gone');
// 20 Nov (Brandon: "way too much text" on a phone): Home carries a short mission line, a response diagram and an
// icon row of what JDF responds to. The mission, vision and values word for word from the deck live on About.
const text = flat(idx), about = flat(rd('about.html'));
for (const w of ['To protect lives, deter crime, and strengthen the resilience of the communities we serve through visible, professional, and coordinated public safety operations that complement the work of law enforcement rather than attempting to replace it.',
  'To be recognized as one of the leading nonprofit community protection organizations in the United States: continuously staffed, professionally accountable, and trusted equally by the residents we protect and by the law enforcement agencies and public agencies we work alongside every day.']) {
  ok(about.includes(w), 'mission/vision verbatim on About'); ok(deck.includes(w), 'mission/vision matches deck');
}
for (const v of ['Presence over reaction', 'Coordination, never substitution', 'Accountable and professional']) ok(about.includes(v), 'value on About: ' + v);
ok(/class="h-mission"[^>]*><span>Protect lives\.<\/span> <span>Deter crime\.<\/span> <span>Strengthen the community\.<\/span>/.test(idx) && /never in place of it/.test(text) && /href="about\.html">Our full mission and values</.test(idx), 'home: short mission line, never replaces law enforcement, link to the full mission');
const flow = idx.slice(idx.indexOf('class="h-flow"'), idx.indexOf('</ol>', idx.indexOf('class="h-flow"')));
ok(['Presence', 'Detection', 'Dispatch', '911 and LAPD'].every((s, i, a) => flow.indexOf('<b>' + s + '</b>') > (i ? flow.indexOf('<b>' + a[i - 1] + '</b>') : 0)), 'home: response diagram Presence, Detection, Dispatch, 911 and LAPD in order');
// D3: general community safety, not only counter-terror
const respond = flat(idx.slice(idx.indexOf('class="h-respond"'), idx.indexOf('</ul>', idx.indexOf('class="h-respond"')))).replace(/&#8209;/g, '-');
for (const r of ['Home break-ins', 'Car break-ins', 'Theft', 'Vandalism', 'Harassment', 'Hate incidents', 'Suspicious activity']) ok(respond.includes(r), 'what we respond to: ' + r);
ok(/break-ins, theft, vandalism, harassment and hate incidents/.test(text), 'hero: general-safety framing (D3)');
for (const f of fs.readdirSync('images/home').filter(x => x.endsWith('.svg'))) ok(/Phosphor Icons[^\n]*MIT/.test(rd('images/home/' + f)) && idx.includes('images/home/' + f), 'icon credited and used: ' + f);
// D2 and D1: no neighborhood names, street boundaries, zones or founder name in the page body or head (the shared footer belongs to tools/apply-shell.py)
const noFooter = idx.slice(0, idx.indexOf('<footer'));
for (const bad of [/Pico/, /Beverlywood/, /Beverly Hills/, /Century City/, /Roxbury/, /La Cienega/, /Olympic/, /Robertson/, /I-10/, /Fernando Valley/, /Zone 1/, /data-zone/, /x-zone-btn/, /Sinai/, /David/]) ok(!bad.test(noFooter), 'home: no ' + bad.source);
// Founders strip: seat meter (18 marks, 3 taken) and no stale price
const fz = idx.slice(idx.indexOf('id="founders"'), idx.indexOf('</section>', idx.indexOf('id="founders"')));
ok(/class="f-marks" data-f-marks/.test(fz) && (fz.match(/<i class="is-taken"><\/i>/g) || []).length === 3 && (fz.match(/<i><\/i>/g) || []).length === 15 && /<b data-f-open>15<\/b>/.test(fz), 'founders strip: 18-seat meter, 3 taken, 15 open fallback');
ok(!/\$3,600|3,600/.test(fz) && (!/\$/.test(fz) || /\$18,000/.test(fz)), 'founders strip: no price, or $18,000');
// no financials from the deck
for (const bad of ['249,000', '332,050', '782,060', '9.58', '1,200,844', '89.2', '89%', '32,364', '647,276', 'raise', 'sponsorship']) ok(!new RegExp(bad, 'i').test(idx), 'no deck financials on Home: ' + bad);
// facts used are in the deck
// 19 Nov: the patrol-unit stat reads "5+" now, not "5.2 at peak".
ok(/<span data-count="5">5<\/span>\+<\/b><strong>Patrol units</.test(idx) && !/5\.2/.test(idx) && !/at peak/i.test(idx), 'stat 5+ patrol units, no 5.2, no "at peak"');
for (const n of ['6,274', '817', '202', '8,555', '66', '80', '54%']) ok(deck.includes(n) && idx.includes(n), 'stat ' + n);
// 911 first and complement LAPD
ok(/Call 911 first/.test(idx) && /never replaces/.test(idx) && /class="x-911"/.test(idx), 'home: 911 first and complements LAPD');
// newsletter form
ok(/id="newsletter"/.test(idx) && /fetch\('\/api\/email-subscribe', \{ method: 'POST', headers: \{ 'Content-Type': 'application\/json' \}/.test(idx) && /name="company"/.test(idx), 'home: newsletter posts JSON to /api/email-subscribe with honeypot');
// header actions
const hd = idx.slice(idx.indexOf('<header'), idx.indexOf('</header>'));
const right = hd.slice(hd.indexOf('class="nav-right"'), hd.indexOf('class="hamburger"'));
// 19 Nov: the red 911 chip left the header; the drawer and the footer still say 911 first.
ok((right.match(/<a /g) || []).length === 2 && !/nav-911/.test(hd) && /class="nav-signin"[^>]*>Sign in</.test(right) && /class="top-cta">Donate</.test(right), 'header right: Sign in, Donate, no 911 chip');
ok(/<a href="tel:911" class="mobile-911">Emergency: Call 911<\/a>/.test(hd) && /In an emergency, call <a href="tel:911">911<\/a> first\./.test(idx.slice(idx.indexOf('<footer'))), '911 stays in the drawer and the footer');
ok(!/Report a Concern/.test(right), 'header right: no Report a Concern');
const menu = hd.slice(hd.indexOf('class="main-nav"'), hd.indexOf('class="nav-right"'));
const gi = menu.slice(menu.indexOf('Get Involved'), menu.indexOf('menu-4'));
for (const [t, h] of [['Donate', 'donate.html'], ['Founders Club', 'founders.html'], ['Volunteer', 'volunteer.html'], ['Ways to help', 'get-involved.html'], ['Sign in or create an account', 'account.html'], ['Newsletter', '#newsletter'], ['Merch', 'merch.html']]) ok(new RegExp(`href="[^"]*${h}[^"]*" class="dropdown-link"><span class="dropdown-title">${t}<`).test(gi), `Get Involved menu: ${t}`);
const ct = menu.slice(menu.indexOf('>Contact<'));
ok(/report-concern\.html/.test(ct) && !/report-concern/.test(gi), 'Report a Concern sits under Contact, not Get Involved');
ok(/footer-col">\s*<h4>Contact<\/h4>[\s\S]*report-concern\.html/.test(idx) && /Sign in or create an account/.test(idx.slice(idx.indexOf('<footer'))), 'footer: Contact column and sign in');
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
