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
   6. Recent gifts (lane campaign2): the newest campaign gifts, or on
      an ambassador's page the gifts through their link, from the same
      GET /api/ambassadors answer. The server sends only "First L." or
      "Anonymous", the amount and the time; this file adds "2 hours ago".
   7. Leaderboard rows link to each ambassador's page.
   8. Ambassador teams (lane teams, 19 Nov): an ambassador is a team,
      the person plus everyone giving through their link. The board
      sits right under the hero: the top ten with photo or initials,
      raised toward THEIR OWN goal and supporters, then "See all
      ambassadors" opens the rest as cards. None yet: "Be the first".
   9. Recent gifts tick slowly upward (one row at a time, paused on
      hover or focus, still under reduced motion), one row per donor.
   10. The Founders Club row in the giving list shows the live count.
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
  // The ambassador's PAGE (their card, "Give with X", their gifts) shows only for their link (?a=) or later in the same
  // tab. The 30-day memory in localStorage only keeps crediting gifts to them (the give links carry a=, js/donate.js reads
  // the same key); a plain lajdf.com/give in a new visit shows the whole campaign (7 Dec: it used to stick for 30 days).
  function readSlug() {
    var q = '';
    try { q = String(new URLSearchParams(location.search).get('a') || '').toLowerCase(); } catch (e) { q = ''; }
    if (AMB_RE.test(q)) return { slug: q, fromUrl: true, show: true };
    try { var s = sessionStorage.getItem(AMB_KEY); if (AMB_RE.test(s || '')) return { slug: s, show: true }; } catch (e) { /* storage off */ }
    try { var l = JSON.parse(localStorage.getItem(AMB_KEY) || 'null'); if (l && AMB_RE.test(l.s || '') && l.until > Date.now()) return { slug: l.s, show: false }; } catch (e) { /* storage off */ }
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
  // A live countdown to December 31, 23:59:59 in Los Angeles: "26d 14h 22m 08s", ticking every second (also under
  // reduced motion: it is text). Phones get the same, set a little smaller in css/give.css.
  var endsAt = END;
  var two = function (n) { return (n < 10 ? '0' : '') + n; };
  function countdown(ms) {
    if (ms <= 0) return 'Ended';
    var t = Math.floor(ms / 1000), d = Math.floor(t / 86400), h = Math.floor(t % 86400 / 3600), m = Math.floor(t % 3600 / 60), s = t % 60;
    return d + 'd ' + two(h) + 'h ' + two(m) + 'm ' + two(s) + 's';
  }
  // Shown as four separate units (days, hours, minutes, seconds) with small labels; the plain text stays for screen readers.
  function tick() {
    var el = $('g-days'); if (!el) return;
    var ms = endsAt - Date.now();
    el.setAttribute('aria-label', 'Time left until December 31: ' + countdown(ms));
    if (ms <= 0) { el.textContent = 'Ended'; return; }
    if (typeof el.querySelector !== 'function' || typeof el.querySelectorAll !== 'function') { el.textContent = countdown(ms); return; }
    var t = Math.floor(ms / 1000), v = [Math.floor(t / 86400), two(Math.floor(t % 86400 / 3600)), two(Math.floor(t % 3600 / 60)), two(t % 60)];
    if (!el.querySelector('.g-cd')) {
      el.innerHTML = ['days', 'hrs', 'min', 'sec'].map(function (u, i) {
        return '<span class="g-cd g-cd-' + u + '" aria-hidden="true"><b></b><small>' + u + '</small></span>' + (i < 3 ? '<i class="g-cd-sep" aria-hidden="true">:</i>' : '');
      }).join('');
    }
    var b = el.querySelectorAll('.g-cd b');
    for (var i = 0; i < 4; i++) if (b[i].textContent !== String(v[i])) b[i].textContent = v[i];
  }
  tick();
  if (window.setInterval) setInterval(tick, 1000);

  // Numbers count up from 0 once, about 1.2 s, easing out. Reduced motion (or no animation frames): the final value at once.
  function countUp(el, to, fmt) {
    if (!el) return;
    to = Number(to) || 0;
    if (reduce || !window.requestAnimationFrame || to <= 0) { el.textContent = fmt(to); return; }
    var t0 = null, DUR = 1200;
    el.textContent = fmt(0);
    var step = function (now) {
      if (t0 === null) t0 = now;
      var p = Math.min(1, (now - t0) / DUR), e = 1 - Math.pow(1 - p, 3);
      el.textContent = fmt(p < 1 ? to * e : to);
      if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  function drawCampaign(c) {
    if (!c) return;
    var goal = Number(c.goal_cents) || 0;
    countUp($('g-raised'), c.raised_cents, usd);
    $('g-raised').removeAttribute('data-empty');
    $('g-raised-of').textContent = 'raised of ' + usd(goal) + ' goal';
    countUp($('g-donors'), c.donors, function (n) { return Math.round(n).toLocaleString('en-US'); });
    if (c.ends_at && isFinite(Date.parse(c.ends_at))) { endsAt = Date.parse(c.ends_at); tick(); }
    countUp($('g-pct'), c.percent, function (n) { return Math.round(n) + '%'; });
    $('g-meter').classList.add('is-live');
    setBar($('g-bar'), goal ? c.raised_cents * 100 / goal : 0);
    if (!c.open && c.ends_at && Date.parse(c.ends_at) < Date.now()) $('g-raised-of').textContent = 'raised. The campaign has ended. Thank you.';
  }

  /* ---------------- ambassador teams ---------------- */
  // A person's avatar: their photo (https, or this site's own sample images) over initials in a colour from their name.
  var TINTS = ['#12307a', '#145a63', '#5b3a6e', '#8a4b1f', '#335c81', '#4f5d2f', '#7a2e3b', '#1f4d7a'];
  function tint(name) { var h = 0, t = String(name || ''); for (var i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) >>> 0; return TINTS[h % TINTS.length]; }
  function photoOf(u) {
    if (!u || /[\s"'<>]/.test(String(u))) return '';
    try { var x = new URL(String(u), location.href); return x.protocol === 'https:' || x.origin === location.origin ? x.href : ''; } catch (e) { return ''; }
  }
  function avatar(r, cls) {
    var p = photoOf(r.photo_url);
    return '<span class="g-av' + (cls ? ' ' + cls : '') + '" style="--av:' + tint(r.display_name) + '" aria-hidden="true">' + esc(initials(r.display_name)) +
      (p ? '<img src="' + esc(p) + '" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">' : '') + '</span>';
  }
  var pctOf = function (r) { return r.goal_cents ? Math.max(0, Math.min(100, Math.floor(r.raised_cents * 100 / r.goal_cents))) : 0; };
  var supporters = function (n) { n = Number(n) || 0; return n + (n === 1 ? ' supporter' : ' supporters'); };
  var raisedLine = function (r) { return '<b>' + usd(r.raised_cents) + '</b> raised' + (r.goal_cents ? ' of ' + usd(r.goal_cents) + ' goal' : ''); };
  var goalBar = function (r) { return r.goal_cents ? '<span class="g-tbar"><i style="width:' + Math.max(pctOf(r), r.raised_cents > 0 ? 2 : 0) + '%"></i></span>' : ''; };
  function rowLabel(r) {
    return r.display_name + ', rank ' + r.rank + ', ' + usd(r.raised_cents) + ' raised' + (r.goal_cents ? ' of a ' + usd(r.goal_cents) + ' goal' : '') + ', ' + supporters(r.gifts) + '. Open their team.';
  }
  // A photo that fails to load is removed, so the initials under it show.
  function photoFallback(root) {
    Array.prototype.forEach.call(root.querySelectorAll('.g-av img'), function (img) { img.addEventListener('error', function () { if (img.parentNode) img.parentNode.removeChild(img); }); });
  }
  // Top four on wide screens, top three on phones (Brandon, 3 Dec); the rest open under "See all".
  var BOARD_TOP = window.matchMedia && window.matchMedia('(max-width: 640px)').matches ? 3 : 4;
  // The top ten as a ranked list (each row opens give.html?a=<slug>; the one whose page this is is marked as current),
  // then "See all ambassadors" opens the rest as cards.
  function drawBoard(rows, current) {
    var box = $('teams'), ol = $('g-lb');
    if (!box || !ol || !Array.isArray(rows)) return;
    rows = rows.filter(function (r) { return AMB_RE.test(String(r.slug || '')); });
    box.hidden = false;
    if (!rows.length) { $('g-teams-first').hidden = false; ol.hidden = true; return; }
    var top = rows.slice(0, BOARD_TOP), rest = rows.slice(BOARD_TOP);
    ol.style.setProperty('--rows', String(Math.ceil(top.length / 2)));
    ol.innerHTML = top.map(function (r) {
      var here = current && r.slug === current;
      return '<li class="' + (r.rank <= 3 ? 'is-top' : '') + '"><a href="give.html?a=' + encodeURIComponent(r.slug) + '"' + (here ? ' aria-current="page" class="is-here"' : '') + ' aria-label="' + esc(rowLabel(r)) + '">' +
        '<span class="g-lb-rank">' + r.rank + (r.rank === 1 ? '<span class="g-trophy" aria-hidden="true">🏆</span>' : '') + '</span>' + avatar(r, r.rank <= 3 ? 'g-av-md' : '') +
        '<span class="g-lb-main"><span class="g-lb-name">' + esc(r.display_name) + '</span>' + goalBar(r) +
        '<span class="g-lb-figs"><span class="g-lb-raised">' + raisedLine(r) + '</span><span class="g-lb-gifts">' + supporters(r.gifts) + '</span></span></span>' +
        '<span class="g-lb-go" aria-hidden="true"></span></a></li>';
    }).join('');
    photoFallback(ol);
    var all = $('g-teams-all');
    if (rest.length) {
      var grid = $('g-teams-grid'), btn = $('g-teams-btn');
      grid.innerHTML = rest.map(function (r) {
        var here = current && r.slug === current;
        return '<li><a href="give.html?a=' + encodeURIComponent(r.slug) + '"' + (here ? ' aria-current="page" class="is-here"' : '') + ' aria-label="' + esc(rowLabel(r)) + '">' + avatar(r, 'g-av-lg') +
          '<span class="g-card-rank">' + r.rank + '</span><span class="g-card-name">' + esc(r.display_name) + '</span>' +
          '<span class="g-card-raised">' + raisedLine(r) + '</span>' + goalBar(r) + '<span class="g-card-sub">' + supporters(r.gifts) + '</span></a></li>';
      }).join('');
      photoFallback(grid);
      btn.textContent = 'See all ' + rows.length + ' ambassadors';
      btn.onclick = function () {
        var open = grid.hidden;
        grid.hidden = !open;
        btn.setAttribute('aria-expanded', open ? 'true' : 'false');
        btn.textContent = open ? 'Show fewer' : 'See all ' + rows.length + ' ambassadors';
      };
      all.hidden = false;
    }
  }

  /* ---------------- recent gifts ---------------- */
  var money = function (c) { c = Math.round(Number(c) || 0); return '$' + (c / 100).toLocaleString('en-US', { minimumFractionDigits: c % 100 ? 2 : 0, maximumFractionDigits: 2 }); };
  /** "just now", "5 minutes ago", "2 hours ago", "yesterday", "3 days ago", then "Dec 3". */
  function ago(iso, now) {
    var t = Date.parse(iso);
    if (!isFinite(t)) return '';
    var s = Math.max(0, ((now || Date.now()) - t) / 1000);
    if (s < 60) return 'just now';
    var m = Math.floor(s / 60); if (m < 60) return m === 1 ? '1 minute ago' : m + ' minutes ago';
    var h = Math.floor(m / 60); if (h < 24) return h === 1 ? '1 hour ago' : h + ' hours ago';
    var d = Math.floor(h / 24); if (d === 1) return 'yesterday';
    if (d < 7) return d + ' days ago';
    return new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/Los_Angeles' });
  }
  function drawRecent(list, amb) {
    var box = $('g-recent'), ol = $('g-recent-list'), more = $('g-recent-more');
    if (!box || !ol || !Array.isArray(list)) return;
    var rows = list.slice(0, 10);
    if (amb) {
      var fn = firstName(amb.display_name);
      $('g-recent-h').textContent = 'Gifts through ' + fn + (/s$/i.test(fn) ? "'" : "'s") + ' page';
      $('g-recent-sub').textContent = rows.length ? 'Newest first.' : '';
    } else if (!rows.length) return;   // the general page stays quiet until the first gift
    ol.textContent = '';
    if (!rows.length) {
      var none = doc.createElement('li');
      none.className = 'g-recent-none';
      none.textContent = 'No gifts through this page yet. Yours can be the first.';
      ol.appendChild(none);
    }
    rows.forEach(function (g) {
      var li = doc.createElement('li'), who = doc.createElement('span'), when = doc.createElement('span'), amt = doc.createElement('span');
      var name = String(g.name || '').slice(0, 40) || 'Anonymous';
      li.className = name === 'Anonymous' ? 'is-anon' : '';
      who.className = 'g-recent-who'; who.textContent = name;
      when.className = 'g-recent-when'; when.textContent = ago(g.at);
      amt.className = 'g-recent-amt'; amt.textContent = money(g.amount_cents);
      var text = doc.createElement('span'), dot = doc.createElement('span');
      text.className = 'g-recent-text';
      text.appendChild(who); text.appendChild(when);
      // A small initial in a colour from the name; a plain grey dot for Anonymous.
      dot.className = 'g-av g-av-xs'; dot.setAttribute('aria-hidden', 'true');
      if (name !== 'Anonymous') { dot.textContent = name.charAt(0).toUpperCase(); dot.style.setProperty('--av', tint(name)); }
      li.appendChild(dot); li.appendChild(text); li.appendChild(amt);
      ol.appendChild(li);
    });
    ticker(ol, more, rows.length);
    box.hidden = false;
  }

  // Recent gifts tick upward: every few seconds the top row slides out and goes to the bottom. Hover or focus pauses it,
  // a hidden tab stops it, reduced motion keeps it still. "Show all" stops it and opens the whole list.
  var TICK_SHOWS = 5, TICK_MS = 3400;
  function ticker(ol, more, n) {
    var win = ol.parentNode;
    if (n <= TICK_SHOWS) return;
    more.hidden = false;
    more.textContent = 'Show all ' + n;
    // The ticker moves rows from the top to the bottom, so the DOM order drifts from the server's newest-first order.
    // Keep the original order and put it back whenever the list opens or closes, so "Show all" reads newest first.
    var order = Array.prototype.slice.call(ol.children);
    var restore = function () { ol.style.transition = 'none'; ol.style.transform = 'none'; order.forEach(function (li) { ol.appendChild(li); }); };
    more.onclick = function () {
      var all = !win.classList.contains('is-all');
      restore();
      win.classList.toggle('is-all', all);
      more.setAttribute('aria-expanded', all ? 'true' : 'false');
      more.textContent = all ? 'Show fewer' : 'Show all ' + n;
    };
    win.classList.add('is-window');
    if (reduce || !window.setInterval) return;
    win.classList.add('is-ticking');
    var paused = false, busy = false;
    var hold = function (v) { return function () { paused = v; }; };
    win.addEventListener('mouseenter', hold(true)); win.addEventListener('mouseleave', hold(false));
    win.addEventListener('focusin', hold(true)); win.addEventListener('focusout', hold(false));
    setInterval(function () {
      if (paused || busy || doc.hidden || win.classList.contains('is-all')) return;
      var first = ol.firstElementChild;
      if (!first) return;
      busy = true;
      ol.style.transition = 'transform .8s cubic-bezier(.16, 1, .3, 1)';
      ol.style.transform = 'translateY(' + (-first.offsetHeight) + 'px)';
      setTimeout(function () {
        ol.style.transition = 'none';
        if (win.classList.contains('is-all')) { busy = false; return; }   // opened mid-slide: restore() already reset it
        ol.appendChild(first);
        ol.style.transform = 'none';
        busy = false;
      }, 820);
    }, TICK_MS);
  }

  function drawAmbassador(a) {
    var box = $('g-amb');
    if (!box || !a) return;
    var face = $('g-amb-face');
    face.textContent = initials(a.display_name);
    if (photoOf(a.photo_url)) {
      var img = new Image();
      img.alt = '';
      img.referrerPolicy = 'no-referrer';
      img.onload = function () { face.textContent = ''; face.appendChild(img); };
      img.src = photoOf(a.photo_url);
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
    // Their own goal, prominent: "$8,640" big, "of $10,000 goal", the bar, then "86%" and "23 supporters".
    var fn0 = firstName(a.display_name), pct = pctOf(a), own = fn0 + (/s$/i.test(fn0) ? "'" : "'s");
    face.style.setProperty('--av', tint(a.display_name));
    $('g-amb-raised').textContent = usd(a.raised_cents);
    $('g-amb-of').textContent = a.goal_cents ? 'of ' + usd(a.goal_cents) + ' goal' : 'raised so far';
    $('g-amb-goal-k').textContent = a.goal_cents ? own + ' goal' : own + ' team';
    $('g-amb-pct').textContent = a.goal_cents ? pct + '%' : '';
    $('g-amb-gifts').textContent = supporters(a.gifts);
    var bar = $('g-amb-bar');
    if (a.goal_cents) { bar.setAttribute('aria-label', usd(a.raised_cents) + ' of ' + usd(a.goal_cents) + ', ' + pct + '%'); setBar(bar, a.raised_cents * 100 / a.goal_cents); } else bar.hidden = true;
    box.hidden = false;
    var fn = firstName(a.display_name);
    $('g-hero-give').textContent = 'Give with ' + fn;
    $('g-amb-give').textContent = 'Give with ' + fn;
    // On an ambassador's page their gifts come right after their card, then the campaign.
    var recent = $('g-recent');
    if (recent && box.parentNode && box.nextSibling !== recent) box.parentNode.insertBefore(recent, box.nextSibling);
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
        var card = ref.slug && ref.show && j.campaign ? j.ambassador : null;
        drawBoard(j.leaderboard, card ? card.slug : '');
        if (ref.slug && j.campaign) {
          if (!j.ambassador) { forget(); tagLinks(''); }   // not (or no longer) an approved ambassador: give normally
          else if (ref.show) drawAmbassador(j.ambassador);
        }
        if (j.campaign) drawRecent(card ? (card.recent || []) : j.recent, card);
      })
      .catch(function () { /* the static goal and date stay */ });

    fetch('/api/donation-settings').then(function (r) { return r.ok ? r.json() : null; }).then(function (c) {
      var f = c && c.ok && c.founders;
      if (!f || typeof f.open !== 'number') return;
      $('g-seats').textContent = f.open > 0 ? f.open + ' of ' + (f.total || 18) + ' seats are still open.' : 'Every seat is taken. Thank you, founders.';
      var ls = $('g-ledger-seats');
      if (ls && typeof f.taken === 'number') ls.textContent = f.open > 0 ? f.taken + ' of ' + (f.total || 18) + ' seats taken' : 'All ' + (f.total || 18) + ' seats are taken';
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
      // Brandon 7 Dec: plays by itself (muted, looping: browsers only allow silent autoplay), with a "Tap for sound"
      // button. A tap restarts it from the beginning with sound and normal controls. When it ends, the button comes
      // back ("Watch again with sound"). Reduced-motion users get no autoplay; the button starts it instead.
      el = doc.createElement('video');
      el.src = src; el.playsInline = true; el.setAttribute('playsinline', ''); el.preload = 'auto';
      el.muted = true; el.defaultMuted = true; el.setAttribute('muted', ''); el.loop = true;
      var poster = fig.querySelector('img');
      if (posterUrl && /^https:\/\//.test(posterUrl)) el.poster = posterUrl; else if (poster) el.poster = poster.currentSrc || poster.src;
      el.setAttribute('aria-label', title);
    } else return;
    fig.innerHTML = '';
    fig.appendChild(el);
    fig.classList.add('is-live');
    if (el.tagName !== 'VIDEO') return;
    var still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var btn = doc.createElement('button');
    btn.type = 'button'; btn.className = 'g-sound';
    btn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor"/><path d="M16 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg><span>' + (still ? 'Play with sound' : 'Tap for sound') + '</span>';
    fig.appendChild(btn);
    function withSound() {
      el.loop = false; el.muted = false; el.controls = true;
      try { el.currentTime = 0; } catch (e) {}
      var p = el.play(); if (p && p.catch) p.catch(function () {});
      btn.hidden = true;
    }
    btn.addEventListener('click', withSound);
    el.addEventListener('click', function () { if (el.muted) withSound(); });
    el.addEventListener('ended', function () {
      el.controls = false;
      btn.querySelector('span').textContent = 'Watch again with sound';
      btn.hidden = false;
    });
    if (!still) { var p0 = el.play(); if (p0 && p0.catch) p0.catch(function () {}); }
  }
  video();
  window.JDFGive = { ago: ago };   // for tests

  /* ---------------- sticky give bar ---------------- */
  (function sticky() {
    var bar = $('g-sticky');
    if (!bar || !('IntersectionObserver' in window)) return;
    var watched = [$('g-hero-cta'), $('g-final'), $('g-amb-give')].filter(Boolean);
    var seen = new Set();
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) { if (e.isIntersecting) seen.add(e.target); else seen.delete(e.target); });
      bar.classList.toggle('is-off', seen.size > 0);
    });
    watched.forEach(function (el) { io.observe(el); });
  })();
  // Community voices (3 Dec): hide the "coming soon" note once js/voices.js has drawn a testimonial.
  (function () {
    var mount = doc.querySelector ? doc.querySelector('[data-voices]') : null, soon = $('g-voices-soon');
    if (!mount || !soon) return;
    var check = function () { if (mount.children.length) soon.hidden = true; };
    if (window.MutationObserver) new MutationObserver(check).observe(mount, { childList: true });
    check();
  })();
})();
