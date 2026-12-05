import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { deny, ghost, ok, send } from "./http.ts";
import type { Reply } from "./http.ts";
import { call, phantom, ROUTES } from "./routes.ts";
import { placedEvent } from "./teams.ts";
import { order, pay, person, promo, team, unchanged, webhook, world } from "./world.ts";
import type { Side } from "./world.ts";

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

function shape(r: Reply): string {
  const e = (r.json as { error?: { code?: unknown; message?: unknown } } | null)?.error;
  return JSON.stringify([r.status, e?.code, typeof e?.message === "string" ? e.message.replace(UUID, "<id>") : e?.message]);
}

function same(label: string, real: Reply, none: Reply): void {
  deny(real, 404, "not_found", label);
  assert.equal(shape(real), shape(none), `${label}: the hidden id answers ${real.text}, an unknown id answers ${none.text}`);
}

const byKey = (key: string) => {
  const r = ROUTES.find((x) => x.key === key);
  assert.ok(r, `route ${key}`);
  return r;
};

const EVENT_SCOPED = ROUTES.filter((r) => /^[A-Z]+ \/api\/orgs\/\{orgId\}\/(events\/\{eventId\}|orders\/\{orderId\}\/refunds)/.test(r.key));
const ORDER_SCOPED = ["GET /api/orders/{orderId}", "POST /api/orders/{orderId}/pay", "POST /api/orders/{orderId}/cancel"].map(byKey);

async function hiddenSide(s: Side): Promise<Side> {
  const elsewhere = await team(s.owner, s.org.id);
  const w = { org: s.org, owner: s.owner };
  const live = await placedEvent(w, elsewhere, true);
  const draft = await placedEvent(w, elsewhere, false);
  const pending = await order(s.buyer, live.eventId, live.ttId);
  const paid = await pay(s.buyer, (await order(s.buyer, live.eventId, live.ttId)).id);
  const first = paid.tickets[0];
  assert.ok(first?.code);
  return {
    ...s,
    eventId: live.eventId,
    ttId: live.ttId,
    ttName: live.ttName,
    draftId: draft.eventId,
    draftTtId: draft.ttId,
    pending,
    paid: paid.order,
    ticket: { ...first, code: first.code },
    promoId: await promo(s.owner.token, s.org.id, live.eventId),
  };
}

