// Lane S offline checks: calm, one ending per page, no duplicated blocks. Plain node.
import fs from 'node:fs';
let fail = 0; const ok = (c, m) => { if (!c) { fail++; console.log('FAIL', m); } };
const body = f => { const h = fs.readFileSync(f + '.html', 'utf8'); return h.slice(h.indexOf('<main'), h.indexOf('</main>') + 7); };
const OWN = ['index','about','programs','technology','advisory-board','report-concern','contact','community-network','support','404','thank-you'];
for (const p of OWN) {
  const b = body(p);
  // 19 Nov: the rebuilt Home is scoped main.calm.home; every other page stays plain main.calm.
  ok((p === 'index' ? /<main id="main" class="calm home">/ : /<main id="main" class="calm">/).test(b), `${p}: main.calm`);
  ok(!/class="notice"/.test(b), `${p}: gold closing banner`);
  ok(!/x-ticker|x-scrollcue|x-live/.test(b), `${p}: ticker or cue`);
}
for (const p of ['report-concern','contact','404','thank-you']) ok(!/x-give-strip/.test(body(p)), `${p}: donate strip`);
// 3 Dec: Brandon asked for more give buttons through the site, so a page may carry a mid-page strip as well as its ending (at most three).
for (const p of OWN) ok((body(p).match(/x-give-strip/g) || []).length <= 3, `${p}: more than three donate strips`);
const idx = body('index');
// Lane Y (Brandon, 13 Nov): the story sections are back on Home on purpose, so this check now asserts they are there.
ok(/<section[^>]* id="mission"/.test(idx) && /class="h-mission"/.test(idx) && /x-compare/.test(idx) && /x-tabs/.test(idx) && /data-count="66"/.test(idx), 'index: restored story sections (mission, comparison, six parts, numbers)');
ok(/<h1[^>]*>[^<]*<span>[^<]*<\/span><\/h1>/.test(idx) && (idx.slice(0, idx.indexOf('id="zone"')).match(/class="btn (gold|h-ghost)"/g) || []).length === 2, 'index: hero headline and two buttons');
ok(!/class="unit"|Live schematic/.test(idx) && /Schematic, not to scale/.test(idx), 'index: map not live, label kept');
ok(/<animate/.test(idx) === false, 'index: no SMIL loops');
ok(/Mission<\/small>/.test(body('about')) && !/x-compare/.test(body('about')), 'about: mission here, table not');
// 19 Nov: op-models was removed, so the comparison table and the six-part tabs live on Home only.
ok(!/x-compare/.test(body('programs')) && (idx.match(/class="x-compare"/g) || []).length === 1, 'comparison table lives on Home only, once');
ok(!/x-tabs/.test(body('programs')) && !/x-tabs/.test(body('about')) && /x-tabs/.test(idx), 'layers only on Home');
const rc = body('report-concern'), ct = body('contact');
for (const [n, b] of [['report', rc], ['contact', ct]]) {
  ok((b.match(/class="x-911"/g) || []).length === 1 && b.indexOf('class="x-911"') < b.indexOf('class="hero"'), `${n}: one 911 band, first`);
  ok((b.match(/Secure and confidential/g) || []).length === 1, `${n}: "Secure and confidential" exactly once`);
  ok(!/contact-info|report-options|report-card/.test(b), `${n}: duplicated contact or cards`);
  ok(/<form/.test(b), `${n}: form kept`);
}
ok(!/<summary>/.test(body('support')) && /donate\.html#faq-heading/.test(body('support')), 'support links to the Donate FAQ');
ok(!/x-amt\b/.test(body('support')), 'support: no second amount list');
const ty = fs.readFileSync('thank-you.html', 'utf8');
ok(/Thank you for <span>visiting/.test(ty) && !/<h1[^>]*>[^<]*standing with us/.test(ty), 'thank-you: default is "Thank you for visiting"');
ok(/ty-donate/.test(ty), 'thank-you: donate link without token');
const js = fs.readFileSync('js/motion.js', 'utf8'), css = fs.readFileSync('css/motion.css', 'utf8');
ok(!/createConicGradient|x-w\b|x-tilt|perspective/.test(js), 'motion.js: no particles, word blur or tilt');
const inf = (css.match(/[^\n]*infinite[^\n]*/g) || []);
ok(inf.filter(l => !/^\s*\/\*/.test(l)).length === 1 && /x-spin/.test(inf[0]), `motion.css: only the map sweep loops (${inf.length})`);
ok(/prefers-reduced-motion/.test(css), 'motion.css: reduced motion honoured');
ok(/\.site-footer a/.test(fs.readFileSync('css/site-shell.css', 'utf8')), 'footer link padding');
for (const p of OWN) ok(!/—|&mdash;/.test(fs.readFileSync(p + '.html', 'utf8')), `${p}: em dash`);
console.log(fail ? `${fail} FAILED` : 'all lane S checks passed'); process.exit(fail ? 1 : 0);
