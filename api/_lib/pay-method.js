/**
 * Lane AD: how the donor paid, in words. One formatter used by the webhook (receipt and thank-you emails, and the
 * label stored on the donation), the re-downloaded receipt, My giving, and the staff back end.
 *
 *   describePayment(payment, chosen) -> { label, kind, last4, brand }
 *
 *   payment  Square's Payment object (as in the webhook payload or GET /v2/payments/{id}), or null/undefined.
 *   chosen   the method the donor picked, as stored on the intent/donation (donations.payment_method):
 *            card | ach | applepay | googlepay | cashapp. The live site currently stores 'wallet' for both Apple Pay
 *            and Google Pay (api/square-pay.js); that is accepted too and labelled "Digital wallet".
 *
 *   label  "Visa ending 4242" | "Apple Pay (Visa ending 4242)" | "Google Pay (Mastercard ending 1234)" |
 *          "Cash App Pay" (+ " ($cashtag)" only when Square returns one) | "Bank transfer (Chase checking ending 6789)"
 *   kind   'card' | 'applepay' | 'googlepay' | 'wallet' | 'cashapp' | 'ach' | '' (nothing known)
 *   last4  card or bank account last four digits, '' when Square gave none
 *   brand  card brand in words ("Visa"), '' for anything that is not a card
 *
 * What the payment says wins over what the donor picked, with one exception: Square reports an Apple Pay or Google
 * Pay payment as an ordinary CARD payment, so for a card-sourced payment the donor's choice is what says "wallet".
 * A choice that contradicts the payment (chose Cash App Pay, payment is a bank transfer) is ignored.
 * With no payment details at all it falls back to the chosen method's name ("Card", "Bank transfer", ...), and with
 * nothing at all to an empty label so the receipt row disappears instead of printing a guess.
 *
 * Square fields read. Anything marked VERIFY has not been seen in a live account and is read defensively:
 *   source_type                         CARD | BANK_ACCOUNT | WALLET | CASH | EXTERNAL | ...   (Payments API reference)
 *   card_details.card.card_brand        VISA | MASTERCARD | AMERICAN_EXPRESS | DISCOVER | ...  (seen in sandbox)
 *   card_details.card.last_4            "4242"                                                  (seen in sandbox)
 *   card_details.wallet*                VERIFY: not documented; a wallet marker is read from it if Square ever sends one
 *   wallet_details.brand                "CASH_APP" for Cash App Pay                              VERIFY against a live Cash App payment
 *   wallet_details.buyer_cashtag        "$jane"                                                 VERIFY: label shows it only if present
 *   bank_account_details.bank_name      "Chase"                                                 VERIFY against a live ACH payment
 *   bank_account_details.ach_details.account_type            CHECKING | SAVINGS                  VERIFY
 *   bank_account_details.ach_details.account_number_suffix   "6789"                              VERIFY
 */
'use strict';

const BRANDS = {
  VISA: 'Visa', MASTERCARD: 'Mastercard', AMERICAN_EXPRESS: 'American Express', DISCOVER: 'Discover', DISCOVER_DINERS: 'Diners Club',
  JCB: 'JCB', CHINA_UNIONPAY: 'UnionPay', UNION_PAY: 'UnionPay', INTERAC: 'Interac', EBT: 'EBT', EFTPOS: 'EFTPOS', SQUARE_GIFT_CARD: 'Square gift card',
};
const WALLET_NAMES = { applepay: 'Apple Pay', googlepay: 'Google Pay', cashapp: 'Cash App Pay', wallet: 'Digital wallet' };
const FALLBACK_NAMES = { card: 'Card', ach: 'Bank transfer', applepay: 'Apple Pay', googlepay: 'Google Pay', cashapp: 'Cash App Pay', wallet: 'Digital wallet' };

const words = (s) => String(s == null ? '' : s).trim().toLowerCase().replace(/_/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase());
const last4Of = (v) => { const s = String(v == null ? '' : v).trim(); return /^\d{4}$/.test(s) ? s : ''; };

