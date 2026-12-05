import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError, expectOk } from "../lib/http.ts";
import type { Res } from "../lib/http.ts";
import { createEvent, createTicketType, key, order, paidOrder, refundReq, ticketType, world } from "../lib/fixtures.ts";
import type { Event, OrderBody, Ticket, World } from "../lib/fixtures.ts";
import { checkIn } from "../lib/money.ts";
import { csvText, form, gif, importCsv } from "../lib/files.ts";
import { createPromo, patchPromoReq, promoOrderReq, promoPath, readPromo } from "../lib/promos.ts";
import { assertStatuses, labels, seatOrder, seatOrderReq, seatedWorld } from "../lib/seats.ts";
import { addTeamMemberReq, createTeam, createTeamReq, listTeamMembers, patchTeamReq, staffOf } from "../lib/teams.ts";
import type { Team } from "../lib/teams.ts";

const UNKNOWN_ID = "00000000-0000-4000-8000-00000000e0e0";

function cancel(w: World, eventId = w.event.id): Promise<Res<{ event: Event }>> {
  return api<{ event: Event }>("POST", `/api/orgs/${w.org.id}/events/${eventId}/cancel`, { token: w.owner.token });
}

async function ticketStatus(w: World, orderId: string): Promise<Ticket[]> {
  return expectOk(await api<OrderBody>("GET", `/api/orders/${orderId}`, { token: w.buyer.token })).tickets;
}

function only<T>(list: T[], what: string): T {
  const [x] = list;
  assert.ok(x, what);
  return x;
}

describe("error precedence edges: 404 before 400", { concurrency: true }, () => {
  test("C-052 C-310 C-311 C-312 an order for a draft, cancelled or unknown event is 404 even with no key, bad items and an unknown promo code", async () => {
    const w = await world({ publish: false });
    const live = await world();
    expectOk(await cancel(live), 200);
    const bad = { items: [{ ticket_type_id: w.tt.id, quantity: 0 }], promo_code: "NO-SUCH-CODE" };
    for (const eventId of [w.event.id, live.event.id, UNKNOWN_ID]) {
      expectError(await api("POST", `/api/events/${eventId}/orders`, { token: w.buyer.token, body: bad }), 404, "not_found");
      expectError(await api("POST", `/api/events/${eventId}/orders`, { token: w.buyer.token, idem: key(), body: { items: "none" } }), 404, "not_found");
      expectError(
        await api("POST", `/api/events/${eventId}/orders`, { token: w.buyer.token, idem: key(), body: { items: [{ ticket_type_id: w.tt.id, quantity: 11 }] } }),
        404,
        "not_found",
      );
    }
  });

  test("C-052 C-691 C-714 PATCH of a promo code that does not exist, or belongs to another event of the org, is 404 even with a field that cannot change", async () => {
    const w = await world();
    const other = await createEvent(w.owner.token, w.org.id);
    const foreign = await createPromo(w.owner.token, w.org.id, other.id);
    for (const promoId of [UNKNOWN_ID, foreign.id, "not-a-promo-id"]) {
      for (const body of [{ code: "RENAMED" }, { discount_value: 0 }, { active: "yes" }, {}]) {
        expectError(await patchPromoReq(w.staff.token, w.org.id, w.event.id, promoId, body), 404, "not_found");
      }
    }
    const still = await readPromo(w.owner.token, w.org.id, other.id, foreign.id);
    assert.equal(still.code, foreign.code, "the other event's code is unchanged");
  });

  test("C-052 C-202 an owner changing the role of a user who is not a member gets 404 even with an invalid role", async () => {
    const w = await world();
    const stranger = await world();
    for (const userId of [stranger.owner.user.id, UNKNOWN_ID]) {
      for (const body of [{ role: "king" }, { role: 7 }, {}]) {
        expectError(await api("PATCH", `/api/orgs/${w.org.id}/members/${userId}`, { token: w.owner.token, body }), 404, "not_found");
      }
    }
  });

  test("C-052 C-448 C-446 C-444 a void or checked-in ticket of another event is 404 at this event's check-in, not its 409", async () => {
    const a = await world();
    const b = await createEvent(a.owner.token, a.org.id);
    const btt = await createTicketType(a.owner.token, a.org.id, b.id);
    expectOk(await api("POST", `/api/orgs/${a.org.id}/events/${b.id}/publish`, { token: a.owner.token }));
    const paid = await paidOrder(a.buyer.token, b.id, [{ ticket_type_id: btt.id, quantity: 2 }]);
    const [voided, entered] = paid.tickets;
    assert.ok(voided?.code && entered?.code, "two tickets with codes");
    expectOk(await refundReq(a.owner.token, a.org.id, paid.order.id, [voided.id]), 201);
    expectOk(await checkIn(a.staff.token, a.org.id, b.id, entered.code));
    expectError(await checkIn(a.staff.token, a.org.id, a.event.id, voided.code), 404, "not_found");
    expectError(await checkIn(a.staff.token, a.org.id, a.event.id, entered.code), 404, "not_found");
  });

  test("C-052 C-054 C-403 C-405 joining the waitlist of a draft event, or an unknown ticket type, is 404 before not_sold_out", async () => {
    const draft = await world({ publish: false });
    expectError(await api("POST", `/api/events/${draft.event.id}/ticket-types/${draft.tt.id}/waitlist`, { token: draft.buyer.token }), 404, "not_found");
    const live = await world();
    const other = await world();
    for (const ttId of [UNKNOWN_ID, other.tt.id]) {
      expectError(await api("POST", `/api/events/${live.event.id}/ticket-types/${ttId}/waitlist`, { token: live.buyer.token }), 404, "not_found");
    }
  });
});

