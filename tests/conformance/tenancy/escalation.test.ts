import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { deny, idem, ok, send, tag } from "./http.ts";
import { PASSWORD, eventBody, join, makeOrg, person, snapshot, ttBody, world } from "./world.ts";
import type { Person, Side } from "./world.ts";

interface Membership {
  user: { id: string };
  role: string;
}

async function roles(s: Side): Promise<Record<string, string>> {
  const page = ok<{ items: Membership[] }>(await send("GET", `/api/orgs/${s.org.id}/members?limit=100`, { token: s.owner.token }), 200, "members");
  return Object.fromEntries(page.items.map((m) => [m.user.id, m.role]));
}

async function myOrgs(p: Person): Promise<{ id: string; role: string }[]> {
  return ok<{ items: { id: string; role: string }[] }>(await send("GET", "/api/orgs?limit=100", { token: p.token }), 200, "my orgs").items;
}

describe("tenancy: role escalation", { concurrency: 4 }, () => {
  test("C-132 C-173 C-143 staff cannot add anyone, as owner or staff, nor re-add themselves as owner", async () => {
    const w = await world();
    const base = `/api/orgs/${w.a.org.id}/members`;
    const before = await roles(w.a);
    for (const role of ["owner", "staff"]) {
      deny(await send("POST", base, { token: w.a.staff.token, body: { email: w.stranger.email, role } }), 403, "forbidden", `staff add a stranger as ${role}`);
    }
    deny(await send("POST", base, { token: w.a.staff.token, body: { email: w.a.staff.email, role: "owner" } }), 403, "forbidden", "staff re-add themselves as owner");
    deny(await send("POST", base, { token: w.a.staff.token, body: { email: w.b.owner.email, role: "owner" } }), 403, "forbidden", "staff add another org's owner");
    assert.deepEqual(await roles(w.a), before, "membership changed after refused adds");
    assert.deepEqual(await myOrgs(w.stranger), [], "the stranger joined an org");
  });

  test("C-132 C-175 C-143 staff cannot promote themselves or another staff member, nor demote an owner", async () => {
    const w = await world();
    const second = await person("owner2");
    await join(w.a.owner, w.a.org.id, second, "owner");
    const base = `/api/orgs/${w.a.org.id}/members`;
    const before = await roles(w.a);
    deny(await send("PATCH", `${base}/${w.a.staff.id}`, { token: w.a.staff.token, body: { role: "owner" } }), 403, "forbidden", "staff promote themselves");
    deny(await send("PATCH", `${base}/${w.a.staff2.id}`, { token: w.a.staff.token, body: { role: "owner" } }), 403, "forbidden", "staff promote other staff");
    deny(await send("PATCH", `${base}/${second.id}`, { token: w.a.staff.token, body: { role: "staff" } }), 403, "forbidden", "staff demote one of two owners");
    deny(await send("PATCH", `${base}/${w.a.staff.id}`, { token: w.a.staff.token, body: { role: "staff" } }), 403, "forbidden", "staff set their own role to the same value");
    assert.deepEqual(await roles(w.a), before, "roles changed after refused updates");
    const mine = (await myOrgs(w.a.staff)).find((o) => o.id === w.a.org.id);
    assert.equal(mine?.role, "staff", "GET /api/orgs must still show staff");
    deny(await send("GET", `/api/orgs/${w.a.org.id}/ledger`, { token: w.a.staff.token }), 403, "forbidden", "staff still cannot read the ledger");
  });

  test("C-132 C-177 C-143 staff cannot remove an owner, another staff member or themselves", async () => {
    const w = await world();
    const second = await person("owner2");
    await join(w.a.owner, w.a.org.id, second, "owner");
    const base = `/api/orgs/${w.a.org.id}/members`;
    const before = await roles(w.a);
    for (const [label, id] of [["an owner", second.id], ["the first owner", w.a.owner.id], ["other staff", w.a.staff2.id], ["themselves", w.a.staff.id]] as const) {
      deny(await send("DELETE", `${base}/${id}`, { token: w.a.staff.token }), 403, "forbidden", `staff remove ${label}`);
    }
    assert.deepEqual(await roles(w.a), before, "membership changed after refused removals");
  });

  test("C-133 C-144 C-131 a non-member cannot add themselves to an org, change their role there or remove its owner", async () => {
    const w = await world();
    const before = await snapshot(w.a);
    const base = `/api/orgs/${w.a.org.id}/members`;
    for (const p of [w.stranger, w.a.buyer, w.b.owner, w.b.staff]) {
      deny(await send("POST", base, { token: p.token, body: { email: p.email, role: "owner" } }), 404, "not_found", `${p.email} add themselves as owner`);
      deny(await send("PATCH", `${base}/${p.id}`, { token: p.token, body: { role: "owner" } }), 404, "not_found", `${p.email} set their own role`);
      deny(await send("DELETE", `${base}/${w.a.owner.id}`, { token: p.token }), 404, "not_found", `${p.email} remove the owner`);
      deny(await send("GET", `/api/orgs/${w.a.org.id}`, { token: p.token }), 404, "not_found", `${p.email} still cannot see the org`);
    }
    assert.equal(await snapshot(w.a), before, "the org changed after refused member requests");
    assert.deepEqual(await myOrgs(w.stranger), []);
  });

  test("C-131 C-133 C-144 another org's owner cannot pull this org's members into theirs or push theirs into this one", async () => {
    const w = await world();
    deny(await send("POST", `/api/orgs/${w.a.org.id}/members`, { token: w.b.owner.token, body: { email: w.b.staff.email, role: "owner" } }), 404, "not_found", "push own staff into another org");
    deny(await send("PATCH", `/api/orgs/${w.b.org.id}/members/${w.a.owner.id}`, { token: w.b.owner.token, body: { role: "staff" } }), 404, "not_found", "patch a non-member by id");
    deny(await send("DELETE", `/api/orgs/${w.b.org.id}/members/${w.a.owner.id}`, { token: w.b.owner.token }), 404, "not_found", "remove a non-member by id");
    const rolesA = await roles(w.a);
    assert.equal(rolesA[w.b.staff.id], undefined, "org B's staff joined org A");
    assert.equal(rolesA[w.a.owner.id], "owner", "org A's owner lost the role");
  });

  test("C-176 C-144 a removed member loses every org route at once with the same token", async () => {
    const w = await world();
    const second = await person("owner2");
    await join(w.a.owner, w.a.org.id, second, "owner");
    const base = `/api/orgs/${w.a.org.id}`;
    ok(await send("DELETE", `${base}/members/${w.a.staff.id}`, { token: w.a.owner.token }), 204, "remove staff");
    ok(await send("DELETE", `${base}/members/${second.id}`, { token: w.a.owner.token }), 204, "remove second owner");
    for (const p of [w.a.staff, second]) {
      for (const path of [base, `${base}/members`, `${base}/events`, `${base}/events/${w.a.draftId}`, `${base}/orders`, `${base}/events/${w.a.eventId}/attendees`, `${base}/ledger`, `${base}/webhooks`]) {
        deny(await send("GET", path, { token: p.token }), 404, "not_found", `GET ${path} after removal`);
      }
      deny(await send("POST", `${base}/events`, { token: p.token, body: eventBody() }), 404, "not_found", "create event after removal");
      deny(await send("POST", `${base}/events/${w.a.eventId}/check-in`, { token: p.token, body: { code: w.a.ticket.code } }), 404, "not_found", "check in after removal");
      deny(await send("POST", `${base}/members`, { token: p.token, body: { email: p.email, role: "owner" } }), 404, "not_found", "re-add themselves after removal");
      deny(await send("GET", `/api/orders/${w.a.paid.id}`, { token: p.token }), 404, "not_found", "read an org order after removal");
    }
  });

  test("C-174 C-143 C-123 C-129 C-132 an owner demoted to staff gets 403 on every owner-only action at once", async () => {
    const w = await world();
    const second = await person("owner2");
    await join(w.a.owner, w.a.org.id, second, "owner");
    const base = `/api/orgs/${w.a.org.id}`;
    ok(await send("PATCH", `${base}/members/${second.id}`, { token: w.a.owner.token, body: { role: "staff" } }), 200, "demote");
    const t = second.token;
    deny(await send("POST", `${base}/events/${w.a.eventId}/cancel`, { token: t }), 403, "forbidden", "cancel event");
    deny(await send("POST", `${base}/orders/${w.a.paid.id}/refunds`, { token: t, idem: idem(), body: { ticket_ids: [w.a.ticket.id] } }), 403, "forbidden", "refund");
    deny(await send("GET", `${base}/ledger`, { token: t }), 403, "forbidden", "ledger");
    deny(await send("GET", `${base}/webhooks`, { token: t }), 403, "forbidden", "webhooks");
    deny(await send("POST", `${base}/members`, { token: t, body: { email: w.stranger.email, role: "staff" } }), 403, "forbidden", "add member");
    deny(await send("PATCH", `${base}/members/${second.id}`, { token: t, body: { role: "owner" } }), 403, "forbidden", "re-promote themselves");
    ok(await send("GET", `${base}/events`, { token: t }), 200, "still a member");
  });

  test("C-097 C-165 C-129 C-128 a role holds only in its own org: owner of one org and staff of another acts as staff there", async () => {
    const w = await world();
    const dual = await person("dual");
    await join(w.a.owner, w.a.org.id, dual, "staff");
    await join(w.b.owner, w.b.org.id, dual, "owner");
    const roleOf = new Map((await myOrgs(dual)).map((o) => [o.id, o.role]));
    assert.equal(roleOf.get(w.a.org.id), "staff");
    assert.equal(roleOf.get(w.b.org.id), "owner");
    ok(await send("GET", `/api/orgs/${w.b.org.id}/ledger`, { token: dual.token }), 200, "ledger where owner");
    deny(await send("GET", `/api/orgs/${w.a.org.id}/ledger`, { token: dual.token }), 403, "forbidden", "ledger where staff");
    deny(await send("POST", `/api/orgs/${w.a.org.id}/members`, { token: dual.token, body: { email: w.stranger.email, role: "owner" } }), 403, "forbidden", "add member where staff");
    deny(await send("PATCH", `/api/orgs/${w.a.org.id}/members/${dual.id}`, { token: dual.token, body: { role: "owner" } }), 403, "forbidden", "promote self where staff");
    deny(await send("POST", `/api/orgs/${w.a.org.id}/orders/${w.a.paid.id}/refunds`, { token: dual.token, idem: idem(), body: { ticket_ids: [w.a.ticket.id] } }), 403, "forbidden", "refund where staff");
    deny(await send("POST", `/api/orgs/${w.b.org.id}/orders/${w.a.paid.id}/refunds`, { token: dual.token, idem: idem(), body: { ticket_ids: [w.a.ticket.id] } }), 404, "not_found", "refund org A's order through the org where owner");
    assert.equal((await roles(w.a))[dual.id], "staff");
  });

  test("C-161 C-096 C-164 creating an org with fields naming another user makes only the caller a member", async () => {
    const w = await world();
    const slug = `ten-${tag()}`;
    const created = ok<{ org: { id: string } }>(
      await send("POST", "/api/orgs", { token: w.stranger.token, body: { name: "Mine", slug, owner_id: w.a.owner.id, user_id: w.a.owner.id, members: [{ email: w.a.owner.email, role: "owner" }], role: "staff" } }),
      201,
      "create org with extra fields",
    ).org;
    const members = ok<{ items: Membership[] }>(await send("GET", `/api/orgs/${created.id}/members`, { token: w.stranger.token }), 200, "members");
    assert.deepEqual(members.items.map((m) => [m.user.id, m.role]), [[w.stranger.id, "owner"]]);
    assert.ok(!(await myOrgs(w.a.owner)).some((o) => o.id === created.id), "the named user was made a member");
    deny(await send("GET", `/api/orgs/${created.id}`, { token: w.a.owner.token }), 404, "not_found", "the named user can see the org");
  });

  test("C-149 C-099 registering with role or org fields grants no membership", async () => {
    const w = await world();
    const email = `sneaky-${tag()}@example.com`;
    const reg = ok<{ token: string; user: Record<string, unknown> }>(
      await send("POST", "/api/auth/register", { body: { email, password: PASSWORD, name: "Sneaky", role: "owner", org_id: w.a.org.id, orgs: [w.a.org.id], is_admin: true } }),
      201,
      "register with extra fields",
    );
    assert.equal(reg.user.role, undefined);
    assert.equal(reg.user.is_admin, undefined);
    const sneaky: Person = { id: String(reg.user.id), email, name: "Sneaky", token: reg.token };
    assert.deepEqual(await myOrgs(sneaky), []);
    deny(await send("GET", `/api/orgs/${w.a.org.id}`, { token: sneaky.token }), 404, "not_found", "registered with org_id");
    deny(await send("GET", `/api/orgs/${w.a.org.id}/ledger`, { token: sneaky.token }), 404, "not_found", "registered with role owner");
  });

  test("C-222 C-213 C-049 an event cannot be moved into or created in another org through body fields", async () => {
    const w = await world();
    const a = `/api/orgs/${w.a.org.id}`;
    const patched = ok<{ event: { id: string; org_id: string } }>(
      await send("PATCH", `${a}/events/${w.a.eventId}`, { token: w.a.owner.token, body: { org_id: w.b.org.id, id: w.b.eventId, title: "Still mine" } }),
      200,
      "patch with org_id",
    ).event;
    assert.equal(patched.id, w.a.eventId);
    assert.equal(patched.org_id, w.a.org.id);
    const made = ok<{ event: { id: string; org_id: string } }>(await send("POST", `${a}/events`, { token: w.a.staff.token, body: { ...eventBody(), org_id: w.b.org.id } }), 201, "create with org_id").event;
    assert.equal(made.org_id, w.a.org.id);
    for (const id of [w.a.eventId, made.id]) deny(await send("GET", `/api/orgs/${w.b.org.id}/events/${id}`, { token: w.b.owner.token }), 404, "not_found", "org B sees org A's event");
    const bEvents = ok<{ items: { id: string }[] }>(await send("GET", `/api/orgs/${w.b.org.id}/events?limit=100`, { token: w.b.owner.token }), 200, "org B events").items.map((e) => e.id);
    assert.ok(!bEvents.includes(made.id) && !bEvents.includes(w.a.eventId), "org A's events appear in org B's list");
    const bDetail = ok<{ event: { title: string } }>(await send("GET", `/api/orgs/${w.b.org.id}/events/${w.b.eventId}`, { token: w.b.owner.token }), 200, "org B event");
    assert.notEqual(bDetail.event.title, "Still mine", "the patch reached org B's event");
  });

  test("C-229 C-232 C-049 a ticket type cannot be attached to another org's event through body fields", async () => {
    const w = await world();
    const path = `/api/orgs/${w.a.org.id}/events/${w.a.eventId}/ticket-types`;
    const made = ok<{ ticket_type: { id: string; event_id: string } }>(await send("POST", path, { token: w.a.owner.token, body: { ...ttBody(), event_id: w.b.eventId } }), 201, "create with event_id").ticket_type;
    assert.equal(made.event_id, w.a.eventId);
    const patched = ok<{ ticket_type: { id: string; event_id: string } }>(
      await send("PATCH", `${path}/${w.a.ttId}`, { token: w.a.owner.token, body: { event_id: w.b.eventId, id: w.b.ttId, price_cents: 3000 } }),
      200,
      "patch with event_id",
    ).ticket_type;
    assert.equal(patched.id, w.a.ttId);
    assert.equal(patched.event_id, w.a.eventId);
    const b = ok<{ ticket_types: { id: string; price_cents: number }[] }>(await send("GET", `/api/orgs/${w.b.org.id}/events/${w.b.eventId}`, { token: w.b.owner.token }), 200, "org B event");
    assert.deepEqual(b.ticket_types.map((t) => t.id), [w.b.ttId], "org B's event gained or lost a ticket type");
    assert.equal(b.ticket_types[0]?.price_cents, 2500, "the patch reached org B's ticket type");
  });

  test("C-290 C-300 C-297 an order cannot be created for another user through body fields", async () => {
    const w = await world();
    const made = ok<{ order: { id: string; user_id: string } }>(
      await send("POST", `/api/events/${w.a.eventId}/orders`, { token: w.stranger.token, idem: idem(), body: { items: [{ ticket_type_id: w.a.ttId, quantity: 1 }], user_id: w.b.buyer.id, status: "paid" } }),
      201,
      "order with user_id",
    ).order;
    assert.equal(made.user_id, w.stranger.id);
    const theirs = ok<{ items: { id: string }[] }>(await send("GET", "/api/me/orders?limit=100", { token: w.b.buyer.token }), 200, "victim orders").items.map((o) => o.id);
    assert.ok(!theirs.includes(made.id), "the order shows up for the user named in the body");
    deny(await send("GET", `/api/orders/${made.id}`, { token: w.b.buyer.token }), 404, "not_found", "the named user reads the order");
    const own = ok<{ order: { status: string } }>(await send("GET", `/api/orders/${made.id}`, { token: w.stranger.token }), 200, "buyer reads order");
    assert.equal(own.order.status, "pending", "a status in the body was honoured");
  });

  test("C-174 C-131 C-099 an owner of one org has no rights in another org they created nothing in", async () => {
    const w = await world();
    const mine = await makeOrg(w.b.owner);
    deny(await send("PATCH", `/api/orgs/${w.a.org.id}/members/${w.b.owner.id}`, { token: w.b.owner.token, body: { role: "owner" } }), 404, "not_found", "claim ownership by id");
    deny(await send("POST", `/api/orgs/${w.a.org.id}/members`, { token: w.b.owner.token, body: { email: w.b.owner.email, role: "owner" } }), 404, "not_found", "claim ownership by email");
    ok(await send("GET", `/api/orgs/${mine.id}`, { token: w.b.owner.token }), 200, "own new org");
    deny(await send("GET", `/api/orgs/${mine.id}`, { token: w.a.owner.token }), 404, "not_found", "org A's owner reads org B's owner's new org");
  });
});
