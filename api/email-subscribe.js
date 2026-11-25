/**
 * POST /api/email-subscribe   { email, first_name?, page?, company? }
 * Newsletter sign-up, step 1 of 2: stores a PENDING row and emails a confirmation link.
 * Nobody is mailed a campaign until they click that link (/api/email-confirm).
 * Always answers the same way for a valid address (new, pending or already confirmed), so the form
 * cannot be used to learn who is on the list. `company` is a honeypot field that real visitors leave empty.
 * Env: see api/_lib/email.js.
 */
const { startSubscription, validEmail } = require('./_lib/email.js');

// QA H2/M3: browser-only JSON endpoint. Cross-site form posts (text/plain, urlencoded, multipart) are refused, and
// an Origin that is not one of our sites is refused. A real browser always sends Origin on a POST; on Vercel a
// missing Origin or Content-Type is therefore refused too. Off Vercel (local tests) both may be absent.
const ALLOWED_ORIGINS = ['https://www.lajdf.com', 'https://lajdf.com', 'https://jdf-preview.vercel.app'];
const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
function requestGuard(req) {
  const h = (req && req.headers) || {};
  const strict = !!process.env.VERCEL || process.env.REQUIRE_ORIGIN === '1';
  const origin = h.origin;
  if (origin ? !(ALLOWED_ORIGINS.includes(origin) || LOCAL_ORIGIN.test(origin)) : strict) return { status: 403, error: 'bad_origin' };
  const ct = String(h['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (ct ? ct !== 'application/json' : (strict || !req.body || typeof req.body !== 'object' || Buffer.isBuffer(req.body))) return { status: 415, error: 'json_only' };
  return null;
}

const { verifyTurnstile, clientIp } = require('./_lib/turnstile');

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).json({ ok: false }); }
  const blocked = requestGuard(req);
  if (blocked) return res.status(blocked.status).json({ ok: false, error: blocked.error });
  let b = req.body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = {}; } }
  b = b && typeof b === 'object' ? b : {};
  if (b.company) return res.status(200).json({ ok: true, pending: true }); // bot: pretend success, do nothing
  const email = String(b.email || '').trim().toLowerCase();
  if (!validEmail(email)) return res.status(400).json({ ok: false, error: 'invalid_email' });
  if (!(await verifyTurnstile(b.cf_turnstile, clientIp(req)))) return res.status(403).json({ ok: false, error: 'bot_check_failed' });
  const r = await startSubscription({
    email, firstName: b.first_name, source: 'newsletter-form', page: b.page, userAgent: req.headers && req.headers['user-agent'],
  });
  if (!r.ok && (r.error === 'not_configured' || r.error === 'email not configured')) return res.status(503).json({ ok: false, error: 'not_configured' });
  if (!r.ok) return res.status(502).json({ ok: false, error: 'failed' });
  return res.status(200).json({ ok: true, pending: true });
};
module.exports._test = { requestGuard };
