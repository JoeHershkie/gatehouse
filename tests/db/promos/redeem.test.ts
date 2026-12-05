import { after, test } from "node:test";
import assert from "node:assert/strict";
import { buildEvent, buildOrg, buildTicketType, buildUser } from "../../../src/shared/builders.ts";
import { one, withTx, type Queryable } from "../../../src/shared/db.ts";
import { ApiError } from "../../../src/shared/errors.ts";
import { newId } from "../../../src/shared/ids.ts";
import type { EventRow, TicketTypeRow } from "../../../src/shared/serialize.ts";
import { claimRedemption, dueRedemptionOrders, findUsablePromo, INVALID_PROMO_MESSAGE, releaseRedemptions } from "../../../src/modules/promos/redeem.ts";
import { testPool } from "../helpers.ts";

const db = testPool();
after(async () => {
  await db.end();
});

async function world() {
  const owner = await buildUser(db);
  const org = await buildOrg(db, owner);
  const event = await buildEvent(db, org.id);
  const tt = await buildTicketType(db, event.id);
  return { org, event, tt };
}

interface PromoOpts {
  code: string;
  max: number | null;
  types: string[];
  active: boolean;
  startsAt: Date | null;
  endsAt: Date | null;
}

async function promo(event: EventRow, o: Partial<PromoOpts> = {}): Promise<{ id: string; code: string }> {
  const row = await one<{ id: string; code: string }>(
    db,
    `INSERT INTO promo_codes (id, event_id, org_id, code, discount_type, discount_value, max_redemptions, ticket_type_ids, active, starts_at, ends_at)
     VALUES ($1, $2, $3, $4, 'percent', 10, $5, $6::text[], $7, $8, $9) RETURNING id, code`,
    [newId(), event.id, event.org_id, o.code ?? `C-${newId().slice(0, 8).toUpperCase()}`, o.max ?? null, o.types ?? [], o.active ?? true, o.startsAt ?? null, o.endsAt ?? null],
  );
  if (!row) throw new Error("promo insert failed");
  return row;
}

async function order(db2: Queryable, event: EventRow, userId: string, expiresAt = new Date(Date.now() + 600_000)): Promise<string> {
  const id = newId();
  await db2.query(
    "INSERT INTO orders (id, user_id, event_id, org_id, status, total_cents, expires_at) VALUES ($1, $2, $3, $4, 'pending', 0, $5)",
    [id, userId, event.id, event.org_id, expiresAt],
  );
  return id;
}

/** What order creation does with a code: ticket type lock, promo lock, order insert, claim. */
async function redeem(event: EventRow, tt: TicketTypeRow, code: string, userId: string): Promise<string> {
  try {
    await withTx(db, async (tx) => {
      await tx.query("SELECT id FROM ticket_types WHERE id = $1 FOR NO KEY UPDATE", [tt.id]);
      const p = await findUsablePromo(tx, event.id, code, [tt.id]);
      const orderId = await order(tx, event, userId);
      await claimRedemption(tx, p, userId, orderId);
    });
    return "ok";
  } catch (err) {
    if (err instanceof ApiError) return err.code;
    throw err;
  }
}

async function counts(promoId: string): Promise<{ redeemed: number; rows: number }> {
  const row = await one<{ redeemed: number; rows: number }>(
    db,
    "SELECT redeemed, (SELECT count(*)::int FROM promo_redemptions WHERE promo_code_id = $1) AS rows FROM promo_codes WHERE id = $1",
    [promoId],
  );
  return row ?? { redeemed: -1, rows: -1 };
}

async function invalidReason(fn: () => Promise<unknown>): Promise<string> {
  try {
    await fn();
    return "accepted";
  } catch (err) {
    assert.ok(err instanceof ApiError);
    assert.equal(err.code, "invalid_promo_code");
    return err.message;
  }
}

test("findUsablePromo matches ignoring case and returns the discount and the covered types", async () => {
  const w = await world();
  const p = await promo(w.event, { code: "SPRING-10", types: [w.tt.id] });
  const found = await findUsablePromo(db, w.event.id, "spring-10", [w.tt.id, "other"]);
  assert.deepEqual(found, { id: p.id, code: "SPRING-10", discount: { discount_type: "percent", discount_value: 10 }, ticket_type_ids: [w.tt.id] });
});

test("unknown, another event's, inactive, not started, ended, uncovered and impossible codes are all 400 with one message", async () => {
  const w = await world();
  const other = await world();
  const hour = 3_600_000;
  await promo(other.event, { code: "ELSEWHERE" });
  await promo(w.event, { code: "OFFLINE", active: false });
  await promo(w.event, { code: "SOON", startsAt: new Date(Date.now() + hour) });
  await promo(w.event, { code: "OVER", endsAt: new Date(Date.now() - 1) });
  await promo(w.event, { code: "NARROW", types: ["some-other-type"] });
  const usable = await promo(w.event, { code: "WINDOW", startsAt: new Date(Date.now() - hour), endsAt: new Date(Date.now() + hour) });
  const messages = new Set<string>();
  for (const code of ["NOPE", "ELSEWHERE", "offline", "SOON", "OVER", "NARROW", "x", "bad\u0000code", "a".repeat(10_000)]) {
    messages.add(await invalidReason(() => findUsablePromo(db, w.event.id, code, [w.tt.id])));
  }
  assert.deepEqual([...messages], [INVALID_PROMO_MESSAGE]);
  assert.equal((await findUsablePromo(db, w.event.id, "window", [w.tt.id])).id, usable.id);
});

