// Sample mode: abstract "profile photos" for a few invented sample ambassadors (sample-data/avatars/*.png).
//   node tools/sample/avatars.mjs        (tools/sample/build.mjs runs it too)
//
// These are NOT pictures of anyone: each one is a soft two-colour gradient with two blurred light spots, drawn here
// pixel by pixel from a fixed seed, so the files are the same every time. They only show how a page looks when an
// ambassador has uploaded a photo. No faces, no real people, no AI image generation. No dependencies (node:zlib only).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const AVATAR_DIR = path.join(ROOT, 'sample-data', 'avatars');
export const AVATAR_BASE = 'https://www.lajdf.com/sample-data/avatars/';   // js/sample-mode.js serves these from the page's own origin

// slug -> [from colour, to colour, light spot colour, angle in degrees]. Navy, teal, plum and rust, each lifted by the site's gold.
export const SAMPLE_AVATARS = {
  'noam-shalev': ['#12307a', '#4a7fc1', '#f0a52a', 35],
  'dana-cohen': ['#145a63', '#7fb7a4', '#f3d9a4', 120],
  'shirin-hakimi': ['#5b3a6e', '#c98d6a', '#f0c27b', 210],
  'tamar-benayoun': ['#8a4b1f', '#e2a356', '#fff1d6', 300],
  'maya-goldberg': ['#0b1329', '#3b6ea8', '#e59a0e', 160],
};

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

/** A size x size RGB PNG: a linear gradient at `angle`, two soft light spots, and a faint vignette. */
export function avatarPng([from, to, spot, angle], size = 192) {
  const A = hex(from), B = hex(to), S = hex(spot);
  const rad = (angle * Math.PI) / 180, dx = Math.cos(rad), dy = Math.sin(rad);
  const spots = [[0.28 + 0.2 * dx, 0.3 + 0.15 * dy, 0.34, 0.55], [0.74 - 0.15 * dy, 0.7 + 0.1 * dx, 0.26, 0.32]];
  const raw = Buffer.alloc(size * (size * 3 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0;   // filter: none
    for (let x = 0; x < size; x++) {
      const u = x / (size - 1), v = y / (size - 1);
      const t = Math.min(1, Math.max(0, 0.5 + ((u - 0.5) * dx + (v - 0.5) * dy) * 0.95));
      let c = mix(A, B, t * t * (3 - 2 * t));
      for (const [sx, sy, r, k] of spots) {
        const d = Math.hypot(u - sx, v - sy) / r;
        if (d < 1) c = mix(c, S, k * Math.pow(1 - d * d, 2));
      }
      const vig = Math.hypot(u - 0.5, v - 0.5) * 0.22;
      c = c.map((ch) => ch * (1 - vig));
      const o = y * (size * 3 + 1) + 1 + x * 3;
      raw[o] = Math.round(c[0]); raw[o + 1] = Math.round(c[1]); raw[o + 2] = Math.round(c[2]);
    }
  }
  // PNG filter 1 (Sub) on every row: smooth gradients compress to a fraction of the size.
  const stride = size * 3 + 1;
  for (let y = 0; y < size; y++) {
    const r0 = y * stride;
    raw[r0] = 1;
    for (let i = stride - 1; i >= 4; i--) raw[r0 + i] = (raw[r0 + i] - raw[r0 + i - 3]) & 0xff;
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

export function writeAvatars() {
  fs.mkdirSync(AVATAR_DIR, { recursive: true });
  const out = {};
  for (const [slug, spec] of Object.entries(SAMPLE_AVATARS)) {
    const file = path.join(AVATAR_DIR, slug + '.png');
    fs.writeFileSync(file, avatarPng(spec));
    out[slug] = fs.statSync(file).size;
  }
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) console.log('avatars: ' + JSON.stringify(writeAvatars()));
