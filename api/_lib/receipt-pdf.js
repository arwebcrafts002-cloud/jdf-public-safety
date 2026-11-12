/**
 * The official donation receipt and the annual giving statement as PDF files. Not an endpoint.
 * Pure functions: no network, no database. Wording comes from emails/donation-receipt.html (legal block) and
 * api/_lib/statement.js (signer, goods statements).
 *
 *   const R = require('./_lib/receipt-pdf.js');
 *   const pdf = R.buildReceiptPdf(data);                 // Buffer. data = the merge fields of the donation-receipt email
 *   const pdf2 = R.buildStatementPdf(statementResult);   // Buffer. statementResult = statement.js buildStatement()
 *   const url = R.downloadUrl(donationId);               // https://www.lajdf.com/api/receipt?t=<signed token>
 *
 * Download links: the donations table has no public token column, so a link carries a SIGNED token,
 * "d" + base64url(donation id) + base64url(HMAC-SHA256 truncated to 16 bytes). Only this server can make one, it cannot
 * be guessed, and it reveals nothing else. Secret: RECEIPT_LINK_SECRET, else the Supabase service key.
 */
'use strict';
const crypto = require('node:crypto');
const { PDF, PAGE_W, wrapText } = require('./pdf.js');
const LOGO = require('./receipt-logo.js');
const SIG = require('./signature.js');   // a drawn-style signature for the signer (Brandon, 13 Nov)
const S = require('./statement.js');

const NAVY = '#0b1329', GOLD = '#d97706', GOLD_TEXT = '#a85a04', INK = '#0b1329', BODY = '#2a3550', MUTE = '#5b6680', RULE = '#dde2eb', PANEL = '#f4f6f9';
const M = 54;                       // page margin, points
const W = PAGE_W - 2 * M;           // text width

const ORG = {
  legalName: 'Jewish Defense Federation', dba: 'Doing business as JDF and JDF Public Safety', ein: '42-2805708',
  address: 'PO Box 24036, Los Angeles, CA 90024', phone: '(213) 260-0061', email: 'info@lajdf.com', site: 'www.lajdf.com',
  status: 'Jewish Defense Federation is a tax-exempt organization under Section 501(c)(3) of the Internal Revenue Code and a public charity under Section 170(b)(1)(A)(vi). Contributions are deductible under Section 170. Exemption effective May 21, 2026.',
  keep: 'No portion of your contribution is deductible to the extent that goods or services were received in return. This receipt is provided for your records to substantiate your charitable contribution as required by the IRS. Please keep it.',
};

/* ---------------------------------------------------------------- download tokens */
const b64u = (buf) => Buffer.from(buf).toString('base64url');
function secret() { return process.env.RECEIPT_LINK_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || ''; }
function mac(idBytes, key) { return crypto.createHmac('sha256', 'jdf-receipt-link:' + key).update(idBytes).digest().subarray(0, 16); }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Signed token for a donation id, or '' when no secret is configured. */
function receiptToken(donationId, key) {
  key = key || secret();
  if (!key || !UUID.test(String(donationId))) return '';
  const id = Buffer.from(String(donationId).replace(/-/g, ''), 'hex');
  return 'd' + b64u(id) + b64u(mac(id, key));
}
/** The donation id a signed token stands for, or null when it is not a valid token made with this secret. */
function parseReceiptToken(token, key) {
  key = key || secret();
  const t = String(token || '');
  if (!key || !/^d[A-Za-z0-9_-]{22}[A-Za-z0-9_-]{22}$/.test(t)) return null;
  const id = Buffer.from(t.slice(1, 23), 'base64url'), given = Buffer.from(t.slice(23), 'base64url');
  if (id.length !== 16 || given.length !== 16) return null;
  if (!crypto.timingSafeEqual(given, mac(id, key))) return null;
  const h = id.toString('hex');
  return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
}
const siteUrl = () => String(process.env.SITE_URL || 'https://www.lajdf.com').replace(/\/+$/, '');
/** Link to the PDF for a donation. '' when no secret is configured (the email then simply omits the button). */
function downloadUrl(donationId, key) {
  const t = receiptToken(donationId, key);
  return t ? siteUrl() + '/api/receipt?t=' + t : '';
}

/* ---------------------------------------------------------------- shared drawing */
function startDoc(title, subject) {
  const doc = new PDF({ title, author: 'JDF Public Safety', subject });
  const logo = doc.addImage(LOGO.png, { background: [255, 255, 255] })   // the header is white;
  doc._sig = doc.addImage(SIG.png, { background: [255, 255, 255] });
  return { doc, logo };
}

