/**
 * Automatic merging of duplicate donors (Brandon, 19 Nov 2026: "make sure it does it by default next time").
 * Runs from api/email-cron.js every five minutes. Merges only when the match is safe:
 *   email   the same normalized email (a donor's address or one of its alternates)
 *   square  the same Square customer id
 *   phone   the same phone AND the same full name (a shared household phone with different names is left alone)
 * Same name alone (two people can share a name) stays a one-click suggestion in Staff > People.
 * The donor kept is the one with a member account, then the most recent gift (dedupe.pickKeep). Every merge is audited.
 */
'use strict';
const D = require('./dedupe.js');

const MAX_PER_RUN = 20;

/** Pure: which groups from dedupe.findGroups may be merged without a person deciding. */
function autoGroups(groups) {
  return (groups || []).filter((g) => {
    if (g.reason === 'email' || g.reason === 'square') return true;
    if (g.reason === 'phone') {
      const names = new Set(g.members.map((m) => String(m.name || '').toLowerCase().replace(/\s+/g, ' ').trim()));
      return names.size === 1 && !names.has('');
    }
    return false;
  });
}

/** sb = api/_lib/email.js sb(path, opts) -> { ok, data }. Returns { merged, groups }. Never throws. */
async function run(sb) {
  const out = { merged: 0, groups: 0 };
  try {
    const dr = await sb('/rest/v1/donors?select=id,email,first_name,last_name,phone,square_customer_id,alternate_emails,alternate_phones,created_at&limit=5000');
    if (!dr.ok || !Array.isArray(dr.data)) return out;
    const pr = await sb('/rest/v1/profiles?select=id,email&limit=5000');
    const people = (pr.ok && Array.isArray(pr.data) ? pr.data : []).filter((p) => p.email).map((p) => ({ email: p.email, profile_id: p.id }));
    const groups = autoGroups(D.findGroups({ donors: dr.data, people }));
    out.groups = groups.length;
    for (const g of groups) {
      for (const m of g.members) {
        if (out.merged >= MAX_PER_RUN) return out;
        if (m.id === g.keep) continue;
        const r = await sb('/rest/v1/rpc/merge_donors', { method: 'POST', body: { p_keep: g.keep, p_drop: m.id } });
        if (!r.ok) continue;
        out.merged++;
        await sb('/rest/v1/staff_audit', { method: 'POST', prefer: 'return=minimal',
          body: { action: 'people.donor_merge_auto', target_table: 'donors', target_id: g.keep, detail: { dropped: m.id, reason: g.reason } } });
      }
    }
  } catch (e) { /* the next run tries again */ }
  return out;
}

module.exports = { autoGroups, run, MAX_PER_RUN };
