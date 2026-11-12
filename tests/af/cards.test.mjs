// Lane AF: saved cards. Ownership, guest refusal, the saved-card charge path, saving after a gift, disable.
// Run: node --test tests/af/     Plain node, fake Supabase and fake Square (tests/af/world.mjs). No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { world, require, call, withAuth, UUID, KEY } from './world.mjs';

const cardsApi = require('../../api/donor-cards.js');
const pay = require('../../api/square-pay.js');
const ME = 'dana@example.org';

function setup() {
  const w = world();
  const dana = w.auth.add('tok-dana', { email: ME });
  const eli = w.auth.add('tok-eli', { email: 'eli@example.org', name: 'Eli Katz' });
  w.db.t.profiles.push({ id: dana.id }, { id: eli.id });
  const danaCust = w.square.addCustomer(ME);
  const eliCust = w.square.addCustomer('eli@example.org');
  const danaCard = w.square.addCard(danaCust);
  const eliCard = w.square.addCard(eliCust, { last_4: '9999', card_brand: 'MASTERCARD' });
  return { ...w, dana, eli, danaCust, eliCust, danaCard, eliCard };
}
const makeIntent = (w, o = {}) => {
  const row = { id: UUID(), email: ME, first_name: 'Dana', last_name: 'Cohen', amount_cents: 5000, frequency: 'once', fund: 'general', fee_covered: false, fee_cents: 0, public_token: 'tok_' + 'a'.repeat(24), matched_donation: null, matched_subscription: null, ...o };
  w.db.t.donation_intents.push(row); return row;
};
const payReq = (token, body) => withAuth(token, { idempotencyKey: KEY(), ...body }, { 'content-type': 'application/json' });

// ---------------------------------------------------------------- donor-cards: who may call
test('guests get 401 on every action, and Square is never called', async () => {
  const w = setup();
  for (const action of ['list', 'save', 'remove']) {
    for (const tok of [undefined, '', 'tok-bogus']) {
      const r = await call(cardsApi, withAuth(tok, { action, token: 'cnon:x1234567', id: w.danaCard.id, idempotencyKey: KEY() }));
      assert.equal(r.code, 401, action + ' ' + tok); assert.equal(r.body.error, 'not_signed_in');
    }
  }
  assert.equal(w.square.calls.length, 0);
  assert.equal(w.square.cards.get(w.danaCard.id).enabled, true);
  w.restore();
});

test('an unconfirmed email is refused', async () => {
  const w = setup();
  w.auth.add('tok-new', { email: 'new@example.org', confirmed: false });
  const r = await call(cardsApi, withAuth('tok-new', { action: 'list' }));
  assert.equal(r.code, 403); assert.equal(r.body.error, 'email_not_confirmed');
  assert.equal(w.square.calls.length, 0);
  w.restore();
});

test('GET and unknown actions are refused', async () => {
  const w = setup();
  assert.equal((await call(cardsApi, { method: 'GET', headers: {} })).code, 405);
  assert.equal((await call(cardsApi, withAuth('tok-dana', { action: 'nope' }))).code, 400);
  w.restore();
});

// ---------------------------------------------------------------- list
test('list shows only this member\'s cards, with no ids of customers, and records the pointer rows', async () => {
  const w = setup();
  const r = await call(cardsApi, withAuth('tok-dana', { action: 'list' }));
  assert.equal(r.code, 200);
  assert.deepEqual(r.body.cards.map((c) => c.label), ['Visa ending 4242']);
  assert.deepEqual(Object.keys(r.body.cards[0]).sort(), ['brand', 'exp_month', 'exp_year', 'expired', 'id', 'label', 'last4']);
  assert.ok(!JSON.stringify(r.body).includes(w.danaCust) && !JSON.stringify(r.body).includes('9999'));
  assert.equal(w.db.t.member_payment_methods.length, 1);
  assert.equal(w.db.t.member_payment_methods[0].profile_id, w.dana.id);
  assert.equal(w.db.t.member_payment_methods[0].square_customer_id, w.danaCust);
  w.restore();
});

test('list includes the card a monthly gift stored, and drops one disabled in the Square dashboard', async () => {
  const w = setup();
  const monthly = w.square.addCard(w.danaCust, { last_4: '0005', card_brand: 'AMERICAN_EXPRESS' });
  let r = await call(cardsApi, withAuth('tok-dana', { action: 'list' }));
  assert.equal(r.body.cards.length, 2);
  w.square.cards.get(monthly.id).enabled = false;
  r = await call(cardsApi, withAuth('tok-dana', { action: 'list' }));
  assert.equal(r.body.cards.length, 1);
  assert.ok(w.db.t.member_payment_methods.find((x) => x.square_card_id === monthly.id).disabled_at, 'row closed');
  w.restore();
});

