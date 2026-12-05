import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { LightMyRequestResponse } from "fastify";
import { buildTicketType } from "../../../src/shared/builders.ts";
import { many, one } from "../../../src/shared/db.ts";
import { newId } from "../../../src/shared/ids.ts";
import type { TicketTypeRow } from "../../../src/shared/serialize.ts";
import { createSeats } from "../../../src/modules/seats/hold.ts";
import { actor, backdate, call, counters, errorCode, shop, startHarness, type Actor, type Harness, type Shop } from "./fixture.ts";

let h: Harness;
before(async () => {
  h = await startHarness();
});
after(() => h.close());

interface Money {
  subtotal_cents: number;
  discount_cents: number;
  fees_cents: number;
  tax_cents: number;
  total_cents: number;
}
interface Ticket {
  id: string;
  code?: string;
  seat: string | null;
  holder_email: string;
  price_paid_cents: number;
  fee_cents: number;
  tax_cents: number;
}
interface Body {
  order: Money & { id: string; status: string; promo_code: string | null; items: { ticket_type_id: string; quantity: number; seats: string[] | null }[] };
  tickets: Ticket[];
}

type Item = { ticket_type_id: string; quantity?: number; seats?: string[] };

function order(a: Actor, eventId: string, items: Item[], promo?: unknown, key: string = newId()): Promise<LightMyRequestResponse> {
  const body = promo === undefined ? { items } : { items, promo_code: promo };
  return call(h.app, a, "POST", `/api/events/${eventId}/orders`, body, { "idempotency-key": key });
}

const pay = (a: Actor, orderId: string) => call(h.app, a, "POST", `/api/orders/${orderId}/pay`, { card_number: "4242424242424242" });

async function seated(s: Shop, labels: string[], o: { priceCents?: number; maxPerOrder?: number } = {}): Promise<TicketTypeRow> {
  const tt = await buildTicketType(h.db, s.event.id, { name: "Seated", quantity: labels.length, priceCents: o.priceCents ?? 1000, maxPerOrder: o.maxPerOrder ?? 10 });
  await h.db.query("UPDATE ticket_types SET seated = true WHERE id = $1", [tt.id]);
  await createSeats(h.db, tt.id, labels);
  return { ...tt, seated: true };
}

