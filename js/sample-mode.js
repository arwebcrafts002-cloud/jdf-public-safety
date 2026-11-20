/* ============================================================
   JDF PUBLIC SAFETY: SAMPLE MODE
   A switch for showing the site "two weeks into the year-end
   campaign" with invented data, without writing anything anywhere.

   On:  add ?sample=1 to any page that loads this file. It stays on
        for this browser tab (sessionStorage) until ?sample=0 or the
        "Exit sample mode" button. Off is the default: with no flag
        this file does nothing at all.
   Hub: sample.html (links, and the two sample logins).

   While on, everything happens in this browser:
   - A fixed banner says the data is not real and giving is off.
   - window.fetch (and XMLHttpRequest) answer the site's own /api
     calls and every Supabase call from static files in sample-data/
     (built by tools/sample/build.mjs from the real api handlers, so
     the shapes match). Those requests never leave the browser.
   - The Supabase client is a stand-in: "Sign in" accepts only the
     two sample logins, and never contacts Supabase Auth.
   - Every write (apply, invite, approve, save, upload, merge, order,
     gift) answers with a friendly fake success and a small "Sample
     mode: nothing was saved" note. Square is switched off, and the
     donate form's final Give button is replaced by a disabled one.
   - The page gets noindex.
   Load this file FIRST, before the page's other scripts, and not
   deferred, so it is in place before they run.
   ============================================================ */