test('a customer with the same name but another email is never listed; email match is exact', async () => {
  const w = setup();
  const near = w.square.addCustomer('dana@example.org.evil.test');
  w.square.addCard(near, { last_4: '6666' });
  const r = await call(cardsApi, withAuth('tok-dana', { action: 'list' }));
  assert.deepEqual(r.body.cards.map((c) => c.last4), ['4242']);
  w.restore();
});

test('a card another member\'s row already claims is not listed', async () => {
  const w = setup();
  w.db.t.member_payment_methods.push({ id: UUID(), profile_id: w.eli.id, square_customer_id: w.danaCust, square_card_id: w.danaCard.id });
  const r = await call(cardsApi, withAuth('tok-dana', { action: 'list' }));
  assert.equal(r.body.cards.length, 0);
  w.restore();
});

// ---------------------------------------------------------------- save
test('save: a card token becomes a card on the member\'s own customer', async () => {
  const w = setup();
  const r = await call(cardsApi, withAuth('tok-dana', { action: 'save', token: 'cnon:card-nonce-ok', verificationToken: 'verf_1', idempotencyKey: KEY() }));
  assert.equal(r.code, 200); assert.equal(r.body.card.last4, '4242');
  const sent = [...w.square.cards.values()].filter((c) => c.id !== w.danaCard.id && c.customer_id === w.danaCust);
  assert.equal(sent.length, 1, 'stored under dana\'s customer, not eli\'s');
  assert.ok(w.db.t.member_payment_methods.some((x) => x.square_card_id === r.body.card.id && x.profile_id === w.dana.id), 'pointer row for the new card');
  w.restore();
});

test('save: a member with no Square customer gets one made with their own email', async () => {
  const w = setup();
  w.auth.add('tok-new', { email: 'new@example.org' });
  const nid = w.auth.users['tok-new'].id; w.db.t.profiles.push({ id: nid });
  const r = await call(cardsApi, withAuth('tok-new', { action: 'save', token: 'cnon:card-nonce-ok', idempotencyKey: KEY() }));
  assert.equal(r.code, 200);
  assert.ok([...w.square.customers.values()].some((c) => c.email_address === 'new@example.org'));
  w.restore();
});

test('save refuses bank tokens, bad keys, a declined card, and a sixth card', async () => {
  const w = setup();
  for (const bad of [{ token: 'bauth:abcdefgh', idempotencyKey: KEY() }, { token: 'cnon:card-nonce-ok', idempotencyKey: 'x' }, { token: '', idempotencyKey: KEY() }, { token: '../../x/y', idempotencyKey: KEY() }]) {
    assert.equal((await call(cardsApi, withAuth('tok-dana', { action: 'save', ...bad }))).code, 422, JSON.stringify(bad));
  }
  const d = await call(cardsApi, withAuth('tok-dana', { action: 'save', token: 'cnon:card-nonce-declined', idempotencyKey: KEY() }));
  assert.equal(d.code, 402); assert.equal(d.body.error, 'card_declined'); assert.match(d.body.message, /declined/i);
  for (let i = 0; i < 4; i++) w.square.addCard(w.danaCust, { last_4: '100' + i });
  const six = await call(cardsApi, withAuth('tok-dana', { action: 'save', token: 'cnon:card-nonce-ok', idempotencyKey: KEY() }));
  assert.equal(six.code, 409); assert.equal(six.body.error, 'too_many_cards');
  w.restore();
});

test('save with the same idempotency key does not store the card twice', async () => {
  const w = setup();
  const key = KEY();
  await call(cardsApi, withAuth('tok-dana', { action: 'save', token: 'cnon:card-nonce-ok', idempotencyKey: key }));
  await call(cardsApi, withAuth('tok-dana', { action: 'save', token: 'cnon:card-nonce-ok', idempotencyKey: key }));
  assert.equal([...w.square.cards.values()].filter((c) => c.customer_id === w.danaCust).length, 2);
  w.restore();
});

