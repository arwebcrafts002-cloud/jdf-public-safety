/**
 * Voices and media: testimonials (staff and public read), upload links, the campaign video and ambassador photos.
 * Files live in the public Storage bucket `media` (db/media.sql) and go browser -> Storage on one-time signed links
 * (api/_lib/storage.js). This file decides who may ask for a link and what gets recorded.
 *
 * Staff actions (merged into api/admin-tools.js ACTIONS; the staff check, audit log and Refuse are that file's):
 *   media.upload_url         { kind, type, size }   a signed upload link for a testimonial or campaign video or poster
 *   testimonials.list        every testimonial, published or not
 *   testimonials.save        { id?, kind, person_label, quote, video_path?, poster_path?, clear_video?, clear_poster?,
 *                              consent_confirmed?, published? }
 *   testimonials.set_published { id, published, consent_confirmed? }
 *   testimonials.reorder     { ids: [...] }         the order shown publicly
 *   testimonials.delete      { id }
 * Public: publicRows() feeds GET /api/testimonials (published AND consent confirmed, safe fields only).
 * Member: memberPhoto*() let an ambassador upload a photo to their OWN row (images, 5 MB).
 */
'use strict';
const S = require('./storage.js');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LABEL_MAX = 80, QUOTE_MAX = 400;
const oneLine = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');
const quoteText = (v) => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, ' ').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, QUOTE_MAX) : '');
const tableMissing = (e) => /PGRST205|42P01/.test(String((e && (e.code || '')) + ' ' + (e && e.message || '')));
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

// PostgREST already orders; sorting again here keeps the order right whatever sits underneath (and in the offline fake).
const bySort = (a, b) => (Number(a.sort) || 0) - (Number(b.sort) || 0) || (String(a.created_at) < String(b.created_at) ? -1 : 1);
const COLS = 'id,kind,person_label,quote,video_url,poster_url,sort,published,consent_confirmed,created_at,updated_at';
const STAFF_UPLOADS = ['testimonial_video', 'testimonial_poster', 'campaign_video', 'campaign_poster'];

/** What stops a testimonial going public: [] when nothing does. */
function publishProblems(r) {
  const p = [];
  if (!r.consent_confirmed) p.push('consent');
  if (!oneLine(r.person_label || '', LABEL_MAX)) p.push('person_label');
  if (r.kind === 'video' && !r.video_url) p.push('video');
  if (r.kind === 'quote' && !quoteText(r.quote || '')) p.push('quote');
  return p;
}

/** The only fields the public endpoint ever returns. */
const publicView = (r) => ({ id: r.id, kind: r.kind, person_label: r.person_label, quote: r.quote || '', video_url: r.kind === 'video' ? (r.video_url || null) : null, poster_url: r.poster_url || null });

/** Published rows only, in order. A row that somehow lacks consent or its content is left out too. */
async function publicRows(db) {
  let rows;
  try { rows = (await db.rest('testimonials?select=' + COLS + '&published=eq.true&consent_confirmed=eq.true&order=sort.asc,created_at.asc&limit=50')) || []; }
  catch (e) { if (tableMissing(e)) return []; throw e; }
  return rows.slice().sort(bySort).filter((r) => r.published && publishProblems(r).length === 0).map(publicView);
}

/** The media columns of a campaign update, from { video_path, poster_path, clear_video, clear_poster }. */
async function campaignPatch(ctx, b, c, Refuse) {
  const out = {}, st = S.forCtx(ctx), old = [];
  const one = async (kind, pathKey, clearKey, col) => {
    if (b[pathKey]) {
      try { out[col] = await st.confirm(kind, String(b[pathKey])); } catch (e) { throw storageRefuse(e, Refuse); }
    } else if (b[clearKey] === true) out[col] = null;
    if (has(out, col) && c[col] && c[col] !== out[col]) old.push(c[col]);
  };
  await one('campaign_video', 'video_path', 'clear_video', 'video_url');
  await one('campaign_poster', 'poster_path', 'clear_poster', 'poster_url');
  out._old = old;
  return out;
}

function storageRefuse(e, Refuse) {
  if (e instanceof S.StorageError) return new Refuse(e.status === 404 ? 409 : e.status, e.code === 'storage_failed' && e.status === 404 ? 'bucket_missing' : e.code);
  return e;
}

/** Best effort: delete files we hosted that a record no longer uses. A leftover file is harmless (nothing links to it). */
async function dropOld(ctx, urls) {
  try {
    const st = S.forCtx(ctx);
    await st.remove((urls || []).map((u) => st.pathOfUrl(u)).filter(Boolean));
  } catch (e) { /* ignored */ }
}

