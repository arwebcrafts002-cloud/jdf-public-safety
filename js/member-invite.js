/* ============================================================
   JDF PUBLIC SAFETY: member referrals and invitations (lane invite).
   Shown on the Ambassador tab of account.html to ANY signed-in member, ambassador or not:
     * "Your referral link": a personal link to the become-an-ambassador page (/ambassador-join?r=CODE). The code is random.
     * "Invite someone": up to 10 people at once, 20 a day, with an optional short note. We email them.
     * "People you invited": each person and where they are: invited, joined or approved. Nothing else about them.
   /api/ambassadors checks the sign-in, the confirmed email and every limit; this file only draws what it returns.
   ============================================================ */
(function () {
  'use strict';
  var panel = document.getElementById('a-panel'), box = document.getElementById('a-invite');
  if (!panel || !box) return;
  var $ = function (s) { return document.getElementById(s); };
  var esc = function (v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var MAX = 10, rows = 0, loaded = false, loading = false, state = null;
  var MSG = {
    email_not_confirmed: 'Confirm your email address first (check your inbox for the link we sent), then invite people here.',
    daily_limit: 'You have reached today\'s limit of 20 invitations. Try again tomorrow.',
    too_many: 'You can invite up to 10 people at once.',
    invalid_fields: 'Add at least one person with a valid email address.',
    not_allowed: 'This account cannot send invitations. Write to info@lajdf.com with questions.',
    not_configured: 'Invitations open here shortly. Please check back.',
  };
  var RESULT = { sent: 'Invitation sent', already_invited: 'You invited this person recently', invalid: 'That email address does not look right', limit: 'Not sent: daily limit reached', failed: 'The email could not be sent. Try again later.' };
  var PILL = { invited: ['Invited', 'wait'], joined: ['Joined', 'ok'], approved: ['Approved', 'ok'] };
  var say = function (m, bad) { var el = $('inv-msg'); el.textContent = m || ''; el.className = 'p-msg' + (m ? (bad ? ' bad' : ' ok') : ''); };

  function token() {
    var app = window.JDF_APP || {};
    if (app.demo) return Promise.resolve('demo');
    var cfg = window.JDF_CONFIG || {};
    if (!window.supabase || !cfg.SUPABASE_URL) return Promise.resolve('');
    var c = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);
    return c.auth.getSession().then(function (r) { return r.data && r.data.session ? r.data.session.access_token : ''; });
  }
  function call(payload) {
    return token().then(function (t) {
      return fetch('/api/ambassadors', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t }, body: JSON.stringify(payload) })
        .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { j.status = r.status; return j; }); });
    }).catch(function () { return { ok: false, error: 'network', status: 0 }; });
  }

  /* ---- the referral link ---- */
  var shareText = function (link) { return 'JDF Public Safety is looking for ambassadors to help reach its year-end goal. You can join here: ' + link; };
  function drawLink(j) {
    $('ref-link').value = j.link;
    $('ref-wa').href = 'https://wa.me/?text=' + encodeURIComponent(shareText(j.link));
    $('ref-sms').href = 'sms:?&body=' + encodeURIComponent(shareText(j.link));
    $('ref-mail').href = 'mailto:?subject=' + encodeURIComponent('Join me as a JDF Public Safety ambassador') + '&body=' + encodeURIComponent(shareText(j.link));
  }
  $('ref-copy').addEventListener('click', function () {
    var input = $('ref-link'), done = function () { say('Your referral link is copied. Paste it into a message.'); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(input.value).then(done, function () { input.select(); try { document.execCommand('copy'); done(); } catch (e) { say('Press and hold the link to copy it.', true); } });
    else { input.select(); try { document.execCommand('copy'); done(); } catch (e) { say('Press and hold the link to copy it.', true); } }
  });

  /* ---- the people you invited ---- */
  function drawList(j) {
    var ul = $('inv-list'), people = j.people || [];
    $('inv-empty').hidden = people.length > 0;
    ul.hidden = !people.length;
    ul.innerHTML = people.map(function (p) {
      var pill = PILL[p.status] || PILL.invited;
      return '<li><div class="inv-who"><b>' + esc(p.name || p.email) + '</b>' + (p.name ? '<span>' + esc(p.email) + '</span>' : '') + '</div><span class="p-pill ' + pill[1] + '">' + esc(pill[0]) + '</span></li>';
    }).join('');
    var left = j.limits ? j.limits.left_today : null;
    $('inv-left').textContent = left === null ? '' : left + (left === 1 ? ' invitation' : ' invitations') + ' left today.' + (j.referred_through_link ? ' ' + j.referred_through_link + (j.referred_through_link === 1 ? ' person has' : ' people have') + ' applied through your referral link.' : '');
  }

  /* ---- the invite form ---- */
  function addRow() {
    if (rows >= MAX) return;
    rows++;
    var n = rows, d = document.createElement('div');
    d.className = 'inv-row';
    d.innerHTML = '<div class="m-field"><label for="inv-n' + n + '">Name</label><input id="inv-n' + n + '" class="m-input" maxlength="80" autocomplete="off"></div>' +
      '<div class="m-field"><label for="inv-e' + n + '">Email</label><input id="inv-e' + n + '" class="m-input" type="email" inputmode="email" maxlength="254" autocomplete="off"></div>';
    $('inv-rows').appendChild(d);
    $('inv-add').hidden = rows >= MAX;
  }
  $('inv-add').addEventListener('click', addRow);
  $('inv-note').addEventListener('input', function () { $('inv-note-count').textContent = String($('inv-note').value.length); });
  $('inv-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var people = [];
    for (var i = 1; i <= rows; i++) {
      var name = $('inv-n' + i).value.trim(), email = $('inv-e' + i).value.trim();
      if (email || name) people.push({ name: name, email: email, row: i });
    }
    if (!people.length || people.some(function (p) { return !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(p.email); })) return say('Enter a valid email address for each person you want to invite.', true);
    var btn = $('inv-send'); btn.disabled = true; say('Sending…');
    call({ action: 'invite_send', people: people.map(function (p) { return { name: p.name, email: p.email }; }), note: $('inv-note').value }).then(function (j) {
      btn.disabled = false;
      if (!j.ok) return say(MSG[j.error] || 'That did not work. Please try again, or write to info@lajdf.com.', true);
      var ul = $('inv-results');
      ul.hidden = false;
      ul.innerHTML = j.results.map(function (r) { return '<li><div class="inv-who"><b>' + esc(r.email) + '</b><span>' + esc(RESULT[r.result] || '') + '</span></div></li>'; }).join('');
      var sent = j.results.filter(function (r) { return r.result === 'sent'; }).length;
      say(sent ? (sent === 1 ? 'Your invitation is on its way.' : sent + ' invitations are on their way.') : 'Nothing was sent. See the list below.', !sent);
      for (var k = 1; k <= rows; k++) { var r = j.results.filter(function (x) { return x.email === $('inv-e' + k).value.trim().toLowerCase(); })[0]; if (r && r.result !== 'invalid' && r.result !== 'failed') { $('inv-n' + k).value = ''; $('inv-e' + k).value = ''; } }
      drawList(j);
    });
  });

  /* ---- load when the Ambassador tab opens ---- */
  function load() {
    if (loaded || loading) return;
    loading = true;
    call({ action: 'referral' }).then(function (j) {
      loading = false;
      if (!j.ok) { box.hidden = !(j.error === 'email_not_confirmed'); if (!box.hidden) { $('ref-card').hidden = true; $('inv-form').hidden = true; $('inv-list-card').hidden = true; box.insertAdjacentHTML('afterbegin', '<p class="m-note">' + esc(MSG.email_not_confirmed) + '</p>'); } return; }
      loaded = true; state = j;
      box.hidden = false;
      drawLink(j); drawList(j);
      if (!rows) addRow();
    });
  }
  function check() { if (!panel.hidden) load(); }
  new MutationObserver(check).observe(panel, { attributes: true, attributeFilter: ['hidden'] });
  document.addEventListener('DOMContentLoaded', check);
  window.addEventListener('hashchange', function () { setTimeout(check, 0); });
  check();
  window.JDF_INVITES = { reload: function () { loaded = false; check(); } };
})();