// ---------------------------------------------------------------- remove
test('remove disables the card at Square, then marks the row', async () => {
  const w = setup();
  await call(cardsApi, withAuth('tok-dana', { action: 'list' }));
  const r = await call(cardsApi, withAuth('tok-dana', { action: 'remove', id: w.danaCard.id }));
  assert.equal(r.code, 200); assert.equal(r.body.removed, true);
  assert.equal(w.square.cards.get(w.danaCard.id).enabled, false);
  assert.ok(w.db.t.member_payment_methods[0].disabled_at);
  assert.ok(w.square.calls.some((c) => c.startsWith('POST /v2/cards/' + encodeURIComponent(w.danaCard.id) + '/disable')));
  const again = await call(cardsApi, withAuth('tok-dana', { action: 'list' }));
  assert.equal(again.body.cards.length, 0);
  w.restore();
});

test('remove: nobody can remove someone else\'s card, and the answer is the same as for a card that does not exist', async () => {
  const w = setup();
  const theirs = await call(cardsApi, withAuth('tok-dana', { action: 'remove', id: w.eliCard.id }));
  const nothing = await call(cardsApi, withAuth('tok-dana', { action: 'remove', id: 'ccof:doesnotexist' }));
  assert.equal(theirs.code, 404); assert.equal(nothing.code, 404);
  assert.deepEqual(theirs.body, nothing.body);
  assert.equal(w.square.cards.get(w.eliCard.id).enabled, true, 'untouched');
  assert.ok(!w.square.calls.some((c) => /disable/.test(c)));
  w.restore();
});

test('remove: if Square will not disable, the row is NOT marked and the member is told', async () => {
  const w = setup();
  await call(cardsApi, withAuth('tok-dana', { action: 'list' }));
  w.square.failDisable = true;
  const r = await call(cardsApi, withAuth('tok-dana', { action: 'remove', id: w.danaCard.id }));
  assert.equal(r.code, 502);
  assert.equal(w.db.t.member_payment_methods[0].disabled_at, null);
  w.restore();
});

test('remove: a card that pays a monthly gift needs a second, explicit confirmation', async () => {
  const w = setup();
  w.square.subs.push({ id: 'SUBX', status: 'ACTIVE', customer_id: w.danaCust, card_id: w.danaCard.id });
  const first = await call(cardsApi, withAuth('tok-dana', { action: 'remove', id: w.danaCard.id }));
  assert.equal(first.code, 409); assert.equal(first.body.error, 'card_pays_monthly');
  assert.equal(w.square.cards.get(w.danaCard.id).enabled, true);
  const second = await call(cardsApi, withAuth('tok-dana', { action: 'remove', id: w.danaCard.id, confirm: true }));
  assert.equal(second.code, 200); assert.equal(w.square.cards.get(w.danaCard.id).enabled, false);
  w.restore();
});

// ---------------------------------------------------------------- square-pay: the saved-card charge
test('guest with a savedCardId: 401, no Square call, nothing charged', async () => {
  const w = setup(); const it = makeIntent(w);
  for (const tok of [undefined, 'tok-bogus']) {
    const r = await call(pay, payReq(tok, { savedCardId: w.danaCard.id, intentId: it.id }));
    assert.equal(r.code, 401, String(tok)); assert.equal(r.body.error, 'not_signed_in');
  }
  assert.equal(w.square.calls.length, 0);
  assert.equal(w.db.t.donations.length, 0);
  w.restore();
});

test('signed-in donor pays with their saved card: charged once, customer and card id sent, recorded as a card gift', async () => {
  const w = setup(); const it = makeIntent(w);
  const r = await call(pay, payReq('tok-dana', { savedCardId: w.danaCard.id, intentId: it.id, verificationToken: 'verf_9', amount: 50 }));
  assert.equal(r.code, 200, JSON.stringify(r.body)); assert.equal(r.body.ok, true);
  const p = w.square.lastPayment;
  assert.equal(p.source_id, w.danaCard.id); assert.equal(p.customer_id, w.danaCust);
  assert.equal(p.amount_money.amount, 5000); assert.equal(p.verification_token, 'verf_9');
  assert.equal(w.db.t.donations.length, 1);
  assert.equal(w.db.t.donations[0].payment_method, 'card'); assert.equal(w.db.t.donations[0].status, 'pending', 'only the webhook says paid');
  w.restore();
});

test('saved card with cover-the-fee: the same fee rule as a new card', async () => {
  const w = setup(); const it = makeIntent(w, { fee_covered: true });
  const fees = require('../../api/_lib/fees.js');
  const r = await call(pay, payReq('tok-dana', { savedCardId: w.danaCard.id, intentId: it.id }));
  assert.equal(r.code, 200);
  assert.equal(w.square.lastPayment.amount_money.amount, 5000 + fees.feeFor('card', 5000));
  w.restore();
});

