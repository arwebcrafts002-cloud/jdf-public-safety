/**
 * /api/email-campaign : staff-only composer API.
 * Header: Authorization: Bearer <the signed-in staff member's Supabase access token>. The server re-checks
 * staff with that token (is_staff() runs as the caller); a member or a visitor gets 401/403.
 *
 *   GET                       -> { campaigns, templates, audience: {confirmed, ...}, configured }
 *   GET ?id=<uuid>            -> { campaign }
 *   POST { action, ... }
 *     save        { id?, name, template, subject, body_md, merge }          draft only
 *     preview     { template, subject, body_md, merge }                      -> { subject, html, text, missing }
 *     test        { id } or the save fields                                  sends ONLY to the caller's own address
 *     schedule    { id, scheduled_at, confirm_count }                        second, explicit confirmation
 *     unschedule  { id }
 *     send        { id, confirm_count }                                      send now to confirmed subscribers
 *     continue    { id }                                                     keep sending a campaign in progress
 *     delete      { id }                                                     drafts only
 * confirm_count must equal the number of confirmed subscribers the server counts right now; the page shows
 * that number to the staff member and asks them to type it. A stale or guessed number is refused.
 */
const E = require('./_lib/email.js');

const TEMPLATES = ['monthly-safety-briefing', 'campaign-sponsor-a-patrol-day', 'year-end-impact'];
const UUID = /^[0-9a-f-]{36}$/i;
const COLS = 'id,name,template,subject,body_md,merge,status,scheduled_at,started_at,sent_at,recipient_count,sent_count,failed_count,created_at,updated_at';

const SAMPLE_BODY = '';
function previewData(c) {
  const now = new Date();
  const merge = Object.assign({ month: now.toLocaleString('en-US', { month: 'long', timeZone: 'America/Los_Angeles' }), year: String(now.getFullYear()) }, c.merge || {});
  return merge;
}

function clean(b) {
  const merge = {};
  if (b.merge && typeof b.merge === 'object') {
    for (const [k, v] of Object.entries(b.merge)) {
      if (/^\w{1,40}$/.test(k) && !E.SYSTEM_TAGS.has(k) && typeof v === 'string') merge[k] = v.slice(0, 2000);
    }
  }
  return {
    name: E.oneLine(b.name).slice(0, 120) || null,
    template: TEMPLATES.includes(b.template) ? b.template : null,
    subject: E.oneLine(b.subject).slice(0, 200),
    body_md: String(b.body_md == null ? SAMPLE_BODY : b.body_md).slice(0, 60000),
    merge,
  };
}

async function load(id) {
  if (!UUID.test(String(id))) return null;
  const r = await E.sb('/rest/v1/email_campaigns?select=' + COLS + '&id=eq.' + id);
  return r.ok && Array.isArray(r.data) && r.data[0] ? r.data[0] : null;
}

