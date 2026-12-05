import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createPool, many, one, withTx, type Pool } from "../../../src/shared/db.ts";
import { ApiError } from "../../../src/shared/errors.ts";
import { newId, newTicketCode } from "../../../src/shared/ids.ts";
import {
  holdNextSeat,
  holdSeats,
  releaseOrderSeats,
  releaseTicketSeats,
  seatLabelsByType,
  sellOrderSeats,
} from "../../../src/modules/seats/hold.ts";
import { testPool } from "../helpers.ts";
import { lockType, pendingOrder, seatStates, seatedShop, type SeatedShop } from "./fixture.ts";

let db: Pool;
before(() => {
  db = testPool();
});
after(() => db.end());

function isSeatUnavailable(err: unknown): boolean {
  return err instanceof ApiError && err.code === "seat_unavailable";
}

async function hold(s: SeatedShop, labels: string[], status: "held" | "sold" = "held"): Promise<{ orderId: string; labels: string[] }> {
  return withTx(db, async (c) => {
    const orderId = await pendingOrder(c, s);
    await lockType(c, s.tt.id);
    return { orderId, labels: await holdSeats(c, orderId, s.tt.id, labels, status) };
  });
}

async function issueTicket(s: SeatedShop, orderId: string, seat: string): Promise<string> {
  const id = newId();
  await db.query(
    `INSERT INTO tickets (id, order_id, ticket_type_id, event_id, org_id, holder_email, code, price_cents, seat)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 0, $8)`,
    [id, orderId, s.tt.id, s.event.id, s.orgId, s.buyer.email, newTicketCode(), seat],
  );
  return id;
}

test("createSeats keeps the creation order and labels as created; a case-insensitive duplicate is refused", async () => {
  const s = await seatedShop(db, ["B2", "a1", "BAL-3"]);
  assert.deepEqual((await seatStates(db, s.tt.id)).map((r) => [r.label, r.status, r.order_id]), [
    ["B2", "available", null],
    ["a1", "available", null],
    ["BAL-3", "available", null],
  ]);
  await assert.rejects(seatedShop(db, ["A1", "a1"]), (err: unknown) => (err as { constraint?: string }).constraint === "seats_label_unique");
});

test("seatLabelsByType maps requested labels ignoring case to the created label and leaves unknown ones out", async () => {
  const s = await seatedShop(db, ["A1", "bal-3"]);
  const found = await seatLabelsByType(db, s.tt.id, ["a1", "BAL-3", "Z9"]);
  assert.deepEqual([...found.entries()].sort(), [["a1", "A1"], ["bal-3", "bal-3"]]);
  const other = await seatedShop(db, ["A1"]);
  assert.equal((await seatLabelsByType(db, other.tt.id, ["bal-3"])).size, 0);
});

test("holdSeats takes every requested seat, matched ignoring case, returning created labels in request order", async () => {
  const s = await seatedShop(db, ["A1", "A2", "A3"]);
  const { orderId, labels } = await hold(s, ["a3", "A1"]);
  assert.deepEqual(labels, ["A3", "A1"]);
  assert.deepEqual((await seatStates(db, s.tt.id)).map((r) => [r.label, r.status, r.order_id]), [
    ["A1", "held", orderId],
    ["A2", "available", null],
    ["A3", "held", orderId],
  ]);
});

test("holdSeats is all or nothing: one taken seat refuses the whole request and holds nothing", async () => {
  const s = await seatedShop(db, ["A1", "A2", "A3"]);
  const first = await hold(s, ["A2"]);
  await assert.rejects(hold(s, ["A1", "a2", "A3"]), isSeatUnavailable);
  assert.deepEqual((await seatStates(db, s.tt.id)).map((r) => [r.label, r.status, r.order_id]), [
    ["A1", "available", null],
    ["A2", "held", first.orderId],
    ["A3", "available", null],
  ]);
});

test("holdSeats refuses a sold seat and a label of another type", async () => {
  const s = await seatedShop(db, ["A1", "A2"]);
  const other = await seatedShop(db, ["C1"]);
  await hold(s, ["A1"], "sold");
  await assert.rejects(hold(s, ["A1"]), isSeatUnavailable);
  await assert.rejects(hold(s, ["C1"]), isSeatUnavailable);
  assert.equal((await seatStates(db, other.tt.id))[0]?.status, "available");
});

test("sellOrderSeats turns only that order's held seats to sold", async () => {
  const s = await seatedShop(db, ["A1", "A2", "A3"]);
  const mine = await hold(s, ["A1", "A2"]);
  const theirs = await hold(s, ["A3"]);
  await sellOrderSeats(db, mine.orderId);
  assert.deepEqual((await seatStates(db, s.tt.id)).map((r) => [r.label, r.status, r.order_id]), [
    ["A1", "sold", mine.orderId],
    ["A2", "sold", mine.orderId],
    ["A3", "held", theirs.orderId],
  ]);
});

test("releaseOrderSeats frees held seats of the dead orders and never a sold seat", async () => {
  const s = await seatedShop(db, ["A1", "A2", "A3"]);
  const dead = await hold(s, ["A1", "A2"]);
  const paid = await hold(s, ["A3"], "sold");
  await releaseOrderSeats(db, [dead.orderId, paid.orderId]);
  await releaseOrderSeats(db, []);
  assert.deepEqual((await seatStates(db, s.tt.id)).map((r) => [r.label, r.status, r.order_id]), [
    ["A1", "available", null],
    ["A2", "available", null],
    ["A3", "sold", paid.orderId],
  ]);
  const again = await hold(s, ["a1", "A2"]);
  assert.deepEqual(again.labels, ["A1", "A2"]);
});

