import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";
import { buildApp, loadModules } from "../../../src/app.ts";
import { issueToken } from "../../../src/shared/auth.ts";
import { buildEvent, buildOrg, buildTicketType, buildUser } from "../../../src/shared/builders.ts";
import { loadConfig } from "../../../src/shared/config.ts";
import { one, withTx } from "../../../src/shared/db.ts";
import { newId } from "../../../src/shared/ids.ts";
import { setCursorKey } from "../../../src/shared/pagination.ts";
import type { EventRow, TicketTypeRow } from "../../../src/shared/serialize.ts";
import { sweepExpiredOnce } from "../../../src/modules/orders/expiry.ts";
import { claimRedemption, findUsablePromo } from "../../../src/modules/promos/redeem.ts";
import { testPool } from "../helpers.ts";

const db = testPool();
const config = { ...loadConfig(), logLevel: "silent" };
let app: FastifyInstance;

before(async () => {
  const key = await one<{ value: string }>(db, "SELECT value FROM app_config WHERE key = 'cursor_key'");
  setCursorKey(key?.value ?? "");
  app = await buildApp({ db, config }, await loadModules());
});
after(async () => {
  await app.close();
  await db.end();
});

async function world() {
  const owner = await buildUser(db);
  const org = await buildOrg(db, owner);
  const event = await buildEvent(db, org.id);
  const tt = await buildTicketType(db, event.id, { quantity: 10 });
  const promo = await one<{ id: string; code: string }>(
    db,
    `INSERT INTO promo_codes (id, event_id, org_id, code, discount_type, discount_value, max_redemptions)
     VALUES ($1, $2, $3, $4, 'percent', 10, 1) RETURNING id, code`,
    [newId(), event.id, org.id, `R-${newId().slice(0, 8).toUpperCase()}`],
  );
  if (!promo) throw new Error("promo insert failed");
  return { event, tt, promo };
}

/** A pending one-ticket order holding the code, written the way order creation leaves it. */
async function heldOrder(event: EventRow, tt: TicketTypeRow, code: string, userId: string, expiresAt: Date): Promise<string> {
  return withTx(db, async (tx) => {
    await tx.query("SELECT id FROM ticket_types WHERE id = $1 FOR NO KEY UPDATE", [tt.id]);
    const promo = await findUsablePromo(tx, event.id, code, [tt.id]);
    const id = newId();
    await tx.query(
      `INSERT INTO orders (id, user_id, event_id, org_id, status, total_cents, subtotal_cents, expires_at, promo_code_id, promo_code)
       VALUES ($1, $2, $3, $4, 'pending', $5, $5, $6, $7, $8)`,
      [id, userId, event.id, event.org_id, tt.price_cents, expiresAt, promo.id, promo.code],
    );
    await tx.query("INSERT INTO order_items (order_id, ticket_type_id, quantity, unit_price_cents) VALUES ($1, $2, 1, $3)", [id, tt.id, tt.price_cents]);
    await tx.query("UPDATE ticket_types SET reserved = reserved + 1 WHERE id = $1", [tt.id]);
    await claimRedemption(tx, promo, userId, id);
    return id;
  });
}

async function redemptions(promoId: string): Promise<{ redeemed: number; rows: number }> {
  const row = await one<{ redeemed: number; rows: number }>(
    db,
    "SELECT redeemed, (SELECT count(*)::int FROM promo_redemptions WHERE promo_code_id = $1) AS rows FROM promo_codes WHERE id = $1",
    [promoId],
  );
  return row ?? { redeemed: -1, rows: -1 };
}

test("a buyer cancelling a pending order releases its redemption, and the buyer can use the code again", async () => {
  const w = await world();
  const buyer = await buildUser(db);
  const orderId = await heldOrder(w.event, w.tt, w.promo.code, buyer.id, new Date(Date.now() + 600_000));
  assert.deepEqual(await redemptions(w.promo.id), { redeemed: 1, rows: 1 });
  const res = await app.inject({ method: "POST", url: `/api/orders/${orderId}/cancel`, headers: { authorization: `Bearer ${await issueToken(db, buyer.id)}` } });
  assert.equal(res.statusCode, 200, res.body);
  assert.deepEqual(await redemptions(w.promo.id), { redeemed: 0, rows: 0 });
  await heldOrder(w.event, w.tt, w.promo.code.toLowerCase(), buyer.id, new Date(Date.now() + 600_000));
  assert.deepEqual(await redemptions(w.promo.id), { redeemed: 1, rows: 1 });
});

test("an expired pending order releases its redemption when it is swept", async () => {
  const w = await world();
  const buyer = await buildUser(db);
  await heldOrder(w.event, w.tt, w.promo.code, buyer.id, new Date(Date.now() - 1000));
  assert.deepEqual(await redemptions(w.promo.id), { redeemed: 1, rows: 1 });
  await sweepExpiredOnce(db, config.orderHoldSeconds);
  assert.deepEqual(await redemptions(w.promo.id), { redeemed: 0, rows: 0 });
});
