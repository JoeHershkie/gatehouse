import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectOk } from "../lib/http.ts";
import type { Res } from "../lib/http.ts";
import { createEvent, createOrg, register } from "../lib/fixtures.ts";
import type { Account, Org } from "../lib/fixtures.ts";
import { no5xx } from "../lib/orders.ts";
import { addTeamMember, addTeamMemberReq, createTeam, deleteTeamReq, listTeamMembers, listTeams, patchTeamReq, removeTeamMemberReq, staffOf } from "../lib/teams.ts";
import type { Team, TeamEvent } from "../lib/teams.ts";

const ROUNDS = 5;

interface Base {
  owner: Account;
  org: Org;
}

async function base(): Promise<Base> {
  const owner = await register();
  const org = await createOrg(owner.token);
  return { owner, org };
}

async function chain(token: string, orgId: string, levels: number): Promise<Team[]> {
  const out: Team[] = [];
  let parent: string | null = null;
  for (let i = 0; i < levels; i++) {
    const t: Team = await createTeam(token, orgId, parent, `L${i + 1}`);
    out.push(t);
    parent = t.id;
  }
  return out;
}

function depths(teams: Team[]): Map<string, number> {
  const byId = new Map(teams.map((t) => [t.id, t]));
  const out = new Map<string, number>();
  for (const t of teams) {
    let d = 1;
    let cur: Team | undefined = t;
    const seen = new Set<string>();
    while (cur?.parent_team_id) {
      assert.ok(!seen.has(cur.id), `cycle through team ${cur.id}`);
      seen.add(cur.id);
      cur = byId.get(cur.parent_team_id);
      assert.ok(cur, `team ${t.id} has a parent that is not listed`);
      d++;
      assert.ok(d <= teams.length + 1, `cycle above team ${t.id}`);
    }
    out.set(t.id, d);
  }
  return out;
}

function codeOf(r: Res<unknown>): string | undefined {
  return r.err?.code;
}

