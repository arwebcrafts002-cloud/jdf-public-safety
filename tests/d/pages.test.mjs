// Offline checks for lane D page bodies. Plain node, no dependencies.
import fs from 'node:fs';
const PAGES = ['index','about','programs','training','support','contact','community-network','technology','advisory-board','report-concern','founders'];
// Lane O: the member app has its own shell (app bar, 911 footer line, phone tab bar) instead of the shared header and
// footer, so these pages are deliberately left out of the shared-shell checks below. trainings.html only forwards to
// account.html#classes. Their own checks are in tests/o/.
const APP_PAGES = ['account', 'trainings'];
let fail = 0;
const ok = (c, m) => { if (!c) { fail++; console.log('FAIL', m); } };
ok(!PAGES.some((p) => APP_PAGES.includes(p)), 'member app pages are not checked against the shared shell');
const body = h => h.slice(h.indexOf('<main'), h.indexOf('</main>') + 7);
let statPages = 0;
for (const p of PAGES) {
  const h = fs.readFileSync(`${p}.html`, 'utf8'); const b = body(h);
  // 1. div balance in the body
  const open = (b.match(/<div[\s>]/g) || []).length, close = (b.match(/<\/div>/g) || []).length;
  ok(open === close, `${p}: div balance ${open}/${close}`);
  const so = (b.match(/<section[\s>]/g) || []).length, sc = (b.match(/<\/section>/g) || []).length;
  ok(so === sc, `${p}: section balance ${so}/${sc}`);
  // 2. no em dashes (char or entity)
  ok(!/—|&mdash;|&#8212;/.test(h), `${p}: em dash`);
  // 3. donate link inside body
  // Lane S: one ending per page. Report, Contact and 911 Comes First no longer carry a Donate strip (the header Donate stays).
  if (!['report-concern', 'contact'].includes(p)) ok(/href="donate\.html/.test(b), `${p}: no donate link in body`);
  // 4. stat bar count
  if (/class="x-stats"/.test(b)) statPages++;
  // 5. no fours
  ok(!/class="grid four|card-grid four/.test(b), `${p}: four-up grid`);
  ok(!/Matching gifts|check with your HR/i.test(b), `${p}: matching-gifts line back`);
  // 6. 911 first on reporting pages and band present
  if (p !== 'founders') ok(/class="x-911"/.test(b) && /href="tel:911"/.test(b), `${p}: no 911 band`);
  // 7. shared header and footer untouched: compare to git HEAD
}
ok(statPages <= 1, `stat bar on ${statPages} pages`);
// report-concern: 911 band is first section
const rc = body(fs.readFileSync('report-concern.html', 'utf8'));
ok(rc.indexOf('class="x-911"') < rc.indexOf('class="hero"'), 'report-concern: 911 band not first');
// 19 Nov: operational-models.html and operational-procedures.html were removed; their URLs redirect in vercel.json.
const redirects = JSON.parse(fs.readFileSync('vercel.json', 'utf8')).redirects || [];
for (const [src, dest] of [['/operational-procedures', '/about'], ['/operational-procedures.html', '/about'], ['/operational-models', '/programs'], ['/operational-models.html', '/programs']]) ok(redirects.some(r => r.source === src && r.destination === dest), `vercel.json: ${src} must redirect to ${dest}`);
for (const f of ['operational-models.html', 'operational-procedures.html']) ok(!fs.existsSync(f), `${f} is back; it should stay deleted (redirected)`);
// testimonial slots stay coming soon
const cn = fs.readFileSync('community-network.html', 'utf8');
// Lane S: the six "coming soon" boxes became one line each.
ok(!/coming soon/i.test(cn) && /Partners will be listed here/.test(cn) && /Voices from the neighborhood will be added here/.test(cn), 'community: placeholder lines');
// programs mention self-defense, kids, women
const pr = fs.readFileSync('programs.html', 'utf8');
ok(/Self-defense/.test(pr) && /kids/i.test(pr) && /women/i.test(pr), 'programs: self-defense missing');
// lane E: confirmed claims restored
const has = (f, re, m) => ok(re.test(fs.readFileSync(f, 'utf8')), m);
has('training.html', /led by current and former special forces operators/i, 'training: special forces hero');
has('training.html', /<summary>Who leads the training\?/, 'training: who leads FAQ');
// 19 Nov: the tab panel and pills became a plain class list; two planned firearms classes were added and the SF fact card was removed.
// 20 Nov (lane inner): each class now starts with its Phosphor icon, so an <img> may sit before the name.
has('training.html', /<li>(?:<img [^>]*>)?<b>Firearms safety<\/b>/, 'training: firearms track');
has('training.html', /<li>(?:<img [^>]*>)?<b>Firearms 101<\/b><span><em>Planned\.<\/em>/, 'training: Firearms 101 listed as planned');
has('training.html', /<li>(?:<img [^>]*>)?<b>Advanced firearms<\/b><span><em>Planned\.<\/em>/, 'training: Advanced firearms listed as planned');
ok(!/Special forces instructors/.test(fs.readFileSync('training.html', 'utf8')), 'training: SF fact card is gone (19 Nov)');
ok(!/x-tabs|x-pill|role="tabpanel"/.test(body(fs.readFileSync('training.html', 'utf8'))), 'training: plain list, no tab panel or pills');
has('programs.html', /special forces operators/, 'programs: special forces');
has('programs.html', /Firearms safety/, 'programs: firearms');
has('programs.html', /advisory-board\.html/, 'programs: advisory board card');
ok(!/right now/i.test(fs.readFileSync('index.html','utf8')), 'index: no live patrol claim (security, Brandon 12 Nov)'); //('index.html', /right now/i, 'index: no live patrol claim (security, Brandon 12 Nov)');
has('report-concern.html', /trained professionals will evaluate every report seriously and discreetly/, 'report-concern: evaluate line');
has('report-concern.html', /Secure and confidential/, 'report-concern: secure');
has('contact.html', /Secure and confidential/, 'contact: secure');
has('index.html', /Every alternative covers a piece/, 'home: alternatives (moved from the removed op-models page)');
has('advisory-board.html', /our advisory board/i, 'advisory-board: content restored');
// Lane P: shared public header and footer. Same on every public page; checks the new shell.
const ALL = fs.readdirSync('.').filter(f => f.endsWith('.html') && !/^admin/.test(f) && !['account.html', 'trainings.html', 'give.html', 'flyer.html', 'ambassador-join.html', 'sample.html'].includes(f)); // sample.html (lane sample) is the sample-mode hub, no site shell; give.html (19 Nov) is a standalone page with its own minimal header and footer
const grab = (h, a, z) => h.slice(h.indexOf(a), h.indexOf(z) + z.length).replace(/\s+/g, ' ').replace(/(href|src)="\.?\//g, '$1="');
const ref = fs.readFileSync('index.html', 'utf8');
const refHeader = grab(ref, '<a class="skip-link"', '</header>'), refFooter = grab(ref, '<footer class="site-footer">', '</footer>');
ok(ALL.length >= 17 && ALL.includes('404.html'), 'public page list includes 404');
for (const f of ALL) {
  const h = fs.readFileSync(f, 'utf8');
  const hd = grab(h, '<a class="skip-link"', '</header>');
  ok(hd === refHeader, `${f}: header differs from the shared header`);
  ok(grab(h, '<footer class="site-footer">', '</footer>') === refFooter, `${f}: footer differs from the shared footer`);
  ok(/rel="stylesheet" href="\/?css\/site-shell\.css/.test(h.slice(0, h.indexOf('</head>'))), `${f}: site-shell.css not linked in head`);
  ok(h.indexOf('site-shell.css') > h.indexOf('css/style.css'), `${f}: site-shell.css must come after style.css`);
  ok(/class="brand-logo"/.test(hd) && /images\/icon-shield\.png/.test(hd.slice(hd.indexOf('class="brand"'), hd.indexOf('</a>', hd.indexOf('class="brand"')))), `${f}: header logo is not icon-shield.png`);
  ok(!/Prepared\. Vigilant\. United\./.test(hd), `${f}: tagline still next to the logo`);
  ok(/class="dropdown-link"><span class="dropdown-title">Sign in or create an account</.test(hd), `${f}: Sign in is in the Get Involved menu`);
  ok(/class="nav-signin"[^>]*>Sign in</.test(hd), `${f}: Sign in is visible in the header (Brandon, 13 Nov)`);
  ok(/class="main-nav"[\s\S]*merch\.html/.test(hd), `${f}: Merch not in the header menu`);
  ok(/class="top-cta">Donate</.test(hd) && (hd.match(/class="top-cta"/g) || []).length === 2, `${f}: exactly one Donate button style expected (bar + drawer)`);
  ok(/class="mobile-nav"[^>]*>\s*<a href="tel:911" class="mobile-911">/.test(hd), `${f}: drawer must open with the 911 item`);
  ok(/class="skip-link"/.test(hd) && /aria-expanded="false"/.test(hd), `${f}: skip link or aria-expanded missing`);
  ok(!/x-ticker/.test(h) && !/marquee/i.test(h), `${f}: ticker present`);
  ok(!/Initiatives/.test(hd), `${f}: unclear 'Initiatives' label back`);
  ok(!/—|&mdash;/.test(hd + refFooter), `${f}: em dash in shell`);
}
const shell = fs.readFileSync('css/site-shell.css', 'utf8');
// 19 Nov: the red 911 chip left the header. The drawer line and the footer line stay.
ok(!/nav-911/.test(refHeader), 'header: the 911 chip (nav-911) is gone');
ok(/<a href="tel:911" class="mobile-911">Emergency: Call 911<\/a>/.test(refHeader), 'drawer: Emergency: Call 911 line');
ok(/In an emergency, call <a href="tel:911">911<\/a> first\./.test(refFooter), 'footer: In an emergency, call 911 first');
const m911 = shell.match(/\.(nav|mobile)-911[^{]*\{[^}]*\}/g) || [];
ok(m911.length > 0 && !m911.some(r => /infinite|animation:\s*(?!none)/.test(r)), 'no infinite animation on the 911 element');
ok(/\.x-ticker[^{]*\{[^}]*display:\s*none/.test(shell), 'ticker hidden in css as a backstop');
ok(!/ticker|marquee/i.test(fs.readFileSync('js/motion.js', 'utf8')), 'motion.js has no ticker code');
ok(fs.existsSync('images/icon-shield.png'), 'icon-shield.png exists');
// assets exist
for (const f of ['favicon.ico','favicon-32.png','site.webmanifest','apple-touch-icon.png','images/og-share.jpg','images/logo/jdf-icon.svg','images/logo/jdf-icon-onecolor.svg','images/logo/jdf-icon-white-on-navy.svg','images/logo/jdf-lockup.svg','images/logo/jdf-shield-full-466.png','images/logo/jdf-email-header.png','css/brand.css','docs/BRAND.md','docs/lanes/D-header.md']) ok(fs.existsSync(f), `missing ${f}`);
// image dimensions
const png = f => { const b = fs.readFileSync(f); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };
ok(png('apple-touch-icon.png').join() === '180,180', 'apple-touch-icon size');
ok(png('images/logo/jdf-email-header.png').join() === '1200,240', 'email header size');
const jpg = fs.readFileSync('images/og-share.jpg'); let i = 2, wh = null;
while (i < jpg.length) { if (jpg[i] !== 0xFF) break; const m = jpg[i+1]; const len = jpg.readUInt16BE(i+2); if (m >= 0xC0 && m <= 0xC3) { wh = [jpg.readUInt16BE(i+7), jpg.readUInt16BE(i+5)]; break; } i += 2 + len; }
ok(wh && wh.join() === '1200,630', `og-share size ${wh}`);
const ico = fs.readFileSync('favicon.ico'); ok(ico.readUInt16BE(0) === 0 && ico.readUInt16LE(4) === 3, 'ico has 3 sizes');
// SVGs are well formed-ish and contain no script
for (const f of fs.readdirSync('images/logo').filter(x => x.endsWith('.svg'))) { const t = fs.readFileSync('images/logo/' + f, 'utf8'); ok(t.startsWith('<svg') && t.trim().endsWith('</svg>') && !/<script|on\w+=/.test(t), `svg ${f}`); }
console.log(fail ? `${fail} FAILED` : 'all lane D checks passed');
process.exit(fail ? 1 : 0);