async function renderPreview(c) {
  const html = E.markdownToHtml(c.body_md);
  return E.renderTemplate(c.template, Object.assign(previewData(c), { first_name: 'Sample', body_html: E.personalizeBody(html, 'Sample'), unsubscribe_url: E.siteUrl() + '/api/email-unsubscribe?t=preview' }), { subject: c.subject });
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const fail = (code, error, extra) => res.status(code).json(Object.assign({ ok: false, error }, extra || {}));
  if (req.method !== 'GET' && req.method !== 'POST') { res.setHeader('Allow', 'GET, POST'); return fail(405, 'method'); }
  const who = await E.requireStaff(req);
  if (!who.ok) return fail(who.status, who.error);

  try {
    if (req.method === 'GET') {
      const id = req.query && req.query.id;
      if (id) {
        const c = await load(id);
        return c ? res.status(200).json({ ok: true, campaign: c }) : fail(404, 'not_found');
      }
      const list = await E.sb('/rest/v1/email_campaigns?select=' + COLS + '&order=created_at.desc&limit=100');
      const confirmed = await E.confirmedCount();
      const tmpl = TEMPLATES.map((n) => ({ name: n, tags: E.tagsOf(require('./_lib/templates.js').templates[n].html).filter((t) => !E.SYSTEM_TAGS.has(t)) }));
      return res.status(200).json({
        ok: true, campaigns: list.ok ? list.data : [], templates: tmpl, audience: { confirmed },
        configured: { email: E.emailConfigured(), mailingAddress: !!process.env.MAILING_ADDRESS },
        staffEmail: who.email, defaultMerge: previewData({}),
      });
    }

    let b = req.body;
    if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = {}; } }
    b = b && typeof b === 'object' ? b : {};
    const action = String(b.action || '');

    if (action === 'preview') {
      const c = clean(b);
      if (!c.template) return fail(400, 'bad_template');
      const r = await renderPreview(c);
      return res.status(200).json({ ok: true, subject: r.subject, html: r.html, text: r.text, missing: E.missingTags(c) });
    }

    if (action === 'save') {
      const c = clean(b);
      if (!c.template) return fail(400, 'bad_template');
      if (!c.subject) return fail(400, 'subject_required');
      const now = new Date().toISOString();
      if (b.id) {
        const cur = await load(b.id);
        if (!cur) return fail(404, 'not_found');
        if (cur.status !== 'draft') return fail(409, 'not_a_draft');
        const r = await E.sb('/rest/v1/email_campaigns?id=eq.' + cur.id + '&status=eq.draft', { method: 'PATCH', prefer: 'return=representation', body: Object.assign({}, c, { updated_at: now }) });
        return r.ok && r.data && r.data[0] ? res.status(200).json({ ok: true, campaign: r.data[0] }) : fail(502, 'db_error');
      }
      const r = await E.sb('/rest/v1/email_campaigns', { method: 'POST', prefer: 'return=representation', body: Object.assign({}, c, { created_by: who.userId }) });
      return r.ok && r.data && r.data[0] ? res.status(200).json({ ok: true, campaign: r.data[0] }) : fail(502, 'db_error');
    }

    if (action === 'test') {
      let c = b.id ? await load(b.id) : null;
      if (!c) c = clean(b);
      if (!c.template) return fail(400, 'bad_template');
      if (!c.subject) return fail(400, 'subject_required');
      if (!E.emailConfigured()) return fail(503, 'email not configured');
      // Only ever to the signed-in staff member's own confirmed address. The request cannot name a recipient.
      const html = E.markdownToHtml(c.body_md);
      const r = await E.sendTemplate({
        template: c.template, to: who.email, subject: '[TEST] ' + c.subject, testMode: true,
        data: Object.assign(previewData(c), { first_name: 'Sample', body_html: E.personalizeBody(html, 'Sample') }),
      });
      return r.ok ? res.status(200).json({ ok: true, sent_to: who.email, missing: E.missingTags(c) }) : fail(502, r.error);
    }

    if (action === 'schedule' || action === 'send') {
      const c = await load(b.id);
      if (!c) return fail(404, 'not_found');
      if (c.status !== 'draft') return fail(409, 'not_a_draft');
      if (!E.emailConfigured()) return fail(503, 'email not configured');
      if (!process.env.MAILING_ADDRESS) return fail(409, 'mailing_address_missing');
      const missing = E.missingTags(c);
      if (missing.length) return fail(409, 'unfilled_tags', { missing });
      if (!c.subject || !c.body_md.trim()) return fail(409, 'empty_campaign');
      const holes = await E.findPlaceholders(c.template);
      if (holes.length) return fail(409, 'template_placeholders', { placeholders: holes });
      const n = await E.confirmedCount();
      if (n == null) return fail(502, 'db_error');
      if (n === 0) return fail(409, 'no_confirmed_subscribers');
      if (Number(b.confirm_count) !== n) return fail(409, 'confirm_count_mismatch', { confirmed: n });
      if (action === 'schedule') {
        const when = new Date(b.scheduled_at);
        if (isNaN(when.getTime()) || when.getTime() < Date.now() + 2 * 60 * 1000) return fail(400, 'schedule_in_future');
        const r = await E.sb('/rest/v1/email_campaigns?id=eq.' + c.id + '&status=eq.draft', { method: 'PATCH', prefer: 'return=representation', body: { status: 'scheduled', scheduled_at: when.toISOString(), updated_at: new Date().toISOString() } });
        return r.ok && r.data && r.data[0] ? res.status(200).json({ ok: true, campaign: r.data[0] }) : fail(409, 'not_a_draft');
      }
      const claimed = await E.claimCampaign(c.id, 'draft');
      if (!claimed) return fail(409, 'already_started');
      const out = await E.runCampaign(claimed);
      return res.status(200).json({ ok: !out.error, done: !!out.done, sent: out.sent || 0, failed: out.failed || 0, error: out.error });
    }

    if (action === 'continue') {
      const c = await load(b.id);
      if (!c) return fail(404, 'not_found');
      if (c.status === 'sent') return res.status(200).json({ ok: true, done: true, sent: c.sent_count, failed: c.failed_count });
      if (c.status !== 'sending') return fail(409, 'not_sending');
      const claimed = await E.claimCampaign(c.id, 'sending');
      if (!claimed) return res.status(200).json({ ok: true, done: false, busy: true });
      const out = await E.runCampaign(claimed);
      return res.status(200).json({ ok: !out.error, done: !!out.done, sent: out.sent || 0, failed: out.failed || 0, error: out.error });
    }

    if (action === 'unschedule') {
      const r = await E.sb('/rest/v1/email_campaigns?id=eq.' + encodeURIComponent(b.id) + '&status=eq.scheduled', { method: 'PATCH', prefer: 'return=representation', body: { status: 'draft', scheduled_at: null, updated_at: new Date().toISOString() } });
      return r.ok && r.data && r.data[0] ? res.status(200).json({ ok: true, campaign: r.data[0] }) : fail(409, 'not_scheduled');
    }

    if (action === 'delete') {
      if (!UUID.test(String(b.id))) return fail(400, 'bad_id');
      const r = await E.sb('/rest/v1/email_campaigns?id=eq.' + b.id + '&status=eq.draft', { method: 'DELETE', prefer: 'return=representation' });
      return r.ok && r.data && r.data[0] ? res.status(200).json({ ok: true }) : fail(409, 'not_a_draft');
    }

    return fail(400, 'unknown_action');
  } catch (e) {
    return fail(500, 'failed');
  }
};
