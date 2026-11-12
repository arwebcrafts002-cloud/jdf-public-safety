/* ============================================================
   JDF STAFF APP: core. Drives admin.html (one page, hash routes).
   Holds the shared helpers, the API client, the router, the shell and the Dashboard.
   The other views register themselves from js/admin-*.js (people, donations, messages, classes, settings, email).
   Every read and write goes through /api/admin-tools, /api/admin-people and /api/email-campaign, which re-check on the
   server, on every call, that the signed-in person is approved staff. This page holds only the publishable key and the
   staff member's own session. It never sees a secret key.
   Demo mode: admin.html?demo=1 works ONLY when the page is served from localhost. It skips sign-in and talks to a local
   stand-in server (tests/n/demo-server.mjs) that holds invented data. On any deployed host the flag is ignored.
   ============================================================ */
(function () {
  'use strict';

  var TZ = 'America/Los_Angeles';
  var pad = function (n) { return String(n).padStart(2, '0'); };

  /* ---------- pure helpers (also loaded by the offline tests) ---------- */
  // Quick date ranges, as Los Angeles calendar days. `today` is 'YYYY-MM-DD' in Los Angeles.
  function rangeFor(which, today) {
    var y = +today.slice(0, 4), m = +today.slice(5, 7);
    if (which === 'month') return { from: y + '-' + pad(m) + '-01', to: today };
    if (which === 'last-month') {
      var ly = m === 1 ? y - 1 : y, lm = m === 1 ? 12 : m - 1;
      return { from: ly + '-' + pad(lm) + '-01', to: ly + '-' + pad(lm) + '-' + pad(new Date(Date.UTC(ly, lm, 0)).getUTCDate()) };
    }
    if (which === 'year') return { from: y + '-01-01', to: today };
    return { from: '', to: '' };
  }

  var EMAIL_NAMES = { changes: 'Change emails', cancellations: 'Cancellation emails', promotions: 'Waitlist seat emails', reminders: 'Reminders' };
  function emailSummary(emails) {
    if (!emails) return '';
    var parts = [], off = false;
    Object.keys(emails).forEach(function (k) {
      var t = emails[k];
      if (!t) return;
      if (t.errors && t.errors.email_not_configured) { off = true; return; }
      if (t.sent || t.failed) parts.push((EMAIL_NAMES[k] || k) + ': ' + t.sent + ' sent' + (t.failed ? ', ' + t.failed + ' not sent (' + Object.keys(t.errors).join(', ') + ')' : '') + '.');
    });
    if (off) parts.push('Email is not set up on the server, so nobody was emailed.');
    return parts.join(' ');
  }

  // Form fields to the request the People list expects: blank fields are left out, a tag filter becomes a list.
  function buildFilters(fields) {
    var out = {};
    ['q', 'fund', 'status', 'amount_min', 'amount_max', 'from', 'to', 'first_from', 'sort', 'dir'].forEach(function (k) {
      var v = fields[k] == null ? '' : String(fields[k]).trim();
      if (v !== '') out[k] = v;
    });
    if (fields.tag) out.tags = [String(fields.tag)];
    return out;
  }

  function tagKind(tag) {
    if (/^Member: approved/.test(tag)) return 'ok';
    if (/^Member: pending/.test(tag)) return 'wait';
    if (/^Member: blocked/.test(tag)) return 'bad';
    if (/^Founders Club/.test(tag)) return 'info';
    if (/^(Donor|Monthly donor)$/.test(tag)) return 'ok';
    return 'muted';
  }

  // '#people/a%40b.org?tag=Donor&sort=name' -> { route: 'people', sub: 'a@b.org', q: { tag: 'Donor', sort: 'name' } }
  // Old staff bookmarks (#members, #reports, #widget, #subscribers, #donors, #founders, #statements, #square) are mapped to their new home.
  var LEGACY = {
    members: ['approvals', '', {}], reports: ['messages', '', { type: 'concern' }], widget: ['messages', '', { type: 'widget' }],
    subscribers: ['people', '', { tag: 'Newsletter' }], donors: ['people', '', { tag: 'Donor' }], founders: ['donations', 'founders', {}],
    statements: ['donations', 'statements', {}], square: ['settings', 'square', {}],
  };
  var ROUTES = ['dashboard', 'people', 'donations', 'classes', 'approvals', 'messages', 'email', 'settings'];
  function parseHash(hash) {
    var h = String(hash || '').replace(/^#/, '');
    var qi = h.indexOf('?'), path = qi < 0 ? h : h.slice(0, qi), qs = qi < 0 ? '' : h.slice(qi + 1);
    var parts = path.split('/');
    var route = parts[0] || '', sub = parts.slice(1).join('/');
    try { sub = decodeURIComponent(sub); } catch (e) { /* keep the raw text */ }
    var q = {};
    qs.split('&').forEach(function (kv) {
      if (!kv) return;
      var i = kv.indexOf('='), k = i < 0 ? kv : kv.slice(0, i), v = i < 0 ? '' : kv.slice(i + 1);
      try { q[decodeURIComponent(k)] = decodeURIComponent(v.replace(/\+/g, ' ')); } catch (e) { q[k] = v; }
    });
    if (LEGACY[route]) { var l = LEGACY[route]; q = Object.assign({}, l[2], q); sub = sub || l[1]; route = l[0]; }
    if (ROUTES.indexOf(route) < 0) route = 'dashboard';
    return { route: route, sub: sub, q: q };
  }
  function buildHash(route, sub, q) {
    var qs = Object.keys(q || {}).filter(function (k) { return q[k] !== '' && q[k] != null; })
      .map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(q[k]); }).join('&');
    return '#' + route + (sub ? '/' + encodeURIComponent(sub) : '') + (qs ? '?' + qs : '');
  }

  // Sort state after a click on a column header: same column flips, a new column starts at its natural direction.
  function nextSort(cur, key, firstDir) {
    if (cur.sort === key) return { sort: key, dir: cur.dir === 'asc' ? 'desc' : 'asc' };
    return { sort: key, dir: firstDir || 'asc' };
  }

  // Round a chart maximum up to a tidy number (in dollars): 1, 2, 2.5, 5, 10 times a power of ten.
  function niceMax(v) {
    if (!(v > 0)) return 100;
    var p = Math.pow(10, Math.floor(Math.log10(v))), n = v / p;
    var step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10;
    return step * p;
  }
  function compactMoney(dollars) {
    if (dollars >= 1000) return '$' + (Math.round(dollars / 100) / 10).toString().replace(/\.0$/, '') + 'k';
    return '$' + Math.round(dollars);
  }
  // Bar geometry for the giving chart. series: [{ month, label, cents }]. Returns { max, ticks, bars }.
  function chartLayout(series, width, height, left, bottom) {
    var maxD = niceMax(Math.max.apply(null, series.map(function (s) { return s.cents / 100; }).concat([0])));
    var plotW = width - left, plotH = height - bottom, slot = plotW / series.length, bw = Math.max(6, Math.min(34, slot * 0.62));
    return {
      max: maxD,
      ticks: [0, 0.5, 1].map(function (f) { return { y: Math.round(plotH - f * plotH) + 0.5, label: compactMoney(maxD * f) }; }),
      bars: series.map(function (s, i) {
        var h = Math.round((s.cents / 100) / maxD * plotH);
        return { x: Math.round(left + i * slot + (slot - bw) / 2), w: Math.round(bw), y: plotH - h, h: h, cx: Math.round(left + i * slot + slot / 2), month: s.month, label: s.label, cents: s.cents };
      }),
      plotH: plotH,
    };
  }

  var util = { rangeFor: rangeFor, emailSummary: emailSummary, buildFilters: buildFilters, tagKind: tagKind, parseHash: parseHash, buildHash: buildHash, nextSort: nextSort, niceMax: niceMax, chartLayout: chartLayout, compactMoney: compactMoney };
  if (typeof module === 'object' && module.exports) { module.exports = util; return; }

  /* ---------- page setup ---------- */
  var cfg = window.JDF_CONFIG || {};
  var $ = function (s, c) { return (c || document).querySelector(s); };
  var $$ = function (s, c) { return Array.prototype.slice.call((c || document).querySelectorAll(s)); };

  // Demo mode is for screenshots on a developer machine. It is refused on every other host.
  var DEMO = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) && /(^|[?&])demo=1(&|$)/.test(location.search);

  /* ---------- safe HTML: values are escaped unless they came from html() ---------- */
  function Raw(s) { this.s = s; }
  Raw.prototype.toString = function () { return this.s; };
  var esc = function (v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var raw = function (s) { return new Raw(String(s)); };
  function part(v) { return v instanceof Raw ? v.s : Array.isArray(v) ? v.map(part).join('') : esc(v); }
  function html(strings) {
    var out = strings[0];
    for (var i = 1; i < arguments.length; i++) out += part(arguments[i]) + strings[i];
    return new Raw(out);
  }
  // Raw and arrays of Raw are already safe HTML; a plain string passed here is trusted markup built by this file.
  function put(el, content) { el.innerHTML = (content instanceof Raw || Array.isArray(content)) ? part(content) : String(content); }

  /* ---------- formatting (Los Angeles time) ---------- */
  function fmt(iso, opts) { return iso ? new Date(iso).toLocaleString('en-US', Object.assign({ timeZone: TZ }, opts)) : ''; }
  var when = function (iso) { return fmt(iso, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }); };
  var day = function (iso) { return fmt(iso, { month: 'short', day: 'numeric', year: 'numeric' }); };
  var shortDay = function (iso) { return fmt(iso, { month: 'short', day: 'numeric' }); };
  var money = function (c) { return '$' + ((Number(c) || 0) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };
  var money0 = function (c) { return '$' + Math.round((Number(c) || 0) / 100).toLocaleString('en-US'); };
  var laToday = function () { return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); };
  var pill = function (text, kind) { return html`<span class="pill ${kind || 'muted'}">${text}</span>`; };
  var enc = encodeURIComponent;
  var personLink = function (email, label, cls) { return email ? html`<a href="#people/${enc(email)}"${cls ? raw(' class="' + cls + '"') : ''}>${label || email}</a>` : html`${label || ''}`; };

  /* ---------- the API ---------- */
  var db = null;
  function token() {
    if (DEMO) return Promise.resolve('demo');
    return db.auth.getSession().then(function (r) {
      var s = r.data && r.data.session;
      if (!s) { location.href = 'account.html'; throw Object.assign(new Error('signed_out'), { code: 'not_signed_in' }); }
      return s.access_token;
    });
  }
  function post(path, params, wantCsv) {
    return token().then(function (t) {
      return fetch(path, {
        method: 'POST', cache: 'no-store', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t },
        body: JSON.stringify(params || {}),
      });
    }).then(function (r) {
      var type = r.headers.get('content-type') || '';
      if (wantCsv && r.ok && type.indexOf('text/csv') === 0) {
        var name = (/filename="([^"]+)"/.exec(r.headers.get('content-disposition') || '') || [])[1] || 'jdf-export.csv';
        return r.blob().then(function (b) { return { blob: b, filename: name }; });
      }
      return r.json().catch(function () { return { ok: false, error: 'bad_response' }; }).then(function (j) {
        if (!r.ok || !j.ok) throw Object.assign(new Error(j.error || 'failed'), { code: j.error || 'failed', status: r.status, info: j });
        return j;
      });
    });
  }
  var call = function (action, params, csv) { return post('/api/admin-tools', Object.assign({}, params || {}, { action: action }), csv); };
  var people = function (action, params, csv) { return post('/api/admin-people', Object.assign({}, params || {}, { action: action }), csv); };

  var ERR = {
    not_signed_in: 'Your session ended. Sign in again.', not_staff: 'This account is not a staff account.', not_configured: 'The server is not connected to the database yet.',
    table_missing: 'This part of the database is not set up yet', column_missing: 'The database needs an update before this works',
    invalid: 'Some fields need attention', has_registrations: 'Members are registered for this session. Cancel it instead of turning it back into a draft.',
    session_cancelled: 'This session was cancelled and can no longer be edited.', self: 'You cannot change your own account here.',
    staff_account: 'Staff accounts are changed in the database, not here.', email_not_confirmed: 'This member has not confirmed their email address yet, so they cannot be approved.',
    bad_url: 'Use a Square checkout link that starts with https://checkout.square.site/ or https://square.link/.', one_fund_needed: 'Keep at least one fund on.',
    general_fund_needed: '"Where it is needed most" must stay on.', too_many_rows: 'Too many rows for one file. Narrow the filters.',
    columns_unknown: 'The settings table has columns this screen does not recognise yet.', linked_row_missing: 'That class type no longer exists. Reload the page.',
    not_found: 'That item no longer exists. Reload the page.', bad_id: 'That item no longer exists. Reload the page.', bad_request: 'The request was not valid. Reload the page and try again.',
    unknown_action: 'This screen is newer than the server. Reload the page.', bad_response: 'The server sent an unexpected answer. Try again.',
    failed: 'Something went wrong on the server. Try again.', seat_not_releasable: 'That seat is no longer waiting for review (already released, or the gift is not fully refunded). Reload the list.',
    confirm_required: 'Confirm the release first.', bad_year: 'Enter a year between 2000 and 2100.', count_mismatch: 'The count you typed does not match the donors found. Run the check again.',
    email_not_configured: 'Email is not set up on the server, so nothing was sent.', bad_email: 'That is not a valid email address.', same_person: 'Those are the same person already.',
    bad_tag: 'Type a tag of up to 40 characters.', tag_is_automatic: 'That tag is set automatically from the data. Choose a different name.', bad_hours: 'Enter a whole number of hours from 1 to 336.',
    square_not_configured: 'The server has no Square access token set.',
  };
  var FIELD = {
    type: 'class type', date: 'date and start time', length: 'length', capacity: 'seats (1 to 500)', price: 'price',
    location: 'venue and address (a scheduled session needs both)', area: 'area (it looks like a street address; use a neighborhood name)', past: 'date (it is in the past)',
  };
  function errText(e) {
    var text = ERR[e && e.code] || ERR.failed, info = (e && e.info) || {};
    if (e && e.code === 'table_missing' && info.table) text += ' (' + info.table + ').';
    else if (e && e.code === 'column_missing' && info.column) text += ' (' + info.column + ').';
    else if (e && e.code === 'invalid' && info.fields) text += ': ' + info.fields.map(function (f) { return FIELD[f] || f; }).join(', ') + '.';
    else if (!/[.)]$/.test(text)) text += '.';
    return text;
  }

  var toastTimer = null;
  function toast(text, bad) {
    var t = $('#toast');
    if (!text) { t.hidden = true; return; }
    t.textContent = text; t.className = 'toast' + (bad ? ' bad' : ''); t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, bad ? 12000 : 7000);
  }

  function downloadCsv(fn, label) {
    toast('Preparing the file…');
    return fn().then(function (r) {
      var url = URL.createObjectURL(r.blob), a = document.createElement('a');
      a.href = url; a.download = r.filename; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 5000);
      toast('Downloaded ' + r.filename + '. It holds personal information: keep it private and delete it when you are done.');
    }, function (e) { toast(errText(e), true); });
  }

  /* ---------- shared view pieces ---------- */
  var fundLabels = {}, fundsLoaded = null;
  function ensureFunds() {
    if (!fundsLoaded) fundsLoaded = call('settings.get').then(function (s) { (s.funds.rows || []).forEach(function (x) { fundLabels[x.key] = x.label; }); return s.funds.rows || []; }, function () { return []; });
    return fundsLoaded;
  }
  var fundName = function (slug) { return slug ? (fundLabels[slug] || slug) : 'Not recorded'; };

  // A sortable column header. `state` holds sort and dir; clicks are handled by bindSort().
  function th(label, key, state, cls) {
    var on = state.sort === key;
    return html`<th class="${cls || ''}"${on ? raw(' aria-sort="' + (state.dir === 'asc' ? 'ascending' : 'descending') + '"') : ''}><button type="button" data-sort="${key}">${label}</button></th>`;
  }
  function bindSort(root, state, firstDirs, reload) {
    root.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-sort]');
      if (!b) return;
      var key = b.getAttribute('data-sort'), n = nextSort(state, key, (firstDirs || {})[key]);
      state.sort = n.sort; state.dir = n.dir; state.page = 0;
      reload();
    });
  }
  function tabsBar(route, tabs, current) {
    return html`<nav class="tabs" aria-label="Sections">${tabs.map(function (t) {
      return html`<a href="#${route}${t[0] ? '/' + t[0] : ''}"${(t[0] || '') === (current || '') ? raw(' aria-current="page"') : ''}>${t[1]}</a>`;
    })}</nav>`;
  }
  function pager(state, total, size) {
    var a = state.page * size;
    return html`<div class="pager"><span>${total ? 'Showing ' + (a + 1) + ' to ' + Math.min(a + size, total) + ' of ' + total.toLocaleString('en-US') : ''}</span>
      <span class="btns"><button type="button" class="btn sm" data-page="-1"${state.page === 0 ? raw(' disabled') : ''}>Previous</button><button type="button" class="btn sm" data-page="1"${a + size >= total ? raw(' disabled') : ''}>Next</button></span></div>`;
  }
  function bindPager(root, state, reload) {
    root.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-page]');
      if (!b || b.disabled) return;
      state.page = Math.max(0, state.page + Number(b.getAttribute('data-page')));
      reload(); window.scrollTo({ top: 0 });
    });
  }
  var skeleton = function (rows, cols) {
    var r = [];
    for (var i = 0; i < rows; i++) { var c = []; for (var j = 0; j < cols; j++) c.push('<td><span class="skel" style="width:' + (40 + ((i * 7 + j * 13) % 50)) + '%"></span></td>'); r.push('<tr>' + c.join('') + '</tr>'); }
    return raw(r.join(''));
  };
  // Keep the address bar in step with a list's filters without adding history entries.
  function syncHash(route, sub, q) {
    var h = buildHash(route, sub, q);
    if (location.hash !== h) history.replaceState(null, '', h);
  }
  function debounce(fn, ms) { var t; return function () { var a = arguments, self = this; clearTimeout(t); t = setTimeout(function () { fn.apply(self, a); }, ms); }; }
  // Read a filter bar's inputs (named controls) into a plain object.
  function readForm(form) {
    var o = {};
    $$('input, select', form).forEach(function (i) { if (i.name) o[i.name] = i.value; });
    return o;
  }

  /* ---------- preview dialog for a sent email ---------- */
  function openEmailPreview(id, listRow) {
    var dlg = $('#preview'), body = $('#pv-body');
    $('#pv-title').textContent = (listRow && listRow.subject) || 'Email';
    $('#pv-meta').textContent = '';
    put(body, html`<p class="pn">Loading…</p>`);
    if (!dlg.open) dlg.showModal();
    people('email.get', { id: id }).then(function (r) {
      $('#pv-title').textContent = r.subject || r.template;
      $('#pv-meta').textContent = ' ' + [when(r.at), 'to ' + r.to, r.template, r.status + (r.test ? ' (test)' : '')].join(' · ');
      if (!r.available) { put(body, html`<p class="pn">${r.note}</p>`); return; }
      put(body, html`${r.note ? html`<p class="small muted" style="padding:8px 14px;">${r.note}</p>` : ''}<iframe title="The email as it was sent" sandbox=""></iframe>`);
      $('iframe', body).srcdoc = r.html;
    }, function (e) { put(body, html`<p class="pn">${errText(e)}</p>`); });
  }

  /* ---------- router ---------- */
  var viewsFn = {}, tabsFn = {}, cur = { route: '', sub: '', q: {} }, S = { stats: null, statsAt: 0, me: null };
  function register(route, fn) { viewsFn[route] = fn; }
  function registerTab(route, sub, fn) { tabsFn[route + '/' + sub] = fn; }

  function loadStats(force) {
    if (!force && S.stats && Date.now() - S.statsAt < 30000) return Promise.resolve(S.stats);
    return call('dashboard.stats').then(function (d) { S.stats = d; S.statsAt = Date.now(); setBadges(d); return d; });
  }
  function setBadges(d) {
    var a = $('#badge-approvals'), m = $('#badge-messages');
    a.hidden = !d.approvals.ready; a.textContent = d.approvals.ready || '';
    a.title = d.approvals.ready ? d.approvals.ready + ' ready to approve' : '';
    m.hidden = !d.messages.unread; m.textContent = d.messages.unread || '';
    m.title = d.messages.unread ? d.messages.unread + ' unread' : '';
  }
  function refreshBadges() { return loadStats(true).catch(function () {}); }

  var TITLES = { dashboard: 'Dashboard', people: 'People', donations: 'Donations', classes: 'Classes', approvals: 'Approvals', messages: 'Messages', email: 'Email', settings: 'Settings' };
  function route() {
    var p = parseHash(location.hash);
    cur = p;
    $$('[data-nav]').forEach(function (a) { if (a.getAttribute('data-nav') === p.route) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
    $('#side').classList.remove('open'); $('#menu-btn').setAttribute('aria-expanded', 'false');
    document.title = TITLES[p.route] + ' | JDF Staff';
    var view = $('#view'), mail = $('#view-email');
    toast('');
    if (p.route === 'email') {
      view.hidden = true; mail.hidden = false;
      if (window.JDFStaffEmail) window.JDFStaffEmail.show({ token: token, onDenied: function () { showGate('denied'); } });
      window.scrollTo({ top: 0 });
      return;
    }
    mail.hidden = true; view.hidden = false;
    var fn = viewsFn[p.route];
    if (!fn) { put(view, html`<p class="empty">This screen is not available.</p>`); return; }
    put(view, '');
    window.scrollTo({ top: 0 });
    fn({ el: view, sub: p.sub, q: p.q, route: p.route });
  }

  function showGate(id) {
    $$('[data-gate]').forEach(function (g) { g.hidden = g.getAttribute('data-gate') !== id; });
    $('#app').hidden = id !== 'app';
  }

  /* ---------- the Dashboard ---------- */
  function chartHtml(series, links) {
    var box = '<div class="chart" id="chart"></div>';
    return { box: box, draw: function (el) {
      var W = Math.max(280, el.clientWidth - 28), H = el.clientWidth > 560 ? 236 : 188, left = 42, bottom = 22;
      var L = chartLayout(series, W, H, left, bottom);
      if (!series.some(function (s) { return s.cents > 0; })) { put(el, html`<p class="empty">No gifts in the last 12 months.</p>`); return; }
      var skipEvery = W < 520 ? 2 : 1;
      var svg = ['<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Giving by month, last 12 months">'];
      L.ticks.forEach(function (t) { svg.push('<line class="grid" x1="' + left + '" x2="' + W + '" y1="' + t.y + '" y2="' + t.y + '"/><text x="' + (left - 6) + '" y="' + (t.y + 4) + '" text-anchor="end">' + esc(t.label) + '</text>'); });
      L.bars.forEach(function (b, i) {
        var last = i === L.bars.length - 1;
        var tip = b.label + ' ' + b.month.slice(0, 4) + ': ' + money0(b.cents);
        svg.push('<a href="' + esc(links[i]) + '"><title>' + esc(tip) + '</title><rect class="bar' + (last ? ' now' : '') + '" x="' + b.x + '" y="' + b.y + '" width="' + b.w + '" height="' + Math.max(b.h, b.cents > 0 ? 2 : 0) + '" rx="2"/></a>');
        if ((L.bars.length - 1 - i) % skipEvery === 0) svg.push('<text x="' + b.cx + '" y="' + (L.plotH + 15) + '" text-anchor="middle">' + esc(b.label) + '</text>');
      });
      svg.push('</svg>');
      el.innerHTML = svg.join('');
    } };
  }
  function lastDay(month) { var y = +month.slice(0, 4), m = +month.slice(5, 7); return month + '-' + pad(new Date(Date.UTC(y, m, 0)).getUTCDate()); }

  register('dashboard', function (ctx) {
    var el = ctx.el;
    put(el, html`<div class="head"><div><h1>Dashboard</h1><p class="sub">Los Angeles time</p></div></div><div class="stats">${[1, 2, 3, 4, 5, 6].map(function () { return html`<div class="stat"><span class="skel" style="width:60%"></span><span class="skel" style="width:40%;height:22px;margin-top:8px"></span></div>`; })}</div>`);
    loadStats(true).then(function (d) {
      var g = d.giving, rangeMonth = '#donations?from=' + d.month_from + '&to=' + d.today, rangeYear = '#donations?from=' + d.year_from + '&to=' + d.today;
      var tiles = [
        ['Raised this month', money0(g.month_cents), g.month_count + (g.month_count === 1 ? ' gift' : ' gifts'), rangeMonth, false],
        ['Raised this year', money0(g.year_cents), g.year_count + (g.year_count === 1 ? ' gift' : ' gifts'), rangeYear, false],
        ['Monthly donors', g.monthly_donors, money0(g.monthly_cents) + ' a month recurring', '#people?tag=' + enc('Monthly donor') + '&sort=monthly&dir=desc', false],
        ['New donors this month', g.new_donors_month, 'first gift since ' + shortDay(d.month_from + 'T12:00:00Z'), '#people?tag=Donor&first_from=' + d.month_from + '&sort=first_gift&dir=desc', false],
        ['Founders seats', d.founders.taken + ' of ' + d.founders.total, (d.founders.total - d.founders.taken) + ' open', '#donations/founders', false],
        ['Upcoming classes', d.classes.upcoming, d.classes.seats_filled + ' of ' + d.classes.seats_total + ' seats filled', '#classes', false],
        ['Pending approvals', d.approvals.pending, d.approvals.ready + ' ready to approve', '#approvals?status=pending', d.approvals.pending > 0],
        ['Unread messages', d.messages.unread, d.messages.read_tracking ? 'concern reports, contact, help widget' : 'open concern reports only', '#messages?read=unread', d.messages.unread > 0],
        ['Newsletter subscribers', d.newsletter.subscribers, 'confirmed', '#people?tag=Newsletter', false],
      ];
      var chart = chartHtml(g.series, g.series.map(function (s) { return '#donations?from=' + s.month + '-01&to=' + lastDay(s.month); }));
      put(el, html`
        <div class="head"><div><h1>Dashboard</h1><p class="sub">${day(new Date().toISOString())}, Los Angeles time</p></div>
          <div class="actions"><a class="btn" href="#people">Find a person</a><a class="btn primary" href="#email">New email</a></div></div>
        ${d.missing.length ? html`<div class="notice">Some numbers are missing because part of the database is not set up yet: ${d.missing.join(', ')}.</div>` : ''}
        <div class="stats three">${tiles.map(function (t) { return html`<a class="stat${t[4] ? ' todo' : ''}" href="${t[3]}"><div class="k">${t[0]}</div><div class="v">${t[1]}</div><div class="s">${t[2]}</div></a>`; })}</div>
        <div class="grid2">
          <section class="panel"><h2>Giving by month<span class="small muted" style="font-weight:400">last 12 months, after refunds</span></h2>${raw(chart.box)}</section>
          <section class="panel"><h2>Next classes<a href="#classes" class="small">All classes</a></h2>
            ${d.classes.next.length ? html`<ul class="list">${d.classes.next.map(function (c) {
              return html`<li><div style="flex:1"><a href="#classes">${c.name}</a><div class="meta">${c.date_text}, ${c.time_text}</div><div class="bar-mini"><i style="width:${c.capacity ? Math.min(100, Math.round(c.confirmed / c.capacity * 100)) : 0}%"></i></div></div>
                <div class="meta nowrap">${c.confirmed} of ${c.capacity}${c.waitlist ? html`<br>${c.waitlist} waiting` : ''}</div></li>`; })}</ul>` : html`<p class="empty">No classes are scheduled.</p>`}
          </section>
        </div>
        <div class="grid2 even">
          <section class="panel"><h2>Recent gifts<a href="#donations" class="small">All donations</a></h2>
            ${d.recent_gifts.length ? html`<div class="tbl-wrap"><table class="tbl"><tbody>${d.recent_gifts.map(function (x) {
              return html`<tr><td class="who-cell">${personLink(x.donor_email, x.donor_name || x.donor_email)}<span class="sub">${fundName(x.fund)}${x.frequency === 'monthly' ? ' · monthly' : ''}</span></td><td class="num"><b>${money(x.amount_cents)}</b><span class="sub">${shortDay(x.paid_at)}</span></td></tr>`; })}</tbody></table></div>` : html`<p class="empty">No gifts yet.</p>`}
          </section>
          <section class="panel"><h2>Recent sign-ups<a href="#approvals" class="small">Approvals</a></h2>
            ${d.recent_signups.length ? html`<div class="tbl-wrap"><table class="tbl"><tbody>${d.recent_signups.map(function (x) {
              return html`<tr><td class="who-cell">${x.email ? personLink(x.email, x.name || x.email) : (x.name || 'No name')}<span class="sub">${x.name ? x.email : ''}</span></td><td class="num">${pill(x.kind, x.kind === 'Account' ? 'info' : 'muted')}<span class="sub">${shortDay(x.at)}</span></td></tr>`; })}</tbody></table></div>` : html`<p class="empty">No sign-ups yet.</p>`}
          </section>
        </div>`);
      var box = $('#chart');
      chart.draw(box);
      var again = debounce(function () { if ($('#chart') === box) chart.draw(box); }, 150);
      window.addEventListener('resize', again);
    }, function (e) { put(el, html`<div class="head"><h1>Dashboard</h1></div><p class="empty">${errText(e)}</p>`); });
  });

  /* ---------- boot ---------- */
  function boot(me) {
    S.me = me;
    $('#who-name').textContent = (me.staff && (me.staff.name || me.staff.email)) || 'Staff';
    $('#who-mail').textContent = (me.staff && me.staff.name && me.staff.email) || '';
    $('#demo-chip').hidden = !DEMO;
    showGate('app');
    $('#menu-btn').addEventListener('click', function () { var o = $('#side').classList.toggle('open'); this.setAttribute('aria-expanded', o ? 'true' : 'false'); });
    $('#pv-close').addEventListener('click', function () { $('#preview').close(); });
    $('#preview').addEventListener('click', function (e) { if (e.target === this) this.close(); });
    $('#signout').addEventListener('click', function () {
      if (DEMO) { location.href = 'index.html'; return; }
      db.auth.signOut().then(function () { location.href = 'index.html'; });
    });
    window.addEventListener('hashchange', route);
    route();
    if (cur.route !== 'dashboard') loadStats(false).catch(function () {});
  }

  window.JDFStaff = {
    register: register, registerTab: registerTab, tabFn: function (route, sub) { return tabsFn[route + '/' + sub]; },
    call: call, people: people, post: post, getMe: function () { return S.me; }, setRevealHours: function (h) { if (S.me) S.me.reveal_hours = h; }, errText: errText, toast: toast, downloadCsv: downloadCsv, refreshBadges: refreshBadges, loadStats: loadStats,
    ensureFunds: ensureFunds, fundName: fundName, fundLabels: fundLabels, openEmailPreview: openEmailPreview, demo: DEMO,
    u: {
      esc: esc, raw: raw, html: html, put: put, $: $, $$: $$, enc: enc, day: day, when: when, shortDay: shortDay, money: money, money0: money0, laToday: laToday, pill: pill, personLink: personLink,
      th: th, bindSort: bindSort, tabsBar: tabsBar, pager: pager, bindPager: bindPager, skeleton: skeleton, syncHash: syncHash, debounce: debounce, readForm: readForm,
      rangeFor: rangeFor, emailSummary: emailSummary, buildFilters: buildFilters, tagKind: tagKind, nextSort: nextSort, ERR: ERR,
    },
  };

  function start() {
    if (DEMO) { call('me').then(boot, function (e) { $('#gate-error').textContent = 'Demo server: ' + errText(e); showGate('error'); }); return; }
    if (!cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY || !window.supabase) { showGate('offline'); return; }
    db = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);
    db.auth.getSession().then(function (r) {
      if (!r.data.session) { location.href = 'account.html'; return; }
      call('me').then(boot, function (e) {
        if (e.code === 'not_staff') return showGate('denied');
        if (e.code === 'not_signed_in') { location.href = 'account.html'; return; }
        $('#gate-error').textContent = errText(e); showGate('error');
      });
    });
  }
  // The other views register in their own files, loaded after this one; start once every script has run.
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else setTimeout(start, 0);
})();
