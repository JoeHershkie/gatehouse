import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError, expectOk } from "./lib/http.ts";
import { cancelEvent, patchTicketType } from "./lib/events.ts";
import { createEvent, createTicketType, payReq, publish, refundReq, world } from "./lib/fixtures.ts";
import { cancelOrder } from "./lib/money.ts";
import {
  assertStatuses,
  createSeated,
  labels,
  paidSeats,
  seatMap,
  seatMapReq,
  seatOrder,
  seatedBody,
  seatedReq,
  seatedType,
  seatedWorld,
} from "./lib/seats.ts";
import type { Seat } from "./lib/seats.ts";

const GHOST = "00000000-0000-4000-8000-000000000000";

describe("seated ticket types", () => {
  test("C-782 C-783 C-784 C-794 C-795 a ticket type created with seats is seated, its quantity is the number of seats and remaining counts them", async () => {
    const w = await world({ publish: false });
    const res = await seatedReq(w.owner.token, w.org.id, w.event.id, seatedBody(["A1", "A2", "BAL-3"]));
    const tt = expectOk(res, 201).ticket_type;
    assert.equal(tt.seated, true);
    assert.equal(tt.quantity, 3);
    assert.equal(tt.remaining, 3);
    const read = await seatedType(w.owner.token, w.org.id, w.event.id, tt.id);
    assert.equal(read.seated, true);
    assert.equal(read.quantity, 3);
    assert.equal(read.remaining, 3);
  });

  test("C-794 a ticket type created with quantity is not seated", async () => {
    const w = await world();
    assert.equal(w.tt.seated, false);
    assert.equal((await seatedType(w.owner.token, w.org.id, w.event.id, w.tt.id)).seated, false);
  });

  test("C-794 C-795 public ticket type responses carry seated and the available seat count", async () => {
    const w = await seatedWorld(labels(4));
    await seatOrder(w.buyer.token, w.event.id, w.seated.id, ["S1"]);
    const pub = expectOk(await api<{ ticket_types: { id: string; seated: boolean; remaining: number }[] }>("GET", `/api/events/${w.event.id}`));
    const seated = pub.ticket_types.find((t) => t.id === w.seated.id);
    const plain = pub.ticket_types.find((t) => t.id === w.tt.id);
    assert.equal(seated?.seated, true);
    assert.equal(seated?.remaining, 3);
    assert.equal(plain?.seated, false);
  });

  test("C-782 C-784 the seat list holds 1 to 5,000 labels: 1 and 5,000 are accepted, 0 and 5,001 are 400", async () => {
    const w = await world({ publish: false });
    const one = expectOk(await seatedReq(w.owner.token, w.org.id, w.event.id, seatedBody(["X1"])), 201).ticket_type;
    assert.equal(one.quantity, 1);
    const max = expectOk(await seatedReq(w.owner.token, w.org.id, w.event.id, seatedBody(labels(5000, "R"))), 201).ticket_type;
    assert.equal(max.quantity, 5000);
    assert.equal(max.remaining, 5000);
    expectError(await seatedReq(w.owner.token, w.org.id, w.event.id, seatedBody(labels(5001, "R"))), 400, "validation_error");
    expectError(await seatedReq(w.owner.token, w.org.id, w.event.id, seatedBody([])), 400, "validation_error");
  });

  test("C-782 seats of the wrong type are 400", async () => {
    const w = await world({ publish: false });
    for (const bad of ["A1", 5, { A1: true }, [1, 2], [null], [["A1"]], [true]]) {
      expectError(await seatedReq(w.owner.token, w.org.id, w.event.id, seatedBody(bad)), 400, "validation_error");
    }
  });

  test("C-785 C-786 labels of 1 and 10 letters, digits and hyphens are accepted", async () => {
    const w = await world({ publish: false });
    const ok = ["A", "7", "A12", "BAL-3", "ABCDEFGHIJ", "1234567890", "a-b-c-d-e1", "row-10"];
    const tt = await createSeated(w.owner.token, w.org.id, w.event.id, ok);
    assert.equal(tt.quantity, ok.length);
  });

  test("C-785 C-786 a label that is empty, over 10 characters or holds any other character is 400", async () => {
    const w = await world({ publish: false });
    const bad = ["", "ABCDEFGHIJK", "A 1", "A_1", "A.1", "A/1", "Á1", "A1!", " A1", "A1\n", "席1", "A\u00001"];
    for (const label of bad) {
      expectError(await seatedReq(w.owner.token, w.org.id, w.event.id, seatedBody(["OK1", label])), 400, "validation_error");
    }
    const ev = expectOk(await api<{ ticket_types: unknown[] }>("GET", `/api/orgs/${w.org.id}/events/${w.event.id}`, { token: w.owner.token }));
    assert.equal(ev.ticket_types.length, 1, "no ticket type was created by a refused request");
  });

  test("C-787 labels are unique within the ticket type, ignoring case: a repeat in any case is 400", async () => {
    const w = await world({ publish: false });
    expectError(await seatedReq(w.owner.token, w.org.id, w.event.id, seatedBody(["A1", "A2", "A1"])), 400, "validation_error");
    expectError(await seatedReq(w.owner.token, w.org.id, w.event.id, seatedBody(["A1", "a1"])), 400, "validation_error");
    expectError(await seatedReq(w.owner.token, w.org.id, w.event.id, seatedBody(["bal-3", "BAL-3"])), 400, "validation_error");
  });

  test("C-787 the same labels may be used by two ticket types of one event", async () => {
    const w = await world({ publish: false });
    const a = await createSeated(w.owner.token, w.org.id, w.event.id, ["A1", "A2"]);
    const b = await createSeated(w.owner.token, w.org.id, w.event.id, ["A1", "A2"]);
    assert.notEqual(a.id, b.id);
  });

  test("C-790 C-791 sending both seats and quantity is 400, and so is sending neither", async () => {
    const w = await world({ publish: false });
    expectError(await seatedReq(w.owner.token, w.org.id, w.event.id, seatedBody(["A1", "A2"], { quantity: 2 })), 400, "validation_error");
    expectError(await seatedReq(w.owner.token, w.org.id, w.event.id, seatedBody(["A1"], { quantity: 1 })), 400, "validation_error");
    expectError(await seatedReq(w.owner.token, w.org.id, w.event.id, { name: "Neither", price_cents: 100 }), 400, "validation_error");
    expectError(await seatedReq(w.owner.token, w.org.id, w.event.id, { name: "Neither", price_cents: 100, seats: null }), 400, "validation_error");
    const ev = expectOk(await api<{ ticket_types: unknown[] }>("GET", `/api/orgs/${w.org.id}/events/${w.event.id}`, { token: w.owner.token }));
    assert.equal(ev.ticket_types.length, 1, "only the world's own ticket type exists after the refused creates");
  });

  test("C-792 C-793 PATCH with seats or quantity on a seated ticket type is 400, even with the current value, and changes nothing", async () => {
    const w = await seatedWorld(["A1", "A2"]);
    const path = (tt: string) => [w.owner.token, w.org.id, w.event.id, tt] as const;
    for (const body of [{ seats: ["A1", "A2", "A3"] }, { seats: ["A1", "A2"] }, { quantity: 3 }, { quantity: 2 }, { quantity: 2, name: "Renamed" }, { seats: [] }]) {
      expectError(await patchTicketType(...path(w.seated.id), body), 400, "validation_error");
    }
    const after = await seatedType(w.owner.token, w.org.id, w.event.id, w.seated.id);
    assert.equal(after.quantity, 2);
    assert.equal(after.name, w.seated.name, "a refused PATCH changes no field");
    assert.deepEqual((await seatMap(w.event.id, w.seated.id)).map((s) => s.label), ["A1", "A2"]);
  });

  test("C-792 a seated ticket type still accepts PATCH of fields other than seats and quantity", async () => {
    const w = await seatedWorld(["A1", "A2"]);
    const res = expectOk(await patchTicketType(w.owner.token, w.org.id, w.event.id, w.seated.id, { name: "Balcony", price_cents: 4200 }));
    assert.equal(res.ticket_type.name, "Balcony");
    assert.equal(res.ticket_type.price_cents, 4200);
    assert.equal(res.ticket_type.quantity, 2);
  });

  test("C-792 an unseated ticket type cannot be given seats by PATCH: seats never change after creation", async () => {
    const w = await world();
    const res = await patchTicketType(w.owner.token, w.org.id, w.event.id, w.tt.id, { seats: ["A1"] });
    expectError(res, 400, "validation_error");
    assert.equal((await seatedType(w.owner.token, w.org.id, w.event.id, w.tt.id)).seated, false);
  });

  test("C-789 responses use each label as it was created", async () => {
    const w = await world({ publish: false });
    const tt = await createSeated(w.owner.token, w.org.id, w.event.id, ["bal-3", "Box-a", "ZZ9"]);
    await publish(w.owner.token, w.org.id, w.event.id);
    assert.deepEqual((await seatMap(w.event.id, tt.id)).map((s) => s.label), ["bal-3", "Box-a", "ZZ9"]);
  });
});

