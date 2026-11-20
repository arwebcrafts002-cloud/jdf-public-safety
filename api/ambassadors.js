/**
 * GET  /api/ambassadors[?a=<slug>]   The year-end page's live figures: the campaign goal, amount raised, gifts, donors,
 *                                    days left, the ambassador leaderboard, and (with ?a=) that ambassador's public card
 *                                    when they are approved. No email address, donor name or account id, ever.
 *                                    Exception (lane campaign2): `recent` (and the card's `recent`) lists the newest gifts
 *                                    as { name, amount_cents, at }, where name is "First L." only for a donor who did not
 *                                    tick anonymous, else "Anonymous" (api/_lib/ambassadors.js publicGift).
 * POST /api/ambassadors { action, ... }
 *   attribute  { intentId, slug }    Credits a gift's stored details to an approved ambassador, by slug only, before the
 *                                    payment is sent (js/donate.js). No sign-in: the intent id is unguessable and only the
 *                                    donor's own browser has it, and the rules in api/_lib/ambassadors.js attribute()
 *                                    stop a gift being moved or credited after it is paid.
 *   me                               The signed-in member's own ambassador record and totals.        (Bearer token)
 *   apply      { display_name, bio, goal_dollars, photo_url, show_on_leaderboard, slug? }           (Bearer token)
 *   update     the same fields, any subset                                                            (Bearer token)
 *   photo_upload { type, size }      A one-time upload link for the member's OWN photo (jpeg, png or webp, 5 MB).    (Bearer token)
 *   photo_save   { path }            After the browser's upload: checks the file and records its public address.     (Bearer token)
 *   The public GET also returns the campaign's video_url and poster_url (staff set them, db/media.sql).
 *
 * Lane invite (api/_lib/invites.js, db/invites.sql). Sends 'ambassador-invite-staff' (staff) and 'ambassador-invite-member' (a member):
 *   GET  ?optout=<token>               The link at the bottom of every invitation email: stops invitations to that address.
 *   join_context { token | code }      Public: what the landing page (ambassador-join.html) shows: who invited, name and email to prefill.
 *   invite_claim { token }             The signed-in member takes an invitation (account created). One person per token.      (Bearer token)
 *   referral                           The member's own referral link, invites left today, and the people they invited.        (Bearer token)
 *   invite_send  { people:[{name,email}], note }   Up to 10 people at once, 20 a day, confirmed email only.                     (Bearer token)
 *   apply also accepts invite_token and referral_code, and stores invite_id and referred_by on the application.
 *
 * The member actions need a confirmed email and a profile. Staff approve, pause and reject in /api/admin-tools.
 * POSTs are JSON from our own origin only (the same requestGuard as api/square-pay.js).
 *
 * Environment variables: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY. Nothing new.
 */
'use strict';
const A = require('./_lib/ambassadors.js');
const T = require('./training-notify.js').lib;
const pay = require('./square-pay.js')._test;
const M = require('./_lib/media.js');
const I = require('./_lib/invites.js');   // lane invite: invitations and referrals

async function member(ctx, req) {
  const token = String((req.headers && req.headers.authorization) || '').replace(/^Bearer\s+/i, '').trim();
  if (!token || token.length > 4096) throw new A.Bad(401, 'not_signed_in');
  const user = await ctx.db.authUser(token);
  if (!user || !A.UUID.test(String(user.id))) throw new A.Bad(401, 'not_signed_in');
  if (!user.email_confirmed_at && !user.confirmed_at) throw new A.Bad(403, 'email_not_confirmed');
  const p = (await ctx.db.rest('profiles?select=id,email,full_name,status,role&id=eq.' + user.id + '&limit=1'))[0];
  if (!p) throw new A.Bad(403, 'no_profile');
  return p;
}

