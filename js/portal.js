/* ============================================================
   JDF PUBLIC SAFETY: MEMBER PORTAL
   Drives account.html: sign in / create account, and once signed in
   the member app sections Classes (this used to be trainings.html,
   which now forwards to account.html#classes), My giving and Profile.
   js/member-app.js draws the shell (sections, bars, Home) and is
   loaded before this file. The staff pages use js/admin.js.
   Needs js/config.js and the Supabase JS client loaded first.
   All access rules live in the database (db/training.sql) and the
   server (api/donor-*.js); this file only shows what they agree to
   return.
   ============================================================ */
(function () {
  'use strict';

  var cfg = window.JDF_CONFIG || {};
  var app = window.JDF_APP || { enter: function () {}, update: function () {} };
  var page = document.body.getAttribute('data-portal');
  // trainings.html used to run this file. The schedule is now the Classes section of account.html.
  if (page === 'trainings') { location.replace('account.html#classes'); return; }

  var $ = function (s, c) { return (c || document).querySelector(s); };
  var $$ = function (s, c) { return Array.prototype.slice.call((c || document).querySelectorAll(s)); };
  var esc = function (v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var show = function (id) { $$('[data-view]').forEach(function (v) { v.hidden = v.getAttribute('data-view') !== id; }); };
  var say = function (el, msg, bad) { if (!el) return; el.textContent = msg || ''; el.className = 'p-msg' + (msg ? (bad ? ' bad' : ' ok') : ''); };

  if (!cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY || !window.supabase) { show('offline'); return; }
  // Read this before the client starts: supabase-js clears the address hash during startup.
  var isRecovery = /type=(recovery|invite)/.test(location.hash);   // an invited staff member also chooses a password first
  // Lane AE: a receipt email or the thank-you page links here with the address to prefill: account.html?email=x
  // or account.html#signup?email=x. Read it before the client starts, then take it out of the address bar.
  var prefill = prefillEmail(location.search, location.hash);
  // The staff back end sends signed-out staff here with ?next=staff; after sign-in they go straight back to it.
  var wantStaff = /[?&]next=staff(&|$)/.test(location.search);
  // Arriving from /admin: say this is the staff door (wording only; sign-in works the same).
  if (wantStaff) {
    var gate = document.querySelector('.m-gate[data-view="auth"]');
    var setText = function (sel, t) { var el = gate && gate.querySelector(sel); if (el) el.textContent = t; };
    setText('.m-eyebrow', 'JDF staff');
    setText('h1', 'Staff sign in.');
    setText('.m-gate-art p', 'Sign in with your staff email to open the JDF back end: donations, people, classes and messages.');
  }
  if (prefill.email) {
    try { history.replaceState(null, '', location.pathname + location.search.replace(/([?&])email=[^&#]*&?/, '$1').replace(/[?&]$/, '') + (prefill.signup ? '#signup' : location.hash.replace(/\?.*$/, ''))); } catch (e) { /* old browser */ }
  }
  var db = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);
  app.api = function (path, body) { return api(path, body); };   // lane match2: js/member-app.js calls our own /api with the current token

  // Classes meet in Los Angeles: show their times in Los Angeles time wherever the member is.
  var TZ = 'America/Los_Angeles';
  var fmtDate = function (iso) { return new Date(iso).toLocaleDateString('en-US', { timeZone: TZ, weekday: 'long', month: 'long', day: 'numeric' }); };
  var fmtTime = function (iso) { return new Date(iso).toLocaleTimeString('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }); };
  var fmtWhen = function (iso) { return new Date(iso).toLocaleString('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); };
  var part = function (iso, o) { o.timeZone = TZ; return new Date(iso).toLocaleDateString('en-US', o); };
  var money = function (c) { return c > 0 ? '$' + (c / 100).toFixed(c % 100 ? 2 : 0) : 'Free'; };
  var usd = function (c) { return '$' + (Number(c || 0) / 100).toLocaleString('en-US', { minimumFractionDigits: c % 100 ? 2 : 0, maximumFractionDigits: 2 }); };

  /** Lane AE: { email, signup } from ?email=... or #signup?email=... ('' when missing or not an email address). */
  function prefillEmail(search, hash) {
    var h = String(hash || ''), q = String(search || ''), signup = /^#signup(\?|$)/.test(h), raw = null;
    try {
      raw = new URLSearchParams(q).get('email');
      if (raw == null && h.indexOf('?') >= 0) raw = new URLSearchParams(h.slice(h.indexOf('?') + 1)).get('email');
    } catch (e) { raw = null; }
    var e = String(raw || '').trim().toLowerCase();
    return { email: e.length <= 254 && /^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$/.test(e) ? e : '', signup: signup };
  }
  if (window.__JDF_TEST__) window.__JDF_TEST__.portal = { prefillEmail: prefillEmail };

  function profile(uid) {
    return db.from('profiles').select('id,email,full_name,phone,status,role').eq('id', uid).maybeSingle().then(function (r) { return r.data; });
  }

  // A call to one of our own /api functions with the CURRENT token (supabase-js refreshes it; a page left open for
  // hours must not send an expired one). Never rejects: a network failure comes back as { ok: false }.
  function api(path, body) {
    return db.auth.getSession().then(function (s) {
      var token = s.data.session ? s.data.session.access_token : '';
      return fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify(body) })
        .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { j.status = r.status; return j; }); });
    }).catch(function () { return { ok: false, error: 'network', status: 0 }; });
  }

  // Download a PDF from /api/receipt with the CURRENT token (a plain link cannot send the sign-in header).
  // Resolves { ok: true } after handing the file to the browser, or { ok: false, status }.
  function downloadPdf(path, fallbackName) {
    return db.auth.getSession().then(function (s) {
      var token = s.data.session ? s.data.session.access_token : '';
      return fetch(path, { headers: { Authorization: 'Bearer ' + token } }).then(function (r) {
        if (!r.ok) return { ok: false, status: r.status };
        var m = /filename="([^"]+)"/.exec(r.headers.get('Content-Disposition') || '');
        return r.blob().then(function (b) {
          var a = document.createElement('a');
          a.href = URL.createObjectURL(b); a.download = m ? m[1] : fallbackName;
          document.body.appendChild(a); a.click(); a.remove();
          setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
          return { ok: true };
        });
      });
    }).catch(function () { return { ok: false, status: 0 }; });
  }

  function signOut() {
    var home = function () { location.href = 'index.html'; };
    db.auth.signOut().then(home, home);
  }

  /* ---------------- account.html: sign in ------------------- */
  function account() {
    var msg = $('#p-auth-msg');
    $$('[data-tab]').forEach(function (b) {
      b.addEventListener('click', function () {
        $$('[data-tab]').forEach(function (o) { o.setAttribute('aria-pressed', o === b ? 'true' : 'false'); });
        $$('[data-form]').forEach(function (f) { f.hidden = f.getAttribute('data-form') !== b.getAttribute('data-tab'); });
        say(msg, '');
      });
    });

    /* "New here? Create an account" and account.html#signup open the Create account tab. */
    function showSignup() { var t = $('[data-tab="signup"]'); if (t) t.click(); }
    $$('[data-go-signup]').forEach(function (a) { a.addEventListener('click', function (e) { e.preventDefault(); showSignup(); }); });
    /* Existing members who land on Create account (e.g. Register now on self-defense.html) switch to Sign in, keeping
       the email they typed. The address keeps ?go=classes&interest=1, so signing in still opens the interest form. */
    function showSignin(email) {
      var t = $('[data-tab="signin"]'); if (t) t.click();
      var si = $('#p-signin'); if (si && email) { si.email.value = email; if (si.password) si.password.focus(); }
    }
    $$('[data-go-signin]').forEach(function (a) { a.addEventListener('click', function (e) { e.preventDefault(); showSignin($('#p-signup').email.value.trim()); }); });
    if (location.hash === '#signup' || prefill.signup || /^#signup\?/.test(location.hash)) showSignup();
    // Lane AE: the address from a receipt email or the thank-you page, in both forms (it can still be changed).
    if (prefill.email) { $('#su-email').value = prefill.email; $('#si-email').value = prefill.email; }
    // Lane invite: an invited person's name (kept by ambassador-join.html) fills the name box; they can still change it.
    try { var iv = JSON.parse(localStorage.getItem('jdf_invite') || 'null'); if (iv && iv.name && $('#su-name') && !$('#su-name').value) $('#su-name').value = String(iv.name).slice(0, 120); } catch (e) { /* none */ }

    $('#p-signin').addEventListener('submit', function (e) {
      e.preventDefault();
      var f = e.target, btn = f.querySelector('[type="submit"]');
      say(msg, 'Signing in…'); btn.disabled = true;
      (window.jdfCaptcha ? window.jdfCaptcha() : Promise.resolve('')).then(function (tok) { return db.auth.signInWithPassword({ email: f.email.value.trim(), password: f.password.value, options: { captchaToken: tok } }); }).then(function (r) {
        btn.disabled = false;
        if (r.error) return say(msg, /confirm/i.test(r.error.message) ? 'Confirm your email first. Check your inbox for the link we sent.' : 'That email and password do not match an account.', true);
        // Stay on this page: the member app opens in place, on the section the address asked for (#classes, ...).
        if (wantStaff) { location.href = 'admin.html'; return; }
        say(msg, ''); f.reset();
        start(r.data.session);
      });
    });

    $('#p-signup').addEventListener('submit', function (e) {
      e.preventDefault();
      var f = e.target;
      if (f.password.value.length < 10) return say(msg, 'Use a password of at least 10 characters.', true);
      say(msg, 'Creating your account…');
      // From self-defense.html: remember to open the interest list after the confirmation email brings them back.
      try { if (/[?&]interest=1(&|$)/.test(location.search)) localStorage.setItem('jdf_classes_interest', JSON.stringify({ at: Date.now() })); } catch (err) { /* private mode */ }
      (window.jdfCaptcha ? window.jdfCaptcha() : Promise.resolve('')).then(function (tok) { return db.auth.signUp({
        email: f.email.value.trim(), password: f.password.value,
        options: { captchaToken: tok, data: { full_name: f.full_name.value.trim(), phone: f.phone.value.trim() }, emailRedirectTo: location.origin + '/account.html' }
      }); }).then(function (r) {
        var em = f.email.value.trim();
        // Supabase answers an already-registered email with an error, or (with email confirmation on) with a user that
        // has no identities. Either way: this person already has an account, so take them to Sign in.
        if ((r.error && /already|registered|exists/i.test(r.error.message)) || (!r.error && r.data && r.data.user && Array.isArray(r.data.user.identities) && r.data.user.identities.length === 0)) {
          f.password.value = '';
          showSignin(em);
          return say(msg, 'You already have an account with ' + em + '. Sign in below. Forgot your password? Use "Forgot your password?" to reset it.');
        }
        if (r.error) return say(msg, r.error.message, true);
        f.reset();
        if (r.data.session) { say(msg, ''); return start(r.data.session); }
        msg.className = 'p-msg ok p-msg-big';
        msg.innerHTML = '<b>Almost done. Check your email.</b><span>We sent a confirmation link to <strong>' + String(em).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }) + '</strong>. Click it to finish creating your account. No email after a few minutes? Check your spam or promotions folder.</span>';
        try { msg.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) { /* old browser */ }
      });
    });

    $('#p-forgot').addEventListener('click', function () {
      var email = $('#p-signin').email.value.trim();
      if (!email) return say(msg, 'Enter your email above first.', true);
      (window.jdfCaptcha ? window.jdfCaptcha() : Promise.resolve('')).then(function (tok) { return db.auth.resetPasswordForEmail(email, { redirectTo: location.origin + '/account.html', captchaToken: tok }); }).then(function () {
        say(msg, 'If that address has an account, a reset link is on its way.');
      });
    });

    $('#p-newpw').addEventListener('submit', function (e) {
      e.preventDefault();
      var pw = e.target.password.value;
      if (pw.length < 10) return say($('#p-newpw-msg'), 'Use a password of at least 10 characters.', true);
      db.auth.updateUser({ password: pw }).then(function (r) {
        if (r.error) return say($('#p-newpw-msg'), r.error.message, true);
        db.auth.getSession().then(function (s) { if (s.data.session) start(s.data.session); else show('auth'); });
      });
    });

    /* Continue with Google (24 Nov 2026). Returns here with the same address, so ?go=classes&interest=1 and
       ?next=staff still work. Supabase links a Google sign-in to an existing account with the same email. */
    /* 24 Nov 2026, later: Google Identity Services (GIS) in the page, then signInWithIdToken. Google's screen then
       names our site, not the Supabase address. Our own button stays as the fallback (redirect through Supabase)
       when the GIS script cannot load. Nonce flow per Supabase docs: Google gets SHA-256 hex, Supabase the raw. */
    var gbtn = $('#p-google');
    var keepInterest = function () { try { if (/[?&]interest=1(&|$)/.test(location.search)) localStorage.setItem('jdf_classes_interest', JSON.stringify({ at: Date.now() })); } catch (err) { /* private mode */ } };
    if (gbtn) gbtn.addEventListener('click', function () {
      if (app.demo) return say(msg, 'Google sign-in is not available in demo mode. Use a sample login.', true);
      keepInterest();
      say(msg, 'Opening Google…');
      db.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: location.origin + location.pathname + location.search } }).then(function (r) {
        if (r && r.error) say(msg, 'Google sign-in did not start. Please try again, or use your email.', true);
      });
    });
    if (gbtn && !app.demo) googleGis(gbtn, msg, keepInterest);

    db.auth.getSession().then(function (r) {
      if (isRecovery) return show(r.data.session ? 'newpw' : 'auth');
      if (r.data.session) start(r.data.session); else show('auth');
    });
  }

  /* ---------------- Google Identity Services ---------------- */
  var GOOGLE_CLIENT_ID = cfg.GOOGLE_CLIENT_ID || '993113397392-8t987t1oo3tbip9lug4fpogkcvu5v877.apps.googleusercontent.com';
  var GOOGLE_ONE_TAP = false;   // One Tap on the sign-in view: off by default

  function randomNonce() {
    var a = new Uint8Array(32); crypto.getRandomValues(a);
    return Array.prototype.map.call(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  }
  function sha256Hex(s) {
    return crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)).then(function (buf) {
      return Array.prototype.map.call(new Uint8Array(buf), function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
    });
  }
  function loadGis() {
    if (window.google && google.accounts && google.accounts.id) return Promise.resolve();
    return new Promise(function (ok, fail) {
      var s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client'; s.async = true; s.defer = true;
      s.onload = function () { (window.google && google.accounts && google.accounts.id) ? ok() : fail(new Error('gis')); };
      s.onerror = fail;
      document.head.appendChild(s);
      setTimeout(function () { fail(new Error('gis timeout')); }, 10000);
    });
  }

  // Renders Google's official button in place of ours. Any failure leaves our button (redirect fallback) showing.
  function googleGis(gbtn, msg, keepInterest) {
    if (!window.crypto || !crypto.subtle || !window.TextEncoder) return;
    var box = document.createElement('div');
    box.id = 'p-google-gis'; box.className = 'm-google-gis'; box.hidden = true;
    gbtn.parentNode.insertBefore(box, gbtn.nextSibling);
    var nonce = '';
    function arm() {
      nonce = randomNonce();
      return sha256Hex(nonce).then(function (hashed) {
        google.accounts.id.initialize({
          client_id: GOOGLE_CLIENT_ID, nonce: hashed, callback: onCredential,
          ux_mode: 'popup', auto_select: false, itp_support: true, use_fedcm_for_prompt: true
        });
      });
    }
    function onCredential(resp) {
      if (!resp || !resp.credential) return say(msg, 'Google sign-in did not finish. Please try again, or use your email.', true);
      keepInterest();
      say(msg, 'Signing in…');
      var raw = nonce;
      db.auth.signInWithIdToken({ provider: 'google', token: resp.credential, nonce: raw }).then(function (r) {
        if (r.error || !r.data || !r.data.session) {
          say(msg, 'Google sign-in did not work. Please try again, or use your email.', true);
          return arm();   // a nonce is single use: get a fresh one for the next try
        }
        if (wantStaff) { location.href = 'admin.html'; return; }
        say(msg, '');
        start(r.data.session);
      });
    }
    loadGis().then(arm).then(function () {
      var w = Math.min(400, Math.max(200, Math.round(gbtn.getBoundingClientRect().width || box.parentNode.getBoundingClientRect().width || 320)));
      box.hidden = false;
      google.accounts.id.renderButton(box, { type: 'standard', theme: 'outline', size: 'large', text: 'continue_with', shape: 'rectangular', logo_alignment: 'center', width: w });
      gbtn.hidden = true;
      if (GOOGLE_ONE_TAP && !started) google.accounts.id.prompt();
    }).catch(function () { box.hidden = true; gbtn.hidden = false; });
  }

  /* ---------------- the member app -------------------------- */
  var started = false;
  function start(session) {
    if (started) return;
    started = true;
    show('me');
    // From self-defense.html (account.html?go=classes&interest=1#signup), or back from the confirmation email: open Classes.
    try {
      var h = location.hash.replace(/\?.*$/, '');
      if ((!h || h === '#' || h === '#signup') && (/[?&]interest=1(&|$)/.test(location.search) || localStorage.getItem('jdf_classes_interest'))) history.replaceState(null, '', location.pathname + location.search + '#classes');
    } catch (e) { /* private mode or old browser */ }
    app.enter({ email: session.user.email });
    // Lane invite: someone who came from an invitation or a referral link goes straight to the Ambassador tab to apply.
    try { if ((!location.hash || location.hash === '#') && localStorage.getItem('jdf_invite')) location.hash = '#ambassador'; } catch (e) { /* private mode */ }
    giving(session);
    profile(session.user.id).then(function (p) { return p; }, function () { return null; }).then(function (p) {
      var me = p || { status: 'pending', email: session.user.email };
      // A staff account is also a member. Arriving from the staff side goes straight back there; otherwise show the way in.
      if (me.role === 'staff') {
        if (wantStaff) { location.replace('admin.html'); return; }
        var sl = $('#m-staff-link'); if (sl) sl.hidden = false;
      }
      app.update('profile', me);
      if (p && !me.phone) askPhone(me);
      classes(session, me);
      settings(session, me);
      ambassador(session, me);
    });
  }

  /* ---------------- Ambassador (lane campaign, D9) -----------
     A member applies with a display name, a short note, an optional goal and photo link. Staff approve in the staff
     area. Once approved: the personal link to copy and share, totals, and the same form to edit the page.
     /api/ambassadors checks the sign-in and the confirmed email, and decides everything; this only draws it. */
  function ambassador(session, me) {
    var panel = $('#a-panel');
    if (!panel) return;
    var msg = $('#a-msg'), form = $('#a-form'), bio = $('#a-bio'), count = $('#a-bio-count');
    var current = null;
    var errText = function (j) {
      if (j.error === 'email_not_confirmed') return 'Confirm your email address first (check your inbox for the link we sent), then apply here.';
      if (j.error === 'invalid_fields') {
        var f = (j.fields || [])[0];
        return f === 'display_name' ? 'Enter a display name of at least 2 characters.' : f === 'bio' ? 'Keep your note to 600 characters.' : f === 'goal' ? 'Enter a goal in whole dollars, from $10.' : f === 'photo_url' ? 'The photo link must start with https://.' : 'Please check the form.';
      }
      if (j.error === 'rejected') return 'This application was not approved. Write to info@lajdf.com with questions.';
      if (j.error === 'not_allowed') return 'This account cannot apply. Write to info@lajdf.com with questions.';
      if (j.error === 'exists') return 'You already have an ambassador page.';
      if (j.error === 'not_configured' || j.status === 404) return 'The ambassador program opens here shortly. Please check back.';
      return 'That did not work. Please try again, or write to info@lajdf.com.';
    };
    var GOAL_SUGGESTED = '1800';
    var useGoal = $('#a-goal-use');
    if (useGoal) useGoal.addEventListener('click', function () { $('#a-goal').value = GOAL_SUGGESTED; useGoal.hidden = true; $('#a-goal').focus(); });
    var shareText = function (a) { return 'I am raising money for JDF Public Safety\'s year-end campaign. Every gift keeps trained patrol on our streets, for the whole community. Give through my page: ' + a.link; };

    function fill(a) {
      $('#a-name').value = a ? a.display_name : ((me && me.full_name) || '');
      bio.value = a ? a.bio : '';
      // Lane teams: a new application starts with the suggested $1,800 goal; an existing page without a goal is left
      // empty (saving never sets a goal the member did not choose) and offers "Use $1,800" instead.
      $('#a-goal').value = a && a.goal_cents ? Math.round(a.goal_cents / 100) : (a ? '' : GOAL_SUGGESTED);
      var use = $('#a-goal-use');
      if (use) use.hidden = !(a && !a.goal_cents);
      $('#a-photo').value = a && a.photo_url ? a.photo_url : '';
      $('#a-board').checked = a ? a.show_on_leaderboard !== false : true;
      count.textContent = String(bio.value.length);
    }

    function draw(a) {
      current = a;
      app.update('ambassador', a);
      $('#a-loading').hidden = true;
      $('#a-intro').hidden = !!a;
      var st = $('#a-state'), live = $('#a-live');
      live.hidden = !(a && a.status === 'approved');
      st.hidden = !(a && a.status !== 'approved');
      form.hidden = !!(a && a.status === 'rejected');
      $('#a-form-h').textContent = !a ? 'Apply to be an ambassador' : a.status === 'pending' ? 'Your application' : 'Edit your page';
      $('#a-submit').textContent = !a ? 'Send my application' : 'Save changes';
      if (a && a.status === 'pending') st.innerHTML = '<span class="p-pill wait">Waiting for approval</span><p>Thank you. JDF staff review every page before it goes live. You can still change your application below. Your link will be <b>' + esc(a.link) + '</b>.</p>';
      if (a && a.status === 'paused') st.innerHTML = '<span class="p-pill muted">Paused</span><p>Your page is paused, so gifts are not being credited to it right now. Write to <a href="mailto:info@lajdf.com" class="m-text-link">info@lajdf.com</a> to turn it back on.</p>';
      if (a && a.status === 'rejected') st.innerHTML = '<span class="p-pill bad">Not approved</span><p>This application was not approved. Write to <a href="mailto:info@lajdf.com" class="m-text-link">info@lajdf.com</a> with questions.</p>';
      if (a && a.status === 'approved') {
        $('#a-link').value = a.link;
        $('#a-preview').href = a.link.replace(/^https:\/\/www\.lajdf\.com\//, location.origin + '/');
        $('#a-wa').href = 'https://wa.me/?text=' + encodeURIComponent(shareText(a));
        $('#a-sms').href = 'sms:?&body=' + encodeURIComponent(shareText(a));
        $('#a-mail').href = 'mailto:?subject=' + encodeURIComponent('Help me support JDF Public Safety before December 31') + '&body=' + encodeURIComponent(shareText(a));
        $('#a-native').hidden = !navigator.share;
        $('#a-raised').textContent = usd(a.raised_cents);
        $('#a-gifts').textContent = String(a.gifts);
        var pct = a.goal_cents ? Math.min(100, a.raised_cents * 100 / a.goal_cents) : 0;
        var bar = $('#a-bar');
        bar.hidden = !a.goal_cents;
        bar.setAttribute('aria-valuenow', String(Math.floor(pct)));
        bar.querySelector('i').style.width = (pct > 0 ? Math.max(pct, 1.5) : 0) + '%';
        $('#a-goal-line').textContent = a.goal_cents ? Math.floor(pct) + '% of your ' + usd(a.goal_cents) + ' goal' : 'Set your own goal below. It shows on your page and the leaderboard.';
        if (a.bio_hidden) say(msg, 'JDF staff have hidden your note on the public page for now. Write to info@lajdf.com with questions.', true);
      }
      fill(a);
    }

    // Lane invite: ambassador-join.html keeps the invitation token or referral code here until this person applies.
    function carried() { try { var v = JSON.parse(localStorage.getItem('jdf_invite') || 'null'); return v && typeof v === 'object' && (!v.at || Date.now() - v.at < 30 * 86400e3) ? v : null; } catch (e) { return null; } }
    function load() {
      var c = carried();
      if (c && c.t) api('/api/ambassadors', { action: 'invite_claim', token: c.t });   // account created: marks the invitation as joined
      return api('/api/ambassadors', { action: 'me' }).then(function (j) {
        if (!j.ok) { $('#a-loading').hidden = true; $('#a-intro').hidden = false; form.hidden = true; return say(msg, errText(j), true); }
        draw(j.ambassador || null);
      });
    }

    bio.addEventListener('input', function () { count.textContent = String(bio.value.length); });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var btn = $('#a-submit');
      var body = { action: current ? 'update' : 'apply', display_name: $('#a-name').value.trim(), bio: bio.value, goal_dollars: $('#a-goal').value.trim(), photo_url: $('#a-photo').value.trim(), show_on_leaderboard: $('#a-board').checked };
      var inv = !current && carried();
      if (inv && inv.t) body.invite_token = inv.t;
      if (inv && inv.r) body.referral_code = inv.r;
      if (body.display_name.length < 2) return say(msg, 'Enter a display name of at least 2 characters.', true);
      if (body.photo_url && !/^https:\/\//.test(body.photo_url)) return say(msg, 'The photo link must start with https://.', true);
      btn.disabled = true; say(msg, current ? 'Saving…' : 'Sending your application…');
      api('/api/ambassadors', body).then(function (j) {
        btn.disabled = false;
        if (!j.ok) return say(msg, errText(j), true);
        var was = current;
        if (!was) { try { localStorage.removeItem('jdf_invite'); } catch (e) { /* private mode */ } }
        draw(j.ambassador);
        say(msg, !was ? 'Thank you. Your application is in, and JDF staff will review it.' : 'Saved. Your page is updated.');
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    });
    $('#a-copy').addEventListener('click', function () {
      var input = $('#a-link'), done = function () { say(msg, 'Your link is copied. Paste it into a message.'); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(input.value).then(done, function () { input.select(); try { document.execCommand('copy'); done(); } catch (err) { say(msg, 'Press and hold the link to copy it.', true); } });
      else { input.select(); try { document.execCommand('copy'); done(); } catch (err) { say(msg, 'Press and hold the link to copy it.', true); } }
    });
    $('#a-native').addEventListener('click', function () {
      if (current && navigator.share) navigator.share({ title: 'JDF Public Safety', text: shareText(current).replace(/ Give through my page: .*$/, ''), url: current.link }).catch(function () {});
    });

    // The campaign figures for Home come from the public read; the member's own record from 'me'.
    fetch('/api/ambassadors').then(function (r) { return r.ok ? r.json() : null; }).then(function (j) { if (j && j.ok && j.campaign) app.update('campaign', j.campaign); }).catch(function () {});
    load();
  }

  /* ---------------- My giving (donor section) ----------------
     One account per person: a donor signs in with the same login as a member. The server (/api/donor-giving and
     /api/donor-subscription) checks the token and that the email is confirmed, and returns only this person's
     gifts. Nothing here decides who may see what; this only draws what the server returns. */
  function giving(session) {
    var day = function (iso) { return new Date(iso).toLocaleDateString('en-US', { timeZone: TZ, year: 'numeric', month: 'short', day: 'numeric' }); };
    var msg = $('#g-msg');
    var call = api;
    var errText = function (j) {
      if (j.error === 'email_not_confirmed') return 'Confirm your email address first (check your inbox for the link we sent), then your giving appears here.';
      if (j.error === 'bad_amount') return 'That amount is outside what can be given online. Write to info@lajdf.com.';
      if (j.error === 'same_amount') return 'That is already your monthly amount.';
      if (j.error === 'cannot_now') return 'That change cannot be made right now, for example because the gift is already paused or ending. Write to info@lajdf.com if you need help.';
      if (j.error === 'not_active') return 'This monthly gift is not active right now.';
      if (j.error === 'not_configured' || j.error === 'square_not_configured') return 'This is not available yet. Write to info@lajdf.com.';
      return 'That did not work. Please try again, or write to info@lajdf.com.';
    };
    var stateOf = function (s) {
      return s.canceled_at || s.canceled_date ? '<span class="p-pill bad">Ending' + (s.canceled_date ? ' ' + esc(s.canceled_date) : '') + '</span>'
        : s.paused ? '<span class="p-pill wait">Paused</span>'
        : s.next_change && s.next_change.type === 'pause' ? '<span class="p-pill wait">Pausing' + (s.next_change.date ? ' ' + esc(s.next_change.date) : '') + '</span>'
        : s.active ? '<span class="p-pill ok">Active</span>' : '<span class="p-pill muted">' + esc(s.status) + '</span>';
    };

    function draw(d) {
      var subs = d.subscriptions || [];
      var live = subs.filter(function (s) { return !(s.canceled_at || s.canceled_date) && (s.active || s.paused); });
      $('#g-year-total').textContent = usd(d.year_total_cents);
      $('#g-year-label').textContent = 'Given in ' + (d.this_year || new Date().getFullYear());
      $('#g-life-total').textContent = usd(d.lifetime_cents);
      $('#g-count').textContent = d.gifts.length === 1 ? '1 gift' : d.gifts.length + ' gifts';
      $('#g-month-total').textContent = live.length ? usd(live.reduce(function (n, s) { return n + Number(s.amount_cents || 0); }, 0)) : 'None';
      $('#g-month-label').innerHTML = live.length ? (live.some(function (s) { return s.paused; }) ? 'a month, paused' : 'a month') : '<a href="donate.html" style="color:var(--m-gold-text);font-weight:700;">Start a monthly gift</a>';

      var seat = d.founder_number ? '<p class="m-founder"><b>Founders Club</b><span>Seat No. ' + esc(d.founder_number) + ' of 18. Thank you.</span></p>' : '';
      $('#g-body').innerHTML = seat + (d.gifts.length ? '' : '<p class="p-empty">No gifts are linked to ' + esc(d.email) + ' yet. If you gave with a different email address, write to <a href="mailto:info@lajdf.com" style="color:var(--m-gold-text);font-weight:700;">info@lajdf.com</a>.</p>');
      $('#g-body').hidden = !$('#g-body').innerHTML;

      $('#g-gifts').hidden = !d.gifts.length;
      $('#g-rows').innerHTML = d.gifts.map(function (g) {
        var amt = usd(g.net_cents) + (g.refunded_cents ? '<small>after a ' + usd(g.refunded_cents) + ' refund</small>' : '');
        return '<tr><td class="g-date">' + esc(day(g.paid_at)) + '</td><td class="g-fund">' + esc(g.fund_label) + '</td><td class="g-type">' + (g.frequency === 'monthly' ? 'Monthly' : 'One-time') + '</td><td class="num">' + amt + '</td>' +
          '<td class="g-rec">' + (g.status === 'refunded' ? '<span class="p-pill muted">Refunded</span>' : '<button type="button" class="m-text-link" data-receipt="' + esc(g.id) + '">View receipt ' + esc(g.receipt_id) + '</button> <button type="button" class="m-text-link" data-receipt-pdf="' + esc(g.id) + '" data-receipt-no="' + esc(g.receipt_id) + '">Download receipt (PDF)</button>') + '</td></tr>';
      }).join('');

      $('#g-statement').hidden = !d.years.length;
      $('#g-year').innerHTML = d.years.map(function (y) { return '<option value="' + esc(y) + '">' + esc(y) + '</option>'; }).join('');

      $('#g-monthly').hidden = !subs.length;
      $('#g-subs').innerHTML = subs.map(function (s) {
        var pending = s.pending_amount_cents ? ' Changing to ' + usd(s.pending_amount_cents) + ' from your next payment.' : '';
        var ended = s.canceled_at || s.canceled_date || !(s.active || s.paused);
        var actions = ended ? '' :
          (s.paused ? '<button type="button" class="m-btn small" data-sub-act="resume" data-sub="' + esc(s.id) + '">Resume</button>' :
            '<form data-sub-change="' + esc(s.id) + '"><label for="g-amt-' + esc(s.id) + '">New amount $</label><input id="g-amt-' + esc(s.id) + '" type="number" min="1" step="1" inputmode="numeric" required><button type="submit" class="m-btn small">Change</button></form>' +
            '<button type="button" class="m-text-link" data-sub-act="pause" data-sub="' + esc(s.id) + '">Pause</button>') +
          '<button type="button" class="m-text-link bad" data-sub-act="cancel" data-sub="' + esc(s.id) + '">Cancel</button>';
        return '<div class="m-sub"><div class="m-sub-main"><div class="m-row"><b>' + usd(s.amount_cents) + ' a month</b>' + stateOf(s) + '</div>' +
          '<small>' + esc(s.fund_label) + '. Since ' + esc(day(s.created_at)) + '.' + pending + '</small></div><div class="m-sub-act">' + actions + '</div></div>';
      }).join('');
      app.update('giving', d);
    }

    function load() {
      return call('/api/donor-giving', { action: 'summary' }).then(function (j) {
        if (!j.ok) {
          $('#g-body').innerHTML = ''; say(msg, errText(j), true);
          ['#g-year-total', '#g-life-total', '#g-month-total'].forEach(function (id) { $(id).textContent = '$0'; });
          app.update('giving', { error: j.error === 'email_not_confirmed' ? 'Confirm your email address first, then your giving appears here.' : 'Your giving could not be loaded right now. Open My giving to try again.' });
          return;
        }
        draw(j);
      });
    }

    function view(title, html) {
      $('#g-viewer').hidden = false;
      $('#g-viewer-title').textContent = title;
      $('#g-frame').srcdoc = html;
      $('#g-viewer').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    $('#g-panel').addEventListener('click', function (e) {
      var t = e.target.closest ? e.target.closest('[data-receipt],[data-receipt-pdf],[data-sub-act]') : e.target;
      if (!t) return;
      var rid = t.getAttribute('data-receipt'), act = t.getAttribute('data-sub-act'), pdf = t.getAttribute('data-receipt-pdf');
      if (pdf) {
        say(msg, 'Preparing your receipt…');
        downloadPdf('/api/receipt?id=' + encodeURIComponent(pdf), 'JDF-receipt-' + String(t.getAttribute('data-receipt-no') || '').replace(/^JDF-/, '') + '.pdf').then(function (r) {
          say(msg, r.ok ? 'Your receipt was downloaded.' : 'We could not prepare that receipt just now. Try again, or write to info@lajdf.com.', !r.ok);
        });
      }
      if (rid) {
        say(msg, 'Opening your receipt…');
        call('/api/donor-giving', { action: 'receipt', id: rid }).then(function (j) {
          if (!j.ok) return say(msg, errText(j), true);
          say(msg, ''); view('Receipt ' + j.receipt_id, j.html);
        });
      }
      if (act) {
        var sid = t.getAttribute('data-sub');
        var ask = { cancel: 'Cancel your monthly gift? Payments already made are not refunded, and nothing more is charged after the period you have paid for.', pause: 'Pause your monthly gift from your next billing date?', resume: 'Resume your monthly gift?' }[act];
        if (ask && !window.confirm(ask)) return;
        t.disabled = true;
        call('/api/donor-subscription', { action: act, subscription_id: sid }).then(function (j) {
          t.disabled = false;
          if (!j.ok) return say(msg, errText(j), true);
          say(msg, { cancel: 'Your monthly gift will end after the period you have paid for. Thank you for what you have given.', pause: 'Your monthly gift will pause from your next billing date.', resume: 'Your monthly gift is resumed.' }[act]);
          load();
        });
      }
    });
    $('#g-panel').addEventListener('submit', function (e) {
      var sid = e.target.getAttribute('data-sub-change');
      if (!sid) return;
      e.preventDefault();
      var dollars = Number(e.target.querySelector('input').value);
      if (!isFinite(dollars) || dollars < 1) return say(msg, 'Enter a whole-dollar amount.', true);
      say(msg, 'Saving…');
      call('/api/donor-subscription', { action: 'change_amount', subscription_id: sid, amount_cents: Math.round(dollars * 100) }).then(function (j) {
        if (!j.ok) return say(msg, errText(j), true);
        say(msg, 'Done. Your monthly gift becomes ' + usd(j.amount_cents) + ' from your next payment.'); load();
      });
    });
    $('#g-stmt-btn').addEventListener('click', function () {
      var y = $('#g-year').value;
      say(msg, 'Opening your statement…');
      call('/api/donor-giving', { action: 'statement', year: Number(y) }).then(function (j) {
        if (!j.ok) return say(msg, errText(j), true);
        say(msg, ''); view('Giving statement ' + y, j.html);
      });
    });
    var stmtPdf = document.createElement('button');
    stmtPdf.type = 'button'; stmtPdf.className = 'm-btn ghost'; stmtPdf.textContent = 'Download statement (PDF)';
    $('#g-stmt-btn').insertAdjacentElement('afterend', stmtPdf);
    stmtPdf.addEventListener('click', function () {
      var y = $('#g-year').value;
      say(msg, 'Preparing your statement…');
      downloadPdf('/api/receipt?year=' + encodeURIComponent(y), 'JDF-giving-statement-' + y + '.pdf').then(function (r) {
        say(msg, r.ok ? 'Your statement was downloaded.' : 'We could not prepare that statement just now. Try again, or write to info@lajdf.com.', !r.ok);
      });
    });
    /* ---- Payment methods (lane AF) ----
       Lists the donor's saved cards from /api/donor-cards (which re-checks the sign-in and that each card is theirs),
       removes one (Square is told first), and adds one through Square's own card field: the card number is typed into
       Square's iframe and only a one-time token comes back here. */
    (function paymentMethods() {
      var sec = $('#g-methods'), list = $('#g-cards'), cmsg = $('#g-cards-msg'), addBtn = $('#g-card-add'), form = $('#g-card-form'), box = $('#g-card-box');
      if (!sec) return;
      var mounted = null, pendingRemove = '';
      var cardText = function (c) { return (c.brand || 'Card') + (c.last4 ? ' ending ' + c.last4 : ''); };
      var expText = function (c) { return c.exp_month && c.exp_year ? (c.expired ? 'Expired ' : 'Expires ') + ('0' + c.exp_month).slice(-2) + '/' + String(c.exp_year).slice(-2) : ''; };
      var cardErr = function (j) {
        if (j.error === 'email_not_confirmed') return 'Confirm your email address first, then you can save a card.';
        if (j.message && (j.error === 'card_declined' || j.error === 'too_many_cards' || j.error === 'invalid_fields')) return j.message;
        return 'That did not work. Please try again, or write to info@lajdf.com.';
      };
      function draw(cards) {
        if (!cards.length) { list.innerHTML = '<li class="af-empty">No saved cards yet. Add one to give again in one step.</li>'; return; }
        list.innerHTML = cards.map(function (c) {
          var asking = pendingRemove === c.id;
          return '<li><span><b>' + esc(cardText(c)) + '</b><small>' + esc(expText(c)) + '</small></span><span class="af-row-actions">' +
            (asking ? '<button type="button" class="m-btn small" data-card-remove-yes="' + esc(c.id) + '" aria-label="Yes, remove ' + esc(cardText(c)) + '">Yes, remove</button><button type="button" class="m-text-link" data-card-remove-no>Keep it</button>'
              : '<button type="button" class="m-text-link" data-card-remove="' + esc(c.id) + '" aria-label="Remove ' + esc(cardText(c)) + '">Remove</button>') + '</span></li>';
        }).join('');
      }
      var cards = [];
      function load() {
        return call('/api/donor-cards', { action: 'list' }).then(function (j) {
          if (j.error === 'not_configured' || j.status === 404) { sec.hidden = true; return; }   // cards are not switched on here
          sec.hidden = false;
          if (!j.ok) { cards = []; list.innerHTML = '<li class="af-empty">Your saved cards could not be loaded right now.</li>'; if (j.error === 'email_not_confirmed') say(cmsg, cardErr(j), true); return; }
          cards = j.cards || []; draw(cards);
        });
      }
      function closeForm() {
        form.hidden = true; addBtn.hidden = false;
        if (mounted) { try { mounted.destroy(); } catch (e) { /* gone */ } mounted = null; }
        box.innerHTML = '';
      }
      addBtn.addEventListener('click', function () {
        say(cmsg, '');
        form.hidden = false; addBtn.hidden = true;
        if (app.demo) { box.innerHTML = '<span class="p-empty">Demo: the secure Square card field appears here. Press Save card to add a sample card.</span>'; return; }
        if (!window.JDFSquare || !JDFSquare.isEnabled()) { closeForm(); return say(cmsg, 'Saving a card is not available right now. Write to info@lajdf.com.', true); }
        box.innerHTML = '<span class="p-empty">Loading the secure card form&hellip;</span>';
        JDFSquare.mount(box).then(function (c) { box.querySelectorAll('.p-empty').forEach(function (n) { n.remove(); }); mounted = c; }, function (e) { closeForm(); say(cmsg, (e && e.donorMessage) || 'The secure card form could not load.', true); });
      });
      $('#g-card-cancel').addEventListener('click', function () { closeForm(); say(cmsg, ''); });
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        var go = $('#g-card-save'); if (go.disabled) return;
        if (!app.demo && !mounted) return;
        go.disabled = true; say(cmsg, 'Saving your card…');
        var meta = (session.user && session.user.user_metadata) || {}, parts = String(meta.full_name || '').trim().split(/\s+/);
        var billing = { givenName: parts[0] || 'Member', familyName: parts.slice(1).join(' ') || parts[0] || 'Member', email: session.user && session.user.email };
        var fail = function (m) { go.disabled = false; say(cmsg, m, true); };
        var key = (window.JDFSquare && JDFSquare.uuid) ? JDFSquare.uuid() : '';
        var tokenP = app.demo ? Promise.resolve('cnon:demo-token') : mounted.tokenize();
        tokenP.then(function (token) {
          return (app.demo ? Promise.resolve('demo') : JDFSquare.verifyStore(token, billing)).then(function (vt) {
            return call('/api/donor-cards', { action: 'save', token: token, verificationToken: vt, idempotencyKey: key });
          });
        }).then(function (j) {
          if (!j.ok) return fail(cardErr(j));
          go.disabled = false; closeForm(); say(cmsg, cardText(j.card) + ' was saved.'); load();
        }, function (err) { fail((err && err.donorMessage) || 'We could not read that card. Please check the details and try again.'); });
      });
      list.addEventListener('click', function (e) {
        var t = e.target.closest ? e.target.closest('button') : null; if (!t) return;
        if (t.hasAttribute('data-card-remove')) { pendingRemove = t.getAttribute('data-card-remove'); say(cmsg, ''); draw(cards); var y = list.querySelector('[data-card-remove-yes]'); if (y) y.focus(); return; }
        if (t.hasAttribute('data-card-remove-no')) { pendingRemove = ''; draw(cards); return; }
        var id = t.getAttribute('data-card-remove-yes'); if (!id) return;
        t.disabled = true; say(cmsg, 'Removing…');
        var send = function (confirmed) {
          return call('/api/donor-cards', { action: 'remove', id: id, confirm: confirmed ? true : undefined }).then(function (j) {
            if (j.ok) { pendingRemove = ''; say(cmsg, 'The card was removed.'); return load(); }
            t.disabled = false;
            if (j.error === 'card_pays_monthly') {
              // The server asks for a second, explicit yes before it disables a card that pays a monthly gift.
              if (window.confirm(j.message || 'This card pays your monthly gift. Remove it anyway?')) { t.disabled = true; return send(true); }
              pendingRemove = ''; draw(cards); return say(cmsg, 'The card was kept.');
            }
            say(cmsg, cardErr(j), true);
          });
        };
        send(false);
      });
      load();
    })();

    $('#g-close').addEventListener('click', function () { $('#g-viewer').hidden = true; $('#g-frame').srcdoc = ''; });
    $('#g-print').addEventListener('click', function () { var f = $('#g-frame'); try { f.contentWindow.focus(); f.contentWindow.print(); } catch (err) { window.print(); } });

    load();
  }

  /* ---------------- trainings.html (now the Classes section of account.html) ------------------ */
  function classes(session, me) {
    var uid = session.user.id, root = $('#p-classes'), list = $('#p-sessions'), my = $('#p-my'), mine = $('#p-mine'), msg = $('#p-msg'), byId = {};
    var COLS = 'id,title,starts_at,ends_at,capacity,price_cents,area,training_tracks(name,audience)';
    var approved = me.status === 'approved', blocked = me.status === 'blocked';
    var FLYER = '<figure class="cl-flyer"><a href="images/classes/self-defense-flyer.jpg" target="_blank" rel="noopener"><img src="images/classes/self-defense-flyer.jpg" width="472" height="478" alt="Flyer: A JDF and IDF Veterans Joint Program. Self-defense and combat training for civilians in Los Angeles." loading="lazy"></a>' +
      '<figcaption><b>Self-defense and combat training</b><span>No dates yet. You\'re on the list and we\'ll email you when dates are posted.</span><a class="m-text-link" href="self-defense.html">About the program</a></figcaption></figure>';

    // reveal_at (when the address becomes visible) comes from the database: db/training.sql,
    // address_reveal_hours(). If that update is not in place yet, load the schedule without it.
    // The calendar columns (db/calendar.sql: who it is for, what kind, when it is published) the same way.
    var CAL_COLS = ',audience,category,publish_at';
    function sessionsQuery(withReveal, withCal) {
      return db.from('training_sessions').select(COLS + (withCal ? CAL_COLS : '') + (withReveal ? ',reveal_at' : '')).eq('status', 'scheduled').gt('starts_at', new Date().toISOString()).order('starts_at')
        .then(function (r) { return r.error && withCal ? sessionsQuery(withReveal, false) : r.error && withReveal ? sessionsQuery(false, false) : r; });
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
      if (loc) return '<div class="p-loc"><b>' + esc(loc.venue) + '</b> ' + esc(loc.address) + (loc.arrival_notes ? '<br>' + esc(loc.arrival_notes) : '') + '<small>Please do not share or post this location.</small></div>';
      if (reg && reg.status === 'confirmed') {
        return '<p class="p-loc muted">' + (s.reveal_at ? 'The location appears here on ' + esc(fmtWhen(s.reveal_at)) + ' (Los Angeles time), and in your reminder email.' : 'The location appears here shortly before class, and in your reminder email.') + '</p>';
      }
      if (reg && reg.status === 'requested') return '<p class="p-loc muted">Your request is in. Once your account is approved your seat is confirmed, and the location is sent 24 hours before class.</p>';
      if (reg) return '<p class="p-loc muted">The location is shared only with confirmed seats, shortly before class.</p>';
      return '<p class="p-loc muted">The location is shared with confirmed members shortly before class.</p>';
    }

    var title = function (s) { return s.title || (s.training_tracks || {}).name || 'Training session'; };
    var hours = function (s) { return fmtTime(s.starts_at) + (s.ends_at ? ' to ' + fmtTime(s.ends_at) : ''); };
    var tile = function (s) { return '<div class="p-when" aria-hidden="true"><small>' + esc(part(s.starts_at, { weekday: 'short' })) + '</small><b>' + esc(part(s.starts_at, { day: 'numeric' })) + '</b><span>' + esc(part(s.starts_at, { month: 'short' })) + '</span></div>'; };
    function facts(s) {
      var t = s.training_tracks || {};
      var rows = [['When', fmtDate(s.starts_at) + ', ' + hours(s)]];
      if (s.title && t.name && t.name !== s.title) rows.push(['Track', t.name]);
      if (t.audience) rows.push(['For', t.audience]);
      if (s.area) rows.push(['Area', s.area]);
      return '<dl class="m-facts">' + rows.map(function (r) { return '<div><dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd></div>'; }).join('') + '</dl>';
    }
    // 'requested' = a pending account asked for a seat. No seat is held until staff approve the account (db/class-requests.sql).
    var REG_TEXT = { confirmed: 'You are registered', waitlist: 'On the waitlist', requested: 'Requested, waiting for account approval' };
    var regPill = function (r) { return '<span class="p-pill ' + (r.status === 'confirmed' ? 'ok' : 'wait') + '">' + esc(REG_TEXT[r.status] || 'Requested') + '</span>'; };
    var cancelBtn = function (s, r) { return '<button type="button" class="m-text-link" data-cancel="' + esc(s.id) + '">' + (r.status === 'confirmed' ? 'Cancel my seat' : r.status === 'requested' ? 'Withdraw my request' : 'Leave the waitlist') + '</button>'; };
    var REQUESTED_MSG = 'Request received. We review every new account; once you\'re approved your seat is confirmed and we email you.';

    function load() {
      Promise.all([
        sessionsQuery(true, true),
        db.rpc('session_availability'),
        db.from('registrations').select('session_id,status,payment_status').eq('user_id', uid).neq('status', 'cancelled'),
        db.from('session_locations').select('session_id,venue,address,arrival_notes')
      ]).then(function (r) {
        var sessions = r[0].data || [], taken = {}, reg = {}, loc = {};
        // Only published sessions (the database enforces this too: db/calendar.sql).
        sessions = sessions.filter(function (s) { return !s.publish_at || new Date(s.publish_at) <= new Date(); });
        calSeen = { taken: taken, reg: reg, loc: loc };
        byId = {};
        sessions.forEach(function (s) { byId[s.id] = s; });
        (r[1].data || []).forEach(function (a) { taken[a.session_id] = a.taken; });
        (r[2].data || []).forEach(function (a) { reg[a.session_id] = a; });
        (r[3].data || []).forEach(function (a) { loc[a.session_id] = a; });
        // Only registrations for sessions still on the schedule count as upcoming (old seats stay in the table).
        var upcoming = sessions.filter(function (s) { return reg[s.id]; });

        if (blocked) my.innerHTML = '<p class="p-empty">This account cannot register for classes. Call (213) 260-0061 with questions.</p>';
        else my.innerHTML = upcoming.length ? '<div class="m-mine-list">' + upcoming.map(function (s) {
          var mr = reg[s.id];
          return '<div class="m-mine-row"><div class="m-mine-when"><b>' + esc(part(s.starts_at, { weekday: 'short', month: 'short', day: 'numeric' })) + '</b><span>' + esc(hours(s)) + '</span></div>' +
            '<div><h3>' + esc(title(s)) + '</h3><div class="m-row">' + regPill(mr) + '</div>' + locationHtml(s, mr, loc[s.id]) + '</div>' +
            '<div class="m-mine-act">' + cancelBtn(s, mr) + '</div></div>';
        }).join('') + '</div>' : (sessions.length ? '<p class="p-empty">You have no upcoming registrations. Pick a session below.</p>' : '<p class="p-empty">No registrations yet.</p>');
        mine.textContent = upcoming.length ? (upcoming.length === 1 ? '1 upcoming' : upcoming.length + ' upcoming') : '';

        if ($('#cl-top')) $('#cl-top').innerHTML = !blocked && !sessions.length ? FLYER : '';
        if (blocked) { list.innerHTML = '<p class="p-empty">Classes are not available on this account.</p>'; }
        else if (!sessions.length) { list.innerHTML = '<p class="p-empty">Dates are not announced yet. You are pre-registered, and we will email you the dates first.</p>'; }
        else list.innerHTML = sessions.map(function (s) {
          var left = Math.max(0, s.capacity - (taken[s.id] || 0)), mineReg = reg[s.id];
          var action = mineReg
            ? regPill(mineReg) + cancelBtn(s, mineReg)
            : '<button type="button" class="m-btn" data-register="' + esc(s.id) + '">' + (!approved ? 'Request a seat' : left ? 'Register' : 'Join waitlist') + '</button>';
          // A session the member holds a seat in shows its location (or when it will appear) under My registrations.
          var where = mineReg ? '<p class="p-loc muted">' + (mineReg.status === 'confirmed' ? 'Your seat is confirmed. Location details are under My registrations.' : mineReg.status === 'requested' ? 'Request received. Once your account is approved your seat is confirmed and we email you.' : 'You are on the waitlist. We will email you if a seat opens.') + '</p>' : locationHtml(s, null, null);
          return '<article class="p-session' + (mineReg ? ' is-mine' : '') + '">' + tile(s) +
            '<div class="p-what"><h3>' + esc(title(s)) + '</h3>' + facts(s) + where + '</div>' +
            '<div class="p-act"><span class="p-seats">' + (left ? left + ' of ' + s.capacity + ' seats open' : 'Full') + ' · ' + money(s.price_cents) + '</span>' + action + '</div></article>';
        }).join('');

        if (cal) cal.setEvents(sessions.map(function (s) { return window.JDFCalendar.fromMember(s, { taken: taken[s.id], reg: reg[s.id], loc: loc[s.id] }); }));

        var nx = upcoming[0], sg = sessions[0];
        app.update('classes', {
          approved: approved, count: upcoming.length,
          next: nx ? { title: title(nx), date: fmtDate(nx.starts_at), time: hours(nx), status: reg[nx.id].status,
            dow: part(nx.starts_at, { weekday: 'short' }), day: part(nx.starts_at, { day: 'numeric' }), mon: part(nx.starts_at, { month: 'short' }),
            place: loc[nx.id] ? 'The location is shown in Classes, under My registrations.'
              : reg[nx.id].status === 'requested' ? 'Once your account is approved your seat is confirmed and we email you.'
              : reg[nx.id].status !== 'confirmed' ? 'We will email you if a seat opens.'
              : nx.reveal_at ? 'The location appears on ' + fmtWhen(nx.reveal_at) + ' (Los Angeles time).' : 'The location appears shortly before class.' } : null,
          suggest: sg ? { title: title(sg), date: fmtDate(sg.starts_at) } : null,
        });
      }, function () {
        list.innerHTML = '<p class="p-empty">The schedule could not be loaded. Please try again in a minute.</p>';
        app.update('classes', { error: true });
      });
    }

    root.addEventListener('click', function (e) {
      var t = e.target.closest ? e.target.closest('[data-register],[data-cancel]') : e.target;
      if (!t) return;
      var r = t.getAttribute('data-register'), c = t.getAttribute('data-cancel');
      if (r) {
        t.disabled = true;
        db.rpc('register_for_session', { p_session: r }).then(function (res) {
          if (res.error) { t.disabled = false; return say(msg, /not_approved/.test(res.error.message) ? 'Your account is still waiting for approval.' : /too_many_attempts/.test(res.error.message) ? 'Please contact JDF to join this class.' : 'That session is no longer available.', true); }
          var s = byId[r] || {}, open = s.reveal_at && new Date(s.reveal_at) <= new Date();
          // 'requested': no seat yet. api/training-notify sends the "request received" email (never an address);
          // the confirmation follows when staff approve the account.
          if (res.data === 'requested') { say(msg, REQUESTED_MSG); notify(r); load(); window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
          say(msg, res.data === 'confirmed'
            ? 'Your seat is confirmed and a confirmation email is on its way. ' + (open ? 'The location is shown under My registrations.' : 'The location appears under My registrations' + (s.reveal_at ? ' from ' + fmtWhen(s.reveal_at) : ' shortly before class') + ', and in a reminder email.')
            : 'The session is full. You are on the waitlist, and we will email you if a seat opens.');
          notify(r);
          load();
          window.scrollTo({ top: 0, behavior: 'smooth' });
        });
      }
      var wasRequest = c && reqOf(c) === 'requested';
      if (c && window.confirm(wasRequest ? 'Withdraw your request for this session?' : 'Cancel your seat in this session?')) {
        db.rpc('cancel_registration', { p_session: c }).then(function (res) {
          if (res.error) return say(msg, 'That did not work. Call the Public Safety Hotline at (213) 260-0061.', true);
          say(msg, wasRequest ? 'Your request was withdrawn.' : 'Your seat was cancelled.');
          if (wasRequest) { load(); return; }   // a request held no seat, so nobody moves up
          notify(c, 'cancelled');   // the next member on the waitlist gets the seat and an email
          load();
        });
      }
    });

    $('#p-status').hidden = approved;
    $('#p-status').textContent = blocked ? 'This account cannot register for training. Call (213) 260-0061 with questions.' : 'Your account is waiting for approval. You can request a seat and join the interest list now. Once we approve you, your requested seats are confirmed and we email you.';
    interestCard(uid, blocked);
    if (me.role === 'staff') $('#p-admin-link').hidden = false;

    // The calendar (js/calendar.js), for approved members. Its Register and Cancel buttons carry data-register and
    // data-cancel, so the click handler above does the work; the location block is locationHtml(), unchanged.
    var calSeen = { taken: {}, reg: {}, loc: {} };
    var reqOf = function (sid) { var x = calSeen.reg[sid]; return x ? x.status : null; };
    var regError = function (e) { return /not_approved/.test(e.message) ? 'Your account is still waiting for approval.' : /too_many_attempts/.test(e.message) ? 'Please contact JDF to join this class.' : 'That session is no longer available.'; };
    var cal = approved && window.JDFCalendar && $('#p-cal') ? window.JDFCalendar.create($('#p-cal'), {
      mode: 'member', viewer: uid, headingLevel: 3, mirror: msg, url: location.origin + location.pathname + '#classes',
      panel: function (s) {
        var mr = calSeen.reg[s.id], open = s.capacity - (calSeen.taken[s.id] || 0) > 0, started = new Date(s.starts_at) <= new Date();
        return locationHtml(s, mr || null, calSeen.loc[s.id] || null) + (started ? '' : mr ? cancelBtn(s, mr)
          : '<button type="button" class="m-btn" data-register="' + esc(s.id) + '">' + (open ? 'Register' : 'Join waitlist') + '</button>');
      },
      // "Select several": one register call per session, in date order, then one reload.
      registerMany: function (ids) {
        var out = [];
        return ids.reduce(function (p, id) {
          return p.then(function () {
            return db.rpc('register_for_session', { p_session: id }).then(function (res) {
              if (res.error) out.push({ id: id, ok: false, text: regError(res.error) });
              else { out.push({ id: id, ok: true, status: res.data }); notify(id); }
            }, function () { out.push({ id: id, ok: false, text: 'That did not work. Please try again.' }); });
          });
        }, Promise.resolve()).then(function () { load(); return out; });
      },
    }) : null;
    if ($('#p-cal-wrap')) $('#p-cal-wrap').hidden = !cal;
    load();
  }

  /* ---------------- Interest list (db/class-requests.sql: set_class_interest) -----
     No obligation, and pending members can use it. account.html?go=classes&interest=1 (from self-defense.html)
     opens it straight away, also after sign-up and the confirmation email (remembered in localStorage). */
  function interestCard(uid, blocked) {
    var box = $('#cl-interest'), form = $('#cl-int-form'), saved = $('#cl-int-saved'), imsg = $('#cl-int-msg'), edit = $('#cl-int-edit');
    if (!box || !form) return;
    if (blocked) { box.hidden = true; return; }
    box.hidden = false;
    var PROG = { civilian: 'Civilian classes (men & women)', women: 'Women\'s classes', firearms: 'Firearms program (planned)', kids: 'Kids', not_sure: 'Not sure' };
    var LEVEL = { 'new': 'New to this', some: 'Some experience', experienced: 'Experienced', not_sure: 'Not sure' };
    var current = null;
    function showSaved(v) {
      current = v;
      var has = v && ((v.programs || []).length || v.level || v.note);
      saved.hidden = !has; form.hidden = !!has;
      if (!has) return;
      var any = !(v.programs || []).length || ((v.programs || []).length === 1 && v.programs[0] === 'not_sure');
      $('#cl-int-summary').innerHTML = '<span class="p-pill ok">You are pre-registered</span> ' +
        (any ? 'Dates are not announced yet. We will email you the dates first. No obligation.' :
        esc((v.programs || []).map(function (k) { return PROG[k] || k; }).join(', ')) + (v.level ? '. Level: ' + esc(LEVEL[v.level] || v.level) : '') + '. We will email you the dates first.');
    }
    function fill(v) {
      $$('input[name="programs"]', form).forEach(function (c) { c.checked = !!(v && (v.programs || []).indexOf(c.value) >= 0); });
      $$('input[name="level"]', form).forEach(function (r) { r.checked = !!(v && v.level === r.value); });
      form.elements.note.value = (v && v.note) || '';
    }
    function openForm(focus) {
      fill(current); saved.hidden = true; form.hidden = false;
      if (focus) {
        box.scrollIntoView({ block: 'start' });
        var f = form.querySelector('input'); if (f) try { f.focus({ preventScroll: true }); } catch (e) { f.focus(); }
      }
    }
    edit.addEventListener('click', function () { say(imsg, ''); openForm(true); });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var programs = $$('input[name="programs"]:checked', form).map(function (c) { return c.value; });
      var lv = form.querySelector('input[name="level"]:checked');
      if (!programs.length) return say(imsg, 'Choose at least one program, or "Not sure".', true);
      var btn = form.querySelector('[type="submit"]'); btn.disabled = true; say(imsg, 'Saving...');
      var v = { programs: programs, level: lv ? lv.value : '', note: form.elements.note.value.trim().slice(0, 1000) };
      Promise.resolve(db.rpc('set_class_interest', { p_programs: v.programs, p_level: v.level, p_note: v.note })).then(function (r) {
        btn.disabled = false;
        if (!r || r.error) return say(imsg, 'That did not save. Please try again, or call (213) 260-0061.', true);
        say(imsg, 'Saved. You are on the list, with no obligation. We will email you when dates are posted.');
        showSaved(v);
      }, function () { btn.disabled = false; say(imsg, 'That did not save. Please try again.', true); });
    });
    var want = /[?&]interest=1(&|$)/.test(location.search);
    try {
      var st = JSON.parse(localStorage.getItem('jdf_classes_interest') || 'null');
      if (st && Date.now() - st.at < 30 * 86400e3) want = true;
      localStorage.removeItem('jdf_classes_interest');
    } catch (e) { /* private mode */ }
    if (want) try { history.replaceState(null, '', location.pathname + location.search.replace(/([?&])interest=1&?/, '$1').replace(/[?&]$/, '') + location.hash); } catch (e) { /* old browser */ }
    db.from('class_interest').select('programs,level,note').eq('user_id', uid).maybeSingle().then(function (r) {
      showSaved(r && !r.error ? r.data : null);
      if (want) { if (current && ((current.programs || []).length || current.level)) box.scrollIntoView({ block: 'start' }); else openForm(true); }
    }, function () { showSaved(null); if (want) openForm(true); });
  }

  /* First sign-in with Google: Google gives a name and email but no phone. Ask once, at the top of the member area. */
  function askPhone(me) {
    var host = $('[data-view="me"]'); if (!host || $('#m-phone-ask')) return;
    var box = document.createElement('form');
    box.id = 'm-phone-ask'; box.className = 'm-phone-ask';
    box.innerHTML = '<h2>One more step</h2><p>Add your mobile phone so JDF can reach you about classes. Staff may call to confirm new members.</p>' +
      '<div class="m-field"><label for="pa-name">Full name</label><input id="pa-name" name="full_name" autocomplete="name" required></div>' +
      '<div class="m-field"><label for="pa-phone">Mobile phone</label><input id="pa-phone" name="phone" type="tel" autocomplete="tel" required></div>' +
      '<button class="m-btn" type="submit">Save</button> <span class="m-msg" id="pa-msg" role="status"></span>';
    box.elements.full_name.value = me.full_name || '';
    var demo = $('#m-demo'); host.insertBefore(box, demo ? demo.nextSibling : host.firstChild);
    box.addEventListener('submit', function (e) {
      e.preventDefault();
      var name = box.elements.full_name.value.trim(), phone = box.elements.phone.value.trim(), m = $('#pa-msg');
      if (!name || phone.replace(/\D/g, '').length < 10) { m.textContent = 'Enter your name and a 10 digit phone number.'; return; }
      db.rpc('update_my_profile', { p_full_name: name, p_phone: phone }).then(function (r) {
        if (r.error) { m.textContent = 'That did not save. Please try again.'; return; }
        me.full_name = name; me.phone = phone;
        var pf = $('#pf-form'); if (pf) { pf.elements.full_name.value = name; pf.elements.phone.value = phone; }
        app.update('profile', me);
        box.remove();
      });
    });
  }

  /* ---------------- Profile --------------------------------- */
  function settings(session, me) {
    var form = $('#pf-form'), pmsg = $('#pf-msg');
    form.elements.full_name.value = me.full_name || '';
    form.elements.phone.value = me.phone || '';
    $('#pf-email').value = session.user.email || me.email || '';

    // Name and phone: update_my_profile() (db/training.sql) is the only write a member can make to their profile.
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var name = form.elements.full_name.value.trim(), phone = form.elements.phone.value.trim(), btn = form.querySelector('[type="submit"]');
      if (!name || !phone) return say(pmsg, 'Enter your name and a phone number.', true);
      btn.disabled = true; say(pmsg, 'Saving…');
      db.rpc('update_my_profile', { p_full_name: name, p_phone: phone }).then(function (r) {
        btn.disabled = false;
        if (r.error) return say(pmsg, 'That did not save. Please try again.', true);
        me.full_name = name; me.phone = phone;
        app.update('profile', me);
        say(pmsg, 'Saved.');
      });
    });

    // Newsletter and text alerts: /api/donor-preferences, for this account's own confirmed email only.
    var prefs = $('#pf-prefs'), set = $('#pf-prefs-set'), qmsg = $('#pf-prefs-msg');
    var fill = function (j) { $('#pf-news').checked = !!j.newsletter; $('#pf-alerts').checked = !!j.alerts; };
    api('/api/donor-preferences', { action: 'get' }).then(function (j) {
      if (!j.ok) return say(qmsg, j.error === 'email_not_confirmed' ? 'Confirm your email address first, then your preferences appear here.' : 'Email preferences cannot be changed here right now. Write to info@lajdf.com and we will do it for you.', true);
      fill(j); set.disabled = false;
    });
    prefs.addEventListener('submit', function (e) {
      e.preventDefault();
      set.disabled = true; say(qmsg, 'Saving…');
      api('/api/donor-preferences', { action: 'set', newsletter: $('#pf-news').checked, alerts: $('#pf-alerts').checked }).then(function (j) {
        set.disabled = false;
        if (!j.ok) return say(qmsg, j.error === 'phone_needed' ? 'Add a mobile phone number under Your details first, then turn on text alerts.' : 'That did not save. Please try again, or write to info@lajdf.com.', true);
        fill(j); say(qmsg, 'Saved.');
      });
    });

    // Password: the current one is checked first, so nobody at an unlocked screen can change it.
    var pw = $('#pf-pw'), wmsg = $('#pf-pw-msg');
    pw.addEventListener('submit', function (e) {
      e.preventDefault();
      var now = pw.elements.current.value, next = pw.elements.password.value, btn = pw.querySelector('[type="submit"]');
      if (next.length < 10) return say(wmsg, 'Use a new password of at least 10 characters.', true);
      if (next === now) return say(wmsg, 'Choose a new password that is different from the current one.', true);
      btn.disabled = true; say(wmsg, 'Checking…');
      (window.jdfCaptcha ? window.jdfCaptcha() : Promise.resolve('')).then(function (tok) { return db.auth.signInWithPassword({ email: session.user.email, password: now, options: { captchaToken: tok } }); }).then(function (r) {
        if (r.error) { btn.disabled = false; return say(wmsg, 'Your current password is not right.', true); }
        return db.auth.updateUser({ password: next }).then(function (u) {
          btn.disabled = false;
          if (u.error) return say(wmsg, u.error.message, true);
          pw.reset(); say(wmsg, 'Your password is changed.');
        });
      });
    });
  }

  /* ---------------- boot ------------------------------------ */
  // Sign out ends the session and returns to the public home page.
  $$('[data-signout]').forEach(function (b) { b.addEventListener('click', signOut); });

  if (page === 'account') account();
})();
