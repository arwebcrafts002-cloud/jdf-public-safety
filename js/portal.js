/* ============================================================
   JDF PUBLIC SAFETY: MEMBER PORTAL
   Drives account.html (sign in / create account) and trainings.html
   (schedule + registration). The staff pages use js/admin.js.
   Needs js/config.js and the Supabase JS client loaded first.
   All access rules live in the database (db/training.sql); this
   file only shows what the database agrees to return.
   ============================================================ */
(function () {
  'use strict';

  var cfg = window.JDF_CONFIG || {};
  var page = document.body.getAttribute('data-portal');
  var $ = function (s, c) { return (c || document).querySelector(s); };
  var $$ = function (s, c) { return Array.prototype.slice.call((c || document).querySelectorAll(s)); };
  var esc = function (v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var show = function (id) { $$('[data-view]').forEach(function (v) { v.hidden = v.getAttribute('data-view') !== id; }); };
  var say = function (el, msg, bad) { if (!el) return; el.textContent = msg || ''; el.className = 'p-msg' + (msg ? (bad ? ' bad' : ' ok') : ''); };

  if (!cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY || !window.supabase) { show('offline'); return; }
  // Read this before the client starts: supabase-js clears the address hash during startup.
  var isRecovery = /type=recovery/.test(location.hash);
  var db = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);

  // Classes meet in Los Angeles: show their times in Los Angeles time wherever the member is.
  var TZ = 'America/Los_Angeles';
  var fmtDate = function (iso) { return new Date(iso).toLocaleDateString('en-US', { timeZone: TZ, weekday: 'long', month: 'long', day: 'numeric' }); };
  var fmtTime = function (iso) { return new Date(iso).toLocaleTimeString('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }); };
  var fmtWhen = function (iso) { return new Date(iso).toLocaleString('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); };
  var money = function (c) { return c > 0 ? '$' + (c / 100).toFixed(c % 100 ? 2 : 0) : 'Free'; };

  function profile(uid) {
    return db.from('profiles').select('id,email,full_name,phone,status,role').eq('id', uid).maybeSingle().then(function (r) { return r.data; });
  }

  /* ---------------- account.html ---------------------------- */
  function account() {
    var msg = $('#p-auth-msg');
    $$('[data-tab]').forEach(function (b) {
      b.addEventListener('click', function () {
        $$('[data-tab]').forEach(function (o) { o.setAttribute('aria-pressed', o === b ? 'true' : 'false'); });
        $$('[data-form]').forEach(function (f) { f.hidden = f.getAttribute('data-form') !== b.getAttribute('data-tab'); });
        say(msg, '');
      });
    });

    $('#p-signin').addEventListener('submit', function (e) {
      e.preventDefault();
      var f = e.target; say(msg, 'Signing in…');
      db.auth.signInWithPassword({ email: f.email.value.trim(), password: f.password.value }).then(function (r) {
        if (r.error) return say(msg, /confirm/i.test(r.error.message) ? 'Confirm your email first. Check your inbox for the link we sent.' : 'That email and password do not match an account.', true);
        location.href = 'trainings.html';
      });
    });

    $('#p-signup').addEventListener('submit', function (e) {
      e.preventDefault();
      var f = e.target;
      if (f.password.value.length < 10) return say(msg, 'Use a password of at least 10 characters.', true);
      say(msg, 'Creating your account…');
      db.auth.signUp({
        email: f.email.value.trim(), password: f.password.value,
        options: { data: { full_name: f.full_name.value.trim(), phone: f.phone.value.trim() }, emailRedirectTo: location.origin + '/trainings.html' }
      }).then(function (r) {
        if (r.error) return say(msg, r.error.message, true);
        f.reset();
        say(msg, r.data.session ? 'Account created.' : 'Check your email and click the link to confirm your address. Then sign in.');
        if (r.data.session) location.href = 'trainings.html';
      });
    });

    $('#p-forgot').addEventListener('click', function () {
      var email = $('#p-signin').email.value.trim();
      if (!email) return say(msg, 'Enter your email above first.', true);
      db.auth.resetPasswordForEmail(email, { redirectTo: location.origin + '/account.html' }).then(function () {
        say(msg, 'If that address has an account, a reset link is on its way.');
      });
    });

    $('#p-newpw').addEventListener('submit', function (e) {
      e.preventDefault();
      var pw = e.target.password.value;
      if (pw.length < 10) return say($('#p-newpw-msg'), 'Use a password of at least 10 characters.', true);
      db.auth.updateUser({ password: pw }).then(function (r) {
        if (r.error) return say($('#p-newpw-msg'), r.error.message, true);
        location.href = 'trainings.html';
      });
    });

    db.auth.getSession().then(function (r) {
      if (isRecovery) return show(r.data.session ? 'newpw' : 'auth');
      if (r.data.session) location.href = 'trainings.html'; else show('auth');
    });
  }

  /* ---------------- trainings.html -------------------------- */
  function trainings(session) {
    var uid = session.user.id, me, list = $('#p-sessions'), mine = $('#p-mine'), msg = $('#p-msg'), byId = {};
    var COLS = 'id,title,starts_at,ends_at,capacity,price_cents,area,training_tracks(name,audience)';

    // reveal_at (when the address becomes visible) comes from the database: db/training.sql,
    // address_reveal_hours(). If that update is not in place yet, load the schedule without it.
    function sessionsQuery(withReveal) {
      return db.from('training_sessions').select(COLS + (withReveal ? ',reveal_at' : '')).eq('status', 'scheduled').gt('starts_at', new Date().toISOString()).order('starts_at')
        .then(function (r) { return r.error && withReveal ? sessionsQuery(false) : r; });
    }

    // Tell the server something happened, so it can send the right email. It re-checks everything itself.
    function notify(sessionId, event) {
      return db.auth.getSession().then(function (s) {
        if (!s.data.session) return;
        return fetch('/api/training-notify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + s.data.session.access_token },
          body: JSON.stringify(event ? { session_id: sessionId, event: event } : { session_id: sessionId }),
        });
      }).catch(function () {});
    }

    // The database returns a location only to a confirmed seat inside the reveal window. This only explains.
    function locationHtml(s, reg, loc) {
      if (loc) return '<p class="p-loc"><b>' + esc(loc.venue) + '</b> ' + esc(loc.address) + (loc.arrival_notes ? '<br>' + esc(loc.arrival_notes) : '') + '<br>Please do not share or post this location.</p>';
      if (reg && reg.status === 'confirmed') {
        return '<p class="p-loc muted">' + (s.reveal_at ? 'The location appears here on ' + esc(fmtWhen(s.reveal_at)) + ' (Los Angeles time), and in your reminder email.' : 'The location appears here shortly before class, and in your reminder email.') + '</p>';
      }
      if (reg) return '<p class="p-loc muted">The location is shared only with confirmed seats, shortly before class.</p>';
      return '<p class="p-loc muted">The location is shared with confirmed members shortly before class.</p>';
    }

    function load() {
      Promise.all([
        sessionsQuery(true),
        db.rpc('session_availability'),
        db.from('registrations').select('session_id,status,payment_status').eq('user_id', uid).neq('status', 'cancelled'),
        db.from('session_locations').select('session_id,venue,address,arrival_notes')
      ]).then(function (r) {
        var sessions = r[0].data || [], taken = {}, reg = {}, loc = {};
        byId = {};
        sessions.forEach(function (s) { byId[s.id] = s; });
        (r[1].data || []).forEach(function (a) { taken[a.session_id] = a.taken; });
        (r[2].data || []).forEach(function (a) { reg[a.session_id] = a; });
        (r[3].data || []).forEach(function (a) { loc[a.session_id] = a; });

        if (me.status !== 'approved') { list.innerHTML = '<p class="p-empty">The schedule appears here once your account is approved.</p>'; }
        else if (!sessions.length) { list.innerHTML = '<p class="p-empty">No sessions are scheduled yet. Check back here for new dates.</p>'; }
        else list.innerHTML = sessions.map(function (s) {
          var left = Math.max(0, s.capacity - (taken[s.id] || 0)), mineReg = reg[s.id], t = s.training_tracks || {};
          var action = mineReg
            ? '<span class="p-pill ' + (mineReg.status === 'confirmed' ? 'ok' : 'wait') + '">' + (mineReg.status === 'confirmed' ? 'You are registered' : 'On the waitlist') + '</span><button class="p-link" data-cancel="' + esc(s.id) + '">' + (mineReg.status === 'confirmed' ? 'Cancel my seat' : 'Leave the waitlist') + '</button>'
            : (me.status === 'approved'
              ? '<button class="btn gold" data-register="' + esc(s.id) + '">' + (left ? 'Register' : 'Join waitlist') + '</button>'
              : '<span class="p-pill wait">Available once your account is approved</span>');
          return '<article class="p-session">' +
            '<div class="p-when"><b>' + esc(fmtDate(s.starts_at)) + '</b><span>' + esc(fmtTime(s.starts_at)) + (s.ends_at ? ' to ' + esc(fmtTime(s.ends_at)) : '') + '</span></div>' +
            '<div class="p-what"><h3>' + esc(s.title || t.name) + '</h3><p>' + esc(t.name || '') + (t.audience ? ' · ' + esc(t.audience) : '') + (s.area ? ' · ' + esc(s.area) : '') + '</p>' +
            locationHtml(s, mineReg, loc[s.id]) + '</div>' +
            '<div class="p-act"><span class="p-seats">' + (left ? left + ' of ' + s.capacity + ' seats open' : 'Full') + ' · ' + money(s.price_cents) + '</span>' + action + '</div></article>';
        }).join('');

        var n = Object.keys(reg).length;
        mine.textContent = n ? 'You hold ' + n + ' upcoming ' + (n === 1 ? 'registration' : 'registrations') + '.' : 'You have no upcoming registrations.';
      });
    }

    list.addEventListener('click', function (e) {
      var r = e.target.getAttribute('data-register'), c = e.target.getAttribute('data-cancel');
      if (r) {
        e.target.disabled = true;
        db.rpc('register_for_session', { p_session: r }).then(function (res) {
          if (res.error) { e.target.disabled = false; return say(msg, /not_approved/.test(res.error.message) ? 'Your account is still waiting for approval.' : 'That session is no longer available.', true); }
          var s = byId[r] || {}, open = s.reveal_at && new Date(s.reveal_at) <= new Date();
          say(msg, res.data === 'confirmed'
            ? 'Your seat is confirmed and a confirmation email is on its way. ' + (open ? 'The location is shown with the session below.' : 'The location appears with the session below' + (s.reveal_at ? ' from ' + fmtWhen(s.reveal_at) : ' shortly before class') + ', and in a reminder email.')
            : 'The session is full. You are on the waitlist, and we will email you if a seat opens.');
          notify(r);
          load();
        });
      }
      if (c && window.confirm('Cancel your seat in this session?')) {
        db.rpc('cancel_registration', { p_session: c }).then(function (res) {
          if (res.error) return say(msg, 'That did not work. Call the Public Safety Hotline at (213) 260-0061.', true);
          say(msg, 'Your seat was cancelled.');
          notify(c, 'cancelled');   // the next member on the waitlist gets the seat and an email
          load();
        });
      }
    });

    profile(uid).then(function (p) {
      me = p || { status: 'pending' };
      $('#p-hello').textContent = me.full_name ? 'Welcome, ' + me.full_name.split(' ')[0] : 'Welcome';
      $('#p-status').hidden = me.status === 'approved';
      $('#p-status').textContent = me.status === 'blocked' ? 'This account cannot register for training. Call (213) 260-0061 with questions.' : 'Your account is waiting for approval. JDF confirms every new member before sharing class locations. Check back here, or call (213) 260-0061 with questions.';
      if (me.role === 'staff') $('#p-admin-link').hidden = false;
      show('portal'); load();
    });
  }

  /* ---------------- boot ------------------------------------ */
  $$('[data-signout]').forEach(function (b) { b.addEventListener('click', function () { db.auth.signOut().then(function () { location.href = 'account.html'; }); }); });

  if (page === 'account') return account();
  db.auth.getSession().then(function (r) {
    if (!r.data.session) { location.href = 'account.html'; return; }
    if (page === 'trainings') trainings(r.data.session);
  });
})();
