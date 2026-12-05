import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { many, one } from "../../../src/shared/db.ts";
import { testPool } from "../helpers.ts";
import { buildTenant, person, startApp, type Harness, type Org } from "./harness.ts";

const db = testPool();
let h: Harness;

before(async () => {
  h = await startApp(db);
});
after(async () => {
  await h.close();
  await db.end();
});

const teamsUrl = (t: Org) => `/api/orgs/${t.org.id}/teams`;

async function depthOf(id: string): Promise<number | undefined> {
  return (await one<{ depth: number }>(db, "SELECT depth FROM teams WHERE id = $1", [id]))?.depth;
}

async function chain(t: Org, levels: number): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < levels; i++) {
    const res = await h.call("POST", teamsUrl(t), t.owner.token, { name: `L${i + 1}`, parent_team_id: ids[i - 1] ?? null });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    ids.push((res.body.team as { id: string }).id);
  }
  return ids;
}

test("an owner creates a root and children down to level 5; level 6 is 400 team_too_deep", async () => {
  const t = await buildTenant(db);
  const ids = await chain(t, 5);
  const res = await h.call("POST", teamsUrl(t), t.owner.token, { name: "L6", parent_team_id: ids[4] });
  assert.equal(res.status, 400);
  assert.equal(res.body.error?.code, "team_too_deep");
  const root = await h.call("POST", teamsUrl(t), t.owner.token, { name: "Root" });
  assert.equal(root.status, 201);
  assert.deepEqual(Object.keys(root.body.team as object).sort(), ["created_at", "id", "name", "org_id", "parent_team_id"]);
  assert.equal((root.body.team as { parent_team_id: unknown }).parent_team_id, null);
});

test("moving a subtree rewrites every depth, and refuses when any descendant would pass level 5", async () => {
  const t = await buildTenant(db);
  const [a = "", a2 = "", a3 = ""] = await chain(t, 3);
  const [b = "", b2 = "", b3 = ""] = await chain(t, 3);
  const tooDeep = await h.call("PATCH", `${teamsUrl(t)}/${a}`, t.owner.token, { parent_team_id: b3 });
  assert.equal(tooDeep.status, 400);
  assert.equal(tooDeep.body.error?.code, "team_too_deep");
  assert.equal(await depthOf(a3), 3, "a refused move changes nothing");
  const ok = await h.call("PATCH", `${teamsUrl(t)}/${a2}`, t.owner.token, { parent_team_id: b2, name: "Moved" });
  assert.equal(ok.status, 200);
  assert.deepEqual([ok.body.team && (ok.body.team as { name: string }).name, await depthOf(a2), await depthOf(a3)], ["Moved", 3, 4]);
  const root = await h.call("PATCH", `${teamsUrl(t)}/${a2}`, t.owner.token, { parent_team_id: null });
  assert.equal(root.status, 200);
  assert.deepEqual([await depthOf(a2), await depthOf(a3), await depthOf(b)], [1, 2, 1]);
});

test("a parent that is the team itself or a descendant is 400 team_cycle, which wins over team_too_deep", async () => {
  const t = await buildTenant(db);
  const ids = await chain(t, 5);
  const self = await h.call("PATCH", `${teamsUrl(t)}/${ids[0]}`, t.owner.token, { parent_team_id: ids[0] });
  assert.equal(self.body.error?.code, "team_cycle");
  const deep = await h.call("PATCH", `${teamsUrl(t)}/${ids[0]}`, t.owner.token, { parent_team_id: ids[4] });
  assert.equal(deep.status, 400);
  assert.equal(deep.body.error?.code, "team_cycle");
});

