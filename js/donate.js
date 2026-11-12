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
      $t('t-amount').textContent = money(j.amount) + (j.frequency === 'monthly' ? ' every month' : '') + (j.feeCents ? ' (includes ' + money(j.feeCents / 100) + ' to cover processing)' : '');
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
            $t('thanks-pdf').href = '/api/receipt?t=' + encodeURIComponent(t); $t('thanks-pdf-wrap').hidden = false;
            if (j.founderNumber) note('Your founding seat number is assigned. We will be in touch about your Founders Club items.');
          } else if (j.status === 'pending' && j.method === 'ach') {
            // A bank transfer clears in days, not seconds: do not keep polling. The webhook sends the receipt when it is COMPLETED.
            lead.textContent = 'Thank you. Your bank transfer is on its way.';
            show(j);
            note('Bank transfers take a few business days; your receipt follows when it clears.');
          } else if (j.status === 'pending') {
            lead.textContent = 'We have your gift and are confirming it with Square.';
            show(j);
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

  var state = { amount: 180, freq: 'once', fund: 'general', preset: null, method: 'card', cover: false };
  var card = null, intent = null, busy = false, cardTried = false, cardFailed = false, walletsProbed = false, walletIds = [];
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
    box.innerHTML = '';
    rows.forEach(function (p) {
      var b = document.createElement('button'), bold = document.createElement('b'), sp = document.createElement('span');
      b.type = 'button'; b.className = 'x-amt'; b.dataset.amt = String(p.amount); b.dataset.fund = p.fund || 'general';
      if (p.impact) b.dataset.impact = p.impact;
      bold.textContent = money(p.amount).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
      sp.textContent = p.label + (p.sub ? ' · ' + p.sub : '');
      b.setAttribute('aria-pressed', 'false');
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
    byId('d-pay').hidden = !sdk;
    byId('d-cover').hidden = !sdk;                    // the hosted checkout fallback cannot add the fee
    byId('d-pay-note').hidden = !(sdk && monthly);
    byId('d-pay-note').textContent = 'Monthly gifts are by card only. Bank transfer and wallets are for one-time gifts.';
    var wallet = state.method !== 'card' && state.method !== 'ach';
    byId('d-card-wrap').hidden = !(sdk && state.method === 'card');
    byId('d-ach-wrap').hidden = !(sdk && state.method === 'ach');
    byId('d-wallet-wrap').hidden = !(sdk && wallet);
    byId('give-submit').hidden = !!(sdk && wallet);
    if (sdk && state.method === 'ach') JDFSquare.prepareAch();
    if (sdk && wallet) drawWallet(); else if (window.JDFSquare) JDFSquare.clearWallet();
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
    $$('.x-pane').forEach(function (p) { p.classList.toggle('is-on', Number(p.dataset.pane) === n); });
    $$('.x-steps span').forEach(function (s, i) { s.classList.toggle('on', i < n); });
    if (n === 2) merchUI();
    if (n === 3) { summary(); mountCard(); applyMethod(); probeWallets(); }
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
    if (state.method === 'card' && !card && !byId('d-card-wrap').hidden) return;   // the card form is still loading
    byId('give-error').hidden = true;
    setBusy(true);
    var payload = data();

    // Bank transfer: Plaid's sign-in opens from this click, then the token is charged like a card token.
    if (state.method === 'ach') {
      JDFSquare.achTokenize({ accountHolderName: (byId('g-first').value + ' ' + byId('g-last').value).trim(), totalCents: totalCents() })
        .then(function (token) { return payWith(token, 'ach', payload); }, payFail);
      return;
    }

    // No card form on this page: store the details, then use the hosted checkout (the original flow).
    if (!card) {
      var timer = setTimeout(leave, 2500);
      fetch(INTAKE_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), keepalive: true })
        .catch(function () {}).then(function () { clearTimeout(timer); leave(); });
      return;
    }

    card.tokenize().then(function (cardToken) { return payWith(cardToken, 'card', payload); }, payFail);
  });

  /* Stores the intent, then sends the token. The amount sent is only a cross-check against what the server computes. */
  function payWith(token, method, payload, wallet) {
    if (!busy) setBusy(true);
    return storeIntent(payload || data()).then(function (it) {
      return JDFSquare.pay({ token: token, method: method, wallet: wallet, intentId: it.id, amount: totalCents() / 100 }).then(function (r) {
        window.location.href = 'thank-you.html?t=' + encodeURIComponent(r.token || it.token || '');
      });
    }).catch(payFail);
  }
  function payFail(err) {
    if (err && err.fallback) return leave();
    if (err && err.code === 'not_configured') return leave();
    if (err && err.code === 'invalid_fields') intent = null;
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
    if (a >= 1 && a <= 50000) {
      var hit = $$('.x-amt').filter(function (b) { return Number(b.dataset.amt) === a; })[0];
      if (hit) setAmount(a, false, presetOf(hit)); else { custom.value = String(a); setAmount(Math.round(a * 100) / 100, true); }
    }
    if (q.get('freq') === 'monthly') { var m = $('[data-freq="monthly"]'); if (m) m.click(); }
    if (/^[a-z0-9-]{2,30}$/.test(q.get('fund') || '')) { state.fund = q.get('fund'); state.fundPicked = true; }
  })();

  fetch('/api/donation-settings').then(function (r) { return r.ok ? r.json() : null; }).then(function (c) { if (c && c.ok) applyCatalog(c); }).catch(function () {});

  impact();
})();