test('the amount comes from the stored intent: a different browser amount is refused before any charge', async () => {
  const w = setup(); const it = makeIntent(w);
  const r = await call(pay, payReq('tok-dana', { savedCardId: w.danaCard.id, intentId: it.id, amount: 1 }));
  assert.equal(r.code, 422);
  assert.equal(w.square.lastPayment, null);
  w.restore();
});

test('retry with the same idempotency key does not charge twice', async () => {
  const w = setup(); const it = makeIntent(w);
  const body = { savedCardId: w.danaCard.id, intentId: it.id, idempotencyKey: KEY() };
  const a = await call(pay, withAuth('tok-dana', body, { 'content-type': 'application/json' }));
  const b = await call(pay, withAuth('tok-dana', body, { 'content-type': 'application/json' }));
  assert.equal(a.code, 200); assert.equal(b.code, 200); assert.equal(b.body.replay, true);
  assert.equal(w.square.payments.size, 1);
  w.restore();
});

test('someone else\'s card id: refused, nothing charged, same message as a card that does not exist', async () => {
  const w = setup(); const it = makeIntent(w);
  const theirs = await call(pay, payReq('tok-dana', { savedCardId: w.eliCard.id, intentId: it.id }));
  const nothing = await call(pay, payReq('tok-dana', { savedCardId: 'ccof:doesnotexist', intentId: it.id }));
  assert.equal(theirs.code, 422); assert.deepEqual(theirs.body, nothing.body);
  assert.equal(w.square.lastPayment, null); assert.equal(w.db.t.donations.length, 0);
  w.restore();
});

test('a card that sits under a Square customer with a DIFFERENT email is refused even if the browser claims it', async () => {
  const w = setup(); const it = makeIntent(w);
  const stranger = w.square.addCustomer('stranger@example.org');
  const c = w.square.addCard(stranger);
  const r = await call(pay, payReq('tok-dana', { savedCardId: c.id, intentId: it.id }));
  assert.equal(r.code, 422); assert.equal(w.square.lastPayment, null);
  w.restore();
});

test('a gift made under another email cannot be paid with the member\'s card', async () => {
  const w = setup(); const it = makeIntent(w, { email: 'someone@else.org' });
  const r = await call(pay, payReq('tok-dana', { savedCardId: w.danaCard.id, intentId: it.id }));
  assert.equal(r.code, 422); assert.equal(w.square.lastPayment, null);
  w.restore();
});

test('a removed (disabled) or expired card is refused', async () => {
  const w = setup(); const it = makeIntent(w);
  const old = w.square.addCard(w.danaCust, { exp_year: 2020, exp_month: 1 });
  const r1 = await call(pay, payReq('tok-dana', { savedCardId: old.id, intentId: it.id }));
  assert.equal(r1.code, 422); assert.match(r1.body.message, /expired/);
  w.square.cards.get(w.danaCard.id).enabled = false;
  const r2 = await call(pay, payReq('tok-dana', { savedCardId: w.danaCard.id, intentId: it.id }));
  assert.equal(r2.code, 422);
  assert.equal(w.square.lastPayment, null);
  w.restore();
});

test('a monthly gift with a saved card uses it as the subscription card and stores no new card', async () => {
  const w = setup(); const it = makeIntent(w, { frequency: 'monthly', amount_cents: 3600 });
  const before = w.square.cards.size;
  const r = await call(pay, payReq('tok-dana', { savedCardId: w.danaCard.id, intentId: it.id }));
  assert.equal(r.code, 200, JSON.stringify(r.body));
  assert.equal(w.square.lastSub.card_id, w.danaCard.id); assert.equal(w.square.lastSub.customer_id, w.danaCust);
  assert.equal(w.square.cards.size, before);
  w.restore();
});

test('a new card (no savedCardId) still works exactly as before for a guest', async () => {
  const w = setup(); const it = makeIntent(w);
  const r = await call(pay, { method: 'POST', headers: { 'content-type': 'application/json' }, body: { token: 'cnon:card-nonce-ok', intentId: it.id, idempotencyKey: KEY() } });
  assert.equal(r.code, 200); assert.equal(r.body.cardSaved, false);
  assert.equal(w.square.lastPayment.customer_id, undefined);
  w.restore();
});

