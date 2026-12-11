/* Home "Our programs" carousel: arrows, dots, swipe (native scroll-snap), and a slow auto-rotate
   that stops for good once someone touches it, and never runs under reduced motion. */
(function () {
  var root = document.querySelector('[data-programs]');
  if (!root) return;
  var track = root.querySelector('.h-prog-track');
  var slides = Array.prototype.slice.call(track.children);
  var dotsWrap = root.querySelector('.h-prog-dots');
  var section = root.closest('section') || document;
  var prev = section.querySelector('[data-prog-prev]'), next = section.querySelector('[data-prog-next]');
  var n = slides.length, cur = 0, timer = null, stopped = false;
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  if (n < 2) { if (prev) prev.parentNode.hidden = true; if (dotsWrap) dotsWrap.hidden = true; return; }

  var dots = slides.map(function (s, i) {
    var b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('aria-label', 'Show program ' + (i + 1) + ' of ' + n);
    b.addEventListener('click', function () { stop(); go(i); });
    dotsWrap.appendChild(b);
    return b;
  });

  function mark(i) {
    cur = i;
    dots.forEach(function (d, k) { d.setAttribute('aria-current', k === i ? 'true' : 'false'); });
  }
  function go(i) {
    i = (i + n) % n;
    track.scrollTo({ left: slides[i].offsetLeft - track.offsetLeft, behavior: reduce ? 'auto' : 'smooth' });
    mark(i);
  }
  function stop() { stopped = true; clearInterval(timer); timer = null; }
  function start() {
    if (reduce || stopped || timer) return;
    timer = setInterval(function () { go(cur + 1); }, 6500);
  }
  function pause() { clearInterval(timer); timer = null; }

  if (prev) prev.addEventListener('click', function () { stop(); go(cur - 1); });
  if (next) next.addEventListener('click', function () { stop(); go(cur + 1); });

  var t;
  track.addEventListener('scroll', function () {
    clearTimeout(t);
    t = setTimeout(function () {
      var w = track.clientWidth || 1;
      var i = Math.round(track.scrollLeft / (slides[1].offsetLeft - slides[0].offsetLeft || w));
      mark(Math.max(0, Math.min(n - 1, i)));
    }, 80);
  }, { passive: true });
  track.addEventListener('pointerdown', stop, { passive: true });
  track.addEventListener('touchstart', stop, { passive: true });
  track.addEventListener('keydown', function (e) {
    if (e.key === 'ArrowRight') { e.preventDefault(); stop(); go(cur + 1); }
    if (e.key === 'ArrowLeft') { e.preventDefault(); stop(); go(cur - 1); }
  });
  root.addEventListener('mouseenter', pause);
  root.addEventListener('mouseleave', start);
  root.addEventListener('focusin', pause);
  root.addEventListener('focusout', start);

  mark(0);
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(function (es) {
      es.forEach(function (e) { if (e.isIntersecting) start(); else pause(); });
    }, { threshold: 0.4 }).observe(root);
  } else { start(); }
})();
