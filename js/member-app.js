/* ============================================================
   JDF PUBLIC SAFETY: MEMBER APP SHELL
   account.html only. Load after the Supabase client and js/config.js,
   and BEFORE js/portal.js.

   - Switches between the four sections (Home, Classes, My giving,
     Profile) by the address hash: #home, #classes, #giving, #profile.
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
     screen first).
   ============================================================ */
(function () {
  'use strict';

  var doc = document, body = doc.body;
  var ROUTES = ['home', 'classes', 'giving', 'profile'];
  var TITLES = { home: 'Home', classes: 'Classes', giving: 'My giving', profile: 'Profile' };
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
  if (DEMO) installDemo();

  var reduce = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  if (!reduce && doc.documentElement) doc.documentElement.classList.add('js-m-anim');

  /* ---------------- sections -------------------------------- */
  var entered = false;
  var state = { email: '', profile: null, classes: null, giving: null };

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
    var go = goParam(), r = hashRoute() || go || 'home';
    // Tidy the URL. Drop ?go= (set by trainings.html after an email link) and show the section in the hash.
    var search = location.search.replace(/([?&])go=[a-z]+&?/, '$1').replace(/[?&]$/, '');
    try { history.replaceState(null, '', location.pathname + search + '#' + r); } catch (e) { /* file:// or old browser */ }
    route(r, false);
    var demo = $('#m-demo');
    if (demo && DEMO) demo.hidden = false;
    render();
  }

  /** portal.js reports what it loaded: 'profile', 'classes' or 'giving'. */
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
  }

  function renderStatus(p) {
    var el = $('#m-status');
    if (!el) return;
    if (!p) { el.innerHTML = '<span class="m-skel w60"></span>'; return; }
    el.innerHTML = p.status === 'approved' ? pill('ok', 'Approved member') + '<span>You can register for classes.</span>'
      : p.status === 'blocked' ? pill('bad', 'Classes not available') + '<span>This account cannot register for classes. Call (213) 260-0061 with questions.</span>'
      : pill('wait', 'Waiting for approval') + '<span>JDF confirms every new member before class registration opens. Your giving is available now.</span>';
  }

  function dateTile(d) {
    return '<div class="m-date" aria-hidden="true"><small>' + esc(d.dow) + '</small><b>' + esc(d.day) + '</b><span>' + esc(d.mon) + '</span></div>';
  }

  function renderNext(c) {
    var el = $('#m-next');
    if (!el) return;
    if (!c) { el.innerHTML = skel(); return; }
    if (c.error) { el.innerHTML = '<p class="m-empty-line">The schedule could not be loaded. Please try again in a minute.</p>'; return; }
    if (!c.approved) { el.innerHTML = '<p class="m-empty-line">Classes open once JDF approves your account. The schedule and registration then appear here.</p>'; return; }
    var n = c.next;
    if (n) {
      el.innerHTML = '<div class="m-next-body">' + dateTile(n) + '<div><h3>' + esc(n.title) + '</h3><p>' + esc(n.date) + ', ' + esc(n.time) + '</p>' +
        '<div class="m-row">' + (n.status === 'confirmed' ? pill('ok', 'Seat confirmed') : pill('wait', 'On the waitlist')) + '</div>' +
        '<p style="margin-top:10px;font-size:14px;">' + esc(n.place) + '</p></div></div>';
      return;
    }
    var s = c.suggest;
    el.innerHTML = s
      ? '<p class="m-empty-line">You have no upcoming classes. Next on the schedule: <b style="color:var(--m-ink);">' + esc(s.title) + '</b>, ' + esc(s.date) + '.</p>'
      : '<p class="m-empty-line">No sessions are scheduled yet. New dates appear on the Classes page.</p>';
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
    if (d.founder_number) rows.push(['Founders Club', 'Seat No. ' + d.founder_number + ' of 20']);
    el.innerHTML = '<span class="m-figure">' + esc(usd(d.year_total_cents)) + '</span><span class="m-figure-label">Given in ' + esc(d.this_year || new Date().getFullYear()) + '</span>' +
      '<dl>' + rows.map(function (r) { return '<div><dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd></div>'; }).join('') + '</dl>';
  }

  /* ---------------- demo data -------------------------------- */
  // Everything below runs only in demo mode on localhost. Sample data, clearly marked on screen.
  function installDemo() {
    var q = new URLSearchParams(location.search);
    var fake = makeFake({ as: q.get('as') || 'approved', signedIn: q.get('signed') !== 'out', now: Date.now() });
    window.supabase = { createClient: function () { return fake.client; } };
    var realFetch = window.fetch ? window.fetch.bind(window) : null;
    window.fetch = function (url, opts) {
      var u = String(url);
      if (/^\/api\//.test(u)) return fake.api(u, opts).then(function (o) { return new Response(JSON.stringify(o.body), { status: o.status, headers: { 'Content-Type': 'application/json' } }); });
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
      { id: 's1', track: 'women', title: null, start: laAt(1, 18, 30), mins: 90, capacity: 12, others: 8, area: 'Pico-Robertson', aud: 'women', cat: 'self-defense' },
      { id: 's2', track: 'awareness', title: null, start: laAt(5, 10, 0), mins: 120, capacity: 16, others: 16, area: 'Beverlywood', aud: 'everyone', cat: 'situational-awareness' },
      { id: 's3', track: 'adults', title: null, start: laAt(8, 18, 30), mins: 90, capacity: 12, others: 7, area: 'Pico-Robertson', aud: 'everyone', cat: 'self-defense' },
      { id: 's4', track: 'firearms', title: null, start: laAt(12, 10, 0), mins: 120, capacity: 8, others: 2, area: '', aud: 'everyone', cat: 'firearms-safety' },
      { id: 's5', track: 'kids', title: null, start: laAt(15, 16, 0), mins: 60, capacity: 10, others: 4, area: 'Beverlywood', aud: 'kids', cat: 'self-defense' },
      { id: 's6', track: 'awareness', title: 'Neighborhood safety night', start: laAt(9, 19, 0), mins: 90, capacity: 40, others: 0, area: 'Pico-Robertson', aud: 'everyone', cat: 'community-event', status: 'draft' },
      { id: 's7', track: 'kids', title: 'Teen martial arts', start: laAt(19, 16, 0), mins: 60, capacity: 12, others: 0, area: 'Beverlywood', aud: 'teens', cat: 'martial-arts', publish: now + 5 * D },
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
    var taken = function (s) { var r = regOf(s.id); return s._others + (r && r.status === 'confirmed' ? 1 : 0); };

    function rows(table) {
      if (table === 'profiles') return [profile];
      if (table === 'training_sessions') return approved() ? sessions.filter(function (s) { return listed(s) && Date.parse(s.starts_at) > now - D; }) : [];
      if (table === 'registrations') return regs;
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
      if (name === 'session_availability') return { data: approved() ? sessions.filter(listed).map(function (s) { return { session_id: s.id, taken: taken(s) }; }) : [], error: null };
      if (name === 'register_for_session') {
        if (!approved()) return { data: null, error: { message: 'not_approved' } };
        var s = byId[a.p_session];
        if (!s || !listed(s) || Date.parse(s.starts_at) <= now) return { data: null, error: { message: 'session_unavailable' } };
        var r = regOf(s.id);
        if (r && r.status === 'confirmed') return { data: 'confirmed', error: null };
        var st = taken(s) < s.capacity ? 'confirmed' : 'waitlist';
        if (r) r.status = st; else regs.push({ session_id: s.id, status: st, payment_status: 'not_required', user_id: user.id });
        return { data: st, error: null };
      }
      if (name === 'cancel_registration') { regs.forEach(function (r) { if (r.session_id === a.p_session) r.status = 'cancelled'; }); return { data: null, error: null }; }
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
    var cards = [{ id: 'ccof:demo-visa', brand: 'Visa', last4: '4242', exp_month: 12, exp_year: 2028, expired: false }];   // the monthly gift's card (sample)
    var nextBill = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(laAt(18, 9, 0)));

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
      return no(404, 'not_found');
    }

    return { client: client, api: api, rows: rows, regs: regs, sessions: sessions };
  }

  window.JDF_APP = { enter: enter, update: update, route: route, demo: DEMO, _demoAllowed: demoAllowed, _fake: makeFake };
})();
