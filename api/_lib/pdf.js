/**
 * A small PDF writer for JDF Public Safety receipts and statements. Not an endpoint (files in api/_lib are modules).
 * Plain Node, zero dependencies (node:zlib only). Output is PDF 1.4, US Letter, standard Helvetica and
 * Helvetica-Bold (WinAnsi), text, lines, rectangles and embedded PNG or JPEG images.
 *
 *   const { PDF } = require('./_lib/pdf.js');
 *   const doc = new PDF({ title: 'Receipt', author: 'JDF', subject: '...' });
 *   const logo = doc.addImage(fs.readFileSync('logo.png'));        // PNG (alpha flattened onto white) or JPEG
 *   const p = doc.addPage();                                       // 612 x 792 points; y is measured from the TOP
 *   p.rect(0, 0, 612, 90, { fill: '#0b1329' });
 *   p.image(logo, 54, 15, 60, 60);
 *   p.text(130, 50, 'JDF Public Safety', { size: 18, bold: true, color: '#ffffff' });   // y is the text baseline
 *   p.line(54, 120, 558, 120, { width: 0.75, color: '#0b1329' });
 *   const buf = doc.toBuffer();                                    // Buffer, starts %PDF-1.4, ends %%EOF
 *
 * Text is encoded as WinAnsi. Characters outside it are reduced to their base letter, else '?'.
 */
'use strict';
const zlib = require('node:zlib');

const PAGE_W = 612, PAGE_H = 792;

/* ---------------------------------------------------------------- font metrics (Adobe AFM, 1000 units per em) */
const HELV = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
const HELV_BOLD = [278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611,
  975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556,
  333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611,
  611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584];
// cp1252 0x80 to 0x9F, the part that differs from Latin-1: unicode -> byte
const CP1252 = { 0x20ac: 0x80, 0x201a: 0x82, 0x0192: 0x83, 0x201e: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87, 0x02c6: 0x88, 0x2030: 0x89, 0x0160: 0x8a, 0x2039: 0x8b, 0x0152: 0x8c,
  0x017d: 0x8e, 0x2018: 0x91, 0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x02dc: 0x98, 0x2122: 0x99, 0x0161: 0x9a, 0x203a: 0x9b, 0x0153: 0x9c, 0x017e: 0x9e, 0x0178: 0x9f };
const SPECIAL_W = { 0x91: [222, 278], 0x92: [222, 278], 0x93: [333, 500], 0x94: [333, 500], 0x95: [350, 350], 0x96: [556, 556], 0x97: [1000, 1000], 0x85: [1000, 1000], 0x99: [1000, 1000], 0x80: [556, 556], 0xa0: [278, 278], 0xa9: [737, 737], 0xae: [737, 737] };

/** Unicode string -> array of WinAnsi byte values. */
function toWinAnsi(str) {
  const out = [];
  for (const ch of String(str == null ? '' : str)) {
    let c = ch.codePointAt(0);
    if (c === 9 || c === 10 || c === 13) { out.push(32); continue; }
    if (c >= 32 && c < 127) { out.push(c); continue; }
    if (CP1252[c]) { out.push(CP1252[c]); continue; }
    if (c >= 0xa0 && c <= 0xff) { out.push(c); continue; }
    const base = ch.normalize('NFD')[0].codePointAt(0);
    out.push(base >= 32 && base < 127 ? base : 63);
  }
  return out;
}
function byteWidth(b, bold) {
  if (b >= 32 && b <= 126) return (bold ? HELV_BOLD : HELV)[b - 32];
  if (SPECIAL_W[b]) return SPECIAL_W[b][bold ? 1 : 0];
  return bold ? 611 : 556;
}
/** Width of `str` in points at `size`. */
function textWidth(str, size, bold) {
  let w = 0;
  for (const b of toWinAnsi(str)) w += byteWidth(b, bold);
  return (w * size) / 1000;
}
/** Word-wrap `str` to `maxWidth` points. Honors \n. Words longer than the line are split. */
function wrapText(str, maxWidth, size, bold) {
  const lines = [];
  for (const para of String(str == null ? '' : str).split('\n')) {
    let line = '';
    for (let word of para.split(/\s+/).filter(Boolean)) {
      while (textWidth(word, size, bold) > maxWidth) {           // a single over-long word
        let cut = word.length;
        while (cut > 1 && textWidth(word.slice(0, cut), size, bold) > maxWidth) cut--;
        if (line) { lines.push(line); line = ''; }
        lines.push(word.slice(0, cut)); word = word.slice(cut);
      }
      const next = line ? line + ' ' + word : word;
      if (line && textWidth(next, size, bold) > maxWidth) { lines.push(line); line = word; } else line = next;
    }
    lines.push(line);
  }
  return lines;
}