describe("seat map", () => {
  test("C-796 C-797 C-800 anyone gets 200 with every seat as {label, status}, in the order created, all available at first", async () => {
    const w = await seatedWorld(["C3", "A1", "B2", "A10", "A2"]);
    const res = await seatMapReq(w.event.id, w.seated.id);
    const page = expectOk(res);
    assert.ok(Array.isArray(page.items), "a paginated list has items");
    assert.ok("next_cursor" in page, "a paginated list has next_cursor");
    const all = await seatMap(w.event.id, w.seated.id);
    assert.deepEqual(all.map((s) => s.label), ["C3", "A1", "B2", "A10", "A2"]);
    for (const s of all) {
      assert.equal(typeof s.label, "string");
      assert.equal(s.status, "available");
    }
    const withToken = await seatMap(w.event.id, w.seated.id, w.buyer.token);
    assert.deepEqual(withToken, all);
  });

  test("C-796 C-797 the seat map pages with limit and cursor and keeps creation order across pages", async () => {
    const order = ["E5", "D4", "C3", "B2", "A1", "F6", "G7"];
    const w = await seatedWorld(order);
    const seen: Seat[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const q: string = `?limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
      const page = expectOk(await seatMapReq(w.event.id, w.seated.id, undefined, q));
      assert.ok(page.items.length <= 3, "limit is honoured");
      seen.push(...page.items);
      cursor = page.next_cursor;
      pages += 1;
    } while (cursor && pages < 10);
    assert.equal(pages, 3);
    assert.deepEqual(seen.map((s) => s.label), order);
  });

  test("C-796 C-797 a 5,000-seat map lists every seat once, in order", async () => {
    const all = labels(5000, "Q");
    const w = await seatedWorld(all);
    const got = await seatMap(w.event.id, w.seated.id);
    assert.equal(got.length, 5000);
    assert.deepEqual(got.map((s) => s.label), all);
  });

  test("C-798 C-799 the seat map of a draft event is 404, also for its owner", async () => {
    const w = await seatedWorld(["A1"], {}, { publish: false });
    expectError(await seatMapReq(w.event.id, w.seated.id), 404, "not_found");
    expectError(await seatMapReq(w.event.id, w.seated.id, w.owner.token), 404, "not_found");
  });

  test("C-798 C-799 the seat map of a cancelled event is 404", async () => {
    const w = await seatedWorld(["A1"]);
    expectOk(await cancelEvent(w.owner.token, w.org.id, w.event.id));
    expectError(await seatMapReq(w.event.id, w.seated.id), 404, "not_found");
    expectError(await seatMapReq(w.event.id, w.seated.id, w.owner.token), 404, "not_found");
  });

  test("C-798 C-799 the seat map is 404 for an unseated type, another event's type, and unknown or malformed ids", async () => {
    const w = await seatedWorld(["A1"]);
    const other = await createEvent(w.owner.token, w.org.id);
    const otherTt = await createSeated(w.owner.token, w.org.id, other.id, ["A1"]);
    await publish(w.owner.token, w.org.id, other.id);
    expectError(await seatMapReq(w.event.id, w.tt.id), 404, "not_found");
    expectError(await seatMapReq(w.event.id, otherTt.id), 404, "not_found");
    expectError(await seatMapReq(other.id, w.seated.id), 404, "not_found");
    expectError(await seatMapReq(w.event.id, GHOST), 404, "not_found");
    expectError(await seatMapReq(GHOST, w.seated.id), 404, "not_found");
    expectError(await seatMapReq(w.event.id, "not-an-id"), 404, "not_found");
    expectOk(await seatMapReq(other.id, otherTt.id));
  });

  test("C-800 C-801 C-802 C-795 a seat is held while its order is pending and sold once it is paid; remaining counts available seats", async () => {
    const w = await seatedWorld(labels(4));
    const o = await seatOrder(w.buyer.token, w.event.id, w.seated.id, ["S2", "S3"]);
    assert.equal(o.order.status, "pending");
    await assertStatuses(w.event.id, w.seated.id, { S1: "available", S2: "held", S3: "held", S4: "available" }, "after a pending order");
    assert.equal((await seatedType(w.owner.token, w.org.id, w.event.id, w.seated.id)).remaining, 2);
    expectOk(await payReq(w.buyer.token, o.order.id));
    await assertStatuses(w.event.id, w.seated.id, { S1: "available", S2: "sold", S3: "sold", S4: "available" }, "after payment");
    assert.equal((await seatedType(w.owner.token, w.org.id, w.event.id, w.seated.id)).remaining, 2);
  });

  test("C-803 C-795 a refunded seat is available again and can be bought", async () => {
    const w = await seatedWorld(labels(3));
    const paid = await paidSeats(w.buyer.token, w.event.id, w.seated.id, ["S1", "S2"]);
    const s1 = paid.tickets.find((t) => t.seat === "S1");
    assert.ok(s1, "the paid order has a ticket for S1");
    expectOk(await refundReq(w.owner.token, w.org.id, paid.order.id, [s1.id]), 201);
    await assertStatuses(w.event.id, w.seated.id, { S1: "available", S2: "sold", S3: "available" }, "after refunding S1");
    assert.equal((await seatedType(w.owner.token, w.org.id, w.event.id, w.seated.id)).remaining, 2);
    const again = await paidSeats(w.owner.token, w.event.id, w.seated.id, ["S1"]);
    assert.equal(again.tickets[0]?.seat, "S1");
  });

  test("C-805 C-795 seats of a cancelled pending order are available again", async () => {
    const w = await seatedWorld(labels(3));
    const o = await seatOrder(w.buyer.token, w.event.id, w.seated.id, ["S1", "S3"]);
    expectOk(await cancelOrder(w.buyer.token, o.order.id));
    await assertStatuses(w.event.id, w.seated.id, { S1: "available", S2: "available", S3: "available" }, "after cancelling");
    assert.equal((await seatedType(w.owner.token, w.org.id, w.event.id, w.seated.id)).remaining, 3);
    await seatOrder(w.owner.token, w.event.id, w.seated.id, ["S1", "S3"]);
  });

  test("C-782 a seated ticket type can be added to a published event and listed with the event's other types", async () => {
    const w = await world();
    const tt = await createSeated(w.owner.token, w.org.id, w.event.id, ["A1", "A2"]);
    const unseated = await createTicketType(w.owner.token, w.org.id, w.event.id, { quantity: 5 });
    const pub = expectOk(await api<{ ticket_types: { id: string; seated: boolean; quantity: number }[] }>("GET", `/api/events/${w.event.id}`));
    assert.deepEqual(
      pub.ticket_types.filter((t) => t.id === tt.id || t.id === unseated.id).map((t) => [t.id, t.seated, t.quantity]).sort(),
      [[tt.id, true, 2], [unseated.id, false, 5]].sort(),
    );
  });
});
