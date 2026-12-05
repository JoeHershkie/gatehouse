-- Gatehouse schema. IDs are random text (opaque, unguessable). Every listed table has a seq identity
-- column: lists are ordered by seq (oldest first) and cursors carry the last seq seen.

CREATE TABLE app_config (
  key   text PRIMARY KEY,
  value text NOT NULL
);
-- Generated at first boot, never committed: signs pagination cursors.
INSERT INTO app_config (key, value)
VALUES ('cursor_key', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''));

CREATE TABLE users (
  id            text PRIMARY KEY,
  seq           bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  email         text NOT NULL,
  email_lower   text GENERATED ALWAYS AS (lower(email)) STORED UNIQUE,
  name          text NOT NULL,
  password_hash text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  user_id    text NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE login_failures (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email_lower text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX login_failures_email_time ON login_failures(email_lower, created_at);

CREATE TABLE orgs (
  id         text PRIMARY KEY,
  seq        bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  name       text NOT NULL,
  slug       text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9-]{3,40}$'),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE memberships (
  org_id     text NOT NULL REFERENCES orgs(id),
  user_id    text NOT NULL REFERENCES users(id),
  seq        bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  role       text NOT NULL CHECK (role IN ('owner', 'staff')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, user_id)
);
CREATE INDEX memberships_user ON memberships(user_id, seq);

CREATE TABLE events (
  id                 text PRIMARY KEY,
  seq                bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  org_id             text NOT NULL REFERENCES orgs(id),
  title              text NOT NULL,
  description        text NOT NULL DEFAULT '',
  timezone           text NOT NULL,
  starts_at_local    text NOT NULL,
  ends_at_local      text NOT NULL,
  starts_at          timestamptz NOT NULL,
  ends_at            timestamptz NOT NULL,
  status             text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'cancelled')),
  cover_content_type text CHECK (cover_content_type IN ('image/png', 'image/jpeg')),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);
CREATE INDEX events_org ON events(org_id, seq);
CREATE INDEX events_published ON events(seq) WHERE status = 'published';

CREATE TABLE event_covers (
  event_id     text PRIMARY KEY REFERENCES events(id),
  content_type text NOT NULL CHECK (content_type IN ('image/png', 'image/jpeg')),
  bytes        bytea NOT NULL,
  updated_at   timestamptz NOT NULL DEFAULT now()
);

-- Inventory counters live on the ticket type row and are changed only while that row is locked
-- (SELECT ... FOR NO KEY UPDATE). reserved = units held by pending orders; issued = tickets not void.
-- remaining = quantity - reserved - issued. The CHECK makes overselling impossible even if a code path
-- forgets the lock: the second writer fails instead of overselling.
CREATE TABLE ticket_types (
  id            text PRIMARY KEY,
  seq           bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  event_id      text NOT NULL REFERENCES events(id),
  name          text NOT NULL,
  price_cents   bigint NOT NULL CHECK (price_cents BETWEEN 0 AND 100000000),
  quantity      integer NOT NULL CHECK (quantity BETWEEN 1 AND 1000000),
  max_per_order integer NOT NULL DEFAULT 10 CHECK (max_per_order BETWEEN 1 AND 1000),
  sales_start   timestamptz,
  sales_end     timestamptz,
  reserved      integer NOT NULL DEFAULT 0,
  issued        integer NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ticket_types_no_oversell CHECK (reserved >= 0 AND issued >= 0 AND reserved + issued <= quantity)
);
CREATE INDEX ticket_types_event ON ticket_types(event_id, seq);

CREATE TABLE orders (
  id              text PRIMARY KEY,
  seq             bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  user_id         text NOT NULL REFERENCES users(id),
  event_id        text NOT NULL REFERENCES events(id),
  org_id          text NOT NULL REFERENCES orgs(id),
  status          text NOT NULL CHECK (status IN ('pending', 'paid', 'cancelled', 'expired', 'partially_refunded', 'refunded')),
  total_cents     bigint NOT NULL CHECK (total_cents >= 0),
  expires_at      timestamptz,
  card_last4      text CHECK (card_last4 ~ '^[0-9]{4}$'),
  source          text NOT NULL DEFAULT 'purchase' CHECK (source IN ('purchase', 'waitlist')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  paid_at         timestamptz
);
CREATE INDEX orders_user ON orders(user_id, seq);
CREATE INDEX orders_org ON orders(org_id, seq);
CREATE INDEX orders_event ON orders(event_id, seq);
CREATE INDEX orders_pending_expiry ON orders(expires_at) WHERE status = 'pending';

CREATE TABLE order_items (
  order_id         text NOT NULL REFERENCES orders(id),
  ticket_type_id   text NOT NULL REFERENCES ticket_types(id),
  quantity         integer NOT NULL CHECK (quantity >= 1),
  unit_price_cents bigint NOT NULL CHECK (unit_price_cents >= 0),
  PRIMARY KEY (order_id, ticket_type_id)
);

-- Idempotency for order creation and refunds, per user and scope. The row is inserted in the same
-- transaction as the work, so a failed request rolls back and does not use up its key, and a concurrent
-- request with the same key blocks on the primary key until the first commits.
CREATE TABLE idempotency_keys (
  user_id         text NOT NULL REFERENCES users(id),
  scope           text NOT NULL CHECK (scope IN ('order', 'refund')),
  key             text NOT NULL,
  request_hash    text NOT NULL,
  response_status integer NOT NULL,
  response_body   jsonb NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, scope, key)
);

