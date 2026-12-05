import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { deny, ok, send, tag } from "./http.ts";
import { placedEvent, POSITIONS, teamWorld, who } from "./teams.ts";
import type { TeamWorld } from "./teams.ts";
import { makeOrg, person, team } from "./world.ts";
import type { Person } from "./world.ts";

function at(tw: TeamWorld, key: string): Person {
  const pos = POSITIONS.find((p) => p.key === key);
  assert.ok(pos, `position ${key}`);
  return who(tw, pos);
}

async function roleIn(tw: TeamWorld, teamId: string, userId: string): Promise<string | undefined> {
  const page = ok<{ items: { user: { id: string }; role: string }[] }>(await send("GET", `/api/orgs/${tw.org.id}/teams/${teamId}/members?limit=100`, { token: tw.owner.token }), 200, "team members");
  return page.items.find((m) => m.user.id === userId)?.role;
}

async function teamsOf(tw: TeamWorld): Promise<{ id: string; org_id?: string; name: string; parent_team_id: string | null }[]> {
  return ok<{ items: { id: string; org_id?: string; name: string; parent_team_id: string | null }[] }>(await send("GET", `/api/orgs/${tw.org.id}/teams?limit=100`, { token: tw.owner.token }), 200, "teams").items;
}

const members = (tw: TeamWorld, teamId: string) => `/api/orgs/${tw.org.id}/teams/${teamId}/members`;

