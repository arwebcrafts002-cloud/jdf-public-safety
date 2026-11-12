/* ============================================================
   JDF PUBLIC SAFETY: CLASS AND EVENT CALENDAR (shared component)
   Used by the member app (account.html#classes, js/portal.js) and the
   staff app (admin.html#classes, js/admin-classes.js). No library.

   - Month, week and list (agenda) views; Today, previous, next.
   - Filters: who it is for (audience) and type (category); staff also
     filter by status. Remembered per viewer in localStorage.
   - Event chips colored by category. Click opens a details dialog
     (member) or the session editor (staff, through onOpen).
   - Members: "Add to my calendar" (.ics made here, in the browser) and
     a Google Calendar link. The address goes in only when the database
     returned it for a CONFIRMED seat inside the reveal window; this file
     never asks for an address, it only uses what it is given.
   - Members: "Select several" then register for all of them at once
     (the page loops the existing register RPC; this file shows results).
   - Staff: drafts (dashed, "Draft") and sessions scheduled to post later
     (clock, "Posts Nov 20") look different; click an empty day to add.
   - Keyboard: every control is a button; arrow keys move between days in
     the month grid; Escape closes the dialog and focus returns.
   - Phones (container under 640 px): month becomes a dot grid with the
     chosen day's list below it; list view is the default.

   Times are shown in Los Angeles time, where the classes meet.
   The pure helpers at the top are exported for the offline tests
   (tests/w/calendar.test.mjs).
   ============================================================ */