CREATE TABLE tickets (
  id             text PRIMARY KEY,
  seq            bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  order_id       text REFERENCES orders(id),
  ticket_type_id text NOT NULL REFERENCES ticket_types(id),
  event_id       text NOT NULL REFERENCES events(id),
  org_id         text NOT NULL REFERENCES orgs(id),
  holder_email   text NOT NULL,
  holder_name    text NOT NULL DEFAULT '',
  code           text NOT NULL UNIQUE,
  status         text NOT NULL DEFAULT 'valid' CHECK (status IN ('valid', 'void', 'checked_in')),
  price_cents    bigint NOT NULL CHECK (price_cents >= 0),
  checked_in_at  timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'checked_in') = (checked_in_at IS NOT NULL) OR status = 'void')
);
CREATE INDEX tickets_event ON tickets(event_id, seq);
CREATE INDEX tickets_order ON tickets(order_id);
CREATE INDEX tickets_holder ON tickets(lower(holder_email), seq);

CREATE TABLE waitlist_entries (
  ticket_type_id text NOT NULL REFERENCES ticket_types(id),
  user_id        text NOT NULL REFERENCES users(id),
  seq            bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (ticket_type_id, user_id)
);
CREATE INDEX waitlist_line ON waitlist_entries(ticket_type_id, seq);

CREATE TABLE refunds (
  id           text PRIMARY KEY,
  seq          bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  org_id       text NOT NULL REFERENCES orgs(id),
  order_id     text NOT NULL REFERENCES orders(id),
  amount_cents bigint NOT NULL CHECK (amount_cents >= 0),
  reason       text NOT NULL DEFAULT 'refund' CHECK (reason IN ('refund', 'event_cancelled')),
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE refund_tickets (
  ticket_id text PRIMARY KEY REFERENCES tickets(id),
  refund_id text NOT NULL REFERENCES refunds(id)
);

CREATE TABLE ledger_entries (
  id           text PRIMARY KEY,
  seq          bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  org_id       text NOT NULL REFERENCES orgs(id),
  order_id     text NOT NULL REFERENCES orders(id),
  type         text NOT NULL CHECK (type IN ('payment', 'refund')),
  amount_cents bigint NOT NULL CHECK (amount_cents >= 0),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ledger_org ON ledger_entries(org_id, seq);
-- A paid order has exactly one payment entry: paying twice can never charge twice.
CREATE UNIQUE INDEX ledger_one_payment_per_order ON ledger_entries(order_id) WHERE type = 'payment';

CREATE FUNCTION ledger_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'ledger_entries is append-only';
END $$;
CREATE TRIGGER ledger_no_update BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION ledger_append_only();
CREATE TRIGGER ledger_no_truncate BEFORE TRUNCATE ON ledger_entries
  FOR EACH STATEMENT EXECUTE FUNCTION ledger_append_only();

CREATE TABLE webhooks (
  id          text PRIMARY KEY,
  seq         bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  org_id      text NOT NULL REFERENCES orgs(id),
  url         text NOT NULL,
  event_types text[] NOT NULL,
  secret      text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX webhooks_org ON webhooks(org_id, seq);

-- Outbox: one row per logical delivery (one triggering action x one subscribed webhook), written in the
-- same transaction as the action, so each action produces exactly one delivery, across restarts too.
-- event_id is the payload "id": one per triggering action, the same on every retry.
CREATE TABLE webhook_deliveries (
  id              text PRIMARY KEY,
  seq             bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  event_id        text NOT NULL,
  webhook_id      text NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
  org_id          text NOT NULL REFERENCES orgs(id),
  type            text NOT NULL CHECK (type IN ('order.paid', 'order.refunded', 'ticket.checked_in', 'waitlist.promoted', 'event.cancelled')),
  payload         jsonb NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  state           text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'delivered', 'failed')),
  attempts        integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  locked_until    timestamptz,
  UNIQUE (webhook_id, event_id)
);
CREATE INDEX webhook_deliveries_due ON webhook_deliveries(next_attempt_at) WHERE state = 'pending';

CREATE TABLE webhook_attempts (
  id          text PRIMARY KEY,
  seq         bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  delivery_id text NOT NULL REFERENCES webhook_deliveries(id) ON DELETE CASCADE,
  webhook_id  text NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
  attempt     integer NOT NULL,
  status_code integer,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX webhook_attempts_webhook ON webhook_attempts(webhook_id, seq);
