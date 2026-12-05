import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { many } from "../../../src/shared/db.ts";
import { addTeamMember, buildTeam } from "../../../src/shared/builders.ts";
import { newId } from "../../../src/shared/ids.ts";
import { addMember, call, createOrg, errorCode, register, startHarness, uniqueEmail, type Harness } from "./harness.ts";

let h: Harness;
before(async () => {
  h = await startHarness();
});
after(async () => {
  await h.close();
});

const slug = () => `org-${newId().slice(0, 8)}`;

test("creating an org returns 201 {org} and the creator becomes its owner", async () => {
  const a = await register(h.app);
  const s = slug();
  const res = await call(h.app, "POST", "/api/orgs", { token: a.token, body: { name: "Acme", slug: s } });
  assert.equal(res.statusCode, 201);
  const org = res.json<{ org: Record<string, unknown> }>().org;
  assert.deepEqual(Object.keys(org).sort(), ["created_at", "id", "name", "slug"]);
  assert.equal(org.slug, s);
  const members = await call(h.app, "GET", `/api/orgs/${String(org.id)}/members`, { token: a.token });
  const items = members.json<{ items: { user: { id: string }; role: string }[] }>().items;
  assert.deepEqual(items.map((m) => [m.user.id, m.role]), [[a.id, "owner"]]);
});

test("a duplicate slug is 409 slug_taken, also under concurrency; a bad slug is 400", async () => {
  const a = await register(h.app);
  const s = slug();
  await createOrg(h.app, a, s);
  const dup = await call(h.app, "POST", "/api/orgs", { token: a.token, body: { name: "Again", slug: s } });
  assert.equal(dup.statusCode, 409);
  assert.equal(errorCode(dup), "slug_taken");
  const s2 = slug();
  const all = await Promise.all(Array.from({ length: 4 }, () => call(h.app, "POST", "/api/orgs", { token: a.token, body: { name: "R", slug: s2 } })));
  assert.deepEqual(all.map((r) => r.statusCode).sort(), [201, 409, 409, 409]);
  for (const bad of ["ab", "Upper", "x".repeat(41), "sp ace"]) {
    const res = await call(h.app, "POST", "/api/orgs", { token: a.token, body: { name: "Bad", slug: bad } });
    assert.equal(res.statusCode, 400, bad);
  }
  assert.equal((await call(h.app, "POST", "/api/orgs", { body: { name: "X", slug: slug() } })).statusCode, 401);
});

test("GET /api/orgs lists only the caller's orgs, oldest first, each with the caller's role, paginated", async () => {
  const a = await register(h.app);
  const b = await register(h.app);
  const first = await createOrg(h.app, a);
  const theirs = await createOrg(h.app, b);
  await addMember(h.app, theirs, b, a, "staff");
  await createOrg(h.app, b);
  const res = await call(h.app, "GET", "/api/orgs", { token: a.token });
  assert.equal(res.statusCode, 200);
  const body = res.json<{ items: { id: string; role: string; slug: string }[]; next_cursor: string | null }>();
  assert.deepEqual(body.items.map((o) => [o.id, o.role]), [[first, "owner"], [theirs, "staff"]]);
  assert.equal(body.next_cursor, null);

  const p1 = (await call(h.app, "GET", "/api/orgs?limit=1", { token: a.token })).json<{ items: { id: string }[]; next_cursor: string }>();
  assert.deepEqual(p1.items.map((o) => o.id), [first]);
  const p2 = (await call(h.app, "GET", `/api/orgs?limit=1&cursor=${encodeURIComponent(p1.next_cursor)}`, { token: a.token })).json<{
    items: { id: string }[];
    next_cursor: string | null;
  }>();
  assert.deepEqual(p2.items.map((o) => o.id), [theirs]);
  assert.equal(p2.next_cursor, null);
  assert.equal((await call(h.app, "GET", "/api/orgs?limit=0", { token: a.token })).statusCode, 400);
  assert.equal((await call(h.app, "GET", "/api/orgs?cursor=forged", { token: a.token })).statusCode, 400);
  const bCursor = (await call(h.app, "GET", "/api/orgs?limit=1", { token: b.token })).json<{ next_cursor: string }>().next_cursor;
  assert.equal((await call(h.app, "GET", `/api/orgs?cursor=${encodeURIComponent(bCursor)}`, { token: a.token })).statusCode, 400);
});