async function handler(req, res, opts) {
  const env = process.env;
  const ctx = T.makeCtx(env, opts && opts.ctx);
  const configured = !!(env.SUPABASE_URL && (env.SUPABASE_SERVICE_ROLE_KEY || (opts && opts.ctx && opts.ctx.db)));

  if (req.method === 'GET' && req.query && typeof req.query.optout === 'string') {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    const page = (title, text) => { res.setHeader('Content-Type', 'text/html; charset=utf-8'); return res.status(200).send(require('./_lib/email.js').htmlPage(title, '<p>' + text + '</p>')); };
    try {
      const r = configured ? await I.optOut(ctx.db, req.query.optout, ctx.now()) : { ok: false };
      return r.ok
        ? page('No more invitations', 'Done. We will not send ambassador invitations to this address again. If this was a mistake, write to info@lajdf.com.')
        : page('Link not recognized', 'We could not match this link. If you want no more invitations, write to info@lajdf.com and we will stop them.');
    } catch (err) {
      console.error('ambassadors: opt-out failed', String(err && err.message).slice(0, 60));
      return page('Please try again', 'Something went wrong. Please try again, or write to info@lajdf.com.');
    }
  }
  if (req.method === 'GET') {
    if (!configured) return res.status(200).json({ ok: true, campaign: null, leaderboard: [], ambassador: null, recent: [] });
    try {
      const slug = String((req.query && req.query.a) || '').toLowerCase().slice(0, 40);
      const out = await A.publicState(ctx.db, A.SLUG_RE.test(slug) ? slug : '', ctx.now());
      res.setHeader('Cache-Control', 'public, s-maxage=30, stale-while-revalidate=120');
      return res.status(200).json(out);
    } catch (err) {
      console.error('ambassadors: public read failed', String(err && err.message).slice(0, 60));
      return res.status(500).json({ ok: false });
    }
  }
  if (req.method !== 'POST') { res.setHeader('Allow', 'GET, POST'); return res.status(405).json({ ok: false, error: 'method_not_allowed' }); }
  res.setHeader('Cache-Control', 'no-store');
  const blocked = pay.requestGuard(req);
  if (blocked) return res.status(blocked.status).json({ ok: false, error: blocked.error });
  if (!configured) return res.status(503).json({ ok: false, error: 'not_configured' });

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = null; } }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return res.status(400).json({ ok: false, error: 'bad_json' });
  const action = String(body.action || '');

  try {
    if (action === 'attribute') return res.status(200).json(Object.assign({ ok: true }, await A.attribute(ctx.db, body, ctx.now())));
    if (action === 'join_context') return res.status(200).json(Object.assign({ ok: true }, await I.joinContext(ctx.db, body, ctx.now())));
    if (!['me', 'apply', 'update', 'photo_upload', 'photo_save', 'invite_claim', 'referral', 'invite_send'].includes(action)) return res.status(400).json({ ok: false, error: 'unknown_action' });
    const me = await member(ctx, req);
    if (action === 'invite_claim') return res.status(200).json(Object.assign({ ok: true }, await I.claim(ctx.db, me, String(body.token || ''), ctx.now())));
    if (action === 'referral') return res.status(200).json(Object.assign({ ok: true }, await I.memberOverview(ctx.db, me, ctx.now())));
    if (action === 'invite_send') {
      const out = await I.memberInvite(ctx, me, body);
      return res.status(200).json(Object.assign({ ok: true }, out, await I.memberOverview(ctx.db, me, ctx.now())));
    }
    if (action === 'me') return res.status(200).json(Object.assign({ ok: true }, await A.memberState(ctx.db, me, ctx.now())));
    if (action === 'photo_upload') return res.status(200).json(Object.assign({ ok: true }, await M.memberPhotoUrl(ctx, await A.mine(ctx.db, me.id), body, A.Bad)));
    if (action === 'photo_save') {
      const out = await M.memberPhotoSave(ctx, await A.mine(ctx.db, me.id), body, A.Bad);
      return res.status(200).json(Object.assign({ ok: true }, await A.memberState(ctx.db, me, ctx.now()), { photo_url: out.photo_url }));
    }
    if (action === 'apply') return res.status(200).json(Object.assign({ ok: true }, await A.apply(ctx.db, me, body, ctx.now())));
    return res.status(200).json(Object.assign({ ok: true }, await A.update(ctx.db, me, body, ctx.now())));
  } catch (err) {
    if (err instanceof A.Bad) return res.status(err.status).json(Object.assign({ ok: false, error: err.code }, err.extra));
    if (A.tableMissing(err) || A.isMissing(err)) return res.status(503).json({ ok: false, error: 'not_configured' });
    console.error('ambassadors: ' + action.slice(0, 20) + ' failed', String(err && err.message).slice(0, 60));
    return res.status(502).json({ ok: false, error: 'failed' });
  }
}

module.exports = handler;
