/* ============================================================
   JDF PUBLIC SAFETY: the promo video on the home page.
   A figure with data-promo-video and data-src shows a still and a
   play button. Nothing is downloaded until the visitor taps it; then
   the still is replaced by a <video> that plays with sound and the
   normal controls. Same file and poster as the give page.
   ============================================================ */
(function () {
  'use strict';
  var figs = document.querySelectorAll('[data-promo-video]');
  Array.prototype.forEach.call(figs, function (fig) {
    var btn = fig.querySelector('.h-video-btn');
    if (!btn) return;
    btn.addEventListener('click', function () {
      var src = String(fig.getAttribute('data-src') || '').trim();
      if (!src || fig.classList.contains('is-live')) return;
      if (!/^(\/|videos\/|https:\/\/)[^\s"'<>]+\.(mp4|webm|mov)$/i.test(src)) return;
      var img = fig.querySelector('img');
      var v = document.createElement('video');
      v.src = src;
      v.controls = true;
      v.playsInline = true; v.setAttribute('playsinline', '');
      v.preload = 'auto';
      if (img) v.poster = img.currentSrc || img.src;
      v.setAttribute('aria-label', fig.getAttribute('data-title') || 'Video');
      fig.innerHTML = '';
      fig.appendChild(v);
      fig.classList.add('is-live');
      try { v.focus({ preventScroll: true }); } catch (e) {}
      var p = v.play();
      if (p && p.catch) p.catch(function () {});
    });
  });
})();
