import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError, expectIso, expectOk, expectStatus } from "./lib/http.ts";
import type { Page } from "./lib/http.ts";
import { createEvent, createOrg, createTicketType, futureIso, paidOrder, register, world } from "./lib/fixtures.ts";
import {
  PROMO_FIELDS,
  createPromo,
  createPromoReq,
  freshCode,
  listPromos,
  patchPromoReq,
  promoBody,
  promoOrderReq,
  promoPath,
  promoWorld,
  readPromo,
  redemptions,
} from "./lib/promos.ts";
import type { PromoCode, PromoWorld } from "./lib/promos.ts";
import { addTeamMember, createTeam, placedEvent, staffOf } from "./lib/teams.ts";

async function used(w: PromoWorld, n: number): Promise<void> {
  for (let i = 0; i < n; i++) {
    const b = await register();
    const o = expectOk(await promoOrderReq(b.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }], w.promo.code), 201);
    if (o.order.status !== "paid") expectOk(await api("POST", `/api/orders/${o.order.id}/pay`, { token: b.token, body: { card_number: "4242424242424242" } }));
  }
}

describe("promo code create", () => {
  test("C-686 C-712 C-711 C-707 the owner creates a promo code: 201 {promo_code} with id, redemptions 0, created_at, active true and every field", async () => {
    const w = await world();
    const code = freshCode();
    const res = await createPromoReq(w.owner.token, w.org.id, w.event.id, { code, discount_type: "percent", discount_value: 25 });
    const p = expectOk(res, 201).promo_code;
    for (const f of PROMO_FIELDS) assert.ok(f in p, `promo_code is missing ${f}: ${res.text}`);
    assert.equal(typeof p.id, "string");
    assert.equal(p.code, code);
    assert.equal(p.discount_type, "percent");
    assert.equal(p.discount_value, 25);
    assert.equal(p.redemptions, 0);
    assert.equal(p.active, true);
    assert.equal(p.max_redemptions, null);
    assert.deepEqual(p.ticket_type_ids, []);
    expectIso(p.created_at, "promo_code.created_at");
  });

  test("C-687 C-686 staff of the org create a promo code too", async () => {
    const w = await world();
    const p = expectOk(await createPromoReq(w.staff.token, w.org.id, w.event.id, promoBody({ discount_type: "amount", discount_value: 500 })), 201).promo_code;
    assert.equal(p.discount_type, "amount");
    assert.equal(p.discount_value, 500);
  });

  test("C-687 C-689 C-692 a buyer, another org's owner and a stranger get 404 on every promo route; no token gets 401", async () => {
    const w = await promoWorld();
    const other = await register();
    await createOrg(other.token);
    for (const t of [w.buyer.token, other.token]) {
      expectError(await createPromoReq(t, w.org.id, w.event.id, promoBody()), 404, "not_found");
      expectError(await api("GET", promoPath(w.org.id, w.event.id), { token: t }), 404, "not_found");
      expectError(await patchPromoReq(t, w.org.id, w.event.id, w.promo.id, { active: false }), 404, "not_found");
    }
    expectError(await api("POST", promoPath(w.org.id, w.event.id), { body: promoBody() }), 401, "unauthenticated");
    expectError(await api("GET", promoPath(w.org.id, w.event.id)), 401, "unauthenticated");
    expectError(await api("PATCH", promoPath(w.org.id, w.event.id, w.promo.id), { body: { active: false } }), 401, "unauthenticated");
    assert.equal((await readPromo(w.owner.token, w.org.id, w.event.id, w.promo.id)).active, true);
  });

  test("C-686 a promo code for an event that does not exist, or another org's event, is 404", async () => {
    const w = await world();
    const x = await world();
    expectError(await createPromoReq(w.owner.token, w.org.id, "00000000-0000-4000-8000-00000000abcd", promoBody()), 404, "not_found");
    expectError(await createPromoReq(w.owner.token, w.org.id, x.event.id, promoBody()), 404, "not_found");
  });

  test("C-693 code is required: missing, null, empty or not a string is 400", async () => {
    const w = await world();
    const base = { discount_type: "percent", discount_value: 10 };
    for (const code of [undefined, null, "", 1234, ["ABCD"], { c: "ABCD" }]) {
      const body: Record<string, unknown> = { ...base };
      if (code !== undefined) body.code = code;
      expectError(await createPromoReq(w.owner.token, w.org.id, w.event.id, body), 400, "validation_error");
    }
    assert.equal((await listPromos(w.owner.token, w.org.id, w.event.id)).length, 0);
  });

  test("C-694 C-695 code length: 4 and 32 characters are accepted, 3 and 33 are 400", async () => {
    const w = await world();
    const four = `A${freshCode().slice(-3)}`;
    const thirtyTwo = `L-${freshCode()}`.padEnd(32, "X");
    assert.equal(four.length, 4);
    assert.equal(thirtyTwo.length, 32);
    expectOk(await createPromoReq(w.owner.token, w.org.id, w.event.id, promoBody({ code: four })), 201);
    expectOk(await createPromoReq(w.owner.token, w.org.id, w.event.id, promoBody({ code: thirtyTwo })), 201);
    expectError(await createPromoReq(w.owner.token, w.org.id, w.event.id, promoBody({ code: "ABC" })), 400, "validation_error");
    expectError(await createPromoReq(w.owner.token, w.org.id, w.event.id, promoBody({ code: `${thirtyTwo}Y` })), 400, "validation_error");
  });

  test("C-694 C-695 code characters: letters, digits and hyphens only; spaces, underscores, punctuation and non-ASCII letters are 400", async () => {
    const w = await world();
    expectOk(await createPromoReq(w.owner.token, w.org.id, w.event.id, promoBody({ code: `Ab-9-${freshCode().slice(-4)}` })), 201);
    for (const code of ["SAVE 10", "SAVE_10", "SAVE!10", "SAVE.10", "SÄVE10", "SAVE10\n", " SAVE10", "SAVE'10", "SAVE%10", "SAVE\u000010"]) {
      expectError(await createPromoReq(w.owner.token, w.org.id, w.event.id, promoBody({ code })), 400, "validation_error");
    }
  });

  test("C-696 C-697 a code is returned in upper case, on create, list and update", async () => {
    const w = await world();
    const lower = freshCode().toLowerCase();
    const p = expectOk(await createPromoReq(w.owner.token, w.org.id, w.event.id, promoBody({ code: lower })), 201).promo_code;
    assert.equal(p.code, lower.toUpperCase());
    assert.equal((await readPromo(w.owner.token, w.org.id, w.event.id, p.id)).code, lower.toUpperCase());
    assert.equal(expectOk(await patchPromoReq(w.owner.token, w.org.id, w.event.id, p.id, { active: false })).promo_code.code, lower.toUpperCase());
  });

  test("C-698 C-699 C-868 C-696 a code already used in the event, in any case, is 409 promo_code_taken", async () => {
    const w = await world();
    const code = freshCode();
    await createPromo(w.owner.token, w.org.id, w.event.id, { code });
    expectError(await createPromoReq(w.owner.token, w.org.id, w.event.id, promoBody({ code })), 409, "promo_code_taken");
    expectError(await createPromoReq(w.staff.token, w.org.id, w.event.id, promoBody({ code: code.toLowerCase(), discount_type: "amount", discount_value: 1 })), 409, "promo_code_taken");
    assert.equal((await listPromos(w.owner.token, w.org.id, w.event.id)).length, 1);
  });

  test("C-698 C-699 the same code is free in another event, even of the same org", async () => {
    const w = await world();
    const other = await createEvent(w.owner.token, w.org.id);
    const code = freshCode();
    await createPromo(w.owner.token, w.org.id, w.event.id, { code });
    expectOk(await createPromoReq(w.owner.token, w.org.id, other.id, promoBody({ code })), 201);
    const x = await world();
    expectOk(await createPromoReq(x.owner.token, x.org.id, x.event.id, promoBody({ code })), 201);
  });

  test("C-700 discount_type is required and must be percent or amount", async () => {
    const w = await world();
    for (const t of [undefined, null, "", "PERCENT", "fixed", "free", 1, ["percent"]]) {
      const body: Record<string, unknown> = { code: freshCode(), discount_value: 10 };
      if (t !== undefined) body.discount_type = t;
      expectError(await createPromoReq(w.owner.token, w.org.id, w.event.id, body), 400, "validation_error");
    }
    for (const t of ["percent", "amount"]) expectOk(await createPromoReq(w.owner.token, w.org.id, w.event.id, promoBody({ discount_type: t })), 201);
  });

  test("C-701 C-702 a percent discount_value is 1 to 100: 1 and 100 are accepted, 0, 101 and negatives are 400", async () => {
    const w = await world();
    for (const v of [1, 100]) {
      assert.equal(expectOk(await createPromoReq(w.owner.token, w.org.id, w.event.id, promoBody({ discount_type: "percent", discount_value: v })), 201).promo_code.discount_value, v);
    }
    for (const v of [0, 101, -1, 1000]) {
      expectError(await createPromoReq(w.owner.token, w.org.id, w.event.id, promoBody({ discount_type: "percent", discount_value: v })), 400, "validation_error");
    }
  });

  test("C-701 C-703 an amount discount_value is at least 1 cent: 1 and large values are accepted, 0 and negatives are 400", async () => {
    const w = await world();
    for (const v of [1, 2000, 1_000_000]) {
      assert.equal(expectOk(await createPromoReq(w.owner.token, w.org.id, w.event.id, promoBody({ discount_type: "amount", discount_value: v })), 201).promo_code.discount_value, v);
    }
    for (const v of [0, -1, -2000]) {
      expectError(await createPromoReq(w.owner.token, w.org.id, w.event.id, promoBody({ discount_type: "amount", discount_value: v })), 400, "validation_error");
    }
  });

  test("C-701 discount_value is a required integer: missing, null, a fraction, a string or a boolean is 400", async () => {
    const w = await world();
    for (const discount_type of ["percent", "amount"]) {
      for (const v of [undefined, null, 10.5, "10", true, [10]]) {
        const body: Record<string, unknown> = { code: freshCode(), discount_type };
        if (v !== undefined) body.discount_value = v;
        expectError(await createPromoReq(w.owner.token, w.org.id, w.event.id, body), 400, "validation_error");
      }
    }
  });

  test("C-704 C-705 max_redemptions is optional, at least 1, and null or omitted means unlimited", async () => {
    const w = await world();
    assert.equal((await createPromo(w.owner.token, w.org.id, w.event.id)).max_redemptions, null);
    assert.equal((await createPromo(w.owner.token, w.org.id, w.event.id, { max_redemptions: null })).max_redemptions, null);
    assert.equal((await createPromo(w.owner.token, w.org.id, w.event.id, { max_redemptions: 1 })).max_redemptions, 1);
    assert.equal((await createPromo(w.owner.token, w.org.id, w.event.id, { max_redemptions: 500 })).max_redemptions, 500);
    for (const v of [0, -1, 1.5, "3", true]) {
      expectError(await createPromoReq(w.owner.token, w.org.id, w.event.id, promoBody({ max_redemptions: v })), 400, "validation_error");
    }
  });

  test("C-706 C-707 ticket_type_ids: this event's types are stored; omitted or empty means every type ([])", async () => {
    const w = await world();
    const b = await createTicketType(w.owner.token, w.org.id, w.event.id, { quantity: 5 });
    assert.deepEqual((await createPromo(w.owner.token, w.org.id, w.event.id, { ticket_type_ids: [b.id] })).ticket_type_ids, [b.id]);
    assert.deepEqual([...(await createPromo(w.owner.token, w.org.id, w.event.id, { ticket_type_ids: [w.tt.id, b.id] })).ticket_type_ids].sort(), [w.tt.id, b.id].sort());
    assert.deepEqual((await createPromo(w.owner.token, w.org.id, w.event.id, { ticket_type_ids: [] })).ticket_type_ids, []);
    assert.deepEqual((await createPromo(w.owner.token, w.org.id, w.event.id)).ticket_type_ids, []);
  });

  test("C-708 a ticket type of another event, or of another org, in ticket_type_ids is 400 and nothing is created", async () => {
    const w = await world();
    const other = await createEvent(w.owner.token, w.org.id);
    const otherTt = await createTicketType(w.owner.token, w.org.id, other.id);
    const x = await world();
    expectError(await createPromoReq(w.owner.token, w.org.id, w.event.id, promoBody({ ticket_type_ids: [otherTt.id] })), 400);
    expectError(await createPromoReq(w.owner.token, w.org.id, w.event.id, promoBody({ ticket_type_ids: [w.tt.id, x.tt.id] })), 400);
    assert.equal((await listPromos(w.owner.token, w.org.id, w.event.id)).length, 0);
  });

  test("C-706 ticket_type_ids that is not a list of ids is 400", async () => {
    const w = await world();
    for (const v of [w.tt.id, 5, { id: w.tt.id }, [5], [null]]) {
      expectError(await createPromoReq(w.owner.token, w.org.id, w.event.id, promoBody({ ticket_type_ids: v })), 400, "validation_error");
    }
  });

  test("C-709 starts_at and ends_at are stored as UTC timestamps; bad timestamps are 400", async () => {
    const w = await world();
    const s = futureIso(-3_600_000);
    const e = futureIso(86_400_000);
    const p = await createPromo(w.owner.token, w.org.id, w.event.id, { starts_at: s, ends_at: e });
    expectIso(p.starts_at, "promo_code.starts_at");
    expectIso(p.ends_at, "promo_code.ends_at");
    assert.equal(Date.parse(p.starts_at ?? ""), Date.parse(s));
    assert.equal(Date.parse(p.ends_at ?? ""), Date.parse(e));
    const open = await createPromo(w.owner.token, w.org.id, w.event.id);
    assert.equal(open.starts_at, null);
    assert.equal(open.ends_at, null);
    for (const bad of ["tomorrow", "2031-13-01T00:00:00Z", 12345, true]) {
      expectError(await createPromoReq(w.owner.token, w.org.id, w.event.id, promoBody({ starts_at: bad })), 400, "validation_error");
      expectError(await createPromoReq(w.owner.token, w.org.id, w.event.id, promoBody({ ends_at: bad })), 400, "validation_error");
    }
  });

  test("C-710 ends_at must be after starts_at: equal or earlier is 400, one second later is accepted", async () => {
    const w = await world();
    const s = "2031-01-01T00:00:00Z";
    expectError(await createPromoReq(w.owner.token, w.org.id, w.event.id, promoBody({ starts_at: s, ends_at: s })), 400, "validation_error");
    expectError(await createPromoReq(w.owner.token, w.org.id, w.event.id, promoBody({ starts_at: s, ends_at: "2030-12-31T23:59:59Z" })), 400, "validation_error");
    expectOk(await createPromoReq(w.owner.token, w.org.id, w.event.id, promoBody({ starts_at: s, ends_at: "2031-01-01T00:00:01Z" })), 201);
    assert.equal((await listPromos(w.owner.token, w.org.id, w.event.id)).length, 1);
  });

  test("C-711 active defaults to true and can be created false; a non-boolean active is 400", async () => {
    const w = await world();
    assert.equal((await createPromo(w.owner.token, w.org.id, w.event.id)).active, true);
    assert.equal((await createPromo(w.owner.token, w.org.id, w.event.id, { active: false })).active, false);
    for (const v of ["false", 0, null]) expectError(await createPromoReq(w.owner.token, w.org.id, w.event.id, promoBody({ active: v })), 400, "validation_error");
  });

  test("C-693 C-700 a body that is not a JSON object is 400", async () => {
    const w = await world();
    for (const body of [[], "SAVE10", 10]) expectError(await createPromoReq(w.owner.token, w.org.id, w.event.id, body), 400, "validation_error");
    expectError(await api("POST", promoPath(w.org.id, w.event.id), { token: w.owner.token, raw: "{not json", headers: { "content-type": "application/json" } }), 400, "validation_error");
  });
});