test("delete: 409 team_not_empty with a child or an event of any status, else 204 and its memberships go", async () => {
  const t = await buildTenant(db);
  const parent = await t.team();
  const child = await t.team(parent);
  const withEvent = await t.team();
  await t.event(withEvent.id, "cancelled");
  for (const id of [parent.id, withEvent.id]) {
    const res = await h.call("DELETE", `${teamsUrl(t)}/${id}`, t.owner.token);
    assert.equal(res.status, 409);
    assert.equal(res.body.error?.code, "team_not_empty");
  }
  const staff = await t.staff();
  await t.join(child, staff, "member");
  assert.equal((await h.call("DELETE", `${teamsUrl(t)}/${child.id}`, t.owner.token)).status, 204);
  assert.equal((await many(db, "SELECT 1 FROM team_memberships WHERE team_id = $1", [child.id])).length, 0);
  assert.equal((await h.call("DELETE", `${teamsUrl(t)}/${child.id}`, t.owner.token)).status, 404);
});

test("precedence: non-member 404, other org's team 404, staff 403 before a bad body, then 400", async () => {
  const t = await buildTenant(db);
  const other = await buildTenant(db);
  const foreign = await other.team();
  const team = await t.team();
  const lead = await t.staff();
  await t.join(team, lead, "lead");
  const outsider = await person(db);
  assert.equal((await h.call("GET", teamsUrl(t), outsider.token)).status, 404);
  assert.equal((await h.call("PATCH", `${teamsUrl(t)}/${foreign.id}`, t.owner.token, { name: "x" })).status, 404);
  assert.equal((await h.call("PATCH", `${teamsUrl(t)}/${team.id}`, lead.token, { name: 5 })).status, 403);
  assert.equal((await h.call("DELETE", `${teamsUrl(t)}/${team.id}`, lead.token)).status, 403);
  assert.equal((await h.call("PATCH", `${teamsUrl(t)}/${team.id}`, t.owner.token, { name: 5 })).status, 400);
  assert.equal((await h.call("PATCH", `${teamsUrl(t)}/${team.id}`, t.owner.token, {})).status, 400);
  assert.equal((await h.call("POST", teamsUrl(t), t.owner.token, { name: "x", parent_team_id: foreign.id })).status, 404);
  assert.equal((await h.call("POST", teamsUrl(t), t.owner.token, { name: "" })).status, 400);
  assert.equal((await h.call("POST", teamsUrl(t), lead.token, { name: "root" })).status, 403);
  assert.equal((await h.call("POST", teamsUrl(t), lead.token, { name: "child", parent_team_id: team.id })).status, 201);
  const member = await t.staff();
  await t.join(team, member, "member");
  assert.equal((await h.call("POST", teamsUrl(t), member.token, { name: "child", parent_team_id: team.id })).status, 403);
  assert.equal((await h.call("GET", `${teamsUrl(t)}/%00`, t.owner.token)).status, 404);
});

test("team and member lists are paginated, oldest first, for any member", async () => {
  const t = await buildTenant(db);
  const a = await t.team(null, "A");
  await t.team(a, "B");
  await t.team(null, "C");
  const staff = await t.staff();
  const first = await h.call("GET", `${teamsUrl(t)}?limit=2`, staff.token);
  assert.equal(first.status, 200);
  const items = first.body.items as { name: string; parent_team_id: string | null }[];
  assert.deepEqual(items.map((i) => i.name), ["A", "B"]);
  assert.equal(items[1]?.parent_team_id, a.id);
  const next = await h.call("GET", `${teamsUrl(t)}?limit=2&cursor=${String(first.body.next_cursor)}`, staff.token);
  assert.deepEqual((next.body.items as { name: string }[]).map((i) => i.name), ["C"]);
  await t.join(a, staff, "lead");
  const members = await h.call("GET", `${teamsUrl(t)}/${a.id}/members`, t.owner.token);
  assert.equal(members.status, 200);
  assert.deepEqual(members.body.items, [{ user: { id: staff.user.id, email: staff.user.email, name: staff.user.name, created_at: staff.user.created_at.toISOString() }, role: "lead" }]);
});

