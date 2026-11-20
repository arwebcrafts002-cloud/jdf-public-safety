/* JDF Public Safety: flyer.html. Draws the QR code offline (js/vendor/qrcode.js), switches to the square layout for
   ?format=square, and for ?a=<slug> reads the public ambassador card (GET /api/ambassadors?a=) to add "Shared by NAME"
   and the personal link. If the card cannot be read, the flyer falls back to the plain /give link with no name.
   Square only: "Download PNG" draws the same flyer on a 1080x1080 canvas (logo image, text in the page's own fonts once
   document.fonts is ready, and the QR from the vendored generator) and saves it through an object URL. It is drawn,
   not screenshotted, so it is sharp and does not depend on the window size. */
(function () {
  'use strict';
  var q = new URLSearchParams(location.search);
  var SLUG = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;
  var slug = String(q.get('a') || '').toLowerCase();
  if (!SLUG.test(slug)) slug = '';
  var square = q.get('format') === 'square';
  var $ = function (id) { return document.getElementById(id); };

  if (square) {
    document.documentElement.classList.add('is-square');
    document.body.classList.add('is-square');
    var st = document.createElement('style');   // square pages print on one Letter sheet
    st.textContent = '@page{size:8.5in 11in;margin:0}';
    document.head.appendChild(st);
  }

  /* Scale the sheet to the window on screen only. */
  function fit() {
    var sheet = $('f-sheet'), stage = $('f-stage');
    var w = square ? 1080 : 816, avail = Math.max(280, document.documentElement.clientWidth - 24);
    stage.style.zoom = String(Math.min(1, avail / w));
    void sheet;
  }
  window.addEventListener('resize', fit);
  fit();

  var BASE = 'https://www.lajdf.com/give';
  var state = null;   // what the flyer shows now: { slug, link, url, name }
  function draw(slugUsed, name) {
    var link = slugUsed ? BASE + '?a=' + slugUsed : BASE;
    $('f-qr').innerHTML = window.JDFQR.svg(link, { level: 'Q', quiet: 0, dark: '#0b1329', light: '#ffffff', label: 'QR code that opens ' + link });
    $('f-url').textContent = 'www.lajdf.com/give' + (slugUsed ? '?a=' + slugUsed : '');
    var by = $('f-by');
    if (name) { by.textContent = ''; by.appendChild(document.createTextNode('Shared by ')); var b = document.createElement('b'); b.textContent = name; by.appendChild(b); by.hidden = false; }
    else by.hidden = true;
    document.title = (name ? 'Flyer from ' + name : 'Year-end campaign flyer') + ' | JDF Public Safety';
    state = { slug: slugUsed, link: link, url: 'www.lajdf.com/give' + (slugUsed ? '?a=' + slugUsed : ''), name: name || '' };
    var png = $('f-png');
    if (png && square) png.disabled = false;
  }

  $('f-print').addEventListener('click', function () { window.print(); });

  /* ------------------------------------------------------------------ square PNG */
  var C = { ink: '#0b1329', blue: '#12307a', text: '#1e293b', mute: '#4b5568', line: '#dfe3ec', gold: '#e59a0e', goldHi: '#f0a52a', goldText: '#b45309', soft: '#f4f6fa', sub: '#c9d2e6' };
  var DISPLAY = "'Outfit', 'Inter', system-ui, sans-serif", BODY = "'Inter', system-ui, -apple-system, 'Segoe UI', sans-serif";
  // Every face the drawing uses, so document.fonts can be asked to load each before drawing.
  var FACES = ['900 74px Outfit', '800 34px Outfit', '800 25px Outfit', '800 24px Outfit', '800 14px Outfit', '700 17px Outfit', '900 42px Outfit',
    '500 15px Inter', '500 23px Inter', '500 22px Inter', '600 19px Inter', '800 19px Inter', '400 15px Inter'];

  function font(ctx, weight, size, family, spacingEm) {
    ctx.font = weight + ' ' + size + 'px ' + family;
    if ('letterSpacing' in ctx) ctx.letterSpacing = ((spacingEm || 0) * size).toFixed(2) + 'px';
  }
  // A baseline for text of `size` px centred in a line box `lh` px tall that starts at `top`.
  function base(top, lh, size) { return top + (lh - size) / 2 + size * 0.8; }
  function roundRect(ctx, x, y, w, h, r) {
    var q = typeof r === 'number' ? [r, r, r, r] : r;
    ctx.beginPath();
    ctx.moveTo(x + q[0], y);
    ctx.arcTo(x + w, y, x + w, y + h, q[1]);
    ctx.arcTo(x + w, y + h, x, y + h, q[2]);
    ctx.arcTo(x, y + h, x, y, q[3]);
    ctx.arcTo(x, y, x + w, y, q[0]);
    ctx.closePath();
  }
  // Words (each { t, color }) into lines no wider than maxW, measured in the current font.
  function wrap(ctx, words, maxW) {
    var lines = [], cur = [], width = 0, space = ctx.measureText(' ').width;
    words.forEach(function (w) {
      var ww = ctx.measureText(w.t).width;
      if (cur.length && width + space + ww > maxW) { lines.push(cur); cur = []; width = 0; }
      width += (cur.length ? space : 0) + ww;
      cur.push(w);
    });
    if (cur.length) lines.push(cur);
    return lines;
  }
  // Like CSS text-wrap: balance: the narrowest width that keeps the same number of lines.
  function balance(ctx, words, maxW) {
    var n = wrap(ctx, words, maxW).length, lo = maxW * 0.5, hi = maxW;
    for (var i = 0; i < 14; i++) { var mid = (lo + hi) / 2; if (wrap(ctx, words, mid).length > n) lo = mid; else hi = mid; }
    return wrap(ctx, words, hi);
  }
  var words = function (text, color) { return String(text).split(/\s+/).filter(Boolean).map(function (t) { return { t: t, color: color }; }); };
  function drawLine(ctx, line, x, y, align) {
    var space = ctx.measureText(' ').width, total = 0;
    line.forEach(function (w, i) { total += ctx.measureText(w.t).width + (i ? space : 0); });
    var at = align === 'center' ? x - total / 2 : x;
    ctx.textAlign = 'left';
    line.forEach(function (w) { ctx.fillStyle = w.color; ctx.fillText(w.t, at, y); at += ctx.measureText(w.t).width + space; });
  }
  // Shrinks a one-line text until it fits, down to `min` px.
  function fitSize(ctx, text, weight, size, family, maxW, min, em) {
    for (var s = size; s > min; s--) { font(ctx, weight, s, family, em); if (ctx.measureText(text).width <= maxW) return s; }
    font(ctx, weight, min, family, em);
    return min;
  }

  /**
   * Draws the square flyer on a 1080x1080 2D context. o: { url, name, shield (an image or null), matrix (QR rows of
   * booleans) }. The layout follows css/flyer.css's .is-square rules. Returns the context.
   */
  function drawSquare(ctx, o) {
    var W = 1080, X = 56, R = 1024, FW = R - X;
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, W, W);

    // Top bar: shield, name, the year-end tag.
    roundRect(ctx, X, 48, FW, 120, 18); ctx.fillStyle = C.ink; ctx.fill();
    if (o.shield && o.shield.width !== 0) {
      var iw = o.shield.naturalWidth || o.shield.width || 609, ih = o.shield.naturalHeight || o.shield.height || 800, k = 88 / Math.max(iw, ih);
      try { ctx.drawImage(o.shield, 84 + (88 - iw * k) / 2, 64 + (88 - ih * k) / 2, iw * k, ih * k); } catch (e) { /* no logo rather than no flyer */ }
    }
    font(ctx, 800, 34, DISPLAY, -0.01); ctx.fillStyle = '#ffffff'; ctx.textAlign = 'left';
    ctx.fillText('JDF Public Safety', 190, base(80, 34, 34));
    font(ctx, 500, 15, BODY, 0.04); ctx.fillStyle = C.sub;
    ctx.fillText('Jewish Defense Federation', 190, base(117, 18, 15));
    font(ctx, 800, 14, DISPLAY, 0.12);
    var tag = 'YEAR-END CAMPAIGN', tw = ctx.measureText(tag).width, pw = tw + 32;
    roundRect(ctx, 996 - pw, 92, pw, 32, 16); ctx.fillStyle = C.gold; ctx.fill();
    ctx.fillStyle = C.ink; ctx.fillText(tag, 996 - pw + 16, base(92, 32, 14));

    // Footer, from the bottom up: site, tax line, 911.
    ctx.textAlign = 'center';
    var y = 1040;
    font(ctx, 700, 17, DISPLAY, 0.02); ctx.fillStyle = C.blue;
    y -= 20; ctx.fillText('www.lajdf.com', 540, base(y, 20, 17));
    font(ctx, 400, 15, BODY, 0);
    var tax = wrap(ctx, words('Jewish Defense Federation is a 501(c)(3) nonprofit, EIN 42-2805708. Gifts are tax-deductible to the extent permitted by law.', C.mute), FW);
    y -= 5 + tax.length * 21;
    tax.forEach(function (l, i) { drawLine(ctx, l, 540, base(y + i * 21, 21, 15), 'center'); });
    font(ctx, 800, 24, DISPLAY, 0); ctx.fillStyle = C.ink;
    y -= 5 + 29; ctx.textAlign = 'center'; ctx.fillText('In an emergency, call 911 first.', 540, base(y, 29, 24));
    y -= 12;
    ctx.fillStyle = C.line; ctx.fillRect(X, y - 2, FW, 2);
    var top = 196, bottom = y - 2 - 8, room = bottom - top;

    // Right column: QR in its gold frame, "Scan to give", the link, "Shared by".
    var QW = 396, qx = R - QW, cx = qx + QW / 2;
    var urlSize = fitSize(ctx, o.url, 600, 19, BODY, QW, 13, 0);
    var nameText = String(o.name || '').slice(0, 80), pill = 0, nameSize = 19;
    if (nameText) {
      font(ctx, 600, 19, BODY, 0); var lead = ctx.measureText('Shared by ').width;
      for (; nameSize > 12; nameSize--) { font(ctx, 800, nameSize, BODY, 0); if (lead + ctx.measureText(nameText).width + 40 <= QW) break; }
      pill = 8 + 37;
    }
    var colH = QW + 10 + 42 + 6 + Math.round(urlSize * 1.3) + pill;
    var cy = top + Math.max(0, (room - colH) / 2);
    roundRect(ctx, qx + 3, cy + 3, QW - 6, QW - 6, 19);
    ctx.fillStyle = '#ffffff'; ctx.fill();
    ctx.lineWidth = 6; ctx.strokeStyle = C.gold; ctx.stroke();
    var m = o.matrix || [], n = m.length;
    if (n) {
      var mod = Math.floor(360 / n), off = (360 - mod * n) / 2, mx = qx + 18 + off, my = cy + 18 + off;
      ctx.fillStyle = C.ink;
      for (var r = 0; r < n; r++) for (var c = 0; c < n; c++) if (m[r][c]) ctx.fillRect(mx + c * mod, my + r * mod, mod, mod);
    }
    var yy = cy + QW + 10;
    font(ctx, 900, 42, DISPLAY, -0.01); ctx.fillStyle = C.ink; ctx.textAlign = 'center';
    ctx.fillText('Scan to give', cx, base(yy, 42, 42));
    yy += 42 + 6;
    font(ctx, 600, urlSize, BODY, 0); ctx.fillStyle = C.blue;
    ctx.fillText(o.url, cx, base(yy, Math.round(urlSize * 1.3), urlSize));
    yy += Math.round(urlSize * 1.3);
    if (nameText) {
      yy += 8;
      font(ctx, 600, 19, BODY, 0); var a = ctx.measureText('Shared by ').width;
      font(ctx, 800, nameSize, BODY, 0); var b = Math.min(ctx.measureText(nameText).width, QW - 40 - a);
      var pw2 = a + b + 40;
      roundRect(ctx, cx - pw2 / 2, yy, pw2, 37, 18.5); ctx.fillStyle = C.ink; ctx.fill();
      ctx.textAlign = 'left';
      font(ctx, 600, 19, BODY, 0); ctx.fillStyle = '#ffffff'; ctx.fillText('Shared by ', cx - pw2 / 2 + 20, base(yy, 37, 19));
      font(ctx, 800, nameSize, BODY, 0); ctx.fillStyle = C.goldHi; ctx.fillText(nameText, cx - pw2 / 2 + 20 + a, base(yy, 37, 19), b);
    }

    // Left column: headline, lead, three facts.
    var LW = qx - 40 - X;
    font(ctx, 900, 74, DISPLAY, -0.03);
    var head = balance(ctx, words('Help us reach', C.ink).concat(words('$250,000', C.goldText), words('by December 31.', C.ink)), LW);
    font(ctx, 500, 23, BODY, 0);
    var leadLines = wrap(ctx, words('Your gift keeps trained patrol and 24/7 dispatch on the street for our whole community.', C.text), LW);
    var facts = [['About $90', 'pays for one deployed patrol hour.'], ['$180', 'is about 2 hours on the street.'], ['$1,800', 'is about 20 hours.']];
    var rows = facts.map(function (f) {
      font(ctx, 800, 25, DISPLAY, -0.02); var bw = ctx.measureText(f[0]).width;
      font(ctx, 500, 22, BODY, 0);
      var lines = wrap(ctx, words(f[1], C.text), LW - 40 - bw - 10);
      return { b: f[0], bw: bw, lines: lines, h: Math.max(27.5, lines.length * 28.6) + 22 };
    });
    var headH = head.length * 75.5, leadH = leadLines.length * 32.2;
    var factsH = rows.reduce(function (s, r) { return s + r.h; }, 0) + 10 * (rows.length - 1);
    var ly = top + Math.max(0, (room - (headH + 12 + leadH + 16 + factsH)) / 2);
    font(ctx, 900, 74, DISPLAY, -0.03);
    head.forEach(function (l, i) { drawLine(ctx, l, X, base(ly + i * 75.5, 75.5, 74), 'left'); });
    ly += headH + 12;
    font(ctx, 500, 23, BODY, 0);
    leadLines.forEach(function (l, i) { drawLine(ctx, l, X, base(ly + i * 32.2, 32.2, 23), 'left'); });
    ly += leadH + 16;
    rows.forEach(function (r) {
      roundRect(ctx, X, ly, LW, r.h, [0, 10, 10, 0]); ctx.fillStyle = C.soft; ctx.fill();
      ctx.fillStyle = C.gold; ctx.fillRect(X, ly, 6, r.h);
      var bl = base(ly + 11, 28.6, 22);
      font(ctx, 800, 25, DISPLAY, -0.02); ctx.fillStyle = C.ink; ctx.textAlign = 'left';
      ctx.fillText(r.b, X + 24, bl);
      font(ctx, 500, 22, BODY, 0);
      r.lines.forEach(function (l, i) { drawLine(ctx, l, X + 24 + r.bw + 10, bl + i * 28.6, 'left'); });
      ly += r.h + 10;
    });
    return ctx;
  }

  // Fonts and the logo, ready to draw with. Each step is optional: a missing piece never stops the download.
  function ready() {
    var f = document.fonts, img = document.querySelector ? document.querySelector('.f-shield') : null;
    var loads = f && typeof f.load === 'function' ? Promise.all(FACES.map(function (x) { return f.load(x).catch(function () { return null; }); })) : Promise.resolve();
    return loads.then(function () { return f && f.ready; }).then(function () {
      if (!img) return null;
      if (img.complete && img.naturalWidth) return img;
      return (img.decode ? img.decode() : Promise.reject(new Error('no decode'))).then(function () { return img; }, function () { return null; });
    }, function () { return img && img.complete ? img : null; });
  }

  function toBlob(canvas) {
    return new Promise(function (resolve, reject) {
      if (canvas.toBlob) return canvas.toBlob(function (b) { if (b) resolve(b); else reject(new Error('png')); }, 'image/png');
      var d = canvas.toDataURL('image/png'), bin = atob(d.split(',')[1]), u = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
      resolve(new Blob([u], { type: 'image/png' }));
    });
  }

  // The flyer as it is now, drawn on a fresh 1080x1080 canvas once the fonts and the logo are ready.
  function render(now) {
    return ready().then(function (shield) {
      var canvas = document.createElement('canvas');
      canvas.width = 1080; canvas.height = 1080;
      drawSquare(canvas.getContext('2d'), { url: now.url, name: now.name, shield: shield, matrix: window.JDFQR.matrix(now.link, 'Q') });
      return canvas;
    });
  }

  function downloadPng() {
    var btn = $('f-png');
    if (!state || !btn || btn.disabled) return;
    var label = btn.textContent;
    btn.disabled = true; btn.textContent = 'Preparing PNG';
    var now = state;
    render(now).then(toBlob).then(function (blob) {
      var href = URL.createObjectURL(blob), a = document.createElement('a');
      a.href = href; a.download = now.slug ? 'jdf-flyer-' + now.slug + '.png' : 'jdf-year-end-flyer.png';
      a.rel = 'noopener'; a.style.display = 'none';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(href); }, 5000);
      btn.textContent = label;
    }).catch(function () {
      btn.textContent = 'Could not make the PNG. Try again';
    }).then(function () { btn.disabled = false; });
  }

  var png = $('f-png');
  if (png && square) { png.hidden = false; png.addEventListener('click', downloadPng); }
  window.JDFFlyerPNG = { drawSquare: drawSquare, wrap: wrap, render: function () { return render(state); }, state: function () { return state; } };   // for tests

  if (!slug) { draw('', ''); return; }
  /* answered: the card (approved) or null (not an approved ambassador, so plain /give). Unanswered (offline, no API, slow):
     keep the personal link without a name, so a flyer printed by the ambassador still credits them. */
  var done = false;
  function finish(answered, card) {
    if (done) return; done = true;
    if (!answered) draw(slug, '');
    else if (card && card.slug === slug) draw(slug, String(card.display_name || '').slice(0, 80));
    else draw('', '');
  }
  var timer = setTimeout(function () { finish(false); }, 4000);
  fetch('/api/ambassadors?a=' + encodeURIComponent(slug), { headers: { Accept: 'application/json' } })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (j) { clearTimeout(timer); if (j && j.ok && j.campaign !== undefined) finish(true, j.ambassador); else finish(false); })
    .catch(function () { clearTimeout(timer); finish(false); });
}());