/** White header with the shield, the name and the tagline, over a thin gold rule. Returns the y below it. */
function header(page, logo) {
  page.rect(0, 84, PAGE_W, 2, { fill: GOLD });
  page.image(logo, M, 15, 54, 54);
  page.text(M + 70, 39, 'JEWISH DEFENSE FEDERATION', { size: 17, bold: true, color: NAVY, charSpace: 1.4 });
  page.text(M + 70, 58, 'PREPARED. VIGILANT. UNITED.', { size: 8.5, color: GOLD_TEXT, charSpace: 1.8 });
  return 87;
}
function footer(page, extra) {
  page.line(M, 750, PAGE_W - M, 750, { width: 0.5, color: RULE });
  page.text(M, 765, 'JDF Public Safety, Pico-Robertson and Beverlywood, Los Angeles   |   Hotline ' + ORG.phone + '   |   ' + ORG.email + '   |   ' + ORG.site, { size: 7.5, color: MUTE });
  if (extra) page.text(PAGE_W - M, 777, extra, { size: 7.5, color: MUTE, align: 'right' });
}
/** One label/value row with a hairline under it. Returns the next y. */
function row(page, y, label, value, opts) {
  opts = opts || {};
  const valueX = M + 150, valueW = W - 150, size = 10;
  const lines = wrapText(value, valueW, size, opts.bold);
  page.text(M, y, label, { size: 9.5, color: MUTE });
  lines.forEach((l, i) => page.text(valueX, y + i * 13, l, { size, bold: !!opts.bold, color: INK }));
  const bottom = y + (lines.length - 1) * 13 + 6;
  page.line(M, bottom, PAGE_W - M, bottom, { width: 0.5, color: RULE });
  return bottom + 14;
}
function sectionTitle(page, y, text) {
  page.text(M, y, text.toUpperCase(), { size: 8.5, bold: true, color: GOLD_TEXT, charSpace: 1.4 });
  page.line(M, y + 6, PAGE_W - M, y + 6, { width: 0.9, color: NAVY });
  return y + 22;
}
/** The grey "Issued by" panel with the legal identity. Returns the bottom y. */
function issuerPanel(page, y, width) {
  const inner = width - 28;
  const status = wrapText(ORG.status, inner, 8.5, false);
  const h = 22 + 12 * 5 + 6 + status.length * 11.5 + 12;
  page.rect(M, y, width, h, { fill: PANEL });
  let ty = y + 17;
  page.text(M + 14, ty, 'ISSUED BY', { size: 8, bold: true, color: MUTE, charSpace: 1.3 }); ty += 16;
  page.text(M + 14, ty, 'JEWISH DEFENSE FEDERATION', { size: 10.5, bold: true, color: INK, charSpace: 0.8 }); ty += 12;
  page.text(M + 14, ty, ORG.dba, { size: 8.5, color: BODY }); ty += 15;
  page.text(M + 14, ty, 'EIN ' + ORG.ein, { size: 8.5, bold: true, color: INK }); ty += 11.5;
  page.text(M + 14, ty, ORG.address, { size: 8.5, color: BODY }); ty += 11.5;
  page.text(M + 14, ty, ORG.phone + '   |   ' + ORG.email + '   |   ' + ORG.site, { size: 8.5, color: BODY }); ty += 17;
  status.forEach((l) => { page.text(M + 14, ty, l, { size: 8.5, color: BODY }); ty += 11.5; });
  return y + h;
}
/** Signature line with the signer's name and title, in the box (x, y, w). */
function signature(page, x, y, w, closing) {
  if (closing) y = page.paragraph(x, y, w, closing, { size: 9, color: BODY, lineHeight: 12 }) + 4;
  if (page.doc && page.doc._sig) page.image(page.doc._sig, x, y + 2, 130, 25);
  page.line(x, y + 30, x + Math.min(w, 190), y + 30, { width: 0.75, color: MUTE });
  page.text(x, y + 44, S.SIGNER.name, { size: 10, bold: true, color: INK });
  page.text(x, y + 57, S.SIGNER.title + ', JDF Public Safety', { size: 9, color: MUTE });
  return y + 62;
}

/* ---------------------------------------------------------------- the receipt */
/**
 * data fields (all strings, optional ones may be ''): receipt_id, receipt_date, date (contribution date), amount, fund,
 * frequency, payment_method, fee_note ("Includes $0.88 to cover processing"), dedication, full_name, donor_email, donor_phone, donor_address, goods_statement,
 * goods_value, deductible_amount, tax_statement. Anything missing is simply left out.
 */
