/* JDF Public Safety: flyer.html. Draws the QR code offline (js/vendor/qrcode.js), switches to the square layout for
   ?format=square, and for ?a=<slug> reads the public ambassador card (GET /api/ambassadors?a=) to add "Shared by NAME"
   and the personal link. If the card cannot be read, the flyer falls back to the plain /give link with no name. */
(function () {
  'use strict';
  var q = new URLSearchParams(location.search);
  var SLUG = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;
  var slug = String(q.get('a') || '').toLowerCase();
  if (!SLUG.test(slug)) slug = '';
  var square = q.get('format') === 'square';
  var $ = function (id) { return document.getElementById(id); };

  if (square) {
    document.documentElement.classList.add('is-square');
    document.body.classList.add('is-square');
    var st = document.createElement('style');   // square pages print on one Letter sheet
    st.textContent = '@page{size:8.5in 11in;margin:0}';
    document.head.appendChild(st);
  }

  /* Scale the sheet to the window on screen only. */
  function fit() {
    var sheet = $('f-sheet'), stage = $('f-stage');
    var w = square ? 1080 : 816, avail = Math.max(280, document.documentElement.clientWidth - 24);
    stage.style.zoom = String(Math.min(1, avail / w));
    void sheet;
  }
  window.addEventListener('resize', fit);
  fit();

  var BASE = 'https://www.lajdf.com/give';
  function draw(slugUsed, name) {
    var link = slugUsed ? BASE + '?a=' + slugUsed : BASE;
    $('f-qr').innerHTML = window.JDFQR.svg(link, { level: 'Q', quiet: 0, dark: '#0b1329', light: '#ffffff', label: 'QR code that opens ' + link });
    $('f-url').textContent = 'www.lajdf.com/give' + (slugUsed ? '?a=' + slugUsed : '');
    var by = $('f-by');
    if (name) { by.textContent = ''; by.appendChild(document.createTextNode('Shared by ')); var b = document.createElement('b'); b.textContent = name; by.appendChild(b); by.hidden = false; }
    else by.hidden = true;
    document.title = (name ? 'Flyer from ' + name : 'Year-end campaign flyer') + ' | JDF Public Safety';
  }

  $('f-print').addEventListener('click', function () { window.print(); });

  if (!slug) { draw('', ''); return; }
  /* answered: the card (approved) or null (not an approved ambassador, so plain /give). Unanswered (offline, no API, slow):
     keep the personal link without a name, so a flyer printed by the ambassador still credits them. */
  var done = false;
  function finish(answered, card) {
    if (done) return; done = true;
    if (!answered) draw(slug, '');
    else if (card && card.slug === slug) draw(slug, String(card.display_name || '').slice(0, 80));
    else draw('', '');
  }
  var timer = setTimeout(function () { finish(false); }, 4000);
  fetch('/api/ambassadors?a=' + encodeURIComponent(slug), { headers: { Accept: 'application/json' } })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (j) { clearTimeout(timer); if (j && j.ok && j.campaign !== undefined) finish(true, j.ambassador); else finish(false); })
    .catch(function () { clearTimeout(timer); finish(false); });
}());