describe("promo code list", () => {
  test("C-688 owner and staff list the event's promo codes: 200 paginated, every code once, none of another event's", async () => {
    const w = await world();
    const other = await createEvent(w.owner.token, w.org.id);
    const made: PromoCode[] = [];
    for (let i = 0; i < 3; i++) made.push(await createPromo(w.owner.token, w.org.id, w.event.id));
    const foreign = await createPromo(w.owner.token, w.org.id, other.id);
    for (const t of [w.owner.token, w.staff.token]) {
      const page = expectOk(await api<Page<PromoCode>>("GET", promoPath(w.org.id, w.event.id), { token: t }));
      assert.ok(Array.isArray(page.items), "list has items");
      assert.ok("next_cursor" in page, "list has next_cursor");
      const all = await listPromos(t, w.org.id, w.event.id);
      assert.deepEqual(all.map((p) => p.id).sort(), made.map((p) => p.id).sort());
      assert.ok(!all.some((p) => p.id === foreign.id));
      for (const p of all) for (const f of PROMO_FIELDS) assert.ok(f in p, `listed promo_code is missing ${f}`);
    }
  });

  test("C-688 the promo list pages with limit and cursor without repeating or losing a code", async () => {
    const w = await world();
    const made: string[] = [];
    for (let i = 0; i < 5; i++) made.push((await createPromo(w.owner.token, w.org.id, w.event.id)).id);
    const first = expectOk(await api<Page<PromoCode>>("GET", `${promoPath(w.org.id, w.event.id)}?limit=2`, { token: w.owner.token }));
    assert.equal(first.items.length, 2);
    assert.ok(first.next_cursor, "a first page of 2 out of 5 has a next_cursor");
    const all = await listPromos(w.owner.token, w.org.id, w.event.id);
    assert.equal(new Set(all.map((p) => p.id)).size, 5);
    assert.deepEqual(all.map((p) => p.id).sort(), made.sort());
  });

  test("C-688 C-712 the list shows the current redemptions count", async () => {
    const w = await promoWorld();
    await used(w, 2);
    assert.equal(await redemptions(w), 2);
  });
});