describe("teams under concurrency", () => {
  test("C-661 C-665 two concurrent moves that would build a cycle: exactly one succeeds, the other is 400 team_cycle", async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const b = await base();
      const x = await createTeam(b.owner.token, b.org.id, null, "X");
      const y = await createTeam(b.owner.token, b.org.id, null, "Y");
      const results = await Promise.all([
        patchTeamReq(b.owner.token, b.org.id, x.id, { parent_team_id: y.id }),
        patchTeamReq(b.owner.token, b.org.id, y.id, { parent_team_id: x.id }),
      ]);
      no5xx(results);
      const statuses = results.map((r) => r.status).sort();
      assert.deepEqual(statuses, [200, 400], `statuses ${statuses.join(",")}`);
      const loser = results.find((r) => r.status === 400);
      assert.equal(loser && codeOf(loser), "team_cycle");
      const teams = await listTeams(b.owner.token, b.org.id);
      depths(teams);
      assert.equal(teams.filter((t) => t.parent_team_id === null).length, 1, "exactly one root remains");
    }
  });

  test("C-661 C-665 a three-way concurrent rotation never leaves a cycle", async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const b = await base();
      const [p, q, r] = await Promise.all([createTeam(b.owner.token, b.org.id, null, "P"), createTeam(b.owner.token, b.org.id, null, "Q"), createTeam(b.owner.token, b.org.id, null, "R")]);
      const results = await Promise.all([
        patchTeamReq(b.owner.token, b.org.id, p.id, { parent_team_id: q.id }),
        patchTeamReq(b.owner.token, b.org.id, q.id, { parent_team_id: r.id }),
        patchTeamReq(b.owner.token, b.org.id, r.id, { parent_team_id: p.id }),
      ]);
      no5xx(results);
      for (const res of results) assert.ok(res.status === 200 || (res.status === 400 && codeOf(res) === "team_cycle"), `${res.req} -> ${res.status} ${res.text.slice(0, 200)}`);
      assert.equal(results.filter((res) => res.status === 400).length, 1, `statuses ${results.map((res) => res.status).join(",")}`);
      depths(await listTeams(b.owner.token, b.org.id));
    }
  });

  test("C-659 C-664 two concurrent moves that together would pass level 5: exactly one succeeds, the other is 400 team_too_deep", async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const b = await base();
      const x = await chain(b.owner.token, b.org.id, 2);
      const y = await chain(b.owner.token, b.org.id, 2);
      const z = await chain(b.owner.token, b.org.id, 3);
      const results = await Promise.all([
        patchTeamReq(b.owner.token, b.org.id, (y[0] as Team).id, { parent_team_id: (x[1] as Team).id }),
        patchTeamReq(b.owner.token, b.org.id, (z[0] as Team).id, { parent_team_id: (y[1] as Team).id }),
      ]);
      no5xx(results);
      const statuses = results.map((r) => r.status).sort();
      assert.deepEqual(statuses, [200, 400], `statuses ${statuses.join(",")}`);
      const loser = results.find((r) => r.status === 400);
      assert.equal(loser && codeOf(loser), "team_too_deep");
      const d = depths(await listTeams(b.owner.token, b.org.id));
      assert.ok(Math.max(...d.values()) <= 5, `deepest team is at level ${Math.max(...d.values())}`);
    }
  });

  test("C-658 C-664 concurrent child creations under a level-4 team and a move deepening it never pass level 5", async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const b = await base();
      const a = await chain(b.owner.token, b.org.id, 4);
      const extra = await createTeam(b.owner.token, b.org.id, null, "Extra");
      const results = await Promise.all([
        api("POST", `/api/orgs/${b.org.id}/teams`, { token: b.owner.token, body: { name: "Child", parent_team_id: (a[3] as Team).id } }),
        patchTeamReq(b.owner.token, b.org.id, (a[0] as Team).id, { parent_team_id: extra.id }),
      ]);
      no5xx(results);
      for (const res of results) assert.ok(res.status === 200 || res.status === 201 || (res.status === 400 && codeOf(res) === "team_too_deep"), `${res.req} -> ${res.status} ${res.text.slice(0, 200)}`);
      assert.equal(results.filter((res) => res.status === 400).length, 1, `statuses ${results.map((res) => res.status).join(",")}`);
      const d = depths(await listTeams(b.owner.token, b.org.id));
      assert.ok(Math.max(...d.values()) <= 5, `deepest team is at level ${Math.max(...d.values())}`);
    }
  });

  test("C-631 C-667 concurrent adds of one user to one team: exactly one 201, the rest 409 already_member", async () => {
    const b = await base();
    const t = await createTeam(b.owner.token, b.org.id);
    const s = await staffOf(b.owner, b.org.id);
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => addTeamMemberReq(b.owner.token, b.org.id, t.id, s.user.id, i % 2 ? "lead" : "member")));
    no5xx(results);
    assert.equal(results.filter((r) => r.status === 201).length, 1, `statuses ${results.map((r) => r.status).join(",")}`);
    for (const r of results.filter((x) => x.status !== 201)) {
      assert.equal(r.status, 409);
      assert.equal(codeOf(r), "already_member");
    }
    const members = await listTeamMembers(b.owner.token, b.org.id, t.id);
    assert.equal(members.filter((m) => m.user.id === s.user.id).length, 1);
  });

  test("C-628 two leads removing a user's last two teams at once: exactly one 204, the other 403, and the user keeps one team", async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const b = await base();
      const [ta, tb] = await Promise.all([createTeam(b.owner.token, b.org.id, null, "A"), createTeam(b.owner.token, b.org.id, null, "B")]);
      const [la, lb, u] = await Promise.all([staffOf(b.owner, b.org.id), staffOf(b.owner, b.org.id), staffOf(b.owner, b.org.id)]);
      await addTeamMember(b.owner.token, b.org.id, ta.id, la.user.id, "lead");
      await addTeamMember(b.owner.token, b.org.id, tb.id, lb.user.id, "lead");
      await addTeamMember(b.owner.token, b.org.id, ta.id, u.user.id, "member");
      await addTeamMember(b.owner.token, b.org.id, tb.id, u.user.id, "member");
      const results = await Promise.all([removeTeamMemberReq(la.token, b.org.id, ta.id, u.user.id), removeTeamMemberReq(lb.token, b.org.id, tb.id, u.user.id)]);
      no5xx(results);
      assert.deepEqual(results.map((r) => r.status).sort(), [204, 403], `statuses ${results.map((r) => r.status).join(",")}`);
      const inA = (await listTeamMembers(b.owner.token, b.org.id, ta.id)).some((m) => m.user.id === u.user.id);
      const inB = (await listTeamMembers(b.owner.token, b.org.id, tb.id)).some((m) => m.user.id === u.user.id);
      assert.equal(Number(inA) + Number(inB), 1, "the user is in exactly one team");
    }
  });

  test("C-633 C-596 adding a team member while the owner removes them from the org leaves them in no team", async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const b = await base();
      const t = await createTeam(b.owner.token, b.org.id);
      const s = await staffOf(b.owner, b.org.id);
      const results = await Promise.all([
        addTeamMemberReq(b.owner.token, b.org.id, t.id, s.user.id, "member"),
        api("DELETE", `/api/orgs/${b.org.id}/members/${s.user.id}`, { token: b.owner.token }),
      ]);
      no5xx(results);
      const [add, remove] = results as [Res<unknown>, Res<unknown>];
      assert.ok(add.status === 201 || add.status === 404, `${add.req} -> ${add.status} ${add.text.slice(0, 200)}`);
      assert.equal(remove.status, 204, `${remove.req} -> ${remove.status} ${remove.text.slice(0, 200)}`);
      const members = await listTeamMembers(b.owner.token, b.org.id, t.id);
      assert.ok(!members.some((m) => m.user.id === s.user.id), "a user removed from the org is in none of its teams");
    }
  });

  test("C-663 C-662 a team delete racing an event moved into it never leaves an event in a deleted team", async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const b = await base();
      const t = await createTeam(b.owner.token, b.org.id);
      const ev = await createEvent(b.owner.token, b.org.id);
      const results = await Promise.all([
        deleteTeamReq(b.owner.token, b.org.id, t.id),
        api<{ event: TeamEvent }>("PATCH", `/api/orgs/${b.org.id}/events/${ev.id}`, { token: b.owner.token, body: { team_id: t.id } }),
      ]);
      no5xx(results);
      const [del, move] = results as [Res<unknown>, Res<{ event: TeamEvent }>];
      const outcome = `${del.status}/${move.status}`;
      assert.ok(outcome === "204/404" || outcome === "409/200", `delete/move gave ${outcome}: ${del.text.slice(0, 200)} ${move.text.slice(0, 200)}`);
      if (del.status === 409) assert.equal(codeOf(del), "team_not_empty");
      const read = expectOk(await api<{ event: TeamEvent }>("GET", `/api/orgs/${b.org.id}/events/${ev.id}`, { token: b.owner.token })).event;
      const teams = (await listTeams(b.owner.token, b.org.id)).map((x) => x.id);
      if (read.team_id !== null) assert.ok(teams.includes(read.team_id), `event names team ${read.team_id}, which no longer exists`);
      assert.equal(read.team_id, del.status === 204 ? null : t.id);
    }
  });

  test("C-662 a child created while its parent is deleted: either the delete is 409 or the create is 404, never an orphan", async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const b = await base();
      const parent = await createTeam(b.owner.token, b.org.id);
      const results = await Promise.all([
        deleteTeamReq(b.owner.token, b.org.id, parent.id),
        api<{ team: Team }>("POST", `/api/orgs/${b.org.id}/teams`, { token: b.owner.token, body: { name: "Child", parent_team_id: parent.id } }),
      ]);
      no5xx(results);
      const outcome = `${results[0]?.status}/${results[1]?.status}`;
      assert.ok(outcome === "204/404" || outcome === "409/201", `delete/create gave ${outcome}`);
      depths(await listTeams(b.owner.token, b.org.id));
    }
  });
});
