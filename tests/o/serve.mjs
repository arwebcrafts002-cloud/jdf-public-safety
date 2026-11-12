// Lane O: a tiny static file server for the repo, bound to 127.0.0.1 only. No dependencies.
// Used by tests/o/shots.mjs; can also be run by hand:  node tests/o/serve.mjs [port]
// Then open http://127.0.0.1:<port>/account.html?demo=1 (demo mode works on localhost and 127.0.0.1 only).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json' };

export function serve(port = 0) {
  const server = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/') p = '/index.html';
    if (!path.extname(p) && fs.existsSync(path.join(ROOT, p + '.html'))) p += '.html';   // like Vercel cleanUrls
    const file = path.join(ROOT, p);
    if (!file.startsWith(ROOT + path.sep) || /[\\/]\.(env|git)/.test(file) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('not found');
    }
    // /api/* is not served here: in demo mode the page never calls it, outside demo mode it answers 404 as a static host would.
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, port: server.address().port })));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const { port } = await serve(Number(process.argv[2]) || 8787);
  console.log('serving ' + ROOT + ' on http://127.0.0.1:' + port + '  (Ctrl+C to stop)');
}
