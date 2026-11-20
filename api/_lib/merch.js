/**
 * Merch pre-orders: the shared rules. Not an endpoint (files in api/_lib are modules).
 * Used by api/merch-order.js (public catalogue and checkout), api/square-webhook.js (payment and refund events for a
 * merch order) and api/admin-tools.js (the staff Merch screen). Tables: db/merch.sql.
 *
 * A merch order is a PURCHASE. Nothing in this file reads or writes donations, donors or donation_intents, and no tax
 * receipt is ever made for an order.
 *
 * Prices, shipping and tax always come from the database. The browser sends only item slugs, sizes and quantities,
 * and the delivery choice: 'ship' (the flat shipping charge) or 'pickup' (free, no address; db/merch-pickup.sql).
 * A pickup address is never published: the buyer is told it by email.
 * An item can be ordered only when it is active, has a price and its pre-orders are open (orderable()).
 *
 * `db` in the public and webhook functions is the caller's Supabase helper: db(method, path, body, prefer) -> rows,
 * throwing on an error (the same helper api/square-pay.js and api/square-webhook.js already have).
 */
'use strict';

const MAX_QTY = 10;          // per item (all sizes of it together) in one order
const MAX_LINES = 12;        // distinct item + size lines in one order
const MAX_PRICE_CENTS = 100000;
const ORDERS_PER_HOUR = 6;   // per email address
const STATUSES = ['pending', 'paid', 'fulfilled', 'cancelled', 'refunded'];
const DEFAULT_SETTINGS = { merch_tax_rate_bps: 0, merch_shipping_cents: 0 };
const SUPPORT_EMAIL = 'info@lajdf.com';
const DELIVERY = ['ship', 'pickup'];   // lane campaign2: "shipping $10 or pickup is free" (Brandon, 19 Nov)
const PICKUP_NOTE = "We'll email you when your order is ready to pick up. Pickup details are sent by email only.";
// The 50 states and DC. Shipping is US only.
const STATES = ('AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY').split(' ');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@<>(),;:"\\]+@[^\s@<>(),;:"\\]+\.[^\s@<>(),;:"\\]{2,}$/;
const enc = encodeURIComponent;
const text = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');
const money = (cents) => '$' + ((Number(cents) || 0) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const escapeHtml = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#x27;' })[c]);
const orderRef = (id) => 'M-' + String(id || '').replace(/-/g, '').slice(0, 8).toUpperCase();
const tableMissing = (e) => /PGRST205|42P01/.test(String((e && (e.code || e.message)) || ''));

class Bad extends Error {
  constructor(code, extra) { super(code); this.code = code; this.extra = extra || {}; }
}

/* ------------------------------------------------------------------ catalogue */
const intOrNull = (v) => (Number.isInteger(v) ? v : null);

function cleanItem(r) {
  const sizes = Array.isArray(r.sizes) ? r.sizes.filter((s) => typeof s === 'string' && s).map((s) => s.slice(0, 12)) : [];
  return {
    slug: String(r.slug), name: String(r.name || r.slug), description: String(r.description || ''),
    price_cents: intOrNull(r.price_cents), preorder_open: r.preorder_open === true, has_sizes: r.has_sizes === true && sizes.length > 0,
    sizes: r.has_sizes === true ? sizes : [], sort: Number(r.sort) || 0, active: r.active !== false,
  };
}

/** The one rule: active, a real price, and pre-orders switched on. */
function orderable(item) {
  return !!item && item.active !== false && item.preorder_open === true &&
    Number.isInteger(item.price_cents) && item.price_cents >= 100 && item.price_cents <= MAX_PRICE_CENTS;
}

function cleanSettings(row) {
  const bps = Number(row && row.merch_tax_rate_bps), ship = Number(row && row.merch_shipping_cents);
  return {
    merch_tax_rate_bps: Number.isInteger(bps) && bps >= 0 && bps <= 2000 ? bps : 0,
    merch_shipping_cents: Number.isInteger(ship) && ship >= 0 && ship <= 10000 ? ship : 0,
  };
}

/** Items and settings straight from the database. If db/merch.sql is not applied yet: no items, `missing: true`. */
async function loadCatalog(db) {
  try {
    const [items, settings] = await Promise.all([
      db('GET', 'merch_items?select=slug,name,description,price_cents,preorder_open,has_sizes,sizes,sort,active&order=sort'),
      db('GET', 'merch_settings?select=merch_tax_rate_bps,merch_shipping_cents&limit=1'),
    ]);
    return {
      items: (items || []).map(cleanItem).sort((a, b) => a.sort - b.sort),
      settings: cleanSettings((settings || [])[0] || DEFAULT_SETTINGS),
    };
  } catch (e) {
    if (tableMissing(e)) return { items: [], settings: Object.assign({}, DEFAULT_SETTINGS), missing: true };
    throw e;
  }
}

/** What the merch page may know. A price is shown only for an item that can be ordered. */
function publicView(c) {
  const items = c.items.filter((i) => i.active).map((i) => {
    const ok = orderable(i);
    return { slug: i.slug, name: i.name, orderable: ok, price_cents: ok ? i.price_cents : null, sizes: ok ? i.sizes : [] };
  });
  return {
    ok: true, open: items.some((i) => i.orderable), items,
    shipping_cents: c.settings.merch_shipping_cents, tax_rate_bps: c.settings.merch_tax_rate_bps, max_qty: MAX_QTY,
    pickup: true,   // the page may offer "Pick up (free)"; shipping is then 0
  };
}

/* ------------------------------------------------------------------ the order */
/** 'pickup' only when the request says so exactly; anything else (or nothing, from an older page) is 'ship'. */
const deliveryOf = (body) => (body && body.delivery === 'pickup' ? 'pickup' : 'ship');

/**
 * Buyer, delivery and shipping fields from the request. Throws Bad('invalid_fields', { fields }) naming what is wrong.
 * A pickup order needs no address: every ship_ field is null and whatever was sent is ignored.
 */
function parseBuyer(body) {
  const b = (body && typeof body.buyer === 'object' && body.buyer) || {}, s = (body && typeof body.ship === 'object' && body.ship) || {};
  if (body && body.delivery !== undefined && body.delivery !== null && !DELIVERY.includes(body.delivery)) throw new Bad('invalid_fields', { fields: ['delivery'] });
  const delivery = deliveryOf(body);
  const out = {
    buyer_name: text(b.name, 120), email: text(b.email, 254).toLowerCase(), phone: text(b.phone, 30) || null, delivery,
    ship_address1: text(s.address1, 120), ship_address2: text(s.address2, 120) || null, ship_city: text(s.city, 80),
    ship_state: text(s.state, 2).toUpperCase(), ship_postal: text(s.postal, 10), ship_country: 'US',
  };
  const bad = [];
  if (out.buyer_name.length < 2) bad.push('name');
  if (!EMAIL.test(out.email)) bad.push('email');
  if (out.phone && !/^[0-9+().\- ]{7,30}$/.test(out.phone)) bad.push('phone');
  if (delivery === 'pickup') {
    Object.assign(out, { ship_address1: null, ship_address2: null, ship_city: null, ship_state: null, ship_postal: null });
  } else {
    if (out.ship_address1.length < 3) bad.push('address1');
    if (out.ship_city.length < 2) bad.push('city');
    if (!STATES.includes(out.ship_state)) bad.push('state');
    if (!/^[0-9]{5}(-[0-9]{4})?$/.test(out.ship_postal)) bad.push('postal');
    if (s.country !== undefined && s.country !== null && String(s.country).toUpperCase() !== 'US') bad.push('country');
  }
  if (bad.length) throw new Bad('invalid_fields', { fields: bad });
  return out;
}

/**
 * Prices an order from the catalogue. `lines` is what the browser sent: [{ slug, size, qty }]; any price in it is
 * ignored. Returns { items, subtotal_cents, shipping_cents, tax_cents, tax_rate_bps, total_cents }.
 * Throws Bad: 'empty_cart', 'invalid_items', 'not_orderable' (with the slug), 'bad_size', 'bad_quantity'.
 * Tax is the rate times the items subtotal, rounded to the cent. Shipping is one flat charge per order, and 0 when
 * `delivery` is 'pickup' (decided here, on the server, never from the browser's numbers).
 */
function priceOrder(catalog, lines, delivery) {
  if (!Array.isArray(lines) || !lines.length) throw new Bad('empty_cart');
  if (lines.length > MAX_LINES * 2) throw new Bad('invalid_items');
  const bySlug = {};
  catalog.items.forEach((i) => { bySlug[i.slug] = i; });
  const merged = new Map(), perItem = {};
  for (const l of lines) {
    if (!l || typeof l !== 'object' || typeof l.slug !== 'string') throw new Bad('invalid_items');
    const item = Object.prototype.hasOwnProperty.call(bySlug, l.slug) ? bySlug[l.slug] : null;
    if (!orderable(item)) throw new Bad('not_orderable', { slug: String(l.slug).slice(0, 30) });
    const size = l.size == null ? '' : String(l.size);
    if (item.has_sizes ? !item.sizes.includes(size) : size !== '') throw new Bad('bad_size', { slug: item.slug });
    const qty = l.qty;
    if (!Number.isInteger(qty) || qty < 1 || qty > MAX_QTY) throw new Bad('bad_quantity', { slug: item.slug, max: MAX_QTY });
    perItem[item.slug] = (perItem[item.slug] || 0) + qty;
    if (perItem[item.slug] > MAX_QTY) throw new Bad('bad_quantity', { slug: item.slug, max: MAX_QTY });
    const key = item.slug + '|' + size;
    const cur = merged.get(key);
    if (cur) cur.qty += qty;
    else merged.set(key, { slug: item.slug, name: item.name, size: size || null, qty, unit_cents: item.price_cents });
  }
  const items = Array.from(merged.values());
  if (items.length > MAX_LINES) throw new Bad('invalid_items');
  const subtotal = items.reduce((s, i) => s + i.qty * i.unit_cents, 0);
  const bps = catalog.settings.merch_tax_rate_bps, shipping = delivery === 'pickup' ? 0 : catalog.settings.merch_shipping_cents;
  const tax = Math.round(subtotal * bps / 10000);
  return { items, subtotal_cents: subtotal, shipping_cents: shipping, tax_cents: tax, tax_rate_bps: bps, total_cents: subtotal + shipping + tax };
}

const lineLabel = (i) => i.name + (i.size ? ' (' + i.size + ')' : '');
const itemsText = (items) => (items || []).map((i) => i.qty + ' x ' + lineLabel(i)).join(', ');
const isPickup = (o) => !!o && o.delivery === 'pickup';
const shipTo = (o) => (isPickup(o) ? '' : [o.buyer_name, o.ship_address1, o.ship_address2, [o.ship_city, [o.ship_state, o.ship_postal].filter(Boolean).join(' ')].filter(Boolean).join(', ')].filter(Boolean).join(', '));

/** Square order line items: every amount comes from the stored order, so the Square total equals ours to the cent. */
function squareLineItems(order) {
  const lines = order.items.map((i) => ({ name: 'Pre-order: ' + lineLabel(i), quantity: String(i.qty), base_price_money: { amount: i.unit_cents, currency: 'USD' } }));
  if (order.shipping_cents > 0) lines.push({ name: 'Shipping', quantity: '1', base_price_money: { amount: order.shipping_cents, currency: 'USD' } });
  if (order.tax_cents > 0) lines.push({ name: 'Sales tax', quantity: '1', base_price_money: { amount: order.tax_cents, currency: 'USD' } });
  return lines;
}

/* ------------------------------------------------------------------ payment state */
/**
 * Brings a stored order in line with what Square says about its payment. Safe to run any number of times, from the
 * checkout request and from the webhook, in any order:
 *   pending -> paid        only when Square says COMPLETED and the amount is the order total
 *   pending -> cancelled   when Square says the payment FAILED or was CANCELED (nothing was charged)
 *   any     -> refunded    when the payment is fully refunded
 * Never moves an order backwards (a late "pending" event cannot undo "paid"). Returns the order row as it now is.
 */
async function applyPayment(db, order, payment) {
  const st = String((payment && payment.status) || '').toUpperCase();
  const paidAmount = payment && payment.amount_money ? Number(payment.amount_money.amount) : null;
  const refunded = payment && payment.refunded_money ? Number(payment.refunded_money.amount) || 0 : 0;
  const patch = {};
  if (payment.id && !order.square_payment_id) patch.square_payment_id = payment.id;
  if (payment.order_id && !order.square_order_id) patch.square_order_id = payment.order_id;
  if (payment.receipt_url && !order.receipt_url) patch.receipt_url = payment.receipt_url;
  let guard = '';
  const now = new Date().toISOString();
  if (st === 'COMPLETED' && order.status === 'pending') {
    if (paidAmount !== order.total_cents) {
      console.error('merch: payment ' + payment.id + ' amount does not match order ' + orderRef(order.id) + ', left pending');
    } else { patch.status = 'paid'; patch.paid_at = payment.created_at || now; guard = '&status=eq.pending'; }
  } else if ((st === 'FAILED' || st === 'CANCELED') && order.status === 'pending') {
    patch.status = 'cancelled'; patch.cancelled_at = now; guard = '&status=eq.pending';
    patch.notes = [order.notes, 'Payment did not go through. Nothing was charged.'].filter(Boolean).join(' ');
  }
  if (refunded > 0 && st === 'COMPLETED') {
    patch.refunded_cents = Math.max(refunded, Number(order.refunded_cents) || 0);
    if (!order.refunded_at) patch.refunded_at = now;
    if (patch.refunded_cents >= order.total_cents) { patch.status = 'refunded'; guard = ''; if (!order.paid_at) patch.paid_at = payment.created_at || now; }
  }
  if (!Object.keys(patch).length) return order;
  patch.updated_at = now;
  const rows = await db('PATCH', 'merch_orders?id=eq.' + order.id + guard, patch);
  if (rows && rows[0]) return rows[0];
  return (await db('GET', 'merch_orders?select=*&id=eq.' + order.id))[0] || order;   // lost a race: read what the winner wrote
}

/* ------------------------------------------------------------------ email */
const CELL = "font-family:'Helvetica Neue',Helvetica,Arial,sans-serif;font-size:15px;line-height:21px;color:#0b1329;border-bottom:1px solid #dde2eb;padding:13px 0;";
/** The item rows of the confirmation, ready-made HTML for the template's {{body_html}} slot. Every value is escaped. */
function itemsHtml(items) {
  const rows = (items || []).map((i) =>
    '<tr><td class="ink hl" valign="top" style="' + CELL + 'padding-right:16px;">' + escapeHtml(lineLabel(i)) +
    '<div class="mu" style="font-size:13px;line-height:19px;color:#5b6680;">' + escapeHtml(i.qty + ' at ' + money(i.unit_cents)) + '</div></td>' +
    '<td class="ink hl" valign="top" align="right" style="' + CELL + 'white-space:nowrap;">' + escapeHtml(money(i.qty * i.unit_cents)) + '</td></tr>').join('');
  return '<table role="presentation" class="kvt" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-top:1px solid #0b1329;">' + rows + '</table>';
}

function confirmationData(order) {
  return {
    first_name: String(order.buyer_name || '').trim().split(/\s+/)[0] || 'there',
    order_ref: orderRef(order.id),
    order_date: new Date(order.paid_at || order.created_at || Date.now()).toLocaleDateString('en-US', { timeZone: 'America/Los_Angeles', year: 'numeric', month: 'long', day: 'numeric' }),
    body_html: itemsHtml(order.items),
    subtotal: money(order.subtotal_cents),
    shipping: order.shipping_cents > 0 ? money(order.shipping_cents) : '',
    tax: order.tax_cents > 0 ? money(order.tax_cents) : '',
    total: money(order.total_cents),
    ship_to: shipTo(order),
    delivery: isPickup(order) ? 'Pick up (free)' : 'Ship to me',
    delivery_line: isPickup(order)
      ? PICKUP_NOTE + ' We cannot promise a date yet.'
      : 'We will ship them to the address below once they are made, and we will email you when they are on the way. We cannot promise a ship date yet.',
  };
}

/**
 * The buyer's confirmation and the staff alert, once per order. The claim is one UPDATE that only succeeds while the
 * order is paid and confirmation_sent_at is null, so the checkout request and the webhook cannot both send.
 * Returns 'sent' | 'already' | 'email_unavailable' | 'failed'. Never throws.
 */
async function notifyOnce(db, send, order) {
  try {
    const claimed = await db('PATCH', 'merch_orders?id=eq.' + order.id + '&status=eq.paid&confirmation_sent_at=is.null', { confirmation_sent_at: new Date().toISOString() });
    if (!claimed || !claimed.length) return 'already';
    const o = claimed[0];
    const r = await send({ template: 'merch-order-confirmation', to: o.email, data: confirmationData(o), idempotencyKey: 'merch-' + o.id });
    if (!r || !r.ok) {
      await db('PATCH', 'merch_orders?id=eq.' + o.id, { confirmation_sent_at: null }, 'return=minimal').catch(() => {});
      const why = String((r && r.error) || '');
      if (/not configured|library missing/i.test(why)) return 'email_unavailable';
      console.error('merch: confirmation not sent for ' + orderRef(o.id) + ': ' + why.slice(0, 80));
      return 'failed';
    }
    if (process.env.STAFF_NOTIFY_TO) {
      const s = await send({
        template: 'internal-staff-notification', idempotencyKey: 'staff-merch-' + o.id, replyTo: o.email,
        data: {
          event_type: 'merch pre-order',
          summary: 'Merch pre-order ' + orderRef(o.id) + ': ' + itemsText(o.items) + '. Total ' + money(o.total_cents) + '. This is a purchase, not a donation: no tax receipt was sent. ' + (isPickup(o) ? 'PICKUP order (free): email the buyer when it is ready to pick up.' : 'Ships to ' + [o.ship_city, o.ship_state].filter(Boolean).join(', ') + '.') + ' See Merch in the staff area.',
          contact_name: o.buyer_name, contact_email: o.email, contact_phone: o.phone || '', sms_consent: '', anonymous: '',
          amount: money(o.total_cents), frequency: 'Merch pre-order (not a donation)', dedication: '', receipt_id: orderRef(o.id),
          submitted_at: new Date().toLocaleString('en-US', { timeZone: 'America/Los_Angeles' }), source_page: 'merch',
        },
      });
      if (!s || !s.ok) console.error('merch: staff alert not sent for ' + orderRef(o.id));
    }
    return 'sent';
  } catch (e) {
    console.error('merch: notify failed for ' + orderRef(order.id) + ': ' + String(e && e.message).slice(0, 80));
    return 'failed';
  }
}

/* ------------------------------------------------------------------ webhook */
async function findOrderForPayment(db, payment) {
  try {
    const byPay = await db('GET', 'merch_orders?select=*&square_payment_id=eq.' + enc(payment.id) + '&limit=1');
    if (byPay[0]) return byPay[0];
    if (payment.reference_id && UUID.test(payment.reference_id)) return (await db('GET', 'merch_orders?select=*&id=eq.' + payment.reference_id + '&limit=1'))[0] || null;
    return null;
  } catch (e) {
    if (tableMissing(e)) return null;   // db/merch.sql not applied: there are no merch orders
    throw e;
  }
}

/**
 * Called first by api/square-webhook.js for every payment event. True means "this payment is a merch order and has
 * been dealt with": the caller must then stop, so a merch purchase can never become a donation or get a tax receipt.
 * Throws when the confirmation could not be sent, so Square delivers the event again.
 */
async function onPaymentEvent(db, send, payment) {
  if (!payment || !payment.id) return false;
  const order = await findOrderForPayment(db, payment);
  if (!order) return false;
  const here = process.env.SQUARE_LOCATION_ID;
  if (!here || (payment.location_id && payment.location_id !== here)) { console.error('merch: payment ' + payment.id + ' is from another location, ignored'); return true; }
  const now = await applyPayment(db, order, payment);
  if (now.status === 'paid' && !now.confirmation_sent_at) {
    const r = await notifyOnce(db, send, now);
    if (r === 'failed') throw new Error('merch confirmation not sent');
  }
  return true;
}

/** A completed refund on a merch payment. `totalOf(fallback)` reads the payment's refunded total from Square. True if it was a merch order. */
async function onRefundEvent(db, refund, totalOf) {
  if (!refund || !refund.payment_id) return false;
  let order;
  try { order = (await db('GET', 'merch_orders?select=*&square_payment_id=eq.' + enc(refund.payment_id) + '&limit=1'))[0]; }
  catch (e) { if (tableMissing(e)) return false; throw e; }
  if (!order) return false;
  const known = Number(order.refunded_cents) || 0;
  const one = refund.amount_money ? Number(refund.amount_money.amount) || 0 : order.total_cents;
  const total = totalOf ? await totalOf(Math.max(known, one)) : Math.max(known, one);
  const refunded = Math.min(order.total_cents, Math.max(known, Number(total) || 0));
  const now = new Date().toISOString();
  const patch = { refunded_cents: refunded, refunded_at: order.refunded_at || now, updated_at: now };
  if (refunded >= order.total_cents) patch.status = 'refunded';
  await db('PATCH', 'merch_orders?id=eq.' + order.id, patch, 'return=minimal');
  return true;
}

/* ------------------------------------------------------------------ staff (api/admin-tools.js) */
function orderView(o) {
  const items = Array.isArray(o.items) ? o.items : [];
  return {
    id: o.id, ref: orderRef(o.id), created_at: o.created_at, status: o.status, buyer_name: o.buyer_name || '', email: o.email || '', phone: o.phone || '',
    delivery: isPickup(o) ? 'pickup' : 'ship',
    ship_to: isPickup(o) ? '' : [o.ship_address1, o.ship_address2, [o.ship_city, [o.ship_state, o.ship_postal].filter(Boolean).join(' ')].filter(Boolean).join(', ')].filter(Boolean).join(', '),
    ship_address1: o.ship_address1 || '', ship_address2: o.ship_address2 || '', ship_city: o.ship_city || '', ship_state: o.ship_state || '', ship_postal: o.ship_postal || '',
    items: items.map((i) => ({ slug: i.slug, name: i.name, size: i.size || '', qty: Number(i.qty) || 0, unit_cents: Number(i.unit_cents) || 0 })),
    items_text: itemsText(items), pieces: items.reduce((s, i) => s + (Number(i.qty) || 0), 0),
    subtotal_cents: o.subtotal_cents, shipping_cents: o.shipping_cents || 0, tax_cents: o.tax_cents || 0, total_cents: o.total_cents, refunded_cents: o.refunded_cents || 0,
    square_payment_id: o.square_payment_id || '', notes: o.notes || '', paid_at: o.paid_at || null, fulfilled_at: o.fulfilled_at || null, cancelled_at: o.cancelled_at || null,
    has_account: !!o.profile_id, confirmation_sent: !!o.confirmation_sent_at,
  };
}

/**
 * How many of each item and size to produce. Counts paid orders (to_make: still to ship) and fulfilled orders
 * (shipped). Pending, cancelled and refunded orders are not counted. Rows are in catalogue order, sizes in size order.
 */
function productionTotals(orders, items) {
  const order = {}, sizeOrder = {};
  (items || []).forEach((i, n) => { order[i.slug] = n; sizeOrder[i.slug] = i.sizes || []; });
  const map = new Map();
  for (const o of orders) {
    if (o.status !== 'paid' && o.status !== 'fulfilled') continue;
    for (const i of o.items || []) {
      const key = i.slug + '|' + (i.size || '');
      const row = map.get(key) || { slug: i.slug, name: i.name, size: i.size || '', to_make: 0, shipped: 0 };
      if (o.status === 'paid') row.to_make += Number(i.qty) || 0; else row.shipped += Number(i.qty) || 0;
      map.set(key, row);
    }
  }
  const pos = (r) => { const p = (sizeOrder[r.slug] || []).indexOf(r.size); return p < 0 ? 99 : p; };
  return Array.from(map.values()).map((r) => Object.assign(r, { total: r.to_make + r.shipped }))
    .sort((a, b) => ((order[a.slug] ?? 99) - (order[b.slug] ?? 99)) || (pos(a) - pos(b)) || (a.size < b.size ? -1 : 1));
}

/**
 * The staff actions, built with api/admin-tools.js's own helpers so the staff check, audit log, CSV and paging are
 * exactly the ones every other staff screen uses. Returns { 'merch.orders': fn, ... } to merge into ACTIONS.
 */
function adminActions(h) {
  const { Refuse, audit, csvReply, pageOf, wantsPage, dateRange, inRange, matches, UUID: UUID_RE } = h;
  const missing = (e) => e && (e.code === 'PGRST205' || e.code === '42P01');

  async function allOrders(ctx) {
    try { return { rows: (await ctx.db.restAll('merch_orders?select=*&order=created_at.desc', 20000)).slice().sort((a, b) => (a.created_at < b.created_at ? 1 : -1)) }; }
    catch (e) { if (missing(e)) return { rows: [], missing: true }; throw e; }
  }
  async function allItems(ctx) {
    try { return { rows: (await ctx.db.restAll('merch_items?select=*&order=sort')).map((r) => Object.assign(cleanItem(r), { updated_at: r.updated_at || null })).sort((a, b) => a.sort - b.sort) }; }
    catch (e) { if (missing(e)) return { rows: [], missing: true }; throw e; }
  }
  async function settingsRow(ctx) {
    try { return cleanSettings((await ctx.db.rest('merch_settings?select=*&limit=1'))[0] || DEFAULT_SETTINGS); }
    catch (e) { if (missing(e)) return Object.assign({}, DEFAULT_SETTINGS); throw e; }
  }

  // Orders table: filter by status, free text and date; totals by item and size over EVERY order (not the filtered
  // page), because that is the production count. format: 'csv' gives one row per item line of the matching orders.
  async function orders(ctx, b) {
    const [all, items] = await Promise.all([allOrders(ctx), allItems(ctx)]);
    const views = all.rows.map(orderView);
    const r = dateRange(b.from, b.to);
    const status = STATUSES.includes(b.status) ? b.status : b.status === 'open' ? 'open' : '';
    const rows = views.filter((o) =>
      (!status || (status === 'open' ? o.status === 'paid' || o.status === 'pending' : o.status === status)) &&
      inRange(o.created_at, r) && matches(b.q, o.buyer_name, o.email, o.ref, o.items_text, o.ship_city, o.delivery === 'pickup' ? 'pickup pick up' : ''));
    if (b.format === 'csv') {
      await audit(ctx, 'export', 'merch_orders', null, { count: rows.length, status: status || 'all' });
      const lines = [];
      rows.forEach((o) => o.items.forEach((i) => lines.push({ o, i })));
      const d = (c) => ((Number(c) || 0) / 100).toFixed(2);
      return csvReply('merch-orders', [
        [(x) => x.o.created_at, 'Ordered'], [(x) => x.o.ref, 'Order'], [(x) => x.o.status, 'Status'], [(x) => x.i.name, 'Item'], [(x) => x.i.size, 'Size'], [(x) => x.i.qty, 'Quantity'],
        [(x) => d(x.i.unit_cents), 'Unit price'], [(x) => d(x.i.qty * x.i.unit_cents), 'Line total'], [(x) => (x.o.delivery === 'pickup' ? 'Pick up' : 'Ship'), 'Delivery'], [(x) => d(x.o.shipping_cents), 'Order shipping'], [(x) => d(x.o.tax_cents), 'Order tax'], [(x) => d(x.o.total_cents), 'Order total'],
        [(x) => x.o.buyer_name, 'Buyer'], [(x) => x.o.email, 'Email'], [(x) => x.o.phone, 'Phone'], [(x) => x.o.ship_address1, 'Address 1'], [(x) => x.o.ship_address2, 'Address 2'],
        [(x) => x.o.ship_city, 'City'], [(x) => x.o.ship_state, 'State'], [(x) => x.o.ship_postal, 'ZIP'], [(x) => x.o.fulfilled_at || '', 'Shipped'], [(x) => x.o.square_payment_id, 'Square payment'], [(x) => x.o.notes, 'Staff note'],
      ], lines);
    }
    const counts = { all: views.length };
    STATUSES.forEach((s) => { counts[s] = views.filter((o) => o.status === s).length; });
    const sold = views.filter((o) => o.status === 'paid' || o.status === 'fulfilled');
    const p = wantsPage(b) ? pageOf(rows, b, { max: 100 }) : { rows, total: rows.length, offset: 0, limit: rows.length };
    return {
      rows: p.rows, total: p.total, offset: p.offset, limit: p.limit, counts, table_missing: !!all.missing,
      production: productionTotals(views, items.rows),
      totals: { orders: sold.length, cents: sold.reduce((s, o) => s + (o.total_cents - Math.min(o.refunded_cents, o.total_cents)), 0), to_ship: counts.paid },
    };
  }

  // Mark shipped, undo that, or cancel. Cancelling only changes the status here: the money goes back in Square,
  // by a person. `refund_needed` tells the screen to say so.
  async function setStatus(ctx, b) {
    if (!UUID_RE.test(String(b.id || ''))) throw new Refuse(400, 'bad_id');
    const to = ['fulfilled', 'paid', 'cancelled'].includes(b.status) ? b.status : null;
    if (!to) throw new Refuse(400, 'bad_request');
    const o = (await ctx.db.rest('merch_orders?select=*&id=eq.' + b.id))[0];
    if (!o) throw new Refuse(404, 'not_found');
    if (o.status === to) return { unchanged: true, order: orderView(o) };
    const allowed = { fulfilled: ['paid'], paid: ['fulfilled'], cancelled: ['paid', 'pending'] }[to];
    if (!allowed.includes(o.status)) throw new Refuse(409, 'bad_transition', { from: o.status, to });
    const now = ctx.now().toISOString(), body = { status: to, updated_at: now };
    if (to === 'fulfilled') body.fulfilled_at = now;
    if (to === 'paid') body.fulfilled_at = null;
    if (to === 'cancelled') body.cancelled_at = now;
    const hit = await ctx.db.rest('merch_orders?id=eq.' + b.id + '&status=eq.' + o.status, { method: 'PATCH', prefer: 'return=representation', body });
    if (!hit || !hit.length) throw new Refuse(409, 'bad_transition', { from: 'changed', to });
    const refund = to === 'cancelled' && o.status === 'paid' && (Number(o.refunded_cents) || 0) < o.total_cents;
    await audit(ctx, 'merch.set_status', 'merch_orders', b.id, { from: o.status, to, total_cents: o.total_cents, refund_needed: refund });
    return { order: orderView(hit[0]), refund_needed: refund, refund_cents: refund ? o.total_cents - (Number(o.refunded_cents) || 0) : 0 };
  }

  async function note(ctx, b) {
    if (!UUID_RE.test(String(b.id || ''))) throw new Refuse(400, 'bad_id');
    const value = typeof b.note === 'string' ? b.note.trim().slice(0, 1000) : '';
    const hit = await ctx.db.rest('merch_orders?id=eq.' + b.id, { method: 'PATCH', prefer: 'return=representation', body: { notes: value || null, updated_at: ctx.now().toISOString() } });
    if (!hit || !hit.length) throw new Refuse(404, 'not_found');
    await audit(ctx, 'merch.note', 'merch_orders', b.id, { length: value.length });
    return {};
  }

  async function settings(ctx) {
    const [items, s] = await Promise.all([allItems(ctx), settingsRow(ctx)]);
    return {
      table_missing: !!items.missing, max_price_dollars: MAX_PRICE_CENTS / 100,
      items: items.rows.map((i) => Object.assign({}, i, { orderable: orderable(i) })),
      settings: { tax_rate_bps: s.merch_tax_rate_bps, tax_rate_percent: s.merch_tax_rate_bps / 100, shipping_cents: s.merch_shipping_cents },
    };
  }

  // One item: its price and whether pre-orders are open. price_dollars '' or null clears the price (and closes it).
  async function saveItem(ctx, b) {
    const slug = typeof b.slug === 'string' ? b.slug : '';
    if (!/^[a-z0-9-]{2,30}$/.test(slug)) throw new Refuse(400, 'bad_request');
    let before;
    try { before = (await ctx.db.rest('merch_items?select=*&slug=eq.' + slug))[0]; } catch (e) { if (missing(e)) throw new Refuse(409, 'table_missing', { table: 'merch_items' }); throw e; }
    if (!before) throw new Refuse(404, 'not_found');
    let price = before.price_cents;
    if (b.price_dollars !== undefined) {
      if (b.price_dollars === null || b.price_dollars === '') price = null;
      else {
        const n = Number(b.price_dollars), cents = Math.round(n * 100);
        if (!Number.isFinite(n) || cents < 100 || cents > MAX_PRICE_CENTS || Math.abs(n * 100 - cents) > 1e-6) throw new Refuse(422, 'bad_price');
        price = cents;
      }
    }
    const open = b.preorder_open === undefined ? before.preorder_open === true : b.preorder_open === true;
    if (open && price === null) throw new Refuse(422, 'price_needed');
    const body = { price_cents: price, preorder_open: open, updated_at: ctx.now().toISOString() };
    await ctx.db.rest('merch_items?slug=eq.' + slug, { method: 'PATCH', prefer: 'return=minimal', body });
    await audit(ctx, 'merch.save_item', 'merch_items', slug, { price_from: before.price_cents ?? null, price_to: price, open_from: before.preorder_open === true, open_to: open });
    return { item: Object.assign(cleanItem(Object.assign({}, before, body)), { orderable: orderable(Object.assign({}, before, body)) }) };
  }

  // Sales tax (a percent, up to two decimals, 0 to 20) and the flat shipping charge (dollars, 0 to 100).
  async function saveSettings(ctx, b) {
    const pct = Number(b.tax_rate_percent), ship = Number(b.shipping_dollars);
    const bps = Math.round(pct * 100), cents = Math.round(ship * 100);
    if (b.tax_rate_percent === '' || b.tax_rate_percent == null || !Number.isFinite(pct) || bps < 0 || bps > 2000 || Math.abs(pct * 100 - bps) > 1e-6) throw new Refuse(422, 'bad_tax_rate');
    if (b.shipping_dollars === '' || b.shipping_dollars == null || !Number.isFinite(ship) || cents < 0 || cents > 10000 || Math.abs(ship * 100 - cents) > 1e-6) throw new Refuse(422, 'bad_shipping');
    let before;
    try { before = (await ctx.db.rest('merch_settings?select=*&limit=1'))[0]; } catch (e) { if (missing(e)) throw new Refuse(409, 'table_missing', { table: 'merch_settings' }); throw e; }
    const body = { merch_tax_rate_bps: bps, merch_shipping_cents: cents, updated_at: ctx.now().toISOString() };
    if (before) await ctx.db.rest('merch_settings?id=eq.true', { method: 'PATCH', prefer: 'return=minimal', body });
    else await ctx.db.rest('merch_settings', { method: 'POST', prefer: 'return=minimal', body: Object.assign({ id: true }, body) });
    const was = cleanSettings(before || DEFAULT_SETTINGS);
    await audit(ctx, 'merch.save_settings', 'merch_settings', null, { tax_bps_from: was.merch_tax_rate_bps, tax_bps_to: bps, shipping_from: was.merch_shipping_cents, shipping_to: cents });
    return { settings: { tax_rate_bps: bps, tax_rate_percent: bps / 100, shipping_cents: cents } };
  }

  return { 'merch.orders': orders, 'merch.set_status': setStatus, 'merch.note': note, 'merch.settings': settings, 'merch.save_item': saveItem, 'merch.save_settings': saveSettings };
}

module.exports = {
  MAX_QTY, MAX_LINES, MAX_PRICE_CENTS, ORDERS_PER_HOUR, STATUSES, STATES, DEFAULT_SETTINGS, SUPPORT_EMAIL, UUID, Bad, DELIVERY, PICKUP_NOTE, deliveryOf, isPickup,
  orderable, cleanItem, cleanSettings, loadCatalog, publicView, parseBuyer, priceOrder, squareLineItems,
  applyPayment, notifyOnce, onPaymentEvent, onRefundEvent, findOrderForPayment,
  orderRef, money, itemsText, itemsHtml, confirmationData, lineLabel, shipTo, orderView, productionTotals, adminActions, tableMissing,
};
