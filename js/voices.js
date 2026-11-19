/* ============================================================
   JDF PUBLIC SAFETY: Community voices. Fills <div class="v-voices" data-voices></div> with the testimonials staff have
   published (GET /api/testimonials): a swipeable row of video cards (tap to play right in the card) and quotes.
   When there are none, or the request fails, NOTHING is drawn: the mount stays empty and takes no space.
   Only https addresses are used for media. Text is set with textContent, never as HTML.
   ============================================================ */
(function () {
  'use strict';
  var doc = document, mount = doc.querySelector('[data-voices]');
  if (!mount || !window.fetch) return;

  var https = function (u) { return typeof u === 'string' && /^https:\/\/[^\s"'<>]+$/.test(u) ? u : ''; };
  function el(tag, cls, text) {
    var n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text) n.textContent = text;
    return n;
  }

  function videoCard(t) {
    var li = el('li', 'v-card'), media = el('div', 'v-media');
    var poster = https(t.poster_url), src = https(t.video_url);
    if (poster) {
      var img = el('img'); img.src = poster; img.alt = ''; img.loading = 'lazy'; img.decoding = 'async'; img.referrerPolicy = 'no-referrer';
      media.appendChild(img);
    } else media.className += ' v-plain';
    var b = el('button', 'v-play'); b.type = 'button';
    b.setAttribute('aria-label', 'Play the video from ' + t.person_label);
    b.appendChild(el('i'));
    b.addEventListener('click', function () {
      var v = doc.createElement('video');
      v.src = src; v.controls = true; v.autoplay = true; v.playsInline = true; v.preload = 'auto';
      if (poster) v.poster = poster;
      v.setAttribute('aria-label', 'Video from ' + t.person_label);
      v.addEventListener('error', function () { b.hidden = false; v.remove(); });
      media.replaceChild(v, b);
      var p = v.play && v.play(); if (p && p.catch) p.catch(function () { /* the controls are showing; a tap starts it */ });
    });
    media.appendChild(b);
    li.appendChild(media);
    var who = el('p', 'v-who', t.person_label);
    if (t.quote) who.appendChild(el('span', '', t.quote));
    li.appendChild(who);
    return li;
  }

  function quoteCard(t) {
    var li = el('li', 'v-card v-quote');
    li.appendChild(el('blockquote', '', t.quote));
    li.appendChild(el('p', 'v-who', t.person_label));
    return li;
  }

  fetch('/api/testimonials', { headers: { Accept: 'application/json' } })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (j) {
      var rows = ((j && j.ok && j.testimonials) || []).filter(function (t) {
        return t && t.person_label && (t.kind === 'video' ? https(t.video_url) : t.kind === 'quote' && t.quote);
      });
      if (!rows.length) return;
      var inner = el('div', 'v-in'), ul = el('ul', 'v-row');
      inner.appendChild(el('h2', 'v-h', 'Community voices'));
      inner.appendChild(el('p', 'v-sub', 'Neighbors and community leaders, in their own words.'));
      rows.forEach(function (t) { ul.appendChild(t.kind === 'video' ? videoCard(t) : quoteCard(t)); });
      inner.appendChild(ul);
      mount.setAttribute('role', 'region');
      mount.setAttribute('aria-label', 'Community voices');
      mount.appendChild(inner);
    })
    .catch(function () { /* nothing to show */ });
})();
