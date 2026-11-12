/* ============================================================
   JDF STAFF APP: Messages. One inbox for concern reports, contact messages and help-widget questions, with a type
   filter, read/unread, search, dates, sort, CSV, and a reading pane.
   Registered into js/staff-app.js. Talks to /api/admin-tools (inbox.list, inbox.mark, reports.set_status).
   ============================================================ */
(function () {
  'use strict';
  if (typeof window === 'undefined' || !window.JDFStaff) return;
  var S = window.JDFStaff, u = S.u, html = u.html, raw = u.raw, put = u.put, $ = u.$, $$ = u.$$, enc = u.enc;
  var KINDS = { concern: ['Concern report', 'bad'], contact: ['Contact', 'info'], widget: ['Help widget', 'muted'] };
  var TYPE_TABS = [['all', 'All'], ['concern', 'Concern reports'], ['contact', 'Contact'], ['widget', 'Help widget']];
  var REPORT_STATUS = ['new', 'reviewing', 'escalated', 'closed'];

  S.register('messages', function (ctx) {
    var el = ctx.el, q = ctx.q, pg = u.readPage(q);
    var st = { page: pg.page, size: pg.size, type: q.type || 'all', read: q.read || 'all', q: q.q || '', from: q.from || '', to: q.to || '', sort: q.sort || 'created_at', dir: q.dir || 'desc', open: q.open || '' };
    var rows = [], counts = null, seq = 0;

    put(el, html`
      <div class="head"><div><h1>Messages</h1><p class="sub" id="ms-total">Concern reports, contact messages and help widget questions in one place</p></div>
        <div class="actions"><button type="button" class="btn" id="ms-csv">Download CSV</button></div></div>
      <div class="notice urgent"><a href="tel:911">Call 911</a> first if a report describes an emergency happening now. Then handle it here.</div>
      <nav class="tabs" id="ms-types" aria-label="Message type"></nav>
      <form class="toolbar solo" id="ms-filters" autocomplete="off" role="search">
        <label class="f grow">Search<input type="search" name="q" placeholder="Name, email, topic or words in the message" value="${st.q}"></label>
        <label class="f">Show<select name="read"><option value="all">Read and unread</option><option value="unread"${st.read === 'unread' ? raw(' selected') : ''}>Unread</option><option value="read"${st.read === 'read' ? raw(' selected') : ''}>Read</option></select></label>
        <label class="f">From<input type="date" name="from" value="${st.from}"></label>
        <label class="f">To<input type="date" name="to" value="${st.to}"></label>
      </form>
      <div class="split">
        <div><div class="tbl-wrap"><table class="tbl"><thead id="ms-head"></thead><tbody id="ms-rows"></tbody></table></div><div id="ms-pager"></div></div>
        <aside class="reader panel" id="ms-reader" aria-label="Message"><p class="empty">Select a message to read it.</p></aside>
      </div>`);

    var form = $('#ms-filters'), head = $('#ms-head'), body = $('#ms-rows');
    function head_() {
      put(head, html`<tr>${u.th('Received', 'created_at', st, '')}${u.th('Type', 'kind', st, 'hide-sm')}${u.th('From', 'name', st, '')}${u.th('Message', 'topic', st, '')}</tr>`);
    }
    function typeTabs() {
      put($('#ms-types'), TYPE_TABS.map(function (t) {
        var n = counts ? (t[0] === 'all' ? counts.all : counts[t[0]]) : '';
        return html`<a href="#messages?type=${t[0]}${st.read !== 'all' ? '&read=' + st.read : ''}" data-type="${t[0]}"${st.type === t[0] ? raw(' aria-current="page"') : ''}>${t[1]}${n !== '' ? html` <span class="small muted">${n}</span>` : ''}</a>`;
      }));
    }
    function params() {
      var o = { sort: st.sort, dir: st.dir };
      ['type', 'read', 'q', 'from', 'to'].forEach(function (k) { if (st[k] && st[k] !== 'all') o[k] = st[k]; });
      return o;
    }
    function hash(push) {
      var plain = st.sort === 'created_at' && st.dir === 'desc';
      u.syncHash('messages', '', Object.assign({}, params(), { open: st.open, sort: plain ? '' : st.sort, dir: plain ? '' : st.dir }, u.pageHash(st)), push);
    }
    // push: a new page is a history entry. Type, read state, search, dates and sort run on the server over every message.
    function load(push) {
      var mine = ++seq;
      hash(push);
      head_(); typeTabs();
      put(body, u.skeleton(8, 4));
      S.call('inbox.list', Object.assign(params(), { limit: st.size, offset: st.page * st.size })).then(function (r) {
        if (mine !== seq) return;
        if (u.settlePage(st, r)) hash(false);
        rows = r.rows; counts = r.counts; typeTabs();
        put(body, rows.length ? rows.map(function (m) {
          var k = KINDS[m.kind] || ['Message', 'muted'];
          return html`<tr data-key="${m.key}" tabindex="0" class="${m.read ? '' : 'unread'}" data-href="x"${m.key === st.open ? raw(' aria-selected="true" style="background:#f3f5f9"') : ''}>
            <td class="nowrap">${u.shortDay(m.created_at)}<span class="sub">${fmtTime(m.created_at)}</span></td><td class="hide-sm">${u.pill(k[0], k[1])}</td>
            <td class="who-cell"><b>${m.name || m.email || 'Anonymous'}</b>${m.name && m.email ? html`<span class="sub">${m.email}</span>` : ''}</td>
            <td><span class="snip">${m.topic ? m.topic + ': ' : ''}${m.body}</span></td></tr>`;
        }) : html`<tr><td colspan="4" class="empty">No messages match these filters.</td></tr>`);
        $('#ms-total').textContent = r.total.toLocaleString('en-US') + (r.total === 1 ? ' message' : ' messages') + (counts.unread ? ' · ' + counts.unread + ' unread' : ' · none unread') +
          (r.read_tracking ? '' : ' · read tracking needs the database update, so only concern reports can be unread');
        u.showPager($('#ms-pager'), st, r.total, 'Message pages');
        if (st.open) show(st.open, false);
      }, function (e) { if (mine === seq) { put(body, html`<tr><td colspan="4" class="empty">${S.errText(e)}</td></tr>`); put($('#ms-pager'), ''); } });
    }
    function fmtTime(iso) { return new Date(iso).toLocaleTimeString('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit' }); }

    function show(key, markRead) {
      var m = rows.filter(function (x) { return x.key === key; })[0];
      var box = $('#ms-reader');
      st.open = key;
      $$('tr[data-key]', body).forEach(function (tr) { if (tr.getAttribute('data-key') === key) { tr.setAttribute('aria-selected', 'true'); tr.style.background = '#f3f5f9'; } else { tr.removeAttribute('aria-selected'); tr.style.background = ''; } });
      if (!m) { put(box, html`<p class="empty">That message is not in this list.</p>`); return; }
      var k = KINDS[m.kind] || ['Message', 'muted'];
      put(box, html`
        <h2>${u.pill(k[0], k[1])}<span class="small muted" style="font-weight:400">${u.when(m.created_at)}</span></h2>
        <dl class="kv"><dt>From</dt><dd>${m.name || html`<span class="muted">${m.kind === 'concern' ? 'Anonymous' : 'No name'}</span>`}</dd>
          ${m.email ? html`<dt>Email</dt><dd>${u.personLink(m.email)}</dd>` : ''}${m.phone ? html`<dt>Phone</dt><dd>${m.phone}</dd>` : ''}
          ${m.topic ? html`<dt>${m.kind === 'concern' ? 'Type' : 'Topic'}</dt><dd>${m.topic}</dd>` : ''}${m.location ? html`<dt>Where</dt><dd>${m.location}</dd>` : ''}${m.incident ? html`<dt>When</dt><dd>${m.incident}</dd>` : ''}
          ${m.page ? html`<dt>Sent from</dt><dd>${m.page}</dd>` : ''}${m.details ? html`<dt>Other</dt><dd>${m.details}</dd>` : ''}</dl>
        <div class="body">${m.body}</div>
        <div class="panel-b" style="border-top:1px solid var(--line);display:flex;gap:10px;flex-wrap:wrap;align-items:center;">
          ${m.kind === 'concern' ? html`<label class="f" style="flex-direction:row;align-items:center;gap:8px;">Status<select id="rd-status">${REPORT_STATUS.map(function (s) { return html`<option${s === m.status ? raw(' selected') : ''}>${s}</option>`; })}</select></label><button type="button" class="btn sm" id="rd-save">Save status</button>` : ''}
          <button type="button" class="btn sm" id="rd-read">${m.read ? 'Mark unread' : 'Mark read'}</button>
          ${m.email ? html`<a class="btn sm" href="mailto:${m.email}">Reply by email</a>` : ''}
          ${m.handled_by ? html`<span class="small muted">Handled by ${m.handled_by}</span>` : ''}</div>`);
      if (markRead !== false && !m.read) mark(m, true, true);
      $('#rd-read').addEventListener('click', function () { mark(m, !m.read, false); });
      var save = $('#rd-save');
      if (save) save.addEventListener('click', function () {
        save.disabled = true;
        S.call('reports.set_status', { id: m.id, status: $('#rd-status').value }).then(function () { S.toast('Report marked ' + $('#rd-status').value + '.'); load(); S.refreshBadges(); }, function (e) { S.toast(S.errText(e), true); save.disabled = false; });
      });
    }
    function mark(m, read, quiet) {
      return S.call('inbox.mark', { kind: m.kind, id: m.id, read: read }).then(function () {
        m.read = read;
        var tr = $('tr[data-key="' + m.key + '"]', body);
        if (tr) tr.classList.toggle('unread', !read);
        if (counts) counts.unread += read ? -1 : 1;
        $('#ms-total').textContent = $('#ms-total').textContent.replace(/·.*$/, '') + (counts && counts.unread ? '· ' + counts.unread + ' unread' : '· none unread');
        S.refreshBadges();
        if (!quiet) show(m.key, false);
      }, function (e) { S.toast(S.errText(e), true); });
    }

    function apply() { st.page = 0; var f = u.readForm(form); ['q', 'read', 'from', 'to'].forEach(function (k) { if (f[k] !== undefined) st[k] = f[k]; }); load(); }
    form.addEventListener('submit', function (e) { e.preventDefault(); apply(); });
    form.addEventListener('input', u.debounce(function (e) { if (e.target.type === 'search') apply(); }, 350));
    form.addEventListener('change', function (e) { if (e.target.type !== 'search') apply(); });
    $('#ms-types').addEventListener('click', function (e) { var a = e.target.closest('a[data-type]'); if (!a) return; e.preventDefault(); st.type = a.getAttribute('data-type'); st.page = 0; load(); });
    $('#ms-csv').addEventListener('click', function () { S.downloadCsv(function () { return S.call('inbox.list', Object.assign(params(), { format: 'csv' }), true); }); });
    u.bindSort(head, st, { created_at: 'desc', kind: 'asc', name: 'asc', topic: 'asc' }, load);
    u.bindPager($('#ms-pager'), st, load);
    // The open message goes in the address bar too, so Back from a sender's profile reopens it on the same page.
    function pick(e) { var tr = e.target.closest('tr[data-key]'); if (tr) { show(tr.getAttribute('data-key')); hash(false); } }
    body.addEventListener('click', pick);
    body.addEventListener('keydown', function (e) { if (e.key === 'Enter') pick(e); });
    load();
  });
})();
