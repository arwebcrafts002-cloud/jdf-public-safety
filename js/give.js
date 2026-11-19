/* ============================================================
   JDF PUBLIC SAFETY: give.html (the year-end campaign page)
   1. Live figures from GET /api/ambassadors: amount raised toward the
      goal, donors, days left, and the ambassador leaderboard. Without
      the API the page keeps its static goal and date, and works.
   2. An ambassador's link (give.html?a=<slug>): shows that APPROVED
      ambassador's card first, and adds a=<slug> to every give link
      so the gift is credited to them (js/donate.js sends the slug,
      the server checks it). The slug is remembered for this visit and
      for 30 days (the same storage key js/donate.js reads).
   3. Founders seats still open, from GET /api/donation-settings.
   4. The video slot plays a real video once data-src is set.
   5. Phones: the sticky give bar hides while another Give button
      is on screen.
   ============================================================ */
(function () {
  'use strict';
  var doc = document;
  var $ = function (id) { return doc.getElementById(id); };
  var AMB_KEY = 'jdf_ambassador', AMB_RE = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;
  var END = Date.parse('2027-01-01T07:59:59Z');   // December 31, 2026, 23:59:59 in Los Angeles
  var reduce = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  var usd = function (c) { c = Math.round(Number(c) || 0); return '$' + Math.floor(c / 100).toLocaleString('en-US'); };
  var esc = function (v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var initials = function (name) { var p = String(name || '').trim().split(/\s+/); return ((p[0] || '?')[0] + (p.length > 1 ? p[p.length - 1][0] : '')).toUpperCase(); };
  var firstName = function (name) { return String(name || '').trim().split(/\s+/)[0] || ''; };

  /* ---------------- the ambassador slug ---------------- */
  function readSlug() {
    var q = '';
    try { q = String(new URLSearchParams(location.search).get('a') || '').toLowerCase(); } catch (e) { q = ''; }
    if (AMB_RE.test(q)) return { slug: q, fromUrl: true };
    try { var s = sessionStorage.getItem(AMB_KEY); if (AMB_RE.test(s || '')) return { slug: s }; } catch (e) { /* storage off */ }
    try { var l = JSON.parse(localStorage.getItem(AMB_KEY) || 'null'); if (l && AMB_RE.test(l.s || '') && l.until > Date.now()) return { slug: l.s }; } catch (e) { /* storage off */ }
    return { slug: '' };
  }
  function remember(slug) {
    try { sessionStorage.setItem(AMB_KEY, slug); } catch (e) { /* storage off */ }
    try { localStorage.setItem(AMB_KEY, JSON.stringify({ s: slug, until: Date.now() + 30 * 86400e3 })); } catch (e) { /* storage off */ }
  }
  function forget() {
    try { sessionStorage.removeItem(AMB_KEY); } catch (e) { /* storage off */ }
    try { localStorage.removeItem(AMB_KEY); } catch (e) { /* storage off */ }
  }
  var ref = readSlug();
  if (ref.fromUrl) remember(ref.slug);

  function tagLinks(slug) {
    Array.prototype.forEach.call(doc.querySelectorAll('a[data-give]'), function (a) {
      try {
        var u = new URL(a.getAttribute('href'), location.href);
        if (slug) u.searchParams.set('a', slug); else u.searchParams.delete('a');
        a.setAttribute('href', u.pathname.replace(/^\//, '') + u.search);
      } catch (e) { /* old browser: the plain link still works */ }
    });
  }
  if (ref.slug) tagLinks(ref.slug);

  /* ---------------- figures ---------------- */
  function setBar(el, pct) {
    if (!el) return;
    var p = Math.max(0, Math.min(100, pct || 0));
    el.setAttribute('aria-valuenow', String(Math.floor(p)));
    var i = el.querySelector('i');
    if (!i) return;
    // A sliver shows even at the very start, so the bar reads as a bar.
    var w = p > 0 ? Math.max(p, 1.5) : 0;
    if (reduce) i.style.width = w + '%'; else requestAnimationFrame(function () { requestAnimationFrame(function () { i.style.width = w + '%'; }); });
  }
  function daysLeft(ends) { var ms = (ends || END) - Date.now(); return ms <= 0 ? 0 : Math.ceil(ms / 86400e3); }
  $('g-days').textContent = String(daysLeft());

  function drawCampaign(c) {
    if (!c) return;
    var goal = Number(c.goal_cents) || 0;
    $('g-raised').textContent = usd(c.raised_cents);
    $('g-raised').removeAttribute('data-empty');
    $('g-raised-of').textContent = 'raised of ' + usd(goal) + ' goal';
    $('g-donors').textContent = Number(c.donors || 0).toLocaleString('en-US');
    $('g-days').textContent = String(c.ends_at ? daysLeft(Date.parse(c.ends_at)) : daysLeft());
    $('g-pct').textContent = (c.percent || 0) + '%';
    setBar($('g-bar'), goal ? c.raised_cents * 100 / goal : 0);
    if (!c.open && c.ends_at && Date.parse(c.ends_at) < Date.now()) $('g-raised-of').textContent = 'raised. The campaign has ended. Thank you.';
  }

  function drawBoard(rows) {
    var ol = $('g-lb');
    if (!ol || !rows || !rows.length) return;
    ol.innerHTML = rows.map(function (r) {
      return '<li><a href="give.html?a=' + encodeURIComponent(r.slug) + '"><span class="g-lb-rank">' + r.rank + '</span><span class="g-lb-face" aria-hidden="true">' + esc(initials(r.display_name)) + '</span>' +
        '<span><span class="g-lb-name">' + esc(r.display_name) + '</span><span class="g-lb-gifts">' + r.gifts + (r.gifts === 1 ? ' gift' : ' gifts') + '</span></span>' +
        '<span class="g-lb-amt">' + usd(r.raised_cents) + '</span></a></li>';
    }).join('');
  }

  function drawAmbassador(a) {
    var box = $('g-amb');
    if (!box || !a) return;
    var face = $('g-amb-face');
    face.textContent = initials(a.display_name);
    if (a.photo_url && /^https:\/\//.test(a.photo_url)) {
      var img = new Image();
      img.alt = '';
      img.referrerPolicy = 'no-referrer';
      img.onload = function () { face.textContent = ''; face.appendChild(img); };
      img.src = a.photo_url;
    }
    $('g-amb-name').textContent = a.display_name;
    var bio = $('g-amb-bio'), more = $('g-amb-more');
    if (a.bio) {
      bio.textContent = a.bio; bio.hidden = false;
      if (a.bio.length > 220) {
        bio.classList.add('is-clamped'); more.hidden = false;
        more.addEventListener('click', function () {
          var open = bio.classList.toggle('is-clamped') === false;
          more.setAttribute('aria-expanded', open ? 'true' : 'false');
          more.textContent = open ? 'Show less' : 'Read more';
        });
      }
    }
    $('g-amb-raised').textContent = usd(a.raised_cents);
    $('g-amb-of').textContent = a.goal_cents ? 'raised of ' + usd(a.goal_cents) + ' goal' : 'raised so far';
    $('g-amb-gifts').textContent = a.gifts === 1 ? '1 gift through this page' : a.gifts + ' gifts through this page';
    if (a.goal_cents) setBar($('g-amb-bar'), a.raised_cents * 100 / a.goal_cents); else $('g-amb-bar').hidden = true;
    box.hidden = false;
    var fn = firstName(a.display_name);
    $('g-hero-give').textContent = 'Give with ' + fn;
    $('g-sticky-title').textContent = 'Give with ' + fn;
    $('g-sticky-sub').textContent = 'Before December 31. Tax-deductible.';
    doc.title = 'Give with ' + a.display_name + ' | JDF Public Safety';
  }

  if (window.fetch) {
    fetch('/api/ambassadors' + (ref.slug ? '?a=' + encodeURIComponent(ref.slug) : ''), { headers: { Accept: 'application/json' } })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        if (!j || !j.ok) return;
        drawCampaign(j.campaign);
        if (j.campaign && j.campaign.video_url) video(j.campaign.video_url, j.campaign.poster_url);
        drawBoard(j.leaderboard);
        if (ref.slug && j.campaign) {
          if (j.ambassador) drawAmbassador(j.ambassador);
          else { forget(); tagLinks(''); }   // not (or no longer) an approved ambassador: give normally
        }
      })
      .catch(function () { /* the static goal and date stay */ });

    fetch('/api/donation-settings').then(function (r) { return r.ok ? r.json() : null; }).then(function (c) {
      var f = c && c.ok && c.founders;
      if (!f || typeof f.open !== 'number') return;
      $('g-seats').textContent = f.open > 0 ? f.open + ' of ' + (f.total || 18) + ' seats are still open.' : 'Every seat is taken. Thank you, founders.';
    }).catch(function () {});
  }

  /* ---------------- the video slot ---------------- */
  // The address comes from data-src, or (lane voices) from the campaign's video_url that staff upload; with neither, the
  // "Video coming soon" still stays.
  function video(override, posterUrl) {
    var fig = $('g-video');
    var src = override || (fig && String(fig.getAttribute('data-src') || '').trim());
    if (!src || !fig || fig.classList.contains('is-live')) return;
    var title = fig.getAttribute('data-title') || 'Video';
    var yt = /(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([A-Za-z0-9_-]{6,20})/.exec(src);
    var vm = /vimeo\.com\/(?:video\/)?(\d{5,12})/.exec(src);
    var el;
    if (yt || vm) {
      el = doc.createElement('iframe');
      el.src = yt ? 'https://www.youtube-nocookie.com/embed/' + yt[1] + '?rel=0' : 'https://player.vimeo.com/video/' + vm[1];
      el.title = title; el.loading = 'lazy'; el.allow = 'fullscreen; picture-in-picture'; el.setAttribute('allowfullscreen', '');
    } else if (/^(\/|images\/|videos\/|https:\/\/)[^\s"'<>]+\.(mp4|webm|mov)$/i.test(src)) {
      el = doc.createElement('video');
      el.src = src; el.controls = true; el.playsInline = true; el.preload = 'metadata';
      var poster = fig.querySelector('img');
      if (posterUrl && /^https:\/\//.test(posterUrl)) el.poster = posterUrl; else if (poster) el.poster = poster.currentSrc || poster.src;
      el.setAttribute('aria-label', title);
    } else return;
    fig.innerHTML = '';
    fig.appendChild(el);
    fig.classList.add('is-live');
  }
  video();

  /* ---------------- sticky give bar ---------------- */
  (function sticky() {
    var bar = $('g-sticky');
    if (!bar || !('IntersectionObserver' in window)) return;
    var watched = [$('g-hero-cta'), $('g-final')].filter(Boolean);
    var seen = new Set();
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) { if (e.isIntersecting) seen.add(e.target); else seen.delete(e.target); });
      bar.classList.toggle('is-off', seen.size > 0);
    });
    watched.forEach(function (el) { io.observe(el); });
  })();
})();
