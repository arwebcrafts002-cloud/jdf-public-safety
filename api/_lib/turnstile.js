/* Cloudflare Turnstile check for public forms (24 Nov 2026). Off when TURNSTILE_SECRET_KEY is not set.
   Returns true when the token is valid for one of our hostnames. */
const HOSTS = new Set(['lajdf.com', 'www.lajdf.com', 'jdf-preview.vercel.app']);
async function verifyTurnstile(token, ip) {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret) return true;
  if (typeof token !== 'string' || token.length < 10 || token.length > 4096) return false;
  try {
    const body = new URLSearchParams({ secret, response: token });
    if (ip) body.set('remoteip', String(ip).split(',')[0].trim());
    const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body });
    const j = await r.json();
    return !!(j && j.success && (!j.hostname || HOSTS.has(j.hostname)));
  } catch (e) { return false; }
}
function clientIp(req) { return (req.headers && (req.headers['x-forwarded-for'] || req.headers['x-real-ip'])) || ''; }
module.exports = { verifyTurnstile, clientIp };
