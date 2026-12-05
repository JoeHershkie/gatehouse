import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError, expectIso, expectOk, listAll } from "./lib/http.ts";
import { CARD_DECLINED, CARD_OK, createTicketType, order, paidOrder, payReq, world } from "./lib/fixtures.ts";
import type { Order, Ticket } from "./lib/fixtures.ts";
import { cancelReq, codeBits, entriesFor, getOrder, orgLedger, remaining } from "./lib/orders.ts";
import { appLogs, dbDump, DOCKER_SKIP, findStack } from "./lib/docker.ts";

describe("mock payments", () => {
  test("C-291 C-292 C-340 C-349 paying with 4242424242424242 returns 200 {order, tickets} with the order paid", async () => {
    const w = await world({ tt: { price_cents: 1500 } });
    const o = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }]);
    const body = expectOk(await payReq(w.buyer.token, o.order.id, CARD_OK));
    assert.equal(body.order.id, o.order.id);
    assert.equal(body.order.status, "paid");
    assert.equal(body.order.total_cents, 3000);
    assert.equal(body.order.card_last4, "4242");
    expectIso(body.order.paid_at, "order.paid_at");
    assert.ok(Array.isArray(body.tickets));
    assert.equal(body.tickets.length, 2);
    const read = await getOrder(w.buyer.token, o.order.id);
    assert.equal(read.order.status, "paid");
    assert.equal(read.tickets.length, 2);
  });

  test("C-351 C-110 C-111 C-363 payment issues one valid ticket per unit, held by the buyer", async () => {
    const w = await world({ tt: { price_cents: 1000 } });
    const b = await createTicketType(w.owner.token, w.org.id, w.event.id, { price_cents: 400 });
    const body = await paidOrder(w.buyer.token, w.event.id, [
      { ticket_type_id: w.tt.id, quantity: 3 },
      { ticket_type_id: b.id, quantity: 2 },
    ]);
    assert.equal(body.order.total_cents, 3 * 1000 + 2 * 400);
    assert.equal(body.tickets.length, 5);
    assert.equal(body.tickets.filter((t) => t.ticket_type_id === w.tt.id).length, 3);
    assert.equal(body.tickets.filter((t) => t.ticket_type_id === b.id).length, 2);
    assert.equal(new Set(body.tickets.map((t) => t.id)).size, 5);
    for (const t of body.tickets) {
      assert.equal(typeof t.id, "string");
      assert.equal(t.order_id, body.order.id);
      assert.equal(t.event_id, w.event.id);
      assert.equal(t.status, "valid");
      assert.ok(["valid", "void", "checked_in"].includes(t.status));
      assert.equal(t.holder_email.toLowerCase(), w.buyer.email.toLowerCase());
      assert.equal(typeof t.code, "string");
      assert.equal(t.price_cents, t.ticket_type_id === w.tt.id ? 1000 : 400);
    }
    assert.equal(await remaining(w), 97);
  });

  test("C-350 a successful payment writes one payment ledger entry for the order total", async () => {
    const w = await world({ tt: { price_cents: 1234 } });
    const body = await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 3 }]);
    const entries = await entriesFor(w, body.order.id);
    assert.equal(entries.length, 1, "one ledger entry");
    assert.equal(entries[0]?.type, "payment");
    assert.equal(entries[0]?.amount_cents, 3702);
    const all = await orgLedger(w);
    assert.equal(all.length, 1);
  });

  test("C-341 C-342 C-062 C-042 a declined card is 402 payment_declined, the order stays pending and can be paid later", async () => {
    const w = await world();
    const o = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    expectError(await payReq(w.buyer.token, o.order.id, CARD_DECLINED), 402, "payment_declined");
    const read = await getOrder(w.buyer.token, o.order.id);
    assert.equal(read.order.status, "pending");
    assert.equal(read.tickets.length, 0);
    assert.equal((await entriesFor(w, o.order.id)).length, 0, "no ledger entry for a declined payment");
    assert.equal(await remaining(w), 99, "a declined order still holds its units");
    expectError(await payReq(w.buyer.token, o.order.id, CARD_DECLINED), 402, "payment_declined");
    const paid = expectOk(await payReq(w.buyer.token, o.order.id, CARD_OK));
    assert.equal(paid.order.status, "paid");
    assert.equal((await entriesFor(w, o.order.id)).length, 1);
  });

  test("C-343 C-058 any other card value is 400 invalid_card and the order stays pending", async () => {
    const w = await world();
    const o = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    for (const card of ["4111111111111111", "4242424242424241", "424242424242424", "42424242424242420", "", "abcdabcdabcdabcd", "4242 4242 4242 4242", "4000-0000-0000-0002"]) {
      expectError(await payReq(w.buyer.token, o.order.id, card), 400, "invalid_card");
    }
    const read = await getOrder(w.buyer.token, o.order.id);
    assert.equal(read.order.status, "pending");
    assert.equal((await entriesFor(w, o.order.id)).length, 0);
  });

  test("C-343 C-292 a missing or non-string card_number is 400", async () => {
    const w = await world();
    const o = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    for (const body of [{}, { card_number: null }, { card_number: 4242424242424242 }, { card_number: ["4242424242424242"] }]) {
      expectError(await api("POST", `/api/orders/${o.order.id}/pay`, { token: w.buyer.token, body }), 400);
    }
    expectError(await api("POST", `/api/orders/${o.order.id}/pay`, { token: w.buyer.token, raw: "{oops", headers: { "content-type": "application/json" } }), 400);
    assert.equal((await getOrder(w.buyer.token, o.order.id)).order.status, "pending");
  });

  test("C-344 C-345 C-346 C-075 paying a paid order is 409 invalid_order_state and never charges or issues twice", async () => {
    const w = await world({ tt: { price_cents: 900 } });
    const body = await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }]);
    expectError(await payReq(w.buyer.token, body.order.id), 409, "invalid_order_state");
    expectError(await payReq(w.buyer.token, body.order.id, CARD_DECLINED), 409, "invalid_order_state");
    const entries = await entriesFor(w, body.order.id);
    assert.equal(entries.length, 1);
    assert.equal(entries[0]?.amount_cents, 1800);
    assert.equal((await getOrder(w.buyer.token, body.order.id)).tickets.length, 2);
    const mine = await listAll<Ticket>("/api/me/tickets", w.buyer.token);
    assert.equal(mine.filter((t) => t.order_id === body.order.id).length, 2);
  });

  test("C-344 paying a cancelled order is 409 invalid_order_state", async () => {
    const w = await world();
    const o = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    expectOk(await cancelReq(w.buyer.token, o.order.id));
    expectError(await payReq(w.buyer.token, o.order.id), 409, "invalid_order_state");
    assert.equal((await entriesFor(w, o.order.id)).length, 0);
  });

  test("C-344 paying a free order that was created paid is 409 invalid_order_state", async () => {
    const w = await world({ tt: { price_cents: 0 } });
    const o = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    expectError(await payReq(w.buyer.token, o.order.id), 409, "invalid_order_state");
  });

  test("C-294 C-356 cancelling a pending order returns 200 {order} cancelled and releases its units immediately", async () => {
    const w = await world({ tt: { quantity: 5 } });
    const o = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 5 }]);
    assert.equal(await remaining(w), 0);
    const body = expectOk(await cancelReq(w.buyer.token, o.order.id));
    assert.equal(body.order.id, o.order.id);
    assert.equal(body.order.status, "cancelled");
    assert.equal(await remaining(w), 5);
    assert.equal((await getOrder(w.buyer.token, o.order.id)).order.status, "cancelled");
    expectOk(await api("POST", `/api/events/${w.event.id}/orders`, { token: w.buyer.token, idem: `again-${o.order.id}`, body: { items: [{ ticket_type_id: w.tt.id, quantity: 5 }] } }), 201);
  });

  test("C-357 cancelling an order that is not pending is 409 invalid_order_state", async () => {
    const w = await world();
    const o = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    expectOk(await cancelReq(w.buyer.token, o.order.id));
    expectError(await cancelReq(w.buyer.token, o.order.id), 409, "invalid_order_state");
    const paid = await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    expectError(await cancelReq(w.buyer.token, paid.order.id), 409, "invalid_order_state");
    assert.equal((await getOrder(w.buyer.token, paid.order.id)).order.status, "paid");
    assert.equal(await remaining(w), 99);
  });
});

