import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { deny, idem, ok, send, tag } from "./http.ts";
import type { Reply } from "./http.ts";
import { covers, isLead, leads, paidTicket, placedEvent, POSITIONS, staffer, teamName, teamWorld, who } from "./teams.ts";
import type { Placement, Position, TeamWorld } from "./teams.ts";
import { CARD_OK, csvForm, eventBody, order, person, placeIn, pngForm, promo, promoCode, team, ttBody, webhook } from "./world.ts";
import type { Person } from "./world.ts";

interface Cell {
  route: string;
  clauses: string;
  placements: Placement[];
  success: number;
  expect: (p: Position, pl: Placement) => "ok" | 403 | 404;
  run: (tw: TeamWorld, pl: Placement, caller: Person, p: Position) => Promise<{ reply: Reply; after?: (allowed: boolean) => Promise<void> }>;
}

const BOTH: Placement[] = ["teamed", "loose"];
const ORG: Placement[] = ["teamed"];

const view = (p: Position, pl: Placement) => (covers(p, pl) ? "ok" : 404);
const ownerOnly = (p: Position) => (p.owner ? "ok" : 403);
const anyMember = () => "ok" as const;
const leadRight = (p: Position) => (p.owner || isLead(p) ? "ok" : 403);
const teamManager = (p: Position) => (p.owner || (p.role === "lead" && (p.spot === "event" || p.spot === "ancestor")) ? "ok" : 403);

const orgPath = (tw: TeamWorld) => `/api/orgs/${tw.org.id}`;
const evPath = (tw: TeamWorld, pl: Placement, id = tw.placed[pl].eventId) => `${orgPath(tw)}/events/${id}`;

