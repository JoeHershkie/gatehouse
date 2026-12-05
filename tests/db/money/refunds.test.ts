import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";
import { many, one } from "../../../src/shared/db.ts";
import { issueToken } from "../../../src/shared/auth.ts";
import { buildUser } from "../../../src/shared/builders.ts";
import { testPool } from "../helpers.ts";
import { bearer, buyAndPay, buildPaidOrder, buildPendingOrder, buildWorld, counters, outbox, startApp, subscribeAll, type World } from "./fixtures.ts";

const db = testPool();
let app: FastifyInstance;
before(async () => {
  app = await startApp(db);
});
after(async () => {
  await app.close();
  await db.end();
});

interface RefundResponse {
  refund: { id: string; order_id: string; amount_cents: number; ticket_ids: string[]; created_at: string };
  order: { id: string; status: string; total_cents: number; items: unknown[] };
}

let keySeq = 0;
const freshKey = () => `refund-key-${Date.now()}-${++keySeq}`;

function refund(w: World, orderId: string, ticketIds: unknown, o: { token?: string; key?: string | null; orgId?: string } = {}) {
  const headers: Record<string, string> = bearer(o.token ?? w.ownerToken);
  if (o.key !== null) headers["idempotency-key"] = o.key ?? freshKey();
  return app.inject({
    method: "POST",
    url: `/api/orgs/${o.orgId ?? w.org.id}/orders/${orderId}/refunds`,
    headers,
    payload: { ticket_ids: ticketIds },
  });
}

const errorCode = (res: { json: () => unknown }) => (res.json() as { error: { code: string } }).error.code;

