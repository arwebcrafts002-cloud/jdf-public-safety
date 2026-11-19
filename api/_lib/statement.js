/**
 * Receipt and giving-statement data for JDF Public Safety. Not an endpoint (files in api/_lib are modules).
 * Pure functions only: no network, no database. The webhook (api/square-webhook.js) uses the goods
 * helpers for every receipt; the year-end statement trigger (built later) calls buildStatement().
 *
 *   const S = require('./_lib/statement.js');
 *   const goods = S.goodsInfo({ amountCents: 360000, items: 'Challenge coin, lapel pin', fmvCents: 4500 });
 *   const st = S.buildStatement(donationRows, { year: 2026, donor: {...}, levels: {founder: {...}} });
 *   await sendTemplate({ template: 'annual-giving-statement', to, data: st.data, idempotencyKey: '...' });
 *
 * Money is integer cents everywhere; text is formatted only at the edge.
 */
'use strict';

/** Who signs receipts. One constant, easy to change. Tags: {{signer_name}} and {{signer_title}}. */
const SIGNER = { name: 'Leah Rosen', title: 'Donor Relations Coordinator' };

/** The sentence a receipt carries when nothing was given in return. Required by the IRS wording Brandon supplied. */
const NO_GOODS = 'No goods or services were provided in exchange for this contribution.';
const FMV_TBC = 'estimated fair market value to be confirmed';

