/* ============================================================
   JDF PUBLIC SAFETY: STAFF TOOLS
   Drives admin.html (classes, members, concern reports, contact
   messages, help widget, subscribers) and admin-donations.html
   (donations, donors, donate page settings).
   Every read and write goes through /api/admin-tools, which
   checks on the server, on every call, that the signed-in person
   is approved staff. This page holds only the publishable key and
   the staff member's own session. It never sees a secret key.
   Needs js/config.js and the Supabase JS client loaded first.
   ============================================================ */
(function () {
  'use strict';

  var TZ = 'America/Los_Angeles';
  var pad = function (n) { return String(n).padStart(2, '0'); };

  /* ---------- pure helpers (also loaded by tests/c) ---------- */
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

  var util = { rangeFor: rangeFor, emailSummary: emailSummary };
  if (typeof module === 'object' && module.exports) { module.exports = util; return; }

  /* ---------- page setup ---------- */
  var cfg = window.JDF_CONFIG || {};
  var page = document.body.getAttribute('data-portal');
  var $ = function (s, c) { return (c || document).querySelector(s); };
  var $$ = function (s, c) { return Array.prototype.slice.call((c || document).querySelectorAll(s)); };
  var esc = function (v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var show = function (id) { $$('[data-view]').forEach(function (v) { v.hidden = v.getAttribute('data-view') !== id; }); };
  var say = function (el, text, bad) { if (!el) return; el.textContent = text || ''; el.className = 'p-msg' + (text ? (bad ? ' bad' : ' ok') : ''); };

  if (!cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY || !window.supabase) { show('offline'); return; }
  var db = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);
  var msg = $('#a-msg');

  /* ---------- talking to /api/admin-tools ---------- */
  function token() {
    return db.auth.getSession().then(function (r) {
      var s = r.data && r.data.session;
      if (!s) { location.href = 'account.html'; throw Object.assign(new Error('signed_out'), { code: 'not_signed_in' }); }
      return s.access_token;
    });
  }

  function call(action, params, wantCsv) {
    return token().then(function (t) {
      return fetch('/api/admin-tools', {
        method: 'POST', cache: 'no-store', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t },
        body: JSON.stringify(Object.assign({}, params || {}, { action: action })),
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

  var ERR = {
    not_signed_in: 'Your session ended. Sign in again.',
    not_staff: 'This account is not a staff account.',
    not_configured: 'The server is not connected to the database yet.',
    table_missing: 'This part of the database is not set up yet',
    column_missing: 'The database needs an update before this screen works',
    invalid: 'Some fields need attention',
    has_registrations: 'Members are registered for this session. Cancel it instead of turning it back into a draft.',
    session_cancelled: 'This session was cancelled and can no longer be edited.',
    self: 'You cannot change your own account here.',
    staff_account: 'Staff accounts are changed in the database, not here.',
    email_not_confirmed: 'This member has not confirmed their email address yet, so they cannot be approved.',
    bad_url: 'Use a Square checkout link that starts with https://checkout.square.site/ or https://square.link/.',
    one_fund_needed: 'Keep at least one fund on.',
    general_fund_needed: '"Where it is needed most" must stay on.',
    too_many_rows: 'Too many rows for one file. Pick a shorter date range.',
    columns_unknown: 'The settings table has columns this screen does not recognise yet.',
    linked_row_missing: 'That class type no longer exists. Reload the page.',
    not_found: 'That item no longer exists. Reload the page.',
    bad_id: 'That item no longer exists. Reload the page.',
    bad_request: 'The request was not valid. Reload the page and try again.',
    unknown_action: 'This screen is newer than the server. Reload the page.',
    bad_response: 'The server sent an unexpected answer. Try again.',
    failed: 'Something went wrong on the server. Try again.',
    seat_not_releasable: 'That seat is no longer waiting for review (already released, or the gift is not fully refunded). Reload the list.',
    confirm_required: 'Confirm the release first.',
    bad_year: 'Enter a year between 2000 and 2100.',
    count_mismatch: 'The count you typed does not match the donors found. Run the check again.',
    email_not_configured: 'Email is not set up on the server, so nothing was sent.',
  };
  var FIELD = {
    type: 'class type', date: 'date and start time', length: 'length', capacity: 'seats (1 to 500)', price: 'price',
    location: 'venue and address (a scheduled session needs both)', area: 'area (it looks like a street address; use a neighborhood name)',
    past: 'date (it is in the past)',
  };
  function errText(e) {
    var text = ERR[e && e.code] || ERR.failed;
    var info = (e && e.info) || {};
    if (e && e.code === 'table_missing' && info.table) text += ' (' + info.table + ').';
    else if (e && e.code === 'column_missing' && info.column) text += ' (' + info.column + ').';
    else if (e && e.code === 'invalid' && info.fields) text += ': ' + info.fields.map(function (f) { return FIELD[f] || f; }).join(', ') + '.';
    else if (!/[.)]$/.test(text)) text += '.';
    return text;
  }

  function downloadCsv(action, params) {
    say(msg, 'Preparing the file…');
    return call(action, Object.assign({}, params, { format: 'csv' }), true).then(function (r) {
      var url = URL.createObjectURL(r.blob), a = document.createElement('a');
      a.href = url; a.download = r.filename; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 5000);
      say(msg, 'Downloaded ' + r.filename + '. It holds personal information: keep it private and delete it when you are done.');
    }, function (e) { say(msg, errText(e), true); });
  }

  /* ---------- formatting (Los Angeles time) ---------- */
  function fmt(iso, opts) { return iso ? new Date(iso).toLocaleString('en-US', Object.assign({ timeZone: TZ }, opts)) : ''; }
  var when = function (iso) { return fmt(iso, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }); };
  var day = function (iso) { return fmt(iso, { month: 'short', day: 'numeric', year: 'numeric' }); };
  var money = function (c) { return '$' + ((Number(c) || 0) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };
  var laToday = function () { return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); };
  var pill = function (text, kind) { return '<span class="p-pill ' + kind + '">' + esc(text) + '</span>'; };
  var empty = function (cols, text) { return '<tr><td colspan="' + cols + '" class="a-small">' + esc(text) + '</td></tr>'; };
  function longText(t) {
    t = String(t || '');
    return t.length > 280 ? '<details><summary>' + esc(t.slice(0, 200)) + '… (show all)</summary>' + esc(t) + '</details>' : esc(t);
  }
  function contact(name, email, phone) {
    return (name ? '<b>' + esc(name) + '</b><br>' : '') +
      (email ? '<a href="mailto:' + esc(email) + '">' + esc(email) + '</a>' : '') +
      (phone ? '<br>' + esc(phone) : '') || '<span class="a-small">Not given</span>';
  }

  /* ---------- tabs and filter forms ---------- */
  function tabs(defaultTab, loaders) {
    var loaded = {};
    function go() {
      var id = (location.hash || '').slice(1);
      if (!Object.prototype.hasOwnProperty.call(loaders, id)) id = defaultTab;
      $$('[data-panel]').forEach(function (p) { p.hidden = p.getAttribute('data-panel') !== id; });
      $$('[data-tab]').forEach(function (a) { if (a.getAttribute('data-tab') === id) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
      say(msg, '');
      if (!loaded[id]) { loaded[id] = true; loaders[id](); }
    }
    window.addEventListener('hashchange', go);
    go();
  }

  function filters(name) {
    var f = $('[data-filters="' + name + '"]'), out = {};
    if (f) $$('input, select', f).forEach(function (i) { if (i.name && i.value) out[i.name] = i.value; });
    return out;
  }

  function bindList(name, load, action, extra) {
    var f = $('[data-filters="' + name + '"]');
    f.addEventListener('submit', function (e) { e.preventDefault(); load(); });
    var c = $('[data-csv]', f);
    if (c) c.addEventListener('click', function () { downloadCsv(action, Object.assign(filters(name), extra || {})); });
  }

  function setTotal(name, text) { var el = $('[data-total="' + name + '"]'); if (el) el.textContent = text; }

  /* =========================================================
     admin.html
     ========================================================= */
  var sessionsCache = [];
  var CHANGE_WORDS = { time: 'date and time', length: 'length', title: 'name', type: 'class type', location: 'location' };

  function adminPage(me) {
    if (!me.email_configured) $('#a-email-off').hidden = false;
    tabs('classes', {
      classes: classes, members: members, reports: reports,
      messages: function () { messages('messages'); }, widget: function () { messages('widget'); }, subscribers: subscribers,
    });
    call('members.list', { status: 'pending' }).then(function (r) { setBadge(r.counts); }, function () {});
  }

  /* ---------- Classes ---------- */
  function classes() {
    $('#a-scope').addEventListener('change', loadSessions);
    $('#a-add').addEventListener('click', function () { openForm(null); });
    $('#f-close').addEventListener('click', function () { $('#a-form-card').hidden = true; });
    $('#a-form').addEventListener('submit', saveForm);
    $('#a-sessions').addEventListener('click', sessionClick);
    $('#a-remind').addEventListener('click', function (e) {
      e.target.disabled = true; say(msg, 'Checking for reminders that are due…');
      call('reminders.run', {}).then(function (r) {
        say(msg, emailSummary(r.emails) || 'Nothing was due. Reminders go out on their own once the address becomes visible.');
        loadSessions();
      }, function (err) { say(msg, errText(err), true); }).then(function () { e.target.disabled = false; });
    });
    call('tracks.list').then(function (r) {
      $('#f-track').innerHTML = r.tracks.map(function (t) {
        return '<option value="' + esc(t.id) + '">' + esc(t.name) + (t.audience ? ' (' + esc(t.audience) + ')' : '') + '</option>';
      }).join('');
    }, function (e) { say(msg, errText(e), true); });
    loadSessions();
  }

  function loadSessions() {
    var box = $('#a-sessions');
    var open = $$('details[open][data-session]', box).map(function (d) { return d.getAttribute('data-session'); });
    box.innerHTML = '<p class="p-empty">Loading the sessions…</p>';
    return call('sessions.list', { scope: $('#a-scope').value }).then(function (r) {
      sessionsCache = r.sessions;
      box.innerHTML = r.sessions.length ? r.sessions.map(function (s) { return sessionHtml(s, open.indexOf(s.id) >= 0); }).join('')
        : '<p class="p-empty">No sessions here. Use "Add a session" to create one.</p>';
    }, function (e) { box.innerHTML = '<p class="p-empty">' + esc(errText(e)) + '</p>'; });
  }

  function sessionHtml(s, isOpen) {
    var st = s.status === 'scheduled' ? (s.past ? pill('held', 'muted') : pill('scheduled', 'ok')) : s.status === 'draft' ? pill('draft', 'wait') : pill('cancelled', 'bad');
    var regs = s.registrations.map(function (x) {
      var seat = x.status === 'confirmed' ? pill('confirmed', 'ok') : pill('waitlist', 'wait');
      var notes = [x.promoted ? 'from the waitlist' : '', x.emailed ? 'confirmation sent' : '', x.reminded ? 'reminder sent' : '', x.member_status && x.member_status !== 'approved' ? 'account ' + x.member_status : ''].filter(Boolean).join(', ');
      return '<tr><td><b>' + esc(x.full_name || 'No name given') + '</b></td><td>' + contact('', x.email, x.phone) + '</td><td>' + seat + (notes ? '<br><span class="a-small">' + esc(notes) + '</span>' : '') + '</td><td>' +
        (s.status !== 'cancelled' && !s.past ? '<button type="button" class="p-link bad" data-act="remove" data-id="' + esc(s.id) + '" data-reg="' + esc(x.id) + '" data-who="' + esc(x.full_name || x.email) + '">Remove seat</button>' : '') + '</td></tr>';
    }).join('');
    var acts = [];
    if (s.status !== 'cancelled') acts.push('<button type="button" class="p-link" data-act="edit" data-id="' + esc(s.id) + '">Edit</button>');
    acts.push('<button type="button" class="p-link" data-act="csv" data-id="' + esc(s.id) + '">Download attendee list (CSV)</button>');
    if (s.status === 'scheduled' && !s.past && s.revealed) acts.push('<button type="button" class="p-link" data-act="remind" data-id="' + esc(s.id) + '">Send due reminders</button>');
    if (s.status !== 'cancelled' && !s.past) acts.push('<button type="button" class="p-link bad" data-act="cancel" data-id="' + esc(s.id) + '">Cancel this session</button>');

    return '<details class="p-admin-session" data-session="' + esc(s.id) + '"' + (isOpen ? ' open' : '') + '><summary><b>' + esc(s.date_text) + ', ' + esc(s.time_text) + '</b> ' + esc(s.name) + ' ' + st +
      ' <span class="a-sum-seats">' + s.confirmed + ' of ' + s.capacity + ' seats' + (s.waitlist ? ', ' + s.waitlist + ' waiting' : '') + '</span></summary>' +
      '<dl class="a-facts">' +
      '<div><dt>Class type</dt><dd>' + esc(s.track_name || 'Not set') + (s.audience ? ' (' + esc(s.audience) + ')' : '') + '</dd></div>' +
      '<div><dt>Length</dt><dd>' + esc(s.length_text || 'Not set') + '</dd></div>' +
      '<div><dt>Price</dt><dd>' + (s.price_cents ? money(s.price_cents) : 'Free') + '</dd></div>' +
      '<div><dt>Area (all members)</dt><dd>' + esc(s.area || 'None') + '</dd></div>' +
      '<div><dt>Address visible from</dt><dd>' + esc(s.reveal_text || 'Unknown: update the database') + (s.revealed && s.status === 'scheduled' ? ' ' + pill('visible now', 'info') : '') + '</dd></div>' +
      '</dl>' +
      '<p class="p-loc"><b>' + esc(s.venue || 'No venue set') + '</b> ' + esc(s.address) + (s.arrival_notes ? '<br>' + esc(s.arrival_notes) : '') + '</p>' +
      '<div class="p-scroll"><table class="p-table"><thead><tr><th>Member</th><th>Contact</th><th>Seat</th><th></th></tr></thead><tbody>' + (regs || empty(4, 'No registrations yet.')) + '</tbody></table></div>' +
      '<div class="a-row">' + acts.join('') + '</div></details>';
  }

  function setLength(min) {
    var sel = $('#f-length');
    if (!$$('option', sel).some(function (o) { return Number(o.value) === min; })) {
      var o = document.createElement('option');
      o.value = String(min); o.textContent = Math.floor(min / 60) + 'h ' + pad(min % 60) + 'm';
      sel.appendChild(o);
    }
    sel.value = String(min);
  }

  function openForm(s) {
    var f = $('#a-form'), E = f.elements;
    f.reset(); say($('#f-msg'), '');
    E.namedItem('id').value = s ? s.id : '';
    if (s) {
      E.namedItem('track_id').value = s.track_id;
      E.namedItem('title').value = s.title || '';
      E.namedItem('date').value = s.date;
      E.namedItem('start').value = s.start;
      setLength(s.length_minutes || 90);
      E.namedItem('capacity').value = s.capacity;
      E.namedItem('price').value = (s.price_cents || 0) / 100;
      E.namedItem('status').value = s.status === 'draft' ? 'draft' : 'scheduled';
      E.namedItem('area').value = s.area || '';
      E.namedItem('venue').value = s.venue || '';
      E.namedItem('address').value = s.address || '';
      E.namedItem('arrival_notes').value = s.arrival_notes || '';
    }
    $('#f-notify-wrap').hidden = !s || s.status !== 'scheduled';
    $('#a-form-title').textContent = s ? 'Edit: ' + s.name + ', ' + s.date_text : 'Add a session';
    $('#f-submit').textContent = s ? 'Save changes' : 'Add session';
    $('#a-form-card').hidden = false;
    $('#a-form-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
    E.namedItem('track_id').focus({ preventScroll: true });
  }

  function saveForm(e) {
    e.preventDefault();
    var E = e.target.elements, out = $('#f-msg'), btn = $('#f-submit'), data = {};
    ['id', 'track_id', 'title', 'date', 'start', 'length_minutes', 'capacity', 'price', 'status', 'area', 'venue', 'address', 'arrival_notes'].forEach(function (n) { data[n] = E.namedItem(n).value; });
    data.length_minutes = Number(data.length_minutes);
    data.capacity = Number(data.capacity);
    data.notify = !!E.namedItem('notify').checked;
    var editing = !!data.id;
    if (!editing) delete data.id;
    if (!data.date || !data.start) return say(out, 'Pick the date and the start time.', true);
    if (data.status === 'scheduled' && (!data.venue.trim() || !data.address.trim())) return say(out, 'Add the venue and the address. Only members with a confirmed seat see them, shortly before class.', true);
    btn.disabled = true; say(out, 'Saving…');
    call('sessions.save', data).then(function (r) {
      var text = !editing ? 'Session added.' : r.changes && r.changes.length
        ? 'Saved. Changed: ' + r.changes.map(function (c) { return CHANGE_WORDS[c] || c; }).join(', ') + '.'
        : 'Saved. Nothing an attendee would notice changed, so nobody was emailed.';
      if (r.over_capacity) text += ' More members hold a confirmed seat than there are seats now. Nobody was removed.';
      var em = emailSummary(r.emails);
      if (em) text += ' ' + em;
      say(msg, text);
      $('#a-form-card').hidden = true;
      loadSessions();
      msg.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, function (err) { say(out, errText(err), true); }).then(function () { btn.disabled = false; });
  }

  function sessionClick(e) {
    var b = e.target.closest('button[data-act]');
    if (!b) return;
    var id = b.getAttribute('data-id'), act = b.getAttribute('data-act');
    var s = sessionsCache.filter(function (x) { return x.id === id; })[0];
    if (!s) return;
    if (act === 'edit') return openForm(s);
    if (act === 'csv') return downloadCsv('sessions.list', { id: id });
    if (act === 'remind') {
      b.disabled = true;
      return call('reminders.run', { session_id: id }).then(function (r) { say(msg, emailSummary(r.emails) || 'No reminders were due for this session.'); loadSessions(); },
        function (err) { say(msg, errText(err), true); b.disabled = false; });
    }
    if (act === 'cancel') {
      var n = s.confirmed + s.waitlist;
      var reason = window.prompt('Cancel "' + s.name + '" on ' + s.date_text + '?\n\n' +
        (n ? n + ' registered or waitlisted ' + (n === 1 ? 'member is' : 'members are') + ' emailed that it is cancelled (no address in that email). ' : 'Nobody is registered yet. ') +
        'Optional: type a short reason to include in the email. Press Cancel to keep the session.', '');
      if (reason === null) return;
      b.disabled = true;
      return call('sessions.cancel', { id: id, reason: reason }).then(function (r) {
        say(msg, r.already_cancelled ? 'That session was already cancelled.' : ('Session cancelled. ' + emailSummary(r.emails)).trim());
        loadSessions();
      }, function (err) { say(msg, errText(err), true); b.disabled = false; });
    }
    if (act === 'remove') {
      var who = b.getAttribute('data-who') || 'this member';
      if (!window.confirm('Remove ' + who + ' from "' + s.name + '"?\n\nIf someone is on the waitlist, they get the seat and an email. ' + who + ' is not emailed; let them know yourself.')) return;
      b.disabled = true;
      return call('registrations.remove', { id: b.getAttribute('data-reg') }).then(function (r) {
        say(msg, r.already_removed ? 'That seat was already cancelled.' : ('Seat removed. ' + emailSummary(r.emails)).trim());
        loadSessions();
      }, function (err) { say(msg, errText(err), true); b.disabled = false; });
    }
  }

  /* ---------- Members ---------- */
  function setBadge(c) {
    var b = $('#m-badge');
    if (!b || !c) return;
    b.hidden = !c.ready; b.textContent = c.ready || '';
    b.title = c.ready ? c.ready + ' ready to approve' : '';
  }

  function members() {
    var f = $('[data-filters="members"]');
    f.addEventListener('submit', function (e) { e.preventDefault(); loadMembers(); });
    $('[data-ready]', f).addEventListener('click', function () { f.elements.namedItem('status').value = 'pending'; f.elements.namedItem('confirmed').value = 'yes'; loadMembers(); });
    $('#m-rows').addEventListener('click', memberClick);
    loadMembers();
  }

  function loadMembers() {
    var body = $('#m-rows');
    body.innerHTML = empty(6, 'Loading…');
    return call('members.list', filters('members')).then(function (r) {
      var c = r.counts;
      setBadge(c);
      $('#m-counts').textContent = c.total + ' accounts: ' + (c.pending || 0) + ' waiting (' + c.ready + ' ready to approve), ' + (c.approved || 0) + ' approved, ' + (c.blocked || 0) + ' blocked, ' + c.staff + ' staff.';
      body.innerHTML = r.members.map(memberRow).join('') || empty(6, 'No accounts match these filters.');
    }, function (e) { body.innerHTML = empty(6, errText(e)); });
  }

  function memberRow(m) {
    var name = m.full_name || 'No name given';
    var st = pill(m.status === 'pending' ? 'waiting' : m.status, m.status === 'approved' ? 'ok' : m.status === 'blocked' ? 'bad' : 'wait') + (m.role === 'staff' ? ' ' + pill('staff', 'info') : '');
    var set = function (status, label, cls) { return '<button type="button" class="p-link' + (cls ? ' ' + cls : '') + '" data-set="' + status + '" data-id="' + esc(m.id) + '" data-who="' + esc(name) + '">' + label + '</button>'; };
    var acts = [];
    if (m.is_me) acts.push('<span class="a-small">This is you</span>');
    else if (m.role === 'staff') acts.push('<span class="a-small">Staff account</span>');
    else {
      if (m.status === 'pending') acts.push(m.email_confirmed ? set('approved', 'Approve') : '<span class="a-small">Waiting for them to confirm their email</span>');
      acts.push(m.status === 'blocked' ? set('pending', 'Unblock') : set('blocked', 'Block', 'bad'));
    }
    return '<tr><td><b>' + esc(name) + '</b><br>' + contact('', m.email, m.phone) + (m.email_confirmed ? '' : ' ' + pill('email not confirmed', 'wait')) + '</td>' +
      '<td>' + esc(day(m.created_at)) + (m.last_sign_in_at ? '<br><span class="a-small">Last sign-in ' + esc(day(m.last_sign_in_at)) + '</span>' : '') + '</td>' +
      '<td>' + st + '</td><td>' + (m.upcoming_seats || 0) + '</td>' +
      '<td class="a-note-cell"><textarea rows="2" maxlength="4000" data-note="' + esc(m.id) + '" aria-label="Staff note about ' + esc(name) + '">' + esc(m.note) + '</textarea>' +
      '<button type="button" class="p-link" data-save-note="' + esc(m.id) + '">Save note</button>' + (m.note_updated_at ? ' <span class="a-small">saved ' + esc(day(m.note_updated_at)) + '</span>' : '') + '</td>' +
      '<td>' + acts.join('<br>') + '</td></tr>';
  }

  function memberClick(e) {
    var b = e.target.closest('button');
    if (!b) return;
    var noteId = b.getAttribute('data-save-note');
    if (noteId) {
      var ta = $('textarea[data-note="' + noteId + '"]');
      b.disabled = true;
      return call('members.note', { id: noteId, note: ta.value }).then(function () { say(msg, 'Note saved.'); },
        function (err) { say(msg, errText(err), true); }).then(function () { b.disabled = false; });
    }
    var status = b.getAttribute('data-set');
    if (!status) return;
    var who = b.getAttribute('data-who');
    if (status === 'blocked' && !window.confirm('Block ' + who + '?\n\nTheir class seats are cancelled (the next people waiting get them) and they can no longer see the schedule.')) return;
    b.disabled = true;
    call('members.set_status', { id: b.getAttribute('data-id'), status: status }).then(function (r) {
      var words = { approved: who + ' is approved and can now register for classes.', blocked: who + ' is blocked.', pending: who + ' is unblocked and waiting for approval again.' };
      say(msg, (words[status] + ' ' + emailSummary(r.emails)).trim());
      loadMembers();
    }, function (err) { say(msg, errText(err), true); b.disabled = false; });
  }

  /* ---------- Concern reports ---------- */
  var REPORT_STATUS = ['new', 'reviewing', 'escalated', 'closed'];

  function reports() {
    bindList('reports', loadReports, 'reports.list');
    $('[data-rows="reports"]').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-report-save]');
      if (!b) return;
      var id = b.getAttribute('data-report-save'), sel = $('select[data-report="' + id + '"]');
      b.disabled = true;
      call('reports.set_status', { id: id, status: sel.value }).then(function () { say(msg, 'Report marked ' + sel.value + '.'); loadReports(); },
        function (err) { say(msg, errText(err), true); b.disabled = false; });
    });
    loadReports();
  }

  function loadReports() {
    var body = $('[data-rows="reports"]');
    body.innerHTML = empty(4, 'Loading…');
    return call('reports.list', filters('reports')).then(function (r) {
      setTotal('reports', r.total + (r.total === 1 ? ' report' : ' reports') + (r.total > r.rows.length ? ', newest ' + r.rows.length + ' shown' : ''));
      body.innerHTML = r.rows.map(function (x) {
        return '<tr><td>' + esc(when(x.created_at)) + '</td>' +
          '<td><b>' + esc(x.concern_type || 'Report') + '</b>' + (x.location ? '<br><span class="a-small">Where: ' + esc(x.location) + '</span>' : '') +
          (x.incident_datetime ? '<br><span class="a-small">When: ' + esc(x.incident_datetime) + '</span>' : '') + '<div class="a-text">' + longText(x.description) + '</div></td>' +
          '<td>' + (x.reporter_name || x.reporter_email || x.reporter_phone ? contact(x.reporter_name, x.reporter_email, x.reporter_phone) : '<span class="a-small">Anonymous</span>') + '</td>' +
          '<td><select data-report="' + esc(x.id) + '" aria-label="Status">' + REPORT_STATUS.map(function (s) { return '<option' + (s === x.status ? ' selected' : '') + '>' + s + '</option>'; }).join('') + '</select>' +
          '<button type="button" class="p-link" data-report-save="' + esc(x.id) + '">Save</button>' + (x.handled_by ? '<br><span class="a-small">' + esc(x.handled_by) + '</span>' : '') + '</td></tr>';
      }).join('') || empty(4, 'No reports match these filters.');
    }, function (e) { body.innerHTML = empty(4, errText(e)); });
  }

  /* ---------- Contact messages and help widget ---------- */
  function messages(kind) {
    var load = function () { return loadMessages(kind); };
    bindList(kind, load, 'messages.list', { kind: kind === 'widget' ? 'widget' : 'contact' });
    load();
  }

  function loadMessages(kind) {
    var body = $('[data-rows="' + kind + '"]');
    body.innerHTML = empty(4, 'Loading…');
    return call('messages.list', Object.assign(filters(kind), { kind: kind === 'widget' ? 'widget' : 'contact' })).then(function (r) {
      setTotal(kind, r.total + (r.total === 1 ? ' message' : ' messages') + (r.total > r.rows.length ? ', newest ' + r.rows.length + ' shown' : ''));
      body.innerHTML = r.rows.map(function (m) {
        return '<tr><td>' + esc(when(m.created_at)) + '</td><td>' + contact(m.name, m.email, m.phone) + '</td><td>' + esc(m.topic || '') + '</td>' +
          '<td><div class="a-text">' + longText(m.message) + '</div>' + (m.details ? '<span class="a-small">' + esc(m.details) + '</span><br>' : '') + (m.page ? '<span class="a-small">Sent from ' + esc(m.page) + '</span>' : '') + '</td></tr>';
      }).join('') || empty(4, 'No messages match these filters.');
    }, function (e) { body.innerHTML = empty(4, errText(e)); });
  }

  /* ---------- Subscribers ---------- */
  function subscribers() {
    bindList('subscribers', loadSubscribers, 'subscribers.list');
    loadSubscribers();
  }

  function loadSubscribers() {
    var body = $('[data-rows="subscribers"]');
    body.innerHTML = empty(5, 'Loading…');
    return call('subscribers.list', filters('subscribers')).then(function (r) {
      var c = r.counts;
      setTotal('subscribers', r.total + ' shown. All sign-ups in range: ' + c.active + ' subscribed (' + c.confirmed + ' confirmed), ' + c.unsubscribed + ' unsubscribed.');
      body.innerHTML = r.rows.map(function (s) {
        var kind = s.state === 'confirmed' ? 'ok' : s.state === 'unsubscribed' ? 'bad' : 'wait';
        return '<tr><td><a href="mailto:' + esc(s.email) + '">' + esc(s.email) + '</a></td><td>' + esc(s.first_name || '') + '</td><td>' + pill(s.state === 'unconfirmed' ? 'not confirmed' : s.state, kind) + '</td>' +
          '<td>' + esc(s.source || '') + '</td><td>' + esc(day(s.created_at)) + '</td></tr>';
      }).join('') || empty(5, 'No subscribers match these filters.');
    }, function (e) { body.innerHTML = empty(5, errText(e)); });
  }

  /* =========================================================
     admin-donations.html
     ========================================================= */
  var fundLabels = {};

  function donationsPage() {
    tabs('donations', { donations: donations, donors: donors, settings: settings, founders: founders, statements: statements });
  }

  /* ---------- Founders seats to review ---------- */
  function founders() {
    var body = $('[data-rows="founders"]');
    body.innerHTML = empty(5, 'Loading…');
    call('founders.review').then(function (r) {
      setTotal('founders', r.seats.length + (r.seats.length === 1 ? ' seat' : ' seats') + ' to review');
      body.innerHTML = r.seats.map(function (x) {
        return '<tr data-seat-row="' + esc(x.donation_id) + '"><td><b>No. ' + esc(x.founder_number) + '</b></td><td>' + contact(x.donor_name, x.donor_email, '') + '</td>' +
          '<td>' + esc(money(x.amount_cents)) + '<br><span class="a-small">refunded ' + esc(money(x.refunded_cents)) + '</span></td><td>' + esc(x.refunded_at ? day(x.refunded_at) : 'Not recorded') + '</td>' +
          '<td data-seat-act="' + esc(x.donation_id) + '" data-seat-no="' + esc(x.founder_number) + '"><button type="button" class="p-link" data-seat-ask="' + esc(x.donation_id) + '">Release this seat</button></td></tr>';
      }).join('') || empty(5, 'No Founders seats are waiting for review.');
    }, function (e) { body.innerHTML = empty(5, errText(e)); });
    if (body.getAttribute('data-bound')) return;
    body.setAttribute('data-bound', '1');
    body.addEventListener('click', function (e) {
      var ask = e.target.getAttribute('data-seat-ask'), yes = e.target.getAttribute('data-seat-yes'), no = e.target.getAttribute('data-seat-no-btn');
      var cell = e.target.closest ? e.target.closest('[data-seat-act]') : null;
      if (!cell) return;
      var id = cell.getAttribute('data-seat-act'), seat = cell.getAttribute('data-seat-no');
      if (ask) {
        cell.innerHTML = '<span class="a-small">Release seat No. ' + esc(seat) + ' back to the open pool?</span> <button type="button" class="btn gold a-btn" data-seat-yes="' + esc(id) + '">Yes, release it</button> <button type="button" class="p-link" data-seat-no-btn="' + esc(id) + '">Keep it</button>';
      } else if (no) {
        cell.innerHTML = '<button type="button" class="p-link" data-seat-ask="' + esc(id) + '">Release this seat</button>';
      } else if (yes) {
        e.target.disabled = true;
        call('founders.release', { donation_id: id, confirm: true }).then(function () {
          say(msg, 'Seat No. ' + seat + ' is open again.');
          founders();
        }, function (err) { say(msg, errText(err), true); e.target.disabled = false; });
      }
    });
  }

  /* ---------- Year-end statements ---------- */
  function statements() {
    var form = $('#st-form'), year = $('#st-year'), out = $('#st-result'), send = $('#st-send'), confirmBox = $('#st-confirm'), go = $('#st-go'), prog = $('#st-progress');
    var found = null, running = false;
    year.value = new Date().getFullYear() - 1;
    function reset() { found = null; send.hidden = true; confirmBox.value = ''; go.disabled = true; }
    year.addEventListener('input', function () { reset(); out.textContent = ''; prog.textContent = ''; });
    form.addEventListener('submit', function (e) {
      e.preventDefault(); reset(); prog.textContent = ''; out.textContent = 'Checking…';
      var y = Number(year.value);
      call('statements.run', { year: y, mode: 'dry' }).then(function (r) {
        found = { year: r.year, donors: r.donors };
        if (!r.donors) { out.textContent = 'No donors have a completed gift with an email address in ' + r.year + '. Nothing to send.'; return; }
        out.textContent = r.donors + (r.donors === 1 ? ' donor' : ' donors') + ' would get a statement for ' + r.year + '. Nothing has been sent.' + (r.email_configured ? '' : ' Email is not set up on the server yet.');
        send.hidden = false;
      }, function (err) { out.textContent = ''; say(msg, errText(err), true); });
    });
    confirmBox.addEventListener('input', function () { go.disabled = running || !found || confirmBox.value.trim() !== String(found.donors); });
    send.addEventListener('submit', function (e) {
      e.preventDefault();
      if (!found || running || confirmBox.value.trim() !== String(found.donors)) return;
      running = true; go.disabled = true; year.disabled = true;
      var totals = { sent: 0, failed: 0 };
      function step(offset) {
        call('statements.run', { year: found.year, mode: 'send', confirm_count: Number(confirmBox.value.trim()), offset: offset }).then(function (r) {
          totals.sent += r.sent; totals.failed += r.failed;
          if (!r.done) { prog.textContent = 'Sent ' + totals.sent + ' of ' + r.total + '. Working…'; return step(r.next); }
          prog.textContent = 'Finished. ' + totals.sent + ' sent' + (totals.failed ? ', ' + totals.failed + ' failed. Press Send again to retry the failed ones; donors who already got theirs are skipped.' : '.');
          running = false; year.disabled = false; go.disabled = !totals.failed;
        }, function (err) {
          prog.textContent = 'Stopped after ' + totals.sent + ' sent. ' + errText(err) + ' Press Send again to continue; donors who already got theirs are skipped.';
          running = false; year.disabled = false; go.disabled = false;
        });
      }
      step(0);
    });
  }

  function fundName(slug) { return slug ? (fundLabels[slug] || slug) : 'Not recorded'; }

  function donations() {
    var f = $('[data-filters="donations"]');
    bindList('donations', loadDonations, 'donations.list');
    $$('[data-range]', f).forEach(function (b) {
      b.addEventListener('click', function () { var r = rangeFor(b.getAttribute('data-range'), laToday()); f.elements.namedItem('from').value = r.from; f.elements.namedItem('to').value = r.to; loadDonations(); });
    });
    var r = rangeFor('year', laToday());
    f.elements.namedItem('from').value = r.from; f.elements.namedItem('to').value = r.to;
    call('settings.get').then(function (s) { (s.funds.rows || []).forEach(function (x) { fundLabels[x.key] = x.label; }); }, function () {}).then(loadDonations);
  }

  function loadDonations() {
    var body = $('[data-rows="donations"]'), sel = $('[data-fund-select]');
    body.innerHTML = empty(7, 'Loading…');
    return call('donations.list', filters('donations')).then(function (r) {
      var t = r.totals, keep = sel.value;
      sel.innerHTML = '<option value="all">All funds</option>' + r.funds.map(function (f) { return '<option value="' + esc(f) + '">' + esc(f === '(not recorded)' ? 'Not recorded' : fundName(f)) + '</option>'; }).join('');
      sel.value = r.funds.indexOf(keep) >= 0 ? keep : 'all';
      setTotal('donations', r.total + (r.total === 1 ? ' gift' : ' gifts') + (r.total > r.rows.length ? ', newest ' + r.rows.length + ' shown (the CSV has all)' : ''));
      $('#d-totals').innerHTML = [['Gifts counted', t.count], ['Gross', money(t.gross_cents)], ['Refunded', money(t.refunded_cents)], ['Net', money(t.net_cents)]]
        .map(function (x) { return '<div class="a-total"><span>' + x[0] + '</span><b>' + esc(x[1]) + '</b></div>'; }).join('');
      $('#d-funds').innerHTML = t.by_fund.map(function (b) {
        return '<tr><td><b>' + esc(b.fund === '(not recorded)' ? 'Not recorded' : fundName(b.fund)) + '</b></td><td>' + b.count + '</td><td>' + money(b.gross_cents) + '</td><td>' + money(b.refunded_cents) + '</td><td><b>' + money(b.net_cents) + '</b></td></tr>';
      }).join('') || empty(5, 'No completed gifts in this range.');
      body.innerHTML = r.rows.map(function (d) {
        var notes = [d.tier ? 'level: ' + d.tier : '', d.founder_number ? 'Founders seat No. ' + d.founder_number : '', d.dedication, d.source ? 'via ' + d.source : '', d.receipt_sent ? 'receipt sent' : ''].filter(Boolean).join(', ');
        var st = d.counted ? (d.refunded_cents ? pill(d.refunded_cents >= d.amount_cents ? 'refunded' : 'part refunded', 'wait') : pill(d.status || 'completed', 'ok')) : pill(d.status || 'unknown', 'bad');
        return '<tr><td>' + esc(when(d.paid_at)) + '</td><td>' + contact(d.donor_name, d.donor_email, '') + (d.is_anonymous ? ' ' + pill('anonymous', 'muted') : '') + '</td>' +
          '<td>' + esc(fundName(d.fund)) + '</td><td><b>' + money(d.amount_cents) + '</b>' + (d.refunded_cents ? '<br><span class="a-small">refunded ' + money(d.refunded_cents) + '</span>' : '') + '</td>' +
          '<td>' + esc(d.frequency === 'monthly' ? 'Monthly' : 'One-time') + '</td><td>' + st + '</td><td class="a-small">' + esc(notes) + '</td></tr>';
      }).join('') || empty(7, 'No gifts match these filters.');
      var note = 'Totals count completed payments only and subtract refunds. Dates are Los Angeles time.';
      if ((r.missing_columns || []).indexOf('fund') >= 0) note += ' Gifts do not record a fund yet, so every gift shows as "Not recorded" until the donation database update is applied.';
      $('#d-note').textContent = note;
    }, function (e) { body.innerHTML = empty(7, errText(e)); $('#d-totals').innerHTML = ''; $('#d-funds').innerHTML = ''; });
  }

  function donors() {
    bindList('donors', loadDonors, 'donors.list');
    loadDonors();
  }

  function loadDonors() {
    var body = $('[data-rows="donors"]');
    body.innerHTML = empty(6, 'Loading…');
    return call('donors.list', filters('donors')).then(function (r) {
      setTotal('donors', r.total + (r.total === 1 ? ' donor' : ' donors') + (r.total > r.rows.length ? ', top ' + r.rows.length + ' shown' : ''));
      body.innerHTML = r.rows.map(function (d) {
        return '<tr><td>' + contact(d.name, d.email, d.phone) + '</td><td>' + d.gifts + '</td><td><b>' + money(d.total_cents) + '</b></td><td>' + esc(day(d.first_gift)) + '</td><td>' + esc(day(d.last_gift)) + '</td>' +
          '<td>' + (d.monthly_active ? pill('active', 'ok') : '') + '</td></tr>';
      }).join('') || empty(6, 'No donors match.');
    }, function (e) { body.innerHTML = empty(6, errText(e)); });
  }

  /* ---------- Donate page settings ---------- */
  var settingsData = null;

  function settings() {
    $('#s-funds').addEventListener('click', orderClick);
    $('#s-levels').addEventListener('click', orderClick);
    $('#s-funds-save').addEventListener('click', saveFunds);
    $('#s-levels-save').addEventListener('click', saveLevels);
    $('#s-link').addEventListener('submit', saveLink);
    loadSettings();
  }

  function orderButtons() {
    return '<div class="a-order"><button type="button" data-move="up" aria-label="Move up">&#8593;</button><button type="button" data-move="down" aria-label="Move down">&#8595;</button></div>';
  }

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

  function loadSettings() {
    return call('settings.get').then(function (s) {
      settingsData = s;
      s.funds.rows.forEach(function (x) { fundLabels[x.key] = x.label; });
      renderFunds(s.funds);
      renderLevels(s.levels);
      $('#s-link-url').value = s.settings.hosted_checkout_url || '';
      $('#s-link button').disabled = !!s.settings.missing;
      if (s.settings.missing) $('#s-link-url').placeholder = 'The donation settings table is not set up in the database yet.';
    }, function (e) { $('#s-funds').innerHTML = $('#s-levels').innerHTML = '<p class="p-empty">' + esc(errText(e)) + '</p>'; });
  }

  function renderFunds(F) {
    var box = $('#s-funds');
    $('#s-funds-save').disabled = F.missing || !F.rows.length;
    if (F.missing) { box.innerHTML = '<p class="p-empty">The funds table is not set up in the database yet.</p>'; return; }
    if (!F.rows.length) { box.innerHTML = '<p class="p-empty">No funds yet.</p>'; return; }
    box.innerHTML = '<div class="p-scroll"><table class="p-table"><thead><tr><th>Order</th><th>Fund</th><th>Offered on the donate page</th></tr></thead><tbody>' +
      F.rows.map(function (r) {
        return '<tr data-key="' + esc(r.key) + '"><td>' + orderButtons() + '</td><td><b>' + esc(r.label) + '</b><br><span class="a-small">' + esc(r.key) + '</span></td>' +
          '<td><input type="checkbox" data-enabled' + (r.enabled ? ' checked' : '') + (F.cols.enabled ? '' : ' disabled') + (r.key === 'general' ? ' disabled title="Always on"' : '') + ' aria-label="Offer ' + esc(r.label) + '"></td></tr>';
      }).join('') + '</tbody></table></div>';
    refreshOrder($('tbody', box));
  }

  function renderLevels(L) {
    var box = $('#s-levels');
    $('#s-levels-save').disabled = L.missing || !L.rows.length;
    if (L.missing) { box.innerHTML = '<p class="p-empty">The giving levels table is not set up in the database yet.</p>'; return; }
    if (!L.rows.length) { box.innerHTML = '<p class="p-empty">No giving levels yet.</p>'; return; }
    var hasDesc = !!L.cols.description, hasAmt = !!(L.cols.cents || L.cols.dollars);
    box.innerHTML = '<div class="p-scroll"><table class="p-table"><thead><tr><th>Order</th><th>Level</th><th>Name</th>' + (hasAmt ? '<th>Minimum gift ($)</th>' : '') + (hasDesc ? '<th>' + (L.cols.description === 'items' ? 'Thank-you items' : 'Description') + '</th>' : '') + '<th>Shown</th></tr></thead><tbody>' +
      L.rows.map(function (r) {
        var locked = (L.locked || []).indexOf(r.key) >= 0;
        return '<tr data-key="' + esc(r.key) + '"><td>' + orderButtons() + '</td><td><span class="a-small">' + esc(r.key) + '</span></td>' +
          '<td><input type="text" data-label maxlength="60" value="' + esc(r.label) + '" aria-label="Name of the ' + esc(r.key) + ' level"></td>' +
          (hasAmt ? '<td><input type="number" data-amount min="1" max="250000" step="1" value="' + esc(r.amount_dollars) + '"' + (locked ? ' readonly title="Fixed: also decides Founders seats"' : '') + ' aria-label="Minimum gift for the ' + esc(r.key) + ' level"></td>' : '') +
          (hasDesc ? '<td><textarea data-desc rows="2" maxlength="300" aria-label="Description of the ' + esc(r.key) + ' level">' + esc(r.description || '') + '</textarea></td>' : '') +
          '<td><input type="checkbox" data-enabled' + (r.enabled ? ' checked' : '') + (L.cols.enabled ? '' : ' disabled') + ' aria-label="Show the ' + esc(r.key) + ' level"></td></tr>';
      }).join('') + '</tbody></table></div>';
    refreshOrder($('tbody', box));
  }

  function saveFunds() {
    var list = $$('#s-funds tbody tr').map(function (tr) { return { key: tr.getAttribute('data-key'), enabled: $('[data-enabled]', tr).checked }; });
    if (!list.some(function (f) { return f.enabled; })) return say(msg, ERR.one_fund_needed, true);
    $('#s-funds-save').disabled = true;
    call('settings.save_funds', { funds: list }).then(function () { say(msg, 'Funds saved. The donate page uses them from now on.'); return loadSettings(); },
      function (e) { say(msg, errText(e), true); }).then(function () { $('#s-funds-save').disabled = false; });
  }

  function saveLevels() {
    var list = $$('#s-levels tbody tr').map(function (tr) {
      var amt = $('[data-amount]', tr), desc = $('[data-desc]', tr);
      return { key: tr.getAttribute('data-key'), label: $('[data-label]', tr).value, amount_dollars: amt ? Number(amt.value) : null, description: desc ? desc.value : undefined, enabled: $('[data-enabled]', tr).checked };
    });
    if (list.some(function (l) { return !l.label.trim(); })) return say(msg, 'Every level needs a name.', true);
    $('#s-levels-save').disabled = true;
    call('settings.save_levels', { levels: list }).then(function (r) {
      say(msg, 'Giving levels saved.' + ((r.notes || []).indexOf('founder_amount_locked') >= 0 ? ' The Founders amount was not changed; it also decides Founders seats.' : ''));
      return loadSettings();
    }, function (e) { say(msg, errText(e), true); }).then(function () { $('#s-levels-save').disabled = false; });
  }

  function saveLink(e) {
    e.preventDefault();
    var url = $('#s-link-url').value.trim();
    if (!/^https:\/\//.test(url)) return say(msg, ERR.bad_url, true);
    call('settings.save_link', { url: url }).then(function () { say(msg, 'Checkout link saved.'); }, function (err) { say(msg, errText(err), true); });
  }

  /* =========================================================
     boot
     ========================================================= */
  $$('[data-signout]').forEach(function (b) { b.addEventListener('click', function () { db.auth.signOut().then(function () { location.href = 'account.html'; }); }); });

  db.auth.getSession().then(function (r) {
    if (!r.data.session) { location.href = 'account.html'; return; }
    call('me').then(function (me) {
      if (me.reveal_hours) $$('[data-reveal-text]').forEach(function (el) { el.textContent = me.reveal_hours + ' hours'; });
      show('admin');
      if (page === 'admin-donations') donationsPage(); else adminPage(me);
    }, function (e) {
      if (e.code === 'not_staff') return show('denied');
      if (e.code === 'not_signed_in') { location.href = 'account.html'; return; }
      $('#a-error-text').textContent = errText(e);
      show('error');
    });
  });
})();
