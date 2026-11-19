/**
 * POST /api/square-webhook
 * Square calls this when a payment, refund, invoice or subscription changes. It is the ONLY place a gift
 * becomes paid (donations.status = 'completed'); the browser is never trusted for that. When a gift is
 * paid it sends the designed receipt exactly once, alerts staff, asks the database to assign a Founders seat
 * (a one-time gift at the founder level, or the monthly payment that brings a subscription to the founder minimum), and for the first payment of a monthly gift also sends the monthly welcome.
 * Later payments of a monthly gift (payment 2 onward, counted as completed donations on the subscription)
 * get monthly-thanks-NN instead of the receipt: payment 2 sends 02, payment 12 sends 12, payment 13 cycles
 * back to 02. Each of those templates carries that month's receipt facts, so it is the month's receipt.
 * Receipt wording (goods or no goods, fair market value, signer) comes from api/_lib/statement.js.
 *
 * Event types handled: payment.created, payment.updated, refund.created, refund.updated,
 * invoice.payment_made, subscription.created, subscription.updated. Anything else is answered 200 and
 * ignored (Square stops retrying).
 *
 * Idempotency: (1) every event id is recorded in square_events and a finished event is acknowledged and
 * skipped; (2) the receipt is claimed with a single conditional UPDATE on donations.receipt_sent_at;
 * (3) sendTemplate gets idempotencyKey = the payment id. Any one of these alone is enough to stop a
 * second receipt; all three are kept.
 *
 * Environment variables:
 *   SQUARE_WEBHOOK_SIGNATURE_KEY   secret, shown when the webhook subscription is created
 *   SQUARE_WEBHOOK_URL             the exact URL registered with Square (the signature covers this string,
 *                                  so it must match character for character: https, no trailing slash).
 *                                  Staging: https://jdf-preview.vercel.app/api/square-webhook
 *   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (SUPABASE_SECRET_KEY also accepted)
 *   SQUARE_ACCESS_TOKEN, SQUARE_ENVIRONMENT, SQUARE_API_VERSION   only to read a refunded total
 *   RECEIPT_TAX_STATEMENT          optional. Without it no tax box is sent.
 *   Email (api/_lib/email.js, lane B): RESEND_API_KEY, EMAIL_FROM, STAFF_NOTIFY_TO
 *
 * Raw body: the signature is computed over the exact bytes Square sent. See rawBody() and the exported
 * config. If only a parsed body is available the signature is also tried against its re-serialization;
 * a match is still proof of authenticity (only the key holder can produce it), a mismatch is refused.
 */
const crypto = require('node:crypto');

const sbHeaders = (key, bearer) => Object.assign(
  { apikey: key },
  bearer ? { Authorization: 'Bearer ' + bearer } : (String(key).startsWith('sb_') ? {} : { Authorization: 'Bearer ' + key })
);
const dbKey = () => process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SITE = () => String(process.env.SITE_URL || 'https://www.lajdf.com').replace(/\/+$/, '');

const money = (cents) => '$' + (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const longDate = (iso) => new Date(iso || Date.now()).toLocaleDateString('en-US', { timeZone: 'America/Los_Angeles', year: 'numeric', month: 'long', day: 'numeric' });

/* ---------------------------------------------------------------- signature */
function expectedSignature(raw, url, key) {
  return crypto.createHmac('sha256', key).update(url + raw, 'utf8').digest();
}
/** True only if `header` (base64) is HMAC-SHA256(key, notificationUrl + body). `raw` is a string or Buffer. */
function validSignature(raw, header, url, key) {
  if (raw == null || typeof header !== 'string' || !header || !url || !key) return false;
  const expected = expectedSignature(Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw), url, key);
  const given = Buffer.from(header, 'base64');
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

function rawBody(req) {
  return new Promise((resolve) => {
    if (Buffer.isBuffer(req.rawBody)) return resolve(req.rawBody);
    if (typeof req.rawBody === 'string') return resolve(Buffer.from(req.rawBody, 'utf8'));
    if (req.readableEnded || (req.complete === true && req.readable === false)) return resolve(null);
    const chunks = [];
    const timer = setTimeout(() => resolve(chunks.length ? Buffer.concat(chunks) : null), 3000);
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => { clearTimeout(timer); resolve(chunks.length ? Buffer.concat(chunks) : null); });
    req.on('error', () => { clearTimeout(timer); resolve(null); });
  });
}

