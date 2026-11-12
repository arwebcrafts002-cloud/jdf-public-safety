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

  var thanks = document.getElementById('thanks');
  if (thanks) { thankYou(); return; }

  /* ---------- thank-you.html: shows only the gift whose unguessable token is in the address ---------- */
  function thankYou() {
    var t = new URLSearchParams(location.search).get('t') || '';
    var $t = function (id) { return document.getElementById(id); };
    var lead = $t('thanks-lead'), tries = 0;
    var money = function (n) { return '$' + n.toLocaleString('en-US', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 }); };
    function show(j) {
      $t('t-amount').textContent = money(j.amount) + (j.frequency === 'monthly' ? ' every month' : '');
      $t('t-freq').textContent = j.frequency === 'monthly' ? 'Monthly gift' : 'One-time gift';
      $t('t-fund').textContent = j.fund;
      $t('thanks-sum').hidden = false;
      if (j.founderNumber) { $t('t-seat').textContent = 'Founder No. ' + j.founderNumber; $t('t-seat-row').hidden = false; }
      $t('thanks-receipt').hidden = false;
    }
    function note(text) { var n = $t('thanks-note'); n.textContent = text; n.hidden = false; }
    function look() {
      fetch('/api/square-pay?t=' + encodeURIComponent(t), { cache: 'no-store' })
        .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { status: r.status, j: j }; }); })
        .then(function (r) {
          var j = r.j;
          if (r.status === 404 || !j.ok) { lead.textContent = 'We could not find that gift. If you just gave, your receipt will arrive by email. Questions: (213) 260-0061 or info@lajdf.com.'; return; }
          if (j.status === 'paid') {
            lead.textContent = j.frequency === 'monthly' ? 'Your monthly gift is set up and your first payment is confirmed.' : 'Your payment is confirmed. Thank you.';
            show(j);
            if (j.founderNumber) note('Your founding seat number is assigned. We will be in touch about your Founders Club items.');
          } else if (j.status === 'pending') {
            lead.textContent = 'We have your gift and are confirming it with Square.';
            show(j);
            if (++tries < 12) setTimeout(look, 3000);
            else note('Confirmation is taking a little longer than usual. You do not need to do anything. Your receipt is emailed as soon as the payment is confirmed. Questions: (213) 260-0061.');
          } else if (j.status === 'refunded') {
            lead.textContent = 'This gift has been refunded.';
            show(j); $t('thanks-receipt').hidden = true;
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

  var state = { amount: 180, freq: 'once', fund: 'general' };
  var card = null, intent = null, busy = false, cardTried = false;
  var $ = function (s) { return form.querySelector(s); };
  var $$ = function (s) { return Array.prototype.slice.call(form.querySelectorAll(s)); };
  var money = function (n) { return '$' + n.toLocaleString('en-US', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 }); };
  var custom = document.getElementById('give-custom');
  var byId = function (id) { return document.getElementById(id); };

  /* Giving levels. Placeholders pending David's approval. The level is always
     worked out from the amount; a tier name in the page address is ignored.
     api/intake.js recomputes the level on the server from giving_levels. */
  var TIERS = [
    { slug: 'founder',   min: 3600, name: 'Founders Club', items: 'Numbered challenge coin, lapel pin, Founders Wall plaque, plus hat, shirt, patch set and sticker', shirt: true },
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
    byId('merch-line').innerHTML = 'This gift reaches the <b>' + t.name + '</b> level' + (founder ? ', limited to the first 20 founding donors' : '') + '. Included: ' + t.items + '.';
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

  function impact() {
    var a = state.amount, el = document.getElementById('give-impact'), per = state.freq === 'monthly' ? ' every month' : '';
    if (!a || a < 1) { el.textContent = 'Choose an amount, or enter your own.'; return; }
    var hrs = a / COST_PER_PATROL_HOUR, txt;
    if (hrs < 0.95) txt = '<b>' + money(a) + '</b>' + per + ' keeps a patrol unit on the street for about <b>' + Math.max(1, Math.round(hrs * 60)) + ' minutes</b>.';
    else txt = '<b>' + money(a) + '</b>' + per + ' funds about <b>' + (hrs < 10 ? (Math.round(hrs * 2) / 2) : Math.round(hrs)) + ' hours</b> of patrol coverage.';
    var t = tier();
    el.innerHTML = txt + ' One deployed hour costs about $90.' + (t ? ' This gift reaches the <b>' + t.name + '</b> level.' : '');
  }

  function setAmount(a, fromCustom) {
    state.amount = a;
    $$('.x-amt').forEach(function (b) { b.setAttribute('aria-pressed', !fromCustom && Number(b.dataset.amt) === a ? 'true' : 'false'); });
    if (!fromCustom) custom.value = '';
    impact();
  }

  $$('.x-amt').forEach(function (b) { b.addEventListener('click', function () { setAmount(Number(b.dataset.amt)); }); });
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
    });
  });

  function validate(pane) {
    if (pane === 1) {
      if (!state.amount || state.amount < 1) { custom.focus(); return false; }
      return true;
    }
    var ok = true, first = null;
    ['#g-first', '#g-last', '#g-email'].forEach(function (s) {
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
    document.getElementById('s-total').textContent = money(state.amount) + (state.freq === 'monthly' ? ' / month' : '');
    var notice = state.freq === 'monthly'
      ? 'Your card is charged ' + money(state.amount) + ' today and again each month. To change or stop it, reply to your receipt or call (213) 260-0061.'
      : 'Your card is charged ' + money(state.amount) + ' once. Your receipt is emailed as soon as the payment is confirmed.';
    document.getElementById('s-notice').textContent = notice;
    setButton();
  }

  function setButton() {
    var btn = byId('give-submit');
    if (!btn || busy) return;
    btn.textContent = card || !cardTried ? 'Give ' + money(state.amount) + (state.freq === 'monthly' ? ' monthly' : '') : 'Continue to secure checkout';
  }

  function go(n) {
    $$('.x-pane').forEach(function (p) { p.classList.toggle('is-on', Number(p.dataset.pane) === n); });
    $$('.x-steps span').forEach(function (s, i) { s.classList.toggle('on', i < n); });
    if (n === 2) merchUI();
    if (n === 3) { summary(); mountCard(); }
    var top = form.getBoundingClientRect().top + window.scrollY - 110;
    if (window.scrollY > top) window.scrollTo({ top: top, behavior: 'smooth' });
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
    ['anonymous', 'newsletter', 'sms_consent'].forEach(function (k) { o[k] = !!form.elements[k].checked; });
    o.type = 'donation_intent';
    o.amount = state.amount;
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
      wrap.hidden = true;
      btn.removeAttribute('aria-disabled');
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

  /* Stores the gift details. Resolves {id, token}; rejects with .fallback (our backend is down: use the hosted
     checkout) or a message (the donor must fix something). The same intent is reused if nothing changed. */
  function storeIntent(payload) {
    var sig = JSON.stringify(payload);
    if (intent && intent.sig === sig) return Promise.resolve(intent);
    return fetch(INTAKE_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: sig })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (j) {
          if (res.ok && j.ok && j.intentId) { intent = { sig: sig, id: j.intentId, token: j.token }; return intent; }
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
    if (!validate(1) || !validate(2)) return;
    if (!card && !byId('d-card-wrap').hidden) return;   // the card form is still loading
    byId('give-error').hidden = true;
    setBusy(true);
    var payload = data();

    // No card form on this page: store the details, then use the hosted checkout (the original flow).
    if (!card) {
      var timer = setTimeout(leave, 2500);
      fetch(INTAKE_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), keepalive: true })
        .catch(function () {}).then(function () { clearTimeout(timer); leave(); });
      return;
    }

    card.tokenize().then(function (cardToken) {
      return storeIntent(payload).then(function (it) {
        return JDFSquare.pay({ token: cardToken, intentId: it.id, amount: state.amount }).then(function (r) {
          window.location.href = 'thank-you.html?t=' + encodeURIComponent(r.token || it.token || '');
        });
      });
    }).catch(function (err) {
      if (err && err.fallback) return leave();
      if (err && err.code === 'not_configured') return leave();
      if (err && err.code === 'invalid_fields') intent = null;
      showPayError((err && (err.donorMessage || err.message)) || 'Something went wrong. Please try again, or call (213) 260-0061.');
    });
  });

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
  if (fundSel) fundSel.addEventListener('change', function () { state.fund = fundSel.value; });

  /* A campaign link can preselect the gift: donate.html?fund=k9&amount=360 */
  (function fromAddress() {
    var q = new URLSearchParams(location.search), a = parseFloat(q.get('amount'));
    if (a >= 1 && a <= 50000) {
      var hit = $$('.x-amt').filter(function (b) { return Number(b.dataset.amt) === a; })[0];
      if (hit) setAmount(a); else { custom.value = String(a); setAmount(Math.round(a * 100) / 100, true); }
    }
    if (q.get('freq') === 'monthly') { var m = $('[data-freq="monthly"]'); if (m) m.click(); }
    if (/^[a-z0-9-]{2,30}$/.test(q.get('fund') || '')) state.fund = q.get('fund');
  })();

  fetch('/api/donation-settings').then(function (r) { return r.ok ? r.json() : null; }).then(function (c) { if (c && c.ok) applyCatalog(c); }).catch(function () {});

  impact();
})();