test("30 concurrent claims at a code with max_redemptions 5: exactly 5 redemptions, the rest promo_code_exhausted", async () => {
  const w = await world();
  const p = await promo(w.event, { max: 5 });
  const users = await Promise.all(Array.from({ length: 30 }, () => buildUser(db)));
  const results = await Promise.all(users.map((u) => redeem(w.event, w.tt, p.code.toLowerCase(), u.id)));
  assert.equal(results.filter((r) => r === "ok").length, 5);
  assert.equal(results.filter((r) => r === "promo_code_exhausted").length, 25);
  assert.deepEqual(await counts(p.id), { redeemed: 5, rows: 5 });
});

test("10 concurrent claims by one user: exactly one redemption, the rest promo_code_already_used", async () => {
  const w = await world();
  const p = await promo(w.event);
  const user = await buildUser(db);
  const results = await Promise.all(Array.from({ length: 10 }, () => redeem(w.event, w.tt, p.code, user.id)));
  assert.equal(results.filter((r) => r === "ok").length, 1);
  assert.equal(results.filter((r) => r === "promo_code_already_used").length, 9);
  assert.deepEqual(await counts(p.id), { redeemed: 1, rows: 1 });
});

test("already used wins over exhausted, and a refused claim leaves nothing behind", async () => {
  const w = await world();
  const p = await promo(w.event, { max: 1 });
  const [a, b] = [await buildUser(db), await buildUser(db)];
  assert.equal(await redeem(w.event, w.tt, p.code, a.id), "ok");
  assert.equal(await redeem(w.event, w.tt, p.code, a.id), "promo_code_already_used");
  assert.equal(await redeem(w.event, w.tt, p.code, b.id), "promo_code_exhausted");
  assert.deepEqual(await counts(p.id), { redeemed: 1, rows: 1 });
});

test("releaseRedemptions frees the count and the user's claim once, for every promo of the given orders", async () => {
  const w = await world();
  const p1 = await promo(w.event, { max: 1 });
  const p2 = await promo(w.event, { max: 2 });
  const [a, b] = [await buildUser(db), await buildUser(db)];
  const orders: string[] = [];
  for (const [p, u] of [[p1, a], [p2, a], [p2, b]] as const) {
    await withTx(db, async (tx) => {
      const found = await findUsablePromo(tx, w.event.id, p.code, [w.tt.id]);
      const id = await order(tx, w.event, u.id);
      await claimRedemption(tx, found, u.id, id);
      orders.push(id);
    });
  }
  const untouched = await order(db, w.event, b.id);
  await withTx(db, (tx) => releaseRedemptions(tx, [orders[0] ?? "", orders[2] ?? "", untouched]));
  assert.deepEqual(await counts(p1.id), { redeemed: 0, rows: 0 });
  assert.deepEqual(await counts(p2.id), { redeemed: 1, rows: 1 });
  await withTx(db, (tx) => releaseRedemptions(tx, [orders[0] ?? "", orders[2] ?? ""]));
  assert.deepEqual(await counts(p2.id), { redeemed: 1, rows: 1 });
  await releaseRedemptions(db, []);
  assert.equal(await redeem(w.event, w.tt, p1.code, a.id), "ok");
  assert.equal(await redeem(w.event, w.tt, p2.code, b.id), "ok");
  assert.deepEqual(await counts(p2.id), { redeemed: 2, rows: 2 });
});

test("releases racing claims never push the count past max or below zero", async () => {
  const w = await world();
  const p = await promo(w.event, { max: 3 });
  const holders = await Promise.all(Array.from({ length: 3 }, () => buildUser(db)));
  const held: string[] = [];
  for (const u of holders) {
    await withTx(db, async (tx) => {
      const id = await order(tx, w.event, u.id);
      await claimRedemption(tx, await findUsablePromo(tx, w.event.id, p.code, [w.tt.id]), u.id, id);
      held.push(id);
    });
  }
  const newcomers = await Promise.all(Array.from({ length: 12 }, () => buildUser(db)));
  const releases = held.map((id) => withTx(db, (tx) => releaseRedemptions(tx, [id])));
  const claims = newcomers.map((u) => redeem(w.event, w.tt, p.code, u.id));
  const [, results] = await Promise.all([Promise.all(releases), Promise.all(claims)]);
  const c = await counts(p.id);
  assert.equal(c.redeemed, c.rows);
  assert.ok(c.redeemed <= 3);
  assert.equal(results.filter((r) => r === "ok").length, c.redeemed);
});

test("dueRedemptionOrders lists pending orders past expires_at holding the code, and nothing else", async () => {
  const w = await world();
  const p = await promo(w.event, { code: "DUE-TEST" });
  const [a, b, c] = [await buildUser(db), await buildUser(db), await buildUser(db)];
  const due = await order(db, w.event, a.id, new Date(Date.now() - 1000));
  const live = await order(db, w.event, b.id);
  const paid = await order(db, w.event, c.id, new Date(Date.now() - 1000));
  await db.query("UPDATE orders SET status = 'paid' WHERE id = $1", [paid]);
  const found = await findUsablePromo(db, w.event.id, p.code, [w.tt.id]);
  for (const [u, o] of [[a, due], [b, live], [c, paid]] as const) await claimRedemption(db, found, u.id, o);
  assert.deepEqual(await dueRedemptionOrders(db, w.event.id, "due-test"), [due]);
  assert.deepEqual(await dueRedemptionOrders(db, w.event.id, "x"), []);
  assert.deepEqual(await dueRedemptionOrders(db, w.event.id, "OTHER-CODE"), []);
});
