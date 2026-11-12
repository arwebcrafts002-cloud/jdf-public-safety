/**
 * GET /api/receipt   The official donation receipt (or an annual statement) as a PDF download.
 *
 *   ?t=<token>                 one gift's receipt. <token> is EITHER the signed token in the receipt email's button
 *                              ("d" + 44 characters, made by api/_lib/receipt-pdf.js) OR the public_token of the donation
 *                              intent that the thank-you page already carries (donation_intents.public_token).
 *                              No sign-in: the token is the secret. Unguessable; anything else is a 404.
 *   ?id=<donation id>          one of the SIGNED-IN person's own gifts (My giving). Header: Authorization: Bearer <access token>.
 *   ?year=YYYY                 the signed-in person's annual giving statement. Bearer token required. With ?t= as well, the gift
 *                              behind the token must belong to the signed-in person (the email must match), else 404.
 *
 * Answers application/pdf with Content-Disposition: attachment; filename="JDF-receipt-<number>.pdf". Never reveals whether a
 * token is close: every failure is the same 404 page. Rate limits come from the firewall (vercel.json). Responses are never cached.
 *
 * Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY. RECEIPT_LINK_SECRET (optional; the signing secret defaults to the service key).
 */
'use strict';
const S = require('./_lib/statement.js');
const RP = require('./_lib/receipt-pdf.js');
const TN = require('./training-notify.js').lib;
const DG = require('./donor-giving.js').lib;
const PM = require('./_lib/pay-method.js');   // lane AD: how the donor paid

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INTENT_TOKEN = /^[A-Za-z0-9_-]{20,64}$/;
const COUNTED = ['completed', 'partially_refunded'];
const lower = (v) => String(v == null ? '' : v).trim().toLowerCase();
const q = encodeURIComponent;
const money = S.money;

class Refuse extends Error { constructor(status, code) { super(code); this.status = status; this.code = code; } }

const COLS = 'id,paid_at,amount_cents,refunded_cents,status,frequency,fund,tier,merch_opt_out,subscription_id,donor_id,donor_email,' +
  'is_anonymous,dedication_type,dedication_name,ship_address1,ship_address2,ship_city,ship_state,ship_postal,fee_cents,fee_covered';

// Lane AD: the stored payment label. Columns from db/payments.sql; until it is applied they are read without them.
const AD_COLS = ',payment_label,payment_method';
const withPay = (run) => run(COLS + AD_COLS).catch((e) => (e && (e.code === '42703' || e.code === 'PGRST204') ? run(COLS) : Promise.reject(e)));

function address(g) {
  const line2 = [g.ship_city, [g.ship_state, g.ship_postal].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  return [g.ship_address1, g.ship_address2, line2].filter(Boolean).join(', ');
}
async function fundLabels(ctx) {
  const out = {};
  try { (await ctx.db.rest('funds?select=slug,label')).forEach((f) => { out[f.slug] = f.label; }); } catch (e) { /* funds table optional */ }
  return out;
}

/** The merge fields of the receipt for one gift: the same facts and wording as the receipt the webhook emails. */
function receiptData(g, donor, funds) {
  donor = donor || {};
  const full = [donor.first_name, donor.last_name].filter(Boolean).join(' ');
  const email = g.donor_email || donor.email || '';
  // Thank-you items are token benefits (ITEMS_ARE_TOKEN_BENEFITS in api/square-webhook.js), so the receipt says no goods or services.
  const goods = S.goodsInfo({ amountCents: g.amount_cents, items: '', fmvCents: null });
  const data = {
    amount: money(g.amount_cents), date: S.longDate(g.paid_at), receipt_date: S.longDate(g.paid_at),
    frequency: g.frequency === 'monthly' ? 'Monthly gift' : 'One-time gift', payment_method: PM.labelForRow(g), receipt_id: S.receiptId(g.id),
    fund: funds[g.fund] || S.fundLabel(g.fund), full_name: full || email, donor_email: email, donor_phone: donor.phone || '',
    donor_address: address(g),
    dedication: g.dedication_type && g.dedication_name ? (g.dedication_type === 'honor' ? 'In honor of ' : 'In memory of ') + g.dedication_name : '',
    goods_statement: goods.statement, goods_value: goods.goods_value, deductible_amount: goods.deductible_amount,
    signer_name: S.SIGNER.name, signer_title: S.SIGNER.title,
    fee_note: g.fee_covered && g.fee_cents > 0 ? 'Includes ' + money(g.fee_cents) + ' to cover processing' : '',
  };
  if (g.refunded_cents) data.goods_statement = goods.statement + ' A refund of ' + money(g.refunded_cents) + ' was made on this gift.';
  if (process.env.RECEIPT_TAX_STATEMENT) data.tax_statement = process.env.RECEIPT_TAX_STATEMENT;
  return data;
}

/** The donation row for a download token, or null. Accepts a signed token or an intent public_token. */
async function giftForToken(ctx, t) {
  let id = RP.parseReceiptToken(t);
  if (!id && INTENT_TOKEN.test(t)) {
    const it = (await ctx.db.rest('donation_intents?select=matched_donation,matched_subscription&public_token=eq.' + q(t) + '&limit=1'))[0];
    if (it && it.matched_donation) id = it.matched_donation;
    else if (it && it.matched_subscription) {
      const first = (await ctx.db.rest('donations?select=id&subscription_id=eq.' + q(it.matched_subscription) + '&status=eq.completed&order=paid_at.asc&limit=1'))[0];
      id = first && first.id;
    }
  }
  if (!id || !UUID.test(String(id))) return null;
  const g = (await withPay((cols) => ctx.db.rest('donations?select=' + cols + '&id=eq.' + id + '&limit=1')))[0];
  return g && COUNTED.includes(g.status) ? g : null;
}
async function donorOf(ctx, g) {
  if (!g.donor_id) return null;
  return (await ctx.db.rest('donors?select=id,email,first_name,last_name,phone&id=eq.' + q(g.donor_id) + '&limit=1'))[0] || null;
}

/** The signed-in person's own donors and gifts (the same rules as api/donor-giving.js: confirmed email, merged addresses, exact re-check). */
async function myGifts(ctx, me) {
  const emails = await DG.addresses(ctx, me.email);
  const donors = (await ctx.db.rest('donors?select=id,email,first_name,last_name,phone&or=' + q('(' + emails.map((e) => 'email.ilike.' + DG.inList([e]).slice(1, -1)).join(',') + ')')))
    .filter((d) => emails.includes(lower(d.email)));
  const ids = donors.map((d) => d.id);
  const rows = (await withPay((cols) => ctx.db.restAll('donations?select=' + cols + '&order=paid_at.desc' + DG.personFilter(emails, ids), 5000)))
    .filter((r) => ['completed', 'partially_refunded', 'refunded'].includes(r.status) && DG.isMine(r, emails, ids));
  return { emails, donors, gifts: rows };
}

async function statementPdf(ctx, me, year) {
  const { donors, gifts } = await myGifts(ctx, me);
  const funds = await fundLabels(ctx);
  const donor = donors[0] || {};
  const st = S.buildStatement(gifts, { year, donor: { first_name: donor.first_name, last_name: donor.last_name, email: me.email, address: address(gifts.find(address) || {}) }, levels: {}, funds });
  return { pdf: RP.buildStatementPdf(st), name: 'JDF-giving-statement-' + year + '.pdf' };
}

const notFoundPage = '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="robots" content="noindex"><title>Receipt not found</title>' +
  '<body style="font-family:Helvetica,Arial,sans-serif;max-width:34rem;margin:12vh auto;padding:0 1.5rem;color:#0b1329">' +
  '<h1 style="font-size:1.4rem">We could not find that receipt</h1><p>The link may be incomplete or out of date. Your receipt was also attached to the email we sent when your gift arrived, ' +
  'and signed-in donors can download every receipt from <a href="/account">My giving</a>.</p><p>Questions: (213) 260-0061 or <a href="mailto:info@lajdf.com">info@lajdf.com</a>. 911 comes first in an emergency.</p></body></html>';

function deny(res, status) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  return res.end(notFoundPage);
}

