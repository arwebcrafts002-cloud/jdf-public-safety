/**
 * "Gave with another email? Link it": the server side (lane match2). Not an endpoint; api/donor-giving.js calls it
 * for the actions link_email_request and link_email_confirm, so no new Vercel function is added.
 *
 *   request { email }   a signed-in member (confirmed email) asks to link ANOTHER address. A single-use token (only its
 *                       SHA-256 is stored, db/link-email.sql) is emailed to THAT address. At most 3 requests an hour per
 *                       member; the link works 24 hours. The answer is the same whether or not the address has gifts or
 *                       a donor record, so a member cannot use this to find out who has given.
 *   confirm { token }   the same member, signed in, opens the link from that mailbox. The token must be theirs, unused
 *                       and unexpired. Then: a separate donor under that address is merged into the member's donor with
 *                       merge_donors(); with none, the address is added to donors.alternate_emails. Either way the CRM
 *                       joins the two addresses (merge_people). Audited in staff_audit.
 */
'use strict';
const crypto = require('node:crypto');
const DM = require('./donor-match.js');

const TTL_MS = 24 * 3600 * 1000;
const WINDOW_MS = 3600 * 1000;
const MAX_PER_HOUR = 3;
const q = encodeURIComponent;
const TOKEN_RE = /^[0-9a-f]{64}$/;
const hash = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const sbOf = (db) => (method, path, body, prefer) => db.rest(path, { method, body, prefer });

/** "dana.cohen@example.org" -> "d***@example.org": enough for the owner of the other mailbox to recognise the account. */
function maskEmail(e) {
  const [u, d] = String(e).split('@');
  return (u ? u[0] : '') + '***@' + (d || '');
}

async function audit(ctx, me, action, targetId, detail) {
  try {
    await ctx.db.rest('staff_audit', { method: 'POST', prefer: 'return=minimal',
      body: { actor_id: me.id, actor_email: me.email, action, target_table: 'donors', target_id: targetId == null ? null : String(targetId), detail: detail || null } });
  } catch (e) { /* the log table comes from db/admin.sql; the action already happened */ }
}

const siteUrl = (ctx) => String((ctx.env && ctx.env.SITE_URL) || 'https://www.lajdf.com').replace(/\/+$/, '');

/** Does this donor row already answer to the address (its main email or an alternate)? */
const holds = (d, email) => !!d && (DM.lower(d.email) === email || (d.alternate_emails || []).map(DM.lower).includes(email));

async function request(ctx, me, b, Refuse) {
  const other = DM.normEmail(b.email);
  if (!other) throw new Refuse(400, 'bad_email');
  if (other === DM.lower(me.email)) throw new Refuse(400, 'same_email');
  const now = ctx.now ? ctx.now() : new Date();

  const recent = await ctx.db.rest('link_email_tokens?select=id&member_id=eq.' + q(me.id) + '&created_at=gte.' + q(new Date(now.getTime() - WINDOW_MS).toISOString()) + '&limit=10');
  if ((recent || []).length >= MAX_PER_HOUR) throw new Refuse(429, 'rate_limited');

  // Already part of this member's own record: answer exactly like a sent link, but send nothing.
  const mine = await DM.findDonor(sbOf(ctx.db), { email: me.email });
  if (holds(mine, other)) return { sent: true };

  const token = crypto.randomBytes(32).toString('hex');
  const rows = await ctx.db.rest('link_email_tokens', { method: 'POST', prefer: 'return=representation',
    body: { member_id: me.id, member_email: me.email, other_email: other, token_hash: hash(token), created_at: now.toISOString(), expires_at: new Date(now.getTime() + TTL_MS).toISOString() } });
  const row = rows && rows[0];
  const r = await ctx.send({ template: 'link-email-confirm', to: other, idempotencyKey: 'link-email-' + (row && row.id || hash(token).slice(0, 16)),
    data: { member_hint: maskEmail(me.email), confirm_url: siteUrl(ctx) + '/account?link_email=' + token } });
  if (!r || !r.ok) {
    if (row) await ctx.db.rest('link_email_tokens?id=eq.' + q(row.id), { method: 'DELETE', prefer: 'return=minimal' }).catch(() => {});
    throw new Refuse(502, 'email_failed');
  }
  await audit(ctx, me, 'member.link_email_request', mine && mine.id, { other_email: other });
  return { sent: true };
}

