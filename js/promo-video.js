/* ============================================================
   JDF PUBLIC SAFETY: the promo video on the home page.
   A figure with data-promo-video and data-src shows a still. When the
   figure scrolls into view the video starts playing muted (browsers only
   allow muted autoplay), with a "Tap for sound" button; it pauses when
   scrolled away. Nothing downloads until it is near the screen.
   No autoplay for reduced-motion or data-saver visitors: they tap to play.
   A [data-share-video] button shares the link (or copies it).
   ============================================================ */
(function () {
  'use strict';
  var SPK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5 6 9H2v6h4l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M19 5a10 10 0 0 1 0 14"/></svg>';
  var calm = false;
  try {
    calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
      !!(navigator.connection && navigator.connection.saveData);
  } catch (e) {}

  function okSrc(src) { return /^(\/|videos\/|https:\/\/)[^\s"'<>]+\.(mp4|webm|mov)$/i.test(src); }

  Array.prototype.forEach.call(document.querySelectorAll('[data-promo-video]'), function (fig) {
    var btn = fig.querySelector('.h-video-btn');
    var src = String(fig.getAttribute('data-src') || '').trim();
    if (!btn || !okSrc(src)) return;
    var img = fig.querySelector('img');
    var v = null, sound = null;

    function build(muted) {
      if (v) return v;
      v = document.createElement('video');
      v.src = src;
      v.playsInline = true; v.setAttribute('playsinline', '');
      v.preload = 'auto';
      v.muted = muted; if (muted) v.setAttribute('muted', '');
      if (img) v.poster = img.currentSrc || img.src;
      v.setAttribute('aria-label', fig.getAttribute('data-title') || 'Video');
      fig.innerHTML = '';
      fig.appendChild(v);
      fig.classList.add('is-live');
      if (muted) {
        sound = document.createElement('button');
        sound.type = 'button';
        sound.className = 'h-sound';
        sound.innerHTML = SPK + '<span>Tap for sound</span>';
        sound.addEventListener('click', unmute);
        fig.appendChild(sound);
      } else {
        v.controls = true;
      }
      return v;
    }
    function play() { var p = v && v.play(); if (p && p.catch) p.catch(function () {}); }
    function unmute() {
      if (!v) return;
      v.muted = false; v.removeAttribute('muted');
      v.controls = true;
      if (sound) { sound.remove(); sound = null; }
      try { v.currentTime = 0; } catch (e) {}
      play();
    }

    btn.addEventListener('click', function () { build(false); play(); });

    if (calm || !('IntersectionObserver' in window)) return;
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (en.isIntersecting && en.intersectionRatio >= 0.5) {
          if (!v) build(true);
          if (v.paused && !v.ended) play();
        } else if (v && !v.paused) {
          v.pause();
        }
      });
    }, { threshold: [0, 0.5] });
    io.observe(fig);
  });

  Array.prototype.forEach.call(document.querySelectorAll('[data-share-video]'), function (b) {
    var url = b.getAttribute('data-url') || location.href;
    var text = b.getAttribute('data-text') || '';
    var done = b.parentNode && b.parentNode.querySelector('.h-share-done');
    function say(t) { if (done) done.textContent = t; }
    b.addEventListener('click', function () {
      if (navigator.share) {
        navigator.share({ title: 'JDF Public Safety', text: text, url: url }).catch(function () {});
        return;
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(function () { say('Link copied. Paste it in WhatsApp or a text.'); },
          function () { say(url); });
      } else { say(url); }
    });
  });
})();
