import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { deny, ghost, idem, ok, send, tag } from "./http.ts";
import type { Reply } from "./http.ts";
import { placedEvent } from "./teams.ts";
import { eventBody, person, placeIn, promoCode, team, ttBody, unchanged, world } from "./world.ts";
import type { Person, World } from "./world.ts";

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

function shape(r: Reply): string {
  const e = (r.json as { error?: { code?: unknown; message?: unknown } } | null)?.error;
  return JSON.stringify([r.status, e?.code, typeof e?.message === "string" ? e.message.replace(UUID, "<id>") : e?.message]);
}

async function alike(label: string, status: number, code: string, foreign: () => Promise<Reply>, unknown: () => Promise<Reply>): Promise<void> {
  const a = await foreign();
  const b = await unknown();
  deny(a, status, code, `${label} naming another org's id`);
  deny(b, status, code, `${label} naming an id that exists nowhere`);
  assert.equal(shape(a), shape(b), `${label}: another org's id answers ${a.text}, an unknown id answers ${b.text}`);
}

async function lead(w: World): Promise<Person> {
  const p = await person("bodylead");
  ok(await send("POST", `/api/orgs/${w.a.org.id}/members`, { token: w.a.owner.token, body: { email: p.email, role: "staff" } }), 201, "add the lead to the org");
  await placeIn(w.a.owner, w.a.org.id, w.a.teamId, p.id, "lead");
  return p;
}

