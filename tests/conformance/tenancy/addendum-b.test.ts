import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { deny, idem, ok, send } from "./http.ts";
import { makeEvent, makeOrg, person, promo, promoCode } from "./world.ts";
import type { Person } from "./world.ts";

interface Promo {
  id: string;
  code: string;
  active: boolean;
  redemptions: number;
}

interface Shop {
  owner: Person;
  org: { id: string };
  one: { eventId: string; ttId: string };
  two: { eventId: string; ttId: string };
}

async function shop(): Promise<Shop> {
  const owner = await person("powner");
  const org = await makeOrg(owner);
  const [one, two] = await Promise.all([makeEvent(owner.token, org.id, true), makeEvent(owner.token, org.id, true)]);
  return { owner, org, one, two };
}

const promoPath = (s: Shop, eventId: string, id = "") => `/api/orgs/${s.org.id}/events/${eventId}/promo-codes${id ? `/${id}` : ""}`;

async function promos(s: Shop, eventId: string): Promise<Promo[]> {
  return ok<{ items: Promo[] }>(await send("GET", `${promoPath(s, eventId)}?limit=100`, { token: s.owner.token }), 200, "list promo codes").items;
}

async function create(s: Shop, eventId: string, code: string): Promise<Promo> {
  return ok<{ promo_code: Promo }>(await send("POST", promoPath(s, eventId), { token: s.owner.token, body: { code, discount_type: "percent", discount_value: 50 } }), 201, "create promo code").promo_code;
}

const seatTt = (labels: string[]) => ({ seats: labels, quantity: undefined });

describe("tenancy: promo codes and seat maps stay inside their event", { concurrency: 3 }, () => {
  test("C-684 C-690 C-049 a promo code of another event of the same org, or of another org, is 404 on PATCH under this event, even for its owner, and stays active", async () => {
    const [a, b] = await Promise.all([shop(), shop()]);
    const [sibling, foreign] = await Promise.all([promo(a.owner.token, a.org.id, a.two.eventId), promo(b.owner.token, b.org.id, b.one.eventId)]);
    deny(await send("PATCH", promoPath(a, a.one.eventId, sibling), { token: a.owner.token, body: { active: false } }), 404, "not_found", "PATCH another event's promo under this event");
    deny(await send("PATCH", promoPath(a, a.one.eventId, foreign), { token: a.owner.token, body: { active: false } }), 404, "not_found", "PATCH another org's promo under this org");
    assert.equal((await promos(a, a.two.eventId)).find((p) => p.id === sibling)?.active, true);
    assert.equal((await promos(b, b.one.eventId)).find((p) => p.id === foreign)?.active, true);
    assert.ok(!(await promos(a, a.one.eventId)).some((p) => p.id === sibling || p.id === foreign), "this event's list holds only its own codes");
  });

  test("C-684 C-688 C-049 an event's promo list holds only that event's codes, never another event's or another org's", async () => {
    const [a, b] = await Promise.all([shop(), shop()]);
    const mine = await create(a, a.one.eventId, promoCode());
    const sibling = await create(a, a.two.eventId, promoCode());
    const foreign = await create(b, b.one.eventId, promoCode());
    const ids = (await promos(a, a.one.eventId)).map((p) => p.id);
    assert.deepEqual(ids, [mine.id]);
    assert.ok(!ids.includes(sibling.id) && !ids.includes(foreign.id));
  });

  test("C-708 C-049 ticket_type_ids naming another org's ticket type is 400 and creates no code", async () => {
    const [a, b] = await Promise.all([shop(), shop()]);
    const code = promoCode();
    deny(
      await send("POST", promoPath(a, a.one.eventId), { token: a.owner.token, body: { code, discount_type: "percent", discount_value: 10, ticket_type_ids: [b.one.ttId] } }),
      400,
      "validation_error",
      "promo code limited to another org's ticket type",
    );
    assert.ok(!(await promos(a, a.one.eventId)).some((p) => p.code === code));
  });

  test("C-720 C-721 C-867 C-049 an order naming a code that exists only on another event or another org is 400 invalid_promo_code, holds nothing and redeems nothing", async () => {
    const [a, b] = await Promise.all([shop(), shop()]);
    const sameCode = promoCode();
    const sibling = await create(a, a.two.eventId, sameCode);
    const foreign = await create(b, b.one.eventId, promoCode());
    const buyer = await person("pbuyer");
    for (const code of [sibling.code, foreign.code]) {
      const r = await send("POST", `/api/events/${a.one.eventId}/orders`, { token: buyer.token, idem: idem(), body: { items: [{ ticket_type_id: a.one.ttId, quantity: 1 }], promo_code: code } });
      deny(r, 400, "invalid_promo_code", `order on one event with a code of ${code === sibling.code ? "another event" : "another org"}`);
    }
    assert.equal((await promos(a, a.two.eventId)).find((p) => p.id === sibling.id)?.redemptions, 0);
    assert.equal((await promos(b, b.one.eventId)).find((p) => p.id === foreign.id)?.redemptions, 0);
    const mine = ok<{ items: unknown[] }>(await send("GET", "/api/me/orders", { token: buyer.token }), 200, "my orders").items;
    assert.equal(mine.length, 0, "a refused order holds nothing");
  });

  test("C-796 C-798 C-799 the seat map is public only for a published event: a draft or cancelled event is 404 to anyone, its own owner included", async () => {
    const owner = await person("sowner");
    const org = await makeOrg(owner);
    const [draft, live, gone] = await Promise.all([
      makeEvent(owner.token, org.id, false, seatTt(["A1", "A2"])),
      makeEvent(owner.token, org.id, true, seatTt(["B1", "B2"])),
      makeEvent(owner.token, org.id, true, seatTt(["C1", "C2"])),
    ]);
    ok(await send("POST", `/api/orgs/${org.id}/events/${gone.eventId}/cancel`, { token: owner.token }), 200, "cancel");
    const anon = ok<{ items: { label: string; status: string }[] }>(await send("GET", `/api/events/${live.eventId}/ticket-types/${live.ttId}/seats`), 200, "public seat map");
    assert.deepEqual(anon.items.map((x) => x.label), ["B1", "B2"]);
    for (const [label, e] of [["a draft", draft], ["a cancelled event", gone]] as const) {
      for (const token of [undefined, owner.token]) {
        deny(await send("GET", `/api/events/${e.eventId}/ticket-types/${e.ttId}/seats`, { token }), 404, "not_found", `seat map of ${label} ${token ? "for its owner" : "without a token"}`);
      }
    }
  });

  test("C-799 C-049 a seated ticket type of another event or another org is 404 under this event's seat map path", async () => {
    const [ownerA, ownerB] = await Promise.all([person("sownera"), person("sownerb")]);
    const [orgA, orgB] = await Promise.all([makeOrg(ownerA), makeOrg(ownerB)]);
    const [one, two, foreign] = await Promise.all([
      makeEvent(ownerA.token, orgA.id, true, seatTt(["A1"])),
      makeEvent(ownerA.token, orgA.id, true, seatTt(["B1"])),
      makeEvent(ownerB.token, orgB.id, true, seatTt(["C1"])),
    ]);
    for (const [label, ttId] of [["another event's", two.ttId], ["another org's", foreign.ttId]] as const) {
      deny(await send("GET", `/api/events/${one.eventId}/ticket-types/${ttId}/seats`), 404, "not_found", `${label} seated type under this event`);
    }
  });
});
