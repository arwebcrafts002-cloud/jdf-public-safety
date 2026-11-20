/* ============================================================
   JDF STAFF APP: Merch. Pre-orders from merch.html.
   Orders: every pre-order with filters, what to produce by item and size, CSV, mark shipped, cancel.
   Prices and settings: the price of each item, whether its pre-orders are open, sales tax and flat shipping.
   Registered into js/staff-app.js. Talks to /api/admin-tools (merch.*), which re-checks staff on every call and
   records every change in the audit log. A merch order is a purchase, never a donation.
   ============================================================ */
(function () {
  'use strict';
  if (typeof window === 'undefined' || !window.JDFStaff) return;
  var S = window.JDFStaff, u = S.u, html = u.html, raw = u.raw, put = u.put, $ = u.$, $$ = u.$$;
  var TABS = [['', 'Orders'], ['items', 'Prices and settings']];
  var STATUS = [['', 'Any status'], ['open', 'Open (paid or pending)'], ['paid', 'Paid, to ship'], ['fulfilled', 'Shipped'], ['pending', 'Pending'], ['cancelled', 'Cancelled'], ['refunded', 'Refunded']];
  var LABEL = { pending: ['Pending', 'wait'], paid: ['Paid', 'ok'], fulfilled: ['Shipped', 'info'], cancelled: ['Cancelled', 'bad'], refunded: ['Refunded', 'muted'] };
  var ERR = {
    bad_transition: 'That order changed in the meantime. Reload the list.', bad_price: 'Enter a price from $1 to $1,000, in dollars and cents.',
    price_needed: 'Set a price before opening pre-orders for this item.', bad_tax_rate: 'Enter a tax rate from 0 to 20 percent, with up to two decimals.',
    bad_shipping: 'Enter a shipping charge from $0 to $100.',
  };
  var errText = function (e) { return ERR[e && e.code] || S.errText(e); };
  var plain = function (c) { return ((Number(c) || 0) / 100).toFixed(2); };

  S.register('merch', function (ctx) {
    if (ctx.sub === 'items') return items(ctx.el);
    orders(ctx);
  });

  /* ------------------------------------------------------------ Orders */
  function orders(ctx) {
    var el = ctx.el, q = ctx.q, pg = u.readPage(q), seq = 0;
    var st = { page: pg.page, size: pg.size, status: q.status || '', q: q.q || '', from: q.from || '', to: q.to || '' };
    put(el, html`
      <div class="head"><div><h1>Merch</h1><p class="sub" id="mo-total">Pre-orders, newest first</p></div>
        <div class="actions"><button type="button" class="btn" id="mo-csv">Download CSV</button></div></div>
      ${u.tabsBar('merch', TABS, '')}
      <div id="mo-notice"></div>
      <div class="stats" id="mo-stats" style="margin-bottom:14px;"></div>
      <section class="panel" style="margin-bottom:14px;"><h2>What to produce<span class="small muted" style="font-weight:400">paid orders, by item and size</span></h2>
        <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Item</th><th>Size</th><th class="num">Still to ship</th><th class="num">Shipped</th><th class="num">Total ordered</th></tr></thead><tbody id="mo-make"></tbody></table></div></section>
      <form class="toolbar" id="mo-filters" autocomplete="off" role="search">
        <label class="f grow">Search<input type="search" name="q" placeholder="Buyer, email, order number or item" value="${st.q}"></label>
        <label class="f">Status<select name="status">${STATUS.map(function (o) { return html`<option value="${o[0]}"${o[0] === st.status ? raw(' selected') : ''}>${o[1]}</option>`; })}</select></label>
        <label class="f">From<input type="date" name="from" value="${st.from}"></label>
        <label class="f">To<input type="date" name="to" value="${st.to}"></label>
      </form>
      <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Ordered</th><th>Buyer and delivery</th><th>Items</th><th class="num">Total</th><th>Status</th><th></th></tr></thead><tbody id="mo-rows"></tbody></table></div>
      <div id="mo-pager"></div>
      <p class="small muted" style="margin-top:10px;">A merch order is a purchase, not a donation: it is not in the Donations totals and the buyer gets an order confirmation, not a tax receipt. Cancelling an order here does not move money. Refund it in Square, and this list shows it as refunded once Square reports it.</p>`);

    var form = $('#mo-filters'), body = $('#mo-rows');
    function params() { var o = {}; ['status', 'q', 'from', 'to'].forEach(function (k) { if (st[k]) o[k] = st[k]; }); return o; }
    var pickup = function (o) { return o.delivery === 'pickup'; };
    function actions(o) {
      if (o.status === 'paid') return html`<button type="button" class="btn sm primary" data-act="fulfilled">${pickup(o) ? 'Mark picked up' : 'Mark shipped'}</button> <button type="button" class="link bad" data-act="ask-cancel">Cancel</button>`;
      if (o.status === 'fulfilled') return html`<button type="button" class="link" data-act="paid">${pickup(o) ? 'Undo picked up' : 'Undo shipped'}</button>`;
      if (o.status === 'pending') return html`<button type="button" class="link bad" data-act="ask-cancel">Cancel</button>`;
      return '';
    }
    function row(o) {
      var l = o.status === 'fulfilled' && pickup(o) ? ['Picked up', 'info'] : LABEL[o.status] || [o.status, 'muted'];
      var owed = o.status === 'cancelled' && o.paid_at && o.refunded_cents < o.total_cents;
      var extra = [o.shipping_cents ? 'shipping ' + u.money(o.shipping_cents) : '', o.tax_cents ? 'tax ' + u.money(o.tax_cents) : ''].filter(Boolean).join(', ');
      return html`<tr data-id="${o.id}" data-ref="${o.ref}" data-note="${o.notes}"${pickup(o) ? raw(' data-pickup="1"') : ''}>
        <td class="nowrap">${u.when(o.created_at)}<span class="sub">${o.ref}</span></td>
        <td class="who-cell">${u.personLink(o.email, o.buyer_name || o.email)}<span class="sub">${o.email}${o.phone ? ' · ' + o.phone : ''}</span>${pickup(o) ? html`<span class="sub"><b>Pick up (free)</b>: email the buyer when it is ready</span>` : html`<span class="sub">Ship: ${o.ship_to}</span>`}${o.notes ? html`<span class="sub">Note: ${o.notes}</span>` : ''}</td>
        <td>${o.items.map(function (i) { return html`<div>${i.qty} &times; ${i.name}${i.size ? html` <b>${i.size}</b>` : ''}</div>`; })}</td>
        <td class="num"><b>${u.money(o.total_cents)}</b>${extra ? html`<span class="sub">incl. ${extra}</span>` : ''}${o.refunded_cents ? html`<span class="sub">refunded ${u.money(o.refunded_cents)}</span>` : ''}</td>
        <td>${u.pill(l[0], l[1])}${o.status === 'fulfilled' && o.fulfilled_at ? html`<span class="sub">${u.shortDay(o.fulfilled_at)}</span>` : ''}${owed ? html`<span class="sub" style="color:var(--bad)">Refund ${u.money(o.total_cents - o.refunded_cents)} in Square</span>` : ''}${o.status === 'pending' ? html`<span class="sub">payment not confirmed</span>` : ''}</td>
        <td class="nowrap" data-cell>${actions(o)} <button type="button" class="link" data-act="note">${o.notes ? 'Edit note' : 'Add note'}</button></td></tr>`;
    }
    function load(push) {
      var mine = ++seq;
      u.syncHash('merch', '', Object.assign({}, params(), u.pageHash(st)), push);
      put(body, u.skeleton(6, 6));
      S.call('merch.orders', Object.assign(params(), { limit: st.size, offset: st.page * st.size })).then(function (r) {
        if (mine !== seq) return;
        u.settlePage(st, r);
        put($('#mo-notice'), r.table_missing ? html`<div class="notice">The merch tables are not in the database yet (db/merch.sql). Nothing can be ordered until they are.</div>` : '');
        put($('#mo-stats'), [['Orders paid', r.totals.orders.toLocaleString('en-US'), 'shipped and still to ship'], ['Collected', u.money(r.totals.cents), 'after refunds'], ['Still to ship', r.totals.to_ship.toLocaleString('en-US'), r.totals.to_ship === 1 ? 'order' : 'orders']]
          .map(function (x) { return html`<div class="stat"><div class="k">${x[0]}</div><div class="v">${x[1]}</div><div class="s">${x[2]}</div></div>`; }));
        put($('#mo-make'), r.production.length ? r.production.map(function (p) {
          return html`<tr><td><b>${p.name}</b></td><td>${p.size || html`<span class="muted">One size</span>`}</td><td class="num"><b>${p.to_make}</b></td><td class="num">${p.shipped}</td><td class="num">${p.total}</td></tr>`;
        }) : html`<tr><td colspan="5" class="empty">No paid orders yet.</td></tr>`);
        put(body, r.rows.length ? r.rows.map(row) : html`<tr><td colspan="6" class="empty">${r.counts.all ? 'No orders match these filters.' : 'No pre-orders yet. Open pre-orders under Prices and settings.'}</td></tr>`);
        $('#mo-total').textContent = r.total.toLocaleString('en-US') + (r.total === 1 ? ' order' : ' orders') + (st.status || st.q || st.from || st.to ? ' match' : '');
        u.showPager($('#mo-pager'), st, r.total, 'Order pages');
      }, function (e) { if (mine === seq) { put(body, html`<tr><td colspan="6" class="empty">${errText(e)}</td></tr>`); put($('#mo-pager'), ''); } });
    }
    function apply() { st.page = 0; var f = u.readForm(form); ['status', 'q', 'from', 'to'].forEach(function (k) { st[k] = f[k] || ''; }); load(); }
    function setStatus(tr, to, btn) {
      var ref = tr.getAttribute('data-ref');
      btn.disabled = true;
      S.call('merch.set_status', { id: tr.getAttribute('data-id'), status: to }).then(function (r) {
        if (to === 'cancelled' && r.refund_needed) S.toast('Order ' + ref + ' is cancelled. The buyer has NOT been refunded yet: refund ' + u.money(r.refund_cents) + ' in Square now.', true);
        else S.toast(to === 'fulfilled' ? 'Order ' + ref + (tr.getAttribute('data-pickup') ? ' marked picked up.' : ' marked shipped.') : to === 'paid' ? 'Order ' + ref + ' is back to paid, not handed over yet.' : 'Order ' + ref + ' is cancelled.');
        load();
      }, function (e) { S.toast(errText(e), true); btn.disabled = false; load(); });
    }

    form.addEventListener('submit', function (e) { e.preventDefault(); apply(); });
    form.addEventListener('input', u.debounce(function (e) { if (e.target.type === 'search') apply(); }, 350));
    form.addEventListener('change', function (e) { if (e.target.type !== 'search') apply(); });
    $('#mo-csv').addEventListener('click', function () { S.downloadCsv(function () { return S.call('merch.orders', Object.assign(params(), { format: 'csv' }), true); }); });
    u.bindPager($('#mo-pager'), st, load);
    body.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-act]'), tr = b && b.closest('tr[data-id]');
      if (!tr) return;
      var act = b.getAttribute('data-act'), cell = $('[data-cell]', tr);
      if (act === 'ask-cancel') {
        put(cell, html`<span class="small">Cancel ${tr.getAttribute('data-ref')}? Refund it in Square yourself.</span><br><button type="button" class="btn sm danger" data-act="cancelled">Yes, cancel it</button> <button type="button" class="link" data-act="keep">Keep it</button>`);
      } else if (act === 'keep') load();
      else if (act === 'note') {
        var cur = tr.getAttribute('data-note') || '';
        var text = window.prompt('Staff note for ' + tr.getAttribute('data-ref') + ' (the buyer does not see it):', cur);
        if (text === null) return;
        S.call('merch.note', { id: tr.getAttribute('data-id'), note: text }).then(function () { S.toast('Note saved.'); load(); }, function (err) { S.toast(errText(err), true); });
      } else setStatus(tr, act, b);
    });
    load();
  }

  /* ------------------------------------------------------------ Prices and settings */
  function items(el) {
    put(el, html`
      <div class="head"><div><h1>Merch</h1><p class="sub">Prices, pre-orders, tax and shipping</p></div></div>
      ${u.tabsBar('merch', TABS, 'items')}
      <div id="mi-notice"></div>
      <section class="panel"><h2>Items</h2>
        <p class="small muted" style="padding:10px 14px 0;">An item can be pre-ordered on the Merch page only when it has a price and its pre-orders are open. Until then the page says "Not available yet" for it. A change shows on the site within about a minute.</p>
        <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Item</th><th>Sizes</th><th>Price</th><th>Pre-orders</th><th>On the site now</th><th></th></tr></thead><tbody id="mi-rows">${u.skeleton(4, 6)}</tbody></table></div></section>
      <section class="panel"><h2>Sales tax and shipping</h2><div class="panel-b">
        <form id="mi-settings" class="inline" autocomplete="off" style="align-items:flex-end;margin-top:0;">
          <label class="f">Sales tax, percent<input type="number" name="tax" min="0" max="20" step="0.01" inputmode="decimal" style="width:120px" required></label>
          <label class="f">Flat shipping per order, dollars (pickup is always free)<input type="number" name="ship" min="0" max="100" step="0.01" inputmode="decimal" style="width:150px" required></label>
          <button class="btn primary" type="submit">Save</button>
        </form>
        <p id="mi-smsg" class="small" role="status" aria-live="polite" style="margin-top:8px;"></p>
        <p class="small muted" style="margin-top:8px;">Both start at 0. Tax is charged on the items, not on shipping, and is rounded to the cent. Ask the accountant for the rate before changing it. Orders already placed keep the amounts they were charged.</p>
      </div></section>`);
    var rows = $('#mi-rows'), form = $('#mi-settings'), smsg = $('#mi-smsg');
    function state(i) {
      if (i.orderable) return u.pill('Open for pre-order', 'ok');
      if (i.price_cents === null) return u.pill('Not available yet (no price)', 'muted');
      return u.pill('Not available yet (closed)', 'muted');
    }
    function load() {
      S.call('merch.settings').then(function (r) {
        put($('#mi-notice'), r.table_missing ? html`<div class="notice">The merch tables are not in the database yet (db/merch.sql). Ask the developer to apply it.</div>` : '');
        put(rows, r.items.length ? r.items.map(function (i) {
          return html`<tr data-slug="${i.slug}"><td><b>${i.name}</b><span class="sub">${i.description}</span></td><td>${i.sizes.length ? i.sizes.join(', ') : html`<span class="muted">One size</span>`}</td>
            <td><label class="sr-only" for="mi-p-${i.slug}">Price of the ${i.name} in dollars</label>$ <input id="mi-p-${i.slug}" type="number" min="1" max="${r.max_price_dollars}" step="0.01" inputmode="decimal" style="width:96px" value="${i.price_cents === null ? '' : plain(i.price_cents)}" placeholder="Not set"></td>
            <td><label><input type="checkbox"${i.preorder_open ? raw(' checked') : ''}> Open</label></td><td>${state(i)}</td>
            <td><button type="button" class="btn sm" data-save>Save</button></td></tr>`;
        }) : html`<tr><td colspan="6" class="empty">No merch items found.</td></tr>`);
        form.elements.tax.value = r.settings.tax_rate_percent;
        form.elements.ship.value = plain(r.settings.shipping_cents);
      }, function (e) { put(rows, html`<tr><td colspan="6" class="empty">${errText(e)}</td></tr>`); });
    }
    rows.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-save]'), tr = b && b.closest('tr[data-slug]');
      if (!tr) return;
      var price = $('input[type="number"]', tr).value.trim(), open = $('input[type="checkbox"]', tr).checked, name = $('b', tr).textContent;
      if (open && !window.confirm('Open pre-orders for the ' + name + ' at $' + Number(price).toFixed(2) + '?\n\nVisitors will be able to pay for it on the Merch page right away.')) return;
      b.disabled = true;
      S.call('merch.save_item', { slug: tr.getAttribute('data-slug'), price_dollars: price === '' ? null : price, preorder_open: open }).then(function (r) {
        S.toast(r.item.orderable ? name + ': pre-orders are open at ' + u.money(r.item.price_cents) + '.' : name + ' saved. It is not available on the site.');
        load();
      }, function (err) { S.toast(errText(err), true); b.disabled = false; });
    });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var btn = form.querySelector('[type="submit"]');
      btn.disabled = true; smsg.textContent = 'Saving…';
      S.call('merch.save_settings', { tax_rate_percent: form.elements.tax.value, shipping_dollars: form.elements.ship.value }).then(function (r) {
        btn.disabled = false;
        smsg.textContent = 'Saved. Sales tax ' + r.settings.tax_rate_percent + '%, shipping ' + u.money(r.settings.shipping_cents) + ' per order.';
      }, function (err) { btn.disabled = false; smsg.textContent = errText(err); });
    });
    load();
  }
})();
