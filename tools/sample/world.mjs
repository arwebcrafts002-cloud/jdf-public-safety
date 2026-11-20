// Sample mode: the invented "two weeks into the year-end campaign" world behind sample-data/*.json.
// Everything here is made up. Every person is fictional, every address is @example.org, no real business, no street address.
// tools/sample/build.mjs loads this into the in-memory fake databases, runs the REAL api handlers against it, and saves
// their answers as static JSON that js/sample-mode.js serves in the browser. Nothing here ever reaches a real database.
//
// The clock is fixed (WORLD_NOW) so the fixtures are the same every time they are built; the browser shifts every
// timestamp so "2 hours ago" stays 2 hours ago on the day the sample is shown.
import crypto from 'node:crypto';
import { buildDemo, FUND_LABELS } from '../../tests/n/demo-data.mjs';
import { SAMPLE_AVATARS, AVATAR_BASE } from './avatars.mjs';

export const WORLD_NOW = new Date('2026-12-06T12:00:00.000Z');          // a Sunday morning, two weeks in: 26 days left
export const CAMPAIGN_START = '2026-11-21T08:00:00.000Z';              // midnight, Los Angeles, 21 Nov 2026
export const CAMPAIGN_END = '2027-01-01T07:59:59.000Z';                // 31 Dec 2026, 23:59:59 Los Angeles
export const GOAL_CENTS = 25000000;
export const TARGET = { raised_cents: 9640000, donors: 312, gifts: 318 };
export const FOUNDERS_TAKEN = 7;
export const SAMPLE_TOKENS = { staff: 'demo', ambassador: 'sample-ambassador' };
export const INVITE_TOKEN = 'sample-invitation-from-dana-cohen';      // a real token is 20 to 64 characters; sample mode answers any ?t= with this one
export const REFERRAL_CODE = 'sample7dana';
export { FUND_LABELS };

function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
const H = 3600e3, D = 24 * H;
const iso = (t) => new Date(t).toISOString();
const sha = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

// Fictional names, a Los Angeles Jewish community mix (Persian, Israeli, Mizrahi, Sephardic, Ashkenazi) and neighbors.
const FIRST = ['Ariel', 'Shira', 'Yonatan', 'Noa', 'Eitan', 'Tamar', 'Avi', 'Rivka', 'Moshe', 'Yael', 'Liora', 'Nima', 'Shirin', 'Parisa', 'Kourosh', 'Roya',
  'Farhad', 'Neda', 'Dariush', 'Esther', 'Yosef', 'Miriam', 'Ezra', 'Hannah', 'Gideon', 'Talia', 'Benjamin', 'Rachel', 'Elan', 'Maya', 'Jonah', 'Naomi',
  'Asher', 'Orly', 'Ilan', 'Sarah', 'Levi', 'Ruth', 'Micah', 'Dalia', 'Omid', 'Leila', 'Reuben', 'Adina', 'Simone', 'Marco', 'Grace', 'Kevin', 'Priya', 'Hadas'];
const LAST = ['Levi', 'Mizrahi', 'Peretz', 'Azoulay', 'Hakimi', 'Nazarian', 'Yadegar', 'Kashani', 'Shamash', 'Friedman', 'Goldberg', 'Katz', 'Klein',
  'Schwartz', 'Weiss', 'Adler', 'Abramov', 'Benayoun', 'Dahan', 'Elbaz', 'Gabbay', 'Hadad', 'Ohana', 'Sasson', 'Toledano', 'Zakai', 'Rahimi', 'Javaheri',
  'Melamed', 'Kohan', 'Shalom', 'Stern', 'Feld', 'Horowitz', 'Berman', 'Sherman', 'Lowe', 'Park', 'Reyes', 'Okafor', 'Amsalem', 'Barkan', 'Tehrani', 'Gold'];