describe("promo code update", () => {
  test("C-690 C-713 PATCH changes max_redemptions, ends_at and active, each alone or together, and returns 200 {promo_code}", async () => {
    const w = await promoWorld({ starts_at: "2030-01-01T00:00:00Z" });
    let p = expectOk(await patchPromoReq(w.owner.token, w.org.id, w.event.id, w.promo.id, { max_redemptions: 7 })).promo_code;
    assert.equal(p.max_redemptions, 7);
    const end = "2032-02-02T10:00:00Z";
    p = expectOk(await patchPromoReq(w.owner.token, w.org.id, w.event.id, w.promo.id, { ends_at: end })).promo_code;
    assert.equal(Date.parse(p.ends_at ?? ""), Date.parse(end));
    assert.equal(p.max_redemptions, 7);
    p = expectOk(await patchPromoReq(w.owner.token, w.org.id, w.event.id, w.promo.id, { active: false })).promo_code;
    assert.equal(p.active, false);
    p = expectOk(await patchPromoReq(w.owner.token, w.org.id, w.event.id, w.promo.id, { active: true, max_redemptions: 9, ends_at: "2033-01-01T00:00:00Z" })).promo_code;
    assert.equal(p.active, true);
    assert.equal(p.max_redemptions, 9);
    assert.equal(Date.parse(p.ends_at ?? ""), Date.parse("2033-01-01T00:00:00Z"));
    const read = await readPromo(w.owner.token, w.org.id, w.event.id, w.promo.id);
    assert.equal(read.max_redemptions, 9);
    assert.equal(read.active, true);
    assert.equal(read.code, w.promo.code);
    assert.equal(read.discount_value, w.promo.discount_value);
  });

  test("C-691 C-690 staff of the org update a promo code too", async () => {
    const w = await promoWorld();
    assert.equal(expectOk(await patchPromoReq(w.staff.token, w.org.id, w.event.id, w.promo.id, { active: false })).promo_code.active, false);
  });

  test("C-713 C-704 PATCH max_redemptions null makes the code unlimited", async () => {
    const w = await promoWorld({ max_redemptions: 3 });
    assert.equal(expectOk(await patchPromoReq(w.owner.token, w.org.id, w.event.id, w.promo.id, { max_redemptions: null })).promo_code.max_redemptions, null);
  });

  test("C-714 PATCH of any other field is 400 and nothing changes", async () => {
    const w = await promoWorld({ starts_at: "2030-01-01T00:00:00Z" });
    const b = await createTicketType(w.owner.token, w.org.id, w.event.id, { quantity: 5 });
    const others: Record<string, unknown>[] = [
      { code: freshCode() },
      { discount_type: "amount" },
      { discount_value: 50 },
      { starts_at: "2030-06-01T00:00:00Z" },
      { ticket_type_ids: [b.id] },
      { redemptions: 0 },
      { id: "00000000-0000-4000-8000-00000000abcd" },
      { event_id: b.event_id },
      { active: false, code: freshCode() },
      { max_redemptions: 5, discount_value: 99 },
    ];
    for (const body of others) expectError(await patchPromoReq(w.owner.token, w.org.id, w.event.id, w.promo.id, body), 400);
    const read = await readPromo(w.owner.token, w.org.id, w.event.id, w.promo.id);
    assert.deepEqual({ ...read }, { ...w.promo, redemptions: read.redemptions });
  });

  test("C-713 C-714 PATCH with bad values for the editable fields is 400", async () => {
    const w = await promoWorld({ starts_at: "2031-01-01T00:00:00Z" });
    const bad: Record<string, unknown>[] = [
      { max_redemptions: 0 },
      { max_redemptions: -1 },
      { max_redemptions: 2.5 },
      { max_redemptions: "4" },
      { active: "yes" },
      { active: null },
      { ends_at: "not a time" },
      { ends_at: "2031-01-01T00:00:00Z" },
      { ends_at: "2030-12-31T00:00:00Z" },
    ];
    for (const body of bad) expectError(await patchPromoReq(w.owner.token, w.org.id, w.event.id, w.promo.id, body), 400, "validation_error");
    expectError(await patchPromoReq(w.owner.token, w.org.id, w.event.id, w.promo.id, []), 400, "validation_error");
    expectError(await patchPromoReq(w.owner.token, w.org.id, w.event.id, w.promo.id, {}), 400, "validation_error");
  });

  test("C-715 C-871 lowering max_redemptions below the current redemptions is 409 max_redemptions_below_used; equal to it is allowed", async () => {
    const w = await promoWorld({ max_redemptions: 10 });
    await used(w, 2);
    expectError(await patchPromoReq(w.owner.token, w.org.id, w.event.id, w.promo.id, { max_redemptions: 1 }), 409, "max_redemptions_below_used");
    assert.equal((await readPromo(w.owner.token, w.org.id, w.event.id, w.promo.id)).max_redemptions, 10);
    assert.equal(expectOk(await patchPromoReq(w.owner.token, w.org.id, w.event.id, w.promo.id, { max_redemptions: 2 })).promo_code.max_redemptions, 2);
    assert.equal(expectOk(await patchPromoReq(w.owner.token, w.org.id, w.event.id, w.promo.id, { max_redemptions: 3 })).promo_code.max_redemptions, 3);
  });

  test("C-690 PATCH of a promo id that does not exist, or that belongs to another event, is 404", async () => {
    const w = await promoWorld();
    const other = await createEvent(w.owner.token, w.org.id);
    expectError(await patchPromoReq(w.owner.token, w.org.id, w.event.id, "00000000-0000-4000-8000-00000000abcd", { active: false }), 404, "not_found");
    expectError(await patchPromoReq(w.owner.token, w.org.id, other.id, w.promo.id, { active: false }), 404, "not_found");
    const x = await promoWorld();
    expectError(await patchPromoReq(w.owner.token, w.org.id, w.event.id, x.promo.id, { active: false }), 404, "not_found");
    expectError(await patchPromoReq(w.owner.token, x.org.id, x.event.id, x.promo.id, { active: false }), 404, "not_found");
    assert.equal((await readPromo(x.owner.token, x.org.id, x.event.id, x.promo.id)).active, true);
  });

  test("C-716 promo codes cannot be deleted: DELETE is refused and the code stays", async () => {
    const w = await promoWorld();
    const res = await api("DELETE", promoPath(w.org.id, w.event.id, w.promo.id), { token: w.owner.token });
    assert.ok(res.status >= 400 && res.status < 500, `${res.req} must be refused with a 4xx, got ${res.status} ${res.text}`);
    assert.equal((await readPromo(w.owner.token, w.org.id, w.event.id, w.promo.id)).id, w.promo.id);
    expectOk(await promoOrderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }], w.promo.code), 201);
  });

  test("C-716 C-711 setting active false stops the code working, and true makes it work again", async () => {
    const w = await promoWorld();
    expectOk(await patchPromoReq(w.owner.token, w.org.id, w.event.id, w.promo.id, { active: false }));
    expectError(await promoOrderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }], w.promo.code), 400, "invalid_promo_code");
    expectOk(await patchPromoReq(w.owner.token, w.org.id, w.event.id, w.promo.id, { active: true }));
    expectOk(await promoOrderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }], w.promo.code), 201);
  });
});

