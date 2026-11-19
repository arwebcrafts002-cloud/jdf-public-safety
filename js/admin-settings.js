/* ============================================================
   JDF STAFF APP: Settings. Donation settings (funds, giving levels, hosted checkout link), how long before class
   members see the address, the staff list, and the Square history import.
   Registered into js/staff-app.js. Talks to /api/admin-tools (settings.*, staff.list) and /api/admin-square-sync.
   ============================================================ */
(function () {
  'use strict';
  if (typeof window === 'undefined' || !window.JDFStaff) return;
  var S = window.JDFStaff, u = S.u, html = u.html, raw = u.raw, put = u.put, $ = u.$, $$ = u.$$;
  var TABS = [['', 'Donations'], ['classes', 'Class addresses'], ['staff', 'Staff'], ['square', 'Square history']];

  S.register('settings', function (ctx) {
    var el = ctx.el, sub = ctx.sub || '';
    put(el, html`<div class="head"><div><h1>Settings</h1></div></div>${u.tabsBar('settings', TABS, sub)}<div id="set-body"></div>`);
    var box = $('#set-body');
    if (sub === 'classes') classAddresses(box);
    else if (sub === 'staff') staff(box);
    else if (sub === 'square') square(box);
    else donation(box);
  });

  /* ------------------------------------------------------------ class addresses */
  function classAddresses(box) {
    put(box, html`<section class="panel"><h2>When members see the class address</h2><div class="panel-b">
      <p class="small muted" style="margin-bottom:10px;">Members see the date, time, type and area of a class. The venue and address go only to members with a confirmed seat, this many hours before class, on their schedule page and in their reminder email.</p><div id="rv"></div></div></section>`);
    S.revealForm($('#rv'));
  }

  /* ------------------------------------------------------------ staff */
  function staff(box) {
    put(box, html`<section class="panel"><h2>Staff accounts</h2>
      <form id="stf-add" class="toolbar" autocomplete="off" style="padding:12px 14px 4px;">
        <label class="f">Name<input type="text" name="full_name" maxlength="120" placeholder="Full name"></label>
        <label class="f grow">Email<input type="email" name="email" maxlength="254" required placeholder="name@example.com"></label>
        <button class="btn primary" type="submit" style="align-self:flex-end">Add staff</button>
      </form>
      <p id="stf-msg" class="small" role="status" aria-live="polite" style="padding:0 14px 8px;"></p>
      <div class="tbl-wrap" style="border:0"><table class="tbl"><thead><tr><th>Name</th><th>Email</th><th>Status</th><th>Last sign-in</th><th></th></tr></thead><tbody id="stf">${u.skeleton(3, 5)}</tbody></table></div>
      <p class="small muted" style="padding:10px 14px;">Staff can see every donor, member and message, and can add or remove other staff. If the email already has an account, it gets staff access right away. If not, the person is emailed an invitation to choose a password. Every change here is recorded with who made it.</p></section>`);
    var msg = $('#stf-msg'), form = $('#stf-add');
    function load() {
      S.call('staff.list').then(function (r) {
        put($('#stf'), r.staff.length ? r.staff.map(function (m) {
          return html`<tr><td><b>${m.name || 'No name given'}</b>${m.is_me ? html` ${u.pill('you', 'info')}` : ''}</td><td>${m.email}</td><td>${u.pill(m.status, m.status === 'approved' ? 'ok' : 'bad')}</td><td>${m.last_sign_in_at ? u.when(m.last_sign_in_at) : html`<span class="muted">Has not signed in yet</span>`}</td><td>${m.is_me ? '' : html`<button type="button" class="btn sm danger" data-remove="${m.id}" data-who="${m.name || m.email}">Remove staff access</button>`}</td></tr>`;
        }) : html`<tr><td colspan="5" class="empty">No staff accounts found.</td></tr>`);
      }, function (e) { put($('#stf'), html`<tr><td colspan="5" class="empty">${S.errText(e)}</td></tr>`); });
    }
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var email = form.elements.email.value.trim(), name = form.elements.full_name.value.trim(), btn = form.querySelector('[type="submit"]');
      if (!window.confirm('Give ' + email + ' staff access?\n\nThey will be able to see donors, members and messages, and manage the site.')) return;
      btn.disabled = true; msg.textContent = 'Adding…';
      S.call('staff.add', { email: email, full_name: name }).then(function (r) {
        btn.disabled = false;
        msg.textContent = r.unchanged ? email + ' is already staff.'
          : r.invited ? 'Invitation emailed to ' + email + '. They choose a password from the link, then land in the staff back end.'
          : r.email_confirmed ? email + ' now has staff access. They sign in with their existing password.'
          : email + ' now has staff access, but must confirm their email address before it works.';
        form.reset(); load();
      }, function (err) { btn.disabled = false; msg.textContent = S.errText(err); });
    });
    $('#stf').addEventListener('click', function (e) {
      var b = e.target.closest('[data-remove]'); if (!b) return;
      if (!window.confirm('Remove staff access for ' + b.getAttribute('data-who') + '?\n\nThey keep their member account.')) return;
      b.disabled = true;
      S.call('staff.remove', { id: b.getAttribute('data-remove') }).then(function () { msg.textContent = 'Staff access removed.'; load(); }, function (err) { b.disabled = false; msg.textContent = S.errText(err); });
    });
    load();
  }

  /* ------------------------------------------------------------ donation settings */
  function orderButtons() { return '<div class="order"><button type="button" data-move="up" aria-label="Move up">&#8593;</button><button type="button" data-move="down" aria-label="Move down">&#8595;</button></div>'; }
  function refreshOrder(tbody) {
    var rows = $$('tr', tbody);
    rows.forEach(function (r, i) { $('[data-move="up"]', r).disabled = i === 0; $('[data-move="down"]', r).disabled = i === rows.length - 1; });
  }
  function orderClick(e) {
    var b = e.target.closest('[data-move]');
    if (!b) return;
    var tr = b.closest('tr'), up = b.getAttribute('data-move') === 'up';
    if (up && tr.previousElementSibling) tr.parentNode.insertBefore(tr, tr.previousElementSibling);
    if (!up && tr.nextElementSibling) tr.parentNode.insertBefore(tr.nextElementSibling, tr);
    refreshOrder(tr.parentNode);
    if (!b.disabled) b.focus();
  }

  function donation(box) {
    put(box, html`
      <section class="panel"><h2>Funds<button type="button" class="btn sm primary" id="s-funds-save" disabled>Save funds</button></h2><div id="s-funds"><p class="empty">Loading…</p></div>
        <p class="small muted" style="padding:10px 14px;">Funds are the choices on the donate page. "Where it is needed most" always stays on.</p></section>
      <section class="panel"><h2>Giving levels<button type="button" class="btn sm primary" id="s-levels-save" disabled>Save levels</button></h2><div id="s-levels"><p class="empty">Loading…</p></div></section>
      <section class="panel"><h2>Hosted checkout link</h2><div class="panel-b">
        <p class="small muted" style="margin-bottom:8px;">The donate page falls back to this Square checkout link if the on-page form cannot load.</p>
        <form id="s-link" class="inline"><input id="s-link-url" name="url" type="url" inputmode="url" placeholder="https://checkout.square.site/merchant/..." aria-label="Hosted checkout link" style="flex:1 1 380px"><button class="btn primary" type="submit">Save link</button></form></div></section>`);
    $('#s-funds').addEventListener('click', orderClick);
    $('#s-levels').addEventListener('click', orderClick);

    function renderFunds(F) {
      var b = $('#s-funds');
      $('#s-funds-save').disabled = F.missing || !F.rows.length;
      if (F.missing) return put(b, html`<p class="empty">The funds table is not set up in the database yet.</p>`);
      if (!F.rows.length) return put(b, html`<p class="empty">No funds yet.</p>`);
      put(b, html`<div class="tbl-wrap" style="border:0"><table class="tbl"><thead><tr><th>Order</th><th>Fund</th><th>Offered on the donate page</th></tr></thead><tbody>${F.rows.map(function (r) {
        return html`<tr data-key="${r.key}"><td>${raw(orderButtons())}</td><td><b>${r.label}</b><span class="sub">${r.key}</span></td><td><input type="checkbox" data-enabled${r.enabled ? raw(' checked') : ''}${F.cols.enabled ? '' : raw(' disabled')}${r.key === 'general' ? raw(' disabled title="Always on"') : ''} aria-label="Offer ${r.label}"></td></tr>`;
      })}</tbody></table></div>`);
      refreshOrder($('tbody', b));
    }
    function renderLevels(L) {
      var b = $('#s-levels');
      $('#s-levels-save').disabled = L.missing || !L.rows.length;
      if (L.missing) return put(b, html`<p class="empty">The giving levels table is not set up in the database yet.</p>`);
      if (!L.rows.length) return put(b, html`<p class="empty">No giving levels yet.</p>`);
      var hasDesc = !!L.cols.description, hasAmt = !!(L.cols.cents || L.cols.dollars);
      put(b, html`<div class="tbl-wrap" style="border:0"><table class="tbl"><thead><tr><th>Order</th><th>Level</th><th>Name</th>${hasAmt ? html`<th>Minimum gift ($)</th>` : ''}${hasDesc ? html`<th>${L.cols.description === 'items' ? 'Thank-you items' : 'Description'}</th>` : ''}<th>Shown</th></tr></thead><tbody>${L.rows.map(function (r) {
        var locked = (L.locked || []).indexOf(r.key) >= 0;
        return html`<tr data-key="${r.key}"><td>${raw(orderButtons())}</td><td class="small muted">${r.key}</td>
          <td><input type="text" data-label maxlength="60" value="${r.label}" aria-label="Name of the ${r.key} level"></td>
          ${hasAmt ? html`<td><input type="number" data-amount min="1" max="250000" step="1" value="${r.amount_dollars}" style="width:100px"${locked ? raw(' readonly title="Fixed: also decides Founders seats"') : ''} aria-label="Minimum gift for the ${r.key} level"></td>` : ''}
          ${hasDesc ? html`<td><textarea data-desc rows="2" maxlength="300" aria-label="Description of the ${r.key} level">${r.description || ''}</textarea></td>` : ''}
          <td><input type="checkbox" data-enabled${r.enabled ? raw(' checked') : ''}${L.cols.enabled ? '' : raw(' disabled')} aria-label="Show the ${r.key} level"></td></tr>`;
      })}</tbody></table></div>`);
      refreshOrder($('tbody', b));
    }
    function load() {
      return S.call('settings.get').then(function (s) {
        s.funds.rows.forEach(function (x) { S.fundLabels[x.key] = x.label; });
        renderFunds(s.funds); renderLevels(s.levels);
        $('#s-link-url').value = s.settings.hosted_checkout_url || '';
        $('#s-link button').disabled = !!s.settings.missing;
        if (s.settings.missing) $('#s-link-url').placeholder = 'The donation settings table is not set up in the database yet.';
      }, function (e) { put($('#s-funds'), html`<p class="empty">${S.errText(e)}</p>`); put($('#s-levels'), html`<p class="empty">${S.errText(e)}</p>`); });
    }
    $('#s-funds-save').addEventListener('click', function () {
      var list = $$('#s-funds tbody tr').map(function (tr) { return { key: tr.getAttribute('data-key'), enabled: $('[data-enabled]', tr).checked }; });
      if (!list.some(function (f) { return f.enabled; })) return S.toast(S.u.ERR.one_fund_needed, true);
      var b = this; b.disabled = true;
      S.call('settings.save_funds', { funds: list }).then(function () { S.toast('Funds saved. The donate page uses them from now on.'); return load(); }, function (e) { S.toast(S.errText(e), true); }).then(function () { b.disabled = false; });
    });
    $('#s-levels-save').addEventListener('click', function () {
      var list = $$('#s-levels tbody tr').map(function (tr) {
        var amt = $('[data-amount]', tr), desc = $('[data-desc]', tr);
        return { key: tr.getAttribute('data-key'), label: $('[data-label]', tr).value, amount_dollars: amt ? Number(amt.value) : null, description: desc ? desc.value : undefined, enabled: $('[data-enabled]', tr).checked };
      });
      if (list.some(function (l) { return !l.label.trim(); })) return S.toast('Every level needs a name.', true);
      var b = this; b.disabled = true;
      S.call('settings.save_levels', { levels: list }).then(function (r) {
        S.toast('Giving levels saved.' + ((r.notes || []).indexOf('founder_amount_locked') >= 0 ? ' The Founders amount was not changed; it also decides Founders seats.' : '')); return load();
      }, function (e) { S.toast(S.errText(e), true); }).then(function () { b.disabled = false; });
    });
    $('#s-link').addEventListener('submit', function (e) {
      e.preventDefault();
      var url = $('#s-link-url').value.trim();
      if (!/^https:\/\//.test(url)) return S.toast(S.u.ERR.bad_url, true);
      S.call('settings.save_link', { url: url }).then(function () { S.toast('Checkout link saved.'); }, function (err) { S.toast(S.errText(err), true); });
    });
    load();
  }

  /* ------------------------------------------------------------ Square history */
  function square(box) {
    put(box, html`
      <section class="panel"><h2>Square history</h2><div class="panel-b">
        <p class="small muted">Reads past payments from Square, page by page, and adds the ones the database does not have yet. It only reads from Square. It sends no email, never changes a payment, and gives out no Founders seats. It is safe to run more than once. Start with the check: it counts what would be added and saves nothing.</p>
        <form class="inline" id="sq-form" style="margin-top:10px;"><label class="f">From<input type="date" name="since" value="2020-01-01"></label><label class="f">To<input type="date" name="until"></label>
          <button class="btn primary" type="submit" data-mode="check" style="align-self:flex-end">Check (saves nothing)</button><button class="btn" type="submit" data-mode="import" style="align-self:flex-end">Import now</button></form>
        <p class="small" id="sq-msg" role="status" aria-live="polite" style="margin-top:10px;"></p><pre class="out" id="sq-out" hidden></pre></div></section>
      <section class="panel"><h2>Founders seats from past giving</h2><div class="panel-b">
        <p class="small muted">Importing never hands out a Founders seat. This shows who would qualify from imported gifts (a one-time gift at the founder minimum, or monthly gifts on one subscription that add up to it). Assigning is a separate step that only runs after you confirm.</p>
        <div class="row"><button class="btn primary" type="button" id="fs-preview">Show who would qualify</button></div><pre class="out" id="fs-out" hidden></pre>
        <label class="check" id="fs-confirm-wrap" hidden style="margin-top:12px;"><input type="checkbox" id="fs-confirm"><span>I have checked this list with David or Brandon and want these seats assigned now, oldest gift first.</span></label>
        <div class="row"><button class="btn" type="button" id="fs-assign" hidden disabled>Assign these seats</button></div></div></section>`);
    var sqMsg = $('#sq-msg'), sqOut = $('#sq-out');
    $('#sq-form').elements.namedItem('until').value = u.laToday();
    function sqLine(c) {
      return 'Payments read: ' + c.scanned + '\nNot completed (skipped): ' + c.not_completed + '\nAlready in the database: ' + c.already_in_database +
        '\nNew gifts ' + (c.inserted ? 'added: ' + c.inserted : 'that would be added: ' + c.to_insert) + '\n  of those, with no email on file: ' + c.no_email +
        '\nRefund totals updated: ' + c.refund_updates + '\nNew donors ' + (c.inserted ? 'created' : 'to create') + ': ' + c.donors_created +
        '\nMonthly subscriptions seen: ' + c.subscriptions_seen + ', gifts linked to a subscription: ' + c.linked_to_subscription;
    }
    function run(write, since, until) {
      var total = null;
      function step(state) {
        return S.post('/api/admin-square-sync', { action: 'import', dry_run: !write, since: since || undefined, until: until || undefined, state: state }).then(function (j) {
          total = total ? Object.keys(j.counts).reduce(function (o, k) { o[k] = (total[k] || 0) + j.counts[k]; return o; }, {}) : j.counts;
          sqMsg.textContent = 'Working… phase: ' + j.state.phase + ', payments read so far: ' + total.scanned;
          return j.done ? { total: total, env: j.environment } : step(j.state);
        });
      }
      return step(undefined);
    }
    $('#sq-form').addEventListener('submit', function (e) {
      e.preventDefault();
      var write = (e.submitter && e.submitter.getAttribute('data-mode')) === 'import', f = e.target;
      if (write && !window.confirm('Add the missing Square payments to the database now? Nothing is sent to anyone and nothing changes in Square.')) return;
      sqOut.hidden = true;
      run(write, f.elements.since.value, f.elements.until.value).then(function (r) {
        sqMsg.textContent = (write ? 'Imported' : 'Checked') + ' (Square ' + r.env + '). ' + (write ? 'These gifts carry no receipt and no Founders seat.' : 'Nothing was saved. Run "Import now" to save these.');
        sqOut.textContent = sqLine(r.total); sqOut.hidden = false;
      }, function (err) { sqMsg.textContent = S.errText(err); });
    });
    var fsOut = $('#fs-out');
    $('#fs-preview').addEventListener('click', function () {
      S.post('/api/admin-square-sync', { action: 'founders.preview' }).then(function (j) {
        var lines = ['Founder minimum ' + u.money(j.minimum_cents) + '. Seats taken ' + j.seats_taken + ' of ' + j.seats_total + ' (' + j.seats_open + ' open). Imported gifts: ' + j.imported_gifts + '.',
          j.candidates.length ? 'Would qualify (oldest first):' : 'No imported gift qualifies for a seat.'];
        j.candidates.slice(0, 60).forEach(function (c) { lines.push('  ' + u.day(c.paid_at) + '  ' + u.money(c.amount_cents) + (c.frequency === 'monthly' ? ' (monthly total reached)' : '') + '  ' + (c.email || 'no email')); });
        fsOut.textContent = lines.join('\n'); fsOut.hidden = false;
        $('#fs-confirm-wrap').hidden = !j.candidates.length; $('#fs-assign').hidden = !j.candidates.length;
      }, function (err) { sqMsg.textContent = S.errText(err); });
    });
    $('#fs-confirm').addEventListener('change', function (e) { $('#fs-assign').disabled = !e.target.checked; });
    $('#fs-assign').addEventListener('click', function () {
      if (!$('#fs-confirm').checked || !window.confirm('Assign Founders seats now? Seat numbers cannot be reused.')) return;
      S.post('/api/admin-square-sync', { action: 'founders.assign', confirm: true }).then(function (j) {
        fsOut.textContent = 'Seats assigned: ' + j.assigned + ' of ' + j.considered + ' considered.'; $('#fs-assign').disabled = true; $('#fs-confirm').checked = false; S.refreshBadges();
      }, function (err) { sqMsg.textContent = S.errText(err); });
    });
  }
})();
