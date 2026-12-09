/**
 * GET /api/donation-settings
 * Public read of what the donate page offers: active funds, giving levels, amount limits, and the
 * Founders Club seat count. No donor data of any kind. Staff change the underlying rows
 * (db/funds.sql: funds, giving_levels, donation_settings); the defaults below are used for any part
 * the database cannot supply, and `source` says which.
 *
 * Also exports loadCatalog() for api/intake.js and api/square-pay.js, so the amount limits, fund list
 * and level table are defined in one place on the server.
 *
 * Founders seat count: a number only (taken / open / total) from founders_taken() in db/founders.sql.
 * No donor names are returned. If the count cannot be read, `founders` is null and the page keeps
 * whatever it shows by default.
 *
 * Funds: only active ones, in the staff's order (`sort`, which the staff screen writes as 10, 20, 30 ...).
 * hosted_checkout_url: the hosted Square checkout link staff set on admin-donations.html
 * (donation_settings.hosted_checkout_url, added by db/admin.sql). The donate page sends donors there
 * only if its own card form cannot be used. It is returned only if it is an https link on a Square
 * checkout host (the same hosts the staff screen accepts); otherwise it is null and the page keeps
 * its built-in link.
 */
const sbHeaders = (key, bearer) => Object.assign(
  { apikey: key },
  bearer ? { Authorization: 'Bearer ' + bearer } : (String(key).startsWith('sb_') ? {} : { Authorization: 'Bearer ' + key })
);

// One constant each, easy to change. These mirror the proposed defaults in docs/ref/DONATION-DESIGN.md.
const DEFAULTS = {
  funds: [
    { slug: 'general', label: 'Where it is needed most' },
    { slug: 'patrol', label: 'Patrol hours on the street' },
    { slug: 'k9', label: 'K-9 explosive detection' },
    { slug: 'vehicles', label: 'Vehicles and command' },
    { slug: 'comms', label: 'Communications and technology' },
    { slug: 'bike', label: 'Bicycle ambassadors' },
    { slug: 'training', label: 'Community training' },
    { slug: 'classes', label: 'Community classes and self-defense' },
    { slug: 'fuel', label: 'Patrol vehicles and fuel' },
    { slug: 'team', label: 'Our team in the field' },
    { slug: 'dispatch', label: 'Dispatch, 24/7' },
    { slug: 'founders', label: 'Founders Club' },
  ],
  // Donate-page gift buttons. Impact lines use the published cost of about $60 per deployed patrol hour.
  presets: [
    // Lane teams (19 Nov): varied across what JDF does, "helps fund" wording, no new cost claims. Same text as db/presets-labels.sql.
    { amount_cents: 18000, label: 'Three hours of armed patrol', sub: null, fund: 'patrol', impact: 'About 3 hours of armed patrol, at about $60 per deployed patrol hour.' },
    { amount_cents: 36000, label: 'Helps keep 24/7 dispatch answering', sub: null, fund: 'dispatch', impact: 'Helps keep our 24/7 dispatch line answering, with immediate escalation to 911.' },
    { amount_cents: 61800, label: 'Sponsor a self-defense class', sub: null, fund: 'classes', impact: 'Sponsors a self-defense class for neighbors.' },
    { amount_cents: 180000, label: 'Helps equip a patrol unit', sub: null, fund: 'vehicles', impact: 'Helps equip a patrol unit: radios, gear and first aid.' },
    { amount_cents: 360000, label: 'Helps fund K-9 explosive detection sweeps', sub: null, fund: 'k9', impact: 'Helps fund certified K-9 explosive detection sweeps for schools, synagogues and community events.' },
    { amount_cents: 1800000, label: 'Claim a Founders Club seat', sub: null, fund: 'patrol', impact: 'A numbered Founders Club seat, one of eighteen.' },
    { amount_cents: 5200000, label: 'Sponsors a patrol unit for a season', sub: null, fund: 'patrol', impact: 'Sponsors a patrol unit for a season, about 865 hours of armed patrol.' },
  ],
  levels: [
    { slug: 'founder', name: 'Founders Club', min_cents: 1800000, items: 'Numbered challenge coin, lapel pin, Founders Wall plaque, plus hat, shirt, patch set and sticker', shirt: true },
    { slug: 'shield', name: 'Shield', min_cents: 180000, items: 'Supporter patch set, shirt, hat, sticker and card, and your name on the supporters page', shirt: true },
    { slug: 'guardian', name: 'Guardian', min_cents: 61800, items: 'Shirt, hat, sticker and thank-you card', shirt: true },
    { slug: 'supporter', name: 'Supporter', min_cents: 36000, items: 'Hat, sticker and thank-you card', shirt: false },
    { slug: 'friend', name: 'Friend', min_cents: 18000, items: 'Sticker and thank-you card', shirt: false },
  ],
  settings: { founders_total: 18, founder_min_cents: 1800000, min_cents: 100, max_cents: 10000000, monthly_enabled: true },
};

