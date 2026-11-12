// Proves the member-portal and staff-tool access rules on the real JDF Supabase project, then deletes
// everything it made. Prints results only; never prints a key.
//
//   JDF_ENV_FILE=path/to/.env node tools/portal-rls-test.mjs
//
// The env file needs SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY and SUPABASE_SECRET_KEY (KEY=VALUE lines).
// Optional: JDF_API_BASE=https://<preview-or-local-site> also checks /api/admin-tools and /api/training-notify.
//
// Checks marked [C] need the lane C SQL (db/training.sql re-run, db/admin.sql). If that is not applied yet
// they print SKIP and the run ends with exit code 2, so a missing step is never mistaken for a pass.
// Checks marked [A] need lane A's db/funds.sql and are skipped (not failed) when those tables do not exist.
import fs from 'node:fs';

function loadEnv(file) {
  const out = {};
  if (!file || !fs.existsSync(file)) return out;
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}
const env = Object.assign(loadEnv(process.env.JDF_ENV_FILE), Object.fromEntries(['JDF_API_BASE'].filter((k) => process.env[k]).map((k) => [k, process.env[k]])));
const URL_ = env.SUPABASE_URL, PUB = env.SUPABASE_PUBLISHABLE_KEY, SEC = env.SUPABASE_SECRET_KEY;
if (!URL_ || !PUB || !SEC) {
  console.error('Set JDF_ENV_FILE to a file with SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY and SUPABASE_SECRET_KEY.');
  process.exit(1);
}

const tag = 'zz-test-' + Date.now();
const H = 3600e3;
const results = { pass: 0, fail: 0, skip: 0 };
const check = (name, ok, extra = '') => { results[ok ? 'pass' : 'fail']++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (extra ? '   ' + extra : '')); };
const skip = (name, why) => { results.skip++; console.log('SKIP  ' + name + '   (' + why + ')'); };
let laneC = false, adminSql = false;
const checkC = (name, ok, extra) => (laneC ? check('[C] ' + name, ok, extra) : skip('[C] ' + name, 'db/training.sql not re-applied yet'));

