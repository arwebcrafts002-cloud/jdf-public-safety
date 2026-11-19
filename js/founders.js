/* ============================================================
   JDF PUBLIC SAFETY: FOUNDERS CLUB
   One honest source of truth for the seat count and the founder amount: GET /api/donation-settings
   (founders_taken() and giving_levels in the database). The numbers in the page are only the fallback.
   Seats 1 to 3 are held as anonymous founders (Brandon, 19 Nov 2026); gifts take seats from No. 4.
   ============================================================ */
(function () {
  'use strict';

  var FOUNDERS_TOTAL = 18;
  var FOUNDERS_TAKEN = 3;   // Brandon, 19 Nov 2026: seats 1 to 3 are taken, listed as anonymous (donation_settings.founders_reserved)
  /* Founders Wall: a taken seat reads "Anonymous founder" unless that founder has agreed, in writing, to a name.
     Add an approved name by seat number, for example { 1: 'The Example Family' }. Never add a name without permission. */
  var FOUNDER_NAMES = {};

  var each = function (sel, fn) { Array.prototype.forEach.call(document.querySelectorAll(sel), fn); };
  var money = function (n) { return '$' + Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 }); };

  function paint(total, takenIn) {
    var taken = Math.max(0, Math.min(total, takenIn));
    var open = total - taken;
    /* Shared with js/donate.js so the donate form never offers a founding seat that does not exist. */
    window.JDF_FOUNDERS = { total: total, taken: taken, open: open };

    each('[data-f-open]', function (el) { el.textContent = open; });
    each('[data-f-taken]', function (el) { el.textContent = taken; });
    each('[data-f-total]', function (el) { el.textContent = total; });
    each('[data-f-status]', function (el) {
      el.textContent = open === 0 ? 'All ' + total + ' founding seats are filled'
        : open === total ? 'All ' + total + ' founding seats are open'
        : open + ' of ' + total + ' founding seats open';
    });

    /* One compact row of small marks, one per seat */
    each('[data-f-marks]', function (row) {
      var html = '';
      for (var n = 1; n <= total; n++) html += '<i class="' + (n <= taken ? 'is-taken' : '') + '"></i>';
      row.innerHTML = html;
      row.style.setProperty('--f-n', total);
      row.setAttribute('aria-label', total + ' founding seats, ' + taken + ' taken, ' + open + ' open');
    });

    /* Founders Wall: one line per taken seat, in seat order. Hidden while no seat is taken. */
    each('[data-f-wall]', function (wall) {
      wall.textContent = '';
      for (var n = 1; n <= taken; n++) {
        var name = FOUNDER_NAMES[n], li = document.createElement('li'), b = document.createElement('b'), sp = document.createElement('span');
        b.textContent = 'No. ' + (n < 10 ? '0' + n : n);
        sp.textContent = name || 'Anonymous founder';
        if (!name) li.className = 'is-anon';
        li.appendChild(b); li.appendChild(sp); wall.appendChild(li);
      }
      wall.hidden = taken === 0;
    });
  }
  paint(FOUNDERS_TOTAL, FOUNDERS_TAKEN);

  /* Real count and the founder amount from the database (numbers only, no names). */
  if (window.fetch) fetch('/api/donation-settings').then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
    if (!d) return;
    var f = d.founders;
    if (f && typeof f.taken === 'number' && typeof f.total === 'number') paint(f.total, f.taken);
    var lv = (d.levels || []).filter(function (l) { return l.slug === 'founder'; })[0];
    var min = lv ? lv.min : (f && f.minimum);
    if (typeof min === 'number' && min > 0) {
      each('[data-f-min]', function (el) { el.textContent = money(min); });
      each('[data-f-claim]', function (el) { el.setAttribute('href', 'donate.html?amount=' + min + '&tier=founder'); });
    }
  }).catch(function () {});

  /* Tier links carry ?amount=&tier= to the donate page. If donate.js has not
     picked the amount up itself, preselect it here without touching donate.js. */
  var q = new URLSearchParams(location.search), amt = parseFloat(q.get('amount'));
  var custom = document.getElementById('give-custom');
  if (custom && amt > 0) {
    var hit = document.querySelector('.x-amt[data-amt="' + amt + '"]');
    if (hit) hit.click();
    else { custom.value = String(amt); custom.dispatchEvent(new Event('input', { bubbles: true })); }
  }
})();