test("GET /api/orgs/{id} is 200 for members and 404 for non-members and unknown ids", async () => {
  const a = await register(h.app);
  const stranger = await register(h.app);
  const org = await createOrg(h.app, a);
  const ok = await call(h.app, "GET", `/api/orgs/${org}`, { token: a.token });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json<{ org: { id: string } }>().org.id, org);
  const hidden = await call(h.app, "GET", `/api/orgs/${org}`, { token: stranger.token });
  assert.equal(hidden.statusCode, 404);
  assert.equal(errorCode(hidden), "not_found");
  assert.equal((await call(h.app, "GET", `/api/orgs/${newId()}`, { token: a.token })).statusCode, 404);
  assert.equal((await call(h.app, "GET", `/api/orgs/${org}/members`, { token: stranger.token })).statusCode, 404);
});

test("adding members: owner only, existing users only, once only", async () => {
  const owner = await register(h.app);
  const staff = await register(h.app);
  const other = await register(h.app);
  const stranger = await register(h.app);
  const org = await createOrg(h.app, owner);
  const added = await call(h.app, "POST", `/api/orgs/${org}/members`, { token: owner.token, body: { email: staff.email.toUpperCase(), role: "staff" } });
  assert.equal(added.statusCode, 201);
  const body = added.json<{ user: Record<string, unknown>; role: string }>();
  assert.equal(body.role, "staff");
  assert.equal(body.user.id, staff.id);
  assert.deepEqual(Object.keys(body.user).sort(), ["created_at", "email", "id", "name"]);

  const again = await call(h.app, "POST", `/api/orgs/${org}/members`, { token: owner.token, body: { email: staff.email, role: "owner" } });
  assert.equal(again.statusCode, 409);
  assert.equal(errorCode(again), "already_member");
  const self = await call(h.app, "POST", `/api/orgs/${org}/members`, { token: owner.token, body: { email: owner.email, role: "staff" } });
  assert.equal(errorCode(self), "already_member");
  const nobody = await call(h.app, "POST", `/api/orgs/${org}/members`, { token: owner.token, body: { email: uniqueEmail("nobody"), role: "staff" } });
  assert.equal(nobody.statusCode, 404);
  const badRole = await call(h.app, "POST", `/api/orgs/${org}/members`, { token: owner.token, body: { email: other.email, role: "admin" } });
  assert.equal(badRole.statusCode, 400);

  const byStaff = await call(h.app, "POST", `/api/orgs/${org}/members`, { token: staff.token, body: { email: other.email, role: "staff" } });
  assert.equal(byStaff.statusCode, 403);
  assert.equal(errorCode(byStaff), "forbidden");
  const byStaffBad = await call(h.app, "POST", `/api/orgs/${org}/members`, { token: staff.token, body: { role: "nope" } });
  assert.equal(byStaffBad.statusCode, 403);
  const byStranger = await call(h.app, "POST", `/api/orgs/${org}/members`, { token: stranger.token, body: { email: other.email, role: "staff" } });
  assert.equal(byStranger.statusCode, 404);
});

