// Lane N: a local stand-in for the site, for the staff app's demo mode and for screenshots.
//   node tests/n/demo-server.mjs [port]      then open http://localhost:<port>/admin.html?demo=1
// It serves the static files and runs the REAL api handlers (admin-tools, admin-people, email-campaign) against
// in-memory fake databases filled with invented data (tests/n/demo-data.mjs). There is no network access: fetch is
// replaced so nothing can reach Supabase, Resend or Square. Never run this on a server; it has no sign-in.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { buildDemo, FUND_LABELS } from './demo-data.mjs';
import { makeFakeDb, makeSender } from '../c/fake-db.mjs';
import { makeDb as makePeopleDb } from '../g/fake.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
Object.assign(process.env, { SUPABASE_URL: 'https://demo.invalid', SUPABASE_SERVICE_ROLE_KEY: 'demo-not-a-key', RESEND_API_KEY: 'demo', EMAIL_FROM: 'JDF <demo@example.org>', MAILING_ADDRESS: '100 Example Street, Los Angeles, CA', SITE_URL: 'http://localhost' });
globalThis.fetch = async () => { throw new Error('demo server: no network'); };

const toolsHandler = require('../../api/admin-tools.js');
const peopleHandler = require('../../api/admin-people.js');
const campaignHandler = require('../../api/email-campaign.js');
const ambassadorsHandler = require('../../api/ambassadors.js');   // lane campaign
const E = require('../../api/_lib/email.js');
const testimonialsHandler = require('../../api/testimonials.js');   // lane voices
import { makeFakeStorage } from '../voices/fake-storage.mjs';

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.json': 'application/json' };

