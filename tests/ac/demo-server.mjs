// Lane AC: a local stand-in for the gallery, for demo mode and screenshots. Never run this on a server.
//   node tests/ac/demo-server.mjs [port]
//   then open http://localhost:<port>/gallery.html?demo=1, /index.html?demo=1 and /admin.html?demo=1#gallery
// It is lane N's staff demo (tests/n/demo-server.mjs: static files plus the real staff APIs on invented data) with:
//   /api/admin-gallery   the REAL handler, talking to tests/ac/fake-supabase.mjs instead of Supabase
//   /rest/v1/*, /storage/v1/*   that same fake, so the public page runs its real code against the demo origin
//   /__demo/state?empty=1|0     visitors see no photos and no press (for the empty-state screenshot)
// Photos are the site's own images (images/*.jpg) with sample captions. Nothing here reaches the network.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { start as startStaffDemo } from '../n/demo-server.mjs';
import { makeSupabase, SERVICE_KEY } from './fake-supabase.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
const galleryHandler = require('../../api/admin-gallery.js');

// Width and height from a JPEG's frame header.
function jpegSize(buf) {
  let i = 2;
  while (i < buf.length) {
    if (buf[i] !== 0xff) { i++; continue; }
    const m = buf[i + 1], len = buf.readUInt16BE(i + 2);
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
    i += 2 + len;
  }
  return { width: 1600, height: 1067 };
}

const id = (n) => '6a11e000-0000-4000-8000-' + String(n).padStart(12, '0');
// [image, album, caption, alt, published, consent, days ago]. Sample captions only: nothing here is a real event.
const PHOTOS = [
  ['home-hero-city-team.jpg', 'patrol', 'Sample caption: the patrol team before an evening shift.', 'A group of uniformed JDF patrol officers standing together on a city street', true, true, 3],
  ['training-classroom-instructor.jpg', 'training', 'Sample caption: an instructor-led class for community members.', 'An instructor speaks to a class seated in a training room', true, true, 6],
  ['community-outreach-center.jpg', 'community', 'Sample caption: neighbors at a community outreach evening.', 'Neighbors and JDF staff talking inside a community center', true, true, 9],
  ['field-coordination-team.jpg', 'events', 'Sample caption: a coordination briefing before a community event.', 'Officers gathered around a table during a briefing', true, true, 12],
  ['support-officer-vehicle.jpg', 'patrol', 'Sample caption: a marked unit on a neighborhood street.', 'A JDF officer standing beside a marked patrol vehicle', true, true, 15],
  ['technology-control-room.jpg', 'patrol', 'Sample caption: dispatch keeps watch around the clock.', 'Dispatchers at desks with several screens in a control room', true, true, 20],
  ['about-officer-radio-city.jpg', 'patrol', '', 'A JDF officer speaking on a radio on a city sidewalk', true, true, 24],
  ['advisory-board-room.jpg', 'events', 'Sample caption: a planning meeting.', 'People seated around a long table in a meeting room', true, true, 30],
  ['report-officer-desk.jpg', 'community', 'Sample caption: the team answering messages from neighbors.', 'An officer working at a desk with a laptop', true, true, 41],
  ['training-hero-field-drill.jpg', 'training', 'Sample caption: waiting for permission from a parent.', 'Participants in an outdoor training drill', false, false, 1],
  ['operational-models-patrol-scene.jpg', 'patrol', '', '', false, false, 2],
  ['donate-tier-comms.jpg', 'community', 'Sample caption: permission given, alt text added, not published yet.', 'An officer at a desk reviewing a report', false, true, 4],
];
const PRESS = [
  ['Sample headline: a news story about JDF Public Safety', 'Example Daily (sample)', 'https://example.com/sample-story-1', 5, 'jdf-master-fleet.jpg', true],
  ['Sample headline: neighbors and patrol in Pico-Robertson', 'Example Radio (sample)', 'https://example.org/sample-story-2', 19, null, true],
  ['Sample headline: a community safety evening', 'Example Weekly (sample)', 'https://example.net/sample-story-3', 46, 'community-outreach-center.jpg', true],
  ['Sample headline: a draft that is not shown yet', 'Example News (sample)', 'https://example.com/sample-story-4', 2, null, false],
];

