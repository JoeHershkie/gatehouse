import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, eventually, expectError, expectOk, listAll } from "./lib/http.ts";
import { createTicketType, key, payReq, refundReq, register } from "./lib/fixtures.ts";
import type { Order, Ticket } from "./lib/fixtures.ts";
import { csvText, importCsv, parseCsv } from "./lib/files.ts";
import { checkIn, getOrder, join, myTickets, ordersFor } from "./lib/money.ts";
import { assertStatuses, createSeated, labels, paidSeats, seatOrder, seatOrderReq, seatedType, seatedWorld, statuses } from "./lib/seats.ts";
import type { Seated } from "./lib/seats.ts";

const ALL_AVAILABLE = (w: Seated) => Object.fromEntries(w.labels.map((l) => [l, "available"]));

async function nothingHeld(w: Seated, what: string): Promise<void> {
  await assertStatuses(w.event.id, w.seated.id, ALL_AVAILABLE(w), what);
  assert.equal((await seatedType(w.owner.token, w.org.id, w.event.id, w.seated.id)).remaining, w.labels.length, `${what}: remaining`);
}

describe("buying seats", () => {
  test("C-807 C-808 C-817 an order line sends seats; its quantity is the number of seats and each ticket carries its seat", async () => {
    const w = await seatedWorld(labels(5), { price_cents: 1500 });
    const created = expectOk(await seatOrderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.seated.id, seats: ["S2", "S4"] }]), 201);
    assert.equal(created.order.status, "pending");
    const line = created.order.items.find((i) => i.ticket_type_id === w.seated.id);
    assert.equal(line?.quantity, 2);
    assert.equal(created.order.total_cents, 3000);
    const paid = expectOk(await payReq(w.buyer.token, created.order.id));
    assert.equal(paid.tickets.length, 2);
    assert.deepEqual(paid.tickets.map((t) => t.seat).sort(), ["S2", "S4"]);
    const read = await getOrder(w.buyer.token, created.order.id);
    assert.deepEqual(read.tickets.map((t) => t.seat).sort(), ["S2", "S4"]);
    const mine = (await myTickets(w.buyer.token)).filter((t) => t.event_id === w.event.id);
    assert.deepEqual(mine.map((t) => t.seat).sort(), ["S2", "S4"]);
  });

  test("C-818 C-817 tickets of an unseated type have seat null, beside seated tickets in the same order", async () => {
    const w = await seatedWorld(labels(3));
    const created = expectOk(
      await seatOrderReq(w.buyer.token, w.event.id, [
        { ticket_type_id: w.tt.id, quantity: 2 },
        { ticket_type_id: w.seated.id, seats: ["S3"] },
      ]),
      201,
    );
    const paid = expectOk(await payReq(w.buyer.token, created.order.id));
    const plain = paid.tickets.filter((t) => t.ticket_type_id === w.tt.id);
    const seated = paid.tickets.filter((t) => t.ticket_type_id === w.seated.id);
    assert.equal(plain.length, 2);
    for (const t of plain) assert.ok("seat" in t && t.seat === null, `an unseated ticket has seat: null, got ${JSON.stringify(t)}`);
    assert.deepEqual(seated.map((t) => t.seat), ["S3"]);
  });

  test("C-787 C-788 C-789 orders match labels ignoring case and tickets show the label as created", async () => {
    const w = await seatedWorld(["Bal-3", "box-A", "C1"]);
    const paid = await paidSeats(w.buyer.token, w.event.id, w.seated.id, ["BAL-3", "BOX-a"]);
    assert.deepEqual(paid.tickets.map((t) => t.seat).sort(), ["Bal-3", "box-A"]);
    await assertStatuses(w.event.id, w.seated.id, { "Bal-3": "sold", "box-A": "sold", C1: "available" }, "after buying in another case");
  });

  test("C-809 C-810 C-811 C-812 quantity for a seated type, seats for an unseated one, an unknown label or the same seat twice is 400 validation_error and holds nothing", async () => {
    const w = await seatedWorld(labels(4));
    const cases: [string, unknown[]][] = [
      ["quantity for a seated type", [{ ticket_type_id: w.seated.id, quantity: 1 }]],
      ["quantity and seats for a seated type", [{ ticket_type_id: w.seated.id, quantity: 1, seats: ["S1"] }]],
      ["seats for an unseated type", [{ ticket_type_id: w.tt.id, seats: ["S1"] }]],
      ["seats and quantity for an unseated type", [{ ticket_type_id: w.tt.id, quantity: 1, seats: ["S1"] }]],
      ["an unknown label", [{ ticket_type_id: w.seated.id, seats: ["S1", "Z9"] }]],
      ["a label of another ticket type's seat map", [{ ticket_type_id: w.seated.id, seats: ["S99"] }]],
      ["the same seat twice", [{ ticket_type_id: w.seated.id, seats: ["S2", "S2"] }]],
      ["the same seat twice in two cases", [{ ticket_type_id: w.seated.id, seats: ["S2", "s2"] }]],
      ["the same seat in two lines", [{ ticket_type_id: w.seated.id, seats: ["S1"] }, { ticket_type_id: w.seated.id, seats: ["S1"] }]],
      ["neither seats nor quantity for a seated type", [{ ticket_type_id: w.seated.id }]],
    ];
    for (const [what, items] of cases) {
      const res = await seatOrderReq(w.buyer.token, w.event.id, items as never);
      assert.equal(res.status, 400, `${what}: ${res.req} -> ${res.status} ${res.text}`);
      expectError(res, 400, "validation_error");
    }
    await nothingHeld(w, "after refused orders");
    assert.equal((await ordersFor(w.buyer.token, w.event.id)).length, 0);
  });

  test("C-807 C-809 seats that are empty, not a list, or hold non-strings are 400", async () => {
    const w = await seatedWorld(labels(3));
    for (const seats of [[], "S1", null, 1, [1], [null], [["S1"]], { S1: 1 }]) {
      const res = await seatOrderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.seated.id, seats }]);
      assert.equal(res.status, 400, `seats ${JSON.stringify(seats)}: ${res.req} -> ${res.status} ${res.text}`);
    }
    await nothingHeld(w, "after malformed seat lists");
  });

  test("C-813 C-814 C-872 if any requested seat is held, nothing is held and the answer is 409 seat_unavailable", async () => {
    const w = await seatedWorld(labels(4));
    const other = await register();
    await seatOrder(other.token, w.event.id, w.seated.id, ["S2"]);
    const res = await seatOrderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.seated.id, seats: ["S1", "S2", "S3"] }]);
    expectError(res, 409, "seat_unavailable");
    await assertStatuses(w.event.id, w.seated.id, { S1: "available", S2: "held", S3: "available", S4: "available" }, "after the refused order");
    assert.equal((await seatedType(w.owner.token, w.org.id, w.event.id, w.seated.id)).remaining, 3);
    assert.equal((await ordersFor(w.buyer.token, w.event.id)).length, 0);
  });

  test("C-813 C-814 C-872 C-819 a sold seat cannot be held again: 409 seat_unavailable", async () => {
    const w = await seatedWorld(labels(2));
    await paidSeats(w.buyer.token, w.event.id, w.seated.id, ["S1"]);
    const other = await register();
    expectError(await seatOrderReq(other.token, w.event.id, [{ ticket_type_id: w.seated.id, seats: ["S1"] }]), 409, "seat_unavailable");
    expectError(await seatOrderReq(other.token, w.event.id, [{ ticket_type_id: w.seated.id, seats: ["s1"] }]), 409, "seat_unavailable");
    expectError(await seatOrderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.seated.id, seats: ["S1", "S2"] }]), 409, "seat_unavailable");
    await assertStatuses(w.event.id, w.seated.id, { S1: "sold", S2: "available" }, "after refused orders for a sold seat");
  });

  test("C-813 C-814 C-872 an unavailable seat in one line holds nothing in the order's other lines either", async () => {
    const w = await seatedWorld(labels(2));
    await seatOrder(w.owner.token, w.event.id, w.seated.id, ["S1"]);
    const before = (await seatedType(w.owner.token, w.org.id, w.event.id, w.tt.id)).remaining;
    const res = await seatOrderReq(w.buyer.token, w.event.id, [
      { ticket_type_id: w.tt.id, quantity: 3 },
      { ticket_type_id: w.seated.id, seats: ["S2"] },
      { ticket_type_id: w.seated.id, seats: ["S1"] },
    ]);
    expectError(res, 409, "seat_unavailable");
    assert.equal((await seatedType(w.owner.token, w.org.id, w.event.id, w.tt.id)).remaining, before, "the unseated line was not held");
    await assertStatuses(w.event.id, w.seated.id, { S1: "held", S2: "available" }, "the free seat in the refused order was not held");
  });

  test("C-813 C-809 a request with an unknown label and an unavailable seat is 400, before the 409", async () => {
    const w = await seatedWorld(labels(2));
    await seatOrder(w.owner.token, w.event.id, w.seated.id, ["S1"]);
    expectError(await seatOrderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.seated.id, seats: ["S1", "NOPE"] }]), 400, "validation_error");
  });

  test("C-815 max_per_order counts seats: at the limit 201, one over 400 max_per_order_exceeded", async () => {
    const w = await seatedWorld(labels(6), { max_per_order: 2 });
    expectError(await seatOrderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.seated.id, seats: ["S1", "S2", "S3"] }]), 400, "max_per_order_exceeded");
    expectError(
      await seatOrderReq(w.buyer.token, w.event.id, [
        { ticket_type_id: w.seated.id, seats: ["S1", "S2"] },
        { ticket_type_id: w.seated.id, seats: ["S3"] },
      ]),
      400,
      "max_per_order_exceeded",
    );
    await assertStatuses(w.event.id, w.seated.id, { S1: "available", S2: "available", S3: "available" }, "after the refused orders");
    const ok = expectOk(await seatOrderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.seated.id, seats: ["S1", "S2"] }]), 201);
    assert.equal(ok.order.items[0]?.quantity, 2);
    const one = expectOk(await seatOrderReq(w.owner.token, w.event.id, [{ ticket_type_id: w.seated.id, seats: ["S3"] }]), 201);
    assert.equal(one.order.items[0]?.quantity, 1);
  });

  test("C-816 C-332 the same key with the seats of a line in another order replays the same order and holds nothing more", async () => {
    const w = await seatedWorld(labels(5));
    const k = key();
    const first = await seatOrderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.seated.id, seats: ["S1", "S3", "S5"] }], k);
    const created = expectOk(first, 201);
    const again = await seatOrderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.seated.id, seats: ["S5", "S1", "S3"] }], k);
    assert.equal(again.status, 201, `${again.req} -> ${again.status} ${again.text}`);
    assert.equal(again.body.order.id, created.order.id);
    assert.equal((await ordersFor(w.buyer.token, w.event.id)).length, 1);
    await assertStatuses(w.event.id, w.seated.id, { S1: "held", S2: "available", S3: "held", S4: "available", S5: "held" }, "after the replay");
  });

  test("C-816 C-337 the same key with different seats is 409 idempotency_conflict and holds nothing", async () => {
    const w = await seatedWorld(labels(4));
    const k = key();
    expectOk(await seatOrderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.seated.id, seats: ["S1", "S2"] }], k), 201);
    expectError(await seatOrderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.seated.id, seats: ["S1", "S3"] }], k), 409, "idempotency_conflict");
    expectError(await seatOrderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.seated.id, seats: ["S1"] }], k), 409, "idempotency_conflict");
    await assertStatuses(w.event.id, w.seated.id, { S1: "held", S2: "held", S3: "available", S4: "available" }, "after the conflicting keys");
  });

  test("C-819 a seat bought, refunded and bought again is sold once at a time", async () => {
    const w = await seatedWorld(["A1"]);
    const first = await paidSeats(w.buyer.token, w.event.id, w.seated.id, ["A1"]);
    const t = first.tickets[0];
    assert.ok(t);
    expectOk(await refundReq(w.owner.token, w.org.id, first.order.id, [t.id]), 201);
    const second = await paidSeats(w.owner.token, w.event.id, w.seated.id, ["A1"]);
    assert.equal(second.tickets[0]?.seat, "A1");
    const attendees = await listAll<Ticket>(`/api/orgs/${w.org.id}/events/${w.event.id}/attendees`, w.owner.token);
    const valid = attendees.filter((a) => a.seat === "A1" && a.status !== "void");
    assert.equal(valid.length, 1, "one live ticket for the seat");
  });
});

