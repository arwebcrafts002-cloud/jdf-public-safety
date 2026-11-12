/**
 * POST /api/email-subscribe   { email, first_name?, page?, company? }
 * Newsletter sign-up, step 1 of 2: stores a PENDING row and emails a confirmation link.
 * Nobody is mailed a campaign until they click that link (/api/email-confirm).
 * Always answers the same way for a valid address (new, pending or already confirmed), so the form
 * cannot be used to learn who is on the list. `company` is a honeypot field that real visitors leave empty.
 * Env: see api/_lib/email.js.
 */
const { startSubscription, validEmail } = require('./_lib/email.js');

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).json({ ok: false }); }
  let b = req.body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = {}; } }
  b = b && typeof b === 'object' ? b : {};
  if (b.company) return res.status(200).json({ ok: true, pending: true }); // bot: pretend success, do nothing
  const email = String(b.email || '').trim().toLowerCase();
  if (!validEmail(email)) return res.status(400).json({ ok: false, error: 'invalid_email' });
  const r = await startSubscription({
    email, firstName: b.first_name, source: 'newsletter-form', page: b.page, userAgent: req.headers && req.headers['user-agent'],
  });
  if (!r.ok && (r.error === 'not_configured' || r.error === 'email not configured')) return res.status(503).json({ ok: false, error: 'not_configured' });
  if (!r.ok) return res.status(502).json({ ok: false, error: 'failed' });
  return res.status(200).json({ ok: true, pending: true });
};
