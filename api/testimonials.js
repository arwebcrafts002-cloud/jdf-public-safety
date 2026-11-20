/**
 * GET /api/testimonials   The published "Community voices": [{ id, kind, person_label, quote, video_url, poster_url }].
 * Only rows staff published AND confirmed consent for, in staff order. No other field is ever returned. With the table
 * missing or nothing published the list is empty, and the page shows nothing (js/voices.js).
 */
'use strict';
const T = require('./training-notify.js').lib;
const M = require('./_lib/media.js');

async function handler(req, res, opts) {
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.setHeader('Allow', 'GET'); return res.status(405).json({ ok: false, error: 'method_not_allowed' }); }
  const env = process.env;
  if (!(env.SUPABASE_URL && (env.SUPABASE_SERVICE_ROLE_KEY || (opts && opts.ctx && opts.ctx.db)))) return res.status(200).json({ ok: true, testimonials: [] });
  const ctx = T.makeCtx(env, opts && opts.ctx);
  try {
    const rows = await M.publicRows(ctx.db);
    res.setHeader('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300');
    return res.status(200).json({ ok: true, testimonials: rows });
  } catch (err) {
    console.error('testimonials: read failed', String(err && err.message).slice(0, 60));
    return res.status(200).json({ ok: true, testimonials: [] });
  }
}

module.exports = handler;