describe("tenancy: another org's ids in a request body answer exactly as ids that exist nowhere", { concurrency: 4 }, () => {
  test("C-638 C-637 C-049 C-050 C-044 an event's team_id naming another org's team is 404 like a team id that names nothing, on create and on update, for the owner, staff in no team and a lead, and nothing is created or moved", async () => {
    const w = await world();
    const l = await lead(w);
    const base = `/api/orgs/${w.a.org.id}/events`;
    const mine = await placedEvent({ org: w.a.org, owner: w.a.owner }, w.a.teamId, false);
    await unchanged(
      [w.a, w.b],
      async () => {
        for (const p of [w.a.owner, w.a.staff, l]) {
          const create = (teamId: string) => () => send("POST", base, { token: p.token, body: { ...eventBody(), team_id: teamId } });
          await alike(`create an event as ${p.email}`, 404, "not_found", create(w.b.teamId), create(ghost()));
        }
        for (const p of [w.a.owner, l]) {
          const move = (teamId: string) => () => send("PATCH", `${base}/${mine.eventId}`, { token: p.token, body: { team_id: teamId } });
          await alike(`move an event as ${p.email}`, 404, "not_found", move(w.b.teamId), move(ghost()));
        }
      },
      "refused requests",
    );
  });

  test("C-637 C-049 C-050 C-044 parent_team_id naming another org's team is 404 like one that names nothing, on team create for the owner and a lead and on team move for the owner, and no team is made or moved", async () => {
    const w = await world();
    const l = await lead(w);
    const base = `/api/orgs/${w.a.org.id}/teams`;
    const child = await team(w.a.owner, w.a.org.id, w.a.teamId);
    await unchanged(
      [w.a, w.b],
      async () => {
        for (const p of [w.a.owner, l]) {
          const create = (parent: string) => () => send("POST", base, { token: p.token, body: { name: `Foreign parent ${tag()}`, parent_team_id: parent } });
          await alike(`create a team as ${p.email}`, 404, "not_found", create(w.b.teamId), create(ghost()));
        }
        const move = (parent: string) => () => send("PATCH", `${base}/${child}`, { token: w.a.owner.token, body: { parent_team_id: parent } });
        await alike("move a team as the owner", 404, "not_found", move(w.b.teamId), move(ghost()));
      },
      "refused requests",
    );
  });

  test("C-596 C-049 C-050 C-044 a team member user_id naming another org's member, or a user of no org, is 404 like an id that names nobody, for the owner and a lead, and nobody joins", async () => {
    const w = await world();
    const l = await lead(w);
    const path = `/api/orgs/${w.a.org.id}/teams/${w.a.teamId}/members`;
    await unchanged(
      [w.a, w.b],
      async () => {
        for (const p of [w.a.owner, l]) {
          for (const [label, id] of [["another org's staff", w.b.staff.id], ["another org's owner", w.b.owner.id], ["a user of no org", w.stranger.id]] as const) {
            const add = (userId: string) => () => send("POST", path, { token: p.token, body: { user_id: userId, role: "member" } });
            await alike(`${p.email} adds ${label} to a team`, 404, "not_found", add(id), add(ghost()));
          }
        }
      },
      "refused requests",
    );
  });

  test("C-316 C-049 C-050 an order line naming another org's ticket type is 400 like a ticket type id that names nothing, and nothing is held in either org", async () => {
    const w = await world();
    await unchanged(
      [w.a, w.b],
      async () => {
        const buy = (ttId: string) => () => send("POST", `/api/events/${w.a.eventId}/orders`, { token: w.stranger.token, idem: idem(), body: { items: [{ ticket_type_id: ttId, quantity: 1 }] } });
        await alike("an order line", 400, "validation_error", buy(w.b.ttId), buy(ghost()));
      },
      "refused orders",
    );
  });

  test("C-385 C-049 C-050 a refund naming another org's ticket is 400 like a ticket id that names nothing, and nothing is refunded in either org", async () => {
    const w = await world();
    await unchanged(
      [w.a, w.b],
      async () => {
        const refund = (ticketId: string) => () => send("POST", `/api/orgs/${w.a.org.id}/orders/${w.a.paid.id}/refunds`, { token: w.a.owner.token, idem: idem(), body: { ticket_ids: [ticketId] } });
        await alike("a refund", 400, "validation_error", refund(w.b.ticket.id), refund(ghost()));
      },
      "refused refunds",
    );
  });

  test("C-708 C-049 C-050 a promo code limited to another org's ticket type is 400 like a ticket type id that names nothing, and no code is made", async () => {
    const w = await world();
    await unchanged(
      [w.a, w.b],
      async () => {
        const make = (ttId: string) => () =>
          send("POST", `/api/orgs/${w.a.org.id}/events/${w.a.eventId}/promo-codes`, { token: w.a.owner.token, body: { code: promoCode(), discount_type: "percent", discount_value: 10, ticket_type_ids: [ttId] } });
        await alike("a promo code", 400, "validation_error", make(w.b.ttId), make(ghost()));
      },
      "refused promo codes",
    );
  });

  test("C-448 C-447 C-049 C-050 a check-in with another org's ticket code is 404 like a code that names nothing, and that ticket stays valid", async () => {
    const w = await world();
    await unchanged(
      [w.a, w.b],
      async () => {
        const scan = (code: string) => () => send("POST", `/api/orgs/${w.a.org.id}/events/${w.a.eventId}/check-in`, { token: w.a.staff.token, body: { code } });
        await alike("a check-in", 404, "not_found", scan(w.b.ticket.code), scan(`${tag()}${tag()}${tag()}`));
      },
      "refused check-ins",
    );
  });

  test("C-720 C-721 C-049 C-050 an order with another org's promo code is 400 invalid_promo_code with the same message as a code that exists nowhere", async () => {
    const w = await world();
    const theirs = ok<{ items: { code: string }[] }>(await send("GET", `/api/orgs/${w.b.org.id}/events/${w.b.eventId}/promo-codes`, { token: w.b.owner.token }), 200, "org B's promo codes").items[0]?.code;
    assert.ok(theirs);
    await unchanged(
      [w.a, w.b],
      async () => {
        const buy = (code: string) => () =>
          send("POST", `/api/events/${w.a.eventId}/orders`, { token: w.stranger.token, idem: idem(), body: { items: [{ ticket_type_id: w.a.ttId, quantity: 1 }], promo_code: code } });
        await alike("an order with a promo code", 400, "invalid_promo_code", buy(theirs), buy(promoCode()));
      },
      "refused orders",
    );
  });

  test("C-232 C-229 C-049 a ticket type cannot be edited through another org's event path or created with another org's event_id in the body", async () => {
    const w = await world();
    await unchanged(
      [w.a, w.b],
      async () => {
        const edit = (ttId: string) => () => send("PATCH", `/api/orgs/${w.a.org.id}/events/${w.a.eventId}/ticket-types/${ttId}`, { token: w.a.owner.token, body: { price_cents: 1 } });
        await alike("a ticket type edit", 404, "not_found", edit(w.b.ttId), edit(ghost()));
      },
      "refused edits",
    );
    const made = ok<{ ticket_type: { event_id: string } }>(
      await send("POST", `/api/orgs/${w.a.org.id}/events/${w.a.draftId}/ticket-types`, { token: w.a.owner.token, body: { ...ttBody(), event_id: w.b.eventId } }),
      201,
      "a ticket type naming another org's event in the body",
    ).ticket_type;
    assert.equal(made.event_id, w.a.draftId, "the path decides the event");
  });
});

