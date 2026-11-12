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
    { slug: 'founders', label: 'Founders Club' },
  ],
  levels: [
    { slug: 'founder', name: 'Founders Club', min_cents: 360000, items: 'Numbered challenge coin, lapel pin, Founders Wall plaque, plus hat, shirt, patch set and sticker', shirt: true },
    { slug: 'shield', name: 'Shield', min_cents: 180000, items: 'Supporter patch set, shirt, hat, sticker and card, and your name on the supporters page', shirt: true },
    { slug: 'guardian', name: 'Guardian', min_cents: 61800, items: 'Shirt, hat, sticker and thank-you card', shirt: true },
    { slug: 'supporter', name: 'Supporter', min_cents: 36000, items: 'Hat, sticker and thank-you card', shirt: false },
    { slug: 'friend', name: 'Friend', min_cents: 18000, items: 'Sticker and thank-you card', shirt: false },
  ],
  settings: { founders_total: 20, founder_min_cents: 360000, min_cents: 100, max_cents: 5000000, monthly_enabled: true },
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

async function loadCatalog(opts) {
  if (!(opts && opts.fresh) && cache && Date.now() - cache.at < CACHE_MS) return cache.value;
  const out = {
    source: 'defaults', funds: DEFAULTS.funds, levels: DEFAULTS.levels, settings: DEFAULTS.settings, foundersTaken: null,
  };
  if (process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY) {
    const [funds, levels, settings, taken] = await Promise.all([
      get('funds?select=slug,label&active=eq.true&order=sort').catch(() => null),
      get('giving_levels?select=slug,name,min_cents,items,shirt&active=eq.true&order=min_cents.desc').catch(() => null),
      get('donation_settings?select=*&limit=1').catch(() => null),
      get('rpc/founders_taken').catch(() => null),
    ]);
    let fromDb = 0;
    if (Array.isArray(funds) && funds.length) { out.funds = funds; fromDb++; }
    if (Array.isArray(levels) && levels.length) { out.levels = levels; fromDb++; }
    if (Array.isArray(settings) && settings[0]) { out.settings = Object.assign({}, DEFAULTS.settings, settings[0]); fromDb++; }
    if (typeof taken === 'number') out.foundersTaken = taken;
    out.source = fromDb === 3 ? 'database' : (fromDb ? 'partly-defaults' : 'defaults');
  }
  cache = { at: Date.now(), value: out };
  return out;
}

function publicView(c) {
  const total = c.settings.founders_total;
  const taken = c.foundersTaken;
  return {
    ok: true,
    source: c.source,
    funds: c.funds.map((f) => ({ slug: f.slug, label: f.label })),
    levels: c.levels.map((l) => ({ slug: l.slug, name: l.name, min: l.min_cents / 100, items: l.items, shirt: !!l.shirt })),
    limits: { min: c.settings.min_cents / 100, max: c.settings.max_cents / 100 },
    monthlyEnabled: c.settings.monthly_enabled !== false,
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
module.exports._resetCache = () => { cache = null; };