function adminActions(h) {
  const { Refuse, audit } = h;
  const refuse = (e) => { throw storageRefuse(e, Refuse); };

  async function uploadUrl(ctx, b) {
    const kind = String(b.kind || '');
    if (!STAFF_UPLOADS.includes(kind)) throw new Refuse(400, 'bad_kind');
    const bad = S.checkFile(kind, b.type, b.size);
    if (bad) throw new Refuse(422, bad, { max_bytes: S.KINDS[kind].max });
    try {
      const st = S.forCtx(ctx), path = S.newPath(kind, String(b.type).toLowerCase());
      return { path, upload_url: await st.signedUpload(path), public_url: st.publicUrl(path), max_bytes: S.KINDS[kind].max };
    } catch (e) { refuse(e); }
  }

  async function load(ctx, id) {
    if (!UUID.test(String(id || ''))) throw new Refuse(400, 'bad_id');
    const r = ((await ctx.db.rest('testimonials?select=' + COLS + '&id=eq.' + id + '&limit=1')) || [])[0];
    if (!r) throw new Refuse(404, 'not_found');
    return r;
  }
  const view = (r) => Object.assign({}, r, { problems: publishProblems(r) });

  async function list(ctx) {
    let rows;
    try { rows = (await ctx.db.rest('testimonials?select=' + COLS + '&order=sort.asc,created_at.asc&limit=200')) || []; }
    catch (e) { if (tableMissing(e)) return { rows: [], table_missing: true }; throw e; }
    return { rows: rows.slice().sort(bySort).map(view) };
  }

  // Fields -> a row patch. Throws Refuse 422 invalid_fields naming what is wrong.
  async function patchOf(ctx, b, row) {
    const patch = {}, bad = [], st = S.forCtx(ctx), old = [];
    if (!row) {
      if (b.kind !== 'video' && b.kind !== 'quote') bad.push('kind'); else patch.kind = b.kind;
    }
    if (!row || has(b, 'person_label')) { const l = oneLine(b.person_label, LABEL_MAX); if (l.length < 2) bad.push('person_label'); else patch.person_label = l; }
    if (has(b, 'quote')) patch.quote = quoteText(b.quote) || null;
    if (b.video_path) { try { patch.video_url = await st.confirm('testimonial_video', String(b.video_path)); } catch (e) { refuse(e); } }
    else if (b.clear_video === true) patch.video_url = null;
    if (b.poster_path) { try { patch.poster_url = await st.confirm('testimonial_poster', String(b.poster_path)); } catch (e) { refuse(e); } }
    else if (b.clear_poster === true) patch.poster_url = null;
    if (row) ['video_url', 'poster_url'].forEach((k) => { if (has(patch, k) && row[k] && row[k] !== patch[k]) old.push(row[k]); });
    if (bad.length) throw new Refuse(422, 'invalid_fields', { fields: bad });
    if (has(b, 'consent_confirmed')) patch.consent_confirmed = b.consent_confirmed === true;
    if (has(b, 'published')) patch.published = b.published === true;
    const next = Object.assign({}, row || { published: false, consent_confirmed: false, quote: null, video_url: null, poster_url: null }, patch);
    if (next.kind === 'quote' && !row) patch.video_url = null;
    // No consent: never public, whatever else was asked.
    if (!next.consent_confirmed) { if (next.published) patch.published = false; next.published = false; }
    if (next.published) {
      const problems = publishProblems(next);
      if (problems.length) throw new Refuse(422, 'cannot_publish', { problems });
    }
    return { patch, next, old };
  }

  async function save(ctx, b) {
    const row = b.id ? await load(ctx, b.id) : null;
    const x = await patchOf(ctx, b, row);
    const now = ctx.now().toISOString();
    let saved;
    if (row) {
      const changed = Object.keys(x.patch).filter((k) => JSON.stringify(x.patch[k]) !== JSON.stringify(row[k] === undefined ? null : row[k]));
      if (!changed.length) return { unchanged: true, row: view(row) };
      const body = Object.assign({}, x.patch, { updated_at: now });
      saved = (await ctx.db.rest('testimonials?id=eq.' + row.id, { method: 'PATCH', prefer: 'return=representation', body }))[0] || Object.assign({}, row, body);
      // The audit says which fields changed, never the quote itself.
      await audit(ctx, 'testimonials.edit', 'testimonials', row.id, { fields: changed });
    } else {
      const top = ((await ctx.db.rest('testimonials?select=sort&order=sort.desc&limit=500')) || []).reduce((m, r) => Math.max(m, Number(r.sort) || 0), 0);
      const body = Object.assign({ sort: top + 10, published: false, consent_confirmed: false, created_by: ctx.staff.id }, x.patch);
      saved = (await ctx.db.rest('testimonials?select=' + COLS, { method: 'POST', prefer: 'return=representation', body }))[0];
      await audit(ctx, 'testimonials.add', 'testimonials', saved.id, { kind: saved.kind, published: !!saved.published });
    }
    await dropOld(ctx, x.old);
    return { row: view(saved) };
  }

  async function setPublished(ctx, b) {
    const row = await load(ctx, b.id);
    const patch = { published: b.published === true };
    if (has(b, 'consent_confirmed')) patch.consent_confirmed = b.consent_confirmed === true;
    if (patch.consent_confirmed === false) patch.published = false;   // taking consent away takes it down
    const next = Object.assign({}, row, patch);
    if (patch.published && !next.consent_confirmed) throw new Refuse(422, 'cannot_publish', { problems: ['consent'] });
    if (patch.published) { const problems = publishProblems(next); if (problems.length) throw new Refuse(422, 'cannot_publish', { problems }); }
    if (patch.published === row.published && (patch.consent_confirmed === undefined || patch.consent_confirmed === row.consent_confirmed)) return { unchanged: true, row: view(row) };
    patch.updated_at = ctx.now().toISOString();
    const saved = (await ctx.db.rest('testimonials?id=eq.' + row.id, { method: 'PATCH', prefer: 'return=representation', body: patch }))[0] || Object.assign({}, row, patch);
    await audit(ctx, saved.published ? 'testimonials.publish' : 'testimonials.unpublish', 'testimonials', row.id, { consent_confirmed: !!saved.consent_confirmed });
    return { row: view(saved) };
  }

  async function reorder(ctx, b) {
    const ids = Array.isArray(b.ids) ? b.ids.map(String) : [];
    if (!ids.length || ids.length > 200 || ids.some((i) => !UUID.test(i)) || new Set(ids).size !== ids.length) throw new Refuse(400, 'bad_request');
    const now = ctx.now().toISOString();
    for (let i = 0; i < ids.length; i++) await ctx.db.rest('testimonials?id=eq.' + ids[i], { method: 'PATCH', prefer: 'return=minimal', body: { sort: (i + 1) * 10, updated_at: now } });
    await audit(ctx, 'testimonials.reorder', 'testimonials', null, { count: ids.length });
    return {};
  }

  async function del(ctx, b) {
    const row = await load(ctx, b.id);
    await ctx.db.rest('testimonials?id=eq.' + row.id, { method: 'DELETE', prefer: 'return=minimal' });
    await audit(ctx, 'testimonials.delete', 'testimonials', row.id, { kind: row.kind });
    await dropOld(ctx, [row.video_url, row.poster_url]);
    return {};
  }

  return { 'media.upload_url': uploadUrl, 'testimonials.list': list, 'testimonials.save': save, 'testimonials.set_published': setPublished, 'testimonials.reorder': reorder, 'testimonials.delete': del };
}

