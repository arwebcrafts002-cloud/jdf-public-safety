/* ============================================================
   JDF STAFF APP: Testimonials (admin.html#testimonials), and the shared upload helper for the Campaign settings video.
   Add a video (30 seconds) or a written quote, upload the file and a poster picture, order them, and publish. A testimonial
   goes public only when staff tick that the person agreed to be shown. Registered into js/staff-app.js.
   Files go straight from the browser to Supabase Storage on a one-time signed link made by /api/admin-tools (media.upload_url);
   the server then checks the file arrived and records its public address when the testimonial is saved.
   Talks to /api/admin-tools (testimonials.*, media.upload_url), which re-checks staff on every call and audits every change.
   ============================================================ */
(function () {
  'use strict';
  if (typeof window === 'undefined' || !window.JDFStaff) return;
  var S = window.JDFStaff, u = S.u, html = u.html, raw = u.raw, put = u.put, $ = u.$;
  var MB = 1024 * 1024;
  var MAX = { video: 50 * MB, image: 8 * MB };
  var VIDEO_TYPES = ['video/mp4', 'video/quicktime'], IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
  var ERR = {
    bad_type: 'That file type is not allowed. Videos: MP4 or MOV. Pictures: JPG, PNG or WebP.', too_big: 'That file is too big (50 MB for a video, 8 MB for a picture).', empty: 'That file is empty.',
    upload_missing: 'The file did not finish uploading. Choose it again.', upload_failed: 'The upload did not finish. Check the connection and try again.', bad_path: 'That upload is not valid. Choose the file again.',
    bad_file: 'The uploaded file is not what was expected. Choose it again.', storage_failed: 'File storage did not answer. Try again in a minute.', bucket_missing: 'File storage is not set up yet (db/media.sql).',
    table_missing: 'The testimonials table is not in the database yet (db/media.sql).', column_missing: 'The database needs db/media.sql applied.',
    consent: 'Confirm the person agreed to be shown first.', cannot_publish: 'This testimonial is not ready to publish.', invalid_fields: 'Some fields need attention.', decode: 'That picture could not be read.',
  };
  var PROBLEM = { consent: 'tick that the person agreed to be shown', person_label: 'add how the person is shown', video: 'upload the video', quote: 'write the quote' };
  var FIELD = { kind: 'type', person_label: 'name as shown (2 to 80 characters)' };
  function errText(e) {
    var info = (e && e.info) || {};
    if (e && e.code === 'invalid_fields' && info.fields) return 'Check the ' + info.fields.map(function (f) { return FIELD[f] || f; }).join(', ') + '.';
    if (e && e.code === 'cannot_publish' && info.problems) return 'Not ready to publish: ' + info.problems.map(function (p) { return PROBLEM[p] || p; }).join(', ') + '.';
    return ERR[e && e.code] || S.errText(e);
  }
  var fail = function (code) { return Object.assign(new Error(code), { code: code }); };
  var size = function (n) { return n >= MB ? (n / MB).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB'; };

  /* ---------- upload helpers (shared with js/admin-ambassadors.js through S.media) ---------- */
  // A picture redrawn as a JPEG of at most `max` px on its longest side. This also drops camera data such as GPS location.
  function shrink(file, max) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () {
        var s = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight, 1));
        var c = document.createElement('canvas'); c.width = Math.max(1, Math.round(img.naturalWidth * s)); c.height = Math.max(1, Math.round(img.naturalHeight * s));
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        c.toBlob(function (b) { if (b) resolve(b); else reject(fail('decode')); }, 'image/jpeg', 0.86);
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(fail('decode')); };
      img.src = url;
    });
  }
  // Send a file to a signed upload link (the form Supabase's own client sends). Reports progress 0 to 1. Never overwrites.
  function putFile(url, blob, name, onProgress) {
    if (S.demo) { if (onProgress) onProgress(1); return Promise.resolve(); }
    return new Promise(function (resolve, reject) {
      var fd = new FormData(), x = new XMLHttpRequest(), key = (window.JDF_CONFIG || {}).SUPABASE_ANON_KEY;
      fd.append('cacheControl', '3600'); fd.append('', blob, name);
      x.open('PUT', url);
      x.setRequestHeader('x-upsert', 'false');
      if (key) x.setRequestHeader('apikey', key);
      x.upload.onprogress = function (e) { if (onProgress && e.lengthComputable) onProgress(e.loaded / e.total); };
      x.onload = function () { if (x.status >= 200 && x.status < 300) resolve(); else reject(fail('upload_failed')); };
      x.onerror = x.onabort = function () { reject(fail('upload_failed')); };
      x.send(fd);
    });
  }
  /**
   * Upload one picked file. kind: testimonial_video, testimonial_poster, campaign_video or campaign_poster.
   * Pictures are redrawn as a JPEG of at most 1600 px first. Resolves { path, preview }.
   */
  function upload(kind, file, onProgress) {
    var isVideo = /video$/.test(kind), allowed = isVideo ? VIDEO_TYPES : IMAGE_TYPES;
    var type = String(file.type || '').toLowerCase();
    if (!type && isVideo && /\.mov$/i.test(file.name)) type = 'video/quicktime';
    if (!type && isVideo && /\.mp4$/i.test(file.name)) type = 'video/mp4';
    if (allowed.indexOf(type) < 0) return Promise.reject(fail('bad_type'));
    if (!(file.size > 0)) return Promise.reject(fail('empty'));
    if (file.size > (isVideo ? MAX.video : MAX.image)) return Promise.reject(fail('too_big'));
    var prep = isVideo ? Promise.resolve(file) : shrink(file, 1600);
    return prep.then(function (blob) {
      var t = isVideo ? type : 'image/jpeg';
      return S.call('media.upload_url', { kind: kind, type: t, size: blob.size }).then(function (r) {
        return putFile(r.upload_url, blob, isVideo ? 'video' : 'poster.jpg', onProgress).then(function () { return { path: r.path, preview: r.public_url }; });
      });
    });
  }
  S.media = { upload: upload, errText: errText, size: size };

  /* ---------- the screen ---------- */
  S.register('testimonials', function (ctx) { screen(ctx.el); });

  function screen(el) {
    var rows = [], editing = null, form = null;   // form: the working copy while the editor is open
    put(el, html`
      <div class="head"><div><h1>Testimonials</h1><p class="sub" id="t-sub">Videos and quotes from rabbis, business owners and neighbors, shown as "Community voices" on the home page and the year-end page</p></div>
        <div class="actions"><button type="button" class="btn primary" id="t-add">Add a testimonial</button></div></div>
      <div id="t-notice"></div>
      <div id="t-edit"></div>
      <div id="t-list"></div>
      <p class="small muted" style="margin-top:10px;">Nothing shows on the website until you tick that the person agreed to be shown and turn on Show on the website. With none shown, the Community voices section does not appear at all. Videos: MP4 or MOV, 50 MB at most (about 30 seconds from a phone is fine). Write the name as the person wants it shown, for example "Rabbi, local synagogue" or just a first name. Every change is recorded in the audit log.</p>`);

    function status(r) {
      if (r.published) return u.pill('On the website', 'ok');
      return u.pill(r.consent_confirmed ? 'Not shown' : 'Needs consent', r.consent_confirmed ? 'muted' : 'wait');
    }
    function card(r, i) {
      var snippet = r.quote ? (r.quote.length > 140 ? r.quote.slice(0, 140) + '…' : r.quote) : '';
      return html`<div class="panel" data-id="${r.id}" style="margin-bottom:10px;"><div class="panel-b" style="display:flex;gap:14px;align-items:flex-start;flex-wrap:wrap;">
        ${r.poster_url ? html`<img src="${r.poster_url}" alt="" width="64" height="88" style="object-fit:cover;border-radius:6px;background:#0b1329;" loading="lazy" referrerpolicy="no-referrer">` : ''}
        <div style="flex:1 1 220px;min-width:0;"><b>${r.person_label}</b> ${status(r)} ${u.pill(r.kind === 'video' ? 'Video' : 'Quote', 'muted')}
          ${snippet ? html`<div class="sub">${snippet}</div>` : ''}
          ${r.kind === 'video' ? html`<div class="sub">${r.video_url ? html`<a href="${r.video_url}" target="_blank" rel="noopener">Watch the video</a>` : 'No video uploaded yet'}</div>` : ''}</div>
        <div class="nowrap">
          <button type="button" class="btn sm" data-act="up" aria-label="Move up"${i === 0 ? raw(' disabled') : ''}>Up</button>
          <button type="button" class="btn sm" data-act="down" aria-label="Move down"${i === rows.length - 1 ? raw(' disabled') : ''}>Down</button>
          <button type="button" class="btn sm${r.published ? '' : ' primary'}" data-act="${r.published ? 'unpublish' : 'publish'}">${r.published ? 'Take down' : 'Publish'}</button>
          <button type="button" class="link" data-act="edit">Edit</button>
          <button type="button" class="link bad" data-act="ask-delete">Delete</button></div>
      </div></div>`;
    }
    function draw() {
      put($('#t-list'), rows.length ? rows.map(card) : html`<p class="empty">No testimonials yet. Choose Add a testimonial.</p>`);
    }
    function load() {
      S.call('testimonials.list').then(function (r) {
        rows = r.rows || [];
        put($('#t-notice'), r.table_missing ? html`<div class="notice">The testimonials table is not in the database yet (db/media.sql). Apply it, then reload this page.</div>` : '');
        draw();
      }, function (e) { put($('#t-list'), html`<p class="empty">${errText(e)}</p>`); });
    }

    /* ----- the editor ----- */
    function openEditor(r) {
      editing = r || null;
      form = r ? { kind: r.kind, video_path: '', poster_path: '', clear_video: false, clear_poster: false, video_url: r.video_url, poster_url: r.poster_url } : { kind: 'video', video_path: '', poster_path: '', clear_video: false, clear_poster: false, video_url: null, poster_url: null };
      var k = form.kind;
      put($('#t-edit'), html`<section class="panel" style="margin-bottom:14px;"><h2>${r ? 'Edit testimonial' : 'Add a testimonial'}</h2><div class="panel-b">
        <form id="t-form" class="form-grid" autocomplete="off" novalidate style="padding:0;">
          <label class="f">Type<select name="kind"${r ? raw(' disabled') : ''}><option value="video"${k === 'video' ? raw(' selected') : ''}>Video</option><option value="quote"${k === 'quote' ? raw(' selected') : ''}>Written quote</option></select></label>
          <label class="f">Shown as (80 characters at most)<input name="person_label" maxlength="80" required value="${r ? r.person_label : ''}" placeholder="Rabbi, local synagogue"></label>
          <label class="f full"><span id="t-quote-l">${k === 'video' ? 'Short line under the video (optional)' : 'The quote'} (400 characters at most)</span><textarea name="quote" rows="3" maxlength="400">${r && r.quote ? r.quote : ''}</textarea></label>
          <div class="f full" id="t-video-box"${k === 'video' ? '' : raw(' hidden')}>
            <label for="t-video">Video file (MP4 or MOV, 50 MB at most)</label><input id="t-video" type="file" accept="video/mp4,video/quicktime,.mp4,.mov">
            <span class="small muted" id="t-video-s">${r && r.video_url ? 'A video is uploaded. Choose a file to replace it.' : 'No video yet.'}</span></div>
          <div class="f full"><label for="t-poster">Poster picture (the still shown before play; JPG, PNG or WebP)</label><input id="t-poster" type="file" accept="image/jpeg,image/png,image/webp">
            <span class="small muted" id="t-poster-s">${r && r.poster_url ? 'A picture is uploaded. Choose a file to replace it.' : 'Optional, but it looks much better with one.'}</span></div>
          <label class="full"><input type="checkbox" name="consent_confirmed"${r && r.consent_confirmed ? raw(' checked') : ''}> This person agreed to be shown on the website (their own words or video, with their permission)</label>
          <label class="full"><input type="checkbox" name="published"${r && r.published ? raw(' checked') : ''}> Show on the website</label>
          <div class="full"><button class="btn primary" type="submit" id="t-save">Save</button> <button type="button" class="link" id="t-cancel">Cancel</button> <span id="t-msg" class="small" role="status" aria-live="polite"></span></div>
        </form></div></section>`);
      var f = $('#t-form'), msg = $('#t-msg'), save = $('#t-save'), pending = 0;
      f.elements.kind.addEventListener('change', function () {
        form.kind = f.elements.kind.value;
        $('#t-video-box').hidden = form.kind !== 'video';
        $('#t-quote-l').textContent = (form.kind === 'video' ? 'Short line under the video (optional)' : 'The quote') + ' (400 characters at most)';
      });
      function pick(inputId, statusId, kind, key) {
        $(inputId).addEventListener('change', function (ev) {
          var file = ev.target.files && ev.target.files[0];
          if (!file) return;
          var st = $(statusId); pending++; save.disabled = true; st.textContent = 'Uploading…';
          S.media.upload(kind, file, function (p) { st.textContent = 'Uploading… ' + Math.round(p * 100) + '%'; }).then(function (r2) {
            form[key] = r2.path; st.textContent = 'Uploaded ' + file.name + ' (' + size(file.size) + '). Save to keep it.';
          }, function (e) { ev.target.value = ''; st.textContent = errText(e); }).then(function () { pending--; if (!pending) save.disabled = false; });
        });
      }
      pick('#t-video', '#t-video-s', 'testimonial_video', 'video_path');
      pick('#t-poster', '#t-poster-s', 'testimonial_poster', 'poster_path');
      $('#t-cancel').addEventListener('click', function () { put($('#t-edit'), ''); editing = null; });
      f.addEventListener('submit', function (ev) {
        ev.preventDefault();
        var e = f.elements, body = { kind: form.kind, person_label: e.person_label.value, quote: e.quote.value, consent_confirmed: e.consent_confirmed.checked, published: e.published.checked && e.consent_confirmed.checked };
        if (editing) body.id = editing.id;
        if (form.video_path) body.video_path = form.video_path;
        if (form.poster_path) body.poster_path = form.poster_path;
        if (e.published.checked && !e.consent_confirmed.checked) { msg.textContent = ERR.consent; return; }
        save.disabled = true; msg.textContent = 'Saving…';
        S.call('testimonials.save', body).then(function (r2) {
          S.toast(r2.unchanged ? 'Nothing changed.' : 'Saved.' + (r2.row && r2.row.published ? ' It is on the website within about a minute.' : ''));
          put($('#t-edit'), ''); editing = null; load();
        }, function (err) { save.disabled = false; msg.textContent = errText(err); });
      });
      f.scrollIntoView({ block: 'center' });
    }

    function act(id, a, btn) {
      var i = rows.findIndex(function (r) { return r.id === id; });
      if (i < 0) return;
      if (a === 'edit') return openEditor(rows[i]);
      if (a === 'up' || a === 'down') {
        var j = a === 'up' ? i - 1 : i + 1;
        if (j < 0 || j >= rows.length) return;
        var t = rows[i]; rows[i] = rows[j]; rows[j] = t; draw();
        return S.call('testimonials.reorder', { ids: rows.map(function (r) { return r.id; }) }).then(function () { S.toast('Order saved.'); }, function (e) { S.toast(errText(e), true); load(); });
      }
      if (a === 'publish' || a === 'unpublish') {
        var r = rows[i];
        if (a === 'publish' && !r.consent_confirmed) {
          if (!window.confirm('Has ' + r.person_label + ' agreed to be shown on the website? Choose OK only if you have their permission.')) return;
        }
        btn.disabled = true;
        return S.call('testimonials.set_published', { id: id, published: a === 'publish', consent_confirmed: a === 'publish' ? true : r.consent_confirmed }).then(function () {
          S.toast(a === 'publish' ? 'Published. It shows within about a minute.' : 'Taken down. It disappears within about a minute.'); load();
        }, function (e) { S.toast(errText(e), true); load(); });
      }
      if (a === 'ask-delete') {
        var cell = btn.closest('.panel-b');
        put(cell, html`<span class="small">Delete the testimonial from ${rows[i].person_label}? Its files are removed too.</span> <button type="button" class="btn sm danger" data-act="delete">Yes, delete</button> <button type="button" class="link" data-act="keep">Keep</button>`);
        return;
      }
      if (a === 'keep') return draw();
      if (a === 'delete') {
        btn.disabled = true;
        S.call('testimonials.delete', { id: id }).then(function () { S.toast('Deleted.'); load(); }, function (e) { S.toast(errText(e), true); load(); });
      }
    }
    $('#t-list').addEventListener('click', function (ev) {
      var b = ev.target.closest('button[data-act]'), p = b && b.closest('[data-id]');
      if (b && p) act(p.getAttribute('data-id'), b.getAttribute('data-act'), b);
    });
    $('#t-add').addEventListener('click', function () { openEditor(null); });
    load();
  }
})();
