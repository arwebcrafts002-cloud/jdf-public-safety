/* ============================================================
   JDF STAFF APP: EMAIL COMPOSER (the #email view of admin.html)
   Staff only. Talks to /api/email-campaign with the signed-in
   member's access token; the server checks staff again.
   js/staff-app.js calls JDFStaffEmail.show() when #email opens.
   ============================================================ */
(function () {
  'use strict';
  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var host = null, token = '';
  var state = { id: null, status: 'draft', templates: [], confirmed: null, pendingAction: null, sending: false };

  var ERR = {
    not_signed_in: 'Please sign in again.', not_staff: 'This account is not staff.', not_configured: 'Email is not set up on this copy of the site.',
    'email not configured': 'Email sending is not configured yet (no Resend key).', subject_required: 'Add a subject line first.',
    not_a_draft: 'Only a draft can be changed. Cancel the schedule first.', unfilled_tags: 'Fill in every number and detail below first.',
    confirm_count_mismatch: 'The number of subscribers changed or does not match. Reload the count and try again.',
    mailing_address_missing: 'The mailing address (MAILING_ADDRESS) is not set on the server, which the law requires in marketing email.',
    no_confirmed_subscribers: 'There are no confirmed subscribers yet.', schedule_in_future: 'Pick a time at least a few minutes from now.',
    template_placeholders: 'This template still has a placeholder note that needs a real fact (for example the tax statement or the price of a patrol day). It cannot be sent yet.',
    empty_campaign: 'Add a subject and a message first.', already_started: 'This campaign has already started.', bad_template: 'Choose a template.'
  };
  function say(text, kind) { var m = $('#e-msg'); m.textContent = text || ''; m.className = 'small ' + (kind === 'bad' ? 'msg-bad' : kind === 'ok' ? 'msg-ok' : ''); if (text) m.scrollIntoView({ block: 'nearest' }); }
  function errText(r) { return (r && (ERR[r.error] || r.error)) || 'Something went wrong. Try again.'; }

  function api(method, body) {
    // Ask the app for the session each time so a long editing session never sends an expired token.
    return host.token().then(function (t) { token = t; return rawApi(method, body); });
  }
  function rawApi(method, body) {
    return fetch('/api/email-campaign' + (method === 'GET' && body ? '?id=' + encodeURIComponent(body) : ''), {
      method: method === 'GET' ? 'GET' : 'POST',
      headers: Object.assign({ Authorization: 'Bearer ' + token }, method === 'GET' ? {} : { 'Content-Type': 'application/json' }),
      body: method === 'GET' ? undefined : JSON.stringify(body)
    }).then(function (r) { return r.json().catch(function () { return { ok: false, error: 'bad response' }; }).then(function (j) { j.httpStatus = r.status; return j; }); })
      .catch(function () { return { ok: false, error: 'Could not reach the server.' }; });
  }

  /* ---------- form <-> state ---------- */
  function mergeValues() { var m = {}; $$('#e-merge input').forEach(function (i) { m[i.name] = i.value; }); return m; }
  function formData() {
    return { id: state.id, name: $('#e-name').value, template: $('#e-template').value, subject: $('#e-subject').value, body_md: $('#e-body').value, merge: mergeValues() };
  }
  function tagLabel(t) { return t.replace(/_/g, ' ').replace(/^./, function (c) { return c.toUpperCase(); }); }
  function renderMerge(values, missing) {
    var t = state.templates.filter(function (x) { return x.name === $('#e-template').value; })[0];
    var tags = t ? t.tags : [];
    var cur = values || mergeValues();
    $('#e-merge').innerHTML = tags.map(function (g) {
      var v = cur[g] == null ? '' : cur[g];
      return '<label class="f" for="m-' + esc(g) + '">' + esc(tagLabel(g)) + '<input type="text" id="m-' + esc(g) + '" name="' + esc(g) + '" value="' + esc(v) + '" maxlength="2000"' + ((missing || []).indexOf(g) >= 0 ? ' class="e-missing"' : '') + '></label>';
    }).join('') || '<p class="small muted">This template has no extra fields.</p>';
  }
  function setLocked(locked) {
    $$('#e-form input, #e-form select, #e-form textarea, #e-save').forEach(function (el) { el.disabled = locked; });
  }
  function load(c) {
    state.id = c ? c.id : null; state.status = c ? c.status : 'draft';
    $('#e-editor-title').textContent = c ? 'Edit: ' + (c.name || c.subject) : 'New campaign';
    $('#e-name').value = c ? c.name || '' : '';
    var defTemplate = state.templates.length ? state.templates[0].name : '';
    $('#e-template').value = c ? c.template : defTemplate;
    $('#e-subject').value = c ? c.subject : '';
    $('#e-body').value = c ? c.body_md : '';
    var base = Object.assign({}, state.defaultMerge || {}, c ? c.merge || {} : {});
    renderMerge(base);
    $('#e-delete').hidden = !(c && c.status === 'draft');
    $('#e-send-card').hidden = !c;
    $('#e-preview-card').hidden = true;
    $('#e-confirm').hidden = true;
    $('#e-unschedule').hidden = !(c && c.status === 'scheduled');
    var editable = !c || c.status === 'draft';
    setLocked(!editable);
    $('#e-schedule').disabled = $('#e-send').disabled = $('#e-when').disabled = !editable;
    $('#e-progress').textContent = '';
    if (c && c.status === 'sending') { $('#e-progress').textContent = 'Sending is in progress.'; resume(); }
  }

  /* ---------- list ---------- */
  function when(c) { var d = c.status === 'sent' ? c.sent_at : c.scheduled_at; return d ? new Date(d).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '-'; }
  // Paging (lane R): 25 campaigns per page (25, 50 or 100), the page kept in the address bar (#email?page=2).
  // The server sends the newest 100 campaigns (api/email-campaign.js), so these pages are cut here in the browser.
  var paging = { page: 0, size: 25 }, lastList = [], pagerBox = null;
  function pagerTools() { return window.JDFStaff && window.JDFStaff.u; }
  function ensurePager() {
    var U = pagerTools();
    if (pagerBox || !U) return pagerBox;
    var wrap = $('#e-list').closest('.tbl-wrap');
    pagerBox = document.createElement('div');
    wrap.parentNode.insertBefore(pagerBox, wrap.nextSibling);
    function on(e) {
      if (!U.pageEvent(e, paging)) return;
      var q = U.pageHash(paging), qs = Object.keys(q).filter(function (k) { return q[k]; }).map(function (k) { return k + '=' + q[k]; }).join('&');
      var next = '#email' + (qs ? '?' + qs : '');
      if (location.hash !== next) history.pushState(null, '', next);   // a new history entry: Back returns to the page before
      renderList(lastList);
    }
    pagerBox.addEventListener('click', on);
    pagerBox.addEventListener('change', on);
    return pagerBox;
  }
  function renderList(list) {
    var U = pagerTools();
    lastList = list || [];
    if (U) {
      var info = U.pageInfo(paging.page, paging.size, lastList.length);
      paging.page = info.page;
      list = lastList.slice(paging.page * paging.size, (paging.page + 1) * paging.size);
      if (ensurePager()) U.showPager(pagerBox, paging, lastList.length, 'Campaign pages');
    }
    $('#e-list').innerHTML = (list.length ? list : []).map(function (c) {
      return '<tr><td>' + esc(c.name || c.subject) + '<br><span class="small muted">' + esc(c.subject) + '</span></td><td><span class="e-pill ' + esc(c.status) + '">' + esc(c.status) + '</span></td><td>' + esc(when(c)) + '</td><td>' +
        (c.status === 'sent' || c.status === 'sending' ? esc(c.sent_count) + (c.failed_count ? ' (' + esc(c.failed_count) + ' failed)' : '') : '-') + '</td><td><button class="link" type="button" data-open="' + esc(c.id) + '">' + (c.status === 'draft' ? 'Edit' : 'View') + '</button></td></tr>';
    }).join('') || '<tr><td colspan="5">No campaigns yet. Start one below.</td></tr>';
    $$('[data-open]').forEach(function (b) {
      b.addEventListener('click', function () {
        api('GET', b.getAttribute('data-open')).then(function (r) { if (r.ok) { load(r.campaign); $('#e-editor-card').scrollIntoView({ behavior: 'smooth', block: 'start' }); } else say(errText(r), 'bad'); });
      });
    });
  }
  function refresh() {
    return api('GET').then(function (r) {
      if (r.httpStatus === 401 || r.httpStatus === 403) { if (host.onDenied) host.onDenied(); return null; }
      if (!r.ok) { say(errText(r), 'bad'); return null; }
      state.templates = r.templates; state.confirmed = r.audience.confirmed; state.defaultMerge = r.defaultMerge;
      $('#e-template').innerHTML = r.templates.map(function (t) { return '<option value="' + esc(t.name) + '">' + esc(t.name.replace(/-/g, ' ')) + '</option>'; }).join('');
      $('#e-me').textContent = r.staffEmail || 'your own address';
      $('#e-audience').textContent = state.confirmed == null ? 'Could not count subscribers.' : state.confirmed + ' confirmed subscribers will receive a campaign today.';
      $('#e-count').textContent = state.confirmed == null ? '?' : state.confirmed;
      var warn = [];
      if (!r.configured.email) warn.push('Sending is not configured on the server yet (no Resend key), so tests and sends will fail.');
      if (!r.configured.mailingAddress) warn.push('The organization mailing address is not set on the server. Marketing email cannot be scheduled or sent until it is.');
      $('#e-warn').hidden = !warn.length; $('#e-warn').textContent = warn.join(' ');
      renderList(r.campaigns);
      return r;
    });
  }

  /* ---------- actions ---------- */
  function save() {
    var d = formData();
    if (!d.subject.trim()) { say('Add a subject line first.', 'bad'); $('#e-subject').focus(); return Promise.resolve(null); }
    d.action = 'save';
    return api('POST', d).then(function (r) {
      if (!r.ok) { say(errText(r), 'bad'); return null; }
      state.id = r.campaign.id; state.status = r.campaign.status;
      $('#e-send-card').hidden = false; $('#e-delete').hidden = false;
      $('#e-editor-title').textContent = 'Edit: ' + (r.campaign.name || r.campaign.subject);
      refresh();
      return r.campaign;
    });
  }
  function preview() {
    var d = formData(); d.action = 'preview';
    return api('POST', d).then(function (r) {
      if (!r.ok) { say(errText(r), 'bad'); return; }
      $('#e-preview-card').hidden = false;
      $('#e-frame').srcdoc = r.html;
      $('#e-preview-subject').innerHTML = 'Subject: <b>' + esc(r.subject) + '</b>' + (r.missing.length ? ' &nbsp; Still to fill: ' + esc(r.missing.map(tagLabel).join(', ')) : '');
      $('#e-textpart').textContent = r.text;
      renderMerge(null, r.missing);
      $('#e-preview-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }
  function test() {
    save().then(function (c) {
      if (!c) return;
      say('Sending a test...');
      api('POST', { action: 'test', id: c.id }).then(function (r) { say(r.ok ? 'Test sent to ' + r.sent_to + '. Check your inbox.' : errText(r), r.ok ? 'ok' : 'bad'); });
    });
  }
  function askConfirm(kind) {
    save().then(function (c) {
      if (!c) return;
      api('GET').then(function (r) {
        if (!r.ok) return say(errText(r), 'bad');
        state.confirmed = r.audience.confirmed; $('#e-count').textContent = state.confirmed;
        if (!state.confirmed) return say(ERR.no_confirmed_subscribers, 'bad');
        var whenVal = $('#e-when').value;
        if (kind === 'schedule' && !whenVal) { say('Pick a date and time first.', 'bad'); return $('#e-when').focus(); }
        state.pendingAction = kind;
        $('#e-confirm-text').textContent = (kind === 'schedule' ? 'Schedule "' + c.subject + '" for ' + new Date(whenVal).toLocaleString() + ' to ' : 'Send "' + c.subject + '" right now to ') + state.confirmed + ' confirmed subscribers.';
        $('#e-confirm-n').value = ''; $('#e-confirm').hidden = false; $('#e-confirm-n').focus();
      });
    });
  }
  function go() {
    var n = Number($('#e-confirm-n').value);
    if (n !== state.confirmed) { say('The number you typed does not match ' + state.confirmed + '. Nothing was sent.', 'bad'); return; }
    var kind = state.pendingAction; $('#e-confirm').hidden = true;
    var body = { action: kind, id: state.id, confirm_count: n };
    if (kind === 'schedule') body.scheduled_at = new Date($('#e-when').value).toISOString();
    say(kind === 'send' ? 'Sending... keep this page open.' : 'Scheduling...');
    api('POST', body).then(function (r) {
      if (!r.ok) { say(errText(r) + (r.missing ? ' (' + r.missing.map(tagLabel).join(', ') + ')' : ''), 'bad'); return; }
      if (kind === 'schedule') { say('Scheduled.', 'ok'); load(r.campaign); refresh(); return; }
      progress(r);
    });
  }
  function progress(r) {
    $('#e-progress').textContent = 'Sent ' + (r.sent || 0) + (r.failed ? ', failed ' + r.failed : '') + (r.done ? '. Finished.' : ' so far...');
    if (r.done) { say('Finished. Sent to ' + (r.sent || 0) + ' people' + (r.failed ? ' (' + r.failed + ' failed; see the sends log)' : '') + '.', r.failed ? 'bad' : 'ok'); state.sending = false; setLocked(true); refresh(); return; }
    if (r.error) { say(errText(r) + ' The campaign will keep sending on the next scheduled run.', 'bad'); state.sending = false; return; }
    setTimeout(resume, r.busy ? 4000 : 500);
  }
  function resume() {
    if (!state.id) return;
    state.sending = true; setLocked(true);
    api('POST', { action: 'continue', id: state.id }).then(progress);
  }

  /* ---------- wiring ---------- */
  var started = false;
  function start() {
    started = true;
    $('#e-form').addEventListener('submit', function (e) { e.preventDefault(); save().then(function (c) { if (c) say('Draft saved.', 'ok'); }); });
    $('#e-preview').addEventListener('click', preview);
    $('#e-test').addEventListener('click', test);
    $('#e-template').addEventListener('change', function () { renderMerge(); });
    $('#e-new').addEventListener('click', function () { load(null); $('#e-subject').focus(); });
    $('#e-schedule').addEventListener('click', function () { askConfirm('schedule'); });
    $('#e-send').addEventListener('click', function () { askConfirm('send'); });
    $('#e-confirm-go').addEventListener('click', go);
    $('#e-confirm-cancel').addEventListener('click', function () { $('#e-confirm').hidden = true; });
    $('#e-unschedule').addEventListener('click', function () {
      api('POST', { action: 'unschedule', id: state.id }).then(function (r) { if (r.ok) { say('Back to draft.', 'ok'); load(r.campaign); refresh(); } else say(errText(r), 'bad'); });
    });
    $('#e-delete').addEventListener('click', function () {
      if (!window.confirm('Delete this draft?')) return;
      api('POST', { action: 'delete', id: state.id }).then(function (r) { if (r.ok) { say('Draft deleted.', 'ok'); load(null); refresh(); } else say(errText(r), 'bad'); });
    });
    refresh().then(function (r) { if (r) load(null); });
  }

  window.JDFStaffEmail = {
    // Called each time #email is opened. The first call wires the page up; later calls just refresh the list.
    show: function (h) {
      host = h;
      var U = pagerTools();
      if (U) paging = U.readPage((h && h.q) || {});   // #email?page=2&size=50 (Back and bookmarks)
      if (!started) start(); else refresh();
    },
  };
})();