async function confirm(ctx, me, b, Refuse) {
  const token = String(b.token == null ? '' : b.token).trim().toLowerCase();
  if (!TOKEN_RE.test(token)) throw new Refuse(400, 'bad_token');
  const row = ((await ctx.db.rest('link_email_tokens?select=id,member_id,other_email,expires_at,used_at&token_hash=eq.' + hash(token) + '&limit=1')) || [])[0];
  if (!row) throw new Refuse(404, 'bad_token');
  if (row.member_id !== me.id) throw new Refuse(403, 'wrong_member');      // checked before anything is spent
  const now = ctx.now ? ctx.now() : new Date();
  if (row.used_at) throw new Refuse(410, 'link_used');
  if (new Date(row.expires_at).getTime() <= now.getTime()) throw new Refuse(410, 'link_expired');

  // Claim: only one click flips used_at, so a double click or a replay cannot link twice.
  const claim = await ctx.db.rest('link_email_tokens?id=eq.' + q(row.id) + '&used_at=is.null&expires_at=gt.' + q(now.toISOString()), { method: 'PATCH', prefer: 'return=representation', body: { used_at: now.toISOString() } });
  if (!claim || !claim[0]) throw new Refuse(410, 'link_used');

  const sb = sbOf(ctx.db), other = row.other_email;
  let mine = await DM.findDonor(sb, { email: me.email });
  if (!mine) {
    const prof = ((await ctx.db.rest('profiles?select=full_name&id=eq.' + q(me.id)).catch(() => [])) || [])[0] || {};
    const parts = String(prof.full_name || '').trim().split(/\s+/);
    mine = await DM.ensureDonor(sb, { email: me.email, first_name: parts[0] || undefined, last_name: parts.length > 1 ? parts.slice(1).join(' ') : undefined });
  }
  if (!mine) throw new Refuse(409, 'no_donor');
  const theirs = await DM.findDonor(sb, { email: other });

  let how;
  try {
    if (theirs && theirs.id === mine.id) how = 'already';
    else if (theirs) {
      await ctx.db.rest('rpc/merge_donors', { method: 'POST', body: { p_keep: mine.id, p_drop: theirs.id, p_by: me.id } });
      how = 'merged';
    } else {
      const alts = Array.from(new Set((mine.alternate_emails || []).map(DM.lower).concat(other)));
      await ctx.db.rest('donors?id=eq.' + q(mine.id), { method: 'PATCH', prefer: 'return=minimal', body: { alternate_emails: alts } });
      // Gifts recorded under that address with no donor row follow through the CRM alias.
      await ctx.db.rest('rpc/merge_people', { method: 'POST', body: { p_from: other, p_into: me.email, p_by: me.id } }).catch(() => {});
      how = 'added';
    }
  } catch (e) {
    // Undo the claim so the member can click the link again once the problem is fixed.
    await ctx.db.rest('link_email_tokens?id=eq.' + q(row.id), { method: 'PATCH', prefer: 'return=minimal', body: { used_at: null } }).catch(() => {});
    if (e && e.code === 'PGRST202') throw new Refuse(409, 'function_missing');
    throw e;
  }
  await ctx.db.rest('link_email_tokens?id=eq.' + q(row.id), { method: 'PATCH', prefer: 'return=minimal', body: { result: how } }).catch(() => {});
  await audit(ctx, me, 'member.link_email', mine.id, { other_email: other, result: how, merged_donor: how === 'merged' ? theirs.id : null });
  return { linked: true, how, email: other };
}

module.exports = { request, confirm, hash, maskEmail, MAX_PER_HOUR, TTL_MS };
