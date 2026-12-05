import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError, expectOk, expectStatus } from "./lib/http.ts";
import { addMember, createOrg, register } from "./lib/fixtures.ts";
import type { Account } from "./lib/fixtures.ts";
import type { Res } from "./lib/http.ts";
import {
  addTeamMember,
  addTeamMemberReq,
  createTeam,
  deleteTeamReq,
  listTeamMembers,
  placedEvent,
  removeTeamMemberReq,
  staffOf,
  teamWorld,
} from "./lib/teams.ts";
import type { TeamWorld } from "./lib/teams.ts";

const GHOST = "00000000-0000-4000-8000-00000000beef";

function expectCode(res: { status: number; req: string; text: string; err: { code: string } | undefined }, status: number, code: string): void {
  assert.equal(res.status, status, `${res.req}: expected ${status} ${code}, got ${res.status} ${res.text.slice(0, 300)}`);
  assert.equal(res.err?.code, code, `${res.req}: expected code ${code}, got ${res.text.slice(0, 300)}`);
}

async function roleIn(w: TeamWorld, teamId: string, userId: string): Promise<string | undefined> {
  return (await listTeamMembers(w.owner.token, w.org.id, teamId)).find((m) => m.user.id === userId)?.role;
}

async function eventStatus(token: string, orgId: string, eventId: string): Promise<number> {
  return (await api("GET", `/api/orgs/${orgId}/events/${eventId}`, { token })).status;
}

