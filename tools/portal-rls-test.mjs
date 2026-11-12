// Proves the member-portal access rules on the real JDF Supabase project, then deletes everything it made.
// Prints results only; never prints a key.
import { loadEnv } from 'file:///C:/Users/Brand/OneDrive/Documents/Claude/Projects/JDF-Public-Safety/tools/lib.mjs';
const env = loadEnv();
const URL = env.SUPABASE_URL, PUB = env.SUPABASE_PUBLISHABLE_KEY, SEC = env.SUPABASE_SECRET_KEY;
const tag = 'zz-test-' + Date.now();
const results = [];
const check = (name, ok, extra = '') => { results.push(ok); console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (extra ? '   ' + extra : '')); };

async function api(path, { method = 'GET', key = PUB, bearer, body, prefer } = {}) {
  const headers = { apikey: key, 'Content-Type': 'application/json' };
  if (bearer) headers.Authorization = 'Bearer ' + bearer;
  if (prefer) headers.Prefer = prefer;
  const r = await fetch(URL + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { /* not json */ }
  return { status: r.status, json: j, text: t };
}
const svc = (path, o = {}) => api(path, { key: SEC, ...o });

const users = {};
async function makeUser(label, approve) {
  const email = tag + '-' + label + '@example.com', password = 'Test-' + Math.random().toString(36).slice(2) + 'Aa1!';
  const c = await svc('/auth/v1/admin/users', { method: 'POST', body: { email, password, email_confirm: true, user_metadata: { full_name: 'Test ' + label } } });
  if (!c.json || !c.json.id) throw new Error('could not create ' + label + ': ' + c.status + ' ' + c.text.slice(0, 200));
  const login = await api('/auth/v1/token?grant_type=password', { body: { email, password }, method: 'POST' });
  if (!login.json || !login.json.access_token) throw new Error('could not sign in ' + label + ': ' + login.status);
  users[label] = { id: c.json.id, token: login.json.access_token, email };
  if (approve) await svc('/rest/v1/profiles?id=eq.' + c.json.id, { method: 'PATCH', body: { status: 'approved' }, prefer: 'return=minimal' });
}

let sessionId, trackId;
try {
  await makeUser('approved', true);
  await makeUser('pending', false);
  await makeUser('other', true);

  const prof = await svc('/rest/v1/profiles?select=id,status,role&id=eq.' + users.approved.id);
  check('new account gets a profile row, member role', prof.json && prof.json[0] && prof.json[0].role === 'member');
  const pend = await svc('/rest/v1/profiles?select=status&id=eq.' + users.pending.id);
  check('new account starts as pending', pend.json && pend.json[0] && pend.json[0].status === 'pending');

  trackId = (await svc('/rest/v1/training_tracks?select=id&limit=1')).json[0].id;
  const s = await svc('/rest/v1/training_sessions', { method: 'POST', prefer: 'return=representation', body: { track_id: trackId, title: tag, starts_at: new Date(Date.now() + 5 * 864e5).toISOString(), capacity: 1, status: 'scheduled', area: 'Test area' } });
  sessionId = s.json[0].id;
  await svc('/rest/v1/session_locations', { method: 'POST', prefer: 'return=minimal', body: { session_id: sessionId, venue: 'SECRET VENUE', address: 'SECRET ADDRESS' } });

  // visitors
  const anonSess = await api('/rest/v1/training_sessions?select=id&id=eq.' + sessionId);
  check('visitor (no login) cannot read the schedule', anonSess.status === 401 || anonSess.status === 403 || (Array.isArray(anonSess.json) && anonSess.json.length === 0), 'HTTP ' + anonSess.status);
  const anonLoc = await api('/rest/v1/session_locations?select=*');
  check('visitor cannot read locations', anonLoc.status === 401 || anonLoc.status === 403 || (Array.isArray(anonLoc.json) && anonLoc.json.length === 0), 'HTTP ' + anonLoc.status);

  // pending member
  const pSess = await api('/rest/v1/training_sessions?select=id&id=eq.' + sessionId, { bearer: users.pending.token });
  check('pending member cannot see the schedule', Array.isArray(pSess.json) && pSess.json.length === 0);
  const pReg = await api('/rest/v1/rpc/register_for_session', { method: 'POST', bearer: users.pending.token, body: { p_session: sessionId } });
  check('pending member cannot register', pReg.status >= 400 && /not_approved/.test(pReg.text), pReg.text.slice(0, 80));
  const pLoc = await api('/rest/v1/session_locations?select=*', { bearer: users.pending.token });
  check('pending member cannot read locations', Array.isArray(pLoc.json) && pLoc.json.length === 0);

  // approved member
  const aSess = await api('/rest/v1/training_sessions?select=id&id=eq.' + sessionId, { bearer: users.approved.token });
  check('approved member sees the schedule', Array.isArray(aSess.json) && aSess.json.length === 1);
  const aLoc0 = await api('/rest/v1/session_locations?select=*', { bearer: users.approved.token });
  check('approved member WITHOUT a seat cannot read the location', Array.isArray(aLoc0.json) && aLoc0.json.length === 0);
  const reg = await api('/rest/v1/rpc/register_for_session', { method: 'POST', bearer: users.approved.token, body: { p_session: sessionId } });
  check('approved member registers and gets a confirmed seat', reg.status === 200 && reg.json === 'confirmed', 'got ' + JSON.stringify(reg.json));
  const aLoc1 = await api('/rest/v1/session_locations?select=venue,address', { bearer: users.approved.token });
  check('after registering, the member CAN read the location', Array.isArray(aLoc1.json) && aLoc1.json.length === 1);

  // another approved member, no seat, session now full
  const oLoc = await api('/rest/v1/session_locations?select=*', { bearer: users.other.token });
  check('a different approved member still cannot read that location', Array.isArray(oLoc.json) && oLoc.json.length === 0);
  const oReg = await api('/rest/v1/rpc/register_for_session', { method: 'POST', bearer: users.other.token, body: { p_session: sessionId } });
  check('second member goes to the waitlist when the class is full', oReg.json === 'waitlist', 'got ' + JSON.stringify(oReg.json));
  const oLoc2 = await api('/rest/v1/session_locations?select=*', { bearer: users.other.token });
  check('a waitlisted member cannot read the location', Array.isArray(oLoc2.json) && oLoc2.json.length === 0);
  const others = await api('/rest/v1/registrations?select=user_id', { bearer: users.other.token });
  check('members see only their own registrations', Array.isArray(others.json) && others.json.every((r) => r.user_id === users.other.id));
  const profs = await api('/rest/v1/profiles?select=id', { bearer: users.other.token });
  check('members see only their own profile', Array.isArray(profs.json) && profs.json.length === 1 && profs.json[0].id === users.other.id);

  // privilege escalation attempts
  const esc = await api('/rest/v1/profiles?id=eq.' + users.pending.id, { method: 'PATCH', bearer: users.pending.token, prefer: 'return=representation', body: { status: 'approved', role: 'staff' } });
  const after = await svc('/rest/v1/profiles?select=status,role&id=eq.' + users.pending.id);
  check('a member cannot approve themselves or become staff', after.json[0].status === 'pending' && after.json[0].role === 'member', 'HTTP ' + esc.status);
  const notes = await api('/rest/v1/profile_notes?select=*', { bearer: users.approved.token });
  check('members cannot read staff notes', notes.status >= 400 || (Array.isArray(notes.json) && notes.json.length === 0));
  const staffRpc = await api('/rest/v1/rpc/staff_members', { method: 'POST', bearer: users.approved.token, body: {} });
  check('members get nothing from the staff member list', Array.isArray(staffRpc.json) ? staffRpc.json.length === 0 : staffRpc.status >= 400);
  const donors = await api('/rest/v1/donation_intents?select=*', { bearer: users.approved.token });
  check('members cannot read donation records', donors.status >= 400);

  // blocking a member cancels the seat and removes access
  await svc('/rest/v1/profiles?id=eq.' + users.approved.id, { method: 'PATCH', body: { status: 'blocked' }, prefer: 'return=minimal' });
  const regAfter = await svc('/rest/v1/registrations?select=status&user_id=eq.' + users.approved.id);
  check('blocking a member cancels their seat', regAfter.json[0] && regAfter.json[0].status === 'cancelled');
  const bLoc = await api('/rest/v1/session_locations?select=*', { bearer: users.approved.token });
  check('a blocked member can no longer read the location', Array.isArray(bLoc.json) && bLoc.json.length === 0);
} catch (e) {
  console.log('ERROR ' + e.message); results.push(false);
} finally {
  if (sessionId) await svc('/rest/v1/training_sessions?id=eq.' + sessionId, { method: 'DELETE', prefer: 'return=minimal' });
  for (const u of Object.values(users)) await svc('/auth/v1/admin/users/' + u.id, { method: 'DELETE' });
  for (const t of ['contact_messages?email=eq.setup-test@example.com', 'subscribers?email=eq.setup-test@example.com', 'donation_intents?email=eq.setup-test@example.com', 'concern_reports?description=ilike.*Safe to delete*']) await svc('/rest/v1/' + t, { method: 'DELETE', prefer: 'return=minimal' });
  const left = await svc('/rest/v1/profiles?select=id&email=like.' + tag + '*');
  console.log('\ncleanup: test profiles left = ' + (left.json ? left.json.length : '?'));
  console.log(results.filter(Boolean).length + ' of ' + results.length + ' checks passed');
  process.exitCode = results.every(Boolean) ? 0 : 1;
}
