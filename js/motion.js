/* ============================================================
   JDF PUBLIC SAFETY: MOTION + INTERACTIVE LAYER
   No dependencies. Safe to load on every page: each feature
   checks for its own markup and does nothing if it is absent.
   ============================================================ */
(function () {
  'use strict';

  var doc = document, root = doc.documentElement;
  var reduce = (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) || /[?&]still(&|$)/.test(location.search);
  var fine = window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  var $ = function (s, c) { return (c || doc).querySelector(s); };
  var $$ = function (s, c) { return Array.prototype.slice.call((c || doc).querySelectorAll(s)); };

  if (!reduce) root.classList.add('js-motion');

  /* ---------- Scroll progress + header ----------------------- */
  var bar = doc.createElement('div');
  bar.className = 'x-progress';
  doc.body.appendChild(bar);
  var header = $('.site-header'), sticky = null, ticking = false;

  function onScroll() {
    ticking = false;
    var y = window.scrollY || 0;
    var max = root.scrollHeight - window.innerHeight;
    bar.style.transform = 'scaleX(' + (max > 0 ? Math.min(1, y / max) : 0) + ')';
    if (header) header.classList.toggle('is-scrolled', y > 40);
    if (sticky) { var on = y > 520; sticky.classList.toggle('is-on', on); doc.body.classList.toggle('sticky-on', on); }
  }
  window.addEventListener('scroll', function () {
    if (!ticking) { ticking = true; requestAnimationFrame(onScroll); }
  }, { passive: true });

  /* ---------- Hero: static photo layer, one short fade-in ---- */
  var hero = $('.hero');
  if (hero) {
    var bg = getComputedStyle(hero).backgroundImage;   // computed, so phones get the small file chosen in css/site-shell.css
    if (bg && bg !== 'none') {
      var heroBg = doc.createElement('div');
      heroBg.className = 'x-hero-bg';
      heroBg.style.backgroundImage = bg;
      hero.insertBefore(heroBg, hero.firstChild);
      hero.style.backgroundImage = 'none';
    }

    requestAnimationFrame(function () { requestAnimationFrame(function () { hero.classList.add('is-ready'); }); });
  }

  /* ---------- Reveal on scroll (auto-tags existing markup) -- */
  var auto = [
    '.section .kicker', '.section h2', '.section .lead', '.section .body-copy', '.section-header',
    '.card', '.pillar', '.program-card', '.report-card', '.support-card', '.board-member', '.contact-item',
    '.op-model', '.coverage', '.form-col', '.contact-info', '.notice .container', '.footer-col', '.footer-brand'
  ].join(',');
  $$(auto).forEach(function (el) {
    if (el.closest('.hero') || el.hasAttribute('data-reveal')) return;
    el.setAttribute('data-reveal', '');
  });
  $$('[data-stagger]').forEach(function (group) {
    Array.prototype.slice.call(group.children).forEach(function (el, n) {
      if (!el.hasAttribute('data-reveal')) el.setAttribute('data-reveal', '');
      el.style.setProperty('--d', (n * 90) + 'ms');
    });
  });
  $$('.grid, .card-grid, .support-grid, .footer-grid').forEach(function (group) {
    Array.prototype.slice.call(group.children).forEach(function (el, n) { el.style.setProperty('--d', (n % 4 * 90) + 'ms'); });
  });

  var revealEls = $$('[data-reveal], [data-inview]');
  if ('IntersectionObserver' in window) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (!en.isIntersecting) return;
        en.target.classList.add('is-in');
        $$('[data-count]', en.target).concat(en.target.hasAttribute('data-count') ? [en.target] : []).forEach(count);
        io.unobserve(en.target);
      });
    }, { threshold: 0.14, rootMargin: '0px 0px -6% 0px' });
    revealEls.forEach(function (el) { io.observe(el); });
  } else {
    revealEls.forEach(function (el) { el.classList.add('is-in'); });
  }

  /* ---------- Count-up -------------------------------------- */
  function count(el) {
    if (el.__done) return; el.__done = true;
    var end = parseFloat(el.getAttribute('data-count')), dec = (el.getAttribute('data-count').split('.')[1] || '').length;
    var fmt = function (v) { return v.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec }); };
    if (reduce) { el.textContent = fmt(end); return; }
    var start = performance.now(), dur = 1700;
    (function tick(now) {
      var p = Math.min(1, (now - start) / dur), e = 1 - Math.pow(1 - p, 4);
      el.textContent = fmt(end * e);
      if (p < 1) requestAnimationFrame(tick);
    })(start);
  }

  /* ---------- Tabs (how we protect) ------------------------- */
  $$('.x-tabs').forEach(function (wrap) {
    var tabs = $$('.x-tab', wrap), panels = $$('.x-panel', wrap), cur = 0, timer, auto = false, DUR = 7000;   // Lane S: no auto-rotation, the visitor chooses
    function show(n, user) {
      cur = (n + tabs.length) % tabs.length;
      tabs.forEach(function (t, k) {
        var on = k === cur;
        t.setAttribute('aria-selected', on ? 'true' : 'false');
        t.tabIndex = on ? 0 : -1;
        var i = $('i', t); if (i) { i.classList.remove('run'); void i.offsetWidth; if (on && auto) i.classList.add('run'); }
        panels[k].classList.toggle('is-on', on);
      });
      clearTimeout(timer);
      if (user) auto = false;
      if (auto) timer = setTimeout(function () { show(cur + 1); }, DUR);
    }
    wrap.style.setProperty('--x-dur', DUR + 'ms');
    tabs.forEach(function (t, k) {
      t.addEventListener('click', function () { show(k, true); });
      t.addEventListener('keydown', function (e) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowRight') { e.preventDefault(); show(cur + 1, true); tabs[cur].focus(); }
        if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') { e.preventDefault(); show(cur - 1, true); tabs[cur].focus(); }
      });
    });
    wrap.addEventListener('pointerenter', function () { clearTimeout(timer); $$('i.run', wrap).forEach(function (i) { i.style.animationPlayState = 'paused'; }); });
    wrap.addEventListener('pointerleave', function () { if (auto) show(cur); });
    show(0);
  });

  /* ---------- Zone map -------------------------------------- */
  var map = $('.x-map');
  if (map) {
    var tip = $('.x-map-tip', map), tipDefault = tip ? tip.innerHTML : '';
    $$('.x-zone-btn').forEach(function (b) {
      b.addEventListener('click', function () {
        $$('.x-zone-btn').forEach(function (o) { o.setAttribute('aria-pressed', o === b ? 'true' : 'false'); });
        map.setAttribute('data-zone', b.getAttribute('data-zone'));
      });
    });
    $$('.poi', map).forEach(function (p) {
      var on = function () { if (tip) tip.innerHTML = '<b>' + p.getAttribute('data-t') + '</b>' + p.getAttribute('data-d'); };
      var off = function () { if (tip) tip.innerHTML = tipDefault; };
      p.addEventListener('pointerenter', on); p.addEventListener('focus', on); p.addEventListener('click', on);
      p.addEventListener('pointerleave', off); p.addEventListener('blur', off);
    });
  }

  /* ---------- Sticky mobile give bar ------------------------ */
  // QA M2: 911 first, then the hotline, then Donate. QA L14: not on the member and staff pages (body[data-portal]).
  if (!/donate|report-concern|contact/.test(location.pathname) && !$('.x-give') && !doc.body.hasAttribute('data-portal')) {
    sticky = doc.createElement('div');
    sticky.className = 'x-sticky';
    sticky.innerHTML = '<a class="s-911" href="tel:911">Call 911</a><a class="s-hot" href="tel:2132600061">Hotline</a><a class="s-don" href="donate.html">Donate</a><a class="s-ask" href="#ask">Ask us</a>';
    doc.body.appendChild(sticky);
    doc.body.classList.add('has-sticky');   // css/widget.css lifts the Ask us button above the bar only when the bar exists
  }

  onScroll();
})();