describe("tenancy: nobody raises their own reach through teams", { concurrency: 3 }, () => {
  test("C-636 C-625 C-631 a team member cannot make themselves lead of their own team, or join its parent or a sibling, and their role stays", async () => {
    const tw = await teamWorld();
    const m = at(tw, "member@event");
    deny(await send("POST", members(tw, tw.teams.event), { token: m.token, body: { user_id: m.id, role: "lead" } }), 403, "forbidden", "member re-adds themselves as lead");
    deny(await send("POST", members(tw, tw.teams.root), { token: m.token, body: { user_id: m.id, role: "lead" } }), 403, "forbidden", "member joins the parent team");
    deny(await send("POST", members(tw, tw.teams.sibling), { token: m.token, body: { user_id: m.id, role: "member" } }), 403, "forbidden", "member joins a sibling team");
    assert.equal(await roleIn(tw, tw.teams.event, m.id), "member");
    assert.equal(await roleIn(tw, tw.teams.root, m.id), undefined);
    assert.equal(await roleIn(tw, tw.teams.sibling, m.id), undefined);
  });

  test("C-625 C-636 C-607 C-608 a lead of a descendant team cannot add themselves to the team above, a sibling or a root, nor create teams there", async () => {
    const tw = await teamWorld();
    const lead = at(tw, "lead@descendant");
    for (const [label, teamId] of [["the parent", tw.teams.event], ["the root", tw.teams.root], ["a sibling of the parent", tw.teams.sibling], ["an unrelated root", tw.teams.apart]] as const) {
      deny(await send("POST", members(tw, teamId), { token: lead.token, body: { user_id: lead.id, role: "lead" } }), 403, "forbidden", `a descendant's lead joins ${label}`);
      assert.equal(await roleIn(tw, teamId, lead.id), undefined, `not added to ${label}`);
      const name = `Escalated ${tag()}`;
      deny(await send("POST", `/api/orgs/${tw.org.id}/teams`, { token: lead.token, body: { name, parent_team_id: teamId } }), 403, "forbidden", `a descendant's lead creates a team under ${label}`);
      assert.ok(!(await teamsOf(tw)).some((t) => t.name === name));
    }
    deny(await send("POST", `/api/orgs/${tw.org.id}/teams`, { token: lead.token, body: { name: `Root ${tag()}` } }), 403, "forbidden", "a lead creates a root team");
  });

  test("C-579 C-636 C-621 a lead cannot rename, move or delete their own team, or lift it to a root", async () => {
    const tw = await teamWorld();
    const lead = at(tw, "lead@event");
    const before = (await teamsOf(tw)).find((t) => t.id === tw.teams.event);
    for (const body of [{ name: "Renamed by lead" }, { parent_team_id: null }, { parent_team_id: tw.teams.apart }]) {
      deny(await send("PATCH", `/api/orgs/${tw.org.id}/teams/${tw.teams.event}`, { token: lead.token, body }), 403, "forbidden", `lead PATCHes their team with ${JSON.stringify(body)}`);
    }
    const child = await team(tw.owner, tw.org.id, tw.teams.event);
    deny(await send("DELETE", `/api/orgs/${tw.org.id}/teams/${child}`, { token: lead.token }), 403, "forbidden", "lead deletes an empty child of their team");
    assert.deepEqual((await teamsOf(tw)).find((t) => t.id === tw.teams.event), before);
    assert.ok((await teamsOf(tw)).some((t) => t.id === child));
  });

  test("C-625 C-628 C-636 a lead cannot remove a lead of an ancestor team or an owner who sits in another branch", async () => {
    const tw = await teamWorld();
    const lead = at(tw, "lead@event");
    const above = at(tw, "lead@ancestor");
    const owner2 = at(tw, "owner-in-team");
    deny(await send("DELETE", `${members(tw, tw.teams.root)}/${above.id}`, { token: lead.token }), 403, "forbidden", "a lead removes the lead of the team above");
    deny(await send("DELETE", `${members(tw, tw.teams.sibling)}/${owner2.id}`, { token: lead.token }), 403, "forbidden", "a lead removes an owner from a sibling team");
    assert.equal(await roleIn(tw, tw.teams.root, above.id), "lead");
    assert.equal(await roleIn(tw, tw.teams.sibling, owner2.id), "member");
  });

  test("C-627 C-636 staff in no team cannot put themselves or anyone into a team", async () => {
    const tw = await teamWorld();
    const loose = at(tw, "loose");
    for (const teamId of [tw.teams.root, tw.teams.event, tw.teams.apart]) {
      deny(await send("POST", members(tw, teamId), { token: loose.token, body: { user_id: loose.id, role: "lead" } }), 403, "forbidden", "staff in no team joins a team as lead");
      assert.equal(await roleIn(tw, teamId, loose.id), undefined);
    }
  });

  test("C-596 C-637 C-638 a lead cannot pull in a user or a team of another org: 404, and nothing is added", async () => {
    const tw = await teamWorld();
    const lead = at(tw, "lead@event");
    const other = await person("otherorg");
    const otherOrg = await makeOrg(other);
    const otherTeam = await team(other, otherOrg.id);
    deny(await send("POST", members(tw, tw.teams.event), { token: lead.token, body: { user_id: other.id, role: "member" } }), 404, "not_found", "a lead adds another org's owner");
    deny(await send("POST", `/api/orgs/${tw.org.id}/teams`, { token: lead.token, body: { name: `Under foreign ${tag()}`, parent_team_id: otherTeam } }), 404, "not_found", "a lead creates a team under another org's team");
    deny(await send("POST", members(tw, otherTeam), { token: lead.token, body: { user_id: lead.id, role: "lead" } }), 404, "not_found", "a lead adds themselves to another org's team through their own org's path");
    deny(await send("POST", `/api/orgs/${otherOrg.id}/teams/${otherTeam}/members`, { token: lead.token, body: { user_id: lead.id, role: "lead" } }), 404, "not_found", "a lead adds themselves to another org's team through its path");
    const e = await placedEvent(tw, tw.teams.event, false);
    deny(await send("PATCH", `/api/orgs/${tw.org.id}/events/${e.eventId}`, { token: lead.token, body: { team_id: otherTeam } }), 404, "not_found", "a lead moves an event into another org's team");
    const theirs = ok<{ items: { user: { id: string } }[] }>(await send("GET", `/api/orgs/${otherOrg.id}/teams/${otherTeam}/members`, { token: other.token }), 200, "other org's team members").items;
    assert.deepEqual(theirs, []);
    assert.equal(await roleIn(tw, tw.teams.event, other.id), undefined);
  });

  test("C-572 C-584 body fields naming another org or team are ignored: the path decides where a team or a membership goes", async () => {
    const tw = await teamWorld();
    const other = await person("otherorg");
    const otherOrg = await makeOrg(other);
    const otherTeam = await team(other, otherOrg.id);
    const name = `Pathbound ${tag()}`;
    const made = ok<{ team: { id: string; org_id?: string; parent_team_id: string | null } }>(
      await send("POST", `/api/orgs/${tw.org.id}/teams`, { token: tw.owner.token, body: { name, org_id: otherOrg.id } }),
      201,
      "owner creates a team naming another org in the body",
    ).team;
    assert.ok((await teamsOf(tw)).some((t) => t.id === made.id), "the team is in the path's org");
    const foreign = ok<{ items: { id: string }[] }>(await send("GET", `/api/orgs/${otherOrg.id}/teams?limit=100`, { token: other.token }), 200, "other org teams").items;
    assert.deepEqual(foreign.map((t) => t.id), [otherTeam], "the other org gained no team");
    const lead = at(tw, "lead@event");
    const target = at(tw, "member@descendant");
    const added = ok<{ team_id: string }>(
      await send("POST", members(tw, tw.teams.event), { token: lead.token, body: { user_id: target.id, role: "member", team_id: tw.teams.apart } }),
      201,
      "a lead adds a subtree member naming another team in the body",
    );
    assert.equal(added.team_id, tw.teams.event);
    assert.equal(await roleIn(tw, tw.teams.apart, target.id), undefined);
    ok(await send("DELETE", `${members(tw, tw.teams.event)}/${target.id}`, { token: tw.owner.token }), 204, "owner tidies up");
  });
});
