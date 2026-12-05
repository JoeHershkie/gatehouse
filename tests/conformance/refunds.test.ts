import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, eventually, expectError, expectIso, expectOk, expectStatus, sleep } from "./lib/http.ts";
import { addMember, createEvent, createTicketType, key, ledger, order, paidOrder, publish, refundReq, register, ticketType, world } from "./lib/fixtures.ts";
import type { Ticket } from "./lib/fixtures.ts";
import { boughtWorld, checkIn, getOrder } from "./lib/money.ts";
import { moneyTotals } from "./lib/pricing.ts";
import { WEBHOOKS_SKIP, pathOf, startReceiver } from "./lib/webhooks.ts";

const GHOST = "00000000-0000-4000-8000-000000000000";

function ids(tickets: Ticket[]): string[] {
  return tickets.map((t) => t.id);
}

function code(t: Ticket | undefined): string {
  assert.ok(t?.code, "the buyer's order response carries ticket codes");
  return t.code;
}

describe("refunds", () => {
  test("C-364 C-365 C-366 C-379 C-776 C-384 refunding one of three tickets returns 201 {refund, order} with that ticket's price and a partially_refunded order", async () => {
    const w = await boughtWorld(3, { tt: { price_cents: 2500 } });
    assert.equal(w.paid.tickets.length, 3);
    const t0 = w.paid.tickets[0];
    assert.ok(t0);
    const res = await refundReq(w.owner.token, w.org.id, w.paid.order.id, [t0.id]);
    const body = expectOk(res, 201);
    assert.equal(typeof body.refund.id, "string");
    assert.equal(body.refund.order_id, w.paid.order.id);
    assert.equal(body.refund.amount_cents, 2500);
    assert.deepEqual(body.refund.ticket_ids, [t0.id]);
    expectIso(body.refund.created_at, "refund.created_at");
    assert.equal(body.order.id, w.paid.order.id);
    assert.equal(body.order.status, "partially_refunded");
  });

  test("C-776 the refund amount is the sum of the refunded tickets' prices across ticket types", async () => {
    const w = await world({ tt: { price_cents: 1000 } });
    const vip = await createTicketType(w.owner.token, w.org.id, w.event.id, { price_cents: 2500 });
    const paid = await paidOrder(w.buyer.token, w.event.id, [
      { ticket_type_id: w.tt.id, quantity: 2 },
      { ticket_type_id: vip.id, quantity: 1 },
    ]);
    const ga = paid.tickets.find((t) => t.ticket_type_id === w.tt.id);
    const v = paid.tickets.find((t) => t.ticket_type_id === vip.id);
    assert.ok(ga && v);
    const body = expectOk(await refundReq(w.owner.token, w.org.id, paid.order.id, [ga.id, v.id]), 201);
    assert.equal(body.refund.amount_cents, 3500);
    assert.equal(body.order.status, "partially_refunded");
  });

  test("C-381 C-382 refunded tickets become void and their inventory is released", async () => {
    const w = await boughtWorld(3, { tt: { quantity: 10 } });
    const before = await ticketType(w.owner.token, w.org.id, w.event.id, w.tt.id);
    assert.equal(before.remaining, 7);
    const [t0, t1] = w.paid.tickets;
    assert.ok(t0 && t1);
    expectOk(await refundReq(w.owner.token, w.org.id, w.paid.order.id, [t0.id, t1.id]), 201);
    const after = await ticketType(w.owner.token, w.org.id, w.event.id, w.tt.id);
    assert.equal(after.remaining, 9);
    const read = await getOrder(w.buyer.token, w.paid.order.id);
    const byId = new Map(read.tickets.map((t) => [t.id, t.status]));
    assert.equal(byId.get(t0.id), "void");
    assert.equal(byId.get(t1.id), "void");
    assert.equal(byId.get(w.paid.tickets[2]?.id ?? ""), "valid");
  });

  test("C-383 the order becomes refunded when all its tickets are void", async () => {
    const w = await boughtWorld(3);
    const [t0, ...rest] = w.paid.tickets;
    assert.ok(t0);
    const first = expectOk(await refundReq(w.owner.token, w.org.id, w.paid.order.id, [t0.id]), 201);
    assert.equal(first.order.status, "partially_refunded");
    const second = expectOk(await refundReq(w.owner.token, w.org.id, w.paid.order.id, ids(rest)), 201);
    assert.equal(second.order.status, "refunded");
    assert.equal((await getOrder(w.buyer.token, w.paid.order.id)).order.status, "refunded");
  });

  test("C-383 refunding every ticket at once makes the order refunded", async () => {
    const w = await boughtWorld(2);
    const body = expectOk(await refundReq(w.owner.token, w.org.id, w.paid.order.id, ids(w.paid.tickets)), 201);
    assert.equal(body.order.status, "refunded");
    assert.equal(body.refund.amount_cents, w.paid.order.total_cents);
  });

  test("C-377 C-378 C-075 a pending order cannot be refunded: 409 invalid_order_state", async () => {
    const w = await world();
    const pending = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    assert.equal(pending.order.status, "pending");
    expectError(await refundReq(w.owner.token, w.org.id, pending.order.id, [GHOST]), 409, "invalid_order_state");
  });

  test("C-377 C-378 a cancelled order cannot be refunded: 409 invalid_order_state", async () => {
    const w = await world();
    const pending = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    expectOk(await api("POST", `/api/orders/${pending.order.id}/cancel`, { token: w.buyer.token }));
    expectError(await refundReq(w.owner.token, w.org.id, pending.order.id, [GHOST]), 409, "invalid_order_state");
  });

  test("C-377 C-378 a fully refunded order cannot be refunded again: 409", async () => {
    const w = await boughtWorld(1);
    expectOk(await refundReq(w.owner.token, w.org.id, w.paid.order.id, ids(w.paid.tickets)), 201);
    const res = await refundReq(w.owner.token, w.org.id, w.paid.order.id, ids(w.paid.tickets));
    expectError(res, 409);
    assert.ok(["invalid_order_state", "already_refunded"].includes(res.err?.code ?? ""), `code ${res.err?.code}`);
  });

  test("C-377 a partially_refunded order can be refunded again", async () => {
    const w = await boughtWorld(2);
    const [t0, t1] = w.paid.tickets;
    assert.ok(t0 && t1);
    expectOk(await refundReq(w.owner.token, w.org.id, w.paid.order.id, [t0.id]), 201);
    const body = expectOk(await refundReq(w.owner.token, w.org.id, w.paid.order.id, [t1.id]), 201);
    assert.equal(body.order.status, "refunded");
  });

  test("C-385 a ticket from another order is 400 and nothing is refunded", async () => {
    const w = await boughtWorld(1);
    const other = await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    const foreign = other.tickets[0];
    assert.ok(foreign);
    expectError(await refundReq(w.owner.token, w.org.id, w.paid.order.id, [foreign.id]), 400, "validation_error");
    const own = w.paid.tickets[0];
    assert.ok(own);
    expectError(await refundReq(w.owner.token, w.org.id, w.paid.order.id, [own.id, foreign.id]), 400, "validation_error");
    assert.equal((await getOrder(w.buyer.token, w.paid.order.id)).order.status, "paid");
    assert.equal((await getOrder(w.buyer.token, other.order.id)).order.status, "paid");
  });

  test("C-385 a ticket from an order of another event in the same org is 400", async () => {
    const w = await boughtWorld(1);
    const ev2 = await createEvent(w.owner.token, w.org.id);
    const tt2 = await createTicketType(w.owner.token, w.org.id, ev2.id);
    await publish(w.owner.token, w.org.id, ev2.id);
    const other = await paidOrder(w.buyer.token, ev2.id, [{ ticket_type_id: tt2.id, quantity: 1 }]);
    expectError(await refundReq(w.owner.token, w.org.id, w.paid.order.id, ids(other.tickets)), 400, "validation_error");
  });

  test("C-386 C-076 a ticket that is already void is 409 already_refunded", async () => {
    const w = await boughtWorld(2);
    const [t0] = w.paid.tickets;
    assert.ok(t0);
    expectOk(await refundReq(w.owner.token, w.org.id, w.paid.order.id, [t0.id]), 201);
    expectError(await refundReq(w.owner.token, w.org.id, w.paid.order.id, [t0.id]), 409, "already_refunded");
  });

  test("C-387 C-077 a checked-in ticket is 409 ticket_checked_in", async () => {
    const w = await boughtWorld(2);
    const [t0] = w.paid.tickets;
    expectOk(await checkIn(w.staff.token, w.org.id, w.event.id, code(t0)));
    expectError(await refundReq(w.owner.token, w.org.id, w.paid.order.id, [t0?.id ?? ""]), 409, "ticket_checked_in");
  });

  test("C-388 if any ticket fails nothing is refunded: a checked-in ticket in the batch", async () => {
    const w = await boughtWorld(3, { tt: { quantity: 10 } });
    const [t0, t1] = w.paid.tickets;
    assert.ok(t0 && t1);
    expectOk(await checkIn(w.owner.token, w.org.id, w.event.id, code(t1)));
    const before = await ledger(w.owner.token, w.org.id);
    expectError(await refundReq(w.owner.token, w.org.id, w.paid.order.id, [t0.id, t1.id]), 409, "ticket_checked_in");
    const read = await getOrder(w.buyer.token, w.paid.order.id);
    assert.equal(read.order.status, "paid");
    assert.equal(read.tickets.find((t) => t.id === t0.id)?.status, "valid");
    assert.equal((await ticketType(w.owner.token, w.org.id, w.event.id, w.tt.id)).remaining, 7);
    const after = await ledger(w.owner.token, w.org.id);
    assert.deepEqual(after.summary, before.summary);
    assert.equal(after.items.length, before.items.length);
  });

  test("C-388 if any ticket fails nothing is refunded: a void ticket in the batch", async () => {
    const w = await boughtWorld(3);
    const [t0, t1] = w.paid.tickets;
    assert.ok(t0 && t1);
    expectOk(await refundReq(w.owner.token, w.org.id, w.paid.order.id, [t0.id]), 201);
    expectError(await refundReq(w.owner.token, w.org.id, w.paid.order.id, [t1.id, t0.id]), 409, "already_refunded");
    const read = await getOrder(w.buyer.token, w.paid.order.id);
    assert.equal(read.tickets.find((t) => t.id === t1.id)?.status, "valid");
    const l = await ledger(w.owner.token, w.org.id);
    assert.equal(l.items.filter((e) => e.type === "refund").length, 1);
  });

  test("C-365 a missing, empty, null or mistyped ticket_ids is 400 validation_error", async () => {
    const w = await boughtWorld(1);
    const path = `/api/orgs/${w.org.id}/orders/${w.paid.order.id}/refunds`;
    for (const body of [{}, { ticket_ids: [] }, { ticket_ids: null }, { ticket_ids: "x" }, { ticket_ids: [5] }, { ticket_ids: [null] }, { ticket_ids: {} }]) {
      expectError(await api("POST", path, { token: w.owner.token, idem: key(), body }), 400, "validation_error");
    }
    expectError(await api("POST", path, { token: w.owner.token, idem: key(), raw: "{bad json", headers: { "content-type": "application/json" } }), 400, "validation_error");
    assert.equal((await getOrder(w.buyer.token, w.paid.order.id)).order.status, "paid");
  });

  test("C-379 C-389 the same ticket listed twice is never refunded twice", async () => {
    const w = await boughtWorld(2, { tt: { price_cents: 1500 } });
    const [t0] = w.paid.tickets;
    assert.ok(t0);
    const res = await refundReq(w.owner.token, w.org.id, w.paid.order.id, [t0.id, t0.id]);
    assert.ok(res.status < 500, `${res.req}: ${res.status}`);
    if (res.status === 201) assert.equal(res.body.refund.amount_cents, 1500);
    else expectError(res, res.status);
    const l = await ledger(w.owner.token, w.org.id);
    assert.ok(l.summary.refunded_cents <= 1500, `refunded ${l.summary.refunded_cents}`);
  });

  test("C-561 C-366 a missing, empty, too long or non-ASCII Idempotency-Key is 400", async () => {
    const w = await boughtWorld(1);
    const t = ids(w.paid.tickets);
    expectError(await api("POST", `/api/orgs/${w.org.id}/orders/${w.paid.order.id}/refunds`, { token: w.owner.token, body: { ticket_ids: t } }), 400, "validation_error");
    expectError(await refundReq(w.owner.token, w.org.id, w.paid.order.id, t, ""), 400, "validation_error");
    expectError(await refundReq(w.owner.token, w.org.id, w.paid.order.id, t, "k".repeat(256)), 400, "validation_error");
    expectError(await refundReq(w.owner.token, w.org.id, w.paid.order.id, t, "café-key"), 400, "validation_error");
    assert.equal((await getOrder(w.buyer.token, w.paid.order.id)).order.status, "paid");
  });

  test("C-561 Idempotency-Key boundaries: 1 and 255 printable characters are accepted", async () => {
    const w = await boughtWorld(2);
    const [t0, t1] = w.paid.tickets;
    assert.ok(t0 && t1);
    expectOk(await refundReq(w.owner.token, w.org.id, w.paid.order.id, [t0.id], `${Math.random().toString(36).slice(2, 3)}`), 201);
    expectOk(await refundReq(w.owner.token, w.org.id, w.paid.order.id, [t1.id], `~ !${key()}`.padEnd(255, "z")), 201);
  });

  test("C-559 C-389 the same key and body replays the original response and refunds once", async () => {
    const w = await boughtWorld(3);
    const k = key();
    const t = [w.paid.tickets[0]?.id ?? ""];
    const first = await refundReq(w.owner.token, w.org.id, w.paid.order.id, t, k);
    expectStatus(first, 201);
    const second = await refundReq(w.owner.token, w.org.id, w.paid.order.id, t, k);
    expectStatus(second, 201);
    assert.deepEqual(second.json, first.json);
    const l = await ledger(w.owner.token, w.org.id);
    assert.equal(l.items.filter((e) => e.type === "refund").length, 1);
    assert.equal(l.summary.refunded_cents, first.body.refund.amount_cents);
    assert.equal((await getOrder(w.buyer.token, w.paid.order.id)).order.status, "partially_refunded");
  });

  test("C-560 C-074 the same key with different ticket_ids is 409 idempotency_conflict", async () => {
    const w = await boughtWorld(3);
    const k = key();
    const [t0, t1] = w.paid.tickets;
    assert.ok(t0 && t1);
    expectOk(await refundReq(w.owner.token, w.org.id, w.paid.order.id, [t0.id], k), 201);
    expectError(await refundReq(w.owner.token, w.org.id, w.paid.order.id, [t1.id], k), 409, "idempotency_conflict");
    const read = await getOrder(w.buyer.token, w.paid.order.id);
    assert.equal(read.tickets.find((t) => t.id === t1.id)?.status, "valid");
  });

  test("C-560 the same key on another order of the org is 409 idempotency_conflict", async () => {
    const w = await boughtWorld(1);
    const other = await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    const k = key();
    expectOk(await refundReq(w.owner.token, w.org.id, w.paid.order.id, ids(w.paid.tickets), k), 201);
    expectError(await refundReq(w.owner.token, w.org.id, other.order.id, ids(other.tickets), k), 409, "idempotency_conflict");
    assert.equal((await getOrder(w.buyer.token, other.order.id)).order.status, "paid");
  });

  test("C-562 a failed refund does not use up its key", async () => {
    const w = await boughtWorld(2);
    const [t0, t1] = w.paid.tickets;
    assert.ok(t0 && t1);
    expectOk(await checkIn(w.owner.token, w.org.id, w.event.id, code(t1)));
    const k = key();
    expectError(await refundReq(w.owner.token, w.org.id, w.paid.order.id, [t1.id], k), 409, "ticket_checked_in");
    const ok = expectOk(await refundReq(w.owner.token, w.org.id, w.paid.order.id, [t0.id], k), 201);
    assert.deepEqual(ok.refund.ticket_ids, [t0.id]);
  });

  test("C-562 a refund rejected for bad input does not use up its key", async () => {
    const w = await boughtWorld(1);
    const k = key();
    expectError(await refundReq(w.owner.token, w.org.id, w.paid.order.id, [], k), 400, "validation_error");
    expectOk(await refundReq(w.owner.token, w.org.id, w.paid.order.id, ids(w.paid.tickets), k), 201);
  });

  test("C-564 refund keys are scoped per user: two owners may use the same key", async () => {
    const w = await boughtWorld(1);
    const owner2 = await register();
    await addMember(w.owner.token, w.org.id, owner2.email, "owner");
    const other = await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    const k = key();
    const a = expectOk(await refundReq(w.owner.token, w.org.id, w.paid.order.id, ids(w.paid.tickets), k), 201);
    const b = expectOk(await refundReq(owner2.token, w.org.id, other.order.id, ids(other.tickets), k), 201);
    assert.notEqual(a.refund.id, b.refund.id);
    assert.equal(b.order.id, other.order.id);
  });

  test("C-677 C-128 C-671 C-674 staff refunding is 403 forbidden and nothing is refunded", async () => {
    const w = await boughtWorld(1);
    expectError(await refundReq(w.staff.token, w.org.id, w.paid.order.id, ids(w.paid.tickets)), 403, "forbidden");
    assert.equal((await getOrder(w.buyer.token, w.paid.order.id)).order.status, "paid");
  });

  test("C-677 C-130 the buyer and other non-members get 404 on the refund route", async () => {
    const w = await boughtWorld(1);
    const stranger = await register();
    expectError(await refundReq(w.buyer.token, w.org.id, w.paid.order.id, ids(w.paid.tickets)), 404, "not_found");
    expectError(await refundReq(stranger.token, w.org.id, w.paid.order.id, ids(w.paid.tickets)), 404, "not_found");
    assert.equal((await getOrder(w.buyer.token, w.paid.order.id)).order.status, "paid");
  });

  test("C-677 refunding without a token is 401", async () => {
    const w = await boughtWorld(1);
    expectError(await api("POST", `/api/orgs/${w.org.id}/orders/${w.paid.order.id}/refunds`, { idem: key(), body: { ticket_ids: ids(w.paid.tickets) } }), 401, "unauthenticated");
  });

  test("C-677 an unknown order or an order of another org through this org's path is 404", async () => {
    const a = await boughtWorld(1);
    const b = await boughtWorld(1);
    expectError(await refundReq(a.owner.token, a.org.id, GHOST, ids(a.paid.tickets)), 404, "not_found");
    expectError(await refundReq(a.owner.token, a.org.id, b.paid.order.id, ids(b.paid.tickets)), 404, "not_found");
    expectError(await refundReq(a.owner.token, b.org.id, b.paid.order.id, ids(b.paid.tickets)), 404, "not_found");
    assert.equal((await getOrder(b.buyer.token, b.paid.order.id)).order.status, "paid");
  });

  test("C-390 each refund writes one refund ledger entry for its amount", async () => {
    const w = await boughtWorld(3, { tt: { price_cents: 1200 } });
    const [t0, t1, t2] = w.paid.tickets;
    assert.ok(t0 && t1 && t2);
    const r1 = expectOk(await refundReq(w.owner.token, w.org.id, w.paid.order.id, [t0.id]), 201);
    const r2 = expectOk(await refundReq(w.owner.token, w.org.id, w.paid.order.id, [t1.id, t2.id]), 201);
    const l = await ledger(w.owner.token, w.org.id);
    const refunds = l.items.filter((e) => e.type === "refund");
    assert.equal(refunds.length, 2);
    assert.deepEqual(refunds.map((e) => e.amount_cents), [r1.refund.amount_cents, r2.refund.amount_cents]);
    assert.deepEqual(refunds.map((e) => e.amount_cents), [1200, 2400]);
    for (const e of refunds) assert.equal(e.order_id, w.paid.order.id);
  });

  test("C-390 a refund of a free order writes a refund entry of 0", async () => {
    const w = await world({ tt: { price_cents: 0 } });
    const free = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    assert.equal(free.order.status, "paid");
    const body = expectOk(await refundReq(w.owner.token, w.org.id, free.order.id, ids(free.tickets)), 201);
    assert.equal(body.refund.amount_cents, 0);
    assert.equal(body.order.status, "refunded");
    const l = await ledger(w.owner.token, w.org.id);
    assert.deepEqual(l.items.map((e) => [e.type, e.amount_cents]), [["refund", 0]]);
    assert.deepEqual(moneyTotals(l.summary), { gross_cents: 0, refunded_cents: 0, net_cents: 0 });
  });

  test("C-391 C-499 each refund fires order.refunded", { skip: WEBHOOKS_SKIP }, async () => {
    const rx = await startReceiver();
    try {
      const w = await boughtWorld(2);
      const url = rx.url();
      expectOk(await api("POST", `/api/orgs/${w.org.id}/webhooks`, { token: w.owner.token, body: { url, events: ["order.refunded"] } }), 201);
      const [t0, t1] = w.paid.tickets;
      assert.ok(t0 && t1);
      expectOk(await refundReq(w.owner.token, w.org.id, w.paid.order.id, [t0.id]), 201);
      expectOk(await refundReq(w.owner.token, w.org.id, w.paid.order.id, [t1.id]), 201);
      const got = await rx.waitFor("two order.refunded deliveries", (all) => new Set(all.filter((d) => d.path === pathOf(url)).map((d) => d.body.id)).size >= 2);
      const mine = got.filter((d) => d.path === pathOf(url));
      for (const d of mine) {
        assert.equal(d.body.type, "order.refunded");
        assert.equal((d.body.data.order as { id?: string } | undefined)?.id, w.paid.order.id);
        assert.ok(!d.raw.includes(t0.code ?? "no-code") && !d.raw.includes(t1.code ?? "no-code"), "ticket codes are never sent");
      }
      await sleep(1500);
      assert.equal(new Set(rx.received.filter((d) => d.path === pathOf(url)).map((d) => d.body.id)).size, 2);
    } finally {
      await rx.close();
    }
  });

  test("C-391 a failed refund fires no order.refunded", { skip: WEBHOOKS_SKIP }, async () => {
    const rx = await startReceiver();
    try {
      const w = await boughtWorld(1);
      const url = rx.url();
      expectOk(await api("POST", `/api/orgs/${w.org.id}/webhooks`, { token: w.owner.token, body: { url, events: ["order.refunded"] } }), 201);
      expectError(await refundReq(w.owner.token, w.org.id, w.paid.order.id, []), 400, "validation_error");
      await sleep(2000);
      assert.equal(rx.received.filter((d) => d.path === pathOf(url)).length, 0);
      expectOk(await refundReq(w.owner.token, w.org.id, w.paid.order.id, ids(w.paid.tickets)), 201);
      await eventually("order.refunded after the good refund", () => Promise.resolve(rx.received.some((d) => d.path === pathOf(url))));
    } finally {
      await rx.close();
    }
  });
});