function buildReceiptPdf(data) {
  data = data || {};
  const has = (k) => String(data[k] == null ? '' : data[k]).trim() !== '';
  const { doc, logo } = startDoc('Official donation receipt ' + (data.receipt_id || ''), 'Official donation receipt from JDF Public Safety');
  const page = doc.addPage();
  let y = header(page, logo) + 30;

  page.text(M, y, 'OFFICIAL DONATION RECEIPT', { size: 11, bold: true, color: GOLD_TEXT, charSpace: 1.6 });
  if (has('receipt_id')) page.text(PAGE_W - M, y, 'Receipt No. ' + data.receipt_id, { size: 10, color: MUTE, align: 'right' });
  y += 34;
  page.line(M, y - 20, PAGE_W - M, y - 20, { width: 0.9, color: NAVY });
  page.text(M, y - 1, 'Contribution', { size: 9.5, color: MUTE });
  page.text(M, y + 31, data.amount || '', { size: 30, color: INK });
  page.text(PAGE_W - M, y - 1, 'Date received', { size: 9.5, color: MUTE, align: 'right' });
  page.text(PAGE_W - M, y + 15, data.date || '', { size: 11, color: INK, align: 'right' });
  y += 56;

  y = sectionTitle(page, y, 'Contribution details');
  const details = [['Receipt number', 'receipt_id'], ['Receipt date', 'receipt_date'], ['Contribution date', 'date'], ['Amount', 'amount', true], ['Fund', 'fund'], ['Gift type', 'frequency'],
    ['Payment method', 'payment_method'], ['Processing', 'fee_note'], ['Dedication', 'dedication'], ['Estimated value of items', 'goods_value'], ['Deductible amount', 'deductible_amount']];
  for (const d of details) if (has(d[1])) y = row(page, y, d[0], String(data[d[1]]), { bold: !!d[2] });

  y += 6;
  y = sectionTitle(page, y, 'Received from');
  y = row(page, y, 'Donor', data.full_name || data.donor_email || '', { bold: true });
  for (const d of [['Email', 'donor_email'], ['Phone', 'donor_phone'], ['Mailing address', 'donor_address']]) if (has(d[1])) y = row(page, y, d[0], String(data[d[1]]));

  y += 2;
  y = page.paragraph(M, y, W, data.goods_statement || S.NO_GOODS, { size: 9.5, bold: true, color: INK, lineHeight: 13 });
  y = page.paragraph(M, y + 3, W, ORG.keep, { size: 8.5, color: MUTE, lineHeight: 11.5 });
  if (has('tax_statement')) y = page.paragraph(M, y + 3, W, data.tax_statement, { size: 8.5, color: MUTE, lineHeight: 11.5 });

  y += 12;
  const panelW = 330;
  issuerPanel(page, y, panelW);
  signature(page, M + panelW + 26, y + 14, W - panelW - 26, 'With thanks for standing with the community.');
  footer(page, '911 comes first. JDF coordinates with LAPD and never replaces it.');
  return doc.toBuffer();
}