// ---------------------------------------------------------------- "Save this card for faster giving"
test('signed in + saveCard: the card used is kept on the member\'s customer after the gift', async () => {
  const w = setup(); const it = makeIntent(w);
  const before = [...w.square.cards.values()].filter((c) => c.customer_id === w.danaCust).length;
  const r = await call(pay, payReq('tok-dana', { token: 'cnon:card-nonce-ok', saveCard: true, intentId: it.id }));
  assert.equal(r.code, 200); assert.equal(r.body.cardSaved, true);
  assert.equal(w.square.lastPayment.customer_id, w.danaCust);
  assert.equal([...w.square.cards.values()].filter((c) => c.customer_id === w.danaCust).length, before + 1);
  assert.ok(w.db.t.member_payment_methods.some((x) => x.last4 === '1111' && x.profile_id === w.dana.id), 'pointer row for the kept card');
  w.restore();
});

test('guest + saveCard: the flag is ignored, nothing is saved, the gift still goes through', async () => {
  const w = setup(); const it = makeIntent(w);
  const before = w.square.cards.size;
  const r = await call(pay, payReq(undefined, { token: 'cnon:card-nonce-ok', saveCard: true, intentId: it.id }));
  assert.equal(r.code, 200); assert.equal(r.body.cardSaved, false);
  assert.equal(w.square.cards.size, before); assert.equal(w.db.t.member_payment_methods.length, 0);
  w.restore();
});

test('saveCard with someone else\'s sign-in, bank tokens, or monthly: no card kept', async () => {
  const w = setup();
  const other = makeIntent(w, { email: 'someone@else.org' });
  let r = await call(pay, payReq('tok-dana', { token: 'cnon:card-nonce-ok', saveCard: true, intentId: other.id }));
  assert.equal(r.body.cardSaved, false);
  const ach = makeIntent(w);
  r = await call(pay, payReq('tok-dana', { token: 'bauth:abcdefghijklmnopqrstuv', saveCard: true, intentId: ach.id }));
  assert.ok(!r.body || r.body.cardSaved !== true);
  assert.equal(w.db.t.member_payment_methods.length, 0);
  w.restore();
});

test('if keeping the card fails, the gift is still reported as paid', async () => {
  const w = setup(); const it = makeIntent(w);
  const orig = w.square.handle.bind(w.square);
  w.square.handle = (m, u, b) => (m === 'POST' && new URL(u).pathname === '/v2/cards' ? { status: 500, json: { errors: [{ category: 'API_ERROR', code: 'INTERNAL_SERVER_ERROR' }] } } : orig(m, u, b));
  const r = await call(pay, payReq('tok-dana', { token: 'cnon:card-nonce-ok', saveCard: true, intentId: it.id }));
  assert.equal(r.code, 200); assert.equal(r.body.ok, true); assert.equal(r.body.cardSaved, false);
  assert.equal(w.db.t.donations.length, 1);
  w.restore();
});

// ---------------------------------------------------------------- the SQL file
import fs from 'node:fs';
test('db/saved-cards.sql: no card numbers, RLS on, own-rows policy, explicit grants, reads only for members', () => {
  const sql = fs.readFileSync(new URL('../../db/saved-cards.sql', import.meta.url), 'utf8');
  assert.match(sql, /enable row level security/);
  assert.match(sql, /for select to authenticated using \(profile_id = auth\.uid\(\)\)/);
  assert.match(sql, /grant select on member_payment_methods to authenticated/);
  assert.match(sql, /grant all on member_payment_methods to service_role/);
  assert.match(sql, /revoke insert, update, delete, truncate on member_payment_methods from authenticated/);
  assert.doesNotMatch(sql, /for (insert|update|delete|all)/i, 'no member write policy');
  assert.doesNotMatch(sql, /\b(pan|card_number|cvv|cvc|token)\b\s+(text|int)/i);
  for (const col of ['profile_id', 'square_customer_id', 'square_card_id', 'brand', 'last4', 'exp_month', 'exp_year', 'created_at', 'disabled_at']) assert.match(sql, new RegExp('\\b' + col + '\\b'));
  assert.doesNotMatch(sql, /[–—]/);
});

test('"Save this card" with a card that is already saved does not make a second copy', async () => {
  const w = setup(); const it = makeIntent(w);
  // the fake Square reports the payment card as Visa 1111; put exactly that card on file first
  const dup = w.square.addCard(w.danaCust, { last_4: '1111' });
  const before = [...w.square.cards.values()].filter((c) => c.customer_id === w.danaCust).length;
  const r = await call(pay, payReq('tok-dana', { token: 'cnon:card-nonce-ok', saveCard: true, intentId: it.id }));
  assert.equal(r.code, 200); assert.equal(r.body.cardSaved, true);
  assert.equal([...w.square.cards.values()].filter((c) => c.customer_id === w.danaCust).length, before, 'no duplicate');
  assert.ok(dup.enabled);
  w.restore();
});