/* ------------------------------------------------------------------ ambassador photos (members) */
// `have` is the member's own ambassador row (api/_lib/ambassadors.js mine()); the Bad class is that file's.
async function memberPhotoUrl(ctx, have, body, Bad) {
  if (!have) throw new Bad(404, 'not_found');
  if (have.status === 'rejected') throw new Bad(409, 'rejected');
  const bad = S.checkFile('ambassador_photo', body.type, body.size);
  if (bad) throw new Bad(422, bad, { max_bytes: S.KINDS.ambassador_photo.max });
  try {
    const st = S.forCtx(ctx), path = S.newPath('ambassador_photo', String(body.type).toLowerCase(), have.id);
    return { path, upload_url: await st.signedUpload(path), public_url: st.publicUrl(path), max_bytes: S.KINDS.ambassador_photo.max };
  } catch (e) { if (e instanceof S.StorageError) throw new Bad(e.status === 404 ? 503 : e.status, e.code); throw e; }
}

/** After the browser's upload: check the file is there, in this member's own folder, and record its public URL. */
async function memberPhotoSave(ctx, have, body, Bad) {
  if (!have) throw new Bad(404, 'not_found');
  if (have.status === 'rejected') throw new Bad(409, 'rejected');
  const st = S.forCtx(ctx);
  let url;
  try { url = await st.confirm('ambassador_photo', String(body.path || ''), have.id); }
  catch (e) { if (e instanceof S.StorageError) throw new Bad(e.status === 404 ? 503 : e.status, e.code); throw e; }
  const rows = await ctx.db.rest('ambassadors?id=eq.' + have.id, { method: 'PATCH', prefer: 'return=representation', body: { photo_url: url, updated_at: ctx.now().toISOString() } });
  await dropOld(ctx, have.photo_url && have.photo_url !== url ? [have.photo_url] : []);
  return { photo_url: url, row: (rows && rows[0]) || Object.assign({}, have, { photo_url: url }) };
}

module.exports = { UUID, COLS, publishProblems, publicView, publicRows, campaignPatch, dropOld, adminActions, memberPhotoUrl, memberPhotoSave, tableMissing };