/** The method the donor picked, as one of card | ach | applepay | googlepay | cashapp | wallet, or '' if unknown. */
function normalizeChosen(chosen) {
  const k = String(chosen == null ? '' : chosen).trim().toLowerCase().replace(/[\s_-]+/g, '');
  if (!k) return '';
  if (k === 'card' || k === 'credit' || k === 'debit' || k === 'creditcard' || k === 'debitcard') return 'card';
  if (k === 'ach' || k === 'bank' || k === 'banktransfer' || k === 'bankaccount') return 'ach';
  if (k === 'applepay') return 'applepay';
  if (k === 'googlepay') return 'googlepay';
  if (k === 'cashapp' || k === 'cashapppay') return 'cashapp';
  if (k === 'wallet') return 'wallet';
  return '';
}

/** "Visa" from Square's card_brand. OTHER_BRAND and unknown values give '' so the label reads "Card ending 1234". */
function brandName(raw) {
  const k = String(raw == null ? '' : raw).trim().toUpperCase();
  if (!k || k === 'OTHER_BRAND') return '';
  return BRANDS[k] || words(k);
}

/** "$jane" from whatever Square returns, or '' if it is missing or not shaped like a cashtag (never printed raw). */
function cashtagOf(v) {
  const s = String(v == null ? '' : v).trim();
  return /^\$?[A-Za-z0-9_]{1,20}$/.test(s) ? (s[0] === '$' ? s : '$' + s) : '';
}

/** A wallet marker inside card_details, if Square ever sends one. VERIFY: not seen. Returns applepay | googlepay | ''. */
function walletInCard(cd) {
  if (!cd) return '';
  const w = cd.wallet || cd.digital_wallet || (cd.card && cd.card.wallet);
  const text = typeof w === 'string' ? w : w && (w.brand || w.type || w.name);
  return normalizeChosen(text) === 'applepay' ? 'applepay' : normalizeChosen(text) === 'googlepay' ? 'googlepay' : '';
}

function cardPart(card) {
  const brand = brandName(card && card.card_brand), last4 = last4Of(card && card.last_4);
  const text = last4 ? (brand || 'Card') + ' ending ' + last4 : brand ? brand + ' card' : '';
  return { brand, last4, text };
}

function describePayment(payment, chosen) {
  const p = payment && typeof payment === 'object' ? payment : {};
  const pick = normalizeChosen(chosen);
  const src = String(p.source_type || '').toUpperCase();

  // 1. Bank transfer (ACH).
  if (p.bank_account_details || src === 'BANK_ACCOUNT') {
    const b = p.bank_account_details || {};
    const a = b.ach_details || {};
    const last4 = last4Of(a.account_number_suffix);
    const type = String(a.account_type || '').toLowerCase().replace(/_/g, ' ');
    const inner = [String(b.bank_name || '').trim(), /^(checking|savings)$/.test(type) ? type : ''].filter(Boolean).join(' ');
    const detail = [inner || (last4 ? 'account' : ''), last4 ? 'ending ' + last4 : ''].filter(Boolean).join(' ');
    return { label: 'Bank transfer' + (detail ? ' (' + detail + ')' : ''), kind: 'ach', last4, brand: '' };
  }

  // 2. Cash App Pay (and any other Square wallet).
  const w = p.wallet_details;
  if (w || src === 'WALLET' || src === 'CASH_APP') {
    const brand = String((w && w.brand) || '').toUpperCase();
    if (brand === 'CASH_APP' || src === 'CASH_APP' || (!brand && pick === 'cashapp')) {
      const tag = cashtagOf(w && (w.buyer_cashtag || w.cashtag));
      return { label: 'Cash App Pay' + (tag ? ' (' + tag + ')' : ''), kind: 'cashapp', last4: '', brand: '' };
    }
    if (brand) return { label: words(brand), kind: 'wallet', last4: '', brand: '' };   // some other Square wallet, named as Square names it
  }

  // 3. Card, possibly through Apple Pay or Google Pay.
  const cd = p.card_details;
  const card = cd && cd.card;
  if (card && (card.last_4 || card.card_brand)) {
    const c = cardPart(card);
    const wallet = walletInCard(cd) || (pick === 'applepay' || pick === 'googlepay' || pick === 'wallet' ? pick : '');
    if (wallet) return { label: WALLET_NAMES[wallet] + (c.text ? ' (' + c.text + ')' : ''), kind: wallet, last4: c.last4, brand: c.brand };
    return { label: c.text || 'Card', kind: 'card', last4: c.last4, brand: c.brand };
  }

  // 4. Nothing usable on the payment: the donor's own choice, by name.
  if (pick) return { label: FALLBACK_NAMES[pick], kind: pick, last4: '', brand: '' };
  if (src === 'CARD' || cd) return { label: 'Card', kind: 'card', last4: '', brand: '' };
  return { label: '', kind: '', last4: '', brand: '' };
}

