// Lane N: invented data for the staff app's demo mode (admin.html?demo=1 on localhost).
// Every person here is made up and every address is @example.org. Nothing is real, nothing here goes to a deployed site.
// buildDemo(now) returns plain tables; tests/n/demo-server.mjs loads them into the in-memory fake databases.

const FIRST = ['Dana', 'Eli', 'Noa', 'Micah', 'Rina', 'Avi', 'Talia', 'Gabe', 'Sara', 'Leo', 'Hana', 'Omar', 'Priya', 'Marcus', 'Lena', 'Josh', 'Maya', 'Ben', 'Ruth', 'Sam', 'Tess', 'Nate', 'Iris', 'Paul', 'June', 'Vic', 'Wren', 'Ari', 'Tova', 'Jonah'];
const LAST = ['Whitfield', 'Okafor', 'Lindqvist', 'Banerjee', 'Castellano', 'Moreau', 'Ostrowski', 'Haddad', 'Brennan', 'Takahashi', 'Delgado', 'Sinclair', 'Volkov', 'Abara', 'Fenwick', 'Marlowe', 'Quinn', 'Rosen', 'Hartley', 'Novak', 'Adeyemi', 'Kessler', 'Duarte', 'Perlman', 'Soto', 'Ellery', 'Mizrahi', 'Garner', 'Lund', 'Bishop'];
// Lane R: more invented names, so the lists need several pages (People about 312 rows, Donations, Messages,
// Approvals, one class with more than 25 attendees, a donor with a year of briefing emails).
const MORE_FIRST = ['Ada', 'Bram', 'Cleo', 'Dov', 'Esme', 'Finn', 'Gita', 'Hugo', 'Ines', 'Jude', 'Kira', 'Lars', 'Mina', 'Nico', 'Odile', 'Pia', 'Quentin', 'Rosa', 'Silas', 'Thea', 'Uri', 'Vera', 'Wade', 'Xena', 'Yara', 'Zane', 'Alma', 'Bo', 'Cyrus', 'Dalia'];
const MORE_LAST = ['Ashby', 'Barlow', 'Corrigan', 'Dunmore', 'Eastwick', 'Farrow', 'Galloway', 'Holloway', 'Ingram', 'Jarvis', 'Kendrick', 'Lockwood', 'Merriman', 'Northcott', 'Oakley', 'Pemberton', 'Radcliffe', 'Sterling', 'Thornbury', 'Underhill', 'Vance', 'Whitlock', 'Yardley', 'Ainsworth', 'Blackwood'];
const FUNDS = ['general', 'patrol', 'k9', 'vehicles', 'comms', 'bike', 'training'];
const AMOUNTS = [2500, 5000, 5000, 10000, 10000, 18000, 25000, 36000, 36000, 61800, 100000];

function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
const pick = (r, a) => a[Math.floor(r() * a.length)];
let n = 0;
const uuid = () => '11111111-2222-4333-8444-' + (++n).toString(16).padStart(12, '0');
const laParts = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);