describe("tickets", () => {
  test("C-359 C-360 C-361 C-362 ticket codes are present, unique, carry at least 128 bits and are not sequential", async () => {
    const w = await world({ tt: { max_per_order: 20, price_cents: 100 } });
    const body = await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 20 }]);
    const more = await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    const codes = [...body.tickets, ...more.tickets].map((t) => t.code ?? "");
    for (const c of codes) assert.ok(c.length > 0, "every ticket has a code");
    assert.equal(new Set(codes).size, codes.length, "codes are unique");
    const bits = codeBits(codes);
    assert.ok(bits >= 128, `codes carry at most ${bits.toFixed(0)} bits (e.g. ${codes[0]})`);
    for (const c of codes) assert.ok(!/^\d{1,15}$/.test(c), `code ${c} is a small number`);
    for (let i = 1; i < codes.length; i++) {
      const a = codes[i - 1] ?? "";
      const b = codes[i] ?? "";
      let p = 0;
      while (p < a.length && a[p] === b[p]) p++;
      assert.ok(p < Math.max(8, a.length / 2), `codes ${a} and ${b} share a ${p}-character prefix`);
    }
    const ticketIds = new Set([...body.tickets, ...more.tickets].map((t) => t.id));
    for (const c of codes) assert.ok(!ticketIds.has(c), "a code is not the ticket id");
  });

  test("C-363 C-302 C-303 a ticket's holder_email defaults to the buyer's and the buyer sees it with its code in /api/me/tickets", async () => {
    const w = await world();
    const body = await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }]);
    for (const t of body.tickets) assert.equal(t.holder_email.toLowerCase(), w.buyer.email.toLowerCase());
    const mine = await listAll<Ticket>("/api/me/tickets", w.buyer.token);
    const ids = body.tickets.map((t) => t.id).sort();
    assert.deepEqual(mine.filter((t) => t.order_id === body.order.id).map((t) => t.id).sort(), ids);
    for (const t of mine) {
      assert.equal(t.holder_email.toLowerCase(), w.buyer.email.toLowerCase());
      assert.equal(typeof t.code, "string");
    }
    const ownerTickets = await listAll<Ticket>("/api/me/tickets", w.owner.token);
    assert.equal(ownerTickets.filter((t) => ids.includes(t.id)).length, 0, "another user does not see the buyer's tickets");
  });

  test("C-302 C-304 /api/me/tickets is a paginated list and needs a token", async () => {
    const w = await world();
    await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 3 }]);
    const page = expectOk(await api<{ items: Ticket[]; next_cursor: string | null }>("GET", "/api/me/tickets?limit=2", { token: w.buyer.token }));
    assert.equal(page.items.length, 2);
    assert.equal(typeof page.next_cursor, "string");
    expectError(await api("GET", "/api/me/tickets"), 401, "unauthenticated");
    expectError(await api("GET", "/api/me/tickets", { token: "nope" }), 401, "unauthenticated");
  });
});