async function list<T>(path: string, token: string): Promise<T[]> {
  const out: T[] = [];
  let cursor: string | null = null;
  const sep = path.includes("?") ? "&" : "?";
  for (let i = 0; i < 100; i++) {
    const page: { items: T[]; next_cursor: string | null } = ok<{ items: T[]; next_cursor: string | null }>(await send("GET", `${path}${sep}limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, { token }), 200, `list ${path}`);
    out.push(...page.items);
    cursor = page.next_cursor;
    if (!cursor) break;
  }
  return out;
}

async function eventField(tw: TeamWorld, id: string, field: string): Promise<unknown> {
  const body = ok<{ event: Record<string, unknown> }>(await send("GET", `${orgPath(tw)}/events/${id}`, { token: tw.owner.token }), 200, "owner reads the event");
  return body.event[field];
}

async function orderStatus(tw: TeamWorld, id: string): Promise<string> {
  return ok<{ order: { status: string } }>(await send("GET", `/api/orders/${id}`, { token: tw.buyer.token }), 200, "buyer reads the order").order.status;
}

async function inTeam(tw: TeamWorld, teamId: string, userId: string): Promise<boolean> {
  const members = await list<{ user: { id: string } }>(`${orgPath(tw)}/teams/${teamId}/members`, tw.owner.token);
  return members.some((m) => m.user.id === userId);
}

async function orgRole(tw: TeamWorld, userId: string): Promise<string | undefined> {
  const members = await list<{ user: { id: string }; role: string }>(`${orgPath(tw)}/members`, tw.owner.token);
  return members.find((m) => m.user.id === userId)?.role;
}

async function hookIds(tw: TeamWorld, token: string): Promise<string[]> {
  return (await list<{ id: string }>(`${orgPath(tw)}/webhooks`, token)).map((h) => h.id);
}

const EVENT_CELLS: Cell[] = [
  {
    route: "GET /api/orgs/{orgId}/events/{eventId}",
    clauses: "C-597 C-599 C-600 C-607 C-608 C-609 C-668 C-219",
    placements: BOTH,
    success: 200,
    expect: view,
    run: async (tw, pl, c) => ({ reply: await send("GET", evPath(tw, pl), { token: c.token }) }),
  },
  {
    route: "PATCH /api/orgs/{orgId}/events/{eventId}",
    clauses: "C-601 C-609 C-669 C-222",
    placements: BOTH,
    success: 200,
    expect: view,
    run: async (tw, pl, c) => {
      const e = await placedEvent(tw, pl === "teamed" ? tw.teams.event : null, false);
      const title = `Retitled ${tag()}`;
      return {
        reply: await send("PATCH", evPath(tw, pl, e.eventId), { token: c.token, body: { title } }),
        after: async (allowed) => assert.equal((await eventField(tw, e.eventId, "title")) === title, allowed, "the title changed exactly when the PATCH was allowed"),
      };
    },
  },
  {
    route: "POST /api/orgs/{orgId}/events/{eventId}/publish",
    clauses: "C-601 C-609 C-669 C-224",
    placements: BOTH,
    success: 200,
    expect: view,
    run: async (tw, pl, c) => {
      const e = await placedEvent(tw, pl === "teamed" ? tw.teams.event : null, false);
      return {
        reply: await send("POST", `${evPath(tw, pl, e.eventId)}/publish`, { token: c.token }),
        after: async (allowed) => assert.equal(await eventField(tw, e.eventId, "status"), allowed ? "published" : "draft"),
      };
    },
  },
  {
    route: "POST /api/orgs/{orgId}/events/{eventId}/cancel",
    clauses: "C-597 C-609 C-674 C-122 C-123 C-226",
    placements: BOTH,
    success: 200,
    expect: (p, pl) => (p.owner ? "ok" : covers(p, pl) ? 403 : 404),
    run: async (tw, pl, c) => {
      const e = await placedEvent(tw, pl === "teamed" ? tw.teams.event : null, true);
      return {
        reply: await send("POST", `${evPath(tw, pl, e.eventId)}/cancel`, { token: c.token }),
        after: async (allowed) => assert.equal(await eventField(tw, e.eventId, "status"), allowed ? "cancelled" : "published"),
      };
    },
  },
  {
    route: "POST /api/orgs/{orgId}/events/{eventId}/ticket-types",
    clauses: "C-601 C-609 C-669 C-229",
    placements: BOTH,
    success: 201,
    expect: view,
    run: async (tw, pl, c) => ({ reply: await send("POST", `${evPath(tw, pl)}/ticket-types`, { token: c.token, body: ttBody({ quantity: 5 }) }) }),
  },
  {
    route: "PATCH /api/orgs/{orgId}/events/{eventId}/ticket-types/{ttId}",
    clauses: "C-601 C-609 C-669 C-232",
    placements: BOTH,
    success: 200,
    expect: view,
    run: async (tw, pl, c) => ({ reply: await send("PATCH", `${evPath(tw, pl)}/ticket-types/${tw.placed[pl].ttId}`, { token: c.token, body: { max_per_order: 10 } }) }),
  },
  {
    route: "POST /api/orgs/{orgId}/events/{eventId}/check-in",
    clauses: "C-611 C-609 C-670 C-426",
    placements: BOTH,
    success: 200,
    expect: view,
    run: async (tw, pl, c) => {
      const { order: o, ticket } = await paidTicket(tw, pl);
      return {
        reply: await send("POST", `${evPath(tw, pl)}/check-in`, { token: c.token, body: { code: ticket.code } }),
        after: async (allowed) => {
          const body = ok<{ tickets: { id: string; status: string }[] }>(await send("GET", `/api/orders/${o.id}`, { token: tw.buyer.token }), 200, "buyer reads the order");
          assert.equal(body.tickets.find((t) => t.id === ticket.id)?.status, allowed ? "checked_in" : "valid");
        },
      };
    },
  },
  {
    route: "GET /api/orgs/{orgId}/events/{eventId}/attendees",
    clauses: "C-612 C-609 C-670 C-430",
    placements: BOTH,
    success: 200,
    expect: view,
    run: async (tw, pl, c) => ({ reply: await send("GET", `${evPath(tw, pl)}/attendees`, { token: c.token }) }),
  },
  {
    route: "POST /api/orgs/{orgId}/events/{eventId}/attendees/import",
    clauses: "C-613 C-609 C-670 C-433",
    placements: BOTH,
    success: 200,
    expect: view,
    run: async (tw, pl, c) => ({ reply: await send("POST", `${evPath(tw, pl)}/attendees/import`, { token: c.token, form: csvForm(tw.placed[pl].ttName) }) }),
  },
  {
    route: "GET /api/orgs/{orgId}/events/{eventId}/attendees.csv",
    clauses: "C-613 C-609 C-670 C-435",
    placements: BOTH,
    success: 200,
    expect: view,
    run: async (tw, pl, c) => ({ reply: await send("GET", `${evPath(tw, pl)}/attendees.csv`, { token: c.token }) }),
  },
  {
    route: "PUT /api/orgs/{orgId}/events/{eventId}/cover",
    clauses: "C-614 C-609 C-670 C-438",
    placements: BOTH,
    success: 200,
    expect: view,
    run: async (tw, pl, c) => ({ reply: await send("PUT", `${evPath(tw, pl)}/cover`, { token: c.token, form: pngForm() }) }),
  },
  {
    route: "POST /api/orgs/{orgId}/events/{eventId}/promo-codes",
    clauses: "C-684 C-685 C-686",
    placements: BOTH,
    success: 201,
    expect: view,
    run: async (tw, pl, c) => ({ reply: await send("POST", `${evPath(tw, pl)}/promo-codes`, { token: c.token, body: { code: promoCode(), discount_type: "percent", discount_value: 5 } }) }),
  },
  {
    route: "GET /api/orgs/{orgId}/events/{eventId}/promo-codes",
    clauses: "C-684 C-685 C-688",
    placements: BOTH,
    success: 200,
    expect: view,
    run: async (tw, pl, c) => ({ reply: await send("GET", `${evPath(tw, pl)}/promo-codes`, { token: c.token }) }),
  },
  {
    route: "PATCH /api/orgs/{orgId}/events/{eventId}/promo-codes/{promoId}",
    clauses: "C-684 C-685 C-690",
    placements: BOTH,
    success: 200,
    expect: view,
    run: async (tw, pl, c) => {
      const id = await promo(tw.owner.token, tw.org.id, tw.placed[pl].eventId);
      return {
        reply: await send("PATCH", `${evPath(tw, pl)}/promo-codes/${id}`, { token: c.token, body: { active: false } }),
        after: async (allowed) => {
          const all = await list<{ id: string; active: boolean }>(`${evPath(tw, pl)}/promo-codes`, tw.owner.token);
          assert.equal(all.find((x) => x.id === id)?.active, !allowed);
        },
      };
    },
  },
  {
    route: "POST /api/orgs/{orgId}/orders/{orderId}/refunds",
    clauses: "C-602 C-605 C-610 C-648 C-677 C-595",
    placements: BOTH,
    success: 201,
    expect: (p, pl) => (p.owner ? "ok" : !covers(p, pl) ? 404 : leads(p, pl) ? "ok" : 403),
    run: async (tw, pl, c) => {
      const { order: o, ticket } = await paidTicket(tw, pl);
      return {
        reply: await send("POST", `${orgPath(tw)}/orders/${o.id}/refunds`, { token: c.token, idem: idem(), body: { ticket_ids: [ticket.id] } }),
        after: async (allowed) => assert.equal(await orderStatus(tw, o.id), allowed ? "refunded" : "paid"),
      };
    },
  },
  {
    route: "GET /api/orders/{orderId}",
    clauses: "C-610 C-673 C-297",
    placements: BOTH,
    success: 200,
    expect: view,
    run: async (tw, pl, c) => ({ reply: await send("GET", `/api/orders/${tw.placed[pl].paid.id}`, { token: c.token }) }),
  },
  {
    route: "POST /api/orders/{orderId}/pay",
    clauses: "C-610 C-675 C-147",
    placements: BOTH,
    success: 200,
    expect: (p, pl) => (covers(p, pl) ? 403 : 404),
    run: async (tw, pl, c) => {
      const o = await order(tw.buyer, tw.placed[pl].eventId, tw.placed[pl].ttId);
      return {
        reply: await send("POST", `/api/orders/${o.id}/pay`, { token: c.token, body: { card_number: CARD_OK } }),
        after: async () => assert.equal(await orderStatus(tw, o.id), "pending"),
      };
    },
  },
  {
    route: "POST /api/orders/{orderId}/cancel",
    clauses: "C-610 C-676 C-147",
    placements: BOTH,
    success: 200,
    expect: (p, pl) => (covers(p, pl) ? 403 : 404),
    run: async (tw, pl, c) => {
      const o = await order(tw.buyer, tw.placed[pl].eventId, tw.placed[pl].ttId);
      return {
        reply: await send("POST", `/api/orders/${o.id}/cancel`, { token: c.token }),
        after: async () => assert.equal(await orderStatus(tw, o.id), "pending"),
      };
    },
  },
  {
    route: "PATCH /api/orgs/{orgId}/events/{eventId} moving team_id",
    clauses: "C-643 C-644 C-645 C-646 C-647 C-609",
    placements: BOTH,
    success: 200,
    expect: (p, pl) => (p.owner ? "ok" : !covers(p, pl) ? 404 : leads(p, pl) ? "ok" : 403),
    run: async (tw, pl, c) => {
      const from = pl === "teamed" ? tw.teams.event : null;
      const to = pl === "teamed" ? tw.teams.child : tw.teams.event;
      const e = await placedEvent(tw, from, false);
      return {
        reply: await send("PATCH", evPath(tw, pl, e.eventId), { token: c.token, body: { team_id: to } }),
        after: async (allowed) => assert.equal(await eventField(tw, e.eventId, "team_id"), allowed ? to : from),
      };
    },
  },
  {
    route: "POST /api/orgs/{orgId}/events with team_id",
    clauses: "C-639 C-640 C-641 C-642 C-587",
    placements: BOTH,
    success: 201,
    expect: (p, pl) => (covers(p, pl) ? "ok" : 403),
    run: async (tw, pl, c) => {
      const teamId = pl === "teamed" ? tw.teams.event : null;
      const title = `Matrix created ${tag()}`;
      return {
        reply: await send("POST", `${orgPath(tw)}/events`, { token: c.token, body: { ...eventBody(), title, team_id: teamId } }),
        after: async (allowed) => {
          const events = await list<{ title: string }>(`${orgPath(tw)}/events`, tw.owner.token);
          assert.equal(events.some((e) => e.title === title), allowed, "the event exists exactly when the create was allowed");
        },
      };
    },
  },
];

const ORG_CELLS: Cell[] = [
  { route: "GET /api/orgs/{orgId}", clauses: "C-597 C-606 C-168", placements: ORG, success: 200, expect: anyMember, run: async (tw, _pl, c) => ({ reply: await send("GET", orgPath(tw), { token: c.token }) }) },
  { route: "GET /api/orgs/{orgId}/members", clauses: "C-597 C-606 C-170", placements: ORG, success: 200, expect: anyMember, run: async (tw, _pl, c) => ({ reply: await send("GET", `${orgPath(tw)}/members`, { token: c.token }) }) },
  {
    route: "GET /api/orgs/{orgId}/events",
    clauses: "C-615 C-668 C-216",
    placements: ORG,
    success: 200,
    expect: anyMember,
    run: async (tw, _pl, c, p) => ({
      reply: await send("GET", `${orgPath(tw)}/events?limit=100`, { token: c.token }),
      after: async (allowed) => {
        if (!allowed) return;
        const ids = (await list<{ id: string }>(`${orgPath(tw)}/events`, c.token)).map((e) => e.id);
        for (const pl of BOTH) assert.equal(ids.includes(tw.placed[pl].eventId), covers(p, pl), `${pl} event listed exactly when covered`);
      },
    }),
  },
  {
    route: "GET /api/orgs/{orgId}/orders",
    clauses: "C-616 C-673 C-307",
    placements: ORG,
    success: 200,
    expect: anyMember,
    run: async (tw, _pl, c, p) => ({
      reply: await send("GET", `${orgPath(tw)}/orders?limit=100`, { token: c.token }),
      after: async (allowed) => {
        if (!allowed) return;
        const ids = (await list<{ id: string }>(`${orgPath(tw)}/orders`, c.token)).map((o) => o.id);
        for (const pl of BOTH) assert.equal(ids.includes(tw.placed[pl].paid.id), covers(p, pl), `${pl} order listed exactly when its event is covered`);
      },
    }),
  },
  {
    route: "GET /api/orgs/{orgId}/ledger",
    clauses: "C-603 C-617 C-649 C-678 C-595",
    placements: ORG,
    success: 200,
    expect: leadRight,
    run: async (tw, _pl, c, p) => ({
      reply: await send("GET", `${orgPath(tw)}/ledger`, { token: c.token }),
      after: async (allowed) => {
        if (!allowed) return;
        const ids = (await list<{ order_id: string }>(`${orgPath(tw)}/ledger`, c.token)).map((e) => e.order_id);
        for (const pl of BOTH) assert.equal(ids.includes(tw.placed[pl].paid.id), p.owner || leads(p, pl), `${pl} payment in the ledger exactly when the caller owns or leads its event`);
      },
    }),
  },
  {
    route: "POST /api/orgs/{orgId}/webhooks",
    clauses: "C-604 C-651 C-680",
    placements: ORG,
    success: 201,
    expect: leadRight,
    run: async (tw, _pl, c) => ({ reply: await send("POST", `${orgPath(tw)}/webhooks`, { token: c.token, body: { url: `https://example.com/matrix/${tag()}`, events: ["order.paid"] } }) }),
  },
  {
    route: "GET /api/orgs/{orgId}/webhooks",
    clauses: "C-653 C-681 C-651",
    placements: ORG,
    success: 200,
    expect: leadRight,
    run: async (tw, _pl, c, p) => ({
      reply: await send("GET", `${orgPath(tw)}/webhooks`, { token: c.token }),
      after: async (allowed) => {
        if (allowed) assert.equal((await hookIds(tw, c.token)).includes(tw.hookId), p.owner, "the owner's webhook is listed exactly for owners");
      },
    }),
  },
  {
    route: "DELETE /api/orgs/{orgId}/webhooks/{webhookId} of the owner's webhook",
    clauses: "C-654 C-682 C-052",
    placements: ORG,
    success: 204,
    expect: (p) => (p.owner ? "ok" : isLead(p) ? 404 : 403),
    run: async (tw, _pl, c) => {
      const id = await webhook(tw.owner, tw.org.id);
      return {
        reply: await send("DELETE", `${orgPath(tw)}/webhooks/${id}`, { token: c.token }),
        after: async (allowed) => assert.equal((await hookIds(tw, tw.owner.token)).includes(id), !allowed),
      };
    },
  },
  {
    route: "GET /api/orgs/{orgId}/webhooks/{webhookId}/deliveries of the owner's webhook",
    clauses: "C-683 C-654",
    placements: ORG,
    success: 200,
    expect: (p) => (p.owner ? "ok" : isLead(p) ? 404 : 403),
    run: async (tw, _pl, c) => ({ reply: await send("GET", `${orgPath(tw)}/webhooks/${tw.hookId}/deliveries`, { token: c.token }) }),
  },
  {
    route: "DELETE /api/orgs/{orgId}/webhooks/{webhookId} of a lead's webhook",
    clauses: "C-653 C-654 C-682",
    placements: ORG,
    success: 204,
    expect: (p) => (p.owner || p.key === "lead@event" ? "ok" : isLead(p) ? 404 : 403),
    run: async (tw, _pl, c) => {
      const lead = tw.people.get("lead@event");
      assert.ok(lead);
      const id = ok<{ webhook: { id: string } }>(
        await send("POST", `${orgPath(tw)}/webhooks`, { token: lead.token, body: { url: `https://example.com/lead/${tag()}`, events: ["order.paid"] } }),
        201,
        "a lead creates a webhook",
      ).webhook.id;
      return {
        reply: await send("DELETE", `${orgPath(tw)}/webhooks/${id}`, { token: c.token }),
        after: async (allowed) => assert.equal((await hookIds(tw, tw.owner.token)).includes(id), !allowed),
      };
    },
  },
  {
    route: "POST /api/orgs/{orgId}/members",
    clauses: "C-131 C-133 C-173 C-597",
    placements: ORG,
    success: 201,
    expect: ownerOnly,
    run: async (tw, _pl, c) => {
      const newcomer = await person("newcomer");
      return {
        reply: await send("POST", `${orgPath(tw)}/members`, { token: c.token, body: { email: newcomer.email, role: "owner" } }),
        after: async (allowed) => assert.equal(await orgRole(tw, newcomer.id), allowed ? "owner" : undefined),
      };
    },
  },
  {
    route: "PATCH /api/orgs/{orgId}/members/{userId} promoting other staff",
    clauses: "C-131 C-133 C-175",
    placements: ORG,
    success: 200,
    expect: ownerOnly,
    run: async (tw, _pl, c) => {
      const target = await staffer(tw, "promoted");
      return {
        reply: await send("PATCH", `${orgPath(tw)}/members/${target.id}`, { token: c.token, body: { role: "owner" } }),
        after: async (allowed) => assert.equal(await orgRole(tw, target.id), allowed ? "owner" : "staff"),
      };
    },
  },
  {
    route: "PATCH /api/orgs/{orgId}/members/{userId} on the caller's own membership",
    clauses: "C-131 C-133 C-175",
    placements: ORG,
    success: 200,
    expect: ownerOnly,
    run: async (tw, _pl, c, p) => ({
      reply: await send("PATCH", `${orgPath(tw)}/members/${c.id}`, { token: c.token, body: { role: "owner" } }),
      after: async () => assert.equal(await orgRole(tw, c.id), p.owner ? "owner" : p.outside ? undefined : "staff"),
    }),
  },
  {
    route: "DELETE /api/orgs/{orgId}/members/{userId}",
    clauses: "C-131 C-133 C-177",
    placements: ORG,
    success: 204,
    expect: ownerOnly,
    run: async (tw, _pl, c) => {
      const target = await staffer(tw, "removed");
      return {
        reply: await send("DELETE", `${orgPath(tw)}/members/${target.id}`, { token: c.token }),
        after: async (allowed) => assert.equal(await orgRole(tw, target.id), allowed ? undefined : "staff"),
      };
    },
  },
  { route: "GET /api/orgs/{orgId}/teams", clauses: "C-574 C-576", placements: ORG, success: 200, expect: anyMember, run: async (tw, _pl, c) => ({ reply: await send("GET", `${orgPath(tw)}/teams`, { token: c.token }) }) },
  {
    route: "GET /api/orgs/{orgId}/teams/{teamId}/members",
    clauses: "C-582 C-583",
    placements: ORG,
    success: 200,
    expect: anyMember,
    run: async (tw, _pl, c) => ({ reply: await send("GET", `${orgPath(tw)}/teams/${tw.teams.event}/members`, { token: c.token }) }),
  },
  {
    route: "POST /api/orgs/{orgId}/teams for a root team",
    clauses: "C-621 C-572 C-636",
    placements: ORG,
    success: 201,
    expect: ownerOnly,
    run: async (tw, _pl, c) => {
      const name = teamName();
      return {
        reply: await send("POST", `${orgPath(tw)}/teams`, { token: c.token, body: { name } }),
        after: async (allowed) => assert.equal((await list<{ name: string }>(`${orgPath(tw)}/teams`, tw.owner.token)).some((t) => t.name === name), allowed),
      };
    },
  },
  {
    route: "POST /api/orgs/{orgId}/teams for a child of the event's team",
    clauses: "C-622 C-623 C-636",
    placements: ORG,
    success: 201,
    expect: teamManager,
    run: async (tw, _pl, c) => {
      const name = teamName();
      return {
        reply: await send("POST", `${orgPath(tw)}/teams`, { token: c.token, body: { name, parent_team_id: tw.teams.event } }),
        after: async (allowed) => assert.equal((await list<{ name: string }>(`${orgPath(tw)}/teams`, tw.owner.token)).some((t) => t.name === name), allowed),
      };
    },
  },
  {
    route: "PATCH /api/orgs/{orgId}/teams/{teamId}",
    clauses: "C-577 C-579 C-636",
    placements: ORG,
    success: 200,
    expect: ownerOnly,
    run: async (tw, _pl, c) => {
      const id = await team(tw.owner, tw.org.id, tw.teams.event);
      const name = teamName();
      return {
        reply: await send("PATCH", `${orgPath(tw)}/teams/${id}`, { token: c.token, body: { name } }),
        after: async (allowed) => assert.equal((await list<{ id: string; name: string }>(`${orgPath(tw)}/teams`, tw.owner.token)).find((t) => t.id === id)?.name === name, allowed),
      };
    },
  },
  {
    route: "DELETE /api/orgs/{orgId}/teams/{teamId}",
    clauses: "C-580 C-581 C-636",
    placements: ORG,
    success: 204,
    expect: ownerOnly,
    run: async (tw, _pl, c) => {
      const id = await team(tw.owner, tw.org.id, tw.teams.event);
      return {
        reply: await send("DELETE", `${orgPath(tw)}/teams/${id}`, { token: c.token }),
        after: async (allowed) => assert.equal((await list<{ id: string }>(`${orgPath(tw)}/teams`, tw.owner.token)).some((t) => t.id === id), !allowed),
      };
    },
  },
  {
    route: "POST /api/orgs/{orgId}/teams/{teamId}/members adding a user of the subtree to the event's team",
    clauses: "C-584 C-624 C-625 C-636",
    placements: ORG,
    success: 201,
    expect: teamManager,
    run: async (tw, _pl, c) => {
      const target = await staffer(tw, "joiner");
      await placeIn(tw.owner, tw.org.id, tw.teams.child, target.id, "member");
      return {
        reply: await send("POST", `${orgPath(tw)}/teams/${tw.teams.event}/members`, { token: c.token, body: { user_id: target.id, role: "lead" } }),
        after: async (allowed) => assert.equal(await inTeam(tw, tw.teams.event, target.id), allowed),
      };
    },
  },
  {
    route: "DELETE /api/orgs/{orgId}/teams/{teamId}/members/{userId} from the event's team",
    clauses: "C-586 C-624 C-625 C-636",
    placements: ORG,
    success: 204,
    expect: teamManager,
    run: async (tw, _pl, c) => {
      const target = await staffer(tw, "leaver");
      await placeIn(tw.owner, tw.org.id, tw.teams.event, target.id, "member");
      await placeIn(tw.owner, tw.org.id, tw.teams.child, target.id, "member");
      return {
        reply: await send("DELETE", `${orgPath(tw)}/teams/${tw.teams.event}/members/${target.id}`, { token: c.token }),
        after: async (allowed) => assert.equal(await inTeam(tw, tw.teams.event, target.id), !allowed),
      };
    },
  },
];

async function cell(tw: TeamWorld, c: Cell, pl: Placement, p: Position): Promise<string | undefined> {
  const caller = who(tw, p);
  const want = expected(c, p, pl);
  try {
    const { reply, after } = await c.run(tw, pl, caller, p);
    const label = `${c.route} as ${p.label} (${pl} event)`;
    if (want === "ok") ok(reply, c.success, label);
    else deny(reply, want, want === 403 ? "forbidden" : "not_found", label);
    if (after) await after(want === "ok");
    return undefined;
  } catch (e) {
    return `${p.label}: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`;
  }
}

function expected(c: Cell, p: Position, pl: Placement): "ok" | 403 | 404 {
  return p.outside ? 404 : c.expect(p, pl);
}

function expectations(c: Cell, pl: Placement): string {
  const groups = new Map<string, string[]>();
  for (const p of POSITIONS) {
    const e = expected(c, p, pl);
    const w = String(e === "ok" ? c.success : e);
    groups.set(w, [...(groups.get(w) ?? []), p.key]);
  }
  return [...groups].map(([s, ks]) => `${s} for ${ks.join(", ")}`).join("; ");
}

function matrix(cells: Cell[]): void {
  for (const c of cells) {
    for (const pl of c.placements) {
      const where = c.placements.length > 1 ? (pl === "teamed" ? " on an event in a team" : " on an event in no team") : "";
      test(`${c.clauses} ${c.route}${where}: ${expectations(c, pl)}`, async () => {
        const tw = await teamWorld();
        const failures: string[] = [];
        for (const p of POSITIONS) {
          const f = await cell(tw, c, pl, p);
          if (f) failures.push(f);
        }
        assert.deepEqual(failures, [], `wrong cells:\n${failures.join("\n")}`);
      });
    }
  }
}

describe("tenancy: every team position on every event route", { concurrency: 3 }, () => {
  matrix(EVENT_CELLS);
});

describe("tenancy: every team position on every org route", { concurrency: 3 }, () => {
  matrix(ORG_CELLS);
});

