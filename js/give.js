/* ============================================================
   JDF PUBLIC SAFETY: give.html (year-end donation landing page)
   One job: on phones, show the sticky give bar only while no
   other "Give now" button is on screen (the hero and the final
   call each have their own). Without this script the bar simply
   stays visible, which is fine.
   ============================================================ */
(function () {
  var bar = document.getElementById('g-sticky');
  if (!bar || !('IntersectionObserver' in window)) return;
  var watched = [document.getElementById('g-hero-cta'), document.getElementById('g-final')].filter(Boolean);
  var seen = new Set();
  var io = new IntersectionObserver(function (entries) {
    entries.forEach(function (e) { if (e.isIntersecting) seen.add(e.target); else seen.delete(e.target); });
    bar.classList.toggle('is-off', seen.size > 0);
  });
  watched.forEach(function (el) { io.observe(el); });
})();
