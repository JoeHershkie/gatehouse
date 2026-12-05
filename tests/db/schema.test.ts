import { after, test } from "node:test";
import assert from "node:assert/strict";
import { buildEvent, buildOrg, buildTicketType, buildUser } from "../../src/shared/builders.ts";
import { pgConstraint } from "../../src/shared/db.ts";
import { testPool } from "./helpers.ts";

const db = testPool();
after(() => db.end());

test("the ticket type row refuses to hold or issue more than its quantity", async () => {
  const owner = await buildUser(db);
  const org = await buildOrg(db, owner);
  const event = await buildEvent(db, org.id);
  const tt = await buildTicketType(db, event.id, { quantity: 2 });
  await db.query("UPDATE ticket_types SET reserved = reserved + 2 WHERE id = $1", [tt.id]);
  await assert.rejects(
    db.query("UPDATE ticket_types SET issued = issued + 1 WHERE id = $1", [tt.id]),
    (e) => pgConstraint(e) === "ticket_types_no_oversell",
  );
});

test("ledger entries cannot be updated or deleted, and an order has one payment entry", async () => {
  const owner = await buildUser(db);
  const org = await buildOrg(db, owner);
  const event = await buildEvent(db, org.id);
  const order = await db.query<{ id: string }>(
    "INSERT INTO orders (id, user_id, event_id, org_id, status, total_cents, subtotal_cents) VALUES (gen_random_uuid()::text, $1, $2, $3, 'paid', 100, 100) RETURNING id",
    [owner.id, event.id, org.id],
  );
  const orderId = order.rows[0]?.id;
  const insert = "INSERT INTO ledger_entries (id, org_id, order_id, type, amount_cents) VALUES (gen_random_uuid()::text, $1, $2, 'payment', 100)";
  await db.query(insert, [org.id, orderId]);
  await assert.rejects(db.query("UPDATE ledger_entries SET amount_cents = 1 WHERE order_id = $1", [orderId]));
  await assert.rejects(db.query("DELETE FROM ledger_entries WHERE order_id = $1", [orderId]));
  await assert.rejects(db.query(insert, [org.id, orderId]), (e) => pgConstraint(e) === "ledger_one_payment_per_order");
});

test("every listed table stamps created_at when the row is inserted, so seq order is created_at order", async () => {
  const rows = await db.query<{ table_name: string; column_default: string | null }>(
    `SELECT c.table_name, c.column_default FROM information_schema.columns c
      WHERE c.table_schema = current_schema() AND c.column_name = 'created_at'
        AND EXISTS (SELECT 1 FROM information_schema.columns s
                     WHERE s.table_schema = c.table_schema AND s.table_name = c.table_name AND s.column_name = 'seq')`,
  );
  assert.ok(rows.rows.length > 10);
  const wrong = rows.rows.filter((r) => r.column_default !== "clock_timestamp()").map((r) => `${r.table_name}: ${r.column_default}`);
  assert.deepEqual(wrong, []);
});

test("a row inserted by a transaction that started earlier but inserts later sorts after, by seq and by created_at", async () => {
  const slow = await db.connect();
  try {
    await slow.query("BEGIN");
    await slow.query("SELECT now()");
    await slow.query("SELECT pg_sleep(0.05)");
    const fast = await buildUser(db);
    await slow.query("SELECT pg_sleep(0.05)");
    const late = await slow.query<{ id: string }>(
      "INSERT INTO users (id, email, name, password_hash) VALUES (gen_random_uuid()::text, gen_random_uuid()::text || '@example.com', 'late', 'x') RETURNING id",
    );
    await slow.query("COMMIT");
    const order = await db.query<{ id: string }>("SELECT id FROM users WHERE id = ANY($1::text[]) ORDER BY seq", [[fast.id, late.rows[0]?.id]]);
    const byTime = await db.query<{ id: string }>("SELECT id FROM users WHERE id = ANY($1::text[]) ORDER BY created_at, seq", [[fast.id, late.rows[0]?.id]]);
    assert.deepEqual(order.rows.map((r) => r.id), [fast.id, late.rows[0]?.id]);
    assert.deepEqual(byTime.rows.map((r) => r.id), order.rows.map((r) => r.id));
  } finally {
    slow.release();
  }
});
