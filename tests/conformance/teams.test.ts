import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError, expectIso, expectOk, expectStatus } from "./lib/http.ts";
import type { Res } from "./lib/http.ts";
import { addMember, createEvent, createOrg, register } from "./lib/fixtures.ts";
import type { Account, Org } from "./lib/fixtures.ts";
import {
  addTeamMember,
  addTeamMemberReq,
  createTeam,
  createTeamReq,
  deleteTeamReq,
  listTeams,
  patchTeamReq,
  removeTeamMemberReq,
  staffOf,
  teamWorld,
} from "./lib/teams.ts";
import type { Team, TeamEvent } from "./lib/teams.ts";

const GHOST = "00000000-0000-4000-8000-00000000fade";

function expectCode<T>(res: Res<T>, status: number, code: string): void {
  assert.equal(res.status, status, `${res.req}: expected ${status} ${code}, got ${res.status} ${res.text.slice(0, 300)}`);
  assert.ok(res.err, `${res.req}: expected an {"error":{code,message}} body, got ${res.text.slice(0, 300)}`);
  assert.equal(typeof (res.json as { error: { message: unknown } }).error.message, "string", `${res.req}: error.message must be a string`);
  assert.equal(res.err.code, code, `${res.req}: expected code ${code}, got ${res.text.slice(0, 300)}`);
}

interface Base {
  owner: Account;
  org: Org;
}

async function base(): Promise<Base> {
  const owner = await register({ name: "Team Owner" });
  const org = await createOrg(owner.token);
  return { owner, org };
}

function patchEventReq(token: string, orgId: string, eventId: string, body: Record<string, unknown>): Promise<Res<{ event: TeamEvent }>> {
  return api<{ event: TeamEvent }>("PATCH", `/api/orgs/${orgId}/events/${eventId}`, { token, body });
}

async function chain(token: string, orgId: string, levels: number, under: string | null = null): Promise<Team[]> {
  const out: Team[] = [];
  let parent = under;
  for (let i = 0; i < levels; i++) {
    const t = await createTeam(token, orgId, parent, `Level ${i + 1}`);
    out.push(t);
    parent = t.id;
  }
  return out;
}

