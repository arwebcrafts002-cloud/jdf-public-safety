/* ============================================================
   JDF STAFF APP: Donations. One table of every gift with sort, filters, totals and CSV; click a row for the donor's
   profile. Sub-tabs: Founders seats to review, and Year-end statements.
   Registered into js/staff-app.js. Talks to /api/admin-tools (donations.list, founders.*, statements.run).
   ============================================================ */
(function () {
  'use strict';
  if (typeof window === 'undefined' || !window.JDFStaff) return;
  var S = window.JDFStaff, u = S.u, html = u.html, raw = u.raw, put = u.put, $ = u.$, $$ = u.$$, enc = u.enc;
  var TABS = [['', 'All gifts'], ['founders', 'Founders seats'], ['statements', 'Year-end statements']];
  var KEYS = ['from', 'to', 'fund', 'frequency', 'status', 'source', 'method', 'q'];
  var METHODS = [['', 'Any method'], ['card', 'Card'], ['applepay', 'Apple Pay'], ['googlepay', 'Google Pay'], ['wallet', 'Digital wallet (type not recorded)'], ['cashapp', 'Cash App Pay'], ['ach', 'Bank transfer'], ['none', 'Not recorded']];
  var STATUS = [['all', 'Any status'], ['counted', 'Counted (completed)'], ['refunded', 'Refunded (any part)'], ['failed', 'Failed'], ['pending', 'Pending'], ['canceled', 'Canceled']];
  var QUICK = [['month', 'This month'], ['last-month', 'Last month'], ['year', 'This year'], ['all', 'All time']];

  S.register('donations', function (ctx) {
    var el = ctx.el;
    if (ctx.sub === 'founders' || ctx.sub === 'statements') {
      put(el, html`<div class="head"><div><h1>Donations</h1></div></div>${u.tabsBar('donations', TABS, ctx.sub)}<div id="tab-body"></div>`);
      var fn = S.tabFn('donations', ctx.sub);
      if (fn) fn($('#tab-body'), ctx);
      return;
    }
    var q = ctx.q, pg = u.readPage(q);
    var st = { page: pg.page, size: pg.size, sort: q.sort || 'paid_at', dir: q.dir || 'desc' };
    KEYS.forEach(function (k) { st[k] = q[k] || ''; });
    if (!st.status) st.status = 'all';
    var seq = 0;

    put(el, html`
      <div class="head"><div><h1>Donations</h1><p class="sub" id="dn-total">Every gift, newest first</p></div>
        <div class="actions"><button type="button" class="btn" id="dn-csv">Download CSV</button></div></div>
      ${u.tabsBar('donations', TABS, '')}
      <div class="stats" id="dn-totals" style="margin-bottom:14px;"></div>
      <form class="toolbar" id="dn-filters" autocomplete="off" role="search">
        <label class="f grow">Search<input type="search" name="q" placeholder="Donor name, email or dedication" value="${st.q}"></label>
        <label class="f">From<input type="date" name="from" value="${st.from}"></label>
        <label class="f">To<input type="date" name="to" value="${st.to}"></label>
        <div class="quick" role="group" aria-label="Quick dates">${QUICK.map(function (r) { return html`<button type="button" class="btn" data-range="${r[0]}">${r[1]}</button>`; })}</div>
        <label class="f">Fund<select name="fund" id="dn-fund"><option value="">Any fund</option></select></label>
        <label class="f">Type<select name="frequency"><option value="">One-time and monthly</option><option value="once"${st.frequency === 'once' ? raw(' selected') : ''}>One-time</option><option value="monthly"${st.frequency === 'monthly' ? raw(' selected') : ''}>Monthly</option></select></label>
        <label class="f">Status<select name="status">${STATUS.map(function (o) { return html`<option value="${o[0]}"${o[0] === st.status ? raw(' selected') : ''}>${o[1]}</option>`; })}</select></label>
        <label class="f">Paid with<select name="method">${METHODS.map(function (o) { return html`<option value="${o[0]}"${o[0] === st.method ? raw(' selected') : ''}>${o[1]}</option>`; })}</select></label>
        <label class="f">Source<select name="source" id="dn-source"><option value="">Any source</option></select></label>
      </form>
      <div class="tbl-wrap"><table class="tbl"><thead id="dn-head"></thead><tbody id="dn-rows"></tbody></table></div>
      <div id="dn-pager"></div>
      <details class="panel" style="margin-top:14px;" id="dn-funds-d"><summary class="panel-h" style="cursor:pointer;border:0">Totals by fund</summary>
        <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Fund</th><th class="num">Gifts</th><th class="num">Gross</th><th class="num">Refunded</th><th class="num">Net</th></tr></thead><tbody id="dn-funds"></tbody></table></div></details>
      <p class="small muted" id="dn-note" style="margin-top:10px;">Totals count completed payments only and subtract refunds. Dates are Los Angeles time.</p>`);

    var form = $('#dn-filters'), head = $('#dn-head'), body = $('#dn-rows'), optsDone = false;
    function head_() {
      put(head, html`<tr>${u.th('Date', 'paid_at', st, '')}${u.th('Donor', 'donor', st, '')}${u.th('Fund', 'fund', st, 'hide-sm')}${u.th('Amount', 'amount', st, 'num')}${u.th('Paid with', 'method', st, 'hide-sm')}${u.th('Type', 'frequency', st, 'hide-sm')}${u.th('Status', 'status', st, 'hide-sm')}${u.th('Source', 'source', st, 'hide-sm')}</tr>`);
    }
    function markQuick() {
      var today = u.laToday();
      $$('[data-range]', form).forEach(function (b) {
        var r = u.rangeFor(b.getAttribute('data-range'), today), on = r.from === (st.from || '') && r.to === (st.to || '');
        if (on) b.setAttribute('aria-pressed', 'true'); else b.removeAttribute('aria-pressed');
        b.style.borderColor = on ? 'var(--gold)' : '';
      });
    }
    function params() {
      var o = {};
      KEYS.forEach(function (k) { if (st[k] && st[k] !== 'all') o[k] = st[k]; });
      if (st.status === 'all') o.status = 'all';
      o.sort = st.sort; o.dir = st.dir;
      return o;
    }
    function hash(push) {
      var plain = st.sort === 'paid_at' && st.dir === 'desc';
      u.syncHash('donations', '', Object.assign({}, params(), { status: st.status === 'all' ? '' : st.status, sort: plain ? '' : st.sort, dir: plain ? '' : st.dir }, u.pageHash(st)), push);
    }
    // push: a new page is a history entry. Sorting, filters and totals run on the server over every gift.
    function load(push) {
      var mine = ++seq;
      hash(push);
      head_(); markQuick();
      put(body, u.skeleton(8, 8));
      S.call('donations.list', Object.assign(params(), { limit: st.size, offset: st.page * st.size })).then(function (r) {
        if (mine !== seq) return;
        if (u.settlePage(st, r)) hash(false);
        var t = r.totals;
        put($('#dn-totals'), [['Gifts counted', t.count.toLocaleString('en-US'), ''], ['Gross', u.money(t.gross_cents), ''], ['Refunded', u.money(t.refunded_cents), ''], ['Net', u.money(t.net_cents), '']]
          .map(function (x) { return html`<div class="stat"><div class="k">${x[0]}</div><div class="v">${x[1]}</div></div>`; }));
        if (!optsDone) {
          optsDone = true;
          put($('#dn-fund'), html`<option value="">Any fund</option>${r.funds.map(function (f) { return html`<option value="${f}"${f === st.fund ? raw(' selected') : ''}>${f === '(not recorded)' ? 'Not recorded' : S.fundName(f)}</option>`; })}`);
          put($('#dn-source'), html`<option value="">Any source</option>${r.sources.map(function (s) { return html`<option value="${s}"${s === st.source ? raw(' selected') : ''}>${s === '(none)' ? 'Not recorded' : s}</option>`; })}`);
        }
        put($('#dn-funds'), t.by_fund.length ? t.by_fund.map(function (b) {
          return html`<tr><td><b>${b.fund === '(not recorded)' ? 'Not recorded' : S.fundName(b.fund)}</b></td><td class="num">${b.count}</td><td class="num">${u.money(b.gross_cents)}</td><td class="num">${u.money(b.refunded_cents)}</td><td class="num"><b>${u.money(b.net_cents)}</b></td></tr>`;
        }) : html`<tr><td colspan="5" class="empty">No completed gifts match.</td></tr>`);
        put(body, r.rows.length ? r.rows.map(function (d) {
          var notes = [d.tier ? 'level: ' + d.tier : '', d.founder_number ? 'Founders seat No. ' + d.founder_number : '', d.dedication, d.receipt_sent ? 'receipt sent' : ''].filter(Boolean).join(' · ');
          var status = d.counted ? (d.refunded_cents ? u.pill(d.refunded_cents >= d.amount_cents ? 'Refunded' : 'Part refunded', 'wait') : u.pill('Completed', 'ok')) : u.pill(d.status || 'unknown', 'bad');
          return html`<tr${d.donor_email ? raw(' data-href="#people/' + enc(d.donor_email).replace(/"/g, '') + '"') : ''}><td class="nowrap">${u.when(d.paid_at)}</td>
            <td class="who-cell">${u.personLink(d.donor_email, d.donor_name || d.donor_email || 'No name')}${d.is_anonymous ? html` ${u.pill('anonymous', 'muted')}` : ''}<span class="sub">${d.donor_name ? d.donor_email : ''}${notes ? (d.donor_name ? ' · ' : '') + notes : ''}</span></td>
            <td class="hide-sm">${S.fundName(d.fund)}</td><td class="num"><b>${u.money(d.amount_cents)}</b>${d.refunded_cents ? html`<span class="sub">refunded ${u.money(d.refunded_cents)}</span>` : ''}${d.fee_covered ? html`<span class="sub">${d.fee_note}</span>` : ''}</td>
            <td class="hide-sm">${d.payment_label || html`<span class="muted">Not recorded</span>`}</td>
            <td class="hide-sm">${d.frequency === 'monthly' ? 'Monthly' : 'One-time'}</td><td class="hide-sm">${status}</td><td class="hide-sm">${d.source || html`<span class="muted">None</span>`}</td></tr>`;
        }) : html`<tr><td colspan="8" class="empty">No gifts match these filters.</td></tr>`);
        $('#dn-total').textContent = r.total.toLocaleString('en-US') + (r.total === 1 ? ' gift' : ' gifts') + ' match';
        var note = 'Totals count completed payments only and subtract refunds. Dates are Los Angeles time.';
        if ((r.missing_columns || []).indexOf('fund') >= 0) note += ' Gifts do not record a fund yet, so every gift shows as "Not recorded" until the donation database update is applied.';
        $('#dn-note').textContent = note;
        u.showPager($('#dn-pager'), st, r.total, 'Donation pages');
      }, function (e) { if (mine === seq) { put(body, html`<tr><td colspan="8" class="empty">${S.errText(e)}</td></tr>`); put($('#dn-totals'), ''); put($('#dn-pager'), ''); } });
    }
    function apply() { st.page = 0; var f = u.readForm(form); KEYS.forEach(function (k) { if (f[k] !== undefined) st[k] = f[k]; }); load(); }

    form.addEventListener('submit', function (e) { e.preventDefault(); apply(); });
    form.addEventListener('input', u.debounce(function (e) { if (e.target.type === 'search') apply(); }, 350));
    form.addEventListener('change', function (e) { if (e.target.type !== 'search') apply(); });
    $$('[data-range]', form).forEach(function (b) {
      b.addEventListener('click', function () { var r = u.rangeFor(b.getAttribute('data-range'), u.laToday()); form.elements.namedItem('from').value = r.from; form.elements.namedItem('to').value = r.to; apply(); });
    });
    // The CSV holds every gift that matches the filters, not just this page.
    $('#dn-csv').addEventListener('click', function () { S.downloadCsv(function () { return S.call('donations.list', Object.assign(params(), { format: 'csv' }), true); }); });
    u.bindSort(head, st, { paid_at: 'desc', amount: 'desc', donor: 'asc', fund: 'asc', frequency: 'asc', status: 'asc', source: 'asc', method: 'asc' }, load);
    u.bindPager($('#dn-pager'), st, load);
    body.addEventListener('click', function (e) { if (e.target.closest('a')) return; var tr = e.target.closest('tr[data-href]'); if (tr) location.hash = tr.getAttribute('data-href'); });
    S.ensureFunds().then(load);
  });

  /* ------------------------------------------------------------ Founders seats to review */
  S.registerTab('donations', 'founders', function (box, ctx) {
    var q = (ctx && ctx.q) || {}, pg = u.readPage(q), seq = 0;
    var st = { page: pg.page, size: pg.size, sort: q.sort || 'seat', dir: q.dir || (q.sort ? 'desc' : 'asc') };
    put(box, html`<div class="panel"><h2>Founders seats to review <span class="small muted" style="font-weight:400" id="fs-total"></span></h2>
      <p class="small muted" style="padding:10px 14px 0;">A refund does not free a Founders seat on its own. These seats belong to gifts that were fully refunded. Release one only when you have decided it should go back to the open pool.</p>
      <div class="tbl-wrap" style="border:0"><table class="tbl"><thead id="fs-head"></thead><tbody id="fs-rows"></tbody></table></div><div id="fs-pager"></div></div>`);
    var body = $('#fs-rows'), head = $('#fs-head');
    function hash(push) {
      var plain = st.sort === 'seat' && st.dir === 'asc';
      u.syncHash('donations', 'founders', Object.assign({ sort: plain ? '' : st.sort, dir: plain ? '' : st.dir }, u.pageHash(st)), push);
    }
    // Sorted and paged on the server over every seat waiting for review.
    function load(push) {
      var mine = ++seq;
      hash(push);
      put(head, html`<tr>${u.th('Seat', 'seat', st, '')}${u.th('Donor', 'donor', st, '')}${u.th('Amount', 'amount', st, 'num')}${u.th('Refunded on', 'refunded_at', st, '')}<th></th></tr>`);
      put(body, u.skeleton(3, 5));
      S.call('founders.review', { sort: st.sort, dir: st.dir, limit: st.size, offset: st.page * st.size }).then(function (r) {
        if (mine !== seq) return;
        if (u.settlePage(st, r)) hash(false);
        var total = typeof r.total === 'number' ? r.total : r.seats.length;
        $('#fs-total').textContent = total + (total === 1 ? ' seat' : ' seats');
        u.showPager($('#fs-pager'), st, total, 'Founders seat pages');
        put(body, r.seats.length ? r.seats.map(function (x) {
          return html`<tr><td><b>No. ${x.founder_number}</b></td><td class="who-cell">${u.personLink(x.donor_email, x.donor_name || x.donor_email)}<span class="sub">${x.donor_name ? x.donor_email : ''}</span></td>
            <td class="num">${u.money(x.amount_cents)}<span class="sub">refunded ${u.money(x.refunded_cents)}</span></td><td>${x.refunded_at ? u.day(x.refunded_at) : html`<span class="muted">Not recorded</span>`}</td>
            <td data-seat-act="${x.donation_id}" data-seat-no="${x.founder_number}"><button type="button" class="btn sm" data-seat-ask="${x.donation_id}">Release this seat</button></td></tr>`;
        }) : html`<tr><td colspan="5" class="empty">No Founders seats are waiting for review.</td></tr>`);
      }, function (e) { if (mine === seq) { put(body, html`<tr><td colspan="5" class="empty">${S.errText(e)}</td></tr>`); put($('#fs-pager'), ''); } });
    }
    u.bindSort(head, st, { seat: 'asc', donor: 'asc', amount: 'desc', refunded_at: 'desc' }, load);
    u.bindPager($('#fs-pager'), st, load);
    body.addEventListener('click', function (e) {
      var cell = e.target.closest('[data-seat-act]');
      if (!cell) return;
      var id = cell.getAttribute('data-seat-act'), seat = cell.getAttribute('data-seat-no'), b = e.target.closest('button');
      if (!b) return;
      if (b.hasAttribute('data-seat-ask')) put(cell, html`<span class="small">Release seat No. ${seat} back to the open pool?</span> <button type="button" class="btn sm primary" data-seat-yes="${id}">Yes, release it</button> <button type="button" class="link" data-seat-no-btn="${id}">Keep it</button>`);
      else if (b.hasAttribute('data-seat-no-btn')) put(cell, html`<button type="button" class="btn sm" data-seat-ask="${id}">Release this seat</button>`);
      else if (b.hasAttribute('data-seat-yes')) {
        b.disabled = true;
        S.call('founders.release', { donation_id: id, confirm: true }).then(function () { S.toast('Seat No. ' + seat + ' is open again.'); S.refreshBadges(); load(); },
          function (err) { S.toast(S.errText(err), true); b.disabled = false; });
      }
    });
    load();
  });

  /* ------------------------------------------------------------ Year-end statements */
  S.registerTab('donations', 'statements', function (box) {
    put(box, html`<div class="panel"><h2>Year-end giving statements</h2><div class="panel-b">
      <p class="small muted">Each donor with a completed gift in the year gets one statement by email. Check first: it counts the donors and sends nothing. Donors who already got theirs are skipped if you send again.</p>
      <form id="st-form" class="inline" style="margin-top:10px;"><label class="f">Year<input type="number" id="st-year" min="2000" max="2100" step="1" inputmode="numeric" required style="width:104px"></label><button class="btn primary" type="submit" style="align-self:flex-end">Check (sends nothing)</button></form>
      <p id="st-result" class="small" role="status" aria-live="polite" style="margin-top:10px;"></p>
      <form id="st-send" class="inline" hidden><label class="f">Type the number of donors to confirm<input type="text" id="st-confirm" inputmode="numeric" autocomplete="off" style="width:130px"></label><button class="btn primary" type="submit" id="st-go" disabled style="align-self:flex-end">Send statements</button></form>
      <p id="st-progress" class="small muted" role="status" aria-live="polite"></p></div></div>`);
    var form = $('#st-form'), year = $('#st-year'), out = $('#st-result'), send = $('#st-send'), confirmBox = $('#st-confirm'), go = $('#st-go'), prog = $('#st-progress');
    var found = null, running = false;
    year.value = new Date().getFullYear() - 1;
    function reset() { found = null; send.hidden = true; confirmBox.value = ''; go.disabled = true; }
    year.addEventListener('input', function () { reset(); out.textContent = ''; prog.textContent = ''; });
    form.addEventListener('submit', function (e) {
      e.preventDefault(); reset(); prog.textContent = ''; out.textContent = 'Checking…';
      S.call('statements.run', { year: Number(year.value), mode: 'dry' }).then(function (r) {
        found = { year: r.year, donors: r.donors };
        if (!r.donors) { out.textContent = 'No donors have a completed gift with an email address in ' + r.year + '. Nothing to send.'; return; }
        out.textContent = r.donors + (r.donors === 1 ? ' donor' : ' donors') + ' would get a statement for ' + r.year + '. Nothing has been sent.' + (r.email_configured ? '' : ' Email is not set up on the server yet.');
        send.hidden = false;
      }, function (err) { out.textContent = ''; S.toast(S.errText(err), true); });
    });
    confirmBox.addEventListener('input', function () { go.disabled = running || !found || confirmBox.value.trim() !== String(found.donors); });
    send.addEventListener('submit', function (e) {
      e.preventDefault();
      if (!found || running || confirmBox.value.trim() !== String(found.donors)) return;
      running = true; go.disabled = true; year.disabled = true;
      var totals = { sent: 0, failed: 0 };
      function step(offset) {
        S.call('statements.run', { year: found.year, mode: 'send', confirm_count: Number(confirmBox.value.trim()), offset: offset }).then(function (r) {
          totals.sent += r.sent; totals.failed += r.failed;
          if (!r.done) { prog.textContent = 'Sent ' + totals.sent + ' of ' + r.total + '. Working…'; return step(r.next); }
          prog.textContent = 'Finished. ' + totals.sent + ' sent' + (totals.failed ? ', ' + totals.failed + ' failed. Press Send again to retry the failed ones; donors who already got theirs are skipped.' : '.');
          running = false; year.disabled = false; go.disabled = !totals.failed;
        }, function (err) {
          prog.textContent = 'Stopped after ' + totals.sent + ' sent. ' + S.errText(err) + ' Press Send again to continue; donors who already got theirs are skipped.';
          running = false; year.disabled = false; go.disabled = false;
        });
      }
      step(0);
    });
  });
})();