describe("promo codes and teams", () => {
  test("C-684 C-685 C-687 C-689 C-692 staff in a team get 404 on the promo routes of an event their team does not cover, and use them on one it covers", async () => {
    const owner = await register();
    const org = await createOrg(owner.token);
    const music = await createTeam(owner.token, org.id, null, "Music");
    const sports = await createTeam(owner.token, org.id, null, "Sports");
    const staff = await staffOf(owner, org.id);
    await addTeamMember(owner.token, org.id, sports.id, staff.user.id, "member");
    const covered = await placedEvent(owner.token, org.id, sports.id);
    const hidden = await placedEvent(owner.token, org.id, music.id);
    const hiddenPromo = await createPromo(owner.token, org.id, hidden.event.id);
    expectError(await createPromoReq(staff.token, org.id, hidden.event.id, promoBody()), 404, "not_found");
    expectError(await api("GET", promoPath(org.id, hidden.event.id), { token: staff.token }), 404, "not_found");
    expectError(await patchPromoReq(staff.token, org.id, hidden.event.id, hiddenPromo.id, { active: false }), 404, "not_found");
    assert.equal((await readPromo(owner.token, org.id, hidden.event.id, hiddenPromo.id)).active, true);
    assert.equal((await listPromos(owner.token, org.id, hidden.event.id)).length, 1);
    const mine = expectOk(await createPromoReq(staff.token, org.id, covered.event.id, promoBody()), 201).promo_code;
    assert.equal((await listPromos(staff.token, org.id, covered.event.id)).length, 1);
    expectOk(await patchPromoReq(staff.token, org.id, covered.event.id, mine.id, { max_redemptions: 4 }));
    expectError(await patchPromoReq(staff.token, org.id, covered.event.id, hiddenPromo.id, { active: false }), 404, "not_found");
  });

  test("C-684 C-685 staff in no team and an org owner use the promo routes of a team's event", async () => {
    const owner = await register();
    const org = await createOrg(owner.token);
    const team = await createTeam(owner.token, org.id, null, "Team");
    const plain = await staffOf(owner, org.id);
    const ev = await placedEvent(owner.token, org.id, team.id);
    const p = expectOk(await createPromoReq(plain.token, org.id, ev.event.id, promoBody()), 201).promo_code;
    expectOk(await patchPromoReq(owner.token, org.id, ev.event.id, p.id, { active: false }));
    assert.equal((await listPromos(plain.token, org.id, ev.event.id)).length, 1);
  });
});

describe("promo codes and payments", () => {
  test("C-712 C-732 redemptions on the promo object counts paid orders", async () => {
    const w = await promoWorld();
    await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    assert.equal(await redemptions(w), 0);
    await used(w, 1);
    assert.equal(await redemptions(w), 1);
    expectStatus(await api("GET", promoPath(w.org.id, w.event.id), { token: w.owner.token }), 200);
  });
});
