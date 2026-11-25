/* Bot check (Cloudflare Turnstile, 24 Nov 2026). window.jdfCaptcha() resolves to a one-time token, or '' if the check
   could not load (the server then decides). Most people see nothing; a suspicious visitor sees a small box at the
   bottom of the screen. Supabase Auth checks the token on sign up, sign in and password reset; /api/intake and
   /api/email-subscribe check it for contact forms and the newsletter. The site key is public. */
(function () {
  var SITE = '0x4AAAAAAGR5Kmgv5BbEYeIN', loading = null, wid = null, box = null;
  function load() {
    if (loading) return loading;
    loading = new Promise(function (res, rej) {
      if (window.turnstile) return res();
      window.jdfTsReady = function () { res(); };
      var s = document.createElement('script');
      s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=jdfTsReady';
      s.async = true; s.onerror = function () { loading = null; rej(new Error('turnstile_load')); };
      document.head.appendChild(s);
    });
    return loading;
  }
  function token() {
    return load().then(function () {
      return new Promise(function (res, rej) {
        if (!box) { box = document.createElement('div'); box.style.cssText = 'position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:2147483000'; document.body.appendChild(box); }
        if (wid !== null) { try { window.turnstile.remove(wid); } catch (e) { /* gone */ } wid = null; }
        var t = setTimeout(function () { rej(new Error('turnstile_timeout')); }, 90000);
        wid = window.turnstile.render(box, {
          sitekey: SITE, appearance: 'interaction-only',
          callback: function (tok) { clearTimeout(t); res(tok); },
          'error-callback': function () { clearTimeout(t); rej(new Error('turnstile_error')); }
        });
      });
    });
  }
  window.jdfCaptcha = function () { return token().catch(function () { return ''; }); };
  function warm() { load().catch(function () { /* offline or blocked */ }); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', warm); else warm();
})();