/**
 * The words for a donation row that was read from the database: the stored label, else the chosen method's name,
 * else ''. Used where Square is not asked again (re-downloaded receipt, My giving, staff tables).
 */
function labelForRow(row) {
  const r = row || {};
  const stored = String(r.payment_label || '').trim();
  return stored || describePayment(null, r.payment_method).label;
}

/** card | applepay | googlepay | wallet | cashapp | ach, or '' when nothing is recorded. Read from the stored label first
    (it is what staff see), then the method the donor picked. Used for the staff "Paid with" filter. */
function kindOfRow(row) {
  const r = row || {};
  const l = String(r.payment_label || '').trim();
  if (l) {
    if (/^Apple Pay/.test(l)) return 'applepay';
    if (/^Google Pay/.test(l)) return 'googlepay';
    if (/^Digital wallet/.test(l)) return 'wallet';
    if (/^Cash App/.test(l)) return 'cashapp';
    if (/^Bank transfer/.test(l)) return 'ach';
    return 'card';
  }
  return normalizeChosen(r.payment_method);
}

/** The columns stored on donations. Empty strings become null so a later, better payment event can fill them in. */
function storedColumns(desc) {
  const d = desc || {};
  return { payment_label: d.label || null, card_last4: d.kind === 'ach' ? null : (d.last4 || null), card_brand: d.brand || null };
}

/**
 * Fills payment_label / card_last4 / card_brand on donations that have none, from Square's own payment record.
 * Re-runnable: it only looks at rows whose payment_label is still null, and walks them by id so a payment that
 * has nothing to report cannot make it loop. Read-only on Square. Writes only when write is true.
 *   readPayment(squarePaymentId) -> Square Payment object (or throws)      db: { rest(path, {method, body, prefer}) }
 * Returns counts only (no names, no emails): { scanned, labelled, no_details, unreadable }.
 */
async function backfillMethods({ readPayment, db, write, pageSize, log }) {
  const out = { scanned: 0, labelled: 0, no_details: 0, unreadable: 0 };
  const size = pageSize || 200;
  let last = '';
  for (;;) {
    const rows = await db.rest('donations?select=id,square_payment_id,payment_method&payment_label=is.null&square_payment_id=not.is.null' +
      '&status=in.(completed,partially_refunded,refunded)&order=id.asc&limit=' + size + (last ? '&id=gt.' + encodeURIComponent(last) : ''));
    if (!rows || !rows.length) break;
    for (const r of rows) {
      last = r.id; out.scanned++;
      let payment = null;
      try { payment = await readPayment(r.square_payment_id); } catch (e) { out.unreadable++; continue; }
      const desc = describePayment(payment, r.payment_method);
      if (!desc.label) { out.no_details++; continue; }
      if (write) await db.rest('donations?id=eq.' + encodeURIComponent(r.id), { method: 'PATCH', prefer: 'return=minimal', body: storedColumns(desc) });
      out.labelled++;
    }
    if (log) log(out);
    if (rows.length < size) break;
  }
  return out;
}

module.exports = { backfillMethods, describePayment, labelForRow, kindOfRow, storedColumns, normalizeChosen, brandName, cashtagOf };