async function handler(req, res, opts) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.setHeader('Allow', 'GET, HEAD'); return res.status(405).json({ ok: false, error: 'method_not_allowed' }); }
  const env = process.env;
  if (!env.SUPABASE_URL || !(env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SECRET_KEY)) return res.status(503).json({ ok: false, error: 'not_configured' });
  const query = req.query || {};
  const t = String(query.t || ''), id = String(query.id || ''), yearRaw = query.year == null ? '' : String(query.year);
  const ctx = TN.makeCtx(env, opts && opts.ctx);
  const bearer = String(req.headers && req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
  try {
    let out = null;
    if (yearRaw) {
      const year = /^\d{4}$/.test(yearRaw) ? Number(yearRaw) : 0;
      if (year < 2000 || year > Number(new Date().toLocaleDateString('en-US', { timeZone: 'America/Los_Angeles', year: 'numeric' }))) throw new Refuse(404, 'not_found');
      const me = await DG.verifyDonor(ctx, bearer).catch(() => { throw new Refuse(401, 'not_signed_in'); });
      if (t) {   // the gift behind the token must be this person's
        const g = await giftForToken(ctx, t);
        const donor = g && await donorOf(ctx, g);
        const email = g && lower(g.donor_email || (donor && donor.email));
        const mine = g && (await DG.addresses(ctx, me.email)).includes(email);
        if (!mine) throw new Refuse(404, 'not_found');
      }
      out = await statementPdf(ctx, me, year);
    } else if (id) {
      if (!UUID.test(id)) throw new Refuse(404, 'not_found');
      const me = await DG.verifyDonor(ctx, bearer).catch(() => { throw new Refuse(401, 'not_signed_in'); });
      const mine = await myGifts(ctx, me);
      const g = mine.gifts.find((x) => x.id === id);
      if (!g || g.status === 'refunded') throw new Refuse(404, 'not_found');
      const data = receiptData(g, mine.donors.find((d) => d.id === g.donor_id) || mine.donors[0], await fundLabels(ctx));
      data.donor_email = me.email;
      out = { pdf: RP.buildReceiptPdf(data), name: RP.receiptFileName(data.receipt_id) };
    } else if (t) {
      if (t.length > 64) throw new Refuse(404, 'not_found');
      const g = await giftForToken(ctx, t);
      if (!g) throw new Refuse(404, 'not_found');
      const data = receiptData(g, await donorOf(ctx, g), await fundLabels(ctx));
      out = { pdf: RP.buildReceiptPdf(data), name: RP.receiptFileName(data.receipt_id) };
    } else throw new Refuse(404, 'not_found');

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="' + out.name + '"');
    res.setHeader('Content-Length', String(out.pdf.length));
    res.statusCode = 200;
    if (req.method === 'HEAD') return res.end();
    return res.end(out.pdf);
  } catch (err) {
    if (err instanceof Refuse) {
      // Sign-in problems are JSON for the member app (it calls with a Bearer token); everything else is the same 404 page.
      if (err.status === 401) return res.status(401).json({ ok: false, error: err.code });
      return deny(res, 404);
    }
    console.error('receipt failed', String((err && err.message) || '').slice(0, 60));
    return deny(res, 404);
  }
}

module.exports = handler;
module.exports.lib = { receiptData, giftForToken, address };
