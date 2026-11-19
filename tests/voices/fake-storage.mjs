// A stand-in for Supabase Storage REST, for offline tests and the demo server: nothing leaves the process.
// It records what was asked, hands out signed upload links, and "holds" a file at a path once markUploaded(path) is called.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const S = require('../../api/_lib/storage.js');

export function makeFakeStorage({ autoUpload = false, size = 1000, mimetype = '' } = {}) {
  const files = new Map(), calls = [], deleted = [];
  const fetchImpl = async (url, o = {}) => {
    const path = url.replace(/^https:\/\/demo\.invalid\/storage\/v1/, '');
    calls.push({ method: o.method || 'GET', path, headers: o.headers, body: o.body ? JSON.parse(o.body) : undefined });
    const reply = (status, j) => ({ ok: status < 300, status, text: async () => JSON.stringify(j) });
    let m;
    if ((m = /^\/object\/upload\/sign\/media\/(.+)$/.exec(path))) {
      if (autoUpload) files.set(m[1], { size, mimetype });
      return reply(200, { url: '/object/upload/sign/media/' + m[1] + '?token=tok' });
    }
    if (path === '/object/list/media') {
      const b = JSON.parse(o.body), name = b.search, full = b.prefix + '/' + name, f = files.get(full);
      return reply(200, f ? [{ name, metadata: { size: f.size, mimetype: f.mimetype || undefined } }] : []);
    }
    if (path === '/object/media' && o.method === 'DELETE') { JSON.parse(o.body).prefixes.forEach((p) => { deleted.push(p); files.delete(p); }); return reply(200, []); }
    return reply(404, { message: 'not found' });
  };
  const storage = S.make({ SUPABASE_URL: 'https://demo.invalid', SUPABASE_SERVICE_ROLE_KEY: 'demo-not-a-key' }, fetchImpl);
  return { storage, files, calls, deleted, markUploaded: (p, f = {}) => files.set(p, Object.assign({ size, mimetype }, f)), fetchImpl };
}