/* ---------------------------------------------------------------- database */
async function sb(method, path, body, prefer) {
  const res = await fetch(process.env.SUPABASE_URL + '/rest/v1/' + path, {
    method,
    headers: { ...sbHeaders(dbKey()), 'Content-Type': 'application/json', Prefer: prefer || 'return=representation' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error('db ' + res.status + ': ' + (await res.text()));
  const text = await res.text();
  return text ? JSON.parse(text) : [];
}

const S = require('./_lib/statement.js');   // receipt wording, signer, goods and fair-market-value text (lane F)
const PM = require('./_lib/pay-method.js');  // how the donor paid, in words (lane AD)
const RP = require('./_lib/receipt-pdf.js'); // the official receipt as a PDF, and the signed download link (lane V)
const MERCH = require('./_lib/merch.js'); // merch pre-orders: purchases, kept out of the donation path (lane preorder)
const AMB = require('./_lib/ambassadors.js'); // lane campaign: gifts through an ambassador's link
const ambDb = { rest: (path, o) => sb((o && o.method) || 'GET', path, o && o.body, o && o.prefer) };

/** Brandon, 12 Nov 2026: the thank-you items are token benefits (a sticker and card, and for Founders the numbered coin,
    lapel pin and Founders Wall plaque; hats, shirts and patches moved to the Merch page). Until the accountant says
    otherwise a receipt states that no goods or services were provided. Set to false to go back to listing each level's
    items with their fair market value (giving_levels.items / fmv_cents). api/donor-giving.js uses the same constant. */
let ITEMS_ARE_TOKEN_BENEFITS = true;

/** Month N of a monthly gift (N >= 2) uses template monthly-thanks-NN. Twelve templates, 02 to 12; month 13 cycles back to 02. */
const THANKS_FIRST = 2, THANKS_LAST = 12;
function thanksTemplate(paymentNumber) {
  const n = THANKS_FIRST + ((paymentNumber - THANKS_FIRST) % (THANKS_LAST - THANKS_FIRST + 1));
  return 'monthly-thanks-' + String(n).padStart(2, '0');
}

/* ---------------------------------------------------------------- email (lane B's shared library) */
let sendTemplateFn = null;
function getSend() {
  if (sendTemplateFn) return sendTemplateFn;
  try {
    // api/_lib/email.js is built by lane B. Required lazily so this file loads (and tests run) without it.
    const lib = require('./_lib/email.js');
    sendTemplateFn = lib.sendTemplate || (lib.default && lib.default.sendTemplate);
  } catch (e) { sendTemplateFn = null; }
  return sendTemplateFn || (async () => ({ ok: false, error: 'email library missing' }));
}
async function send(args) {
  try { return (await getSend()(args)) || { ok: false, error: 'no result' }; } catch (e) { return { ok: false, error: 'send threw' }; }
}

/* ---------------------------------------------------------------- receipt, staff alert, welcome */
const STATUS = { COMPLETED: 'completed', APPROVED: 'pending', PENDING: 'pending', CANCELED: 'canceled', FAILED: 'failed' };
const FINAL = ['completed', 'refunded', 'partially_refunded'];

/** "Includes $0.88 to cover processing", or '' when the donor did not cover the fee. */
function feeNote(d) {
  const fee = Number(d && d.fee_cents) || 0;
  return d && d.fee_covered && fee > 0 ? 'Includes ' + money(fee) + ' to cover processing' : '';
}

function nextMonth(iso) {
  const d = new Date(iso || Date.now());
  d.setUTCMonth(d.getUTCMonth() + 1);
  return longDate(d.toISOString());
}

/** How the donor paid, in words (lane AD). See api/_lib/pay-method.js for the Square fields read and what is still VERIFY.
    `donation` is the stored row: its payment_method is the method the donor picked, used when Square says only "card". */
function cardLabel(payment, donation) {
  const d = PM.describePayment(payment, donation && donation.payment_method);
  return d.label || (donation && donation.payment_label) || '';
}
function bankLabel(payment) { return payment && payment.bank_account_details ? PM.describePayment(payment).label : ''; }

/** Stores the label, last four and brand on the donation. Best effort: until db/payments.sql (lane AD) is applied the
    columns do not exist, and the receipt must go out anyway. Never overwrites a stored label with nothing. */
async function storePaymentMethod(donation, payment) {
  const desc = PM.describePayment(payment, donation.payment_method);
  if (!desc.label || desc.label === donation.payment_label) return donation;
  try {
    const out = await sb('PATCH', 'donations?id=eq.' + donation.id, PM.storedColumns(desc));
    return out[0] || donation;
  } catch (e) {
    if (!/42703|PGRST204|payment_label|card_last4|card_brand/.test(String(e && e.message))) console.error('square-webhook: payment method not stored: ' + String(e && e.message).slice(0, 80));
    return donation;
  }
}

/** Giving level row, with its estimated fair market value. Never throws: if giving_levels.fmv_cents does not exist
    yet (db/funds.sql not applied) it is read without it, and if the table is unreadable the gift is treated as having no items. */
async function givingLevel(slug) {
  for (const cols of ['slug,items,fmv_cents', 'slug,items']) {
    try { return (await sb('GET', 'giving_levels?select=' + cols + '&slug=eq.' + encodeURIComponent(slug)))[0] || null; } catch (e) { /* try fewer columns */ }
  }
  console.error('square-webhook: giving_levels unreadable, receipt for tier ' + slug + ' says no items');
  return null;
}
async function fundName(slug) {
  const fallback = S.fundLabel(slug);
  try { const r = (await sb('GET', 'funds?select=label&slug=eq.' + encodeURIComponent(slug || 'general')))[0]; return (r && r.label) || fallback; } catch (e) { return fallback; }
}
/** The address the donor typed for their thank-you items, when there is one. Empty otherwise (the row then disappears). */
function donorAddress(d) {
  const line2 = [d.ship_city, [d.ship_state, d.ship_postal].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  return [d.ship_address1, d.ship_address2, line2].filter(Boolean).join(', ');
}

/* ---------------------------------------------------------------- lane AE: the account line in gift emails */
/** Does this address have a CONFIRMED member account? true, false, or null when it cannot be told. Server only, with
    the service key: the profile row (made for every sign-up, db/training.sql) gives the user id, then the auth admin
    API says whether the email is confirmed. The answer only picks the wording of the email. Never throws. */
async function hasAccount(email) {
  const e = String(email || '').trim().toLowerCase();
  if (!e) return null;
  try {
    const rows = await sb('GET', 'profiles?select=id&email=eq.' + encodeURIComponent(e) + '&limit=1');
    if (!rows.length) return false;
    const res = await fetch(process.env.SUPABASE_URL + '/auth/v1/admin/users/' + encodeURIComponent(rows[0].id), { headers: sbHeaders(dbKey()) });
    if (!res.ok) return null;
    const u = await res.json();
    return !!(u && (u.email_confirmed_at || u.confirmed_at));
  } catch (err) { return null; }
}
/** The merge fields for the account line. has: true, false or null (unknown).
      account_cta  the receipt's account line (emails/donation-receipt.html), a link to manage_url
      manage_url   My giving when there is an account; otherwise the sign-up form with this address filled in. Also the
                   "Manage your monthly gift" link of emails/monthly-thanks-NN and the button of monthly-donor-welcome. */
function accountFields(has, email) {
  const site = SITE(), enc = encodeURIComponent(String(email || '').trim().toLowerCase());
  if (has === true) return { has_account: true, account_cta: 'View your gifts', manage_url: site + '/account.html#giving' };
  if (has === false) return { has_account: false, account_cta: 'Create your account to view and manage your gifts', manage_url: site + '/account.html#signup?email=' + enc };
  // Could not tell: the sign-in form with the address filled in; it also offers Create account.
  return { has_account: null, account_cta: 'Sign in or create your account to view and manage your gifts', manage_url: site + '/account.html?email=' + enc + '#giving' };
}

/**
 * Sends the receipt (and, for a first monthly payment, the welcome) and the staff alert, once per gift.
 * The claim is a single UPDATE that only succeeds while receipt_sent_at is null, so two deliveries racing
 * each other cannot both win it. If sending fails the claim is released and the error is thrown so
 * Square retries; if email simply is not configured the claim is released quietly.
 */
async function notifyOnce(donation, payment, seat) {
  const claimed = await sb('PATCH', 'donations?id=eq.' + donation.id + '&receipt_sent_at=is.null', { receipt_sent_at: new Date().toISOString() });
  if (!claimed.length) return 'already';
  const d = claimed[0];
  const release = () => sb('PATCH', 'donations?id=eq.' + d.id, { receipt_sent_at: null }, 'return=minimal').catch(() => {});

  let donor = null;
  if (d.donor_id) donor = (await sb('GET', 'donors?select=email,first_name,last_name,phone,sms_consent&id=eq.' + d.donor_id))[0] || null;
  const to = d.donor_email || (donor && donor.email);
  if (!to) { await release(); return 'no_recipient'; }

  const first = (donor && donor.first_name) || '';
  const full = [first, donor && donor.last_name].filter(Boolean).join(' ');
  const receiptId = S.receiptId(d.id);
  const monthly = d.frequency === 'monthly';
  const dedication = d.dedication_type && d.dedication_name
    ? (d.dedication_type === 'honor' ? 'In honor of ' : 'In memory of ') + d.dedication_name : '';

  // Which payment of the subscription is this? Completed gifts on it, this one included.
  let paymentNumber = 1;
  if (monthly && d.subscription_id) {
    const done = await sb('GET', 'donations?select=id&subscription_id=eq.' + d.subscription_id + '&status=eq.completed');
    paymentNumber = Math.max(1, done.filter((x) => x.id !== d.id).length + 1);
  }
  const renewal = monthly && !!d.subscription_id && paymentNumber >= 2;

  // Goods and services wording. Monthly gifts never carry items. A one-time gift carries them only when the
  // donor did not opt out and the giving level lists items.
  const level = (!ITEMS_ARE_TOKEN_BENEFITS && !monthly && d.tier && d.merch_opt_out === false) ? await givingLevel(d.tier) : null;
  const goods = S.goodsInfo({ amountCents: d.amount_cents, items: level ? level.items : '', fmvCents: level ? level.fmv_cents : null });
  if (goods.unknownValue) console.error('square-webhook: receipt ' + receiptId + ' went out with the fair market value of thank-you items to be confirmed (set giving_levels.fmv_cents for ' + d.tier + ')');

  const data = {
    first_name: first, amount: money(d.amount_cents), date: longDate(d.paid_at), receipt_date: longDate(),
    frequency: monthly ? 'Monthly gift' : 'One-time gift', payment_method: cardLabel(payment, d), receipt_id: receiptId,
    // Optional row on the receipt email and PDF; empty (so removed) unless the donor chose to cover the fee.
    fee_note: feeNote(d),
    fund: await fundName(d.fund), full_name: full || to, donor_email: to, donor_phone: (donor && donor.phone) || '',
    donor_address: donorAddress(d), dedication, display_name: d.is_anonymous ? '' : full,
    recognition: d.is_anonymous ? 'Anonymous, as you asked' : (full ? 'Listed as ' + full : ''),
    goods_statement: goods.statement, goods_value: goods.goods_value, deductible_amount: goods.deductible_amount,
    signer_name: S.SIGNER.name, signer_title: S.SIGNER.title,
  };
  if (monthly) data.next_charge_date = nextMonth(d.paid_at);
  Object.assign(data, accountFields(await hasAccount(to), to));   // lane AE: create an account, or view your gifts
  // The tax sentence is whatever the accountant approved. Unset: the key is not sent at all.
  if (process.env.RECEIPT_TAX_STATEMENT) data.tax_statement = process.env.RECEIPT_TAX_STATEMENT;

  // Lane V: the legal receipt is a PDF attached to the email, and the email links to the same PDF for download.
  // The link is a signed token (no database column needed). Without a signing secret the button goes to My giving.
  data.receipt_url = RP.downloadUrl(d.id) || (SITE() + '/account');
  let attachments;
  try { attachments = [{ filename: RP.receiptFileName(receiptId), content: RP.buildReceiptPdf(data).toString('base64') }]; }
  catch (e) { console.error('square-webhook: receipt PDF not built for ' + receiptId + ': ' + String(e && e.message).slice(0, 80)); }

  // A monthly renewal gets that month's thank-you, which is also its receipt. Everything else gets the receipt.
  const template = renewal ? thanksTemplate(paymentNumber) : 'donation-receipt';
  const r = await send({ template, to, data, idempotencyKey: d.square_payment_id || d.id, attachments });
  if (!r.ok) {
    await release();
    if (/not configured|library missing/i.test(String(r.error))) { console.error('square-webhook: receipt not sent: ' + r.error); return 'email_unavailable'; }
    throw new Error('receipt not sent: ' + r.error);
  }

  // First payment of a monthly gift: also the welcome, once per subscription.
  if (monthly && d.subscription_id && paymentNumber === 1) {
    const w = await send({
      template: 'monthly-donor-welcome', to, idempotencyKey: 'welcome-' + d.subscription_id,
      data: Object.assign({}, data),   // manage_url: My giving, or create the account first (lane AE)
    });
    if (!w.ok) console.error('square-webhook: welcome not sent: ' + w.error);
  }

  // A Founders seat (monthly or one-time): the welcome, once per donation. The receipt above already shows a one-time seat.
  if (seat) {
    const f = await send({
      template: 'founders-welcome', to, idempotencyKey: 'founder:' + d.id,
      data: { first_name: first, founder_number: String(seat), full_name: full || to, signer_name: S.SIGNER.name, signer_title: S.SIGNER.title },
    });
    if (!f.ok) console.error('square-webhook: founders welcome not sent: ' + f.error);
  }

  if (process.env.STAFF_NOTIFY_TO) {
    const fund = d.fund || 'general';
    const summary = money(d.amount_cents) + (monthly ? ' monthly' : '') + ', fund: ' + fund + (seat ? ', Founders seat No. ' + seat + (monthly ? ' (monthly gifts on this subscription reached the founder minimum)' : '') : '') +
      (d.tier === 'founder' && !seat && !monthly ? ', founder-level gift but NO seat assigned (seats full?)' : '') +
      (goods.unknownValue ? ', RECEIPT NEEDS ATTENTION: thank-you items went out with the fair market value still to be confirmed (set it on the giving level, then send the donor the figure)' : '') +
      (renewal ? ', month ' + paymentNumber + ' of the subscription' : '') +
      (feeNote(d) ? ', ' + feeNote(d).toLowerCase() : '') + (data.payment_method ? ', paid with ' + data.payment_method : '');
    const s = await send({
      template: 'internal-staff-notification', idempotencyKey: 'staff-' + (d.square_payment_id || d.id), replyTo: to,
      data: {
        event_type: 'gift', summary, contact_name: full || to, contact_email: to, contact_phone: (donor && donor.phone) || '',
        sms_consent: donor ? (donor.sms_consent ? 'Yes' : 'No') : '', anonymous: d.is_anonymous ? 'Yes' : 'No',
        amount: money(d.amount_cents), frequency: data.frequency, dedication, receipt_id: receiptId,
        submitted_at: new Date().toLocaleString('en-US', { timeZone: 'America/Los_Angeles' }), source_page: 'donate',
      },
    });
    if (!s.ok) console.error('square-webhook: staff alert not sent: ' + s.error);
  }
  return 'sent';
}

/* ---------------------------------------------------------------- payment */
async function linkDonation(donation, payment) {
  if (donation.donor_id) return donation;
  const patch = {};
  // 1. A gift from the embedded form carries our intent id as the payment's reference_id.
  let intent = null;
  if (payment.reference_id && UUID.test(payment.reference_id)) {
    intent = (await sb('GET', 'donation_intents?select=*&id=eq.' + payment.reference_id))[0] || null;
  }
  // 2. A monthly renewal arrives with a Square customer that has a subscription with us.
  if (!intent && payment.customer_id) {
    // A donor who changed their monthly amount (api/donor-subscription.js) has pending_amount_cents until the first
    // payment at the new amount arrives; match either, and then make the new amount the current one.
    const subs = await sb('GET', 'subscriptions?select=id,donor_id,is_anonymous,dedication_type,dedication_name,donor_email,fund,amount_cents,pending_amount_cents&square_customer_id=eq.' +
      encodeURIComponent(payment.customer_id) + '&or=(amount_cents.eq.' + donation.amount_cents + ',pending_amount_cents.eq.' + donation.amount_cents + ')&order=created_at.desc&limit=1')
      .catch(async () => sb('GET', 'subscriptions?select=id,donor_id,is_anonymous,dedication_type,dedication_name,donor_email,fund&square_customer_id=eq.' +   // db/crm.sql not applied yet
        encodeURIComponent(payment.customer_id) + '&amount_cents=eq.' + donation.amount_cents + '&order=created_at.desc&limit=1'));
    if (subs[0] && subs[0].pending_amount_cents === donation.amount_cents && subs[0].amount_cents !== donation.amount_cents) {
      await sb('PATCH', 'subscriptions?id=eq.' + subs[0].id, { amount_cents: donation.amount_cents, pending_amount_cents: null }, 'return=minimal').catch(() => {});
    }
    if (subs[0]) {
      Object.assign(patch, {
        donor_id: subs[0].donor_id, frequency: 'monthly', subscription_id: subs[0].id, source: 'subscription', fund: subs[0].fund || 'general',
        is_anonymous: subs[0].is_anonymous, dedication_type: subs[0].dedication_type, dedication_name: subs[0].dedication_name,
        donor_email: donation.donor_email || subs[0].donor_email,
      });
      // Lane campaign: a monthly gift started through an ambassador's link keeps crediting them.
      const amb = donation.ambassador_id ? null : await AMB.subscriptionAmbassador(ambDb, subs[0].id);
      if (amb) patch.ambassador_id = amb;
    }
  }
  // 3. The hosted checkout link: match what the donor typed by email, amount and time.
  if (!intent && !patch.donor_id && donation.donor_email) {
    const since = new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString();
    intent = (await sb('GET', 'donation_intents?select=*&email=eq.' + encodeURIComponent(donation.donor_email) +
      '&amount_cents=eq.' + donation.amount_cents + '&matched_donation=is.null&created_at=gte.' + encodeURIComponent(since) + '&order=created_at.desc&limit=1'))[0] || null;
    if (intent) patch.source = 'hosted';
  }
  if (intent) {
    // Lane dedupe: match an existing donor (email or merged address, Square customer, phone + name) before creating one.
    const donor = await require('./_lib/donor-match.js').ensureDonor(sb,
      { email: intent.email, first_name: intent.first_name, last_name: intent.last_name, phone: intent.phone, sms_consent: intent.sms_consent }, payment.customer_id);
    const donors = donor ? [donor] : [];
    Object.assign(patch, {
      donor_id: donors[0] && donors[0].id, frequency: intent.frequency === 'monthly' ? 'monthly' : 'once', fund: intent.fund || 'general',
      donor_email: donation.donor_email || intent.email,
      is_anonymous: intent.is_anonymous, dedication_type: intent.dedication_type, dedication_name: intent.dedication_name,
    });
    ['tier', 'merch_opt_out', 'shirt_size', 'ship_name', 'ship_address1', 'ship_address2', 'ship_city', 'ship_state', 'ship_postal', 'wall_display_name', 'ambassador_id']
      .forEach((k) => { if (intent[k] !== undefined && intent[k] !== null) patch[k] = intent[k]; });
    // Cover the fee: only when the intent's own figures agree with what Square took (gift + fee).
    if (intent.fee_covered === true && Number(intent.fee_cents) > 0 && Number(intent.amount_cents) + Number(intent.fee_cents) === donation.amount_cents) {
      patch.fee_covered = true; patch.fee_cents = Number(intent.fee_cents);
    }
    if (payment.bank_account_details) patch.payment_method = 'ach';
    await sb('PATCH', 'donation_intents?id=eq.' + intent.id, { matched_donation: donation.id }, 'return=minimal');
  }
  if (!Object.keys(patch).length) return donation;
  const patched = await sb('PATCH', 'donations?id=eq.' + donation.id, patch);
  return patched[0] || donation;
}

/**
 * QA H3. Square sends events for the whole seller account. A payment is a JDF donation only if it is ours:
 *   1. it was taken at SQUARE_LOCATION_ID (a payment with a different location is never ours; with no
 *      SQUARE_LOCATION_ID set at all nothing is accepted), AND
 *   2. we already hold its donation row (the embedded form recorded it), or its reference_id is one of our
 *      donation intents, or its Square customer has one of our subscriptions, or it is the hosted donation link:
 *      the payer's email and amount match a recent, unmatched intent that the donate page made.
 * Anything else (an in-person sale, an invoice, merch, another location) is logged and skipped: it is never stored
 * as a donation and nobody is sent a receipt for it.
 */
async function isOurPayment(payment, existing) {
  const here = process.env.SQUARE_LOCATION_ID;
  if (!here) return { ours: false, why: 'SQUARE_LOCATION_ID not set' };
  if (payment.location_id && payment.location_id !== here) return { ours: false, why: 'other location' };
  if (existing) return { ours: true };
  if (payment.reference_id && UUID.test(payment.reference_id)) {
    const it = (await sb('GET', 'donation_intents?select=id&id=eq.' + payment.reference_id))[0];
    if (it) return { ours: true };
  }
  if (payment.customer_id) {
    const sub = (await sb('GET', 'subscriptions?select=id&square_customer_id=eq.' + encodeURIComponent(payment.customer_id) + '&limit=1'))[0];
    if (sub) return { ours: true };
  }
  if (payment.buyer_email_address && payment.amount_money) {
    const since = new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString();
    const it = (await sb('GET', 'donation_intents?select=id&email=eq.' + encodeURIComponent(String(payment.buyer_email_address).toLowerCase()) +
      '&amount_cents=eq.' + Number(payment.amount_money.amount) + '&matched_donation=is.null&created_at=gte.' + encodeURIComponent(since) + '&limit=1'))[0];
    if (it) return { ours: true };
  }
  return { ours: false, why: 'no matching intent, subscription or donation' };
}

/** QA M1. Refund state comes from payment.refunded_money, the sum of every refund on the payment. Square keeps a
    refunded payment at COMPLETED and only adds refunded_money, so this is the only reliable source. Returns null when
    the payment carries no refund. */
function refundFromPayment(payment, amountCents) {
  const m = payment && payment.refunded_money;
  const n = m && Number(m.amount);
  if (!Number.isFinite(n) || n <= 0) return null;
  const refunded = Math.min(Number.isFinite(amountCents) ? amountCents : n, n);
  return { refunded, status: refunded >= amountCents ? 'refunded' : 'partially_refunded' };
}

async function alertFailedTransfer(donation, payment) {
  if (!process.env.STAFF_NOTIFY_TO) { console.error('square-webhook: bank transfer ' + payment.id + ' FAILED (STAFF_NOTIFY_TO not set, nobody alerted)'); return; }
  const who = donation.donor_email || payment.buyer_email_address || '';
  const r = await send({
    template: 'internal-staff-notification', idempotencyKey: 'ach-failed-' + payment.id, replyTo: who || undefined,
    data: {
      event_type: 'gift',
      summary: 'BANK TRANSFER FAILED: ' + money(donation.amount_cents) + ' from ' + (who || 'unknown donor') + '. The gift is marked failed and no receipt was sent. Square payment ' + payment.id + '. Contact the donor if you want to arrange another way to give.',
      contact_name: who, contact_email: who, contact_phone: '', sms_consent: '', anonymous: donation.is_anonymous ? 'Yes' : 'No',
      amount: money(donation.amount_cents), frequency: 'One-time gift', dedication: '', receipt_id: S.receiptId(donation.id),
      submitted_at: new Date().toLocaleString('en-US', { timeZone: 'America/Los_Angeles' }), source_page: 'donate',
    },
  });
  if (!r.ok) throw new Error('failed-transfer alert not sent: ' + r.error);   // Square retries the event
}

async function onPayment(payment) {
  if (!payment || !payment.id) return;
  // Lane preorder: a merch pre-order is a purchase. If this payment belongs to one, it is settled there and never
  // reaches the donation path below (no donation row, no tax receipt). See api/_lib/merch.js.
  if (await MERCH.onPaymentEvent(sb, send, payment)) return;
  const status = STATUS[String(payment.status || '').toUpperCase()] || 'pending';
  const existing = (await sb('GET', 'donations?select=id,status,refunded_cents&square_payment_id=eq.' + encodeURIComponent(payment.id)))[0];

  const gate = await isOurPayment(payment, existing);
  if (!gate.ours) {
    console.error('square-webhook: payment ' + payment.id + ' skipped, not a JDF donation (' + gate.why + ')');
    return;
  }

  const row = {
    square_payment_id: payment.id,
    amount_cents: payment.amount_money ? Number(payment.amount_money.amount) : undefined,
    currency: payment.amount_money ? payment.amount_money.currency : undefined,
    square_order_id: payment.order_id || undefined,
    square_customer_id: payment.customer_id || undefined,
    receipt_url: payment.receipt_url || undefined,
    paid_at: payment.created_at || undefined,
  };
  // Events can arrive out of order: a late "pending" must never undo "completed" or a refund (QA M1).
  if (!(existing && FINAL.includes(existing.status))) row.status = status;
  // Refund state and total are read from the payment itself on every event, so a later payment event can
  // only confirm a refund, never undo it. refunded_cents never goes down.
  const amount = row.amount_cents;
  const ref = amount !== undefined ? refundFromPayment(payment, amount) : null;
  if (ref && status === 'completed') {
    row.status = ref.status;
    row.refunded_cents = Math.max(ref.refunded, (existing && existing.refunded_cents) || 0);
    if (!existing || existing.status === 'completed' || existing.status === 'pending') row.refunded_at = new Date().toISOString();
  }
  if (payment.buyer_email_address) row.donor_email = String(payment.buyer_email_address).toLowerCase();
  Object.keys(row).forEach((k) => row[k] === undefined && delete row[k]);

  // merge-duplicates updates only the columns sent, so what api/square-pay.js recorded is left alone.
  const rows = await sb('POST', 'donations?on_conflict=square_payment_id', row, 'resolution=merge-duplicates,return=representation');
  let donation = rows[0];
  if (!donation) return;
  donation = await storePaymentMethod(donation, payment);
  // A declined or canceled attempt must not create or rename a donor (found on staging: a declined
  // attempt with the same email renamed the donor before a real gift's receipt went out).
  if (donation.status === 'failed' || donation.status === 'canceled') {
    // A bank transfer is accepted first and can fail days later (insufficient funds, closed account...).
    // Tell staff once; the donor has no completed gift and gets no receipt.
    if (donation.status === 'failed' && payment.bank_account_details && !(existing && existing.status === 'failed')) await alertFailedTransfer(donation, payment);
    return;
  }
  donation = await linkDonation(donation, payment);

  if (donation.status !== 'completed') return;

  // Founders seat. The database function decides, for one-time AND monthly gifts (db/founders.sql): a one-time gift
  // at or above the founder minimum, or the monthly payment at which a subscription's completed gifts reach it.
  // It is idempotent: a gift that has a seat keeps it, and a gift that does not qualify gets null. Gifts imported
  // from Square's history are skipped by the function itself (a staff confirmation is needed for those).
  let seat = donation.founder_number || null;
  if (!seat) {
    try {
      const r = await sb('POST', 'rpc/assign_founder_number', { p_donation: donation.id });
      seat = typeof r === 'number' ? r : null;
    } catch (e) {
      // Do not lose the receipt over a seat problem; the next payment event for this gift tries again.
      console.error('square-webhook: assign_founder_number failed: ' + String(e.message).slice(0, 120));
    }
  }
  await notifyOnce(donation, payment, seat);
  // Lane campaign: "someone just gave through your link", once per gift. Never throws, never blocks the receipt.
  if (donation.ambassador_id) await AMB.notifyGift(ambDb, send, donation);
}

/* ---------------------------------------------------------------- refunds, invoices, subscriptions */
async function refundedTotal(paymentId, fallback) {
  // The payment's own refunded_money is the sum of all refunds, so repeated events never double count.
  try {
    const base = process.env.SQUARE_ENVIRONMENT === 'sandbox' ? 'https://connect.squareupsandbox.com' : 'https://connect.squareup.com';
    const res = await fetch(base + '/v2/payments/' + encodeURIComponent(paymentId), {
      headers: { Authorization: 'Bearer ' + process.env.SQUARE_ACCESS_TOKEN, 'Square-Version': process.env.SQUARE_API_VERSION },
    });
    const j = await res.json();
    if (res.ok && j.payment && j.payment.refunded_money && Number.isFinite(Number(j.payment.refunded_money.amount))) return Number(j.payment.refunded_money.amount);
  } catch (e) { /* use the fallback */ }
  return fallback;
}

async function onRefund(refund) {
  if (!refund || !refund.payment_id) return;
  if (String(refund.status || '').toUpperCase() !== 'COMPLETED') return;
  const rows = await sb('GET', 'donations?select=id,amount_cents,refunded_cents&square_payment_id=eq.' + encodeURIComponent(refund.payment_id));
  if (!rows[0]) {                             // not a donation (QA H3). Lane preorder: it may be a merch order's refund.
    await MERCH.onRefundEvent(sb, refund, (fallback) => refundedTotal(refund.payment_id, fallback));
    return;
  }
  const thisRefund = refund.amount_money ? Number(refund.amount_money.amount) : rows[0].amount_cents;
  // The payment's refunded_money is the total of all refunds. If it cannot be read, fall back to the largest
  // figure known so far, so two partial refunds never overwrite each other with the smaller number.
  const known = Number(rows[0].refunded_cents) || 0;
  const total = await refundedTotal(refund.payment_id, Math.max(known, thisRefund));
  const refunded = Math.min(rows[0].amount_cents, Math.max(known, total));
  await sb('PATCH', 'donations?id=eq.' + rows[0].id, {
    status: refunded >= rows[0].amount_cents ? 'refunded' : 'partially_refunded',
    refunded_cents: refunded, refunded_at: new Date().toISOString(),
  }, 'return=minimal');
}

async function onInvoice(invoice) {
  // A monthly gift is billed by Square as an invoice tied to the subscription. The money arrives as a
  // payment event; this labels that donation if it is already there. (onPayment also matches by customer.)
  if (!invoice || !invoice.subscription_id || !invoice.order_id) return;
  const subs = await sb('GET', 'subscriptions?select=id,donor_id,fund&square_subscription_id=eq.' + encodeURIComponent(invoice.subscription_id));
  if (!subs[0]) return;
  await sb('PATCH', 'donations?square_order_id=eq.' + encodeURIComponent(invoice.order_id),
    { frequency: 'monthly', subscription_id: subs[0].id, donor_id: subs[0].donor_id, source: 'subscription', fund: subs[0].fund || 'general' }, 'return=minimal');
}

async function onSubscription(sub) {
  if (!sub || !sub.id) return;
  const status = String(sub.status || '').toLowerCase();
  const patch = { status };
  if (status === 'canceled' || status === 'deactivated') patch.canceled_at = new Date().toISOString();
  await sb('PATCH', 'subscriptions?square_subscription_id=eq.' + encodeURIComponent(sub.id), patch, 'return=minimal');
}

/* ---------------------------------------------------------------- event bookkeeping */
const HANDLED = ['payment.created', 'payment.updated', 'refund.created', 'refund.updated', 'invoice.payment_made', 'subscription.created', 'subscription.updated'];

/** 'new' | 'done' | 'busy'. If the bookkeeping table does not exist yet, processing goes ahead:
    every step below is safe to repeat. */
async function claimEvent(id, type) {
  if (!id) return 'new';
  try {
    const ins = await sb('POST', 'square_events?on_conflict=event_id', { event_id: id, event_type: type }, 'resolution=ignore-duplicates,return=representation');
    if (ins[0]) return 'new';
    const old = (await sb('GET', 'square_events?select=processed_at,received_at&event_id=eq.' + encodeURIComponent(id)))[0];
    if (old && old.processed_at) return 'done';
    if (old && Date.now() - new Date(old.received_at).getTime() < 30000) return 'busy';
    return 'new';   // an earlier attempt failed part-way: run it again
  } catch (e) {
    console.error('square-webhook: square_events unavailable (' + String(e.message).slice(0, 40) + '), continuing');
    return 'new';
  }
}
async function finishEvent(id) {
  if (!id) return;
  try { await sb('PATCH', 'square_events?event_id=eq.' + encodeURIComponent(id), { processed_at: new Date().toISOString() }, 'return=minimal'); } catch (e) { /* bookkeeping only */ }
}

/* ---------------------------------------------------------------- handler */
async function handler(req, res) {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).json({ ok: false }); }
  const env = process.env;
  if (!env.SQUARE_WEBHOOK_SIGNATURE_KEY || !env.SQUARE_WEBHOOK_URL || !env.SUPABASE_URL || !dbKey()) {
    return res.status(503).json({ ok: false, error: 'not_configured' });
  }

  let raw = await rawBody(req);
  if (!raw && typeof req.body === 'string') raw = Buffer.from(req.body, 'utf8');
  if (!raw && Buffer.isBuffer(req.body)) raw = req.body;
  const header = req.headers['x-square-hmacsha256-signature'];
  let ok = raw ? validSignature(raw, header, env.SQUARE_WEBHOOK_URL, env.SQUARE_WEBHOOK_SIGNATURE_KEY) : false;
  if (!ok && !raw && req.body && typeof req.body === 'object') {
    // Platform already parsed the body. Authentic only if the re-serialization happens to carry a valid signature.
    raw = Buffer.from(JSON.stringify(req.body), 'utf8');
    ok = validSignature(raw, header, env.SQUARE_WEBHOOK_URL, env.SQUARE_WEBHOOK_SIGNATURE_KEY);
  }
  if (!ok) {
    console.error('square-webhook: signature check failed' + (raw ? '' : ' (no raw body available)'));
    return res.status(401).json({ ok: false });
  }

  let event;
  try { event = JSON.parse(raw.toString('utf8')); } catch (e) { return res.status(400).json({ ok: false }); }
  if (!event || typeof event !== 'object' || !HANDLED.includes(event.type)) return res.status(200).json({ ok: true, ignored: true });

  const claim = await claimEvent(event.event_id, event.type);
  if (claim === 'done') return res.status(200).json({ ok: true, duplicate: true });
  if (claim === 'busy') return res.status(500).json({ ok: false, error: 'in_progress' });

  const obj = (event.data && event.data.object) || {};
  try {
    switch (event.type) {
      case 'payment.created':
      case 'payment.updated': await onPayment(obj.payment); break;
      case 'refund.created':
      case 'refund.updated': await onRefund(obj.refund); break;
      case 'invoice.payment_made': await onInvoice(obj.invoice); break;
      case 'subscription.created':
      case 'subscription.updated': await onSubscription(obj.subscription); break;
      default: break;
    }
    await finishEvent(event.event_id);
    return res.status(200).json({ ok: true });
  } catch (err) {
    // A non-2xx answer makes Square retry later. Every step above is safe to run twice.
    console.error('square-webhook: ' + event.type + ' failed', err && err.message);
    return res.status(500).json({ ok: false });
  }
}

module.exports = handler;
// Vercel: do not parse the body, so the signed bytes are intact.
module.exports.config = { api: { bodyParser: false } };
module.exports._test = { get ITEMS_ARE_TOKEN_BENEFITS() { return ITEMS_ARE_TOKEN_BENEFITS; }, _setTokenBenefits: (v) => { ITEMS_ARE_TOKEN_BENEFITS = !!v; }, validSignature, expectedSignature, STATUS, cardLabel, bankLabel, feeNote, alertFailedTransfer, nextMonth, thanksTemplate, donorAddress, _setSend: (fn) => { sendTemplateFn = fn; }, refundFromPayment, isOurPayment };
// Lane AE: the account line (pure part and lookup, for tests).
Object.assign(module.exports._test, { accountFields, hasAccount });