test("a partial refund voids the tickets, releases inventory, writes one refund entry and fires order.refunded", async () => {
  const w = await buildWorld(db);
  await subscribeAll(db, w.org.id);
  const order = await buildPaidOrder(db, w, 3);
  const [t1, t2, t3] = order.ticketIds;

  const res = await refund(w, order.id, [t1, t2]);
  assert.equal(res.statusCode, 201);
  const body = res.json<RefundResponse>();
  assert.equal(body.refund.order_id, order.id);
  assert.equal(body.refund.amount_cents, 5000);
  assert.deepEqual(body.refund.ticket_ids, [t1, t2]);
  assert.match(body.refund.created_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.equal(body.order.status, "partially_refunded");
  assert.equal(body.order.total_cents, 7500);
  assert.equal(body.order.items.length, 1);

  const statuses = await many<{ id: string; status: string }>(db, "SELECT id, status FROM tickets WHERE order_id = $1", [order.id]);
  assert.deepEqual(Object.fromEntries(statuses.map((t) => [t.id, t.status])), { [t1 ?? ""]: "void", [t2 ?? ""]: "void", [t3 ?? ""]: "valid" });
  assert.deepEqual(await counters(db, w.tt.id), { reserved: 0, issued: 1 });

  const entries = await many<{ type: string; amount_cents: number }>(db, "SELECT type, amount_cents FROM ledger_entries WHERE order_id = $1 ORDER BY seq", [order.id]);
  assert.deepEqual(entries, [
    { type: "payment", amount_cents: 7500 },
    { type: "refund", amount_cents: 5000 },
  ]);
  const events = await outbox(db, w.org.id);
  assert.deepEqual(events.map((e) => e.type), ["order.refunded"]);
  assert.deepEqual(events[0]?.payload.data, { order: body.order });

  const rest = await refund(w, order.id, [t3]);
  assert.equal(rest.statusCode, 201);
  assert.equal(rest.json<RefundResponse>().order.status, "refunded");
  assert.equal(rest.json<RefundResponse>().refund.amount_cents, 2500);
  assert.deepEqual(await counters(db, w.tt.id), { reserved: 0, issued: 0 });
});

test("access: a non-member, and anyone naming an order outside the org, get 404 before 403; staff on an order of the org get 403; all before the body is read", async () => {
  const w = await buildWorld(db);
  const other = await buildWorld(db);
  const order = await buildPaidOrder(db, w, 1);
  const otherOrder = await buildPaidOrder(db, other, 1);

  const outsider = await refund(w, order.id, "not-a-list", { token: w.outsiderToken, key: null });
  assert.equal(outsider.statusCode, 404);
  assert.equal(errorCode(outsider), "not_found");
  const crossOrg = await refund(w, otherOrder.id, otherOrder.ticketIds);
  assert.equal(crossOrg.statusCode, 404);
  for (const orderId of ["no-such-order", otherOrder.id]) {
    const missing = await refund(w, orderId, "not-a-list", { token: w.staffToken, key: null });
    assert.equal(missing.statusCode, 404, orderId);
    assert.equal(errorCode(missing), "not_found");
  }
  const staff = await refund(w, order.id, "not-a-list", { token: w.staffToken, key: null });
  assert.equal(staff.statusCode, 403);
  assert.equal(errorCode(staff), "forbidden");
  const anonymous = await app.inject({ method: "POST", url: `/api/orgs/${w.org.id}/orders/${order.id}/refunds`, payload: { ticket_ids: [] } });
  assert.equal(anonymous.statusCode, 401);
});

test("validation: bad body, missing or malformed key, empty list and a ticket of another order are 400", async () => {
  const w = await buildWorld(db);
  const order = await buildPaidOrder(db, w, 2);
  const otherOrder = await buildPaidOrder(db, w, 1);

  for (const bad of ["x", [1], null, { ids: [] }]) {
    const res = await refund(w, order.id, bad);
    assert.equal(res.statusCode, 400, JSON.stringify(bad));
    assert.equal(errorCode(res), "validation_error");
  }
  assert.equal((await refund(w, order.id, order.ticketIds, { key: null })).statusCode, 400);
  assert.equal((await refund(w, order.id, order.ticketIds, { key: "x".repeat(256) })).statusCode, 400);
  assert.equal((await refund(w, order.id, [])).statusCode, 400);
  const foreign = await refund(w, order.id, [order.ticketIds[0], otherOrder.ticketIds[0]]);
  assert.equal(foreign.statusCode, 400);
  assert.equal(errorCode(foreign), "validation_error");
  const unknown = await refund(w, order.id, ["00000000-0000-0000-0000-000000000000"]);
  assert.equal(unknown.statusCode, 400);
  const bodyText = await app.inject({
    method: "POST",
    url: `/api/orgs/${w.org.id}/orders/${order.id}/refunds`,
    headers: { ...bearer(w.ownerToken), "idempotency-key": freshKey(), "content-type": "application/json" },
    payload: "{not json",
  });
  assert.equal(bodyText.statusCode, 400);

  const untouched = await many(db, "SELECT 1 FROM tickets WHERE order_id = $1 AND status = 'valid'", [order.id]);
  assert.equal(untouched.length, 2);
});

test("state: a pending order is invalid_order_state; void is already_refunded; checked in is ticket_checked_in; nothing changes on failure", async () => {
  const w = await buildWorld(db);
  const pending = await buildPendingOrder(db, w, 1);
  const pendingRes = await refund(w, pending, ["anything"]);
  assert.equal(pendingRes.statusCode, 409);
  assert.equal(errorCode(pendingRes), "invalid_order_state");
  const emptyOnPending = await refund(w, pending, []);
  assert.equal(emptyOnPending.statusCode, 400, "T4: an empty list is a body error, before the state check");
  assert.equal(errorCode(emptyOnPending), "validation_error");

  const order = await buildPaidOrder(db, w, 3);
  const [t1, t2, t3] = order.ticketIds;
  assert.equal((await refund(w, order.id, [t1])).statusCode, 201);
  await db.query("UPDATE tickets SET status = 'checked_in', checked_in_at = now() WHERE id = $1", [t2]);

  const again = await refund(w, order.id, [t3, t1]);
  assert.equal(again.statusCode, 409);
  assert.equal(errorCode(again), "already_refunded");
  const checkedIn = await refund(w, order.id, [t3, t2]);
  assert.equal(checkedIn.statusCode, 409);
  assert.equal(errorCode(checkedIn), "ticket_checked_in");

  const t3row = await many<{ status: string }>(db, "SELECT status FROM tickets WHERE id = $1", [t3]);
  assert.equal(t3row[0]?.status, "valid");
  const refunds = await many(db, "SELECT 1 FROM ledger_entries WHERE order_id = $1 AND type = 'refund'", [order.id]);
  assert.equal(refunds.length, 1);
  assert.deepEqual(await counters(db, w.tt.id), { reserved: 1, issued: 2 });

  const single = await buildPaidOrder(db, w, 1);
  assert.equal((await refund(w, single.id, single.ticketIds)).statusCode, 201);
  const twice = await refund(w, single.id, single.ticketIds);
  assert.equal(twice.statusCode, 409);
  assert.equal(errorCode(twice), "invalid_order_state");
});

test("C-378: a refunded order is invalid_order_state whatever tickets the body names, after schema and key checks", async () => {
  const w = await buildWorld(db);
  const order = await buildPaidOrder(db, w, 2);
  const other = await buildPaidOrder(db, w, 1);
  assert.equal((await refund(w, order.id, order.ticketIds)).statusCode, 201);

  for (const ids of [order.ticketIds, [order.ticketIds[0]], other.ticketIds, ["not-a-ticket"]]) {
    const res = await refund(w, order.id, ids);
    assert.equal(res.statusCode, 409, JSON.stringify(ids));
    assert.equal(errorCode(res), "invalid_order_state");
  }
  assert.equal((await refund(w, order.id, "not-a-list")).statusCode, 400);
  assert.equal((await refund(w, order.id, [])).statusCode, 400);
  assert.equal((await refund(w, order.id, order.ticketIds, { key: null })).statusCode, 400);
  const entries = await many(db, "SELECT 1 FROM ledger_entries WHERE type = 'refund' AND order_id = ANY($1::text[])", [[order.id, other.id]]);
  assert.equal(entries.length, 1);
});

test("idempotency: a replay returns the first response, a different body conflicts, a failure leaves the key unused", async () => {
  const w = await buildWorld(db);
  const order = await buildPaidOrder(db, w, 3);
  const [t1, t2, t3] = order.ticketIds;
  const key = freshKey();

  const first = await refund(w, order.id, [t1, t2], { key });
  assert.equal(first.statusCode, 201);
  const replay = await refund(w, order.id, [t2, t1], { key });
  assert.equal(replay.statusCode, 201);
  assert.deepEqual(replay.json(), first.json());
  const conflict = await refund(w, order.id, [t3], { key });
  assert.equal(conflict.statusCode, 409);
  assert.equal(errorCode(conflict), "idempotency_conflict");
  const entries = await many(db, "SELECT 1 FROM ledger_entries WHERE order_id = $1 AND type = 'refund'", [order.id]);
  assert.equal(entries.length, 1);

  const failingKey = freshKey();
  await db.query("UPDATE tickets SET status = 'checked_in', checked_in_at = now() WHERE id = $1", [t3]);
  assert.equal((await refund(w, order.id, [t3], { key: failingKey })).statusCode, 409);
  await db.query("UPDATE tickets SET status = 'valid', checked_in_at = NULL WHERE id = $1", [t3]);
  const retried = await refund(w, order.id, [t3], { key: failingKey });
  assert.equal(retried.statusCode, 201);
  assert.equal(retried.json<RefundResponse>().order.status, "refunded");

  const afterFull = await refund(w, order.id, [t1, t2], { key });
  assert.equal(afterFull.statusCode, 201);
  assert.deepEqual(afterFull.json(), first.json());
  const lastReplay = await refund(w, order.id, [t3], { key: failingKey });
  assert.equal(lastReplay.statusCode, 201);
  assert.deepEqual(lastReplay.json(), retried.json());
  const otherBody = await refund(w, order.id, [t1], { key });
  assert.equal(otherBody.statusCode, 409);
});

test("idempotency keys are per user: another owner may reuse the same key", async () => {
  const w = await buildWorld(db);
  const second = await buildWorld(db);
  const key = freshKey();
  const a = await buildPaidOrder(db, w, 1);
  const b = await buildPaidOrder(db, second, 1);
  assert.equal((await refund(w, a.id, a.ticketIds, { key })).statusCode, 201);
  const other = await refund(second, b.id, b.ticketIds, { key, token: second.ownerToken });
  assert.equal(other.statusCode, 201);
  assert.equal(other.json<RefundResponse>().order.id, b.id);
});

test("concurrent refunds with the same key produce one refund and identical responses", async () => {
  const w = await buildWorld(db);
  const order = await buildPaidOrder(db, w, 2);
  const key = freshKey();
  const results = await Promise.all(Array.from({ length: 10 }, () => refund(w, order.id, order.ticketIds, { key })));
  assert.deepEqual(new Set(results.map((r) => r.statusCode)), new Set([201]));
  assert.equal(new Set(results.map((r) => r.json<RefundResponse>().refund.id)).size, 1);
  const entries = await many(db, "SELECT 1 FROM refunds WHERE order_id = $1", [order.id]);
  assert.equal(entries.length, 1);
});

test("concurrent refunds of the same ticket with different keys: exactly one wins", async () => {
  const w = await buildWorld(db);
  const order = await buildPaidOrder(db, w, 2);
  const results = await Promise.all(Array.from({ length: 10 }, () => refund(w, order.id, [order.ticketIds[0]])));
  const codes = results.map((r) => r.statusCode).sort();
  assert.deepEqual(codes, [201, ...Array.from({ length: 9 }, () => 409)]);
  assert.ok(results.filter((r) => r.statusCode === 409).every((r) => errorCode(r) === "already_refunded"));
  assert.deepEqual(await counters(db, w.tt.id), { reserved: 0, issued: 1 });
});

test("a free order can be refunded: a refund entry of 0 is written", async () => {
  const w = await buildWorld(db, { priceCents: 0 });
  const order = await buildPaidOrder(db, w, 1);
  const res = await refund(w, order.id, order.ticketIds);
  assert.equal(res.statusCode, 201);
  assert.equal(res.json<RefundResponse>().refund.amount_cents, 0);
  const entries = await many<{ type: string; amount_cents: number }>(db, "SELECT type, amount_cents FROM ledger_entries WHERE order_id = $1", [order.id]);
  assert.deepEqual(entries, [{ type: "refund", amount_cents: 0 }]);
});

test("a refunded unit of a sold-out type goes to the first person on the waitlist, not back on sale", async () => {
  const w = await buildWorld(db, { priceCents: 4000, quantity: 2 });
  await subscribeAll(db, w.org.id);
  const order = await buyAndPay(app, w, 2);
  const waiter = await buildUser(db);
  const waiterToken = await issueToken(db, waiter.id);
  const join = await app.inject({ method: "POST", url: `/api/events/${w.event.id}/ticket-types/${w.tt.id}/waitlist`, headers: bearer(waiterToken) });
  assert.equal(join.statusCode, 201);

  const res = await refund(w, order.id, [order.ticketIds[0]]);
  assert.equal(res.statusCode, 201);
  const promoted = await one<{ status: string; total_cents: number }>(db, "SELECT status, total_cents FROM orders WHERE user_id = $1", [waiter.id]);
  assert.deepEqual(promoted, { status: "pending", total_cents: 4000 });
  assert.deepEqual(await counters(db, w.tt.id), { reserved: 1, issued: 1 });
  const types = (await outbox(db, w.org.id)).map((e) => e.type);
  assert.ok(types.includes("order.refunded") && types.includes("waitlist.promoted"));
});
