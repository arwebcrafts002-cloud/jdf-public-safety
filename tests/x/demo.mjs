// Lane X: the lane N demo server (tests/n/demo-server.mjs: invented @example.org data, the REAL api handlers on
// in-memory databases, no network) with two additions for the tag screens:
//   1. In the demo, "people" is a fixed table, not the database view. Here every write to people_tags copies the
//      tags back onto the people rows, the way the real view (db/crm.sql) shows them, so a bulk change is visible.
//   2. A few more invented staff tags, so the tag filter has something to show.
//   node tests/x/demo.mjs [port]      then open http://localhost:<port>/admin.html?demo=1#people
import { pathToFileURL } from 'node:url';
import { start } from '../n/demo-server.mjs';

export const EXTRA_TAGS = ['Event volunteer', 'Thank-you call', 'Major gift prospect', 'Call back'];

export async function startX(port = 0, { seed = true } = {}) {
  const srv = await start(port);
  const db = srv.world.peopleDb;
  if (seed) {
    const people = db.t.people.slice().sort((a, b) => (a.email < b.email ? -1 : 1));
    const add = (email, tag) => { if (!db.t.people_tags.some((r) => r.email === email && r.tag === tag)) db.t.people_tags.push({ email, tag }); };
    people.forEach((p, i) => {
      if (i % 9 === 0) add(p.email, 'Event volunteer');
      if (i % 11 === 0) add(p.email, 'Thank-you call');
      if (i % 23 === 0) add(p.email, 'Major gift prospect');
      if (i % 31 === 0) add(p.email, 'Call back');
    });
    srv.world.D.donors.slice(0, 5).forEach((d) => add(d.email, 'Board contact'));
  }
  const sync = () => {
    const by = {};
    for (const r of db.t.people_tags) (by[r.email] = by[r.email] || []).push(r.tag);
    for (const p of db.t.people) p.staff_tags = (by[p.email] || []).slice().sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
  };
  sync();
  const rest = db.rest;
  db.rest = async (path, o) => {
    const r = await rest(path, o);
    if (/^people_tags\b/.test(path) && o && o.method && o.method !== 'GET') sync();
    return r;
  };
  return srv;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const s = await startX(Number(process.argv[2]) || 4174);
  console.log('Staff app demo with tags: ' + s.url + '/admin.html?demo=1#people');
}