// Ambassadors. Gift lists are in whole dollars; Dana's add up to $8,640 from 23 gifts toward a $10,000 goal.
// Every approved one has their own goal ($1,800 to $25,000; lane teams) so the "Ambassador teams" board shows goal bars.
const AMBASSADORS = [
  ['Noam Shalev', 'approved', 2500000, 'I grew up on these streets and I want my kids to feel as safe walking to synagogue as I did. Every patrol hour counts.', [1800, 1800, 1800, 1800, 618, 618, 360, 360, 360, 360, 360, 360, 180, 180, 180, 180, 180, 180, 180, 180, 180, 180, 100, 100, 100, 100, 54, 54, 36, 36]],
  ['Dana Cohen', 'approved', 1000000, 'Our street had three car break-ins in a month. Since the patrols started coming by at night, my kids walk home without me worrying. Help me keep them on the street.', [1800, 1800, 618, 618, 360, 360, 360, 360, 360, 360, 180, 180, 180, 180, 180, 180, 180, 100, 100, 100, 36, 30, 18]],
  ['Shirin Hakimi', 'approved', 1800000, 'For my parents, who still walk to services every Shabbat.', [1800, 1800, 618, 618, 360, 360, 360, 360, 360, 180, 180, 180, 180, 180, 180, 100, 100, 100, 54]],
  ['Eitan Mizrahi', 'approved', 750000, 'Raising this with my running club. We see the patrol cars on our early runs.', [1800, 618, 618, 618, 360, 360, 360, 360, 180, 180, 180, 180, 180, 180, 180, 100, 100, 36, 36]],
  ['Rachel Adler', 'approved', 500000, '', [1800, 618, 360, 360, 360, 360, 180, 180, 180, 180, 180, 180, 100, 100, 100]],
  ['Kourosh Nazarian', 'approved', 360000, 'My shop closes late. I want my staff to get to their cars safely.', [1800, 360, 180, 180, 180]],
  ['Tamar Benayoun', 'approved', 540000, 'Our school families are in this together.', [618, 618, 360, 360, 360, 180, 180, 180, 180, 180, 180, 100, 100, 100, 100, 54, 54]],
  ['Ilan Peretz', 'approved', 300000, '', [618, 360, 360, 360, 180, 180, 180, 180, 180, 100, 100, 36, 36]],
  ['Maya Goldberg', 'approved', 250000, 'Small gifts add up. Join me.', [360, 360, 180, 180, 180, 180, 180, 100, 100, 100, 54, 54]],
  ['Yonatan Elbaz', 'approved', 180000, '', [360, 180, 180, 180, 180, 100, 100, 36]],
  ['Orly Kashani', 'approved', 180000, 'Just getting started. Thank you to my first supporters.', [180, 180, 100, 54]],
  ['Reuben Azoulay', 'pending', 360000, 'I want to raise money with my building. Twelve families so far.', []],
  ['Simone Dahan', 'pending', null, 'Raising money with my book club.', []],
  ['Asher Klein', 'paused', 250000, 'Back after the holidays.', [360, 180, 180]],
];
export const AMBASSADOR_NAMES = AMBASSADORS.map((a) => a[0]);
const slugOf = (name) => name.toLowerCase().replace(/[^a-z]+/g, '-').replace(/^-|-$/g, '');

// The rest of the campaign: weighted preset amounts, one Founders Club seat, and custom amounts people typed.
const POOL = [[180, 30], [100, 22], [54, 14], [36, 14], [18, 8], [360, 8], [250, 3], [618, 2], [72, 4], [500, 1], [1800, 1]];

/**
 * Builds the invented world. Returns plain tables for the two fake databases plus the people and tokens the
 * generator needs. Reuses tests/n/demo-data.mjs (the staff demo) for members, classes, messages and older gifts, with
 * place names replaced by "Los Angeles" and the older gifts moved before the campaign.
 */
