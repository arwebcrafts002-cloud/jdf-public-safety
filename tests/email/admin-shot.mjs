// Screenshot of the staff Email > Templates tab in demo mode (invented data, no network, no sign-in).
//   node tests/email/admin-shot.mjs --out <dir> [--id donation-receipt]
// Starts tests/n/demo-server.mjs on a free port, takes a desktop and a phone screenshot, and stops it again.
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { launch } from '../j/cdp.mjs';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i > 0 ? process.argv[i + 1] : d; };
const OUT = path.resolve(arg('out', os.tmpdir())), ID = arg('id', '');
const PORT = 4700 + Math.floor(Math.random() * 200);
const srv = spawn(process.execPath, [path.join(root, 'tests/n/demo-server.mjs'), String(PORT)], { stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 1500));
const b = await launch();
try {
  const hash = '#email/templates' + (ID ? '/' + ID : '');
  for (const [name, width, mobile] of [['admin-templates-desktop', 1440, false], ['admin-templates-phone', 390, true]]) {
    const size = await b.shot('http://localhost:' + PORT + '/admin.html?demo=1&shot=' + name + hash, path.join(OUT, name + (ID ? '-' + ID : '') + '.png'), { width, scale: 1, mobile, settle: 2500 });
    console.log(name, width + ' x ' + size.height);
  }
} finally { await b.close(); srv.kill(); }
