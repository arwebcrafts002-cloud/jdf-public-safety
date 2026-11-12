/* ============================================================
   JDF PUBLIC SAFETY: EMBEDDED SQUARE CARD FORM
   The server half (api/square-pay.js) was exercised against the
   Square sandbox. This browser half could not be: the card field
   is an iframe that needs a real browser (docs/lanes/A-REPORT.md).

   Standalone, no dependencies. Needs js/config.js loaded first.
   Card details are typed into an iframe served by Square, so
   card numbers never reach this site or its server. This module
   only ever handles the one-time token Square returns.

   Usage:
     if (JDFSquare.isEnabled()) {
       JDFSquare.mount(el).then(function (card) {
         card.tokenize().then(function (token) {
           // intentId comes from POST /api/intake. The server charges what it stored
           // for that intent; amount is only a cross-check.
           return JDFSquare.pay({ token: token, intentId: id, amount: 180 });
         });
       });
     }
   ============================================================ */
(function () {
  'use strict';

  var cfg = window.JDF_CONFIG || {};
  var PAY_URL = '/api/square-pay';
  // Web Payments SDK script URLs: sandbox host for staging, production host otherwise.
  var SDK = cfg.SQUARE_ENVIRONMENT === 'sandbox'
    ? 'https://sandbox.web.squarecdn.com/v1/square.js'
    : 'https://web.squarecdn.com/v1/square.js';
  var sdkPromise = null;
  var payments = null;   // the Square payments object made by mount(); verifyBuyer() lives on it
  var attemptKey = null; // one idempotency key per donation attempt, reused on retry
  var lastTokenSaved = false;
  var lastToken = null;  // the card token of an attempt whose outcome is unknown; a retry must reuse it with the same key

  function fail(message, code) {
    var e = new Error(message);
    e.code = code || 'square_error';
    e.donorMessage = message;
    return e;
  }

  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    var b = new Uint8Array(16);
    (window.crypto || window.msCrypto).getRandomValues(b);
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    var h = Array.prototype.map.call(b, function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }

  /* ---------- cover the fee ----------
     Same formulas as api/_lib/fees.js (tests/ab proves they agree). Display only: the server recomputes the fee from
     the stored gift and the real token type, and never reads this number. Integer cents throughout.
     ACH_FEE_CAP_CENTS: one Square page says $5, another $10; $5 is used. Change it in both files. */
  var ACH_FEE_CAP_CENTS = 500;
  function squareFee(method, total) {
    if (method === 'ach') {
      return Math.min(Math.max(Math.floor((total * 10000 + 500000) / 1000000), 100), ACH_FEE_CAP_CENTS);
    }
    return Math.floor((total * 29000 + 500000) / 1000000) + 30;
  }
  function totalFor(method, gift) {
    gift = Math.round(Number(gift));
    if (!(gift > 0)) return 0;
    var t;
    if (method === 'ach') {
      for (t = gift + 100; t <= gift + ACH_FEE_CAP_CENTS; t++) if (t - squareFee('ach', t) >= gift) return t;
      return gift + ACH_FEE_CAP_CENTS;
    }
    t = Math.ceil(((gift + 30) * 1000) / 971);
    while (t - squareFee('card', t) < gift) t++;
    return t;
  }
  function feeFor(method, gift) { gift = Math.round(Number(gift)); return gift > 0 ? totalFor(method, gift) - gift : 0; }

  function getPayments() {
    return loadSdk().then(function (Square) {
      if (!payments) {
        try { payments = Square.payments(cfg.SQUARE_APPLICATION_ID, cfg.SQUARE_LOCATION_ID); }
        catch (e) { throw fail('The secure payment form could not start. Please refresh the page.', 'init_failed'); }
      }
      return payments;
    });
  }

  /* ---------- bank transfer (ACH) ----------
     payments.ach() has no attach(); tokenize() opens Plaid's sign-in window and must run from a click.
     Resolves with a "bauth:" token. A bank transfer is one-time only (Square subscriptions take cards). */
  var achObj = null;
  function achTokenize(opts) {
    if (!isEnabled()) return Promise.reject(fail('Bank transfers are not switched on yet.', 'not_enabled'));
    var p = achObj ? Promise.resolve(achObj) : getPayments().then(function (pm) {
      var redirect = location.origin + '/donate.html';   // Plaid returns here for banks that sign in by redirect
      return pm.ach({ redirectURI: redirect, transactionId: uuid() }).catch(function () { return pm.ach(); });
    }).then(function (a) { achObj = a; return a; });
    return p.then(function (a) {
      return a.tokenize({
        accountHolderName: opts.accountHolderName || 'Donor',
        intent: 'CHARGE',
        amount: (Number(opts.totalCents) / 100).toFixed(2),
        currency: 'USD'
      });
    }).then(function (r) {
      if (r && r.status === 'OK' && r.token) return r.token;
      var first = r && r.errors && r.errors[0];
      throw fail((first && first.message) || 'The bank sign-in was not completed. Please try again or use a card.', 'tokenize_failed');
    }, function () { throw fail('We could not connect to your bank. Please try again or use a card.', 'tokenize_failed'); });
  }

  /* ---------- Apple Pay, Google Pay, Cash App Pay ----------
     Offered only if they initialize on this device. Apple Pay and Google Pay need the site domain verified with
     Square (docs/lanes/AB-REPORT.md, ORCHESTRATOR TODO). These cannot be exercised headless; see the report. */
  /** Starts the Plaid object ahead of the click so tokenize() can open its window inside the donor's tap. */
  function prepareAch() {
    if (!isEnabled() || achObj) return Promise.resolve(!!achObj);
    return getPayments().then(function (pm) { return pm.ach({ redirectURI: location.origin + '/donate.html', transactionId: uuid() }).catch(function () { return pm.ach(); }); })
      .then(function (a) { achObj = a; return true; }, function () { return false; });
  }
  var wallet = null; // { destroy() } of the wallet button currently on screen
  function request(pm, totalCents) {
    return pm.paymentRequest({ countryCode: 'US', currencyCode: 'USD', total: { amount: (Number(totalCents) / 100).toFixed(2), label: 'JDF Public Safety' } });
  }
  var WALLETS = { applepay: 'Apple Pay', googlepay: 'Google Pay', cashapp: 'Cash App Pay' };
  /** Resolves with the list of wallet ids ('applepay','googlepay','cashapp') that start on this device. */
  function probeWallets(totalCents) {
    if (!isEnabled()) return Promise.resolve([]);
    return getPayments().then(function (pm) {
      var req = request(pm, totalCents), found = [];
      var tries = [
        ['applepay', function () { return pm.applePay(req); }],
        ['googlepay', function () { return pm.googlePay(req); }],
        ['cashapp', function () { return pm.cashAppPay(req, { redirectURL: location.origin + '/donate.html', referenceId: uuid() }); }]
      ];
      return Promise.all(tries.map(function (t) {
        var gone = function (inst) { try { inst.destroy && inst.destroy(); } catch (e) { /* probe only */ } };
        // Creating the object is enough for Apple Pay (it throws where unsupported). Google Pay and Cash App Pay
        // are only counted if their button can actually be drawn, so it is tried in a hidden box first.
        var ok = function (inst) {
          if (t[0] === 'applepay') { found.push(t[0]); return gone(inst); }
          var box = document.createElement('div');
          box.style.cssText = 'position:absolute;left:-9999px;width:240px;height:48px;';
          document.body.appendChild(box);
          return Promise.resolve(inst.attach(box)).then(function () { found.push(t[0]); }, function () {}).then(function () { gone(inst); box.remove(); });
        };
        try { return Promise.resolve(t[1]()).then(ok, function () {}); } catch (e) { return Promise.resolve(); }
      })).then(function () { return Object.keys(WALLETS).filter(function (k) { return found.indexOf(k) >= 0; }); });
    }).catch(function () { return []; });
  }
  /**
   * Draws the wallet's own button in containerEl for the CURRENT total. Call again whenever the total changes
   * (the payment request carries the amount). onToken(token) runs after the donor approves; onError(message) otherwise.
   * Resolves true if the button is on screen, false if it cannot be drawn here.
   */
  function showWallet(id, totalCents, containerEl, onToken, onError) {
    clearWallet();
    containerEl.innerHTML = '';
    return getPayments().then(function (pm) {
      var req = request(pm, totalCents);
      var done = function (r) {
        if (r && r.status === 'OK' && r.token) onToken(r.token);
        else onError((r && r.errors && r.errors[0] && r.errors[0].message) || 'The payment was not completed. Please try again or use a card.');
      };
      if (id === 'applepay') {
        return pm.applePay(req).then(function (ap) {
          var b = document.createElement('button');
          b.type = 'button'; b.textContent = 'Pay with Apple Pay';
          b.addEventListener('click', function () { b.disabled = true; ap.tokenize().then(done, function () { onError('Apple Pay did not complete.'); }).then(function () { b.disabled = false; }); });
          containerEl.appendChild(b);
          wallet = { destroy: function () { try { ap.destroy && ap.destroy(); } catch (e) { /* gone */ } } };
          return true;
        });
      }
      if (id === 'googlepay') {
        return pm.googlePay(req).then(function (gp) {
          return gp.attach(containerEl, { buttonColor: 'black', buttonSizeMode: 'fill' }).then(function () {
            containerEl.addEventListener('click', onGp);
            function onGp() { gp.tokenize().then(done, function () { onError('Google Pay did not complete.'); }); }
            wallet = { destroy: function () { containerEl.removeEventListener('click', onGp); try { gp.destroy && gp.destroy(); } catch (e) { /* gone */ } } };
            return true;
          });
        });
      }
      return pm.cashAppPay(req, { redirectURL: location.origin + '/donate.html', referenceId: uuid() }).then(function (cap) {
        cap.addEventListener('ontokenization', function (ev) { done(ev && ev.detail && ev.detail.tokenResult); });
        return cap.attach(containerEl, { shape: 'semiround', width: 'full' }).then(function () {
          wallet = { destroy: function () { try { cap.destroy && cap.destroy(); } catch (e) { /* gone */ } } };
          return true;
        });
      });
    }).catch(function () { return false; });
  }
  function clearWallet() { if (wallet) { wallet.destroy(); wallet = null; } }

  function isEnabled() {
    return !!(cfg.SQUARE_APPLICATION_ID && cfg.SQUARE_LOCATION_ID);
  }

  function loadSdk() {
    if (window.Square) return Promise.resolve(window.Square);
    if (sdkPromise) return sdkPromise;
    sdkPromise = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      var timer = setTimeout(function () { reject(fail('The secure card form is taking too long to load. Check your connection and try again.', 'sdk_timeout')); }, 15000);
      s.src = SDK;
      s.async = true;
      s.onload = function () {
        clearTimeout(timer);
        if (window.Square) resolve(window.Square);
        else reject(fail('The secure card form could not start. Please refresh the page.', 'sdk_missing'));
      };
      s.onerror = function () {
        clearTimeout(timer);
        reject(fail('The secure card form could not load. An ad blocker or a network filter may be blocking it.', 'sdk_blocked'));
      };
      document.head.appendChild(s);
    }).catch(function (e) { sdkPromise = null; throw e; });
    return sdkPromise;
  }

  /**
   * Draws Square's card field inside containerEl.
   * Resolves with { tokenize(), destroy() }.
   */
  function mount(containerEl) {
    if (!isEnabled()) return Promise.reject(fail('Card payments are not switched on yet.', 'not_enabled'));
    if (!containerEl) return Promise.reject(fail('The card form has nowhere to appear on this page.', 'no_container'));
    attemptKey = uuid();

    return getPayments().then(function () {
      return payments.card().then(function (card) {
        return card.attach(containerEl).then(function () {
          return {
            tokenize: function () {
              return card.tokenize().then(function (result) {
                if (result && result.status === 'OK' && result.token) return result.token;
                var first = result && result.errors && result.errors[0];
                // Square's field-level messages are written for the cardholder, so pass the first one on.
                throw fail((first && first.message) || 'Please check the card number, expiry date, security code and ZIP code.', 'tokenize_failed');
              }, function () {
                throw fail('We could not read that card. Please check the details and try again.', 'tokenize_failed');
              });
            },
            destroy: function () {
              try { return card.destroy(); } catch (e) { return Promise.resolve(); }
            }
          };
        });
      }, function () {
        throw fail('The secure card form could not start. Please refresh the page.', 'card_failed');
      });
    });
  }

  /**
   * Sends the token to our server, which charges it through Square.
   * Resolves with { ok: true, token, status, frequency }. token is the thank-you page handle.
   * Rejects with an Error carrying .donorMessage and .code.
   *   code 'not_configured' means the server has no Square credentials:
   *   the caller should fall back to the hosted checkout link.
   *   code 'unknown_outcome' means do NOT send the donor to pay again elsewhere.
   */
  function pay(opts) {
    opts = opts || {};
    // Lane AF: a signed-in donor's saved card goes by id (opts.savedCardId) with their Supabase access token
    // (opts.accessToken). The server re-checks both; a guest is refused there whatever this page does.
    if (opts.savedCardId) opts.token = opts.savedCardId;
    if (!opts.token) return Promise.reject(fail('Please enter your payment details.', 'no_token'));
    if (!opts.intentId) return Promise.reject(fail('We could not find your gift details. Please go back and start again.', 'no_intent'));
    if (!attemptKey) attemptKey = uuid();
    // After a dropped connection the charge may have happened. Retrying with the same key AND the same
    // token lets Square return the original result instead of charging again.
    // A saved card id and a card token are different sources: switching between them after an unknown outcome starts a new attempt.
    if (opts.savedCardId) {
      if (lastToken && lastToken !== opts.savedCardId) { attemptKey = uuid(); lastVerification = null; }
      lastToken = opts.savedCardId;
    } else {
      if (lastToken && lastTokenSaved) { attemptKey = uuid(); lastVerification = null; lastToken = null; }
      if (lastToken) opts.token = lastToken;
      lastToken = opts.token;
    }
    lastTokenSaved = !!opts.savedCardId;

    var body = {
      token: opts.savedCardId ? undefined : opts.token,
      savedCardId: opts.savedCardId || undefined,
      saveCard: opts.saveCard === true && !opts.savedCardId && opts.method === 'card' && !!opts.accessToken ? true : undefined,
      amount: Number(opts.amount),
      intentId: opts.intentId,
      idempotencyKey: attemptKey,
      wallet: /^(applepay|googlepay|cashapp)$/.test(opts.wallet || '') ? opts.wallet : undefined,
      page: location.pathname
    };

    // Buyer verification (3-D Secure) is for cards only. Bank and wallet tokens are authorized in their own windows.
    if (/^(bauth|bnon):/.test(opts.token) || opts.method === 'wallet') return send(body, opts.accessToken);
    return verify(opts).then(function (vt) {
      if (vt) body.verificationToken = vt;
      return send(body, opts.accessToken);
    });
  }

  // QA H2: buyer verification (SCA / 3-D Secure). Square may show the bank's challenge in a pop-up. The result
  // goes to the server with the payment. The same token is reused on a retry of the same attempt.
  var lastVerification = null;
  function field(name) {
    var el = document.querySelector('[name="' + name + '"]');
    return el && typeof el.value === 'string' ? el.value.trim() : '';
  }
  function verify(opts) {
    if (lastVerification && lastVerification.token === opts.token) return Promise.resolve(lastVerification.value);
    if (!payments || typeof payments.verifyBuyer !== 'function') {
      // A saved-card payment can be the first thing done on the page: start the Square object, then verify.
      var unavailable = function () { return fail('The secure card form could not confirm your card. Please refresh the page and try again.', 'verify_unavailable'); };
      return getPayments().then(function () {
        if (!payments || typeof payments.verifyBuyer !== 'function') throw unavailable();
        return verify(opts);
      }, function () { throw unavailable(); });
    }
    var pressed = document.querySelector('[data-freq][aria-pressed="true"]');
    // A saved card is always verified as a CHARGE of today's amount (VERIFY for monthly: the first month is charged now).
    var monthly = !opts.savedCardId && (opts.frequency || (pressed && pressed.getAttribute('data-freq'))) === 'monthly';
    var billing = opts.billing || {};
    var details = {
      amount: Number(opts.amount).toFixed(2),
      currencyCode: 'USD',
      intent: monthly ? 'STORE' : 'CHARGE',
      billingContact: {
        givenName: billing.givenName || field('first_name') || 'Donor',
        familyName: billing.familyName || field('last_name') || 'Donor',
        email: billing.email || field('email') || undefined
      }
    };
    return payments.verifyBuyer(opts.token, details).then(function (r) {
      var v = r && (typeof r === 'string' ? r : r.token);
      if (!v) throw fail('Your bank could not confirm this card. Please try another card or contact your bank.', 'verify_failed');
      lastVerification = { token: opts.token, value: v };
      return v;
    }, function () {
      throw fail('Your bank could not confirm this card. Please try another card or contact your bank.', 'verify_failed');
    });
  }

  function send(body, accessToken) {
    var headers = { 'Content-Type': 'application/json' };
    if (accessToken) headers.Authorization = 'Bearer ' + accessToken;
    return fetch(PAY_URL, { method: 'POST', headers: headers, body: JSON.stringify(body) })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (json) {
          if (res.ok && json.ok) { attemptKey = null; lastToken = null; lastVerification = null; return json; }
          if (res.status === 503) throw fail('Card payments are not switched on yet.', 'not_configured');
          // The site firewall answers 403/429 before our code runs, so nothing was charged.
          if ((res.status === 403 || res.status === 429) && !json.error) throw fail('Too many attempts from this connection. Please wait a few minutes and try again, or call (213) 260-0061.', 'rate_limited');
          if (json.error === 'card_declined') {   // also bank-transfer refusals; the server words the message for the method
            // A card token works once. The caller must tokenize again; a fresh key is right because nothing was charged.
            attemptKey = uuid();
            lastToken = null; lastVerification = null;
            throw fail(json.message || 'Your card was declined. Please try another card or contact your bank.', 'card_declined');
          }
          if (res.status === 401 && json.error === 'not_signed_in') { attemptKey = uuid(); lastToken = null; lastVerification = null; throw fail('Your sign-in has ended. Please refresh the page and sign in again, or choose a different card.', 'not_signed_in'); }
          if (json.error === 'invalid_fields') { attemptKey = uuid(); lastToken = null; lastVerification = null; }
          if (json.error === 'invalid_fields') throw fail(json.message || 'Please check the amount and your details.', 'invalid_fields');
          throw fail('We could not confirm your payment. Before trying again, check your email for a receipt, or call (213) 260-0061.', 'unknown_outcome');
        });
      }, function () {
        // Network failure: the charge may or may not have gone through. Keep the same key so a retry cannot double-charge.
        throw fail('The connection dropped before we could confirm your payment. Press the button again: you will not be charged twice.', 'network');
      });
  }

  /* ---------- saved cards (lane AF) ----------
     /api/donor-cards lists, saves and removes a signed-in donor's cards. The server checks the Supabase token and that the
     card belongs to that donor; this only carries the request. Never rejects: resolves { ok:false, error } on failure. */
  function cardsApi(accessToken, body) {
    return fetch('/api/donor-cards', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (accessToken || '') }, body: JSON.stringify(body) })
      .then(function (res) { return res.json().catch(function () { return {}; }).then(function (j) { j.status = res.status; return j; }); },
        function () { return { ok: false, error: 'network', status: 0 }; });
  }
  /** Buyer verification for STORING a card (intent 'STORE'). Resolves the verification token, or rejects with .donorMessage. */
  function verifyStore(token, billing) {
    if (!payments || typeof payments.verifyBuyer !== 'function') return Promise.reject(fail('The secure card form could not confirm your card. Please refresh the page and try again.', 'verify_unavailable'));
    billing = billing || {};
    return payments.verifyBuyer(token, {
      intent: 'STORE', currencyCode: 'USD',   // VERIFY: no amount for STORE
      billingContact: { givenName: billing.givenName || 'Donor', familyName: billing.familyName || 'Donor', email: billing.email || undefined }
    }).then(function (r) {
      var v = r && (typeof r === 'string' ? r : r.token);
      if (!v) throw fail('Your bank could not confirm this card. Please try another card or contact your bank.', 'verify_failed');
      return v;
    }, function () { throw fail('Your bank could not confirm this card. Please try another card or contact your bank.', 'verify_failed'); });
  }

  window.JDFSquare = {
    cardsApi: cardsApi, verifyStore: verifyStore, uuid: uuid,
    isEnabled: isEnabled, mount: mount, pay: pay,
    achTokenize: achTokenize, prepareAch: prepareAch, probeWallets: probeWallets, showWallet: showWallet, clearWallet: clearWallet, WALLETS: WALLETS,
    feeFor: feeFor, totalFor: totalFor, ACH_FEE_CAP_CENTS: ACH_FEE_CAP_CENTS
  };
})();
