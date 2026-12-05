import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { deny, ghost, idem, ok, send } from "./http.ts";
import { placedEvent } from "./teams.ts";
import { order, pay, team, unchanged, world } from "./world.ts";

describe("tenancy: error precedence on the addendum routes", { concurrency: 4 }, () => {
  test("C-052 C-609 C-610 C-611 C-684 staff in a team get 404 on an event they do not cover before the 403, 400 or 409 the request would otherwise get, and nothing changes", async () => {
    const w = await world();
    const elsewhere = await team(w.a.owner, w.a.org.id);
    const e = await placedEvent({ org: w.a.org, owner: w.a.owner }, elsewhere, true);
    const sold = await pay(w.a.buyer, (await order(w.a.buyer, e.eventId, e.ttId)).id);
    const ticket = sold.tickets[0];
    assert.ok(ticket?.code);
    const t = w.a.staff2.token;
    const base = `/api/orgs/${w.a.org.id}/events/${e.eventId}`;
    await unchanged(
      [w.a],
      async () => {
        deny(await send("POST", `${base}/promo-codes`, { token: t, body: {} }), 404, "not_found", "promo code with an empty body");
        deny(await send("PATCH", base, { token: t, body: { timezone: "Mars/Olympus_Mons" } }), 404, "not_found", "edit with an unknown zone");
        deny(await send("PATCH", base, { token: t, body: { team_id: w.a.teamId } }), 404, "not_found", "move the event into the caller's team");
        deny(await send("POST", `${base}/cancel`, { token: t }), 404, "not_found", "cancel, which staff could never do");
        deny(await send("POST", `${base}/check-in`, { token: t, body: {} }), 404, "not_found", "check-in with no code");
        deny(await send("POST", `${base}/check-in`, { token: t, body: { code: ticket.code } }), 404, "not_found", "check-in with a real code");
        deny(await send("POST", `/api/orgs/${w.a.org.id}/orders/${sold.order.id}/refunds`, { token: t, idem: idem(), body: { ticket_ids: "all" } }), 404, "not_found", "refund with a bad body");
        deny(await send("GET", `/api/orders/${sold.order.id}`, { token: t }), 404, "not_found", "read the order");
        deny(await send("POST", `/api/orders/${sold.order.id}/pay`, { token: t, body: { card_number: "1234" } }), 404, "not_found", "pay a paid order with a bad card");
      },
      "refused requests",
    );
  });

  test("C-052 C-053 C-054 C-636 C-631 C-662 C-660 staff who may not manage a team get 403 before 400 and 409 on team routes", async () => {
    const w = await world();
    const base = `/api/orgs/${w.a.org.id}/teams/${w.a.teamId}`;
    await team(w.a.owner, w.a.org.id, w.a.teamId);
    for (const p of [w.a.staff, w.a.staff2]) {
      await unchanged(
        [w.a],
        async () => {
          deny(await send("POST", `${base}/members`, { token: p.token, body: { user_id: w.a.staff2.id, role: "member" } }), 403, "forbidden", "add someone already in the team");
          deny(await send("POST", `${base}/members`, { token: p.token, body: { user_id: w.a.staff.id, role: "king" } }), 403, "forbidden", "add with an unknown role");
          deny(await send("DELETE", base, { token: p.token }), 403, "forbidden", "delete a team that has a child");
          deny(await send("PATCH", base, { token: p.token, body: { parent_team_id: w.a.teamId } }), 403, "forbidden", "move a team under itself");
          deny(await send("DELETE", `${base}/members/${w.a.staff2.id}`, { token: p.token }), 403, "forbidden", "remove a member");
        },
        "refused requests",
      );
    }
  });

  test("C-052 C-632 staff who may not manage a team get 404 removing someone who is not in it, before the 403 for the team, as the owner does", async () => {
    const w = await world();
    const base = `/api/orgs/${w.a.org.id}/teams/${w.a.teamId}`;
    await unchanged(
      [w.a],
      async () => {
        for (const id of [w.a.staff.id, w.b.staff2.id, ghost()]) {
          deny(await send("DELETE", `${base}/members/${id}`, { token: w.a.owner.token }), 404, "not_found", "the owner removes someone who is not in the team");
          for (const p of [w.a.staff, w.a.staff2]) deny(await send("DELETE", `${base}/members/${id}`, { token: p.token }), 404, "not_found", `staff ${p === w.a.staff ? "in no team" : "in the team as member"} remove someone who is not in the team`);
        }
      },
      "refused requests",
    );
  });

  test("C-052 C-054 C-631 C-698 C-701 owners get 400 before the 409 a conflict would give on team members and promo codes", async () => {
    const w = await world();
    const t = w.a.owner.token;
    const base = `/api/orgs/${w.a.org.id}`;
    deny(await send("POST", `${base}/teams/${w.a.teamId}/members`, { token: t, body: { user_id: w.a.staff2.id, role: "king" } }), 400, "validation_error", "re-add a team member with an unknown role");
    const promos = ok<{ items: { code: string }[] }>(await send("GET", `${base}/events/${w.a.eventId}/promo-codes`, { token: t }), 200, "promo list").items;
    const taken = promos[0]?.code;
    assert.ok(taken);
    deny(await send("POST", `${base}/events/${w.a.eventId}/promo-codes`, { token: t, body: { code: taken, discount_type: "percent", discount_value: 101 } }), 400, "validation_error", "a taken code with a discount over 100%");
  });

  test("C-052 C-833 C-834 C-840 C-841 C-836 C-837 transfers: 404 for anyone but the holder, then 400 for to_email, then 409 for the ticket's state", async () => {
    const w = await world();
    const s = w.a;
    const two = await pay(s.buyer, (await order(s.buyer, s.eventId, s.ttId, 2)).id);
    const [voided, entered] = two.tickets;
    assert.ok(voided && entered?.code);
    ok(await send("POST", `/api/orgs/${s.org.id}/orders/${two.order.id}/refunds`, { token: s.owner.token, idem: idem(), body: { ticket_ids: [voided.id] } }), 201, "refund one ticket");
    ok(await send("POST", `/api/orgs/${s.org.id}/events/${s.eventId}/check-in`, { token: s.staff.token, body: { code: entered.code } }), 200, "check the other in");
    const path = (id: string) => `/api/tickets/${id}/transfer`;
    for (const p of [s.owner, s.staff, w.b.owner, w.stranger]) {
      for (const id of [voided.id, entered.id]) deny(await send("POST", path(id), { token: p.token, body: { to_email: "not-an-email" } }), 404, "not_found", `transfer by ${p.email}`);
    }
    for (const id of [voided.id, entered.id]) {
      deny(await send("POST", path(id), { token: s.buyer.token, body: { to_email: "not-an-email" } }), 400, "validation_error", "holder sends a bad address");
      deny(await send("POST", path(id), { token: s.buyer.token, body: { to_email: s.buyer.email.toUpperCase() } }), 400, "validation_error", "holder sends their own address in upper case");
      deny(await send("POST", path(id), { token: s.buyer.token, body: {} }), 400, "validation_error", "holder sends no address");
    }
    deny(await send("POST", path(voided.id), { token: s.buyer.token, body: { to_email: `x-${ghost()}@example.com` } }), 409, "ticket_void", "a refunded ticket");
    deny(await send("POST", path(entered.id), { token: s.buyer.token, body: { to_email: `x-${ghost()}@example.com` } }), 409, "ticket_checked_in", "a checked-in ticket");
  });
});
