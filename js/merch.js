/* ============================================================
   JDF PUBLIC SAFETY: MERCH PRE-ORDERS (merch.html)
   Needs js/config.js and js/square-pay.js loaded first.

   The page is written as "not available yet" for every item, and it stays exactly
   that way unless GET /api/merch-order says an item can be ordered (staff gave it a
   price AND opened its pre-orders). Only then does this file add a price, a size and
   quantity choice, the pre-order summary and the checkout form.

   Prices shown here are for display. The server prices the order again from the
   database and refuses to charge a total that differs from the one shown.
   Card details are typed into Square's own iframe (JDFSquare.mount); this file only
   handles the one-time token.
   ============================================================ */
(function () {
  'use strict';
  var root = document.getElementById('preorder');
  if (!root || !window.fetch) return;
  var cfg = window.JDF_CONFIG || {}, SQ = window.JDFSquare;
  var API = '/api/merch-order', KEEP = 'jdf-merch-cart-v1';
  var STATES = 'AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY'.split(' ');
  var $ = function (name, el) { return (el || document).querySelector('[data-mx="' + name + '"]'); };
  var money = function (c) { return '$' + (c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };
  var el = function (tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };

  var cat = null;          // the catalogue from the server
  var cart = [];           // [{ slug, size, qty }]
  var card = null, cardState = 'none';   // 'none' | 'loading' | 'ready' | 'failed'
  var attemptKey = null, lastToken = null, lastVerification = null, busy = false;
  var form = $('form', root), msg = $('msg', root), payBtn = $('pay', root);

  /* ---------- catalogue ---------- */
  function load() {
    return fetch(API, { headers: { Accept: 'application/json' } })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (c) { return c && c.ok && Array.isArray(c.items) ? c : null; }, function () { return null; });
  }
  function item(slug) { return cat.items.filter(function (i) { return i.slug === slug && i.orderable; })[0] || null; }

  /* ---------- totals (display only; same arithmetic as api/_lib/merch.js) ---------- */
  // Delivery: 'ship' (the flat charge) or 'pickup' (free). The server prices pickup at 0 shipping itself.
  function delivery() {
    var r = form.querySelector('input[name="delivery"]:checked');
    return r && r.value === 'pickup' && cat.pickup !== false ? 'pickup' : 'ship';
  }
  function totals() {
    var sub = cart.reduce(function (s, l) { var i = item(l.slug); return s + (i ? i.price_cents * l.qty : 0); }, 0);
    var pick = delivery() === 'pickup';
    var ship = sub && !pick ? cat.shipping_cents : 0, tax = Math.round(sub * cat.tax_rate_bps / 10000);
    return { subtotal: sub, shipping: ship, tax: tax, total: sub + ship + tax, pickup: pick };
  }
  var dollars = function (c) { return c % 100 ? money(c) : '$' + (c / 100).toLocaleString('en-US'); };
  // Pickup hides the address fields (and stops requiring them) and shows the email-only note.
  function deliveryUI() {
    var pick = delivery() === 'pickup';
    Array.prototype.forEach.call(form.querySelectorAll('[data-addr]'), function (n) { n.hidden = pick; });
    ['address1', 'city', 'state', 'postal'].forEach(function (n) { form.elements[n].required = !pick; });
    $('pickup-note', form).hidden = !pick;
  }
  function countOf(slug) { return cart.reduce(function (s, l) { return s + (l.slug === slug ? l.qty : 0); }, 0); }

  function save() { try { sessionStorage.setItem(KEEP, JSON.stringify(cart)); } catch (e) { /* private window: the cart lasts for this page only */ } }
  function restore() {
    try {
      var saved = JSON.parse(sessionStorage.getItem(KEEP) || '[]');
      cart = (Array.isArray(saved) ? saved : []).filter(function (l) {
        var i = l && item(l.slug);
        return i && Number.isInteger(l.qty) && l.qty >= 1 && l.qty <= cat.max_qty && (i.sizes.length ? i.sizes.indexOf(l.size) >= 0 : !l.size);
      }).map(function (l) { return { slug: l.slug, size: l.size || '', qty: l.qty }; });
    } catch (e) { cart = []; }
  }
  // After a catalogue refresh: drop lines that can no longer be ordered.
  function prune() {
    cart = cart.filter(function (l) { var i = item(l.slug); return i && (i.sizes.length ? i.sizes.indexOf(l.size) >= 0 : !l.size); });
  }

  /* ---------- the item cards ---------- */
  function drawItems() {
    Array.prototype.forEach.call(document.querySelectorAll('[data-merch]'), function (box) {
      var i = item(box.getAttribute('data-merch')), avail = box.querySelector('.m-avail'), buy = box.querySelector('.mx-buy');
      if (!buy) return;
      buy.textContent = '';
      if (!i) { buy.hidden = true; if (avail) avail.hidden = false; return; }
      if (avail) avail.hidden = true;
      buy.hidden = false;
      var price = el('p', 'mx-price');
      price.appendChild(el('b', '', money(i.price_cents)));
      price.appendChild(el('span', '', 'Pre-order'));
      buy.appendChild(price);
      var row = el('div', 'mx-pick'), size = null, id = 'mx-' + i.slug;
      if (i.sizes.length) {
        var ls = el('label', 'mx-sel', 'Size');
        size = el('select'); size.id = id + '-size';
        size.appendChild(new Option('Choose', ''));
        i.sizes.forEach(function (s) { size.appendChild(new Option(s, s)); });
        ls.appendChild(size); row.appendChild(ls);
      }
      var lq = el('label', 'mx-sel', 'Quantity'), qty = el('select');
      for (var n = 1; n <= cat.max_qty; n++) qty.appendChild(new Option(String(n), String(n)));
      lq.appendChild(qty); row.appendChild(lq);
      buy.appendChild(row);
      var add = el('button', 'mx-add', 'Add to pre-order'); add.type = 'button';
      var note = el('p', 'mx-note'); note.setAttribute('role', 'status'); note.setAttribute('aria-live', 'polite');
      add.addEventListener('click', function () {
        if (size && !size.value) { note.textContent = 'Choose a size first.'; size.focus(); return; }
        var want = Number(qty.value), have = countOf(i.slug);
        if (have + want > cat.max_qty) { note.textContent = 'Up to ' + cat.max_qty + ' of each item per order. For more, write to info@lajdf.com.'; return; }
        var s = size ? size.value : '', line = cart.filter(function (l) { return l.slug === i.slug && l.size === s; })[0];
        if (line) line.qty += want; else cart.push({ slug: i.slug, size: s, qty: want });
        note.textContent = '';
        var link = el('a', '', 'Added. Review your pre-order'); link.href = '#preorder';
        note.appendChild(link);
        changed();
      });
      buy.appendChild(add); buy.appendChild(note);
    });
  }

  /* ---------- the summary ---------- */
  function drawCart() {
    var list = $('lines', root), t = totals(), has = cart.length > 0;
    list.textContent = '';
    cart.forEach(function (l, idx) {
      var i = item(l.slug), li = el('li', 'mx-line');
      var name = el('div', 'mx-line-name');
      name.appendChild(el('b', '', i.name));
      name.appendChild(el('span', '', (l.size ? 'Size ' + l.size + ', ' : '') + money(i.price_cents) + ' each'));
      var ctl = el('div', 'mx-qty');
      var minus = el('button', '', '−'), plus = el('button', '', '+'), n = el('span', '', String(l.qty));
      minus.type = plus.type = 'button';
      minus.setAttribute('aria-label', l.qty === 1 ? 'Remove ' + i.name : 'One fewer ' + i.name);
      plus.setAttribute('aria-label', 'One more ' + i.name);
      plus.disabled = countOf(l.slug) >= cat.max_qty;
      minus.addEventListener('click', function () { if (l.qty > 1) l.qty--; else cart.splice(idx, 1); changed(); });
      plus.addEventListener('click', function () { if (countOf(l.slug) < cat.max_qty) { l.qty++; changed(); } });
      ctl.appendChild(minus); ctl.appendChild(n); ctl.appendChild(plus);
      li.appendChild(name); li.appendChild(ctl); li.appendChild(el('div', 'mx-line-sum', money(i.price_cents * l.qty)));
      list.appendChild(li);
    });
    $('empty', root).hidden = has;
    $('totals', root).hidden = !has;
    $('subtotal', root).textContent = money(t.subtotal);
    $('ship-row', root).hidden = !t.shipping && !t.pickup;
    $('ship-dt', root).textContent = t.pickup ? 'Pickup' : 'Shipping';
    $('shipping', root).textContent = t.pickup ? 'Free' : money(t.shipping);
    $('tax-row', root).hidden = !t.tax; $('tax', root).textContent = money(t.tax);
    $('total', root).textContent = money(t.total);
    form.classList.toggle('is-idle', !has);
    payBtn.textContent = has ? 'Pay ' + money(t.total) + ' and place pre-order' : 'Place pre-order';
    payBtn.disabled = !has || busy || cardState !== 'ready';
    if (has) mountCard();
  }
  function changed() {
    // A changed order is a new attempt: a fresh key, so an earlier attempt's result can never be replayed onto it.
    attemptKey = null; lastToken = null; lastVerification = null;
    save(); drawCart();
  }

  /* ---------- the card field ---------- */
  function cardProblem(text) {
    cardState = 'failed';
    var box = document.getElementById('mx-card');
    box.textContent = '';
    box.appendChild(el('p', 'mx-cardfail', text + ' You can also write to info@lajdf.com to place a pre-order.'));
    payBtn.disabled = true;
  }
  function mountCard() {
    if (cardState !== 'none') return;
    if (!SQ || !SQ.isEnabled()) return cardProblem('Card payments are not switched on for this page yet.');
    cardState = 'loading';
    SQ.mount(document.getElementById('mx-card')).then(function (c) {
      card = c; cardState = 'ready'; drawCart();
    }, function (e) { cardProblem((e && e.donorMessage) || 'The secure card form could not load.'); });
  }

  // Buyer verification (3-D Secure) where the card's bank asks for it. js/square-pay.js keeps its own verify() private
  // to the donation flow, so this asks Square directly with the same public ids. If the check cannot be started at
  // all the order goes ahead without it (Square then decides); if the bank refuses, the order stops.
  function verify(token, t, f) {
    if (lastVerification && lastVerification.token === token) return Promise.resolve(lastVerification.value);
    var pm;
    try { pm = window.Square.payments(cfg.SQUARE_APPLICATION_ID, cfg.SQUARE_LOCATION_ID); } catch (e) { return Promise.resolve(null); }
    if (!pm || typeof pm.verifyBuyer !== 'function') return Promise.resolve(null);
    var parts = f.name.split(/\s+/);
    return pm.verifyBuyer(token, {
      amount: (t.total / 100).toFixed(2), currencyCode: 'USD', intent: 'CHARGE',
      billingContact: { givenName: parts[0] || 'Buyer', familyName: parts.slice(1).join(' ') || parts[0] || 'Buyer', email: f.email }
    }).then(function (r) {
      var v = r && (typeof r === 'string' ? r : r.token);
      if (!v) throw new Error('verify');
      lastVerification = { token: token, value: v };
      return v;
    }, function () { throw Object.assign(new Error('verify'), { buyerMessage: 'Your bank could not confirm this card. Please try another card or contact your bank.' }); });
  }

  /* ---------- checkout ---------- */
  function fields() {
    var v = function (n) { return (form.elements[n].value || '').trim(); };
    return { name: v('name'), email: v('email'), phone: v('phone'), address1: v('address1'), address2: v('address2'), city: v('city'), state: v('state'), postal: v('postal'), company: form.elements.company.value, delivery: delivery() };
  }
  function firstProblem(f) {
    if (f.name.length < 2) return ['name', 'Please enter your full name.'];
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(f.email)) return ['email', 'Please enter a valid email address.'];
    if (f.phone && !/^[0-9+().\- ]{7,30}$/.test(f.phone)) return ['phone', 'Please check the phone number, or leave it empty.'];
    if (f.delivery === 'pickup') return null;   // no address for pickup
    if (f.address1.length < 3) return ['address1', 'Please enter your street address.'];
    if (f.city.length < 2) return ['city', 'Please enter your city.'];
    if (!f.state) return ['state', 'Please choose your state.'];
    if (!/^[0-9]{5}(-[0-9]{4})?$/.test(f.postal)) return ['postal', 'Please enter a 5-digit ZIP code.'];
    return null;
  }
  function say(text, bad) { msg.textContent = text || ''; msg.classList.toggle('is-bad', !!bad); }
  function setBusy(on) { busy = on; payBtn.disabled = on || !cart.length || cardState !== 'ready'; if (on) payBtn.textContent = 'Processing…'; else drawCart(); }

  // The signed-in member's token, if this browser holds one, so the order is linked to their account. Optional:
  // the server ignores a missing or expired token and the order goes through the same way.
  function memberToken() {
    try {
      var ref = (/^https:\/\/([a-z0-9]+)\./.exec(cfg.SUPABASE_URL || '') || [])[1];
      var s = ref && JSON.parse(localStorage.getItem('sb-' + ref + '-auth-token') || 'null');
      return (s && s.access_token) || '';
    } catch (e) { return ''; }
  }

  function post(body) {
    var headers = { 'Content-Type': 'application/json' }, tok = memberToken();
    if (tok) headers.Authorization = 'Bearer ' + tok;
    return fetch(API, { method: 'POST', headers: headers, body: JSON.stringify(body) }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (j) { return { status: res.status, ok: res.ok && j.ok === true, j: j }; });
    });
  }

  function submit(e) {
    e.preventDefault();
    if (busy || !cart.length) return;
    var f = fields(), bad = firstProblem(f);
    if (bad) { say(bad[1], true); form.elements[bad[0]].focus(); return; }
    if (cardState !== 'ready' || !card) { say('The card form is still loading. Please wait a moment and try again.', true); return; }
    var t = totals();
    setBusy(true); say('');
    // After an unknown outcome the same token and key are sent again, so Square returns the first result
    // instead of charging a second time.
    var getToken = lastToken ? Promise.resolve(lastToken) : card.tokenize();
    getToken.then(function (token) {
      lastToken = token;
      if (!attemptKey) attemptKey = SQ.uuid();
      return verify(token, t, f).then(function (vt) {
        return post({
          items: cart.map(function (l) { return { slug: l.slug, size: l.size || null, qty: l.qty }; }),
          buyer: { name: f.name, email: f.email, phone: f.phone || undefined },
          delivery: f.delivery,
          ship: f.delivery === 'pickup' ? undefined : { address1: f.address1, address2: f.address2 || undefined, city: f.city, state: f.state, postal: f.postal, country: 'US' },
          token: token, verificationToken: vt || undefined, idempotencyKey: attemptKey, expectedTotalCents: t.total, company: f.company
        });
      });
    }).then(function (r) {
      if (r.ok) return finished(r.j, f);
      var j = r.j || {}, fresh = function () { attemptKey = null; lastToken = null; lastVerification = null; };
      if (r.status === 409 && j.error === 'price_changed') {
        fresh();
        return load().then(function (c) { if (c) { cat = c; prune(); drawItems(); save(); } setBusy(false); say(j.message || 'The total changed. Please check it and try again.', true); });
      }
      if (j.error === 'card_declined' || j.error === 'payment_failed' || r.status === 422 || r.status === 429) {
        fresh(); setBusy(false);
        if (j.error === 'not_orderable') load().then(function (c) { if (c) { cat = c; prune(); drawItems(); save(); drawCart(); } });
        return say(j.message || (j.error === 'payment_failed' ? 'We could not complete the payment. Nothing was charged. Please try again.' : 'Please check your details and try again.'), true);
      }
      if (r.status === 503) { fresh(); setBusy(false); return say(j.error === 'pickup_unavailable' && j.message ? j.message : 'Pre-orders are not switched on yet. Nothing was charged.', true); }
      if ((r.status === 403 || r.status === 429) && !j.error) { fresh(); setBusy(false); return say('Too many attempts from this connection. Please wait a few minutes and try again.', true); }
      if (j.error === 'storage_failed') { setBusy(false); return say('We could not save your order, so nothing was charged. Please try again in a minute.', true); }
      setBusy(false);
      say('We could not confirm your payment. Press the button again: you will not be charged twice. If it keeps happening, check your email for a confirmation or write to info@lajdf.com.', true);
    }).catch(function (err) {
      setBusy(false);
      if (err && err.buyerMessage) { lastToken = null; attemptKey = null; return say(err.buyerMessage, true); }
      if (err && err.donorMessage) { lastToken = null; return say(err.donorMessage, true); }   // the card field's own message
      say('The connection dropped before we could confirm your payment. Press the button again: you will not be charged twice.', true);
    });
  }

  function finished(j, f) {
    cart = []; save(); attemptKey = null; lastToken = null; lastVerification = null; busy = false;
    try { if (card) card.destroy(); } catch (e) { /* gone */ }
    var done = $('done');
    done.textContent = '';
    done.appendChild(el('h3', '', j.status === 'paid' ? 'Your pre-order is in.' : 'We have your pre-order.'));
    if (j.orderRef) done.appendChild(el('p', 'mx-ref', 'Order ' + j.orderRef + (j.totalCents ? ', ' + money(j.totalCents) + ' charged' : '')));
    var pick = f.delivery === 'pickup';
    done.appendChild(el('p', '', j.status === 'paid'
      ? 'A confirmation is on its way to ' + f.email + '. ' + (pick
        ? "You chose pickup. We'll email you when your order is ready to pick up. Pickup details are sent by email only."
        : 'We will ship your order once the items are produced, and we will email you when it is on its way.')
      : 'Your payment is still being confirmed. A confirmation will go to ' + f.email + ' as soon as it is. You do not need to pay again.'));
    var p = el('p', '', pick ? 'To change or cancel your order before you pick it up, write to ' : 'To change or cancel your order before it ships, write to ');
    var a = el('a', '', 'info@lajdf.com'); a.href = 'mailto:info@lajdf.com';
    p.appendChild(a); p.appendChild(document.createTextNode('. This was a purchase, not a tax-deductible donation.'));
    done.appendChild(p);
    root.hidden = true; done.hidden = false;
    done.focus(); done.scrollIntoView({ block: 'center' });
  }

  /* ---------- start ---------- */
  function start() {
    var states = form.elements.state;
    STATES.forEach(function (s) { states.appendChild(new Option(s, s)); });
    // The hero and the section intro stop saying "nothing is for sale yet".
    var all = cat.items.every(function (i) { return i.orderable; });
    var eyebrow = $('eyebrow'), lead = $('lead'), cta = $('cta'), intro = $('intro');
    if (eyebrow) eyebrow.textContent = 'Pre-orders open';
    if (lead) lead.textContent = all
      ? 'A hat, a shirt, a sticker and a patch set for people who stand with JDF Public Safety. You can pre-order now. You pay today, and we ship once the items are produced.'
      : 'Supporter items for people who stand with JDF Public Safety. Some can be pre-ordered now: you pay today, and we ship once they are produced. Leave your email for the rest.';
    if (cta) { cta.textContent = 'See what you can pre-order'; cta.setAttribute('href', '#merch-heading'); }
    if (intro) intro.textContent = 'The pictures are design mock-ups, and the final items may differ once they are produced. Items marked Pre-order can be paid for now and ship when they are made.';
    root.hidden = false;
    // "Ship to me ($10)" from the shipping charge staff set; "Ship to me (free)" when it is 0. No pickup option if the
    // server says pickup is off.
    $('ship-label', form).textContent = 'Ship to me (' + (cat.shipping_cents ? dollars(cat.shipping_cents) : 'free') + ')';
    if (cat.pickup === false) $('deliver', form).hidden = true;
    Array.prototype.forEach.call(form.querySelectorAll('input[name="delivery"]'), function (r) {
      r.addEventListener('change', function () { deliveryUI(); changed(); });
    });
    restore(); deliveryUI(); drawItems(); drawCart();
    form.addEventListener('submit', submit);
  }

  load().then(function (c) {
    if (!c || !c.open) return;   // nothing can be ordered: the page stays as it was written
    cat = c;
    start();
  });
})();