describe("error precedence edges: 400 before 409", { concurrency: true }, () => {
  test("C-054 C-316 C-314 a line for another event's ticket type is 400 even when another line is sold out, and nothing is held", async () => {
    const w = await world({ tt: { quantity: 1 } });
    const other = await world();
    await order(other.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    const res = await api<OrderBody>("POST", `/api/events/${w.event.id}/orders`, {
      token: w.buyer.token,
      idem: key(),
      body: { items: [{ ticket_type_id: w.tt.id, quantity: 1 }, { ticket_type_id: other.tt.id, quantity: 1 }] },
    });
    expectError(res, 400, "validation_error");
    assert.equal((await ticketType(other.owner.token, other.org.id, other.event.id, other.tt.id)).remaining, other.tt.quantity, "the other event's type holds nothing");
  });

  test("C-054 C-810 C-813 C-814 seats sent for an unseated type are 400 even when the seated line asks for a held seat, and nothing is held", async () => {
    const s = await seatedWorld(labels(4));
    const rival = await world();
    await seatOrder(rival.buyer.token, s.event.id, s.seated.id, ["S1"]);
    const res = await seatOrderReq(s.buyer.token, s.event.id, [
      { ticket_type_id: s.seated.id, seats: ["S1", "S2"] },
      { ticket_type_id: s.tt.id, seats: ["S3"] },
    ]);
    expectError(res, 400, "validation_error");
    await assertStatuses(s.event.id, s.seated.id, { S1: "held", S2: "available", S3: "available" }, "after the refused order");
  });

  test("C-054 C-815 C-318 C-813 more seats than max_per_order is 400 max_per_order_exceeded even when one of them is held", async () => {
    const s = await seatedWorld(labels(5), { max_per_order: 2 });
    const rival = await world();
    await seatOrder(rival.buyer.token, s.event.id, s.seated.id, ["S1"]);
    expectError(await seatOrderReq(s.buyer.token, s.event.id, [{ ticket_type_id: s.seated.id, seats: ["S1", "S2", "S3"] }]), 400, "max_per_order_exceeded");
    expectError(
      await seatOrderReq(s.buyer.token, s.event.id, [
        { ticket_type_id: s.seated.id, seats: ["S2", "S1"] },
        { ticket_type_id: s.seated.id, seats: ["S3"] },
      ]),
      400,
      "max_per_order_exceeded",
    );
    await assertStatuses(s.event.id, s.seated.id, { S2: "available", S3: "available" }, "after the refused orders");
  });

  test("C-054 C-385 C-386 C-387 C-388 a refund naming a ticket of another order is 400 even beside a void or checked-in ticket, and nothing is refunded", async () => {
    const w = await world({ tt: { quantity: 20 } });
    const mine = await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 3 }]);
    const theirs = await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    const [voided, entered, kept] = mine.tickets;
    const foreign = only(theirs.tickets, "the other order's ticket");
    assert.ok(voided && entered?.code && kept, "three tickets");
    expectOk(await refundReq(w.owner.token, w.org.id, mine.order.id, [voided.id]), 201);
    expectOk(await checkIn(w.staff.token, w.org.id, w.event.id, entered.code));
    expectError(await refundReq(w.owner.token, w.org.id, mine.order.id, [voided.id, foreign.id]), 400, "validation_error");
    expectError(await refundReq(w.owner.token, w.org.id, mine.order.id, [entered.id, foreign.id]), 400, "validation_error");
    expectError(await refundReq(w.owner.token, w.org.id, mine.order.id, [kept.id, voided.id, foreign.id]), 400, "validation_error");
    const after = await ticketStatus(w, mine.order.id);
    assert.deepEqual(
      after.map((t) => [t.id, t.status]).sort(),
      [
        [voided.id, "void"],
        [entered.id, "checked_in"],
        [kept.id, "valid"],
      ].sort(),
      "no ticket changed",
    );
    assert.equal(only(await ticketStatus(w, theirs.order.id), "their ticket").status, "valid");
  });

  test("C-054 C-704 C-715 max_redemptions 0 on a used code is 400 (invalid) before 409 max_redemptions_below_used, and the code is unchanged", async () => {
    const w = await world({ tt: { price_cents: 2000, quantity: 50 } });
    const p = await createPromo(w.owner.token, w.org.id, w.event.id, { max_redemptions: 5 });
    for (const buyer of [w.buyer, w.staff]) expectOk(await promoOrderReq(buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }], p.code), 201);
    expectError(await patchPromoReq(w.owner.token, w.org.id, w.event.id, p.id, { max_redemptions: 0 }), 400, "validation_error");
    expectError(await patchPromoReq(w.owner.token, w.org.id, w.event.id, p.id, { max_redemptions: -1 }), 400, "validation_error");
    expectError(await patchPromoReq(w.owner.token, w.org.id, w.event.id, p.id, { max_redemptions: 1, active: "yes" }), 400, "validation_error");
    expectError(await patchPromoReq(w.owner.token, w.org.id, w.event.id, p.id, { max_redemptions: 1, code: "OTHER-CODE" }), 400, "validation_error");
    expectError(await patchPromoReq(w.owner.token, w.org.id, w.event.id, p.id, { max_redemptions: 1 }), 409, "max_redemptions_below_used");
    const now = await readPromo(w.owner.token, w.org.id, w.event.id, p.id);
    assert.equal(now.max_redemptions, 5);
    assert.equal(now.redemptions, 2);
    assert.equal(now.active, true);
  });

  test("C-054 C-693 C-701 C-714 invalid promo bodies on a cancelled event are 400, not the cancelled-event 409", async () => {
    const w = await world();
    const p = await createPromo(w.owner.token, w.org.id, w.event.id);
    expectOk(await cancel(w), 200);
    for (const body of [{ discount_type: "percent", discount_value: 0, code: "ZERO-OFF" }, { discount_type: "percent", discount_value: 10 }, { code: "AB", discount_type: "amount", discount_value: 5 }]) {
      expectError(await api("POST", promoPath(w.org.id, w.event.id), { token: w.owner.token, body }), 400);
    }
    expectError(await patchPromoReq(w.owner.token, w.org.id, w.event.id, p.id, { code: "RENAMED" }), 400, "validation_error");
    expectError(await patchPromoReq(w.owner.token, w.org.id, w.event.id, p.id, { max_redemptions: 0 }), 400, "validation_error");
  });

  test("C-054 C-454 C-478 a bad CSV header and a non-image cover on a cancelled event are 400, not the cancelled-event 409", async () => {
    const w = await world({ tt: { name: "General" } });
    expectOk(await cancel(w), 200);
    expectError(await importCsv(w.staff.token, w.org.id, w.event.id, csvText([["a@example.com", "A", "General"]], ["mail", "who", "kind"])), 400, "validation_error");
    expectError(
      await api("PUT", `/api/orgs/${w.org.id}/events/${w.event.id}/cover`, { token: w.staff.token, raw: form("file", gif(), "cover.png", "image/png") }),
      400,
      "unsupported_media_type",
    );
  });
});