describe("team members: add and list", () => {
  test("C-584 C-624 an owner adds an org member to a team: 201 {team_id, user, role}", async () => {
    const w = await teamWorld();
    const res = expectOk(await addTeamMemberReq(w.owner.token, w.org.id, w.teams.sports.id, w.people.plain.user.id, "member"), 201);
    assert.equal(res.team_id, w.teams.sports.id);
    assert.equal(res.user.id, w.people.plain.user.id);
    assert.equal(res.user.email.toLowerCase(), w.people.plain.email.toLowerCase());
    assert.equal(res.role, "member");
    const lead = expectOk(await addTeamMemberReq(w.owner.token, w.org.id, w.teams.jazz.id, w.people.memberSports.user.id, "lead"), 201);
    assert.equal(lead.role, "lead");
    assert.equal(await roleIn(w, w.teams.jazz.id, w.people.memberSports.user.id), "lead");
  });

  test("C-582 GET members returns {user, role} items oldest first", async () => {
    const owner = await register();
    const org = await createOrg(owner.token);
    const t = await createTeam(owner.token, org.id, null, "T");
    const people: Account[] = [];
    for (let i = 0; i < 3; i++) people.push(await staffOf(owner, org.id));
    await addTeamMember(owner.token, org.id, t.id, (people[0] as Account).user.id, "lead");
    await addTeamMember(owner.token, org.id, t.id, (people[1] as Account).user.id, "member");
    await addTeamMember(owner.token, org.id, t.id, (people[2] as Account).user.id, "member");
    const page = expectOk(await api<{ items: { user: { id: string }; role: string }[]; next_cursor: string | null }>("GET", `/api/orgs/${org.id}/teams/${t.id}/members`, { token: owner.token }));
    assert.equal(page.next_cursor, null);
    assert.deepEqual(page.items.map((m) => [m.user.id, m.role]), [
      [(people[0] as Account).user.id, "lead"],
      [(people[1] as Account).user.id, "member"],
      [(people[2] as Account).user.id, "member"],
    ]);
  });

  test("C-582 GET members paginates: limit=1 walks to the same members", async () => {
    const owner = await register();
    const org = await createOrg(owner.token);
    const t = await createTeam(owner.token, org.id, null, "T");
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const s = await staffOf(owner, org.id);
      await addTeamMember(owner.token, org.id, t.id, s.user.id, "member");
      ids.push(s.user.id);
    }
    const walked: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 10; i++) {
      const q: string = `?limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
      const page = expectOk(await api<{ items: { user: { id: string } }[]; next_cursor: string | null }>("GET", `/api/orgs/${org.id}/teams/${t.id}/members${q}`, { token: owner.token }));
      assert.ok(page.items.length <= 1);
      walked.push(...page.items.map((m) => m.user.id));
      cursor = page.next_cursor;
      if (!cursor) break;
    }
    assert.deepEqual(walked, ids);
  });

  test("C-582 a team with no members lists an empty page", async () => {
    const owner = await register();
    const org = await createOrg(owner.token);
    const t = await createTeam(owner.token, org.id);
    const page = expectOk(await api<{ items: unknown[]; next_cursor: string | null }>("GET", `/api/orgs/${org.id}/teams/${t.id}/members`, { token: owner.token }));
    assert.deepEqual(page.items, []);
    assert.equal(page.next_cursor, null);
  });

  test("C-583 any org member reads any team's members; a non-member and an unknown team are 404", async () => {
    const w = await teamWorld();
    for (const who of [w.people.plain, w.people.memberJazz, w.people.leadSports, w.people.memberToronto]) {
      const ids = (await listTeamMembers(who.token, w.org.id, w.teams.music.id)).map((m) => m.user.id).sort();
      assert.deepEqual(ids, [w.people.leadMusic.user.id, w.people.memberMusic.user.id].sort());
    }
    expectError(await api("GET", `/api/orgs/${w.org.id}/teams/${w.teams.music.id}/members`, { token: w.outsider.token }), 404, "not_found");
    expectError(await api("GET", `/api/orgs/${w.org.id}/teams/${GHOST}/members`, { token: w.owner.token }), 404, "not_found");
  });

  test("C-585 a role other than lead or member, or a missing or mistyped role or user_id, is 400 validation_error", async () => {
    const w = await teamWorld();
    const path = `/api/orgs/${w.org.id}/teams/${w.teams.sports.id}/members`;
    const u = w.people.plain.user.id;
    const bodies: unknown[] = [
      { user_id: u, role: "owner" },
      { user_id: u, role: "staff" },
      { user_id: u, role: "" },
      { user_id: u, role: null },
      { user_id: u, role: 1 },
      { user_id: u },
      { role: "member" },
      { user_id: null, role: "member" },
      { user_id: 5, role: "member" },
      { user_id: [u], role: "member" },
      {},
    ];
    for (const body of bodies) expectError(await api("POST", path, { token: w.owner.token, body }), 400, "validation_error");
    expectError(await api("POST", path, { token: w.owner.token, raw: "{bad", headers: { "content-type": "application/json" } }), 400, "validation_error");
    assert.equal(await roleIn(w, w.teams.sports.id, u), undefined);
  });

  test("C-596 a user who is not an org member cannot join a team: 404", async () => {
    const w = await teamWorld();
    for (const id of [w.outsider.user.id, w.buyer.user.id, GHOST, "not-a-user"]) {
      expectError(await addTeamMemberReq(w.owner.token, w.org.id, w.teams.music.id, id, "member"), 404, "not_found");
    }
    assert.equal((await listTeamMembers(w.owner.token, w.org.id, w.teams.music.id)).length, 2);
  });

  test("C-596 a member of another org only is 404, and joins once added to this org", async () => {
    const w = await teamWorld();
    const otherOwner = await register();
    const other = await createOrg(otherOwner.token);
    const s = await register();
    await addMember(otherOwner.token, other.id, s.email, "staff");
    expectError(await addTeamMemberReq(w.owner.token, w.org.id, w.teams.music.id, s.user.id, "member"), 404, "not_found");
    await addMember(w.owner.token, w.org.id, s.email, "staff");
    expectOk(await addTeamMemberReq(w.owner.token, w.org.id, w.teams.music.id, s.user.id, "member"), 201);
  });

  test("C-624 an owner can add another owner, and themselves, to a team", async () => {
    const w = await teamWorld();
    const co = await register();
    await addMember(w.owner.token, w.org.id, co.email, "owner");
    expectOk(await addTeamMemberReq(w.owner.token, w.org.id, w.teams.jazz.id, co.user.id, "member"), 201);
    expectOk(await addTeamMemberReq(w.owner.token, w.org.id, w.teams.sports.id, w.owner.user.id, "lead"), 201);
    assert.equal(await roleIn(w, w.teams.sports.id, w.owner.user.id), "lead");
  });

  test("C-630 a user belongs to several teams with a different role in each", async () => {
    const w = await teamWorld();
    const u = w.people.plain.user.id;
    await addTeamMember(w.owner.token, w.org.id, w.teams.music.id, u, "lead");
    await addTeamMember(w.owner.token, w.org.id, w.teams.sports.id, u, "member");
    await addTeamMember(w.owner.token, w.org.id, w.teams.jazz.id, u, "member");
    assert.equal(await roleIn(w, w.teams.music.id, u), "lead");
    assert.equal(await roleIn(w, w.teams.sports.id, u), "member");
    assert.equal(await roleIn(w, w.teams.jazz.id, u), "member");
  });

  test("C-631 C-667 adding someone already in the team is 409 already_member, with the same or the other role, and the role stays", async () => {
    const w = await teamWorld();
    expectCode(await addTeamMemberReq(w.owner.token, w.org.id, w.teams.music.id, w.people.memberMusic.user.id, "member"), 409, "already_member");
    expectCode(await addTeamMemberReq(w.owner.token, w.org.id, w.teams.music.id, w.people.memberMusic.user.id, "lead"), 409, "already_member");
    expectCode(await addTeamMemberReq(w.owner.token, w.org.id, w.teams.music.id, w.people.leadMusic.user.id, "member"), 409, "already_member");
    assert.equal(await roleIn(w, w.teams.music.id, w.people.memberMusic.user.id), "member");
    assert.equal(await roleIn(w, w.teams.music.id, w.people.leadMusic.user.id), "lead");
    assert.equal((await listTeamMembers(w.owner.token, w.org.id, w.teams.music.id)).length, 2);
  });

  test("C-631 C-667 a lead re-adding someone already in a team of their subtree gets 409 already_member", async () => {
    const w = await teamWorld();
    expectCode(await addTeamMemberReq(w.people.leadMusic.token, w.org.id, w.teams.jazz.id, w.people.memberJazz.user.id, "lead"), 409, "already_member");
  });
});

describe("team members: remove", () => {
  test("C-586 C-624 the owner removes a team member: 204 and they leave the list, even from their last team", async () => {
    const w = await teamWorld();
    expectStatus(await removeTeamMemberReq(w.owner.token, w.org.id, w.teams.music.id, w.people.memberMusic.user.id), 204);
    const ids = (await listTeamMembers(w.owner.token, w.org.id, w.teams.music.id)).map((m) => m.user.id);
    assert.deepEqual(ids, [w.people.leadMusic.user.id]);
    expectStatus(await removeTeamMemberReq(w.owner.token, w.org.id, w.teams.music.id, w.people.leadMusic.user.id), 204);
    assert.equal((await listTeamMembers(w.owner.token, w.org.id, w.teams.music.id)).length, 0);
  });

  test("C-632 removing someone who is not in the team is 404", async () => {
    const w = await teamWorld();
    for (const id of [w.people.plain.user.id, w.people.memberSports.user.id, w.outsider.user.id, GHOST, "nope"]) {
      expectError(await removeTeamMemberReq(w.owner.token, w.org.id, w.teams.music.id, id), 404, "not_found");
    }
    expectError(await removeTeamMemberReq(w.owner.token, w.org.id, GHOST, w.people.memberMusic.user.id), 404, "not_found");
    assert.equal((await listTeamMembers(w.owner.token, w.org.id, w.teams.music.id)).length, 2);
  });

  test("C-586 C-632 removing the same member twice: 204 then 404", async () => {
    const w = await teamWorld();
    expectStatus(await removeTeamMemberReq(w.owner.token, w.org.id, w.teams.sports.id, w.people.memberSports.user.id), 204);
    expectError(await removeTeamMemberReq(w.owner.token, w.org.id, w.teams.sports.id, w.people.memberSports.user.id), 404, "not_found");
  });

  test("C-632 C-628 C-052 a lead removing someone not in the team gets 404 before the last-team 403", async () => {
    const w = await teamWorld();
    expectError(await removeTeamMemberReq(w.people.leadMusic.token, w.org.id, w.teams.music.id, w.people.plain.user.id), 404, "not_found");
    expectError(await removeTeamMemberReq(w.people.leadMusic.token, w.org.id, w.teams.jazz.id, w.people.memberMusic.user.id), 404, "not_found");
  });

  test("C-633 removing a user from the org removes them from all its teams, and re-adding them to the org does not restore them", async () => {
    const w = await teamWorld();
    const u = w.people.memberMusic;
    await addTeamMember(w.owner.token, w.org.id, w.teams.sports.id, u.user.id, "lead");
    expectStatus(await api("DELETE", `/api/orgs/${w.org.id}/members/${u.user.id}`, { token: w.owner.token }), 204);
    assert.equal(await roleIn(w, w.teams.music.id, u.user.id), undefined);
    assert.equal(await roleIn(w, w.teams.sports.id, u.user.id), undefined);
    expectError(await api("GET", `/api/orgs/${w.org.id}/teams`, { token: u.token }), 404, "not_found");
    await addMember(w.owner.token, w.org.id, u.email, "staff");
    assert.equal(await roleIn(w, w.teams.music.id, u.user.id), undefined);
    assert.equal(await roleIn(w, w.teams.sports.id, u.user.id), undefined);
    assert.equal(await eventStatus(u.token, w.org.id, w.events.toronto.event.id), 200);
  });

  test("C-634 deleting a team removes its memberships: its only member is in no team and sees every event again", async () => {
    const owner = await register();
    const org = await createOrg(owner.token);
    const t1 = await createTeam(owner.token, org.id, null, "Temporary");
    const t2 = await createTeam(owner.token, org.id, null, "Other");
    const s = await staffOf(owner, org.id);
    await addTeamMember(owner.token, org.id, t1.id, s.user.id, "lead");
    const ev = await placedEvent(owner.token, org.id, t2.id);
    assert.equal(await eventStatus(s.token, org.id, ev.event.id), 404);
    expectStatus(await deleteTeamReq(owner.token, org.id, t1.id), 204);
    assert.equal(await eventStatus(s.token, org.id, ev.event.id), 200);
    expectOk(await addTeamMemberReq(owner.token, org.id, t2.id, s.user.id, "member"), 201);
  });

  test("C-635 after an owner removes a staff member's last team they see every event in the org again", async () => {
    const w = await teamWorld();
    const u = w.people.memberJazz;
    assert.equal(await eventStatus(u.token, w.org.id, w.events.sports.event.id), 404);
    assert.equal(await eventStatus(u.token, w.org.id, w.events.toronto.event.id), 404);
    expectStatus(await removeTeamMemberReq(w.owner.token, w.org.id, w.teams.jazz.id, u.user.id), 204);
    for (const k of ["none", "toronto", "music", "sports", "jazz"] as const) {
      assert.equal(await eventStatus(u.token, w.org.id, w.events[k].event.id), 200, `event ${k}`);
    }
  });
});

describe("team members: who may manage", () => {
  test("C-625 a lead adds and removes members and leads in any team of their subtree, at any depth", async () => {
    const w = await teamWorld();
    const lt = w.people.leadToronto;
    expectOk(await addTeamMemberReq(lt.token, w.org.id, w.teams.jazz.id, w.people.memberToronto.user.id, "lead"), 201);
    assert.equal(await roleIn(w, w.teams.jazz.id, w.people.memberToronto.user.id), "lead");
    expectOk(await addTeamMemberReq(lt.token, w.org.id, w.teams.sports.id, w.people.memberMusic.user.id, "member"), 201);
    expectStatus(await removeTeamMemberReq(lt.token, w.org.id, w.teams.jazz.id, w.people.memberToronto.user.id), 204);
    expectStatus(await removeTeamMemberReq(lt.token, w.org.id, w.teams.sports.id, w.people.memberMusic.user.id), 204);
    const lm = w.people.leadMusic;
    expectOk(await addTeamMemberReq(lm.token, w.org.id, w.teams.music.id, w.people.memberJazz.user.id, "member"), 201);
    expectOk(await addTeamMemberReq(lm.token, w.org.id, w.teams.jazz.id, w.people.memberMusic.user.id, "lead"), 201);
    expectStatus(await removeTeamMemberReq(lm.token, w.org.id, w.teams.music.id, w.people.memberJazz.user.id), 204);
    expectStatus(await removeTeamMemberReq(lm.token, w.org.id, w.teams.jazz.id, w.people.memberMusic.user.id), 204);
  });

  test("C-625 a lead removes another lead in their subtree who still has another team", async () => {
    const w = await teamWorld();
    await addTeamMember(w.owner.token, w.org.id, w.teams.toronto.id, w.people.leadMusic.user.id, "member");
    expectStatus(await removeTeamMemberReq(w.people.leadToronto.token, w.org.id, w.teams.music.id, w.people.leadMusic.user.id), 204);
    assert.equal(await roleIn(w, w.teams.music.id, w.people.leadMusic.user.id), undefined);
  });

  test("C-626 a lead adding an org member who is only in teams outside their subtree gets 403", async () => {
    const w = await teamWorld();
    expectError(await addTeamMemberReq(w.people.leadMusic.token, w.org.id, w.teams.music.id, w.people.memberSports.user.id, "member"), 403, "forbidden");
    expectError(await addTeamMemberReq(w.people.leadMusic.token, w.org.id, w.teams.jazz.id, w.people.leadSports.user.id, "lead"), 403, "forbidden");
    expectError(await addTeamMemberReq(w.people.leadMusic.token, w.org.id, w.teams.jazz.id, w.people.memberToronto.user.id, "member"), 403, "forbidden");
    expectError(await addTeamMemberReq(w.people.leadSports.token, w.org.id, w.teams.sports.id, w.people.memberJazz.user.id, "member"), 403, "forbidden");
    assert.equal(await roleIn(w, w.teams.music.id, w.people.memberSports.user.id), undefined);
    assert.equal(await roleIn(w, w.teams.jazz.id, w.people.memberToronto.user.id), undefined);
  });

  test("C-627 a lead adding a user who is in no team gets 403; the owner can", async () => {
    const w = await teamWorld();
    expectError(await addTeamMemberReq(w.people.leadToronto.token, w.org.id, w.teams.toronto.id, w.people.plain.user.id, "member"), 403, "forbidden");
    expectError(await addTeamMemberReq(w.people.leadMusic.token, w.org.id, w.teams.jazz.id, w.people.plain.user.id, "lead"), 403, "forbidden");
    const co = await register();
    await addMember(w.owner.token, w.org.id, co.email, "owner");
    expectError(await addTeamMemberReq(w.people.leadToronto.token, w.org.id, w.teams.toronto.id, co.user.id, "member"), 403, "forbidden");
    expectOk(await addTeamMemberReq(w.owner.token, w.org.id, w.teams.music.id, w.people.plain.user.id, "member"), 201);
    expectOk(await addTeamMemberReq(w.people.leadMusic.token, w.org.id, w.teams.jazz.id, w.people.plain.user.id, "member"), 201);
  });

  test("C-628 a lead removing a user from their last team gets 403 and the user stays; the owner can", async () => {
    const w = await teamWorld();
    expectError(await removeTeamMemberReq(w.people.leadMusic.token, w.org.id, w.teams.music.id, w.people.memberMusic.user.id), 403, "forbidden");
    expectError(await removeTeamMemberReq(w.people.leadToronto.token, w.org.id, w.teams.jazz.id, w.people.memberJazz.user.id), 403, "forbidden");
    expectError(await removeTeamMemberReq(w.people.leadToronto.token, w.org.id, w.teams.music.id, w.people.leadMusic.user.id), 403, "forbidden");
    assert.equal(await roleIn(w, w.teams.music.id, w.people.memberMusic.user.id), "member");
    assert.equal(await roleIn(w, w.teams.jazz.id, w.people.memberJazz.user.id), "member");
    assert.equal(await roleIn(w, w.teams.music.id, w.people.leadMusic.user.id), "lead");
    expectStatus(await removeTeamMemberReq(w.owner.token, w.org.id, w.teams.music.id, w.people.memberMusic.user.id), 204);
  });

  test("C-628 last team counts every team of the org: a user with a second team outside the lead's subtree can be removed", async () => {
    const w = await teamWorld();
    await addTeamMember(w.owner.token, w.org.id, w.teams.sports.id, w.people.memberJazz.user.id, "member");
    expectStatus(await removeTeamMemberReq(w.people.leadMusic.token, w.org.id, w.teams.jazz.id, w.people.memberJazz.user.id), 204);
    assert.equal(await roleIn(w, w.teams.sports.id, w.people.memberJazz.user.id), "member");
  });

  test("C-629 a lead removing themselves from their last team gets 403; from a team that is not their last, 204", async () => {
    const w = await teamWorld();
    const lm = w.people.leadMusic;
    expectError(await removeTeamMemberReq(lm.token, w.org.id, w.teams.music.id, lm.user.id), 403, "forbidden");
    assert.equal(await roleIn(w, w.teams.music.id, lm.user.id), "lead");
    await addTeamMember(w.owner.token, w.org.id, w.teams.jazz.id, lm.user.id, "member");
    expectStatus(await removeTeamMemberReq(lm.token, w.org.id, w.teams.jazz.id, lm.user.id), 204);
    expectError(await removeTeamMemberReq(w.people.leadSports.token, w.org.id, w.teams.sports.id, w.people.leadSports.user.id), 403, "forbidden");
  });

  test("C-636 team members and staff in no team get 403 adding or removing team members", async () => {
    const w = await teamWorld();
    const cases: Account[] = [w.people.memberMusic, w.people.memberToronto, w.people.plain, w.people.memberJazz];
    for (const who of cases) {
      expectError(await addTeamMemberReq(who.token, w.org.id, w.teams.jazz.id, w.people.memberMusic.user.id, "member"), 403, "forbidden");
      expectError(await removeTeamMemberReq(who.token, w.org.id, w.teams.music.id, w.people.leadMusic.user.id), 403, "forbidden");
    }
    assert.equal((await listTeamMembers(w.owner.token, w.org.id, w.teams.music.id)).length, 2);
    assert.equal((await listTeamMembers(w.owner.token, w.org.id, w.teams.jazz.id)).length, 1);
  });

  test("C-636 C-625 a lead gets 403 managing members of a team above or beside their subtree", async () => {
    const w = await teamWorld();
    await addTeamMember(w.owner.token, w.org.id, w.teams.toronto.id, w.people.memberMusic.user.id, "member");
    expectError(await addTeamMemberReq(w.people.leadMusic.token, w.org.id, w.teams.toronto.id, w.people.memberJazz.user.id, "member"), 403, "forbidden");
    expectError(await removeTeamMemberReq(w.people.leadMusic.token, w.org.id, w.teams.toronto.id, w.people.memberMusic.user.id), 403, "forbidden");
    expectError(await addTeamMemberReq(w.people.leadSports.token, w.org.id, w.teams.music.id, w.people.memberSports.user.id, "member"), 403, "forbidden");
    expectError(await removeTeamMemberReq(w.people.leadSports.token, w.org.id, w.teams.toronto.id, w.people.memberMusic.user.id), 403, "forbidden");
    assert.equal(await roleIn(w, w.teams.toronto.id, w.people.memberMusic.user.id), "member");
  });

  test("C-596 C-583 C-586 a non-member of the org gets 404 on every team member route", async () => {
    const w = await teamWorld();
    const p = `/api/orgs/${w.org.id}/teams/${w.teams.music.id}/members`;
    expectError(await api("GET", p, { token: w.outsider.token }), 404, "not_found");
    expectError(await api("POST", p, { token: w.outsider.token, body: { user_id: w.outsider.user.id, role: "member" } }), 404, "not_found");
    expectError(await api("DELETE", `${p}/${w.people.memberMusic.user.id}`, { token: w.outsider.token }), 404, "not_found");
    assert.equal(await roleIn(w, w.teams.music.id, w.people.memberMusic.user.id), "member");
  });

  test("C-052 C-555 C-632 C-636 C-628 C-629 removing a team member with a malformed JSON body: every 404 and 403 comes before the 400, and nobody leaves the team", async () => {
    const w = await teamWorld();
    const bad = (who: Account, teamId: string, userId: string): Promise<Res<unknown>> =>
      api("DELETE", `/api/orgs/${w.org.id}/teams/${teamId}/members/${userId}`, { token: who.token, raw: "{bad", headers: { "content-type": "application/json" } });
    expectError(await bad(w.outsider, w.teams.music.id, w.people.memberMusic.user.id), 404, "not_found");
    expectError(await bad(w.owner, GHOST, w.people.memberMusic.user.id), 404, "not_found");
    expectError(await bad(w.owner, w.teams.music.id, w.people.plain.user.id), 404, "not_found");
    expectError(await bad(w.people.leadMusic, w.teams.music.id, w.people.plain.user.id), 404, "not_found");
    expectError(await bad(w.people.memberMusic, w.teams.music.id, w.people.leadMusic.user.id), 403, "forbidden");
    expectError(await bad(w.people.leadSports, w.teams.music.id, w.people.memberMusic.user.id), 403, "forbidden");
    expectError(await bad(w.people.leadMusic, w.teams.music.id, w.people.memberMusic.user.id), 403, "forbidden");
    expectError(await bad(w.people.leadMusic, w.teams.music.id, w.people.leadMusic.user.id), 403, "forbidden");
    await addTeamMember(w.owner.token, w.org.id, w.teams.sports.id, w.people.memberJazz.user.id, "member");
    expectError(await bad(w.people.leadMusic, w.teams.jazz.id, w.people.memberJazz.user.id), 400, "validation_error");
    expectError(await bad(w.owner, w.teams.music.id, w.people.memberMusic.user.id), 400, "validation_error");
    assert.equal(await roleIn(w, w.teams.music.id, w.people.memberMusic.user.id), "member");
    assert.equal(await roleIn(w, w.teams.music.id, w.people.leadMusic.user.id), "lead");
    assert.equal(await roleIn(w, w.teams.jazz.id, w.people.memberJazz.user.id), "member");
  });

  test("C-052 C-585 C-626 C-596 precedence for a lead: a bad body is 400 before the subtree 403, and a non-member user_id is 404 before it", async () => {
    const w = await teamWorld();
    expectError(await addTeamMemberReq(w.people.leadMusic.token, w.org.id, w.teams.music.id, w.people.memberSports.user.id, "boss"), 400, "validation_error");
    expectError(await addTeamMemberReq(w.people.leadMusic.token, w.org.id, w.teams.music.id, w.outsider.user.id, "member"), 404, "not_found");
    expectError(await addTeamMemberReq(w.people.memberMusic.token, w.org.id, w.teams.music.id, w.people.plain.user.id, "boss"), 403, "forbidden");
    expectError(await addTeamMemberReq(w.people.leadSports.token, w.org.id, w.teams.music.id, w.outsider.user.id, "member"), 403, "forbidden");
  });
});
