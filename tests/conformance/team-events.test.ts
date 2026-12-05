import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError, expectOk, listAll } from "./lib/http.ts";
import type { Res } from "./lib/http.ts";
import { createOrg, eventBody, register } from "./lib/fixtures.ts";
import type { Account } from "./lib/fixtures.ts";
import { createTeam, teamWorld } from "./lib/teams.ts";
import type { EventKey, Team, TeamEvent, TeamWorld } from "./lib/teams.ts";

function createReq(token: string, orgId: string, extra: Record<string, unknown>): Promise<Res<{ event: TeamEvent }>> {
  return api<{ event: TeamEvent }>("POST", `/api/orgs/${orgId}/events`, { token, body: eventBody(extra) });
}

function patchReq(tw: TeamWorld, token: string, eventId: string, body: Record<string, unknown>): Promise<Res<{ event: TeamEvent }>> {
  return api<{ event: TeamEvent }>("PATCH", `/api/orgs/${tw.org.id}/events/${eventId}`, { token, body });
}

async function teamOf(tw: TeamWorld, eventId: string): Promise<string | null> {
  return expectOk(await api<{ event: TeamEvent }>("GET", `/api/orgs/${tw.org.id}/events/${eventId}`, { token: tw.owner.token })).event.team_id;
}

async function otherOrgTeam(): Promise<{ owner: Account; team: Team }> {
  const owner = await register();
  const org = await createOrg(owner.token);
  return { owner, team: await createTeam(owner.token, org.id) };
}

const GHOST = "00000000-0000-4000-8000-00000000beef";

describe("events carry team_id", () => {
  test("C-587 C-589 C-590 an event created with a team_id returns it; omitted or null gives null", async () => {
    const tw = await teamWorld();
    const withTeam = expectOk(await createReq(tw.owner.token, tw.org.id, { team_id: tw.teams.music.id }), 201).event;
    assert.equal(withTeam.team_id, tw.teams.music.id);
    const omitted = expectOk(await createReq(tw.owner.token, tw.org.id, {}), 201).event;
    assert.ok("team_id" in omitted, "team_id is on the event object");
    assert.equal(omitted.team_id, null);
    const explicitNull = expectOk(await createReq(tw.owner.token, tw.org.id, { team_id: null }), 201).event;
    assert.equal(explicitNull.team_id, null);
  });

  test("C-589 team_id is returned on the org event read, the org event list, the public detail and the public list", async () => {
    const tw = await teamWorld();
    const id = tw.events.jazz.event.id;
    assert.equal(tw.events.jazz.event.team_id, tw.teams.jazz.id, "publish response");
    assert.equal(await teamOf(tw, id), tw.teams.jazz.id);
    const orgList = await listAll<TeamEvent>(`/api/orgs/${tw.org.id}/events`, tw.owner.token);
    assert.equal(orgList.find((e) => e.id === id)?.team_id, tw.teams.jazz.id);
    assert.equal(orgList.find((e) => e.id === tw.events.none.event.id)?.team_id, null);
    const pub = expectOk(await api<{ event: TeamEvent }>("GET", `/api/events/${id}`));
    assert.equal(pub.event.team_id, tw.teams.jazz.id);
    const pubList = await listAll<TeamEvent>(`/api/events?org=${tw.org.slug}`);
    assert.equal(pubList.find((e) => e.id === id)?.team_id, tw.teams.jazz.id);
    assert.equal(pubList.find((e) => e.id === tw.events.none.event.id)?.team_id, null);
  });

  test("C-588 C-643 C-589 the owner changes an event's team_id with PATCH, to another team, to no team and back; each read shows it", async () => {
    const tw = await teamWorld();
    const id = tw.events.music.event.id;
    const moved = expectOk(await patchReq(tw, tw.owner.token, id, { team_id: tw.teams.sports.id }));
    assert.equal(moved.event.team_id, tw.teams.sports.id);
    assert.equal(await teamOf(tw, id), tw.teams.sports.id);
    assert.equal(expectOk(await patchReq(tw, tw.owner.token, id, { team_id: null })).event.team_id, null);
    assert.equal(await teamOf(tw, id), null);
    assert.equal(expectOk(await patchReq(tw, tw.owner.token, id, { team_id: tw.teams.jazz.id })).event.team_id, tw.teams.jazz.id);
    assert.equal(expectOk(await api<{ event: TeamEvent }>("GET", `/api/events/${id}`)).event.team_id, tw.teams.jazz.id);
  });

  test("C-588 C-251 a PATCH without team_id keeps the event's team", async () => {
    const tw = await teamWorld();
    const res = expectOk(await patchReq(tw, tw.owner.token, tw.events.jazz.event.id, { title: "Renamed" }));
    assert.equal(res.event.team_id, tw.teams.jazz.id);
    assert.equal(res.event.title, "Renamed");
  });
});

