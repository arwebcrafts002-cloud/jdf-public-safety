/* ============================================================
   JDF STAFF APP: People. One list for everyone (members, donors, subscribers, class attendees, people who
   wrote in) and a profile page for each person: contact, tags, notes, giving, monthly plan, classes, messages,
   and every email we sent them with the exact message one click away.
   Registered into js/staff-app.js. Talks to /api/admin-people.
   ============================================================ */
(function () {
  'use strict';
  if (typeof window === 'undefined' || !window.JDFStaff) return;
  var S = window.JDFStaff, u = S.u, html = u.html, raw = u.raw, put = u.put, $ = u.$, $$ = u.$$, enc = u.enc;
  var RECENT = 10;   // a profile shows the 10 most recent gifts and emails, then "Show all" pages through the rest

  var STATUS_OPTIONS = [['', 'Any member status'], ['approved', 'Approved'], ['pending', 'Waiting for approval'], ['blocked', 'Blocked'], ['none', 'No account']];
  var KEYS = ['q', 'tag', 'status', 'fund', 'amount_min', 'amount_max', 'from', 'to', 'first_from', 'sort', 'dir'];

  function statusPill(s) {
    if (!s) return html`<span class="muted">No account</span>`;
    return u.pill(s === 'pending' ? 'Waiting' : s.charAt(0).toUpperCase() + s.slice(1), s === 'approved' ? 'ok' : s === 'blocked' ? 'bad' : 'wait');
  }
  function tagPills(p, max) {
    var all = (p.tags || []).map(function (t) { return [t + (t === 'Founders Club' && p.founder_number ? ' #' + p.founder_number : ''), u.tagKind(t)]; })
      .concat((p.staff_tags || []).map(function (t) { return [t, 'muted']; }));
    if (!all.length) return html`<span class="muted">None</span>`;
    var shown = max ? all.slice(0, max) : all;
    return html`<div class="tags">${shown.map(function (t) { return u.pill(t[0], t[1]); })}${max && all.length > max ? html`<span class="pill muted" title="${all.slice(max).map(function (t) { return t[0]; }).join(', ')}">+${all.length - max}</span>` : ''}</div>`;
  }

  /* ------------------------------------------------------------ the list */
  S.register('people', function (ctx) {
    if (ctx.sub) return profile(ctx);
    var el = ctx.el, q = ctx.q, pg = u.readPage(q);
    var st = { page: pg.page, size: pg.size, sort: q.sort || '', dir: q.dir || 'desc' };
    KEYS.forEach(function (k) { if (k !== 'sort' && k !== 'dir') st[k] = q[k] || ''; });
    var totalRows = 0, tagsFilled = false, seq = 0;

    put(el, html`
      <div class="head"><div><h1>People</h1><p class="sub" id="pp-total">Members, donors, subscribers, class attendees and people who wrote in</p></div>
        <div class="actions"><button type="button" class="btn" id="pp-csv">Download CSV</button></div></div>
      <form class="toolbar" id="pp-filters" autocomplete="off" role="search">
        <label class="f grow">Search<input type="search" name="q" placeholder="Name, email, phone or tag" value="${st.q}"></label>
        <label class="f">Tag<select name="tag" id="pp-tag"><option value="">Any tag</option>${st.tag ? html`<option selected>${st.tag}</option>` : ''}</select></label>
        <label class="f">Member status<select name="status">${STATUS_OPTIONS.map(function (o) { return html`<option value="${o[0]}"${o[0] === st.status ? raw(' selected') : ''}>${o[1]}</option>`; })}</select></label>
        <label class="f">Fund<select name="fund" id="pp-fund"><option value="">Any fund</option></select></label>
        <label class="f">Gave at least ($)<input type="number" name="amount_min" min="0" step="1" inputmode="numeric" style="width:104px" value="${st.amount_min}"></label>
        <label class="f">Gave at most ($)<input type="number" name="amount_max" min="0" step="1" inputmode="numeric" style="width:104px" value="${st.amount_max}"></label>
        <label class="f">Gift date from<input type="date" name="from" value="${st.from}"></label>
        <label class="f">to<input type="date" name="to" value="${st.to}"></label>
        <button type="button" class="link" id="pp-clear" style="align-self:center">Clear</button>
      </form>
      <div class="tbl-wrap"><table class="tbl" id="pp-table"><thead id="pp-head"></thead><tbody id="pp-rows"></tbody></table></div>
      <div id="pp-pager"></div>`);

    var form = $('#pp-filters'), head = $('#pp-head'), body = $('#pp-rows');

    function head_(ranged) {
      put(head, html`<tr>${u.th('Name', 'name', st, '')}${u.th('Email', 'email', st, 'hide-sm')}${u.th('Tags', 'tags', st, 'hide-sm')}${u.th(ranged ? 'Given in range' : 'Lifetime giving', ranged ? 'range' : 'lifetime', st, 'num')}${u.th('Last gift', 'last_gift', st, 'hide-sm')}${u.th('Member status', 'status', st, '')}</tr>`);
    }
    function apply(resetPage) {
      if (resetPage !== false) st.page = 0;
      var f = u.readForm(form);
      KEYS.forEach(function (k) { if (f[k] !== undefined) st[k] = f[k]; });
      load();
    }
    function hash(push) { u.syncHash('people', '', Object.assign({}, u.buildFilters(st), { tag: st.tag }, { tags: undefined }, u.pageHash(st)), push); }
    // push: a new page (Previous, Next, rows per page) is a history entry; filters and sorting are not.
    function load(push) {
      var mine = ++seq;
      var filters = u.buildFilters(st);
      hash(push);
      head_(!!(st.from || st.to || st.fund));
      put(body, u.skeleton(8, 6));
      // Sorting, filters and search run on the server over every person; only this page comes back.
      S.people('list', Object.assign({}, filters, { limit: st.size, offset: st.page * st.size })).then(function (j) {
        if (mine !== seq) return;
        if (u.settlePage(st, j)) hash(false);
        totalRows = j.total;
        fillTags(j);
        head_(j.ranged);
        put(body, j.rows.length ? j.rows.map(function (p) {
          var given = p.range_cents !== undefined ? p.range_cents : p.lifetime_cents;
          return html`<tr data-href="#people/${enc(p.email)}"><td class="who-cell"><a href="#people/${enc(p.email)}">${p.name || p.email}</a>${p.name ? html`<span class="sub only-sm">${p.email}</span>` : ''}</td>
            <td class="hide-sm">${p.email}</td><td class="hide-sm">${tagPills(p, 3)}</td><td class="num">${given ? u.money(given) : html`<span class="muted">$0.00</span>`}${p.active_monthly_cents ? html`<span class="sub">${u.money(p.active_monthly_cents)} a month</span>` : ''}</td>
            <td class="hide-sm nowrap">${p.last_gift_at ? u.day(p.last_gift_at) : html`<span class="muted">None</span>`}</td><td>${statusPill(p.member_status)}</td></tr>`;
        }) : html`<tr><td colspan="6" class="empty">No one matches these filters.</td></tr>`);
        $('#pp-total').textContent = j.total.toLocaleString('en-US') + (j.total === 1 ? ' person' : ' people') + ' · ' + u.money0(j.ranged ? j.totals.range_cents : j.totals.lifetime_cents) + (j.ranged ? ' given in range' : ' given in all') +
          (j.totals.monthly_cents ? ' · ' + u.money0(j.totals.monthly_cents) + ' a month recurring' : '') + (st.first_from ? ' · first gift since ' + u.day(st.first_from + 'T12:00:00Z') : '');
        u.showPager($('#pp-pager'), st, j.total, 'People pages');
      }, function (e) { if (mine === seq) { put(body, html`<tr><td colspan="6" class="empty">${S.errText(e)}</td></tr>`); put($('#pp-pager'), ''); } });
    }
    function fillTags(j) {
      if (tagsFilled) return;
      tagsFilled = true;
      var opts = (j.all_tags || []).concat(['Member: approved', 'Member: pending', 'Member: blocked'], j.staff_tags || []);
      opts = opts.filter(function (v, i) { return opts.indexOf(v) === i; });
      if (st.tag && opts.indexOf(st.tag) < 0) opts.push(st.tag);
      put($('#pp-tag'), html`<option value="">Any tag</option>${opts.map(function (t) { return html`<option${t === st.tag ? raw(' selected') : ''}>${t}</option>`; })}`);
    }
    S.ensureFunds().then(function (rows) {
      put($('#pp-fund'), html`<option value="">Any fund</option>${rows.map(function (f) { return html`<option value="${f.key}"${f.key === st.fund ? raw(' selected') : ''}>${f.label}</option>`; })}`);
    });

    form.addEventListener('submit', function (e) { e.preventDefault(); apply(); });
    form.addEventListener('input', u.debounce(function (e) { if (e.target.type === 'search' || e.target.type === 'number') apply(); }, 350));
    form.addEventListener('change', function (e) { if (e.target.type !== 'search' && e.target.type !== 'number') apply(); });
    $('#pp-clear').addEventListener('click', function () { form.reset(); KEYS.forEach(function (k) { st[k] = ''; }); st.sort = ''; st.dir = 'desc'; $$('select', form).forEach(function (s) { s.value = ''; }); apply(); });
    // The CSV holds everyone who matches the filters, not just this page.
    $('#pp-csv').addEventListener('click', function () { S.downloadCsv(function () { return S.people('list', Object.assign({}, u.buildFilters(st), { format: 'csv' }), true); }); });
    u.bindSort(head, st, { name: 'asc', email: 'asc', tags: 'asc', status: 'asc', lifetime: 'desc', range: 'desc', last_gift: 'desc' }, load);
    u.bindPager($('#pp-pager'), st, load);
    body.addEventListener('click', function (e) { if (e.target.closest('a')) return; var tr = e.target.closest('tr[data-href]'); if (tr) location.hash = tr.getAttribute('data-href'); });
    if (!st.sort) { st.sort = 'lifetime'; st.dir = 'desc'; }
    load();
  });

  /* ------------------------------------------------------------ one person */
  function profile(ctx) {
    // The listeners below go on a wrapper made for this visit, not on the shared #view: otherwise a profile
    // opened earlier would still answer clicks (remove a tag, block, merge) on the person shown now.
    put(ctx.el, html`<div class="pf"></div>`);
    var el = $('.pf', ctx.el), email = ctx.sub, cur = null, q = ctx.q || {}, gifts = [], emSeq = 0;
    // Gifts and emails: the 10 most recent, or (after "Show all") every one, a page at a time. Kept in the address bar.
    var gs = Object.assign({ all: q.gifts === 'all' }, u.readPage(q, 'g')), es = Object.assign({ all: q.emails === 'all' }, u.readPage(q, 'e'));
    function hash() {
      u.syncHash('people', email, Object.assign({ gifts: gs.all ? 'all' : '', emails: es.all ? 'all' : '' }, gs.all ? u.pageHash(gs, 'g') : {}, es.all ? u.pageHash(es, 'e') : {}));
    }
    put(el, html`<a class="crumb" href="#people">&larr; People</a><div class="head"><div><h1>${email}</h1></div></div><div class="panel"><div class="panel-b"><span class="skel" style="width:50%"></span><br><br><span class="skel" style="width:70%"></span></div></div>`);

    function load(keepScroll) {
      var y = window.scrollY;
      return S.people('get', { email: email }).then(function (j) {
        cur = j; email = j.person.email; gifts = j.gifts || [];
        draw(j);
        drawGifts();
        hash();
        if (keepScroll) window.scrollTo({ top: y });
        loadEmails();
      }, function (e) {
        put(el, html`<a class="crumb" href="#people">&larr; People</a><div class="head"><h1>${email}</h1></div><p class="empty">${e.code === 'not_found' ? 'No one with that email address.' : S.errText(e)}</p>`);
      });
    }

    function draw(j) {
      var p = j.person;
      var staffTags = (p.staff_tags || []).map(function (t) {
        return html`<span class="pill muted">${t}<button type="button" data-tag-del="${t}" aria-label="Remove tag ${t}">&times;</button></span>`;
      });
      var subs = j.subscriptions.map(function (s) {
        var active = String(s.status).toLowerCase() === 'active' && !s.canceled_at;
        return html`<tr><td class="num"><b>${u.money(s.amount_cents)}</b> a month${s.pending_amount_cents ? html`<span class="sub">changing to ${u.money(s.pending_amount_cents)}</span>` : ''}</td><td>${S.fundName(s.fund)}</td>
          <td>${u.pill(active ? 'Active' : (s.canceled_at ? 'Ended ' + u.day(s.canceled_at) : s.status), active ? 'ok' : 'muted')}</td><td>${u.day(s.created_at)}</td></tr>`;
      });
      var classes = j.classes.map(function (c) {
        return html`<tr><td>${c.title || 'Class'}</td><td>${c.starts_at ? u.when(c.starts_at) : ''}</td><td>${u.pill(c.status, c.status === 'confirmed' ? 'ok' : c.status === 'waitlist' ? 'wait' : 'muted')}</td></tr>`;
      });
      var msgs = j.messages.map(function (m) {
        return html`<div><b>${m.source === 'help-widget' ? 'Help widget' : 'Contact form'}${m.topic ? ': ' + m.topic : ''}</b> <span class="small muted">${u.when(m.at)}</span><div class="msgbox">${m.message}</div></div>`;
      });
      var concerns = j.concerns.map(function (c) { return html`<tr><td>${u.day(c.created_at)}</td><td>${c.concern_type || ''}</td><td>${u.pill(c.status, c.status === 'new' ? 'wait' : 'muted')}</td></tr>`; });
      var aliases = j.addresses.filter(function (a) { return a !== p.email; }).map(function (a) {
        return html`<li>${a} <button type="button" class="link" data-unmerge="${a}">Separate again</button></li>`;
      });
      var d0 = (j.donors || [])[0] || {};
      var ms = p.member_status;
      var memberActions = !p.profile_id ? '' : ms === 'pending' ? html`<button type="button" class="btn sm primary" data-member="approved">Approve and email</button> <button type="button" class="btn sm danger" data-member="blocked">Block</button>`
        : ms === 'approved' ? html`<button type="button" class="btn sm danger" data-member="blocked">Block</button>` : html`<button type="button" class="btn sm" data-member="pending">Unblock</button>`;

      put(el, html`
        <a class="crumb" href="#people">&larr; People</a>
        <div class="head"><div><h1>${p.name || p.email}</h1><div class="tags" style="margin-top:6px;">${(p.tags || []).map(function (t) { return u.pill(t + (t === 'Founders Club' && p.founder_number ? ' #' + p.founder_number : ''), u.tagKind(t)); })}</div></div>
          <div class="actions"><a class="btn" href="mailto:${p.email}">Email ${p.name ? p.name.split(' ')[0] : ''}</a></div></div>
        <div class="strip">
          <div><div class="k">Given, all time</div><div class="v">${u.money(p.lifetime_cents)}</div></div>
          <div><div class="k">This year</div><div class="v">${u.money(p.this_year_cents)}</div></div>
          <div><div class="k">Gifts</div><div class="v">${p.gifts}</div></div>
          <div><div class="k">Monthly now</div><div class="v">${p.active_monthly_cents ? u.money(p.active_monthly_cents) : 'None'}</div></div>
          <div><div class="k">First gift</div><div class="v">${p.first_gift_at ? u.day(p.first_gift_at) : 'None'}</div></div>
          <div><div class="k">Last gift</div><div class="v">${p.last_gift_at ? u.day(p.last_gift_at) : 'None'}</div></div>
        </div>
        <div class="profile">
          <div class="col">
            <section class="panel" id="gf-panel"><h2>Giving history <span class="small muted" style="font-weight:400">${j.gifts.length} ${j.gifts.length === 1 ? 'gift' : 'gifts'}</span></h2><div id="gf-box"></div></section>
            ${subs.length ? html`<section class="panel"><h2>Monthly plan</h2><div class="tbl-wrap"><table class="tbl"><thead><tr><th class="num">Amount</th><th>Fund</th><th>Status</th><th>Started</th></tr></thead><tbody>${subs}</tbody></table></div></section>` : ''}
            <section class="panel" id="em-panel"><h2>Emails sent <span class="small muted" style="font-weight:400" id="em-count"></span></h2><div id="em-box"><p class="empty">Loading…</p></div></section>
            <section class="panel"><h2>Classes <span class="small muted" style="font-weight:400">${j.classes.length}</span></h2>
              ${classes.length ? html`<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Class</th><th>When</th><th>Seat</th></tr></thead><tbody>${classes}</tbody></table></div>` : html`<p class="empty">No class registrations.</p>`}</section>
            <section class="panel"><h2>Messages they sent <span class="small muted" style="font-weight:400">${j.messages.length}</span></h2>
              <div class="panel-b">${msgs.length ? msgs : html`<span class="muted">No messages.</span>`}${concerns.length ? html`<h3 style="font-size:13px;margin:10px 0 6px;">Concern reports</h3><p class="small muted">Date, type and status only. Open the report in Messages.</p><div class="tbl-wrap" style="border:0"><table class="tbl"><thead><tr><th>Date</th><th>Type</th><th>Status</th></tr></thead><tbody>${concerns}</tbody></table></div><a href="#messages?type=concern&q=${enc(p.email)}" class="small">Open in Messages</a>` : ''}</div></section>
          </div>
          <div class="col">
            <section class="panel"><h2>Contact</h2>
              <dl class="kv"><dt>Email</dt><dd><a href="mailto:${p.email}">${p.email}</a></dd><dt>Phone</dt><dd>${p.phone || d0.phone || html`<span class="muted">Not given</span>`}</dd>
                <dt>Alerts</dt><dd>${p.alerts_opt_in ? 'Opted in' : html`<span class="muted">No</span>`}</dd><dt>Newsletter</dt><dd>${j.newsletter.length ? j.newsletter.map(function (n) { return n.status; }).join(', ') : html`<span class="muted">Not subscribed</span>`}</dd>
                <dt>Member</dt><dd>${statusPill(ms)} ${memberActions}</dd></dl></section>
            <section class="panel"><h2>Tags</h2><div class="panel-b"><div class="tags">${(p.staff_tags || []).length ? staffTags : html`<span class="muted">No tags of your own yet.</span>`}</div>
              <form class="inline" id="tag-form"><input type="text" name="tag" maxlength="40" placeholder="Add a tag, for example Board contact" aria-label="New tag"><button class="btn sm primary" type="submit">Add</button></form></div></section>
            <section class="panel"><h2>Notes</h2><div class="panel-b"><form id="note-form"><textarea name="note" rows="5" maxlength="8000" aria-label="Note about this person">${p.note}</textarea>
              <div class="inline"><button class="btn sm primary" type="submit">Save note</button><span class="small muted">Only staff see this.</span></div></form></div></section>
            <section class="panel"><h2>Same person, different email?</h2><div class="panel-b">
              ${aliases.length ? html`<p class="small muted">Joined to this profile:</p><ul style="margin:4px 0 8px;padding-left:18px;">${aliases}</ul>` : ''}
              <p class="small muted">Type the other email address. Its gifts, messages and tags join this profile, and both histories are kept.</p>
              <form class="inline" id="merge-form"><input type="email" name="other" placeholder="other@example.com" aria-label="The other email address" required><button class="btn sm" type="submit">Join into this profile</button></form></div></section>
          </div>
        </div>`);
    }

    /* ---- gifts and emails: the 10 most recent, then "Show all" a page at a time ---- */
    // Under a list: "Show all N" while only the 10 most recent show; the pager and "Show only the 10 most recent" after.
    function moreBar(kind, total, s) {
      if (!s.all) return total > RECENT ? html`<div class="more"><span class="muted">The ${RECENT} most recent of ${total}</span><button type="button" class="link" data-more="${kind}">Show all ${total} ${kind}</button></div>` : '';
      return html`${u.pager(s, total, kind === 'gifts' ? 'Gift pages' : 'Email pages')}${total > RECENT ? html`<div class="more"><button type="button" class="link" data-less="${kind}">Show only the ${RECENT} most recent</button></div>` : ''}`;
    }
    // Keep the keyboard focus on the same kind of control when a box is drawn again.
    function focusKey(box) {
      var a = document.activeElement;
      if (!a || !box || !box.contains(a)) return '';
      return a.getAttribute('data-page') ? 'button[data-page="' + a.getAttribute('data-page') + '"]' : a.hasAttribute('data-size') ? 'select[data-size]' : a.hasAttribute('data-more') ? '[data-less]' : a.hasAttribute('data-less') ? '[data-more]' : '';
    }
    function refocus(box, key) {
      if (!key) return;
      var to = $(key + ':not([disabled])', box) || $('button[data-page]:not([disabled])', box);
      if (to) to.focus({ preventScroll: true });
    }
    function giftRow(g) {
      var st = g.status === 'completed' ? u.pill('Completed', 'ok') : /refund/.test(g.status) ? u.pill(g.status === 'refunded' ? 'Refunded' : 'Part refunded', 'wait') : u.pill(g.status, 'bad');
      return html`<tr><td class="nowrap">${u.day(g.paid_at)}</td><td>${g.fund_label || 'Not recorded'}${g.founder_number ? html` ${u.pill('Founders seat ' + g.founder_number, 'info')}` : ''}${g.source === 'square-import' ? html` ${u.pill('imported', 'muted')}` : ''}</td>
        <td>${g.frequency === 'monthly' ? 'Monthly' : 'One-time'}</td><td class="num"><b>${u.money(g.amount_cents)}</b>${g.refunded_cents ? html`<span class="sub">refunded ${u.money(g.refunded_cents)}</span>` : ''}</td><td>${st}</td>
        <td>${g.receipt_url ? html`<a href="${g.receipt_url}" target="_blank" rel="noopener noreferrer">Receipt</a>` : html`<span class="muted">${g.receipt_sent_at ? 'Emailed' : 'None'}</span>`}</td></tr>`;
    }
    // The profile already holds every gift (newest first), so the gift pages are cut here.
    function drawGifts() {
      var box = $('#gf-box', el);
      if (!box) return;
      if (!gifts.length) { put(box, html`<p class="empty">No gifts.</p>`); return; }
      var key = focusKey(box);
      if (gs.all) gs.page = u.pageInfo(gs.page, gs.size, gifts.length).page;
      var rows = gs.all ? gifts.slice(gs.page * gs.size, (gs.page + 1) * gs.size) : gifts.slice(0, RECENT);
      put(box, html`<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Date</th><th>Fund</th><th>Type</th><th class="num">Amount</th><th>Status</th><th>Receipt</th></tr></thead><tbody>${rows.map(giftRow)}</tbody></table></div>${moreBar('gifts', gifts.length, gs)}`);
      refocus(box, key);
    }
    function emailRow(m) {
      return html`<tr data-email="${m.id}" data-subject="${m.subject}" tabindex="0" style="cursor:pointer"><td class="nowrap">${u.when(m.at)}</td><td>${m.template}${m.test ? html` ${u.pill('test', 'muted')}` : ''}</td>
        <td><button type="button" class="link" data-open-email="${m.id}">${m.subject || '(no subject)'}</button></td><td>${m.status === 'sent' ? u.pill('Sent', 'ok') : html`<span title="${m.error}">${u.pill('Failed', 'bad')}</span>`}${m.saved ? '' : html`<span class="sub">no saved copy</span>`}</td></tr>`;
    }
    // Emails come from the server a page at a time: the 10 most recent first, then pages of 25, 50 or 100.
    function loadEmails() {
      var box = $('#em-box', el), mine = ++emSeq;
      if (!box) return;
      var key = focusKey(box);
      S.people('emails', es.all ? { email: email, limit: es.size, offset: es.page * es.size } : { email: email, limit: RECENT }).then(function (r) {
        if (mine !== emSeq || !box.isConnected) return;
        var total = typeof r.total === 'number' ? r.total : r.emails.length;
        if (es.all && u.settlePage(es, r)) hash();
        $('#em-count', el).textContent = total;
        put(box, r.emails.length ? html`<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Date</th><th>Template</th><th>Subject</th><th>Status</th></tr></thead><tbody>${r.emails.map(emailRow)}</tbody></table></div>${moreBar('emails', total, es)}`
          : html`<p class="empty">No emails have been sent to this person.</p>`);
        refocus(box, key);
      }, function (e) { if (mine === emSeq && box.isConnected) put(box, html`<p class="empty">${S.errText(e)}</p>`); });
    }
    // Previous, Next and rows per page inside the gifts or the emails list.
    function pageIn(e) {
      var g = e.target.closest('#gf-box'), m = !g && e.target.closest('#em-box');
      if (!g && !m) return;
      if (!u.pageEvent(e, g ? gs : es)) return;
      if (g) drawGifts(); else loadEmails();
      hash();
      var panel = $(g ? '#gf-panel' : '#em-panel', el);
      if (panel && panel.getBoundingClientRect().top < 0) panel.scrollIntoView({ block: 'start' });
    }
    el.addEventListener('click', pageIn);
    el.addEventListener('change', pageIn);

    function say(t, bad) { S.toast(t, bad); }
    function again() { return load(true); }
    el.addEventListener('click', function (e) {
      var t = e.target.closest('[data-tag-del],[data-unmerge],[data-member],[data-open-email],tr[data-email],[data-more],[data-less]');
      if (!t) return;
      if (t.hasAttribute('data-more') || t.hasAttribute('data-less')) {
        var kind = t.getAttribute('data-more') || t.getAttribute('data-less'), s = kind === 'gifts' ? gs : es;
        s.all = t.hasAttribute('data-more'); s.page = 0;
        if (kind === 'gifts') drawGifts(); else loadEmails();
        hash();
      } else if (t.hasAttribute('data-tag-del')) S.people('tag.remove', { email: email, tag: t.getAttribute('data-tag-del') }).then(again, function (err) { say(S.errText(err), true); });
      else if (t.hasAttribute('data-unmerge')) {
        var un = t.getAttribute('data-unmerge');
        if (window.confirm('Separate ' + un + ' from this profile? Tags and notes that were moved stay here.')) S.people('unmerge', { from: un }).then(function () { say('Separated.'); return again(); }, function (err) { say(S.errText(err), true); });
      } else if (t.hasAttribute('data-member')) {
        var to = t.getAttribute('data-member'), name = (cur && cur.person.name) || email;
        if (to === 'blocked' && !window.confirm('Block ' + name + '?\n\nTheir class seats are cancelled (the next people waiting get them) and they can no longer see the schedule.')) return;
        t.disabled = true;
        S.call('members.set_status', { id: cur.person.profile_id, status: to }).then(function (r) {
          var words = { approved: name + ' is approved. They were sent the approved email.', blocked: name + ' is blocked.', pending: name + ' is unblocked and waiting for approval again.' };
          say(words[to] + (to === 'approved' && r.email && r.email !== 'sent' ? ' The email was not sent (' + r.email + ').' : '')); S.refreshBadges(); return again();
        }, function (err) { say(S.errText(err), true); t.disabled = false; });
      } else {
        var id = t.getAttribute('data-open-email') || t.getAttribute('data-email');
        S.openEmailPreview(id, { subject: (t.closest('tr') || t).getAttribute('data-subject') });
      }
    });
    el.addEventListener('keydown', function (e) { if (e.key === 'Enter' && e.target.matches('tr[data-email]')) S.openEmailPreview(e.target.getAttribute('data-email'), { subject: e.target.getAttribute('data-subject') }); });
    el.addEventListener('submit', function (e) {
      e.preventDefault();
      var f = e.target;
      if (f.id === 'tag-form') {
        var tag = f.elements.tag.value.trim(); if (!tag) return;
        S.people('tag.add', { email: email, tag: tag }).then(again, function (err) { say(S.errText(err), true); });
      } else if (f.id === 'note-form') {
        S.people('note.save', { email: email, note: f.elements.note.value }).then(function () { say('Note saved.'); }, function (err) { say(S.errText(err), true); });
      } else if (f.id === 'merge-form') {
        var other = f.elements.other.value.trim();
        if (!window.confirm('Join ' + other + ' into ' + email + '? Both histories show on this profile.')) return;
        S.people('merge', { from: other, into: email }).then(function () { say('Joined.'); return again(); }, function (err) { say(S.errText(err), true); });
      }
    });
    S.ensureFunds().then(load);
  }
})();