/* ---------------------------------------------------------------- the annual statement */
/** st = statement.js buildStatement() result: { year, gifts, totals, data }. */
function buildStatementPdf(st) {
  const d = st.data, tot = st.totals;
  const { doc, logo } = startDoc('Giving statement ' + st.year, 'Annual giving statement from JDF Public Safety');
  let page = doc.addPage();
  let y = header(page, logo) + 36;
  page.text(M, y, 'ANNUAL GIVING STATEMENT ' + st.year, { size: 11, bold: true, color: GOLD_TEXT, charSpace: 1.6 });
  page.text(PAGE_W - M, y, 'Statement date ' + d.statement_date, { size: 10, color: MUTE, align: 'right' });
  y += 30;
  page.line(M, y - 14, PAGE_W - M, y - 14, { width: 0.9, color: NAVY });
  page.text(M, y + 2, 'Total given in ' + st.year, { size: 9.5, color: MUTE });
  page.text(M, y + 34, d.total_amount, { size: 30, color: INK });
  page.text(PAGE_W - M, y + 2, 'Gifts', { size: 9.5, color: MUTE, align: 'right' });
  page.text(PAGE_W - M, y + 18, String(tot.count), { size: 11, color: INK, align: 'right' });
  y += 64;

  y = sectionTitle(page, y, 'Received from');
  y = row(page, y, 'Donor', d.full_name || d.donor_email || '', { bold: true });
  if (d.donor_email) y = row(page, y, 'Email', d.donor_email);
  if (d.donor_address) y = row(page, y, 'Mailing address', d.donor_address);
  y += 6;

  // gift table, paginated
  const cols = { date: M, fund: M + 96, receipt: M + 330, amount: PAGE_W - M };
  const tableHead = () => {
    page.rect(M, y - 12, W, 20, { fill: PANEL });
    page.text(cols.date + 6, y + 1, 'DATE', { size: 8, bold: true, color: MUTE, charSpace: 1 });
    page.text(cols.fund, y + 1, 'FUND', { size: 8, bold: true, color: MUTE, charSpace: 1 });
    page.text(cols.receipt, y + 1, 'RECEIPT', { size: 8, bold: true, color: MUTE, charSpace: 1 });
    page.text(cols.amount - 6, y + 1, 'AMOUNT', { size: 8, bold: true, color: MUTE, charSpace: 1, align: 'right' });
    page.line(M, y + 8, PAGE_W - M, y + 8, { width: 1, color: GOLD });
    y += 24;
  };
  const LIMIT = 700;
  const newPage = () => { footer(page, 'Giving statement ' + st.year + ' (continued)'); page = doc.addPage(); y = header(page, logo) + 34; tableHead(); };
  const pw = wrapText;
  tableHead();
  if (!st.gifts.length) { page.text(M + 6, y, 'No gifts were recorded for ' + st.year + '.', { size: 10, color: BODY }); y += 22; }
  for (const g of st.gifts) {
    const note = [g.frequency, g.refundedCents ? 'after a refund of ' + S.money(g.refundedCents) : '', g.goods.hasItems ? 'thank-you items included' : ''].filter(Boolean).join(', ');
    const fundLines = pw(g.fund, cols.receipt - cols.fund - 10, 9.5, false);
    const need = 13 * fundLines.length + 12 + 8;
    if (y + need > LIMIT) newPage();
    page.text(cols.date + 6, y, g.date, { size: 9.5, color: INK });
    fundLines.forEach((l, i) => page.text(cols.fund, y + i * 13, l, { size: 9.5, color: INK }));
    page.text(cols.receipt, y, g.receipt_id, { size: 9.5, color: INK });
    page.text(cols.amount - 6, y, S.money(g.amountCents), { size: 9.5, bold: true, color: INK, align: 'right' });
    const ny = y + 13 * (fundLines.length - 1) + 11;
    page.text(cols.fund, ny, note, { size: 8, color: MUTE });
    const bottom = ny + 7;
    page.line(M, bottom, PAGE_W - M, bottom, { width: 0.5, color: RULE });
    y = bottom + 15;
  }
  // totals and legal block need about 260 points; start a new page if they do not fit
  if (y + 250 > 742) newPage();
  y += 4;
  page.line(M, y - 10, PAGE_W - M, y - 10, { width: 0.9, color: NAVY });
  page.text(M + 6, y + 4, 'Total for ' + st.year + ' (' + tot.count + (tot.count === 1 ? ' gift' : ' gifts') + ')', { size: 11, bold: true, color: INK });
  page.text(PAGE_W - M - 6, y + 4, d.total_amount, { size: 13, bold: true, color: INK, align: 'right' });
  y += 26;
  if (d.goods_total) { y = row(page, y, 'Estimated value of items', d.goods_total); }
  if (d.deductible_total) { y = row(page, y, 'Deductible amount', d.deductible_total, { bold: true }); }
  if (d.goods_note) y = page.paragraph(M, y, W, d.goods_note, { size: 9.5, bold: true, color: INK, lineHeight: 13 });
  y = page.paragraph(M, y + 3, W, ORG.keep, { size: 8.5, color: MUTE, lineHeight: 11.5 });
  y += 12;
  const panelW = 330;
  issuerPanel(page, y, panelW);
  signature(page, M + panelW + 26, y + 14, W - panelW - 26, 'With thanks for standing with the community.');
  footer(page, 'Giving statement ' + st.year);
  return doc.toBuffer();
}

module.exports = { buildReceiptPdf, buildStatementPdf, receiptToken, parseReceiptToken, downloadUrl, receiptFileName: (id) => 'JDF-receipt-' + (String(id || 'receipt').replace(/^JDF-/i, '').replace(/[^A-Za-z0-9-]/g, '') || 'receipt') + '.pdf', ORG };
