import { describe, test } from "node:test";
import { deny, ghost, idem, ok, send } from "./http.ts";
import type { Reply } from "./http.ts";
import { freshHold, unchanged, world } from "./world.ts";
import type { Side, World } from "./world.ts";

const BAD_CARD = "1234";

function same(sides: Side[], act: () => Promise<void>): Promise<void> {
  return unchanged(sides, act, "refused requests");
}

type Probe = [string, (token: string | undefined, s: Side, w: World) => Promise<Reply>];

const csv = (): FormData => {
  const f = new FormData();
  f.append("other", "no file here");
  return f;
};
const textFile = (): FormData => {
  const f = new FormData();
  f.append("file", new Blob(["not an image"], { type: "image/png" }), "cover.png");
  return f;
};

const invalidOrgRequests: Probe[] = [
  ["POST events with an empty body", (t, s) => send("POST", `/api/orgs/${s.org.id}/events`, { token: t, body: {} })],
  ["PATCH event with an unknown time zone", (t, s) => send("PATCH", `/api/orgs/${s.org.id}/events/${s.eventId}`, { token: t, body: { timezone: "Mars/Olympus_Mons" } })],
  ["POST ticket type with a negative price", (t, s) => send("POST", `/api/orgs/${s.org.id}/events/${s.eventId}/ticket-types`, { token: t, body: { name: "x", price_cents: -1, quantity: 0 } })],
  ["PATCH ticket type with a string quantity", (t, s) => send("PATCH", `/api/orgs/${s.org.id}/events/${s.eventId}/ticket-types/${s.ttId}`, { token: t, body: { quantity: "lots" } })],
  ["check-in with no code", (t, s) => send("POST", `/api/orgs/${s.org.id}/events/${s.eventId}/check-in`, { token: t, body: {} })],
  ["import without a file field", (t, s) => send("POST", `/api/orgs/${s.org.id}/events/${s.eventId}/attendees/import`, { token: t, form: csv() })],
  ["cover that is not an image", (t, s) => send("PUT", `/api/orgs/${s.org.id}/events/${s.eventId}/cover`, { token: t, form: textFile() })],
  ["events list with limit=0", (t, s) => send("GET", `/api/orgs/${s.org.id}/events?limit=0`, { token: t })],
  ["members list with a forged cursor", (t, s) => send("GET", `/api/orgs/${s.org.id}/members?cursor=forged`, { token: t })],
  ["attendees with limit=-5", (t, s) => send("GET", `/api/orgs/${s.org.id}/events/${s.eventId}/attendees?limit=-5`, { token: t })],
  ["orders list with a forged cursor", (t, s) => send("GET", `/api/orgs/${s.org.id}/orders?cursor=forged`, { token: t })],
  ["POST promo code with discount_value 0", (t, s) => send("POST", `/api/orgs/${s.org.id}/events/${s.eventId}/promo-codes`, { token: t, body: { code: "BAD-ZERO", discount_type: "percent", discount_value: 0 } })],
  ["PATCH promo code changing its code", (t, s) => send("PATCH", `/api/orgs/${s.org.id}/events/${s.eventId}/promo-codes/${s.promoId}`, { token: t, body: { code: "RENAMED" } })],
  ["promo code list with limit=0", (t, s) => send("GET", `/api/orgs/${s.org.id}/events/${s.eventId}/promo-codes?limit=0`, { token: t })],
  ["teams list with a forged cursor", (t, s) => send("GET", `/api/orgs/${s.org.id}/teams?cursor=forged`, { token: t })],
  ["team members list with limit=0", (t, s) => send("GET", `/api/orgs/${s.org.id}/teams/${s.teamId}/members?limit=0`, { token: t })],
];