export function buildDemo(now = new Date()) {
  n = 0;
  const r = rng(20261112);
  const iso = (d) => d.toISOString();
  const daysAgo = (k, hour = 18) => { const d = new Date(now.getTime() - k * 86400e3); d.setUTCHours(hour, Math.floor(r() * 59), 0, 0); return d; };
  const todayLa = laParts(now);
  const dayOfMonth = Number(todayLa.slice(8, 10));

  const donors = [], donations = [], subscriptions = [];
  const people = new Map();   // email -> row for the people view
  const ensurePerson = (email, name, extra = {}) => {
    if (!people.has(email)) people.set(email, Object.assign({ email, name, phone: '', tags: [], staff_tags: [], founder_number: null, member_status: null, profile_id: null, gifts: 0, lifetime_cents: 0, this_year_cents: 0,
      first_gift_at: null, last_gift_at: null, active_monthly_cents: 0, subscriptions: 0, funds: [], classes: 0, newsletter: false, alerts_opt_in: false, messages: 0, widget_messages: 0, concerns: 0, note: '', merged_from: [], last_message_at: null }, extra));
    return people.get(email);
  };

  // Lane AD: how each invented gift was paid. Chosen by position, not by the random stream, so the rest of the demo data is unchanged.
  const PAID = [
    ['card', 'Visa ending 4242', '4242', 'Visa'], ['card', 'Mastercard ending 5454', '5454', 'Mastercard'], ['applepay', 'Apple Pay (Visa ending 1881)', '1881', 'Visa'],
    ['card', 'American Express ending 0005', '0005', 'American Express'], ['googlepay', 'Google Pay (Mastercard ending 1234)', '1234', 'Mastercard'],
    ['ach', 'Bank transfer (Chase checking ending 6789)', '6789', ''], ['cashapp', 'Cash App Pay', null, ''], ['card', 'Visa ending 0119', '0119', 'Visa'],
  ];
  let founderNo = 0;
  const addGift = (donor, daysBack, cents, o = {}) => {
    const paid = daysAgo(daysBack);
    const g = Object.assign({ id: uuid(), donor_id: donor.id, donor_email: donor.email, paid_at: iso(paid), amount_cents: cents, refunded_cents: 0, currency: 'USD', status: 'completed',
      frequency: 'once', fund: pick(r, FUNDS), tier: null, founder_number: null, source: daysBack > 200 ? 'square-import' : 'website', is_anonymous: r() < 0.12, dedication_type: null, dedication_name: null,
      receipt_sent_at: iso(paid), receipt_url: 'https://squareup.com/receipt/preview/demo', square_payment_id: 'demo-' + n, subscription_id: null }, o);
    if (g.frequency === 'once' && cents >= 360000 && !g.founder_number && g.status === 'completed') { g.founder_number = ++founderNo; g.tier = 'founder'; g.fund = 'founders'; }
    const pay = g.source === 'square-import' && donations.length % 5 === 0 ? null : PAID[(donations.length * 3 + 1) % PAID.length];   // some imported gifts have no method recorded
    Object.assign(g, { payment_method: pay ? pay[0] : null, payment_label: pay ? pay[1] : null, card_last4: pay ? pay[2] : null, card_brand: pay && pay[3] ? pay[3] : null, fee_covered: false, fee_cents: 0 });
    if (pay && g.frequency === 'once' && donations.length % 4 === 0) { g.fee_covered = true; g.fee_cents = pay[0] === 'ach' ? Math.min(500, Math.round(cents * 0.008)) : Math.round(cents * 0.029 + 30); }
    donations.push(g);
    return g;
  };

  // 30 donors: 7 give monthly, the rest give once or a few times over about 14 months.
  for (let i = 0; i < 30; i++) {
    const name = FIRST[i] + ' ' + LAST[(i * 7 + 3) % LAST.length];
    const email = (FIRST[i] + '.' + LAST[(i * 7 + 3) % LAST.length]).toLowerCase() + '@example.org';
    const donor = { id: uuid(), email, first_name: FIRST[i], last_name: LAST[(i * 7 + 3) % LAST.length], phone: i % 4 === 0 ? '(555) 010-' + String(1000 + i).slice(1) : '', sms_consent: i % 5 === 0, created_at: iso(daysAgo(400 - i * 9)) };
    donors.push(donor);
    ensurePerson(email, name, { phone: donor.phone, alerts_opt_in: donor.sms_consent });
    if (i < 7) {
      const months = 3 + ((i * 5) % 11), amt = [2500, 5000, 3600, 10000, 18000, 5000, 7500][i];
      const fund = FUNDS[i % FUNDS.length];
      const sub = { id: uuid(), square_subscription_id: 'sub-demo-' + i, donor_id: donor.id, donor_email: email, amount_cents: amt, pending_amount_cents: null, status: i === 5 ? 'canceled' : 'active', fund, created_at: iso(daysAgo(months * 30)), canceled_at: i === 5 ? iso(daysAgo(40)) : null };
      subscriptions.push(sub);
      for (let m = 0; m < months; m++) {
        const back = m * 30 + (i * 3) % 9 + 1;
        if (i === 5 && back < 40) continue;
        addGift(donor, back, amt, { frequency: 'monthly', fund, subscription_id: sub.id, is_anonymous: false });
      }
    } else {
      const count = 1 + Math.floor(r() * 3);
      for (let k = 0; k < count; k++) addGift(donor, Math.floor(r() * 420) + 1, pick(r, AMOUNTS));
    }
  }
  // Make sure this month looks alive: new donors and a couple of repeat gifts.
  const fresh = [[0, 5000], [1, 36000], [2, 10000], [3, 25000]];
  for (let i = 0; i < fresh.length && i < dayOfMonth; i++) {
    const nd = { id: uuid(), email: 'new.donor' + (i + 1) + '@example.org', first_name: ['Rowan', 'Isla', 'Theo', 'Mira'][i], last_name: ['Calder', 'Prescott', 'Ngata', 'Albright'][i], phone: '', sms_consent: false, created_at: iso(daysAgo(i)) };
    donors.push(nd); ensurePerson(nd.email, nd.first_name + ' ' + nd.last_name);
    addGift(nd, Math.min(i, dayOfMonth - 1), fresh[i][1], { source: 'website', is_anonymous: false });
  }
  // A Founders gift, one fully refunded Founders gift (seat waits for review), a part refund and a failed payment.
  const fd = donors[8]; addGift(fd, 60, 360000, { is_anonymous: false });
  const fd2 = donors[11]; addGift(fd2, 95, 360000, { status: 'refunded', refunded_cents: 360000, refunded_at: iso(daysAgo(70)), is_anonymous: false, founder_number: ++founderNo, tier: 'founder', fund: 'founders' });
  for (const [i, back] of [[16, 210], [18, 260], [20, 300]]) addGift(donors[i], back, 360000, { is_anonymous: false });
  const fd3 = donors[14]; addGift(fd3, 150, 360000, { is_anonymous: false });
  const pr = donors[9]; addGift(pr, 20, 18000, { status: 'partially_refunded', refunded_cents: 6000 });
  const fl = donors[10]; addGift(fl, 3, 10000, { status: 'failed', is_anonymous: false });
  const hd = donors[12]; addGift(hd, 33, 20000, { dedication_type: 'honor', dedication_name: 'the Anchor family', is_anonymous: false });

  // Lane R: a name and a unique @example.org address for each extra invented person.
  const used = new Set(donors.map((d) => d.email));
  let nameNo = 0;
  const moreName = () => {
    const k = nameNo++, first = MORE_FIRST[k % MORE_FIRST.length], last = MORE_LAST[(k * 7 + Math.floor(k / MORE_FIRST.length) * 3) % MORE_LAST.length];
    const base = (first + '.' + last).toLowerCase();
    let email = base + '@example.org', x = 2;
    while (used.has(email)) email = base + (x++) + '@example.org';
    used.add(email);
    return { first, last, email };
  };
  // Lane R: 110 more donors who gave once to three times over about 14 months.
  for (let i = 0; i < 110; i++) {
    const nm = moreName();
    const donor = { id: uuid(), email: nm.email, first_name: nm.first, last_name: nm.last, phone: i % 6 === 0 ? '(555) 020-' + String(1000 + i).slice(1) : '', sms_consent: i % 8 === 0, created_at: iso(daysAgo(30 + Math.floor(r() * 380))) };
    donors.push(donor);
    ensurePerson(donor.email, nm.first + ' ' + nm.last, { phone: donor.phone, alerts_opt_in: donor.sms_consent });
    const count = 1 + Math.floor(r() * 3);
    for (let k = 0; k < count; k++) addGift(donor, Math.floor(r() * 420) + 1, pick(r, AMOUNTS.slice(0, 9)));
  }

  // People rows from the gifts, the way db/crm.sql computes them.
  const yearStart = todayLa.slice(0, 4) + '-01-01';
  for (const g of donations) {
    if (!['completed', 'partially_refunded'].includes(g.status)) continue;
    const p = people.get(g.donor_email); const net = g.amount_cents - Math.min(g.refunded_cents, g.amount_cents);
    if (net <= 0) continue;
    p.gifts++; p.lifetime_cents += net; if (laParts(new Date(g.paid_at)) >= yearStart) p.this_year_cents += net;
    if (!p.first_gift_at || g.paid_at < p.first_gift_at) p.first_gift_at = g.paid_at;
    if (!p.last_gift_at || g.paid_at > p.last_gift_at) p.last_gift_at = g.paid_at;
    if (!p.funds.includes(g.fund)) p.funds.push(g.fund);
    if (g.founder_number && (p.founder_number == null || g.founder_number < p.founder_number)) p.founder_number = g.founder_number;
  }
  for (const s of subscriptions) { const p = people.get(s.donor_email); p.subscriptions++; if (s.status === 'active') p.active_monthly_cents += s.amount_cents; }

  // Accounts: staff, approved members, people waiting for approval, one blocked.
  const staffId = uuid();
  const profiles = [{ id: staffId, email: 'staff.demo@example.org', full_name: 'Demo Staff', phone: '', status: 'approved', role: 'staff', created_at: iso(daysAgo(500)) },
    { id: uuid(), email: 'second.staff@example.org', full_name: 'Second Staff', phone: '', status: 'approved', role: 'staff', created_at: iso(daysAgo(300)) }];
  const members = [];
  const mk = (first, last, status, back, confirmed, email) => {
    const p = { id: uuid(), email: email || (first + '.' + last).toLowerCase() + '@example.org', full_name: first + ' ' + last, phone: '', status, role: 'member', created_at: iso(daysAgo(back)), approved_at: status === 'approved' ? iso(daysAgo(back - 1)) : null };
    profiles.push(p); members.push({ profile: p, confirmed });
    const person = ensurePerson(p.email, p.full_name, { member_status: status, profile_id: p.id });
    person.member_status = status; person.profile_id = p.id; person.name = p.full_name;
    return p;
  };
  const approved = [['Hadas', 'Weiss'], ['Tomas', 'Ibarra'], ['Neha', 'Kapoor'], ['Yosef', 'Lerner'], ['Clara', 'Quintero'], ['Idris', 'Sampson'], ['Mei', 'Tanaka'], ['Abby', 'Fontaine']].map((x, i) => mk(x[0], x[1], 'approved', 100 + i * 17, true));
  mk('Rafi', 'Gold', 'pending', 1, true); mk('Shira', 'Katz', 'pending', 2, true); mk('Dev', 'Mistry', 'pending', 2, true); mk('Lucia', 'Ferrer', 'pending', 4, true);
  mk('Tariq', 'Bell', 'pending', 5, false); mk('Esther', 'Cohn', 'pending', 6, false);
  mk('Rex', 'Marlow', 'blocked', 80, true);
  // Donors who also hold an approved account.
  for (const i of [0, 3, 8]) { const d = donors[i], pr_ = { id: uuid(), email: d.email, full_name: d.first_name + ' ' + d.last_name, phone: '', status: 'approved', role: 'member', created_at: iso(daysAgo(200)), approved_at: iso(daysAgo(199)) }; profiles.push(pr_); members.push({ profile: pr_, confirmed: true }); const p = people.get(d.email); p.member_status = 'approved'; p.profile_id = pr_.id; approved.push(pr_); }
  // Lane R: 24 more people waiting for approval (6 have not confirmed their email yet) and 31 more approved members.
  for (let i = 0; i < 24; i++) { const nm = moreName(); mk(nm.first, nm.last, 'pending', 1 + Math.floor(i / 2), i % 4 !== 3, nm.email); }
  for (let i = 0; i < 31; i++) { const nm = moreName(); approved.push(mk(nm.first, nm.last, 'approved', 40 + i * 3, true, nm.email)); }

  // Classes: four coming up, one held last week.
  const tracks = [{ id: uuid(), slug: 'situational-awareness', name: 'Situational awareness', audience: 'Adults', sort: 1 }, { id: uuid(), slug: 'self-defense-women', name: 'Self-defense for women', audience: 'Women', sort: 2 }, { id: uuid(), slug: 'self-defense-kids', name: 'Self-defense for kids', audience: 'Kids', sort: 3 }];
  const at = (d, h) => { const x = new Date(now.getTime() + d * 86400e3); x.setUTCHours(h, 0, 0, 0); return iso(x); };
  const plan = [[tracks[0], 5, 3, 14, 'Pico-Robertson'], [tracks[1], 9, 2, 10, 'Beverlywood'], [tracks[2], 16, 1, 8, 'Pico-Robertson'], [tracks[0], 23, 2, 14, 'Beverlywood'], [tracks[1], -6, 2, 10, 'Pico-Robertson']];
  const sessions = [], locations = [], registrations = [];
  plan.forEach((pl, i) => {
    const s = { id: uuid(), track_id: pl[0].id, title: null, starts_at: at(pl[1], pl[2] === 3 ? 2 : 2), ends_at: at(pl[1], 3), capacity: pl[3], price_cents: 0, status: 'scheduled', area: pl[4], created_at: iso(daysAgo(30)), updated_at: iso(daysAgo(3)) };
    sessions.push(s);
    locations.push({ session_id: s.id, venue: 'Sample community hall', address: '100 Example Street', arrival_notes: 'Sample note: arrive 10 minutes early.' });
    const seats = i === 4 ? 6 : [7, 5, 3, 2][i];
    approved.slice(0, seats).forEach((m, k) => registrations.push({ id: uuid(), session_id: s.id, user_id: m.id, status: 'confirmed', payment_status: 'free', created_at: iso(daysAgo(20 - k)), notified_at: iso(daysAgo(20 - k)), promoted_at: null, reminder_sent_at: null }));
    if (i === 2) registrations.push({ id: uuid(), session_id: s.id, user_id: approved[6].id, status: 'waitlist', created_at: iso(daysAgo(2)), notified_at: null, promoted_at: null, reminder_sent_at: null });
  });
  // Lane R: an open evening with 40 seats, all taken, and 2 people waiting, so its attendee list has two pages.
  const big = { id: uuid(), track_id: tracks[0].id, title: 'Situational awareness, open evening', starts_at: at(12, 2), ends_at: at(12, 4), capacity: 40, price_cents: 0, status: 'scheduled', area: 'Pico-Robertson', created_at: iso(daysAgo(25)), updated_at: iso(daysAgo(2)) };
  sessions.splice(2, 0, big);   // in date order (12 days out sits between the classes 9 and 16 days out); the stand-in database keeps insertion order
  locations.push({ session_id: big.id, venue: 'Sample community hall', address: '100 Example Street', arrival_notes: 'Sample note: arrive 10 minutes early.' });
  approved.slice(0, 42).forEach((m, k) => registrations.push({ id: uuid(), session_id: big.id, user_id: m.id, status: k < 40 ? 'confirmed' : 'waitlist', payment_status: 'free',
    created_at: iso(new Date(now.getTime() - (24 - k / 2) * 86400e3)), notified_at: k < 40 ? iso(new Date(now.getTime() - (24 - k / 2) * 86400e3)) : null, promoted_at: null, reminder_sent_at: null }));
  for (const rg of registrations) { const p = approved.find((m) => m.id === rg.user_id); if (p) people.get(p.email).classes++; }

  // Subscribers, messages and reports.
  const subscribers = [];
  for (let i = 0; i < 18; i++) {
    const first = FIRST[(i * 3 + 5) % FIRST.length], email = first.toLowerCase() + '.reader' + i + '@example.org';
    subscribers.push({ id: uuid(), email, first_name: first, status: i === 3 ? 'unsubscribed' : i % 6 === 5 ? 'pending' : 'confirmed', source: 'footer', page: 'index.html', confirmed_at: i % 6 === 5 ? null : iso(daysAgo(10 + i * 8)), unsubscribed_at: i === 3 ? iso(daysAgo(5)) : null, created_at: iso(daysAgo(i < 4 ? i + 1 : 10 + i * 8)) });
    const p = ensurePerson(email, first, {}); p.newsletter = i % 6 !== 5 && i !== 3;
  }
  // Lane R: 70 more newsletter readers; 30 of them also wrote in through the contact form.
  const readers = [];
  for (let i = 0; i < 70; i++) {
    const nm = moreName(), confirmed = i % 9 !== 4;
    subscribers.push({ id: uuid(), email: nm.email, first_name: nm.first, status: confirmed ? 'confirmed' : 'pending', source: i % 3 ? 'footer' : 'donate', page: 'index.html', confirmed_at: confirmed ? iso(daysAgo(5 + i * 5)) : null, unsubscribed_at: null, created_at: iso(daysAgo(5 + i * 5)) });
    const p = ensurePerson(nm.email, nm.first + ' ' + nm.last, {}); p.newsletter = confirmed;
    readers.push(nm);
  }
  const contact = [
    ['Mira Lowell', 'mira.lowell@example.org', 'Can my teenager join the self-defense class?', 'Classes', 0, false],
    ['Jon Pacheco', 'jon.pacheco@example.org', 'Is there a way to give in honor of someone? I tried the donate page.', 'Donations', 1, false],
    ['Yael Stern', 'yael.stern@example.org', 'Our school would like to learn about a safety presentation for parents.', 'Partnerships', 2, false],
    ['Walt Greer', 'walt.greer@example.org', 'Thank you for the walk-through last week.', 'General', 6, true],
    ['Ines Moraes', 'ines.moraes@example.org', 'Do you have a printable flyer for the neighbors?', 'General', 9, true],
    ['Kofi Mensah', 'kofi.mensah@example.org', 'Please remove me from the text alerts.', 'Alerts', 13, true],
  ].map((c) => ({ id: uuid(), created_at: iso(daysAgo(c[4], 15)), name: c[0], email: c[1], phone: '', message: c[2], page: 'contact.html', payload: { topic: c[3] }, read_at: c[5] ? iso(daysAgo(c[4] - 1)) : null }));
  const widget = [
    ['Anya Brandt', 'anya.brandt@example.org', 'How do I change my monthly gift amount?', 'Donating', 1, false],
    ['Pete Okoye', '', 'Where do I find the class schedule?', 'Training', 4, true],
    ['Lior Katz', 'lior.katz@example.org', 'Is the next class open to non-members?', 'Training', 7, true],
  ].map((c) => ({ id: uuid(), created_at: iso(daysAgo(c[4], 20)), name: c[0], email: c[1], phone: '', message: c[2], page: 'support.html', payload: { source: 'help-widget', topic: c[3] }, read_at: c[5] ? iso(daysAgo(c[4] - 1)) : null }));
  const concerns = [
    ['Suspicious vehicle', 'Corner of an example street, parked with engine running for an hour.', 'new', 0, 'Sample Reporter', 'reporter1@example.org'],
    ['Lighting', 'Street light out near the park entrance for two weeks.', 'reviewing', 3, '', ''],
    ['Other', 'Unfamiliar person asking children about their schedules.', 'closed', 11, 'Pat Reporter', 'reporter2@example.org'],
  ].map((c) => ({ id: uuid(), created_at: iso(daysAgo(c[3], 17)), concern_type: c[0], location: 'Example area', incident_datetime: 'Yesterday evening', description: c[1], reporter_name: c[4], reporter_email: c[5], reporter_phone: '', status: c[2], handled_by: c[2] === 'new' ? null : 'Demo Staff', page: 'report-concern.html', read_at: c[2] === 'new' ? null : iso(daysAgo(c[3] - 1)) }));
  const TOPICS = [['Classes', 'Is there a weekend class for adults coming up?'], ['Donations', 'Can my employer match my gift?'], ['General', 'Thank you for being near the school this week.'],
    ['Partnerships', 'Our building would like to host a safety talk.'], ['Alerts', 'How do I sign up for text alerts?'], ['Volunteering', 'I would like to help at the next community event.']];
  readers.slice(0, 30).forEach((nm, i) => {
    const t = TOPICS[i % TOPICS.length];
    contact.push({ id: uuid(), created_at: iso(daysAgo(15 + i * 4, 16)), name: nm.first + ' ' + nm.last, email: nm.email, phone: '', message: t[1], page: 'contact.html', payload: { topic: t[0] }, read_at: i % 5 === 0 ? null : iso(daysAgo(14 + i * 4)) });
  });
  for (const m of contact.concat(widget)) { if (!m.email) continue; const p = ensurePerson(m.email, m.name); p.name = p.name || m.name; if (m.payload.source === 'help-widget') p.widget_messages++; else p.messages++; }
  for (const c of concerns) if (c.reporter_email) { const p = ensurePerson(c.reporter_email, c.reporter_name); p.concerns++; }

  // Tags for people rows.
  for (const p of people.values()) {
    p.tags = [p.gifts ? 'Donor' : null, p.active_monthly_cents ? 'Monthly donor' : null, p.founder_number ? 'Founders Club' : null, p.member_status ? 'Member: ' + p.member_status : null, p.classes ? 'Class attendee' : null, p.newsletter ? 'Newsletter' : null, p.alerts_opt_in ? 'Alerts opt-in' : null].filter(Boolean);
  }
  people.get(donors[0].email).staff_tags = ['Board contact']; people.get(donors[0].email).note = 'Sample note: prefers email over phone.';
  people.get(donors[3].email).staff_tags = ['Event volunteer'];

  // Emails sent: some with the saved message, one rebuildable from data, one old row with nothing.
  const sends = [];
  const addSend = (to, template, subject, back, extra = {}) => sends.push(Object.assign({ id: uuid(), created_at: iso(daysAgo(back)), template, to_email: to, subject, status: 'sent', error: null, is_test: false, resend_id: 're_demo', idempotency_key: null, campaign_id: null, data: null, html: null }, extra));
  // Lane R: a year of monthly briefings to the first donor, so the profile shows the 10 most recent and "Show all".
  for (let k = 1; k <= 12; k++) {
    const month = new Date(now.getTime() - (k * 30 + 9) * 86400e3).toLocaleString('en-US', { month: 'long', timeZone: 'America/Los_Angeles' });
    addSend(donors[0].email, 'monthly-safety-briefing', month + ' safety briefing', k * 30 + 9, { html: '<html><body style="font-family:Arial;padding:24px"><h2>' + month + ' safety briefing</h2><p>Sample text of a campaign email that was saved when it went out.</p></body></html>' });
  }
  return { now, donors, donations, subscriptions, profiles, members, tracks, sessions, locations, registrations, subscribers, contact, widget, concerns, people: Array.from(people.values()), sends, addSend, staffId, donorsByIndex: donors,
    funds: FUNDS, daysAgo, iso };
}

export const FUND_LABELS = { general: 'Where it is needed most', patrol: 'Patrol hours on the street', k9: 'K-9 explosive detection', vehicles: 'Vehicles and command', comms: 'Communications and technology', bike: 'Bicycle ambassadors', training: 'Community training', founders: 'Founders Club' };
