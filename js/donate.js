/* ============================================================
   JDF PUBLIC SAFETY: ON-SITE DONATION FLOW
   Step 1 amount + fund, step 2 donor details, step 3 card.

   The donor never leaves the site:
     1. /api/intake stores the gift details and returns an intent id.
     2. Square's card form (js/square-pay.js) turns the card into a
        one-time token inside Square's own iframe.
     3. /api/square-pay charges what the server stored for that
        intent (the browser's amount is only a cross-check).
     4. thank-you.html?t=<token> shows the result. The Square
        webhook, not this page, marks the gift paid and sends the
        receipt.
   If the card form cannot load (blocked, offline, not configured)
   or our own backend is down, the donor is sent to the hosted
   Square checkout link as before: a gift is never blocked.
   That link is the one staff set on admin-donations.html
   (hosted_checkout_url from /api/donation-settings); the link
   below is the last resort if that cannot be read.
   ============================================================ */
(function () {
  'use strict';

  var SQUARE_CHECKOUT_URL = 'https://checkout.square.site/merchant/MLJ5PH61AXA6B/checkout/ELKW6BQBBVY4ELAI3QT67YUJ'; // built-in last resort
  var hostedCheckoutUrl = '';      // the staff's link, once /api/donation-settings has answered
  var INTAKE_URL = '/api/intake';

  /* Lane campaign: an ambassador's link (donate.html?a=<slug> or give.html?a=<slug>) is remembered for this visit and,
     in localStorage, for 30 days. Only the slug is kept and sent; /api/ambassadors checks it belongs to an APPROVED
     ambassador before the gift is credited. js/give.js writes the same key. */
  var AMB_KEY = 'jdf_ambassador', AMB_RE = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;
  function ambassadorRef() {
    var q = '';
    try { q = String(new URLSearchParams(location.search).get('a') || '').toLowerCase(); } catch (e) { q = ''; }
    if (AMB_RE.test(q)) {
      try { sessionStorage.setItem(AMB_KEY, q); } catch (e) { /* storage off */ }
      try { localStorage.setItem(AMB_KEY, JSON.stringify({ s: q, until: Date.now() + 30 * 86400e3 })); } catch (e) { /* storage off */ }
      return q;
    }
    try { var s = sessionStorage.getItem(AMB_KEY); if (AMB_RE.test(s || '')) return s; } catch (e) { /* storage off */ }
    try { var l = JSON.parse(localStorage.getItem(AMB_KEY) || 'null'); if (l && AMB_RE.test(l.s || '') && l.until > Date.now()) return l.s; } catch (e) { /* storage off */ }
    return '';
  }
  var AMBASSADOR = ambassadorRef();
  /* Credits the stored gift to the ambassador before payment. Never blocks or fails a gift: at most 2.5 seconds. */
  function attribute(it) {
    if (!AMBASSADOR || !it || it.credited === AMBASSADOR || !window.fetch) return Promise.resolve(it);
    var done = fetch('/api/ambassadors', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'attribute', intentId: it.id, slug: AMBASSADOR }) })
      .then(function () { it.credited = AMBASSADOR; }, function () {});
    return Promise.race([done, new Promise(function (r) { setTimeout(r, 2500); })]).then(function () { return it; });
  }
  var COST_PER_PATROL_HOUR = 90.5; // FY2026 budgeted cost of one deployed hour

  /* The staff's hosted checkout link is used only if it is a plain https link on a Square checkout host
     (the same hosts api/donation-settings.js and the staff screen accept). Returns '' otherwise. */
  function safeCheckoutUrl(v) {
    if (typeof v !== 'string') return '';
    var s = v.trim();
    if (!s || s.length > 500 || /[\s"'<>\\]/.test(s)) return '';
    var u;
    try { u = new URL(s); } catch (e) { return ''; }
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return '';
    var h = u.hostname.toLowerCase();
    var square = /^checkout\.square\.site$/.test(h) || /^square\.link$/.test(h) || /^([a-z0-9-]+\.)*square\.site$/.test(h) ||
      /^([a-z0-9-]+\.)*squareup\.com$/.test(h) || /^([a-z0-9-]+\.)*squareupsandbox\.com$/.test(h);
    return square ? u.href : '';
  }
  function useSettingsLink(c) { var u = safeCheckoutUrl(c && c.hosted_checkout_url); if (u) hostedCheckoutUrl = u; }
  function checkoutUrl() { return hostedCheckoutUrl || SQUARE_CHECKOUT_URL; }

  /* Funds on offer: active ones only, in the staff's order (`sort`; the server already sends them in
     that order, and a fund without a sort value keeps its place). */
  function activeFunds(list) {
    var rows = [];
    (Array.isArray(list) ? list : []).forEach(function (f, i) {
      if (f && typeof f.slug === 'string' && f.slug && typeof f.label === 'string' && f.label && f.active !== false) {
        rows.push({ f: f, i: i, s: typeof f.sort === 'number' && isFinite(f.sort) ? f.sort : Infinity });
      }
    });
    rows.sort(function (a, b) { return a.s === b.s ? a.i - b.i : (a.s < b.s ? -1 : 1); });
    return rows.map(function (r) { return r.f; });
  }
  // Offline tests (tests/h) reach the helpers above; nothing is exposed on a normal page.
  if (window.__JDF_TEST__) window.__JDF_TEST__.donate = { safeCheckoutUrl: safeCheckoutUrl, useSettingsLink: useSettingsLink, checkoutUrl: checkoutUrl, activeFunds: activeFunds };

  /* ---------- one person, one profile (lane AE) ----------
     The member app (account.html) keeps its Supabase session in this browser's localStorage under
     sb-<project>-auth-token. This page reads that copy ONLY to prefill and lock the email of a signed-in member,
     so their gift lands on their own profile. Nothing here asks the server whether an address has an account.
     The donor's details go to thank-you.html in sessionStorage (this tab only, never in the address), so the
     "create your account" card there can prefill the email. */
  var EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
  var HANDOFF_KEY = 'jdf-gift-donor', HANDOFF_MS = 6 * 3600 * 1000, LATER_KEY = 'jdf-acct-later';
  function sessionKey(url) {
    try { return 'sb-' + new URL(url).hostname.split('.')[0] + '-auth-token'; } catch (e) { return ''; }
  }
  /** The stored session as { email, token, name, phone }, or null. token is '' once the access token has expired. */
  function sessionFrom(raw, nowSec) {
    var s;
    try { s = JSON.parse(raw); } catch (e) { return null; }
    if (s && s.currentSession) s = s.currentSession;                       // older supabase-js layout
    if (!s || typeof s !== 'object' || !s.user || typeof s.user.email !== 'string') return null;
    var email = s.user.email.trim().toLowerCase(), exp = Number(s.expires_at) || 0;
    if (!EMAIL_RE.test(email) || email.length > 254) return null;
    if (!s.refresh_token && !(exp > nowSec)) return null;                  // expired and cannot be refreshed: signed out
    var meta = s.user.user_metadata || {};
    return {
      email: email, token: exp > nowSec + 30 && typeof s.access_token === 'string' ? s.access_token : '',
      name: typeof meta.full_name === 'string' ? meta.full_name.trim().slice(0, 120) : '', phone: typeof meta.phone === 'string' ? meta.phone.trim().slice(0, 40) : '',
    };
  }
  function readSession() {
    var cfg = window.JDF_CONFIG || {}, k = cfg.SUPABASE_URL ? sessionKey(cfg.SUPABASE_URL) : '';
    if (!k) return null;
    try { return sessionFrom(window.localStorage.getItem(k), Date.now() / 1000); } catch (e) { return null; }
  }
  function splitName(full) {
    var t = String(full || '').trim().split(/\s+/).filter(Boolean);
    return { first: t[0] || '', last: t.slice(1).join(' ') };
  }
  /** What the thank-you page may use: only for this gift's token, only for a few hours. */
  function handoffFrom(raw, token, now) {
    var h;
    try { h = JSON.parse(raw); } catch (e) { return null; }
    if (!h || typeof h !== 'object' || !token || h.t !== token || !(now - h.at >= 0 && now - h.at < HANDOFF_MS)) return null;
    return { email: EMAIL_RE.test(String(h.email || '')) ? String(h.email).toLowerCase() : '', first_name: String(h.first_name || ''), last_name: String(h.last_name || ''),
      phone: String(h.phone || ''), frequency: h.frequency === 'monthly' ? 'monthly' : 'once', signed_in: !!h.signed_in };
  }
  /** account.html#signup with the address to prefill (the email links use the same form). */
  function signupUrl(email) { return 'account.html#signup' + (EMAIL_RE.test(String(email || '')) ? '?email=' + encodeURIComponent(email) : ''); }
  /** Supabase answers a sign-up for an address that already has an account with no error and no identities. */
  function signupOutcome(r) {
    var err = r && r.error, user = r && r.data && r.data.user;
    if (err) {
      var m = String(err.message || '') + ' ' + String(err.code || '');
      if (/already|exists|registered/i.test(m)) return 'exists';
      if (err.status === 429 || /rate|too many/i.test(m)) return 'slow';
      if (/password/i.test(m)) return 'password';
      return 'error';
    }
    if (r && r.data && r.data.session) return 'signed_in';
    if (user && Array.isArray(user.identities) && user.identities.length === 0) return 'exists';
    return user ? 'confirm' : 'error';
  }
  /** Loads the Supabase client (js/vendor/supabase.js) only when a visitor signs in or creates an account here. */
  var sbClient = null;
  function supabaseClient() {
    if (sbClient) return Promise.resolve(sbClient);
    var cfg = window.JDF_CONFIG || {};
    if (!cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY) return Promise.reject(new Error('not_configured'));
    var make = function () { sbClient = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY); return sbClient; };
    if (window.supabase && window.supabase.createClient) return Promise.resolve(make());
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = 'js/vendor/supabase.js'; s.async = true;
      s.onload = function () { if (window.supabase && window.supabase.createClient) resolve(make()); else reject(new Error('load')); };
      s.onerror = function () { reject(new Error('load')); };
      document.head.appendChild(s);
    });
  }
  if (window.__JDF_TEST__) {
    var T_ = window.__JDF_TEST__.donate;
    T_.sessionKey = sessionKey; T_.sessionFrom = sessionFrom; T_.splitName = splitName; T_.handoffFrom = handoffFrom; T_.signupUrl = signupUrl; T_.signupOutcome = signupOutcome;
  }

  var thanks = document.getElementById('thanks');
  if (thanks) { thankYou(); return; }

  /* ---------- thank-you.html: shows only the gift whose unguessable token is in the address ---------- */
  function thankYou() {
    var t = new URLSearchParams(location.search).get('t') || '';
    var $t = function (id) { return document.getElementById(id); };
    var lead = $t('thanks-lead'), tries = 0;
    var money = function (n) { return '$' + n.toLocaleString('en-US', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 }); };
    function show(j) {
      $t('t-amount').textContent = money(j.amount) + (j.frequency === 'monthly' ? ' every month' : '') + (j.feeCents ? ' (includes ' + money(j.feeCents / 100) + ' to cover processing)' : '');
      $t('t-freq').textContent = j.frequency === 'monthly' ? 'Monthly gift' : 'One-time gift';
      $t('t-fund').textContent = j.fund;
      $t('thanks-sum').hidden = false;
      if (j.founderNumber) { $t('t-seat').textContent = 'Founder No. ' + j.founderNumber; $t('t-seat-row').hidden = false; }
      $t('thanks-receipt').hidden = false;
    }
    function note(text) { var n = $t('thanks-note'); n.textContent = text; n.hidden = false; }

    /* Lane AE: "Create your account" after a gift, for a visitor who is not signed in. Monthly gifts get the
       stronger version, placed right under the gift. A signed-in member gets a link to My giving instead. */
    var offered = false;
    function offerAccount(j) {
      if (offered) return;
      offered = true;
      var card = $t('ty-acct');
      if (!card) return;
      var me = readSession(), h = null, monthly = j.frequency === 'monthly';
      try { h = handoffFrom(window.sessionStorage.getItem(HANDOFF_KEY), t, Date.now()); } catch (e) { h = null; }
      if (me) { if (!h || !h.email || h.email === me.email) $t('ty-mine').hidden = false; return; }
      try { if (window.sessionStorage.getItem(LATER_KEY) === t) return; } catch (e) { /* storage off: just offer */ }
      card.classList.toggle('is-monthly', monthly);
      $t('ty-acct-h').textContent = monthly ? 'Manage or change your monthly gift any time' : 'Create your account to view receipts and manage your gift';
      $t('ty-acct-sub').textContent = monthly
        ? 'Create your account to change the amount, pause or stop your monthly gift, and to see every receipt. It takes a moment.'
        : 'See your receipts and year-end statement in one place, and give again faster.';
      var email = $t('ty-ac-email');
      if (h && h.email) email.value = h.email;
      if (monthly) $t('thanks-sum').insertAdjacentElement('afterend', card);   // right under the gift
      card.hidden = false;
      // The account library is only needed if they go ahead: fetch it once the page is idle.
      (window.requestIdleCallback || function (f) { setTimeout(f, 1200); })(function () { supabaseClient().catch(function () {}); });

      var form = $t('ty-acct-form'), msg = $t('ty-ac-msg'), go = $t('ty-ac-go'), pw = $t('ty-ac-pw');
      var say = function (text, bad) { msg.textContent = text; msg.className = 'd-ac-msg' + (bad ? ' bad' : ''); };
      var done = function (html) { form.hidden = true; var d = $t('ty-ac-done'); d.innerHTML = html; d.hidden = false; d.setAttribute('tabindex', '-1'); d.focus(); };
      $t('ty-ac-later').addEventListener('click', function () {
        try { window.sessionStorage.setItem(LATER_KEY, t); } catch (e) { /* fine */ }
        card.hidden = true;
        var l = $t('thanks-lead'); l.setAttribute('tabindex', '-1'); l.focus();
      });
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        var addr = email.value.trim().toLowerCase();
        email.classList.toggle('bad', !EMAIL_RE.test(addr));
        pw.classList.toggle('bad', pw.value.length < 10);
        if (!EMAIL_RE.test(addr)) { say('Enter the email address you gave with.', true); email.focus(); return; }
        if (pw.value.length < 10) { say('Use a password of at least 10 characters.', true); pw.focus(); return; }
        go.setAttribute('aria-disabled', 'true'); go.disabled = true; say('Creating your account…');
        var name = h ? (h.first_name + ' ' + h.last_name).trim() : '';
        Promise.all([supabaseClient(), (window.jdfCaptcha ? window.jdfCaptcha() : Promise.resolve(''))]).then(function (x) {
          var db = x[0];
          return db.auth.signUp({ email: addr, password: pw.value, options: { captchaToken: x[1], data: { full_name: name, phone: (h && h.phone) || '' }, emailRedirectTo: location.origin + '/account.html' } });
        }).then(function (r) {
          go.disabled = false; go.removeAttribute('aria-disabled');
          var out = signupOutcome(r), safe = escapeText(addr);
          if (out === 'exists') return done('<p><b>You already have an account.</b> Sign in to see this gift with the others.</p><p><a class="btn gold" href="account.html?email=' + encodeURIComponent(addr) + '#giving">Sign in</a></p>');
          if (out === 'signed_in') return done('<p><b>Your account is ready.</b></p><p><a class="btn gold" href="account.html#giving">View your gifts</a></p>');
          if (out === 'confirm') { try { window.sessionStorage.removeItem(HANDOFF_KEY); } catch (e2) { /* fine */ } return done('<p><b>Check your email.</b> We sent a link to ' + safe + '. Click it to confirm the address, then sign in. Your gifts appear in your account once it is confirmed.</p>'); }
          if (out === 'slow') return say('Too many tries just now. Please wait a minute and try again.', true);
          if (out === 'password') return say((r.error && r.error.message) || 'Choose a stronger password.', true);
          say('That did not work. Please try again, or create your account later from the Sign in page.', true);
        }, function () {
          go.disabled = false; go.removeAttribute('aria-disabled');
          say('Accounts cannot be created from this page right now. You can create one later from the Sign in page.', true);
        });
      });
    }
    function escapeText(x) { return String(x).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

    /* 9 Dec 2026: optional note after the gift (why they gave, feedback or questions). Emailed to staff by /api/intake. */
    function offerFeedback() {
      var box = $t('ty-fb'), f = $t('ty-fb-form');
      if (!box || !f || box.getAttribute('data-on')) return;
      box.setAttribute('data-on', '1'); box.hidden = false;
      var msg = $t('ty-fb-msg');
      f.addEventListener('submit', function (e) {
        e.preventDefault();
        var why = $t('ty-fb-why').value.trim(), q = $t('ty-fb-q').value.trim();
        if (!why && !q) { msg.textContent = 'Write a few words in either box, or skip this. It is optional.'; return; }
        var btn = $t('ty-fb-go'); btn.disabled = true; msg.textContent = 'Sending...';
        fetch(INTAKE_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: 'donor_feedback', t: t, why: why, feedback: q, share: $t('ty-fb-share').checked, page: 'thank-you' }) })
          .then(function (r) { return r.json().catch(function () { return {}; }); })
          .then(function (j) {
            if (j && j.ok) { f.hidden = true; $t('ty-fb-done').hidden = false; return; }
            btn.disabled = false; msg.textContent = 'That did not send. Please try again, or email info@lajdf.com.';
          }, function () { btn.disabled = false; msg.textContent = 'That did not send. Please try again, or email info@lajdf.com.'; });
      });
    }

    function look() {
      fetch('/api/square-pay?t=' + encodeURIComponent(t), { cache: 'no-store' })
        .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { status: r.status, j: j }; }); })
        .then(function (r) {
          var j = r.j;
          if (r.status === 404 || !j.ok) { lead.textContent = 'We could not find that gift. If you just gave, your receipt will arrive by email. Questions: (213) 260-0061 or info@lajdf.com.'; return; }
          if (j.status === 'paid') {
            lead.textContent = j.frequency === 'monthly' ? 'Your monthly gift is set up and your first payment is confirmed.' : 'Your payment is confirmed. Thank you.';
            show(j); offerAccount(j); offerFeedback();
            $t('thanks-pdf').href = '/api/receipt?t=' + encodeURIComponent(t); $t('thanks-pdf-wrap').hidden = false;
            if (j.founderNumber) note('Your founding seat number is assigned. We will be in touch about your Founders Club items.');
          } else if (j.status === 'pending' && j.method === 'ach') {
            // A bank transfer clears in days, not seconds: do not keep polling. The webhook sends the receipt when it is COMPLETED.
            lead.textContent = 'Thank you. Your bank transfer is on its way.';
            show(j); offerAccount(j); offerFeedback();
            note('Bank transfers take a few business days; your receipt follows when it clears.');
          } else if (j.status === 'pending') {
            lead.textContent = 'We have your gift and are confirming it with Square.';
            show(j); offerAccount(j);
            if (++tries < 12) setTimeout(look, 3000);
            else note('Confirmation is taking a little longer than usual. You do not need to do anything. Your receipt is emailed as soon as the payment is confirmed. Questions: (213) 260-0061.');
          } else if (j.status === 'refunded') {
            lead.textContent = 'This gift has been refunded.';
            show(j); $t('thanks-receipt').hidden = true;
          } else if (j.status === 'failed' && j.method === 'ach') {
            lead.textContent = 'Your bank transfer did not go through, so no gift was received. You can try again from the donate page with a card or another account, or call (213) 260-0061.';
          } else {
            lead.textContent = 'We have no completed payment recorded for this gift yet. If you were charged, your receipt will arrive by email. Otherwise you can try again from the donate page, or call (213) 260-0061.';
          }
        })
        .catch(function () { lead.textContent = 'We could not load your gift just now. If you gave, your receipt will arrive by email.'; });
    }
    if (!/^[A-Za-z0-9_-]{20,64}$/.test(t)) { lead.textContent = 'This page needs the link you were sent after giving. If you gave, your receipt will arrive by email.'; return; }
    look();
  }

  var form = document.getElementById('give');
  if (!form) return;

  var state = { amount: 180, freq: 'once', fund: 'general', preset: null, method: 'card', cover: false, saved: '' };   // saved: id of the saved card chosen (lane AF), or ''
  var card = null, intent = null, busy = false, cardTried = false, cardFailed = false, walletsProbed = false, walletIds = [];
  var $ = function (s) { return form.querySelector(s); };
  var $$ = function (s) { return Array.prototype.slice.call(form.querySelectorAll(s)); };
  var money = function (n) { return '$' + n.toLocaleString('en-US', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 }); };
  var custom = document.getElementById('give-custom');
  var byId = function (id) { return document.getElementById(id); };

  /* ---------- step 2: signed in, or an optional sign-in (lane AE) ----------
     Signed in: the account email is filled in and locked, so the gift joins the member's own profile even if they
     would have typed another address. "Not you?" unlocks it for someone else using this browser.
     Signed out: "Have an account? Sign in" opens a password field under the email. It never says whether an
     address has an account: a wrong address or password gets the same answer. Giving never waits on it. */
  var me = null;
  var emailIn = byId('g-email');
  function fillIfEmpty(id, v) { var f = byId(id); if (f && v && !f.value.trim()) f.value = v; }
  function setSignedIn(s) {
    me = s;
    var out = byId('d-acct-out'), inn = byId('d-acct-in');
    if (!out || !inn || !emailIn) return;
    if (s) {
      emailIn.value = s.email; emailIn.readOnly = true; emailIn.classList.remove('bad');
      emailIn.closest('.d-email').classList.add('is-in');
      var n = splitName(s.name);
      fillIfEmpty('g-first', n.first); fillIfEmpty('g-last', n.last); fillIfEmpty('g-phone', s.phone);
      inn.innerHTML = '';
      var b = document.createElement('b'); b.textContent = s.email;
      var nb = document.createElement('button'); nb.type = 'button'; nb.className = 'd-link'; nb.id = 'd-not-me'; nb.textContent = 'Not you?';
      inn.appendChild(document.createTextNode('Signed in as ')); inn.appendChild(b);
      inn.appendChild(document.createTextNode('. This gift goes on your account. ')); inn.appendChild(nb);
      nb.addEventListener('click', function () { setSignedIn(null); emailIn.value = ''; emailIn.focus(); });
      out.hidden = true; inn.hidden = false;
      byId('d-signin').hidden = true;
    } else {
      emailIn.readOnly = false;
      emailIn.closest('.d-email').classList.remove('is-in');
      out.hidden = false; inn.hidden = true;
    }
  }
  var setSignedInBase = setSignedIn;
  setSignedIn = function (s) { setSignedInBase(s); resetSaved(); };
  (function signInUi() {
    var open = byId('d-signin-open'), box = byId('d-signin'), pw = byId('g-pw'), go = byId('d-signin-go'), msg = byId('d-signin-msg');
    if (!open || !box) return;
    var say = function (t, bad) { msg.textContent = t; msg.classList.toggle('bad', !!bad); };
    function toggle(on) { box.hidden = !on; open.setAttribute('aria-expanded', on ? 'true' : 'false'); say(''); if (on) (emailIn.value.trim() ? pw : emailIn).focus(); }
    open.addEventListener('click', function () { toggle(box.hidden); });
    byId('d-signin-x').addEventListener('click', function () { pw.value = ''; toggle(false); byId('g-first').focus(); });
    function signIn() {
      var addr = emailIn.value.trim().toLowerCase();
      if (!EMAIL_RE.test(addr)) { emailIn.classList.add('bad'); say('Enter your email above first.', true); emailIn.focus(); return; }
      if (!pw.value) { say('Enter your password.', true); pw.focus(); return; }
      go.disabled = true; say('Signing in…');
      Promise.all([supabaseClient(), (window.jdfCaptcha ? window.jdfCaptcha() : Promise.resolve(''))]).then(function (x) { var db = x[0]; return db.auth.signInWithPassword({ email: addr, password: pw.value, options: { captchaToken: x[1] } }); }).then(function (r) {
        go.disabled = false;
        var sess = r && r.data && r.data.session;
        if (r && r.error || !sess) {
          var m = String((r && r.error && r.error.message) || '');
          return say(/confirm/i.test(m) ? 'Confirm your email first. Check your inbox for the link we sent.' : /rate|too many/i.test(m) ? 'Too many tries. Please wait a minute.' : 'That email and password do not match an account. You can also give without signing in.', true);
        }
        pw.value = '';
        setSignedIn(sessionFrom(JSON.stringify(sess), Date.now() / 1000));
        byId('g-first').focus();
      }, function () { go.disabled = false; say('Signing in is not available right now. You can give without signing in.', true); });
    }
    go.addEventListener('click', signIn);
    // Enter in the password field signs in; it must not move the form on to the review.
    pw.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); signIn(); } });
  })();
  setSignedIn(readSession());

  /* Giving levels. Placeholders pending approval. The level is always
     worked out from the amount; a tier name in the page address is ignored.
     api/intake.js recomputes the level on the server from giving_levels. */
  var TIERS = [
    { slug: 'founder',   min: 18000, name: 'Founders Club', items: 'Numbered challenge coin, lapel pin, Founders Wall plaque, plus hat, shirt, patch set and sticker', shirt: true },
    { slug: 'shield',    min: 1800, name: 'Shield',        items: 'Supporter patch set, shirt, hat, sticker and card, and your name on the supporters page', shirt: true },
    { slug: 'guardian',  min: 618,  name: 'Guardian',      items: 'Shirt, hat, sticker and thank-you card', shirt: true },
    { slug: 'supporter', min: 360,  name: 'Supporter',     items: 'Hat, sticker and thank-you card', shirt: false },
    { slug: 'friend',    min: 180,  name: 'Friend',        items: 'Sticker and thank-you card', shirt: false }
  ];

  /* The table above is the fallback. GET /api/donation-settings (giving_levels in the database) replaces it,
     so staff can change levels without a code change. */

  /* Levels apply to one-time gifts. The Founders Club needs an open seat; if all
     seats are filled a gift of that size receives the Shield level instead. */
  function tier() {
    if (state.freq !== 'once' || !(state.amount >= 1)) return null;
    var seats = window.JDF_FOUNDERS, full = seats && seats.open === 0;
    for (var i = 0; i < TIERS.length; i++) {
      if (state.amount >= TIERS[i].min && !(TIERS[i].slug === 'founder' && full)) return TIERS[i];
    }
    return null;
  }

  var merch = byId('merch'), optOut = byId('merch-opt'), wall = byId('g-wall'), wallTyped = '';

  function merchUI() {
    if (!merch) return;
    var t = tier(), anon = form.elements.anonymous.checked;
    merch.hidden = !t;
    if (!t) return;
    var founder = t.slug === 'founder';
    byId('merch-line').innerHTML = 'This gift reaches the <b>' + t.name + '</b> level' + (founder ? ', limited to the first 18 founding donors' : '') + '. Included: ' + t.items + '.';
    byId('merch-wall').hidden = !founder;
    byId('merch-ship').hidden = optOut.checked;
    byId('merch-size').hidden = !t.shirt;
    if (anon) { if (!wall.disabled) wallTyped = wall.value; wall.value = 'Anonymous founder'; wall.disabled = true; }
    else if (wall.disabled) { wall.disabled = false; wall.value = wallTyped; }
    var sn = byId('g-ship-name');
    if (!sn.value.trim()) sn.value = (byId('g-first').value.trim() + ' ' + byId('g-last').value.trim()).trim();
  }
  if (merch) {
    optOut.addEventListener('change', merchUI);
    form.elements.anonymous.addEventListener('change', merchUI);
  }

  var fundLabel = function () { var f = byId('g-fund'); return f && f.selectedIndex >= 0 ? f.options[f.selectedIndex].text : ''; };

  /* The chosen gift button (null for a typed amount). Its sentence applies only while the fund still matches
     the button, so a donor who changes the fund is never told something that is no longer true. */
  function presetNow() {
    var p = state.preset;
    return p && p.amount === state.amount && p.fund === state.fund ? p : null;
  }

  function escapeHtml(x) { return String(x).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

  function impact() {
    var a = state.amount, el = document.getElementById('give-impact'), per = state.freq === 'monthly' ? ' every month' : '';
    if (!a || a < 1) { el.textContent = 'Choose an amount, or enter your own.'; return; }
    var p = presetNow(), txt, patrol = state.fund === 'patrol';
    if (p && p.impact) {
      txt = '<b>' + money(a) + '</b>' + per + ': ' + escapeHtml(p.impact);
    } else if (patrol) {
      var hrs = a / COST_PER_PATROL_HOUR;
      if (hrs < 0.95) txt = '<b>' + money(a) + '</b>' + per + ' keeps a patrol unit on the street for about <b>' + Math.max(1, Math.round(hrs * 60)) + ' minutes</b>.';
      else txt = '<b>' + money(a) + '</b>' + per + ' funds about <b>' + (hrs < 10 ? (Math.round(hrs * 2) / 2) : Math.round(hrs)) + ' hours</b> of patrol coverage.';
      txt += ' One deployed hour costs about $90.';
    } else {
      var fl = fundLabel();
      txt = '<b>' + money(a) + '</b>' + per + (fl && state.fund !== 'general' ? ' supports: ' + escapeHtml(fl) + '.' : ' goes where it is needed most.');
    }
    var t = tier();
    el.innerHTML = txt + (t ? ' This gift reaches the <b>' + t.name + '</b> level.' : '');
  }

  function setFund(slug) {
    var sel = byId('g-fund');
    if (!sel || !slug) return;
    var has = Array.prototype.some.call(sel.options, function (o) { return o.value === slug; });
    if (!has) return;                      // fund not on offer (staff turned it off): leave the donor's choice
    sel.value = slug; state.fund = slug;
  }

  function setAmount(a, fromCustom, preset) {
    state.amount = a;
    state.preset = fromCustom ? null : (preset || null);
    $$('.x-amt').forEach(function (b) { b.setAttribute('aria-pressed', !fromCustom && Number(b.dataset.amt) === a ? 'true' : 'false'); });
    if (!fromCustom) custom.value = '';
    impact();
    reviewChanged();
  }

  function presetOf(b) { return { amount: Number(b.dataset.amt), fund: b.dataset.fund || 'general', impact: b.dataset.impact || '' }; }

  /* Gift buttons come from presets (GET /api/donation-settings -> gift_presets); the buttons in the page are the fallback. */
  function bindTiles() {
    $$('.x-amt').forEach(function (b) {
      b.addEventListener('click', function () {
        var p = presetOf(b);
        state.fundPicked = true;
        setFund(p.fund);
        setAmount(p.amount, false, p);
      });
    });
  }
  function renderPresets(list) {
    var box = form.querySelector('.x-amts');
    if (!box || !Array.isArray(list)) return;
    var rows = list.filter(function (p) { return p && p.amount >= 1 && typeof p.label === 'string' && p.label; }).slice(0, 12);
    if (!rows.length) return;
    var thumbs = {};                       // keep the photo of each page tile for a preset with the same amount
    Array.prototype.forEach.call(box.querySelectorAll('.x-amt'), function (b) { var i = b.querySelector('.x-amt-img'); if (i) thumbs[b.dataset.amt] = i; });
    box.innerHTML = '';
    rows.forEach(function (p) {
      var b = document.createElement('button'), bold = document.createElement('b'), sp = document.createElement('span');
      b.type = 'button'; b.className = 'x-amt'; b.dataset.amt = String(p.amount); b.dataset.fund = p.fund || 'general';
      if (p.impact) b.dataset.impact = p.impact;
      bold.textContent = money(p.amount).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
      sp.textContent = p.label + (p.sub ? ' · ' + p.sub : '');
      b.setAttribute('aria-pressed', 'false');
      if (thumbs[b.dataset.amt]) b.appendChild(thumbs[b.dataset.amt].cloneNode(false));
      b.appendChild(bold); b.appendChild(sp); box.appendChild(b);
    });
    bindTiles();
    var hit = null;
    $$('.x-amt').forEach(function (b) { if (!hit && !custom.value && Number(b.dataset.amt) === state.amount) hit = b; });
    if (hit) setAmount(state.amount, false, state.preset && state.preset.amount === state.amount ? state.preset : presetOf(hit)); else impact();
  }

  bindTiles();
  (function initialTile() {           // the tile shown as chosen on load also sets its fund
    var b = form.querySelector('.x-amt[aria-pressed="true"]');
    if (b) { setFund(b.dataset.fund); state.preset = presetOf(b); }   // the fund list may not be loaded yet: applyCatalog repeats this
  })();
  custom.addEventListener('input', function () {
    var v = parseFloat(custom.value.replace(/[^0-9.]/g, ''));
    setAmount(isNaN(v) ? 0 : Math.round(v * 100) / 100, true);
  });
  $$('[data-freq]').forEach(function (b) {
    b.addEventListener('click', function () {
      state.freq = b.dataset.freq;
      $('.x-freq').setAttribute('data-f', state.freq);
      $$('[data-freq]').forEach(function (o) { o.setAttribute('aria-pressed', o === b ? 'true' : 'false'); });
      impact();
      reviewChanged();
    });
  });

  function validate(pane) {
    if (pane === 1) {
      if (!state.amount || state.amount < 1) { custom.focus(); return false; }
      return true;
    }
    var ok = true, first = null;
    ['#g-email', '#g-first', '#g-last'].forEach(function (s) {
      var f = $(s), bad = !f.value.trim() || (f.type === 'email' && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.value.trim()));
      f.classList.toggle('bad', bad);
      if (bad) { ok = false; first = first || f; }
    });
    var t = tier();
    if (t && merch && !optOut.checked) {
      var need = ['#g-ship-name', '#g-ship-a1', '#g-ship-city', '#g-ship-state', '#g-ship-zip'];
      if (t.shirt) need.push('#g-size');
      need.forEach(function (s) {
        var f = $(s), v = f.value.trim(), bad = !v
          || (s === '#g-ship-state' && !/^[A-Za-z]{2}$/.test(v))
          || (s === '#g-ship-zip' && !/^\d{5}(-\d{4})?$/.test(v));
        f.classList.toggle('bad', bad);
        if (bad) { ok = false; first = first || f; }
      });
    }
    if (first) first.focus();
    return ok;
  }

  /* ---------- payment method and cover-the-fee (display only; the server recomputes both) ---------- */
  var cents = function (n) { return Math.round(n * 100); };
  var dollars2 = function (c) { return '$' + (c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };   // fee figures always show cents
  var feeFamily = function () { return state.method === 'ach' ? 'ach' : 'card'; };   // wallets and Cash App Pay use the card formula
  function feeCents() { return state.cover && window.JDFSquare ? JDFSquare.feeFor(feeFamily(), cents(state.amount)) : 0; }
  function totalCents() { return cents(state.amount) + feeCents(); }
  function giveLabel() {
    return 'Give ' + (feeCents() ? dollars2(totalCents()) : money(state.amount)) + (state.freq === 'monthly' ? ' monthly' : '');
  }

  function applyMethod() {
    var monthly = state.freq === 'monthly';
    // Bank transfers and wallets are one-time only: Square subscriptions can only charge a card on file.
    if (monthly && state.method !== 'card') state.method = 'card';
    var radios = $$('input[name="pay_method"]');
    radios.forEach(function (r) {
      var off = monthly && r.value !== 'card';
      r.disabled = off;
      r.checked = r.value === state.method;
      r.parentNode.classList.toggle('is-off', off);
    });
    var sdk = window.JDFSquare && JDFSquare.isEnabled() && !cardFailed;
    var useSaved = !!(sdk && state.saved);
    if (useSaved) state.method = 'card';              // lane AF: a saved card is a card; no other method or card form is shown
    byId('d-saved').hidden = !(sdk && savedCards.length);
    byId('d-pay').hidden = !sdk || useSaved;
    byId('d-cover').hidden = !sdk;                    // the hosted checkout fallback cannot add the fee
    byId('d-pay-note').hidden = !(sdk && monthly);
    byId('d-pay-note').textContent = 'Monthly gifts are by card only. Bank transfer and wallets are for one-time gifts.';
    var wallet = state.method !== 'card' && state.method !== 'ach';
    byId('d-card-wrap').hidden = !(sdk && state.method === 'card') || useSaved;
    byId('d-ach-wrap').hidden = !(sdk && state.method === 'ach') || useSaved;
    byId('d-wallet-wrap').hidden = !(sdk && wallet) || useSaved;
    byId('give-submit').hidden = !!(sdk && wallet) && !useSaved;
    // "Save this card" is offered only to a signed-in donor typing a NEW card on a one-time gift. A monthly gift
    // always keeps its card on file with Square (that is how Square bills it), so it gets a plain note instead.
    var newCard = !!(sdk && state.method === 'card' && !useSaved && me && me.email);
    byId('d-save-wrap').hidden = !(newCard && !monthly);
    byId('d-save-note').hidden = !(newCard && monthly);
    if (sdk && state.method === 'ach' && !useSaved) JDFSquare.prepareAch();
    if (sdk && wallet && !useSaved) drawWallet(); else if (window.JDFSquare) JDFSquare.clearWallet();
  }

  /* ---------- saved cards for a signed-in donor (lane AF) ----------
     Guests never see this: the list is asked for only with a signed-in member's token, and the server (api/donor-cards.js)
     re-checks the token and that each card is theirs. Choosing a card here sends only its id; the server verifies ownership
     again before charging. "Use a different card" is the normal card form, with an optional "Save this card" box. */
  var savedCards = [], savedFor = '';
  function accessToken() {
    if (!me) return Promise.resolve('');
    return supabaseClient().then(function (sbc) { return sbc.auth.getSession(); })   // refreshes an expired access token; reads the signed-in session only, never looks anyone up
      
      .then(function (r) { return (r && r.data && r.data.session && r.data.session.access_token) || me.token || ''; }, function () { return (me && me.token) || ''; });
  }
  function resetSaved() {
    savedCards = []; savedFor = ''; state.saved = '';
    var box = byId('d-saved-opts'); if (box) box.innerHTML = '';
    var onStep3 = typeof onReview === 'function' && onReview();   // onReview is defined further down; this also runs once at page load
    if (onStep3) { if (me) ensureSaved(); else applyMethod(); }
  }
  function ensureSaved() {
    if (!me || !window.JDFSquare || !JDFSquare.isEnabled() || savedFor === me.email) return;
    var who = me.email; savedFor = who;
    accessToken().then(function (tok) {
      if (!tok) return null;
      return JDFSquare.cardsApi(tok, { action: 'list' });
    }).then(function (j) {
      if (!me || me.email !== who || !j || !j.ok || !Array.isArray(j.cards)) return;   // signed out meanwhile, or the list could not be read: the normal card form stays
      savedCards = j.cards.filter(function (c) { return c && c.id && !c.expired; });
      renderSaved();
    }).catch(function () {});
  }
  function renderSaved() {
    var box = byId('d-saved-opts');
    box.innerHTML = '';
    savedCards.forEach(function (c, i) {
      var l = document.createElement('label'), r = document.createElement('input'), sp = document.createElement('span'), t = document.createElement('b'), sm = document.createElement('small');
      l.className = 'd-saved-opt'; r.type = 'radio'; r.name = 'saved_card'; r.value = c.id;
      t.textContent = (c.brand ? c.brand : 'Card') + (c.last4 ? ' ending ' + c.last4 : '');
      sm.textContent = c.exp_month && c.exp_year ? 'Expires ' + ('0' + c.exp_month).slice(-2) + '/' + String(c.exp_year).slice(-2) : '';
      sp.appendChild(t); sp.appendChild(sm); l.appendChild(r); l.appendChild(sp); box.appendChild(l);
      r.addEventListener('change', onSavedPick);
    });
    var o = document.createElement('label'), or = document.createElement('input'), os = document.createElement('span');
    o.className = 'd-saved-opt is-other'; or.type = 'radio'; or.name = 'saved_card'; or.value = '';
    os.textContent = 'Use a different card'; o.appendChild(or); o.appendChild(os); box.appendChild(o);
    or.addEventListener('change', onSavedPick);
    var first = box.querySelector('input');
    first.checked = true; state.saved = first.value;
    byId('give-error').hidden = true;
    summary(); applyMethod();
  }
  function onSavedPick(e) {
    if (!e.target.checked) return;
    state.saved = e.target.value;
    byId('give-error').hidden = true;
    summary(); applyMethod();
  }

  function drawWallet() {
    var box = byId('d-wallet-btn');
    JDFSquare.showWallet(state.method, totalCents(), box, function (token) { payWith(token, 'wallet', null, state.method); }, function (m) { showPayError(m); })
      .then(function (ok) {
        if (ok) return;
        walletIds = walletIds.filter(function (w) { return w !== state.method; });
        var gone = $('input[name="pay_method"][value="' + state.method + '"]');
        if (gone) gone.parentNode.remove();
        state.method = 'card'; summary(); applyMethod();
      });
  }

  /* Adds Apple Pay / Google Pay / Cash App Pay choices, but only the ones that start on this device. */
  function probeWallets() {
    if (walletsProbed || !window.JDFSquare || !JDFSquare.isEnabled()) return;
    walletsProbed = true;
    JDFSquare.probeWallets(totalCents()).then(function (ids) {
      // 3 Dec: an empty answer can mean Square's script was still loading; try again once a little later.
      if (!ids.length && !probeWallets.again) { probeWallets.again = true; walletsProbed = false; setTimeout(probeWallets, 2500); return; }
      walletIds = ids;
      var box = byId('d-pay-opts');
      ids.forEach(function (id) {
        var l = document.createElement('label'), i = document.createElement('input'), sp = document.createElement('span');
        l.className = 'd-pay-opt'; i.type = 'radio'; i.name = 'pay_method'; i.value = id; sp.textContent = JDFSquare.WALLETS[id];
        l.appendChild(i); l.appendChild(sp); box.appendChild(l);
        i.addEventListener('change', onMethod);
      });
      applyMethod();
    });
  }

  function onMethod(e) {
    if (!e.target.checked) return;
    state.method = e.target.value;
    byId('give-error').hidden = true;
    summary(); applyMethod();
  }
  $$('input[name="pay_method"]').forEach(function (r) { r.addEventListener('change', onMethod); });
  byId('g-cover').addEventListener('change', function (e) {
    state.cover = e.target.checked;
    summary();
    if (state.method !== 'card' && state.method !== 'ach') drawWallet();   // the wallet's payment request carries the total
  });

  function summary() {
    var d = data();
    document.getElementById('s-name').textContent = d.first_name + ' ' + d.last_name;
    document.getElementById('s-email').textContent = d.email;
    var ded = d.dedication_type && d.dedication_name;
    document.getElementById('s-ded-row').style.display = ded ? '' : 'none';
    document.getElementById('s-ded').textContent = ded ? (d.dedication_type === 'honor' ? 'In honor of ' : 'In memory of ') + d.dedication_name : '';
    document.getElementById('s-anon').textContent = d.anonymous ? 'Anonymous' : 'Named';
    var fsel = byId('g-fund');
    byId('s-fund').textContent = fsel && fsel.selectedIndex >= 0 ? fsel.options[fsel.selectedIndex].text : 'Where it is needed most';
    var t = tier();
    byId('s-tier-row').style.display = t ? '' : 'none';
    byId('s-items-row').style.display = t ? '' : 'none';
    if (t) {
      byId('s-tier').textContent = t.name + (t.slug === 'founder' ? ' (seat assigned when the gift is completed)' : '');
      byId('s-items').textContent = d.merch_opt_out ? 'None. Whole gift counts.' : 'Shipped to ' + d.ship_city + ', ' + d.ship_state + (t.shirt ? ' · shirt ' + d.shirt_size : '');
    }
    var fee = feeCents(), total = totalCents() / 100, per = state.freq === 'monthly' ? ' / month' : '';
    byId('s-fee-row').hidden = !fee;
    byId('s-fee').textContent = fee ? '+ ' + dollars2(fee) : '';
    byId('s-total-l').textContent = fee ? 'Your total' : 'Your gift';
    document.getElementById('s-total').textContent = (fee ? dollars2(totalCents()) : money(total)) + per;
    if (window.JDFSquare) {
      var add = JDFSquare.feeFor(feeFamily(), cents(state.amount));
      byId('g-cover-text').innerHTML = '<b>Cover the transaction fee.</b> Add ' + dollars2(add) + ' so JDF receives the full ' + money(state.amount) + '.';
    }
    var how = state.method === 'ach' ? 'Your bank account is debited ' : (state.method === 'card' ? 'Your card is charged ' : 'You pay ');
    if (state.saved) { var sc = savedCards.filter(function (c) { return c.id === state.saved; })[0]; how = (sc ? 'Your ' + (sc.brand || 'card') + (sc.last4 ? ' ending ' + sc.last4 : '') : 'Your saved card') + ' is charged '; }
    var notice = state.freq === 'monthly'
      ? how + (fee ? dollars2(totalCents()) : money(total)) + ' today and again each month. To change or stop it, reply to your receipt or call (213) 260-0061.'
      : how + (fee ? dollars2(totalCents()) : money(total)) + ' once. ' + (state.method === 'ach'
        ? 'Bank transfers take a few business days; your receipt follows when it clears.'
        : 'Your receipt is emailed as soon as the payment is confirmed.');
    document.getElementById('s-notice').textContent = notice;
    setButton();
  }

  function setButton() {
    var btn = byId('give-submit');
    if (!btn || busy) return;
    btn.textContent = card || !cardTried || state.method !== 'card' ? giveLabel() : 'Continue to secure checkout';
  }

  function go(n) {
    if (n !== 3) setEdit(false, true);                 // lane AE: the amount controls go back to step 1
    $$('.x-pane').forEach(function (p) { p.classList.toggle('is-on', Number(p.dataset.pane) === n); });
    $$('.x-steps span').forEach(function (s, i) { s.classList.toggle('on', i < n); });
    if (n === 2) merchUI();
    if (n === 3) { summary(); mountCard(); applyMethod(); probeWallets(); ensureSaved(); }
    var top = form.getBoundingClientRect().top + window.scrollY - 110;
    if (window.scrollY > top) window.scrollTo({ top: top, behavior: 'smooth' });
  }

  /* Phones: the step's main button only sticks to the bottom of the screen once the gift card has reached the top
     of the screen. On the first screen it stays in place, so it never sits on the Give once / Monthly switch. */
  (function dock() {
    var on = null;
    function check() {
      var yes = form.getBoundingClientRect().top < 140;
      if (yes !== on) { on = yes; form.classList.toggle('x-dock', yes); }
    }
    window.addEventListener('scroll', check, { passive: true });
    window.addEventListener('resize', check);
    check();
  })();

  /* ---------- review: change the gift right here (lane AE) ----------
     "Change" opens a panel with the SAME once/monthly switch, gift buttons and Other amount as step 1: they are
     moved into the panel while it is open and moved back when it closes, so there is one set of controls and one
     state. Every change updates the total, the fee line, the cover-the-fee sentence and the Give button at once. */
  var editBox = byId('d-edit'), changeBtn = byId('d-change'), editTimer = null;
  var onReview = function () { var p = form.querySelector('.x-pane.is-on'); return !!p && p.dataset.pane === '3'; };
  function moveControls(toPanel) {
    var freq = $('.x-freq'), amts = $('.x-amts'), cust = custom.closest('.x-custom');
    if (!editBox || !freq || !amts || !cust) return;
    if (toPanel) { $('.d-edit-freq').appendChild(freq); var a = $('.d-edit-amt'); a.appendChild(amts); a.appendChild(cust); }
    else { byId('d-freq-l').insertAdjacentElement('afterend', freq); byId('d-amt-l').insertAdjacentElement('afterend', amts); amts.insertAdjacentElement('afterend', cust); }
  }
  /* on: open or close. quiet: closing because the donor left the review (no focus moves, no check). */
  function setEdit(on, quiet) {
    if (!editBox || !changeBtn) return;
    if (on === !editBox.hidden) return;
    if (!on && !quiet && !(state.amount >= 1)) { byId('d-edit-err').hidden = false; custom.focus(); return; }
    moveControls(on);
    editBox.hidden = !on;
    changeBtn.setAttribute('aria-expanded', on ? 'true' : 'false');
    changeBtn.hidden = on;
    byId('d-edit-err').hidden = true;
    if (on) { var pick = form.querySelector('.d-edit .x-amt[aria-pressed="true"]'); (pick || (custom.value ? custom : form.querySelector('.d-edit .x-amt')) || custom).focus(); }
    else if (!quiet) changeBtn.focus();
  }
  /* Called after any change of amount or frequency. Off the review it does nothing. */
  function reviewChanged() {
    if (!editBox || !onReview()) return;
    if (state.amount >= 1) byId('d-edit-err').hidden = true;
    summary();
    // Monthly turns off bank transfer and wallets; a wallet's payment sheet carries the total. Typing is debounced.
    clearTimeout(editTimer);
    editTimer = setTimeout(applyMethod, 250);
  }
  if (changeBtn && editBox) {
    changeBtn.addEventListener('click', function () { setEdit(true); });
    byId('d-edit-done').addEventListener('click', function () { setEdit(false); });
    editBox.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.preventDefault(); setEdit(false); }
      // Enter in Other amount closes the panel; it must not submit the gift.
      if (e.key === 'Enter' && e.target === custom) { e.preventDefault(); setEdit(false); }
    });
  }

  $$('[data-next]').forEach(function (b) {
    b.addEventListener('click', function () {
      var target = Number(b.dataset.next), cur = Number(form.querySelector('.x-pane.is-on').dataset.pane);
      if (target > cur && !validate(cur)) return;
      go(target);
    });
  });

  function data() {
    var fd = new FormData(form), o = {};
    fd.forEach(function (v, k) { o[k] = typeof v === 'string' ? v.trim() : v; });
    ['anonymous', 'newsletter'].forEach(function (k) { o[k] = !!(form.elements[k] && form.elements[k].checked); });
    o.sms_consent = o.newsletter;   // 3 Dec: one box covers email and text updates
    delete o.saved_card; delete o.save_card;           // lane AF: choices on this page only, never part of the stored gift
    if (me) o.email = me.email;                         // lane AE: a signed-in member's gift always uses the account email
    o.type = 'donation_intent';
    o.amount = state.amount;
    o.cover_fee = !!state.cover;                       // the server works out the fee itself
    o.payment_method = state.method === 'ach' ? 'ach' : 'card';
    o.frequency = state.freq;
    o.page = location.pathname;

    var t = tier(), ship = ['ship_name', 'ship_address1', 'ship_address2', 'ship_city', 'ship_state', 'ship_postal'];
    o.tier = t ? t.slug : null;
    o.merch_opt_out = t ? !!optOut.checked : true;
    var sending = t && !o.merch_opt_out;
    ship.forEach(function (k) { if (!sending) o[k] = ''; });
    o.ship_state = (o.ship_state || '').toUpperCase();
    o.shirt_size = sending && t.shirt ? o.shirt_size : '';
    /* A disabled field is left out of FormData, so set the wall name by hand. */
    o.wall_display_name = t && t.slug === 'founder' ? (o.anonymous ? 'Anonymous founder' : wall.value.trim()) : '';
    return o;
  }

  /* ---------- card form ---------- */
  function mountCard() {
    if (card || cardTried || !window.JDFSquare || !JDFSquare.isEnabled()) { cardTried = true; return; }
    cardTried = true;
    var wrap = byId('d-card-wrap'), box = byId('give-card');
    wrap.hidden = false;
    box.innerHTML = '<span class="d-card-loading">Loading the secure card form…</span>';
    var btn = byId('give-submit');
    btn.setAttribute('aria-disabled', 'true');
    JDFSquare.mount(box).then(function (c) {
      card = c;
      box.querySelectorAll('.d-card-loading').forEach(function (n) { n.remove(); });
      btn.removeAttribute('aria-disabled');
      setButton();
    }, function () {
      card = null;
      cardFailed = true;
      wrap.hidden = true;
      btn.removeAttribute('aria-disabled');
      state.method = 'card'; state.cover = false; byId('g-cover').checked = false;
      applyMethod();
      summary();
      byId('s-notice').textContent = 'The secure card form could not load here, so you will finish on Square’s own secure checkout page instead.';
      setButton();
    });
  }

  function showPayError(message) {
    var el = byId('give-error');
    el.textContent = message;
    el.hidden = false;
    setBusy(false);
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  function setBusy(on) {
    busy = on;
    var btn = byId('give-submit');
    if (on) { btn.setAttribute('aria-disabled', 'true'); btn.textContent = 'Processing your gift…'; }
    else { btn.removeAttribute('aria-disabled'); setButton(); }
  }

  var leave = function () { window.location.href = checkoutUrl(); };

  /* Lane AE: a signed-in member's current token goes with the details, so the server can tie the gift to the
     account (api/intake.js may check it; today it reads only the body). Never sent once it has expired. */
  function intakeHeaders() {
    var h = { 'Content-Type': 'application/json' };
    if (me && me.token) h.Authorization = 'Bearer ' + me.token;
    return h;
  }
  /* What thank-you.html needs for its "create your account" card, for this gift only, in this tab only. */
  function saveHandoff(tok, d) {
    if (!tok) return;
    try {
      window.sessionStorage.setItem(HANDOFF_KEY, JSON.stringify({ t: tok, email: d.email, first_name: d.first_name || '', last_name: d.last_name || '',
        phone: d.phone || '', frequency: d.frequency, signed_in: !!me, at: Date.now() }));
    } catch (e) { /* storage off: the card asks for the email instead */ }
  }

  /* Stores the gift details. Resolves {id, token}; rejects with .fallback (our backend is down: use the hosted
     checkout) or a message (the donor must fix something). The same intent is reused if nothing changed. */
  function storeIntent(payload) {
    var sig = JSON.stringify(payload);
    if (intent && intent.sig === sig) return Promise.resolve(intent);
    return fetch(INTAKE_URL, { method: 'POST', headers: intakeHeaders(), body: sig })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (j) {
          if (res.ok && j.ok && j.intentId) { intent = { sig: sig, id: j.intentId, token: j.token }; return attribute(intent); }
          var e = new Error(j.message || 'storage');
          if (res.status === 422) e.message = j.message || 'Please check the amount and your details.'; else e.fallback = true;
          throw e;
        });
      }, function () { var e = new Error('network'); e.fallback = true; throw e; });
  }

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    // Enter pressed on an earlier step: treat it as "continue", not "pay".
    var cur = Number(form.querySelector('.x-pane.is-on').dataset.pane);
    if (cur < 3) { if (validate(cur)) go(cur + 1); return; }
    if (busy) return;                                   // a double click must not start a second attempt
    if (!validate(1)) { setEdit(true); byId('d-edit-err').hidden = false; custom.focus(); return; }
    if (!validate(2)) { go(2); validate(2); return; }   // e.g. a new amount reached a level that needs a shipping address
    if (state.method === 'card' && !card && !byId('d-card-wrap').hidden) return;   // the card form is still loading
    byId('give-error').hidden = true;
    setBusy(true);
    var payload = data();

    // Lane AF: one click with a saved card. Only the card's id is sent; the server checks it is this donor's card.
    if (state.saved) { payWith(null, 'card', payload, null, { savedCardId: state.saved }); return; }

    // Bank transfer: Plaid's sign-in opens from this click, then the token is charged like a card token.
    if (state.method === 'ach') {
      JDFSquare.achTokenize({ accountHolderName: (byId('g-first').value + ' ' + byId('g-last').value).trim(), totalCents: totalCents() })
        .then(function (token) { return payWith(token, 'ach', payload); }, payFail);
      return;
    }

    // No card form on this page: store the details, then use the hosted checkout (the original flow).
    if (!card) {
      var timer = setTimeout(leave, 2500);
      fetch(INTAKE_URL, { method: 'POST', headers: intakeHeaders(), body: JSON.stringify(payload), keepalive: true })
        .catch(function () {}).then(function () { clearTimeout(timer); leave(); });
      return;
    }

    var keep = !byId('d-save-wrap').hidden && byId('g-save').checked;   // lane AF: unticked unless the donor ticks it
    card.tokenize().then(function (cardToken) { return payWith(cardToken, 'card', payload, null, { saveCard: keep }); }, payFail);
  });

  /* Stores the intent, then sends the token. The amount sent is only a cross-check against what the server computes. */
  function payWith(token, method, payload, wallet, extra) {
    if (!busy) setBusy(true);
    return storeIntent(payload || data()).then(function (it) {
      // The signed-in donor's CURRENT access token goes with a saved-card payment or a "save this card" request.
      return ((extra && (extra.savedCardId || extra.saveCard)) ? accessToken() : Promise.resolve('')).then(function (at) {
        var opts = { token: token, method: method, wallet: wallet, intentId: it.id, amount: totalCents() / 100, accessToken: at || undefined };
        if (extra && extra.savedCardId) opts.savedCardId = extra.savedCardId;
        if (extra && extra.saveCard && at) opts.saveCard = true;
        return JDFSquare.pay(opts);
      }).then(function (r) {
        var tok = r.token || it.token || '';
        saveHandoff(tok, payload || data());
        window.location.href = 'thank-you.html?t=' + encodeURIComponent(tok);
      });
    }).catch(payFail);
  }
  function payFail(err) {
    if (err && err.fallback) return leave();
    if (err && err.code === 'not_configured') return leave();
    if (err && err.code === 'invalid_fields') intent = null;
    if (err && (err.code === 'not_signed_in' || (err.code === 'invalid_fields' && state.saved))) {   // lane AF: a saved card could not be used; offer the normal card form
      state.saved = ''; savedFor = ''; savedCards = []; byId('d-saved-opts').innerHTML = ''; applyMethod(); summary();
    }
    showPayError((err && (err.donorMessage || err.message)) || 'Something went wrong. Please try again, or call (213) 260-0061.');
  }

  /* ---------- what is on offer: funds, levels, Founders seats (GET /api/donation-settings) ---------- */
  function applyCatalog(c) {
    useSettingsLink(c);
    var sel = byId('g-fund'), funds = activeFunds(c.funds);
    if (funds.length && sel) {
      var keep = state.fund;
      sel.innerHTML = '';
      funds.forEach(function (f) {
        if (f.slug === 'founders') return;                 // set by the server for founder-level gifts, never chosen
        var o = document.createElement('option'); o.value = f.slug; o.textContent = f.label; sel.appendChild(o);
      });
      sel.value = Array.prototype.some.call(sel.options, function (o) { return o.value === keep; }) ? keep : 'general';
      state.fund = sel.value;
    }
    if (c.presets) renderPresets(c.presets);
    if (!state.fundPicked) {                 // nothing chosen by the donor or the address: the tile shown as chosen sets its fund
      var cur = state.preset || (function () { var b = form.querySelector('.x-amt[aria-pressed="true"]'); return b ? presetOf(b) : null; })();
      if (cur) { state.preset = cur; setFund(cur.fund); }
    }
    if (c.levels && c.levels.length) {
      TIERS.length = 0;
      c.levels.slice().sort(function (a, b) { return b.min - a.min; }).forEach(function (l) {
        TIERS.push({ slug: l.slug, min: l.min, name: l.name, items: l.items, shirt: !!l.shirt });
      });
    }
    if (c.founders) {
      window.JDF_FOUNDERS = { total: c.founders.total, taken: c.founders.taken, open: c.founders.open };
      Array.prototype.forEach.call(document.querySelectorAll('[data-f-open]'), function (el) { el.textContent = c.founders.open; });
    }
    impact();
  }
  var fundSel = byId('g-fund');
  if (fundSel) fundSel.addEventListener('change', function () { state.fund = fundSel.value; state.fundPicked = true; impact(); });

  /* A campaign link can preselect the gift: donate.html?fund=k9&amount=360 */
  (function fromAddress() {
    var q = new URLSearchParams(location.search), a = parseFloat(q.get('amount'));
    if (a >= 1 && a <= 100000) {
      var hit = $$('.x-amt').filter(function (b) { return Number(b.dataset.amt) === a; })[0];
      if (hit) setAmount(a, false, presetOf(hit)); else { custom.value = String(a); setAmount(Math.round(a * 100) / 100, true); }
    }
    if (q.get('freq') === 'monthly') { var m = $('[data-freq="monthly"]'); if (m) m.click(); }
    if (/^[a-z0-9-]{2,30}$/.test(q.get('fund') || '')) { state.fund = q.get('fund'); state.fundPicked = true; }
  })();

  fetch('/api/donation-settings').then(function (r) { return r.ok ? r.json() : null; }).then(function (c) { if (c && c.ok) applyCatalog(c); }).catch(function () {});

  impact();
})();
