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

  /* ---------- Cards: title shows, the line under it opens on tap ---------- */
  // Brandon, 3 Dec: on every screen size, small cards (a title in b/strong/h3/h4 with one short line of subtext
  // under it, in a list item or a div) show only the title with a + marker; tapping the card shows the subtext.
  // Never: cards with links, buttons or forms, anything mentioning 911, the header, footer, forms, member/staff pages.
  if (!doc.body.hasAttribute('data-portal')) {
    var mainC = $('main');
    // Brandon, 10 Dec: "why are some collapsed and some aren't". A list folds all of its cards or none of them:
    // if any card beside this one cannot fold (it has a link, mentions 911, and so on), every card in it stays open.
    var foldable = function (card) {
      if (card.closest('form, nav, details, .x-911, .x-give-strip, [data-no-fold]') || card.querySelector('a, button, input, select, textarea, form')) return false;
      var kids = Array.prototype.slice.call(card.children);
      if (kids.length < 2 || kids.length > 4) return false;
      var sub = kids[kids.length - 1], title = kids[kids.length - 2];
      if (!/^(B|STRONG|H3|H4)$/.test(title.tagName) || !/^(SPAN|P)$/.test(sub.tagName)) return false;
      if (kids.slice(0, -2).some(function (k) { return !/^(IMG|SVG|SPAN|I)$/i.test(k.tagName); })) return false;
      var t = (sub.textContent || '').trim();
      if (!t || /911|LAPD|PO Box/i.test(t) || t.length > 240 || /^[0-9$+~]|%/.test((title.textContent || '').trim()) || card.hasAttribute('data-count') || card.querySelector('[data-count]')) return false;   // never hide what a figure means
      return sub;
    };
    if (mainC) Array.prototype.forEach.call(mainC.querySelectorAll('li, div'), function (card) {
      var sub = foldable(card);
      if (!sub) return;
      var sibs = card.parentNode ? Array.prototype.filter.call(card.parentNode.children, function (k) { return k.tagName === card.tagName; }) : [card];
      if (sibs.some(function (k) { return k !== card && !foldable(k); })) return;
      card.classList.add('x-card-fold'); sub.classList.add('x-card-sub');
      card.setAttribute('tabindex', '0'); card.setAttribute('role', 'button'); card.setAttribute('aria-expanded', 'false');
      var flipC = function () { card.setAttribute('aria-expanded', card.classList.toggle('is-open') ? 'true' : 'false'); };
      card.addEventListener('click', flipC);
      card.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); flipC(); } });
    });
  }

  /* ---------- Phones: long paragraphs start folded ---------- */
  // Brandon, 3 Dec: on phones the main paragraphs show two lines and a "Read more" to open the rest. Never folded:
  // anything that mentions 911, the emergency band, forms, the hero, give strips, header, footer, member/staff pages.
  if (!doc.body.hasAttribute('data-portal') && window.matchMedia && window.matchMedia('(max-width: 640px)').matches) {
    var mainEl = $('main');
    // 3 Dec, later: fold more (shorter paragraphs too, long list items, page intros below the heading).
    // 3 Dec, Brandon: "Read more" must not sit in the middle of a section. Paragraphs are grouped by their parent:
    // the first stays open, the rest hide behind ONE "Read more" placed after the last of them. A lone paragraph
    // is clamped only when it is long, and its button then sits at the end of that block. Heroes never fold.
    var skip = function (p) {
      var t = (p.textContent || '').trim();
      return /911/.test(t) || p.classList.contains('eyebrow') || p.closest('form, details, nav, .hero, .x-give-hero, [class*="-hero"], .x-911, .x-give-strip, .sd-dates, .x-card-fold, [data-no-fold]') || p.querySelector('.btn, button, input');
    };
    var groups = [];
    if (mainEl) Array.prototype.forEach.call(mainEl.querySelectorAll('p'), function (p) {
      if (skip(p) || (p.textContent || '').trim().length < 60) return;
      var g = groups.filter(function (x) { return x.parent === p.parentNode; })[0];
      if (!g) { g = { parent: p.parentNode, ps: [] }; groups.push(g); }
      g.ps.push(p);
    });
    groups.forEach(function (g) {
      var ps = g.ps, hide = ps.slice(1), last = ps[ps.length - 1];
      if (!hide.length) {
        if ((last.textContent || '').trim().length < 220) return;
        last.classList.add('x-fold');
      } else hide.forEach(function (p) { p.classList.add('x-fold-hide'); });
      var b = doc.createElement('button');
      b.type = 'button'; b.className = 'x-fold-btn'; b.textContent = 'Read more'; b.setAttribute('aria-expanded', 'false');
      b.addEventListener('click', function () {
        var open = b.getAttribute('aria-expanded') !== 'true';
        ps.forEach(function (p) { p.classList.toggle('is-open', open); });
        b.textContent = open ? 'Show less' : 'Read more'; b.setAttribute('aria-expanded', open ? 'true' : 'false');
      });
      last.insertAdjacentElement('afterend', b);
    });
  }

  /* Sticky mobile bar (911 / Hotline / Donate / Ask us) removed 3 Dec 2026 at Brandon's request: on phones the
     chat button and the header Donate button do that job. 911 stays in every page's emergency band. */

  onScroll();
})();