describe("team_id must name a team of the same org", () => {
  test("C-638 C-637 another org's team, an unknown id or a malformed id is 404 on create, and nothing is created", async () => {
    const tw = await teamWorld();
    const other = await otherOrgTeam();
    const before = (await listAll<TeamEvent>(`/api/orgs/${tw.org.id}/events`, tw.owner.token)).length;
    for (const bad of [other.team.id, GHOST, "not-a-team"]) {
      expectError(await createReq(tw.owner.token, tw.org.id, { team_id: bad }), 404, "not_found");
      expectError(await createReq(tw.people.plain.token, tw.org.id, { team_id: bad }), 404, "not_found");
    }
    assert.equal((await listAll<TeamEvent>(`/api/orgs/${tw.org.id}/events`, tw.owner.token)).length, before);
  });

  test("C-638 C-637 another org's team, an unknown id or a malformed id is 404 on update, and the team stays", async () => {
    const tw = await teamWorld();
    const other = await otherOrgTeam();
    for (const bad of [other.team.id, GHOST, "not-a-team"]) {
      expectError(await patchReq(tw, tw.owner.token, tw.events.music.event.id, { team_id: bad }), 404, "not_found");
    }
    assert.equal(await teamOf(tw, tw.events.music.event.id), tw.teams.music.id);
  });

  test("C-638 a team_id that is not a string or null is 400 validation_error on create and update", async () => {
    const tw = await teamWorld();
    for (const bad of [123, true, {}, [tw.teams.music.id]]) {
      expectError(await createReq(tw.owner.token, tw.org.id, { team_id: bad }), 400, "validation_error");
      expectError(await patchReq(tw, tw.owner.token, tw.events.music.event.id, { team_id: bad }), 400, "validation_error");
    }
    assert.equal(await teamOf(tw, tw.events.music.event.id), tw.teams.music.id);
  });
});

describe("which team staff may set on create", () => {
  test("C-639 staff in teams may create an event with no team, by null or by leaving team_id out", async () => {
    const tw = await teamWorld();
    for (const s of [tw.people.memberJazz, tw.people.leadSports, tw.people.memberMusic]) {
      assert.equal(expectOk(await createReq(s.token, tw.org.id, {}), 201).event.team_id, null);
      assert.equal(expectOk(await createReq(s.token, tw.org.id, { team_id: null }), 201).event.team_id, null);
    }
  });

  test("C-640 C-591 staff in teams may create an event in any team of their subtree", async () => {
    const tw = await teamWorld();
    const cases: [Account, Team][] = [
      [tw.people.memberMusic, tw.teams.music],
      [tw.people.memberMusic, tw.teams.jazz],
      [tw.people.leadMusic, tw.teams.jazz],
      [tw.people.memberToronto, tw.teams.sports],
      [tw.people.memberToronto, tw.teams.jazz],
      [tw.people.memberJazz, tw.teams.jazz],
    ];
    for (const [s, team] of cases) assert.equal(expectOk(await createReq(s.token, tw.org.id, { team_id: team.id }), 201).event.team_id, team.id);
  });

  test("C-641 C-607 C-608 staff in teams get 403 for a team of the org they would not cover, up or sideways, and nothing is created", async () => {
    const tw = await teamWorld();
    const before = (await listAll<TeamEvent>(`/api/orgs/${tw.org.id}/events`, tw.owner.token)).length;
    const cases: [Account, Team][] = [
      [tw.people.memberMusic, tw.teams.toronto],
      [tw.people.memberMusic, tw.teams.sports],
      [tw.people.leadMusic, tw.teams.toronto],
      [tw.people.memberJazz, tw.teams.music],
      [tw.people.leadSports, tw.teams.jazz],
    ];
    for (const [s, team] of cases) expectError(await createReq(s.token, tw.org.id, { team_id: team.id }), 403, "forbidden");
    assert.equal((await listAll<TeamEvent>(`/api/orgs/${tw.org.id}/events`, tw.owner.token)).length, before);
  });

  test("C-642 C-597 staff in no team and the owner may create an event in any team of the org", async () => {
    const tw = await teamWorld();
    for (const s of [tw.people.plain, tw.owner]) {
      for (const team of [tw.teams.toronto, tw.teams.music, tw.teams.sports, tw.teams.jazz]) {
        assert.equal(expectOk(await createReq(s.token, tw.org.id, { team_id: team.id }), 201).event.team_id, team.id);
      }
    }
  });
});

