/* ============================================================
   JDF STAFF APP: Ambassadors (lane campaign, D8 and D9).
   Ambassadors: every application with its status, amount raised, gifts and last gift; approve, pause, reject;
   edit what the public page shows or hide a bio; CSV.
   Campaign: the year-end goal, start and end days, and the offline amount (checks, wires) staff add by hand.
   Registered into js/staff-app.js. Talks to /api/admin-tools (ambassadors.*, campaign.*), which re-checks staff on
   every call and records every change in the audit log.
   ============================================================ */
(function () {
  'use strict';
  if (typeof window === 'undefined' || !window.JDFStaff) return;
  var S = window.JDFStaff, u = S.u, html = u.html, raw = u.raw, put = u.put, $ = u.$;
  var TABS = [['', 'Ambassadors'], ['invite', 'Invite'], ['campaign', 'Campaign settings']];
  S.ambTabs = TABS;   // js/admin-invites.js draws the same tab bar
  var STATUS = [['', 'Any status'], ['pending', 'Waiting for approval'], ['approved', 'Approved'], ['paused', 'Paused'], ['rejected', 'Not approved']];
  var LABEL = { pending: ['Waiting', 'wait'], approved: ['Approved', 'ok'], paused: ['Paused', 'muted'], rejected: ['Not approved', 'bad'] };
  var ERR = {
    invalid_fields: 'Some fields need attention.', slug_taken: 'That link name is taken. Choose another.', bad_transition: 'That ambassador changed in the meantime. Reload the list.',
    table_missing: 'The campaign tables are not in the database yet (db/ambassadors.sql).',
  };
  var FIELD = { display_name: 'display name (2 to 80 characters)', bio: 'note (600 characters at most)', goal: 'goal (whole dollars, $10 or more)', photo_url: 'photo link (must start with https://)', slug: 'link name (lowercase letters, numbers and dashes)',
    title: 'title', offline: 'offline amount', offline_donors: 'offline donor count', start: 'start day', end: 'end day (after the start)' };
  var errText = function (e) {
    if (e && e.code === 'invalid_fields' && e.info && e.info.fields) return 'Check the ' + e.info.fields.map(function (f) { return FIELD[f] || f; }).join(', ') + '.';
    return ERR[e && e.code] || (S.media ? S.media.errText(e) : S.errText(e));
  };
  var dollars = function (c) { return c ? String(Math.round(c / 100)) : ''; };

  S.register('ambassadors', function (ctx) {
    if (ctx.sub === 'campaign') return campaign(ctx.el);
    if (ctx.sub === 'invite' && S.ambInvite) return S.ambInvite(ctx);
    list(ctx);
  });

  /* ------------------------------------------------------------ the list */
  function list(ctx) {
    var el = ctx.el, q = ctx.q, pg = u.readPage(q), seq = 0, open = '';
    var st = { page: pg.page, size: pg.size, status: q.status || '', q: q.q || '' };
    put(el, html`
      <div class="head"><div><h1>Ambassadors</h1><p class="sub" id="am-total">Applications and personal pages for the year-end campaign</p></div>
        <div class="actions"><a class="btn" href="give.html" target="_blank" rel="noopener">View the year-end page</a><button type="button" class="btn" id="am-csv">Download CSV</button></div></div>
      ${u.tabsBar('ambassadors', TABS, '')}
      <div id="am-notice"></div>
      <div class="stats" id="am-stats" style="margin-bottom:14px;"></div>
      <form class="toolbar" id="am-filters" autocomplete="off" role="search">
        <label class="f grow">Search<input type="search" name="q" placeholder="Name, email or link name" value="${st.q}"></label>
        <label class="f">Status<select name="status">${STATUS.map(function (o) { return html`<option value="${o[0]}"${o[0] === st.status ? raw(' selected') : ''}>${o[1]}</option>`; })}</select></label>
      </form>
      <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Ambassador</th><th>Status</th><th class="num">Raised</th><th class="num">Gifts</th><th>Last gift</th><th></th></tr></thead><tbody id="am-rows"></tbody></table></div>
      <div id="am-pager"></div>
      <p class="small muted" style="margin-top:10px;">An ambassador applies from the Ambassador tab of the member area. Approving makes their page live at give.html?a=link-name and starts crediting gifts made through it. Pausing or not approving stops new gifts being credited; gifts already credited stay counted. Raised is completed gifts in the campaign window, after refunds. The ambassador gets an email for each gift through their link.</p>`);

    var form = $('#am-filters'), body = $('#am-rows'), rows = {};
    function params() { var o = {}; ['status', 'q'].forEach(function (k) { if (st[k]) o[k] = st[k]; }); return o; }
    function actions(a) {
      var b = [];
      if (a.status !== 'approved') b.push(html`<button type="button" class="btn sm primary" data-act="approved">${a.status === 'paused' ? 'Turn back on' : 'Approve'}</button>`);
      if (a.status === 'approved') b.push(html`<button type="button" class="btn sm" data-act="paused">Pause</button>`);
      if (a.status === 'pending' || a.status === 'paused') b.push(html`<button type="button" class="link bad" data-act="ask-reject">Not approve</button>`);
      b.push(html`<button type="button" class="link" data-act="edit">${open === a.id ? 'Close' : 'Edit'}</button>`);
      return b.map(function (x) { return html`${x} `; });
    }
    function editor(a) {
      return html`<tr class="am-edit" data-for="${a.id}"><td colspan="6"><form class="form-grid" data-edit="${a.id}" novalidate>
        <label class="f" for="am-n-${a.id}">Display name<input id="am-n-${a.id}" name="display_name" maxlength="80" value="${a.display_name}" required></label>
        <label class="f" for="am-s-${a.id}">Link name<input id="am-s-${a.id}" name="slug" maxlength="40" value="${a.slug}" pattern="[a-z0-9-]+"></label>
        <label class="f full" for="am-b-${a.id}">Note on the public page (600 characters at most)<textarea id="am-b-${a.id}" name="bio" rows="4" maxlength="600">${a.bio}</textarea></label>
        <label class="f" for="am-g-${a.id}">Goal, dollars<input id="am-g-${a.id}" name="goal_dollars" type="number" min="10" step="1" value="${dollars(a.goal_cents)}"></label>
        <label class="f" for="am-p-${a.id}">Photo link (https)<input id="am-p-${a.id}" name="photo_url" type="url" maxlength="500" value="${a.photo_url}"></label>
        <label class="f full" for="am-x-${a.id}">Staff note (the ambassador never sees it)<input id="am-x-${a.id}" name="staff_note" maxlength="1000" value="${a.staff_note}"></label>
        <label class="full"><input type="checkbox" name="bio_hidden"${a.bio_hidden ? raw(' checked') : ''}> Hide the note on the public page</label>
        <label class="full"><input type="checkbox" name="show_on_leaderboard"${a.show_on_leaderboard ? raw(' checked') : ''}> Show on the public leaderboard</label>
        <div class="full"><button type="submit" class="btn primary">Save</button> <button type="button" class="link" data-act="edit">Cancel</button>
          <span class="small muted">Changing the link name breaks links the ambassador already shared.</span></div>
      </form></td></tr>`;
    }
    function row(a) {
      var l = LABEL[a.status] || [a.status, 'muted'];
      var goal = a.goal_cents ? Math.min(100, Math.floor(a.raised_cents * 100 / a.goal_cents)) : null;
      return [html`<tr data-id="${a.id}">
        <td class="who-cell"><b>${a.display_name}</b>${a.email ? html` <span class="sub">${u.personLink(a.email, a.full_name || a.email)} · ${a.email}</span>` : ''}
          <span class="sub"><a href="give.html?a=${a.slug}" target="_blank" rel="noopener">give?a=${a.slug}</a>${a.show_on_leaderboard ? '' : ' · not on the leaderboard'}${a.bio_hidden ? ' · note hidden' : ''}</span>
          ${a.invited_by ? html`<span class="sub">${a.invited_by}</span>` : ''}
          ${a.bio ? html`<span class="sub am-bio">${a.bio.length > 160 ? a.bio.slice(0, 160) + '…' : a.bio}</span>` : ''}</td>
        <td>${u.pill(l[0], l[1])}<span class="sub">Applied ${u.shortDay(a.created_at)}</span></td>
        <td class="num"><b>${u.money0(a.raised_cents)}</b>${goal !== null ? html`<span class="sub">${goal}% of ${u.money0(a.goal_cents)}</span>` : ''}</td>
        <td class="num">${a.gifts}</td>
        <td class="nowrap">${a.last_gift_at ? u.when(a.last_gift_at) : html`<span class="muted">None yet</span>`}</td>
        <td class="nowrap" data-cell>${actions(a)}</td></tr>`, open === a.id ? editor(a) : ''];
    }
    function load(push) {
      var mine = ++seq;
      u.syncHash('ambassadors', '', Object.assign({}, params(), u.pageHash(st)), push);
      put(body, u.skeleton(4, 6));
      S.call('ambassadors.list', Object.assign(params(), { limit: st.size, offset: st.page * st.size })).then(function (r) {
        if (mine !== seq) return;
        u.settlePage(st, r);
        rows = {}; r.rows.forEach(function (a) { rows[a.id] = a; });
        put($('#am-notice'), r.table_missing ? html`<div class="notice">The campaign tables are not in the database yet (db/ambassadors.sql). Nobody can apply until they are.</div>` : '');
        var c = r.campaign;
        put($('#am-stats'), [
          ['Campaign raised', c ? u.money0(c.raised_cents) : '$0', c ? c.percent + '% of ' + u.money0(c.goal_cents) + ', ' + c.days_left + ' days left' : 'campaign not set up'],
          ['Through ambassadors', u.money0(r.credited_cents), 'credited to a personal link'],
          ['Waiting for approval', String(r.counts.pending || 0), (r.counts.approved || 0) + ' approved'],
        ].map(function (x) { return html`<div class="stat"><div class="k">${x[0]}</div><div class="v">${x[1]}</div><div class="s">${x[2]}</div></div>`; }));
        put(body, r.rows.length ? r.rows.map(row) : html`<tr><td colspan="6" class="empty">${r.counts.all ? 'No ambassadors match these filters.' : 'No applications yet. Members apply from the Ambassador tab of their account.'}</td></tr>`);
        $('#am-total').textContent = r.total + (r.total === 1 ? ' ambassador' : ' ambassadors') + (st.status || st.q ? ' match' : '');
        u.showPager($('#am-pager'), st, r.total, 'Ambassador pages');
      }, function (e) { if (mine === seq) { put(body, html`<tr><td colspan="6" class="empty">${errText(e)}</td></tr>`); put($('#am-pager'), ''); } });
    }
    function apply() { st.page = 0; var f = u.readForm(form); st.status = f.status || ''; st.q = f.q || ''; load(); }
    function setStatus(id, to, btn) {
      var a = rows[id] || {};
      if (btn) btn.disabled = true;
      S.call('ambassadors.set_status', { id: id, status: to }).then(function () {
        S.toast(to === 'approved' ? a.display_name + ' is approved. Their page is live.' : to === 'paused' ? a.display_name + ' is paused. New gifts are not credited.' : a.display_name + ' is marked not approved.');
        load();
      }, function (e) { S.toast(errText(e), true); load(); });
    }

    form.addEventListener('submit', function (e) { e.preventDefault(); apply(); });
    form.addEventListener('input', u.debounce(function (e) { if (e.target.type === 'search') apply(); }, 350));
    form.addEventListener('change', function (e) { if (e.target.type !== 'search') apply(); });
    $('#am-csv').addEventListener('click', function () { S.downloadCsv(function () { return S.call('ambassadors.list', Object.assign(params(), { format: 'csv' }), true); }); });
    u.bindPager($('#am-pager'), st, load);
    body.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-act]');
      if (!b) return;
      var tr = b.closest('tr[data-id]') || b.closest('tr[data-for]');
      var id = tr && (tr.getAttribute('data-id') || tr.getAttribute('data-for'));
      if (!id) return;
      var act = b.getAttribute('data-act');
      if (act === 'edit') { open = open === id ? '' : id; put(body, Object.keys(rows).map(function (k) { return rows[k]; }).map(row)); return; }
      if (act === 'ask-reject') {
        put($('[data-cell]', tr), html`<span class="small">Not approve ${rows[id].display_name}? Their page stays off.</span><br><button type="button" class="btn sm danger" data-act="rejected">Yes, not approved</button> <button type="button" class="link" data-act="keep">Keep</button>`);
        return;
      }
      if (act === 'keep') { load(); return; }
      setStatus(id, act, b);
    });
    body.addEventListener('submit', function (e) {
      var f = e.target.closest('form[data-edit]');
      if (!f) return;
      e.preventDefault();
      var id = f.getAttribute('data-edit'), el2 = f.elements;
      var params = { id: id, display_name: el2.display_name.value, slug: el2.slug.value.trim().toLowerCase(), bio: el2.bio.value, goal_dollars: el2.goal_dollars.value.trim(),
        photo_url: el2.photo_url.value.trim(), staff_note: el2.staff_note.value, bio_hidden: el2.bio_hidden.checked, show_on_leaderboard: el2.show_on_leaderboard.checked };
      var btn = f.querySelector('[type="submit"]'); btn.disabled = true;
      S.call('ambassadors.edit', params).then(function (r) {
        S.toast(r.unchanged ? 'Nothing changed.' : 'Saved. The public page shows the change within about a minute.');
        open = ''; load();
      }, function (err) { btn.disabled = false; S.toast(errText(err), true); });
    });
    load();
  }

  /* ------------------------------------------------------------ campaign settings */
  function campaign(el) {
    put(el, html`
      <div class="head"><div><h1>Ambassadors</h1><p class="sub">The year-end campaign: goal, dates and gifts made outside the website</p></div></div>
      ${u.tabsBar('ambassadors', TABS, 'campaign')}
      <div id="cs-notice"></div>
      <div class="stats" id="cs-stats" style="margin-bottom:14px;"></div>
      <section class="panel"><h2>Campaign settings</h2><div class="panel-b">
        <form id="cs-form" class="form-grid" autocomplete="off" novalidate style="padding:0;">
          <label class="f full">Title (staff only)<input name="title" type="text" maxlength="120" required></label>
          <label class="f">Goal, dollars<input name="goal" type="number" min="1" step="1" inputmode="numeric" required></label>
          <label class="f">Offline gifts, dollars<input name="offline" type="number" min="0" step="0.01" inputmode="decimal"></label>
          <label class="f">Offline donors, how many<input name="donors" type="number" min="0" step="1" inputmode="numeric"></label>
          <label class="f">Starts (Los Angeles, from 00:00)<input name="start" type="date" required></label>
          <label class="f">Ends (Los Angeles, until 23:59)<input name="end" type="date" required></label>
          <label class="full"><input type="checkbox" name="active"> Campaign is on (shown as running on the year-end page)</label>
          <div class="f full"><label for="cs-video">Year-end video (MP4 or MOV, 50 MB at most)</label><input id="cs-video" type="file" accept="video/mp4,video/quicktime,.mp4,.mov">
            <span class="small muted" id="cs-video-s">No video yet. The year-end page shows "Video coming soon" until one is uploaded.</span>
            <button type="button" class="link bad" id="cs-video-x" hidden>Remove the video</button></div>
          <div class="f full"><label for="cs-poster">Video poster picture (JPG, PNG or WebP)</label><input id="cs-poster" type="file" accept="image/jpeg,image/png,image/webp">
            <span class="small muted" id="cs-poster-s">Optional: the still shown before the video plays.</span></div>
          <div class="full"><button class="btn primary" type="submit">Save</button> <span id="cs-msg" class="small" role="status" aria-live="polite"></span></div>
        </form>
        <p class="small muted" style="margin-top:10px;">The amount raised on the year-end page is every completed gift made on the website between the start and end days, after refunds and without processing fees a donor chose to cover, plus the offline amount here. Enter checks, wires and stock only once they have cleared, and only the total: no names. Every change is recorded in the audit log.</p>
      </div></section>`);
    var form = $('#cs-form'), msg = $('#cs-msg'), media = { video_path: '', poster_path: '', clear_video: false, clear_poster: false };
    // Year-end video and poster: sent straight to file storage when chosen; saved with the rest of the form (js/admin-testimonials.js has the helper).
    function pick(inputId, statusId, kind, key) {
      $(inputId).addEventListener('change', function (ev) {
        var file = ev.target.files && ev.target.files[0], st = $(statusId), btn = form.querySelector('[type="submit"]');
        if (!file) return;
        if (!S.media) { st.textContent = 'Uploads are not available on this page.'; return; }
        btn.disabled = true; st.textContent = 'Uploading…';
        S.media.upload(kind, file, function (p) { st.textContent = 'Uploading… ' + Math.round(p * 100) + '%'; }).then(function (r) {
          media[key] = r.path; media[key === 'video_path' ? 'clear_video' : 'clear_poster'] = false;
          st.textContent = 'Uploaded ' + file.name + ' (' + S.media.size(file.size) + '). Save to put it on the year-end page.';
        }, function (e) { ev.target.value = ''; st.textContent = S.media.errText(e); }).then(function () { btn.disabled = false; });
      });
    }
    pick('#cs-video', '#cs-video-s', 'campaign_video', 'video_path');
    pick('#cs-poster', '#cs-poster-s', 'campaign_poster', 'poster_path');
    $('#cs-video-x').addEventListener('click', function () {
      media.clear_video = true; media.video_path = ''; $('#cs-video').value = ''; $('#cs-video-x').hidden = true;
      $('#cs-video-s').textContent = 'The video will be removed when you save. The year-end page goes back to "Video coming soon".';
    });
    function stats(c) {
      put($('#cs-stats'), [
        ['Raised', u.money0(c.raised_cents), c.percent + '% of ' + u.money0(c.goal_cents)],
        ['Online', u.money0(c.online_cents), c.gifts + ' gifts on the website'],
        ['Offline', u.money0(c.offline_cents), c.offline_donors + ' donors'],
        ['Donors', String(c.donors), c.days_left + ' days left'],
      ].map(function (x) { return html`<div class="stat"><div class="k">${x[0]}</div><div class="v">${x[1]}</div><div class="s">${x[2]}</div></div>`; }));
    }
    function fill(c) {
      var e = form.elements;
      e.title.value = c.title; e.goal.value = Math.round(c.goal_cents / 100); e.offline.value = (c.offline_cents / 100).toFixed(2);
      e.donors.value = c.offline_donors; e.start.value = c.start_day; e.end.value = c.end_day; e.active.checked = c.active !== false;
      media.video_path = media.poster_path = ''; media.clear_video = media.clear_poster = false;
      $('#cs-video-s').textContent = c.video_url ? 'A video is uploaded and showing on the year-end page. Choose a file to replace it.' : 'No video yet. The year-end page shows "Video coming soon" until one is uploaded.';
      $('#cs-video-x').hidden = !c.video_url;
      $('#cs-poster-s').textContent = c.poster_url ? 'A poster picture is uploaded. Choose a file to replace it.' : 'Optional: the still shown before the video plays.';
      stats(c);
    }
    S.call('campaign.get').then(function (r) {
      if (r.table_missing || !r.campaign) { put($('#cs-notice'), html`<div class="notice">The campaign tables are not in the database yet (db/ambassadors.sql). Apply it, then reload this page.</div>`); form.querySelector('[type="submit"]').disabled = true; return; }
      fill(r.campaign);
    }, function (e) { put($('#cs-notice'), html`<div class="notice">${errText(e)}</div>`); });
    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var e = form.elements, btn = form.querySelector('[type="submit"]');
      btn.disabled = true; msg.textContent = 'Saving…';
      S.call('campaign.save', { title: e.title.value, goal_dollars: e.goal.value, offline_dollars: e.offline.value, offline_donors: e.donors.value === '' ? '' : Number(e.donors.value),
        start_day: e.start.value, end_day: e.end.value, active: e.active.checked,
        video_path: media.video_path || undefined, poster_path: media.poster_path || undefined, clear_video: media.clear_video || undefined }).then(function (r) {
        btn.disabled = false;
        if (r.unchanged) { msg.textContent = 'Nothing changed.'; return; }
        msg.textContent = 'Saved. The year-end page shows it within about a minute.';
        fill(r.campaign);
      }, function (err) { btn.disabled = false; msg.textContent = errText(err); });
    });
  }
})();
