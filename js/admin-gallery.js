/* ============================================================
   JDF STAFF APP: Photos and press (admin.html#gallery, #gallery/press). Registered into js/staff-app.js.
   Talks only to /api/admin-gallery, which re-checks on every call that the signed-in person is approved staff.

   Photos: drag and drop (or choose) many at once. Each file is checked (JPG, PNG or WebP, up to 8 MB), then
   redrawn in the browser as a JPEG of at most 2,000 px on its longest side plus an 800 px thumbnail. Redrawing
   also drops the camera data in the file, including GPS location. Both go straight to Supabase Storage through
   one-time signed upload links; the server then checks they arrived and adds them UNPUBLISHED.
   A photo can go public only when staff tick "I have permission to publish everyone in this photo" and give it
   alt text. Unticking takes it down at once. Order is the order on the public page (drag, or the arrow buttons).
   Press: headline, outlet, link, date, optional thumbnail, shown or not.
   ============================================================ */
(function () {
  'use strict';

  var ALBUMS = [['patrol', 'Patrol'], ['training', 'Training'], ['community', 'Community'], ['events', 'Events']];
  var MAX_PICK_BYTES = 8 * 1024 * 1024;   // per file staff pick
  var PICK_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
  var PICK_EXT = /\.(jpe?g|png|webp)$/i;
  var MAX_EDGE = 2000, THUMB_EDGE = 800, PRESS_EDGE = 800;
  var QUALITY = 0.86, THUMB_QUALITY = 0.8;
  var BATCH = 10;                          // photos per round trip (the server takes up to 20)
  var PARALLEL = 3;                        // uploads at once
  var ORDER_SAVE_MS = 700;
  var CONSENT_TEXT = 'I have permission to publish everyone in this photo';

  /* ---------- pure helpers (also loaded by the offline tests) ---------- */
  // The size to draw at: the longest side at most `max`, never enlarged.
  function fitSize(w, h, max) {
    w = Math.max(1, Math.round(Number(w) || 1)); h = Math.max(1, Math.round(Number(h) || 1));
    var s = Math.min(1, max / Math.max(w, h));
    return { width: Math.max(1, Math.round(w * s)), height: Math.max(1, Math.round(h * s)) };
  }
  // Why a picked file cannot be used: '' when it can. f: { name, type, size }.
  function checkPick(f) {
    if (!f) return 'type';
    var typeOk = PICK_TYPES.indexOf(String(f.type || '').toLowerCase()) >= 0 || (!f.type && PICK_EXT.test(String(f.name || '')));
    if (!typeOk) return 'type';
    if (!(f.size > 0)) return 'empty';
    if (f.size > MAX_PICK_BYTES) return 'size';
    return '';
  }
  var PICK_TEXT = { type: 'Not a JPG, PNG or WebP photo', size: 'Larger than 8 MB', empty: 'The file is empty' };
  function splitPicks(files) {
    var ok = [], bad = [];
    (files || []).forEach(function (f) { var why = checkPick(f); if (why) bad.push({ file: f, reason: why }); else ok.push(f); });
    return { ok: ok, bad: bad };
  }
  // The order after moving `id` by `delta` places (clamped at both ends).
  function moveBy(ids, id, delta) {
    var a = ids.slice(), i = a.indexOf(id);
    if (i < 0) return a;
    var j = Math.max(0, Math.min(a.length - 1, i + delta));
    a.splice(i, 1); a.splice(j, 0, id);
    return a;
  }
  // The order after dropping `id` just before (or after) `target`.
  function moveTo(ids, id, target, after) {
    if (id === target) return ids.slice();
    var a = ids.filter(function (x) { return x !== id; }), j = a.indexOf(target);
    if (j < 0) return ids.slice();
    a.splice(after ? j + 1 : j, 0, id);
    return a;
  }
  // What is missing before a photo can be public, in staff words.
  function whyNot(row) {
    var out = [];
    if (!row.consent_confirmed) out.push('tick the permission box');
    if (!String(row.alt || '').trim()) out.push('add alt text');
    return out.length ? 'Before it can be published: ' + out.join(' and ') + '.' : '';
  }
  function statusOf(row) {
    if (row.published) return ['Public', 'ok'];
    if (!row.consent_confirmed) return ['Needs permission', 'wait'];
    if (!String(row.alt || '').trim()) return ['Needs alt text', 'wait'];
    return ['Not public', 'muted'];
  }
  function filterRows(rows, f) {
    f = f || {};
    return rows.filter(function (r) {
      if (f.album && f.album !== 'all' && r.album !== f.album) return false;
      if (f.show === 'public') return !!r.published;
      if (f.show === 'hidden') return !r.published;
      if (f.show === 'consent') return !r.consent_confirmed;
      return true;
    });
  }
  function bulkText(r, on) {
    var n = function (x) { return x + (x === 1 ? ' photo' : ' photos'); };
    var t = (on ? 'Published ' : 'Took down ') + n(r.changed) + '.';
    if (r.skipped && r.skipped.length) t += ' ' + n(r.skipped.length) + ' not published: tick the permission box and add alt text first.';
    return t;
  }

  var util = { ALBUMS: ALBUMS, MAX_PICK_BYTES: MAX_PICK_BYTES, MAX_EDGE: MAX_EDGE, THUMB_EDGE: THUMB_EDGE, CONSENT_TEXT: CONSENT_TEXT,
    fitSize: fitSize, checkPick: checkPick, splitPicks: splitPicks, moveBy: moveBy, moveTo: moveTo, whyNot: whyNot, statusOf: statusOf, filterRows: filterRows, bulkText: bulkText };
  if (typeof module === 'object' && module.exports) { module.exports = util; return; }
  if (typeof window === 'undefined' || !window.JDFStaff) return;

  var S = window.JDFStaff, u = S.u, html = u.html, raw = u.raw, put = u.put, $ = u.$, $$ = u.$$;

  function ensureCss() {
    if (document.getElementById('ag-css')) return;
    var l = document.createElement('link');
    l.id = 'ag-css'; l.rel = 'stylesheet'; l.href = 'css/gallery.css?v=1';
    document.head.appendChild(l);
  }
  var api = function (action, params) { return S.post('/api/admin-gallery', Object.assign({}, params || {}, { action: action })); };

  var ERR = {
    needs_consent: 'Tick "' + CONSENT_TEXT + '" first.', needs_alt: 'Add alt text first: a short description of the photo for people who cannot see it.',
    looks_like_address: 'That text looks like a street address. Never post a training or home address; use a neighborhood name instead.',
    too_big: 'A file is larger than 8 MB.', bad_type: 'Only JPG, PNG and WebP photos can be added.', too_many: 'Too many photos in one go. Try fewer at a time.',
    upload_missing: 'A photo did not finish uploading. Try that one again.', upload_failed: 'A photo could not be uploaded. Check the connection and try again.',
    bucket_missing: 'Photo storage is not set up yet (the "gallery" bucket in db/gallery.sql).', no_files: 'Choose at least one photo.', no_photos: 'Select at least one photo first.',
    bad_path: 'That upload is not valid. Try again.', storage_failed: 'Photo storage did not answer. Try again in a minute.', decode: 'This file could not be read as a photo.',
  };
  var FIELD = { caption: 'caption', alt: 'alt text', album: 'album', taken_on: 'date taken (not in the future)', headline: 'headline', outlet: 'outlet',
    url: 'link (it must start with https:// or http://)', published_on: 'date published (not in the future)', thumbnail: 'thumbnail' };
  function errText(e) {
    var code = e && e.code;
    if (code === 'invalid' && e.info && e.info.fields) return 'Check the ' + e.info.fields.map(function (f) { return FIELD[f] || f; }).join(', ') + '.';
    if (code === 'table_missing') return 'The photo tables are not set up yet (db/gallery.sql).';
    return ERR[code] || S.errText(e);
  }
  function err(code) { return Object.assign(new Error(code), { code: code }); }

  /* ---------- image work in the browser ---------- */
  function decode(file) {
    if (window.createImageBitmap) {
      return createImageBitmap(file, { imageOrientation: 'from-image' }).catch(function () { return viaImg(file); });
    }
    return viaImg(file);
  }
  function viaImg(file) {
    return new Promise(function (ok, no) {
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () { URL.revokeObjectURL(url); ok(img); };
      img.onerror = function () { URL.revokeObjectURL(url); no(err('decode')); };
      img.src = url;
    });
  }
  // A JPEG of `src` at most `edge` px on its longest side. White behind any transparency.
  function toJpeg(src, edge, quality) {
    var w = src.naturalWidth || src.width, h = src.naturalHeight || src.height, sz = fitSize(w, h, edge);
    var c = document.createElement('canvas');
    c.width = sz.width; c.height = sz.height;
    var g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, sz.width, sz.height);
    g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
    g.drawImage(src, 0, 0, sz.width, sz.height);
    return new Promise(function (ok, no) {
      c.toBlob(function (b) { if (b) ok({ blob: b, width: sz.width, height: sz.height }); else no(err('decode')); }, 'image/jpeg', quality);
    });
  }
  function prepare(file) {
    return decode(file).then(function (src) {
      return toJpeg(src, MAX_EDGE, QUALITY).then(function (full) {
        return full.blob.size <= MAX_PICK_BYTES ? full : toJpeg(src, MAX_EDGE, 0.7);
      }).then(function (full) {
        if (full.blob.size > MAX_PICK_BYTES) throw err('too_big');
        return toJpeg(src, THUMB_EDGE, THUMB_QUALITY).then(function (thumb) {
          if (src.close) src.close();
          return { full: full, thumb: thumb };
        });
      });
    });
  }
  // Send one file to a signed upload link (the same form Supabase's own client sends). Never overwrites.
  function putFile(url, blob) {
    var fd = new FormData();
    fd.append('cacheControl', '3600');
    fd.append('', blob, 'photo.jpg');
    var key = (window.JDF_CONFIG || {}).SUPABASE_ANON_KEY, h = { 'x-upsert': 'false' };
    if (key && !S.demo) h.apikey = key;
    return fetch(url, { method: 'PUT', body: fd, headers: h }).then(function (r) { if (!r.ok) throw err('upload_failed'); });
  }
  // Run fn over list, `n` at a time. Resolves with each result or { error }.
  function pool(list, n, fn) {
    var out = new Array(list.length), next = 0;
    function worker() {
      if (next >= list.length) return Promise.resolve();
      var i = next++;
      return Promise.resolve().then(function () { return fn(list[i], i); }).then(function (r) { out[i] = r; }, function (e) { out[i] = { error: e }; }).then(worker);
    }
    var ws = [];
    for (var k = 0; k < Math.min(n, list.length); k++) ws.push(worker());
    return Promise.all(ws).then(function () { return out; });
  }

  var albumOptions = function (cur) { return ALBUMS.map(function (a) { return html`<option value="${a[0]}"${a[0] === cur ? raw(' selected') : ''}>${a[1]}</option>`; }); };

  /* ================= Photos ================= */
  function photosView(ctx) {
    var el = ctx.el, rows = [], counts = null, picked = {}, orderTimer = null, busy = 0;
    var f = { album: ALBUMS.some(function (a) { return a[0] === ctx.q.album; }) ? ctx.q.album : 'all', show: ['public', 'hidden', 'consent'].indexOf(ctx.q.show) >= 0 ? ctx.q.show : 'all' };

    put(el, html`
      <div class="head"><div><h1>Photos and press</h1><p class="sub" id="ag-sub">What visitors see on the public Photos and press page. Nothing is public until you publish it.</p></div>
        <div class="actions"><a class="btn" href="gallery.html" target="_blank" rel="noopener">View the public page</a></div></div>
      ${u.tabsBar('gallery', [['', 'Photos'], ['press', 'In the news']], '')}
      <div class="notice ag-rules"><b>Before you publish a photo</b><ul>
        <li>You need permission from everyone who can be recognized in it. For children, that permission comes from a parent or guardian.</li>
        <li>No street address, house number or class venue may be readable. Training addresses are never public.</li>
        <li>Location and camera data in the file are removed automatically when it is uploaded.</li></ul></div>
      <div class="ag-up">
        <div class="ag-drop" id="ag-drop">
          <b>Drag photos here</b>
          <span class="small muted">or</span>
          <span><input type="file" id="ag-file" class="sr-only" multiple accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"><label class="btn primary" for="ag-file">Choose photos</label></span>
          <span class="small muted">JPG, PNG or WebP, up to 8 MB each. Each photo is resized to 2,000 pixels before upload and arrives unpublished.</span>
        </div>
        <div class="panel ag-batch">
          <label class="f" for="ag-b-album">Album for new photos<select id="ag-b-album">${albumOptions('community')}</select></label>
          <label class="f" for="ag-b-date">Date taken (optional, for the whole batch)<input type="date" id="ag-b-date" max="${u.laToday()}"></label>
        </div>
      </div>
      <ul class="ag-queue" id="ag-queue" role="status" aria-live="polite"></ul>
      <form class="ag-tools" id="ag-tools" autocomplete="off">
        <label class="f">Album<select name="album"><option value="all">All albums</option>${albumOptions(f.album)}</select></label>
        <label class="f">Show<select name="show">
          <option value="all">All photos</option><option value="public"${f.show === 'public' ? raw(' selected') : ''}>Public</option>
          <option value="hidden"${f.show === 'hidden' ? raw(' selected') : ''}>Not public</option><option value="consent"${f.show === 'consent' ? raw(' selected') : ''}>Needs permission</option></select></label>
        <span class="sep"></span>
        <label class="check"><input type="checkbox" id="ag-all"> Select all shown</label>
        <button type="button" class="btn" id="ag-pub" disabled>Publish selected</button>
        <button type="button" class="btn" id="ag-unpub" disabled>Unpublish selected</button>
      </form>
      <p class="small muted" style="margin:-4px 0 10px">The order here is the order on the public page. Drag a photo, or use the arrows, to move it.</p>
      <ul class="ag-grid" id="ag-grid" aria-label="Photos"></ul>`);
    // The tab bar marks the current tab by its sub-route; Photos is ''.
    var grid = $('#ag-grid'), tools = $('#ag-tools'), queue = $('#ag-queue'), drop = $('#ag-drop'), file = $('#ag-file');

    function sub() {
      if (!counts) return;
      $('#ag-sub').textContent = counts.total + (counts.total === 1 ? ' photo' : ' photos') + ' · ' + counts.published + ' public' + (counts.needs_consent ? ' · ' + counts.needs_consent + ' need permission' : '') + '. Nothing is public until you publish it.';
    }
    function recount() {
      counts = { total: rows.length, published: rows.filter(function (r) { return r.published; }).length, needs_consent: rows.filter(function (r) { return !r.consent_confirmed; }).length };
      sub();
    }
    function card(r) {
      var st = statusOf(r), why = whyNot(r), img = r.thumb_url || r.full_url;
      return html`<li class="ag-card${r.published ? ' is-pub' : ''}" data-id="${r.id}">
        <div class="ag-media" draggable="true" title="Drag to change the order">
          ${img ? html`<a href="${r.full_url || img}" target="_blank" rel="noopener" draggable="false"><img src="${img}" alt="${r.alt || 'Photo, no alt text yet'}" loading="lazy" draggable="false"></a>` : html`<div class="ag-noimg">Preview not available</div>`}
          ${u.pill(st[0], st[1])}
          <label class="ag-pick" title="Select"><input type="checkbox" data-pick${picked[r.id] ? raw(' checked') : ''}><span class="sr-only">Select this photo</span></label>
        </div>
        <form class="ag-form" data-form novalidate>
          <label class="f">Caption (shown under the photo)<input type="text" name="caption" maxlength="300" value="${r.caption || ''}"></label>
          <label class="f">Alt text (describes the photo for people who cannot see it)<input type="text" name="alt" maxlength="300" value="${r.alt || ''}"></label>
          <div class="ag-two">
            <label class="f">Album<select name="album">${albumOptions(r.album)}</select></label>
            <label class="f">Date taken<input type="date" name="taken_on" value="${r.taken_on || ''}" max="${u.laToday()}"></label>
          </div>
          <label class="check ag-consent${r.consent_confirmed ? '' : ' is-missing'}"><input type="checkbox" name="consent_confirmed"${r.consent_confirmed ? raw(' checked') : ''}> ${CONSENT_TEXT}</label>
          <p class="ag-why" data-why>${r.published ? '' : why}</p>
          <div class="ag-acts">
            <button type="submit" class="btn sm" data-save disabled>Save</button>
            ${r.published ? html`<button type="button" class="btn sm" data-unpublish>Unpublish</button>` : html`<button type="button" class="btn sm primary" data-publish>Publish</button>`}
            <button type="button" class="link bad" data-delete>Delete</button>
            <span class="ag-move"><button type="button" class="btn sm" data-move="-1" aria-label="Move earlier" title="Move earlier">&larr;</button><button type="button" class="btn sm" data-move="1" aria-label="Move later" title="Move later">&rarr;</button></span>
          </div>
        </form></li>`;
    }
    function shown() { return filterRows(rows, f); }
    function draw() {
      var list = shown();
      if (!rows.length) put(grid, html`<li class="ag-empty">No photos yet. Drag photos into the box above to add the first ones.</li>`);
      else if (!list.length) put(grid, html`<li class="ag-empty">No photos match these filters.</li>`);
      else put(grid, list.map(card));
      syncPicks();
    }
    function syncPicks() {
      var list = shown(), n = list.filter(function (r) { return picked[r.id]; }).length;
      $('#ag-pub').disabled = !n; $('#ag-unpub').disabled = !n;
      $('#ag-pub').textContent = n ? 'Publish selected (' + n + ')' : 'Publish selected';
      $('#ag-unpub').textContent = n ? 'Unpublish selected (' + n + ')' : 'Unpublish selected';
      var all = $('#ag-all'); all.checked = !!list.length && n === list.length; all.indeterminate = n > 0 && n < list.length;
    }
    function replaceRow(r) {
      rows = rows.map(function (x) { return x.id === r.id ? r : x; });
      recount();
      var li = $('li[data-id="' + r.id + '"]', grid);
      if (!li) return;
      if (filterRows([r], f).length) { var t = document.createElement('template'); put(t, card(r)); li.replaceWith(t.content.firstElementChild); }
      else li.remove();
      syncPicks();
    }
    function load() {
      put(grid, [1, 2, 3, 4, 5, 6].map(function () { return html`<li class="ag-card"><div class="ag-media"></div><div class="ag-form"><span class="skel" style="width:70%"></span><span class="skel" style="width:90%"></span><span class="skel" style="width:50%"></span></div></li>`; }));
      return api('photos.list').then(function (r) { rows = r.rows || []; recount(); draw(); }, function (e) { put(grid, html`<li class="ag-empty">${errText(e)}</li>`); });
    }

    /* ----- one card: save, publish, consent, delete, move ----- */
    function fields(form) {
      return { caption: form.caption.value, alt: form.alt.value, album: form.album.value, taken_on: form.taken_on.value, consent_confirmed: form.consent_confirmed.checked };
    }
    function saveCard(form, extra, done) {
      var id = form.closest('[data-id]').getAttribute('data-id');
      var btns = $$('button', form); btns.forEach(function (b) { b.disabled = true; });
      return api('photos.update', Object.assign({ id: id }, fields(form), extra || {})).then(function (r) {
        replaceRow(r.row);
        S.toast(done ? done(r) : 'Saved.');
      }, function (e) {
        btns.forEach(function (b) { b.disabled = false; });
        var why = $('[data-why]', form); if (why) why.textContent = errText(e);
        S.toast(errText(e), true);
        if (e.code === 'needs_consent') form.consent_confirmed.focus(); else if (e.code === 'needs_alt' || e.code === 'looks_like_address') form.alt.focus();
      });
    }
    grid.addEventListener('input', function (e) {
      var form = e.target.closest('[data-form]');
      if (form && e.target.name !== 'consent_confirmed') { var s = $('[data-save]', form); s.disabled = false; s.classList.add('primary'); }
    });
    grid.addEventListener('change', function (e) {
      if (e.target.matches('[data-pick]')) { picked[e.target.closest('[data-id]').getAttribute('data-id')] = e.target.checked; syncPicks(); return; }
      if (e.target.name !== 'consent_confirmed') { var fm = e.target.closest('[data-form]'); if (fm) { var s = $('[data-save]', fm); s.disabled = false; s.classList.add('primary'); } return; }
      // The permission box saves at once. Unticking a public photo takes it down, after a confirmation.
      var form = e.target.closest('[data-form]'), id = form.closest('[data-id]').getAttribute('data-id'), row = rows.filter(function (x) { return x.id === id; })[0];
      if (!e.target.checked && row && row.published && !window.confirm('Unticking this takes the photo off the public page now. Continue?')) { e.target.checked = true; return; }
      saveCard(form, null, function (r) { return r.unpublished ? 'Permission removed. The photo is no longer public.' : r.row.consent_confirmed ? 'Permission recorded.' : 'Permission removed.'; });
    });
    grid.addEventListener('submit', function (e) { e.preventDefault(); saveCard(e.target); });
    grid.addEventListener('click', function (e) {
      var b = e.target.closest('button');
      if (!b) return;
      var form = b.closest('[data-form]'), li = b.closest('[data-id]');
      if (!form || !li) return;
      var id = li.getAttribute('data-id');
      if (b.hasAttribute('data-publish')) {
        var fv = fields(form);
        if (!fv.consent_confirmed) { $('[data-why]', form).textContent = 'Tick the permission box first. ' + (fv.alt.trim() ? '' : 'Alt text is needed too.'); form.consent_confirmed.focus(); return; }
        if (!fv.alt.trim()) { $('[data-why]', form).textContent = 'Add alt text first: a short description of the photo.'; form.alt.focus(); return; }
        saveCard(form, { published: true }, function () { return 'Published. It is on the public page now.'; });
      } else if (b.hasAttribute('data-unpublish')) {
        saveCard(form, { published: false }, function () { return 'Unpublished. It is no longer on the public page.'; });
      } else if (b.hasAttribute('data-delete')) {
        if (!window.confirm('Delete this photo? It is removed from the site and from storage. This cannot be undone.')) return;
        b.disabled = true;
        api('photos.delete', { id: id }).then(function () {
          rows = rows.filter(function (x) { return x.id !== id; }); delete picked[id]; recount(); draw(); S.toast('Photo deleted.');
        }, function (er) { b.disabled = false; S.toast(errText(er), true); });
      } else if (b.hasAttribute('data-move')) {
        reorder(moveBy(rows.map(function (x) { return x.id; }), id, neighborDelta(id, Number(b.getAttribute('data-move')))), id, b.getAttribute('data-move'));
      }
    });
    // With a filter on, "move later" jumps past the next photo that is SHOWN, not one hidden by the filter.
    function neighborDelta(id, dir) {
      var all = rows.map(function (x) { return x.id; }), vis = shown().map(function (x) { return x.id; });
      var vi = vis.indexOf(id), target = vis[vi + dir];
      if (target === undefined) return 0;
      return all.indexOf(target) - all.indexOf(id);
    }
    function reorder(ids, focusId, dir) {
      var byId = {};
      rows.forEach(function (r) { byId[r.id] = r; });
      rows = ids.map(function (x) { return byId[x]; }).filter(Boolean);
      draw();
      if (focusId) { var btn = $('li[data-id="' + focusId + '"] [data-move="' + dir + '"]', grid); if (btn) btn.focus(); }
      clearTimeout(orderTimer);
      orderTimer = setTimeout(function () {
        api('photos.reorder', { ids: rows.map(function (r) { return r.id; }) }).then(function (r) { if (r.changed) S.toast('New order saved.'); },
          function (e) { S.toast(errText(e) + ' The order was not saved; reloading.', true); load(); });
      }, ORDER_SAVE_MS);
    }

    /* ----- drag a card to reorder ----- */
    var dragId = null;
    grid.addEventListener('dragstart', function (e) {
      var m = e.target.closest && e.target.closest('.ag-media');
      if (!m) return;
      dragId = m.closest('[data-id]').getAttribute('data-id');
      m.closest('[data-id]').classList.add('is-dragging');
      e.dataTransfer.effectAllowed = 'move';
      try { e.dataTransfer.setData('text/plain', dragId); } catch (x) { /* old browsers */ }
    });
    function clearMarks() { $$('.drop-before, .drop-after, .is-dragging', grid).forEach(function (n) { n.classList.remove('drop-before', 'drop-after', 'is-dragging'); }); }
    function side(e, li) { var b = li.getBoundingClientRect(); return e.clientX > b.left + b.width / 2; }
    grid.addEventListener('dragover', function (e) {
      if (!dragId) return;
      var li = e.target.closest('[data-id]');
      if (!li) return;
      e.preventDefault();
      $$('.drop-before, .drop-after', grid).forEach(function (n) { n.classList.remove('drop-before', 'drop-after'); });
      if (li.getAttribute('data-id') !== dragId) li.classList.add(side(e, li) ? 'drop-after' : 'drop-before');
    });
    grid.addEventListener('drop', function (e) {
      if (!dragId) return;
      e.preventDefault();
      var li = e.target.closest('[data-id]'), id = dragId;
      dragId = null; clearMarks();
      if (li && li.getAttribute('data-id') !== id) reorder(moveTo(rows.map(function (x) { return x.id; }), id, li.getAttribute('data-id'), side(e, li)));
    });
    grid.addEventListener('dragend', function () { dragId = null; clearMarks(); });

    /* ----- filters and bulk ----- */
    tools.addEventListener('change', function (e) {
      if (e.target.id === 'ag-all') { shown().forEach(function (r) { picked[r.id] = e.target.checked; }); draw(); return; }
      var v = u.readForm(tools); f.album = v.album; f.show = v.show;
      u.syncHash('gallery', '', { album: f.album === 'all' ? '' : f.album, show: f.show === 'all' ? '' : f.show });
      draw();
    });
    tools.addEventListener('submit', function (e) { e.preventDefault(); });
    function bulk(on) {
      var ids = shown().filter(function (r) { return picked[r.id]; }).map(function (r) { return r.id; });
      if (!ids.length) return;
      if (!on && !window.confirm('Take ' + ids.length + (ids.length === 1 ? ' photo' : ' photos') + ' off the public page?')) return;
      $('#ag-pub').disabled = $('#ag-unpub').disabled = true;
      api('photos.publish', { ids: ids, published: on }).then(function (r) { picked = {}; S.toast(bulkText(r, on), !!(r.skipped && r.skipped.length)); load(); },
        function (e) { S.toast(errText(e), true); syncPicks(); });
    }
    $('#ag-pub').addEventListener('click', function () { bulk(true); });
    $('#ag-unpub').addEventListener('click', function () { bulk(false); });

    /* ----- upload: drag and drop or choose, many at once ----- */
    function qItem(name, state, cls) {
      var li = document.createElement('li');
      li.className = 'ag-q-item' + (cls ? ' ' + cls : '');
      var a = document.createElement('span'); a.className = 'ag-q-name'; a.textContent = name;
      var b = document.createElement('span'); b.className = 'ag-q-state'; b.textContent = state;
      li.appendChild(a); li.appendChild(b);
      queue.appendChild(li);
      return { set: function (t, c) { b.textContent = t; li.className = 'ag-q-item' + (c ? ' ' + c : ''); } };
    }
    function qHead(text) {
      var h = $('.ag-q-head', queue);
      if (!h) {
        h = document.createElement('li'); h.className = 'ag-q-head';
        h.innerHTML = '<span></span><button type="button" class="link">Clear list</button>';
        h.querySelector('button').addEventListener('click', function () { if (!busy) queue.textContent = ''; });
        queue.insertBefore(h, queue.firstChild);
      }
      h.firstChild.textContent = text;
    }
    function addFiles(list) {
      var picks = splitPicks(Array.prototype.slice.call(list || []));
      if (!picks.ok.length && !picks.bad.length) return;
      busy++;
      var album = $('#ag-b-album').value, date = $('#ag-b-date').value, done = 0, failed = picks.bad.length, total = picks.ok.length;
      picks.bad.forEach(function (b) { qItem(b.file.name || 'File', PICK_TEXT[b.reason], 'is-bad'); });
      var items = picks.ok.map(function (fl) { return { file: fl, q: qItem(fl.name || 'Photo', 'Waiting') }; });
      var head = function () { qHead(busy ? 'Uploading: ' + done + ' of ' + total + ' added' + (failed ? ', ' + failed + ' not added' : '') : done + ' added' + (failed ? ', ' + failed + ' not added' : '') + '. New photos are not public yet.'); };
      head();
      var chunks = [];
      for (var i = 0; i < items.length; i += BATCH) chunks.push(items.slice(i, i + BATCH));
      return chunks.reduce(function (p, chunk) {
        return p.then(function () {
          return pool(chunk, 2, function (it) { it.q.set('Resizing'); return prepare(it.file).then(function (x) { it.prep = x; it.q.set('Uploading'); }); }).then(function (res) {
            res.forEach(function (r, k) { if (r && r.error) { chunk[k].q.set(errText(r.error), 'is-bad'); failed++; } });
            var ready = chunk.filter(function (it) { return it.prep; });
            if (!ready.length) return;
            return api('photos.upload_urls', { files: ready.map(function (it) { return { type: 'image/jpeg', size: it.prep.full.blob.size, thumb_size: it.prep.thumb.blob.size }; }) }).then(function (r) {
              ready.forEach(function (it, k) { it.up = r.uploads[k]; });
              return pool(ready, PARALLEL, function (it) { return putFile(it.up.upload_url, it.prep.full.blob).then(function () { return putFile(it.up.thumb_upload_url, it.prep.thumb.blob); }); });
            }).then(function (res2) {
              var sent = [], lost = [];
              ready.forEach(function (it, k) {
                if (res2[k] && res2[k].error) { it.q.set(errText(res2[k].error), 'is-bad'); failed++; lost.push(it.up.path, it.up.thumb_path); } else sent.push(it);
              });
              if (lost.length) api('photos.discard', { paths: lost }).catch(function () {});
              if (!sent.length) return;
              return api('photos.create', { items: sent.map(function (it) {
                return { path: it.up.path, thumb_path: it.up.thumb_path, width: it.prep.full.width, height: it.prep.full.height, album: album, taken_on: date || null };
              }) }).then(function (r) {
                sent.forEach(function (it) { it.q.set('Added', 'is-done'); done++; });
                rows = r.rows.concat(rows); recount(); draw();
              }, function (e) {
                sent.forEach(function (it) { it.q.set(errText(e), 'is-bad'); failed++; });
                api('photos.discard', { paths: sent.reduce(function (a, it) { return a.concat([it.up.path, it.up.thumb_path]); }, []) }).catch(function () {});
              });
            }, function (e) { ready.forEach(function (it) { it.q.set(errText(e), 'is-bad'); failed++; }); });
          }).then(head);
        });
      }, Promise.resolve()).then(function () {
        busy--; head();
        if (done) S.toast(done + (done === 1 ? ' photo' : ' photos') + ' added. Add alt text, tick permission, then publish.');
        else if (failed) S.toast('No photos were added. See the list for why.', true);
      });
    }
    file.addEventListener('change', function () { addFiles(file.files); file.value = ''; });
    ['dragenter', 'dragover'].forEach(function (t) {
      drop.addEventListener(t, function (e) { if (dragId) return; e.preventDefault(); drop.classList.add('is-over'); });
    });
    ['dragleave', 'drop'].forEach(function (t) { drop.addEventListener(t, function () { drop.classList.remove('is-over'); }); });
    drop.addEventListener('drop', function (e) { if (dragId) return; e.preventDefault(); addFiles(e.dataTransfer && e.dataTransfer.files); });
    // A file dropped next to the box should not open in the tab and leave the staff app.
    function guard(e) { if (!dragId && e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types || [], 'Files') >= 0 && !drop.contains(e.target)) e.preventDefault(); }
    el.addEventListener('dragover', guard);
    el.addEventListener('drop', guard);

    load();
  }

  /* ================= Press ================= */
  function pressView(ctx) {
    var el = ctx.el, rows = [], editing = null, pendingThumb = null, uploads = [];

    put(el, html`
      <div class="head"><div><h1>Photos and press</h1><p class="sub">News coverage listed under "In the news" on the public Photos and press page.</p></div>
        <div class="actions"><a class="btn" href="gallery.html#press" target="_blank" rel="noopener">View the public page</a></div></div>
      ${u.tabsBar('gallery', [['', 'Photos'], ['press', 'In the news']], 'press')}
      <div class="panel">
        <h2 id="ag-p-title">Add a news item</h2>
        <form class="ag-press-form" id="ag-p-form" novalidate autocomplete="off">
          <label class="f full" for="ag-p-headline">Headline<input type="text" id="ag-p-headline" name="headline" maxlength="300" required></label>
          <label class="f" for="ag-p-outlet">Outlet<input type="text" id="ag-p-outlet" name="outlet" maxlength="120" required placeholder="Name of the paper, site or station"></label>
          <label class="f" for="ag-p-date">Date published<input type="date" id="ag-p-date" name="published_on" max="${u.laToday()}"></label>
          <label class="f full" for="ag-p-url">Link to the story<input type="url" id="ag-p-url" name="url" maxlength="1000" required placeholder="https://"></label>
          <div class="full"><p class="small muted" style="font-weight:600;margin-bottom:6px">Thumbnail (optional)</p>
            <div class="ag-thumbrow"><img id="ag-p-prev" alt="" hidden><input type="file" id="ag-p-file" class="sr-only" accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"><label class="btn sm" for="ag-p-file">Choose a picture</label><button type="button" class="link bad" id="ag-p-rm" hidden>Remove thumbnail</button></div>
            <p class="small muted" style="margin-top:4px">Only use a picture JDF has the right to post. It is resized to 800 pixels.</p></div>
          <label class="check full"><input type="checkbox" name="published" id="ag-p-pub" checked> Show on the public page</label>
          <div class="full ag-press-acts"><button type="submit" class="btn primary" id="ag-p-save">Add news item</button><button type="button" class="link" id="ag-p-cancel" hidden>Cancel editing</button>
            <span class="small muted" id="ag-p-msg" role="status" aria-live="polite"></span></div>
        </form>
      </div>
      <div class="panel"><h2>News items <span class="small muted" style="font-weight:400" id="ag-p-count"></span></h2>
        <div class="tbl-wrap"><table class="tbl"><thead><tr><th class="hide-sm" style="width:84px"></th><th>Headline</th><th class="hide-sm">Date</th><th>Status</th><th></th></tr></thead><tbody id="ag-p-rows"></tbody></table></div></div>`);
    var form = $('#ag-p-form'), body = $('#ag-p-rows'), msg = $('#ag-p-msg');

    function drawRows() {
      $('#ag-p-count').textContent = rows.length ? rows.length + (rows.length === 1 ? ' item' : ' items') : '';
      put(body, rows.length ? rows.map(function (x) {
        return html`<tr data-id="${x.id}"><td class="hide-sm">${x.thumb_url ? html`<img class="ag-press-thumb" src="${x.thumb_url}" alt="">` : ''}</td>
          <td class="who-cell"><a href="${x.url}" target="_blank" rel="noopener noreferrer">${x.headline}</a><span class="sub">${x.outlet}</span></td>
          <td class="hide-sm nowrap">${x.published_on ? u.day(x.published_on + 'T12:00:00Z') : html`<span class="muted">No date</span>`}</td>
          <td>${x.published ? u.pill('Public', 'ok') : u.pill('Hidden', 'muted')}</td>
          <td class="nowrap"><button type="button" class="btn sm" data-edit>Edit</button> <button type="button" class="link bad" data-del>Delete</button></td></tr>`;
      }) : html`<tr><td colspan="5" class="empty">No news items yet. Add the first one above.</td></tr>`);
    }
    function load() {
      put(body, u.skeleton(3, 5));
      api('press.list').then(function (r) { rows = r.rows || []; drawRows(); }, function (e) { put(body, html`<tr><td colspan="5" class="empty">${errText(e)}</td></tr>`); });
    }
    function showThumb(url, path) {
      var img = $('#ag-p-prev');
      pendingThumb = path || null;
      img.hidden = !url; if (url) img.src = url; else img.removeAttribute('src');
      $('#ag-p-rm').hidden = !url;
    }
    // Uploaded thumbnails that were never saved are removed again (the server keeps any that a news item uses).
    function dropUnsaved(keep) {
      var gone = uploads.filter(function (p) { return p !== keep; });
      uploads = [];
      if (gone.length) api('photos.discard', { paths: gone }).catch(function () {});
    }
    function reset() {
      dropUnsaved(null);
      editing = null; form.reset(); showThumb(null, null); $('#ag-p-file').value = '';
      $('#ag-p-title').textContent = 'Add a news item'; $('#ag-p-save').textContent = 'Add news item'; $('#ag-p-cancel').hidden = true; msg.textContent = '';
    }
    function edit(x) {
      dropUnsaved(null);
      editing = x;
      form.headline.value = x.headline; form.outlet.value = x.outlet; form.url.value = x.url; form.published_on.value = x.published_on || ''; form.published.checked = !!x.published;
      showThumb(x.thumb_url, x.thumbnail_path);
      $('#ag-p-title').textContent = 'Edit news item'; $('#ag-p-save').textContent = 'Save changes'; $('#ag-p-cancel').hidden = false; msg.textContent = '';
      form.headline.focus();
    }
    $('#ag-p-file').addEventListener('change', function () {
      var fl = this.files && this.files[0];
      if (!fl) return;
      var why = checkPick(fl);
      if (why) { msg.textContent = PICK_TEXT[why] + '.'; this.value = ''; return; }
      msg.textContent = 'Preparing the thumbnail…'; $('#ag-p-save').disabled = true;
      decode(fl).then(function (src) { return toJpeg(src, PRESS_EDGE, THUMB_QUALITY); }).then(function (j) {
        return api('press.upload_url', { type: 'image/jpeg', size: j.blob.size }).then(function (r) {
          return putFile(r.upload_url, j.blob).then(function () { uploads.push(r.path); showThumb(URL.createObjectURL(j.blob), r.path); msg.textContent = 'Thumbnail ready. Save to keep it.'; });
        });
      }).catch(function (e) { msg.textContent = errText(e); }).then(function () { $('#ag-p-save').disabled = false; $('#ag-p-file').value = ''; });
    });
    $('#ag-p-rm').addEventListener('click', function () { showThumb(null, null); msg.textContent = 'Thumbnail removed. Save to keep the change.'; });
    $('#ag-p-cancel').addEventListener('click', reset);
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var v = { headline: form.headline.value.trim(), outlet: form.outlet.value.trim(), url: form.url.value.trim(), published_on: form.published_on.value || null, thumbnail_path: pendingThumb, published: form.published.checked };
      var miss = [];
      if (!v.headline) miss.push('headline'); if (!v.outlet) miss.push('outlet'); if (!/^https?:\/\/\S+\.\S+/.test(v.url)) miss.push('url');
      if (miss.length) { msg.textContent = errText({ code: 'invalid', info: { fields: miss } }); form[miss[0]].focus(); return; }
      if (editing) v.id = editing.id;
      $('#ag-p-save').disabled = true; msg.textContent = 'Saving…';
      api('press.save', v).then(function (r) {
        var was = !!editing;
        rows = was ? rows.map(function (x) { return x.id === r.row.id ? r.row : x; }) : [r.row].concat(rows);
        uploads = uploads.filter(function (p) { return p !== r.row.thumbnail_path; });
        reset(); drawRows();
        S.toast(was ? 'News item saved.' : 'News item added.' + (r.row.published ? ' It is on the public page.' : ' It is hidden until you tick "Show on the public page".'));
      }, function (er) { msg.textContent = errText(er); }).then(function () { $('#ag-p-save').disabled = false; });
    });
    body.addEventListener('click', function (e) {
      var tr = e.target.closest('tr[data-id]');
      if (!tr) return;
      var x = rows.filter(function (r) { return r.id === tr.getAttribute('data-id'); })[0];
      if (!x) return;
      if (e.target.closest('[data-edit]')) edit(x);
      else if (e.target.closest('[data-del]')) {
        if (!window.confirm('Delete "' + x.headline + '"? It is removed from the public page.')) return;
        api('press.delete', { id: x.id }).then(function () { rows = rows.filter(function (r) { return r.id !== x.id; }); if (editing && editing.id === x.id) reset(); drawRows(); S.toast('News item deleted.'); },
          function (er) { S.toast(errText(er), true); });
      }
    });
    load();
  }

  S.register('gallery', function (ctx) {
    ensureCss();
    if (ctx.sub === 'press') pressView(ctx); else photosView(ctx);
  });
})();
