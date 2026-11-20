/* ============================================================
   JDF PUBLIC SAFETY: the ambassador invitation landing page (lane invite).
   ambassador-join?t=<token>   from an invitation email. Asks the server who invited the visitor and prefills their name and
                               email; keeps the token in this browser (localStorage 'jdf_invite') until they apply.
   ambassador-join?r=<code>    from a member's referral link. Shows the member's first name and keeps the code.
   The token is removed from the address bar once it is saved. Nothing here decides anything: /api/ambassadors checks the token
   (30 days, one account, not revoked) and js/portal.js sends it with the application.
   ============================================================ */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var q = new URLSearchParams(location.search), t = (q.get('t') || '').trim(), r = (q.get('r') || '').trim().toLowerCase();
  var keep = function (o) { try { o.at = Date.now(); localStorage.setItem('jdf_invite', JSON.stringify(o)); } catch (e) { /* private mode: the buttons still work */ } };
  if (!t && !r) return;
  try { history.replaceState(null, '', location.pathname); } catch (e) { /* old browser */ }

  fetch('/api/ambassadors', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(t ? { action: 'join_context', token: t } : { action: 'join_context', code: r }) })
    .then(function (res) { return res.json(); })
    .then(function (j) {
      if (!j || !j.ok || !j.valid) {
        var n = $('aj-notice');
        n.textContent = j && (j.reason === 'expired' || j.reason === 'revoked' || j.reason === 'used') ? 'This invitation link is no longer active, but you can still join below.' : 'We could not match that invitation link, but you can still join below.';
        n.hidden = false;
        return;
      }
      var from = $('aj-from');
      from.textContent = (j.from || 'A friend') + (j.from === 'JDF Public Safety' ? ' invited you' : ' invited you to join JDF Public Safety');
      from.hidden = false;
      if (j.name) $('aj-hello').insertAdjacentHTML('afterbegin', 'Hello ' + String(j.name).split(/\s+/)[0].replace(/[&<>"']/g, '') + '. ');
      var qs = j.email ? '?email=' + encodeURIComponent(j.email) : '';
      $('aj-create').href = 'account.html' + qs + '#signup';
      $('aj-signin').href = 'account.html#ambassador';
      keep(t ? { t: t, name: j.name || '' } : { r: r });
    })
    .catch(function () { /* the buttons below still work */ });
})();
