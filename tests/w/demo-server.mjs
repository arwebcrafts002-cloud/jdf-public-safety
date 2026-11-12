// Lane W: the staff app demo of lane N (tests/n/demo-server.mjs) with calendar data added: who each session is for,
// its type, a draft, two sessions scheduled to post later and a cancelled one. Same rules as lane N's: it binds to
// 127.0.0.1, fetch is replaced so nothing reaches Supabase, Resend or Square, and demo mode works on localhost only.
//   node tests/w/demo-server.mjs [port]      then open http://127.0.0.1:<port>/admin.html?demo=1#classes
// The member app demo runs from the same server: http://127.0.0.1:<port>/account.html?demo=1#classes
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { start as startStaffDemo } from '../n/demo-server.mjs';

const require = createRequire(import.meta.url);
const T = require('../../api/training-notify.js').lib;

// An instant at a Los Angeles wall-clock time, `days` days from `now`.
function laAt(now, days, hm) {
  const date = T.laWall(new Date(now.getTime() + days * 86400e3)).date;
  return T.laToUtc(date, hm);
}

export async function start(port = 0) {
  const s = await startStaffDemo(port);
  const now = new Date();
  const t = s.world.tools.tables;
  const track = (slug) => t.training_tracks.find((x) => x.slug === slug) || t.training_tracks[0];
  for (const x of t.training_sessions) {
    const tr = t.training_tracks.find((k) => k.id === x.track_id) || {};
    x.audience = /women/.test(tr.slug) ? 'women' : /kids/.test(tr.slug) ? 'kids' : 'everyone';
    x.category = /awareness/.test(tr.slug) ? 'situational-awareness' : 'self-defense';
    x.publish_at = null;
  }
  const add = (o) => {
    const start = laAt(now, o.days, o.at);
    const row = {
      id: '77777777-0000-4000-8000-' + String(100000000000 + t.training_sessions.length), track_id: track(o.track).id, title: o.title,
      starts_at: start.toISOString(), ends_at: new Date(start.getTime() + o.mins * 60000).toISOString(), capacity: o.capacity, price_cents: 0,
      status: o.status || 'scheduled', area: o.area, audience: o.audience, category: o.category, publish_at: o.publish ? laAt(now, o.publish, '09:00').toISOString() : null,
      created_at: now.toISOString(), updated_at: now.toISOString(), cancelled_at: o.status === 'cancelled' ? now.toISOString() : null,
    };
    t.training_sessions.push(row);
    t.session_locations.push({ session_id: row.id, venue: 'Sample community hall', address: '100 Example Street', arrival_notes: 'Sample note.' });
    return row;
  };
  add({ track: 'situational-awareness', title: 'Neighborhood safety night', days: 3, at: '19:00', mins: 90, capacity: 40, area: 'Pico-Robertson', audience: 'everyone', category: 'community-event', status: 'draft' });
  add({ track: 'self-defense-women', title: 'Self-defense for men', days: 11, at: '18:30', mins: 90, capacity: 12, area: 'Beverlywood', audience: 'men', category: 'self-defense' });
  add({ track: 'self-defense-kids', title: 'Teen martial arts', days: 13, at: '16:00', mins: 60, capacity: 12, area: 'Beverlywood', audience: 'teens', category: 'martial-arts', publish: 8 });
  add({ track: 'situational-awareness', title: 'Firearms safety basics', days: 20, at: '10:00', mins: 120, capacity: 8, area: 'Pico-Robertson', audience: 'everyone', category: 'firearms-safety', publish: 6 });
  add({ track: 'situational-awareness', title: 'Safety walk for seniors', days: 7, at: '10:00', mins: 60, capacity: 15, area: 'Pico-Robertson', audience: 'seniors', category: 'situational-awareness', status: 'cancelled' });
  return s;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const s = await start(Number(process.argv[2]) || 4174);
  console.log('Staff calendar demo: http://127.0.0.1:' + s.port + '/admin.html?demo=1#classes');
  console.log('Member calendar demo: http://127.0.0.1:' + s.port + '/account.html?demo=1#classes');
}
