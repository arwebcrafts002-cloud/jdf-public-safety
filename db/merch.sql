-- JDF Public Safety: merch pre-orders (lane preorder).
-- NOT APPLIED ANYWHERE by the lane that wrote it. The orchestrator applies it. Safe to run more than once.
-- Run after db/schema.sql, db/training.sql (uses is_staff() and profiles) and db/admin.sql (staff_audit).
--
-- What this adds
--   merch_items     the catalogue staff control: price, pre-orders open or closed, sizes.
--   merch_settings  one row: the sales tax rate and the flat shipping charge. Both start at 0.
--   merch_orders    one row per pre-order. A merch order is a PURCHASE. It is never a donation: nothing here
--                   writes to donations, donors or donation_intents, and no tax receipt is made for it.
--
-- An item can be ordered only when it is active, has a price, AND preorder_open is true. Every item is seeded
-- with no price and pre-orders closed, so applying this file changes nothing a visitor can see or buy.
--
-- How the site reaches these tables
--   * The public page reads the catalogue through GET /api/merch-order (the server key). The anon policies below
--     allow the same read directly and nothing more.
--   * Orders are written only by the server key (api/merch-order.js, api/square-webhook.js, api/admin-tools.js).
--     anon and authenticated have no privileges on merch_orders at all.
--   * Staff change prices and settings through /api/admin-tools (merch.save_item, merch.save_settings), which
--     re-checks the staff member on every call and writes to staff_audit.

-- ---------- merch_items -------------------------------------------------------
create table if not exists merch_items (
  slug          text primary key check (slug ~ '^[a-z0-9-]{2,30}$'),
  name          text not null,
  description   text not null default '',
  price_cents   integer check (price_cents is null or price_cents between 100 and 100000),   -- null = not decided yet
  preorder_open boolean not null default false,
  has_sizes     boolean not null default false,
  sizes         text[] not null default '{}',
  sort          integer not null default 100,
  active        boolean not null default true,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  -- Pre-orders cannot be open on an item that has no price.
  constraint merch_items_open_needs_price check (not preorder_open or price_cents is not null),
  constraint merch_items_sizes_match check (has_sizes = (cardinality(sizes) > 0))
);

-- The four items on merch.html. No price, pre-orders closed: staff decide both later.
insert into merch_items (slug, name, description, price_cents, preorder_open, has_sizes, sizes, sort) values
  ('hat',     'Supporter hat',       'Navy, structured, gold button and brim piping.',                 null, false, false, '{}',                10),
  ('shirt',   'Supporter shirt',     'Navy tee with gold trim. Reads "Proud Supporter", never staff.', null, false, true,  '{S,M,L,XL,2XL}',    20),
  ('sticker', 'Supporter sticker',   'Die-cut vinyl for a window, laptop or car.',                     null, false, false, '{}',                30),
  ('patches', 'Supporter patch set', 'Embroidered patches with the JDF shield.',                       null, false, false, '{}',                40)
on conflict (slug) do nothing;

-- ---------- merch_settings (exactly one row) ----------------------------------
-- merch_tax_rate_bps: sales tax in basis points (975 = 9.75%), applied to the items subtotal. 0 until the
--   accountant gives a rate; nobody has guessed one.
-- merch_shipping_cents: one flat charge per order. 0 until staff set it.
create table if not exists merch_settings (
  id                   boolean primary key default true check (id),
  merch_tax_rate_bps   integer not null default 0 check (merch_tax_rate_bps between 0 and 2000),
  merch_shipping_cents integer not null default 0 check (merch_shipping_cents between 0 and 10000),
  updated_at           timestamptz not null default now()
);
insert into merch_settings (id) values (true) on conflict (id) do nothing;

-- ---------- merch_orders ------------------------------------------------------
-- status: pending    the order is stored and the card is being charged (or the outcome is not known yet)
--         paid       Square completed the payment
--         fulfilled  staff shipped it
--         cancelled  staff cancelled it (the refund itself is made in Square), or the payment failed
--         refunded   Square reported the payment fully refunded
-- items: a snapshot of what was bought at the price charged:
--        [{ "slug": "shirt", "name": "Supporter shirt", "size": "L", "qty": 2, "unit_cents": 2500 }]
create table if not exists merch_orders (
  id                   uuid primary key default gen_random_uuid(),
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  status               text not null default 'pending' check (status in ('pending','paid','fulfilled','cancelled','refunded')),
  buyer_name           text not null,
  email                text not null,
  phone                text,
  ship_address1        text not null,
  ship_address2        text,
  ship_city            text not null,
  ship_state           text not null check (ship_state ~ '^[A-Z]{2}$'),
  ship_postal          text not null check (ship_postal ~ '^[0-9]{5}(-[0-9]{4})?$'),
  ship_country         text not null default 'US' check (ship_country = 'US'),
  items                jsonb not null check (jsonb_typeof(items) = 'array' and jsonb_array_length(items) > 0),
  subtotal_cents       integer not null check (subtotal_cents > 0),
  shipping_cents       integer not null default 0 check (shipping_cents >= 0),
  tax_cents            integer not null default 0 check (tax_cents >= 0),
  tax_rate_bps         integer not null default 0 check (tax_rate_bps >= 0),
  total_cents          integer not null,
  currency             text not null default 'USD',
  square_payment_id    text,
  square_order_id      text,
  idempotency_key      text not null,      -- made by the browser once per attempt; also Square's idempotency key
  receipt_url          text,
  profile_id           uuid references profiles(id) on delete set null,   -- the buyer's account, when signed in
  notes                text,               -- staff notes
  paid_at              timestamptz,
  fulfilled_at         timestamptz,
  cancelled_at         timestamptz,
  refunded_cents       integer not null default 0 check (refunded_cents >= 0),
  refunded_at          timestamptz,
  confirmation_sent_at timestamptz,        -- claimed once, so the buyer gets one confirmation
  constraint merch_orders_total check (total_cents = subtotal_cents + shipping_cents + tax_cents)
);
create unique index if not exists merch_orders_idem_uidx    on merch_orders (idempotency_key);
create unique index if not exists merch_orders_payment_uidx on merch_orders (square_payment_id) where square_payment_id is not null;
create index if not exists merch_orders_created_idx on merch_orders (created_at desc);
create index if not exists merch_orders_status_idx  on merch_orders (status);
create index if not exists merch_orders_email_idx   on merch_orders (lower(email), created_at desc);

-- ---------- grants and row level security (pattern: db/funds.sql, db/admin.sql) --
alter table merch_items    enable row level security;
alter table merch_settings enable row level security;
alter table merch_orders   enable row level security;

grant select, insert, update, delete on merch_items, merch_settings, merch_orders to service_role;

-- The public may read what is on offer and what shipping and tax are. Nothing else.
grant select on merch_items, merch_settings to anon, authenticated;
-- is_staff() is executable by signed-in users only, so anonymous visitors get their own policy.
drop policy if exists merch_items_read_anon on merch_items;
create policy merch_items_read_anon on merch_items for select to anon using (active);
drop policy if exists merch_items_read on merch_items;
create policy merch_items_read on merch_items for select to authenticated using (active or is_staff());
drop policy if exists merch_settings_read on merch_settings;
create policy merch_settings_read on merch_settings for select to anon, authenticated using (true);
-- No insert, update or delete grant for anon or authenticated: staff changes go through /api/admin-tools.

-- Orders hold names and home addresses. Only the server key reaches them. No policies on purpose.
revoke all on merch_orders from anon, authenticated;