describe("seats with the waitlist, CSV import and the door", () => {
  test("C-822 C-806 C-803 a refunded seat goes to the first person in line as a pending order for that seat", async () => {
    const w = await seatedWorld(["A1", "A2"]);
    const paid = await paidSeats(w.buyer.token, w.event.id, w.seated.id, ["A1", "A2"]);
    const [first, second] = [await register(), await register()];
    expectOk(await join(first.token, w.event.id, w.seated.id), 201);
    expectOk(await join(second.token, w.event.id, w.seated.id), 201);
    const a2 = paid.tickets.find((t) => t.seat === "A2");
    assert.ok(a2);
    expectOk(await refundReq(w.owner.token, w.org.id, paid.order.id, [a2.id]), 201);
    const promoted: Order = await eventually("a promoted order", async () => (await ordersFor(first.token, w.event.id))[0], 10_000);
    assert.equal(promoted.status, "pending");
    assert.equal(promoted.items.length, 1);
    assert.equal(promoted.items[0]?.ticket_type_id, w.seated.id);
    assert.equal(promoted.items[0]?.quantity, 1);
    assert.equal((await ordersFor(second.token, w.event.id)).length, 0, "only the first in line is promoted");
    const s = await statuses(w.event.id, w.seated.id);
    assert.equal(s.A2, "held", "the freed seat is held for the waitlist, not available");
    assert.equal(s.A1, "sold");
    const bought = expectOk(await payReq(first.token, promoted.id));
    assert.deepEqual(bought.tickets.map((t) => t.seat), ["A2"]);
    await assertStatuses(w.event.id, w.seated.id, { A1: "sold", A2: "sold" }, "after the promoted order is paid");
  });

  test("C-823 C-771 CSV rows for a seated ticket type are reported in errors while other rows are imported", async () => {
    const w = await seatedWorld(["A1", "A2"]);
    const csv = csvText([
      ["guest-one@example.com", "Guest One", w.tt.name],
      ["guest-two@example.com", "Guest Two", w.seated.name],
    ]);
    const res = expectOk(await importCsv(w.owner.token, w.org.id, w.event.id, csv));
    assert.equal(res.imported, 1);
    assert.deepEqual(res.errors.map((e) => e.row), [2]);
    assert.equal(typeof res.errors[0]?.reason, "string");
    await assertStatuses(w.event.id, w.seated.id, { A1: "available", A2: "available" }, "after the import");
    const attendees = await listAll<Ticket>(`/api/orgs/${w.org.id}/events/${w.event.id}/attendees`, w.owner.token);
    assert.equal(attendees.length, 1);
    assert.equal(attendees[0]?.ticket_type_id, w.tt.id);
  });

  test("C-823 a CSV file with only seated rows imports nothing and reports every row", async () => {
    const w = await seatedWorld(["A1"]);
    const csv = csvText([
      ["guest-a@example.com", "Guest A", w.seated.name],
      ["guest-b@example.com", "Guest B", w.seated.name],
    ]);
    const res = expectOk(await importCsv(w.staff.token, w.org.id, w.event.id, csv));
    assert.equal(res.imported, 0);
    assert.deepEqual(res.errors.map((e) => e.row).sort((x, y) => x - y), [1, 2]);
  });

  test("C-825 check-in returns the ticket with its seat", async () => {
    const w = await seatedWorld(["Row-1", "Row-2"]);
    const paid = await paidSeats(w.buyer.token, w.event.id, w.seated.id, ["row-2"]);
    const t = paid.tickets[0];
    assert.ok(t?.code);
    const body = expectOk(await checkIn(w.staff.token, w.org.id, w.event.id, t.code));
    assert.equal(body.ticket.seat, "Row-2");
    assert.equal(body.ticket.status, "checked_in");
  });

  test("C-825 check-in of an unseated ticket returns seat null", async () => {
    const w = await seatedWorld(["A1"]);
    const paid = expectOk(await payReq(w.buyer.token, (await seatOrder(w.buyer.token, w.event.id, w.seated.id, ["A1"])).order.id));
    const plain = expectOk(await seatOrderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]), 201);
    const plainPaid = expectOk(await payReq(w.buyer.token, plain.order.id));
    const code = plainPaid.tickets[0]?.code;
    assert.ok(code && paid.tickets[0]);
    const body = expectOk(await checkIn(w.owner.token, w.org.id, w.event.id, code));
    assert.ok("seat" in body.ticket && body.ticket.seat === null, `seat must be null, got ${JSON.stringify(body.ticket)}`);
  });

  test("C-825 C-826 the attendee list shows each ticket's seat, null for unseated tickets", async () => {
    const w = await seatedWorld(["A1", "B2"]);
    await paidSeats(w.buyer.token, w.event.id, w.seated.id, ["A1", "b2"]);
    const plain = expectOk(await seatOrderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]), 201);
    expectOk(await payReq(w.buyer.token, plain.order.id));
    const attendees = await listAll<Ticket>(`/api/orgs/${w.org.id}/events/${w.event.id}/attendees`, w.staff.token);
    assert.equal(attendees.length, 3);
    assert.deepEqual(attendees.filter((a) => a.ticket_type_id === w.seated.id).map((a) => a.seat).sort(), ["A1", "B2"]);
    const unseated = attendees.find((a) => a.ticket_type_id === w.tt.id);
    assert.ok(unseated && "seat" in unseated && unseated.seat === null, `an unseated attendee has seat: null, got ${JSON.stringify(unseated)}`);
  });

  test("C-825 C-826 C-827 the CSV export has a seat column after ticket_type with each ticket's seat, empty when unseated", async () => {
    const w = await seatedWorld(["A1", "Box-7"]);
    await paidSeats(w.buyer.token, w.event.id, w.seated.id, ["box-7"]);
    const plain = expectOk(await seatOrderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]), 201);
    expectOk(await payReq(w.buyer.token, plain.order.id));
    const res = await api("GET", `/api/orgs/${w.org.id}/events/${w.event.id}/attendees.csv`, { token: w.owner.token });
    const rows = parseCsv(res.text).filter((r) => !(r.length === 1 && r[0] === ""));
    const header = rows[0] ?? [];
    const ti = header.indexOf("ticket_type");
    assert.ok(ti >= 0, `header has ticket_type: ${header.join(",")}`);
    assert.equal(header[ti + 1], "seat", `seat comes right after ticket_type: ${header.join(",")}`);
    const data = rows.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ""])));
    assert.equal(data.length, 2);
    assert.deepEqual(data.find((d) => d.ticket_type === w.seated.name)?.seat, "Box-7");
    assert.equal(data.find((d) => d.ticket_type === w.tt.name)?.seat, "");
  });

  test("C-782 C-817 two seated ticket types of one event keep their seats apart", async () => {
    const w = await seatedWorld(["A1", "A2"]);
    const balcony = await createSeated(w.owner.token, w.org.id, w.event.id, ["A1", "A2"]);
    const plain = await createTicketType(w.owner.token, w.org.id, w.event.id, { quantity: 3 });
    const paid = expectOk(
      await payReq(
        w.buyer.token,
        expectOk(
          await seatOrderReq(w.buyer.token, w.event.id, [
            { ticket_type_id: w.seated.id, seats: ["A1"] },
            { ticket_type_id: balcony.id, seats: ["A1"] },
            { ticket_type_id: plain.id, quantity: 1 },
          ]),
          201,
        ).order.id,
      ),
    );
    assert.equal(paid.tickets.length, 3);
    await assertStatuses(w.event.id, w.seated.id, { A1: "sold", A2: "available" }, "main floor");
    await assertStatuses(w.event.id, balcony.id, { A1: "sold", A2: "available" }, "balcony");
  });
});
