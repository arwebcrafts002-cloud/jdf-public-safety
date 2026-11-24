/* ============================================================
   JDF STAFF APP: Classes and Approvals.
   Classes: sessions, who is registered, add / edit / cancel, reminders, and the setting that decides how long before
   class a confirmed member sees the address.
   Approvals: people who asked to register for classes. Approving emails them; block and unblock.
   Class requests (db/class-requests.sql): a pending account can ask for a seat ('requested', no seat). Staff see those
   rows in each roster and in "Pending accounts with class requests" on Approvals; approving turns them into seats.
   Interest list (#classes/interest): who wants which program; CSV; "Email the interest list" on a session.
   Registered into js/staff-app.js. Talks to /api/admin-tools and /api/admin-people (reveal.get / reveal.set).
   ============================================================ */
(function () {
  'use strict';
  if (typeof window === 'undefined' || !window.JDFStaff) return;
  var S = window.JDFStaff, u = S.u, html = u.html, raw = u.raw, put = u.put, $ = u.$, $$ = u.$$, enc = u.enc;
  var pad = function (n) { return String(n).padStart(2, '0'); };
  var CHANGE_WORDS = { time: 'date and time', length: 'length', title: 'name', type: 'class type', location: 'location' };
  // The calendar (js/calendar.js, lane W): who a session is for, its type, and when members first see it.
  var CAL = window.JDFCalendar || null;
  var AUDS = CAL ? CAL.AUDIENCES : [['everyone', 'Everyone'], ['women', 'Women'], ['men', 'Men'], ['kids', 'Kids'], ['teens', 'Teens'], ['seniors', 'Seniors']];
  var CATS = CAL ? CAL.CATEGORIES : [['self-defense', 'Self-defense'], ['situational-awareness', 'Situational awareness'], ['firearms-safety', 'Firearms safety'], ['martial-arts', 'Martial arts'], ['community-event', 'Community event'], ['other', 'Other']];
  var CAL_FIELDS = { audience: 'who it is for', category: 'type', publish: 'publish time (it must be before the class starts)' };
  if (u.ERR && !u.ERR.already_visible) u.ERR.already_visible = 'Members already hold seats in this session, so it cannot be hidden until a later publish time. Change the date or cancel it instead.';
  if (u.ERR) {
    u.ERR.session_not_open = u.ERR.session_not_open || 'Only a scheduled class that has not started yet can be announced.';
    u.ERR.not_published_yet = u.ERR.not_published_yet || 'Members cannot see this class yet (its publish time is later). Announce it once it is published.';
  }
  // Approve one account from anywhere in Classes or Approvals (the same members.set_status path as the Approvals table).
  function approveAccount(id, who, after) {
    if (!window.confirm('Approve ' + who + '?\n\nThey get the approved email. Their class requests become confirmed seats (or waitlist places when a class is full), and each one is emailed a confirmation.')) return Promise.resolve(false);
    return S.call('members.set_status', { id: id, status: 'approved' }).then(function (r) {
      S.toast((who + ' is approved.' + (r.email === 'sent' ? ' They were sent the approved email.' : r.email ? ' The approved email was not sent (' + r.email + ').' : '') + ' ' + u.emailSummary(r.emails)).trim());
      S.refreshBadges(); if (after) after(); return true;
    }, function (err) { S.toast(S.errText(err), true); return false; });
  }
  S.approveAccount = approveAccount;
  function calErr(err) {
    if (err && err.code === 'invalid' && err.info && err.info.fields) err.info.fields = err.info.fields.map(function (f) { return CAL_FIELDS[f] || f; });
    return S.errText(err);
  }

  function revealHours() { var me = S.getMe(); return (me && me.reveal_hours) || 48; }

  /* ---------- the address-reveal setting (shown in Classes and in Settings) ---------- */
  S.revealForm = function (box) {
    put(box, html`<form class="inline" id="reveal-form"><label class="f">Show the address to confirmed members this many hours before class<input type="number" name="hours" min="1" max="336" step="1" inputmode="numeric" value="${revealHours()}" required style="width:110px"></label>
      <button class="btn primary" type="submit" style="align-self:flex-end">Save</button><span class="small muted" id="reveal-msg" role="status" aria-live="polite" style="align-self:flex-end"></span></form>`);
    var f = $('#reveal-form', box), msg = $('#reveal-msg', box);
    S.people('reveal.get').then(function (j) { f.elements.namedItem('hours').value = j.hours; S.setRevealHours(j.hours); }, function () { /* the staff check on the page itself handles the rest */ });
    f.addEventListener('submit', function (e) {
      e.preventDefault(); msg.textContent = 'Saving…';
      S.people('reveal.set', { hours: Number(f.elements.namedItem('hours').value) }).then(function (j) {
        S.setRevealHours(j.hours);
        msg.textContent = 'Saved. A confirmed member now sees the address ' + j.hours + ' hours before class, and the reminder email goes out then.';
      }, function (err) { msg.textContent = S.errText(err); });
    });
  };

  /* ============================================================ Classes */
  var SCOPES = ['upcoming', 'drafts', 'past', 'cancelled', 'all'];

  S.register('classes', function (ctx) {
    if (ctx.sub === 'interest') return interestView(ctx);
    var el = ctx.el, cache = [], q = ctx.q || {}, pg = u.readPage(q), seq = 0, attSeq = {}, trackById = {};
    // Sessions a page at a time; `open` is the session whose attendee list was opened or paged last, so Back
    // from an attendee's profile shows it open again on the same attendee page (apage, asize).
    var st = { scope: SCOPES.indexOf(q.scope) >= 0 ? q.scope : 'upcoming', page: pg.page, size: pg.size, open: q.open || '' };
    var att = {};   // session id -> { page, size } of its attendee list
    if (st.open) att[st.open] = u.readPage(q, 'a');
    put(el, html`
      <div class="head"><div><h1>Classes</h1><p class="sub">Sessions, who is registered, and when the address becomes visible</p></div>
        <div class="actions"><label class="f" id="cl-scope-wrap" style="flex-direction:row;align-items:center;gap:8px;">Show<select id="cl-scope"><option value="upcoming">Upcoming</option><option value="drafts">Drafts</option><option value="past">Past</option><option value="cancelled">Cancelled</option><option value="all">All</option></select></label>
          <a class="btn" href="#classes/interest">Interest list</a><button type="button" class="btn" id="cl-remind">Send reminders due now</button><button type="button" class="btn primary" id="cl-add">Add a session</button></div></div>
      <div class="notice" id="cl-email-off" hidden>Email is not set up on the server yet. Saving changes works, but nobody is emailed. Call attendees about changes and cancellations.</div>
      <section class="panel"><h2>Address visibility</h2><div class="panel-b"><p class="small muted" style="margin-bottom:8px;">Members see the date, time, type and area. The venue and address go only to members with a confirmed seat, ${revealHours()} hours before class, on their schedule page and in their reminder email.</p><div id="cl-reveal"></div></div></section>
      <section class="panel" id="cl-form-card" hidden>
        <h2 id="cl-form-title">Add a session</h2>
        <form id="cl-form" class="form-grid" novalidate>
          <input type="hidden" name="id">
          <label class="f">Class type<select id="f-track" name="track_id" required></select></label>
          <label class="f">Title (optional)<input name="title" type="text" maxlength="120" placeholder="Self-defense for women, level 1"></label>
          <label class="f">Date<input name="date" type="date" required></label>
          <label class="f">Start time (Los Angeles time)<input name="start" type="time" required></label>
          <label class="f">Length<select id="f-length" name="length_minutes"><option value="30">30 minutes</option><option value="45">45 minutes</option><option value="60">1 hour</option><option value="90" selected>1 hour 30 minutes</option><option value="120">2 hours</option><option value="150">2 hours 30 minutes</option><option value="180">3 hours</option><option value="240">4 hours</option><option value="360">6 hours</option><option value="480">8 hours</option></select></label>
          <label class="f">Seats<input name="capacity" type="number" min="1" max="500" step="1" value="12" required></label>
          <label class="f">Price in dollars (0 for free)<input name="price" type="number" min="0" max="10000" step="1" value="0"></label>
          <label class="f">Status<select name="status"><option value="scheduled">Scheduled: members can see it</option><option value="draft">Draft: staff only</option></select></label>
          <label class="f">Who it is for<select name="audience">${AUDS.map(function (a) { return html`<option value="${a[0]}">${a[1]}</option>`; })}</select></label>
          <label class="f">Type<select name="category">${CATS.map(function (c) { return html`<option value="${c[0]}">${c[1]}</option>`; })}</select></label>
          <label class="f">Publish at (Los Angeles time)<input name="publish_at" type="datetime-local"><span style="font-weight:400">Empty: members see it as soon as it is saved as Scheduled.</span></label>
          <label class="f full">Area shown to every approved member (never an address)<input name="area" type="text" maxlength="80" placeholder="West Los Angeles"></label>
          <fieldset class="full private"><legend>Private location</legend>
            <p class="small muted" style="margin-bottom:8px;">Only members with a confirmed seat see this, starting ${revealHours()} hours before class. It is never in a staff alert or a change email.</p>
            <div class="form-grid" style="padding:0">
              <label class="f">Venue<input name="venue" type="text" maxlength="160"></label><label class="f">Address<input name="address" type="text" maxlength="240"></label>
              <label class="f full">Arrival notes<textarea name="arrival_notes" rows="2" maxlength="500" placeholder="Bring ID. Arrive 10 minutes early."></textarea></label></div></fieldset>
          <label class="check full" id="f-notify-wrap" hidden><input type="checkbox" name="notify" checked><span>Email the members who are registered or waitlisted if the date, time, length, name, type or location changed. The email never includes the address; a fresh reminder with the address follows ${revealHours()} hours before class.</span></label>
          <div class="full row"><button class="btn primary" type="submit" id="f-submit">Add session</button><button type="button" class="link" id="f-close">Close without saving</button><span class="small" id="f-msg" role="status" aria-live="polite"></span></div>
        </form>
      </section>
      <section class="panel" id="cl-cal-panel"${CAL ? '' : raw(' hidden')}><div class="panel-b" id="cl-cal"></div></section>
      <section class="panel" id="cl-list"><p class="empty">Loading the sessions…</p></section>
      <div id="cl-pager"></div>`);
    $('#cl-scope').value = st.scope;

    S.revealForm($('#cl-reveal'));
    if (S.getMe() && S.getMe().email_configured === false) $('#cl-email-off').hidden = false;

    S.call('tracks.list').then(function (r) {
      r.tracks.forEach(function (t) { trackById[t.id] = t; });
      put($('#f-track'), r.tracks.map(function (t) { return html`<option value="${t.id}">${t.name}${t.audience ? ' (' + t.audience + ')' : ''}</option>`; }));
      fromTrack();
    }, function (e) { S.toast(S.errText(e), true); });

    function hash(push) {
      var a = st.open && att[st.open] ? u.pageHash(att[st.open], 'a') : {};
      u.syncHash('classes', '', Object.assign({ scope: st.scope === 'upcoming' ? '' : st.scope, open: st.open }, u.pageHash(st), a), push);
    }
    var isDefault = function (a) { return !a || (a.page === 0 && a.size === u.PAGE_SIZE); };

    // The calendar: every session including drafts and ones scheduled to post later. Click one to edit it; click an
    // empty day to add one on that date. Its List view is the list below (with attendees, CSV, reminders, cancel).
    var me = S.getMe() || {};
    var cal = CAL ? CAL.create($('#cl-cal'), {
      mode: 'staff', viewer: (me.staff && me.staff.id) || 'staff', autoload: false, listEls: [$('#cl-list'), $('#cl-scope-wrap')],
      load: function (range) {
        return S.call('sessions.calendar', range).then(function (r) { return r.sessions.map(CAL.fromStaff); });
      },
      onOpen: function (s) { if (s && s.id && s.status !== 'cancelled') { openForm(s); return true; } return false; },
      onCreate: function (date, start) { openForm(null, { date: date, start: start }); },
    }) : null;
    // A new session takes who it is for and its type from the class type, until staff choose otherwise.
    function fromTrack() {
      var E = $('#cl-form').elements, t = trackById[E.namedItem('track_id').value];
      if (!t || !CAL || E.namedItem('id').value) return;
      E.namedItem('audience').value = CAL.audienceFrom(t.name, t.audience);
      E.namedItem('category').value = CAL.categoryFrom((t.slug || '') + ' ' + t.name);
    }
    $('#f-track').addEventListener('change', fromTrack);

    // push: a new page of sessions is a history entry. Each session carries its first 25 attendees; a list that
    // was on a later page (or showed more rows) is fetched again at that page.
    function loadSessions(push) {
      if (cal) cal.reload();
      var box = $('#cl-list'), mine = ++seq;
      var open = $$('details[open][data-session]', box).map(function (d) { return d.getAttribute('data-session'); });
      if (st.open && open.indexOf(st.open) < 0) open.push(st.open);
      hash(push);
      return S.call('sessions.list', { scope: st.scope, limit: st.size, offset: st.page * st.size, attendees_limit: u.PAGE_SIZE }).then(function (r) {
        if (mine !== seq) return;
        if (u.settlePage(st, r)) hash(false);
        cache = r.sessions;
        put(box, r.sessions.length ? r.sessions.map(function (s) { return sessionHtml(s, open.indexOf(s.id) >= 0); }) : html`<p class="empty">No sessions here. Use "Add a session" to create one.</p>`);
        u.showPager($('#cl-pager'), st, typeof r.total === 'number' ? r.total : r.sessions.length, 'Session pages');
        r.sessions.forEach(function (s) { if (!isDefault(att[s.id])) loadAttendees(s.id); });
      }, function (e) { if (mine === seq) { put(box, html`<p class="empty">${S.errText(e)}</p>`); put($('#cl-pager'), ''); } });
    }

    function regRow(s, x) {
      var req = x.status === 'requested';
      var notes = req ? [x.emailed ? 'request email sent' : '', x.member_status && x.member_status !== 'pending' ? 'account ' + x.member_status : ''].filter(Boolean).join(', ')
        : [x.promoted ? 'from the waitlist' : '', x.emailed ? 'confirmation sent' : '', x.reminded ? 'reminder sent' : '', x.member_status && x.member_status !== 'approved' ? 'account ' + x.member_status : ''].filter(Boolean).join(', ');
      var pill = x.status === 'confirmed' ? u.pill('confirmed', 'ok') : req ? u.pill('Requested, account pending', 'info') : u.pill('waitlist', 'wait');
      var live = s.status !== 'cancelled' && !s.past, who = x.full_name || x.email;
      return html`<tr${req ? raw(' class="requested"') : ''}><td class="who-cell">${x.email ? u.personLink(x.email, x.full_name || x.email) : html`<b>${x.full_name || 'No name given'}</b>`}<span class="sub">${x.full_name ? x.email : ''}${x.phone ? ' · ' + x.phone : ''}</span></td>
        <td>${pill}${req ? html`<span class="sub">Holds no seat until the account is approved</span>` : ''}${notes ? html`<span class="sub">${notes}</span>` : ''}</td>
        <td class="num">${live && req && x.user_id && x.member_status === 'pending' ? html`<button type="button" class="btn sm primary" data-act="approve" data-id="${s.id}" data-user="${x.user_id}" data-who="${who}">Approve account</button> ` : ''}${live ? html`<button type="button" class="link bad" data-act="remove" data-id="${s.id}" data-reg="${x.id}" data-who="${who}">${req ? 'Remove request' : 'Remove seat'}</button>` : ''}</td></tr>`;
    }
    function attTable(s, rows, total, loading) {
      if (!total) return html`<p class="empty">No registrations yet.</p>`;
      return html`<table class="tbl"><thead><tr><th>Member</th><th>Seat</th><th></th></tr></thead><tbody>${loading ? u.skeleton(Math.min(5, total), 3) : rows.map(function (x) { return regRow(s, x); })}</tbody></table>`;
    }
    // One page of one session's attendees, from the server (confirmed seats first, then the waitlist).
    function loadAttendees(id) {
      var s = cache.filter(function (x) { return x.id === id; })[0], box = $('#cl-list');
      var wrap = $('[data-att="' + id + '"]', box), pgBox = $('[data-att-pager="' + id + '"]', box);
      if (!s || !wrap || !pgBox) return;
      var a = att[id] || (att[id] = { page: 0, size: u.PAGE_SIZE }), mine = attSeq[id] = (attSeq[id] || 0) + 1;
      S.call('sessions.attendees', { id: id, limit: a.size, offset: a.page * a.size }).then(function (r) {
        if (attSeq[id] !== mine || !wrap.isConnected) return;
        if (u.settlePage(a, r) && st.open === id) hash(false);
        put(wrap, attTable(s, r.rows, r.total));
        u.showPager(pgBox, a, r.total, 'Attendee pages');
      }, function (e) { if (attSeq[id] === mine) S.toast(S.errText(e), true); });
    }

    function sessionHtml(s, isOpen) {
      var st = s.status === 'scheduled' ? (s.past ? u.pill('held', 'muted') : u.pill('scheduled', 'ok')) : s.status === 'draft' ? u.pill('draft', 'wait') : u.pill('cancelled', 'bad');
      var a = att[s.id] || { page: 0, size: u.PAGE_SIZE }, total = typeof s.registrations_total === 'number' ? s.registrations_total : s.registrations.length;
      if (s.status === 'scheduled' && !s.past && s.publish_at && !s.published) st = u.pill('posts ' + s.publish_short, 'info');
      var acts = [];
      if (s.status !== 'cancelled') acts.push(html`<button type="button" class="btn sm" data-act="edit" data-id="${s.id}">Edit</button>`);
      acts.push(html`<button type="button" class="btn sm" data-act="csv" data-id="${s.id}">Download attendee list (CSV)</button>`);
      if (s.status === 'scheduled' && !s.past && s.revealed) acts.push(html`<button type="button" class="btn sm" data-act="remind" data-id="${s.id}">Send due reminders</button>`);
      if (s.status === 'scheduled' && !s.past && s.published) acts.push(html`<button type="button" class="btn sm" data-act="announce" data-id="${s.id}">Email the interest list</button>`);
      if (s.status !== 'cancelled' && !s.past) acts.push(html`<button type="button" class="btn sm danger" data-act="cancel" data-id="${s.id}">Cancel this session</button>`);
      return html`<details class="session" data-session="${s.id}"${isOpen ? raw(' open') : ''}><summary><b>${s.date_text}, ${s.time_text}</b> ${s.name} ${st}
        <span class="seats">${s.confirmed} of ${s.capacity} seats${s.waitlist ? ', ' + s.waitlist + ' waiting' : ''}${s.requested ? ', ' + s.requested + ' requested (account pending)' : ''}</span></summary>
        <div class="inner"><dl class="facts"><div><dt>Class type</dt><dd>${s.track_name || 'Not set'}${s.audience ? ' (' + s.audience + ')' : ''}</dd></div><div><dt>Length</dt><dd>${s.length_text || 'Not set'}</dd></div>
          <div><dt>Price</dt><dd>${s.price_cents ? u.money(s.price_cents) : 'Free'}</dd></div><div><dt>Area (all members)</dt><dd>${s.area || 'None'}</dd></div>
          <div><dt>Address visible from</dt><dd>${s.reveal_text || 'Unknown: update the database'}${s.revealed && s.status === 'scheduled' ? html` ${u.pill('visible now', 'info')}` : ''}</dd></div></dl>
          <p class="small"><b>${s.venue || 'No venue set'}</b> ${s.address}${s.arrival_notes ? html`<br>${s.arrival_notes}` : ''}</p>
          <div class="tbl-wrap att" style="margin-top:8px" data-att="${s.id}">${attTable(s, s.registrations, total, !isDefault(a))}</div>
          <div data-att-pager="${s.id}">${isDefault(a) ? u.pager(a, total, 'Attendee pages') : ''}</div>
          <div class="row">${acts}</div></div></details>`;
    }

    function setLength(min) {
      var sel = $('#f-length');
      if (!$$('option', sel).some(function (o) { return Number(o.value) === min; })) {
        var o = document.createElement('option'); o.value = String(min); o.textContent = Math.floor(min / 60) + 'h ' + pad(min % 60) + 'm'; sel.appendChild(o);
      }
      sel.value = String(min);
    }
    function openForm(s, preset) {
      var f = $('#cl-form'), E = f.elements;
      f.reset(); $('#f-msg').textContent = '';
      E.namedItem('id').value = s ? s.id : '';
      if (s) {
        E.namedItem('track_id').value = s.track_id; E.namedItem('title').value = s.title || ''; E.namedItem('date').value = s.date; E.namedItem('start').value = s.start;
        setLength(s.length_minutes || 90); E.namedItem('capacity').value = s.capacity; E.namedItem('price').value = (s.price_cents || 0) / 100;
        E.namedItem('status').value = s.status === 'draft' ? 'draft' : 'scheduled'; E.namedItem('area').value = s.area || '';
        E.namedItem('venue').value = s.venue || ''; E.namedItem('address').value = s.address || ''; E.namedItem('arrival_notes').value = s.arrival_notes || '';
        E.namedItem('audience').value = s.audience_key || (CAL ? CAL.audienceFrom(s.track_name, s.audience) : 'everyone');
        E.namedItem('category').value = s.category || (CAL ? CAL.categoryFrom(s.track_name) : 'other');
        E.namedItem('publish_at').value = s.publish_local || '';
      } else {
        if (preset && preset.date) E.namedItem('date').value = preset.date;
        if (preset && preset.start) E.namedItem('start').value = preset.start;
        fromTrack();
      }
      $('#f-notify-wrap').hidden = !s || s.status !== 'scheduled';
      $('#cl-form-title').textContent = s ? 'Edit: ' + s.name + ', ' + s.date_text : 'Add a session';
      $('#f-submit').textContent = s ? 'Save changes' : 'Add session';
      $('#cl-form-card').hidden = false;
      $('#cl-form-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
      E.namedItem('track_id').focus({ preventScroll: true });
    }

    $('#cl-scope').addEventListener('change', function () { st.scope = this.value; st.page = 0; st.open = ''; loadSessions(); });
    u.bindPager($('#cl-pager'), st, function (push) { st.open = ''; loadSessions(push); });
    // Opening or closing a session, and paging its attendees, is remembered in the address bar.
    $('#cl-list').addEventListener('click', function (e) {
      var sm = e.target.closest('summary'), d = sm && sm.parentNode, id = d && d.getAttribute('data-session');
      if (!id) return;
      if (!d.open) st.open = id; else if (st.open === id) st.open = '';   // the click runs before the details opens or closes
      hash(false);
    });
    function attPage(e) {
      var box = e.target.closest('[data-att-pager]');
      if (!box) return;
      var id = box.getAttribute('data-att-pager'), a = att[id] || (att[id] = { page: 0, size: u.PAGE_SIZE });
      if (!u.pageEvent(e, a)) return;
      st.open = id;
      hash(true);
      loadAttendees(id);
      var d = box.closest('details');
      if (d && d.getBoundingClientRect().top < 0) d.scrollIntoView({ block: 'start' });
    }
    $('#cl-list').addEventListener('click', attPage);
    $('#cl-list').addEventListener('change', attPage);
    $('#cl-add').addEventListener('click', function () { openForm(null); });
    $('#f-close').addEventListener('click', function () { $('#cl-form-card').hidden = true; });
    $('#cl-remind').addEventListener('click', function (e) {
      var b = e.currentTarget; b.disabled = true; S.toast('Checking for reminders that are due…');
      S.call('reminders.run', {}).then(function (r) { S.toast(u.emailSummary(r.emails) || 'Nothing was due. Reminders go out on their own once the address becomes visible.'); loadSessions(); },
        function (err) { S.toast(S.errText(err), true); }).then(function () { b.disabled = false; });
    });
    $('#cl-form').addEventListener('submit', function (e) {
      e.preventDefault();
      var E = e.target.elements, out = $('#f-msg'), btn = $('#f-submit'), data = {};
      ['id', 'track_id', 'title', 'date', 'start', 'length_minutes', 'capacity', 'price', 'status', 'area', 'venue', 'address', 'arrival_notes', 'audience', 'category', 'publish_at'].forEach(function (n) { data[n] = E.namedItem(n).value; });
      data.length_minutes = Number(data.length_minutes); data.capacity = Number(data.capacity); data.notify = !!E.namedItem('notify').checked;
      var editing = !!data.id; if (!editing) delete data.id;
      if (!data.date || !data.start) { out.textContent = 'Pick the date and the start time.'; return; }
      if (data.publish_at && data.publish_at >= data.date + 'T' + data.start) { out.textContent = 'Set the publish time before the class starts, or leave it empty.'; return; }
      if (data.status === 'scheduled' && (!data.venue.trim() || !data.address.trim())) { out.textContent = 'Add the venue and the address. Only members with a confirmed seat see them, shortly before class.'; return; }
      btn.disabled = true; out.textContent = 'Saving…';
      S.call('sessions.save', data).then(function (r) {
        var text = !editing ? 'Session added.' : r.changes && r.changes.length ? 'Saved. Changed: ' + r.changes.map(function (c) { return CHANGE_WORDS[c] || c; }).join(', ') + '.' : 'Saved. Nothing an attendee would notice changed, so nobody was emailed.';
        if (r.over_capacity) text += ' More members hold a confirmed seat than there are seats now. Nobody was removed.';
        if (r.calendar_saved === false) text += ' Who it is for and the type were not kept: the database needs an update (db/calendar.sql) first.';
        var em = u.emailSummary(r.emails); if (em) text += ' ' + em;
        S.toast(text); $('#cl-form-card').hidden = true; loadSessions();
      }, function (err) { out.textContent = calErr(err); }).then(function () { btn.disabled = false; });
    });
    $('#cl-list').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-act]');
      if (!b) return;
      var id = b.getAttribute('data-id'), act = b.getAttribute('data-act'), s = cache.filter(function (x) { return x.id === id; })[0];
      if (!s) return;
      if (act === 'edit') return openForm(s);
      if (act === 'csv') return S.downloadCsv(function () { return S.call('sessions.list', { id: id, format: 'csv' }, true); });
      if (act === 'remind') {
        b.disabled = true;
        return S.call('reminders.run', { session_id: id }).then(function (r) { S.toast(u.emailSummary(r.emails) || 'No reminders were due for this session.'); loadSessions(); }, function (err) { S.toast(S.errText(err), true); b.disabled = false; });
      }
      if (act === 'cancel') {
        var n = s.confirmed + s.waitlist;
        var reason = window.prompt('Cancel "' + s.name + '" on ' + s.date_text + '?\n\n' +
          (n ? n + ' registered or waitlisted ' + (n === 1 ? 'member is' : 'members are') + ' emailed that it is cancelled (no address in that email). ' : 'Nobody is registered yet. ') +
          'Optional: type a short reason to include in the email. Press Cancel to keep the session.', '');
        if (reason === null) return;
        b.disabled = true;
        return S.call('sessions.cancel', { id: id, reason: reason }).then(function (r) { S.toast(r.already_cancelled ? 'That session was already cancelled.' : ('Session cancelled. ' + u.emailSummary(r.emails)).trim()); loadSessions(); }, function (err) { S.toast(S.errText(err), true); b.disabled = false; });
      }
      if (act === 'approve') {
        b.disabled = true;
        return approveAccount(b.getAttribute('data-user'), b.getAttribute('data-who') || 'this member', loadSessions).then(function (done) { if (!done) b.disabled = false; });
      }
      if (act === 'announce') {
        b.disabled = true;
        return S.call('sessions.announce', { id: id, preview: true }).then(function (p) {
          if (!p.recipients) {
            S.toast('Nobody to email: ' + (p.already_sent ? p.already_sent + ' already got this announcement, ' : '') + (p.already_registered ? p.already_registered + ' already registered, ' : '') + 'and the interest list has nobody else who can be emailed.');
            b.disabled = false; return;
          }
          if (!window.confirm('Email the interest list about "' + s.name + '" on ' + s.date_text + '?\n\n' + p.recipients + (p.recipients === 1 ? ' person gets' : ' people get') + ' "A new class date was posted, sign in to request a seat". No address is in it.' +
            (p.already_sent ? '\n' + p.already_sent + ' already got it for this class and are skipped.' : '') + (p.already_registered ? '\n' + p.already_registered + ' already registered and are skipped.' : '') + '\nBlocked accounts are never emailed. Each person gets it once per class.')) { b.disabled = false; return; }
          return S.call('sessions.announce', { id: id }).then(function (r) {
            var text = u.emailSummary(r.emails) || 'Nobody was emailed.';
            if (r.remaining) text += ' ' + r.remaining + ' still to send: press the button again to finish.';
            S.toast(text, !!(r.tally && r.tally.failed)); b.disabled = false;
          });
        }).catch(function (err) { S.toast(S.errText(err), true); b.disabled = false; });
      }
      if (act === 'remove') {
        var who = b.getAttribute('data-who') || 'this member';
        if (!window.confirm('Remove ' + who + ' from "' + s.name + '"?\n\nIf someone is on the waitlist, they get the seat and an email. ' + who + ' is not emailed; let them know yourself.')) return;
        b.disabled = true;
        return S.call('registrations.remove', { id: b.getAttribute('data-reg') }).then(function (r) { S.toast(r.already_removed ? 'That seat was already cancelled.' : ('Seat removed. ' + u.emailSummary(r.emails)).trim()); loadSessions(); }, function (err) { S.toast(S.errText(err), true); b.disabled = false; });
      }
    });
    loadSessions();
  });

  /* ============================================================ Interest list (#classes/interest) */
  var PROGRAM_OPTS = [['', 'Every program'], ['civilian', 'Civilian self-defense'], ['women', 'Women'], ['firearms', 'Firearms safety'], ['kids', 'Kids'], ['not_sure', 'Not sure yet']];
  var ACCT_OPTS = [['', 'Any account status'], ['pending', 'Waiting for approval'], ['approved', 'Approved'], ['blocked', 'Blocked']];
  function statusPill(st) { return st ? u.pill(st === 'pending' ? 'waiting' : st, st === 'approved' ? 'ok' : st === 'blocked' ? 'bad' : 'wait') : u.pill('no account', 'muted'); }

  function interestView(ctx) {
    var el = ctx.el, q = ctx.q || {}, pg = u.readPage(q), seq = 0;
    var st = { page: pg.page, size: pg.size, program: q.program || '', status: q.status || '', q: q.q || '', sort: q.sort || 'created_at', dir: q.dir || (q.sort ? 'asc' : 'desc') };
    var opt = function (list, cur) { return list.map(function (o) { return html`<option value="${o[0]}"${o[0] === cur ? raw(' selected') : ''}>${o[1]}</option>`; }); };
    put(el, html`
      <div class="head"><div><h1>Class interest list</h1><p class="sub" id="in-sub">Members who asked to hear about new class dates. No obligation on their side.</p></div>
        <div class="actions"><a class="btn" href="#classes">Back to classes</a><button type="button" class="btn" id="in-csv">Download CSV</button></div></div>
      <form class="toolbar" id="in-filters" autocomplete="off" role="search">
        <label class="f grow">Search<input type="search" name="q" placeholder="Name, email, phone or note" value="${st.q}"></label>
        <label class="f">Program<select name="program">${opt(PROGRAM_OPTS, st.program)}</select></label>
        <label class="f">Account<select name="status">${opt(ACCT_OPTS, st.status)}</select></label>
      </form>
      <div class="tbl-wrap"><table class="tbl"><thead id="in-head"></thead><tbody id="in-rows"></tbody></table></div>
      <div id="in-pager"></div>
      <p class="small muted" style="margin-top:10px;">To tell everyone about a new date, open the session under Classes and press "Email the interest list". Pending and approved accounts are emailed once per class; blocked accounts never are.</p>`);
    var form = $('#in-filters'), head = $('#in-head'), body = $('#in-rows');
    function params() { var f = u.readForm(form), o = {}; if (f.q) o.q = f.q; if (f.program) o.program = f.program; if (f.status) o.status = f.status; return o; }
    function head_() { put(head, html`<tr>${u.th('Person', 'name', st, '')}${u.th('Account', 'status', st, '')}<th>Programs</th>${u.th('Level', 'level', st, 'hide-sm')}<th class="hide-sm">Note</th>${u.th('Joined the list', 'created_at', st, '')}</tr>`); }
    function hash(push, p) {
      var plain = st.sort === 'created_at' && st.dir === 'desc';
      u.syncHash('classes', 'interest', Object.assign({}, p || params(), { sort: plain ? '' : st.sort, dir: plain ? '' : st.dir }, u.pageHash(st)), push);
    }
    function rowHtml(r) {
      var name = r.full_name || 'No name given';
      return html`<tr><td class="who-cell">${r.email ? u.personLink(r.email, name) : html`<b>${name}</b>`}<span class="sub">${r.email}${r.phone ? ' · ' + r.phone : ''}</span></td>
        <td>${statusPill(r.status)}</td><td>${r.program_labels.length ? r.program_labels.join(', ') : html`<span class="muted">None chosen</span>`}</td>
        <td class="hide-sm">${r.level_label || ''}</td><td class="hide-sm" style="max-width:280px;white-space:pre-wrap">${r.note}</td>
        <td class="nowrap">${u.day(r.created_at)}${r.updated_at && r.updated_at !== r.created_at ? html`<span class="sub">updated ${u.day(r.updated_at)}</span>` : ''}</td></tr>`;
    }
    function load(push) {
      var mine = ++seq, p = params();
      hash(push, p); head_(); put(body, u.skeleton(5, 6));
      S.call('interest.list', Object.assign({}, p, { sort: st.sort, dir: st.dir, limit: st.size, offset: st.page * st.size })).then(function (r) {
        if (mine !== seq) return;
        if (u.settlePage(st, r)) hash(false, p);
        var c = r.counts || { total: 0, by_program: {} };
        $('#in-sub').textContent = c.total + ' on the list · ' + PROGRAM_OPTS.slice(1).map(function (o) { return o[1] + ' ' + (c.by_program[o[0]] || 0); }).join(' · ');
        put(body, r.rows.length ? r.rows.map(rowHtml) : html`<tr><td colspan="6" class="empty">${c.total ? 'Nobody matches these filters.' : 'Nobody is on the interest list yet.'}</td></tr>`);
        u.showPager($('#in-pager'), st, typeof r.total === 'number' ? r.total : r.rows.length, 'Interest list pages');
      }, function (e) { if (mine === seq) { put(body, html`<tr><td colspan="6" class="empty">${S.errText(e)}</td></tr>`); put($('#in-pager'), ''); } });
    }
    function apply() { st.page = 0; load(); }
    form.addEventListener('submit', function (e) { e.preventDefault(); apply(); });
    form.addEventListener('input', u.debounce(function (e) { if (e.target.type === 'search') apply(); }, 350));
    form.addEventListener('change', function (e) { if (e.target.type !== 'search') apply(); });
    u.bindSort(head, st, { name: 'asc', status: 'asc', level: 'asc', created_at: 'desc' }, load);
    u.bindPager($('#in-pager'), st, load);
    $('#in-csv').addEventListener('click', function () { var p = params(); S.downloadCsv(function () { return S.call('interest.list', Object.assign({}, p, { sort: st.sort, dir: st.dir, format: 'csv' }), true); }); });
    load();
  }

  /* ---------- Approvals: pending accounts that already asked for a seat ---------- */
  function requestsPanel(box, reload) {
    put(box, html`<p class="empty">Loading class requests…</p>`);
    return S.call('requests.list').then(function (r) {
      if (!r.rows.length) { put(box, html`<p class="small muted">No pending account has asked for a class seat.</p>`); return; }
      put(box, html`<p class="small muted" style="margin-bottom:8px;">${r.total} ${r.total === 1 ? 'account is' : 'accounts are'} waiting for approval with ${r.open_requests} open class ${r.open_requests === 1 ? 'request' : 'requests'}. A request holds no seat. Approving turns each request into a confirmed seat, or a waitlist place when the class is full, oldest request first, and emails the confirmation. Leave pending to decide later; block to cancel the requests.</p>
        <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Person</th><th>Classes requested</th><th class="hide-sm">Interest</th><th></th></tr></thead><tbody>${r.rows.map(function (m) {
          var name = m.full_name || 'No name given';
          return html`<tr data-req-row="${m.id}"><td class="who-cell">${m.email ? u.personLink(m.email, name) : html`<b>${name}</b>`}<span class="sub">${m.email}${m.phone ? ' · ' + m.phone : ''}</span>${m.email_confirmed === false ? html`<span class="sub">${u.pill('email not confirmed', 'wait')}</span>` : ''}</td>
            <td>${m.requests.map(function (x) { return html`<div>${x.name}<span class="sub">${x.date_text} · asked ${u.day(x.requested_at)}</span></div>`; })}</td>
            <td class="hide-sm">${m.interest ? html`${m.interest.programs.join(', ')}${m.interest.level ? html`<span class="sub">${m.interest.level}</span>` : ''}` : html`<span class="muted">Not on the list</span>`}</td>
            <td><div style="display:flex;gap:6px;flex-wrap:wrap">${m.email_confirmed === false ? html`<span class="small muted">Waiting for them to confirm their email</span>` : html`<button type="button" class="btn sm primary" data-req-act="approve" data-id="${m.id}" data-who="${name}">Approve</button>`}
              <button type="button" class="btn sm" data-req-act="leave" data-id="${m.id}">Leave pending</button><button type="button" class="btn sm danger" data-req-act="block" data-id="${m.id}" data-who="${name}">Block</button></div></td></tr>`;
        })}</tbody></table></div>`);
    }, function (e) { put(box, html`<p class="small muted">${S.errText(e)}</p>`); });
  }
  S.requestsPanel = requestsPanel;

  /* ============================================================ Approvals */
  var STATUS_TABS = [['pending', 'Waiting for approval'], ['approved', 'Approved'], ['blocked', 'Blocked'], ['all', 'Everyone']];

  S.register('approvals', function (ctx) {
    var el = ctx.el, q = ctx.q, pg = u.readPage(q);
    var st = { page: pg.page, size: pg.size, status: q.status || 'pending', ready: q.ready || '', q: q.q || '', from: q.from || '', to: q.to || '', sort: q.sort || 'created_at', dir: q.dir || (q.sort ? 'asc' : 'desc') };
    var counts = null, seq = 0;

    put(el, html`
      <div class="head"><div><h1>Approvals</h1><p class="sub" id="ap-sub">People who asked to register for classes. Approve them and they are emailed.</p></div></div>
      <section class="panel" id="ap-req-panel"><h2>Pending accounts with class requests</h2><div class="panel-b" id="ap-req"></div></section>
      <nav class="tabs" id="ap-tabs" aria-label="Status"></nav>
      <form class="toolbar" id="ap-filters" autocomplete="off" role="search">
        <label class="f grow">Search<input type="search" name="q" placeholder="Name, email or phone" value="${st.q}"></label>
        <label class="f">Email confirmed<select name="confirmed"><option value="any">Any</option><option value="yes"${q.confirmed === 'yes' ? raw(' selected') : ''}>Yes</option><option value="no"${q.confirmed === 'no' ? raw(' selected') : ''}>No</option></select></label>
        <label class="f">Asked from<input type="date" name="from" value="${st.from}"></label>
        <label class="f">to<input type="date" name="to" value="${st.to}"></label>
        <label class="check" style="align-self:center"><input type="checkbox" name="ready" value="1"${st.ready ? raw(' checked') : ''}> Ready to approve only</label>
        <label class="check" style="align-self:center"><input type="checkbox" name="requests" value="1"${q.requests ? raw(' checked') : ''}> Asked for a class only</label>
      </form>
      <div class="tbl-wrap"><table class="tbl"><thead id="ap-head"></thead><tbody id="ap-rows"></tbody></table></div>
      <div id="ap-pager"></div>
      <p class="small muted" style="margin-top:10px;">Approve only after the person has confirmed their email. Approving sends them the approved email with a link to the schedule. Unblocking returns an account to "waiting for approval"; seats cancelled by a block are not restored. Staff accounts are managed under Settings, Staff.</p>`);

    var form = $('#ap-filters'), head = $('#ap-head'), body = $('#ap-rows');
    function head_() {
      put(head, html`<tr>${u.th('Person', 'name', st, '')}${u.th('Asked', 'created_at', st, '')}${u.th('Email', 'confirmed', st, 'hide-sm')}${u.th('Status', 'status', st, '')}${u.th('Seats', 'seats', st, 'hide-sm num')}${u.th('Requests', 'requests', st, 'hide-sm num')}<th class="hide-sm">Staff note (they never see it)</th><th></th></tr>`);
    }
    function tabs() {
      put($('#ap-tabs'), STATUS_TABS.map(function (t) {
        var n = counts ? (t[0] === 'all' ? counts.total : counts[t[0]] || 0) : '';
        return html`<a href="#approvals?status=${t[0]}" data-status="${t[0]}"${st.status === t[0] ? raw(' aria-current="page"') : ''}>${t[1]}${n !== '' ? html`<span class="count" style="${t[0] === 'pending' && n ? '' : 'background:#e3e6eb;color:#334155'}">${n}</span>` : ''}</a>`;
      }));
    }
    function memberRow(m) {
      var name = m.full_name || 'No name given';
      var set = function (status, label, cls) { return html`<button type="button" class="btn sm${cls ? ' ' + cls : ''}" data-set="${status}" data-id="${m.id}" data-who="${name}">${label}</button>`; };
      var acts = [];
      if (m.is_me) acts.push(html`<span class="small muted">This is you</span>`);
      else if (m.role === 'staff') acts.push(html`<span class="small muted">Staff account</span>`);
      else {
        if (m.status === 'pending') acts.push(m.email_confirmed ? set('approved', 'Approve and email', 'primary') : html`<span class="small muted">Waiting for them to confirm their email</span>`);
        acts.push(m.status === 'blocked' ? set('pending', 'Unblock') : set('blocked', 'Block', 'danger'));
      }
      return html`<tr><td class="who-cell">${m.email ? u.personLink(m.email, name) : html`<b>${name}</b>`}<span class="sub">${m.email}${m.phone ? ' · ' + m.phone : ''}</span></td>
        <td class="nowrap">${u.day(m.created_at)}${m.last_sign_in_at ? html`<span class="sub">last sign-in ${u.day(m.last_sign_in_at)}</span>` : ''}</td>
        <td class="hide-sm">${m.email_confirmed ? u.pill('confirmed', 'ok') : u.pill('not confirmed', 'wait')}</td>
        <td>${u.pill(m.status === 'pending' ? 'waiting' : m.status, m.status === 'approved' ? 'ok' : m.status === 'blocked' ? 'bad' : 'wait')}${m.role === 'staff' ? html` ${u.pill('staff', 'info')}` : ''}</td>
        <td class="hide-sm num">${m.upcoming_seats || 0}</td>
        <td class="hide-sm num">${m.open_requests ? u.pill(m.open_requests + ' requested', 'info') : '0'}</td>
        <td class="hide-sm" style="min-width:200px"><textarea rows="2" maxlength="4000" data-note="${m.id}" aria-label="Staff note about ${name}">${m.note}</textarea><button type="button" class="link small" data-save-note="${m.id}">Save note</button>${m.note_updated_at ? html` <span class="small muted">saved ${u.day(m.note_updated_at)}</span>` : ''}</td>
        <td><div style="display:flex;gap:6px;flex-wrap:wrap">${acts}</div></td></tr>`;
    }
    function params() {
      var f = u.readForm(form), o = {};
      if (st.status !== 'all') o.status = st.status;
      if (f.q) o.q = f.q; if (f.confirmed && f.confirmed !== 'any') o.confirmed = f.confirmed; if (f.from) o.from = f.from; if (f.to) o.to = f.to;
      // A checkbox's value is "1" whether or not it is ticked: read whether it is ticked.
      if (form.elements.namedItem('ready').checked) o.ready = true;
      if (form.elements.namedItem('requests').checked) o.requests = true;
      return o;
    }
    function hash(push, p) {
      var plain = st.sort === 'created_at' && st.dir === 'desc';
      p = p || params();
      u.syncHash('approvals', '', Object.assign({}, p, { ready: p.ready ? '1' : '', requests: p.requests ? '1' : '', status: st.status, sort: plain ? '' : st.sort, dir: plain ? '' : st.dir }, u.pageHash(st)), push);
    }
    // push: a new page is a history entry. Status, filters, search and sort run on the server over every account.
    function load(push) {
      var mine = ++seq, p = params();
      hash(push, p);
      put(body, u.skeleton(6, 7)); head_(); tabs();
      S.call('members.list', Object.assign({}, p, { sort: st.sort, dir: st.dir, limit: st.size, offset: st.page * st.size })).then(function (r) {
        if (mine !== seq) return;
        if (u.settlePage(st, r)) hash(false, p);
        counts = r.counts;
        var total = typeof r.total === 'number' ? r.total : r.members.length;
        $('#ap-sub').textContent = counts.total + ' accounts · ' + (counts.pending || 0) + ' waiting (' + counts.ready + ' ready to approve' + (counts.with_requests ? ', ' + counts.with_requests + ' asked for a class' : '') + ') · ' + (counts.approved || 0) + ' approved · ' + (counts.blocked || 0) + ' blocked';
        head_(); tabs();
        put(body, r.members.length ? r.members.map(memberRow) : html`<tr><td colspan="8" class="empty">${st.status === 'pending' ? 'Nobody is waiting for approval.' : 'No accounts match these filters.'}</td></tr>`);
        u.showPager($('#ap-pager'), st, total, 'Account pages');
      }, function (e) { if (mine === seq) { put(body, html`<tr><td colspan="8" class="empty">${S.errText(e)}</td></tr>`); put($('#ap-pager'), ''); } });
    }
    function reloadAll() { requestsPanel($('#ap-req')); load(); }
    $('#ap-req').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-req-act]');
      if (!b) return;
      var act = b.getAttribute('data-req-act'), id = b.getAttribute('data-id'), who = b.getAttribute('data-who') || 'this member';
      if (act === 'leave') { var tr = b.closest('tr'); if (tr) tr.hidden = true; S.toast('Left pending. The request stays on file and holds no seat.'); return; }
      if (act === 'approve') { b.disabled = true; return approveAccount(id, who, reloadAll).then(function (done) { if (!done) b.disabled = false; }); }
      if (act === 'block') {
        if (!window.confirm('Block ' + who + '?\n\nTheir class requests are cancelled and they can no longer see the schedule.')) return;
        b.disabled = true;
        S.call('members.set_status', { id: id, status: 'blocked' }).then(function (r) { S.toast((who + ' is blocked. ' + u.emailSummary(r.emails)).trim()); S.refreshBadges(); reloadAll(); }, function (err) { S.toast(S.errText(err), true); b.disabled = false; });
      }
    });
    requestsPanel($('#ap-req'));
    function apply() { st.page = 0; load(); }
    form.addEventListener('submit', function (e) { e.preventDefault(); apply(); });
    form.addEventListener('input', u.debounce(function (e) { if (e.target.type === 'search') apply(); }, 350));
    form.addEventListener('change', function (e) { if (e.target.type !== 'search') apply(); });
    $('#ap-tabs').addEventListener('click', function (e) { var a = e.target.closest('a[data-status]'); if (!a) return; e.preventDefault(); st.status = a.getAttribute('data-status'); apply(); });
    u.bindSort(head, st, { created_at: 'desc', name: 'asc', status: 'asc', confirmed: 'desc', seats: 'desc', requests: 'desc' }, load);
    u.bindPager($('#ap-pager'), st, load);
    body.addEventListener('click', function (e) {
      var b = e.target.closest('button');
      if (!b) return;
      var noteId = b.getAttribute('data-save-note');
      if (noteId) {
        var ta = $('textarea[data-note="' + noteId + '"]');
        b.disabled = true;
        return S.call('members.note', { id: noteId, note: ta.value }).then(function () { S.toast('Note saved.'); }, function (err) { S.toast(S.errText(err), true); }).then(function () { b.disabled = false; });
      }
      var status = b.getAttribute('data-set');
      if (!status) return;
      var who = b.getAttribute('data-who');
      if (status === 'blocked' && !window.confirm('Block ' + who + '?\n\nTheir class seats are cancelled (the next people waiting get them) and they can no longer see the schedule.')) return;
      b.disabled = true;
      S.call('members.set_status', { id: b.getAttribute('data-id'), status: status }).then(function (r) {
        var words = { approved: who + ' is approved and can now register for classes.' + (r.email === 'sent' ? ' They were sent the approved email.' : r.email ? ' The approved email was not sent (' + r.email + ').' : ''), blocked: who + ' is blocked.', pending: who + ' is unblocked and waiting for approval again.' };
        S.toast((words[status] + ' ' + u.emailSummary(r.emails)).trim()); S.refreshBadges(); reloadAll();
      }, function (err) { S.toast(S.errText(err), true); b.disabled = false; });
    });
    load();
  });
})();
