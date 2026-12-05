ALTER TABLE events ADD COLUMN tax_rate_bps integer NOT NULL DEFAULT 0
  CONSTRAINT events_tax_rate_bps CHECK (tax_rate_bps BETWEEN 0 AND 2500);

ALTER TABLE ticket_types ADD COLUMN fee_cents bigint NOT NULL DEFAULT 0
  CONSTRAINT ticket_types_fee_cents CHECK (fee_cents BETWEEN 0 AND 100000000);
ALTER TABLE ticket_types ADD COLUMN seated boolean NOT NULL DEFAULT false;

CREATE TABLE promo_codes (
  id              text PRIMARY KEY,
  seq             bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  event_id        text NOT NULL REFERENCES events(id),
  org_id          text NOT NULL REFERENCES orgs(id),
  code            text NOT NULL CONSTRAINT promo_codes_code_format CHECK (code ~ '^[A-Z0-9-]{4,32}$'),
  discount_type   text NOT NULL CHECK (discount_type IN ('percent', 'amount')),
  discount_value  bigint NOT NULL,
  max_redemptions integer CONSTRAINT promo_codes_max_positive CHECK (max_redemptions IS NULL OR max_redemptions >= 1),
  ticket_type_ids text[] NOT NULL DEFAULT '{}',
  starts_at       timestamptz,
  ends_at         timestamptz,
  active          boolean NOT NULL DEFAULT true,
  redeemed        integer NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT promo_codes_event_code UNIQUE (event_id, code),
  CONSTRAINT promo_codes_redeemed_within_max CHECK (redeemed >= 0 AND (max_redemptions IS NULL OR redeemed <= max_redemptions)),
  CONSTRAINT promo_codes_value CHECK (
    (discount_type = 'percent' AND discount_value BETWEEN 1 AND 100) OR (discount_type = 'amount' AND discount_value >= 1)),
  CONSTRAINT promo_codes_window CHECK (starts_at IS NULL OR ends_at IS NULL OR ends_at > starts_at)
);
CREATE INDEX promo_codes_event ON promo_codes(event_id, seq);

ALTER TABLE orders ADD COLUMN subtotal_cents bigint NOT NULL DEFAULT 0 CHECK (subtotal_cents >= 0);
ALTER TABLE orders ADD COLUMN discount_cents bigint NOT NULL DEFAULT 0 CHECK (discount_cents >= 0);
ALTER TABLE orders ADD COLUMN fees_cents bigint NOT NULL DEFAULT 0 CHECK (fees_cents >= 0);
ALTER TABLE orders ADD COLUMN tax_cents bigint NOT NULL DEFAULT 0 CHECK (tax_cents >= 0);
ALTER TABLE orders ADD COLUMN promo_code_id text REFERENCES promo_codes(id);
ALTER TABLE orders ADD COLUMN promo_code text;
UPDATE orders SET subtotal_cents = total_cents;
ALTER TABLE orders ADD CONSTRAINT orders_money_identity
  CHECK (total_cents = subtotal_cents - discount_cents + fees_cents + tax_cents);

CREATE TABLE promo_redemptions (
  promo_code_id text NOT NULL REFERENCES promo_codes(id),
  user_id       text NOT NULL REFERENCES users(id),
  order_id      text NOT NULL UNIQUE REFERENCES orders(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (promo_code_id, user_id)
);

ALTER TABLE order_items ADD COLUMN unit_discount_cents bigint NOT NULL DEFAULT 0 CHECK (unit_discount_cents >= 0);
ALTER TABLE order_items ADD COLUMN unit_fee_cents bigint NOT NULL DEFAULT 0 CHECK (unit_fee_cents >= 0);
ALTER TABLE order_items ADD COLUMN unit_tax_cents bigint NOT NULL DEFAULT 0 CHECK (unit_tax_cents >= 0);
ALTER TABLE order_items ADD COLUMN seats text[];
ALTER TABLE order_items ADD CONSTRAINT order_items_discount_within_price CHECK (unit_discount_cents <= unit_price_cents);

ALTER TABLE tickets ADD COLUMN price_paid_cents bigint NOT NULL DEFAULT 0 CHECK (price_paid_cents >= 0);
ALTER TABLE tickets ADD COLUMN fee_cents bigint NOT NULL DEFAULT 0 CHECK (fee_cents >= 0);
ALTER TABLE tickets ADD COLUMN tax_cents bigint NOT NULL DEFAULT 0 CHECK (tax_cents >= 0);
ALTER TABLE tickets ADD COLUMN refunded_cents bigint NOT NULL DEFAULT 0;
ALTER TABLE tickets ADD COLUMN seat text;
ALTER TABLE tickets ADD COLUMN transfer_count integer NOT NULL DEFAULT 0
  CONSTRAINT tickets_transfer_limit CHECK (transfer_count BETWEEN 0 AND 3);
UPDATE tickets SET price_paid_cents = price_cents;
UPDATE tickets SET refunded_cents = price_cents WHERE status = 'void' AND id IN (SELECT ticket_id FROM refund_tickets);
ALTER TABLE tickets ADD CONSTRAINT tickets_refund_bounded
  CHECK (refunded_cents >= 0 AND (status = 'void' OR refunded_cents = 0)
         AND refunded_cents <= price_paid_cents + fee_cents + tax_cents);
CREATE UNIQUE INDEX tickets_one_live_seat ON tickets(ticket_type_id, lower(seat)) WHERE seat IS NOT NULL AND status <> 'void';

CREATE TABLE seats (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ticket_type_id text NOT NULL REFERENCES ticket_types(id),
  label          text NOT NULL CONSTRAINT seats_label_format CHECK (label ~ '^[A-Za-z0-9-]{1,10}$'),
  status         text NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'held', 'sold')),
  order_id       text REFERENCES orders(id),
  CONSTRAINT seats_taken_by_order CHECK ((status = 'available') = (order_id IS NULL))
);
CREATE UNIQUE INDEX seats_label_unique ON seats(ticket_type_id, lower(label));
CREATE INDEX seats_order ON seats(order_id) WHERE order_id IS NOT NULL;
CREATE INDEX seats_type_order ON seats(ticket_type_id, id);

ALTER TABLE webhook_deliveries DROP CONSTRAINT webhook_deliveries_type_check;
ALTER TABLE webhook_deliveries ADD CONSTRAINT webhook_deliveries_type_check
  CHECK (type IN ('order.paid', 'order.refunded', 'ticket.checked_in', 'waitlist.promoted', 'event.cancelled', 'ticket.transferred'));
