/* ============================================================
   JDF PUBLIC SAFETY — MAIN JS
   ============================================================ */

(function () {
  'use strict';

  /* ---------- Mobile Nav Toggle ----------------------------- */
  const hamburger = document.querySelector('.hamburger');
  const mobileNav = document.querySelector('.mobile-nav');

  var docEl = document.documentElement, headerEl = document.querySelector('.site-header');
  function setNav(open) {
    if (!hamburger || !mobileNav) return;
    if (open && headerEl) docEl.style.setProperty('--hdr-h', headerEl.getBoundingClientRect().height + 'px');
    mobileNav.classList.toggle('open', open);
    hamburger.classList.toggle('open', open);
    docEl.classList.toggle('nav-open', open);           // locks page scroll behind the menu (site-shell.css)
    hamburger.setAttribute('aria-expanded', open ? 'true' : 'false');
    hamburger.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
  }
  if (hamburger && mobileNav) {
    hamburger.setAttribute('aria-label', 'Open menu');
    hamburger.addEventListener('click', function () { setNav(!mobileNav.classList.contains('open')); });
    // Tapping a link, the dimmed page behind the menu, or rotating to a wide screen closes it.
    mobileNav.addEventListener('click', function (e) { if (e.target.closest('a')) setNav(false); });
    document.addEventListener('click', function (e) {
      if (mobileNav.classList.contains('open') && !e.target.closest('.site-header')) setNav(false);
    });
    window.addEventListener('resize', function () { if (window.innerWidth > 1080 && mobileNav.classList.contains('open')) setNav(false); });
  }

  /* ---------- Active Nav Link Detection --------------------- */
  // Vercel serves clean URLs (/about), while links are written as about.html.
  let currentPage = window.location.pathname.split('/').pop() || 'index.html';
  if (currentPage.indexOf('.') === -1) currentPage += '.html';

  // Direct nav items
  document.querySelectorAll('nav.main-nav .nav-item, .mobile-nav a').forEach(function (link) {
    const href = link.getAttribute('href');
    if (href && (href === currentPage || (currentPage === '' && href === 'index.html'))) {
      link.classList.add('active');
    }
  });

  // Dropdown links & parent dropdown highlight
  document.querySelectorAll('.dropdown-link').forEach(function (link) {
    const href = link.getAttribute('href');
    if (href && href.split('#')[0] === currentPage) {
      link.classList.add('active');
      const parentDropdown = link.closest('.nav-dropdown');
      if (parentDropdown) {
        parentDropdown.classList.add('active');
      }
    }
  });

  /* ---------- Dropdown Toggle & Auto-Close Logic ------------ */
  document.querySelectorAll('.nav-dropdown').forEach(function (dropdown) {
    const toggle = dropdown.querySelector('.dropdown-toggle');
    if (!toggle) return;

    toggle.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      const isOpen = dropdown.classList.contains('is-open');
      document.querySelectorAll('.nav-dropdown').forEach(function (d) {
        d.classList.remove('is-open');
        const t = d.querySelector('.dropdown-toggle');
        if (t) t.setAttribute('aria-expanded', 'false');
      });
      if (!isOpen) {
        dropdown.classList.add('is-open');
        toggle.setAttribute('aria-expanded', 'true');
      }
    });

    dropdown.addEventListener('mouseleave', function () {
      dropdown.classList.remove('is-open');
      toggle.setAttribute('aria-expanded', 'false');
    });

    // Keyboard: Down arrow opens and moves into the list, Escape closes and returns to the button,
    // tabbing out of the dropdown closes it.
    toggle.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        dropdown.classList.add('is-open');
        toggle.setAttribute('aria-expanded', 'true');
        var first = dropdown.querySelector('.dropdown-link');
        if (first) first.focus();
      }
    });
    dropdown.addEventListener('keydown', function (e) {
      var links = Array.prototype.slice.call(dropdown.querySelectorAll('.dropdown-link'));
      var i = links.indexOf(document.activeElement);
      if (e.key === 'Escape') {
        dropdown.classList.remove('is-open');
        toggle.setAttribute('aria-expanded', 'false');
        toggle.focus();
      } else if (e.key === 'ArrowDown' && i > -1) {
        e.preventDefault(); (links[i + 1] || links[0]).focus();
      } else if (e.key === 'ArrowUp' && i > -1) {
        e.preventDefault(); (i === 0 ? toggle : links[i - 1]).focus();
      }
    });
    dropdown.addEventListener('focusout', function (e) {
      if (!dropdown.contains(e.relatedTarget)) {
        dropdown.classList.remove('is-open');
        toggle.setAttribute('aria-expanded', 'false');
      }
    });
  });

  // Mobile drawer: Escape closes it.
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && hamburger && mobileNav && mobileNav.classList.contains('open')) {
      setNav(false);
      hamburger.focus();
    }
  });

  document.addEventListener('click', function (e) {
    if (!e.target.closest('.nav-dropdown')) {
      document.querySelectorAll('.nav-dropdown').forEach(function (d) {
        d.classList.remove('is-open');
        const toggle = d.querySelector('.dropdown-toggle');
        if (toggle) toggle.setAttribute('aria-expanded', 'false');
      });
    }
  });

  window.addEventListener('scroll', function () {
    document.querySelectorAll('.nav-dropdown').forEach(function (d) {
      d.classList.remove('is-open');
      const toggle = d.querySelector('.dropdown-toggle');
      if (toggle) toggle.setAttribute('aria-expanded', 'false');
    });
  }, { passive: true });

  /* ---------- Contact / Report Form Validation -------------- */
  document.querySelectorAll('form.jdf-form').forEach(function (form) {
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      const btn = form.querySelector('[type="submit"]');
      const originalText = btn ? btn.textContent : '';

      // Basic validation
      let valid = true;
      form.querySelectorAll('[required]').forEach(function (field) {
        if (!field.value.trim()) {
          field.style.borderColor = '#ef4444';
          valid = false;
        } else {
          field.style.borderColor = '';
        }
      });

      if (!valid) {
        alert('Please fill in all required fields.');
        return;
      }

      if (btn) {
        btn.textContent = 'Submitting…';
        btn.disabled = true;
      }

      // Send to the intake endpoint. Never show a success message unless
      // the submission was actually stored.
      var payload = { type: form.getAttribute('data-intake') || 'contact', page: location.pathname };
      new FormData(form).forEach(function (v, k) { if (typeof v === 'string') payload[k] = v.trim(); });

      function note(ok) {
        var old = form.querySelector('.form-result'); if (old) old.remove();
        var msg = document.createElement('div');
        msg.className = 'form-result';
        msg.setAttribute('role', 'status');
        msg.style.cssText = ok
          ? 'background:#064e3b;border:1px solid #10b981;color:#ecfdf5;padding:16px 20px;border-radius:8px;margin-top:18px;font-weight:700;font-size:14px;'
          : 'background:#7f1d1d;border:1px solid #f87171;color:#fef2f2;padding:16px 20px;border-radius:8px;margin-top:18px;font-weight:700;font-size:14px;line-height:1.6;';
        msg.innerHTML = ok
          ? 'Your submission has been received. Our team will review it promptly.'
          : 'We could not send this online. Please call the Public Safety Hotline at <a href="tel:2132600061" style="text-decoration:underline;">(213) 260-0061</a> or email <a href="mailto:info@lajdf.com" style="text-decoration:underline;">info@lajdf.com</a>. For an emergency, call 911.';
        form.appendChild(msg);
        if (ok) form.reset();
        if (btn) { btn.textContent = originalText; btn.disabled = false; }
      }

      (window.jdfCaptcha ? window.jdfCaptcha() : Promise.resolve('')).then(function (tok) { payload.cf_turnstile = tok; return fetch('/api/intake', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }); })
        .then(function (r) { note(r.ok); })
        .catch(function () { note(false); });
    });
  });

  /* ---------- Smooth Scroll for Anchor Links ---------------- */
  document.querySelectorAll('a[href^="#"]').forEach(function (anchor) {
    anchor.addEventListener('click', function (e) {
      const targetId = this.getAttribute('href');
      if (targetId && targetId !== '#') {
        const target = document.querySelector(targetId);
        if (target) {
          e.preventDefault();
          target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }
    });
  });

  /* Scroll animation now lives in js/motion.js */

})();