describe("who may change an event's team", () => {
  test("C-643 the owner may move an event to any team of the org or to no team", async () => {
    const tw = await teamWorld();
    for (const target of [tw.teams.toronto.id, tw.teams.jazz.id, null, tw.teams.sports.id]) {
      assert.equal(expectOk(await patchReq(tw, tw.owner.token, tw.events.none.event.id, { team_id: target })).event.team_id, target);
    }
  });

  test("C-644 C-594 a lead of both the current and the new team may move the event", async () => {
    const tw = await teamWorld();
    assert.equal(expectOk(await patchReq(tw, tw.people.leadToronto.token, tw.events.music.event.id, { team_id: tw.teams.sports.id })).event.team_id, tw.teams.sports.id);
    assert.equal(expectOk(await patchReq(tw, tw.people.leadMusic.token, tw.events.jazz.event.id, { team_id: tw.teams.music.id })).event.team_id, tw.teams.music.id);
    assert.equal(expectOk(await patchReq(tw, tw.people.leadToronto.token, tw.events.sports.event.id, { team_id: tw.teams.toronto.id })).event.team_id, tw.teams.toronto.id);
  });

  test("C-645 C-595 a lead of only one of the two teams gets 403 and the team stays", async () => {
    const tw = await teamWorld();
    expectError(await patchReq(tw, tw.people.leadMusic.token, tw.events.music.event.id, { team_id: tw.teams.toronto.id }), 403, "forbidden");
    expectError(await patchReq(tw, tw.people.leadMusic.token, tw.events.jazz.event.id, { team_id: tw.teams.sports.id }), 403, "forbidden");
    expectError(await patchReq(tw, tw.people.leadMusic.token, tw.events.none.event.id, { team_id: tw.teams.music.id }), 403, "forbidden");
    assert.equal(await teamOf(tw, tw.events.music.event.id), tw.teams.music.id);
    assert.equal(await teamOf(tw, tw.events.jazz.event.id), tw.teams.jazz.id);
    assert.equal(await teamOf(tw, tw.events.none.event.id), null);
  });

  test("C-646 a lead cannot move an event to no team: 403", async () => {
    const tw = await teamWorld();
    expectError(await patchReq(tw, tw.people.leadToronto.token, tw.events.music.event.id, { team_id: null }), 403, "forbidden");
    expectError(await patchReq(tw, tw.people.leadMusic.token, tw.events.jazz.event.id, { team_id: null }), 403, "forbidden");
    assert.equal(await teamOf(tw, tw.events.music.event.id), tw.teams.music.id);
  });

  test("C-647 staff in no team and team members who can see the event get 403 changing its team", async () => {
    const tw = await teamWorld();
    const cases: [Account, EventKey, string | null][] = [
      [tw.people.plain, "music", tw.teams.sports.id],
      [tw.people.plain, "none", tw.teams.jazz.id],
      [tw.people.plain, "jazz", null],
      [tw.people.memberMusic, "music", tw.teams.jazz.id],
      [tw.people.memberToronto, "jazz", tw.teams.sports.id],
      [tw.people.memberJazz, "jazz", null],
    ];
    for (const [s, e, target] of cases) expectError(await patchReq(tw, s.token, tw.events[e].event.id, { team_id: target }), 403, "forbidden");
    assert.equal(await teamOf(tw, tw.events.music.event.id), tw.teams.music.id);
    assert.equal(await teamOf(tw, tw.events.jazz.event.id), tw.teams.jazz.id);
  });

  test("C-647 C-609 staff who cannot see the event get 404 changing its team, not 403", async () => {
    const tw = await teamWorld();
    expectError(await patchReq(tw, tw.people.leadSports.token, tw.events.music.event.id, { team_id: tw.teams.sports.id }), 404, "not_found");
    expectError(await patchReq(tw, tw.people.memberJazz.token, tw.events.toronto.event.id, { team_id: tw.teams.jazz.id }), 404, "not_found");
    assert.equal(await teamOf(tw, tw.events.music.event.id), tw.teams.music.id);
  });

  test("C-643 C-669 a PATCH that resends the event's current team_id needs only edit rights", async () => {
    const tw = await teamWorld();
    const r1 = expectOk(await patchReq(tw, tw.people.memberMusic.token, tw.events.music.event.id, { team_id: tw.teams.music.id, title: "Same team" }));
    assert.equal(r1.event.team_id, tw.teams.music.id);
    assert.equal(r1.event.title, "Same team");
    const r2 = expectOk(await patchReq(tw, tw.people.plain.token, tw.events.none.event.id, { team_id: null, title: "Still none" }));
    assert.equal(r2.event.team_id, null);
  });

  test("C-645 a forbidden team change with other fields changes nothing", async () => {
    const tw = await teamWorld();
    const id = tw.events.music.event.id;
    const before = expectOk(await api<{ event: TeamEvent }>("GET", `/api/orgs/${tw.org.id}/events/${id}`, { token: tw.owner.token })).event;
    expectError(await patchReq(tw, tw.people.memberMusic.token, id, { team_id: tw.teams.jazz.id, title: "Should not stick" }), 403, "forbidden");
    const after = expectOk(await api<{ event: TeamEvent }>("GET", `/api/orgs/${tw.org.id}/events/${id}`, { token: tw.owner.token })).event;
    assert.equal(after.title, before.title);
    assert.equal(after.team_id, tw.teams.music.id);
  });
});