async function seed(now) {
  const D = buildDemo(now);
  // Sent emails: real templates rendered with sample data, so the preview is a real message.
  const first = (e) => (D.people.find((p) => p.email === e) || {}).name || 'there';
  const render = async (template, data) => { try { return (await E.renderTemplate(template, data, { overrides: {} })).html; } catch (e) { return null; } };
  const p0 = D.donors[0], p3 = D.donors[3], p8 = D.donors[8];
  const rec = (d, g) => ({ first_name: d.first_name, amount: '$' + (g.amount_cents / 100).toFixed(2), date: 'November 3, 2026', receipt_date: 'November 3, 2026', frequency: g.frequency === 'monthly' ? 'Monthly gift' : 'One-time gift', receipt_id: 'R-' + g.id.slice(-6).toUpperCase(), fund: FUND_LABELS[g.fund], full_name: d.first_name + ' ' + d.last_name, donor_email: d.email, signer_name: 'The JDF Public Safety team', goods_statement: 'No goods or services were provided in exchange for this gift.' });
  const g0 = D.donations.filter((g) => g.donor_email === p0.email).sort((a, b) => (a.paid_at < b.paid_at ? 1 : -1));
  for (const g of g0.slice(0, 3)) {
    const data = rec(p0, g);
    D.addSend(p0.email, 'donation-receipt', 'Your JDF Public Safety gift receipt', Math.max(1, Math.round((now - new Date(g.paid_at)) / 86400e3)), { data, html: await render('donation-receipt', data) });
  }
  const approvedData = { first_name: p0.first_name, schedule_url: 'http://localhost/trainings.html' };
  D.addSend(p0.email, 'member-approved', 'You are approved to register for classes', 180, { data: approvedData, html: null });                 // older row: rebuilt from its data
  D.addSend(p0.email, 'training-signup-confirmation', 'You are registered', 150, { data: null, html: null });                                       // before 13 Nov 2026: nothing saved
  D.addSend(p0.email, 'monthly-safety-briefing', 'November safety briefing', 9, { data: null, html: '<html><body style="font-family:Arial;padding:24px"><h2>November safety briefing</h2><p>Sample text of a campaign email that was saved when it went out.</p></body></html>' });
  D.addSend(p3.email, 'donation-receipt', 'Your JDF Public Safety gift receipt', 14, { data: rec(p3, g0[0]), html: await render('donation-receipt', rec(p3, g0[0])) });
  D.addSend(p8.email, 'founders-welcome', 'Welcome to the Founders Club', 60, { status: 'failed', error: 'resend 422: invalid recipient (sample)', data: null, html: null });
  void first;

  // Lane campaign: the year-end campaign (started 30 days ago in the demo) and invented ambassadors. Some recent
  // completed gifts are credited to the approved ones, so the leaderboard and the staff screen have figures.
  const ambPeople = D.members.slice(0, 7).map((m) => m.profile);
  const ambRows = [
    ['Talia Kessler', 'approved', 'JDF patrols walked my kids home after a scary night on our street. I give because I have seen it work.', 500000],
    ['Marcus Okafor', 'approved', 'Our shop had two break-ins last year. Since the patrols started, none. Help me keep it that way.', 1000000],
    ['Noa Lindqvist', 'approved', '', 180000],
    ['Gabe Moreau', 'pending', 'I want to help my neighbors feel safe walking to services on Friday night.', 360000],
    ['Rina Castellano', 'pending', 'Raising money with my book club.', null],
    ['Eli Haddad', 'paused', 'Back after the holidays.', 250000],
    ['Sara Brennan', 'rejected', 'Test application.', null],
  ].map((a, i) => ({ id: 'aaaaaaaa-0000-4000-8000-' + String(i + 1).padStart(12, '0'), profile_id: ambPeople[i] ? ambPeople[i].id : D.staffId, slug: a[0].toLowerCase().replace(/[^a-z]+/g, '-'),
    display_name: a[0], bio: a[2], bio_hidden: false, photo_url: null, goal_cents: a[3], status: a[1], show_on_leaderboard: i !== 2, staff_note: null,
    created_at: D.iso(D.daysAgo(20 - i)), updated_at: D.iso(D.daysAgo(20 - i)), approved_at: a[1] === 'approved' || a[1] === 'paused' ? D.iso(D.daysAgo(18 - i)) : null }));
  const campaignStart = new Date(now.getTime() - 30 * 86400e3);
  const demoDonations = D.donations.map((g) => Object.assign({}, g));
  demoDonations.filter((g) => g.status === 'completed' && new Date(g.paid_at) >= campaignStart).forEach((g, i) => { if (i % 3 === 0) g.ambassador_id = ambRows[(i / 3) % 3].id; });

  // admin-tools database (staff via token "demo")
  const tools = makeFakeDb({
    profiles: D.profiles, training_tracks: D.tracks, training_sessions: D.sessions, session_locations: D.locations, registrations: D.registrations,
    donations: demoDonations, donors: D.donors, subscriptions: D.subscriptions, subscribers: D.subscribers, people: D.people,
    concern_reports: D.concerns, contact_messages: D.contact.concat(D.widget), profile_notes: [],
    funds: Object.keys(FUND_LABELS).map((slug, i) => ({ slug, label: FUND_LABELS[slug], description: null, sort: (i + 1) * 10, active: true })),
    giving_levels: [['founder', 'Founders Club', 360000, 10], ['shield', 'Shield', 180000, 20], ['guardian', 'Guardian', 61800, 30], ['supporter', 'Supporter', 36000, 40], ['friend', 'Friend', 18000, 50]]
      .map((l) => ({ slug: l[0], name: l[1], min_cents: l[2], items: 'Sticker and thank-you card', shirt: false, sort: l[3], active: true })),
    donation_settings: [{ id: true, founder_min_cents: 360000, hosted_checkout_url: 'https://checkout.square.site/merchant/DEMO/checkout/EXAMPLE' }],
    staff_audit: [],
    // Lane preorder: invented merch pre-orders for the staff Merch screen. Sample prices, example.org buyers.
    merch_items: [['hat', 'Supporter hat', 'Navy, structured, gold button and brim piping.', 3000, true, []], ['shirt', 'Supporter shirt', 'Navy tee with gold trim.', 2500, true, ['S', 'M', 'L', 'XL', '2XL']],
      ['sticker', 'Supporter sticker', 'Die-cut vinyl for a window, laptop or car.', 500, false, []], ['patches', 'Supporter patch set', 'Embroidered patches with the JDF shield.', null, false, []]]
      .map((m, i) => ({ slug: m[0], name: m[1], description: m[2], price_cents: m[3], preorder_open: m[4], has_sizes: m[5].length > 0, sizes: m[5], sort: (i + 1) * 10, active: true })),
    merch_settings: [{ id: true, merch_tax_rate_bps: 0, merch_shipping_cents: 600 }],
    campaigns: [{ slug: 'year-end-2026', title: 'Year-end campaign 2026', goal_cents: 25000000, starts_at: campaignStart.toISOString(), ends_at: '2027-01-01T07:59:59.000Z', offline_cents: 0, offline_donors: 0, active: true, updated_at: campaignStart.toISOString() }],
    ambassadors: ambRows, donation_intents: [], testimonials: [],
    // Lane invite: invented invitations in every state (example.org addresses), one member referrer, and no opt-outs.
    ambassador_invites: [['Casey Sample', 'casey@example.org', 'sent', 2, false], ['Jordan Sample', 'jordan@example.org', 'opened', 4, false], ['Riley Sample', 'riley@example.org', 'joined', 6, true],
      ['Avery Sample', 'avery@example.org', 'applied', 8, true], ['Morgan Sample', 'morgan@example.org', 'approved', 12, false], ['Quinn Sample', 'quinn@example.org', 'revoked', 9, false]]
      .map((r, i) => ({ id: 'cccccccc-0000-4000-8000-' + String(i + 1).padStart(12, '0'), email: r[1], name: r[0], note: null, invited_by_staff: r[4] ? null : D.staffId, invited_by_member: r[4] ? ambPeople[0].id : null, referral_code: null,
        token_hash: String(i + 1).repeat(64).slice(0, 64), status: r[2], skip_reason: null, send_count: 1, created_at: D.iso(D.daysAgo(r[3])), sent_at: D.iso(D.daysAgo(r[3])), last_sent_at: D.iso(D.daysAgo(r[3])),
        opened_at: ['opened', 'joined', 'applied', 'approved'].includes(r[2]) ? D.iso(D.daysAgo(r[3] - 1)) : null, joined_profile_id: null, revoked_at: r[2] === 'revoked' ? D.iso(D.daysAgo(1)) : null })),
    member_referral_codes: [], ambassador_invite_optouts: [],
    merch_orders: [
      [1, 'paid', 0, [['hat', 'Supporter hat', null, 1, 3000], ['shirt', 'Supporter shirt', 'L', 2, 2500]]], [2, 'paid', 3, [['shirt', 'Supporter shirt', 'M', 1, 2500]]],
      [4, 'fulfilled', 8, [['hat', 'Supporter hat', null, 2, 3000]]], [6, 'paid', 11, [['shirt', 'Supporter shirt', 'XL', 1, 2500], ['shirt', 'Supporter shirt', 'S', 1, 2500]]],
      [9, 'cancelled', 14, [['hat', 'Supporter hat', null, 1, 3000]]], [12, 'refunded', 17, [['shirt', 'Supporter shirt', '2XL', 1, 2500]]], [0, 'pending', 20, [['hat', 'Supporter hat', null, 1, 3000]]],
    ].map(([days, status, d, lines], i) => {
      const who = D.donors[d], sub = lines.reduce((s, l) => s + l[3] * l[4], 0), at = D.iso(D.daysAgo(days));
      return { id: ((i + 3) * 0x1f3a5b7).toString(16).padStart(8, '0').slice(-8) + '-0000-4000-8000-' + String(i + 1).padStart(12, '0'), created_at: at, updated_at: at, status, buyer_name: who.first_name + ' ' + who.last_name, email: who.email, phone: who.phone || null,
        ship_address1: (100 + i * 7) + ' Example Street', ship_address2: null, ship_city: 'Los Angeles', ship_state: 'CA', ship_postal: '90035', ship_country: 'US',
        items: lines.map((l) => ({ slug: l[0], name: l[1], size: l[2], qty: l[3], unit_cents: l[4] })), subtotal_cents: sub, shipping_cents: 600, tax_cents: 0, tax_rate_bps: 0, total_cents: sub + 600, currency: 'USD',
        square_payment_id: status === 'pending' ? null : 'demo-merch-' + (i + 1), idempotency_key: 'bbbbbbbb-0000-4000-8000-' + String(i + 1).padStart(12, '0'), profile_id: null, notes: i === 1 ? 'Asked to hold shipping until January.' : null,
        paid_at: status === 'pending' ? null : at, fulfilled_at: status === 'fulfilled' ? D.iso(D.daysAgo(1)) : null, cancelled_at: status === 'cancelled' ? at : null,
        refunded_cents: status === 'refunded' ? sub + 600 : 0, refunded_at: status === 'refunded' ? at : null, confirmation_sent_at: status === 'pending' ? null : at };
    }),
  });
  tools.addUser('demo', { id: D.staffId, email: 'staff.demo@example.org', email_confirmed_at: now.toISOString(), last_sign_in_at: now.toISOString() });
  const second = D.profiles.find((p) => p.email === 'second.staff@example.org');
  tools.addUser('second', { id: second.id, email: second.email, email_confirmed_at: now.toISOString(), last_sign_in_at: D.iso(D.daysAgo(2)) });
  for (const m of D.members) tools.addUser('m-' + m.profile.id, { id: m.profile.id, email: m.profile.email, email_confirmed_at: m.confirmed ? m.profile.created_at : null, last_sign_in_at: m.confirmed ? m.profile.created_at : null });

  // Lane dedupe: invented duplicates for the People screen. "Brandon Ostfeld" gave with two email addresses (one has a member
  // account): a same-name pair for staff to check. the fifth demo donor has a second donor record whose address differs only by a capital letter (People already shows one person; two donor records): a certain pair. They live only in the People database, so the other demo screens are unchanged.
  const mkDonor = (id, email, first, last, phone, days) => ({ id: '33333333-4444-4555-8666-' + id, email, first_name: first, last_name: last, phone, sms_consent: false, created_at: D.iso(D.daysAgo(days)) });
  const mkGift = (id, donor, days, cents) => ({ id: '55555555-4444-4555-8666-' + id, donor_id: donor.id, donor_email: donor.email, paid_at: D.iso(D.daysAgo(days)), amount_cents: cents, refunded_cents: 0, currency: 'USD', status: 'completed', frequency: 'once', fund: 'general', source: 'website', is_anonymous: false, receipt_url: null, square_payment_id: 'demo-dup-' + id, subscription_id: null, founder_number: null, payment_method: 'card', payment_label: 'Visa ending 4242', fee_cents: 0, fee_covered: false });
  const mkPerson = (d, gifts, extra) => Object.assign({ email: d.email, name: d.first_name + ' ' + d.last_name, phone: d.phone, tags: ['Donor'], staff_tags: [], founder_number: null, member_status: null, profile_id: null, gifts: gifts.length,
    lifetime_cents: gifts.reduce((a, g) => a + g.amount_cents, 0), this_year_cents: gifts.reduce((a, g) => a + g.amount_cents, 0), first_gift_at: gifts[gifts.length - 1].paid_at, last_gift_at: gifts[0].paid_at, active_monthly_cents: 0, subscriptions: 0, funds: ['general'],
    classes: 0, newsletter: false, alerts_opt_in: false, messages: 0, widget_messages: 0, concerns: 0, note: '', merged_from: [], last_message_at: null }, extra || {});
  const b1 = mkDonor('000000000001', 'brandon.ostfeld@example.org', 'Brandon', 'Ostfeld', '(555) 010-4477', 120), b2 = mkDonor('000000000002', 'bostfeld@example.net', 'Brandon', 'Ostfeld', '', 40);
  const base = D.donors[4];   // the same address as an existing donor, written with capitals
  const cDup = mkDonor('000000000003', base.email.charAt(0).toUpperCase() + base.email.slice(1), base.first_name, base.last_name, '', 25);
  const dupGifts = [mkGift('000000000001', b1, 100, 5000), mkGift('000000000002', b1, 60, 10000), mkGift('000000000003', b2, 12, 2500)].concat([Object.assign(mkGift('000000000004', cDup, 9, 3000), { donor_email: base.email })]);   // People keys gifts by the lower-case address
  const dupDonors = [b1, b2, cDup];
  const dupPeople = [mkPerson(b1, dupGifts.filter((g) => g.donor_id === b1.id)), mkPerson(b2, dupGifts.filter((g) => g.donor_id === b2.id), { member_status: 'approved', profile_id: '66666666-4444-4555-8666-000000000001', tags: ['Donor', 'Member: approved'] })]
    ;
  // The database function merge_donors (db/dedupe.sql) in miniature, so the demo's Merge buttons do something.
  const mergeDonorsDemo = (b, t) => {
    if (b.p_keep === b.p_drop) throw Object.assign(new Error('same_donor'), { code: 'P0001' });
    const k = t.donors.find((x) => x.id === b.p_keep), d = t.donors.find((x) => x.id === b.p_drop);
    if (!k || !d) throw Object.assign(new Error('not_found'), { code: 'P0001' });
    const moved = {};
    for (const tb of ['donations', 'subscriptions']) { let n = 0; for (const r of t[tb]) if (r.donor_id === d.id) { r.donor_id = k.id; n++; } if (n) moved[tb] = n; }
    k.alternate_emails = Array.from(new Set((k.alternate_emails || []).concat(d.alternate_emails || [], [d.email.toLowerCase()]))).filter((x) => x !== k.email.toLowerCase());
    if (!k.phone && d.phone) k.phone = d.phone; else if (d.phone && d.phone !== k.phone) k.alternate_phones = (k.alternate_phones || []).concat([d.phone.replace(/\D/g, '')]);
    t.donors.splice(t.donors.indexOf(d), 1);
    const pk = t.people.find((x) => x.email === k.email), pd = t.people.find((x) => x.email === d.email);
    if (pk && pd) {
      pk.gifts += pd.gifts; pk.lifetime_cents += pd.lifetime_cents; pk.this_year_cents += pd.this_year_cents; pk.subscriptions += pd.subscriptions; pk.active_monthly_cents += pd.active_monthly_cents;
      if (pd.last_gift_at && (!pk.last_gift_at || pd.last_gift_at > pk.last_gift_at)) pk.last_gift_at = pd.last_gift_at;
      if (pd.first_gift_at && (!pk.first_gift_at || pd.first_gift_at < pk.first_gift_at)) pk.first_gift_at = pd.first_gift_at;
      if (!pk.profile_id && pd.profile_id) { pk.profile_id = pd.profile_id; pk.member_status = pd.member_status; pk.tags = pk.tags.concat(pd.tags.filter((x) => !pk.tags.includes(x))); }
      pk.merged_from = (pk.merged_from || []).concat([pd.email]);
      t.people.splice(t.people.indexOf(pd), 1);
    }
    t.people_merges.push({ from_email: d.email.toLowerCase(), into_email: k.email.toLowerCase() });
    return { keep: k.id, drop: d.id, keep_email: k.email, drop_email: d.email, moved, alternate_emails: k.alternate_emails, alternate_phones: k.alternate_phones || [] };
  };

  // admin-people database
  const peopleDb = makePeopleDb({
    people: D.people.concat(dupPeople), people_merges: [], people_tags: [{ email: D.donors[0].email, tag: 'Board contact' }, { email: D.donors[3].email, tag: 'Event volunteer' }], people_notes: [],
    donors: D.donors.concat(dupDonors), donations: D.donations.concat(dupGifts), subscriptions: D.subscriptions, profiles: D.profiles, registrations: D.registrations, training_sessions: D.sessions,
    contact_messages: D.contact.concat(D.widget), concern_reports: D.concerns, subscribers: D.subscribers.map((s) => Object.assign({}, s, { status: s.confirmed_at && !s.unsubscribed_at ? 'confirmed' : s.status })),
    funds: Object.keys(FUND_LABELS).map((slug) => ({ slug, label: FUND_LABELS[slug] })), email_sends: D.sends, training_settings: [{ id: true, address_reveal_hours: 24 }], staff_audit: [],
  }, { rpcs: { person_key: (b) => String(b.p).toLowerCase(), merge_donors: mergeDonorsDemo } });

  const campaigns = [
    { id: '99999999-0000-4000-8000-000000000001', name: 'November briefing', template: 'monthly-safety-briefing', subject: 'November safety briefing', body_md: 'Hello {{first_name}},\n\nSample text.', merge: {}, status: 'sent', scheduled_at: null, started_at: D.iso(D.daysAgo(9)), sent_at: D.iso(D.daysAgo(9)), recipient_count: 14, sent_count: 14, failed_count: 0, created_at: D.iso(D.daysAgo(12)), updated_at: D.iso(D.daysAgo(9)) },
    { id: '99999999-0000-4000-8000-000000000002', name: 'December briefing', template: 'monthly-safety-briefing', subject: 'December safety briefing', body_md: 'Draft text.', merge: {}, status: 'draft', scheduled_at: null, started_at: null, sent_at: null, recipient_count: 0, sent_count: 0, failed_count: 0, created_at: D.iso(D.daysAgo(1)), updated_at: D.iso(D.daysAgo(1)) },
  ];
  return { D, tools, peopleDb, campaigns, send: makeSender(), storage: makeFakeStorage({ autoUpload: true }).storage };
}

