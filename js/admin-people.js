/* ============================================================
   JDF PUBLIC SAFETY: STAFF PEOPLE (CRM)
   Drives admin-people.html: a searchable, filterable list of people with a profile drawer, free tags,
   notes, merge, CSV, and the Square history import. Also, on admin.html, the one "class address
   reveal hours" setting (body data-portal="admin").
   Every read and write goes through /api/admin-people (and /api/admin-square-sync), which re-check on the
   server, on every call, that the signed-in person is approved staff. This page holds only the publishable
   key and the staff member's own session. It never sees a secret key.
   Needs js/config.js and the Supabase JS client loaded first.
   ============================================================ */
(function () {
  'use strict';

  var TZ = 'America/Los_Angeles';
  var pad = function (n) { return String(n).padStart(2, '0'); };

  /* ---------- pure helpers (also loaded by tests/g) ---------- */
  function rangeFor(which, today) {
    var y = +today.slice(0, 4), m = +today.slice(5, 7);
    if (which === 'last-month') {
      var ly = m === 1 ? y - 1 : y, lm = m === 1 ? 12 : m - 1;
      return { from: ly + '-' + pad(lm) + '-01', to: ly + '-' + pad(lm) + '-' + pad(new Date(Date.UTC(ly, lm, 0)).getUTCDate()) };
    }
    if (which === 'year') return { from: y + '-01-01', to: today };
    return { from: '', to: '' };
  }
  // Form fields to the request the server expects: blank fields are left out, a tag filter becomes a list.
  function buildFilters(fields) {
    var out = {};
    ['q', 'fund', 'amount_min', 'amount_max', 'from', 'to', 'sort'].forEach(function (k) {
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
  var util = { rangeFor: rangeFor, buildFilters: buildFilters, tagKind: tagKind };
  if (typeof module === 'object' && module.exports) { module.exports = util; return; }

  /* ---------- page setup ---------- */
  var cfg = window.JDF_CONFIG || {};
  var page = document.body.getAttribute('data-portal');
  var $ = function (s, c) { return (c || document).querySelector(s); };
  var $$ = function (s, c) { return Array.prototype.slice.call((c || document).querySelectorAll(s)); };
  var esc = function (v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var show = function (id) { $$('[data-view]').forEach(function (v) { v.hidden = v.getAttribute('data-view') !== id; }); };
  var say = function (el, text, bad) { if (!el) return; el.textContent = text || ''; el.className = 'p-msg' + (text ? (bad ? ' bad' : ' ok') : ''); };

  if (page !== 'admin-people' && !(page === 'admin' && $('#a-reveal-form'))) return;
  if (!cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY || !window.supabase) { if (page === 'admin-people') show('offline'); return; }
  var db = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);

  function token() {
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
        var name = (/filename="([^"]+)"/.exec(r.headers.get('content-disposition') || '') || [])[1] || 'jdf-people.csv';
        return r.blob().then(function (b) { return { blob: b, filename: name }; });
      }
      return r.json().catch(function () { return { ok: false, error: 'bad_response' }; }).then(function (j) {
        if (!r.ok || !j.ok) throw Object.assign(new Error(j.error || 'failed'), { code: j.error || 'failed', status: r.status, info: j });
        return j;
      });
    });
  }
  var call = function (action, params, csv) { return post('/api/admin-people', Object.assign({}, params || {}, { action: action }), csv); };

  var ERR = {
    not_signed_in: 'Your session ended. Sign in again.', not_staff: 'This account is not a staff account.',
    email_not_confirmed: 'Confirm your email address first.', not_configured: 'The server is not connected to the database yet.',
    table_missing: 'The database update for People is not applied yet', column_missing: 'The database needs an update before this works',
    bad_email: 'That is not a valid email address.', same_person: 'Those are the same person already.', bad_tag: 'Type a tag of up to 40 characters.',
    tag_is_automatic: 'That tag is set automatically from the data. Choose a different name.', bad_hours: 'Enter a whole number of hours from 1 to 336.',
    not_found: 'That person was not found.', too_many_rows: 'Too many rows for one file. Narrow the filters.', confirm_required: 'Tick the confirmation first.',
    square_not_configured: 'The server has no Square access token set.', failed: 'Something went wrong on the server. Try again.',
    unknown_action: 'This screen is newer than the server. Reload the page.', bad_response: 'The server sent an unexpected answer. Try again.',
  };
  function errText(e) {
    var t = ERR[e && e.code] || ERR.failed, info = (e && e.info) || {};
    if (e && e.code === 'table_missing' && info.table) t += ' (' + info.table + ')';
    return /[.)]$/.test(t) ? t : t + '.';
  }

  var fmt = function (iso, o) { return iso ? new Date(iso).toLocaleString('en-US', Object.assign({ timeZone: TZ }, o)) : ''; };
  var day = function (iso) { return fmt(iso, { month: 'short', day: 'numeric', year: 'numeric' }); };
  var when = function (iso) { return fmt(iso, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }); };
  var money = function (c) { return '$' + ((Number(c) || 0) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };
  var laToday = function () { return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); };
  var pill = function (text, kind) { return '<span class="p-pill ' + kind + '">' + esc(text) + '</span>'; };
  var empty = function (cols, text) { return '<tr><td colspan="' + cols + '" class="a-small">' + esc(text) + '</td></tr>'; };

  /* ============================================================
     admin.html: class address reveal hours (a staff setting)
     ============================================================ */
  if (page === 'admin') {
    var rf = $('#a-reveal-form'), rmsg = $('#a-reveal-msg');
    db.auth.getSession().then(function (r) {
      if (!r.data.session) return;
      call('reveal.get').then(function (j) { rf.hours.value = j.hours; }, function () { /* staff gate on the page itself handles the rest */ });
    });
    rf.addEventListener('submit', function (e) {
      e.preventDefault();
      say(rmsg, 'Saving…');
      call('reveal.set', { hours: Number(rf.hours.value) }).then(function (j) {
        say(rmsg, 'Saved. A confirmed member now sees the address ' + j.hours + ' hours before class, and the reminder email goes out then.');
        $$('[data-reveal-text]').forEach(function (el) { el.textContent = j.hours + ' hours'; });
      }, function (err) { say(rmsg, errText(err), true); });
    });
    return;
  }

  /* ============================================================
     admin-people.html
     ============================================================ */
  var msg = $('#pp-msg');
  var PAGE = 100, offset = 0, lastFilters = {}, current = null;

  function guard() {
    return db.auth.getSession().then(function (r) {
      if (!r.data.session) { location.href = 'account.html'; return null; }
      return call('list', { limit: 1 }).then(function () { return true; }, function (e) {
        if (e.code === 'not_staff' || e.code === 'email_not_confirmed') { show('denied'); return false; }
        if (e.code === 'table_missing') { $('#pp-error-text').textContent = errText(e); show('error'); return false; }
        $('#pp-error-text').textContent = errText(e); show('error'); return false;
      });
    });
  }

  function formFilters() {
    var f = $('#pp-filters'), o = {};
    ['q', 'tag', 'fund', 'amount_min', 'amount_max', 'from', 'to', 'sort'].forEach(function (k) { o[k] = f.elements[k] ? f.elements[k].value : ''; });
    return buildFilters(o);
  }

  function rowHtml(p) {
    var tags = (p.tags || []).map(function (t) { return pill(t + (t === 'Founders Club' && p.founder_number ? ' #' + p.founder_number : ''), tagKind(t)); })
      .concat((p.staff_tags || []).map(function (t) { return pill(t, 'muted'); })).join('');
    var given = p.range_cents !== undefined ? p.range_cents : p.lifetime_cents;
    return '<tr><td><button type="button" class="pp-name" data-person="' + esc(p.email) + '">' + esc(p.name || p.email) + '</button>' +
      (p.name ? '<span class="pp-sub">' + esc(p.email) + '</span>' : '') + (p.has_note ? '<span class="pp-sub">Has a note</span>' : '') + '</td>' +
      '<td><div class="pp-tags">' + (tags || '<span class="a-small">None yet</span>') + '</div></td>' +
      '<td>' + esc(p.range_gifts !== undefined ? p.range_gifts : p.gifts) + '</td><td class="pp-money">' + (given ? money(given) : '') + '</td>' +
      '<td class="pp-money">' + (p.this_year_cents ? money(p.this_year_cents) : '') + '</td><td class="pp-money">' + (p.active_monthly_cents ? money(p.active_monthly_cents) + '/mo' : '') + '</td>' +
      '<td>' + esc(day(p.last_gift_at)) + '</td></tr>';
  }

  function loadList() {
    $('#pp-rows').innerHTML = empty(7, 'Loading…');
    return call('list', Object.assign({}, lastFilters, { limit: PAGE, offset: offset })).then(function (j) {
      fillTagOptions(j);
      $('#pp-rows').innerHTML = j.rows.length ? j.rows.map(rowHtml).join('') : empty(7, 'No one matches these filters.');
      $('#pp-given-h').textContent = j.ranged ? 'Given in range' : 'Given';
      $('#pp-range-note').hidden = !j.ranged;
      $('#pp-total').textContent = j.total + (j.total === 1 ? ' person' : ' people') + ' · ' + money(j.ranged ? j.totals.range_cents : j.totals.lifetime_cents) + (j.ranged ? ' in range' : ' given') +
        (j.totals.monthly_cents ? ' · ' + money(j.totals.monthly_cents) + ' a month' : '');
      $('#pp-page').textContent = j.total ? 'Showing ' + (offset + 1) + ' to ' + Math.min(offset + PAGE, j.total) + ' of ' + j.total : '';
      $('#pp-prev').disabled = offset === 0; $('#pp-next').disabled = offset + PAGE >= j.total;
    }, function (e) { $('#pp-rows').innerHTML = empty(7, errText(e)); });
  }

  var tagsFilled = false;
  function fillTagOptions(j) {
    var sel = $('#pp-tag'), keep = sel.value;
    var opts = (j.all_tags || []).map(function (t) { return t; }).concat(['Member: approved', 'Member: pending', 'Member: blocked'], j.staff_tags || []);
    var html = '<option value="">Any</option>' + opts.filter(function (v, i) { return opts.indexOf(v) === i; }).map(function (t) { return '<option>' + esc(t) + '</option>'; }).join('');
    if (!tagsFilled || sel.options.length !== opts.length + 1) { sel.innerHTML = html; sel.value = keep; tagsFilled = true; }
  }
  function fillFunds() {
    db.from('funds').select('slug,label').order('sort').then(function (r) {
      $('#pp-fund').innerHTML = '<option value="">Any</option>' + (r.data || []).map(function (f) { return '<option value="' + esc(f.slug) + '">' + esc(f.label) + '</option>'; }).join('');
    });
  }

  $('#pp-filters').addEventListener('submit', function (e) { e.preventDefault(); offset = 0; lastFilters = formFilters(); loadList(); });
  $('#pp-clear').addEventListener('click', function () { $('#pp-filters').reset(); offset = 0; lastFilters = {}; loadList(); });
  $$('[data-quick]').forEach(function (b) {
    b.addEventListener('click', function () {
      var r = rangeFor(b.getAttribute('data-quick'), laToday()), f = $('#pp-filters');
      f.elements.from.value = r.from; f.elements.to.value = r.to; offset = 0; lastFilters = formFilters(); loadList();
    });
  });
  $('#pp-prev').addEventListener('click', function () { offset = Math.max(0, offset - PAGE); loadList(); });
  $('#pp-next').addEventListener('click', function () { offset += PAGE; loadList(); });
  $('#pp-csv').addEventListener('click', function () {
    say(msg, 'Preparing the file…');
    call('list', Object.assign({}, formFilters(), { format: 'csv' }), true).then(function (r) {
      var url = URL.createObjectURL(r.blob), a = document.createElement('a');
      a.href = url; a.download = r.filename; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 5000);
      say(msg, 'Downloaded ' + r.filename + '. It holds personal information: keep it private and delete it when you are done.');
    }, function (e) { say(msg, errText(e), true); });
  });
  $$('[data-tab]').forEach(function (a) {
    a.addEventListener('click', function (e) { e.preventDefault(); history.replaceState(null, '', '#' + a.getAttribute('data-tab')); tab(a.getAttribute('data-tab')); });
  });
  function tab(id) {
    $$('[data-tab]').forEach(function (a) { if (a.getAttribute('data-tab') === id) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
    $$('[data-panel]').forEach(function (p) { p.hidden = p.getAttribute('data-panel') !== id; });
  }

  /* ---------- the profile drawer ---------- */
  function openDrawer(email) {
    current = email;
    $('#pp-drawer').hidden = false; $('#pp-scrim').hidden = false;
    $('#pp-d-body').innerHTML = '<p class="p-empty">Loading…</p>';
    $('#pp-d-title').textContent = email;
    call('get', { email: email }).then(function (j) { drawProfile(j); }, function (e) { $('#pp-d-body').innerHTML = '<p class="p-empty">' + esc(errText(e)) + '</p>'; });
    $('#pp-d-close').focus();
  }
  function closeDrawer() { $('#pp-drawer').hidden = true; $('#pp-scrim').hidden = true; current = null; }
  $('#pp-d-close').addEventListener('click', closeDrawer);
  $('#pp-scrim').addEventListener('click', closeDrawer);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && current) closeDrawer(); });
  $('#pp-rows').addEventListener('click', function (e) { var em = e.target.getAttribute('data-person'); if (em) openDrawer(em); });

  function drawProfile(j) {
    var p = j.person;
    $('#pp-d-title').textContent = p.name || p.email;
    var tags = (p.tags || []).map(function (t) { return pill(t + (t === 'Founders Club' && p.founder_number ? ' #' + p.founder_number : ''), tagKind(t)); }).join('');
    var staffTags = (p.staff_tags || []).map(function (t) {
      return '<span class="p-pill muted">' + esc(t) + '<button type="button" class="pp-tag-x" data-tag-del="' + esc(t) + '" aria-label="Remove tag ' + esc(t) + '">×</button></span>';
    }).join('');
    var gifts = j.gifts.map(function (g) {
      return '<tr><td>' + esc(day(g.paid_at)) + '</td><td>' + esc(g.fund_label) + '</td><td>' + (g.frequency === 'monthly' ? 'Monthly' : 'One-time') + '</td>' +
        '<td class="pp-money">' + money(g.amount_cents) + (g.refunded_cents ? '<span class="pp-sub">refunded ' + money(g.refunded_cents) + '</span>' : '') + '</td>' +
        '<td>' + esc(g.status) + (g.founder_number ? ' ' + pill('Seat ' + g.founder_number, 'info') : '') + (g.source === 'square-import' ? ' ' + pill('imported', 'muted') : '') + '</td></tr>';
    }).join('');
    var subs = j.subscriptions.map(function (s) {
      return '<tr><td>' + money(s.amount_cents) + '/mo' + (s.pending_amount_cents ? '<span class="pp-sub">changing to ' + money(s.pending_amount_cents) + '</span>' : '') + '</td><td>' + esc(s.fund) + '</td><td>' + esc(s.status) + (s.canceled_at ? ' (ended ' + esc(day(s.canceled_at)) + ')' : '') + '</td><td>' + esc(day(s.created_at)) + '</td></tr>';
    }).join('');
    var classes = j.classes.map(function (c) {
      return '<tr><td>' + esc(c.title || 'Class') + '</td><td>' + esc(c.starts_at ? when(c.starts_at) : '') + '</td><td>' + esc(c.status) + '</td></tr>';
    }).join('');
    var msgs = j.messages.map(function (m) {
      return '<div><b>' + esc(m.source === 'help-widget' ? 'Help widget' : 'Contact form') + (m.topic ? ': ' + esc(m.topic) : '') + '</b> <span class="a-small">' + esc(when(m.at)) + '</span><div class="pp-msgbox">' + esc(m.message) + '</div></div>';
    }).join('');
    var concerns = j.concerns.map(function (c) {
      return '<tr><td>' + esc(day(c.created_at)) + '</td><td>' + esc(c.concern_type || '') + '</td><td>' + esc(c.status) + '</td></tr>';
    }).join('');
    var aliases = j.addresses.filter(function (a) { return a !== p.email; }).map(function (a) {
      return '<li>' + esc(a) + ' <button type="button" class="p-link" data-unmerge="' + esc(a) + '">Separate again</button></li>';
    }).join('');

    $('#pp-d-body').innerHTML =
      '<p class="a-small" style="margin:0;"><a href="mailto:' + esc(p.email) + '">' + esc(p.email) + '</a>' + (p.phone ? ' · ' + esc(p.phone) : '') + '</p>' +
      '<div class="pp-tags" style="margin-top:12px;">' + (tags || '<span class="a-small">No automatic tags yet</span>') + '</div>' +
      '<dl class="pp-kv"><div><dt>Given, all time</dt><dd>' + money(p.lifetime_cents) + '</dd></div><div><dt>This year</dt><dd>' + money(p.this_year_cents) + '</dd></div>' +
      '<div><dt>Gifts</dt><dd>' + esc(p.gifts) + '</dd></div><div><dt>First gift</dt><dd>' + esc(day(p.first_gift_at) || 'None') + '</dd></div><div><dt>Last gift</dt><dd>' + esc(day(p.last_gift_at) || 'None') + '</dd></div>' +
      '<div><dt>Monthly now</dt><dd>' + (p.active_monthly_cents ? money(p.active_monthly_cents) : 'None') + '</dd></div></dl>' +

      '<div class="pp-sec"><h3>Your tags</h3><div class="pp-tags">' + (staffTags || '<span class="a-small">None yet</span>') + '</div>' +
      '<form class="pp-inline" id="pp-tag-form"><input type="text" name="tag" maxlength="40" placeholder="Add a tag, for example Board contact" aria-label="New tag"><button class="btn gold a-btn" type="submit">Add tag</button></form></div>' +

      '<div class="pp-sec"><h3>Note</h3><form id="pp-note-form"><textarea class="pp-note" name="note" maxlength="8000" aria-label="Note about this person">' + esc(p.note) + '</textarea>' +
      '<div class="pp-inline"><button class="btn gold a-btn" type="submit">Save note</button><span class="a-small">Only staff see this.</span></div></form></div>' +

      '<div class="pp-sec"><h3>Gifts (' + j.gifts.length + ')</h3>' + (gifts ? '<div class="p-scroll"><table class="p-table"><thead><tr><th>Date</th><th>Fund</th><th>Type</th><th>Amount</th><th>Status</th></tr></thead><tbody>' + gifts + '</tbody></table></div>' : '<p class="a-small">No gifts.</p>') + '</div>' +
      (subs ? '<div class="pp-sec"><h3>Monthly gifts</h3><div class="p-scroll"><table class="p-table"><thead><tr><th>Amount</th><th>Fund</th><th>Status</th><th>Started</th></tr></thead><tbody>' + subs + '</tbody></table></div></div>' : '') +
      '<div class="pp-sec"><h3>Classes (' + j.classes.length + ')</h3>' + (classes ? '<div class="p-scroll"><table class="p-table"><thead><tr><th>Class</th><th>When</th><th>Seat</th></tr></thead><tbody>' + classes + '</tbody></table></div>' : '<p class="a-small">No class registrations.</p>') + '</div>' +
      '<div class="pp-sec"><h3>Messages (' + j.messages.length + ')</h3>' + (msgs || '<p class="a-small">No messages.</p>') + '</div>' +
      '<div class="pp-sec"><h3>Concern reports (' + j.concerns.length + ')</h3>' + (concerns ? '<p class="a-small">Date, type and status only. Open the report on the Staff tools page.</p><div class="p-scroll"><table class="p-table"><thead><tr><th>Date</th><th>Type</th><th>Status</th></tr></thead><tbody>' + concerns + '</tbody></table></div>' : '<p class="a-small">None.</p>') + '</div>' +
      '<div class="pp-sec"><h3>Newsletter</h3><p class="a-small">' + (j.newsletter.length ? j.newsletter.map(function (n) { return esc(n.status); }).join(', ') : 'Not subscribed.') + '</p></div>' +

      '<div class="pp-sec"><h3>Same person, different email?</h3>' +
      (aliases ? '<p class="a-small">Joined to this profile:</p><ul>' + aliases + '</ul>' : '') +
      '<p class="a-small">Type the other email address. Its gifts, messages and tags join this profile, and both histories are kept.</p>' +
      '<form class="pp-inline" id="pp-merge-form"><input type="email" name="other" placeholder="other@example.com" aria-label="The other email address" required><button class="btn outline a-btn" type="submit">Join into this profile</button></form></div>';
  }

  function drawerSay(text, bad) { say(msg, text, bad); }
  $('#pp-d-body').addEventListener('click', function (e) {
    var del = e.target.getAttribute('data-tag-del'), un = e.target.getAttribute('data-unmerge');
    if (del) call('tag.remove', { email: current, tag: del }).then(function () { openDrawer(current); loadList(); }, function (err) { drawerSay(errText(err), true); });
    if (un && window.confirm('Separate ' + un + ' from this profile? Tags and notes that were moved stay here.')) {
      call('unmerge', { from: un }).then(function () { drawerSay('Separated.'); openDrawer(current); loadList(); }, function (err) { drawerSay(errText(err), true); });
    }
  });
  $('#pp-d-body').addEventListener('submit', function (e) {
    e.preventDefault();
    var f = e.target;
    if (f.id === 'pp-tag-form') {
      var tag = f.elements.tag.value.trim(); if (!tag) return;
      call('tag.add', { email: current, tag: tag }).then(function () { openDrawer(current); loadList(); }, function (err) { drawerSay(errText(err), true); });
    } else if (f.id === 'pp-note-form') {
      call('note.save', { email: current, note: f.elements.note.value }).then(function () { drawerSay('Note saved.'); loadList(); }, function (err) { drawerSay(errText(err), true); });
    } else if (f.id === 'pp-merge-form') {
      var other = f.elements.other.value.trim();
      if (!window.confirm('Join ' + other + ' into ' + current + '? Both histories show on this profile.')) return;
      call('merge', { from: other, into: current }).then(function () { drawerSay('Joined.'); openDrawer(current); loadList(); }, function (err) { drawerSay(errText(err), true); });
    }
  });

  /* ---------- Square history ---------- */
  var sqMsg = $('#sq-msg'), sqOut = $('#sq-out');
  function sqLine(c) {
    return 'Payments read: ' + c.scanned + '\nNot completed (skipped): ' + c.not_completed + '\nAlready in the database: ' + c.already_in_database +
      '\nNew gifts ' + (c.inserted ? 'added: ' + c.inserted : 'that would be added: ' + c.to_insert) + '\n  of those, with no email on file: ' + c.no_email +
      '\nRefund totals updated: ' + c.refund_updates + '\nNew donors ' + (c.inserted ? 'created' : 'to create') + ': ' + c.donors_created +
      '\nMonthly subscriptions seen: ' + c.subscriptions_seen + ', gifts linked to a subscription: ' + c.linked_to_subscription;
  }
  function runSquare(write, since, until) {
    var total = null, rounds = 0;
    function step(state) {
      var body = { action: 'import', dry_run: !write, since: since || undefined, until: until || undefined, state: state };
      return post('/api/admin-square-sync', body).then(function (j) {
        total = total ? Object.keys(j.counts).reduce(function (o, k) { o[k] = (total[k] || 0) + j.counts[k]; return o; }, {}) : j.counts;
        rounds++;
        say(sqMsg, 'Working… phase: ' + j.state.phase + ', payments read so far: ' + total.scanned);
        return j.done ? { total: total, env: j.environment } : step(j.state);
      });
    }
    return step(undefined);
  }
  $('#sq-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var mode = e.submitter && e.submitter.getAttribute('data-mode'), f = e.target, write = mode === 'import';
    if (write && !window.confirm('Add the missing Square payments to the database now? Nothing is sent to anyone and nothing changes in Square.')) return;
    sqOut.hidden = true;
    runSquare(write, f.elements.since.value, f.elements.until.value).then(function (r) {
      say(sqMsg, (write ? 'Imported' : 'Checked') + ' (Square ' + r.env + '). ' + (write ? 'These gifts carry no receipt and no Founders seat.' : 'Nothing was saved. Run "Import now" to save these.'));
      sqOut.textContent = sqLine(r.total); sqOut.hidden = false;
      if (write) loadList();
    }, function (err) { say(sqMsg, errText(err), true); });
  });

  var fsOut = $('#fs-out');
  $('#fs-preview').addEventListener('click', function () {
    post('/api/admin-square-sync', { action: 'founders.preview' }).then(function (j) {
      var lines = ['Founder minimum ' + money(j.minimum_cents) + '. Seats taken ' + j.seats_taken + ' of ' + j.seats_total + ' (' + j.seats_open + ' open). Imported gifts: ' + j.imported_gifts + '.',
        j.candidates.length ? 'Would qualify (oldest first):' : 'No imported gift qualifies for a seat.'];
      j.candidates.slice(0, 60).forEach(function (c) { lines.push('  ' + day(c.paid_at) + '  ' + money(c.amount_cents) + (c.frequency === 'monthly' ? ' (monthly total reached)' : '') + '  ' + (c.email || 'no email')); });
      fsOut.textContent = lines.join('\n'); fsOut.hidden = false;
      $('#fs-confirm-wrap').hidden = !j.candidates.length; $('#fs-assign').hidden = !j.candidates.length;
    }, function (err) { say(sqMsg, errText(err), true); });
  });
  $('#fs-confirm').addEventListener('change', function (e) { $('#fs-assign').disabled = !e.target.checked; });
  $('#fs-assign').addEventListener('click', function () {
    if (!$('#fs-confirm').checked || !window.confirm('Assign Founders seats now? Seat numbers cannot be reused.')) return;
    post('/api/admin-square-sync', { action: 'founders.assign', confirm: true }).then(function (j) {
      fsOut.textContent = 'Seats assigned: ' + j.assigned + ' of ' + j.considered + ' considered.'; $('#fs-assign').disabled = true; $('#fs-confirm').checked = false; loadList();
    }, function (err) { say(sqMsg, errText(err), true); });
  });

  /* ---------- boot ---------- */
  $$('[data-signout]').forEach(function (b) { b.addEventListener('click', function () { db.auth.signOut().then(function () { location.href = 'account.html'; }); }); });
  guard().then(function (ok) {
    if (!ok) return;
    show('admin'); tab((location.hash || '#people').slice(1) === 'square' ? 'square' : 'people');
    $('#sq-form').elements.until.value = laToday();
    fillFunds(); loadList();
  });
})();
