import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectOk } from "../lib/http.ts";
import { createTicketType, publish, world } from "../lib/fixtures.ts";
import type { EventBody, TicketType } from "../lib/fixtures.ts";
import { createPromoReq, promoBody, promoOrderReq } from "../lib/promos.ts";

const TYPES = 120;

describe("size edges: more items than one page where the spec sets no cap", { concurrency: true }, () => {
  test("C-217 C-238 C-706 an event with 120 ticket types lists every one on its org and public detail, and a code can name all of them", async () => {
    const w = await world({ publish: false, tt: { name: "Type 000" } });
    const made: TicketType[] = [w.tt];
    for (let start = 1; start < TYPES; start += 20) {
      const batch = Array.from({ length: Math.min(20, TYPES - start) }, (_, i) =>
        createTicketType(w.owner.token, w.org.id, w.event.id, { name: `Type ${String(start + i).padStart(3, "0")}`, price_cents: 1000, quantity: 10 }),
      );
      made.push(...(await Promise.all(batch)));
    }
    await publish(w.owner.token, w.org.id, w.event.id);
    const org = expectOk(await api<EventBody>("GET", `/api/orgs/${w.org.id}/events/${w.event.id}`, { token: w.staff.token }));
    assert.equal(org.ticket_types.length, TYPES, "the org detail lists every ticket type");
    const pub = expectOk(await api<EventBody>("GET", `/api/events/${w.event.id}`));
    assert.equal(pub.ticket_types.length, TYPES, "the public detail lists every ticket type");
    assert.deepEqual(new Set(pub.ticket_types.map((t) => t.id)), new Set(made.map((t) => t.id)));
    const ids = made.map((t) => t.id);
    const promo = expectOk(await createPromoReq(w.owner.token, w.org.id, w.event.id, promoBody({ ticket_type_ids: ids, discount_type: "amount", discount_value: 100 })), 201).promo_code;
    assert.equal(new Set(promo.ticket_type_ids).size, TYPES, "the code names all 120 types");
    const last = made[made.length - 1];
    assert.ok(last);
    const o = expectOk(await promoOrderReq(w.buyer.token, w.event.id, [{ ticket_type_id: last.id, quantity: 1 }], promo.code), 201);
    assert.equal(o.order.discount_cents, 100, "the 120th type is discounted");
  });
});