test("members: owner adds anyone in the org; non-member 404; already_member 409 whatever the role", async () => {
  const t = await buildTenant(db);
  const team = await t.team();
  const staff = await t.staff();
  const url = `${teamsUrl(t)}/${team.id}/members`;
  const added = await h.call("POST", url, t.owner.token, { user_id: staff.user.id, role: "member" });
  assert.equal(added.status, 201);
  assert.equal(added.body.team_id, team.id);
  assert.equal(added.body.role, "member");
  assert.equal((added.body.user as { id: string }).id, staff.user.id);
  const again = await h.call("POST", url, t.owner.token, { user_id: staff.user.id, role: "lead" });
  assert.equal(again.status, 409);
  assert.equal(again.body.error?.code, "already_member");
  const stranger = await person(db);
  assert.equal((await h.call("POST", url, t.owner.token, { user_id: stranger.user.id, role: "member" })).status, 404);
  assert.equal((await h.call("POST", url, t.owner.token, { user_id: staff.user.id, role: "boss" })).status, 400);
  assert.equal((await h.call("POST", url, t.owner.token, { role: "member" })).status, 400);
  assert.equal((await h.call("DELETE", `${url}/${stranger.user.id}`, t.owner.token)).status, 404);
  assert.equal((await h.call("DELETE", `${url}/${staff.user.id}`, t.owner.token)).status, 204);
  assert.equal((await h.call("DELETE", `${url}/${staff.user.id}`, t.owner.token)).status, 404);
});

test("a lead manages their subtree only, never a user's first or last team, themselves included", async () => {
  const t = await buildTenant(db);
  const root = await t.team(null, "Toronto");
  const music = await t.team(root, "Music");
  const jazz = await t.team(music, "Jazz");
  const sports = await t.team(root, "Sports");
  const lead = await t.staff();
  await t.join(music, lead, "lead");
  const inSubtree = await t.staff();
  await t.join(jazz, inSubtree, "member");
  const outside = await t.staff();
  await t.join(sports, outside, "member");
  const loose = await t.staff();
  const members = (team: { id: string }) => `${teamsUrl(t)}/${team.id}/members`;

  assert.equal((await h.call("POST", members(music), lead.token, { user_id: inSubtree.user.id, role: "lead" })).status, 201);
  assert.equal((await h.call("POST", members(music), lead.token, { user_id: outside.user.id, role: "member" })).status, 403);
  assert.equal((await h.call("POST", members(music), lead.token, { user_id: loose.user.id, role: "member" })).status, 403);
  assert.equal((await h.call("POST", members(sports), lead.token, { user_id: inSubtree.user.id, role: "member" })).status, 403);
  assert.equal((await h.call("POST", members(root), lead.token, { user_id: inSubtree.user.id, role: "member" })).status, 403);
  assert.equal((await h.call("DELETE", `${members(jazz)}/${inSubtree.user.id}`, lead.token)).status, 204, "not their last team");
  assert.equal((await h.call("DELETE", `${members(music)}/${inSubtree.user.id}`, lead.token)).status, 403, "their last team");
  assert.equal((await h.call("DELETE", `${members(music)}/${lead.user.id}`, lead.token)).status, 403, "the lead's own last team");
  assert.equal((await h.call("DELETE", `${members(music)}/${loose.user.id}`, lead.token)).status, 404, "404 before the last-team 403");
  assert.equal((await h.call("DELETE", `${members(music)}/${lead.user.id}`, t.owner.token)).status, 204);
  const member = await t.staff();
  await t.join(root, member, "member");
  assert.equal((await h.call("POST", members(root), member.token, { user_id: member.user.id, role: "lead" })).status, 403);
});

