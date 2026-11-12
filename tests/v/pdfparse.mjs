// A tiny PDF reader for the tests: checks structure (header, xref offsets, trailer, %%EOF, stream lengths) and extracts text.
import zlib from 'node:zlib';
export function parsePdf(buf) {
  const s = buf.toString('latin1');
  const errors = [];
  if (!s.startsWith('%PDF-1.4\n')) errors.push('header');
  if (!/%%EOF\n?$/.test(s)) errors.push('%%EOF not at the end');
  const sx = /startxref\n(\d+)\n%%EOF\n?$/.exec(s);
  if (!sx) { errors.push('no startxref'); return { errors }; }
  const xrefAt = Number(sx[1]);
  if (s.slice(xrefAt, xrefAt + 5) !== 'xref\n') errors.push('startxref does not point at xref');
  const m = /^xref\n0 (\d+)\n/.exec(s.slice(xrefAt));
  if (!m) { errors.push('xref header'); return { errors }; }
  const count = Number(m[1]);
  const entriesAt = xrefAt + m[0].length;
  const objs = {};
  for (let n = 0; n < count; n++) {
    const line = s.slice(entriesAt + n * 20, entriesAt + n * 20 + 20);
    if (!/^\d{10} \d{5} [nf] \n$/.test(line)) { errors.push('xref entry ' + n + ' is not 20 bytes: ' + JSON.stringify(line)); continue; }
    if (n === 0) continue;
    const off = Number(line.slice(0, 10));
    const hit = new RegExp('^' + n + ' 0 obj\\n').exec(s.slice(off, off + 20));
    if (!hit) { errors.push('object ' + n + ' is not at its xref offset ' + off); continue; }
    const end = s.indexOf('\nendobj\n', off);
    objs[n] = s.slice(off + hit[0].length, end);
    // stream length check
    const sm = /\/Length (\d+) >>\nstream\n/.exec(objs[n]);
    if (sm) {
      const start = off + hit[0].length + sm.index + sm[0].length;
      const len = Number(sm[1]);
      if (s.slice(start + len, start + len + 10) !== '\nendstream') errors.push('object ' + n + ' /Length is wrong');
      objs[n] = { dict: objs[n].slice(0, sm.index + sm[0].length), data: buf.subarray(start, start + len) };
    } else objs[n] = { dict: objs[n] };
  }
  const tr = /trailer\n<< \/Size (\d+) \/Root (\d+) 0 R/.exec(s);
  if (!tr || Number(tr[1]) !== count) errors.push('trailer /Size');
  if (tr && !/\/Type \/Catalog/.test(objs[Number(tr[2])].dict)) errors.push('/Root is not the catalog');
  const pages = Object.entries(objs).filter(([, o]) => /\/Type \/Page /.test(o.dict)).map(([n, o]) => ({ n: Number(n), dict: o.dict, content: objs[Number(/\/Contents (\d+) 0 R/.exec(o.dict)[1])].data.toString('latin1') }));
  const pagesObj = Object.values(objs).find((o) => /\/Type \/Pages /.test(o.dict));
  if (!pagesObj || Number(/\/Count (\d+)/.exec(pagesObj.dict)[1]) !== pages.length) errors.push('/Pages /Count');
  const images = Object.entries(objs).filter(([, o]) => /\/Subtype \/Image/.test(o.dict)).map(([n, o]) => ({ n: Number(n), dict: o.dict, data: o.data }));
  return { errors, objs, pages, images, count, size: buf.length };
}
/** The text shown on a page, strings joined by newlines, PDF escapes decoded to WinAnsi/latin1. */
export function pageText(content) {
  const out = [];
  for (const m of content.matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)) {
    out.push(m[1].replace(/\\([0-7]{3}|.)/g, (x, c) => (c.length === 3 ? String.fromCharCode(parseInt(c, 8)) : c)));
  }
  return out.join('\n');
}
export const allText = (p) => p.pages.map((x) => pageText(x.content)).join('\n');
export const inflateImage = (img) => zlib.inflateSync(img.data);
