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
  var KEYS = ['q', 'status', 'fund', 'amount_min', 'amount_max', 'from', 'to', 'first_from', 'sort', 'dir'];   // tags and match are kept apart (lane X)
  var low = function (v) { return String(v == null ? '' : v).trim().toLowerCase(); };
  var fmt = function (n) { return Number(n || 0).toLocaleString('en-US'); };
  var ppl = function (n) { return fmt(n) + (n === 1 ? ' person' : ' people'); };
  // Rows picked for a bulk action, kept while the filters stay the same, so a visit to a profile and Back keeps them.
  var memo = { key: null, sel: null };
  var tagCache = null;   // staff tags seen in the last list, offered at once in the profile editor

  /* ------------------------------------------------------------ the tag picker (lane X) */
  // One multi-select for tags, used three ways: the People filter (a dropdown with a search box), the Add tags and
  // Remove tags dialogs (always open), and the profile tag editor (a dropdown with Save). The choices are real
  // checkboxes, so Space ticks one and a screen reader says "checked". Down and Up move through the list, Enter in
  // the search box ticks the only match or makes the new tag, Escape closes the dropdown.
  //   o: { id, options [{ value, count, auto }], selected [], allowNew, groups, inline, foot ('done' | 'save'),
  //        label, placeholder, empty, buttonText(sel), onChange(sel), onSave(sel), onOpen(api) }
  function tagPicker(o) {
    var id = o.id, sel = u.tagList(o.selected), opts = [], query = '', isOpen = !!o.inline, saved = sel.slice();
    var root = document.createElement('div');
    root.className = 'tp' + (o.inline ? ' tp-inline' : '');
    root.setAttribute('data-tp', '');
    put(root, html`${o.inline ? '' : html`<button type="button" class="tp-btn" id="${id}-btn" aria-expanded="false" aria-controls="${id}-pop"${o.labelledBy ? raw(' aria-labelledby="' + o.labelledBy + ' ' + id + '-btn"') : ''}></button>`}
      <div class="tp-pop" id="${id}-pop"${o.inline ? '' : raw(' hidden')}>
        <input type="search" class="tp-q" id="${id}-q" placeholder="${o.placeholder || 'Search tags'}" aria-label="${o.placeholder || 'Search tags'}" aria-controls="${id}-list" autocomplete="off" spellcheck="false">
        <div class="tp-list" id="${id}-list" role="group" aria-label="${o.label || 'Tags'}"></div>
        ${o.foot === 'save' ? html`<div class="tp-foot"><button type="button" class="link" data-tp-cancel>Cancel</button><button type="button" class="btn sm primary" data-tp-save>Save tags</button></div>`
          : o.foot === 'done' ? html`<div class="tp-foot"><button type="button" class="link" data-tp-clear>Clear</button><button type="button" class="btn sm primary" data-tp-done>Done</button></div>` : ''}
      </div>`);
    var btn = $('.tp-btn', root), pop = $('.tp-pop', root), q = $('.tp-q', root), list = $('.tp-list', root);
    var isSel = function (v) { return sel.some(function (x) { return low(x) === low(v); }); };
    var defaultText = function (s) { return !s.length ? 'Any tag' : s.length === 1 ? u.tagLabel(s[0]) : s.length + ' tags'; };

    function drawBtn() {
      if (!btn) return;
      btn.classList.toggle('has', sel.length > 0);
      put(btn, html`<span class="tp-bt">${(o.buttonText || defaultText)(sel)}</span><span class="tp-caret" aria-hidden="true"></span>`);
    }
    function item(op) {
      var on = isSel(op.value);
      return html`<label class="tp-opt${on ? ' on' : ''}"><input type="checkbox" value="${op.value}"${on ? raw(' checked') : ''}><span class="tp-t">${u.tagLabel(op.value)}</span>${op.fresh ? html` <span class="tp-n new">new</span>` : op.count == null ? '' : html` <span class="tp-n">${fmt(op.count)}<span class="sr-only"> ${op.count === 1 ? 'person' : 'people'}</span></span>`}</label>`;
    }
    function drawList() {
      var r = u.pickerItems(opts, query, o.allowNew), out = [];
      var auto = r.items.filter(function (x) { return x.auto; }), mine = r.items.filter(function (x) { return !x.auto; });
      if (o.groups) {
        if (auto.length) out.push(html`<p class="tp-h">Set from the data</p>`, auto.map(item));
        if (mine.length) out.push(html`<p class="tp-h">Staff tags</p>`, mine.map(item));
      } else out.push(r.items.map(item));
      if (r.create) out.push(html`<button type="button" class="tp-new" data-tp-new="${r.create}">Add new tag <b>${r.create}</b></button>`);
      if (r.automatic) out.push(html`<p class="tp-empty">${u.cleanTagText(query)} is set from the data, so it cannot be added by hand.</p>`);
      if (!r.items.length && !r.create && !r.automatic) out.push(html`<p class="tp-empty">${query ? 'No tag matches "' + query + '".' : (o.empty || 'No tags yet.')}</p>`);
      put(list, out);
    }
    function mark() {
      $$('input[type="checkbox"]', list).forEach(function (c) { c.checked = isSel(c.value); c.closest('.tp-opt').classList.toggle('on', c.checked); });
    }
    function changed() { mark(); drawBtn(); if (o.onChange) o.onChange(sel.slice()); }
    function toggle(v, on) {
      sel = sel.filter(function (x) { return low(x) !== low(v); });
      if (on) sel.push(v);
      changed();
    }
    function addNew(text) {
      var v = u.canonTag(u.cleanTagText(text), opts);
      if (!v) return;
      if (!opts.some(function (x) { return low(x.value) === low(v); })) opts.push({ value: v, count: null, auto: false, fresh: true });
      query = ''; q.value = '';
      if (!isSel(v)) sel.push(v);
      drawList(); changed();
      q.focus();
    }
    function openPop() {
      if (o.inline || isOpen) return;
      isOpen = true; saved = sel.slice();
      pop.hidden = false; btn.setAttribute('aria-expanded', 'true');
      drawList();
      if (o.onOpen) o.onOpen(api);
      q.focus();
      document.addEventListener('mousedown', outside, true);
    }
    function close(focusBtn) {
      if (o.inline || !isOpen) return;
      isOpen = false; query = ''; q.value = '';
      pop.hidden = true; btn.setAttribute('aria-expanded', 'false');
      document.removeEventListener('mousedown', outside, true);
      if (focusBtn) btn.focus();
    }
    // Leaving a dropdown that has Save is the same as Cancel: nothing changes until Save is pressed.
    function cancel(focusBtn) { if (o.foot === 'save') { sel = saved.slice(); drawBtn(); } close(focusBtn); }
    function outside(e) { if (!root.contains(e.target)) cancel(false); }

    q.addEventListener('input', function () { query = q.value; drawList(); });
    list.addEventListener('change', function (e) { var c = e.target; if (c.type === 'checkbox') toggle(c.value, c.checked); });
    root.addEventListener('click', function (e) {
      var t = e.target.closest('[data-tp-new],[data-tp-done],[data-tp-clear],[data-tp-cancel],[data-tp-save],.tp-btn');
      if (!t) return;
      if (t.hasAttribute('data-tp-new')) addNew(t.getAttribute('data-tp-new'));
      else if (t.hasAttribute('data-tp-done')) close(true);
      else if (t.hasAttribute('data-tp-clear')) { sel = []; changed(); q.focus(); }
      else if (t.hasAttribute('data-tp-cancel')) cancel(true);
      else if (t.hasAttribute('data-tp-save')) { if (o.onSave) o.onSave(sel.slice()); }
      else if (isOpen) cancel(false); else openPop();
    });
    root.addEventListener('keydown', function (e) {
      var items = $$('input[type="checkbox"], .tp-new', list), i = items.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (e.target === btn) { openPop(); return; }
        if (items.length) items[Math.min(items.length - 1, i + 1)].focus();
      } else if (e.key === 'ArrowUp') {
        if (e.target === btn) return;
        e.preventDefault();
        if (i <= 0) q.focus(); else items[i - 1].focus();
      } else if (e.key === 'Escape' && !o.inline && isOpen) {
        e.preventDefault(); e.stopPropagation(); cancel(true);
      } else if (e.key === 'Enter') {
        if (e.target === q) {
          e.preventDefault();
          var r = u.pickerItems(opts, query, o.allowNew);
          if (r.create) addNew(r.create);
          else if (r.items.length === 1) toggle(r.items[0].value, !isSel(r.items[0].value));
        } else if (e.target.type === 'checkbox') { e.preventDefault(); e.target.click(); }
      }
    });
    // Moving the keyboard focus out of an open dropdown closes it.
    root.addEventListener('focusout', function (e) { if (isOpen && e.relatedTarget && !root.contains(e.relatedTarget)) cancel(false); });

    var api = {
      el: root,
      get: function () { return sel.slice(); },
      set: function (v) { sel = u.tagList(v); saved = sel.slice(); mark(); drawBtn(); },
      // New options keep every tag that is chosen now, even one no one carries yet (marked "new" where new tags are allowed).
      setOptions: function (list_) {
        opts = (list_ || []).slice();
        sel.forEach(function (v) { if (!opts.some(function (x) { return low(x.value) === low(v); })) opts.push({ value: v, count: null, auto: u.isAutoTag(v), fresh: !!o.allowNew }); });
        drawList();
      },
      options: function () { return opts.slice(); },
      open: openPop, close: close,
      focus: function () { (btn || q).focus(); },
    };
    api.setOptions(o.options);
    drawBtn();
    return api;
  }

  /* ------------------------------------------------------------ possible duplicates (lane AE) */
  // Two addresses that may be one person: the same name, phone or Square customer (api/admin-people.js duplicates.list).
  // Nothing is joined until staff press Merge, which is the existing merge (both histories kept, can be separated).
  var DUP_SHOW = 10;     // groups drawn at once; merging some brings the next ones up
  var DUP_TTL = 60000;   // the list is worked out over everyone, so it is kept for a minute between visits
  var REASON = { square: 'Same Square customer', phone: 'Same phone number', name: 'Same name' };
  function dupsLoad(email) {
    var k = email || '*', hit = memo.dups && memo.dups[k];
    if (hit && Date.now() - hit.at < DUP_TTL) return Promise.resolve(hit.data);
    return S.people('duplicates.list', email ? { email: email, limit: 10 } : { limit: 50 }).then(function (r) {
      memo.dups = memo.dups || {};
      memo.dups[k] = { at: Date.now(), data: r };
      return r;
    });
  }
  function dupsForget() { memo.dups = null; }
  function dupWhy(pr) {
    return html`${pr.reasons.map(function (r) { return html`${u.pill(REASON[r] || r, r === 'name' ? 'wait' : 'info')} `; })}${pr.strength === 'name' ? html`<span class="sub">Name only: check before merging</span>` : ''}${pr.differs && pr.differs.indexOf('phone') >= 0 ? html`<span class="sub">Different phone numbers on file</span>` : ''}`;
  }
  function dupFacts(p) {
    return (p.gifts === 1 ? '1 gift' : fmt(p.gifts) + ' gifts') + (p.lifetime_cents ? ', ' + u.money(p.lifetime_cents) : '') + (p.has_account ? ', member account' : '');
  }
  // Confirm, merge, and say which address stays. Resolves true when merged.
  function dupMerge(pr) {
    var both = pr.a.has_account && pr.b.has_account;
    var text = 'Merge ' + pr.from + ' into ' + pr.into + '?\n\n' + pr.into + ' stays the main email. Both histories are kept and show on one profile, and you can separate them again from the profile.' +
      (both ? '\n\nBoth have member accounts. They still sign in separately; only their histories are joined here.' : '') +
      (pr.strength === 'name' ? '\n\nOnly the name matches. Make sure this is the same person.' : '');
    if (!window.confirm(text)) return Promise.resolve(false);
    return S.people('merge', { from: pr.from, into: pr.into }).then(function () {
      dupsForget();
      S.toast('Merged. ' + pr.from + ' is now part of ' + pr.into + '.');
      return true;
    }, function (err) { S.toast(S.errText(err), true); return false; });
  }


  /* ------------------------------------------------------------ duplicate records and the donor merge (lane dedupe) */
  // people.duplicates groups donor records that are probably one person: same email or Square customer (certain),
  // same phone (high), same name (possible). Staff press Merge; nothing is merged in the background.
  var DUP_REASON = { email: 'Same email', square: 'Same Square customer', person: 'Already one person in People', phone: 'Same phone number', name: 'Same name' };
  var DUP_ERR = { same_donor: 'Pick two different records. A record cannot be merged into itself.', not_found: 'One of these records is gone. Reload the page.',
    bad_id: 'That record could not be read. Reload the page.', function_missing: 'Merging is not switched on yet (db/dedupe.sql has to be applied first).',
    column_missing: 'Merging is not switched on yet (db/dedupe.sql has to be applied first).' };
  var dedupe = { data: null };
  function dedupeLoad(force) {
    if (!force && dedupe.data && Date.now() - dedupe.at < DUP_TTL) return Promise.resolve(dedupe.data);
    return S.people('people.duplicates', {}).then(function (r) { dedupe.data = r; dedupe.at = Date.now(); return r; });
  }
  function dedupeForget() { dedupe.data = null; dupsForget(); }
  function dedupeErr(err) { return DUP_ERR[err && err.code] || DUP_ERR[err && err.error] || S.errText(err); }
  function recGifts(m) { return (m.gifts === 1 ? '1 gift' : fmt(m.gifts) + ' gifts') + ', ' + u.money(m.lifetime_cents || 0); }
  /**
   * The confirm: both records side by side. members [{ id?, email, name, phone, alternate_emails?, gifts, lifetime_cents, has_account }].
   * `keep` is the index kept (pre-selected, and can be changed). Resolves { keep: index } or null when cancelled.
   */
  function mergeConfirm(o) {
    return new Promise(function (resolve) {
      var dlg = document.createElement('dialog'), done = false, keep = o.keep || 0;
      dlg.className = 'dlg dup-dlg'; dlg.setAttribute('aria-labelledby', 'dup-dlg-h');
      function cell(m, i) {
        var alts = (m.alternate_emails || []);
        return html`<td><label class="dup-keep"><input type="radio" name="dup-keep" value="${i}"${i === keep ? raw(' checked') : ''}> <span>Keep this record</span></label>
          <div class="dup-who"><b>${m.name || 'No name'}</b></div>
          <dl class="dup-facts"><dt>Email</dt><dd>${m.email}${alts.length ? html`<span class="sub">Also: ${alts.join(', ')}</span>` : ''}</dd>
          <dt>Phone</dt><dd>${m.phone || 'None'}</dd>
          <dt>Gifts</dt><dd>${m.gifts === 1 ? '1 gift' : fmt(m.gifts) + ' gifts'}</dd>
          <dt>Lifetime giving</dt><dd>${u.money(m.lifetime_cents || 0)}</dd>
          <dt>Member account</dt><dd>${m.has_account ? 'Yes' : 'No'}</dd></dl></td>`;
      }
      function draw() {
        var others = o.members.length - 1;
        put(dlg, html`<form method="dialog"><div class="dlg-h"><h2 id="dup-dlg-h">${o.title || 'Merge these records?'}</h2></div>
          <div class="dlg-b"><div class="tbl-wrap"><table class="tbl dup-cmp"><tbody><tr>${o.members.map(cell)}</tr></tbody></table></div>
            <p class="small muted">${others === 1 ? 'The other record is folded into the one you keep.' : 'The other records are folded into the one you keep.'} Gifts, monthly gifts, the Founders seat, merch orders, messages and notes all move to the kept record. Its other emails and phone numbers are kept on it, so a future gift from any of them lands on the same person. A member account is never changed or removed.</p>
            ${o.warn ? html`<p class="small" style="color:var(--gold-ink)">${o.warn}</p>` : ''}
          </div><div class="dlg-f"><span class="dlg-msg small muted" role="status"></span><button type="button" class="btn sm" data-no>Cancel</button><button type="button" class="btn sm primary" data-yes>${o.button || 'Merge'}</button></div></form>`);
      }
      draw(); document.body.appendChild(dlg);
      function finish(v) { if (done) return; done = true; if (dlg.open) dlg.close(); dlg.remove(); resolve(v); }
      dlg.addEventListener('change', function (e) { if (e.target.name === 'dup-keep') keep = Number(e.target.value); });
      dlg.addEventListener('click', function (e) {
        if (e.target.closest('[data-no]')) finish(null);
        else if (e.target.closest('[data-yes]')) finish({ keep: keep });
      });
      dlg.addEventListener('cancel', function () { finish(null); });
      dlg.showModal();
      var b = dlg.querySelector('[data-yes]'); if (b) b.focus();
    });
  }
  /** Merge every other member of the group into the kept one (one confirm). Resolves true when it merged. */
  function mergeGroup(g, keepId) {
    var members = g.members.slice();
    var ki = Math.max(0, members.findIndex(function (m) { return m.id === (keepId || g.keep); }));
    return mergeConfirm({ members: members, keep: ki, title: members.length === 2 ? 'Merge these two records?' : 'Merge these ' + members.length + ' records?',
      warn: g.confidence === 'possible' ? 'Only the name matches. Common names collide, so make sure these are the same person.' : '', button: members.length === 2 ? 'Merge' : 'Merge all ' + members.length })
      .then(function (r) {
        if (!r) return false;
        var keep = members[r.keep], rest = members.filter(function (_, i) { return i !== r.keep; });
        return rest.reduce(function (p, m) { return p.then(function () { return S.people('people.merge', { keep: keep.id, merge: m.id }); }); }, Promise.resolve()).then(function () {
          dedupeForget();
          S.toast('Merged. ' + rest.map(function (m) { return m.email; }).join(', ') + (rest.length === 1 ? ' is' : ' are') + ' now part of ' + keep.email + '.');
          return true;
        }, function (err) { dedupeForget(); S.toast(dedupeErr(err), true); return false; });
      });
  }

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
    var el = ctx.el, q = ctx.q, pg = u.readPage(q), tq = u.readTags(q);
    var st = { page: pg.page, size: pg.size, sort: q.sort || '', dir: q.dir || 'desc', tags: tq.tags, match: tq.match };
    KEYS.forEach(function (k) { if (k !== 'sort' && k !== 'dir') st[k] = q[k] || ''; });
    var totalRows = 0, optsLoaded = false, optsStale = false, seq = 0, options = [], pageEmails = [], lastPick = -1;
    // The rows picked for a bulk action. Kept across pages and sorting; a change of filters starts again.
    function filterKey() {
      var f = u.buildFilters(st);
      delete f.sort; delete f.dir;
      if (f.tags) f.tags = f.tags.map(low).sort();
      return JSON.stringify(f);
    }
    var sel = memo.key === filterKey() && memo.sel ? memo.sel : u.makeSelection();
    memo.key = filterKey(); memo.sel = sel;

    put(el, html`
      <div class="head"><div><h1>People</h1><p class="sub" id="pp-total">Members, donors, subscribers, class attendees and people who wrote in</p></div>
        <div class="actions"><button type="button" class="btn" id="pp-csv">Download CSV</button></div></div>
      <section class="panel" id="pp-dups" aria-labelledby="pp-dups-h" hidden style="margin-bottom:14px"></section>
      <form class="toolbar" id="pp-filters" autocomplete="off" role="search">
        <label class="f grow">Search<input type="search" name="q" placeholder="Name, email, phone or tag" value="${st.q}"></label>
        <div class="f tp-f"><span id="pp-tag-l">Tags</span><div id="pp-tagpick"></div></div>
        <select multiple id="pp-tag" class="sr-only" tabindex="-1" aria-hidden="true"></select>
        <label class="f">Member status<select name="status">${STATUS_OPTIONS.map(function (o) { return html`<option value="${o[0]}"${o[0] === st.status ? raw(' selected') : ''}>${o[1]}</option>`; })}</select></label>
        <label class="f">Fund<select name="fund" id="pp-fund"><option value="">Any fund</option></select></label>
        <label class="f">Gave at least ($)<input type="number" name="amount_min" min="0" step="1" inputmode="numeric" style="width:104px" value="${st.amount_min}"></label>
        <label class="f">Gave at most ($)<input type="number" name="amount_max" min="0" step="1" inputmode="numeric" style="width:104px" value="${st.amount_max}"></label>
        <label class="f">Gift date from<input type="date" name="from" value="${st.from}"></label>
        <label class="f">to<input type="date" name="to" value="${st.to}"></label>
        <button type="button" class="link" id="pp-clear" style="align-self:center">Clear</button>
        <div class="tp-chips" id="pp-chips" hidden></div>
      </form>
      <div class="bulk" id="pp-bulk" hidden></div>
      <div class="tbl-wrap"><table class="tbl" id="pp-table"><thead id="pp-head"></thead><tbody id="pp-rows"></tbody></table></div>
      <div id="pp-pager"></div>`);

    var form = $('#pp-filters'), head = $('#pp-head'), body = $('#pp-rows'), native = $('#pp-tag'), chips = $('#pp-chips'), bulk = $('#pp-bulk');

    // The tag filter. Each tick reloads the list. `native` (a select multiple, out of sight) holds the same choice,
    // so a script or a test can set the filter the standard way; a change there is read back here.
    var picker = tagPicker({
      id: 'pp-tp', labelledBy: 'pp-tag-l', options: st.tags.map(function (t) { return { value: t, count: null, auto: u.isAutoTag(t) }; }), selected: st.tags,
      groups: true, foot: 'done', label: 'Tags to filter by', placeholder: 'Search tags', empty: 'No tags yet.',
      onChange: function (v) { st.tags = v; syncNative(); apply(); },
    });
    $('#pp-tagpick').appendChild(picker.el);
    function syncNative() {
      var vals = picker.options().map(function (x) { return x.value; });
      st.tags.forEach(function (t) { if (!vals.some(function (v) { return low(v) === low(t); })) vals.push(t); });
      put(native, vals.map(function (v) { return html`<option value="${v}"${st.tags.some(function (t) { return low(t) === low(v); }) ? raw(' selected') : ''}>${u.tagLabel(v)}</option>`; }));
    }
    syncNative();

    // Chosen tags as chips under the filters, each with a remove button, and Match any / Match all when there are two or more.
    function drawChips() {
      chips.hidden = !st.tags.length;
      if (!st.tags.length) { put(chips, ''); return; }
      var all = st.match === 'all';
      put(chips, html`<span class="chips-l">Tags</span>${st.tags.map(function (t) {
        return html`<span class="chip">${u.tagLabel(t)}<button type="button" data-chip="${t}" aria-label="Remove ${u.tagLabel(t)} from the filter">&times;</button></span>`;
      })}${st.tags.length > 1 ? html`<span class="seg" role="radiogroup" aria-label="People who have">
          <label class="${all ? '' : 'on'}"><input type="radio" name="pp-match" value="any"${all ? '' : raw(' checked')}>Match any</label>
          <label class="${all ? 'on' : ''}"><input type="radio" name="pp-match" value="all"${all ? raw(' checked') : ''}>Match all</label></span>
        <span class="small muted">${all ? 'People with every one of these tags' : 'People with at least one of these tags'}</span>` : ''}
        <button type="button" class="link" data-chips-clear>Clear tags</button>`);
    }
    chips.addEventListener('click', function (e) {
      var c = e.target.closest('[data-chip]'), clear = e.target.closest('[data-chips-clear]');
      if (!c && !clear) return;
      var i = c ? $$('[data-chip]', chips).indexOf(c) : 0;
      st.tags = clear ? [] : st.tags.filter(function (t) { return t !== c.getAttribute('data-chip'); });
      picker.set(st.tags); syncNative(); apply();
      // Keep the keyboard in the chips: the next chip, or the tag filter when none are left.
      var left = $$('[data-chip]', chips);
      if (left.length) left[Math.min(i, left.length - 1)].focus(); else picker.focus();
    });

    function head_(ranged) {
      put(head, html`<tr><th class="sel"><input type="checkbox" id="pp-all" aria-label="Select everyone on this page"></th>${u.th('Name', 'name', st, '')}${u.th('Email', 'email', st, 'hide-sm')}${u.th('Tags', 'tags', st, 'hide-sm')}${u.th(ranged ? 'Given in range' : 'Lifetime giving', ranged ? 'range' : 'lifetime', st, 'num')}${u.th('Last gift', 'last_gift', st, 'hide-sm')}${u.th('Member status', 'status', st, '')}</tr>`);
      paintRows();
    }
    function apply(resetPage) {
      if (resetPage !== false) st.page = 0;
      var f = u.readForm(form);
      KEYS.forEach(function (k) { if (f[k] !== undefined) st[k] = f[k]; });
      var key = filterKey();
      if (key !== memo.key) { sel.clear(); memo.key = key; lastPick = -1; }
      load();
    }
    function hash(push) { u.syncHash('people', '', Object.assign({}, u.buildFilters(st), u.tagsHash(st.tags, st.match), u.pageHash(st)), push); }
    // push: a new page (Previous, Next, rows per page) is a history entry; filters and sorting are not.
    function load(push) {
      var mine = ++seq;
      var filters = u.buildFilters(st);
      hash(push);
      drawChips();
      head_(!!(st.from || st.to || st.fund));
      put(body, u.skeleton(8, 7));
      // Sorting, filters and search run on the server over every person; only this page comes back.
      S.people('list', Object.assign({}, filters, { limit: st.size, offset: st.page * st.size })).then(function (j) {
        if (mine !== seq) return;
        if (u.settlePage(st, j)) hash(false);
        totalRows = j.total;
        if (sel.all) sel.total = j.total;
        fillTags(j);
        head_(j.ranged);
        pageEmails = j.rows.map(function (p) { return p.email; });
        put(body, j.rows.length ? j.rows.map(function (p) {
          var given = p.range_cents !== undefined ? p.range_cents : p.lifetime_cents, on = sel.has(p.email);
          return html`<tr data-href="#people/${enc(p.email)}"${on ? raw(' class="picked"') : ''}><td class="sel"><label class="pick"><input type="checkbox" data-pick="${p.email}"${on ? raw(' checked') : ''} aria-label="Select ${p.name || p.email}"></label></td><td class="who-cell"><a href="#people/${enc(p.email)}">${p.name || p.email}</a>${p.name ? html`<span class="sub only-sm">${p.email}</span>` : ''}</td>
            <td class="hide-sm">${p.email}</td><td class="hide-sm">${tagPills(p, 3)}</td><td class="num">${given ? u.money(given) : html`<span class="muted">$0.00</span>`}${p.active_monthly_cents ? html`<span class="sub">${u.money(p.active_monthly_cents)} a month</span>` : ''}</td>
            <td class="hide-sm nowrap">${p.last_gift_at ? u.day(p.last_gift_at) : html`<span class="muted">None</span>`}</td><td>${statusPill(p.member_status)}</td></tr>`;
        }) : html`<tr><td colspan="7" class="empty">No one matches these filters.</td></tr>`);
        $('#pp-total').textContent = j.total.toLocaleString('en-US') + (j.total === 1 ? ' person' : ' people') + ' · ' + u.money0(j.ranged ? j.totals.range_cents : j.totals.lifetime_cents) + (j.ranged ? ' given in range' : ' given in all') +
          (j.totals.monthly_cents ? ' · ' + u.money0(j.totals.monthly_cents) + ' a month recurring' : '') + (st.first_from ? ' · first gift since ' + u.day(st.first_from + 'T12:00:00Z') : '');
        u.showPager($('#pp-pager'), st, j.total, 'People pages');
        paintRows(); drawBulk();
      }, function (e) { if (mine === seq) { put(body, html`<tr><td colspan="7" class="empty">${S.errText(e)}</td></tr>`); put($('#pp-pager'), ''); pageEmails = []; drawBulk(); } });
    }
    // The tag choices, with how many people carry each. Filled once, and again after a bulk change adds or removes tags.
    function fillTags(j) {
      if (optsLoaded && !optsStale) return;
      optsLoaded = true; optsStale = false;
      options = j.tag_options || (j.all_tags || []).concat(['Member: approved', 'Member: pending', 'Member: blocked']).map(function (v) { return { value: v, count: null, auto: true }; })
        .concat((j.staff_tags || []).map(function (v) { return { value: v, count: null, auto: false }; }));
      tagCache = options.filter(function (x) { return !x.auto; });
      // A tag from an older link ('Donor') becomes the server's word for it ('donor'); it matches the same people.
      var canon = u.tagList(st.tags.map(function (t) { return u.canonTag(t, options); }));
      var renamed = canon.join('\n') !== st.tags.join('\n');
      st.tags = canon;
      picker.setOptions(options); picker.set(st.tags); syncNative();
      if (renamed) { memo.key = filterKey(); hash(false); drawChips(); }
    }
    S.ensureFunds().then(function (rows) {
      put($('#pp-fund'), html`<option value="">Any fund</option>${rows.map(function (f) { return html`<option value="${f.key}"${f.key === st.fund ? raw(' selected') : ''}>${f.label}</option>`; })}`);
    });

    /* ---- picking rows: a box on each row, one in the header for the page, then "select all who match" ---- */
    function paintRows() {
      $$('input[data-pick]', body).forEach(function (c) { var on = sel.has(c.getAttribute('data-pick')); c.checked = on; c.closest('tr').classList.toggle('picked', on); });
      var box = $('#pp-all'), s = sel.pageState(pageEmails);
      if (box) { box.checked = s === 'all'; box.indeterminate = s === 'some'; box.disabled = !pageEmails.length; }
    }
    function drawBulk() {
      var n = sel.count();
      bulk.hidden = !n;
      if (!n) { put(bulk, ''); return; }
      var offer = !sel.all && pageEmails.length && sel.pageState(pageEmails) === 'all' && totalRows > pageEmails.length, left = sel.left().length;
      put(bulk, html`<p class="bulk-n" tabindex="-1"><b>${fmt(n)}</b> selected${sel.all ? html`<span class="muted">: everyone who matches${left ? ', less ' + fmt(left) + ' unticked' : ''}</span>` : ''}</p>
        <div class="bulk-a"><button type="button" class="btn sm" data-bulk="add">Add tags</button><button type="button" class="btn sm" data-bulk="remove">Remove tags</button><button type="button" class="btn sm" data-bulk="export">Export selected</button><button type="button" class="link" data-bulk="clear">Clear selection</button></div>
        ${offer ? html`<p class="bulk-more">All ${fmt(pageEmails.length)} on this page are selected. <button type="button" class="link" data-bulk="all">Select all ${ppl(totalRows)} who match</button></p>` : ''}`);
    }
    body.addEventListener('click', function (e) {
      var c = e.target.closest('input[data-pick]');
      if (c) {
        // Shift and click ticks or unticks every row between this one and the last one clicked.
        var i = pageEmails.indexOf(c.getAttribute('data-pick'));
        if (e.shiftKey && lastPick >= 0 && lastPick !== i && i >= 0) sel.setMany(pageEmails.slice(Math.min(lastPick, i), Math.max(lastPick, i) + 1), c.checked);
        else sel.set(c.getAttribute('data-pick'), c.checked);
        lastPick = i; paintRows(); drawBulk();
        return;
      }
      if (e.target.closest('a, td.sel')) return;
      var tr = e.target.closest('tr[data-href]'); if (tr) location.hash = tr.getAttribute('data-href');
    });
    head.addEventListener('click', function (e) {
      if (e.target.id !== 'pp-all') return;
      sel.setMany(pageEmails, e.target.checked); lastPick = -1; paintRows(); drawBulk();
    });
    bulk.addEventListener('click', function (e) {
      var b = e.target.closest('[data-bulk]');
      if (!b) return;
      var k = b.getAttribute('data-bulk');
      if (k === 'clear') { sel.clear(); paintRows(); drawBulk(); $('#pp-all').focus(); }
      else if (k === 'all') { sel.selectAll(totalRows); paintRows(); drawBulk(); $('.bulk-n', bulk).focus(); }
      else if (k === 'export') exportSelected();
      else bulkDialog(k, b);
    });

    // The addresses a bulk action covers. "Everyone who matches" is asked of the server when the action starts.
    function targets() {
      if (!sel.all) return Promise.resolve(sel.emails());
      var left = sel.left();
      return S.people('list', Object.assign({}, u.buildFilters(st), { format: 'emails' })).then(function (r) {
        return r.emails.filter(function (x) { return left.indexOf(x) < 0; });
      });
    }
    // Export selected: a CSV of exactly the people picked. Rows picked one by one are sent by address (with the
    // date range and fund, so the "given in range" column matches the screen); "everyone who matches" is the filters.
    function exportSelected() {
      if (sel.all && !sel.left().length) { S.downloadCsv(function () { return S.people('list', Object.assign({}, u.buildFilters(st), { format: 'csv' }), true); }); return; }
      S.downloadCsv(function () {
        return targets().then(function (ids) {
          var f = sel.all ? u.buildFilters(st) : u.buildFilters({ from: st.from, to: st.to, fund: st.fund, sort: st.sort, dir: st.dir });
          return S.people('list', Object.assign({}, f, { emails: ids, format: 'csv' }), true);
        });
      });
    }

    // Add tags / Remove tags: a dialog with the tag picker. The change is sent 1,000 people at a time.
    function bulkDialog(op, opener) {
      var n = sel.count(), who = ppl(n), add = op === 'add';
      var dlg = document.createElement('dialog');
      dlg.className = 'dlg'; dlg.id = 'pp-dlg'; dlg.setAttribute('aria-labelledby', 'pp-dlg-h');
      put(dlg, html`<div class="dlg-h"><h2 id="pp-dlg-h">${add ? 'Add tags to ' + who : 'Remove tags from ' + who}</h2></div>
        <div class="dlg-b"><p class="small muted">${add ? 'Tick tags, or type a new one and press Enter. Donor, Member and the other tags set from the data cannot be added here.' : 'Tick the staff tags to take off. Tags set from the data cannot be removed here.'}</p><div class="dlg-pick"></div></div>
        <div class="dlg-f"><p class="small dlg-msg" role="status" aria-live="polite"></p><button type="button" class="btn" data-dlg="cancel">Cancel</button><button type="button" class="btn primary" data-dlg="go" disabled></button></div>`);
      el.appendChild(dlg);
      var go = $('[data-dlg="go"]', dlg), msg = $('.dlg-msg', dlg), busy = false;
      var pick = tagPicker({
        id: 'pp-bp', inline: true, options: options.filter(function (x) { return !x.auto; }), allowNew: add, label: add ? 'Tags to add' : 'Tags to remove',
        placeholder: add ? 'Search, or type a new tag' : 'Search tags', empty: add ? 'No staff tags yet. Type one to make it.' : 'No staff tags to remove yet.', onChange: label,
      });
      $('.dlg-pick', dlg).appendChild(pick.el);
      function label(t) {
        var many = t.length > u.BULK_TAGS_MAX;
        go.disabled = busy || !t.length || many;
        go.textContent = (add ? 'Add ' : 'Remove ') + (t.length ? t.length + (t.length === 1 ? ' tag' : ' tags') : 'tags') + (add ? ' to ' : ' from ') + who;
        msg.textContent = many ? S.errText({ code: 'too_many_tags' }) : '';
        msg.classList.toggle('msg-bad', many);
      }
      label([]);
      dlg.addEventListener('close', function () { dlg.remove(); if (opener && opener.isConnected) opener.focus(); else if ($('#pp-all')) $('#pp-all').focus(); });
      dlg.addEventListener('cancel', function (e) { if (busy) e.preventDefault(); });
      dlg.addEventListener('click', function (e) {
        var b = e.target.closest('[data-dlg]');
        if (!b || busy) return;
        if (b.getAttribute('data-dlg') === 'cancel') { dlg.close(); return; }
        run(pick.get());
      });
      function run(tags) {
        busy = true; go.disabled = true; msg.classList.remove('msg-bad'); msg.textContent = 'Working…';
        var done = 0, total = 0, sum = { op: op, tags: tags, people: 0, changed: 0, not_found: 0 };
        targets().then(function (ids) {
          if (!ids.length) throw Object.assign(new Error('no_people'), { code: 'no_people' });
          total = ids.length;
          var parts = u.chunks(ids, u.BULK_CHUNK), i = 0;
          function next() {
            if (i >= parts.length) return sum;
            if (parts.length > 1) msg.textContent = 'Working: ' + fmt(done) + ' of ' + ppl(total) + ' done…';
            return S.people('tags.bulk', { op: op, tags: tags, emails: parts[i++] }).then(function (r) {
              done += r.people + r.not_found + (r.invalid || 0);
              sum.tags = r.tags; sum.people += r.people; sum.changed += r.changed; sum.not_found += r.not_found + (r.invalid || 0);
              return next();
            });
          }
          return next();
        }).then(function (s) {
          busy = false; dlg.close();
          S.toast(u.bulkSummary(s));
          optsStale = true; load();
        }, function (err) {
          busy = false; label(pick.get());
          msg.classList.add('msg-bad');
          msg.textContent = (err && err.code === 'too_many_rows' ? 'More than 15,000 people match. Narrow the filters first.' : S.errText(err)) + (done ? ' ' + ppl(sum.changed) + ' were already changed before this.' : '');
          if (done) { optsStale = true; load(); }
        });
      }
      dlg.showModal();
      pick.focus();
    }

    form.addEventListener('submit', function (e) { e.preventDefault(); apply(); });
    form.addEventListener('input', u.debounce(function (e) { if (e.target.closest('[data-tp]')) return; if (e.target.type === 'search' || e.target.type === 'number') apply(); }, 350));
    form.addEventListener('change', function (e) {
      if (e.target === native) { st.tags = $$('option', native).filter(function (x) { return x.selected; }).map(function (x) { return x.value; }); picker.set(st.tags); apply(); return; }
      if (e.target.name === 'pp-match') { st.match = e.target.value === 'all' ? 'all' : 'any'; apply(); var r = $('input[name="pp-match"]:checked', chips); if (r) r.focus(); return; }
      if (e.target.closest('[data-tp]')) return;
      if (e.target.type !== 'search' && e.target.type !== 'number') apply();
    });
    $('#pp-clear').addEventListener('click', function () {
      form.reset(); KEYS.forEach(function (k) { st[k] = ''; }); st.sort = ''; st.dir = 'desc'; st.tags = []; st.match = u.TAG_MATCH_DEFAULT;
      $$('select:not([multiple])', form).forEach(function (s) { s.value = ''; }); picker.set([]); syncNative(); apply();
    });
    // The CSV holds everyone who matches the filters, not just this page.
    $('#pp-csv').addEventListener('click', function () { S.downloadCsv(function () { return S.people('list', Object.assign({}, u.buildFilters(st), { format: 'csv' }), true); }); });
    u.bindSort(head, st, { name: 'asc', email: 'asc', tags: 'asc', status: 'asc', lifetime: 'desc', range: 'desc', last_gift: 'desc' }, load);
    u.bindPager($('#pp-pager'), st, load);
    if (!st.sort) { st.sort = 'lifetime'; st.dir = 'desc'; }

    /* ---- Possible duplicates (lane dedupe): groups of donor records, one click to merge ---- */
    var dupBox = $('#pp-dups'), dupGroups = [];
    function drawDups(r) {
      dupGroups = (r && r.groups) || [];
      if (!dupGroups.length) { dupBox.hidden = true; put(dupBox, ''); return; }
      var open = memo.dupOpen !== false, certain = r.certain || 0;
      dupBox.hidden = false;
      put(dupBox, html`<h2 id="pp-dups-h"><span>Possible duplicates <span class="small muted" style="font-weight:400">${dupGroups.length === 1 ? '1 group to check' : fmt(dupGroups.length) + ' groups to check'}</span></span>
          <button type="button" class="link" id="pp-dups-t" aria-expanded="${open ? 'true' : 'false'}" aria-controls="pp-dups-b">${open ? 'Hide' : 'Show'}</button></h2>
        <div id="pp-dups-b"${open ? '' : raw(' hidden')}>
          <p class="small muted" style="margin:0;padding:10px 14px 4px;">The same person may be on file twice, for example after giving with two email addresses. The suggested record to keep is ticked. Merging keeps every gift and both email addresses. Records with the same email or Square customer are certain; a name match alone can be two different people, so you decide.</p>
          ${certain ? html`<div class="dup-all"><button type="button" class="btn sm primary" id="dup-all">Merge all certain duplicates (${fmt(certain)})</button><span class="small muted">Only same email or same Square customer. Phone and name matches are left for you.</span></div>` : ''}
          ${dupGroups.slice(0, DUP_SHOW).map(function (g, i) {
            var keepId = g.keep;
            return html`<div class="dup-grp ${g.confidence}"><div class="dup-grp-h">${u.pill(g.confidence === 'certain' ? 'Certain' : g.confidence === 'high' ? 'Likely' : 'Possible', g.confidence === 'certain' ? 'ok' : g.confidence === 'high' ? 'info' : 'wait')} <span>${DUP_REASON[g.reason] || g.reason}</span></div>
              <div class="tbl-wrap" style="border:0;border-radius:0"><table class="tbl"><thead><tr><th>Record</th><th>Phone</th><th class="num">Gifts</th><th class="num">Lifetime</th><th>Account</th></tr></thead><tbody>
              ${g.members.map(function (m) {
                return html`<tr><td><a href="#people/${enc(m.email)}">${m.name || m.email}</a>${m.name ? html`<span class="sub">${m.email}</span>` : ''}${m.alternate_emails.length ? html`<span class="sub">Also: ${m.alternate_emails.join(', ')}</span>` : ''}${m.id === keepId ? html`<span class="sub">Suggested to keep</span>` : ''}</td>
                  <td>${m.phone || ''}</td><td class="num">${fmt(m.gifts)}</td><td class="num">${u.money(m.lifetime_cents)}</td><td>${m.has_account ? 'Yes' : 'No'}</td></tr>`;
              })}</tbody></table></div>
              <div class="dup-grp-f"><button type="button" class="btn sm primary" data-dup-group="${i}">${g.members.length === 2 ? 'Merge' : 'Merge ' + g.members.length}</button><span class="small muted">You confirm with both records side by side.</span></div></div>`;
          })}
          ${dupGroups.length > DUP_SHOW ? html`<div class="more"><span class="muted">Showing the first ${DUP_SHOW} of ${fmt(dupGroups.length)}. Merge these and the next ones appear.</span></div>` : ''}
        </div>`);
    }
    function loadDups(force) { dedupeLoad(force).then(function (r) { if (dupBox.isConnected) drawDups(r); }, function () { /* an older server or no CRM tables: no panel */ }); }
    dupBox.addEventListener('click', function (e) {
      var t = e.target.closest('#pp-dups-t,[data-dup-group],#dup-all');
      if (!t) return;
      if (t.id === 'pp-dups-t') {
        memo.dupOpen = t.getAttribute('aria-expanded') !== 'true';
        t.setAttribute('aria-expanded', memo.dupOpen ? 'true' : 'false'); t.textContent = memo.dupOpen ? 'Hide' : 'Show';
        $('#pp-dups-b').hidden = !memo.dupOpen;
        return;
      }
      if (t.id === 'dup-all') {
        var n = (dedupe.data && dedupe.data.certain) || 0;
        if (!window.confirm('Merge ' + n + ' group' + (n === 1 ? '' : 's') + ' of certain duplicates?\n\nOnly records with the same email address or the same Square customer are merged. The record with a member account, or the most recent gift, is kept. Every gift is kept, and the other email address stays on the kept record. Phone and name matches are not touched.')) return;
        t.disabled = true; t.textContent = 'Merging...';
        S.people('people.merge_certain', {}).then(function (r) {
          S.toast(r.merged ? 'Merged ' + r.merged + ' duplicate' + (r.merged === 1 ? '' : 's') + (r.failed ? '. ' + r.failed + ' could not be merged.' : '.') + (r.more ? ' Press the button again for the rest.' : '') : 'Nothing was merged.', !r.merged);
          dedupeForget(); optsStale = true; load(); loadDups(true);
        }, function (err) { t.disabled = false; S.toast(dedupeErr(err), true); });
        return;
      }
      var g = dupGroups[Number(t.getAttribute('data-dup-group'))];
      if (!g) return;
      t.disabled = true;
      mergeGroup(g).then(function (done) { if (!done) { t.disabled = false; return; } optsStale = true; load(); loadDups(true); var b = $('#pp-dups-t'); if (b) b.focus(); });
    });
    loadDups();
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
      // Lane match2: addresses that a donor merge or a member link added to the donor record (donors.alternate_emails).
      var altRows = [];
      (j.donors || []).forEach(function (d) { (d.alternate_emails || []).forEach(function (a) { altRows.push({ donor: d.id, email: a }); }); });
      var alts = altRows.map(function (a) {
        return html`<li>${a.email} <button type="button" class="link" data-alt-remove="${a.email}" data-alt-donor="${a.donor}">Remove</button></li>`;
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
            <section class="panel" id="pf-tags-panel"><h2 id="pf-tags-h">Tags</h2><div class="panel-b"><div class="tags" id="pf-tags">${(p.staff_tags || []).length ? staffTags : html`<span class="muted">No tags of your own yet.</span>`}</div>
              <div class="pf-tagpick" id="pf-tagpick"></div>
              <p class="small muted" style="margin-top:8px;">Pick tags others use, or type a new one. Donor, Member and the other tags at the top are set from the data.</p></div></section>
            <section class="panel"><h2>Notes</h2><div class="panel-b"><form id="note-form"><textarea name="note" rows="5" maxlength="8000" aria-label="Note about this person">${p.note}</textarea>
              <div class="inline"><button class="btn sm primary" type="submit">Save note</button><span class="small muted">Only staff see this.</span></div></form></div></section>
            <section class="panel" id="pf-merge-panel"><h2>Same person, different email?</h2><div class="panel-b">
              <div id="pf-dups"></div>
              ${alts.length ? html`<p class="small muted">Other emails this person gave with (a new gift from one of these is matched to this person):</p><ul id="pf-alts" style="margin:4px 0 8px;padding-left:18px;">${alts}</ul>` : ''}
              ${aliases.length ? html`<p class="small muted">Joined to this profile:</p><ul style="margin:4px 0 8px;padding-left:18px;">${aliases}</ul>` : ''}
              <p class="small muted">Type the other email address. Its gifts, messages and tags join this profile, and both histories are kept.</p>
              <form class="inline" id="merge-form"><input type="email" name="other" placeholder="other@example.com" aria-label="The other email address" required><button class="btn sm" type="submit">Join into this profile</button></form>
              <div class="pf-mw" id="pf-mw"><label for="pf-mw-q"><b>Merge with...</b></label><p class="small muted" style="margin:2px 0 6px;">Search for the other record by name or email. You confirm with both records side by side.</p>
                <input type="search" id="pf-mw-q" placeholder="Search by name or email" autocomplete="off" maxlength="80"><div id="pf-mw-r" class="pf-mw-r" aria-live="polite"></div></div></div></section>
          </div>
        </div>`);
      tagEditor(p);
      profileDups(p);
      mergeWith(p);
    }


    /* ---- "Merge with...": find the other record and merge by hand (lane dedupe) ---- */
    function mergeWith(p) {
      var qi = $('#pf-mw-q', el), out = $('#pf-mw-r', el), seq = 0;
      if (!qi) return;
      var run = u.debounce(function () {
        var q = qi.value.trim(), my = ++seq;
        if (q.length < 2) { put(out, ''); return; }
        S.people('list', { q: q, limit: 6, sort: 'name', dir: 'asc' }).then(function (r) {
          if (my !== seq || !out.isConnected) return;
          var rows = (r.rows || []).filter(function (x) { return low(x.email) !== low(p.email); });
          mwRows = rows;
          put(out, rows.length ? html`<ul class="pf-mw-l">${rows.map(function (x, i) {
            return html`<li><span><b>${x.name || x.email}</b>${x.name ? html` <span class="muted">${x.email}</span>` : ''}<span class="sub">${recGifts(x)}${x.profile_id || x.member_status ? ', member account' : ''}</span></span><button type="button" class="btn sm" data-mw="${i}">Merge</button></li>`;
          })}</ul>` : html`<p class="small muted">No one else matches.</p>`);
        }, function (err) { if (my === seq) put(out, html`<p class="small" role="alert">${S.errText(err)}</p>`); });
      }, 250);
      var mwRows = [];
      qi.addEventListener('input', run);
      out.addEventListener('click', function (e) {
        var t = e.target.closest('[data-mw]');
        if (!t) return;
        var x = mwRows[Number(t.getAttribute('data-mw'))];
        if (!x) return;
        var rec = function (y, self) { return { email: y.email, name: y.name || '', phone: y.phone || '', alternate_emails: self ? (p.merged_from || []) : (y.merged_from || []), gifts: Number(y.gifts) || 0, lifetime_cents: Number(y.lifetime_cents) || 0, has_account: !!(y.profile_id || y.member_status) }; };
        var members = [rec(p, true), rec(x, false)];
        t.disabled = true;
        mergeConfirm({ members: members, keep: 0, title: 'Merge these two records?', button: 'Merge' }).then(function (r) {
          if (!r) { t.disabled = false; return null; }
          var keep = members[r.keep], drop = members[1 - r.keep];
          return S.people('people.merge', { keep: keep.email, merge: drop.email }).then(function () {
            dedupeForget(); S.toast('Merged. ' + drop.email + ' is now part of ' + keep.email + '.');
            if (low(keep.email) !== low(email)) location.hash = '#people/' + enc(keep.email); else again();
          }, function (err) { t.disabled = false; S.toast(dedupeErr(err), true); });
        });
      });
    }

    /* ---- "This may be the same person as X: Merge" (lane AE) ---- */
    var pfPairs = [];
    function profileDups(p) {
      var box = $('#pf-dups', el);
      if (!box) return;
      dupsLoad(p.email).then(function (r) {
        if (!box.isConnected) return;
        pfPairs = (r && r.pairs) || [];
        put(box, pfPairs.map(function (pr, i) {
          var o = pr.a.email === p.email ? pr.b : pr.a;
          return html`<div class="pf-dup" style="border:1px solid var(--line);border-left:3px solid var(--gold);border-radius:var(--r);padding:10px 12px;margin-bottom:12px;background:#fff;">
            <p style="margin:0 0 4px;">This may be the same person as <a href="#people/${enc(o.email)}">${o.name || o.email}</a>${o.name ? html` <span class="muted">(${o.email})</span>` : ''}.</p>
            <p class="small muted" style="margin:0 0 8px;">${pr.reasons.map(function (x) { return REASON[x] || x; }).join(', ')}.${pr.strength === 'name' ? ' Name only: check before merging.' : ''}${pr.differs && pr.differs.indexOf('phone') >= 0 ? ' Different phone numbers on file.' : ''} ${dupFacts(o)}.</p>
            <div class="inline"><button type="button" class="btn sm${pr.strength === 'strong' ? ' primary' : ''}" data-dup-merge="${i}">Merge</button><span class="small muted">Keeps ${pr.into} as the main email</span></div></div>`;
        }));
      }, function () { /* an older server: nothing to suggest */ });
    }
    el.addEventListener('click', function (e) {
      var t = e.target.closest('#pf-dups [data-dup-merge]');
      if (!t) return;
      var pr = pfPairs[Number(t.getAttribute('data-dup-merge'))];
      if (!pr) return;
      t.disabled = true;
      dupMerge(pr).then(function (done) {
        if (!done) { t.disabled = false; return; }
        if (pr.into !== email) location.hash = '#people/' + enc(pr.into); else again();
      });
    });

    /* ---- the tag editor (lane X): tick tags others use, untick to take one off, or type a new one, then Save ---- */
    function tagEditor(p) {
      var box = $('#pf-tagpick', el), mine = (p.staff_tags || []).slice();
      if (!box) return;
      var asOptions = function (list) { return list.map(function (t) { return { value: t, count: null, auto: false }; }); };
      var pick = tagPicker({
        id: 'pf-tp', options: tagCache || asOptions(mine), selected: mine, allowNew: true, foot: 'save', label: 'Staff tags for this person',
        placeholder: 'Search, or type a new tag', empty: 'No staff tags yet. Type one to make it.', buttonText: function () { return mine.length ? 'Add or remove tags' : 'Add tags'; },
        // The suggestions: every staff tag in use, fetched each time the list opens so a tag made elsewhere shows up.
        onOpen: function (api) {
          S.people('tags.list', {}).then(function (r) { tagCache = r.tags || []; if (box.isConnected) api.setOptions(tagCache); }, function () { /* keep what is there */ });
        },
        onSave: function (next) {
          var has = function (list, t) { return list.some(function (x) { return low(x) === low(t); }); };
          var add = next.filter(function (t) { return !has(mine, t); }), rm = mine.filter(function (t) { return !has(next, t); });
          if (!add.length && !rm.length) { pick.close(true); return; }
          if (add.length > u.BULK_TAGS_MAX || rm.length > u.BULK_TAGS_MAX) { say(S.errText({ code: 'too_many_tags' }), true); return; }
          $$('[data-tp-save],[data-tp-cancel]', box).forEach(function (b) { b.disabled = true; });
          var one = function (op, tags) { return tags.length ? S.people('tags.bulk', { op: op, tags: tags, emails: [email] }) : null; };
          Promise.resolve(one('add', add)).then(function () { return one('remove', rm); }).then(function () {
            tagCache = null;
            pick.close(false);
            var words = [];
            if (add.length) words.push('added ' + add.map(u.tagLabel).join(', '));
            if (rm.length) words.push('removed ' + rm.map(u.tagLabel).join(', '));
            say('Tags saved: ' + words.join('; ') + '.');
            return again().then(function () { var b = $('#pf-tp-btn', el); if (b) b.focus(); });
          }, function (err) {
            say(S.errText(err), true);
            $$('[data-tp-save],[data-tp-cancel]', box).forEach(function (b) { b.disabled = false; });
          });
        },
      });
      box.appendChild(pick.el);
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
        <td>${g.frequency === 'monthly' ? 'Monthly' : 'One-time'}</td><td class="num"><b>${u.money(g.amount_cents)}</b>${g.refunded_cents ? html`<span class="sub">refunded ${u.money(g.refunded_cents)}</span>` : ''}${g.fee_covered ? html`<span class="sub">Includes ${u.money(g.fee_cents)} to cover processing</span>` : ''}</td>
        <td>${g.payment_label || html`<span class="muted">Not recorded</span>`}</td><td>${st}</td>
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
      put(box, html`<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Date</th><th>Fund</th><th>Type</th><th class="num">Amount</th><th>Paid with</th><th>Status</th><th>Receipt</th></tr></thead><tbody>${rows.map(giftRow)}</tbody></table></div>${moreBar('gifts', gifts.length, gs)}`);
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
      var t = e.target.closest('[data-tag-del],[data-unmerge],[data-alt-remove],[data-member],[data-open-email],tr[data-email],[data-more],[data-less]');
      if (!t) return;
      if (t.hasAttribute('data-more') || t.hasAttribute('data-less')) {
        var kind = t.getAttribute('data-more') || t.getAttribute('data-less'), s = kind === 'gifts' ? gs : es;
        s.all = t.hasAttribute('data-more'); s.page = 0;
        if (kind === 'gifts') drawGifts(); else loadEmails();
        hash();
      } else if (t.hasAttribute('data-tag-del')) S.people('tag.remove', { email: email, tag: t.getAttribute('data-tag-del') }).then(again, function (err) { say(S.errText(err), true); });
      else if (t.hasAttribute('data-alt-remove')) {
        var ae = t.getAttribute('data-alt-remove');
        if (window.confirm('Remove ' + ae + ' from this person?\n\nA new gift from that address will no longer be matched to this person. Gifts already moved stay where they are.')) {
          t.disabled = true;
          S.people('people.alternate_remove', { donor: t.getAttribute('data-alt-donor'), email: ae }).then(function () { dupsForget(); say('Removed ' + ae + '.'); return again(); }, function (err) { say(S.errText(err), true); t.disabled = false; });
        }
      }
      else if (t.hasAttribute('data-unmerge')) {
        var un = t.getAttribute('data-unmerge');
        if (window.confirm('Separate ' + un + ' from this profile? Tags and notes that were moved stay here.')) S.people('unmerge', { from: un }).then(function () { dupsForget(); say('Separated.'); return again(); }, function (err) { say(S.errText(err), true); });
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
      if (f.id === 'note-form') {
        S.people('note.save', { email: email, note: f.elements.note.value }).then(function () { say('Note saved.'); }, function (err) { say(S.errText(err), true); });
      } else if (f.id === 'merge-form') {
        var other = f.elements.other.value.trim();
        if (!window.confirm('Join ' + other + ' into ' + email + '? Both histories show on this profile.')) return;
        S.people('merge', { from: other, into: email }).then(function () { dupsForget(); say('Joined.'); return again(); }, function (err) { say(S.errText(err), true); });
      }
    });
    S.ensureFunds().then(load);
  }
})();