describe("moving an event moves who can see it", () => {
  test("C-588 C-600 C-607 an event moved out of a member's subtree becomes 404 for them and visible to the new team", async () => {
    const tw = await teamWorld();
    const id = tw.events.music.event.id;
    const path = `/api/orgs/${tw.org.id}/events/${id}`;
    expectOk(await api("GET", path, { token: tw.people.memberMusic.token }));
    expectError(await api("GET", path, { token: tw.people.memberSports.token }), 404, "not_found");
    expectOk(await patchReq(tw, tw.owner.token, id, { team_id: tw.teams.sports.id }));
    expectError(await api("GET", path, { token: tw.people.memberMusic.token }), 404, "not_found");
    expectError(await api("GET", path, { token: tw.people.memberJazz.token }), 404, "not_found");
    expectOk(await api("GET", path, { token: tw.people.memberSports.token }));
    const list = (await listAll<TeamEvent>(`/api/orgs/${tw.org.id}/events`, tw.people.memberMusic.token)).map((e) => e.id);
    assert.ok(!list.includes(id), "the moved event left the member's list");
  });

  test("C-592 C-588 an event moved to no team becomes visible to every staff member", async () => {
    const tw = await teamWorld();
    const id = tw.events.sports.event.id;
    expectOk(await patchReq(tw, tw.owner.token, id, { team_id: null }));
    for (const s of [tw.people.memberJazz, tw.people.memberMusic, tw.people.leadMusic]) expectOk(await api("GET", `/api/orgs/${tw.org.id}/events/${id}`, { token: s.token }));
  });

  test("C-640 C-600 two staff in different teams each see only their own team's new event", async () => {
    const tw = await teamWorld();
    const a = expectOk(await createReq(tw.people.memberJazz.token, tw.org.id, { team_id: tw.teams.jazz.id }), 201).event;
    const b = expectOk(await createReq(tw.people.memberSports.token, tw.org.id, { team_id: tw.teams.sports.id }), 201).event;
    expectError(await api("GET", `/api/orgs/${tw.org.id}/events/${b.id}`, { token: tw.people.memberJazz.token }), 404, "not_found");
    expectError(await api("GET", `/api/orgs/${tw.org.id}/events/${a.id}`, { token: tw.people.memberSports.token }), 404, "not_found");
    expectOk(await api("GET", `/api/orgs/${tw.org.id}/events/${a.id}`, { token: tw.people.plain.token }));
    expectOk(await api("GET", `/api/orgs/${tw.org.id}/events/${b.id}`, { token: tw.people.plain.token }));
  });
});