/* ---------------------------------------------------------------- low-level helpers */
const num = (n) => { const v = Math.round(Number(n) * 1000) / 1000; return Object.is(v, -0) ? '0' : String(v); };
function rgb(color) {
  if (Array.isArray(color)) return color.map((c) => num(c)).join(' ');
  const m = /^#?([0-9a-f]{6})$/i.exec(String(color || '#000000'));
  const h = m ? m[1] : '000000';
  return [0, 2, 4].map((i) => num(parseInt(h.slice(i, i + 2), 16) / 255)).join(' ');
}
/** PDF literal string from WinAnsi bytes. Parentheses and backslash escaped, non-ASCII as octal. */
function pdfString(bytes) {
  let s = '(';
  for (const b of bytes) {
    if (b === 40 || b === 41 || b === 92) s += '\\' + String.fromCharCode(b);
    else if (b < 32 || b > 126) s += '\\' + b.toString(8).padStart(3, '0');
    else s += String.fromCharCode(b);
  }
  return s + ')';
}
const asciiLit = (s) => pdfString(Array.from(String(s == null ? '' : s)).map((c) => (c.codePointAt(0) < 127 && c.codePointAt(0) >= 32 ? c.codePointAt(0) : 63)));
/** PDF date string D:YYYYMMDDHHmmSSZ */
const pdfDate = (d) => 'D:' + d.toISOString().replace(/[-:T]/g, '').slice(0, 14) + 'Z';

/* ---------------------------------------------------------------- images */
/** Decode a PNG (8 or 16 bit, gray, gray+alpha, RGB, RGBA, palette; not interlaced) to flat RGB composited on white. */
function decodePng(buf, bg) {
  bg = bg || [255, 255, 255];
  if (buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47 || buf.readUInt32BE(4) !== 0x0d0a1a0a) throw new Error('not a PNG');
  let pos = 8, w = 0, h = 0, depth = 0, ctype = 0, interlace = 0, plte = null, trns = null;
  const idat = [];
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos), type = buf.toString('latin1', pos + 4, pos + 8), data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); depth = data[8]; ctype = data[9]; interlace = data[12]; }
    else if (type === 'PLTE') plte = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (!w || !h || !idat.length) throw new Error('bad PNG');
  if (interlace) throw new Error('interlaced PNG not supported');
  if (depth !== 8 && depth !== 16) throw new Error('PNG bit depth ' + depth + ' not supported');
  const chans = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ctype];
  if (!chans) throw new Error('bad PNG color type');
  const bpp = chans * (depth / 8), stride = w * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  if (raw.length < (stride + 1) * h) throw new Error('PNG data too short');
  const px = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = y * (stride + 1) + 1, dst = y * stride;
    for (let i = 0; i < stride; i++) {
      const x = raw[src + i];
      const a = i >= bpp ? px[dst + i - bpp] : 0, b = y ? px[dst - stride + i] : 0, c = i >= bpp && y ? px[dst - stride + i - bpp] : 0;
      let v;
      if (f === 0) v = x; else if (f === 1) v = x + a; else if (f === 2) v = x + b; else if (f === 3) v = x + ((a + b) >> 1);
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); }
      else throw new Error('bad PNG filter');
      px[dst + i] = v & 255;
    }
  }
  const step = depth / 8, out = Buffer.alloc(w * h * 3);
  let bgc = 0;
  const blend = (c, a) => Math.round((c * a + bg[bgc++ % 3] * (255 - a)) / 255);
  for (let i = 0, o = 0; i < w * h; i++) {
    const s = i * bpp;
    const s8 = (k) => px[s + k * step];                      // high byte of channel k
    let r, g, b, a = 255;
    if (ctype === 0) { r = g = b = s8(0); if (trns && trns.length >= 2 && depth === 8 && s8(0) === trns[1]) a = 0; }
    else if (ctype === 2) { r = s8(0); g = s8(1); b = s8(2); }
    else if (ctype === 3) { const k = px[s]; if (!plte || k * 3 + 2 >= plte.length) throw new Error('bad PNG palette'); r = plte[k * 3]; g = plte[k * 3 + 1]; b = plte[k * 3 + 2]; if (trns && k < trns.length) a = trns[k]; }
    else if (ctype === 4) { r = g = b = s8(0); a = s8(1); }
    else { r = s8(0); g = s8(1); b = s8(2); a = s8(3); }
    out[o++] = blend(r, a); out[o++] = blend(g, a); out[o++] = blend(b, a);
  }
  return { width: w, height: h, rgb: out };
}
/** Read width, height and component count from a JPEG's SOF marker. */
function jpegInfo(buf) {
  if (buf[0] !== 0xff || buf[1] !== 0xd8) throw new Error('not a JPEG');
  let p = 2;
  while (p + 9 < buf.length) {
    if (buf[p] !== 0xff) { p++; continue; }
    const m = buf[p + 1];
    if (m === 0xff) { p++; continue; }
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { height: buf.readUInt16BE(p + 5), width: buf.readUInt16BE(p + 7), comps: buf[p + 9] };
    p += 2 + buf.readUInt16BE(p + 2);
  }
  throw new Error('bad JPEG');
}