async function pageIds(path: string, token: string): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < 100; i++) {
    const q: string = `?limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const page = expectOk(await api<{ items: { id: string }[]; next_cursor: string | null }>("GET", `${path}${q}`, { token }));
    assert.ok(Array.isArray(page.items), `${path}: items is a list`);
    assert.ok(page.items.length <= 1, `${path}: limit=1 returned ${page.items.length} items`);
    ids.push(...page.items.map((t) => t.id));
    cursor = page.next_cursor;
    if (!cursor) return ids;
  }
  return assert.fail(`${path}: more than 100 pages`);
}

function getTeam(teams: Team[], id: string): Team | undefined {
  return teams.find((t) => t.id === id);
}

describe("teams: create", () => {
  test("C-572 C-573 an owner creates a root team: 201 {team} with id, org_id, name, parent_team_id null and created_at", async () => {
    const b = await base();
    const team = expectOk(await createTeamReq(b.owner.token, b.org.id, { name: "Toronto" }), 201).team;
    assert.equal(typeof team.id, "string");
    assert.ok(team.id.length > 0);
    assert.equal(team.org_id, b.org.id);
    assert.equal(team.name, "Toronto");
    assert.equal(team.parent_team_id, null);
    expectIso(team.created_at, "team created_at");
    assert.ok(getTeam(await listTeams(b.owner.token, b.org.id), team.id), "the new team is listed");
  });

  test("C-572 C-573 C-622 an owner creates a child team with parent_team_id", async () => {
    const b = await base();
    const root = await createTeam(b.owner.token, b.org.id, null, "Toronto");
    const child = expectOk(await createTeamReq(b.owner.token, b.org.id, { name: "Music", parent_team_id: root.id }), 201).team;
    assert.equal(child.parent_team_id, root.id);
    assert.equal(child.org_id, b.org.id);
    assert.equal(child.name, "Music");
  });

  test("C-573 parent_team_id null is the same as omitting it: a root team", async () => {
    const b = await base();
    const t = expectOk(await createTeamReq(b.owner.token, b.org.id, { name: "Root", parent_team_id: null }), 201).team;
    assert.equal(t.parent_team_id, null);
  });

  test("C-573 a missing, empty, null, mistyped or over-long name is 400 validation_error and creates nothing", async () => {
    const b = await base();
    for (const body of [{}, { name: "" }, { name: null }, { name: 5 }, { name: ["x"] }, { name: "n".repeat(201) }, { parent_team_id: null }]) {
      expectError(await createTeamReq(b.owner.token, b.org.id, body), 400, "validation_error");
    }
    expectError(await api("POST", `/api/orgs/${b.org.id}/teams`, { token: b.owner.token, raw: "{bad", headers: { "content-type": "application/json" } }), 400, "validation_error");
    assert.equal((await listTeams(b.owner.token, b.org.id)).length, 0);
  });

  test("C-573 a name of 1 and of 200 characters is accepted, and names need not be unique", async () => {
    const b = await base();
    expectOk(await createTeamReq(b.owner.token, b.org.id, { name: "a" }), 201);
    const long = "n".repeat(200);
    const t = expectOk(await createTeamReq(b.owner.token, b.org.id, { name: long }), 201).team;
    assert.equal(t.name, long);
    expectOk(await createTeamReq(b.owner.token, b.org.id, { name: "a" }), 201);
    assert.equal((await listTeams(b.owner.token, b.org.id)).length, 3);
  });

  test("C-573 C-637 a parent_team_id that names no team of this org is 404; a non-string one is 400", async () => {
    const b = await base();
    const other = await base();
    const foreign = await createTeam(other.owner.token, other.org.id);
    for (const parent of [GHOST, "not-a-team", foreign.id]) {
      expectError(await createTeamReq(b.owner.token, b.org.id, { name: "Child", parent_team_id: parent }), 404, "not_found");
    }
    for (const parent of [5, true, { id: GHOST }]) {
      expectError(await createTeamReq(b.owner.token, b.org.id, { name: "Child", parent_team_id: parent }), 400, "validation_error");
    }
    assert.equal((await listTeams(b.owner.token, b.org.id)).length, 0);
    assert.equal((await listTeams(other.owner.token, other.org.id)).length, 1);
  });

  test("C-621 only owners create root teams: staff in no team, team members and leads get 403", async () => {
    const w = await teamWorld();
    for (const who of [w.people.plain, w.people.memberMusic, w.people.leadToronto, w.people.leadMusic]) {
      expectError(await createTeamReq(who.token, w.org.id, { name: "Rogue root" }), 403, "forbidden");
      expectError(await createTeamReq(who.token, w.org.id, { name: "Rogue root", parent_team_id: null }), 403, "forbidden");
    }
    assert.equal((await listTeams(w.owner.token, w.org.id)).length, 4);
  });

  test("C-622 the lead of a team, or of any of its ancestors, creates child teams under it", async () => {
    const w = await teamWorld();
    const a = expectOk(await createTeamReq(w.people.leadMusic.token, w.org.id, { name: "Indie", parent_team_id: w.teams.music.id }), 201).team;
    assert.equal(a.parent_team_id, w.teams.music.id);
    const b = expectOk(await createTeamReq(w.people.leadMusic.token, w.org.id, { name: "Bebop", parent_team_id: w.teams.jazz.id }), 201).team;
    assert.equal(b.parent_team_id, w.teams.jazz.id);
    const c = expectOk(await createTeamReq(w.people.leadToronto.token, w.org.id, { name: "Swing", parent_team_id: w.teams.jazz.id }), 201).team;
    assert.equal(c.parent_team_id, w.teams.jazz.id);
    const d = expectOk(await createTeamReq(w.people.leadToronto.token, w.org.id, { name: "Hockey", parent_team_id: w.teams.sports.id }), 201).team;
    assert.equal(d.parent_team_id, w.teams.sports.id);
  });

  test("C-623 C-636 team members, staff in no team and leads of other branches get 403 creating a child team", async () => {
    const w = await teamWorld();
    const cases: [Account, string][] = [
      [w.people.memberMusic, w.teams.music.id],
      [w.people.memberToronto, w.teams.music.id],
      [w.people.memberJazz, w.teams.jazz.id],
      [w.people.plain, w.teams.music.id],
      [w.people.leadSports, w.teams.music.id],
      [w.people.leadMusic, w.teams.toronto.id],
      [w.people.leadMusic, w.teams.sports.id],
    ];
    for (const [who, parent] of cases) {
      expectError(await createTeamReq(who.token, w.org.id, { name: "Nope", parent_team_id: parent }), 403, "forbidden");
    }
    assert.equal((await listTeams(w.owner.token, w.org.id)).length, 4);
  });

  test("C-572 C-574 C-577 C-580 C-582 C-584 C-586 every team route needs a token: 401 unauthenticated", async () => {
    const w = await teamWorld();
    const t = w.teams.music.id;
    const u = w.people.memberMusic.user.id;
    const reqs: [string, string, unknown][] = [
      ["POST", `/api/orgs/${w.org.id}/teams`, { name: "X" }],
      ["GET", `/api/orgs/${w.org.id}/teams`, undefined],
      ["PATCH", `/api/orgs/${w.org.id}/teams/${t}`, { name: "X" }],
      ["DELETE", `/api/orgs/${w.org.id}/teams/${t}`, undefined],
      ["GET", `/api/orgs/${w.org.id}/teams/${t}/members`, undefined],
      ["POST", `/api/orgs/${w.org.id}/teams/${t}/members`, { user_id: u, role: "member" }],
      ["DELETE", `/api/orgs/${w.org.id}/teams/${t}/members/${u}`, undefined],
    ];
    for (const [m, p, body] of reqs) {
      expectError(await api(m, p, { body }), 401, "unauthenticated");
      expectError(await api(m, p, { body, token: "garbage" }), 401, "unauthenticated");
    }
    assert.equal((await listTeams(w.owner.token, w.org.id)).length, 4);
  });
});

describe("teams: list", () => {
  test("C-574 C-575 GET teams lists every team of the org with id, name and parent_team_id, oldest first", async () => {
    const b = await base();
    const root = await createTeam(b.owner.token, b.org.id, null, "Toronto");
    const music = await createTeam(b.owner.token, b.org.id, root.id, "Music");
    const other = await createTeam(b.owner.token, b.org.id, null, "Montreal");
    const page = expectOk(await api<{ items: Team[]; next_cursor: string | null }>("GET", `/api/orgs/${b.org.id}/teams`, { token: b.owner.token }));
    assert.equal(page.next_cursor, null);
    assert.deepEqual(page.items.map((t) => t.id), [root.id, music.id, other.id]);
    for (const t of page.items) {
      assert.equal(typeof t.id, "string");
      assert.equal(typeof t.name, "string");
      assert.ok("parent_team_id" in t, "each team carries parent_team_id");
    }
    assert.deepEqual(page.items.map((t) => [t.name, t.parent_team_id]), [["Toronto", null], ["Music", root.id], ["Montreal", null]]);
  });

  test("C-574 GET teams paginates: limit=1 walks to the same teams in the same order", async () => {
    const b = await base();
    const made: string[] = [];
    for (let i = 0; i < 4; i++) made.push((await createTeam(b.owner.token, b.org.id, null, `T${i}`)).id);
    assert.deepEqual(await pageIds(`/api/orgs/${b.org.id}/teams`, b.owner.token), made);
    expectError(await api("GET", `/api/orgs/${b.org.id}/teams?limit=0`, { token: b.owner.token }), 400, "validation_error");
    expectError(await api("GET", `/api/orgs/${b.org.id}/teams?cursor=not-issued`, { token: b.owner.token }), 400, "validation_error");
  });

  test("C-574 an org with no teams lists an empty page", async () => {
    const b = await base();
    const page = expectOk(await api<{ items: Team[]; next_cursor: string | null }>("GET", `/api/orgs/${b.org.id}/teams`, { token: b.owner.token }));
    assert.deepEqual(page.items, []);
    assert.equal(page.next_cursor, null);
  });

  test("C-576 any org member lists every team: staff in no team, team members and leads of any branch", async () => {
    const w = await teamWorld();
    const all = (await listTeams(w.owner.token, w.org.id)).map((t) => t.id).sort();
    assert.equal(all.length, 4);
    for (const who of [w.people.plain, w.people.memberJazz, w.people.leadSports, w.people.memberMusic, w.people.leadToronto]) {
      assert.deepEqual((await listTeams(who.token, w.org.id)).map((t) => t.id).sort(), all);
    }
  });

  test("C-576 C-637 a non-member gets 404 listing an org's teams and never sees another org's teams", async () => {
    const w = await teamWorld();
    expectError(await api("GET", `/api/orgs/${w.org.id}/teams`, { token: w.outsider.token }), 404, "not_found");
    expectError(await api("GET", `/api/orgs/${w.org.id}/teams`, { token: w.buyer.token }), 404, "not_found");
    const other = await base();
    await createTeam(other.owner.token, other.org.id);
    const mine = await listTeams(w.owner.token, w.org.id);
    assert.ok(mine.every((t) => t.org_id === undefined || t.org_id === w.org.id), "only this org's teams");
    assert.equal(mine.length, 4);
    expectError(await api("GET", `/api/orgs/${GHOST}/teams`, { token: w.owner.token }), 404, "not_found");
  });
});

describe("teams: update", () => {
  test("C-577 C-578 PATCH with only a name renames the team: 200 {team}, parent unchanged", async () => {
    const b = await base();
    const root = await createTeam(b.owner.token, b.org.id, null, "Toronto");
    const music = await createTeam(b.owner.token, b.org.id, root.id, "Music");
    const t = expectOk(await patchTeamReq(b.owner.token, b.org.id, music.id, { name: "Musique" })).team;
    assert.equal(t.id, music.id);
    assert.equal(t.name, "Musique");
    assert.equal(t.parent_team_id, root.id);
    assert.equal(t.org_id, b.org.id);
    const listed = getTeam(await listTeams(b.owner.token, b.org.id), music.id);
    assert.equal(listed?.name, "Musique");
    assert.equal(listed?.parent_team_id, root.id);
  });

  test("C-578 PATCH with only parent_team_id moves the team and keeps its name", async () => {
    const b = await base();
    const a = await createTeam(b.owner.token, b.org.id, null, "A");
    const bb = await createTeam(b.owner.token, b.org.id, null, "B");
    const c = await createTeam(b.owner.token, b.org.id, a.id, "C");
    const t = expectOk(await patchTeamReq(b.owner.token, b.org.id, c.id, { parent_team_id: bb.id })).team;
    assert.equal(t.parent_team_id, bb.id);
    assert.equal(t.name, "C");
    assert.equal(getTeam(await listTeams(b.owner.token, b.org.id), c.id)?.parent_team_id, bb.id);
  });

  test("C-578 PATCH with both a name and a parent applies both", async () => {
    const b = await base();
    const a = await createTeam(b.owner.token, b.org.id, null, "A");
    const c = await createTeam(b.owner.token, b.org.id, null, "C");
    const t = expectOk(await patchTeamReq(b.owner.token, b.org.id, c.id, { name: "C2", parent_team_id: a.id })).team;
    assert.equal(t.name, "C2");
    assert.equal(t.parent_team_id, a.id);
  });

  test("C-578 PATCH parent_team_id null makes a child team a root", async () => {
    const b = await base();
    const a = await createTeam(b.owner.token, b.org.id, null, "A");
    const c = await createTeam(b.owner.token, b.org.id, a.id, "C");
    const t = expectOk(await patchTeamReq(b.owner.token, b.org.id, c.id, { parent_team_id: null })).team;
    assert.equal(t.parent_team_id, null);
    assert.equal(getTeam(await listTeams(b.owner.token, b.org.id), c.id)?.parent_team_id, null);
  });

  test("C-578 a moved team carries its subtree with it", async () => {
    const b = await base();
    const a = await createTeam(b.owner.token, b.org.id, null, "A");
    const bb = await createTeam(b.owner.token, b.org.id, null, "B");
    const c = await createTeam(b.owner.token, b.org.id, a.id, "C");
    const d = await createTeam(b.owner.token, b.org.id, c.id, "D");
    expectOk(await patchTeamReq(b.owner.token, b.org.id, c.id, { parent_team_id: bb.id }));
    const all = await listTeams(b.owner.token, b.org.id);
    assert.equal(getTeam(all, c.id)?.parent_team_id, bb.id);
    assert.equal(getTeam(all, d.id)?.parent_team_id, c.id);
  });

  test("C-578 an empty, over-long or mistyped name is 400 validation_error and changes nothing", async () => {
    const b = await base();
    const a = await createTeam(b.owner.token, b.org.id, null, "Keep");
    for (const body of [{ name: "" }, { name: null }, { name: 7 }, { name: "x".repeat(201) }, { parent_team_id: 5 }]) {
      expectError(await patchTeamReq(b.owner.token, b.org.id, a.id, body), 400, "validation_error");
    }
    const t = getTeam(await listTeams(b.owner.token, b.org.id), a.id);
    assert.equal(t?.name, "Keep");
    assert.equal(t?.parent_team_id, null);
  });

  test("C-578 C-637 PATCH to a parent that is no team of this org is 404 and nothing moves", async () => {
    const b = await base();
    const other = await base();
    const foreign = await createTeam(other.owner.token, other.org.id);
    const a = await createTeam(b.owner.token, b.org.id, null, "A");
    for (const parent of [GHOST, "nope", foreign.id]) {
      expectError(await patchTeamReq(b.owner.token, b.org.id, a.id, { parent_team_id: parent }), 404, "not_found");
    }
    assert.equal(getTeam(await listTeams(b.owner.token, b.org.id), a.id)?.parent_team_id, null);
  });

  test("C-579 C-636 staff, leads included, get 403 on PATCH team and nothing changes", async () => {
    const w = await teamWorld();
    const cases: [Account, Team][] = [
      [w.people.leadMusic, w.teams.music],
      [w.people.leadMusic, w.teams.jazz],
      [w.people.leadToronto, w.teams.toronto],
      [w.people.leadToronto, w.teams.music],
      [w.people.memberMusic, w.teams.music],
      [w.people.plain, w.teams.music],
    ];
    for (const [who, team] of cases) {
      expectError(await patchTeamReq(who.token, w.org.id, team.id, { name: "Hijacked" }), 403, "forbidden");
      expectError(await patchTeamReq(who.token, w.org.id, team.id, { parent_team_id: null }), 403, "forbidden");
    }
    const all = await listTeams(w.owner.token, w.org.id);
    assert.equal(getTeam(all, w.teams.music.id)?.name, "Music");
    assert.equal(getTeam(all, w.teams.music.id)?.parent_team_id, w.teams.toronto.id);
    assert.equal(getTeam(all, w.teams.jazz.id)?.parent_team_id, w.teams.music.id);
  });

  test("C-579 a non-member gets 404 on PATCH team", async () => {
    const w = await teamWorld();
    expectError(await patchTeamReq(w.outsider.token, w.org.id, w.teams.music.id, { name: "X" }), 404, "not_found");
    expectError(await patchTeamReq(w.owner.token, w.org.id, GHOST, { name: "X" }), 404, "not_found");
  });
});

describe("teams: delete", () => {
  test("C-580 C-634 deleting an empty team is 204; it leaves the list and its routes are 404", async () => {
    const b = await base();
    const keep = await createTeam(b.owner.token, b.org.id, null, "Keep");
    const t = await createTeam(b.owner.token, b.org.id, null, "Gone");
    const s = await staffOf(b.owner, b.org.id);
    await addTeamMember(b.owner.token, b.org.id, t.id, s.user.id, "member");
    expectStatus(await deleteTeamReq(b.owner.token, b.org.id, t.id), 204);
    assert.deepEqual((await listTeams(b.owner.token, b.org.id)).map((x) => x.id), [keep.id]);
    expectError(await api("GET", `/api/orgs/${b.org.id}/teams/${t.id}/members`, { token: b.owner.token }), 404, "not_found");
    expectError(await patchTeamReq(b.owner.token, b.org.id, t.id, { name: "Back" }), 404, "not_found");
    expectError(await deleteTeamReq(b.owner.token, b.org.id, t.id), 404, "not_found");
    expectError(await addTeamMemberReq(b.owner.token, b.org.id, t.id, s.user.id, "member"), 404, "not_found");
    expectError(await createTeamReq(b.owner.token, b.org.id, { name: "Orphan", parent_team_id: t.id }), 404, "not_found");
  });

  test("C-581 C-636 staff, leads included, get 403 deleting a team and it stays", async () => {
    const w = await teamWorld();
    const leaf = expectOk(await createTeamReq(w.people.leadMusic.token, w.org.id, { name: "Leaf", parent_team_id: w.teams.jazz.id }), 201).team;
    for (const who of [w.people.leadMusic, w.people.leadToronto, w.people.memberJazz, w.people.plain]) {
      expectError(await deleteTeamReq(who.token, w.org.id, leaf.id), 403, "forbidden");
    }
    assert.ok(getTeam(await listTeams(w.owner.token, w.org.id), leaf.id), "the team is still there");
    expectError(await deleteTeamReq(w.outsider.token, w.org.id, leaf.id), 404, "not_found");
    expectStatus(await deleteTeamReq(w.owner.token, w.org.id, leaf.id), 204);
  });

  test("C-662 C-666 a team with child teams is 409 team_not_empty; once the child is gone it deletes", async () => {
    const b = await base();
    const root = await createTeam(b.owner.token, b.org.id, null, "Root");
    const child = await createTeam(b.owner.token, b.org.id, root.id, "Child");
    const grandchild = await createTeam(b.owner.token, b.org.id, child.id, "Grandchild");
    expectCode(await deleteTeamReq(b.owner.token, b.org.id, root.id), 409, "team_not_empty");
    expectCode(await deleteTeamReq(b.owner.token, b.org.id, child.id), 409, "team_not_empty");
    assert.equal((await listTeams(b.owner.token, b.org.id)).length, 3);
    expectStatus(await deleteTeamReq(b.owner.token, b.org.id, grandchild.id), 204);
    expectStatus(await deleteTeamReq(b.owner.token, b.org.id, child.id), 204);
    expectStatus(await deleteTeamReq(b.owner.token, b.org.id, root.id), 204);
    assert.equal((await listTeams(b.owner.token, b.org.id)).length, 0);
  });

  test("C-663 C-666 a team with a draft or published event is 409 team_not_empty until the owner moves the event off", async () => {
    const b = await base();
    const t1 = await createTeam(b.owner.token, b.org.id, null, "Drafts");
    const draft = (await createEvent(b.owner.token, b.org.id, { team_id: t1.id })) as TeamEvent;
    assert.equal(draft.team_id, t1.id);
    expectCode(await deleteTeamReq(b.owner.token, b.org.id, t1.id), 409, "team_not_empty");
    const moved = expectOk(await api<{ event: TeamEvent }>("PATCH", `/api/orgs/${b.org.id}/events/${draft.id}`, { token: b.owner.token, body: { team_id: null } })).event;
    assert.equal(moved.team_id, null);
    expectStatus(await deleteTeamReq(b.owner.token, b.org.id, t1.id), 204);
  });

  test("C-663 C-666 a team whose only event is cancelled is still 409 team_not_empty", async () => {
    const w = await teamWorld();
    const t = await createTeam(w.owner.token, w.org.id, null, "Cancelled only");
    const ev = (await createEvent(w.owner.token, w.org.id, { team_id: t.id })) as TeamEvent;
    expectOk(await api("POST", `/api/orgs/${w.org.id}/events/${ev.id}/cancel`, { token: w.owner.token }));
    expectCode(await deleteTeamReq(w.owner.token, w.org.id, t.id), 409, "team_not_empty");
    assert.ok(getTeam(await listTeams(w.owner.token, w.org.id), t.id), "the team is still there");
  });

  test("C-663 C-259 C-643 an owner moves a cancelled event to another team and to no team, and each emptied team deletes with 204", async () => {
    const b = await base();
    const t1 = await createTeam(b.owner.token, b.org.id, null, "Cancelled from");
    const t2 = await createTeam(b.owner.token, b.org.id, null, "Cancelled to");
    const ev = (await createEvent(b.owner.token, b.org.id, { team_id: t1.id })) as TeamEvent;
    expectOk(await api("POST", `/api/orgs/${b.org.id}/events/${ev.id}/cancel`, { token: b.owner.token }));
    expectCode(await deleteTeamReq(b.owner.token, b.org.id, t1.id), 409, "team_not_empty");
    const toT2 = expectOk(await patchEventReq(b.owner.token, b.org.id, ev.id, { team_id: t2.id })).event;
    assert.equal(toT2.team_id, t2.id);
    assert.equal(toT2.status, "cancelled", "a move leaves the event cancelled");
    expectStatus(await deleteTeamReq(b.owner.token, b.org.id, t1.id), 204);
    expectCode(await deleteTeamReq(b.owner.token, b.org.id, t2.id), 409, "team_not_empty");
    const toNone = expectOk(await patchEventReq(b.owner.token, b.org.id, ev.id, { team_id: null })).event;
    assert.equal(toNone.team_id, null);
    assert.equal(toNone.status, "cancelled");
    expectStatus(await deleteTeamReq(b.owner.token, b.org.id, t2.id), 204);
    const read = expectOk(await api<{ event: TeamEvent }>("GET", `/api/orgs/${b.org.id}/events/${ev.id}`, { token: b.owner.token })).event;
    assert.equal(read.team_id, null);
    assert.equal(read.status, "cancelled");
  });

  test("C-259 C-663 a cancelled event PATCHed with team_id and another field is 409 event_cancelled and nothing changes", async () => {
    const b = await base();
    const t1 = await createTeam(b.owner.token, b.org.id, null, "Stays");
    const t2 = await createTeam(b.owner.token, b.org.id, null, "Not reached");
    const ev = (await createEvent(b.owner.token, b.org.id, { team_id: t1.id })) as TeamEvent;
    expectOk(await api("POST", `/api/orgs/${b.org.id}/events/${ev.id}/cancel`, { token: b.owner.token }));
    expectCode(await patchEventReq(b.owner.token, b.org.id, ev.id, { team_id: t2.id, title: "Should not stick" }), 409, "event_cancelled");
    expectCode(await patchEventReq(b.owner.token, b.org.id, ev.id, { team_id: null, title: "Should not stick" }), 409, "event_cancelled");
    expectCode(await patchEventReq(b.owner.token, b.org.id, ev.id, { title: "Should not stick" }), 409, "event_cancelled");
    expectCode(await patchEventReq(b.owner.token, b.org.id, ev.id, {}), 409, "event_cancelled");
    const read = expectOk(await api<{ event: TeamEvent }>("GET", `/api/orgs/${b.org.id}/events/${ev.id}`, { token: b.owner.token })).event;
    assert.equal(read.team_id, t1.id);
    assert.equal(read.title, ev.title);
    expectStatus(await deleteTeamReq(b.owner.token, b.org.id, t2.id), 204);
    expectCode(await deleteTeamReq(b.owner.token, b.org.id, t1.id), 409, "team_not_empty");
  });

  test("C-259 a cancelled event PATCHed with only its current team_id is 409 event_cancelled, for a team and for no team", async () => {
    const b = await base();
    const t1 = await createTeam(b.owner.token, b.org.id, null, "Current");
    const inTeam = (await createEvent(b.owner.token, b.org.id, { team_id: t1.id })) as TeamEvent;
    const noTeam = (await createEvent(b.owner.token, b.org.id, {})) as TeamEvent;
    for (const e of [inTeam, noTeam]) expectOk(await api("POST", `/api/orgs/${b.org.id}/events/${e.id}/cancel`, { token: b.owner.token }));
    expectCode(await patchEventReq(b.owner.token, b.org.id, inTeam.id, { team_id: t1.id }), 409, "event_cancelled");
    expectCode(await patchEventReq(b.owner.token, b.org.id, noTeam.id, { team_id: null }), 409, "event_cancelled");
    const read = expectOk(await api<{ event: TeamEvent }>("GET", `/api/orgs/${b.org.id}/events/${inTeam.id}`, { token: b.owner.token })).event;
    assert.equal(read.team_id, t1.id);
    assert.equal(read.status, "cancelled");
  });

  test("C-644 C-645 C-646 C-647 C-259 moving a cancelled event follows the same move rules: a lead of both teams may, anyone else gets 403", async () => {
    const tw = await teamWorld();
    for (const e of [tw.events.music, tw.events.jazz]) expectOk(await api("POST", `/api/orgs/${tw.org.id}/events/${e.event.id}/cancel`, { token: tw.owner.token }));
    const music = tw.events.music.event.id;
    const jazz = tw.events.jazz.event.id;
    expectError(await patchEventReq(tw.people.leadMusic.token, tw.org.id, music, { team_id: tw.teams.sports.id }), 403, "forbidden");
    expectError(await patchEventReq(tw.people.leadToronto.token, tw.org.id, music, { team_id: null }), 403, "forbidden");
    expectError(await patchEventReq(tw.people.plain.token, tw.org.id, music, { team_id: tw.teams.sports.id }), 403, "forbidden");
    expectError(await patchEventReq(tw.people.memberMusic.token, tw.org.id, jazz, { team_id: tw.teams.music.id }), 403, "forbidden");
    const teamOf = async (id: string): Promise<string | null> =>
      expectOk(await api<{ event: TeamEvent }>("GET", `/api/orgs/${tw.org.id}/events/${id}`, { token: tw.owner.token })).event.team_id;
    assert.equal(await teamOf(music), tw.teams.music.id);
    assert.equal(await teamOf(jazz), tw.teams.jazz.id);
    const moved = expectOk(await patchEventReq(tw.people.leadToronto.token, tw.org.id, music, { team_id: tw.teams.sports.id })).event;
    assert.equal(moved.team_id, tw.teams.sports.id);
    assert.equal(moved.status, "cancelled");
    assert.equal(expectOk(await patchEventReq(tw.people.leadMusic.token, tw.org.id, jazz, { team_id: tw.teams.music.id })).event.team_id, tw.teams.music.id);
  });

  test("C-663 C-666 a team with a published event is 409 team_not_empty", async () => {
    const w = await teamWorld();
    expectCode(await deleteTeamReq(w.owner.token, w.org.id, w.teams.sports.id), 409, "team_not_empty");
    expectCode(await deleteTeamReq(w.owner.token, w.org.id, w.teams.jazz.id), 409, "team_not_empty");
  });

  test("C-581 C-662 staff get 403, not 409, deleting a team that is not empty", async () => {
    const w = await teamWorld();
    expectError(await deleteTeamReq(w.people.leadToronto.token, w.org.id, w.teams.toronto.id), 403, "forbidden");
  });
});

describe("teams: depth and cycles", () => {
  test("C-658 C-664 a team at level 5 is created; one at level 6 is 400 team_too_deep and nothing is created", async () => {
    const b = await base();
    const five = await chain(b.owner.token, b.org.id, 5);
    assert.equal(five.length, 5);
    const leaf = five[4] as Team;
    expectCode(await createTeamReq(b.owner.token, b.org.id, { name: "Level 6", parent_team_id: leaf.id }), 400, "team_too_deep");
    assert.equal((await listTeams(b.owner.token, b.org.id)).length, 5);
    const four = five[3] as Team;
    expectOk(await createTeamReq(b.owner.token, b.org.id, { name: "Another level 5", parent_team_id: four.id }), 201);
  });

  test("C-658 C-664 a lead of an ancestor creating below level 5 also gets 400 team_too_deep", async () => {
    const b = await base();
    const five = await chain(b.owner.token, b.org.id, 5);
    const lead = await staffOf(b.owner, b.org.id);
    await addTeamMember(b.owner.token, b.org.id, (five[0] as Team).id, lead.user.id, "lead");
    expectCode(await createTeamReq(lead.token, b.org.id, { name: "Too deep", parent_team_id: (five[4] as Team).id }), 400, "team_too_deep");
    expectOk(await createTeamReq(lead.token, b.org.id, { name: "Fine", parent_team_id: (five[3] as Team).id }), 201);
  });

  test("C-659 C-664 moving a team whose descendants would pass level 5 is 400 team_too_deep and nothing moves", async () => {
    const b = await base();
    const a = await chain(b.owner.token, b.org.id, 4);
    const bTeams = await chain(b.owner.token, b.org.id, 2);
    const bRoot = bTeams[0] as Team;
    expectCode(await patchTeamReq(b.owner.token, b.org.id, bRoot.id, { parent_team_id: (a[3] as Team).id }), 400, "team_too_deep");
    assert.equal(getTeam(await listTeams(b.owner.token, b.org.id), bRoot.id)?.parent_team_id, null);
    expectCode(await patchTeamReq(b.owner.token, b.org.id, bRoot.id, { name: "Renamed", parent_team_id: (a[3] as Team).id }), 400, "team_too_deep");
    assert.equal(getTeam(await listTeams(b.owner.token, b.org.id), bRoot.id)?.name, "Level 1");
  });

  test("C-659 a move that puts the deepest descendant exactly at level 5 is allowed", async () => {
    const b = await base();
    const a = await chain(b.owner.token, b.org.id, 3);
    const bTeams = await chain(b.owner.token, b.org.id, 2);
    const bRoot = bTeams[0] as Team;
    const t = expectOk(await patchTeamReq(b.owner.token, b.org.id, bRoot.id, { parent_team_id: (a[2] as Team).id })).team;
    assert.equal(t.parent_team_id, (a[2] as Team).id);
    expectCode(await createTeamReq(b.owner.token, b.org.id, { name: "Level 6", parent_team_id: (bTeams[1] as Team).id }), 400, "team_too_deep");
  });

  test("C-659 C-664 moving a deep subtree up a level is allowed and frees a level below it", async () => {
    const b = await base();
    const five = await chain(b.owner.token, b.org.id, 5);
    expectOk(await patchTeamReq(b.owner.token, b.org.id, (five[2] as Team).id, { parent_team_id: null }));
    expectOk(await createTeamReq(b.owner.token, b.org.id, { name: "Now level 4", parent_team_id: (five[4] as Team).id }), 201);
  });

  test("C-660 C-665 setting a team's parent to itself is 400 team_cycle and nothing changes", async () => {
    const b = await base();
    const root = await createTeam(b.owner.token, b.org.id, null, "Root");
    const child = await createTeam(b.owner.token, b.org.id, root.id, "Child");
    expectCode(await patchTeamReq(b.owner.token, b.org.id, root.id, { parent_team_id: root.id }), 400, "team_cycle");
    expectCode(await patchTeamReq(b.owner.token, b.org.id, child.id, { parent_team_id: child.id }), 400, "team_cycle");
    const all = await listTeams(b.owner.token, b.org.id);
    assert.equal(getTeam(all, root.id)?.parent_team_id, null);
    assert.equal(getTeam(all, child.id)?.parent_team_id, root.id);
  });

  test("C-661 C-665 setting a team's parent to a descendant at any depth is 400 team_cycle", async () => {
    const b = await base();
    const four = await chain(b.owner.token, b.org.id, 4);
    const root = four[0] as Team;
    for (const d of four.slice(1)) {
      expectCode(await patchTeamReq(b.owner.token, b.org.id, root.id, { parent_team_id: d.id }), 400, "team_cycle");
    }
    expectCode(await patchTeamReq(b.owner.token, b.org.id, (four[1] as Team).id, { parent_team_id: (four[3] as Team).id }), 400, "team_cycle");
    const all = await listTeams(b.owner.token, b.org.id);
    assert.equal(getTeam(all, root.id)?.parent_team_id, null);
    for (let i = 1; i < 4; i++) assert.equal(getTeam(all, (four[i] as Team).id)?.parent_team_id, (four[i - 1] as Team).id);
  });

  test("C-661 C-659 C-665 a move that is both a cycle and too deep is 400 team_cycle", async () => {
    const b = await base();
    const five = await chain(b.owner.token, b.org.id, 5);
    expectCode(await patchTeamReq(b.owner.token, b.org.id, (five[0] as Team).id, { parent_team_id: (five[4] as Team).id }), 400, "team_cycle");
    assert.equal(getTeam(await listTeams(b.owner.token, b.org.id), (five[0] as Team).id)?.parent_team_id, null);
  });

  test("C-052 C-579 C-660 staff moving a team into a cycle get 403 before 400; a parent in another org is 404 before team_cycle", async () => {
    const w = await teamWorld();
    expectError(await patchTeamReq(w.people.leadToronto.token, w.org.id, w.teams.toronto.id, { parent_team_id: w.teams.toronto.id }), 403, "forbidden");
    expectError(await patchTeamReq(w.outsider.token, w.org.id, w.teams.toronto.id, { parent_team_id: w.teams.toronto.id }), 404, "not_found");
    const other = await base();
    const foreign = await createTeam(other.owner.token, other.org.id);
    expectError(await patchTeamReq(w.owner.token, w.org.id, w.teams.toronto.id, { parent_team_id: foreign.id }), 404, "not_found");
  });
});

describe("teams: other orgs", () => {
  test("C-637 a team of another org is 404 on every team route, even for an owner of this org", async () => {
    const a = await base();
    const b = await base();
    const foreign = await createTeam(b.owner.token, b.org.id, null, "Foreign");
    const s = await staffOf(a.owner, a.org.id);
    const fp = `/api/orgs/${a.org.id}/teams/${foreign.id}`;
    expectError(await api("GET", `${fp}/members`, { token: a.owner.token }), 404, "not_found");
    expectError(await patchTeamReq(a.owner.token, a.org.id, foreign.id, { name: "Stolen" }), 404, "not_found");
    expectError(await deleteTeamReq(a.owner.token, a.org.id, foreign.id), 404, "not_found");
    expectError(await addTeamMemberReq(a.owner.token, a.org.id, foreign.id, s.user.id, "member"), 404, "not_found");
    expectError(await removeTeamMemberReq(a.owner.token, a.org.id, foreign.id, s.user.id), 404, "not_found");
    expectError(await createTeamReq(a.owner.token, a.org.id, { name: "Child", parent_team_id: foreign.id }), 404, "not_found");
    const still = getTeam(await listTeams(b.owner.token, b.org.id), foreign.id);
    assert.equal(still?.name, "Foreign");
  });

  test("C-637 an owner of another org gets 404 on this org's team routes", async () => {
    const w = await teamWorld();
    const b = await base();
    const t = w.teams.music.id;
    expectError(await api("GET", `/api/orgs/${w.org.id}/teams`, { token: b.owner.token }), 404, "not_found");
    expectError(await api("GET", `/api/orgs/${w.org.id}/teams/${t}/members`, { token: b.owner.token }), 404, "not_found");
    expectError(await createTeamReq(b.owner.token, w.org.id, { name: "X" }), 404, "not_found");
    expectError(await patchTeamReq(b.owner.token, w.org.id, t, { name: "X" }), 404, "not_found");
    expectError(await deleteTeamReq(b.owner.token, w.org.id, t), 404, "not_found");
    expectError(await addTeamMemberReq(b.owner.token, w.org.id, t, b.owner.user.id, "lead"), 404, "not_found");
    expectError(await removeTeamMemberReq(b.owner.token, w.org.id, t, w.people.memberMusic.user.id), 404, "not_found");
  });

  test("C-637 an event team_id naming another org's team is 404 on create and update", async () => {
    const a = await base();
    const b = await base();
    const foreign = await createTeam(b.owner.token, b.org.id);
    expectError(await api("POST", `/api/orgs/${a.org.id}/events`, {
      token: a.owner.token,
      body: { title: "X", description: "d", timezone: "America/Toronto", starts_at_local: "2031-06-01T19:00", ends_at_local: "2031-06-01T23:00", team_id: foreign.id },
    }), 404, "not_found");
    const ev = await createEvent(a.owner.token, a.org.id);
    expectError(await api("PATCH", `/api/orgs/${a.org.id}/events/${ev.id}`, { token: a.owner.token, body: { team_id: foreign.id } }), 404, "not_found");
    const read = expectOk(await api<{ event: TeamEvent }>("GET", `/api/orgs/${a.org.id}/events/${ev.id}`, { token: a.owner.token })).event;
    assert.equal(read.team_id, null);
  });

  test("C-576 C-637 a staff member of two orgs sees each org's own teams only", async () => {
    const a = await base();
    const b = await base();
    const s = await register();
    await addMember(a.owner.token, a.org.id, s.email, "staff");
    await addMember(b.owner.token, b.org.id, s.email, "staff");
    const ta = await createTeam(a.owner.token, a.org.id, null, "A team");
    const tb = await createTeam(b.owner.token, b.org.id, null, "B team");
    assert.deepEqual((await listTeams(s.token, a.org.id)).map((t) => t.id), [ta.id]);
    assert.deepEqual((await listTeams(s.token, b.org.id)).map((t) => t.id), [tb.id]);
  });
});