function wrap(res) {
  return {
    setHeader: (k, v) => res.setHeader(k, v),
    status(c) { res.statusCode = c; return this; },
    json(b) { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(b)); },
    send(b) { res.end(typeof b === 'string' ? b : JSON.stringify(b)); },
  };
}

export async function start(port = 0) {
  const now = new Date();
  const W = await seed(now);
  const staffReq = async () => ({ ok: true, userId: W.D.staffId, email: 'staff.demo@example.org' });
  // The composer API reads campaigns and the subscriber count from Supabase; answer those two from memory.
  E.requireStaff = staffReq;
  E.confirmedCount = async () => 14;
  E.emailConfigured = () => true;
  E.sb = async (p) => (/email_campaigns/.test(p) ? { ok: true, status: 200, data: W.campaigns } : { ok: true, status: 200, data: [] });

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname.startsWith('/api/')) {
        let body = '';
        for await (const c of req) body += c;
        req.body = body ? JSON.parse(body) : {};
        req.query = Object.fromEntries(url.searchParams);
        const w = wrap(res);
        if (url.pathname === '/api/admin-tools') return await toolsHandler(req, w, { ctx: { db: W.tools, send: W.send, now: () => new Date(), storage: W.storage, sendGapMs: 0 } });
        if (url.pathname === '/api/admin-people') return await peopleHandler(req, w, { ctx: { db: W.peopleDb }, requireStaff: staffReq });
        if (url.pathname === '/api/email-campaign') return await campaignHandler(req, w);
        if (url.pathname === '/api/ambassadors') return await ambassadorsHandler(req, w, { ctx: { db: W.tools, send: W.send, now: () => new Date(), storage: W.storage, sendGapMs: 0 } });
        if (url.pathname === '/api/testimonials') return await testimonialsHandler(req, w, { ctx: { db: W.tools } });
        res.statusCode = 404; return res.end('{"ok":false,"error":"not_in_demo"}');
      }
      let file = decodeURIComponent(url.pathname);
      if (file === '/') file = '/admin.html';
      const full = path.join(ROOT, file);
      if (!full.startsWith(ROOT) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) { res.statusCode = 404; return res.end('not found'); }
      res.setHeader('Content-Type', MIME[path.extname(full)] || 'application/octet-stream');
      res.setHeader('Cache-Control', 'no-store');
      res.end(fs.readFileSync(full));
    } catch (e) { res.statusCode = 500; res.end(String(e && e.stack || e)); }
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  const p = server.address().port;
  return { server, port: p, url: 'http://localhost:' + p, close: () => new Promise((r) => server.close(r)), world: W };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const s = await start(Number(process.argv[2]) || 4173);
  console.log('Staff app demo: ' + s.url + '/admin.html?demo=1');
}
