import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { expectOk } from "../lib/http.ts";
import { paidOrder, refundReq, world } from "../lib/fixtures.ts";
import { myOrders, postOrder } from "../lib/orders.ts";

const PRINTABLE = Array.from({ length: 0x7e - 0x21 + 1 }, (_, i) => String.fromCharCode(0x21 + i)).join("");

describe("Idempotency-Key edges", { concurrency: true }, () => {
  test("C-328 C-329 keys made of every printable ASCII character, and one with an inner space, are accepted and replay", async () => {
    const w = await world();
    const items = [{ ticket_type_id: w.tt.id, quantity: 1 }];
    for (const k of [PRINTABLE, "a b", `${PRINTABLE}${PRINTABLE}${PRINTABLE}`.slice(0, 255), "~", "!"]) {
      const first = expectOk(await postOrder(w.buyer.token, w.event.id, { items }, k), 201);
      const again = expectOk(await postOrder(w.buyer.token, w.event.id, { items }, k), 201);
      assert.equal(again.order.id, first.order.id, `key ${JSON.stringify(k.slice(0, 20))}: the replay is the same order`);
    }
    assert.equal((await myOrders(w.buyer.token)).length, 5, "one order per key");
  });

  test("C-330 C-332 keys that differ only in letter case are different keys", async () => {
    const w = await world();
    const items = [{ ticket_type_id: w.tt.id, quantity: 1 }];
    const upper = expectOk(await postOrder(w.buyer.token, w.event.id, { items }, "Order-Key-ABC"), 201);
    const lower = expectOk(await postOrder(w.buyer.token, w.event.id, { items }, "order-key-abc"), 201);
    assert.notEqual(upper.order.id, lower.order.id);
    assert.equal((await myOrders(w.buyer.token)).length, 2);
  });

  test("C-559 C-561 a refund key made of every printable ASCII character is accepted and replays", async () => {
    const w = await world();
    const paid = await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }]);
    const ids = paid.tickets.map((t) => t.id).slice(0, 1);
    const first = expectOk(await refundReq(w.owner.token, w.org.id, paid.order.id, ids, PRINTABLE), 201);
    const again = expectOk(await refundReq(w.owner.token, w.org.id, paid.order.id, ids, PRINTABLE), 201);
    assert.equal(again.refund.id, first.refund.id);
  });
});