async function promo(s: Shop, o: Partial<{ code: string; type: "percent" | "amount"; value: number; max: number | null; types: string[] }> = {}): Promise<string> {
  const id = newId();
  await h.db.query(
    `INSERT INTO promo_codes (id, event_id, org_id, code, discount_type, discount_value, max_redemptions, ticket_type_ids)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [id, s.event.id, s.org.id, o.code ?? "SAVE10", o.type ?? "percent", o.value ?? 10, o.max ?? null, o.types ?? []],
  );
  return id;
}

async function redeemed(promoId: string): Promise<number> {
  const row = await one<{ redeemed: number; n: number }>(
    h.db,
    "SELECT redeemed, (SELECT count(*)::int FROM promo_redemptions WHERE promo_code_id = $1) AS n FROM promo_codes WHERE id = $1",
    [promoId],
  );
  assert.ok(row);
  assert.equal(row.redeemed, row.n, "the counter matches the redemption rows");
  return row.redeemed;
}

async function seatStatus(ttId: string): Promise<Record<string, string>> {
  const rows = await many<{ label: string; status: string }>(h.db, "SELECT label, status FROM seats WHERE ticket_type_id = $1 ORDER BY id", [ttId]);
  return Object.fromEntries(rows.map((r) => [r.label, r.status]));
}

test("a promo order is priced per ticket: percent floor, fee never discounted, tax half up, sums on the order and stored on each ticket", async () => {
  const s = await shop(h.db, { priceCents: 1000 });
  await h.db.query("UPDATE ticket_types SET fee_cents = 150 WHERE id = $1", [s.tt.id]);
  await h.db.query("UPDATE events SET tax_rate_bps = 1300 WHERE id = $1", [s.event.id]);
  const pid = await promo(s, { code: "SAVE10", value: 10 });
  const b = await actor(h.db);
  const res = await order(b, s.event.id, [{ ticket_type_id: s.tt.id, quantity: 2 }], "save10");
  assert.equal(res.statusCode, 201, res.body);
  const body = res.json<Body>();
  assert.deepEqual(
    { ...pick(body.order), promo_code: body.order.promo_code, status: body.order.status },
    { subtotal_cents: 2000, discount_cents: 200, fees_cents: 300, tax_cents: 274, total_cents: 2374, promo_code: "SAVE10", status: "pending" },
  );
  assert.equal(await redeemed(pid), 1);
  await h.db.query("UPDATE ticket_types SET price_cents = 5000, fee_cents = 0 WHERE id = $1", [s.tt.id]);
  await h.db.query("UPDATE events SET tax_rate_bps = 0 WHERE id = $1", [s.event.id]);
  const paid = await pay(b, body.order.id);
  assert.equal(paid.statusCode, 200, paid.body);
  const after = paid.json<Body>();
  assert.equal(after.order.total_cents, 2374);
  for (const t of after.tickets) assert.deepEqual([t.price_paid_cents, t.fee_cents, t.tax_cents, t.seat], [900, 150, 137, null]);
  const entry = await one<{ amount_cents: number }>(h.db, "SELECT amount_cents FROM ledger_entries WHERE order_id = $1", [body.order.id]);
  assert.equal(entry?.amount_cents, 2374);
});

function pick(m: Money): Money {
  return { subtotal_cents: m.subtotal_cents, discount_cents: m.discount_cents, fees_cents: m.fees_cents, tax_cents: m.tax_cents, total_cents: m.total_cents };
}

test("only covered types are discounted, and a code covering no type in the order is 400 invalid_promo_code", async () => {
  const s = await shop(h.db, { priceCents: 1000 });
  const other = await buildTicketType(h.db, s.event.id, { name: "Other", priceCents: 500 });
  await promo(s, { code: "ONLYOTHER", type: "amount", value: 800, types: [other.id] });
  const b = await actor(h.db);
  const miss = await order(b, s.event.id, [{ ticket_type_id: s.tt.id, quantity: 1 }], "onlyother");
  assert.equal(miss.statusCode, 400);
  assert.equal(errorCode(miss), "invalid_promo_code");
  const hit = await order(b, s.event.id, [{ ticket_type_id: s.tt.id, quantity: 1 }, { ticket_type_id: other.id, quantity: 1 }], "OnlyOther");
  assert.equal(hit.statusCode, 201, hit.body);
  assert.deepEqual(pick(hit.json<Body>().order), { subtotal_cents: 1500, discount_cents: 500, fees_cents: 0, tax_cents: 0, total_cents: 1000 });
});

test("price 0 with a fee is a pending order; a promo that brings the total to 0 makes it paid at once with tickets", async () => {
  const s = await shop(h.db, { priceCents: 0 });
  await h.db.query("UPDATE ticket_types SET fee_cents = 100 WHERE id = $1", [s.tt.id]);
  const b = await actor(h.db);
  const pending = await order(b, s.event.id, [{ ticket_type_id: s.tt.id, quantity: 1 }]);
  assert.equal(pending.statusCode, 201);
  assert.equal(pending.json<Body>().order.status, "pending");
  assert.equal(pending.json<Body>().order.total_cents, 100);

  const s2 = await shop(h.db, { priceCents: 700 });
  const pid = await promo(s2, { code: "FREEBIE", type: "amount", value: 5000 });
  const res = await order(b, s2.event.id, [{ ticket_type_id: s2.tt.id, quantity: 2 }], "FREEBIE");
  assert.equal(res.statusCode, 201, res.body);
  const body = res.json<Body>();
  assert.equal(body.order.status, "paid");
  assert.deepEqual(pick(body.order), { subtotal_cents: 1400, discount_cents: 1400, fees_cents: 0, tax_cents: 0, total_cents: 0 });
  assert.equal(body.tickets.length, 2);
  assert.ok(body.tickets.every((t) => typeof t.code === "string" && t.price_paid_cents === 0));
  assert.deepEqual(await counters(h.db, s2.tt.id), { reserved: 0, issued: 2 });
  assert.equal(await redeemed(pid), 1);
});

test("order body errors: promo_code type, malformed and unknown codes, quantity or seats on the wrong kind of type, unknown and repeated seats", async () => {
  const s = await shop(h.db);
  const st = await seated(s, ["A1", "A2"]);
  const b = await actor(h.db);
  const cases: [Item[], unknown, string][] = [
    [[{ ticket_type_id: s.tt.id, quantity: 1 }], 5, "validation_error"],
    [[{ ticket_type_id: s.tt.id, quantity: 1 }], ["X"], "validation_error"],
    [[{ ticket_type_id: s.tt.id, quantity: 1 }], "NOPE1", "invalid_promo_code"],
    [[{ ticket_type_id: s.tt.id, quantity: 1 }], "bad\u0000code", "invalid_promo_code"],
    [[{ ticket_type_id: s.tt.id, quantity: 1 }], "x".repeat(500), "invalid_promo_code"],
    [[{ ticket_type_id: st.id, quantity: 1 }], undefined, "validation_error"],
    [[{ ticket_type_id: s.tt.id, seats: ["A1"] }], undefined, "validation_error"],
    [[{ ticket_type_id: st.id, seats: ["Z9"] }], undefined, "validation_error"],
    [[{ ticket_type_id: st.id, seats: ["A1", "a1"] }], undefined, "validation_error"],
    [[{ ticket_type_id: st.id, seats: ["A1"] }, { ticket_type_id: st.id, seats: ["a1"] }], undefined, "validation_error"],
    [[{ ticket_type_id: st.id, seats: ["A\u00001"] }], undefined, "validation_error"],
    [[{ ticket_type_id: st.id, seats: [] }], undefined, "validation_error"],
    [[{ ticket_type_id: st.id, quantity: 1, seats: ["A1"] }], undefined, "validation_error"],
  ];
  for (const [items, code, expected] of cases) {
    const res = await order(b, s.event.id, items, code);
    assert.equal(res.statusCode, 400, `${JSON.stringify({ items, code })}: ${res.body}`);
    assert.equal(errorCode(res), expected, JSON.stringify({ items, code }));
  }
  assert.deepEqual(await seatStatus(st.id), { A1: "available", A2: "available" });
  const none = await order(b, s.event.id, [{ ticket_type_id: s.tt.id, quantity: 1 }], null);
  assert.equal(none.statusCode, 201);
  assert.equal(none.json<Body>().order.promo_code, null);
});

test("seats: labels match ignoring case, come back as created in the order sent, are held then sold, and max_per_order counts them", async () => {
  const s = await shop(h.db);
  const st = await seated(s, ["A1", "B2", "C3"], { maxPerOrder: 2 });
  const b = await actor(h.db);
  const over = await order(b, s.event.id, [{ ticket_type_id: st.id, seats: ["a1", "b2", "c3"] }]);
  assert.equal(over.statusCode, 400);
  assert.equal(errorCode(over), "max_per_order_exceeded");
  const res = await order(b, s.event.id, [{ ticket_type_id: st.id, seats: ["b2", "a1"] }]);
  assert.equal(res.statusCode, 201, res.body);
  const body = res.json<Body>();
  assert.deepEqual(body.order.items, [{ ticket_type_id: st.id, quantity: 2, unit_price_cents: 1000, seats: ["B2", "A1"] }]);
  assert.deepEqual(await seatStatus(st.id), { A1: "held", B2: "held", C3: "available" });
  assert.deepEqual(await counters(h.db, st.id), { reserved: 2, issued: 0 });
  const paid = await pay(b, body.order.id);
  assert.equal(paid.statusCode, 200, paid.body);
  assert.deepEqual(paid.json<Body>().tickets.map((t) => t.seat).sort(), ["A1", "B2"]);
  assert.deepEqual(await seatStatus(st.id), { A1: "sold", B2: "sold", C3: "available" });
  const plain = await order(b, s.event.id, [{ ticket_type_id: s.tt.id, quantity: 1 }]);
  assert.equal(plain.json<Body>().order.items[0]?.seats, null);
});

test("seat_unavailable rolls back the whole order: no seat held, no redemption, no order", async () => {
  const s = await shop(h.db);
  const st = await seated(s, ["A1", "A2", "A3"]);
  const pid = await promo(s, { code: "SEATS5", max: 5 });
  const first = await actor(h.db);
  assert.equal((await order(first, s.event.id, [{ ticket_type_id: st.id, seats: ["A2"] }])).statusCode, 201);
  const b = await actor(h.db);
  const res = await order(b, s.event.id, [{ ticket_type_id: st.id, seats: ["A1", "A2"] }, { ticket_type_id: s.tt.id, quantity: 1 }], "SEATS5");
  assert.equal(res.statusCode, 409);
  assert.equal(errorCode(res), "seat_unavailable");
  assert.deepEqual(await seatStatus(st.id), { A1: "available", A2: "held", A3: "available" });
  assert.equal(await redeemed(pid), 0);
  assert.deepEqual(await counters(h.db, s.tt.id), { reserved: 0, issued: 0 });
  assert.deepEqual(await counters(h.db, st.id), { reserved: 1, issued: 0 });
  const mine = await one<{ n: number }>(h.db, "SELECT count(*)::int AS n FROM orders WHERE user_id = $1", [b.user.id]);
  assert.equal(mine?.n, 0);
});

test("a cancelled or expired pending order releases its seats and its redemption, and the buyer may use the code again", async () => {
  const s = await shop(h.db);
  const st = await seated(s, ["A1", "A2"]);
  const pid = await promo(s, { code: "AGAIN", max: 1 });
  const b = await actor(h.db);
  const first = await order(b, s.event.id, [{ ticket_type_id: st.id, seats: ["A1"] }], "AGAIN");
  assert.equal(first.statusCode, 201);
  const again = await order(b, s.event.id, [{ ticket_type_id: st.id, seats: ["A2"] }], "AGAIN");
  assert.equal(again.statusCode, 409);
  assert.equal(errorCode(again), "promo_code_already_used");
  const cancelled = await call(h.app, b, "POST", `/api/orders/${first.json<Body>().order.id}/cancel`);
  assert.equal(cancelled.statusCode, 200);
  assert.equal(await redeemed(pid), 0);
  assert.deepEqual(await seatStatus(st.id), { A1: "available", A2: "available" });

  const second = await order(b, s.event.id, [{ ticket_type_id: st.id, seats: ["A1"] }], "AGAIN");
  assert.equal(second.statusCode, 201);
  await backdate(h.db, second.json<Body>().order.id);
  const other = await actor(h.db);
  const third = await order(other, s.event.id, [{ ticket_type_id: s.tt.id, quantity: 1 }], "again");
  assert.equal(third.statusCode, 201, "an expired hold's redemption is reclaimed before the code counts as exhausted");
  assert.equal(await redeemed(pid), 1);
  assert.deepEqual(await seatStatus(st.id), { A1: "available", A2: "available" });
  const status = await one<{ status: string }>(h.db, "SELECT status FROM orders WHERE id = $1", [second.json<Body>().order.id]);
  assert.equal(status?.status, "expired");

  const mineAgain = await order(other, s.event.id, [{ ticket_type_id: st.id, seats: ["A1"] }]);
  await backdate(h.db, third.json<Body>().order.id);
  await backdate(h.db, mineAgain.json<Body>().order.id);
  const retake = await order(other, s.event.id, [{ ticket_type_id: st.id, seats: ["A1"] }], "AGAIN");
  assert.equal(retake.statusCode, 201, "the buyer's own expired order frees the code and the seat");
});

test("a paid order keeps its redemption; a second use by the same buyer is promo_code_already_used, by another buyer promo_code_exhausted", async () => {
  const s = await shop(h.db);
  await promo(s, { code: "ONCE", max: 1 });
  const b = await actor(h.db);
  const first = await order(b, s.event.id, [{ ticket_type_id: s.tt.id, quantity: 3 }], "ONCE");
  assert.equal((await pay(b, first.json<Body>().order.id)).statusCode, 200);
  const mine = await order(b, s.event.id, [{ ticket_type_id: s.tt.id, quantity: 1 }], "once");
  assert.equal(errorCode(mine), "promo_code_already_used");
  const other = await actor(h.db);
  const theirs = await order(other, s.event.id, [{ ticket_type_id: s.tt.id, quantity: 1 }], "ONCE");
  assert.equal(theirs.statusCode, 409);
  assert.equal(errorCode(theirs), "promo_code_exhausted");
});

test("idempotency: the code is part of the body in any case, a replay does not redeem again, seat order does not matter", async () => {
  const s = await shop(h.db);
  const st = await seated(s, ["A1", "A2"]);
  const pid = await promo(s, { code: "KEYED" });
  await promo(s, { code: "OTHER" });
  const b = await actor(h.db);
  const key = newId();
  const items: Item[] = [{ ticket_type_id: st.id, seats: ["A1", "A2"] }];
  const first = await order(b, s.event.id, items, "keyed", key);
  assert.equal(first.statusCode, 201);
  const replay = await order(b, s.event.id, [{ ticket_type_id: st.id, seats: ["a2", "a1"] }], "KEYED", key);
  assert.equal(replay.statusCode, 201);
  assert.deepEqual(replay.json(), first.json());
  assert.equal(await redeemed(pid), 1);
  for (const code of ["OTHER", undefined, null]) {
    const res = await order(b, s.event.id, items, code, key);
    assert.equal(res.statusCode, 409, String(code));
    assert.equal(errorCode(res), "idempotency_conflict");
  }
  const plainKey = newId();
  assert.equal((await order(b, s.event.id, [{ ticket_type_id: s.tt.id, quantity: 1 }], undefined, plainKey)).statusCode, 201);
  const added = await order(b, s.event.id, [{ ticket_type_id: s.tt.id, quantity: 1 }], "OTHER", plainKey);
  assert.equal(errorCode(added), "idempotency_conflict");
});

test("N buyers racing for a code of max k get exactly k orders; one buyer firing it N times gets exactly one", async () => {
  const s = await shop(h.db, { quantity: 1000 });
  const pid = await promo(s, { code: "RACE5", max: 5 });
  const buyers = await Promise.all(Array.from({ length: 20 }, () => actor(h.db)));
  const results = await Promise.all(buyers.map((b) => order(b, s.event.id, [{ ticket_type_id: s.tt.id, quantity: 1 }], "RACE5")));
  assert.equal(results.filter((r) => r.statusCode === 201).length, 5);
  assert.ok(results.every((r) => r.statusCode === 201 || errorCode(r) === "promo_code_exhausted"));
  assert.equal(await redeemed(pid), 5);

  const pid2 = await promo(s, { code: "ONEUSER" });
  const one_ = await actor(h.db);
  const mine = await Promise.all(Array.from({ length: 10 }, () => order(one_, s.event.id, [{ ticket_type_id: s.tt.id, quantity: 1 }], "ONEUSER")));
  assert.equal(mine.filter((r) => r.statusCode === 201).length, 1);
  assert.ok(mine.every((r) => r.statusCode === 201 || errorCode(r) === "promo_code_already_used"));
  assert.equal(await redeemed(pid2), 1);
});

test("overlapping seat requests at once: each seat goes to at most one order and every answer is 201 or 409 seat_unavailable", async () => {
  const s = await shop(h.db);
  const labels = ["A1", "A2", "A3", "A4", "A5", "A6"];
  const st = await seated(s, labels);
  const buyers = await Promise.all(Array.from({ length: 12 }, () => actor(h.db)));
  const results = await Promise.all(
    buyers.map((b, i) => order(b, s.event.id, [{ ticket_type_id: st.id, seats: [labels[i % 6] ?? "A1", labels[(i + 1) % 6] ?? "A2"] }])),
  );
  assert.ok(results.every((r) => r.statusCode === 201 || (r.statusCode === 409 && errorCode(r) === "seat_unavailable")));
  const won = results.filter((r) => r.statusCode === 201).flatMap((r) => r.json<Body>().order.items.flatMap((i) => i.seats ?? []));
  assert.equal(new Set(won).size, won.length);
  const held = Object.values(await seatStatus(st.id)).filter((x) => x === "held").length;
  assert.equal(held, won.length);
  assert.deepEqual(await counters(h.db, st.id), { reserved: won.length, issued: 0 });
});

test("the buyer's order views show a code only on tickets they still hold", async () => {
  const s = await shop(h.db, { priceCents: 1000 });
  const b = await actor(h.db);
  const created = await order(b, s.event.id, [{ ticket_type_id: s.tt.id, quantity: 2 }]);
  const paid = await pay(b, created.json<Body>().order.id);
  const [moved, kept] = paid.json<Body>().tickets;
  assert.ok(moved && kept && moved.code && kept.code);
  const to = `New.Holder.${newId()}@Example.com`;
  await h.db.query("UPDATE tickets SET holder_email = $2, code = $3, transfer_count = 1 WHERE id = $1", [moved.id, to, `fresh-${newId()}`]);
  const detail = await call(h.app, b, "GET", `/api/orders/${created.json<Body>().order.id}`);
  const shown = detail.json<Body>().tickets;
  assert.equal(shown.length, 2);
  const m = shown.find((t) => t.id === moved.id);
  assert.ok(m && !("code" in m));
  assert.equal(m.holder_email, to);
  assert.equal(shown.find((t) => t.id === kept.id)?.code, kept.code);
  assert.ok(!detail.body.includes("fresh-"));

  const list = await call(h.app, b, "GET", "/api/me/orders?limit=100");
  assert.ok(!list.body.includes("fresh-"));
  const listed = list.json<{ items: { id: string; tickets: Ticket[] }[] }>().items.find((o) => o.id === created.json<Body>().order.id);
  assert.deepEqual(listed?.tickets.map((t) => [t.id, "code" in t]).sort(), [[moved.id, false], [kept.id, true]].sort());

  const holder = await actor(h.db, { email: to.toLowerCase() });
  const theirs = await call(h.app, holder, "GET", "/api/me/tickets");
  assert.ok(theirs.body.includes("fresh-"));
  const owner = await call(h.app, s.owner, "GET", `/api/orders/${created.json<Body>().order.id}`);
  assert.equal(owner.statusCode, 200);
  assert.ok(owner.json<Body>().tickets.every((t) => !("code" in t)));
});

test("a seat freed by a cancel goes to the first person on the waitlist as a pending order for that seat, with no promo", async () => {
  const s = await shop(h.db);
  const st = await seated(s, ["A1"]);
  await promo(s, { code: "WAIT" });
  const b = await actor(h.db);
  const held = await order(b, s.event.id, [{ ticket_type_id: st.id, seats: ["A1"] }], "WAIT");
  assert.equal(held.statusCode, 201);
  const w = await actor(h.db);
  assert.equal((await call(h.app, w, "POST", `/api/events/${s.event.id}/ticket-types/${st.id}/waitlist`)).statusCode, 201);
  assert.equal((await call(h.app, b, "POST", `/api/orders/${held.json<Body>().order.id}/cancel`)).statusCode, 200);
  const promoted = await one<{ id: string; status: string; promo_code: string | null; discount_cents: number; seats: string[] | null }>(
    h.db,
    `SELECT o.id, o.status, o.promo_code, o.discount_cents, i.seats FROM orders o JOIN order_items i ON i.order_id = o.id WHERE o.user_id = $1`,
    [w.user.id],
  );
  assert.deepEqual(promoted && { ...promoted, id: undefined }, { id: undefined, status: "pending", promo_code: null, discount_cents: 0, seats: ["A1"] });
  assert.deepEqual(await seatStatus(st.id), { A1: "held" });
});

test("an event cancel releases the redemptions and seats of its pending orders, and keeps those of paid ones", async () => {
  const s = await shop(h.db);
  const st = await seated(s, ["A1", "A2"]);
  const pid = await promo(s, { code: "CANCELME" });
  const pending = await actor(h.db);
  const paidBuyer = await actor(h.db);
  assert.equal((await order(pending, s.event.id, [{ ticket_type_id: st.id, seats: ["A1"] }], "CANCELME")).statusCode, 201);
  const paid = await order(paidBuyer, s.event.id, [{ ticket_type_id: st.id, seats: ["A2"] }], "CANCELME");
  assert.equal((await pay(paidBuyer, paid.json<Body>().order.id)).statusCode, 200);
  assert.equal(await redeemed(pid), 2);
  const res = await call(h.app, s.owner, "POST", `/api/orgs/${s.org.id}/events/${s.event.id}/cancel`);
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(await redeemed(pid), 1);
  const left = await many<{ user_id: string }>(h.db, "SELECT user_id FROM promo_redemptions WHERE promo_code_id = $1", [pid]);
  assert.deepEqual(left.map((r) => r.user_id), [paidBuyer.user.id]);
  assert.deepEqual(await seatStatus(st.id), { A1: "available", A2: "available" });
});