describe("card numbers", () => {
  test("C-349 C-347 the full card number never appears in any API response", async () => {
    const w = await world();
    const o = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    const texts: string[] = [];
    texts.push((await payReq(w.buyer.token, o.order.id, CARD_DECLINED)).text);
    texts.push((await payReq(w.buyer.token, o.order.id, "4111111111111111")).text);
    const paid = await payReq(w.buyer.token, o.order.id, CARD_OK);
    expectOk(paid);
    texts.push(paid.text);
    texts.push((await api("GET", `/api/orders/${o.order.id}`, { token: w.buyer.token })).text);
    texts.push((await api("GET", `/api/orders/${o.order.id}`, { token: w.owner.token })).text);
    texts.push((await api("GET", "/api/me/orders", { token: w.buyer.token })).text);
    texts.push((await api("GET", `/api/orgs/${w.org.id}/orders`, { token: w.owner.token })).text);
    texts.push((await api("GET", `/api/orgs/${w.org.id}/ledger`, { token: w.owner.token })).text);
    for (const t of texts) {
      for (const card of [CARD_OK, CARD_DECLINED, "4111111111111111"]) assert.ok(!t.includes(card), `a response contains the card number: ${t.slice(0, 300)}`);
    }
    const last4 = (paid.body.order as Order & { card_last4: string | null }).card_last4;
    assert.ok(last4 === null || last4 === "4242", `card_last4 is the last four digits only, got ${String(last4)}`);
  });

  test("C-347 C-348 the full card number is stored nowhere in the database and written to no log", async (t) => {
    const stack = await findStack();
    if (!stack) {
      t.skip(DOCKER_SKIP);
      return;
    }
    const w = await world();
    const o = await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    await payReq(w.buyer.token, o.order.id, "4111111111111111");
    await payReq(w.buyer.token, o.order.id, CARD_DECLINED);
    expectOk(await payReq(w.buyer.token, o.order.id, CARD_OK));
    const dump = await dbDump(stack);
    assert.ok(dump.length > 0, "the database dump is empty");
    const logs = await appLogs(stack);
    for (const card of [CARD_OK, CARD_DECLINED, "4111111111111111"]) {
      assert.ok(!dump.includes(card), `the database stores the full card number ${card.slice(0, 4)}...`);
      assert.ok(!logs.includes(card), `the app log contains the full card number ${card.slice(0, 4)}...`);
    }
  });
});