function seed(sb, now) {
  const day = (n) => new Date(now.getTime() - n * 86400e3).toISOString().slice(0, 10);
  PHOTOS.forEach((p, i) => {
    const bytes = fs.readFileSync(path.join(ROOT, 'images', p[0])), size = jpegSize(bytes);
    const full = 'photos/2026/' + id(i + 1) + '.jpg', thumb = 'photos/2026/' + id(i + 1) + '-sm.jpg';
    sb.putFile(full, bytes); sb.putFile(thumb, bytes);
    sb.T.gallery_photos.push({ id: id(i + 1), storage_path: full, thumb_path: thumb, caption: p[2], alt: p[3], album: p[1], taken_on: day(p[6]), width: size.width, height: size.height,
      published: p[4], sort: (i + 1) * 10, consent_confirmed: p[5], consent_confirmed_by: null, consent_confirmed_at: p[5] ? now.toISOString() : null, created_by: null,
      created_at: new Date(now.getTime() - p[6] * 86400e3).toISOString(), updated_at: now.toISOString(), published_at: p[4] ? now.toISOString() : null });
  });
  PRESS.forEach((x, i) => {
    let thumb = null;
    if (x[4]) { thumb = 'press/' + id(100 + i) + '.jpg'; sb.putFile(thumb, fs.readFileSync(path.join(ROOT, 'images', x[4]))); }
    sb.T.press_items.push({ id: id(100 + i), headline: x[0], outlet: x[1], url: x[2], published_on: day(x[3]), thumbnail_path: thumb, published: x[5], created_by: null, created_at: now.toISOString(), updated_at: now.toISOString() });
  });
}

export async function start(port = 0) {
  const s = await startStaffDemo(port);
  const now = new Date();
  const staffId = s.world.D.staffId;
  const origins = ['http://localhost:' + s.port, 'http://127.0.0.1:' + s.port];
  const sb = makeSupabase({
    origin: origins[0], origins,
    users: { demo: { id: staffId, email: 'staff.demo@example.org', email_confirmed_at: now.toISOString() } },
    tables: { profiles: [{ id: staffId, email: 'staff.demo@example.org', full_name: 'Demo Staff', role: 'staff', status: 'approved' }] },
  });
  seed(sb, now);
  const state = { empty: false };

  const laneN = s.server.listeners('request')[0];
  s.server.removeAllListeners('request');
  s.server.on('request', async (req, res) => {
    try {
      const url = new URL(req.url, origins[0]);
      const host = 'http://' + (req.headers.host || 'localhost:' + s.port);
      if (url.pathname === '/__demo/state') {
        state.empty = url.searchParams.get('empty') === '1';
        res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify(state));
      }
      if (url.pathname === '/api/admin-gallery') {
        const chunks = []; for await (const c of req) chunks.push(c);
        const raw = Buffer.concat(chunks).toString('utf8');
        const w = { setHeader: (k, v) => res.setHeader(k, v), status(c) { res.statusCode = c; return this; }, json(b) { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(b)); return this; } };
        // The staff app's demo token is "demo"; the fake Auth knows it as the demo staff member.
        return await galleryHandler({ method: req.method, headers: req.headers, body: raw ? JSON.parse(raw) : {} }, w,
          { env: { SUPABASE_URL: origins.includes(host) ? host : origins[0], SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY }, fetch: sb.fetch });
      }
      if (url.pathname.startsWith('/rest/v1/') || url.pathname.startsWith('/storage/v1/')) {
        const chunks = []; for await (const c of req) chunks.push(c);
        const h = {}; Object.entries(req.headers).forEach(([k, v]) => { h[k.toLowerCase()] = String(v); });
        const anonRead = h.apikey && h.apikey !== SERVICE_KEY && (req.method === 'GET' || url.pathname === '/storage/v1/object/sign/gallery');
        if (state.empty && anonRead && !url.pathname.startsWith('/storage/v1/object/sign/gallery/')) { res.setHeader('Content-Type', 'application/json'); return res.end('[]'); }
        const r = sb.handle(req.method, url.pathname + url.search, h, Buffer.concat(chunks));
        res.writeHead(r.status, r.headers);
        return res.end(r.body);
      }
      return laneN(req, res);
    } catch (e) { res.statusCode = 500; res.end(String((e && e.stack) || e)); }
  });
  return Object.assign(s, { sb, state, origins });
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const s = await start(Number(process.argv[2]) || 4180);
  console.log('Public gallery: ' + s.url + '/gallery.html?demo=1');
  console.log('Home strip:     ' + s.url + '/index.html?demo=1#recent-photos');
  console.log('Staff view:     ' + s.url + '/admin.html?demo=1#gallery');
}
