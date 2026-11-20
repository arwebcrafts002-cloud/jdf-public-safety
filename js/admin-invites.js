/* ============================================================
   JDF STAFF APP: Ambassadors > Invite (lane invite).
   Paste or upload many "Name, email" lines, check them (bad addresses, repeats, people who already applied, anyone invited
   in the last 7 days, anyone who asked for no invitations or unsubscribed), add a note, and send. Sending goes a few at a
   time and shows sent or failed for each row. Below: every invitation with where it got to (sent, opened the link, account
   created, applied, approved), resend and revoke, and who invites the most.
   Registered by js/admin-ambassadors.js (S.ambInvite). Talks to /api/admin-tools (invites.*), which re-checks staff on every
   call, checks every address again, and records each batch in the audit log.
   ============================================================ */
(function () {
  'use strict';
  if (typeof window === 'undefined' || !window.JDFStaff) return;
  var S = window.JDFStaff, u = S.u, html = u.html, put = u.put, $ = u.$;
  var STATUS = [['', 'Any status'], ['sent', 'Sent'], ['opened', 'Opened the link'], ['joined', 'Account created'], ['applied', 'Applied'], ['approved', 'Approved'], ['failed', 'Send failed'], ['skipped', 'Not sent'], ['revoked', 'Revoked']];
  var LABEL = { sent: ['Sent', 'info'], opened: ['Opened the link', 'info'], joined: ['Account created', 'wait'], applied: ['Applied', 'wait'], approved: ['Approved', 'ok'], revoked: ['Revoked', 'muted'], failed: ['Send failed', 'bad'], skipped: ['Not sent', 'muted'] };
  var PROBLEM = {
    missing_email: 'No email address', bad_email: 'Not a valid email address', duplicate: 'Repeated in this list', too_many: 'Past the 500 row limit',
    already_ambassador: 'Already applied or an ambassador', recently_invited: 'Invited in the last 7 days', suppressed: 'Asked for no invitations, or unsubscribed',
  };
  var SKIP = { already_ambassador: 'Already an ambassador', opted_out: 'Asked for no invitations', recent: 'Invited recently' };
  var ERR = {
    too_soon: 'That invitation was sent a few minutes ago. Wait ten minutes before sending it again.', bad_transition: 'That invitation has already moved on (applied, approved or revoked).',
    suppressed: 'That address asked for no invitations.', send_failed: 'The email could not be sent. Try again in a minute.', too_many: 'Too many people in one request.',
    table_missing: 'The invitation tables are not in the database yet (db/invites.sql).', too_big: 'That list is too long. Keep it under 500 people.',
  };
  var errText = function (e) { return ERR[e && e.code] || (S.errText ? S.errText(e) : 'That did not work. Try again.'); };

  S.ambInvite = function (ctx) { invite(ctx); };

  function invite(ctx) {
    var el = ctx.el, q = ctx.q, pg = u.readPage(q), seq = 0;
    var st = { page: pg.page, size: pg.size, status: q.status || '', q: q.q || '' };
    var parsed = null, checked = '', busy = false;
    put(el, html`
      <div class="head"><div><h1>Ambassadors</h1><p class="sub">Invite people to become ambassadors, and see who has joined</p></div></div>
      ${u.tabsBar('ambassadors', S.ambTabs, 'invite')}
      <div id="iv-notice"></div>
      <section class="panel"><h2>Invite people</h2><div class="panel-b">
        <form id="iv-form" class="form-grid" autocomplete="off" novalidate style="padding:0;">
          <label class="f full" for="iv-text">People, one per line (Name, email or just the email)
            <textarea id="iv-text" rows="8" maxlength="200000" placeholder="Dana Sample, dana@example.org&#10;sam@example.org"></textarea></label>
          <label class="f" for="iv-file">Or choose a CSV file<input id="iv-file" type="file" accept=".csv,.txt,text/csv,text/plain"></label>
          <label class="f full" for="iv-note">A personal note (optional, 500 characters at most). It appears in every email.
            <textarea id="iv-note" rows="3" maxlength="500"></textarea></label>
          <div class="full"><button class="btn" type="submit" id="iv-check">Check the list</button> <span id="iv-msg" class="small" role="status" aria-live="polite"></span></div>
        </form>
        <div id="iv-preview"></div>
      </div></section>
      <section class="panel"><h2>Invitations</h2>
        <form class="toolbar" id="iv-filters" autocomplete="off" role="search" style="padding:10px 14px;">
          <label class="f grow">Search<input type="search" name="q" placeholder="Name or email" value="${st.q}"></label>
          <label class="f">Status<select name="status">${STATUS.map(function (o) { return html`<option value="${o[0]}"${o[0] === st.status ? u.raw(' selected') : ''}>${o[1]}</option>`; })}</select></label>
        </form>
        <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Person</th><th>Status</th><th>Invited by</th><th>Last sent</th><th></th></tr></thead><tbody id="iv-rows"></tbody></table></div>
        <div id="iv-pager"></div>
      </section>
      <section class="panel" id="iv-leaders-p" hidden><h2>Members who invite</h2><div class="tbl-wrap"><table class="tbl"><thead><tr><th>Member</th><th class="num">Invitations</th><th class="num">Approved ambassadors</th></tr></thead><tbody id="iv-leaders"></tbody></table></div></section>
      <p class="small muted" style="margin-top:10px;">Each person gets one email with a button to a page that explains the program. The link works for 30 days and for one account. People who write back "no more" are not emailed again. Members can also invite from the Ambassador tab of their account (20 a day each); those show here as Member.</p>`);

    var form = $('#iv-form'), msg = $('#iv-msg'), body = $('#iv-rows'), filters = $('#iv-filters'), rows = {};
    var say = function (t, bad) { msg.textContent = t || ''; msg.className = 'small' + (bad ? ' bad' : ''); };

    /* ---- check the list ---- */
    $('#iv-file').addEventListener('change', function (ev) {
      var f = ev.target.files && ev.target.files[0];
      if (!f) return;
      if (f.size > 500000) { say('That file is too large. Keep it under 500 people.', true); ev.target.value = ''; return; }
      var r = new FileReader();
      r.onload = function () { $('#iv-text').value = String(r.result || ''); say('File loaded. Check the list.'); parsed = null; put($('#iv-preview'), ''); };
      r.onerror = function () { say('That file could not be read.', true); };
      r.readAsText(f);
    });
    $('#iv-text').addEventListener('input', function () { if ($('#iv-text').value !== checked) { parsed = null; put($('#iv-preview'), ''); } });
    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      if (busy) return;
      var text = $('#iv-text').value;
      if (!text.trim()) return say('Paste at least one line first.', true);
      $('#iv-check').disabled = true; say('Checking…');
      S.call('invites.preview', { text: text }).then(function (r) {
        $('#iv-check').disabled = false; say('');
        checked = text; parsed = r.rows.map(function (x) { return Object.assign({ result: '' }, x); });
        drawPreview(r);
      }, function (e) { $('#iv-check').disabled = false; say(errText(e), true); });
    });

    function problemText(p) { return p.map(function (c) { return PROBLEM[c] || c; }).join('; '); }
    function rowResult(r) {
      if (r.result === 'sent') return html`<span class="pill ok">Sent</span>`;
      if (r.result === 'failed') return html`<span class="pill bad">Failed</span> <span class="small muted">${r.error || ''}</span>`;
      if (r.result === 'skipped') return html`<span class="pill muted">Not sent</span> <span class="small muted">${problemText(r.problems || [])}</span>`;
      if (r.result === 'waiting') return html`<span class="pill muted">Waiting</span>`;
      return r.ok ? html`<span class="pill info">Ready</span>` : html`<span class="pill bad">Fix or skip</span> <span class="small">${problemText(r.problems)}</span>`;
    }
    function drawPreview(sum) {
      var ready = parsed.filter(function (r) { return r.ok; }).length, bad = parsed.length - ready;
      var box = $('#iv-preview');
      put(box, html`
        <div class="stats" style="margin:14px 0;"><div class="stat"><div class="k">Ready to send</div><div class="v">${String(ready)}</div></div><div class="stat"><div class="k">Skipped</div><div class="v">${String(bad)}</div><div class="s">Not sent, with the reason</div></div></div>
        <div class="tbl-wrap"><table class="tbl"><thead><tr><th class="num">Line</th><th>Name</th><th>Email</th><th>Result</th></tr></thead><tbody id="iv-prev-rows"></tbody></table></div>
        <p style="margin-top:12px;"><button type="button" class="btn primary" id="iv-send"${ready ? '' : u.raw(' disabled')}>Send ${String(ready)} ${ready === 1 ? 'invitation' : 'invitations'}</button> <span id="iv-send-msg" class="small" role="status" aria-live="polite"></span></p>`);
      fillRows();
      $('#iv-send').addEventListener('click', function () { confirmSend(ready); });
      if (sum && sum.max && parsed.length > sum.max) say('Only the first ' + sum.max + ' rows can be sent at once.');
    }
    function fillRows() {
      put($('#iv-prev-rows'), parsed.map(function (r) {
        return html`<tr><td class="num">${String(r.line)}</td><td>${r.name || ''}</td><td>${r.email || ''}</td><td>${rowResult(r)}</td></tr>`;
      }));
    }
    function confirmSend(n) {
      var p = $('#iv-send').parentNode;
      put(p, html`<span class="small"><b>Send ${String(n)} ${n === 1 ? 'invitation' : 'invitations'} now?</b> They go out a few at a time and cannot be recalled, only revoked.</span> <button type="button" class="btn primary" id="iv-yes">Yes, send</button> <button type="button" class="link" id="iv-no">Cancel</button> <span id="iv-send-msg" class="small" role="status" aria-live="polite"></span>`);
      $('#iv-no').addEventListener('click', function () { drawPreview(null); });
      $('#iv-yes').addEventListener('click', function () { go(); });
    }

    /* ---- send, a chunk at a time ---- */
    function go() {
      busy = true;
      var note = $('#iv-note').value, todo = parsed.filter(function (r) { return r.ok; }), per = 15, sent = 0, failed = 0, skipped = 0, i = 0;
      var out = $('#iv-send-msg');
      $('#iv-yes').disabled = true; $('#iv-no').disabled = true;
      todo.forEach(function (r) { r.result = 'waiting'; });
      fillRows();
      function next() {
        if (i >= todo.length) {
          busy = false;
          out.textContent = 'Done. ' + sent + ' sent' + (failed ? ', ' + failed + ' failed (use Resend below)' : '') + (skipped ? ', ' + skipped + ' skipped' : '') + '.';
          load();
          return;
        }
        var part = todo.slice(i, i + per);
        out.textContent = 'Sending… ' + sent + ' of ' + todo.length + ' sent';
        S.call('invites.send', { people: part.map(function (r) { return { name: r.name, email: r.email }; }), note: note }).then(function (res) {
          res.results.forEach(function (x, k) {
            var r = part[k]; if (!r) return;
            r.result = x.result; r.error = x.error; r.problems = x.problems || r.problems;
            if (x.result === 'sent') sent++; else if (x.result === 'failed') failed++; else skipped++;
          });
          i += per; fillRows(); next();
        }, function (e) {
          busy = false;
          part.concat(todo.slice(i + per)).forEach(function (r) { if (r.result === 'waiting') r.result = ''; });
          fillRows();
          out.textContent = 'Stopped: ' + errText(e) + ' ' + sent + ' sent so far. The rest were not sent.';
          load();
        });
      }
      next();
    }

    /* ---- the list of invitations ---- */
    function params() { var o = {}; ['status', 'q'].forEach(function (k) { if (st[k]) o[k] = st[k]; }); return o; }
    function actions(r) {
      var b = [];
      if (['sent', 'opened', 'joined', 'failed', 'skipped'].indexOf(r.status) >= 0) b.push(html`<button type="button" class="btn sm" data-act="resend">${r.status === 'failed' || r.status === 'skipped' ? 'Send' : 'Resend'}</button>`);
      if (['sent', 'opened', 'joined', 'failed', 'skipped'].indexOf(r.status) >= 0) b.push(html`<button type="button" class="link bad" data-act="revoke">Revoke</button>`);
      return b.map(function (x) { return html`${x} `; });
    }
    function row(r) {
      var l = LABEL[r.status] || [r.status, 'muted'];
      var extra = r.status === 'skipped' ? (SKIP[r.skip_reason] || '') : r.status === 'failed' ? (r.send_error || '') : r.expired ? 'Link expired' : '';
      return html`<tr data-id="${r.id}"><td class="who-cell"><b>${r.name || r.email}</b>${r.name ? html`<span class="sub">${r.email}</span>` : ''}</td>
        <td>${u.pill(l[0], l[1])}${extra ? html`<span class="sub">${extra}</span>` : ''}${r.approved_at ? html`<span class="sub">Approved ${u.shortDay(r.approved_at)}</span>` : r.applied_at ? html`<span class="sub">Applied ${u.shortDay(r.applied_at)}</span>` : r.joined_at ? html`<span class="sub">Account ${u.shortDay(r.joined_at)}</span>` : r.opened_at ? html`<span class="sub">Opened ${u.shortDay(r.opened_at)}</span>` : ''}</td>
        <td>${r.invited_by}</td>
        <td class="nowrap">${r.last_sent_at ? u.when(r.last_sent_at) : html`<span class="muted">Not sent</span>`}${r.send_count > 1 ? html`<span class="sub">${String(r.send_count)} sends</span>` : ''}</td>
        <td class="nowrap" data-cell>${actions(r)}</td></tr>`;
    }
    function load(push) {
      var mine = ++seq;
      u.syncHash('ambassadors', 'invite', Object.assign({}, params(), u.pageHash(st)), push);
      put(body, u.skeleton(3, 5));
      S.call('invites.list', Object.assign(params(), { limit: st.size, offset: st.page * st.size })).then(function (r) {
        if (mine !== seq) return;
        u.settlePage(st, r);
        rows = {}; r.rows.forEach(function (x) { rows[x.id] = x; });
        put($('#iv-notice'), '');
        put(body, r.rows.length ? r.rows.map(row) : html`<tr><td colspan="5" class="empty">${r.counts.all ? 'No invitations match these filters.' : 'No invitations yet. Paste a list above.'}</td></tr>`);
        u.showPager($('#iv-pager'), st, r.total, 'Invitations');
        $('#iv-leaders-p').hidden = !r.leaders.length;
        put($('#iv-leaders'), r.leaders.map(function (m) { return html`<tr><td>${m.name}</td><td class="num">${String(m.invites)}</td><td class="num"><b>${String(m.approved)}</b></td></tr>`; }));
      }, function (e) {
        if (mine !== seq) return;
        put($('#iv-notice'), html`<div class="notice">${errText(e)}</div>`);
        put(body, html`<tr><td colspan="5" class="empty">${errText(e)}</td></tr>`); put($('#iv-pager'), '');
      });
    }
    function apply() { st.page = 0; var f = u.readForm(filters); st.status = f.status || ''; st.q = f.q || ''; load(); }
    filters.addEventListener('submit', function (e) { e.preventDefault(); apply(); });
    filters.addEventListener('input', u.debounce(function (e) { if (e.target.type === 'search') apply(); }, 350));
    filters.addEventListener('change', function (e) { if (e.target.type !== 'search') apply(); });
    u.bindPager($('#iv-pager'), st, load);
    body.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-act]');
      if (!b) return;
      var tr = b.closest('tr[data-id]'), id = tr && tr.getAttribute('data-id'), act = b.getAttribute('data-act'), r = rows[id];
      if (!id || !r) return;
      if (act === 'revoke') {
        put($('[data-cell]', tr), html`<span class="small">Revoke? The link stops working.</span><br><button type="button" class="btn sm danger" data-act="revoke-yes">Yes, revoke</button> <button type="button" class="link" data-act="keep">Keep</button>`);
        return;
      }
      if (act === 'keep') return load();
      b.disabled = true;
      if (act === 'resend') {
        S.call('invites.resend', { id: id }).then(function () { S.toast('Sent again to ' + r.email + '. The earlier link no longer works.'); load(); }, function (err) { S.toast(errText(err), true); load(); });
      } else if (act === 'revoke-yes') {
        S.call('invites.revoke', { id: id }).then(function () { S.toast('Revoked. The link to ' + r.email + ' no longer works.'); load(); }, function (err) { S.toast(errText(err), true); load(); });
      }
    });
    load();
  }
})();
