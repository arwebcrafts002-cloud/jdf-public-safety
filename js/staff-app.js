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

  var EMAIL_NAMES = { changes: 'Change emails', cancellations: 'Cancellation emails', promotions: 'Waitlist seat emails', reminders: 'Reminders',
    confirmations: 'Class confirmations', announcement: 'New-date emails to the interest list' };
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

  /* ---------- tags (lane X): multi-select filter, bulk tagging, the profile tag editor ---------- */
  // With two or more tags chosen, the list shows people with ANY of them unless staff switch to ALL.
  var TAG_MATCH_DEFAULT = 'any';
  var BULK_CHUNK = 1000;   // people per bulk call; the server refuses more
  var BULK_TAGS_MAX = 10;  // tags per bulk call, the same limit as the server
  // The tags set from the data. The server names them in lower case ('donor'); these are the words staff see.
  var AUTO_TAGS = ['donor', 'monthly donor', 'founders club', 'member', 'class attendee', 'newsletter', 'alerts opt-in'];
  var TAG_LABELS = { donor: 'Donor', 'monthly donor': 'Monthly donor', 'founders club': 'Founders Club', member: 'Member (any status)', 'class attendee': 'Class attendee', newsletter: 'Newsletter', 'alerts opt-in': 'Alerts opt-in' };
  var tagLabel = function (v) { return TAG_LABELS[String(v)] || String(v); };
  var low = function (v) { return String(v == null ? '' : v).trim().toLowerCase(); };
  // A tag list from an array or from 'a,b' (the address-bar form): trimmed, no blanks, one of each (letter case ignored).
  function tagList(v) {
    var a = Array.isArray(v) ? v : (v == null || v === '' ? [] : String(v).split(','));
    var seen = {}, out = [];
    a.forEach(function (t) { t = String(t == null ? '' : t).trim(); if (t && !seen[low(t)]) { seen[low(t)] = 1; out.push(t); } });
    return out;
  }
  // The tag filter from the address bar: tags=a,b and match=all, plus the older single tag=Donor (Dashboard links, bookmarks).
  function readTags(q) {
    q = q || {};
    var m = q.match === 'all' || q.match === 'any' ? q.match : TAG_MATCH_DEFAULT;
    return { tags: tagList(tagList(q.tags).concat(tagList(q.tag))), match: m };
  }
  // ...and back: defaults are left out so the address stays short.
  function tagsHash(tags, match) {
    var t = tagList(tags);
    return { tag: '', tags: t.join(','), match: t.length && match && match !== TAG_MATCH_DEFAULT ? match : '' };
  }
  // The same cleaning the server does (api/admin-people.js cleanTag), so the picker shows what will be saved.
  function cleanTagText(v) {
    return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f<>"\\,()]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
  }
  // Tags made from the data (Donor, Member: approved, Founders Club #3) cannot be added by hand.
  function isAutoTag(v) { return AUTO_TAGS.indexOf(low(v).split(':')[0].replace(/ #.*$/, '')) >= 0; }
  // What the tag picker lists for a search: options whose words contain the search, and (when new tags are allowed)
  // a "new tag" choice when the cleaned search is not already a tag. options: [{ value, count, auto }].
  function pickerItems(options, query, allowNew) {
    var qq = low(query), items = (options || []).filter(function (o) { return !qq || low(tagLabel(o.value)).indexOf(qq) >= 0 || low(o.value).indexOf(qq) >= 0; });
    var make = allowNew ? cleanTagText(query) : '';
    var exists = make && (options || []).some(function (o) { return low(o.value) === low(make) || low(tagLabel(o.value)) === low(make); });
    return { items: items, create: make && !exists && !isAutoTag(make) ? make : '', automatic: !!(make && !exists && isAutoTag(make)) };
  }
  // Use the spelling of a tag that already exists ("board contact" becomes "Board contact").
  function canonTag(v, options) {
    var hit = (options || []).filter(function (o) { return low(o.value) === low(v) || low(tagLabel(o.value)) === low(v); })[0];
    return hit ? hit.value : v;
  }
  function chunks(list, n) { var out = []; for (var i = 0; i < list.length; i += n) out.push(list.slice(i, i + n)); return out; }

  // Rows picked for a bulk action. Either single rows (on any page), or "every person that matches the filters"
  // (all: true, with `except` holding rows unticked since). total is the number that matched when chosen.
  function makeSelection() {
    var s = { all: false, total: 0, picked: {}, except: {} };
    s.has = function (e) { return s.all ? !s.except[e] : !!s.picked[e]; };
    s.set = function (e, on) {
      if (s.all) { if (on) delete s.except[e]; else s.except[e] = 1; }
      else if (on) s.picked[e] = 1; else delete s.picked[e];
    };
    s.setMany = function (list, on) { list.forEach(function (e) { s.set(e, on); }); };
    s.selectAll = function (total) { s.all = true; s.total = Math.max(0, Number(total) || 0); s.picked = {}; s.except = {}; };
    s.clear = function () { s.all = false; s.total = 0; s.picked = {}; s.except = {}; };
    s.count = function () { return s.all ? Math.max(0, s.total - Object.keys(s.except).length) : Object.keys(s.picked).length; };
    s.emails = function () { return Object.keys(s.all ? {} : s.picked); };
    s.left = function () { return Object.keys(s.except); };
    // The box in the header: 'all' when every row on the page is picked, 'some', or 'none'.
    s.pageState = function (list) {
      var n = list.filter(s.has).length;
      return !list.length || !n ? 'none' : n === list.length ? 'all' : 'some';
    };
    return s;
  }
  // What a finished bulk change says. r adds up the answers of every call: { op, tags, people, changed, not_found }.
  function bulkSummary(r) {
    var n = function (x) { return Number(x || 0).toLocaleString('en-US'); }, ppl = function (x) { return n(x) + (x === 1 ? ' person' : ' people'); };
    var names = r.tags.map(tagLabel), list = names.length < 3 ? names.join(' and ') : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
    var them = names.length === 1 ? 'it' : 'them', rest = Math.max(0, (r.people || 0) - (r.changed || 0));
    var text = r.op === 'add'
      ? 'Added ' + list + ' to ' + ppl(r.changed) + '.' + (rest ? ' ' + ppl(rest) + ' already had ' + them + '.' : '')
      : 'Removed ' + list + ' from ' + ppl(r.changed) + '.' + (rest ? ' ' + ppl(rest) + ' did not have ' + them + '.' : '');
    if (r.not_found) text += ' ' + ppl(r.not_found) + ' could not be found. Reload the list.';
    return text;
  }

  // Form fields to the request the People list expects: blank fields are left out, the tag filter becomes a list
  // (tags, or the older single tag), and with two or more tags the match ('any' or 'all') is always sent.
  function buildFilters(fields) {
    var out = {};
    ['q', 'fund', 'status', 'amount_min', 'amount_max', 'from', 'to', 'first_from', 'sort', 'dir'].forEach(function (k) {
      var v = fields[k] == null ? '' : String(fields[k]).trim();
      if (v !== '') out[k] = v;
    });
    var tags = tagList(tagList(fields.tags).concat(tagList(fields.tag)));
    if (tags.length) out.tags = tags;
    if (tags.length > 1) out.match = fields.match === 'all' || fields.match === 'any' ? fields.match : TAG_MATCH_DEFAULT;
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
  var ROUTES = ['dashboard', 'people', 'donations', 'merch', 'ambassadors', 'classes', 'approvals', 'messages', 'email', 'gallery', 'testimonials', 'settings'];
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

  /* ---------- paging (lane R): 25 rows per page by default, 25, 50 or 100 to choose ---------- */
  var PAGE_SIZES = [25, 50, 100], PAGE_SIZE = 25;
  // Page state from the address bar. There the page is 1-based ('page=2'); in code it is 0-based. A size that is
  // not on offer falls back to 25. `prefix` keeps two lists on one screen apart ('g' reads gpage and gsize).
  function readPage(q, prefix) {
    var p = prefix || '', size = Number((q || {})[p + 'size']), page = parseInt((q || {})[p + 'page'], 10);
    return { page: page > 1 ? page - 1 : 0, size: PAGE_SIZES.indexOf(size) >= 0 ? size : PAGE_SIZE };
  }
  // The address-bar form of a page state. Defaults are left out so a first page keeps a short address.
  function pageHash(st, prefix) {
    var p = prefix || '', o = {};
    o[p + 'page'] = st.page > 0 ? String(st.page + 1) : '';
    o[p + 'size'] = st.size && st.size !== PAGE_SIZE ? String(st.size) : '';
    return o;
  }
  // Where a page sits in the whole list: "Showing 26 to 50 of 312", and whether Previous and Next can move.
  function pageInfo(page, size, total) {
    total = Math.max(0, Number(total) || 0);
    var pages = Math.max(1, Math.ceil(total / size)), n = function (x) { return x.toLocaleString('en-US'); };
    page = Math.min(Math.max(0, page || 0), pages - 1);
    var from = total ? page * size + 1 : 0, to = Math.min(total, (page + 1) * size);
    return { page: page, pages: pages, from: from, to: to, total: total, prev: page > 0, next: to < total, text: total ? 'Showing ' + n(from) + ' to ' + n(to) + ' of ' + n(total) : '' };
  }
  // After a change of rows per page, stay on the page that holds the first row that was on screen.
  function resizePage(page, oldSize, newSize) { return Math.floor((page || 0) * oldSize / newSize); }
  // A click on Previous or Next, or a new rows-per-page choice, applied to `st`. True when the page changed.
  function pageEvent(e, st) {
    var t = e && e.target && e.target.closest ? e.target : null;
    var b = t && e.type === 'click' && t.closest('button[data-page]');
    if (b) {
      if (b.disabled) return false;
      st.page = Math.max(0, st.page + Number(b.getAttribute('data-page')));
      return true;
    }
    var s = t && e.type === 'change' && t.closest('select[data-size]');
    if (s) {
      var n = Number(s.value);
      if (PAGE_SIZES.indexOf(n) < 0 || n === st.size) return false;
      st.page = resizePage(st.page, st.size, n); st.size = n;
      return true;
    }
    return false;
  }
  // The server moves a page that is past the end back to the last page; follow it. True when the page moved.
  function settlePage(st, r) {
    if (!r || typeof r.offset !== 'number' || !st.size) return false;
    var p = Math.floor(r.offset / st.size);
    if (p === st.page) return false;
    st.page = p;
    return true;
  }

  var tagsU = { TAG_MATCH_DEFAULT: TAG_MATCH_DEFAULT, BULK_CHUNK: BULK_CHUNK, BULK_TAGS_MAX: BULK_TAGS_MAX, AUTO_TAGS: AUTO_TAGS, tagLabel: tagLabel, tagList: tagList, readTags: readTags, tagsHash: tagsHash, cleanTagText: cleanTagText,
    isAutoTag: isAutoTag, pickerItems: pickerItems, canonTag: canonTag, chunks: chunks, makeSelection: makeSelection, bulkSummary: bulkSummary };
  var util = Object.assign({ rangeFor: rangeFor, emailSummary: emailSummary, buildFilters: buildFilters, tagKind: tagKind, parseHash: parseHash, buildHash: buildHash, nextSort: nextSort, niceMax: niceMax, chartLayout: chartLayout, compactMoney: compactMoney,
    PAGE_SIZES: PAGE_SIZES, PAGE_SIZE: PAGE_SIZE, readPage: readPage, pageHash: pageHash, pageInfo: pageInfo, resizePage: resizePage, pageEvent: pageEvent, settlePage: settlePage }, tagsU);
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
      if (!s) { location.href = 'account.html?next=staff'; throw Object.assign(new Error('signed_out'), { code: 'not_signed_in' }); }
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
    staff_account: 'This is a staff account. Remove staff access first, under Settings, Staff.', bad_email: 'That does not look like an email address.', invite_failed: 'The invitation could not be sent. Try again in a minute.', email_not_confirmed: 'This member has not confirmed their email address yet, so they cannot be approved.',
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
    too_many_tags: 'Choose up to 10 tags at a time.', no_people: 'Select at least one person first.',
    too_many_people: 'A bulk change can cover up to 1,000 people at a time. Reload the page and try again.',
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
  // The bar under a long list: "Showing 26 to 50 of 312", rows per page, Previous and Next. `st` holds page
  // (0-based) and size. A list that fits on one page of 25 shows only the count.
  function pager(st, total, label) {
    var i = pageInfo(st.page, st.size, total);
    if (!i.total) return html``;
    var ctl = i.total > PAGE_SIZES[0] ? html`<div class="pg-ctl">
        <label class="pg-size">Rows per page <select data-size>${PAGE_SIZES.map(function (n) { return html`<option value="${n}"${n === st.size ? raw(' selected') : ''}>${n}</option>`; })}</select></label>
        <span class="pg-of">Page ${i.page + 1} of ${i.pages}</span>
        <button type="button" class="btn sm" data-page="-1"${i.prev ? '' : raw(' disabled')}><span aria-hidden="true">&larr;</span> Previous</button>
        <button type="button" class="btn sm" data-page="1"${i.next ? '' : raw(' disabled')}>Next <span aria-hidden="true">&rarr;</span></button></div>` : '';
    return html`<nav class="pager" aria-label="${label || 'Pages'}"><p class="pg-info">${i.text}</p>${ctl}</nav>`;
  }
  // Draw the pager into `box`. If a pager control had the focus, the same control keeps it (or the other arrow
  // when this one is now at the end), so paging by keyboard does not lose its place.
  function showPager(box, st, total, label) {
    var a = document.activeElement, had = a && box.contains(a) ? (a.getAttribute('data-page') || (a.hasAttribute('data-size') ? 'size' : '')) : '';
    put(box, pager(st, total, label));
    if (!had) return;
    var to = had === 'size' ? $('select[data-size]', box) : $('button[data-page="' + had + '"]:not([disabled])', box) || $('button[data-page]:not([disabled])', box);
    if (to) to.focus({ preventScroll: true });
  }
  // Previous, Next and rows per page on `root` change `st` and call reload(true): a page change is a new
  // history entry, so Back returns to the page before. `top` (an element, optional) is scrolled into view
  // instead of the top of the window, for a list in the middle of a screen.
  function bindPager(root, st, reload, top) {
    function on(e) {
      if (!pageEvent(e, st)) return;
      reload(true);
      if (!top) { window.scrollTo({ top: 0 }); return; }
      if (top.getBoundingClientRect().top < 0) top.scrollIntoView({ block: 'start' });
    }
    root.addEventListener('click', on);
    root.addEventListener('change', on);
  }
  var skeleton = function (rows, cols) {
    var r = [];
    for (var i = 0; i < rows; i++) { var c = []; for (var j = 0; j < cols; j++) c.push('<td><span class="skel" style="width:' + (40 + ((i * 7 + j * 13) % 50)) + '%"></span></td>'); r.push('<tr>' + c.join('') + '</tr>'); }
    return raw(r.join(''));
  };
  // Keep the address bar in step with a list's filters and page. Filters and sorting replace the current
  // history entry; `push` (a new page) adds one, so Back goes to the page before, and Back from a profile
  // returns to the same page with the same filters.
  function syncHash(route, sub, q, push) {
    var h = buildHash(route, sub, q);
    if (location.hash === h) return;
    if (push) history.pushState(null, '', h); else history.replaceState(null, '', h);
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

  var TITLES = { dashboard: 'Dashboard', people: 'People', donations: 'Donations', merch: 'Merch', ambassadors: 'Ambassadors', classes: 'Classes', approvals: 'Approvals', messages: 'Messages', email: 'Email', gallery: 'Photos and press', testimonials: 'Testimonials', settings: 'Settings' };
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
      if (window.JDFStaffEmail) window.JDFStaffEmail.show({ token: token, onDenied: function () { showGate('denied'); }, q: p.q });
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
        ['Pending approvals', d.approvals.pending, d.approvals.ready + ' ready to approve' + ((d.requests || {}).accounts ? ', ' + d.requests.accounts + ' asked for a class' : ''), '#approvals?status=pending', d.approvals.pending > 0],
        ['Open class requests', (d.requests || {}).open || 0, 'from accounts waiting for approval', '#approvals?status=pending&requests=1', ((d.requests || {}).open || 0) > 0],
        ['Class interest list', (d.requests || {}).interest || 0, 'want to hear about new dates', '#classes/interest', false],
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
    u: Object.assign({
      esc: esc, raw: raw, html: html, put: put, $: $, $$: $$, enc: enc, day: day, when: when, shortDay: shortDay, money: money, money0: money0, laToday: laToday, pill: pill, personLink: personLink,
      th: th, bindSort: bindSort, tabsBar: tabsBar, pager: pager, showPager: showPager, bindPager: bindPager, skeleton: skeleton, syncHash: syncHash, debounce: debounce, readForm: readForm,
      rangeFor: rangeFor, emailSummary: emailSummary, buildFilters: buildFilters, tagKind: tagKind, nextSort: nextSort, ERR: ERR,
      PAGE_SIZES: PAGE_SIZES, PAGE_SIZE: PAGE_SIZE, readPage: readPage, pageHash: pageHash, pageInfo: pageInfo, pageEvent: pageEvent, settlePage: settlePage,
    }, tagsU),
  };

  function start() {
    if (DEMO) { call('me').then(boot, function (e) { $('#gate-error').textContent = 'Demo server: ' + errText(e); showGate('error'); }); return; }
    if (!cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY || !window.supabase) { showGate('offline'); return; }
    db = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);
    db.auth.getSession().then(function (r) {
      if (!r.data.session) { location.href = 'account.html?next=staff'; return; }
      call('me').then(boot, function (e) {
        if (e.code === 'not_staff') return showGate('denied');
        if (e.code === 'not_signed_in') { location.href = 'account.html?next=staff'; return; }
        $('#gate-error').textContent = errText(e); showGate('error');
      });
    });
  }
  // The other views register in their own files, loaded after this one; start once every script has run.
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else setTimeout(start, 0);
})();
