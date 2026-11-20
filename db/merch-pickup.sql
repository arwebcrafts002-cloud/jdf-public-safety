-- JDF Public Safety: merch pickup (lane campaign2, 19 Nov 2026).
-- NOT APPLIED ANYWHERE by the lane that wrote it. The orchestrator applies it. Safe to run more than once.
-- Run after db/merch.sql.
--
-- Brandon, 19 Nov: "shipping $10 or pickup is free". At merch checkout the buyer chooses "Ship to me" (the flat
-- shipping charge in merch_settings) or "Pick up (free)". A pickup order stores no address and pays no shipping. The
-- server (api/_lib/merch.js priceOrder) sets shipping to 0 for pickup; the constraints below make the database refuse
-- anything else. The pickup place is never published or stored here: staff email it to the buyer.
--
-- Until this file is applied, api/merch-order.js stores shipped orders exactly as before and refuses a pickup order
-- (before any charge) with "Pickup is not available yet".

-- ---------- merch_orders.delivery ---------------------------------------------
alter table merch_orders add column if not exists delivery text not null default 'ship';

alter table merch_orders drop constraint if exists merch_orders_delivery_check;
alter table merch_orders add constraint merch_orders_delivery_check check (delivery in ('ship', 'pickup'));

-- A pickup order has no address, so the address columns can no longer be required for every row...
alter table merch_orders alter column ship_address1 drop not null;
alter table merch_orders alter column ship_city     drop not null;
alter table merch_orders alter column ship_state    drop not null;
alter table merch_orders alter column ship_postal   drop not null;

-- ...but a shipped order still must have one, and a pickup order is never charged shipping.
alter table merch_orders drop constraint if exists merch_orders_ship_needs_address;
alter table merch_orders add constraint merch_orders_ship_needs_address check (
  delivery = 'pickup' or (ship_address1 is not null and ship_city is not null and ship_state is not null and ship_postal is not null)
);
alter table merch_orders drop constraint if exists merch_orders_pickup_free;
alter table merch_orders add constraint merch_orders_pickup_free check (delivery = 'ship' or shipping_cents = 0);

create index if not exists merch_orders_delivery_idx on merch_orders (delivery) where delivery = 'pickup';

-- ---------- Brandon's prices and shipping (19 Nov) -----------------------------
-- Hat $30, shirt $30, sticker $5, patch set $10; flat shipping $10. Filled in only where staff have not set a value
-- yet, so a price already chosen in the staff area is never overwritten. Pre-orders stay exactly as they are (this
-- does NOT open them): staff open each item under Merch > Prices and settings.
update merch_items set price_cents = 3000, updated_at = now() where slug = 'hat'     and price_cents is null;
update merch_items set price_cents = 3000, updated_at = now() where slug = 'shirt'   and price_cents is null;
update merch_items set price_cents =  500, updated_at = now() where slug = 'sticker' and price_cents is null;
update merch_items set price_cents = 1000, updated_at = now() where slug = 'patches' and price_cents is null;
update merch_settings set merch_shipping_cents = 1000, updated_at = now() where id and merch_shipping_cents = 0;