async function api(path, { method = 'GET', key = PUB, bearer, body, prefer } = {}) {
  const headers = { apikey: key, 'Content-Type': 'application/json' };
  if (bearer) headers.Authorization = 'Bearer ' + bearer;
  if (prefer) headers.Prefer = prefer;
  const r = await fetch(URL_ + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { /* not json */ }
  return { status: r.status, json: j, text: t };
}
const svc = (path, o = {}) => api(path, { key: SEC, ...o });
const denied = (r) => r.status === 401 || r.status === 403 || r.status === 404 || (Array.isArray(r.json) && r.json.length === 0);
const deniedWrite = (r) => r.status >= 400 || (Array.isArray(r.json) && r.json.length === 0);

const users = {};
async function makeUser(label, approve, role) {
  const email = tag + '-' + label + '@example.com', password = 'Test-' + Math.random().toString(36).slice(2) + 'Aa1!';
  const c = await svc('/auth/v1/admin/users', { method: 'POST', body: { email, password, email_confirm: true, user_metadata: { full_name: 'Test ' + label } } });
  if (!c.json || !c.json.id) throw new Error('could not create ' + label + ': HTTP ' + c.status);
  users[label] = { id: c.json.id, email };
  const login = await api('/auth/v1/token?grant_type=password', { body: { email, password }, method: 'POST' });
  if (!login.json || !login.json.access_token) throw new Error('could not sign in ' + label + ': HTTP ' + login.status);
  users[label].token = login.json.access_token;
  const patch = {};
  if (approve) patch.status = 'approved';
  if (role) patch.role = role;
  if (Object.keys(patch).length) await svc('/rest/v1/profiles?id=eq.' + c.json.id, { method: 'PATCH', body: patch, prefer: 'return=minimal' });
}

const sessions = [];
async function makeSession(label, hoursAhead, capacity) {
  const s = await svc('/rest/v1/training_sessions', { method: 'POST', prefer: 'return=representation', body: { track_id: trackId, title: tag + '-' + label, starts_at: new Date(Date.now() + hoursAhead * H).toISOString(), capacity, status: 'scheduled', area: 'Test area' } });
  if (!s.json || !s.json[0]) throw new Error('could not create session ' + label + ': HTTP ' + s.status);
  const id = s.json[0].id;
  sessions.push(id);
  await svc('/rest/v1/session_locations', { method: 'POST', prefer: 'return=minimal', body: { session_id: id, venue: 'SECRET VENUE ' + label, address: 'SECRET ADDRESS ' + label } });
  return id;
}
const reg = (who, id) => api('/rest/v1/rpc/register_for_session', { method: 'POST', bearer: users[who].token, body: { p_session: id } });
const unreg = (who, id) => api('/rest/v1/rpc/cancel_registration', { method: 'POST', bearer: users[who].token, body: { p_session: id } });
const seesLoc = async (who, id) => { const r = await api('/rest/v1/session_locations?select=venue,address&session_id=eq.' + id, { bearer: users[who].token }); return Array.isArray(r.json) && r.json.length === 1; };
// promoted_at and reminder_sent_at exist only once db/training.sql is re-applied.
const regRow = async (who, id) => ((await svc('/rest/v1/registrations?select=status,notified_at' + (laneC ? ',promoted_at,reminder_sent_at' : '') + '&session_id=eq.' + id + '&user_id=eq.' + users[who].id)).json || [])[0] || {};

let trackId;
try {
  laneC = (await svc('/rest/v1/training_sessions?select=reveal_at&limit=1')).status === 200 &&
    (await svc('/rest/v1/registrations?select=promoted_at,reminder_sent_at&limit=1')).status === 200;
  adminSql = (await svc('/rest/v1/staff_audit?select=id&limit=1')).status === 200;
  console.log('lane C training SQL applied: ' + (laneC ? 'yes' : 'NO') + '   db/admin.sql applied: ' + (adminSql ? 'yes' : 'NO') + '\n');

  await makeUser('approved', true);
  await makeUser('pending', false);
  await makeUser('other', true);
  await makeUser('waiter', true);
  await makeUser('staff', true, 'staff');

  const prof = await svc('/rest/v1/profiles?select=id,status,role&id=eq.' + users.approved.id);
  check('new account gets a profile row, member role', prof.json && prof.json[0] && prof.json[0].role === 'member');
  const pend = await svc('/rest/v1/profiles?select=status&id=eq.' + users.pending.id);
  check('new account starts as pending', pend.json && pend.json[0] && pend.json[0].status === 'pending');

  trackId = (await svc('/rest/v1/training_tracks?select=id&slug=eq.self-defense')).json[0].id;
  const tracks = await api('/rest/v1/training_tracks?select=slug');
  checkC('kids and women self-defense types exist and are public', Array.isArray(tracks.json) && ['self-defense-kids', 'self-defense-women'].every((s) => tracks.json.some((t) => t.slug === s)));

  const far = await makeSession('far', 5 * 24, 1);     // five days out: address not yet visible
  const near = await makeSession('near', 2, 1);        // two hours out: inside the 24-hour window
  const cap = await makeSession('cap', 3 * 24, 1);     // for the capacity and blocking tests

  // ---------------- visitors ----------------
  check('visitor (no login) cannot read the schedule', denied(await api('/rest/v1/training_sessions?select=id&id=eq.' + far)));
  check('visitor cannot read locations', denied(await api('/rest/v1/session_locations?select=*')));
  for (const t of ['donors', 'donations', 'donation_intents', 'subscribers', 'subscriptions', 'concern_reports', 'contact_messages', 'profiles', 'registrations', 'profile_notes']) {
    check('visitor cannot read ' + t, denied(await api('/rest/v1/' + t + '?select=*&limit=1')));
  }
  if (adminSql) check('[C] visitor cannot read staff_audit', denied(await api('/rest/v1/staff_audit?select=*&limit=1')));
  else skip('[C] visitor cannot read staff_audit', 'db/admin.sql not applied yet');

  // ---------------- pending member ----------------
  const pSess = await api('/rest/v1/training_sessions?select=id&id=eq.' + far, { bearer: users.pending.token });
  check('pending member cannot see the schedule', Array.isArray(pSess.json) && pSess.json.length === 0);
  const pReg = await reg('pending', far);
  check('pending member cannot register', pReg.status >= 400 && /not_approved/.test(pReg.text), pReg.text.slice(0, 80));
  check('pending member cannot read locations', !(await seesLoc('pending', near)));

  // ---------------- approved member and the reveal window ----------------
  const aSess = await api('/rest/v1/training_sessions?select=id&id=eq.' + far, { bearer: users.approved.token });
  check('approved member sees the schedule', Array.isArray(aSess.json) && aSess.json.length === 1);
  check('approved member WITHOUT a seat cannot read the location', !(await seesLoc('approved', near)) && !(await seesLoc('approved', far)));
  const r1 = await reg('approved', far);
  check('approved member registers and gets a confirmed seat', r1.status === 200 && r1.json === 'confirmed', 'got ' + JSON.stringify(r1.json));
  if (laneC) {
    checkC('a confirmed seat 5 days ahead does NOT show the address yet', !(await seesLoc('approved', far)));
    const ra = await api('/rest/v1/training_sessions?select=starts_at,reveal_at&id=eq.' + far, { bearer: users.approved.token });
    const row = ra.json && ra.json[0];
    checkC('reveal_at is 24 hours before the start', !!row && new Date(row.starts_at) - new Date(row.reveal_at) === 24 * H, row ? row.reveal_at : 'HTTP ' + ra.status);
    const hrs = await api('/rest/v1/rpc/address_reveal_hours', { method: 'POST', bearer: users.approved.token, body: {} });
    checkC('address_reveal_hours() is 24', hrs.json === 24, 'got ' + hrs.text.slice(0, 40));
  } else {
    check('after registering, the member CAN read the location (rule before lane C)', await seesLoc('approved', far));
  }
  const r2 = await reg('approved', near);
  check('approved member registers for the class two hours away', r2.json === 'confirmed', 'got ' + JSON.stringify(r2.json));
  check('inside the window, the confirmed member CAN read the location', await seesLoc('approved', near));

  // ---------------- another approved member, waitlist ----------------
  check('a different approved member cannot read that location', !(await seesLoc('other', near)));
  const oReg = await reg('other', near);
  check('second member goes to the waitlist when the class is full', oReg.json === 'waitlist', 'got ' + JSON.stringify(oReg.json));
  check('a waitlisted member cannot read the location, even inside the window', !(await seesLoc('other', near)));
  const others = await api('/rest/v1/registrations?select=user_id', { bearer: users.other.token });
  check('members see only their own registrations', Array.isArray(others.json) && others.json.length > 0 && others.json.every((r) => r.user_id === users.other.id));
  const profs = await api('/rest/v1/profiles?select=id', { bearer: users.other.token });
  check('members see only their own profile', Array.isArray(profs.json) && profs.json.length === 1 && profs.json[0].id === users.other.id);

  // ---------------- members cannot write around the rules ----------------
  const esc = await api('/rest/v1/profiles?id=eq.' + users.pending.id, { method: 'PATCH', bearer: users.pending.token, prefer: 'return=representation', body: { status: 'approved', role: 'staff' } });
  const after = await svc('/rest/v1/profiles?select=status,role&id=eq.' + users.pending.id);
  check('a member cannot approve themselves or become staff', after.json[0].status === 'pending' && after.json[0].role === 'member', 'HTTP ' + esc.status);
  await api('/rest/v1/registrations?session_id=eq.' + near + '&user_id=eq.' + users.other.id, { method: 'PATCH', bearer: users.other.token, prefer: 'return=representation', body: { status: 'confirmed' } });
  check('a waitlisted member cannot set their own seat to confirmed', (await regRow('other', near)).status === 'waitlist');
  check('a member cannot add a session', deniedWrite(await api('/rest/v1/training_sessions', { method: 'POST', bearer: users.approved.token, prefer: 'return=representation', body: { track_id: trackId, title: tag + '-hack', starts_at: new Date(Date.now() + 9e8).toISOString() } })));
  check('a member cannot change a session', deniedWrite(await api('/rest/v1/training_sessions?id=eq.' + far, { method: 'PATCH', bearer: users.approved.token, prefer: 'return=representation', body: { capacity: 99 } })));
  check('a member cannot write a location', deniedWrite(await api('/rest/v1/session_locations?session_id=eq.' + far, { method: 'PATCH', bearer: users.approved.token, prefer: 'return=representation', body: { address: 'x' } })));
  check('members cannot read staff notes', denied(await api('/rest/v1/profile_notes?select=*', { bearer: users.approved.token })));
  const staffRpc = await api('/rest/v1/rpc/staff_members', { method: 'POST', bearer: users.approved.token, body: {} });
  check('members get nothing from the staff member list', Array.isArray(staffRpc.json) ? staffRpc.json.length === 0 : staffRpc.status >= 400);
  const promo = await api('/rest/v1/rpc/promote_waitlist', { method: 'POST', bearer: users.approved.token, body: { p_session: near } });
  checkC('a member cannot call promote_waitlist()', promo.status >= 400, 'HTTP ' + promo.status);
  for (const t of ['donors', 'donations', 'donation_intents', 'subscribers', 'subscriptions', 'concern_reports', 'contact_messages']) {
    check('members cannot read ' + t, denied(await api('/rest/v1/' + t + '?select=*&limit=1', { bearer: users.approved.token })));
  }
  if (adminSql) {
    check('[C] members cannot read staff_audit', denied(await api('/rest/v1/staff_audit?select=*&limit=1', { bearer: users.approved.token })));
    check('[C] staff cannot read staff_audit with their own login either (server only)', denied(await api('/rest/v1/staff_audit?select=*&limit=1', { bearer: users.staff.token })));
  } else skip('[C] staff_audit is server-only', 'db/admin.sql not applied yet');

  // ---------------- lane A tables: members may not write them ----------------
  for (const t of ['funds', 'giving_levels', 'donation_settings']) {
    const exists = (await svc('/rest/v1/' + t + '?select=*&limit=1')).status === 200;
    if (!exists) { skip('[A] members cannot change ' + t, 'table not created yet'); continue; }
    const ins = await api('/rest/v1/' + t, { method: 'POST', bearer: users.approved.token, prefer: 'return=representation', body: {} });
    const upd = await api('/rest/v1/' + t, { method: 'PATCH', bearer: users.approved.token, prefer: 'return=representation', body: {} });
    const anonUpd = await api('/rest/v1/' + t, { method: 'PATCH', prefer: 'return=representation', body: {} });
    check('[A] members and visitors cannot change ' + t, deniedWrite(ins) && deniedWrite(upd) && deniedWrite(anonUpd), 'HTTP ' + ins.status + '/' + upd.status + '/' + anonUpd.status);
  }

  // ---------------- staff ----------------
  check('staff see the location of every session, before the window too', await seesLoc('staff', far));
  const sm = await api('/rest/v1/rpc/staff_members', { method: 'POST', bearer: users.staff.token, body: {} });
  check('staff get the member list', Array.isArray(sm.json) && sm.json.some((m) => m.id === users.pending.id));
  const note = await api('/rest/v1/profile_notes', { method: 'POST', bearer: users.staff.token, prefer: 'return=minimal', body: { profile_id: users.pending.id, note: 'test note' } });
  const readNote = await api('/rest/v1/profile_notes?select=note&profile_id=eq.' + users.pending.id, { bearer: users.staff.token });
  check('staff can write and read staff notes', note.status < 300 && readNote.json && readNote.json[0] && readNote.json[0].note === 'test note', 'HTTP ' + note.status);

  // ---------------- waitlist promotion (the database does it) ----------------
  await unreg('approved', near);
  const op = await regRow('other', near);
  checkC('when a confirmed member cancels, the longest-waiting member is promoted', op.status === 'confirmed' && !!op.promoted_at && op.notified_at === null, JSON.stringify(op));
  checkC('the promoted member can now read the location', laneC && await seesLoc('other', near));
  check('the member who cancelled can no longer read the location', !(await seesLoc('approved', near)));

  // capacity raised by staff
  await reg('approved', cap);
  const wReg = await reg('waiter', cap);
  check('a third class: second member waits', wReg.json === 'waitlist', 'got ' + JSON.stringify(wReg.json));
  await svc('/rest/v1/training_sessions?id=eq.' + cap, { method: 'PATCH', prefer: 'return=minimal', body: { capacity: 2 } });
  const wp = await regRow('waiter', cap);
  checkC('raising the seat count promotes the waitlist', wp.status === 'confirmed' && !!wp.promoted_at, JSON.stringify(wp));

  // blocking a confirmed member promotes the next one
  const o2 = await reg('other', cap);
  checkC('class full again: a third member waits', o2.json === 'waitlist', 'got ' + JSON.stringify(o2.json));

  // moving a class further out hides the address again; cancelling hides it
  const before = (await svc('/rest/v1/training_sessions?select=updated_at&id=eq.' + near)).json[0] || {};
  await svc('/rest/v1/training_sessions?id=eq.' + near, { method: 'PATCH', prefer: 'return=minimal', body: { starts_at: new Date(Date.now() + 3 * 24 * H).toISOString() } });
  checkC('moving the class 3 days out hides the address again', laneC && !(await seesLoc('other', near)));
  const moved = (await svc('/rest/v1/training_sessions?select=updated_at&id=eq.' + near)).json[0] || {};
  checkC('editing a session moves updated_at on', !!moved.updated_at && moved.updated_at !== before.updated_at);
  await svc('/rest/v1/training_sessions?id=eq.' + near, { method: 'PATCH', prefer: 'return=minimal', body: { starts_at: new Date(Date.now() + 2 * H).toISOString() } });
  checkC('moved back inside the window, the confirmed member sees it again', laneC && await seesLoc('other', near));
  await svc('/rest/v1/training_sessions?id=eq.' + near, { method: 'PATCH', prefer: 'return=minimal', body: { status: 'cancelled' } });
  check('a cancelled class shows no address to members', !(await seesLoc('other', near)));
  const cx = (await svc('/rest/v1/training_sessions?select=cancelled_at&id=eq.' + near)).json;
  checkC('cancelling stamps cancelled_at', !!(cx && cx[0] && cx[0].cancelled_at));

  // ---------------- blocking ----------------
  await svc('/rest/v1/profiles?id=eq.' + users.approved.id, { method: 'PATCH', body: { status: 'blocked' }, prefer: 'return=minimal' });
  const regAfter = await svc('/rest/v1/registrations?select=status&user_id=eq.' + users.approved.id);
  check('blocking a member cancels their seats', Array.isArray(regAfter.json) && regAfter.json.length > 0 && regAfter.json.every((r) => r.status === 'cancelled'));
  const op2 = await regRow('other', cap);
  checkC('a seat freed by blocking goes to the next member waiting', op2.status === 'confirmed' && !!op2.promoted_at, JSON.stringify(op2));
  check('a blocked member can no longer read any location', !(await seesLoc('approved', far)) && !(await seesLoc('approved', cap)));
  const bReg = await reg('approved', far);
  check('a blocked member cannot register', bReg.status >= 400, 'HTTP ' + bReg.status);

  // ---------------- the site's own functions (optional) ----------------
  if (env.JDF_API_BASE) {
    const base = env.JDF_API_BASE.replace(/\/+$/, '');
    const post = async (path, token, body) => {
      const r = await fetch(base + path, { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}), body: JSON.stringify(body) });
      let j = null; try { j = await r.json(); } catch { /* not json */ }
      return { status: r.status, json: j };
    };
    check('API: admin-tools refuses a call with no token', (await post('/api/admin-tools', null, { action: 'me' })).status === 401);
    check('API: admin-tools refuses a member', (await post('/api/admin-tools', users.other.token, { action: 'me' })).status === 403);
    check('API: admin-tools refuses a member asking for donations', (await post('/api/admin-tools', users.other.token, { action: 'donations.list' })).status === 403);
    const me = await post('/api/admin-tools', users.staff.token, { action: 'me' });
    check('API: admin-tools accepts staff', me.status === 200 && me.json && me.json.ok, 'HTTP ' + me.status);
    checkC('API: staff see the reveal hours from the database', me.json && me.json.reveal_hours === 24);
    const mem = await post('/api/admin-tools', users.staff.token, { action: 'members.list', q: tag });
    check('API: staff member list includes the test accounts', mem.status === 200 && mem.json.members.length >= 4, 'HTTP ' + mem.status);
    check('API: training-notify refuses a bad request', (await post('/api/training-notify', null, {})).status >= 400);
  } else {
    skip('API checks', 'set JDF_API_BASE to a deployed preview to include them');
  }
} catch (e) {
  console.log('ERROR ' + e.message); results.fail++;
} finally {
  for (const id of sessions) await svc('/rest/v1/training_sessions?id=eq.' + id, { method: 'DELETE', prefer: 'return=minimal' });
  for (const u of Object.values(users)) await svc('/auth/v1/admin/users/' + u.id, { method: 'DELETE' });
  if (adminSql && Object.keys(users).length) await svc('/rest/v1/staff_audit?actor_id=in.(' + Object.values(users).map((u) => u.id).join(',') + ')', { method: 'DELETE', prefer: 'return=minimal' });
  const leftP = await svc('/rest/v1/profiles?select=id&email=like.' + tag + '*');
  const leftS = await svc('/rest/v1/training_sessions?select=id&title=like.' + tag + '*');
  console.log('\ncleanup: test profiles left = ' + (leftP.json ? leftP.json.length : '?') + ', test sessions left = ' + (leftS.json ? leftS.json.length : '?'));
  console.log(results.pass + ' passed, ' + results.fail + ' failed, ' + results.skip + ' skipped');
  if (results.skip && !results.fail) console.log('Skipped checks need SQL that is not applied yet. Apply it and run again.');
  process.exitCode = results.fail ? 1 : results.skip && !laneC ? 2 : 0;
}