interface Org2 {
  w: World;
  team: Team;
  foreignTeam: Team;
}

async function teamsOf(): Promise<Org2> {
  const w = await world();
  const other = await world();
  const team = await createTeam(w.owner.token, w.org.id);
  const foreignTeam = await createTeam(other.owner.token, other.org.id);
  return { w, team, foreignTeam };
}

const BODY_IDS = (o: Org2): string[] => [UNKNOWN_ID, o.foreignTeam.id, "not-a-team-id", "x".repeat(300)];

describe("ids in a request body, the same way on every route (ambiguities.md, Addendum A: after 403 and 400, before 409)", { concurrency: true }, () => {
  test("C-637 C-638 C-596 a body id that names nothing in this org is 404 on event create and update, team create and update, and team member add", async () => {
    const o = await teamsOf();
    const { w } = o;
    const child = await createTeam(w.owner.token, w.org.id, o.team.id);
    for (const id of BODY_IDS(o)) {
      expectError(await api("POST", `/api/orgs/${w.org.id}/events`, { token: w.owner.token, body: { title: "T", timezone: "UTC", starts_at_local: "2031-01-01T10:00", ends_at_local: "2031-01-01T12:00", team_id: id } }), 404, "not_found");
      expectError(await api("PATCH", `/api/orgs/${w.org.id}/events/${w.event.id}`, { token: w.owner.token, body: { team_id: id } }), 404, "not_found");
      expectError(await createTeamReq(w.owner.token, w.org.id, { name: "Child", parent_team_id: id }), 404, "not_found");
      expectError(await patchTeamReq(w.owner.token, w.org.id, child.id, { parent_team_id: id }), 404, "not_found");
      expectError(await addTeamMemberReq(w.owner.token, w.org.id, o.team.id, id, "member"), 404, "not_found");
    }
  });

  test("C-053 C-637 C-638 C-585 an invalid field beside a body id that names nothing is 400 on every route that takes one", async () => {
    const o = await teamsOf();
    const { w } = o;
    for (const id of [UNKNOWN_ID, o.foreignTeam.id]) {
      expectError(await api("POST", `/api/orgs/${w.org.id}/events`, { token: w.owner.token, body: { timezone: "UTC", starts_at_local: "2031-01-01T10:00", ends_at_local: "2031-01-01T12:00", team_id: id } }), 400);
      expectError(await api("PATCH", `/api/orgs/${w.org.id}/events/${w.event.id}`, { token: w.owner.token, body: { timezone: "Mars/Olympus_Mons", team_id: id } }), 400, "validation_error");
      expectError(await createTeamReq(w.owner.token, w.org.id, { name: "", parent_team_id: id }), 400, "validation_error");
      expectError(await patchTeamReq(w.owner.token, w.org.id, o.team.id, { name: 42, parent_team_id: id }), 400, "validation_error");
      expectError(await addTeamMemberReq(w.owner.token, w.org.id, o.team.id, id, "king"), 400, "validation_error");
    }
  });

  test("C-053 C-636 C-579 staff who may not manage a team get 403 even when the body names a user or parent that does not exist", async () => {
    const o = await teamsOf();
    const { w } = o;
    for (const id of [UNKNOWN_ID, o.foreignTeam.id]) {
      expectError(await addTeamMemberReq(w.staff.token, w.org.id, o.team.id, id, "member"), 403, "forbidden");
      expectError(await patchTeamReq(w.staff.token, w.org.id, o.team.id, { parent_team_id: id }), 403, "forbidden");
    }
    assert.deepEqual(await listTeamMembers(w.owner.token, w.org.id, o.team.id), [], "nobody joined");
  });

  test("C-054 C-638 C-255 a cancelled event PATCHed with a team_id that names nothing is 404, before the event_cancelled 409", async () => {
    const o = await teamsOf();
    const { w } = o;
    expectOk(await cancel(w), 200);
    for (const id of [UNKNOWN_ID, o.foreignTeam.id]) {
      expectError(await api("PATCH", `/api/orgs/${w.org.id}/events/${w.event.id}`, { token: w.owner.token, body: { team_id: id } }), 404, "not_found");
      expectError(await api("PATCH", `/api/orgs/${w.org.id}/events/${w.event.id}`, { token: w.owner.token, body: { title: "Renamed", team_id: id } }), 404, "not_found");
    }
    expectError(await api("PATCH", `/api/orgs/${w.org.id}/events/${w.event.id}`, { token: w.owner.token, body: { title: "Renamed" } }), 409, "event_cancelled");
  });

  test("C-596 C-584 a team member add names an org member by user_id: a registered user outside the org is 404, an org member is 201", async () => {
    const o = await teamsOf();
    const { w } = o;
    const outsider = await world();
    expectError(await addTeamMemberReq(w.owner.token, w.org.id, o.team.id, outsider.buyer.user.id, "member"), 404, "not_found");
    expectError(await addTeamMemberReq(w.owner.token, w.org.id, o.team.id, w.buyer.user.id, "member"), 404, "not_found");
    const s = await staffOf(w.owner, w.org.id);
    expectOk(await addTeamMemberReq(w.owner.token, w.org.id, o.team.id, s.user.id, "member"), 201);
  });
});
