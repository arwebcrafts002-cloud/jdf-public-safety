/* ============================================================
   JDF PUBLIC SAFETY: PHOTOS AND PRESS (gallery.html) and the home page's "Recent photos" strip (index.html).
   Reads straight from Supabase with the publishable key. Row level security (db/gallery.sql) returns only photos
   that staff published AND confirmed permission for, and only published press items. Image files sit in a private
   bucket; this script asks Supabase for short-lived links, which it grants only for those same published files.
   Staff manage everything in the staff app (admin.html#gallery, js/admin-gallery.js).

   Demo mode: gallery.html?demo=1 or index.html?demo=1 work ONLY on localhost. They read from the local stand-in
   server (tests/ac/demo-server.mjs) instead of Supabase. On any deployed host the flag is ignored.
   ============================================================ */
(function () {
  'use strict';

  var ALBUMS = [['all', 'All'], ['patrol', 'Patrol'], ['training', 'Training'], ['community', 'Community'], ['events', 'Events']];
  var PAGE_SIZE = 24;          // photos shown before "Show more photos"
  var LINK_TTL = 6 * 60 * 60;  // seconds a signed image link lasts
  var LINK_REUSE = 30 * 60;    // reuse a remembered link while it has at least this long left
  var STRIP_MIN = 3;           // the home page strip appears only with at least this many published photos
  var STRIP_COUNT = 6;
  var SWIPE_MIN = 40;          // pixels of horizontal travel that count as a swipe
  var CACHE_KEY = 'jdf-gallery-links-v1';
  var PHOTO_COLS = 'id,storage_path,thumb_path,caption,alt,album,taken_on,width,height';
  var PRESS_COLS = 'id,headline,outlet,url,published_on,thumbnail_path';

  /* ---------- pure helpers (also loaded by the offline tests) ---------- */
  var albumName = function (a) { for (var i = 0; i < ALBUMS.length; i++) if (ALBUMS[i][0] === a) return ALBUMS[i][1]; return ''; };
  function filterByAlbum(rows, album) { return !album || album === 'all' ? rows.slice() : rows.filter(function (r) { return r.album === album; }); }
  function albumCounts(rows) {
    var c = { all: rows.length };
    ALBUMS.forEach(function (a) { if (a[0] !== 'all') c[a[0]] = 0; });
    rows.forEach(function (r) { if (Object.prototype.hasOwnProperty.call(c, r.album) && r.album !== 'all') c[r.album]++; });
    return c;
  }
  // 'YYYY-MM-DD' -> 'November 3, 2026' (read at noon UTC so no time zone moves the day).
  function fmtDate(ymd) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(ymd || ''))) return '';
    return new Date(ymd + 'T12:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long', day: 'numeric', year: 'numeric' });
  }
  // The photo after `delta` steps in a list of n, wrapping round at both ends.
  function step(i, n, delta) { return n ? ((i + delta) % n + n) % n : 0; }
  // A finished touch or pen gesture: 1 = next photo (swiped left), -1 = previous (swiped right), 0 = not a swipe.
  function swipeDir(dx, dy) {
    if (Math.abs(dx) < SWIPE_MIN || Math.abs(dx) < Math.abs(dy) * 1.5) return 0;
    return dx < 0 ? 1 : -1;
  }
  // Only http and https links leave the page. Anything else (javascript:, data:) is dropped.
  function safeHref(u) { return /^https?:\/\/[^\s<>"]+$/i.test(String(u || '')) ? String(u) : ''; }
  // Remembered links: which paths can use one (at least LINK_REUSE seconds left) and which need a new one.
  function pickCached(cache, paths, nowSec) {
    var have = {}, need = [];
    paths.forEach(function (p) {
      if (!p) return;
      var c = cache && cache[p];
      if (c && c.u && c.e - nowSec > LINK_REUSE) have[p] = c.u; else if (need.indexOf(p) < 0) need.push(p);
    });
    return { have: have, need: need };
  }
  function photoQuery(limit) { return 'gallery_photos?select=' + PHOTO_COLS + '&published=eq.true&consent_confirmed=eq.true&order=sort.asc,created_at.desc' + (limit ? '&limit=' + limit : ''); }
  function pressQuery() { return 'press_items?select=' + PRESS_COLS + '&published=eq.true&order=published_on.desc.nullslast,created_at.desc&limit=200'; }
  var label = function (p) { return p.caption || p.alt || 'Photo'; };

  var util = { ALBUMS: ALBUMS, PAGE_SIZE: PAGE_SIZE, STRIP_MIN: STRIP_MIN, STRIP_COUNT: STRIP_COUNT, SWIPE_MIN: SWIPE_MIN, LINK_TTL: LINK_TTL,
    albumName: albumName, filterByAlbum: filterByAlbum, albumCounts: albumCounts, fmtDate: fmtDate, step: step, swipeDir: swipeDir, safeHref: safeHref,
    pickCached: pickCached, photoQuery: photoQuery, pressQuery: pressQuery };
  if (typeof module === 'object' && module.exports) { module.exports = util; return; }

  /* ---------- page setup ---------- */
  var DEMO = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) && /(^|[?&])demo=1(&|$)/.test(location.search);
  var app = document.getElementById('g-app'), strip = document.getElementById('recent-photos');
  if (!app && !strip) return;

  // The home page does not load js/config.js; fetch it only when the strip needs it.
  function withConfig(fn) {
    if (window.JDF_CONFIG || DEMO) return fn();
    var s = document.createElement('script');
    s.src = 'js/config.js'; s.onload = fn; s.onerror = fn;
    document.head.appendChild(s);
  }

  function supa() {
    var cfg = window.JDF_CONFIG || {};
    var base = DEMO ? location.origin : String(cfg.SUPABASE_URL || '').replace(/\/+$/, '');
    var key = DEMO ? 'sb_publishable_demo' : String(cfg.SUPABASE_ANON_KEY || '');
    if (!base || !key) return null;
    // A publishable key (sb_publishable_...) goes in apikey only; an older anon JWT also goes in Authorization.
    var headers = key.indexOf('sb_') === 0 ? { apikey: key } : { apikey: key, Authorization: 'Bearer ' + key };
    function get(path) {
      return fetch(base + '/rest/v1/' + path, { headers: headers, cache: 'no-store' }).then(function (r) {
        if (r.status === 404) return [];                 // tables not created yet: same as nothing published
        if (!r.ok) throw new Error('rest ' + r.status);
        return r.json();
      });
    }
    function readCache() { try { return JSON.parse(localStorage.getItem(CACHE_KEY) || '{}') || {}; } catch (e) { return {}; } }
    function writeCache(c, nowSec) {
      try {
        Object.keys(c).forEach(function (k) { if (!c[k] || c[k].e <= nowSec) delete c[k]; });
        localStorage.setItem(CACHE_KEY, JSON.stringify(c));
      } catch (e) { /* private mode or full: links are simply asked for again */ }
    }
    // { path: url } for every path Supabase lets this visitor see. Remembered links are reused, so a returning
    // visitor's browser cache still matches.
    function sign(paths) {
      var nowSec = Math.floor(Date.now() / 1000), cache = readCache(), pick = pickCached(cache, paths, nowSec);
      if (!pick.need.length) return Promise.resolve(pick.have);
      var batches = [];
      for (var i = 0; i < pick.need.length; i += 100) batches.push(pick.need.slice(i, i + 100));
      return Promise.all(batches.map(function (list) {
        return fetch(base + '/storage/v1/object/sign/gallery', {
          method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, headers), body: JSON.stringify({ expiresIn: LINK_TTL, paths: list }),
        }).then(function (r) { return r.ok ? r.json() : []; }).catch(function () { return []; });
      })).then(function (all) {
        all.forEach(function (arr) {
          (Array.isArray(arr) ? arr : []).forEach(function (x) {
            if (!x || !x.path || !x.signedURL || x.error) return;
            var u = base + '/storage/v1' + (x.signedURL.charAt(0) === '/' ? '' : '/') + x.signedURL;
            pick.have[x.path] = u; cache[x.path] = { u: u, e: nowSec + LINK_TTL };
          });
        });
        writeCache(cache, nowSec);
        return pick.have;
      });
    }
    return { get: get, sign: sign };
  }

  /* ---------- tiny DOM builder: text is always set as text, never as HTML ---------- */
  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v === null || v === undefined || v === false) return;
      if (k === 'text') n.textContent = v; else if (k === 'cls') n.className = v; else n.setAttribute(k, v === true ? '' : v);
    });
    (kids || []).forEach(function (c) { if (c) n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return n;
  }
  function meta(p) { return [albumName(p.album), fmtDate(p.taken_on)].filter(Boolean).join(' · '); }

  /* ---------- the home page strip ---------- */
  function runStrip() {
    var db = supa();
    if (!db) return;
    db.get(photoQuery(STRIP_COUNT)).then(function (rows) {
      if (!rows || rows.length < STRIP_MIN) return;      // fewer than 3: the strip stays hidden
      return db.sign(rows.map(function (r) { return r.thumb_path || r.storage_path; })).then(function (links) {
        var list = strip.querySelector('[data-strip]');
        rows.forEach(function (p) {
          var src = links[p.thumb_path] || links[p.storage_path];
          if (!src) return;
          list.appendChild(el('li', {}, [el('a', { href: 'gallery.html#photo-' + p.id, cls: 'g-strip-tile' }, [
            el('img', { src: src, alt: p.alt || '', width: p.width || 800, height: p.height || 600, loading: 'lazy', decoding: 'async' })])]));
        });
        if (list.children.length < STRIP_MIN) return;
        // The styles load only now, so a home page without photos pays nothing for them.
        var css = el('link', { rel: 'stylesheet', href: 'css/gallery.css?v=1' }), shown = false;
        var show = function () { if (!shown) { shown = true; strip.hidden = false; } };
        css.onload = show; setTimeout(show, 2500);
        document.head.appendChild(css);
      });
    }).catch(function () { /* the strip is optional: on any error it simply stays hidden */ });
  }

  /* ---------- the gallery page ---------- */
  function runGallery() {
    var grid = document.getElementById('g-grid'), empty = document.getElementById('g-empty'), more = document.getElementById('g-more');
    var filters = document.getElementById('g-filters'), status = document.getElementById('g-status');
    var pressList = document.getElementById('g-press'), pressEmpty = document.getElementById('g-press-empty');
    var dlg = document.getElementById('g-lb'), lbImg = document.getElementById('g-lb-img'), lbCap = document.getElementById('g-lb-cap');
    var lbMeta = document.getElementById('g-lb-meta'), lbCount = document.getElementById('g-lb-count');
    var all = [], shown = [], limit = PAGE_SIZE, links = {}, album = 'all', db = supa(), at = 0, opener = null;

    var q = /[?&]album=([a-z]+)/.exec(location.search);
    if (q && albumName(q[1])) album = q[1];

    function setEmpty(on, title, text, linkText) {
      empty.hidden = !on;
      if (!on) return;
      empty.textContent = '';
      empty.appendChild(el('p', { cls: 'g-empty-h', text: title }));
      if (text) empty.appendChild(el('p', {}, [text, linkText ? el('a', { href: 'index.html#newsletter', text: linkText }) : null]));
    }

    function drawFilters() {
      var c = albumCounts(all);
      filters.textContent = '';
      ALBUMS.forEach(function (a) {
        var b = el('button', { type: 'button', cls: 'g-chip', 'data-album': a[0], 'aria-pressed': a[0] === album ? 'true' : 'false' }, [a[1] + ' ', el('span', { cls: 'g-chip-n', text: String(c[a[0]] || 0) })]);
        filters.appendChild(b);
      });
      filters.hidden = !all.length;
    }

    function drawGrid() {
      shown = filterByAlbum(all, album);
      grid.textContent = '';
      grid.removeAttribute('aria-busy');
      if (!all.length) { setEmpty(true, 'Photos coming soon.', 'Pictures from patrol, training and community events will be posted here. ', 'Get JDF updates by email'); more.hidden = true; return; }
      if (!shown.length) { setEmpty(true, 'No ' + albumName(album) + ' photos yet.', 'Choose All to see every photo.'); more.hidden = true; return; }
      setEmpty(false);
      var page = shown.slice(0, limit);
      page.forEach(function (p, i) {
        var src = links[p.thumb_path] || links[p.storage_path];
        var img = el('img', { alt: p.alt || '', width: p.width || 800, height: p.height || 600, loading: i < 8 ? 'eager' : 'lazy', decoding: 'async' });
        if (src) img.src = src;
        var btn = el('button', { type: 'button', cls: 'g-tile', 'data-i': String(i), 'aria-haspopup': 'dialog' }, [img, el('span', { cls: 'g-sr', text: 'Open larger view' })]);
        grid.appendChild(el('li', { cls: 'g-item', id: 'photo-' + p.id }, [btn,
          p.caption ? el('p', { cls: 'g-cap', text: p.caption }) : null,
          el('p', { cls: 'g-meta', text: meta(p) })]));
      });
      more.hidden = shown.length <= limit;
      status.textContent = shown.length + (shown.length === 1 ? ' photo' : ' photos') + (album === 'all' ? '' : ' in ' + albumName(album));
    }

    // Links for the photos about to be drawn (thumbnail and full size), asked for in one go.
    function ensureLinks(rows) {
      var need = [];
      rows.forEach(function (p) { [p.thumb_path, p.storage_path].forEach(function (x) { if (x && !links[x]) need.push(x); }); });
      if (!need.length || !db) return Promise.resolve();
      return db.sign(need).then(function (got) { Object.keys(got).forEach(function (k) { links[k] = got[k]; }); });
    }
    function refresh() { return ensureLinks(filterByAlbum(all, album).slice(0, limit)).then(drawGrid); }

    filters.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-album]');
      if (!b) return;
      album = b.getAttribute('data-album'); limit = PAGE_SIZE;
      drawFilters();
      var u = location.pathname + (album === 'all' ? '' : '?album=' + album) + location.hash;
      try { history.replaceState(null, '', u); } catch (err) { /* file:// */ }
      refresh().then(function () { var f = filters.querySelector('[aria-pressed="true"]'); if (f) f.focus(); });
    });
    more.addEventListener('click', function () {
      var first = limit;
      limit += PAGE_SIZE;
      refresh().then(function () { var t = grid.querySelector('[data-i="' + first + '"]'); if (t) t.focus(); });
    });
    grid.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-i]');
      if (b) open(Number(b.getAttribute('data-i')), b);
    });

    /* ----- lightbox: arrows, swipe, Escape (native to <dialog>), focus back to the photo ----- */
    function show(i) {
      at = step(i, shown.length, 0);
      var p = shown[at];
      if (!p) return;
      var small = links[p.thumb_path], big = links[p.storage_path];
      lbImg.alt = p.alt || '';
      lbImg.removeAttribute('src');
      if (p.width && p.height) { lbImg.width = p.width; lbImg.height = p.height; }
      lbImg.src = big || small || '';
      lbCap.textContent = p.caption || '';
      lbCap.hidden = !p.caption;
      lbMeta.textContent = meta(p);
      lbCount.textContent = (at + 1) + ' of ' + shown.length;
      dlg.classList.toggle('g-lb-one', shown.length < 2);
      // Get the next and previous photos ready.
      var near = [shown[step(at, shown.length, 1)], shown[step(at, shown.length, -1)]];
      ensureLinks([p].concat(near)).then(function () {
        if (shown[at] !== p) return;
        if (!big && links[p.storage_path]) lbImg.src = links[p.storage_path];
        near.forEach(function (n) { if (n && links[n.storage_path]) { var pre = new Image(); pre.src = links[n.storage_path]; } });
      });
    }
    function open(i, from) {
      opener = from || null;
      show(i);
      document.documentElement.classList.add('g-lock');
      if (typeof dlg.showModal === 'function') { if (!dlg.open) dlg.showModal(); } else dlg.setAttribute('open', '');
      var c = dlg.querySelector('.g-lb-close'); if (c) c.focus();
    }
    function close() { if (typeof dlg.close === 'function' && dlg.open) dlg.close(); else { dlg.removeAttribute('open'); onClosed(); } }
    function onClosed() {
      document.documentElement.classList.remove('g-lock');
      lbImg.removeAttribute('src');
      var back = grid.querySelector('[data-i="' + at + '"]') || opener;
      if (back) back.focus();
      if (/^#photo-/.test(location.hash)) { try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* ignore */ } }
    }
    dlg.addEventListener('close', onClosed);
    dlg.querySelector('.g-lb-close').addEventListener('click', close);
    dlg.querySelector('.g-lb-prev').addEventListener('click', function () { show(at - 1); });
    dlg.querySelector('.g-lb-next').addEventListener('click', function () { show(at + 1); });
    dlg.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowRight') { e.preventDefault(); show(at + 1); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); show(at - 1); }
      else if (e.key === 'Home') { e.preventDefault(); show(0); }
      else if (e.key === 'End') { e.preventDefault(); show(shown.length - 1); }
      else if (e.key === 'Escape' && typeof dlg.showModal !== 'function') close();
    });
    // A click on the white space around the photo closes, like the Close button.
    dlg.addEventListener('click', function (e) { if (e.target === dlg) close(); });
    var stage = dlg.querySelector('.g-lb-stage'), sx = 0, sy = 0, sid = null;
    stage.addEventListener('pointerdown', function (e) { if (e.pointerType === 'mouse') return; sid = e.pointerId; sx = e.clientX; sy = e.clientY; });
    stage.addEventListener('pointerup', function (e) {
      if (sid === null || e.pointerId !== sid) return;
      sid = null;
      var d = swipeDir(e.clientX - sx, e.clientY - sy);
      if (d) show(at + d);
    });
    stage.addEventListener('pointercancel', function () { sid = null; });

    /* ----- press ----- */
    function drawPress(rows, plinks) {
      pressList.textContent = '';
      pressEmpty.hidden = rows.length > 0;
      rows.forEach(function (x) {
        var href = safeHref(x.url);
        if (!href) return;
        var thumb = plinks[x.thumbnail_path];
        pressList.appendChild(el('li', { cls: 'g-press-item' }, [
          thumb ? el('img', { cls: 'g-press-thumb', src: thumb, alt: '', width: 160, height: 107, loading: 'lazy', decoding: 'async' })
            : el('span', { cls: 'g-press-mono', 'aria-hidden': 'true', text: String(x.outlet || '').trim().charAt(0).toUpperCase() }),
          el('div', { cls: 'g-press-body' }, [
            el('a', { cls: 'g-press-link', href: href, target: '_blank', rel: 'noopener noreferrer' }, [x.headline, el('span', { cls: 'g-sr', text: ' (opens in a new tab)' })]),
            el('p', { cls: 'g-press-meta', text: [x.outlet, fmtDate(x.published_on)].filter(Boolean).join(' · ') }),
          ]),
        ]));
      });
    }

    /* ----- load ----- */
    if (!db) { all = []; drawFilters(); drawGrid(); drawPress([], {}); return; }
    db.get(photoQuery(0)).then(function (rows) {
      all = (rows || []).filter(function (r) { return r && r.storage_path; });
      var m = /^#photo-([0-9a-f-]{36})$/.exec(location.hash), want = -1;
      if (m) {
        album = 'all';
        all.forEach(function (r, i) { if (r.id === m[1]) want = i; });
        if (want >= limit) limit = Math.ceil((want + 1) / PAGE_SIZE) * PAGE_SIZE;
      }
      drawFilters();
      return refresh().then(function () { if (want >= 0) open(want, grid.querySelector('[data-i="' + want + '"]')); });
    }).catch(function () {
      grid.textContent = ''; grid.removeAttribute('aria-busy'); filters.hidden = true; more.hidden = true;
      setEmpty(true, 'Photos could not be loaded.', 'Please try again in a few minutes.');
    });
    db.get(pressQuery()).then(function (rows) {
      rows = rows || [];
      return db.sign(rows.map(function (r) { return r.thumbnail_path; }).filter(Boolean)).then(function (pl) { drawPress(rows, pl); });
    }).catch(function () { drawPress([], {}); });
  }

  function start() { withConfig(function () { if (app) runGallery(); else runStrip(); }); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