test("an event team: create in a team, move by owner or a double lead, 404 for another org's team", async () => {
  const t = await buildTenant(db);
  const other = await buildTenant(db);
  const foreign = await other.team();
  const music = await t.team(null, "Music");
  const sports = await t.team(null, "Sports");
  const body = { title: "Show", timezone: "UTC", starts_at_local: "2030-01-01T10:00", ends_at_local: "2030-01-01T12:00" };
  const events = `/api/orgs/${t.org.id}/events`;
  const created = await h.call("POST", events, t.owner.token, { ...body, team_id: music.id });
  assert.equal(created.status, 201);
  const event = created.body.event as { id: string; team_id: string | null };
  assert.equal(event.team_id, music.id);
  assert.equal((await h.call("POST", events, t.owner.token, { ...body, team_id: foreign.id })).status, 404);
  assert.equal(((await h.call("POST", events, t.owner.token, body)).body.event as { team_id: unknown }).team_id, null);

  const lead = await t.staff();
  await t.join(music, lead, "lead");
  const leadOne = await h.call("PATCH", `${events}/${event.id}`, lead.token, { team_id: sports.id });
  assert.equal(leadOne.status, 403, "leads only the current team");
  await t.join(sports, lead, "lead");
  assert.equal((await h.call("PATCH", `${events}/${event.id}`, lead.token, { team_id: null })).status, 403, "a lead never moves to no team");
  const moved = await h.call("PATCH", `${events}/${event.id}`, lead.token, { team_id: sports.id });
  assert.equal(moved.status, 200);
  assert.equal((moved.body.event as { team_id: string }).team_id, sports.id);
  assert.equal((await h.call("PATCH", `${events}/${event.id}`, lead.token, { team_id: sports.id, title: "Same team" })).status, 200);
  assert.equal((await h.call("PATCH", `${events}/${event.id}`, t.owner.token, { team_id: foreign.id })).status, 404);
  const loose = await t.staff();
  assert.equal((await h.call("PATCH", `${events}/${event.id}`, loose.token, { team_id: music.id })).status, 403);

  const member = await t.staff();
  await t.join(music, member, "member");
  assert.equal((await h.call("GET", `${events}/${event.id}`, member.token)).status, 404, "sideways");
  assert.equal((await h.call("POST", events, member.token, { ...body, team_id: sports.id })).status, 403);
  assert.equal((await h.call("POST", events, member.token, { ...body, team_id: music.id })).status, 201);
  const list = await h.call("GET", events, member.token);
  assert.ok((list.body.items as { team_id: string | null }[]).every((e) => e.team_id === null || e.team_id === music.id));
});

test("a cancelled event can still be moved off its team by the owner, so the team can be deleted", async () => {
  const t = await buildTenant(db);
  const team = await t.team();
  const event = await t.event(team.id, "cancelled");
  const url = `/api/orgs/${t.org.id}/events/${event.id}`;
  const titled = await h.call("PATCH", url, t.owner.token, { team_id: null, title: "x" });
  assert.equal(titled.status, 409);
  assert.equal(titled.body.error?.code, "event_cancelled");
  assert.equal((await h.call("PATCH", url, t.owner.token, { team_id: null })).status, 200);
  assert.equal((await h.call("DELETE", `${teamsUrl(t)}/${team.id}`, t.owner.token)).status, 204);
});

test("a team_id-only PATCH on a cancelled event that keeps its team is 409 event_cancelled; a real move is 200", async () => {
  const t = await buildTenant(db);
  const music = await t.team(null, "Music");
  const sports = await t.team(null, "Sports");
  const staff = await t.staff();
  const events = `/api/orgs/${t.org.id}/events`;
  const inTeam = await t.event(music.id, "cancelled");
  const noTeam = await t.event(null, "cancelled");
  const stamp = async (id: string) => (await one<{ updated_at: Date }>(db, "SELECT updated_at FROM events WHERE id = $1", [id]))?.updated_at.getTime();
  const before = [await stamp(inTeam.id), await stamp(noTeam.id)];

  for (const [who, token] of [["owner", t.owner.token], ["staff", staff.token]] as const) {
    const same = await h.call("PATCH", `${events}/${inTeam.id}`, token, { team_id: music.id });
    assert.equal(same.status, 409, `${who}: same team`);
    assert.equal(same.body.error?.code, "event_cancelled");
    const stillNull = await h.call("PATCH", `${events}/${noTeam.id}`, token, { team_id: null });
    assert.equal(stillNull.status, 409, `${who}: still no team`);
    assert.equal(stillNull.body.error?.code, "event_cancelled");
  }
  assert.deepEqual([await stamp(inTeam.id), await stamp(noTeam.id)], before, "nothing written");

  assert.equal((await h.call("PATCH", `${events}/${inTeam.id}`, t.owner.token, { team_id: "missing" })).status, 404, "404 before 409");
  assert.equal((await h.call("PATCH", `${events}/${noTeam.id}`, staff.token, { team_id: music.id })).status, 403, "403 before 409");

  const moved = await h.call("PATCH", `${events}/${inTeam.id}`, t.owner.token, { team_id: sports.id });
  assert.equal(moved.status, 200);
  assert.equal((moved.body.event as { team_id: string }).team_id, sports.id);
  const toNone = await h.call("PATCH", `${events}/${inTeam.id}`, t.owner.token, { team_id: null });
  assert.equal(toNone.status, 200);
  assert.equal((toNone.body.event as { team_id: unknown }).team_id, null);
  const toTeam = await h.call("PATCH", `${events}/${noTeam.id}`, t.owner.token, { team_id: music.id });
  assert.equal(toTeam.status, 200);
  assert.equal((toTeam.body.event as { team_id: string }).team_id, music.id);
});

