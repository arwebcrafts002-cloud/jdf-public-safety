/* Volunteer application (volunteer.html) and get-involved (get-involved.html).
   Posts JSON to /api/intake the same way js/main.js does for the contact form: Turnstile token in cf_turnstile,
   honeypot field `website`. Checkbox groups are sent as arrays. Success is shown only when the server stored it. */
(function () {
  'use strict';
  document.querySelectorAll('form[data-v-intake]').forEach(function (form) {
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var btn = form.querySelector('[type="submit"]');
      var label = btn ? btn.textContent : '';
      var first = null;

      form.querySelectorAll('input[required]:not([type="checkbox"]), textarea[required]').forEach(function (f) {
        var bad = !f.value.trim() || (f.type === 'email' && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.value.trim()));
        f.classList.toggle('v-bad', bad);
        if (bad && !first) first = f;
      });
      form.querySelectorAll('input[type="checkbox"][required]').forEach(function (f) {
        var box = f.closest('.form-group'); if (box) box.classList.toggle('v-bad', !f.checked);
        if (!f.checked && !first) first = f;
      });
      form.querySelectorAll('fieldset[data-required]').forEach(function (fs) {
        var bad = !fs.querySelector('input:checked');
        fs.classList.toggle('v-bad', bad);
        if (bad && !first) first = fs.querySelector('input');
      });
      if (first) { show(false, 'Please answer the questions marked in red.'); first.focus(); return; }

      var payload = { type: form.getAttribute('data-v-intake'), page: location.pathname };
      new FormData(form).forEach(function (v, k) {
        if (typeof v !== 'string') return;
        var isList = form.querySelectorAll('input[type="checkbox"][name="' + k + '"]').length > 1;
        if (isList) (payload[k] = payload[k] || []).push(v.trim());
        else payload[k] = v.trim();
      });
      if (btn) { btn.textContent = 'Sending...'; btn.disabled = true; }

      (window.jdfCaptcha ? window.jdfCaptcha() : Promise.resolve('')).catch(function () { return ''; })
        .then(function (tok) { payload.cf_turnstile = tok; return fetch('/api/intake', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }); })
        .then(function (r) { done(r.ok); })
        .catch(function () { done(false); });

      function done(ok) {
        if (btn) { btn.textContent = label; btn.disabled = false; }
        if (!ok) return show(false, null);
        var thanks = document.createElement('div');
        thanks.className = 'v-thanks';
        thanks.setAttribute('role', 'status');
        thanks.tabIndex = -1;
        var kind = form.getAttribute('data-v-intake');
        thanks.innerHTML = kind === 'volunteer'
          ? '<h2>Thank you for applying.</h2><p>We received your Bike Patrol application. Our team will review it and contact you.</p>'
          : kind === 'volunteer_role'
            ? '<h2>Thank you for signing up.</h2><p>We received your details and our team will contact you. <a href="volunteer.html">See other ways to volunteer</a>.</p>'
            : '<h2>Thank you.</h2><p>We received your message and will be in touch. <a href="volunteer.html">See all ways to volunteer</a>.</p>';
        form.replaceWith(thanks);
        thanks.focus();
      }
    });

    function show(ok, text) {
      var old = form.querySelector('.v-result'); if (old) old.remove();
      var msg = document.createElement('div');
      msg.className = 'v-result';
      msg.setAttribute('role', 'alert');
      msg.innerHTML = text || 'We could not send this online. Please call the Public Safety Hotline at <a href="tel:2132600061">(213) 260-0061</a> or email <a href="mailto:info@lajdf.com">info@lajdf.com</a>. In an emergency, call 911.';
      form.appendChild(msg);
    }
  });
})();