export function buildWorld() {
  const now = WORLD_NOW.getTime();
  const D0 = buildDemo(WORLD_NOW);
  const r = rng(20261205);
  const pick = (weights) => { const tot = weights.reduce((s, w) => s + w[1], 0); let x = r() * tot; for (const w of weights) { if ((x -= w[1]) < 0) return w[0]; } return weights[0][0]; };
  let seq = 0;
  const uid = (p) => p + '-0000-4000-8000-' + (++seq).toString(16).padStart(12, '0');

  // ---- the staff demo base, cleaned for sample mode
  const start = Date.parse(CAMPAIGN_START);
  D0.sessions.forEach((s, i) => { s.area = i % 2 ? 'Los Angeles' : 'West Los Angeles'; });
  D0.locations.forEach((l) => { l.venue = 'Sample community hall'; l.address = 'Shown to confirmed members only (sample)'; });
  for (const g of D0.donations) {
    if (Date.parse(g.paid_at) >= start - D) g.paid_at = iso(Date.parse(g.paid_at) - 21 * D);   // older gifts stay before the campaign
    g.receipt_url = null;
    if (g.founder_number) g.amount_cents = 1800000;                                             // a Founders seat is $18,000 on the site
  }
  const fixPhone = (x) => { if (x && /^\(555\) \d{3}-\d{3}$/.test(x.phone || '')) x.phone = x.phone.replace(/-(\d{3})$/, '-0$1'); };   // the demo's short numbers
  D0.donors.forEach(fixPhone); D0.people.forEach(fixPhone);
  D0.concerns.forEach((c) => { if (c.handled_by) c.handled_by = 'Sam Sample (staff)'; });
  const staff = D0.profiles.find((p) => p.id === D0.staffId);
  Object.assign(staff, { email: 'sample.staff@example.org', full_name: 'Sam Sample (staff)' });
  const second = D0.profiles.find((p) => p.email === 'second.staff@example.org');
  if (second) second.full_name = 'Second Sample (staff)';
  let founderNo = Math.max(0, ...D0.donations.map((g) => g.founder_number || 0));   // six seats before the campaign (one refunded, waiting for review)

  // ---- the member who is the sample ambassador (sign in: sample.ambassador@example.org)
  const dana = { id: uid('dddddddd'), email: 'sample.ambassador@example.org', full_name: 'Dana Cohen', phone: '(555) 010-0142', status: 'approved', role: 'member', created_at: iso(now - 200 * D), approved_at: iso(now - 199 * D) };
  D0.profiles.push(dana);

  // ---- ambassadors
  const ambRows = AMBASSADORS.map((a, i) => {
    const profile = a[0] === 'Dana Cohen' ? dana : { id: uid('eeeeeeee'), email: slugOf(a[0]).replace('-', '.') + '@example.org', full_name: a[0], phone: '', status: 'approved', role: 'member', created_at: iso(now - (60 + i) * D), approved_at: iso(now - (59 + i) * D) };
    if (profile !== dana) D0.profiles.push(profile);
    const created = now - (17 - Math.min(i, 14)) * D;
    // A few have abstract sample images as their photo (tools/sample/avatars.mjs), never a person.
    return { id: uid('aaaaaaaa'), profile_id: profile.id, slug: slugOf(a[0]), display_name: a[0], bio: a[3], bio_hidden: false,
      photo_url: SAMPLE_AVATARS[slugOf(a[0])] && a[1] === 'approved' ? AVATAR_BASE + slugOf(a[0]) + '.png' : null, goal_cents: a[2], status: a[1],
      show_on_leaderboard: true, staff_note: a[1] === 'paused' ? 'Paused at their request until January.' : null, created_at: iso(created), updated_at: iso(created),
      approved_at: a[1] === 'approved' || a[1] === 'paused' ? iso(created + D) : null, _gifts: a[4], _profile: profile };
  });

  // ---- campaign donors and gifts
  const donors = [], gifts = [];
  const usedNames = new Set(D0.donors.map((d) => d.first_name + ' ' + d.last_name));
  let k = 0;
  const newDonor = () => {
    let first, last;
    do { first = FIRST[k % FIRST.length]; last = LAST[(k * 7 + Math.floor(k / FIRST.length) * 5) % LAST.length]; k++; } while (usedNames.has(first + ' ' + last) || AMBASSADORS.some((a) => a[0] === first + ' ' + last));
    usedNames.add(first + ' ' + last);
    const d = { id: uid('33333333'), email: (first + '.' + last).toLowerCase() + '@example.org', first_name: first, last_name: last, phone: donors.length % 5 === 0 ? '(555) 01' + String(donors.length % 10) + '-' + String(10000 + donors.length).slice(1) : '', sms_consent: donors.length % 9 === 0, created_at: null };
    donors.push(d);
    return d;
  };
  const PAID = [['card', 'Visa ending 4242', '4242', 'Visa'], ['card', 'Mastercard ending 5454', '5454', 'Mastercard'], ['applepay', 'Apple Pay (Visa ending 1881)', '1881', 'Visa'], ['card', 'American Express ending 0005', '0005', 'American Express'], ['googlepay', 'Google Pay (Mastercard ending 1234)', '1234', 'Mastercard'], ['ach', 'Bank transfer (checking ending 6789)', '6789', '']];
  const FUNDS = ['general', 'general', 'general', 'patrol', 'patrol', 'k9', 'training', 'vehicles'];
  const gift = (donor, dollars, extra) => {
    const pay = PAID[gifts.length % PAID.length];
    const g = Object.assign({ id: uid('77777777'), donor_id: donor.id, donor_email: donor.email, paid_at: null, amount_cents: dollars * 100, refunded_cents: 0, currency: 'USD', status: 'completed',
      frequency: 'once', fund: FUNDS[gifts.length % FUNDS.length], tier: null, founder_number: null, source: 'website', is_anonymous: r() < 0.24, dedication_type: null, dedication_name: null,
      receipt_sent_at: null, receipt_url: null, square_payment_id: 'sample-' + (gifts.length + 1), subscription_id: null, payment_method: pay[0], payment_label: pay[1], card_last4: pay[2], card_brand: pay[3] || null,
      fee_covered: false, fee_cents: 0, ambassador_id: null }, extra || {});
    gifts.push(g);
    return g;
  };
  for (const a of ambRows) for (const dollars of a._gifts) gift(newDonor(), dollars, { ambassador_id: a.id });
  // the Founders Club seat given during the campaign
  const founderGift = gift(newDonor(), 18000, { fund: 'founders', tier: 'founder', founder_number: ++founderNo, is_anonymous: true });
  // the rest: weighted presets until the donor count is reached, then the last gift makes the total exact
  const ambCents = gifts.reduce((s, g) => s + g.amount_cents, 0);
  const restDonors = TARGET.donors - donors.length, repeat = TARGET.gifts - TARGET.donors;
  const REPEAT = [180, 100, 360, 54, 180, 100];
  let amounts = null;
  for (let attempt = 0; attempt < 500 && !amounts; attempt++) {   // draw until the closing gift is an ordinary amount
    const list = [];
    for (let i = 0; i < restDonors - 1; i++) list.push(pick(POOL));
    const close = (TARGET.raised_cents - ambCents) / 100 - list.reduce((s, x) => s + x, 0) - REPEAT.slice(0, repeat).reduce((s, x) => s + x, 0);
    if (close >= 120 && close <= 1200) amounts = list.concat([close]);
  }
  if (!amounts) throw new Error('sample world: could not fit the campaign total; adjust POOL');
  for (let i = 0; i < amounts.length - 1; i++) gift(newDonor(), amounts[i]);
  // a few people gave twice (repeat gifts from earlier campaign donors), then the closing gift
  for (let i = 0; i < repeat; i++) gift(donors[(i * 37 + 11) % donors.length], REPEAT[i % REPEAT.length]);
  gift(newDonor(), amounts[amounts.length - 1]);
  if (donors.length !== TARGET.donors || gifts.length !== TARGET.gifts) throw new Error('sample world: ' + donors.length + ' donors, ' + gifts.length + ' gifts');

  // Times: spread over the two weeks, busier at the start and in the last two days; the newest ten are recent presets.
  const span = now - start - 2 * H;
  const order = gifts.map((g, i) => i).sort((a, b) => (r() - 0.5));
  order.forEach((gi, n) => {
    const f = n / order.length;                                   // 0 = oldest
    const t = start + 1 * H + span * (0.55 * f + 0.45 * Math.pow(f, 0.6)) * 1;
    gifts[gi].paid_at = iso(Math.min(now - 40 * 60e3, Math.round(t / 60e3) * 60e3));
  });
  // The ten newest, over the last day: a believable mix of presets, the Founders seat among them.
  const showcase = [18000, 1800, 360, 180, 618, 180, 360, 1800, 180, 360];
  const minutesAgo = [38, 95, 140, 205, 290, 380, 520, 690, 860, 1180];
  const byTime = gifts.slice().sort((a, b) => (a.paid_at < b.paid_at ? 1 : -1));
  const fresh = [];
  for (const dollars of showcase) {
    const g = dollars === 18000 ? founderGift : byTime.find((x) => !fresh.includes(x) && x.amount_cents === dollars * 100 && x !== founderGift && !x.ambassador_id) || byTime.find((x) => !fresh.includes(x) && x.amount_cents === dollars * 100 && x !== founderGift);
    if (g) fresh.push(g);
  }
  // keep every other gift older than the showcase
  const oldest = now - 1200 * 60e3;
  for (const g of gifts) if (!fresh.includes(g) && Date.parse(g.paid_at) > oldest) g.paid_at = iso(oldest - Math.round(r() * 600) * 60e3);
  fresh.forEach((g, i) => { g.paid_at = iso(now - minutesAgo[i] * 60e3); g.is_anonymous = i === 0 ? true : i % 3 === 2; });
  // a Dana gift or two among the most recent days, so her page lists fresh gifts
  const danaRow = ambRows.find((a) => a.display_name === 'Dana Cohen');
  [360, 180, 1800, 618].map((c) => gifts.find((g) => g.ambassador_id === danaRow.id && g.amount_cents === c * 100 && !fresh.includes(g))).forEach((g, i) => { g.paid_at = iso(now - (150 + i * 410) * 60e3); g.is_anonymous = i === 2; });
  for (const g of gifts) { g.receipt_sent_at = g.paid_at; }
  for (const d of donors) { const first = gifts.filter((g) => g.donor_id === d.id).map((g) => g.paid_at).sort()[0]; d.created_at = first; }

  // ---- campaigns, invitations, testimonials, merch
  const campaign = { slug: 'year-end-2026', title: 'Year-end campaign 2026', goal_cents: GOAL_CENTS, starts_at: CAMPAIGN_START, ends_at: CAMPAIGN_END, offline_cents: 0, offline_donors: 0, active: true,
    updated_at: CAMPAIGN_START, video_url: null, poster_url: null };
  const inv = (name, email, status, daysAgo, byMember, token) => ({ id: uid('cccccccc'), email, name, note: null, invited_by_staff: byMember ? null : D0.staffId, invited_by_member: byMember ? dana.id : null, referral_code: null,
    token_hash: token ? sha(token) : sha('unused-' + email), status, skip_reason: null, send_count: 1, created_at: iso(now - daysAgo * D), sent_at: iso(now - daysAgo * D), last_sent_at: iso(now - daysAgo * D),
    opened_at: ['opened', 'joined', 'applied', 'approved'].includes(status) ? iso(now - (daysAgo - 0.5) * D) : null, joined_profile_id: null, approved_at: status === 'approved' ? iso(now - (daysAgo - 2) * D) : null,
    revoked_at: status === 'revoked' ? iso(now - D) : null });
  const invites = [
    // Dana's own invitations (her Ambassador tab lists these)
    inv('Jordan Sample', 'jordan.sample@example.org', 'sent', 0.4, true, INVITE_TOKEN),
    inv('Casey Sample', 'casey.sample@example.org', 'opened', 2, true), inv('Riley Sample', 'riley.sample@example.org', 'joined', 4, true),
    inv('Morgan Sample', 'morgan.sample@example.org', 'applied', 6, true), inv('Avery Sample', 'avery.sample@example.org', 'approved', 10, true),
    inv('', 'quinn.sample@example.org', 'sent', 1, true),
    // staff invitations
    inv('Robin Sample', 'robin.sample@example.org', 'sent', 1, false), inv('Skyler Sample', 'skyler.sample@example.org', 'opened', 3, false),
    inv('Emerson Sample', 'emerson.sample@example.org', 'applied', 5, false), inv('Parker Sample', 'parker.sample@example.org', 'approved', 9, false),
    inv('Rowan Sample', 'rowan.sample@example.org', 'revoked', 7, false),
  ];
  const testimonials = [
    { id: uid('abababab'), kind: 'quote', person_label: 'Shop owner (sample)', quote: 'Sample quote. Seeing a patrol car on our block at closing time made my staff feel safer walking to their cars.', video_url: null, poster_url: null, sort: 10, published: true, consent_confirmed: true, created_by: D0.staffId, created_at: iso(now - 8 * D), updated_at: iso(now - 8 * D) },
    { id: uid('abababab'), kind: 'quote', person_label: 'Parent of two (sample)', quote: 'Sample quote. The self-defense class gave my daughter real confidence, and the instructors were patient and kind.', video_url: null, poster_url: null, sort: 20, published: true, consent_confirmed: true, created_by: D0.staffId, created_at: iso(now - 6 * D), updated_at: iso(now - 6 * D) },
    { id: uid('abababab'), kind: 'quote', person_label: 'Building manager (sample)', quote: 'Sample quote, not published yet. Staff review every testimonial and confirm consent before it goes on the site.', video_url: null, poster_url: null, sort: 30, published: false, consent_confirmed: false, created_by: D0.staffId, created_at: iso(now - 2 * D), updated_at: iso(now - 2 * D) },
  ];
  const merchOrders = [
    [0.2, 'paid', 0, [['hat', 'Supporter hat', null, 1, 3000], ['shirt', 'Supporter shirt', 'L', 2, 2500]]], [1, 'paid', 3, [['shirt', 'Supporter shirt', 'M', 1, 2500]]],
    [2, 'paid', 5, [['hat', 'Supporter hat', null, 2, 3000]]], [4, 'fulfilled', 8, [['hat', 'Supporter hat', null, 2, 3000]]], [6, 'paid', 11, [['shirt', 'Supporter shirt', 'XL', 1, 2500], ['shirt', 'Supporter shirt', 'S', 1, 2500]]],
    [9, 'cancelled', 14, [['hat', 'Supporter hat', null, 1, 3000]]], [12, 'refunded', 17, [['shirt', 'Supporter shirt', '2XL', 1, 2500]]], [13, 'pending', 20, [['hat', 'Supporter hat', null, 1, 3000]]],
  ].map(([days, status, d, lines], i) => {
    const who = donors[d * 9], sub = lines.reduce((s, l) => s + l[3] * l[4], 0), at = iso(now - days * D);
    return { id: uid('bbbbbbbb'), created_at: at, updated_at: at, status, buyer_name: who.first_name + ' ' + who.last_name, email: who.email, phone: who.phone || null,
      ship_address1: 'Pickup at the JDF office (sample)', ship_address2: null, ship_city: 'Los Angeles', ship_state: 'CA', ship_postal: '90000', ship_country: 'US',
      items: lines.map((l) => ({ slug: l[0], name: l[1], size: l[2], qty: l[3], unit_cents: l[4] })), subtotal_cents: sub, shipping_cents: 0, tax_cents: 0, tax_rate_bps: 0, total_cents: sub, currency: 'USD',
      square_payment_id: status === 'pending' ? null : 'sample-merch-' + (i + 1), idempotency_key: 'bbbbbbbb-0000-4000-8000-' + String(i + 1).padStart(12, '0'), profile_id: null, notes: i === 1 ? 'Asked to pick up after December 20.' : null,
      paid_at: status === 'pending' ? null : at, fulfilled_at: status === 'fulfilled' ? iso(now - D) : null, cancelled_at: status === 'cancelled' ? at : null,
      refunded_cents: status === 'refunded' ? sub : 0, refunded_at: status === 'refunded' ? at : null, confirmation_sent_at: status === 'pending' ? null : at };
  });

  // ---- people rows, the way db/crm.sql computes them (from every gift, old and new)
  const allDonors = D0.donors.concat(donors), allGifts = D0.donations.concat(gifts);
  const people = new Map(D0.people.map((p) => [p.email, Object.assign({}, p)]));
  for (const p of people.values()) Object.assign(p, { gifts: 0, lifetime_cents: 0, this_year_cents: 0, first_gift_at: null, last_gift_at: null, funds: [], founder_number: null, active_monthly_cents: 0, subscriptions: 0 });
  const blank = (email, name) => ({ email, name, phone: '', tags: [], staff_tags: [], founder_number: null, member_status: null, profile_id: null, gifts: 0, lifetime_cents: 0, this_year_cents: 0,
    first_gift_at: null, last_gift_at: null, active_monthly_cents: 0, subscriptions: 0, funds: [], classes: 0, newsletter: false, alerts_opt_in: false, messages: 0, widget_messages: 0, concerns: 0, note: '', merged_from: [], last_message_at: null });
  for (const d of donors) if (!people.has(d.email)) people.set(d.email, Object.assign(blank(d.email, d.first_name + ' ' + d.last_name), { phone: d.phone, alerts_opt_in: d.sms_consent }));
  for (const a of ambRows) {
    const p = people.get(a._profile.email) || blank(a._profile.email, a._profile.full_name);
    p.member_status = a._profile.status; p.profile_id = a._profile.id; people.set(a._profile.email, p);
  }
  const yearStart = '2026-01-01';
  for (const g of allGifts) {
    if (!['completed', 'partially_refunded'].includes(g.status)) continue;
    const p = people.get(g.donor_email); if (!p) continue;
    const net = g.amount_cents - Math.min(g.refunded_cents, g.amount_cents);
    if (net <= 0) continue;
    p.gifts++; p.lifetime_cents += net; if (g.paid_at >= yearStart) p.this_year_cents += net;
    if (!p.first_gift_at || g.paid_at < p.first_gift_at) p.first_gift_at = g.paid_at;
    if (!p.last_gift_at || g.paid_at > p.last_gift_at) p.last_gift_at = g.paid_at;
    if (!p.funds.includes(g.fund)) p.funds.push(g.fund);
    if (g.founder_number && (p.founder_number == null || g.founder_number < p.founder_number)) p.founder_number = g.founder_number;
  }
  for (const s of D0.subscriptions) { const p = people.get(s.donor_email); if (!p) continue; p.subscriptions++; if (s.status === 'active') p.active_monthly_cents += s.amount_cents; }
  for (const p of people.values()) {
    const auto = ['Donor', 'Monthly donor', 'Founders Club', 'Class attendee', 'Newsletter', 'Alerts opt-in'];
    p.tags = (p.tags || []).filter((t) => !auto.includes(t) && !/^Member: /.test(t));
    p.tags = [p.gifts ? 'Donor' : null, p.active_monthly_cents ? 'Monthly donor' : null, p.founder_number ? 'Founders Club' : null, p.member_status ? 'Member: ' + p.member_status : null, p.classes ? 'Class attendee' : null, p.newsletter ? 'Newsletter' : null, p.alerts_opt_in ? 'Alerts opt-in' : null].filter(Boolean).concat(p.tags);
  }

  // ---- a duplicate pair for People: the same invented donor gave twice with two email addresses
  const dupBase = donors[40];
  const dupDonor = { id: uid('33333333'), email: dupBase.first_name.toLowerCase() + dupBase.last_name.toLowerCase() + '@example.net', first_name: dupBase.first_name, last_name: dupBase.last_name, phone: '', sms_consent: false, created_at: iso(now - 300 * D) };
  const dupGift = { id: uid('55555555'), donor_id: dupDonor.id, donor_email: dupDonor.email, paid_at: iso(now - 300 * D), amount_cents: 18000, refunded_cents: 0, currency: 'USD', status: 'completed', frequency: 'once', fund: 'general', source: 'website',
    is_anonymous: false, receipt_url: null, square_payment_id: 'sample-dup-1', subscription_id: null, founder_number: null, payment_method: 'card', payment_label: 'Visa ending 4242', fee_cents: 0, fee_covered: false, tier: null, ambassador_id: null };
  const dupPerson = Object.assign(blank(dupDonor.email, dupDonor.first_name + ' ' + dupDonor.last_name), { tags: ['Donor'], gifts: 1, lifetime_cents: 18000, this_year_cents: 18000, first_gift_at: dupGift.paid_at, last_gift_at: dupGift.paid_at, funds: ['general'] });

  return {
    now: WORLD_NOW, D0, dana, staff, ambRows: ambRows.map((a) => { const o = Object.assign({}, a); delete o._gifts; delete o._profile; return o; }), donors: allDonors, gifts: allGifts, campaignGifts: gifts, campaign, invites,
    testimonials, merchOrders, people: Array.from(people.values()), dup: { donor: dupDonor, gift: dupGift, person: dupPerson },
    referral: { profile_id: dana.id, code: REFERRAL_CODE, created_at: iso(now - 12 * D) },
  };
}