test("PATCH changes a role; staff get 403, non-members 404, and unknown targets 404", async () => {
  const owner = await register(h.app);
  const staff = await register(h.app);
  const outsider = await register(h.app);
  const org = await createOrg(h.app, owner);
  await addMember(h.app, org, owner, staff, "staff");
  const promoted = await call(h.app, "PATCH", `/api/orgs/${org}/members/${staff.id}`, { token: owner.token, body: { role: "owner" } });
  assert.equal(promoted.statusCode, 200);
  assert.equal(promoted.json<{ role: string; user: { id: string } }>().role, "owner");
  const demoted = await call(h.app, "PATCH", `/api/orgs/${org}/members/${staff.id}`, { token: owner.token, body: { role: "staff" } });
  assert.equal(demoted.json<{ role: string }>().role, "staff");

  const byStaff = await call(h.app, "PATCH", `/api/orgs/${org}/members/${owner.id}`, { token: staff.token, body: { role: "staff" } });
  assert.equal(byStaff.statusCode, 403);
  const byOutsider = await call(h.app, "PATCH", `/api/orgs/${org}/members/${staff.id}`, { token: outsider.token, body: { role: "owner" } });
  assert.equal(byOutsider.statusCode, 404);
  const notMember = await call(h.app, "PATCH", `/api/orgs/${org}/members/${outsider.id}`, { token: owner.token, body: { role: "owner" } });
  assert.equal(notMember.statusCode, 404);
  const bad = await call(h.app, "PATCH", `/api/orgs/${org}/members/${staff.id}`, { token: owner.token, body: { role: "boss" } });
  assert.equal(bad.statusCode, 400);
  assert.equal((await call(h.app, "DELETE", `/api/orgs/${org}/members/${outsider.id}`, { token: owner.token })).statusCode, 404);
  assert.equal((await call(h.app, "DELETE", `/api/orgs/${org}/members/${owner.id}`, { token: staff.token })).statusCode, 403);
});

test("DELETE removes a member with 204, after which they see 404", async () => {
  const owner = await register(h.app);
  const staff = await register(h.app);
  const org = await createOrg(h.app, owner);
  await addMember(h.app, org, owner, staff, "staff");
  const res = await call(h.app, "DELETE", `/api/orgs/${org}/members/${staff.id}`, { token: owner.token });
  assert.equal(res.statusCode, 204);
  assert.equal(res.body, "");
  assert.equal((await call(h.app, "GET", `/api/orgs/${org}`, { token: staff.token })).statusCode, 404);
  assert.equal((await call(h.app, "DELETE", `/api/orgs/${org}/members/${staff.id}`, { token: owner.token })).statusCode, 404);
});

test("the last owner cannot be demoted or removed; one of two owners can leave", async () => {
  const owner = await register(h.app);
  const second = await register(h.app);
  const org = await createOrg(h.app, owner);
  const demote = await call(h.app, "PATCH", `/api/orgs/${org}/members/${owner.id}`, { token: owner.token, body: { role: "staff" } });
  assert.equal(demote.statusCode, 409);
  assert.equal(errorCode(demote), "last_owner");
  const remove = await call(h.app, "DELETE", `/api/orgs/${org}/members/${owner.id}`, { token: owner.token });
  assert.equal(remove.statusCode, 409);
  assert.equal(errorCode(remove), "last_owner");
  const same = await call(h.app, "PATCH", `/api/orgs/${org}/members/${owner.id}`, { token: owner.token, body: { role: "owner" } });
  assert.equal(same.statusCode, 200);

  await addMember(h.app, org, owner, second, "owner");
  assert.equal((await call(h.app, "DELETE", `/api/orgs/${org}/members/${owner.id}`, { token: owner.token })).statusCode, 204);
  const last = await call(h.app, "DELETE", `/api/orgs/${org}/members/${second.id}`, { token: second.token });
  assert.equal(errorCode(last), "last_owner");
});

test("two owners demoting or removing each other at the same moment leave exactly one owner", async () => {
  for (let round = 0; round < 30; round++) {
    const a = await register(h.app);
    const b = await register(h.app);
    const org = await createOrg(h.app, a);
    await addMember(h.app, org, a, b, "owner");
    const [x, y] =
      round % 2 === 0
        ? await Promise.all([
            call(h.app, "PATCH", `/api/orgs/${org}/members/${b.id}`, { token: a.token, body: { role: "staff" } }),
            call(h.app, "PATCH", `/api/orgs/${org}/members/${a.id}`, { token: b.token, body: { role: "staff" } }),
          ])
        : await Promise.all([
            call(h.app, "DELETE", `/api/orgs/${org}/members/${b.id}`, { token: a.token }),
            call(h.app, "DELETE", `/api/orgs/${org}/members/${a.id}`, { token: b.token }),
          ]);
    const results = [x, y].map((r) => (r && r.statusCode >= 400 ? errorCode(r) : r?.statusCode)).sort();
    assert.deepEqual(results, [round % 2 === 0 ? 200 : 204, "last_owner"], `round ${round}`);
    const owners = await many<{ user_id: string }>(h.db, "SELECT user_id FROM memberships WHERE org_id = $1 AND role = 'owner'", [org]);
    assert.equal(owners.length, 1, `round ${round}`);
  }
});

