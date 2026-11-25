/* ============================================================
   JDF PUBLIC SAFETY: CHAT WIDGET
   The dispatcher's photo is the button. A small greeting bubble
   appears once per visit. Opening it shows a short message from
   topic dropdown, name, message, then phone and email to reach them.
   It posts to /api/intake (type "contact", source "help-widget"),
   which stores the message (staff see it in Messages) and emails
   staff. If that fails, the widget offers an email link with the
   message filled in, so nothing is silently lost.
   ============================================================ */
(function () {
  'use strict';
  if (document.body.getAttribute('data-portal') === 'admin') return;

  var TOPICS = ['General question', 'Donations and receipts', 'Classes and training', 'Founders Club', 'Coverage for my institution', 'Volunteering', 'Something else'];
  var EMAIL = 'info@lajdf.com';
  var AVATAR = '/images/dispatch-avatar.jpg';
  var esc = function (s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
  var store = { get: function (k) { try { return sessionStorage.getItem(k); } catch (e) { return null; } }, set: function (k, v) { try { sessionStorage.setItem(k, v); } catch (e) {} } };

  var root = document.createElement('div');
  root.className = 'w-root';
  root.innerHTML =
    '<div class="w-teaser" hidden><button type="button" class="w-teaser-open">Chat with Hannah. Have a question? Message us here.</button><button type="button" class="w-teaser-x" aria-label="Dismiss">&times;</button></div>' +
    '<button class="w-fab" type="button" aria-expanded="false" aria-controls="w-panel" aria-label="Chat with Hannah">' +
      '<img src="' + AVATAR + '" alt="" width="78" height="78"><i aria-hidden="true"></i></button>' +
    '<section class="w-panel" id="w-panel" role="dialog" aria-label="Chat with Hannah" hidden>' +
      '<header><img src="' + AVATAR + '" alt="" width="40" height="40"><div><b>Chat with Hannah</b><small>Have a question? Our team will get right back to you.</small></div><button type="button" class="w-x" aria-label="Close"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button></header>' +
      '<div class="w-body">' +
        '<form novalidate>' +
          '<label class="w-lbl" for="w-topic">What is it about?</label>' +
          '<select id="w-topic" name="topic"><option value="">Click to choose a topic</option>' + TOPICS.map(function (t) { return '<option>' + esc(t) + '</option>'; }).join('') + '</select>' +
          '<label class="w-lbl" for="w-name">Your name</label>' +
          '<input id="w-name" name="name" autocomplete="name" maxlength="120" placeholder="First and last name" required>' +
          '<label class="w-lbl" for="w-msg">How can we help?</label>' +
          '<textarea id="w-msg" name="message" rows="3" maxlength="2000" placeholder="Type your message" required></textarea>' +
          '<div class="w-reach"><b>How should we reach you?</b><span>So we can get back to you, please add your phone and email.</span></div>' +
          '<input id="w-phone" name="phone" type="tel" inputmode="tel" autocomplete="tel" maxlength="40" placeholder="Phone" aria-label="Phone" required>' +
          '<input id="w-email" name="email" type="email" inputmode="email" autocomplete="email" maxlength="160" placeholder="Email" aria-label="Email" required>' +
          '<input type="text" name="website" tabindex="-1" autocomplete="off" aria-hidden="true" class="w-hp">' +
          '<label class="w-consent"><input type="checkbox" name="consent" required><span>I agree that JDF Public Safety may contact me by email or phone about my message.</span></label>' +
          '<button class="w-send" type="submit">Send <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12 20 4l-4 16-4-7-8-1Z"/></svg></button>' +
          '<p class="w-note" role="status" aria-live="polite"></p>' +
          '<p class="w-911">Not for emergencies. In an emergency call <a href="tel:911">911</a> first, then our hotline <a href="tel:2132600061">(213) 260-0061</a>.</p>' +
        '</form>' +
        '<div class="w-done" hidden><span class="w-check" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="m6 12.5 4 4 8-9"/></svg></span><b>Thank you!</b><p>We got your message. Someone from our team will reach out to you soon.</p><button type="button" class="w-again">Send another message</button></div>' +
      '</div>' +
    '</section>';
  document.body.appendChild(root);

  var fab = root.querySelector('.w-fab'), panel = root.querySelector('.w-panel'), form = root.querySelector('form'),
      note = root.querySelector('.w-note'), done = root.querySelector('.w-done'), send = root.querySelector('.w-send'),
      teaser = root.querySelector('.w-teaser');

  function open(yes) {
    panel.hidden = !yes;
    teaser.hidden = true;
    fab.setAttribute('aria-expanded', yes ? 'true' : 'false');
    root.classList.toggle('is-open', yes);
    document.body.classList.toggle('w-open', yes);   // phones: the bottom bar steps aside while the panel is open
    if (yes) setTimeout(function () { form.elements.name.focus(); }, 60); else fab.focus();
  }
  fab.addEventListener('click', function () { open(panel.hidden); });
  root.querySelector('.w-teaser-open').addEventListener('click', function () { open(true); });
  root.querySelector('.w-teaser-x').addEventListener('click', function () { teaser.hidden = true; store.set('jdf-w-teaser', '1'); });
  root.querySelector('.w-x').addEventListener('click', function () { open(false); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !panel.hidden) open(false); });
  root.querySelector('.w-again').addEventListener('click', function () { done.hidden = true; form.hidden = false; form.reset(); note.textContent = ''; });

  // Greeting bubble: once per visit, a few seconds after load, not on phones narrower than 380px.
  if (!store.get('jdf-w-teaser') && window.innerWidth >= 380) {
    setTimeout(function () { if (panel.hidden) { teaser.hidden = false; store.set('jdf-w-teaser', '1'); } }, 4000);
  }

  // The button steps away while any page form is on screen (donate, contact, report, merch notify, account),
  // so it never sits on top of a field or a Send button (QA L17, lane U).
  var giveForm = document.getElementById('give');   // QA L17: the donate form is one of the page forms below
  var pageForms = [].slice.call(document.querySelectorAll('form')).filter(function (f) { return !root.contains(f); });
  if (pageForms.length && 'IntersectionObserver' in window) {
    var onScreen = {};
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) { onScreen[e.target.id || e.target.getAttribute('data-wf')] = e.isIntersecting; });
      root.classList.toggle('is-away', Object.keys(onScreen).some(function (k) { return onScreen[k]; }));
    });
    pageForms.forEach(function (f, i) { if (!f.id) f.setAttribute('data-wf', 'f' + i); io.observe(f); });
  }

  // Phones (lane mobile, 19 Nov): the button never sits on a primary action and does not ride over the text you are
  // reading. It tucks away while you scroll down, comes back when you scroll up (or are back near the top), and stays
  // tucked whenever a link, button or field is under the spot where it sits.
  var phone = window.matchMedia ? window.matchMedia('(max-width: 560px)') : null;
  if (phone && document.elementsFromPoint) {
    var ACTION = 'a, button, input, select, textarea, label, summary, [role="button"], .btn';
    var lastY = window.scrollY, down = false, ticking = false;
    var covering = function () {
      // Where the button sits when shown (offsets ignore the tuck transform).
      var x = root.offsetLeft + fab.offsetLeft, y = root.offsetTop + fab.offsetTop, s = fab.offsetWidth;
      if (!s) return false;
      var pts = [[.5, .5], [.2, .5], [.8, .5], [.5, .2], [.5, .8], [.25, .25], [.75, .25], [.25, .75], [.75, .75]];
      return pts.some(function (p) {
        var hit = document.elementsFromPoint(x + s * p[0], y + s * p[1]).filter(function (el) { return !root.contains(el); })[0];
        return !!(hit && hit.closest && hit.closest(ACTION));
      });
    };
    var update = function () {
      ticking = false;
      if (!phone.matches || !panel.hidden) { root.classList.remove('is-tucked'); return; }
      var y = window.scrollY, d = y - lastY;
      if (Math.abs(d) > 6) { down = d > 0; lastY = y; }
      if (y < 80) down = false;
      root.classList.toggle('is-tucked', down || covering());
    };
    var later = function () { if (!ticking) { ticking = true; requestAnimationFrame(update); } };
    window.addEventListener('scroll', later, { passive: true });
    window.addEventListener('resize', later);
    setTimeout(update, 300);
  }

  // Any link on the site can open the widget: <a href="#ask">
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('a[href="#ask"]');
    if (a) { e.preventDefault(); open(true); }
  });

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var f = form.elements, name = f.name.value.trim(), phone = f.phone.value.trim(), email = f.email.value.trim(), msg = f.message.value.trim();
    var topic = f.topic.value || 'General question';
    var bad = {
      name: !name,
      phone: phone.replace(/\D/g, '').length < 7,
      email: !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email),
      message: !msg,
      consent: !f.consent.checked
    };
    Object.keys(bad).forEach(function (k) { if (f[k].classList) f[k].classList.toggle('bad', bad[k]); });
    var first = ['name', 'message', 'phone', 'email', 'consent'].filter(function (k) { return bad[k]; })[0];
    if (first) {
      note.className = 'w-note bad';
      note.textContent = { name: 'Please add your name.', phone: 'Please add a phone number.', email: 'Please add an email address.', message: 'Please type your message.', consent: 'Please tick the box so we can reply.' }[first];
      return;
    }
    send.disabled = true; note.className = 'w-note'; note.textContent = 'Sending...';
    var payload = { type: 'contact', page: location.pathname, source: 'help-widget', topic: topic, message: msg, name: name, phone: phone, email: email, website: f.website.value };
    (window.jdfCaptcha ? window.jdfCaptcha() : Promise.resolve('')).then(function (tok) { payload.cf_turnstile = tok; return fetch('/api/intake', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }); })
      .then(function (r) { if (!r.ok) throw new Error('not sent'); form.hidden = true; done.hidden = false; note.textContent = ''; })
      .catch(function () {
        var href = 'mailto:' + EMAIL + '?subject=' + encodeURIComponent('[' + topic + '] Message from the website') + '&body=' + encodeURIComponent(msg + '\n\n' + name + '\n' + phone + '\n' + email);
        note.className = 'w-note bad';
        note.innerHTML = 'We could not send this from the site. <a href="' + href.replace(/"/g, '%22') + '">Send it from your email app instead</a>, or call (213) 260-0061.';
      })
      .then(function () { send.disabled = false; });
  });
})();