const TZ = 'America/Los_Angeles';
const money = (cents) => '$' + (Number(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const longDate = (iso) => new Date(iso || Date.now()).toLocaleDateString('en-US', { timeZone: TZ, year: 'numeric', month: 'long', day: 'numeric' });
const shortDate = (iso) => new Date(iso || Date.now()).toLocaleDateString('en-US', { timeZone: TZ, year: 'numeric', month: 'short', day: 'numeric' });
const yearOf = (iso) => Number(new Date(iso).toLocaleDateString('en-US', { timeZone: TZ, year: 'numeric' }));
const receiptId = (id) => 'JDF-' + String(id).slice(0, 8).toUpperCase();
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#x27;' })[c]);
const isCents = (n) => Number.isInteger(n) && n >= 0;

/**
 * What a receipt must say about goods and services.
 *   amountCents  the gift
 *   items        text of what the donor receives ('' or null when nothing is sent)
 *   fmvCents     estimated fair market value of those items (null when not yet known)
 * Returns { hasItems, unknownValue, statement, goods_value, deductible_amount, deductibleCents, valueCents }.
 * goods_value and deductible_amount are '' when not applicable, so the template's optional rows vanish.
 */
function goodsInfo({ amountCents, items, fmvCents } = {}) {
  const what = String(items || '').trim();
  if (!what) {
    return { hasItems: false, unknownValue: false, statement: NO_GOODS, goods_value: '', deductible_amount: '', deductibleCents: amountCents, valueCents: 0 };
  }
  const list = what.replace(/[.\s]+$/, '');
  if (!isCents(fmvCents)) {
    return {
      hasItems: true, unknownValue: true, valueCents: null, deductibleCents: null,
      statement: 'This gift included items (' + list + '). Their ' + FMV_TBC + '. The deductible amount of this contribution is the gift amount minus that value.',
      goods_value: 'To be confirmed', deductible_amount: '',
    };
  }
  const value = Math.min(fmvCents, amountCents);
  const deductibleCents = Math.max(0, amountCents - value);
  return {
    hasItems: true, unknownValue: false, valueCents: value, deductibleCents,
    statement: 'This gift included items (' + list + ') with an estimated fair market value of ' + money(value) + '. The deductible amount of this contribution is the gift amount minus that value, which is ' + money(deductibleCents) + '.',
    goods_value: money(value), deductible_amount: money(deductibleCents),
  };
}

/* ---------------------------------------------------------------- the year-end statement */
const FONT = 'font-family:Arial, Helvetica, sans-serif;';
const TH = FONT + 'font-size:11px;line-height:16px;letter-spacing:1px;text-transform:uppercase;color:#5b6577;padding:9px 10px;background-color:#f8fafc;border-bottom:2px solid #d97706;';
const TD = FONT + 'font-size:13px;line-height:19px;color:#1e293b;padding:10px;border-bottom:1px solid #e2e8f0;';

/** Humanise a fund slug when the caller did not pass a label map. */
const fundLabel = (slug, labels) => (labels && labels[slug]) || (slug ? String(slug).replace(/[-_]/g, ' ').replace(/^./, (c) => c.toUpperCase()) : 'Where it is needed most');

/**
 * Build the year-end statement from donation rows.
 *   rows   [{ id, paid_at, amount_cents, status, fund, frequency, tier, merch_opt_out, refunded_cents }]
 *   opts   { year, donor: { first_name, last_name, email, address }, levels: { slug: { items, fmv_cents } },
 *            funds: { slug: label }, now }
 * Counts gifts paid in `year` (Los Angeles time) with status completed or partially_refunded, at the amount
 * actually kept (gift minus refund). Everything else is ignored. Returns { year, gifts, totals, data } where
 * data is ready to be passed to sendTemplate for 'annual-giving-statement' (body_html is escaped HTML).
 */
function buildStatement(rows, opts) {
  opts = opts || {};
  const year = opts.year || yearOf(opts.now || Date.now()) - 1;
  const levels = opts.levels || {};
  const donor = opts.donor || {};
  const gifts = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || !isCents(Number(r.amount_cents))) continue;
    if (r.status !== 'completed' && r.status !== 'partially_refunded') continue;
    if (!r.paid_at || yearOf(r.paid_at) !== year) continue;
    const net = Number(r.amount_cents) - (isCents(Number(r.refunded_cents)) ? Number(r.refunded_cents) : 0);
    if (net <= 0) continue;
    const level = r.tier && levels[r.tier];
    const sent = r.frequency !== 'monthly' && r.merch_opt_out === false && level && String(level.items || '').trim();
    const g = goodsInfo({ amountCents: net, items: sent ? level.items : '', fmvCents: level ? level.fmv_cents : null });
    gifts.push({
      id: r.id, paid_at: r.paid_at, date: shortDate(r.paid_at), receipt_id: receiptId(r.id), amountCents: net,
      refundedCents: Number(r.refunded_cents) || 0, fund: fundLabel(r.fund, opts.funds),
      frequency: r.frequency === 'monthly' ? 'Monthly' : 'One-time', goods: g,
    });
  }
  gifts.sort((a, b) => (a.paid_at < b.paid_at ? -1 : a.paid_at > b.paid_at ? 1 : 0));

  const totalCents = gifts.reduce((s, g) => s + g.amountCents, 0);
  const goodsCents = gifts.reduce((s, g) => s + (g.goods.valueCents || 0), 0);
  const unknown = gifts.filter((g) => g.goods.unknownValue).length;
  const withItems = gifts.filter((g) => g.goods.hasItems).length;
  const deductibleCents = unknown ? null : totalCents - goodsCents;
  const totals = { count: gifts.length, totalCents, goodsCents, deductibleCents, unknownValueGifts: unknown, giftsWithItems: withItems };

  const rowHtml = gifts.map((g) =>
    '<tr><td style="' + TD + '">' + esc(g.date) + '</td><td style="' + TD + '">' + esc(g.fund) + '<br><span style="font-size:12px;color:#5b6577;">' + esc(g.frequency) +
    (g.refundedCents ? ', after a refund of ' + esc(money(g.refundedCents)) : '') + (g.goods.hasItems ? ', thank-you items included' : '') + '</span></td><td style="' + TD + '">' + esc(g.receipt_id) +
    '</td><td align="right" style="' + TD + 'font-weight:bold;color:#0b1329;">' + esc(money(g.amountCents)) + '</td></tr>').join('');
  const body_html = gifts.length
    ? '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid #e2e8f0;border-radius:8px;"><tr>' +
      '<td style="' + TH + '">Date</td><td style="' + TH + '">Fund</td><td style="' + TH + '">Receipt</td><td align="right" style="' + TH + '">Amount</td></tr>' + rowHtml +
      '<tr><td colspan="3" style="' + FONT + 'font-size:14px;line-height:20px;font-weight:bold;color:#0b1329;padding:12px 10px;">Total for ' + year + ' (' + gifts.length + (gifts.length === 1 ? ' gift' : ' gifts') + ')</td>' +
      '<td align="right" style="' + FONT + 'font-size:16px;line-height:20px;font-weight:bold;color:#0b1329;padding:12px 10px;">' + esc(money(totalCents)) + '</td></tr></table>'
    : '';

  let goods_note = '';
  if (withItems) {
    goods_note = unknown
      ? 'Some gifts included thank-you items. Their estimated fair market value is to be confirmed, so the deductible total is not shown yet.'
      : 'Some gifts included thank-you items with an estimated fair market value of ' + money(goodsCents) + ' in total. The deductible amount is the amount given minus that value.';
  } else if (gifts.length) {
    goods_note = NO_GOODS.replace('this contribution', 'any of these contributions');
  }

  const full = [donor.first_name, donor.last_name].filter(Boolean).join(' ');
  const data = {
    year: String(year), statement_date: longDate(opts.now), first_name: donor.first_name || '', full_name: full || donor.email || '',
    donor_email: donor.email || '', donor_address: donor.address || '',
    gift_count: String(gifts.length), total_amount: money(totalCents),
    goods_total: withItems && !unknown ? money(goodsCents) : '',
    deductible_total: withItems ? (unknown ? '' : money(deductibleCents)) : '',
    goods_note, body_html,
    signer_name: SIGNER.name, signer_title: SIGNER.title,
  };
  return { year, gifts, totals, data };
}

module.exports = { SIGNER, NO_GOODS, FMV_TBC, goodsInfo, buildStatement, receiptId, money, longDate, yearOf, fundLabel };