describe("tenancy: ids in the body are judged after the role and the rest of the body, the same way on every route", { concurrency: 4 }, () => {
  test("C-052 C-053 C-054 C-596 C-636 adding a team member: no right to manage the team is 403, then a bad role is 400, then a user of another org is 404", async () => {
    const w = await world();
    const l = await lead(w);
    const path = `/api/orgs/${w.a.org.id}/teams/${w.a.teamId}/members`;
    await unchanged(
      [w.a, w.b],
      async () => {
        for (const p of [w.a.staff, w.a.staff2]) deny(await send("POST", path, { token: p.token, body: { user_id: w.b.staff.id, role: "member" } }), 403, "forbidden", `${p.email} without the right adds another org's user`);
        for (const p of [w.a.owner, l]) {
          deny(await send("POST", path, { token: p.token, body: { user_id: w.b.staff.id, role: "king" } }), 400, "validation_error", `${p.email} adds another org's user with a bad role`);
          deny(await send("POST", path, { token: p.token, body: { user_id: w.b.staff.id, role: "member" } }), 404, "not_found", `${p.email} adds another org's user`);
        }
      },
      "refused requests",
    );
  });

  test("C-052 C-053 C-054 C-637 C-636 moving a team: staff are 403, then an empty name is 400, then another org's parent is 404", async () => {
    const w = await world();
    const path = `/api/orgs/${w.a.org.id}/teams/${w.a.teamId}`;
    await unchanged(
      [w.a, w.b],
      async () => {
        for (const p of [w.a.staff, w.a.staff2]) deny(await send("PATCH", path, { token: p.token, body: { parent_team_id: w.b.teamId } }), 403, "forbidden", `${p.email} moves a team under another org's team`);
        deny(await send("PATCH", path, { token: w.a.owner.token, body: { name: "", parent_team_id: w.b.teamId } }), 400, "validation_error", "the owner renames to empty under another org's team");
        deny(await send("PATCH", path, { token: w.a.owner.token, body: { name: "Fine name", parent_team_id: w.b.teamId } }), 404, "not_found", "the owner moves under another org's team");
      },
      "refused requests",
    );
  });

  test("C-052 C-054 C-637 creating a team: an empty name is 400 before another org's parent is 404, for the owner and a lead", async () => {
    const w = await world();
    const l = await lead(w);
    const path = `/api/orgs/${w.a.org.id}/teams`;
    await unchanged(
      [w.a, w.b],
      async () => {
        for (const p of [w.a.owner, l]) {
          deny(await send("POST", path, { token: p.token, body: { name: "", parent_team_id: w.b.teamId } }), 400, "validation_error", `${p.email} creates an unnamed team under another org's team`);
          deny(await send("POST", path, { token: p.token, body: { name: `Named ${tag()}`, parent_team_id: w.b.teamId } }), 404, "not_found", `${p.email} creates a team under another org's team`);
        }
      },
      "refused requests",
    );
  });

  test("C-052 C-054 C-638 creating or editing an event: an invalid field is 400 before another org's team_id is 404, for the owner, staff in no team and staff in a team", async () => {
    const w = await world();
    const base = `/api/orgs/${w.a.org.id}/events`;
    await unchanged(
      [w.a, w.b],
      async () => {
        for (const p of [w.a.owner, w.a.staff, w.a.staff2]) {
          deny(await send("POST", base, { token: p.token, body: { ...eventBody(), timezone: "Mars/Olympus_Mons", team_id: w.b.teamId } }), 400, "validation_error", `${p.email} creates with an unknown zone in another org's team`);
          deny(await send("POST", base, { token: p.token, body: { ...eventBody(), team_id: w.b.teamId } }), 404, "not_found", `${p.email} creates in another org's team`);
        }
        deny(await send("PATCH", `${base}/${w.a.draftId}`, { token: w.a.owner.token, body: { timezone: "Mars/Olympus_Mons", team_id: w.b.teamId } }), 400, "validation_error", "the owner edits with an unknown zone into another org's team");
      },
      "refused requests",
    );
  });

  test("C-052 C-053 C-671 C-385 refunding: staff are 403 and another org's owner 404 whatever the ticket ids name; the owner gets 400 for another org's ticket", async () => {
    const w = await world();
    const path = `/api/orgs/${w.a.org.id}/orders/${w.a.paid.id}/refunds`;
    await unchanged(
      [w.a, w.b],
      async () => {
        for (const ids of [[w.b.ticket.id], [w.a.ticket.id]]) {
          deny(await send("POST", path, { token: w.a.staff.token, idem: idem(), body: { ticket_ids: ids } }), 403, "forbidden", "staff refund");
          deny(await send("POST", path, { token: w.b.owner.token, idem: idem(), body: { ticket_ids: ids } }), 404, "not_found", "another org's owner refunds");
        }
        deny(await send("POST", path, { token: w.a.owner.token, idem: idem(), body: { ticket_ids: [w.b.ticket.id] } }), 400, "validation_error", "the owner refunds another org's ticket");
      },
      "refused refunds",
    );
  });
});