describe("tenancy: a hidden or foreign id deep in a path answers exactly as an unknown one", { concurrency: 4 }, () => {
  test("C-609 C-610 C-611 C-612 C-613 C-614 C-684 C-044 C-045 C-049 staff in a team get, on every route inside an event they do not cover, the same 404 status, code and message as for ids that name nothing, and nothing changes", async () => {
    const w = await world();
    const hidden = await hiddenSide(w.a);
    const none = { ...phantom(w.a), org: w.a.org };
    const failures: string[] = [];
    await unchanged(
      [w.a],
      async () => {
        for (const r of [...EVENT_SCOPED, ...ORDER_SCOPED]) {
          try {
            same(`${r.key} as staff in a team`, await call(r, w.a.staff2.token, w.a, hidden, w), await call(r, w.a.staff2.token, w.a, none, w));
          } catch (e) {
            failures.push(e instanceof Error ? e.message.split("\n")[0] ?? "" : String(e));
          }
        }
      },
      "refused requests",
    );
    assert.deepEqual(failures, [], failures.join("\n"));
    assert.ok(EVENT_SCOPED.length >= 15, `every event-scoped route is swept (${EVENT_SCOPED.length})`);
  });

  test("C-050 C-049 C-052 C-044 the org's own staff, in no team and in a team, naming another org's ids under their own org's path get the same 404 as for ids that name nothing on every nested route, never 403, and nothing changes", async () => {
    const w = await world();
    const none = { ...phantom(w.a), org: w.a.org };
    const failures: string[] = [];
    await unchanged(
      [w.a, w.b],
      async () => {
        for (const r of ROUTES.filter((x) => x.nested)) {
          for (const p of [w.a.staff, w.a.staff2]) {
            try {
              same(`${r.key} as ${p === w.a.staff ? "staff in no team" : "staff in a team"} with org B's ids`, await call(r, p.token, w.a, w.b, w), await call(r, p.token, w.a, none, w));
            } catch (e) {
              failures.push(e instanceof Error ? e.message.split("\n")[0] ?? "" : String(e));
            }
          }
        }
      },
      "refused requests",
    );
    assert.deepEqual(failures, [], failures.join("\n"));
  });

  test("C-232 C-690 C-049 C-050 C-044 under the caller's own org and event, another org's ticket type or promo code is 404 like one that names nothing, for the owner, and nothing changes", async () => {
    const w = await world();
    await unchanged(
      [w.a, w.b],
      async () => {
        for (const key of ["PATCH /api/orgs/{orgId}/events/{eventId}/ticket-types/{ttId}", "PATCH /api/orgs/{orgId}/events/{eventId}/promo-codes/{promoId}"]) {
          const r = byKey(key);
          const foreign = { ...w.a, ttId: w.b.ttId, promoId: w.b.promoId };
          const none = { ...w.a, ttId: ghost(), promoId: ghost() };
          same(`${key} as the owner`, await call(r, w.a.owner.token, w.a, foreign, w), await call(r, w.a.owner.token, w.a, none, w));
        }
      },
      "refused requests",
    );
  });

  test("C-202 C-203 C-632 C-049 C-050 C-044 a member or team member path naming another org's member is 404 like a user id that names nobody, for the owner, and nothing changes", async () => {
    const w = await world();
    await unchanged(
      [w.a, w.b],
      async () => {
        for (const key of ["PATCH /api/orgs/{orgId}/members/{userId}", "DELETE /api/orgs/{orgId}/members/{userId}", "DELETE /api/orgs/{orgId}/teams/{teamId}/members/{userId}"]) {
          const r = byKey(key);
          for (const other of [w.b.staff2, w.b.owner]) {
            same(`${key} as the owner for another org's user`, await call(r, w.a.owner.token, w.a, { ...w.a, staff2: other }, w), await call(r, w.a.owner.token, w.a, { ...w.a, staff2: { ...other, id: ghost() } }, w));
          }
        }
      },
      "refused requests",
    );
  });

  test("C-654 C-682 C-683 C-049 C-044 a lead naming another lead's or the owner's webhook gets the same 404 as for a webhook id that names nothing, and the webhook stays", async () => {
    const w = await world();
    const leadTeam = await team(w.a.owner, w.a.org.id);
    const leads = await Promise.all([0, 1].map(async () => {
      const p = await person("hooklead");
      ok(await send("POST", `/api/orgs/${w.a.org.id}/members`, { token: w.a.owner.token, body: { email: p.email, role: "staff" } }), 201, "add lead");
      ok(await send("POST", `/api/orgs/${w.a.org.id}/teams/${leadTeam}/members`, { token: w.a.owner.token, body: { user_id: p.id, role: "lead" } }), 201, "make lead");
      return p;
    }));
    const [one, two] = leads;
    assert.ok(one && two);
    const theirs = ok<{ webhook: { id: string } }>(await send("POST", `/api/orgs/${w.a.org.id}/webhooks`, { token: two.token, body: { url: "https://example.com/lead-two", events: ["order.paid"] } }), 201, "second lead's webhook").webhook.id;
    const owners = await webhook(w.a.owner, w.a.org.id);
    for (const id of [theirs, owners]) {
      for (const tail of ["", "/deliveries"]) {
        const method = tail ? "GET" : "DELETE";
        const base = `/api/orgs/${w.a.org.id}/webhooks`;
        same(`${method} ${tail || "webhook"} as another lead`, await send(method, `${base}/${id}${tail}`, { token: one.token }), await send(method, `${base}/${ghost()}${tail}`, { token: one.token }));
      }
    }
    const all = ok<{ items: { id: string }[] }>(await send("GET", `/api/orgs/${w.a.org.id}/webhooks?limit=100`, { token: w.a.owner.token }), 200, "owner's webhooks").items.map((h) => h.id);
    assert.ok(all.includes(theirs) && all.includes(owners), "both webhooks stay");
  });

  test("C-371 C-373 C-376 C-049 the waitlist routes with another org's ticket type under this event are 404 like a ticket type id that names nothing", async () => {
    const w = await world();
    for (const key of ["POST /api/events/{eventId}/ticket-types/{ttId}/waitlist", "DELETE /api/events/{eventId}/ticket-types/{ttId}/waitlist", "GET /api/events/{eventId}/ticket-types/{ttId}/waitlist/me"]) {
      const r = byKey(key);
      same(`${key} as a stranger`, await call(r, w.stranger.token, w.a, { ...w.a, ttId: w.b.ttId }, w), await call(r, w.stranger.token, w.a, { ...w.a, ttId: ghost() }, w));
    }
  });
});