/* ---------------------------------------------------------------- page */
class Page {
  constructor(doc) { this.doc = doc; this.ops = []; this.images = new Set(); }
  /** Text with its baseline at y (from the top). opts: size, bold, color, align 'left'|'right'|'center' (x is then the right edge or the center). */
  text(x, y, str, opts) {
    opts = opts || {};
    const size = opts.size || 10, bytes = toWinAnsi(str);
    if (!bytes.length) return this;
    let px = x;
    if (opts.align === 'right') px = x - textWidth(str, size, opts.bold);
    else if (opts.align === 'center') px = x - textWidth(str, size, opts.bold) / 2;
    const cs = num(opts.charSpace || 0) + ' Tc ';   // Tc is graphics state and outlives ET, so always set it
    this.ops.push('BT ' + rgb(opts.color) + ' rg /' + (opts.bold ? 'F2' : 'F1') + ' ' + num(size) + ' Tf ' + cs + num(px) + ' ' + num(PAGE_H - y) + ' Td ' + pdfString(bytes) + ' Tj ET');
    return this;
  }
  /** Wrapped paragraph. Returns the y just below the last line. opts: size, bold, color, lineHeight (default size*1.35). */
  paragraph(x, y, width, str, opts) {
    opts = opts || {};
    const size = opts.size || 10, lh = opts.lineHeight || size * 1.35;
    for (const line of wrapText(str, width, size, opts.bold)) { this.text(x, y, line, opts); y += lh; }
    return y;
  }
  line(x1, y1, x2, y2, opts) {
    opts = opts || {};
    this.ops.push(num(opts.width || 0.75) + ' w ' + rgb(opts.color) + ' RG ' + num(x1) + ' ' + num(PAGE_H - y1) + ' m ' + num(x2) + ' ' + num(PAGE_H - y2) + ' l S');
    return this;
  }
  /** Rectangle with its top-left at (x, y). opts: fill, stroke, lineWidth. */
  rect(x, y, w, h, opts) {
    opts = opts || {};
    let op = 'n';
    let s = '';
    if (opts.fill) s += rgb(opts.fill) + ' rg ';
    if (opts.stroke) s += rgb(opts.stroke) + ' RG ' + num(opts.lineWidth || 0.75) + ' w ';
    if (opts.fill && opts.stroke) op = 'B'; else if (opts.fill) op = 'f'; else if (opts.stroke) op = 'S';
    this.ops.push(s + num(x) + ' ' + num(PAGE_H - y - h) + ' ' + num(w) + ' ' + num(h) + ' re ' + op);
    return this;
  }
  /** Draw an image from doc.addImage() with its top-left at (x, y). */
  image(img, x, y, w, h) {
    this.images.add(img);
    this.ops.push('q ' + num(w) + ' 0 0 ' + num(h) + ' ' + num(x) + ' ' + num(PAGE_H - y - h) + ' cm /' + img.name + ' Do Q');
    return this;
  }
}

