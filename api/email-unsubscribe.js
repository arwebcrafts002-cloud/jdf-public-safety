/**
 * GET  /api/email-unsubscribe?t=<unsubscribe token>   one click from the email footer; shows a confirmation page
 * POST /api/email-unsubscribe?t=<token>               the mail-client "one-click unsubscribe" (RFC 8058,
 *                                                     body List-Unsubscribe=One-Click); answers 200 with no page
 * No login. The token is the only credential. Honored on the very next send because campaigns read the
 * subscriber's status again for every batch. Repeating the request is harmless.
 */
const { sb, validToken, htmlPage } = require('./_lib/email.js');

async function unsubscribe(t) {
  const now = new Date().toISOString();
  const r = await sb('/rest/v1/subscribers?unsubscribe_token=eq.' + encodeURIComponent(t), {
    method: 'PATCH', prefer: 'return=representation', body: { status: 'unsubscribed', unsubscribed_at: now, updated_at: now },
  });
  if (!r.ok) return 'error';
  return Array.isArray(r.data) && r.data.length ? 'ok' : 'unknown';
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  const t = (req.query && req.query.t) || '';
  if (req.method === 'POST') {
    if (!validToken(t)) return res.status(400).json({ ok: false });
    const r = await unsubscribe(t);
    return res.status(r === 'error' ? 503 : r === 'ok' ? 200 : 404).json({ ok: r === 'ok' });
  }
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  const page = (code, title, body) => res.status(code).send(htmlPage(title, body));
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.setHeader('Allow', 'GET, POST'); return page(405, 'Not allowed', '<p>Open the link from your email.</p>'); }
  if (!validToken(t)) return page(400, 'Link not valid', '<p>This unsubscribe link is not valid. Write to <a href="mailto:info@lajdf.com" style="color:#b45309;">info@lajdf.com</a> and we will remove you by hand.</p>');
  const r = await unsubscribe(t);
  if (r === 'ok') return page(200, 'You are unsubscribed', '<p>Done. You will not get any more newsletters or campaign emails from JDF Public Safety. Receipts and replies to something you asked for may still reach you.</p><p>Unsubscribed by mistake? Sign up again from <a href="/" style="color:#b45309;">lajdf.com</a>.</p>');
  if (r === 'unknown') return page(404, 'Link not valid', '<p>We could not find this subscription. Write to <a href="mailto:info@lajdf.com" style="color:#b45309;">info@lajdf.com</a> and we will remove you by hand.</p>');
  return page(503, 'Try again', '<p>We could not process this just now. Please open the link again in a few minutes, or write to <a href="mailto:info@lajdf.com" style="color:#b45309;">info@lajdf.com</a>.</p>');
};
