/**
 * Processing-fee gross-up (lane AB). Pure functions, no network. All money is integer cents.
 * "Cover the fee": the donor pays gift + fee so that JDF nets the gift after Square's fee.
 *
 * Square rates (Square fee pages; re-check before going live):
 *   card, Apple Pay, Google Pay via the API: 2.9% + 30 cents
 *   ACH bank transfer via the API:           1%, minimum $1, capped
 * ACH_FEE_CAP_CENTS: one Square page says the cap is $5, another says $10. $5 is used; change this one constant.
 * Cash App Pay is billed at a lower rate by Square (not confirmed here); it uses the card formula, which can only
 * over-cover by a few cents, never under-cover.
 *
 * js/square-pay.js carries a copy of these formulas for the live total; tests/ab proves the two agree.
 */
'use strict';

const CARD_RATE_PPM = 29000;      // 2.9% in parts per million
const CARD_FIXED_CENTS = 30;
const ACH_RATE_PPM = 10000;       // 1%
const ACH_MIN_CENTS = 100;
const ACH_FEE_CAP_CENTS = 500;

/** Method family for a Square source token. bauth: (Web Payments SDK) and bnon: (sandbox test) are bank accounts. */
function methodOfToken(token) {
  return /^(bauth|bnon):/.test(String(token || '')) ? 'ach' : 'card';
}

/** Square's fee on a payment of `totalCents` (round half up to the cent). */
function squareFee(method, totalCents) {
  if (method === 'ach') {
    const pct = Math.floor((totalCents * ACH_RATE_PPM + 500000) / 1000000);
    return Math.min(Math.max(pct, ACH_MIN_CENTS), ACH_FEE_CAP_CENTS);
  }
  return Math.floor((totalCents * CARD_RATE_PPM + 500000) / 1000000) + CARD_FIXED_CENTS;
}

/** Smallest total whose net of Square's fee is at least the gift. */
function totalFor(method, giftCents) {
  const g = Math.round(Number(giftCents));
  if (!Number.isFinite(g) || g <= 0) return 0;
  if (method === 'ach') {
    for (let t = g + ACH_MIN_CENTS; t <= g + ACH_FEE_CAP_CENTS; t++) if (t - squareFee('ach', t) >= g) return t;
    return g + ACH_FEE_CAP_CENTS;
  }
  // card: total = ceil((gift + 0.30) / (1 - 0.029)), then nudged up if rounding of the fee leaves JDF a cent short
  let t = Math.ceil(((g + CARD_FIXED_CENTS) * 1000) / 971);
  while (t - squareFee('card', t) < g) t++;
  return t;
}

/** Extra cents the donor adds to cover processing on a gift of `giftCents`. */
function feeFor(method, giftCents) {
  const g = Math.round(Number(giftCents));
  return g > 0 ? totalFor(method, g) - g : 0;
}

module.exports = { ACH_FEE_CAP_CENTS, ACH_MIN_CENTS, CARD_FIXED_CENTS, methodOfToken, squareFee, totalFor, feeFor };