test("member lists are {user, role}, oldest first, with cursors bound to the org", async () => {
  const owner = await register(h.app);
  const m1 = await register(h.app);
  const m2 = await register(h.app);
  const org = await createOrg(h.app, owner);
  const otherOrg = await createOrg(h.app, owner);
  await addMember(h.app, org, owner, m1, "staff");
  await addMember(h.app, org, owner, m2, "owner");
  await addMember(h.app, otherOrg, owner, m1, "staff");
  const all = (await call(h.app, "GET", `/api/orgs/${org}/members`, { token: m1.token })).json<{ items: { user: { id: string }; role: string }[] }>();
  assert.deepEqual(all.items.map((m) => [m.user.id, m.role]), [[owner.id, "owner"], [m1.id, "staff"], [m2.id, "owner"]]);
  const p1 = (await call(h.app, "GET", `/api/orgs/${org}/members?limit=2`, { token: owner.token })).json<{ items: unknown[]; next_cursor: string }>();
  assert.equal(p1.items.length, 2);
  const p2 = await call(h.app, "GET", `/api/orgs/${org}/members?cursor=${encodeURIComponent(p1.next_cursor)}`, { token: owner.token });
  assert.deepEqual(p2.json<{ items: { user: { id: string } }[] }>().items.map((m) => m.user.id), [m2.id]);
  const crossed = await call(h.app, "GET", `/api/orgs/${otherOrg}/members?cursor=${encodeURIComponent(p1.next_cursor)}`, { token: owner.token });
  assert.equal(crossed.statusCode, 400);
});

test("member changes follow the precedence 404, 403, 400: unknown target beats a bad body, staff beats a bad body", async () => {
  const owner = await register(h.app);
  const staff = await register(h.app);
  const org = await createOrg(h.app, owner);
  await addMember(h.app, org, owner, staff, "staff");
  const unknown = await call(h.app, "PATCH", `/api/orgs/${org}/members/${newId()}`, { token: owner.token, body: { role: 42 } });
  assert.equal(unknown.statusCode, 404);
  const byStaff = await call(h.app, "PATCH", `/api/orgs/${org}/members/${owner.id}`, { token: staff.token, body: { role: 42 } });
  assert.equal(byStaff.statusCode, 403);
  const malformed = await h.app.inject({
    method: "PATCH",
    url: `/api/orgs/${org}/members/${staff.id}`,
    headers: { authorization: `Bearer ${owner.token}`, "content-type": "application/json" },
    payload: "{nope",
  });
  assert.equal(malformed.statusCode, 400);
  assert.equal(errorCode(malformed), "validation_error");
  const missing = await call(h.app, "PATCH", `/api/orgs/${org}/members/${staff.id}`, { token: owner.token, body: {} });
  assert.equal(missing.statusCode, 400);
});