test("removing a team member: a userId not in the team is 404 before the 403 for a caller who may not manage the team", async () => {
  const t = await buildTenant(db);
  const music = await t.team(null, "Music");
  const sports = await t.team(null, "Sports");
  const inMusic = await t.staff();
  await t.join(music, inMusic, "member");
  const inSports = await t.staff();
  await t.join(sports, inSports, "member");
  const outside = await t.staff();
  const loose = await t.staff();
  const url = (userId: string) => `${teamsUrl(t)}/${music.id}/members/${userId}`;

  for (const [who, caller] of [["team member", inMusic], ["staff in no team", loose]] as const) {
    for (const [what, userId] of [["a made-up id", "no-such-user"], ["an org member outside the team", outside.user.id], ["another team's member", inSports.user.id]] as const) {
      const res = await h.call("DELETE", url(userId), caller.token);
      assert.equal(res.status, 404, `${who}, ${what}`);
      assert.equal(res.body.error?.code, "not_found");
    }
    const real = await h.call("DELETE", url(inMusic.user.id), caller.token);
    assert.equal(real.status, 403, `${who}, a real member of the team`);
    assert.equal(real.body.error?.code, "forbidden");
  }
  assert.equal((await many(db, "SELECT 1 FROM team_memberships WHERE team_id = $1", [music.id])).length, 1, "nothing removed");
});

test("removing a team member: the lead's last-team 403 comes before the 400 for a malformed JSON body", async () => {
  const t = await buildTenant(db);
  const music = await t.team(null, "Music");
  const jazz = await t.team(music, "Jazz");
  const lead = await t.staff();
  await t.join(music, lead, "lead");
  const onlyJazz = await t.staff();
  await t.join(jazz, onlyJazz, "member");
  const twoTeams = await t.staff();
  await t.join(music, twoTeams, "member");
  await t.join(jazz, twoTeams, "member");
  const badDelete = (team: { id: string }, userId: string) =>
    h.app.inject({
      method: "DELETE",
      url: `${teamsUrl(t)}/${team.id}/members/${userId}`,
      headers: { authorization: `Bearer ${lead.token}`, "content-type": "application/json" },
      payload: "{not json",
    });

  const last = await badDelete(jazz, onlyJazz.user.id);
  assert.equal(last.statusCode, 403, "the target's only team");
  assert.equal((JSON.parse(last.body) as { error: { code: string } }).error.code, "forbidden");
  const notLast = await badDelete(jazz, twoTeams.user.id);
  assert.equal(notLast.statusCode, 400, "not the target's last team");
  assert.equal((JSON.parse(notLast.body) as { error: { code: string } }).error.code, "validation_error");
  assert.equal((await many(db, "SELECT 1 FROM team_memberships WHERE team_id = $1", [jazz.id])).length, 2, "nothing removed");
});
