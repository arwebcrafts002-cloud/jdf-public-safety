// Screenshots of every email preview in admin-email-previews/ (the same rendered HTML the staff Templates tab shows).
//   node tests/email/shots.mjs --out <dir> [--width 600] [--scale 2] [--only donation-receipt,auth-invite] [--dark]
// One headless Chrome, one page at a time. Images under /images/ load from the local images/ folder. Nothing is sent.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launch } from '../j/cdp.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i > 0 ? process.argv[i + 1] : d; };
const OUT = path.resolve(arg('out', path.join(os.tmpdir(), 'jdf-email-shots')));
const WIDTH = Number(arg('width', 600)), SCALE = Number(arg('scale', 2));
const ONLY = arg('only', '') ? arg('only').split(',') : null;
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'admin-email-previews/manifest.json'), 'utf8'));
const localImages = pathToFileURL(path.join(root, 'images')).href + '/';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jdf-email-shots-'));
fs.mkdirSync(OUT, { recursive: true });
const b = await launch();
try {
  for (const e of manifest.emails) {
    if (ONLY && !ONLY.includes(e.id)) continue;
    const p = JSON.parse(fs.readFileSync(path.join(root, 'admin-email-previews', e.id + '.json'), 'utf8'));
    const f = path.join(tmp, e.id + '.html');
    fs.writeFileSync(f, p.html.split('"/images/').join('"' + localImages));
    const size = await b.shot(pathToFileURL(f).href, path.join(OUT, e.id + '.png'), { width: WIDTH, scale: SCALE, dark: process.argv.includes('--dark'), mobile: WIDTH < 500 });
    console.log(e.id.padEnd(34) + WIDTH + ' x ' + size.height);
  }
} finally {
  await b.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
