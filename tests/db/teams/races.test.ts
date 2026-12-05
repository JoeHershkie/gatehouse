import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { many, one } from "../../../src/shared/db.ts";
import { testPool } from "../helpers.ts";
import { buildTenant, startApp, type Harness, type Org } from "./harness.ts";

const db = testPool();
let h: Harness;

before(async () => {
  h = await startApp(db);
});
after(async () => {
  await h.close();
  await db.end();
});

const teamUrl = (t: Org, id: string) => `/api/orgs/${t.org.id}/teams/${id}`;
const sorted = (xs: number[]) => [...xs].sort((a, b) => a - b);

async function maxDepth(orgId: string): Promise<number> {
  return (await one<{ d: number }>(db, "SELECT max(depth)::int AS d FROM teams WHERE org_id = $1", [orgId]))?.d ?? 0;
}

test("two concurrent moves that together would build a cycle: exactly one succeeds", async () => {
  for (let i = 0; i < 5; i++) {
    const t = await buildTenant(db);
    const a = await t.team(null, "A");
    const b = await t.team(null, "B");
    const [ab, ba] = await Promise.all([
      h.call("PATCH", teamUrl(t, a.id), t.owner.token, { parent_team_id: b.id }),
      h.call("PATCH", teamUrl(t, b.id), t.owner.token, { parent_team_id: a.id }),
    ]);
    assert.deepEqual(sorted([ab.status, ba.status]), [200, 400]);
    assert.equal([ab, ba].find((r) => r.status === 400)?.body.error?.code, "team_cycle");
    const roots = await many(db, "SELECT id FROM teams WHERE org_id = $1 AND parent_team_id IS NULL", [t.org.id]);
    assert.equal(roots.length, 1);
  }
});

test("two concurrent moves that are each fine but together pass level 5: exactly one succeeds", async () => {
  for (let i = 0; i < 5; i++) {
    const t = await buildTenant(db);
    const x = await t.team(null, "X");
    const x3 = await t.team(await t.team(x, "X2"), "X3");
    const y = await t.team(null, "Y");
    const y2 = await t.team(y, "Y2");
    const z = await t.team(null, "Z");
    await t.team(z, "Z2");
    const [first, second] = await Promise.all([
      h.call("PATCH", teamUrl(t, y.id), t.owner.token, { parent_team_id: x3.id }),
      h.call("PATCH", teamUrl(t, z.id), t.owner.token, { parent_team_id: y2.id }),
    ]);
    assert.deepEqual(sorted([first.status, second.status]), [200, 400]);
    assert.equal([first, second].find((r) => r.status === 400)?.body.error?.code, "team_too_deep");
    assert.ok((await maxDepth(t.org.id)) <= 5);
  }
});

test("a team delete racing an event move into it never leaves an event in a deleted team", async () => {
  for (let i = 0; i < 5; i++) {
    const t = await buildTenant(db);
    const team = await t.team();
    const event = await t.event();
    const [del, move] = await Promise.all([
      h.call("DELETE", teamUrl(t, team.id), t.owner.token),
      h.call("PATCH", `/api/orgs/${t.org.id}/events/${event.id}`, t.owner.token, { team_id: team.id }),
    ]);
    const outcome = `${del.status}/${move.status}`;
    assert.ok(outcome === "204/404" || outcome === "409/200", outcome);
    const row = await one<{ team_id: string | null; exists: boolean }>(
      db,
      "SELECT e.team_id, EXISTS (SELECT 1 FROM teams WHERE id = $2) AS exists FROM events e WHERE e.id = $1",
      [event.id, team.id],
    );
    assert.equal(row?.exists, outcome === "409/200");
    assert.equal(row?.team_id, outcome === "409/200" ? team.id : null);
  }
});

test("adding a team member while an owner removes them from the org leaves no team membership for a non-member", async () => {
  for (let i = 0; i < 5; i++) {
    const t = await buildTenant(db);
    const team = await t.team();
    const staff = await t.staff();
    const [add, remove] = await Promise.all([
      h.call("POST", `${teamUrl(t, team.id)}/members`, t.owner.token, { user_id: staff.user.id, role: "member" }),
      h.call("DELETE", `/api/orgs/${t.org.id}/members/${staff.user.id}`, t.owner.token),
    ]);
    assert.ok([201, 404].includes(add.status), String(add.status));
    assert.equal(remove.status, 204);
    assert.equal((await many(db, "SELECT 1 FROM team_memberships WHERE user_id = $1", [staff.user.id])).length, 0);
  }
});

test("two leads removing a user's last two teams at once: exactly one succeeds, the user keeps a team", async () => {
  for (let i = 0; i < 5; i++) {
    const t = await buildTenant(db);
    const a = await t.team(null, "A");
    const b = await t.team(null, "B");
    const leadA = await t.staff();
    const leadB = await t.staff();
    await t.join(a, leadA, "lead");
    await t.join(b, leadB, "lead");
    const user = await t.staff();
    await t.join(a, user, "member");
    await t.join(b, user, "member");
    const [ra, rb] = await Promise.all([
      h.call("DELETE", `${teamUrl(t, a.id)}/members/${user.user.id}`, leadA.token),
      h.call("DELETE", `${teamUrl(t, b.id)}/members/${user.user.id}`, leadB.token),
    ]);
    assert.deepEqual(sorted([ra.status, rb.status]), [204, 403]);
    assert.equal((await many(db, "SELECT 1 FROM team_memberships WHERE user_id = $1", [user.user.id])).length, 1);
  }
});

test("a lead removed from their team mid-request cannot add a member: access is re-read under the org lock", async () => {
  for (let i = 0; i < 5; i++) {
    const t = await buildTenant(db);
    const team = await t.team();
    const lead = await t.staff();
    await t.join(team, lead, "lead");
    const other = await t.staff();
    await t.join(team, other, "member");
    const child = await t.team(team, "Child");
    const [removeLead, add] = await Promise.all([
      h.call("DELETE", `${teamUrl(t, team.id)}/members/${lead.user.id}`, t.owner.token),
      h.call("POST", `${teamUrl(t, child.id)}/members`, lead.token, { user_id: other.user.id, role: "member" }),
    ]);
    assert.equal(removeLead.status, 204);
    const added = await one(db, "SELECT 1 FROM team_memberships WHERE team_id = $1 AND user_id = $2", [child.id, other.user.id]);
    assert.equal(add.status === 201, added !== undefined);
    assert.ok([201, 403].includes(add.status), String(add.status));
  }
});
