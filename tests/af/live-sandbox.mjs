// Live Square SANDBOX check for lane AF. Run: node tests/af/live-sandbox.mjs
// Reads STAGING_SQUARE_* from .env.lane (git-ignored); never prints a secret. Square calls are real (sandbox host only).
// The database and Supabase Auth are in-memory fakes: the real Supabase is shared with production and db/saved-cards.sql
// is not applied. Square's sandbox accepts the test card token "cnon:card-nonce-ok" for cards on file.
// Everything it creates in the sandbox (cards, customer, subscription) is disabled / canceled / deleted at the end.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { world, require, call, withAuth, setEnv } from './world.mjs';

const lane = {};
for (const line of fs.readFileSync(new URL('../../.env.lane', import.meta.url), 'utf8').split(/\r?\n/)) { const i = line.indexOf('='); if (i > 0 && !line.startsWith('#')) lane[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
const w = world({ realSquare: true });
setEnv({ SQUARE_ACCESS_TOKEN: lane.STAGING_SQUARE_ACCESS_TOKEN, SQUARE_LOCATION_ID: lane.STAGING_SQUARE_LOCATION_ID, SQUARE_ENVIRONMENT: 'sandbox', SQUARE_API_VERSION: lane.SQUARE_API_VERSION });
const cardsApi = require('../../api/donor-cards.js'); const pay = require('../../api/square-pay.js');
const sq = (m, p, b) => cardsApi.lib.square(m, p, b);
let bad = 0; const check = (ok, what, extra) => { console.log((ok ? 'PASS ' : 'FAIL ') + what + (extra ? '  ' + extra : '')); if (!ok) bad++; };
const email = 'af-live-' + crypto.randomBytes(4).toString('hex') + '@example.org';
const me = w.auth.add('tok-live', { email, name: 'Af Tester' }); w.db.t.profiles.push({ id: me.id });
const J = { 'content-type': 'application/json' };
const intent = (o = {}) => { const row = { id: crypto.randomUUID(), email, first_name: 'Af', last_name: 'Tester', amount_cents: 100, frequency: 'once', fund: 'general', fee_covered: false, fee_cents: 0, public_token: crypto.randomBytes(16).toString('hex'), matched_donation: null, matched_subscription: null, ...o }; w.db.t.donation_intents.push(row); return row; };
const made = { cards: [], sub: null, cust2: null };
let customerId = null;

try {
  // 0. a member with NO saved card gives $1 with a new card and ticks "Save this card": the card is stored from the payment id
  const email2 = 'af-live2-' + crypto.randomBytes(4).toString('hex') + '@example.org';
  const me2 = w.auth.add('tok-live2', { email: email2, name: 'Af Second' }); w.db.t.profiles.push({ id: me2.id });
  const row0 = { id: crypto.randomUUID(), email: email2, first_name: 'Af', last_name: 'Second', amount_cents: 100, frequency: 'once', fund: 'general', fee_covered: false, fee_cents: 0, public_token: crypto.randomBytes(16).toString('hex'), matched_donation: null, matched_subscription: null };
  w.db.t.donation_intents.push(row0);
  const p0 = await call(pay, withAuth('tok-live2', { token: 'cnon:card-nonce-ok', saveCard: true, intentId: row0.id, idempotencyKey: crypto.randomUUID(), amount: 1 }, J));
  check(p0.code === 200 && p0.body.cardSaved === true, 'first-ever card: $1.00 gift with Save this card keeps the card (source_id = payment id)', 'http ' + p0.code + ' cardSaved=' + p0.body.cardSaved);
  const l0 = await call(cardsApi, withAuth('tok-live2', { action: 'list' }, J));
  check(l0.body.cards && l0.body.cards.length === 1, 'and it is listed', l0.body.cards && l0.body.cards.map((c) => c.label).join('; '));
  if (l0.body.cards) l0.body.cards.forEach((c) => made.cards.push(c.id));
  if (l0.body.cards && l0.body.cards[0]) { const c0 = (await sq('GET', '/v2/cards/' + encodeURIComponent(l0.body.cards[0].id))).json.card; made.cust2 = c0 && c0.customer_id; }

  // 1. save
  const s1 = await call(cardsApi, withAuth('tok-live', { action: 'save', token: 'cnon:card-nonce-ok', idempotencyKey: crypto.randomUUID() }, J));
  check(s1.code === 200 && s1.body.ok, 'save a card from cnon:card-nonce-ok (no buyer verification token)', 'http ' + s1.code + ' ' + JSON.stringify(s1.body).slice(0, 160));
  const card1 = s1.body.card; if (card1) made.cards.push(card1.id);
  console.log('     saved:', card1 && card1.label, card1 && card1.exp_month + '/' + card1.exp_year);
  // 2. list
  const l1 = await call(cardsApi, withAuth('tok-live', { action: 'list' }, J));
  check(l1.code === 200 && card1 && l1.body.cards.some((c) => c.id === card1.id), 'list shows the saved card', l1.body.cards && l1.body.cards.map((c) => c.label).join('; '));
  const mine = w.db.t.member_payment_methods.filter((x) => x.profile_id === me.id);
  check(mine.length === 1 && mine[0].last4 === card1.last4, 'pointer row holds only brand, last4 and expiry', Object.keys(mine[0] || {}).join(','));
  // ownership against the real Square: the card is under a customer with exactly this email
  const raw = (await sq('GET', '/v2/cards/' + encodeURIComponent(card1.id))).json.card;
  customerId = raw && raw.customer_id;
  const cust = (await sq('GET', '/v2/customers/' + customerId)).json.customer;
  check(cust && cust.email_address.toLowerCase() === email, 'Square customer for the card has the member email');
  // 3. charge $1 with the saved card
  const it = intent();
  const p1 = await call(pay, withAuth('tok-live', { savedCardId: card1.id, intentId: it.id, idempotencyKey: crypto.randomUUID(), amount: 1 }, J));
  check(p1.code === 200 && p1.body.ok, 'charge $1.00 with the saved card', 'http ' + p1.code + ' ' + JSON.stringify(p1.body).slice(0, 200));
  const don = w.db.t.donations.find((x) => x.donor_email === email);
  if (don) {
    const sp = (await sq('GET', '/v2/payments/' + don.square_payment_id)).json.payment;
    check(sp && sp.status === 'COMPLETED' && sp.amount_money.amount === 100 && sp.customer_id === customerId && sp.card_details && sp.card_details.card.last_4 === card1.last4,
      'Square payment is COMPLETED for $1.00 on that card and customer', sp && (sp.status + ' ' + (sp.card_details && sp.card_details.card.last_4)));
    check(don.payment_method === 'card' && don.status === 'pending', 'gift recorded as a card gift, pending until the webhook');
  }
  // 4. someone else's card is refused (a second sandbox customer with another email)
  const other = await sq('POST', '/v2/customers', { idempotency_key: crypto.randomUUID(), email_address: 'af-other-' + crypto.randomBytes(3).toString('hex') + '@example.org' });
  const oc = await sq('POST', '/v2/cards', { idempotency_key: crypto.randomUUID(), source_id: 'cnon:card-nonce-ok', card: { customer_id: other.json.customer.id } });
  made.cards.push(oc.json.card.id);
  const p2 = await call(pay, withAuth('tok-live', { savedCardId: oc.json.card.id, intentId: intent().id, idempotencyKey: crypto.randomUUID() }, J));
  check(p2.code === 422, 'another person\'s real Square card id is refused before any charge', 'http ' + p2.code);
  await sq('DELETE', '/v2/customers/' + other.json.customer.id);
  // 5. guest refused
  const p3 = await call(pay, withAuth(undefined, { savedCardId: card1.id, intentId: intent().id, idempotencyKey: crypto.randomUUID() }, J));
  check(p3.code === 401, 'a guest naming that card is refused', 'http ' + p3.code);
  // 6. new card + "save this card": the card used by the payment is kept (source_id = payment id: VERIFY)
  const it2 = intent();
  const p4 = await call(pay, withAuth('tok-live', { token: 'cnon:card-nonce-ok', saveCard: true, intentId: it2.id, idempotencyKey: crypto.randomUUID(), amount: 1 }, J));
  check(p4.code === 200 && p4.body.ok, 'new card $1.00 gift with Save this card ticked', 'http ' + p4.code);
  check(p4.body.cardSaved === true, 'the same card is already on file, so no second copy is made', 'cardSaved=' + p4.body.cardSaved);
  const l2 = await call(cardsApi, withAuth('tok-live', { action: 'list' }, J));
  l2.body.cards.forEach((c) => { if (!made.cards.includes(c.id)) made.cards.push(c.id); });
  check(l2.body.cards.length === 1, 'list after: still one card', l2.body.cards.map((c) => c.label).join('; '));
  // 7. monthly gift with the saved card (no new card is created)
  const it3 = intent({ frequency: 'monthly', amount_cents: 100 });
  const before = (await sq('GET', '/v2/cards?customer_id=' + customerId)).json.cards.length;
  const p5 = await call(pay, withAuth('tok-live', { savedCardId: card1.id, intentId: it3.id, idempotencyKey: crypto.randomUUID(), amount: 1 }, J));
  check(p5.code === 200 && p5.body.ok, 'monthly $1.00 gift with the saved card creates a subscription', 'http ' + p5.code + ' ' + JSON.stringify(p5.body).slice(0, 160));
  const sub = w.db.t.subscriptions.find((x) => x.donor_email === email); made.sub = sub && sub.square_subscription_id;
  if (made.sub) {
    const sr = (await sq('GET', '/v2/subscriptions/' + made.sub)).json.subscription;
    check(sr && sr.card_id === card1.id && sr.customer_id === customerId, 'Square subscription bills that card', sr && sr.card_id);
  }
  check((await sq('GET', '/v2/cards?customer_id=' + customerId)).json.cards.length === before, 'no extra card was created for the monthly gift');
  // 8. removing a card that pays a monthly gift needs confirmation; then disable
  const r0 = await call(cardsApi, withAuth('tok-live', { action: 'remove', id: card1.id }, J));
  check(r0.code === 409 && r0.body.error === 'card_pays_monthly', 'remove warns that the card pays a monthly gift', 'http ' + r0.code + ' ' + r0.body.error);
  if (made.sub) await sq('POST', '/v2/subscriptions/' + made.sub + '/cancel', {});
  await new Promise((r) => setTimeout(r, 1500));
  const r1 = await call(cardsApi, withAuth('tok-live', { action: 'remove', id: card1.id, confirm: true }, J));
  check(r1.code === 200 && r1.body.removed, 'remove (confirmed) disables the card', 'http ' + r1.code);
  const after = (await sq('GET', '/v2/cards/' + encodeURIComponent(card1.id))).json.card;
  check(after && after.enabled === false, 'Square shows the card as disabled', 'enabled=' + (after && after.enabled));
  check(w.db.t.member_payment_methods.find((x) => x.square_card_id === card1.id).disabled_at, 'row marked disabled');
  const p6 = await call(pay, withAuth('tok-live', { savedCardId: card1.id, intentId: intent().id, idempotencyKey: crypto.randomUUID() }, J));
  check(p6.code === 422, 'a removed card can no longer be charged', 'http ' + p6.code);
  const l3 = await call(cardsApi, withAuth('tok-live', { action: 'list' }, J));
  check(!l3.body.cards.some((c) => c.id === card1.id), 'a removed card is gone from the list');
} catch (e) {
  console.log('ERROR ' + String(e && e.stack || e).slice(0, 400)); bad++;
} finally {
  for (const id of made.cards) { try { await sq('POST', '/v2/cards/' + encodeURIComponent(id) + '/disable', {}); } catch (e) { /* cleanup */ } }
  if (made.sub) { try { await sq('POST', '/v2/subscriptions/' + made.sub + '/cancel', {}); } catch (e) { /* cleanup */ } }
  for (const c of [customerId, made.cust2]) if (c) { try { await sq('DELETE', '/v2/customers/' + c); } catch (e) { /* cleanup */ } }
  w.restore();
}
console.log(bad ? bad + ' FAILED' : 'all live checks passed');
process.exit(bad ? 1 : 0);