const invalidOwnerRequests: Probe[] = [
  ["POST members with a bad email and role", (t, s) => send("POST", `/api/orgs/${s.org.id}/members`, { token: t, body: { email: 42, role: "king" } })],
  ["PATCH member with an unknown role", (t, s) => send("PATCH", `/api/orgs/${s.org.id}/members/${s.staff2.id}`, { token: t, body: { role: "king" } })],
  ["refund without a key and with a string ticket_ids", (t, s) => send("POST", `/api/orgs/${s.org.id}/orders/${s.paid.id}/refunds`, { token: t, body: { ticket_ids: "all" } })],
  ["refund with an empty body", (t, s) => send("POST", `/api/orgs/${s.org.id}/orders/${s.paid.id}/refunds`, { token: t, idem: idem(), body: {} })],
  ["webhook with an ftp url and unknown events", (t, s) => send("POST", `/api/orgs/${s.org.id}/webhooks`, { token: t, body: { url: "ftp://example.com/x", events: ["nope"] } })],
  ["webhook pointing at loopback", (t, s) => send("POST", `/api/orgs/${s.org.id}/webhooks`, { token: t, body: { url: "http://127.0.0.1/x", events: ["order.paid"] } })],
  ["ledger with limit=0", (t, s) => send("GET", `/api/orgs/${s.org.id}/ledger?limit=0`, { token: t })],
  ["ledger with a forged cursor", (t, s) => send("GET", `/api/orgs/${s.org.id}/ledger?cursor=forged`, { token: t })],
  ["webhooks list with limit=abc", (t, s) => send("GET", `/api/orgs/${s.org.id}/webhooks?limit=abc`, { token: t })],
  ["deliveries with limit=0", (t, s) => send("GET", `/api/orgs/${s.org.id}/webhooks/${s.webhookId}/deliveries?limit=0`, { token: t })],
  ["root team with an empty name", (t, s) => send("POST", `/api/orgs/${s.org.id}/teams`, { token: t, body: { name: "" } })],
  ["PATCH team with an empty body", (t, s) => send("PATCH", `/api/orgs/${s.org.id}/teams/${s.teamId}`, { token: t, body: {} })],
  ["PATCH team under itself", (t, s) => send("PATCH", `/api/orgs/${s.org.id}/teams/${s.teamId}`, { token: t, body: { parent_team_id: s.teamId } })],
  ["team member with an unknown role", (t, s) => send("POST", `/api/orgs/${s.org.id}/teams/${s.teamId}/members`, { token: t, body: { user_id: s.staff.id, role: "king" } })],
];

