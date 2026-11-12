// Lane QA: offline static audit. Plain node, no dependencies, no network.
// Usage (from the repo root): node tests/qa/static-audit.mjs [--json]
// Reads the repo and prints findings. It changes nothing. Exit code is 0 unless the
// script itself fails, because these are audit findings, not a pass/fail gate.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const exists = (p) => fs.existsSync(path.join(ROOT, p));
const ls = (dir, re) => (exists(dir) ? fs.readdirSync(path.join(ROOT, dir)).filter((f) => re.test(f)).map((f) => dir + '/' + f) : []);
const lineOf = (text, idx) => text.slice(0, idx).split('\n').length;

const findings = [];
const add = (severity, area, file, line, summary, detail) => findings.push({ severity, area, file, line, summary, detail });

const pages = ls('.', /\.html$/).map((p) => p.replace(/^\.\//, ''));
const apis = ls('api', /\.js$/);
const sqls = ls('db', /\.sql$/);

// ---------- 1. Site copy: em dashes ---------------------------------------
const copyFiles = [...pages, ...ls('js', /\.js$/)];
for (const f of copyFiles) {
  const t = read(f);
  // Blank out comments (keeping line numbers) so only text a visitor can see is checked.
  const blank = (m) => m.replace(/[^\n]/g, ' ');
  const stripped = f.endsWith('.html') ? t.replace(/<!--[\s\S]*?-->/g, blank) : t.replace(/\/\*[\s\S]*?\*\//g, blank);
  const re = /—|&mdash;|&#8212;|&#x2014;/gi;
  let m;
  while ((m = re.exec(stripped))) {
    if (f.endsWith('.js')) {
      // Only flag em dashes inside string literals that reach the page, not code comments.
      const lineText = stripped.split('\n')[lineOf(stripped, m.index) - 1];
      if (/^\s*(\/\/|\*|\/\*)/.test(lineText)) continue;
    }
    add('low', 'copy', f, lineOf(stripped, m.index), 'Em dash in site copy', stripped.slice(Math.max(0, m.index - 50), m.index + 30).replace(/\s+/g, ' '));
  }
}

// ---------- 2. Offline link and asset check -------------------------------
const cleanUrlTargets = new Set(pages.map((p) => p.replace(/\.html$/, '')));
function resolveLocal(from, ref) {
  // Returns null when the ref is fine or not local; otherwise a reason.
  if (!ref || /^(https?:|mailto:|tel:|sms:|data:|javascript:|#)/i.test(ref)) return null;
  const clean = ref.split('#')[0].split('?')[0];
  if (!clean) return null;
  const abs = clean.startsWith('/') ? clean.slice(1) : path.posix.join(path.posix.dirname(from), clean);
  if (abs === '' || abs === '.') return null;
  if (exists(abs)) return null;
  if (cleanUrlTargets.has(abs) || cleanUrlTargets.has(abs.replace(/\/$/, ''))) return null;
  if (exists(abs + '.html')) return null;
  return 'missing: ' + abs;
}
const vercel = JSON.parse(read('vercel.json'));
const redirectSources = new Set((vercel.redirects || []).map((r) => r.source.replace(/^\//, '')));
for (const f of pages) {
  const t = read(f);
  const ids = new Set([...t.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
  for (const m of t.matchAll(/\s(href|src)="([^"]*)"/g)) {
    const ref = m[2];
    if (redirectSources.has(ref.replace(/^\//, ''))) continue;
    const why = resolveLocal(f, ref);
    if (why) add('medium', 'links', f, lineOf(t, m.index), 'Broken local ' + m[1], ref + ' (' + why + ')');
    if (/^#[\w-]+$/.test(ref) && ref !== '#ask' && !ids.has(ref.slice(1))) add('low', 'links', f, lineOf(t, m.index), 'In-page anchor has no target', ref);
  }
  // Images without alt (decorative images should carry alt="")
  for (const m of t.matchAll(/<img\b(?![^>]*\balt=)[^>]*>/g)) add('low', 'a11y', f, lineOf(t, m.index), 'img without alt', m[0].slice(0, 120));
  // Duplicate ids
  const seen = {};
  for (const m of t.matchAll(/\sid="([^"]+)"/g)) { seen[m[1]] = (seen[m[1]] || 0) + 1; }
  for (const [id, n] of Object.entries(seen)) if (n > 1) add('low', 'html', f, 0, 'Duplicate id', id + ' x' + n);
  // target=_blank without rel=noopener
  for (const m of t.matchAll(/<a\b[^>]*target="_blank"[^>]*>/g)) if (!/rel="[^"]*noopener/.test(m[0])) add('low', 'html', f, lineOf(t, m.index), 'target=_blank without rel=noopener', m[0].slice(0, 120));
}
// Sitemap pages exist
const sitemap = read('sitemap.xml');
for (const m of sitemap.matchAll(/<loc>https?:\/\/[^/]+\/?([^<]*)<\/loc>/g)) {
  const p = m[1] || 'index';
  if (!exists(p + '.html') && !exists(p)) add('medium', 'links', 'sitemap.xml', lineOf(sitemap, m.index), 'Sitemap URL has no page', m[1]);
}

// ---------- 3. Reporting pages: 911 before the hotline in the main content -
for (const f of ['report-concern.html', 'contact.html']) {
  if (!exists(f)) continue;
  const t = read(f);
  const main = t.slice(Math.max(0, t.search(/<\/header>/i)));
  const text = main.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<[^>]+>/g, ' ');
  const i911 = text.search(/\b911\b/), iHot = text.search(/260-0061/), iForm = main.search(/<form\b/i);
  if (i911 < 0) add('high', '911', f, 0, 'Reporting page body never mentions 911', '');
  else if (iHot >= 0 && iHot < i911) add('high', '911', f, 0, 'Hotline appears before 911 in the page body', '');
  if (iForm >= 0) {
    const before = main.slice(0, iForm).replace(/<[^>]+>/g, ' ');
    if (!/\b911\b/.test(before)) add('high', '911', f, lineOf(t, t.length - main.length + iForm), 'Form appears before any 911 notice', '');
  }
}

// ---------- 4. API functions --------------------------------------------
for (const f of apis) {
  const t = read(f);
  const isEndpoint = !f.includes('/_lib/');
  if (!isEndpoint) continue;
  if (!/req\.method\s*!==?\s*'(POST|GET)'/.test(t) && !/health/.test(f)) add('low', 'api', f, 0, 'No HTTP method check', '');
  if (/Access-Control-Allow-Origin/i.test(t)) {
    const m = t.match(/Access-Control-Allow-Origin['"]?\s*,\s*['"]\*['"]/);
    if (m) add('high', 'api', f, lineOf(t, m.index), 'CORS allows any origin', '');
  }
  const code = t.replace(/\/\/.*|\/\*[\s\S]*?\*\//g, '');
  const signed = /createHmac|timingSafeEqual/.test(code);
  if (!/rate.?limit|throttle|turnstile|captcha/i.test(code) && !/health/.test(f) && !signed) {
    add('info', 'api', f, 0, 'No rate limit or bot check in code (relies on the platform firewall)', '');
  }
  // Responses that echo an error message or stack to the client
  for (const m of t.matchAll(/\.json\(\{[^}]*\b(err|error)\.(message|stack)\b[^}]*\}\)/g)) add('medium', 'api', f, lineOf(t, m.index), 'Error detail returned to client', m[0].slice(0, 100));
  for (const m of t.matchAll(/\.(json|send)\([^)]*process\.env\.[A-Z_]+[^)]*\)/g)) {
    if (!/has\(/.test(m[0])) add('high', 'api', f, lineOf(t, m.index), 'Environment value in a response', m[0].slice(0, 100));
  }
  // Values concatenated into PostgREST query strings without encodeURIComponent
  for (const m of t.matchAll(/'[^'\n]*=eq\.'\s*\+\s*([A-Za-z_][\w.]*)/g)) {
    const v = m[1];
    if (!/encodeURIComponent/.test(v)) add('info', 'api', f, lineOf(t, m.index), 'Unencoded value in PostgREST filter (check it is validated)', v);
  }
}

// ---------- 5. SQL ----------------------------------------------------------
const allSql = sqls.map((f) => [f, read(f)]);
const tablesCreated = [];
for (const [f, t] of allSql) {
  for (const m of t.matchAll(/create\s+table\s+if\s+not\s+exists\s+([\w.]+)/gi)) tablesCreated.push([f, m[1].replace(/^public\./, ''), lineOf(t, m.index)]);
  // security definer functions must pin search_path
  for (const m of t.matchAll(/create\s+or\s+replace\s+function\s+([\w.]+)\s*\(([^)]*)\)([\s\S]*?)\$\$/gi)) {
    const head = m[3];
    if (/security\s+definer/i.test(head) && !/set\s+search_path/i.test(head)) add('high', 'sql', f, lineOf(t, m.index), 'security definer function without a fixed search_path', m[1]);
    if (/security\s+definer/i.test(head) && /set\s+search_path\s*=\s*public\b/i.test(head)) add('info', 'sql', f, lineOf(t, m.index), 'security definer search_path is public, not empty (acceptable; empty is stricter)', m[1]);
  }
  for (const m of t.matchAll(/grant\s+[^;]*\bto\s+[^;]*\banon\b[^;]*;/gi)) add('info', 'sql', f, lineOf(t, m.index), 'Grant to anon', m[0].replace(/\s+/g, ' ').slice(0, 140));
  for (const m of t.matchAll(/create\s+policy\s+(\w+)\s+on\s+(\w+)[^;]*using\s*\(\s*true\s*\)[^;]*;/gi)) add('info', 'sql', f, lineOf(t, m.index), 'Policy using (true)', m[1] + ' on ' + m[2]);
}
const sqlText = allSql.map(([, t]) => t).join('\n');
for (const [f, table, line] of tablesCreated) {
  if (!new RegExp('alter\\s+table\\s+' + table + '\\s+enable\\s+row\\s+level\\s+security', 'i').test(sqlText)) add('critical', 'sql', f, line, 'Table without row level security', table);
}
// Functions created in a file that has no revoke for anon (Postgres grants EXECUTE to PUBLIC by default)
for (const [f, t] of allSql) {
  for (const m of t.matchAll(/create\s+or\s+replace\s+function\s+([\w.]+)\s*\(([^)]*)\)/gi)) {
    const name = m[1];
    const revoked = new RegExp('revoke[^;]*\\bon\\s+(all\\s+functions|function\\s+' + name + ')\\b[^;]*from[^;]*\\b(public|anon)\\b', 'i').test(sqlText);
    const createdAfterBlanketRevoke = f !== 'db/training.sql' && /alter\s+default\s+privileges\s+in\s+schema\s+public\s+revoke\s+execute\s+on\s+functions\s+from\s+public/i.test(sqlText);
    if (!revoked && !createdAfterBlanketRevoke) add('medium', 'sql', f, lineOf(t, m.index), 'Function may be executable by anon (no revoke found)', name);
  }
}

// ---------- 6. Deployment exposure (.vercelignore) -------------------------
const vi = exists('.vercelignore') ? read('.vercelignore').split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('#')) : [];
// package.json is left out: the live hosts already answer 404 for it.
const mustHide = ['db/', 'docs/', 'tools/', 'emails/', 'tests/', '.env', 'qa-out/', 'images/logo/src/', 'vercel.json', '.vercelignore'];
for (const p of mustHide) {
  const covered = vi.some((v) => v === p || v === p.replace(/\/$/, '') || (p.endsWith('.md') && v === '*.md'));
  if (!covered) add(p === 'tests/' || p === 'qa-out/' ? 'medium' : 'low', 'deploy', '.vercelignore', 0, 'Not excluded from the public deployment', p);
}

// ---------- 7. vercel.json headers ------------------------------------------
const hdrs = (vercel.headers || []).flatMap((h) => h.headers.map((x) => x.key.toLowerCase()));
for (const h of ['content-security-policy', 'permissions-policy', 'strict-transport-security']) {
  if (!hdrs.includes(h)) add(h === 'content-security-policy' ? 'medium' : 'low', 'headers', 'vercel.json', 0, 'Header not set', h);
}

// ---------- 8. Front-end secrets ---------------------------------------------
for (const f of [...ls('js', /\.js$/), ...pages]) {
  const t = read(f);
  for (const m of t.matchAll(/sb_secret_[A-Za-z0-9_-]{8,}|service_role|EAAA[A-Za-z0-9_-]{20,}|re_[A-Za-z0-9]{20,}/g)) {
    const lineText = t.split('\n')[lineOf(t, m.index) - 1];
    if (/NEVER put|never|comment/i.test(lineText)) continue;
    add('critical', 'secrets', f, lineOf(t, m.index), 'Possible secret in a public file', m[0].slice(0, 12) + '...');
  }
}

// ---------- Output ------------------------------------------------------------
const order = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };
findings.sort((a, b) => order[a.severity] - order[b.severity] || a.area.localeCompare(b.area) || a.file.localeCompare(b.file));
if (process.argv.includes('--json')) {
  console.log(JSON.stringify(findings, null, 2));
} else {
  const counts = findings.reduce((o, f) => ((o[f.severity] = (o[f.severity] || 0) + 1), o), {});
  console.log('static audit: ' + findings.length + ' findings ' + JSON.stringify(counts));
  for (const f of findings) console.log(`[${f.severity}] ${f.area} ${f.file}${f.line ? ':' + f.line : ''}  ${f.summary}${f.detail ? '  |  ' + f.detail : ''}`);
}