(function (root) {
  'use strict';

  var TZ = 'America/Los_Angeles';
  var DAY = 86400000;
  var AUDIENCES = [['everyone', 'Everyone'], ['women', 'Women'], ['men', 'Men'], ['kids', 'Kids'], ['teens', 'Teens'], ['seniors', 'Seniors']];
  var CATEGORIES = [['self-defense', 'Self-defense'], ['situational-awareness', 'Situational awareness'], ['firearms-safety', 'Firearms safety'],
    ['martial-arts', 'Martial arts'], ['community-event', 'Community event'], ['other', 'Other']];
  var STATES = [['published', 'Published'], ['later', 'Scheduled to post'], ['draft', 'Draft'], ['cancelled', 'Cancelled']];
  var VIEWS = [['month', 'Month'], ['week', 'Week'], ['list', 'List']];
  var WEEKDAYS = [['Sun', 'Sunday'], ['Mon', 'Monday'], ['Tue', 'Tuesday'], ['Wed', 'Wednesday'], ['Thu', 'Thursday'], ['Fri', 'Friday'], ['Sat', 'Saturday']];
  var keys = function (list) { return list.map(function (x) { return x[0]; }); };
  var labels = function (list) { var o = {}; list.forEach(function (x) { o[x[0]] = x[1]; }); return o; };
  var AUD_KEYS = keys(AUDIENCES), CAT_KEYS = keys(CATEGORIES), STATE_KEYS = keys(STATES), VIEW_KEYS = keys(VIEWS);
  var AUD_LABEL = labels(AUDIENCES), CAT_LABEL = labels(CATEGORIES), STATE_LABEL = labels(STATES), VIEW_LABEL = labels(VIEWS);

  /* ---------------- pure helpers ---------------- */
  var esc = function (v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var pad = function (n) { return String(n).padStart(2, '0'); };

  // Wall-clock date and minutes since midnight in Los Angeles for an instant.
  var partsFmt = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  function laParts(t) {
    var o = {};
    partsFmt.formatToParts(new Date(t)).forEach(function (p) { o[p.type] = p.value; });
    return { ymd: o.year + '-' + o.month + '-' + o.day, min: (Number(o.hour) % 24) * 60 + Number(o.minute) };
  }
  var ymdOf = function (t) { return laParts(t).ymd; };
  var todayYmd = function (now) { return ymdOf(now || new Date()); };

  // Calendar arithmetic on 'YYYY-MM-DD' strings (pure date math, no time zone involved).
  function ymdDate(ymd) { var p = String(ymd).split('-'); return new Date(Date.UTC(+p[0], +p[1] - 1, +p[2], 12)); }
  function dateYmd(d) { return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()); }
  function addDays(ymd, n) { var d = ymdDate(ymd); d.setUTCDate(d.getUTCDate() + n); return dateYmd(d); }
  function dowOf(ymd) { return ymdDate(ymd).getUTCDay(); }
  function startOfWeek(ymd) { return addDays(ymd, -dowOf(ymd)); }
  function monthStart(ymd) { return String(ymd).slice(0, 7) + '-01'; }
  function addMonths(ymd, n) { var d = ymdDate(monthStart(ymd)); d.setUTCMonth(d.getUTCMonth() + n); return dateYmd(d); }
  function daysInMonth(ymd) { var d = ymdDate(monthStart(ymd)); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate(); }
  // The same day of the month, n months on (31 Jan + 1 month = 28 or 29 Feb).
  function shiftMonthKeepDay(ymd, n) { var m = addMonths(ymd, n); return m.slice(0, 8) + pad(Math.min(+ymd.slice(8, 10), daysInMonth(m))); }
  // Weeks (Sunday first) that cover the month: 4 to 6 rows of 7 days.
  function monthWeeks(ymd) {
    var first = monthStart(ymd), last = addDays(addMonths(first, 1), -1), d = startOfWeek(first), out = [];
    while (d <= last) { var w = []; for (var i = 0; i < 7; i++) { w.push(d); d = addDays(d, 1); } out.push(w); }
    return out;
  }

  var fmtYmd = function (ymd, o) { return ymdDate(ymd).toLocaleDateString('en-US', Object.assign({ timeZone: 'UTC' }, o)); };
  var longDay = function (ymd) { return fmtYmd(ymd, { weekday: 'long', month: 'long', day: 'numeric' }); };
  var monthTitle = function (ymd) { return fmtYmd(ymd, { month: 'long', year: 'numeric' }); };
  function weekTitle(ymd) {
    var a = startOfWeek(ymd), b = addDays(a, 6), sameMonth = a.slice(0, 7) === b.slice(0, 7), sameYear = a.slice(0, 4) === b.slice(0, 4);
    return fmtYmd(a, { month: 'short', day: 'numeric' }) + ' to ' + (sameMonth ? Number(b.slice(8)) : fmtYmd(b, { month: 'short', day: 'numeric' })) +
      ', ' + (sameYear ? b.slice(0, 4) : a.slice(0, 4) + ' to ' + b.slice(0, 4));
  }
  var timeText = function (t) { return new Date(t).toLocaleTimeString('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }).replace(/\u202f|\u00a0/g, ' '); };
  function timeShort(t) {
    var m = laParts(t).min, h = Math.floor(m / 60), mi = m % 60;
    return (h % 12 || 12) + (mi ? ':' + pad(mi) : '') + (h < 12 ? 'am' : 'pm');
  }
  var shortDate = function (t) { return new Date(t).toLocaleDateString('en-US', { timeZone: TZ, month: 'short', day: 'numeric' }); };
  var stampText = function (t) { return new Date(t).toLocaleString('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).replace(/\u202f|\u00a0/g, ' '); };
  function lengthText(min) {
    if (!(min > 0)) return '';
    var h = Math.floor(min / 60), m = min % 60;
    return [h ? h + (h === 1 ? ' hour' : ' hours') : '', m ? m + (m === 1 ? ' minute' : ' minutes') : ''].filter(Boolean).join(' ');
  }
  var money = function (c) { c = Number(c) || 0; return '$' + (c / 100).toFixed(c % 100 ? 2 : 0); };

  // A session saved before the calendar columns existed: read who it is for and what it is from its class type.
  function audienceFrom(name, audience) {
    var a = String(audience || '').trim().toLowerCase();
    if (AUD_KEYS.indexOf(a) >= 0) return a;
    var hay = String(name || '').toLowerCase() + ' ' + a;
    var hits = ['women', 'men', 'kids', 'teens', 'seniors'].filter(function (k) { return new RegExp('\\b' + k.replace(/s$/, '') + 's?\\b').test(hay); });
    return hits.length === 1 ? hits[0] : 'everyone';
  }
  function categoryFrom(name) {
    var n = String(name || '').toLowerCase();
    if (/self[- ]?defen[cs]e/.test(n)) return 'self-defense';
    if (/awareness/.test(n)) return 'situational-awareness';
    if (/firearm/.test(n)) return 'firearms-safety';
    if (/martial/.test(n)) return 'martial-arts';
    if (/community|event|open house|meeting/.test(n)) return 'community-event';
    return 'other';
  }

  // One shape for every event the calendar draws.
  function norm(e) {
    var start = e.start, sMs = Date.parse(start), eMs = e.end ? Date.parse(e.end) : NaN;
    if (!(eMs > sMs)) eMs = sMs + 60 * 60000;
    var p = laParts(sMs), cap = e.capacity == null ? null : Number(e.capacity), taken = Number(e.taken) || 0;
    return {
      id: String(e.id), title: e.title || 'Training session', trackName: e.trackName || '', start: start, end: e.end || null, startMs: sMs, endMs: eMs,
      day: p.ymd, startMin: p.min,
      audience: AUD_KEYS.indexOf(e.audience) >= 0 ? e.audience : 'everyone', category: CAT_KEYS.indexOf(e.category) >= 0 ? e.category : 'other',
      status: e.status || 'scheduled', publishAt: e.publishAt || null,
      capacity: cap, taken: taken, waitlist: Number(e.waitlist) || 0, seatsLeft: cap == null ? null : Math.max(0, cap - taken),
      priceCents: e.priceCents == null ? null : Number(e.priceCents), area: e.area || '', mine: e.mine || null, place: e.place || null, revealAt: e.revealAt || null,
      src: e.src || null,
    };
  }

  // 'cancelled', 'draft', 'later' (scheduled, publish time still ahead) or 'published'.
  function stateOf(ev, now) {
    if (ev.status === 'cancelled') return 'cancelled';
    if (ev.status === 'draft') return 'draft';
    if (ev.publishAt && Date.parse(ev.publishAt) > (now || new Date()).getTime()) return 'later';
    return 'published';
  }
  function matches(ev, hidden, mode, now) {
    hidden = hidden || {};
    if ((hidden.audience || {})[ev.audience] || (hidden.category || {})[ev.category]) return false;
    return mode !== 'staff' || !(hidden.state || {})[stateOf(ev, now)];
  }

  // The address for a calendar file or link: only what the database returned, only for a confirmed seat, only
  // inside the reveal window (and not after the class). Anything else gets no address.
  function placeFor(ev, now) {
    var p = ev && ev.place;
    if (!p || ev.mine !== 'confirmed' || ev.status !== 'scheduled') return '';
    var t = (now || new Date()).getTime();
    if (!ev.revealAt || t < Date.parse(ev.revealAt) || t >= ev.startMs + DAY) return '';
    return [p.venue, p.address].filter(function (x) { return x && String(x).trim(); }).join(', ');
  }
  function eventText(ev, now, url) {
    var place = placeFor(ev, now);
    return [CAT_LABEL[ev.category] + ' with JDF Public Safety. For: ' + AUD_LABEL[ev.audience] + '.',
      place ? (ev.place.arrival_notes ? 'Arrival: ' + ev.place.arrival_notes + '\n' : '') + 'Please do not share or post this location.'
        : 'The location is shared only with confirmed seats, shortly before class, in your JDF account and in your reminder email.',
      url ? 'Details: ' + url : ''].filter(Boolean).join('\n');
  }

  // RFC 5545 text: escape, then fold lines at 75 octets.
  var icsText = function (s) { return String(s == null ? '' : s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n'); };
  function icsFold(line) {
    var out = '', n = 0;
    Array.from(line).forEach(function (ch) {
      var cp = ch.codePointAt(0), b = cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
      if (n + b > 75) { out += '\r\n '; n = 1; }
      out += ch; n += b;
    });
    return out;
  }
  var icsStamp = function (t) { return new Date(t).toISOString().replace(/\.\d{3}/, '').replace(/[-:]/g, ''); };
  function toICS(ev, o) {
    o = o || {};
    var now = o.now || new Date(), place = placeFor(ev, now);
    var lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//JDF Public Safety//Class calendar//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'BEGIN:VEVENT',
      'UID:' + icsText(ev.id) + '@lajdf.com', 'DTSTAMP:' + icsStamp(now), 'DTSTART:' + icsStamp(ev.startMs), 'DTEND:' + icsStamp(ev.endMs),
      'SUMMARY:' + icsText(ev.title), 'DESCRIPTION:' + icsText(eventText(ev, now, o.url))];
    if (place) lines.push('LOCATION:' + icsText(place));
    if (o.url) lines.push('URL:' + o.url);
    lines.push('END:VEVENT', 'END:VCALENDAR');
    return lines.map(icsFold).join('\r\n') + '\r\n';
  }
  function googleUrl(ev, o) {
    o = o || {};
    var now = o.now || new Date(), place = placeFor(ev, now), enc = encodeURIComponent;
    return 'https://calendar.google.com/calendar/render?action=TEMPLATE&text=' + enc(ev.title) + '&dates=' + icsStamp(ev.startMs) + '/' + icsStamp(ev.endMs) +
      '&ctz=' + enc(TZ) + '&details=' + enc(eventText(ev, now, o.url)) + (place ? '&location=' + enc(place) : '');
  }
  function icsName(ev) { return 'jdf-' + ev.day + '-' + String(ev.title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) + '.ics'; }

  // A row the member app read from training_sessions, with what else it knows about it.
  function fromMember(s, x) {
    x = x || {};
    var t = s.training_tracks || {};
    return norm({
      id: s.id, title: s.title || t.name || 'Training session', trackName: t.name || '', start: s.starts_at, end: s.ends_at,
      audience: s.audience || audienceFrom(t.name, t.audience), category: s.category || categoryFrom(t.name),
      status: s.status || 'scheduled', publishAt: s.publish_at || null, capacity: s.capacity, taken: x.taken || 0,
      priceCents: s.price_cents, area: s.area, mine: x.reg ? x.reg.status : null, place: x.loc || null, revealAt: s.reveal_at || null, src: s,
    });
  }
  // A session as /api/admin-tools describes it to staff (sessionView).
  function fromStaff(v) {
    return norm({
      id: v.id, title: v.name || v.title, trackName: v.track_name, start: v.starts_at, end: v.ends_at,
      audience: v.audience_key || audienceFrom(v.track_name, v.audience), category: v.category || categoryFrom(v.track_name),
      status: v.status, publishAt: v.publish_at || null, capacity: v.capacity, taken: v.confirmed, waitlist: v.waitlist, priceCents: v.price_cents, area: v.area, src: v,
    });
  }

  // Overlapping events in one day share the width: { ev, col, n } for each.
  function layoutDay(list) {
    var out = [], cluster = [], ends = [], clusterEnd = -1;
    function flush() { cluster.forEach(function (x) { x.n = ends.length; }); out = out.concat(cluster); cluster = []; ends = []; }
    list.slice().sort(function (a, b) { return a.startMs - b.startMs; }).forEach(function (ev) {
      var s = ev.startMin, e = Math.min(24 * 60, s + Math.max(15, Math.round((ev.endMs - ev.startMs) / 60000)));
      if (cluster.length && s >= clusterEnd) { flush(); clusterEnd = -1; }
      var c = 0;
      while (c < ends.length && ends[c] > s) c++;
      ends[c] = e; cluster.push({ ev: ev, col: c }); clusterEnd = Math.max(clusterEnd, e);
    });
    flush();
    return out;
  }

  /* ---------------- remembered filters (per viewer, per device) ---------------- */
  function prefsKey(mode, viewer) { return 'jdf.calendar.v1.' + mode + '.' + String(viewer || 'anon').replace(/[^\w.@-]/g, '').slice(0, 80); }
  function safeStorage() { try { return root && root.localStorage ? root.localStorage : null; } catch (e) { return null; } }
  function loadPrefs(storage, key, mode) {
    var out = { hidden: { audience: {}, category: {}, state: mode === 'staff' ? { cancelled: true } : {} }, view: null };
    try {
      var raw = storage ? storage.getItem(key) : null, j = raw ? JSON.parse(raw) : null;
      if (j && j.hidden) {
        var pick = function (list, allowed) { var o = {}; (Array.isArray(list) ? list : []).forEach(function (k) { if (allowed.indexOf(k) >= 0) o[k] = true; }); return o; };
        out.hidden = { audience: pick(j.hidden.audience, AUD_KEYS), category: pick(j.hidden.category, CAT_KEYS), state: mode === 'staff' ? pick(j.hidden.state, STATE_KEYS) : {} };
      }
      if (j && VIEW_KEYS.indexOf(j.view) >= 0) out.view = j.view;
    } catch (e) { /* storage blocked or bad JSON: start from the defaults */ }
    return out;
  }
  function savePrefs(storage, key, prefs) {
    try {
      var on = function (o) { return Object.keys(o || {}).filter(function (k) { return o[k]; }); };
      if (storage) storage.setItem(key, JSON.stringify({ v: 1, view: prefs.view || null, hidden: { audience: on(prefs.hidden.audience), category: on(prefs.hidden.category), state: on(prefs.hidden.state) } }));
    } catch (e) { /* storage full or blocked: the filters still work for this visit */ }
  }

  /* ---------------- the component ---------------- */
  var instances = 0;

  function create(el, o) {
    o = o || {};
    var mode = o.mode === 'staff' ? 'staff' : 'member', staff = mode === 'staff';
    var doc = el.ownerDocument;
    var now = function () { return o.now ? o.now() : new Date(); };
    var store = o.storage !== undefined ? o.storage : safeStorage();
    var pkey = prefsKey(mode, o.viewer), prefs = loadPrefs(store, pkey, mode);
    var uid = 'jcal' + (++instances), H = o.headingLevel === 3 ? 'h3' : 'h2', SUB = H === 'h2' ? 'h3' : 'h4';
    var extList = (o.listEls || []).filter(Boolean);
    var url = o.url || (root && root.location ? root.location.origin + '/account.html#classes' : '');
    var HOUR_PX = 46;
    var st = {
      view: prefs.view, anchor: todayYmd(now()), selected: null, focusDay: null, events: [], byId: {}, hidden: prefs.hidden,
      selecting: false, picked: {}, busy: false, results: null, narrow: false, wide: true, filtersOpen: false,
      seq: 0, loading: false, failed: false, openId: null, lastFocus: null, rangeKey: '',
    };

    el.classList.add('jcal');
    el.setAttribute('data-mode', mode);
    el.innerHTML =
      '<div class="jcal-bar">' +
        '<div class="jcal-nav">' +
          '<button type="button" class="jcal-btn" data-cal="today">Today</button>' +
          '<span class="jcal-arrows">' +
            '<button type="button" class="jcal-icon" data-cal="prev"><span class="jcal-chev is-l" aria-hidden="true"></span><span class="jcal-sr" data-sr="prev">Previous month</span></button>' +
            '<button type="button" class="jcal-icon" data-cal="next"><span class="jcal-chev is-r" aria-hidden="true"></span><span class="jcal-sr" data-sr="next">Next month</span></button>' +
          '</span>' +
          '<' + H + ' class="jcal-title" id="' + uid + '-t" aria-live="polite"></' + H + '>' +
        '</div>' +
        '<div class="jcal-tools">' +
          (!staff && o.registerMany ? '<button type="button" class="jcal-btn" data-cal="select" aria-pressed="false">Select several</button>' : '') +
          '<button type="button" class="jcal-btn jcal-ftoggle" data-cal="filters" aria-expanded="false" aria-controls="' + uid + '-f">Filters<span class="jcal-fcount"></span></button>' +
          '<div class="jcal-seg" role="group" aria-label="Calendar view">' +
            VIEWS.map(function (v) { return '<button type="button" data-view="' + v[0] + '" aria-pressed="false">' + v[1] + '</button>'; }).join('') +
          '</div>' +
        '</div>' +
      '</div>' +
      '<p class="jcal-hint" role="status" aria-live="polite"></p>' +
      '<div class="jcal-body">' +
        '<div class="jcal-side" id="' + uid + '-f" role="group" aria-label="Filters">' + filtersHtml() + '</div>' +
        '<div class="jcal-main"></div>' +
      '</div>' +
      '<div class="jcal-selbar" hidden></div>' +
      '<div class="jcal-results" role="status" aria-live="polite" hidden></div>' +
      '<dialog class="jcal-dialog" aria-labelledby="' + uid + '-dt"></dialog>';

    var q = function (s) { return el.querySelector(s); };
    var titleEl = q('.jcal-title'), main = q('.jcal-main'), side = q('.jcal-side'), body = q('.jcal-body'), hint = q('.jcal-hint');
    var selbar = q('.jcal-selbar'), results = q('.jcal-results'), dialog = q('.jcal-dialog');

    function filtersHtml() {
      var box = function (group, list, swatch) {
        return list.map(function (x) {
          var off = (st.hidden[group] || {})[x[0]];
          return '<label class="jcal-check' + (swatch ? ' cat-' + x[0] : '') + '"><input type="checkbox" data-filter="' + group + '" value="' + x[0] + '"' + (off ? '' : ' checked') + '>' +
            (swatch ? '<i class="jcal-sw" aria-hidden="true"></i>' : '') + '<span>' + esc(x[1]) + '</span></label>';
        }).join('');
      };
      return '<fieldset><legend>Who it is for</legend>' + box('audience', AUDIENCES) + '</fieldset>' +
        '<fieldset><legend>Type</legend>' + box('category', CATEGORIES, true) + '</fieldset>' +
        (staff ? '<fieldset><legend>Status</legend>' + box('state', STATES) + '</fieldset>' : '') +
        '<button type="button" class="jcal-link" data-cal="showall">Show everything</button>';
    }

    /* ---------- state ---------- */
    var view = function () { return st.view || (st.narrow ? 'list' : 'month'); };
    var visible = function () { var n = now(); return st.events.filter(function (ev) { return matches(ev, st.hidden, mode, n); }); };
    // Boxes the viewer unticked (staff start with Cancelled unticked; that default is not counted).
    var hiddenCount = function () { return ['audience', 'category', 'state'].reduce(function (s, g) { return s + Object.keys(st.hidden[g] || {}).filter(function (k) { return st.hidden[g][k] && !(staff && g === 'state' && k === 'cancelled'); }).length; }, 0); };
    function byDay(list) { var o = {}; list.forEach(function (ev) { (o[ev.day] = o[ev.day] || []).push(ev); }); return o; }
    var countText = function (n) { return n ? n + (n === 1 ? ' event' : ' events') : 'nothing scheduled'; };
    var selectable = function (ev) { return !staff && !ev.mine && ev.status === 'scheduled' && ev.startMs > now().getTime(); };
    function remember() { prefs.view = st.view; prefs.hidden = st.hidden; savePrefs(store, pkey, prefs); }

    function range() {
      var v = view();
      if (v === 'month') { var w = monthWeeks(st.anchor); return { from: w[0][0], to: w[w.length - 1][6] }; }
      if (v === 'week') { var a = startOfWeek(st.anchor); return { from: a, to: addDays(a, 6) }; }
      return { from: st.anchor, to: addDays(st.anchor, 62) };
    }
    // Staff: fetch what the current view shows. Members get every published session at once (setEvents).
    function reload() {
      if (!o.load) return Promise.resolve();
      if (view() === 'list' && extList.length) { st.rangeKey = ''; return Promise.resolve(); }   // fetch again on the way back
      var r = range(), mine = ++st.seq;
      st.rangeKey = r.from + '/' + r.to; st.loading = true; st.failed = false; drawHint();
      return Promise.resolve().then(function () { return o.load(r); }).then(function (list) {
        if (mine !== st.seq) return;
        st.loading = false; setEvents(list || []);
      }, function () {
        if (mine !== st.seq) return;
        st.loading = false; st.failed = true; render();
      });
    }
    function rangeChanged() { if (!o.load) return; var r = range(); if (r.from + '/' + r.to !== st.rangeKey) reload(); }

    function setEvents(list) {
      st.events = (list || []).map(function (e) { return e && e.startMs != null && e.day ? e : norm(e); })
        .filter(function (e) { return !isNaN(e.startMs); }).sort(function (a, b) { return a.startMs - b.startMs || (a.title < b.title ? -1 : 1); });
      st.byId = {};
      st.events.forEach(function (e) { st.byId[e.id] = e; });
      Object.keys(st.picked).forEach(function (id) { if (!st.byId[id] || !selectable(st.byId[id])) delete st.picked[id]; });
      render();
      if (st.openId) {
        if (st.byId[st.openId]) drawDialog(st.byId[st.openId], true);
        else if (dialog.open) dialog.close();
      }
    }

    /* ---------- drawing ---------- */
    // compact: the week grid's narrow columns get the clock and the date only ('Nov 20'); the label says the rest.
    function tagHtml(ev, s, compact) {
      if (!staff) return ev.mine === 'confirmed' ? '<span class="jcal-tag">Your seat</span>' : ev.mine === 'waitlist' ? '<span class="jcal-tag">Waitlist</span>' : ev.seatsLeft === 0 ? '<span class="jcal-tag">Full</span>' : '';
      if (s === 'draft') return '<span class="jcal-tag">Draft</span>';
      if (s === 'later') return '<span class="jcal-tag"><i class="jcal-clock" aria-hidden="true"></i>' + (compact ? '' : 'Posts ') + esc(shortDate(ev.publishAt)) + '</span>';
      if (s === 'cancelled') return '<span class="jcal-tag">Cancelled</span>';
      return '';
    }
    function evLabel(ev, s) {
      var bits = [timeText(ev.start), ev.title, CAT_LABEL[ev.category], 'for ' + AUD_LABEL[ev.audience].toLowerCase()];
      if (staff) {
        if (s === 'draft') bits.unshift('Draft');
        if (s === 'later') bits.unshift('Scheduled to post ' + stampText(ev.publishAt));
        if (s === 'cancelled') bits.unshift('Cancelled');
        if (ev.capacity != null) bits.push(ev.taken + ' of ' + ev.capacity + ' seats taken');
      } else {
        if (ev.mine === 'confirmed') bits.push('your seat is confirmed');
        else if (ev.mine === 'waitlist') bits.push('you are on the waitlist');
        else if (ev.seatsLeft === 0) bits.push('full');
        else if (ev.seatsLeft != null) bits.push(ev.seatsLeft + ' seats open');
      }
      return bits.join(', ');
    }
    function evClass(base, ev, s) {
      return base + ' cat-' + ev.category + ' is-' + s + (ev.mine === 'confirmed' ? ' is-mine' : ev.mine === 'waitlist' ? ' is-wait' : '') +
        (!staff && !ev.mine && ev.seatsLeft === 0 ? ' is-full' : '') + (ev.endMs <= now().getTime() ? ' is-past' : '') + (st.picked[ev.id] ? ' is-picked' : '');
    }
    var pressed = function (ev) { return st.selecting && selectable(ev) ? ' aria-pressed="' + (st.picked[ev.id] ? 'true' : 'false') + '"' : ''; };

    function chipHtml(ev) {
      var s = stateOf(ev, now());
      return '<li><button type="button" class="' + evClass('jcal-chip', ev, s) + '" data-ev="' + esc(ev.id) + '" data-fk="chip:' + esc(ev.id) + '"' + pressed(ev) +
        ' aria-label="' + esc(evLabel(ev, s)) + '"><span class="jcal-chip-t">' + esc(timeShort(ev.start)) + '</span> <span class="jcal-chip-n">' + esc(ev.title) + '</span>' + (staff ? tagHtml(ev, s) : '') + '</button></li>';
    }
    function rowHtml(ev, where) {
      var s = stateOf(ev, now()), meta = [CAT_LABEL[ev.category], AUD_LABEL[ev.audience]];
      if (staff && ev.capacity != null) meta.push(ev.taken + ' of ' + ev.capacity + ' seats taken' + (ev.waitlist ? ', ' + ev.waitlist + ' waiting' : ''));
      else if (!staff && ev.seatsLeft != null && !ev.mine) meta.push(ev.seatsLeft ? ev.seatsLeft + ' of ' + ev.capacity + ' seats open' : 'Full, waitlist open');
      return '<li><button type="button" class="' + evClass('jcal-row', ev, s) + '" data-ev="' + esc(ev.id) + '" data-fk="' + where + ':' + esc(ev.id) + '"' + pressed(ev) + '>' +
        '<span class="jcal-row-time">' + esc(timeText(ev.start)) + '<small> to ' + esc(timeText(ev.endMs)) + '</small></span>' +
        '<span class="jcal-row-main"><b>' + esc(ev.title) + '</b><span class="jcal-row-meta">' + esc(meta.join(' · ')) + '</span></span>' +
        '<span class="jcal-row-state">' + tagHtml(ev, s) + '</span></button></li>';
    }
    function rowsHtml(list, where, empty) { return list.length ? '<ul class="jcal-rows">' + list.map(function (ev) { return rowHtml(ev, where); }).join('') + '</ul>' : '<p class="jcal-empty">' + esc(empty) + '</p>'; }

    // The day whose list shows under the month grid (always on phones, after a click on wider screens).
    function activeDay(days) {
      var m = st.anchor.slice(0, 7), today = todayYmd(now());
      if (st.selected && st.selected.slice(0, 7) === m) return st.selected;
      if (!st.narrow) return null;
      if (today.slice(0, 7) === m) return today;
      var first = Object.keys(days).filter(function (d) { return d.slice(0, 7) === m; }).sort()[0];
      return first || monthStart(st.anchor);
    }
    function emptyNote(list, period) {
      if (list.length || st.loading) return '';
      var after = st.events.filter(function (ev) { return ev.day > period.to && matches(ev, st.hidden, mode, now()); })[0];
      var off = hiddenCount() && st.events.some(function (ev) { return ev.day >= period.from && ev.day <= period.to; });
      return '<p class="jcal-note">' + (off ? 'Everything in this ' + (view() === 'week' ? 'week' : 'month') + ' is hidden by your filters. <button type="button" class="jcal-link" data-cal="showall">Show everything</button>'
        : 'Nothing scheduled in this ' + (view() === 'week' ? 'week' : 'month') + '.' + (after ? ' Next: ' + esc(after.title) + ', ' + esc(fmtYmd(after.day, { weekday: 'short', month: 'short', day: 'numeric' })) + '. <button type="button" class="jcal-link" data-jump="' + after.day + '">Go to ' + esc(fmtYmd(after.day, { month: 'long' })) + '</button>' : '')) + '</p>';
    }

    function monthHtml() {
      var weeks = monthWeeks(st.anchor), m = st.anchor.slice(0, 7), today = todayYmd(now()), list = visible(), days = byDay(list);
      var act = activeDay(days), focusDay = st.focusDay && st.focusDay.slice(0, 7) === m ? st.focusDay : (act || (today.slice(0, 7) === m ? today : monthStart(st.anchor)));
      var inMonth = list.filter(function (ev) { return ev.day.slice(0, 7) === m; });
      var html = '<table class="jcal-month"><caption class="jcal-sr">' + esc(monthTitle(st.anchor)) + '</caption><thead><tr>' +
        WEEKDAYS.map(function (d) { return '<th scope="col" abbr="' + d[1] + '"><span class="jcal-wd">' + d[0] + '</span><span class="jcal-wd1" aria-hidden="true">' + d[0].charAt(0) + '</span></th>'; }).join('') +
        '</tr></thead><tbody>' + weeks.map(function (w) {
          return '<tr>' + w.map(function (d) {
            var evs = days[d] || [], out = d.slice(0, 7) !== m, isToday = d === today, sel = d === act, past = d < today;
            var shown = evs.length > 3 ? evs.slice(0, 2) : evs;
            return '<td class="jcal-cell' + (out ? ' is-out' : '') + (isToday ? ' is-today' : '') + (sel ? ' is-sel' : '') + (past ? ' is-past' : '') + (evs.length ? ' has-ev' : '') + '" data-cell="' + d + '">' +
              '<div class="jcal-cell-top"><button type="button" class="jcal-dnum" data-day="' + d + '" data-fk="day:' + d + '" tabindex="' + (d === focusDay ? '0' : '-1') + '" aria-pressed="' + (sel ? 'true' : 'false') + '"' +
                (isToday ? ' aria-current="date"' : '') + ' aria-label="' + esc(longDay(d) + (isToday ? ', today' : '') + ', ' + countText(evs.length)) + '">' + Number(d.slice(8)) + '</button>' +
                (staff && !past && o.onCreate ? '<button type="button" class="jcal-add" data-create="' + d + '" tabindex="-1" aria-label="' + esc('Add a session on ' + longDay(d)) + '"><span aria-hidden="true"></span></button>' : '') + '</div>' +
              (evs.length ? '<ul class="jcal-chips">' + shown.map(chipHtml).join('') +
                (evs.length > shown.length ? '<li><button type="button" class="jcal-more" data-day="' + d + '" data-fk="more:' + d + '">' + (evs.length - shown.length) + ' more</button></li>' : '') + '</ul>' +
                '<span class="jcal-dots" aria-hidden="true">' + evs.slice(0, 4).map(function (ev) { return '<i class="cat-' + ev.category + (ev.mine ? ' is-mine' : '') + '"></i>'; }).join('') + '</span>' : '') +
              '</td>';
          }).join('') + '</tr>';
        }).join('') + '</tbody></table>';
      html += emptyNote(inMonth, { from: weeks[0][0], to: weeks[weeks.length - 1][6] });
      if (act) html += dayListHtml(act, days[act] || []);
      return html;
    }
    function dayListHtml(d, list) {
      var canAdd = staff && o.onCreate && d >= todayYmd(now());
      return '<section class="jcal-daylist" aria-labelledby="' + uid + '-dl"><div class="jcal-daylist-h"><' + SUB + ' id="' + uid + '-dl" tabindex="-1">' + esc(longDay(d)) + '</' + SUB + '>' +
        (canAdd ? '<button type="button" class="jcal-btn small" data-create="' + d + '">Add a session on this day</button>' : '') + '</div>' +
        rowsHtml(list, 'row', staff ? 'Nothing on this day.' : 'No classes or events on this day.') + '</section>';
    }

    function weekHtml() {
      var a = startOfWeek(st.anchor), days7 = [0, 1, 2, 3, 4, 5, 6].map(function (i) { return addDays(a, i); }), today = todayYmd(now());
      var list = visible().filter(function (ev) { return ev.day >= days7[0] && ev.day <= days7[6]; }), days = byDay(list);
      var note = emptyNote(list, { from: days7[0], to: days7[6] });
      if (st.narrow) {
        return note + '<div class="jcal-weeklist">' + days7.map(function (d) {
          return '<section class="jcal-daylist' + (d === today ? ' is-today' : '') + '"><div class="jcal-daylist-h"><' + SUB + '>' + esc(longDay(d)) + '</' + SUB + '>' +
            (staff && o.onCreate && d >= today ? '<button type="button" class="jcal-btn small" data-create="' + d + '">Add</button>' : '') + '</div>' + rowsHtml(days[d] || [], 'row', 'Nothing scheduled.') + '</section>';
        }).join('') + '</div>';
      }
      var lo = 8, hi = 20;
      list.forEach(function (ev) { lo = Math.min(lo, Math.floor(ev.startMin / 60)); hi = Math.max(hi, Math.min(24, Math.ceil((ev.startMin + (ev.endMs - ev.startMs) / 60000) / 60))); });
      var hours = [];
      for (var h = lo; h < hi; h++) hours.push(h);
      return note + '<div class="jcal-week" data-lo="' + lo + '">' +
        '<div class="jcal-wk-head"><span></span>' + days7.map(function (d) {
          return '<div class="jcal-wk-dh' + (d === today ? ' is-today' : '') + '"><span>' + esc(fmtYmd(d, { weekday: 'short' })) + '</span><b' + (d === today ? ' aria-current="date"' : '') + '>' + Number(d.slice(8)) + '</b></div>';
        }).join('') + '</div>' +
        '<div class="jcal-wk-grid" style="height:' + ((hi - lo) * HOUR_PX) + 'px">' +
          '<div class="jcal-wk-hours" aria-hidden="true">' + hours.map(function (x) { return '<span style="top:' + ((x - lo) * HOUR_PX) + 'px">' + (x % 12 || 12) + (x < 12 ? ' am' : ' pm') + '</span>'; }).join('') + '</div>' +
          days7.map(function (d) {
            return '<div class="jcal-wk-col' + (d < today ? ' is-past' : '') + (d === today ? ' is-today' : '') + '" data-col="' + d + '" role="group" aria-label="' + esc(longDay(d) + ', ' + countText((days[d] || []).length)) + '">' +
              layoutDay(days[d] || []).map(function (x) {
                var ev = x.ev, s = stateOf(ev, now()), top = (ev.startMin - lo * 60) / 60 * HOUR_PX, dur = Math.max(20, (ev.endMs - ev.startMs) / 60000 / 60 * HOUR_PX - 2);
                return '<button type="button" class="' + evClass('jcal-wk-ev', ev, s) + (dur < 64 ? ' is-short' : '') + '" data-ev="' + esc(ev.id) + '" data-fk="wk:' + esc(ev.id) + '"' + pressed(ev) +
                  ' style="top:' + Math.round(top) + 'px;height:' + Math.round(dur) + 'px;left:calc(' + (x.col / x.n * 100) + '% + 2px);width:calc(' + (100 / x.n) + '% - 4px)" aria-label="' + esc(evLabel(ev, s)) + '">' +
                  '<span class="jcal-wk-top"><span class="jcal-chip-t">' + esc(timeShort(ev.start)) + '</span>' + tagHtml(ev, s, true) + '</span><span class="jcal-chip-n">' + esc(ev.title) + '</span></button>';
              }).join('') + '</div>';
          }).join('') +
        '</div></div>';
    }

    function listHtml() {
      var today = todayYmd(now()), from = staff ? st.anchor : today;
      var list = visible().filter(function (ev) { return ev.day >= from; }), days = byDay(list), order = Object.keys(days).sort();
      if (!list.length) {
        return '<p class="jcal-note">' + (st.loading ? 'Loading…' : st.events.some(function (ev) { return ev.day >= from; }) ? 'Everything coming up is hidden by your filters. <button type="button" class="jcal-link" data-cal="showall">Show everything</button>'
          : staff ? 'Nothing scheduled.' : 'No classes or events are scheduled yet. New dates appear here.') + '</p>';
      }
      return '<div class="jcal-agenda">' + order.map(function (d) {
        return '<section class="jcal-ag-day' + (d === today ? ' is-today' : '') + '"><' + SUB + ' class="jcal-ag-h"><span>' + esc(fmtYmd(d, { weekday: 'short' })) + '</span>' + esc(fmtYmd(d, { month: 'long', day: 'numeric' })) +
          (d === today ? ' <em>Today</em>' : '') + '</' + SUB + '>' + rowsHtml(days[d], 'row', '') + '</section>';
      }).join('') + '</div>';
    }

    function drawHint() {
      var text = st.failed ? 'The calendar could not be loaded. <button type="button" class="jcal-link" data-cal="retry">Try again</button>'
        : st.loading ? 'Loading the calendar…'
        : st.selecting ? 'Choose the classes you want, then press Register. Classes you already hold a seat in cannot be chosen.' : '';
      hint.innerHTML = text;
      hint.className = 'jcal-hint' + (st.failed ? ' is-bad' : '');
      hint.hidden = !text;
    }
    function drawSelbar() {
      var n = Object.keys(st.picked).length;
      selbar.hidden = !st.selecting;
      if (!st.selecting) { selbar.innerHTML = ''; return; }
      selbar.innerHTML = '<p><b>' + n + '</b> ' + (n === 1 ? 'class' : 'classes') + ' chosen</p><div>' +
        '<button type="button" class="jcal-btn primary" data-cal="register"' + (n && !st.busy ? '' : ' disabled') + '>' + (st.busy ? 'Registering…' : 'Register for ' + (n === 1 ? '1 class' : n + ' classes')) + '</button>' +
        '<button type="button" class="jcal-btn" data-cal="select"' + (st.busy ? ' disabled' : '') + '>Done</button></div>';
    }
    function drawResults() {
      var r = st.results;
      results.hidden = !r;
      if (!r) { results.innerHTML = ''; return; }
      var ok = r.filter(function (x) { return x.ok; }).length;
      results.innerHTML = '<div class="jcal-results-h"><' + SUB + ' tabindex="-1">' + (ok === r.length ? 'You are registered' : ok ? 'Some registrations went through' : 'No registrations went through') + '</' + SUB + '>' +
        '<button type="button" class="jcal-link" data-cal="results">Close</button></div><ul>' + r.map(function (x) {
          var ev = st.byId[x.id] || x.ev || { title: 'A class', day: '' };
          var what = !x.ok ? (x.text || 'Not registered.') : x.status === 'confirmed' ? 'Seat confirmed.' : x.status === 'waitlist' ? 'Full: you are on the waitlist.' : 'Registered.';
          return '<li class="' + (!x.ok ? 'is-bad' : x.status === 'waitlist' ? 'is-wait' : 'is-ok') + '"><b>' + esc(ev.title) + '</b>' + (ev.day ? ', ' + esc(fmtYmd(ev.day, { weekday: 'short', month: 'short', day: 'numeric' })) : '') + ': ' + esc(what) + '</li>';
        }).join('') + '</ul>' + (ok ? '<p>A confirmation email is on its way for each seat. A class location appears under My registrations shortly before class.</p>' : '');
    }

    function render() {
      var v = view(), fk = doc.activeElement && el.contains(doc.activeElement) && !dialog.contains(doc.activeElement) ? doc.activeElement.getAttribute('data-fk') : null;
      el.classList.toggle('is-narrow', st.narrow);
      el.classList.toggle('is-wide', st.wide);
      el.setAttribute('data-jcal-view', v);
      titleEl.textContent = v === 'month' ? monthTitle(st.anchor) : v === 'week' ? weekTitle(st.anchor) : staff && extList.length ? 'All sessions' : 'Coming up';
      var unit = v === 'week' ? 'week' : 'month';
      q('[data-sr="prev"]').textContent = 'Previous ' + unit;
      q('[data-sr="next"]').textContent = 'Next ' + unit;
      Array.prototype.forEach.call(el.querySelectorAll('.jcal-seg [data-view]'), function (b) { b.setAttribute('aria-pressed', b.getAttribute('data-view') === v ? 'true' : 'false'); });
      var n = hiddenCount(), ft = q('.jcal-ftoggle');
      q('.jcal-fcount').textContent = n ? ' (' + n + ' off)' : '';
      ft.setAttribute('aria-expanded', st.filtersOpen ? 'true' : 'false');
      side.classList.toggle('is-open', st.filtersOpen);
      var sel = q('[data-cal="select"]');
      if (sel) { sel.setAttribute('aria-pressed', st.selecting ? 'true' : 'false'); sel.innerHTML = st.selecting ? 'Done<span class="jcal-long"> choosing</span>' : 'Select<span class="jcal-long"> several</span>'; }
      var ext = v === 'list' && extList.length > 0;
      body.hidden = ext;
      ft.hidden = ext;
      extList.forEach(function (x) { x.hidden = !ext; });
      if (!ext) main.innerHTML = v === 'month' ? monthHtml() : v === 'week' ? weekHtml() : listHtml();
      main.setAttribute('aria-busy', st.loading ? 'true' : 'false');
      drawHint(); drawSelbar(); drawResults();
      if (fk) focusKey(fk);
    }
    function focusKey(k) {
      var t = el.querySelector('[data-fk="' + (root && root.CSS && root.CSS.escape ? root.CSS.escape(k) : k) + '"]');
      if (t) try { t.focus({ preventScroll: false }); } catch (e) { t.focus(); }
    }

    /* ---------- details dialog ---------- */
    function drawDialog(ev, keep) {
      var n = now(), s = stateOf(ev, n), started = ev.startMs <= n.getTime();
      var msgEl = dialog.querySelector('.jcal-d-msg'), oldMsg = keep && msgEl ? { t: msgEl.textContent, c: msgEl.className } : null;
      var focusIn = dialog.contains(doc.activeElement);
      var facts = [];
      if (staff) facts.push(['Status', s === 'later' ? 'Scheduled to post ' + stampText(ev.publishAt) : STATE_LABEL[s]]);
      facts.push(['When', longDay(ev.day) + ', ' + timeText(ev.start) + ' to ' + timeText(ev.endMs) + ' (Los Angeles time)']);
      if (ev.end) { var len = lengthText(Math.round((ev.endMs - ev.startMs) / 60000)); if (len) facts.push(['Length', len]); }
      facts.push(['For', AUD_LABEL[ev.audience]]);
      if (ev.capacity != null) {
        facts.push(['Seats', staff ? ev.taken + ' of ' + ev.capacity + ' taken' + (ev.waitlist ? ', ' + ev.waitlist + ' waiting' : '')
          : ev.seatsLeft ? ev.seatsLeft + ' of ' + ev.capacity + ' open' : 'Full' + (ev.mine ? '' : '. You can join the waitlist.')]);
      }
      if (ev.priceCents != null) facts.push(['Price', ev.priceCents > 0 ? money(ev.priceCents) : 'Free']);
      if (ev.area) facts.push(['Area', ev.area]);
      if (!staff) facts.push(['Your seat', ev.mine === 'confirmed' ? 'Confirmed' : ev.mine === 'waitlist' ? 'On the waitlist' : 'Not registered']);
      var extra = o.panel ? o.panel(ev.src || ev, ev) : '';
      var add = '';
      if (!staff && !started) {
        var place = placeFor(ev, n);
        add = '<div class="jcal-d-add"><p class="jcal-d-addh">Add to my calendar</p><div class="jcal-d-addb">' +
          '<button type="button" class="jcal-btn" data-cal="ics">Download for any calendar (.ics)</button>' +
          '<a class="jcal-btn" href="' + esc(googleUrl(ev, { now: n, url: url })) + '" target="_blank" rel="noopener">Google Calendar<span class="jcal-sr"> (opens in a new tab)</span></a></div>' +
          '<p class="jcal-d-note">' + (place ? 'This includes the address. Please do not share or post it.'
            : ev.mine === 'confirmed' ? 'The address is not included yet. It appears on this page and in your reminder email' + (ev.revealAt ? ' from ' + esc(stampText(ev.revealAt)) : ' shortly before class') + '.'
            : 'The address is not included. It is shared only with confirmed seats, shortly before class.') + '</p></div>';
      }
      dialog.className = 'jcal-dialog cat-' + ev.category + ' is-' + s + (dialog.classList.contains('is-fallback') ? ' is-fallback' : '');
      dialog.innerHTML = '<div class="jcal-d-card">' +
        '<div class="jcal-d-head"><span class="jcal-d-bar" aria-hidden="true"></span><div class="jcal-d-ttl"><p class="jcal-d-kicker">' + esc(CAT_LABEL[ev.category]) + ' · ' + esc(AUD_LABEL[ev.audience]) + '</p>' +
          '<' + SUB + ' id="' + uid + '-dt" tabindex="-1">' + esc(ev.title) + '</' + SUB + '>' + (ev.trackName && ev.trackName !== ev.title ? '<p class="jcal-d-sub">' + esc(ev.trackName) + '</p>' : '') + '</div>' +
          '<button type="button" class="jcal-x" data-cal="close"><span class="jcal-sr">Close</span></button></div>' +
        (staff && s !== 'published' ? '<p class="jcal-d-flag">' + (s === 'draft' ? 'Draft: only staff can see it.' : s === 'later' ? 'Members see it from ' + esc(stampText(ev.publishAt)) + '.' : 'This session was cancelled.') + '</p>' : '') +
        '<dl class="jcal-d-facts">' + facts.map(function (f) { return '<div><dt>' + esc(f[0]) + '</dt><dd>' + esc(f[1]) + '</dd></div>'; }).join('') + '</dl>' +
        (extra ? '<div class="jcal-d-extra">' + extra + '</div>' : '') +
        '<p class="jcal-d-msg" role="status" aria-live="polite"></p>' + add + '</div>';
      msgEl = dialog.querySelector('.jcal-d-msg');
      if (oldMsg) { msgEl.textContent = oldMsg.t; msgEl.className = oldMsg.c; }
      if (focusIn) { var h = dialog.querySelector('#' + uid + '-dt'); if (h) h.focus(); }
    }
    function openEvent(ev, from) {
      if (o.onOpen && o.onOpen(ev.src || ev, ev) === true) return;
      st.openId = ev.id; st.lastFocus = from || doc.activeElement;
      drawDialog(ev, false);
      if (typeof dialog.showModal === 'function') { if (!dialog.open) dialog.showModal(); } else { dialog.classList.add('is-fallback'); dialog.setAttribute('open', ''); }
      var h = dialog.querySelector('#' + uid + '-dt');
      if (h) h.focus();
      watch();
    }
    function closeDialog() { if (typeof dialog.close === 'function' && dialog.open) dialog.close(); else { dialog.removeAttribute('open'); onClosed(); } }
    function onClosed() {
      var id = st.openId;
      st.openId = null;
      if (mo) { mo.disconnect(); mo = null; }
      var back = st.lastFocus;
      if (back && doc.contains(back)) back.focus();
      else if (id) ['chip:', 'row:', 'wk:'].some(function (k) { focusKey(k + id); return el.contains(doc.activeElement) && doc.activeElement !== el; });
    }
    // The page reports the outcome of Register / Cancel in its own status line; show the same words in the dialog.
    var mo = null;
    function watch() {
      if (!o.mirror || typeof MutationObserver !== 'function') return;
      if (mo) mo.disconnect();
      mo = new MutationObserver(function () {
        var m = dialog.querySelector('.jcal-d-msg');
        if (!st.openId || !m) return;
        m.textContent = o.mirror.textContent;
        m.className = 'jcal-d-msg' + (!o.mirror.textContent ? '' : /\bbad\b/.test(o.mirror.className) ? ' is-bad' : ' is-ok');
      });
      mo.observe(o.mirror, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    }
    function downloadIcs() {
      var ev = st.byId[st.openId];
      if (!ev || typeof Blob !== 'function') return;
      var blob = new Blob([toICS(ev, { now: now(), url: url })], { type: 'text/calendar;charset=utf-8' });
      var href = URL.createObjectURL(blob), a = doc.createElement('a');
      a.href = href; a.download = icsName(ev); a.hidden = true;
      dialog.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(href); }, 5000);
    }

    /* ---------- input ---------- */
    function go(ymd, keepSelection) {
      st.anchor = view() === 'month' ? monthStart(ymd) : ymd;
      if (!keepSelection) st.selected = null;
      st.focusDay = null;
      render(); rangeChanged();
    }
    function step(n) {
      var v = view();
      if (v === 'week') go(addDays(st.anchor, 7 * n), true);
      else go(addMonths(st.anchor, n));
    }
    function setView(v) {
      if (VIEW_KEYS.indexOf(v) < 0) return;
      if (v === 'week' && view() === 'month') st.anchor = st.selected || (todayYmd(now()).slice(0, 7) === st.anchor.slice(0, 7) ? todayYmd(now()) : st.anchor);
      st.view = v; remember(); render(); rangeChanged();
    }
    function createAt(ymd, hm) {
      if (!o.onCreate || ymd < todayYmd(now())) return;
      o.onCreate(ymd, hm || '');
    }

    function onClick(e) {
      var t = e.target;
      if (t === dialog) { closeDialog(); return; }
      var a = t.closest ? t.closest('[data-cal],[data-view],[data-ev],[data-create],[data-jump],[data-day]') : null;
      if (a && el.contains(a)) {
        var act = a.getAttribute('data-cal');
        if (act === 'today') { var td = todayYmd(now()); go(td); if (st.narrow) { st.selected = td; render(); } return; }
        if (act === 'prev') return step(-1);
        if (act === 'next') return step(1);
        if (act === 'filters') { st.filtersOpen = !st.filtersOpen; render(); return; }
        if (act === 'showall') {
          st.hidden = { audience: {}, category: {}, state: {} };
          Array.prototype.forEach.call(side.querySelectorAll('input[data-filter]'), function (i) { i.checked = true; });
          remember(); render(); return;
        }
        if (act === 'select') { st.selecting = !st.selecting; st.picked = {}; if (st.selecting) st.results = null; render(); return; }
        if (act === 'register') return registerPicked();
        if (act === 'results') { st.results = null; render(); return; }
        if (act === 'retry') return reload();
        if (act === 'close') return closeDialog();
        if (act === 'ics') return downloadIcs();
        if (a.hasAttribute('data-view')) return setView(a.getAttribute('data-view'));
        if (a.hasAttribute('data-ev')) {
          var ev = st.byId[a.getAttribute('data-ev')];
          if (!ev) return;
          if (st.selecting && selectable(ev)) { if (st.picked[ev.id]) delete st.picked[ev.id]; else st.picked[ev.id] = true; render(); return; }
          return openEvent(ev, a);
        }
        if (a.hasAttribute('data-create')) return createAt(a.getAttribute('data-create'));
        if (a.hasAttribute('data-jump')) { go(a.getAttribute('data-jump')); st.selected = a.getAttribute('data-jump'); render(); return; }
        if (a.hasAttribute('data-day')) {
          var d = a.getAttribute('data-day'), more = a.classList.contains('jcal-more');
          st.selected = st.selected === d && !more && !st.narrow ? null : d; st.focusDay = d;
          render();
          if (more) { var h = el.querySelector('#' + uid + '-dl'); if (h) h.focus(); }
          return;
        }
      }
      // Staff: a click on empty space in a day adds a session on that day (and, in the week view, at that hour).
      if (!staff || !o.onCreate || !t.closest) return;
      var cell = t.closest('.jcal-cell');
      if (cell && (t === cell || t.classList.contains('jcal-chips') || t.classList.contains('jcal-cell-top'))) return createAt(cell.getAttribute('data-cell'));
      var col = t.closest('.jcal-wk-col');
      if (col && t === col) {
        var wk = col.closest('.jcal-week'), lo = (wk && Number(wk.getAttribute('data-lo'))) || 8;
        var hr = Math.min(23, lo + Math.max(0, Math.floor((e.clientY - col.getBoundingClientRect().top) / HOUR_PX)));
        createAt(col.getAttribute('data-col'), pad(hr) + ':00');
      }
    }
    function onChange(e) {
      var i = e.target;
      if (!i || !i.hasAttribute || !i.hasAttribute('data-filter')) return;
      var g = i.getAttribute('data-filter');
      st.hidden[g] = st.hidden[g] || {};
      if (i.checked) delete st.hidden[g][i.value]; else st.hidden[g][i.value] = true;
      remember(); render();
    }
    function onKey(e) {
      var t = e.target;
      if (e.key === 'Escape' && st.filtersOpen && side.contains(t)) { st.filtersOpen = false; render(); q('.jcal-ftoggle').focus(); return; }
      if (!t.classList || !t.classList.contains('jcal-dnum')) return;
      var d = t.getAttribute('data-day'), n = null;
      if (e.key === 'ArrowLeft') n = addDays(d, -1);
      else if (e.key === 'ArrowRight') n = addDays(d, 1);
      else if (e.key === 'ArrowUp') n = addDays(d, -7);
      else if (e.key === 'ArrowDown') n = addDays(d, 7);
      else if (e.key === 'Home') n = startOfWeek(d);
      else if (e.key === 'End') n = addDays(startOfWeek(d), 6);
      else if (e.key === 'PageUp') n = shiftMonthKeepDay(d, -1);
      else if (e.key === 'PageDown') n = shiftMonthKeepDay(d, 1);
      if (!n) return;
      e.preventDefault();
      var moved = n.slice(0, 7) !== st.anchor.slice(0, 7);
      if (moved) st.anchor = monthStart(n);
      st.focusDay = n;
      if (st.narrow || (st.selected && st.selected.slice(0, 7) !== n.slice(0, 7))) st.selected = st.narrow ? n : null;
      render();
      focusKey('day:' + n);
      if (moved) rangeChanged();
    }
    function registerPicked() {
      var ids = Object.keys(st.picked).sort(function (a, b) { return st.byId[a].startMs - st.byId[b].startMs; });
      if (!ids.length || st.busy || !o.registerMany) return;
      st.busy = true; drawSelbar();
      var snap = {};
      ids.forEach(function (id) { snap[id] = st.byId[id]; });
      Promise.resolve().then(function () { return o.registerMany(ids); }).then(function (res) {
        st.results = (res || []).map(function (x) { return Object.assign({ ev: snap[x.id] }, x); });
      }, function () {
        st.results = ids.map(function (id) { return { id: id, ok: false, ev: snap[id], text: 'That did not work. Please try again.' }; });
      }).then(function () {
        st.busy = false; st.selecting = false; st.picked = {};
        render();
        var h = results.querySelector('[tabindex="-1"]');
        if (h) h.focus();
      });
    }

    el.addEventListener('click', onClick);
    el.addEventListener('change', onChange);
    el.addEventListener('keydown', onKey);
    dialog.addEventListener('close', onClosed);

    // Width decides the layout: under 640 px the phone layout, from 900 px the filter column.
    var ro = null;
    function measure() {
      var w = el.clientWidth || (root && root.innerWidth) || 1024, narrow = w < 640, wide = w >= 900;
      if (narrow === st.narrow && wide === st.wide) return;
      var before = view();
      st.narrow = narrow; st.wide = wide;
      render();
      if (view() !== before) rangeChanged();
    }
    st.narrow = ((el.clientWidth || (root && root.innerWidth) || 1024) < 640);
    st.wide = ((el.clientWidth || (root && root.innerWidth) || 1024) >= 900);
    if (typeof ResizeObserver === 'function') { ro = new ResizeObserver(measure); ro.observe(el); } else if (root && root.addEventListener) root.addEventListener('resize', measure);

    render();
    if (o.events) setEvents(o.events);
    if (o.load && o.autoload !== false) reload();

    return {
      setEvents: setEvents, reload: reload, render: render,
      open: function (id) { var ev = st.byId[id]; if (ev) openEvent(ev); },
      close: closeDialog,
      state: function () { return { view: view(), anchor: st.anchor, selected: st.selected, hidden: st.hidden, events: st.events.length, selecting: st.selecting, picked: Object.keys(st.picked) }; },
      destroy: function () {
        el.removeEventListener('click', onClick); el.removeEventListener('change', onChange); el.removeEventListener('keydown', onKey);
        if (ro) ro.disconnect(); if (mo) mo.disconnect();
      },
    };
  }

  var api = {
    create: create, AUDIENCES: AUDIENCES, CATEGORIES: CATEGORIES, STATES: STATES, TZ: TZ,
    fromMember: fromMember, fromStaff: fromStaff, audienceFrom: audienceFrom, categoryFrom: categoryFrom,
    util: {
      laParts: laParts, ymdOf: ymdOf, todayYmd: todayYmd, addDays: addDays, addMonths: addMonths, startOfWeek: startOfWeek, monthStart: monthStart, monthWeeks: monthWeeks,
      shiftMonthKeepDay: shiftMonthKeepDay, longDay: longDay, monthTitle: monthTitle, weekTitle: weekTitle, timeShort: timeShort, timeText: timeText, lengthText: lengthText,
      norm: norm, stateOf: stateOf, matches: matches, placeFor: placeFor, toICS: toICS, icsFold: icsFold, icsText: icsText, googleUrl: googleUrl, icsName: icsName,
      layoutDay: layoutDay, prefsKey: prefsKey, loadPrefs: loadPrefs, savePrefs: savePrefs, esc: esc,
    },
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.JDFCalendar = api;
})(typeof window !== 'undefined' ? window : null);
