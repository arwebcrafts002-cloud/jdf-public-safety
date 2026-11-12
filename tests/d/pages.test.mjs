// Offline checks for lane D page bodies. Plain node, no dependencies.
import fs from 'node:fs';
const PAGES = ['index','about','programs','training','support','contact','community-network','operational-models','operational-procedures','technology','advisory-board','report-concern','founders'];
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
  ok(/href="donate\.html/.test(b), `${p}: no donate link in body`);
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
// op-models: every model step anchors to an existing id
const om = fs.readFileSync('operational-models.html', 'utf8');
for (const m of om.matchAll(/class="op-step" href="#([^"]+)"/g)) ok(om.includes(`id="${m[1]}"`), `op-models: missing anchor id ${m[1]}`);
ok((om.match(/class="op-step"/g) || []).length === 3, 'op-models: model steps not 3');
// testimonial slots stay coming soon
const cn = fs.readFileSync('community-network.html', 'utf8');
ok((cn.match(/Video coming soon/g) || []).length === 3, 'testimonial slots changed');
// programs mention self-defense, kids, women
const pr = fs.readFileSync('programs.html', 'utf8');
ok(/Self-defense/.test(pr) && /kids/i.test(pr) && /women/i.test(pr), 'programs: self-defense missing');
// lane E: confirmed claims restored
const has = (f, re, m) => ok(re.test(fs.readFileSync(f, 'utf8')), m);
has('training.html', /led by current and former special forces operators/i, 'training: special forces hero');
has('training.html', /<summary>Who leads the training\?/, 'training: who leads FAQ');
has('training.html', /Firearms safety<i>/, 'training: firearms track');
has('training.html', /Special forces instructors/, 'training: SF fact card');
has('programs.html', /special forces operators/, 'programs: special forces');
has('programs.html', /Firearms safety/, 'programs: firearms');
has('programs.html', /advisory-board\.html/, 'programs: advisory board card');
ok(!/right now/i.test(fs.readFileSync('index.html','utf8')), 'index: no live patrol claim (security, Brandon 12 Nov)'); //('index.html', /right now/i, 'index: no live patrol claim (security, Brandon 12 Nov)');
has('report-concern.html', /trained professionals will evaluate every report seriously and discreetly/, 'report-concern: evaluate line');
has('report-concern.html', /Secure and confidential/, 'report-concern: secure');
has('contact.html', /Secure and confidential/, 'contact: secure');
has('operational-models.html', /Every alternative covers a piece/, 'op-models: alternatives');
has('advisory-board.html', /OUR ADVISORY BOARD/, 'advisory-board: content restored');
// header/footer unchanged vs HEAD
import { execSync } from 'node:child_process';
const hf = h => h.slice(0, h.indexOf('<main')) + h.slice(h.indexOf('</main>'));
for (const p of PAGES) {
  const head = execSync(`git show HEAD:${p}.html`, { encoding: 'utf8' });
  const strip = x => x.replace(/\s+/g, ' ');
  ok(strip(hf(head)) === strip(hf(fs.readFileSync(`${p}.html`, 'utf8'))), `${p}: header/footer/head changed`);
}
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
