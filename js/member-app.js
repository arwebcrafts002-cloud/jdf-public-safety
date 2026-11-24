/* ============================================================
   JDF PUBLIC SAFETY: MEMBER APP SHELL
   account.html only. Load after the Supabase client and js/config.js,
   and BEFORE js/portal.js.

   - Switches between the five sections (Home, Classes, My giving,
     Ambassador, Profile) by the address hash: #home, #classes,
     #giving, #ambassador, #profile.
     Every section has its own link, and Back works. trainings.html
     forwards to #classes.
   - Draws Home from what js/portal.js reports (profile, classes,
     giving). It reads nothing from the database itself, and it never
     decides who may see what: the database and api/donor-*.js do.
   - Demo mode, for looking at the screens without any live service:
     add ?demo=1 to the address ON localhost OR 127.0.0.1 ONLY. It swaps
     the Supabase client and the /api calls for in-memory sample data.
     On any other host the flag is ignored. Variants: &as=pending (an
     account waiting for approval, no gifts), &signed=out (sign-in
     screen first), &amb=none|pending|approved|paused (the Ambassador
     section's states; default approved, or none with as=pending).
   ============================================================ */
(function () {
  'use strict';

  var doc = document, body = doc.body;
  var ROUTES = ['home', 'classes', 'giving', 'ambassador', 'profile'];
  var TITLES = { home: 'Home', classes: 'Classes', giving: 'My giving', ambassador: 'Ambassador', profile: 'Profile' };
  var TZ = 'America/Los_Angeles';
  var $ = function (s, c) { return (c || doc).querySelector(s); };
  var $$ = function (s, c) { return Array.prototype.slice.call((c || doc).querySelectorAll(s)); };
  var esc = function (v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var usd = function (c) { c = Number(c || 0); return '$' + (c / 100).toLocaleString('en-US', { minimumFractionDigits: c % 100 ? 2 : 0, maximumFractionDigits: 2 }); };

  /* ---------------- demo mode (localhost only) -------------- */
  function demoAllowed(host, search) {
    return /^(localhost|127\.0\.0\.1|\[::1\])$/.test(String(host || '')) && /[?&]demo=1(&|$)/.test(String(search || ''));
  }
  var DEMO = demoAllowed(location.hostname, location.search);

  /* Lane match2: the confirmation link from "Gave with another email?" is account?link_email=<token>. Take the token
     out of the address bar at once (it stays in this tab's session storage so it survives signing in). */
  var LINK_KEY = 'jdf_link_email';
  (function () {
    var m = /[?&]link_email=([0-9a-f]{64})(&|$)/i.exec(location.search);
    if (!m) return;
    try { sessionStorage.setItem(LINK_KEY, m[1].toLowerCase()); } catch (e) { /* private mode: the link then only works while signed in */ window.JDF_LINK_TOKEN = m[1].toLowerCase(); }
    try { history.replaceState(null, '', location.pathname + location.search.replace(/([?&])link_email=[0-9a-f]+&?/i, '$1').replace(/[?&]$/, '') + location.hash); } catch (e) { /* old browser */ }
  })();
  if (DEMO) installDemo();

  var reduce = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  if (!reduce && doc.documentElement) doc.documentElement.classList.add('js-m-anim');

  /* ---------------- sections -------------------------------- */
  var entered = false;
  var state = { email: '', profile: null, classes: null, giving: null, campaign: null, ambassador: null };

  function hashRoute() { var h = String(location.hash || '').replace(/^#/, ''); return ROUTES.indexOf(h) >= 0 ? h : null; }
  function goParam() { var m = /[?&]go=([a-z]+)/.exec(location.search); return m && ROUTES.indexOf(m[1]) >= 0 ? m[1] : null; }

  function route(name, focus) {
    if (ROUTES.indexOf(name) < 0) name = 'home';
    $$('[data-panel]').forEach(function (p) { p.hidden = p.getAttribute('data-panel') !== name; });
    $$('[data-route]').forEach(function (a) {
      if (a.getAttribute('data-route') === name) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    doc.title = TITLES[name] + ' | JDF Members';
    window.scrollTo(0, 0);
    if (focus) { var h = $('[data-panel="' + name + '"] h1'); if (h) try { h.focus({ preventScroll: true }); } catch (e) { h.focus(); } }
  }

  window.addEventListener('hashchange', function () {
    if (!entered) return;
    var r = hashRoute();
    if (r) route(r, true);
  });

  // A shortcut that points inside a section (Home: "Year-end statement") opens the section, then scrolls to the part.
  doc.addEventListener('click', function (e) {
    var a = e.target && e.target.closest ? e.target.closest('[data-jump]') : null;
    if (!a) return;
    var id = a.getAttribute('data-jump');
    setTimeout(function () { var el = doc.getElementById(id); if (el && !el.hidden) el.scrollIntoView({ block: 'start' }); }, 30);
  });

  /** portal.js calls this once the person is signed in. */
  function enter(info) {
    if (entered) return;
    entered = true;
    state.email = (info && info.email) || '';
    body.classList.add('is-member');
    var linkTok = linkToken();
    var go = goParam(), r = linkTok ? 'giving' : (hashRoute() || go || 'home');
    // Tidy the URL. Drop ?go= (set by trainings.html after an email link) and show the section in the hash.
    var search = location.search.replace(/([?&])go=[a-z]+&?/, '$1').replace(/[?&]$/, '');
    try { history.replaceState(null, '', location.pathname + search + '#' + r); } catch (e) { /* file:// or old browser */ }
    route(r, false);
    var demo = $('#m-demo');
    if (demo && DEMO) demo.hidden = false;
    render();
    linkEmail(linkTok);
  }

  /** portal.js reports what it loaded: 'profile', 'classes', 'giving', 'campaign' or 'ambassador'. */
  function update(kind, data) {
    state[kind] = data;
    if (entered) render();
  }

  /* ---------------- Home ------------------------------------ */
  var skel = function () { return '<span class="m-skel tall"></span><span class="m-skel w80"></span><span class="m-skel w60"></span>'; };
  var pill = function (cls, text) { return '<span class="p-pill ' + cls + '">' + esc(text) + '</span>'; };

  function render() {
    var p = state.profile, g = state.giving && !state.giving.error ? state.giving : null;
    var name = (p && p.full_name) || (g && g.name) || '';
    var nameEl = $('#m-name'), hello = $('#m-hello');
    if (nameEl) nameEl.textContent = name || state.email;
    if (hello) hello.textContent = name ? 'Welcome, ' + name.split(' ')[0] : 'Welcome';
    renderStatus(p);
    renderNext(state.classes);
    renderGive(state.giving);
    renderCampaign(state.campaign, state.ambassador);
    renderAmbTools(state.ambassador);
  }

  /* Lane flyer: "Show my QR code" and "Print my flyer" under the share buttons on the Ambassador tab (approved only).
     The QR is drawn offline by js/vendor/qrcode.js (loaded on first use) and can be saved as a PNG from a canvas. */
  var qrLoad = null;
  function loadQr() {
    if (window.JDFQR) return Promise.resolve();
    if (!qrLoad) qrLoad = new Promise(function (ok, bad) {
      var s = doc.createElement('script'); s.src = 'js/vendor/qrcode.js?v=1'; s.onload = ok; s.onerror = function () { qrLoad = null; bad(new Error('qr')); };
      doc.head.appendChild(s);
    });
    return qrLoad;
  }
  function qrPng(link) {
    var m = window.JDFQR.matrix(link, 'Q'), n = m.length, quiet = 4, t = n + quiet * 2, px = Math.ceil(1024 / t), c = doc.createElement('canvas');
    c.width = c.height = t * px;
    var x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.fillStyle = '#0b1329';
    for (var r = 0; r < n; r++) for (var k = 0; k < n; k++) if (m[r][k]) x.fillRect((k + quiet) * px, (r + quiet) * px, px, px);
    return c;
  }
  function renderAmbTools(a) {
    var card = $('.a-linkcard'), box = $('.a-tools');
    if (!card) return;
    if (!a || a.status !== 'approved' || !a.link || !a.slug) { if (box) box.hidden = true; return; }
    if (!box) {
      box = doc.createElement('div'); box.className = 'a-tools';
      box.innerHTML = '<div class="a-share" aria-label="QR code and flyer"><button type="button" class="a-sh" data-t="a-qr-btn" aria-expanded="false" aria-controls="a-qr-panel">Show my QR code</button>' +
        '<a class="a-sh" data-t="a-flyer" target="_blank" rel="noopener">Print my flyer</a></div>' +
        '<div id="a-qr-panel" data-t="a-qr-panel" hidden style="text-align:center;padding:14px 0 4px"><div data-t="a-qr-img" style="width:min(260px,70vw);margin:0 auto"></div>' +
        '<p style="margin:10px 0 0;font-size:13.5px">Anyone who scans this opens your page. Great for a screen, a sign or a printed note.</p>' +
        '<p data-t="a-qr-msg" class="p-msg" role="status" style="margin:6px 0 0"></p>' +
        '<button type="button" class="a-sh" data-t="a-qr-dl" style="margin:10px auto 0;max-width:240px">Download as PNG</button></div>';
      card.appendChild(box);
      $('[data-t="a-qr-btn"]', box).addEventListener('click', function () {
        var panel = $('[data-t="a-qr-panel"]', box), open = panel.hidden, msg = $('[data-t="a-qr-msg"]', box);
        panel.hidden = !open; this.setAttribute('aria-expanded', String(open)); this.textContent = open ? 'Hide my QR code' : 'Show my QR code';
        if (!open) return;
        msg.textContent = '';
        loadQr().then(function () {
          $('[data-t="a-qr-img"]', box).innerHTML = window.JDFQR.svg($('#a-link').value, { level: 'Q', label: 'QR code for your personal link' });
        }, function () { msg.textContent = 'The QR code could not be drawn. Please reload the page.'; });
      });
      $('[data-t="a-qr-dl"]', box).addEventListener('click', function () {
        var msg = $('[data-t="a-qr-msg"]', box), link = $('#a-link').value, slug = (state.ambassador && state.ambassador.slug) || 'ambassador';
        loadQr().then(function () {
          var c = qrPng(link);
          var save = function (blob) {
            var u = URL.createObjectURL(blob), l = doc.createElement('a'); l.href = u; l.download = 'jdf-qr-' + slug + '.png';
            doc.body.appendChild(l); l.click(); l.remove(); setTimeout(function () { URL.revokeObjectURL(u); }, 4000);
            msg.textContent = 'Saved.';
          };
          if (c.toBlob) c.toBlob(function (b) { if (b) save(b); else msg.textContent = 'Could not save the image. Press and hold the QR code to save it.'; }, 'image/png');
          else msg.textContent = 'Press and hold the QR code to save it.';
        }, function () { msg.textContent = 'The QR code could not be drawn. Please reload the page.'; });
      });
    }
    box.hidden = false;
    $('[data-t="a-flyer"]', box).href = 'flyer.html?a=' + encodeURIComponent(a.slug);
    var img = $('[data-t="a-qr-img"]', box), panel = $('[data-t="a-qr-panel"]', box);
    if (img && panel && !panel.hidden && window.JDFQR) img.innerHTML = window.JDFQR.svg(a.link, { level: 'Q', label: 'QR code for your personal link' });
  }

  /* Lane campaign: the year-end campaign on Home, with the member's own ambassador totals when they have a page. */
  function renderCampaign(c, a) {
    var box = $('#m-camp');
    if (!box) return;
    if (!c) { box.hidden = true; return; }
    box.hidden = false;
    var goal = Number(c.goal_cents) || 0, pct = goal ? Math.min(100, c.raised_cents * 100 / goal) : 0;
    $('#m-camp-raised').textContent = usd(c.raised_cents);
    $('#m-camp-of').textContent = 'raised of ' + usd(goal) + ' goal';
    $('#m-camp-days').textContent = c.days_left > 0 ? c.days_left + (c.days_left === 1 ? ' day left' : ' days left') : 'Ended';
    var bar = $('#m-camp-bar');
    bar.setAttribute('aria-valuenow', String(Math.floor(pct)));
    bar.querySelector('i').style.width = (pct > 0 ? Math.max(pct, 1.5) : 0) + '%';
    var foot = $('#m-camp-foot');
    if (a && a.status === 'approved') {
      foot.innerHTML = '<p><b>' + esc(usd(a.raised_cents)) + '</b> through your link, ' + esc(a.gifts) + (a.gifts === 1 ? ' gift' : ' gifts') + '.</p><a class="m-btn small" href="#ambassador">Share your link</a>';
    } else if (a && a.status === 'pending') {
      foot.innerHTML = '<p>Your ambassador application is waiting for approval.</p><a class="m-text-link" href="#ambassador">See it</a>';
    } else {
      foot.innerHTML = '<p>Raise money with your own page and link.</p><a class="m-btn small ghost" href="#ambassador">Become an ambassador</a>';
    }
  }

  function renderStatus(p) {
    var el = $('#m-status');
    if (!el) return;
    if (!p) { el.innerHTML = '<span class="m-skel w60"></span>'; return; }
    el.innerHTML = p.status === 'approved' ? pill('ok', 'Approved member') + '<span>You can register for classes.</span>'
      : p.status === 'blocked' ? pill('bad', 'Classes not available') + '<span>This account cannot register for classes. Call (213) 260-0061 with questions.</span>'
      : pill('wait', 'Waiting for approval') + '<span>You can request a seat and join the class interest list now. We confirm your seats once your account is approved.</span>';
  }

  function dateTile(d) {
    return '<div class="m-date" aria-hidden="true"><small>' + esc(d.dow) + '</small><b>' + esc(d.day) + '</b><span>' + esc(d.mon) + '</span></div>';
  }

  function renderNext(c) {
    var el = $('#m-next');
    if (!el) return;
    if (!c) { el.innerHTML = skel(); return; }
    if (c.error) { el.innerHTML = '<p class="m-empty-line">The schedule could not be loaded. Please try again in a minute.</p>'; return; }
    var n = c.next;
    if (n) {
      el.innerHTML = '<div class="m-next-body">' + dateTile(n) + '<div><h3>' + esc(n.title) + '</h3><p>' + esc(n.date) + ', ' + esc(n.time) + '</p>' +
        '<div class="m-row">' + (n.status === 'confirmed' ? pill('ok', 'Seat confirmed') : n.status === 'requested' ? pill('wait', 'Requested') : pill('wait', 'On the waitlist')) + '</div>' +
        '<p style="margin-top:10px;font-size:14px;">' + esc(n.place) + '</p></div></div>';
      return;
    }
    var s = c.suggest;
    el.innerHTML = s
      ? '<p class="m-empty-line">You have no upcoming classes. Next on the schedule: <b style="color:var(--m-ink);">' + esc(s.title) + '</b>, ' + esc(s.date) + '.</p>'
      : '<p class="m-empty-line">No dates yet. Join the interest list in Classes and we will email you when dates are posted.</p>';
  }

  function renderGive(d) {
    var el = $('#m-give');
    if (!el) return;
    if (!d) { el.innerHTML = skel(); return; }
    if (d.error) { el.innerHTML = '<p class="m-empty-line">' + esc(d.error) + '</p>'; return; }
    var subs = (d.subscriptions || []).filter(function (s) { return !(s.canceled_at || s.canceled_date) && (s.active || s.paused); });
    var monthly = subs.length
      ? subs.map(function (s) { return usd(s.amount_cents) + ' a month' + (s.paused ? ', paused' : ''); }).join('; ')
      : 'None';
    var rows = [['Monthly gift', monthly], ['All time', usd(d.lifetime_cents)]];
    if (d.founder_number) rows.push(['Founders Club', 'Seat No. ' + d.founder_number + ' of 18']);
    el.innerHTML = '<span class="m-figure">' + esc(usd(d.year_total_cents)) + '</span><span class="m-figure-label">Given in ' + esc(d.this_year || new Date().getFullYear()) + '</span>' +
      '<dl>' + rows.map(function (r) { return '<div><dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd></div>'; }).join('') + '</dl>';
  }

  /* ---------------- Gave with another email? Link it (lane match2) ----------------
     A card at the bottom of My giving. The member types another address; the server (api/donor-giving.js,
     link_email_request) emails a single-use link to THAT address and says nothing about whether it has gifts. Opening
     the link while signed in as the same member (link_email_confirm) joins that address to this account. This only
     draws what the server answers. */
  function linkToken() {
    var t = window.JDF_LINK_TOKEN || '';
    try { t = sessionStorage.getItem(LINK_KEY) || t; } catch (e) { /* private mode */ }
    return /^[0-9a-f]{64}$/.test(t) ? t : '';
  }
  function linkText(j) {
    var e = j && j.error;
    return e === 'bad_email' ? 'That does not look like an email address.'
      : e === 'same_email' ? 'That is already the email address on this account.'
      : e === 'rate_limited' ? 'You have asked a few times already. Please try again in an hour.'
      : e === 'email_not_confirmed' ? 'Confirm the email address on this account first, then you can link another.'
      : e === 'not_signed_in' ? 'Please sign in again.'
      : e === 'bad_token' ? 'This link is not valid. Ask for a new one below.'
      : e === 'wrong_member' ? 'This link was requested from a different account. Sign in with the account that asked for it, or ask for a new link from this one.'
      : e === 'link_used' ? 'This link was already used. If the gifts are not showing, write to info@lajdf.com.'
      : e === 'link_expired' ? 'This link expired (they last 24 hours). Ask for a new one below.'
      : 'That did not work. Please try again, or write to info@lajdf.com.';
  }
  function linkEmail(token) {
    var card = $('#g-link'), form = $('#g-link-form');
    if (!card || !form) return;
    if (!form.getAttribute('data-wired')) {
      form.setAttribute('data-wired', '1');
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        var inp = $('#g-link-email'), msg = $('#g-link-msg'), btn = form.querySelector('button[type=submit]');
        var v = String(inp.value || '').trim();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) { msg.className = 'p-msg bad'; msg.textContent = linkText({ error: 'bad_email' }); return; }
        btn.disabled = true; msg.className = 'p-msg'; msg.textContent = 'Sending...';
        window.JDF_APP.api('/api/donor-giving', { action: 'link_email_request', email: v }).then(function (j) {
          btn.disabled = false;
          if (j.ok) { inp.value = ''; msg.className = 'p-msg ok'; msg.textContent = 'We sent a confirmation link to that address. Open it from that inbox to finish. Nothing is linked until you do.'; }
          else { msg.className = 'p-msg bad'; msg.textContent = linkText(j); }
        });
      });
    }
    if (!token) return;
    var out = $('#g-link-msg');
    try { sessionStorage.removeItem(LINK_KEY); } catch (e) { /* private mode */ }
    window.JDF_LINK_TOKEN = '';
    out.className = 'p-msg'; out.textContent = 'Linking that email address...';
    var call = window.JDF_APP.api ? window.JDF_APP.api('/api/donor-giving', { action: 'link_email_confirm', token: token }) : Promise.resolve({ ok: false });
    call.then(function (j) {
      if (j.ok) {
        out.className = 'p-msg ok';
        out.innerHTML = 'Linked. Gifts given with ' + esc(j.email) + ' now count here. <button type="button" class="m-text-link">Show my updated giving</button>';
        var b = out.querySelector('button'); if (b) b.addEventListener('click', function () { location.reload(); });
      } else { out.className = 'p-msg bad'; out.textContent = linkText(j); }
      var c = $('#g-link'); if (c && c.scrollIntoView) c.scrollIntoView({ block: 'center' });
    });
  }

  /* ---------------- demo data -------------------------------- */
  // Everything below runs only in demo mode on localhost. Sample data, clearly marked on screen.
  function installDemo() {
    var q = new URLSearchParams(location.search);
    var fake = makeFake({ as: q.get('as') || 'approved', amb: q.get('amb') || '', signedIn: q.get('signed') !== 'out', now: Date.now() });
    window.supabase = { createClient: function () { return fake.client; } };
    var realFetch = window.fetch ? window.fetch.bind(window) : null;
    window.fetch = function (url, opts) {
      var u = String(url);
      if (/^\/api\//.test(u)) return fake.api(u, opts || {}).then(function (o) { return new Response(JSON.stringify(o.body), { status: o.status, headers: { 'Content-Type': 'application/json' } }); });
      return realFetch(url, opts);
    };
  }

  /**
   * An in-memory stand-in for the Supabase client and the /api/donor-* and /api/training-notify calls, with the
   * same access rules as the real ones where the screens depend on them: the schedule only for an approved member,
   * and a class location only for a CONFIRMED seat from 48 hours before class (the default reveal window).
   */
  function makeFake(o) {
    o = o || {};
    var now = o.now || Date.now(), H = 3600000, D = 24 * H, REVEAL_H = 48;
    var signedIn = o.signedIn !== false, pending = o.as === 'pending';
    var P = function (v) { return new Promise(function (res) { setTimeout(function () { res(v); }, 60); }); };
    var iso = function (t) { return new Date(t).toISOString(); };
    var laOffset = function (t) {
      var m = /GMT([+-]\d+)/.exec(new Intl.DateTimeFormat('en-US', { timeZone: TZ, timeZoneName: 'shortOffset' }).format(new Date(t)));
      return m ? Number(m[1]) : -8;
    };
    // Wall-clock time in Los Angeles, dayOffset days from now.
    var laAt = function (dayOffset, hour, minute) {
      var p = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now + dayOffset * D)).split('-').map(Number);
      var utc = Date.UTC(p[0], p[1] - 1, p[2], hour, minute || 0);
      return utc - laOffset(utc) * H;
    };
    var laYear = function (t) { return Number(new Date(t).toLocaleDateString('en-US', { timeZone: TZ, year: 'numeric' })); };

    var user = { id: 'demo-member', email: pending ? 'avi.levin@example.org' : 'dana.cohen@example.org' };
    var session = { access_token: 'demo', user: user };
    var profile = pending
      ? { id: user.id, email: user.email, full_name: 'Avi Levin', phone: '(310) 555-0187', status: 'pending', role: 'member' }
      : { id: user.id, email: user.email, full_name: 'Dana Cohen', phone: '(310) 555-0142', status: 'approved', role: 'member' };

    var tracks = {
      women: { name: 'Self-defense for women', audience: 'Women' }, awareness: { name: 'Awareness', audience: 'Everyone' },
      adults: { name: 'Self-defense', audience: 'Adults' }, firearms: { name: 'Firearms safety', audience: 'Adults' }, kids: { name: 'Self-defense for kids', audience: 'Kids' },
    };
    // s6 (a draft) and s7 (scheduled to post in five days) exist only for staff: like db/calendar.sql, members never get them.
    var sessions = [
      { id: 's1', track: 'women', title: null, start: laAt(1, 18, 30), mins: 90, capacity: 12, others: 8, area: 'West Los Angeles', aud: 'women', cat: 'self-defense' },
      { id: 's2', track: 'awareness', title: null, start: laAt(5, 10, 0), mins: 120, capacity: 16, others: 16, area: 'Los Angeles', aud: 'everyone', cat: 'situational-awareness' },
      { id: 's3', track: 'adults', title: null, start: laAt(8, 18, 30), mins: 90, capacity: 12, others: 7, area: 'West Los Angeles', aud: 'everyone', cat: 'self-defense' },
      { id: 's4', track: 'firearms', title: null, start: laAt(12, 10, 0), mins: 120, capacity: 8, others: 2, area: '', aud: 'everyone', cat: 'firearms-safety' },
      { id: 's5', track: 'kids', title: null, start: laAt(15, 16, 0), mins: 60, capacity: 10, others: 4, area: 'Los Angeles', aud: 'kids', cat: 'self-defense' },
      { id: 's6', track: 'awareness', title: 'Neighborhood safety night', start: laAt(9, 19, 0), mins: 90, capacity: 40, others: 0, area: 'West Los Angeles', aud: 'everyone', cat: 'community-event', status: 'draft' },
      { id: 's7', track: 'kids', title: 'Teen martial arts', start: laAt(19, 16, 0), mins: 60, capacity: 12, others: 0, area: 'Los Angeles', aud: 'teens', cat: 'martial-arts', publish: now + 5 * D },
    ].map(function (s) {
      return { id: s.id, title: s.title, starts_at: iso(s.start), ends_at: iso(s.start + s.mins * 60000), capacity: s.capacity, price_cents: 0, area: s.area || null,
        status: s.status || 'scheduled', reveal_at: iso(s.start - REVEAL_H * H), training_tracks: tracks[s.track], _others: s.others,
        audience: s.aud, category: s.cat, publish_at: s.publish ? iso(s.publish) : null };
    });
    var listed = function (s) { return s.status === 'scheduled' && (!s.publish_at || Date.parse(s.publish_at) <= now); };
    var byId = {};
    sessions.forEach(function (s) { byId[s.id] = s; });
    var locs = sessions.map(function (s) { return { session_id: s.id, venue: 'Sample Community Hall', address: '1234 Sample Street, Los Angeles', arrival_notes: 'Demo data. Check in at the front desk.' }; });
    var regs = pending ? [] : [{ session_id: 's1', status: 'confirmed', payment_status: 'not_required', user_id: user.id }, { session_id: 's2', status: 'waitlist', payment_status: 'not_required', user_id: user.id }];
    var regOf = function (sid) { return regs.filter(function (r) { return r.session_id === sid && r.status !== 'cancelled'; })[0]; };
    var approved = function () { return profile.status === 'approved'; };
    var notBlocked = function () { return profile.status === 'approved' || profile.status === 'pending'; };
    var interest = null;   // class_interest row (demo)
    var taken = function (s) { var r = regOf(s.id); return s._others + (r && r.status === 'confirmed' ? 1 : 0); };

    function rows(table) {
      if (table === 'profiles') return [profile];
      if (table === 'training_sessions') return notBlocked() ? sessions.filter(function (s) { return listed(s) && Date.parse(s.starts_at) > now - D; }) : [];
      if (table === 'registrations') return regs;
      if (table === 'class_interest') return interest ? [interest] : [];
      if (table === 'session_locations') {
        return locs.filter(function (l) {
          var s = byId[l.session_id], r = regOf(l.session_id), start = s ? Date.parse(s.starts_at) : 0;
          return approved() && r && r.status === 'confirmed' && s.status === 'scheduled' && now >= start - REVEAL_H * H && start > now - D;
        });
      }
      return [];
    }
    function query(table) {
      var tests = [], single = false;
      var q = {
        select: function () { return q; }, order: function () { return q; },
        eq: function (c, v) { tests.push(function (r) { return String(r[c]) === String(v); }); return q; },
        neq: function (c, v) { tests.push(function (r) { return String(r[c]) !== String(v); }); return q; },
        gt: function (c, v) { tests.push(function (r) { return String(r[c]) > String(v); }); return q; },
        maybeSingle: function () { single = true; return q; },
        then: function (res, rej) {
          var out = rows(table).filter(function (r) { return tests.every(function (t) { return t(r); }); }).map(function (r) { return JSON.parse(JSON.stringify(r)); });
          return P({ data: single ? (out[0] || null) : out, error: null }).then(res, rej);
        },
      };
      return q;
    }
    function rpc(name, a) {
      if (name === 'session_availability') return { data: notBlocked() ? sessions.filter(listed).map(function (s) { return { session_id: s.id, taken: taken(s) }; }) : [], error: null };
      if (name === 'register_for_session') {
        if (!notBlocked()) return { data: null, error: { message: 'not_approved' } };
        var s = byId[a.p_session];
        if (!s || !listed(s) || Date.parse(s.starts_at) <= now) return { data: null, error: { message: 'session_unavailable' } };
        var r = regOf(s.id);
        if (!approved()) {   // a pending account: stored as a request, no seat until approval
          if (r) r.status = r.status === 'confirmed' ? r.status : 'requested'; else regs.push({ session_id: s.id, status: 'requested', payment_status: 'not_required', user_id: user.id });
          return { data: regOf(s.id).status, error: null };
        }
        if (r && r.status === 'confirmed') return { data: 'confirmed', error: null };
        var st = taken(s) < s.capacity ? 'confirmed' : 'waitlist';
        if (r) r.status = st; else regs.push({ session_id: s.id, status: st, payment_status: 'not_required', user_id: user.id });
        return { data: st, error: null };
      }
      if (name === 'cancel_registration') { regs.forEach(function (r) { if (r.session_id === a.p_session) r.status = 'cancelled'; }); return { data: null, error: null }; }
      if (name === 'set_class_interest') {
        interest = { user_id: user.id, programs: (a.p_programs || []).filter(function (x) { return ['civilian', 'women', 'firearms', 'kids', 'not_sure'].indexOf(x) >= 0; }), level: a.p_level || null, note: a.p_note || null };
        return { data: null, error: null };
      }
      if (name === 'update_my_profile') { profile.full_name = a.p_full_name; profile.phone = a.p_phone; return { data: null, error: null }; }
      return { data: null, error: { message: 'unknown_rpc' } };
    }
    var client = {
      auth: {
        getSession: function () { return P({ data: { session: signedIn ? session : null }, error: null }); },
        signInWithPassword: function () { signedIn = true; return P({ data: { session: session, user: user }, error: null }); },
        signUp: function () { return P({ data: { session: null, user: null }, error: null }); },
        resetPasswordForEmail: function () { return P({ data: {}, error: null }); },
        updateUser: function () { return P({ data: { user: user }, error: null }); },
        signOut: function () { signedIn = false; return P({ error: null }); },
        onAuthStateChange: function () { return { data: { subscription: { unsubscribe: function () {} } } }; },
      },
      from: query,
      rpc: function (name, a) { return P(rpc(name, a || {})); },
    };

    /* giving */
    var funds = { general: 'Where it is needed most', k9: 'K-9 explosive detection', patrol: 'Patrol hours on the street' };
    var gifts = [];
    if (!pending) {
      for (var m = 0; m < 9; m++) gifts.push({ t: laAt(-12 - m * 30, 9, 0), cents: 3600, fund: 'general', freq: 'monthly' });
      gifts.push({ t: laAt(-131, 14, 0), cents: 18000, fund: 'k9', freq: 'once' });
      gifts.push({ t: laAt(-402, 11, 0), cents: 36000, fund: 'patrol', freq: 'once' });
    }
    var giftViews = gifts.sort(function (a, b) { return b.t - a.t; }).map(function (g, i) {
      var id = 'd0000000-0000-4000-8000-' + String(100000000000 + i);
      return { id: id, paid_at: iso(g.t), amount_cents: g.cents, refunded_cents: 0, net_cents: g.cents, status: 'completed', frequency: g.freq, fund: g.fund,
        fund_label: funds[g.fund], founder_number: null, receipt_id: 'JDF-DEMO' + (101 + i), year: laYear(g.t) };
    });
    var subs = pending ? [] : [{ id: 'demo-sub-1', amount_cents: 3600, status: 'ACTIVE', fund: 'general', fund_label: funds.general, created_at: iso(laAt(-282, 9, 0)), canceled_at: null, active: true, paused: false }];
    var prefs = { newsletter: !pending, alerts: false };
    var linkAsks = 0;
    var cards = [{ id: 'ccof:demo-visa', brand: 'Visa', last4: '4242', exp_month: 12, exp_year: 2028, expired: false }];   // the monthly gift's card (sample)
    var nextBill = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(laAt(18, 9, 0)));
    // Lane campaign: the member's ambassador page in the demo. &amb=none|pending|approved|paused.
    var ambState = o.amb || (pending ? 'none' : 'approved');
    var amb = ambState === 'none' ? null : {
      slug: 'dana-cohen', display_name: 'Dana Cohen', bio: 'Our street had three car break-ins in a month. Since JDF patrols started coming by at night, my kids walk home without me worrying. Help me keep them on the street.',
      photo_url: null, goal_cents: 500000, status: ambState, show_on_leaderboard: true, raised_cents: ambState === 'pending' ? 0 : 126000, gifts: ambState === 'pending' ? 0 : 7,
      last_gift_at: ambState === 'pending' ? null : iso(now - 2 * H), link: 'https://www.lajdf.com/give?a=dana-cohen', created_at: iso(now - 6 * D), approved_at: ambState === 'pending' ? null : iso(now - 5 * D),
    };

    var invited = [{ name: 'Casey Sample', email: 'casey@example.org', status: 'approved', invited_at: iso(now - 9 * D) }, { name: 'Jordan Sample', email: 'jordan@example.org', status: 'joined', invited_at: iso(now - 4 * D) }, { name: '', email: 'riley@example.org', status: 'invited', invited_at: iso(now - 1 * D) }];

    function summary() {
      var y = laYear(now), sum = function (a) { return a.reduce(function (s, g) { return s + g.net_cents; }, 0); };
      var years = [];
      giftViews.forEach(function (g) { if (years.indexOf(g.year) < 0) years.push(g.year); });
      return { ok: true, email: user.email, name: profile.full_name, gifts: giftViews, years: years.sort(function (a, b) { return b - a; }), this_year: y,
        year_total_cents: sum(giftViews.filter(function (g) { return g.year === y; })), lifetime_cents: sum(giftViews), founder_number: null,
        subscriptions: JSON.parse(JSON.stringify(subs)) };
    }
    var page = function (title, lines) {
      return '<!doctype html><html><body style="font:16px/1.6 Arial,sans-serif;color:#0b1329;padding:40px;max-width:640px;margin:0 auto">' +
        '<p style="background:#fcf1dc;color:#8a4500;padding:10px 14px;border-radius:8px">Demo: sample data, not a real document.</p><h1 style="font-size:22px">' + esc(title) + '</h1>' +
        lines.map(function (l) { return '<p>' + esc(l) + '</p>'; }).join('') + '</body></html>';
    };
    function api(url, opts) {
      var b = {};
      try { b = JSON.parse((opts && opts.body) || '{}'); } catch (e) { b = {}; }
      var ok = function (x) { return P({ status: 200, body: Object.assign({ ok: true }, x) }); };
      var no = function (status, error) { return P({ status: status, body: { ok: false, error: error } }); };
      if (url.indexOf('/api/donor-giving') === 0) {
        if (b.action === 'summary' || !b.action) return P({ status: 200, body: summary() });
        if (b.action === 'receipt') {
          var g = giftViews.filter(function (x) { return x.id === b.id; })[0];
          return g ? ok({ receipt_id: g.receipt_id, html: page('Receipt ' + g.receipt_id, ['Thank you, ' + profile.full_name + '.', 'Gift: ' + usd(g.amount_cents) + ', ' + (g.frequency === 'monthly' ? 'monthly' : 'one-time') + ', ' + g.fund_label + '.', 'Date: ' + new Date(g.paid_at).toLocaleDateString('en-US', { timeZone: TZ, dateStyle: 'long' }) + '.']) }) : no(404, 'not_found');
        }
        if (b.action === 'statement') {
          var list = giftViews.filter(function (x) { return x.year === Number(b.year); });
          return ok({ year: b.year, html: page('Giving statement ' + b.year, [profile.full_name + ', ' + list.length + ' gifts, ' + usd(list.reduce(function (s, x) { return s + x.net_cents; }, 0)) + ' in total.']) });
        }
        if (b.action === 'link_email_request') {   // lane match2: the same answer for every address; three an hour
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(b.email || ''))) return no(400, 'bad_email');
          if (String(b.email).toLowerCase() === user.email.toLowerCase()) return no(400, 'same_email');
          linkAsks++;
          return linkAsks > 3 ? no(429, 'rate_limited') : ok({ sent: true });
        }
        if (b.action === 'link_email_confirm') return /^[0-9a-f]{64}$/.test(String(b.token || '')) ? ok({ linked: true, how: 'added', email: 'other@example.org' }) : no(400, 'bad_token');
        return no(400, 'unknown_action');
      }
      if (url.indexOf('/api/donor-subscription') === 0) {
        var s = subs.filter(function (x) { return x.id === b.subscription_id; })[0];
        if (!s) return no(404, 'not_found');
        if (b.action === 'change_amount') {
          if (!Number.isInteger(b.amount_cents) || b.amount_cents < 100 || b.amount_cents > 5000000) return no(400, 'bad_amount');
          if (b.amount_cents === s.amount_cents) return no(400, 'same_amount');
          s.pending_amount_cents = b.amount_cents; return ok({ amount_cents: b.amount_cents, effective: 'next_billing' });
        }
        if (b.action === 'pause') { if (s.paused || s.canceled_at) return no(409, 'cannot_now'); s.paused = true; return ok({ effective: 'next_billing' }); }
        if (b.action === 'resume') { s.paused = false; return ok({ effective: 'now' }); }
        if (b.action === 'cancel') { s.canceled_at = iso(now); s.canceled_date = nextBill; s.active = false; s.pending_amount_cents = null; return ok({ effective: 'end_of_period', canceled_date: nextBill }); }
        return no(400, 'unknown_action');
      }
      if (url.indexOf('/api/donor-cards') === 0) {   // lane AF: saved cards in the demo
        if (pending) return no(401, 'not_signed_in');
        if (b.action === 'list' || !b.action) return ok({ cards: JSON.parse(JSON.stringify(cards)) });
        if (b.action === 'save') {
          var nc = { id: 'ccof:demo-' + (cards.length + 1), brand: 'Mastercard', last4: '5454', exp_month: 7, exp_year: 2029, expired: false };
          cards.push(nc); return ok({ card: nc });
        }
        if (b.action === 'remove') {
          if (b.id === 'ccof:demo-visa' && !b.confirm) return P({ status: 409, body: { ok: false, error: 'card_pays_monthly', message: 'This card pays your monthly gift. If you remove it, your next monthly payment will fail until you add another card. Remove it anyway?' } });
          var ix = cards.map(function (c) { return c.id; }).indexOf(b.id);
          if (ix < 0) return no(404, 'card_not_found');
          cards.splice(ix, 1); return ok({ removed: true });
        }
        return no(400, 'unknown_action');
      }
      if (url.indexOf('/api/donor-preferences') === 0) {
        if (b.action === 'set') {
          if (b.alerts && !profile.phone) return no(400, 'phone_needed');
          if (typeof b.newsletter === 'boolean') prefs.newsletter = b.newsletter;
          if (typeof b.alerts === 'boolean') prefs.alerts = b.alerts;
        }
        return ok({ newsletter: prefs.newsletter, alerts: prefs.alerts, phone_on_file: !!profile.phone });
      }
      if (url.indexOf('/api/training-notify') === 0) return ok({});
      if (url.indexOf('/api/ambassadors') === 0) {   // lane campaign: the campaign and this member's ambassador page
        var campaign = { slug: 'year-end-2026', title: 'Year-end campaign 2026', goal_cents: 25000000, raised_cents: 4210000, gifts: 96, donors: 88, percent: 16,
          ends_at: '2027-01-01T07:59:59.000Z', days_left: Math.max(0, Math.ceil((Date.parse('2027-01-01T07:59:59Z') - now) / D)), active: true, open: true };
        if (!opts.method || opts.method === 'GET') return P({ status: 200, body: { ok: true, campaign: campaign, leaderboard: [], ambassador: null } });
        if (b.action === 'me') return ok({ ambassador: amb ? JSON.parse(JSON.stringify(amb)) : null, campaign: { title: campaign.title, goal_cents: campaign.goal_cents, ends_at: campaign.ends_at, days_left: campaign.days_left } });
        var clean = function () {
          var name = String(b.display_name || '').trim();
          if (b.display_name !== undefined && name.length < 2) return 'invalid_fields';
          if (String(b.bio || '').length > 600) return 'invalid_fields';
          if (b.photo_url && !/^https:\/\//.test(b.photo_url)) return 'invalid_fields';
          return '';
        };
        if (b.action === 'photo_upload') {   // lane voices: a stand-in upload link (nothing is uploaded in the demo)
          if (!amb) return no(404, 'not_found');
          if (b.type !== 'image/jpeg' || !(b.size > 0) || b.size > 5 * 1024 * 1024) return P({ status: 422, body: { ok: false, error: 'too_big' } });
          return ok({ path: 'ambassadors/demo/' + 'a'.repeat(32) + '.jpg', upload_url: 'https://demo.invalid/upload', public_url: 'https://example.org/demo-photo.jpg', max_bytes: 5 * 1024 * 1024 });
        }
        if (b.action === 'photo_save') {
          if (!amb) return no(404, 'not_found');
          amb.photo_url = 'https://example.org/demo-photo.jpg';
          return ok({ ambassador: JSON.parse(JSON.stringify(amb)), photo_url: amb.photo_url });
        }
        if (b.action === 'apply') {
          if (amb && amb.status !== 'pending') return no(409, 'exists');
          var bad = clean(); if (bad) return P({ status: 422, body: { ok: false, error: bad } });
          amb = { slug: String(b.display_name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'friend', display_name: String(b.display_name).trim(), bio: b.bio || '', photo_url: b.photo_url || null,
            goal_cents: b.goal_dollars ? Number(b.goal_dollars) * 100 : null, status: 'pending', show_on_leaderboard: b.show_on_leaderboard !== false, raised_cents: 0, gifts: 0, last_gift_at: null };
          amb.link = 'https://www.lajdf.com/give?a=' + amb.slug;
          return ok({ ambassador: JSON.parse(JSON.stringify(amb)), created: true });
        }
        if (b.action === 'update') {
          if (!amb) return no(404, 'not_found');
          var bad2 = clean(); if (bad2) return P({ status: 422, body: { ok: false, error: bad2 } });
          ['display_name', 'bio', 'photo_url', 'show_on_leaderboard'].forEach(function (k) { if (b[k] !== undefined) amb[k] = b[k]; });
          if (b.goal_dollars !== undefined) amb.goal_cents = b.goal_dollars ? Number(b.goal_dollars) * 100 : null;
          return ok({ ambassador: JSON.parse(JSON.stringify(amb)) });
        }
        if (b.action === 'referral' || b.action === 'invite_send') {   // lane invite: the referral link and the member's invitations (sample people, nothing is sent)
          var results = [];
          if (b.action === 'invite_send') {
            (b.people || []).forEach(function (p) {
              var e = String(p.email || '').trim().toLowerCase();
              if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) return results.push({ email: e, result: 'invalid' });
              if (invited.some(function (x) { return x.email === e; })) return results.push({ email: e, result: 'already_invited' });
              invited.unshift({ name: String(p.name || '').trim(), email: e, status: 'invited', invited_at: iso(now) }); results.push({ email: e, result: 'sent' });
            });
          }
          return ok({ results: results, code: 'demo3xample', link: 'https://www.lajdf.com/ambassador-join?r=demo3xample', referred_through_link: 1, people: JSON.parse(JSON.stringify(invited)),
            limits: { per_day: 20, per_request: 10, left_today: Math.max(0, 20 - invited.length) } });
        }
        if (b.action === 'invite_claim') return ok({ claimed: false, reason: 'not_found' });
        return no(400, 'unknown_action');
      }
      return no(404, 'not_found');
    }

    return { client: client, api: api, rows: rows, regs: regs, sessions: sessions };
  }

  /* ---------------- Ambassador photo upload (lane voices) --------------
     An "Upload a photo" button beside the photo link field. The picture is redrawn in the browser as a JPEG of at most
     800 px (which also drops camera data such as GPS), sent straight to file storage on a one-time link from
     /api/ambassadors (photo_upload), and the server then records its address (photo_save) on the member's OWN page.
     Needs the member's ambassador page to exist first (apply, then add a photo). */
  function photoUploader() {
    var input = $('#a-photo');
    if (!input || !$('#a-photo-up')) return;
    var cfg = window.JDF_CONFIG || {};
    var btn = $('#a-photo-up'), file = $('#a-photo-file'), st = $('#a-photo-s'), prev = $('#a-photo-prev');
    var say = function (t, bad) { st.textContent = t; st.style.color = bad ? '#b42318' : ''; };
    st.style.margin = '0'; prev.style.cssText = 'border-radius:8px;object-fit:cover;';
    var MSG = { too_big: 'That photo is too large.', bad_type: 'Choose a JPG, PNG or WebP photo.', not_found: 'Send your application first, then add a photo here.', rejected: 'This page cannot take a photo.',
      upload_missing: 'The upload did not finish. Try again.', not_signed_in: 'Please sign in again.', email_not_confirmed: 'Confirm your email address first.' };
    function token() {
      if (DEMO) return Promise.resolve('demo');
      var c = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);
      return c.auth.getSession().then(function (r) { return r.data && r.data.session ? r.data.session.access_token : ''; });
    }
    function call(tok, payload) {
      return fetch('/api/ambassadors', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok }, body: JSON.stringify(payload) })
        .then(function (r) { return r.json().catch(function () { return {}; }); });
    }
    function shrink(f) {
      return new Promise(function (resolve, reject) {
        var url = URL.createObjectURL(f), img = new Image();
        img.onload = function () {
          var sc = Math.min(1, 800 / Math.max(img.naturalWidth, img.naturalHeight, 1)), c = doc.createElement('canvas');
          c.width = Math.max(1, Math.round(img.naturalWidth * sc)); c.height = Math.max(1, Math.round(img.naturalHeight * sc));
          c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
          URL.revokeObjectURL(url);
          c.toBlob(function (b) { b ? resolve(b) : reject(new Error('decode')); }, 'image/jpeg', 0.85);
        };
        img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('decode')); };
        img.src = url;
      });
    }
    btn.addEventListener('click', function () {
      if (!state.ambassador) return say(MSG.not_found, true);
      file.click();
    });
    file.addEventListener('change', function () {
      var f = file.files && file.files[0];
      file.value = '';
      if (!f) return;
      btn.disabled = true; say('Preparing your photo…');
      var tok;
      shrink(f).then(function (blob) {
        if (blob.size > 5 * 1024 * 1024) throw new Error('too_big');
        return token().then(function (t) { tok = t; return call(t, { action: 'photo_upload', type: 'image/jpeg', size: blob.size }); }).then(function (j) {
          if (!j.ok) throw new Error(j.error || 'failed');
          say('Uploading…');
          if (DEMO) return j;
          var fd = new FormData(); fd.append('cacheControl', '3600'); fd.append('', blob, 'photo.jpg');
          return fetch(j.upload_url, { method: 'PUT', body: fd, headers: { 'x-upsert': 'false', apikey: cfg.SUPABASE_ANON_KEY || '' } }).then(function (r) { if (!r.ok) throw new Error('failed'); return j; });
        }).then(function (j) { return call(tok, { action: 'photo_save', path: j.path }); });
      }).then(function (j) {
        if (!j.ok) throw new Error(j.error || 'failed');
        input.value = j.photo_url;
        prev.src = j.photo_url; prev.hidden = false;
        if (j.ambassador) { state.ambassador = j.ambassador; }
        say('Photo saved. It shows on your page.');
      }).catch(function (e) { say(MSG[e && e.message] || 'The photo could not be uploaded. Try again, or paste a link instead.', true); })
        .then(function () { btn.disabled = false; });
    });
  }
  photoUploader();

  window.JDF_APP = { enter: enter, update: update, route: route, demo: DEMO, _demoAllowed: demoAllowed, _fake: makeFake };
})();
