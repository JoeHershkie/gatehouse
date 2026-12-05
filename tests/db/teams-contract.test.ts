import { after, test } from "node:test";
import assert from "node:assert/strict";
import { ledEventsSql, orgAccess, seesEvent, visibleEventsSql } from "../../src/shared/access.ts";
import { addMember, addTeamMember, buildEvent, buildOrg, buildTeam, buildUser, buildWebhook, setEventTeam } from "../../src/shared/builders.ts";
import { many, one, pgConstraint } from "../../src/shared/db.ts";
import { enqueueWebhookEvent } from "../../src/shared/outbox.ts";
import { testPool } from "./helpers.ts";

const db = testPool();
after(() => db.end());

async function toronto() {
  const owner = await buildUser(db);
  const org = await buildOrg(db, owner);
  const root = await buildTeam(db, org.id, null, "Toronto");
  const music = await buildTeam(db, org.id, root, "Music");
  const jazz = await buildTeam(db, org.id, music, "Jazz");
  const sports = await buildTeam(db, org.id, root, "Sports");
  const staff = async () => {
    const u = await buildUser(db);
    await addMember(db, org.id, u.id, "staff");
    return u;
  };
  const event = async (teamId: string | null) => {
    const e = await buildEvent(db, org.id);
    await setEventTeam(db, e.id, teamId);
    return e;
  };
  return { owner, org, root, music, jazz, sports, staff, event };
}

test("staff in no team and owners see every event; a team member sees no-team events and their subtree only", async () => {
  const t = await toronto();
  const loose = await t.staff();
  const member = await t.staff();
  await addTeamMember(db, t.music, member.id, "member");
  const none = await orgAccess(db, t.org.id, loose.id);
  const owner = await orgAccess(db, t.org.id, t.owner.id);
  const m = await orgAccess(db, t.org.id, member.id);
  for (const team of [null, t.root.id, t.music.id, t.jazz.id, t.sports.id]) {
    assert.equal(seesEvent(none, team), true);
    assert.equal(seesEvent(owner, team), true);
  }
  assert.equal(seesEvent(m, null), true);
  assert.equal(seesEvent(m, t.music.id), true);
  assert.equal(seesEvent(m, t.jazz.id), true);
  assert.equal(seesEvent(m, t.root.id), false, "access never flows up");
  assert.equal(seesEvent(m, t.sports.id), false, "access never flows sideways");
  assert.deepEqual(m.led, []);
});

test("the list filter keeps exactly the events the caller sees, and the lead filter exactly the events they lead", async () => {
  const t = await toronto();
  const lead = await t.staff();
  await addTeamMember(db, t.music, lead.id, "lead");
  const events = { none: await t.event(null), root: await t.event(t.root.id), music: await t.event(t.music.id), jazz: await t.event(t.jazz.id), sports: await t.event(t.sports.id) };
  const a = await orgAccess(db, t.org.id, lead.id);
  const params: unknown[] = [t.org.id];
  const seen = await many<{ id: string }>(db, `SELECT id FROM events e WHERE org_id = $1 AND ${visibleEventsSql(a, "e.team_id", params)}`, params);
  assert.deepEqual(new Set(seen.map((r) => r.id)), new Set([events.none.id, events.music.id, events.jazz.id]));
  const lp: unknown[] = [t.org.id];
  const led = await many<{ id: string }>(db, `SELECT id FROM events e WHERE org_id = $1 AND ${ledEventsSql(a, "e.team_id", lp)}`, lp);
  assert.deepEqual(new Set(led.map((r) => r.id)), new Set([events.music.id, events.jazz.id]));
});

test("an owner's webhook gets every event; a lead's webhook only events they lead when the event fires", async () => {
  const t = await toronto();
  const lead = await t.staff();
  await addTeamMember(db, t.music, lead.id, "lead");
  const ownerHook = await buildWebhook(db, t.org.id);
  const leadHook = await buildWebhook(db, t.org.id, { leadUserId: lead.id });
  const jazz = await t.event(t.jazz.id);
  const sports = await t.event(t.sports.id);
  const loose = await t.event(null);
  const fire = async (eventId: string) => {
    await enqueueWebhookEvent(db, t.org.id, "order.paid", { order: { event_id: eventId } }, eventId);
    const rows = await many<{ webhook_id: string }>(db, "SELECT webhook_id FROM webhook_deliveries WHERE org_id = $1 AND payload->'data'->'order'->>'event_id' = $2", [t.org.id, eventId]);
    return new Set(rows.map((r) => r.webhook_id));
  };
  assert.deepEqual(await fire(jazz.id), new Set([ownerHook.id, leadHook.id]));
  assert.deepEqual(await fire(sports.id), new Set([ownerHook.id]));
  assert.deepEqual(await fire(loose.id), new Set([ownerHook.id]));
  await setEventTeam(db, sports.id, t.music.id);
  await db.query("DELETE FROM webhook_deliveries WHERE org_id = $1", [t.org.id]);
  assert.deepEqual(await fire(sports.id), new Set([ownerHook.id, leadHook.id]), "decided when the event fires");
  await db.query("DELETE FROM team_memberships WHERE user_id = $1", [lead.id]);
  await db.query("DELETE FROM webhook_deliveries WHERE org_id = $1", [t.org.id]);
  assert.deepEqual(await fire(jazz.id), new Set([ownerHook.id]), "a former lead's webhook receives nothing");
});

test("the schema refuses a sixth level, a cross-org parent or event team, a team member who is not an org member, and deleting a team with events", async () => {
  const t = await toronto();
  const l4 = await buildTeam(db, t.org.id, t.jazz, "L4");
  const l5 = await buildTeam(db, t.org.id, l4, "L5");
  await assert.rejects(buildTeam(db, t.org.id, l5, "L6"), (e) => pgConstraint(e) === "teams_depth_check");
  const other = await buildOrg(db, t.owner);
  const otherTeam = await buildTeam(db, other.id);
  await assert.rejects(buildTeam(db, t.org.id, otherTeam), (e) => pgConstraint(e) === "teams_parent_same_org");
  const e = await buildEvent(db, t.org.id);
  await assert.rejects(setEventTeam(db, e.id, otherTeam.id), (err) => pgConstraint(err) === "events_team_same_org");
  const stranger = await buildUser(db);
  await assert.rejects(addTeamMember(db, t.music, stranger.id, "member"), (err) => pgConstraint(err) === "team_memberships_org_member");
  await setEventTeam(db, e.id, t.sports.id);
  await assert.rejects(db.query("DELETE FROM teams WHERE id = $1", [t.sports.id]), (err) => pgConstraint(err) === "events_team_same_org");
});

test("leaving the org removes the user's team memberships", async () => {
  const t = await toronto();
  const u = await t.staff();
  await addTeamMember(db, t.music, u.id, "member");
  await addTeamMember(db, t.sports, u.id, "lead");
  await db.query("DELETE FROM memberships WHERE org_id = $1 AND user_id = $2", [t.org.id, u.id]);
  const left = await one<{ n: number }>(db, "SELECT count(*)::int AS n FROM team_memberships WHERE user_id = $1", [u.id]);
  assert.equal(left?.n, 0);
});