describe("tenancy: error precedence", { concurrency: 4 }, () => {
  test("C-051 C-039 no token is 401 before 404 and 400: invalid bodies on ids that do not exist", async () => {
    const w = await world();
    const nowhere: Side = { ...w.a, org: { id: ghost(), slug: "nowhere" }, eventId: ghost(), ttId: ghost(), paid: { ...w.a.paid, id: ghost() }, webhookId: ghost(), teamId: ghost(), promoId: ghost() };
    for (const [label, probe] of [...invalidOrgRequests, ...invalidOwnerRequests]) {
      deny(await probe(undefined, nowhere, w), 401, "unauthenticated", `${label}, no token, unknown ids`);
      deny(await probe(w.loggedOut, w.a, w), 401, "unauthenticated", `${label}, logged-out token, real ids`);
    }
    deny(await send("POST", `/api/events/${ghost()}/orders`, { body: { items: "x" } }), 401, "unauthenticated", "order with no token, no key, bad items, unknown event");
    deny(await send("POST", `/api/orders/${ghost()}/pay`, { body: { card_number: BAD_CARD } }), 401, "unauthenticated", "pay with no token, unknown order, bad card");
    deny(await send("POST", `/api/orders/${w.a.paid.id}/cancel`, {}), 401, "unauthenticated", "cancel a paid order with no token");
    deny(await send("POST", "/api/orgs", { body: { slug: "NOT A SLUG" } }), 401, "unauthenticated", "create org with no token and a bad slug");
  });

  test("C-052 C-144 C-045 a non-member sending invalid input to an org route gets 404 not_found before 403 and 400, and nothing changes", async () => {
    const w = await world();
    await same([w.a], async () => {
      for (const p of [w.b.owner, w.b.staff, w.a.buyer, w.stranger]) {
        for (const [label, probe] of [...invalidOrgRequests, ...invalidOwnerRequests]) deny(await probe(p.token, w.a, w), 404, "not_found", `${label} as ${p.email}`);
      }
    });
  });

  test("C-053 C-674 staff sending invalid input to an owner-only route get 403 forbidden before 400, and nothing changes", async () => {
    const w = await world();
    await same([w.a], async () => {
      for (const [label, probe] of invalidOwnerRequests) deny(await probe(w.a.staff.token, w.a, w), 403, "forbidden", `${label} as staff`);
    });
  });

  test("C-052 C-053 C-674 C-672 staff get 403 forbidden on an existing webhook and its deliveries, 404 not_found when the webhook does not exist", async () => {
    const w = await world();
    const base = `/api/orgs/${w.a.org.id}`;
    deny(await send("DELETE", `${base}/webhooks/${w.a.webhookId}`, { token: w.a.staff.token }), 403, "forbidden", "delete webhook as staff");
    deny(await send("GET", `${base}/webhooks/${w.a.webhookId}/deliveries`, { token: w.a.staff.token }), 403, "forbidden", "deliveries as staff");
    for (const id of [ghost(), w.b.webhookId]) {
      deny(await send("DELETE", `${base}/webhooks/${id}`, { token: w.a.staff.token }), 404, "not_found", "delete a missing or foreign webhook as staff");
      deny(await send("GET", `${base}/webhooks/${id}/deliveries`, { token: w.a.staff.token }), 404, "not_found", "deliveries of a missing or foreign webhook as staff");
    }
    ok(await send("GET", `${base}/webhooks/${w.a.webhookId}/deliveries`, { token: w.a.owner.token }), 200, "the webhook is still there");
  });

  test("C-052 C-053 C-674 C-672 C-202 C-203 staff get 403 forbidden changing or removing a member, 404 not_found for a user who is not a member", async () => {
    const w = await world();
    const base = `/api/orgs/${w.a.org.id}`;
    deny(await send("PATCH", `${base}/members/${w.a.staff2.id}`, { token: w.a.staff.token, body: { role: "owner" } }), 403, "forbidden", "patch member as staff");
    deny(await send("DELETE", `${base}/members/${w.a.staff2.id}`, { token: w.a.staff.token }), 403, "forbidden", "remove member as staff");
    for (const id of [w.stranger.id, w.b.owner.id, ghost()]) {
      deny(await send("PATCH", `${base}/members/${id}`, { token: w.a.staff.token, body: { role: "owner" } }), 404, "not_found", "patch a non-member as staff");
      deny(await send("DELETE", `${base}/members/${id}`, { token: w.a.staff.token }), 404, "not_found", "remove a non-member as staff");
    }
  });

  test("C-052 C-053 C-674 C-671 C-123 staff get 403 forbidden refunding an order or cancelling an event of the org, 404 not_found when it does not exist or is another org's", async () => {
    const w = await world();
    const base = `/api/orgs/${w.a.org.id}`;
    deny(await send("POST", `${base}/orders/${w.a.paid.id}/refunds`, { token: w.a.staff.token, idem: idem(), body: { ticket_ids: [w.a.ticket.id] } }), 403, "forbidden", "refund as staff");
    deny(await send("POST", `${base}/events/${w.a.eventId}/cancel`, { token: w.a.staff.token }), 403, "forbidden", "cancel event as staff");
    for (const id of [ghost(), w.b.paid.id]) {
      deny(await send("POST", `${base}/orders/${id}/refunds`, { token: w.a.staff.token, idem: idem(), body: { ticket_ids: [w.a.ticket.id] } }), 404, "not_found", "refund a missing or foreign order as staff");
    }
    for (const id of [ghost(), w.b.eventId]) deny(await send("POST", `${base}/events/${id}/cancel`, { token: w.a.staff.token }), 404, "not_found", "cancel a missing or foreign event as staff");
  });

  test("C-053 C-054 C-674 staff get 403 forbidden before the 409 a state conflict would give, and nothing changes", async () => {
    const w = await world();
    const t = w.a.staff.token;
    const base = `/api/orgs/${w.a.org.id}`;
    ok(await send("POST", `${base}/events/${w.a.draftId}/cancel`, { token: w.a.owner.token }), 200, "owner cancels the draft");
    await same([w.a], async () => {
      deny(await send("POST", `${base}/events/${w.a.draftId}/cancel`, { token: t }), 403, "forbidden", "staff cancel an already cancelled event");
      deny(await send("POST", `${base}/orders/${w.a.pending.id}/refunds`, { token: t, idem: idem(), body: { ticket_ids: [w.a.ticket.id] } }), 403, "forbidden", "staff refund a pending order");
      deny(await send("POST", `${base}/members`, { token: t, body: { email: w.a.staff2.email, role: "staff" } }), 403, "forbidden", "staff add an existing member");
      deny(await send("PATCH", `${base}/members/${w.a.owner.id}`, { token: t, body: { role: "staff" } }), 403, "forbidden", "staff demote the last owner");
      deny(await send("DELETE", `${base}/members/${w.a.owner.id}`, { token: t }), 403, "forbidden", "staff remove the last owner");
    });
  });

  test("C-675 C-676 C-053 C-054 the event org's owner and staff paying or cancelling a buyer's order get 403, before 400 for a bad card and 409 for a paid order", async () => {
    const w = await world();
    await same([w.a], async () => {
      for (const p of [w.a.owner, w.a.staff]) {
        deny(await send("POST", `/api/orders/${w.a.pending.id}/pay`, { token: p.token, body: { card_number: BAD_CARD } }), 403, "forbidden", "pay pending with a bad card");
        deny(await send("POST", `/api/orders/${w.a.paid.id}/pay`, { token: p.token, body: { card_number: BAD_CARD } }), 403, "forbidden", "pay a paid order with a bad card");
        deny(await send("POST", `/api/orders/${w.a.paid.id}/pay`, { token: p.token, body: {} }), 403, "forbidden", "pay a paid order with no card");
        deny(await send("POST", `/api/orders/${w.a.paid.id}/cancel`, { token: p.token }), 403, "forbidden", "cancel a paid order");
      }
    });
  });

  test("C-052 C-147 C-569 anyone outside the order gets 404 before 400 for a bad card and 409 for a paid order", async () => {
    const w = await world();
    await same([w.a], async () => {
      for (const p of [w.b.owner, w.b.staff, w.b.buyer, w.stranger]) {
        deny(await send("POST", `/api/orders/${w.a.pending.id}/pay`, { token: p.token, body: { card_number: BAD_CARD } }), 404, "not_found", "pay pending with a bad card");
        deny(await send("POST", `/api/orders/${w.a.paid.id}/pay`, { token: p.token, body: { card_number: "4242424242424242" } }), 404, "not_found", "pay a paid order");
        deny(await send("POST", `/api/orders/${w.a.paid.id}/cancel`, { token: p.token }), 404, "not_found", "cancel a paid order");
      }
    });
  });

  test("C-052 C-144 another org's owner gets 404 before the 409 a state conflict would give, and nothing changes", async () => {
    const w = await world();
    const base = `/api/orgs/${w.a.org.id}`;
    const a = w.a.owner.token;
    const bare = ok<{ event: { id: string } }>(
      await send("POST", `${base}/events`, { token: a, body: { title: "No types", timezone: "UTC", starts_at_local: "2031-01-01T10:00", ends_at_local: "2031-01-01T11:00" } }),
      201,
      "event without ticket types",
    ).event.id;
    ok(await send("POST", `${base}/events/${w.a.draftId}/cancel`, { token: a }), 200, "cancel draft");
    ok(await send("POST", `${base}/events/${w.a.eventId}/check-in`, { token: a, body: { code: w.a.ticket.code } }), 200, "check in");
    const t = w.b.owner.token;
    await same([w.a], async () => {
      deny(await send("POST", `${base}/events/${bare}/publish`, { token: t }), 404, "not_found", "publish an event with no ticket types");
      deny(await send("POST", `${base}/events/${w.a.draftId}/cancel`, { token: t }), 404, "not_found", "cancel a cancelled event");
      deny(await send("PATCH", `${base}/events/${w.a.draftId}`, { token: t, body: { title: "x" } }), 404, "not_found", "edit a cancelled event");
      deny(await send("POST", `${base}/events/${w.a.eventId}/check-in`, { token: t, body: { code: w.a.ticket.code } }), 404, "not_found", "check in a checked-in ticket");
      deny(await send("POST", `${base}/members`, { token: t, body: { email: w.a.staff.email, role: "staff" } }), 404, "not_found", "add an existing member");
      deny(await send("DELETE", `${base}/members/${w.a.owner.id}`, { token: t }), 404, "not_found", "remove the last owner");
      deny(await send("POST", `${base}/orders/${w.a.pending.id}/refunds`, { token: t, idem: idem(), body: { ticket_ids: [w.a.ticket.id] } }), 404, "not_found", "refund a pending order");
    });
  });

  test("C-054 C-255 C-258 C-201 C-206 an owner sending invalid input in a conflicting state gets 400 before 409", async () => {
    const w = await world();
    const base = `/api/orgs/${w.a.org.id}`;
    const t = w.a.owner.token;
    ok(await send("POST", `${base}/events/${w.a.draftId}/cancel`, { token: t }), 200, "cancel draft");
    deny(await send("PATCH", `${base}/events/${w.a.draftId}`, { token: t, body: { timezone: "Mars/Olympus_Mons" } }), 400, "validation_error", "edit a cancelled event with a bad zone");
    deny(await send("POST", `${base}/events/${w.a.draftId}/ticket-types`, { token: t, body: { name: "x", price_cents: -1, quantity: 1 } }), 400, "validation_error", "add a bad ticket type to a cancelled event");
    deny(await send("PATCH", `${base}/events/${w.a.draftId}/ticket-types/${w.a.draftTtId}`, { token: t, body: { quantity: 0 } }), 400, "validation_error", "edit a ticket type of a cancelled event to quantity 0");
    deny(await send("POST", `${base}/members`, { token: t, body: { email: w.a.staff.email, role: "king" } }), 400, "validation_error", "add an existing member with an unknown role");
    deny(await send("PATCH", `${base}/members/${w.a.owner.id}`, { token: t, body: { role: "king" } }), 400, "validation_error", "change the last owner to an unknown role");
  });

  test("C-054 C-561 C-343 refunds and payments: invalid input is 400 before the order-state 409", async () => {
    const w = await world();
    const base = `/api/orgs/${w.a.org.id}`;
    deny(await send("POST", `${base}/orders/${w.a.pending.id}/refunds`, { token: w.a.owner.token, idem: idem(), body: { ticket_ids: "all" } }), 400, "validation_error", "refund a pending order with a string");
    deny(await send("POST", `${base}/orders/${w.a.pending.id}/refunds`, { token: w.a.owner.token, body: { ticket_ids: [w.a.ticket.id] } }), 400, "validation_error", "refund a pending order without a key");
    const held = (await freshHold(w.a)).pending;
    ok(await send("POST", `/api/orders/${held.id}/cancel`, { token: w.a.buyer.token }), 200, "buyer cancels");
    deny(await send("POST", `/api/orders/${held.id}/pay`, { token: w.a.buyer.token, body: { card_number: "1234" } }), 400, "invalid_card", "pay a cancelled order with a bad card");
    deny(await send("POST", `/api/orders/${w.a.paid.id}/pay`, { token: w.a.buyer.token, body: { card_number: "1234" } }), 400, "invalid_card", "pay a paid order with a bad card");
  });

  test("C-051 C-052 a logged-out owner's token is 401 on their own org, not 200 or 404", async () => {
    const w = await world();
    const login = ok<{ token: string }>(await send("POST", "/api/auth/login", { body: { email: w.a.owner.email, password: "tenancy-password-1" } }), 200, "login");
    ok(await send("POST", "/api/auth/logout", { token: login.token }), 204, "logout");
    for (const path of [`/api/orgs/${w.a.org.id}`, `/api/orgs/${w.a.org.id}/ledger`, `/api/orgs/${w.a.org.id}/webhooks`, `/api/orders/${w.a.paid.id}`]) {
      deny(await send("GET", path, { token: login.token }), 401, "unauthenticated", `GET ${path} after logout`);
    }
    deny(await send("POST", `/api/orgs/${w.a.org.id}/members`, { token: login.token, body: { email: w.stranger.email, role: "owner" } }), 401, "unauthenticated", "add member after logout");
  });
});
