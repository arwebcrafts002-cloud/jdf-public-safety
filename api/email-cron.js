/**
 * GET /api/email-cron : sends scheduled campaigns that are due, and finishes any campaign left half-sent.
 * Protected by CRON_SECRET: Vercel Cron sends "Authorization: Bearer <CRON_SECRET>" when that variable is set.
 * Schedule (vercel.json, see the report): every 5 minutes.
 * Each run works within a time budget (EMAIL_SEND_BUDGET_MS, default 8000) and picks up where it left off.
 */
const crypto = require('node:crypto');
const E = require('./_lib/email.js');

function authorized(req) {
  const secret = process.env.CRON_SECRET || '';
  if (secret.length < 16) return false;            // refuse to run unprotected
  const given = String((req.headers && req.headers.authorization) || '');
  const want = 'Bearer ' + secret;
  const a = Buffer.from(given), b = Buffer.from(want);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET' && req.method !== 'POST') { res.setHeader('Allow', 'GET'); return res.status(405).json({ ok: false }); }
  if (!authorized(req)) return res.status(401).json({ ok: false });
  if (!E.dbConfigured() || !E.emailConfigured()) return res.status(503).json({ ok: false, error: 'not_configured' });
  const started = Date.now();
  const budget = Number(process.env.EMAIL_SEND_BUDGET_MS) || 8000;
  const results = [];
  // Merge safe duplicate donors first (api/_lib/auto-merge.js). It never throws and never blocks the email work.
  const merges = await require('./_lib/auto-merge.js').run(E.sb);
  try {
    const now = new Date().toISOString();
    const due = await E.sb('/rest/v1/email_campaigns?select=id&status=eq.scheduled&scheduled_at=lte.' + encodeURIComponent(now) + '&order=scheduled_at.asc&limit=5');
    const stale = await E.sb('/rest/v1/email_campaigns?select=id&status=eq.sending&order=started_at.asc&limit=5');
    const jobs = [].concat((due.data || []).map((x) => ['scheduled', x.id]), (stale.data || []).map((x) => ['sending', x.id]));
    for (const [kind, id] of jobs) {
      const left = budget - (Date.now() - started);
      if (left < 2000) break;
      const claimed = await E.claimCampaign(id, kind === 'scheduled' ? 'scheduled' : 'sending');
      if (!claimed) continue;
      const out = await E.runCampaign(claimed, left);
      results.push({ id, done: !!out.done, sent: out.sent || 0, failed: out.failed || 0, error: out.error });
    }
    return res.status(200).json({ ok: true, results, merges });
  } catch (e) {
    return res.status(500).json({ ok: false, error: 'failed' });
  }
};
