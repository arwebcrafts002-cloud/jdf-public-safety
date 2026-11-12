/**
 * GET /api/email-confirm?t=<confirm token>
 * Newsletter sign-up, step 2 of 2 (double opt-in). Marks the subscriber confirmed and sends the welcome email once.
 * The token is the only credential. Returns a small web page.
 */
const { sb, validToken, htmlPage, sendTemplate, unsubscribeUrl } = require('./_lib/email.js');

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  const page = (code, title, body) => res.status(code).send(htmlPage(title, body));
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.setHeader('Allow', 'GET'); return page(405, 'Not allowed', '<p>Open the link from your email.</p>'); }
  const t = req.query && req.query.t;
  if (!validToken(t)) return page(400, 'Link not valid', '<p>This confirmation link is not valid. You can sign up again from <a href="/" style="color:#b45309;">lajdf.com</a>.</p>');
  // Claim: only the first click on a PENDING row flips it, so a replay cannot send a second welcome email.
  const now = new Date().toISOString();
  const claim = await sb('/rest/v1/subscribers?confirm_token=eq.' + encodeURIComponent(t) + '&status=eq.pending', {
    method: 'PATCH', prefer: 'return=representation', body: { status: 'confirmed', confirmed_at: now, unsubscribed_at: null, updated_at: now },
  });
  if (!claim.ok && claim.status === 0) return page(503, 'Try again later', '<p>We could not complete this just now. Please open the link again in a few minutes.</p>');
  if (claim.ok && Array.isArray(claim.data) && claim.data[0]) {
    const sub = claim.data[0];
    await sendTemplate({ template: 'newsletter-welcome', to: sub.email, data: { first_name: sub.first_name || 'neighbor', unsubscribe_url: unsubscribeUrl(sub.unsubscribe_token) }, idempotencyKey: 'newsletter-welcome-' + sub.id });
    return page(200, 'You are subscribed', '<p>Thank you. Your email is confirmed and you will get the JDF safety briefing. A welcome message is on its way.</p>');
  }
  const cur = await sb('/rest/v1/subscribers?select=status&confirm_token=eq.' + encodeURIComponent(t) + '&limit=1');
  const row = cur.ok && Array.isArray(cur.data) ? cur.data[0] : null;
  if (row && row.status === 'confirmed') return page(200, 'Already confirmed', '<p>This email is already confirmed. Nothing more to do.</p>');
  if (row && row.status === 'unsubscribed') return page(200, 'You unsubscribed', '<p>This address was unsubscribed, so this old link no longer works. To rejoin, sign up again from <a href="/" style="color:#b45309;">lajdf.com</a>.</p>');
  return page(404, 'Link not valid', '<p>This confirmation link is not valid or has expired. You can sign up again from <a href="/" style="color:#b45309;">lajdf.com</a>.</p>');
};