async function get(path) {
  const res = await fetch(process.env.SUPABASE_URL + '/rest/v1/' + path, {
    method: path.startsWith('rpc/') ? 'POST' : 'GET',
    headers: { ...sbHeaders(process.env.SUPABASE_SERVICE_ROLE_KEY), 'Content-Type': 'application/json' },
    body: path.startsWith('rpc/') ? '{}' : undefined,
  });
  if (!res.ok) throw new Error('db ' + res.status);
  return res.json();
}

let cache = null;
const CACHE_MS = 30 * 1000;

// Same hosts the staff screen accepts (CHECKOUT_HOSTS in api/admin-tools.js). Change both together.
const CHECKOUT_HOSTS = [/^checkout\.square\.site$/, /^square\.link$/, /^([a-z0-9-]+\.)*square\.site$/, /^([a-z0-9-]+\.)*squareup\.com$/, /^([a-z0-9-]+\.)*squareupsandbox\.com$/];

/** The staff's hosted checkout link if it is a plain https link on a Square host, else null. */
function safeCheckoutUrl(v) {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  if (!s || s.length > 500 || /[\s"'<>\\]/.test(s)) return null;
  let u;
  try { u = new URL(s); } catch (e) { return null; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
  if (!CHECKOUT_HOSTS.some((re) => re.test(u.hostname.toLowerCase()))) return null;
  return u.href;
}

/** Active funds only, in the staff's order (by `sort`; rows without one keep their place at the end). */
function activeFunds(rows) {
  return (rows || [])
    .map((f, i) => ({ f, i }))
    .filter(({ f }) => f && typeof f.slug === 'string' && f.slug && f.active !== false)
    .sort((a, b) => {
      const x = Number.isFinite(Number(a.f.sort)) && a.f.sort !== null ? Number(a.f.sort) : Infinity;
      const y = Number.isFinite(Number(b.f.sort)) && b.f.sort !== null ? Number(b.f.sort) : Infinity;
      return x === y ? a.i - b.i : (x < y ? -1 : 1);
    })
    .map(({ f }) => f);
}

async function loadCatalog(opts) {
  if (!(opts && opts.fresh) && cache && Date.now() - cache.at < CACHE_MS) return cache.value;
  const out = {
    source: 'defaults', funds: DEFAULTS.funds, presets: DEFAULTS.presets, levels: DEFAULTS.levels, settings: DEFAULTS.settings, foundersTaken: null,
  };
  if (process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY) {
    const [funds, levels, settings, taken, presets] = await Promise.all([
      get('funds?select=slug,label,sort,active&active=eq.true&order=sort').catch(() => null),
      get('giving_levels?select=slug,name,min_cents,items,shirt&active=eq.true&order=min_cents.desc').catch(() => null),
      get('donation_settings?select=*&limit=1').catch(() => null),
      get('rpc/founders_taken').catch(() => null),
      get('gift_presets?select=amount_cents,label,sub,fund,impact,sort&active=eq.true&order=sort').catch(() => null), // table may not exist yet
    ]);
    if (Array.isArray(presets) && presets.length) out.presets = presets;
    let fromDb = 0;
    const live = Array.isArray(funds) ? activeFunds(funds) : [];
    if (live.length) { out.funds = live; fromDb++; }
    if (Array.isArray(levels) && levels.length) { out.levels = levels; fromDb++; }
    if (Array.isArray(settings) && settings[0]) { out.settings = Object.assign({}, DEFAULTS.settings, settings[0]); fromDb++; }
    if (typeof taken === 'number') out.foundersTaken = taken;
    out.source = fromDb === 3 ? 'database' : (fromDb ? 'partly-defaults' : 'defaults');
  }
  cache = { at: Date.now(), value: out };
  return out;
}

/** Gift buttons for the donate page: sane rows only, in staff order, amounts in dollars. */
function cleanPresets(rows) {
  const list = (Array.isArray(rows) ? rows : [])
    .filter((p) => p && Number.isInteger(p.amount_cents) && p.amount_cents >= 100 && typeof p.label === 'string' && p.label.trim() && p.active !== false)
    .map((p, i) => ({ p, i }))
    .sort((a, b) => (Number(a.p.sort) || 0) === (Number(b.p.sort) || 0) ? a.i - b.i : (Number(a.p.sort) || 0) - (Number(b.p.sort) || 0))
    .map(({ p }) => ({
      amount: p.amount_cents / 100,
      label: String(p.label).slice(0, 80),
      sub: typeof p.sub === 'string' && p.sub.trim() ? p.sub.slice(0, 80) : null,
      fund: typeof p.fund === 'string' && /^[a-z0-9-]{2,30}$/.test(p.fund) ? p.fund : 'general',
      impact: typeof p.impact === 'string' && p.impact.trim() ? p.impact.slice(0, 200) : null,
    }));
  return list.length ? list : cleanPresets(DEFAULTS.presets);
}

function publicView(c) {
  const total = c.settings.founders_total;
  const taken = c.foundersTaken;
  return {
    ok: true,
    source: c.source,
    funds: activeFunds(c.funds).map((f) => ({ slug: f.slug, label: f.label || f.slug })),
    presets: cleanPresets(c.presets),
    levels: c.levels.map((l) => ({ slug: l.slug, name: l.name, min: l.min_cents / 100, items: l.items, shirt: !!l.shirt })),
    limits: { min: c.settings.min_cents / 100, max: c.settings.max_cents / 100 },
    monthlyEnabled: c.settings.monthly_enabled !== false,
    hosted_checkout_url: safeCheckoutUrl(c.settings.hosted_checkout_url),
    founders: typeof taken === 'number'
      ? { total: total, taken: Math.min(taken, total), open: Math.max(0, total - taken), minimum: c.settings.founder_min_cents / 100 }
      : null,
  };
}

async function handler(req, res) {
  if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); return res.status(405).json({ ok: false, error: 'method_not_allowed' }); }
  try {
    const c = await loadCatalog();
    res.setHeader('Cache-Control', 'public, s-maxage=30, stale-while-revalidate=60');
    return res.status(200).json(publicView(c));
  } catch (err) {
    console.error('donation-settings failed', String(err && err.message).slice(0, 40));
    return res.status(500).json({ ok: false });
  }
}

module.exports = handler;
module.exports.loadCatalog = loadCatalog;
module.exports.publicView = publicView;
module.exports.DEFAULTS = DEFAULTS;
module.exports.safeCheckoutUrl = safeCheckoutUrl;
module.exports.cleanPresets = cleanPresets;
module.exports.activeFunds = activeFunds;
module.exports._resetCache = () => { cache = null; };