test("releaseTicketSeats frees the tickets' seats, and a repeated call never frees a seat bought since", async () => {
  const s = await seatedShop(db, ["A1", "A2"]);
  const first = await hold(s, ["A1", "A2"], "sold");
  const t1 = await issueTicket(s, first.orderId, "A1");
  await issueTicket(s, first.orderId, "A2");
  await db.query("UPDATE tickets SET status = 'void' WHERE id = $1", [t1]);
  await releaseTicketSeats(db, [t1]);
  await releaseTicketSeats(db, []);
  assert.deepEqual((await seatStates(db, s.tt.id)).map((r) => [r.label, r.status]), [
    ["A1", "available"],
    ["A2", "sold"],
  ]);
  const second = await hold(s, ["a1"], "sold");
  await issueTicket(s, second.orderId, "A1");
  await releaseTicketSeats(db, [t1]);
  assert.deepEqual(await seatStates(db, s.tt.id), [
    { label: "A1", status: "sold", order_id: second.orderId },
    { label: "A2", status: "sold", order_id: first.orderId },
  ]);
});

test("holdNextSeat takes the first available seat in creation order, or null when none is left", async () => {
  const s = await seatedShop(db, ["Z9", "A1", "M5"]);
  await hold(s, ["Z9"]);
  const next = await withTx(db, async (c) => {
    const orderId = await pendingOrder(c, s);
    await lockType(c, s.tt.id);
    return { orderId, label: await holdNextSeat(c, orderId, s.tt.id, "held") };
  });
  assert.equal(next.label, "A1");
  const sold = await withTx(db, async (c) => holdNextSeat(c, await pendingOrder(c, s), s.tt.id, "sold"));
  assert.equal(sold, "M5");
  assert.equal(await withTx(db, async (c) => holdNextSeat(c, await pendingOrder(c, s), s.tt.id, "held")), null);
  assert.deepEqual((await seatStates(db, s.tt.id)).map((r) => r.status), ["held", "held", "sold"]);
});

test("holdNextSeat waits for a seat locked by a hold that rolls back instead of skipping it", async () => {
  const s = await seatedShop(db, ["A1", "A2"]);
  await hold(s, ["A2"], "sold");
  const loser = await db.connect();
  try {
    await loser.query("BEGIN");
    await holdSeats(loser, await pendingOrder(loser, s), s.tt.id, ["A1"], "held");
    const taker = withTx(db, async (c) => holdNextSeat(c, await pendingOrder(c, s), s.tt.id, "held"));
    await new Promise((resolve) => setTimeout(resolve, 200));
    await loser.query("ROLLBACK");
    assert.equal(await taker, "A1");
  } finally {
    loser.release();
  }
});

async function race(s: SeatedShop, requests: string[][], lockTypeRow: boolean, pool: Pool) {
  const outcomes = await Promise.allSettled(
    requests.map((labels) =>
      withTx(pool, async (c) => {
        const orderId = await pendingOrder(c, s);
        if (lockTypeRow) await lockType(c, s.tt.id);
        return { orderId, labels: await holdSeats(c, orderId, s.tt.id, labels, "held") };
      }),
    ),
  );
  for (const o of outcomes) if (o.status === "rejected") assert.ok(isSeatUnavailable(o.reason), `unexpected error: ${String(o.reason)}`);
  const won = outcomes.flatMap((o) => (o.status === "fulfilled" ? [o.value] : []));
  const seats = await seatStates(pool, s.tt.id);
  const claimed = won.flatMap((w) => w.labels);
  assert.equal(new Set(claimed).size, claimed.length, "a seat went to two orders");
  for (const w of won) for (const l of w.labels) assert.equal(seats.find((x) => x.label === l)?.order_id, w.orderId);
  assert.equal(seats.filter((x) => x.status === "held").length, claimed.length, "a losing request left a seat held");
  const committed = await one<{ n: number }>(pool, "SELECT count(*)::int AS n FROM orders WHERE event_id = $1", [s.event.id]);
  assert.equal(committed?.n, won.length);
  return won.length;
}

function overlapping(labels: string[], n: number): string[][] {
  return Array.from({ length: n }, (_, i) => {
    const size = 1 + (i % 4);
    const picked = Array.from({ length: size }, (_, k) => labels[(i * 3 + k * 5) % labels.length] ?? "A1");
    const unique = [...new Set(picked)];
    return i % 2 === 0 ? unique.reverse().map((l) => l.toLowerCase()) : unique;
  });
}

test("20 concurrent holds over overlapping seats sell each seat at most once, and every loser gets seat_unavailable", async () => {
  const pool = createPool(process.env.DATABASE_URL ?? "");
  try {
    const labels = Array.from({ length: 12 }, (_, i) => `R${i + 1}`);
    for (const lockTypeRow of [true, false]) {
      for (let round = 0; round < 5; round++) {
        const s = await seatedShop(db, labels);
        const winners = await race(s, overlapping(labels, 20), lockTypeRow, pool);
        assert.ok(winners >= 1);
      }
    }
  } finally {
    await pool.end();
  }
});

test("every request for one contested seat: exactly one wins", async () => {
  const pool = createPool(process.env.DATABASE_URL ?? "");
  try {
    const s = await seatedShop(db, ["A1", "A2"]);
    const winners = await race(s, Array.from({ length: 20 }, (_, i) => (i % 2 ? ["A1", "A2"] : ["a2", "a1"])), false, pool);
    assert.equal(winners, 1);
    const rows = await many<{ n: number }>(pool, "SELECT count(*)::int AS n FROM seats WHERE ticket_type_id = $1 AND status = 'held'", [s.tt.id]);
    assert.equal(rows[0]?.n, 2);
  } finally {
    await pool.end();
  }
});