(function (factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) { module.exports = api; return; }
  api.install(window);
})(function () {
  'use strict';

  var FLAG = 'jdf_sample', SESSION = 'jdf_sample_session', RESTORE = 'jdf_sample_restore';
  var KEPT = ['jdf_ambassador', 'jdf_invite'];          // what the sample pages may leave in storage; put back on exit
  var DAYS_LEFT = 26;                                    // the year-end page "a couple of weeks in"
  var DAY = 86400e3;
  var LOGINS = {
    ambassador: { email: 'sample.ambassador@example.org', password: 'sample', id: 'demo-member', name: 'Dana Cohen' },
    staff: { email: 'sample.staff@example.org', password: 'sample', id: 'sample-staff', name: 'Sam Sample (staff)' },
  };
  var NOTHING_SAVED = 'Sample mode: nothing was saved.';

  /* ---------------- small pure helpers (also used by the tests) ---------------- */

  /** 'on', 'off' or '' from a query string. */
  function flagFrom(search) {
    var m = /[?&]sample=([^&#]*)/.exec(String(search || ''));
    if (!m) return '';
    return /^(1|on|true|yes)$/i.test(m[1]) ? 'on' : /^(0|off|false|no)$/i.test(m[1]) ? 'off' : '';
  }

  /** The same request key tools/sample/build.mjs writes: method, path (+ query for GET), body with keys sorted. */
  function canon(v) {
    if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
    if (v && typeof v === 'object') return '{' + Object.keys(v).sort().filter(function (k) { return v[k] !== undefined; }).map(function (k) { return JSON.stringify(k) + ':' + canon(v[k]); }).join(',') + '}';
    return JSON.stringify(v === undefined ? null : v);
  }
  function keyOf(method, path, search, body) { return method + ' ' + path + (method === 'GET' ? (search || '') : ' ' + canon(body || {})); }

  var ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;
  /** Moves every timestamp by `delta` ms (the campaign end date stays put), so "2 hours ago" stays true. */
  function shiftTimes(v, delta, key) {
    if (typeof v === 'string') return ISO.test(v) && key !== 'ends_at' ? new Date(Date.parse(v) + delta).toISOString() : v;
    if (Array.isArray(v)) return v.map(function (x) { return shiftTimes(x, delta, key); });
    if (v && typeof v === 'object') { var o = {}; Object.keys(v).forEach(function (k) { o[k] = shiftTimes(v[k], delta, k); }); return o; }
    return v;
  }

  var clone = function (x) { return x == null ? x : JSON.parse(JSON.stringify(x)); };
  /** The sample avatars (abstract images in sample-data/avatars, tools/sample/avatars.mjs) load from this site's own origin. */
  var SAMPLE_PHOTOS = 'https://www.lajdf.com/sample-data/';
  function localPhotos(v, origin) {
    if (Array.isArray(v)) return v.map(function (x) { return localPhotos(x, origin); });
    if (v && typeof v === 'object') { Object.keys(v).forEach(function (k) { v[k] = k === 'photo_url' && typeof v[k] === 'string' && v[k].indexOf(SAMPLE_PHOTOS) === 0 ? origin + '/sample-data/' + v[k].slice(SAMPLE_PHOTOS.length) : localPhotos(v[k], origin); }); }
    return v;
  }
  var later = function (v, ms) { return new Promise(function (r) { setTimeout(function () { r(v); }, ms == null ? 40 : ms); }); };
  var READ = /(^|\.)(list|get|me|stats|review|settings|calendar|attendees|preview|duplicates|orders|emails)$/;

  function parseBody(b) {
    if (b == null || b === '') return {};
    if (typeof b === 'string') { try { var j = JSON.parse(b); return j && typeof j === 'object' ? j : {}; } catch (e) { return {}; } }
    return {};   // FormData, Blob: an upload
  }

  /** The campaign as it looks "a couple of weeks in": a fixed number of days left, whatever day it is shown. */
  function campaignNow(c, now) {
    if (!c) return c;
    c.days_left = DAYS_LEFT;
    c.ends_at = new Date(now + (DAYS_LEFT - 0.5) * DAY).toISOString();
    c.open = true;
    return c;
  }

  /* ---------------- the network stand-in ---------------- */
  /**
   * opts: { realFetch, load(name) -> Promise(json), now() -> ms, account() -> 'ambassador'|'staff'|'', toast(text),
   *         member() -> the member app's in-memory stand-in (js/member-app.js makeFake) or null, origin }
   * Returns { fetch(input, init), intercepts(url) }.
   */
  function makeShim(o) {
    var files = {}, state = { amb: undefined, invited: [], applied: null };
    function file(name) {
      if (!files[name]) {
        files[name] = o.load(name).then(function (j) {
          var delta = o.now() - Date.parse(j.generated_at);
          var out = { accounts: j.accounts || {}, responses: shiftTimes(j.responses || {}, delta), byAction: {} };
          Object.keys(out.responses).forEach(function (k) {
            var m = /^(\w+) (\/[^ ?]*)[^ ]*(?: (\{.*))?$/.exec(k), body = m && m[3] ? parseBody(m[3]) : {};
            var a = m ? m[1] + ' ' + m[2] + ' ' + (body.action || '') : k;
            if (!out.byAction[a]) out.byAction[a] = k;
          });
          return out;
        }, function (e) { delete files[name]; throw e; });
      }
      return files[name];
    }
    function resp(status, body, headers) {
      var h = Object.assign({ 'Content-Type': 'application/json' }, headers || {});
      return new Response(typeof body === 'string' || (typeof Blob !== 'undefined' && body instanceof Blob) ? body : JSON.stringify(body), { status: status, headers: h });
    }
    var ok = function (body) { return resp(200, Object.assign({ ok: true }, body || {})); };
    var saved = function (body, text) { o.toast(text || NOTHING_SAVED); return ok(body); };

    function where(input) {
      var raw = typeof input === 'string' ? input : input && input.url ? input.url : String(input);
      var u;
      try { u = new URL(raw, o.origin); } catch (e) { return null; }
      return u;
    }
    function intercepts(url) {
      var u = where(url);
      if (!u) return '';
      if (u.origin === o.origin && /^\/api\//.test(u.pathname)) return 'api';
      if (/(^|\.)supabase\.(co|in|net)$/i.test(u.hostname)) return 'supabase';
      if (/\.invalid$/i.test(u.hostname)) return 'invalid';
      return '';
    }

    function supabase(u, method) {
      if (method === 'GET' && /\/rest\/v1\//.test(u.pathname)) return later(resp(200, []));
      if (/\/storage\/v1\/object\/sign\//.test(u.pathname)) return later(resp(200, []));
      if (method !== 'GET' && method !== 'HEAD') o.toast(NOTHING_SAVED);
      return later(resp(200, {}));
    }

    function fromFile(name, method, path, search, body) {
      return file(name).then(function (f) {
        var k = keyOf(method, path, search, body);
        var hit = f.responses[k];
        if (!hit && method === 'GET' && search) hit = null;
        return hit ? { status: hit.status, body: clone(hit.body), exact: true } : { fallback: f.byAction[method + ' ' + path + ' ' + (body.action || '')], f: f };
      });
    }

    function staffApi(path, method, search, body) {
      if (o.account() !== 'staff') return Promise.resolve(resp(o.account() ? 403 : 401, { ok: false, error: o.account() ? 'not_staff' : 'not_signed_in' }));
      var action = String(body.action || '');
      if (body.format === 'csv') {
        o.toast('Sample mode: a sample file, with no real data.');
        return Promise.resolve(resp(200, 'note\r\nSample mode. This file has no real data.\r\n', { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="jdf-sample-export.csv"' }));
      }
      return fromFile('staff', method, path, search, body).then(function (r) {
        if (r.exact) return resp(r.status, r.body);
        var reading = method === 'GET' || READ.test(action);
        if (reading && r.fallback) { var fb = r.f.responses[r.fallback]; return resp(fb.status, clone(fb.body)); }
        if (reading) return ok({ rows: [], total: 0 });
        return saved({ sample: true });
      });
    }

    function ambassadors(method, search, body) {
      var acct = o.account(), now = o.now();
      if (method === 'GET') {
        var slug = (/[?&]a=([a-z0-9-]{3,40})/.exec(search || '') || [])[1] || '';
        return fromFile('public', 'GET', '/api/ambassadors', slug ? '?a=' + slug : '', {}).then(function (r) {
          var j = localPhotos(r.exact ? r.body : clone(r.f.responses['GET /api/ambassadors'].body), o.origin);
          campaignNow(j.campaign, now);
          return resp(200, j);
        });
      }
      var action = String(body.action || '');
      if (action === 'join_context') {
        return fromFile('public', 'POST', '/api/ambassadors', '', body).then(function (r) {
          if (r.exact) return resp(r.status, r.body);
          // any invitation link opened in sample mode shows the sample invitation from Dana
          var k = Object.keys(r.f.responses).filter(function (x) { return x.indexOf('POST /api/ambassadors {"action":"join_context","token"') === 0; })[0];
          return body.token && k ? resp(200, clone(r.f.responses[k].body)) : ok({ valid: false, reason: 'not_found' });
        });
      }
      if (action === 'attribute') return Promise.resolve(ok({ attributed: false }));
      if (!acct) return Promise.resolve(resp(401, { ok: false, error: 'not_signed_in' }));
      return file('member').then(function (f) {
        var mine = function () {
          if (state.amb === undefined) state.amb = acct === 'ambassador' ? localPhotos(clone(f.responses['POST /api/ambassadors {"action":"me"}'].body.ambassador), o.origin) : null;
          return state.amb;
        };
        var camp = campaignNow(clone(f.responses['POST /api/ambassadors {"action":"me"}'].body.campaign), now);
        var referral = function () {
          var base = clone(f.responses['POST /api/ambassadors {"action":"referral"}'].body);
          if (acct !== 'ambassador') { base.people = []; base.code = 'sample0staff'; base.link = 'https://www.lajdf.com/ambassador-join?r=sample0staff'; base.referred_through_link = 0; }
          base.people = state.invited.concat(base.people);
          base.limits.left_today = Math.max(0, base.limits.left_today - state.invited.length);
          return base;
        };
        if (action === 'me') return ok({ ambassador: clone(mine()), campaign: camp });
        if (action === 'referral') return ok(referral());
        if (action === 'invite_claim') return ok({ claimed: false, reason: 'not_found' });
        if (action === 'invite_send') {
          var results = (Array.isArray(body.people) ? body.people : []).slice(0, 10).map(function (p) {
            var e = String((p && p.email) || '').trim().toLowerCase();
            if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) return { email: e, result: 'invalid' };
            state.invited.unshift({ name: String((p && p.name) || '').trim(), email: e, status: 'invited', invited_at: new Date(now).toISOString() });
            return { email: e, result: 'sent' };
          });
          return saved(Object.assign({ results: results }, referral()), 'Sample mode: no invitation was sent.');
        }
        if (action === 'photo_upload' || action === 'photo_save') { o.toast('Sample mode: photo uploads are turned off.'); return resp(403, { ok: false, error: 'sample_mode' }); }
        if (action === 'update' || action === 'apply') {
          var a = mine();
          if (action === 'apply' && a && a.status !== 'pending') return resp(409, { ok: false, error: 'exists' });
          if (!a) {
            var name = String(body.display_name || 'Friend').trim();
            a = state.amb = { slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'friend', display_name: name, bio: '', bio_hidden: false, photo_url: null, goal_cents: null, status: 'pending',
              show_on_leaderboard: true, created_at: new Date(now).toISOString(), approved_at: null, raised_cents: 0, gifts: 0, last_gift_at: null };
            a.link = 'https://www.lajdf.com/give?a=' + a.slug;
          }
          ['display_name', 'bio', 'show_on_leaderboard'].forEach(function (k) { if (body[k] !== undefined) a[k] = body[k]; });
          if (body.photo_url !== undefined) a.photo_url = body.photo_url || null;
          if (body.goal_dollars !== undefined) a.goal_cents = body.goal_dollars ? Math.round(Number(body.goal_dollars) * 100) || null : null;
          return saved({ ambassador: clone(a), created: action === 'apply' });
        }
        return resp(400, { ok: false, error: 'unknown_action' });
      });
    }

    var MEMBER_WRITES = /^(change_amount|pause|resume|cancel|save|remove|set|link_email_request|link_email_confirm)$/;
    function memberApi(path, method, init, body) {
      var m = o.member();
      if (!o.account()) return Promise.resolve(resp(401, { ok: false, error: 'not_signed_in' }));
      if (path === '/api/training-notify') return Promise.resolve(ok({}));
      if (!m) return Promise.resolve(resp(503, { ok: false, error: 'not_configured' }));
      if (MEMBER_WRITES.test(String(body.action || ''))) o.toast(NOTHING_SAVED);
      return m.api(path, { method: method, body: typeof (init && init.body) === 'string' ? init.body : JSON.stringify(body) }).then(function (x) { return resp(x.status, x.body); });
    }

    var PDF = '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n' +
      '4 0 obj<</Length 74>>stream\nBT /F1 20 Tf 72 700 Td (JDF Public Safety: sample document, not real.) Tj ET\nendstream endobj\n5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n';

    function api(u, method, init) {
      var path = u.pathname.replace(/\.js$/, ''), search = u.search, body = parseBody(init && init.body);
      if (/^\/api\/(admin-|email-campaign)/.test(path)) return staffApi(path, method, search, body);
      if (path === '/api/ambassadors') return ambassadors(method, search, body);
      if (path === '/api/donation-settings' || path === '/api/testimonials') {
        return fromFile('public', 'GET', path, '', {}).then(function (r) { return r.exact ? resp(r.status, r.body) : ok({}); });
      }
      if (/^\/api\/(donor-|training-notify)/.test(path)) return memberApi(path, method, init, body);
      if (path === '/api/receipt') { o.toast('Sample mode: a sample document, not a real receipt.'); return later(resp(200, new Blob([PDF], { type: 'application/pdf' }), { 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="JDF-sample.pdf"' })); }
      if (path === '/api/square-pay') { o.toast('Sample mode: giving is turned off.'); return later(resp(403, { ok: false, error: 'sample_mode', message: 'Giving is turned off in sample mode.' })); }
      if (path === '/api/intake') return later(saved({ intentId: 'sample-intent', token: 'sample' }));
      if (method === 'GET' || method === 'HEAD') return later(ok({}));
      return later(saved({}));
    }

    function shimFetch(input, init) {
      var kind = intercepts(input);
      if (!kind) return o.realFetch(input, init);
      var u = where(input), method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
      if (kind === 'supabase') return supabase(u, method);
      if (kind === 'invalid') { if (method !== 'GET') o.toast(NOTHING_SAVED); return later(resp(200, {})); }
      return api(u, method, init || {}).then(null, function () { return resp(503, { ok: false, error: 'sample_unavailable' }); });
    }
    return { fetch: shimFetch, intercepts: intercepts, file: file };
  }

  /* ---------------- the stand-in Supabase client ---------------- */
  function makeClient(o) {
    // o: { session() -> session|null, setSession(s), profile() -> row|null, member() -> fake|null, toast(text) }
    var P = function (v) { return later(v, 30); };
    function emptyQuery(rows) {
      var single = false, q = {};
      ['select', 'order', 'eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'is', 'limit', 'range', 'match', 'filter', 'or', 'not'].forEach(function (n) { q[n] = function () { return q; }; });
      q.maybeSingle = q.single = function () { single = true; return q; };
      ['insert', 'update', 'upsert', 'delete'].forEach(function (n) { q[n] = function () { o.toast(NOTHING_SAVED); return q; }; });
      q.then = function (res, rej) { var out = clone(rows || []); return P({ data: single ? (out[0] || null) : out, error: null }).then(res, rej); };
      return q;
    }
    function from(table) {
      if (table === 'profiles') { var p = o.profile(); return emptyQuery(p ? [p] : []); }
      var m = o.member();
      if (!m || !o.session()) return emptyQuery([]);
      var q = m.client.from(table), then = q.then;
      if (table === 'session_locations') q.then = function (res, rej) {
        return then.call(q, function (r) { (r.data || []).forEach(function (l) { l.venue = 'Sample community hall'; l.address = 'Shown here to confirmed members (sample)'; }); return r; }).then(res, rej);
      };
      return q;
    }
    var WRITE_RPC = { register_for_session: 1, cancel_registration: 1, update_my_profile: 1 };
    var auth = {
      getSession: function () { return P({ data: { session: o.session() }, error: null }); },
      getUser: function () { var s = o.session(); return P({ data: { user: s ? s.user : null }, error: s ? null : { message: 'Auth session missing!' } }); },
      signInWithPassword: function (c) {
        var e = String((c && c.email) || '').trim().toLowerCase(), pw = String((c && c.password) || '');
        var who = Object.keys(LOGINS).filter(function (k) { return LOGINS[k].email === e && LOGINS[k].password === pw; })[0];
        if (!who) { o.toast('Sample mode: sign in with a sample login (see the sample hub).'); return P({ data: { session: null, user: null }, error: { message: 'Invalid login credentials' } }); }
        var s = o.setSession(who);
        return P({ data: { session: s, user: s.user }, error: null });
      },
      signUp: function () { o.toast('Sample mode: new accounts cannot be made. Use a sample login.'); return P({ data: { session: null, user: null }, error: { message: 'Sample mode: new accounts cannot be made here. Sign in with a sample login instead.' } }); },
      resetPasswordForEmail: function () { o.toast('Sample mode: no email was sent.'); return P({ data: {}, error: null }); },
      updateUser: function () { o.toast(NOTHING_SAVED); var s = o.session(); return P({ data: { user: s ? s.user : null }, error: null }); },
      signOut: function () { o.setSession(''); return P({ error: null }); },
      onAuthStateChange: function () { return { data: { subscription: { unsubscribe: function () {} } } }; },
      refreshSession: function () { return P({ data: { session: o.session() }, error: null }); },
    };
    return {
      auth: auth,
      from: from,
      rpc: function (name, args) {
        if (WRITE_RPC[name]) o.toast(NOTHING_SAVED);
        var m = o.member();
        if (m && o.session()) return m.client.rpc(name, args);
        return P({ data: name === 'founders_taken' ? 7 : null, error: null });
      },
      storage: { from: function () { var no = function () { o.toast('Sample mode: uploads are turned off.'); return P({ data: null, error: { message: 'sample_mode' } }); }; return { upload: no, createSignedUrl: no, createSignedUrls: no, remove: no, getPublicUrl: function () { return { data: { publicUrl: '' } }; } }; } },
      channel: function () { var c = { on: function () { return c; }, subscribe: function () { return c; }, unsubscribe: function () {} }; return c; },
      removeChannel: function () {},
    };
  }

  /* ---------------- switching on and off ---------------- */
  function store(kind) { try { return window[kind]; } catch (e) { return null; } }
  function get(s, k) { try { return s ? s.getItem(k) : null; } catch (e) { return null; } }
  function set(s, k, v) { try { if (!s) return; if (v == null) s.removeItem(k); else s.setItem(k, v); } catch (e) { /* storage off: sample mode lasts for this page only */ } }

  function snapshot(ss, ls) {
    if (get(ss, RESTORE)) return;
    var o = { ls: {}, ss: {} };
    KEPT.forEach(function (k) { o.ls[k] = get(ls, k); o.ss[k] = get(ss, k); });
    set(ss, RESTORE, JSON.stringify(o));
  }
  function restore(ss, ls) {
    var o = null;
    try { o = JSON.parse(get(ss, RESTORE) || 'null'); } catch (e) { o = null; }
    if (o) KEPT.forEach(function (k) { set(ls, k, o.ls[k]); set(ss, k, o.ss[k]); });
    [FLAG, SESSION, RESTORE].forEach(function (k) { set(ss, k, null); });
  }
  function urlWithout(loc) { var s = String(loc.search || '').replace(/([?&])sample=[^&#]*&?/, '$1').replace(/[?&]$/, ''); return loc.pathname + s + (loc.hash || ''); }

  /** Returns true when sample mode is on for this page (and installs it). */
  function install(win) {
    var loc = win.location, ss = store('sessionStorage'), ls = store('localStorage');
    var flag = flagFrom(loc.search);
    if (flag === 'off') restore(ss, ls);
    if (flag === 'on') { snapshot(ss, ls); set(ss, FLAG, '1'); }
    var hub = /\/sample(\.html)?$/.test(loc.pathname);
    if (!flag && hub) { flag = 'on'; snapshot(ss, ls); set(ss, FLAG, '1'); }   // the hub turns it on
    if (hub && flag === 'on') KEPT.forEach(function (k) { set(ls, k, null); set(ss, k, null); });   // each tour starts clean (the snapshot puts them back on exit)
    var on = flag === 'on' || (flag !== 'off' && get(ss, FLAG) === '1');
    win.JDFSample = { on: on, logins: LOGINS, exit: function () { restore(ss, ls); win.location.href = urlWithout(loc); } };
    if (!on) return false;
    var doc = win.document;
    var memo = { session: null };
    try { memo.session = JSON.parse(get(ss, SESSION) || 'null'); } catch (e) { memo.session = null; }

    /* ---- the note in the corner ---- */
    var toastEl = null, toastTimer = null;
    function toast(text) {
      if (!doc.body) return;
      if (!toastEl) { toastEl = doc.createElement('div'); toastEl.className = 'jdf-sample-toast'; toastEl.setAttribute('role', 'status'); doc.body.appendChild(toastEl); }
      toastEl.textContent = text; toastEl.classList.add('is-on');
      clearTimeout(toastTimer); toastTimer = setTimeout(function () { toastEl.classList.remove('is-on'); }, 4200);
    }

    /* ---- the signed-in sample person ---- */
    function sessionOf(who) {
      var L = LOGINS[who];
      return { access_token: 'sample-' + who, token_type: 'bearer', expires_in: 86400, expires_at: Math.floor(Date.now() / 1000) + 86400, refresh_token: 'sample',
        user: { id: L.id, email: L.email, aud: 'authenticated', role: 'authenticated', email_confirmed_at: '2026-01-01T00:00:00.000Z', user_metadata: { full_name: L.name } }, sample: who };
    }
    var session = function () { return memo.session && LOGINS[memo.session] ? sessionOf(memo.session) : null; };
    var setSession = function (who) { memo.session = who || null; set(ss, SESSION, who ? JSON.stringify(who) : null); return who ? sessionOf(who) : null; };
    var account = function () { return memo.session && LOGINS[memo.session] ? memo.session : ''; };
    var profiles = {
      ambassador: { id: LOGINS.ambassador.id, email: LOGINS.ambassador.email, full_name: 'Dana Cohen', phone: '(555) 010-0142', status: 'approved', role: 'member' },
      staff: { id: LOGINS.staff.id, email: LOGINS.staff.email, full_name: 'Sam Sample (staff)', phone: '', status: 'approved', role: 'staff' },
    };
    var fake = null;
    function member() {
      if (fake) return fake;
      var A = win.JDF_APP;
      if (!A || typeof A._fake !== 'function') return null;
      fake = A._fake({ as: 'approved', amb: 'approved', signedIn: true, now: Date.now() });
      return fake;
    }

    /* ---- the network ---- */
    var realFetch = win.fetch ? win.fetch.bind(win) : null;
    var shim = makeShim({
      realFetch: realFetch, origin: loc.origin, now: function () { return Date.now(); }, account: account, toast: toast, member: member,
      load: function (name) { return realFetch('/sample-data/' + name + '.json?v=2', { cache: 'no-cache' }).then(function (r) { if (!r.ok) throw new Error('sample ' + r.status); return r.json(); }); },
    });
    win.fetch = shim.fetch;
    if (win.XMLHttpRequest) {
      var X = win.XMLHttpRequest.prototype, open = X.open, send = X.send, setHeader = X.setRequestHeader;
      X.open = function (m, url) { this.__sample = shim.intercepts(url) ? String(m || 'GET').toUpperCase() : ''; return open.apply(this, arguments); };
      X.setRequestHeader = function () { if (this.__sample) return undefined; return setHeader.apply(this, arguments); };
      X.send = function () {
        if (!this.__sample) return send.apply(this, arguments);
        var x = this, m = this.__sample;
        if (m !== 'GET') toast(NOTHING_SAVED);
        ['readyState', 'status', 'responseText', 'response'].forEach(function (k, i) { try { Object.defineProperty(x, k, { configurable: true, value: [4, 200, '{}', '{}'][i] }); } catch (e) { /* read-only */ } });
        setTimeout(function () {
          var ev = function (t) { try { return new ProgressEvent(t, { lengthComputable: true, loaded: 1, total: 1 }); } catch (e) { return { type: t, lengthComputable: true, loaded: 1, total: 1 }; } };
          if (x.upload && typeof x.upload.onprogress === 'function') x.upload.onprogress(ev('progress'));
          if (typeof x.onreadystatechange === 'function') x.onreadystatechange(ev('readystatechange'));
          if (typeof x.onload === 'function') x.onload(ev('load'));
          try { x.dispatchEvent(ev('load')); } catch (e) { /* plain object event */ }
          if (typeof x.onloadend === 'function') x.onloadend(ev('loadend'));
        }, 60);
      };
    }

    /* ---- the Supabase client, Square, and the member app's card form ---- */
    var client = makeClient({ session: session, setSession: setSession, profile: function () { var a = account(); return a ? profiles[a] : null; }, member: member, toast: toast });
    var sampleSupabase = { createClient: function () { return client; } };
    var realSupabase = null;
    try {
      Object.defineProperty(win, 'supabase', { configurable: true, get: function () { return sampleSupabase; }, set: function (v) { realSupabase = v; } });
    } catch (e) { win.supabase = sampleSupabase; }
    void realSupabase;
    var guard = function (name, fix) {
      var held = win[name] && typeof win[name] === 'object' ? fix(win[name]) || win[name] : win[name];   // already loaded: fix it in place
      try { Object.defineProperty(win, name, { configurable: true, get: function () { return held; }, set: function (v) { held = v && typeof v === 'object' ? fix(v) || v : v; } }); } catch (e) { /* old browser */ }
    };
    guard('JDFSquare', function (sq) {
      var no = function () { return Promise.reject(Object.assign(new Error('sample_mode'), { donorMessage: 'Giving is turned off in sample mode.', code: 'not_enabled' })); };
      sq.isEnabled = function () { return false; };
      sq.mount = no; sq.pay = no; sq.achTokenize = no; sq.verifyStore = no;
      sq.probeWallets = function () { return Promise.resolve([]); };
      sq.prepareAch = function () { return Promise.resolve(false); };
      sq.showWallet = no;
      return sq;
    });
    guard('JDF_APP', function (app) { app.demo = true; return app; });   // the member app's "add a card" shows its stand-in, never Square

    /* ---- the page ---- */
    var css = '.jdf-sample-bar{position:fixed;left:0;right:0;top:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;gap:10px 16px;flex-wrap:wrap;padding:8px 16px;' +
      'background:#fbbf24;background-image:repeating-linear-gradient(135deg,rgba(255,255,255,.18) 0 12px,transparent 12px 24px);color:#1c1300;font:600 14px/1.35 Inter,system-ui,-apple-system,Segoe UI,sans-serif;box-shadow:0 1px 0 rgba(0,0,0,.18)}' +
      '.jdf-sample-bar b{font-weight:800;letter-spacing:.02em;text-transform:uppercase;font-size:12px;background:#1c1300;color:#fbbf24;border-radius:4px;padding:3px 7px;margin-right:2px}' +
      '.jdf-sample-bar span{text-align:center}.jdf-sample-bar a,.jdf-sample-bar button{font:inherit;font-weight:700;color:#1c1300;background:#fff7e0;border:1px solid rgba(28,19,0,.35);border-radius:999px;padding:4px 12px;cursor:pointer;text-decoration:none;white-space:nowrap}' +
      '.jdf-sample-bar a:hover,.jdf-sample-bar button:hover{background:#fff}.jdf-sample-bar .jdf-sample-acts{display:flex;gap:8px}' +
      'html.is-sample body{padding-top:var(--sample-h,44px)!important}' +
      'html.is-sample .site-header,html.is-sample .g-top,html.is-sample .m-gate-bar,html.is-sample .m-bar,html.is-sample .side{top:var(--sample-h,44px)!important}' +
      '@media (min-width:861px){html.is-sample .side{height:calc(100dvh - var(--sample-h,44px))!important}}' +
      '.jdf-sample-toast{position:fixed;left:50%;top:calc(var(--sample-h,44px) + 12px);z-index:2147483001;transform:translate(-50%,-12px);opacity:0;pointer-events:none;max-width:calc(100vw - 32px);background:#1c1300;color:#fff7e0;font:600 14px/1.4 Inter,system-ui,sans-serif;padding:10px 16px;border-radius:10px;box-shadow:0 8px 24px rgba(0,0,0,.25);transition:opacity .2s,transform .2s}' +
      '.jdf-sample-toast.is-on{opacity:1;transform:translate(-50%,0)}' +
      '.jdf-sample-off{display:block;width:100%;margin-top:4px;padding:16px;border:2px dashed #b45309;border-radius:10px;background:#fffbeb;color:#7c2d12;font:700 16px/1.3 Inter,system-ui,sans-serif;text-align:center;cursor:not-allowed}' +
      'html.is-sample #give-submit{display:none!important}' +
      '.jdf-sample-logins{margin:0 0 16px;padding:12px 14px;border-radius:10px;background:#fffbeb;border:1px solid #f59e0b;color:#1c1300;font-size:14px;line-height:1.45}' +
      '.jdf-sample-logins p{margin:0 0 8px}.jdf-sample-logins button{font:inherit;font-weight:700;margin:0 8px 6px 0;padding:6px 12px;border-radius:999px;border:1px solid #b45309;background:#fff;color:#7c2d12;cursor:pointer}' +
      '@media print{html.is-sample body{padding-top:0!important}.jdf-sample-bar{position:static;box-shadow:none}.jdf-sample-bar .jdf-sample-acts,.jdf-sample-toast{display:none}}';
    var root = doc.documentElement;
    root.classList.add('is-sample');
    var style = doc.createElement('style'); style.textContent = css; (doc.head || root).appendChild(style);
    var robots = doc.createElement('meta'); robots.name = 'robots'; robots.content = 'noindex, nofollow'; (doc.head || root).appendChild(robots);

    function ready() {
      var bar = doc.createElement('div');
      bar.className = 'jdf-sample-bar'; bar.setAttribute('role', 'region'); bar.setAttribute('aria-label', 'Sample mode');
      bar.innerHTML = '<span><b>Sample</b> Sample data. Nothing here is real. Giving is turned off.</span><span class="jdf-sample-acts"><a href="sample.html">Sample hub</a><button type="button">Exit sample mode</button></span>';
      doc.body.insertBefore(bar, doc.body.firstChild);
      bar.querySelector('button').addEventListener('click', function () { win.JDFSample.exit(); });
      if (/\/sample(\.html)?$/.test(loc.pathname)) bar.querySelector('a').hidden = true;
      var fit = function () { root.style.setProperty('--sample-h', bar.offsetHeight + 'px'); };
      fit(); win.addEventListener('resize', fit);

      // The donate form: every step works, but the last button cannot give.
      var form = doc.getElementById('give'), real = doc.getElementById('give-submit');
      if (form && real) {
        var off = doc.createElement('button');
        off.type = 'button'; off.className = 'jdf-sample-off'; off.disabled = true; off.textContent = 'Giving is turned off in sample mode';
        real.parentNode.insertBefore(off, real.nextSibling);
        doc.addEventListener('submit', function (e) {
          if (e.target !== form) return;
          var pane = form.querySelector('.x-pane.is-on');
          if (pane && Number(pane.getAttribute('data-pane')) >= 3) { e.preventDefault(); e.stopImmediatePropagation(); toast('Sample mode: giving is turned off. Nothing was charged.'); }
        }, true);
      }

      // The member sign-in: the two sample logins, one tap to fill.
      var signin = doc.getElementById('p-signin');
      if (signin) {
        var box = doc.createElement('div');
        box.className = 'jdf-sample-logins';
        box.innerHTML = '<p><b>Sample mode.</b> Sign in with a sample login (password: <code>sample</code>):</p><button type="button" data-who="ambassador">Dana Cohen, ambassador</button><button type="button" data-who="staff">Sam Sample, staff</button>';
        signin.insertBefore(box, signin.firstChild);
        box.addEventListener('click', function (e) {
          var who = e.target && e.target.getAttribute && e.target.getAttribute('data-who');
          if (!who) return;
          signin.elements.email.value = LOGINS[who].email; signin.elements.password.value = LOGINS[who].password;
          signin.elements.password.focus();
        });
      }
    }
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', ready); else ready();
    win.JDFSample.toast = toast;
    win.JDFSample.account = account;
    return true;
  }

  return { install: install, makeShim: makeShim, localPhotos: localPhotos, makeClient: makeClient, flagFrom: flagFrom, canon: canon, keyOf: keyOf, shiftTimes: shiftTimes, campaignNow: campaignNow, LOGINS: LOGINS, DAYS_LEFT: DAYS_LEFT };
});