/* ---------------------------------------------------------------- document */
class PDF {
  constructor(info) { this.info = info || {}; this.pages = []; this.imgs = []; }
  addPage() { const p = new Page(this); this.pages.push(p); return p; }
  /** Register a PNG or JPEG (Buffer). Returns a handle for Page.image(). A PNG's transparency is flattened onto opts.background ([r,g,b], default white). */
  addImage(buf, opts) {
    let img;
    if (buf[0] === 0xff && buf[1] === 0xd8) {
      const j = jpegInfo(buf);
      img = { width: j.width, height: j.height, data: buf, filter: 'DCTDecode', cs: j.comps === 1 ? '/DeviceGray' : j.comps === 4 ? '/DeviceCMYK' : '/DeviceRGB', extra: j.comps === 4 ? ' /Decode [1 0 1 0 1 0 1 0]' : '' };
    } else {
      const p = decodePng(buf, opts && opts.background);
      img = { width: p.width, height: p.height, data: zlib.deflateSync(p.rgb, { level: 9 }), filter: 'FlateDecode', cs: '/DeviceRGB', extra: '' };
    }
    img.name = 'Im' + (this.imgs.length + 1);
    this.imgs.push(img);
    return img;
  }
  toBuffer() {
    if (!this.pages.length) this.addPage();
    const chunks = [], offsets = [];
    let size = 0;
    const push = (b) => { const x = Buffer.isBuffer(b) ? b : Buffer.from(b, 'latin1'); chunks.push(x); size += x.length; };
    const obj = (n, body) => { offsets[n] = size; push(n + ' 0 obj\n'); push(body); push('\nendobj\n'); };
    const stream = (dict, data) => Buffer.concat([Buffer.from('<< ' + dict + ' /Length ' + data.length + ' >>\nstream\n', 'latin1'), data, Buffer.from('\nendstream', 'latin1')]);

    // object numbers: 1 catalog, 2 pages, 3 Helvetica, 4 Helvetica-Bold, 5 info, then images, then (page, content) pairs
    const nImg = this.imgs.length;
    const imgNo = (img) => 6 + this.imgs.indexOf(img);
    const firstPage = 6 + nImg;
    const pageNo = (i) => firstPage + i * 2;
    push('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n');
    obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
    obj(2, '<< /Type /Pages /Count ' + this.pages.length + ' /Kids [' + this.pages.map((_, i) => pageNo(i) + ' 0 R').join(' ') + '] >>');
    obj(3, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    obj(4, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    const i = this.info;
    obj(5, '<< /Title ' + asciiLit(i.title || 'Document') + ' /Author ' + asciiLit(i.author || '') + ' /Subject ' + asciiLit(i.subject || '') +
      ' /Producer ' + asciiLit('JDF Public Safety') + ' /CreationDate (' + pdfDate(i.date instanceof Date ? i.date : new Date()) + ') >>');
    this.imgs.forEach((im, k) => obj(6 + k, stream('/Type /XObject /Subtype /Image /Width ' + im.width + ' /Height ' + im.height + ' /ColorSpace ' + im.cs + ' /BitsPerComponent 8 /Filter /' + im.filter + im.extra, im.data)));
    this.pages.forEach((pg, k) => {
      const xo = pg.images.size ? ' /XObject << ' + Array.from(pg.images).map((im) => '/' + im.name + ' ' + imgNo(im) + ' 0 R').join(' ') + ' >>' : '';
      obj(pageNo(k), '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + PAGE_W + ' ' + PAGE_H + '] /Resources << /Font << /F1 3 0 R /F2 4 0 R >>' + xo + ' >> /Contents ' + (pageNo(k) + 1) + ' 0 R >>');
      obj(pageNo(k) + 1, stream('', Buffer.from(pg.ops.join('\n'), 'latin1')));
    });
    const count = firstPage + this.pages.length * 2;      // highest object number + 1
    const xref = size;
    let x = 'xref\n0 ' + count + '\n0000000000 65535 f \n';
    for (let n = 1; n < count; n++) x += String(offsets[n]).padStart(10, '0') + ' 00000 n \n';
    push(x);
    push('trailer\n<< /Size ' + count + ' /Root 1 0 R /Info 5 0 R >>\nstartxref\n' + xref + '\n%%EOF\n');
    return Buffer.concat(chunks);
  }
}

module.exports = { PDF, PAGE_W, PAGE_H, textWidth, wrapText, toWinAnsi, decodePng, jpegInfo };