test("member changes check 404 before 403: staff naming a non-member get 404, staff naming a member get 403", async () => {
  const owner = await register(h.app);
  const staff = await register(h.app);
  const outsider = await register(h.app);
  const org = await createOrg(h.app, owner);
  await addMember(h.app, org, owner, staff, "staff");
  for (const target of [outsider.id, newId()]) {
    const patch = await call(h.app, "PATCH", `/api/orgs/${org}/members/${target}`, { token: staff.token, body: { role: "owner" } });
    assert.equal(patch.statusCode, 404, `PATCH ${target}`);
    assert.equal(errorCode(patch), "not_found");
    const del = await call(h.app, "DELETE", `/api/orgs/${org}/members/${target}`, { token: staff.token });
    assert.equal(del.statusCode, 404, `DELETE ${target}`);
    assert.equal(errorCode(del), "not_found");
  }
  const patchMember = await call(h.app, "PATCH", `/api/orgs/${org}/members/${owner.id}`, { token: staff.token, body: { role: "staff" } });
  assert.equal(patchMember.statusCode, 403);
  assert.equal(errorCode(patchMember), "forbidden");
  const delMember = await call(h.app, "DELETE", `/api/orgs/${org}/members/${owner.id}`, { token: staff.token });
  assert.equal(delMember.statusCode, 403);
  assert.equal(errorCode(delMember), "forbidden");
  const byOutsider = await call(h.app, "DELETE", `/api/orgs/${org}/members/${newId()}`, { token: outsider.token });
  assert.equal(byOutsider.statusCode, 404);
  const ownerUnknown = await call(h.app, "DELETE", `/api/orgs/${org}/members/${outsider.id}`, { token: owner.token });
  assert.equal(ownerUnknown.statusCode, 404);
});

test("removing a user from the org removes them from every team in it and keeps the other org's teams", async () => {
  const owner = await register(h.app);
  const staff = await register(h.app);
  const org = await createOrg(h.app, owner);
  const other = await createOrg(h.app, owner);
  await addMember(h.app, org, owner, staff, "staff");
  await addMember(h.app, other, owner, staff, "staff");
  const root = await buildTeam(h.db, org);
  const child = await buildTeam(h.db, org, root, "Child");
  const elsewhere = await buildTeam(h.db, other);
  await addTeamMember(h.db, root, staff.id, "lead");
  await addTeamMember(h.db, child, staff.id, "member");
  await addTeamMember(h.db, root, owner.id, "member");
  await addTeamMember(h.db, elsewhere, staff.id, "member");
  const res = await call(h.app, "DELETE", `/api/orgs/${org}/members/${staff.id}`, { token: owner.token });
  assert.equal(res.statusCode, 204);
  const teamsOf = async (userId: string) =>
    (await many<{ team_id: string }>(h.db, "SELECT team_id FROM team_memberships WHERE user_id = $1 ORDER BY team_id", [userId])).map((r) => r.team_id);
  assert.deepEqual(await teamsOf(staff.id), [elsewhere.id]);
  assert.deepEqual(await teamsOf(owner.id), [root.id]);
});

test("a team lead who is org staff still gets 403 on every member route, lists the org as staff, and never counts as an owner", async () => {
  const owner = await register(h.app);
  const lead = await register(h.app);
  const other = await register(h.app);
  const outsider = await register(h.app);
  const org = await createOrg(h.app, owner);
  await addMember(h.app, org, owner, lead, "staff");
  await addMember(h.app, org, owner, other, "staff");
  const team = await buildTeam(h.db, org);
  await addTeamMember(h.db, team, lead.id, "lead");
  await addTeamMember(h.db, team, other.id, "member");

  const add = await call(h.app, "POST", `/api/orgs/${org}/members`, { token: lead.token, body: { email: outsider.email, role: "staff" } });
  const patch = await call(h.app, "PATCH", `/api/orgs/${org}/members/${other.id}`, { token: lead.token, body: { role: "owner" } });
  const remove = await call(h.app, "DELETE", `/api/orgs/${org}/members/${other.id}`, { token: lead.token });
  assert.deepEqual([add, patch, remove].map((r) => [r.statusCode, errorCode(r)]), [
    [403, "forbidden"],
    [403, "forbidden"],
    [403, "forbidden"],
  ]);
  assert.equal((await call(h.app, "GET", `/api/orgs/${org}/members`, { token: lead.token })).statusCode, 200);

  const orgs = await call(h.app, "GET", "/api/orgs", { token: lead.token });
  assert.deepEqual(
    orgs.json<{ items: { id: string; role: string }[] }>().items.map((o) => [o.id, o.role]),
    [[org, "staff"]],
  );

  const demote = await call(h.app, "PATCH", `/api/orgs/${org}/members/${owner.id}`, { token: owner.token, body: { role: "staff" } });
  assert.equal(demote.statusCode, 409);
  assert.equal(errorCode(demote), "last_owner");
});
