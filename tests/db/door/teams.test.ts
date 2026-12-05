import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";
import { buildApp, loadModules } from "../../../src/app.ts";
import { issueToken } from "../../../src/shared/auth.ts";
import {
  addMember,
  addTeamMember,
  buildCompTicket,
  buildEvent,
  buildOrg,
  buildTeam,
  buildTicketType,
  buildUser,
  setEventTeam,
} from "../../../src/shared/builders.ts";
import { loadConfig } from "../../../src/shared/config.ts";
import { one } from "../../../src/shared/db.ts";
import { setCursorKey } from "../../../src/shared/pagination.ts";
import { testPool } from "../helpers.ts";

const db = testPool();
const config = { ...loadConfig(), logLevel: "silent" };
let app: FastifyInstance;

before(async () => {
  const key = await one<{ value: string }>(db, "SELECT value FROM app_config WHERE key = 'cursor_key'");
  setCursorKey(key?.value ?? "");
  app = await buildApp({ db, config }, await loadModules());
});
after(async () => {
  await app.close();
  await db.end();
});

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);

function multipart(content: Buffer) {
  const boundary = `----door${Math.random().toString(16).slice(2)}`;
  const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="f.bin"\r\nContent-Type: application/octet-stream\r\n\r\n`);
  return { payload: Buffer.concat([head, content, Buffer.from(`\r\n--${boundary}--\r\n`)]), contentType: `multipart/form-data; boundary=${boundary}` };
}

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

async function eventInTeam(orgId: string, teamId: string | null) {
  const event = await buildEvent(db, orgId);
  await setEventTeam(db, event.id, teamId);
  const tt = await buildTicketType(db, event.id, { name: "GA", quantity: 5 });
  return { event, tt };
}

async function scene() {
  const owner = await buildUser(db);
  const member = await buildUser(db);
  const loose = await buildUser(db);
  const org = await buildOrg(db, owner);
  await addMember(db, org.id, member.id, "staff");
  await addMember(db, org.id, loose.id, "staff");
  const red = await buildTeam(db, org.id, null, "Red");
  const redChild = await buildTeam(db, org.id, red, "Red child");
  const blue = await buildTeam(db, org.id, null, "Blue");
  await addTeamMember(db, red, member.id, "member");
  return {
    org,
    hidden: await eventInTeam(org.id, blue.id),
    covered: await eventInTeam(org.id, redChild.id),
    teamless: await eventInTeam(org.id, null),
    ownerToken: await issueToken(db, owner.id),
    memberToken: await issueToken(db, member.id),
    looseToken: await issueToken(db, loose.id),
  };
}

type Scene = Awaited<ReturnType<typeof scene>>;
type Target = Scene["hidden"];

async function everyDoorRoute(s: Scene, target: Target, token: string): Promise<Record<string, number>> {
  const base = `/api/orgs/${s.org.id}/events/${target.event.id}`;
  const ticket = await buildCompTicket(db, target.tt, s.org.id);
  const csv = multipart(Buffer.from("email,name,ticket_type\nz@x.test,Zed,GA\n"));
  const cover = multipart(PNG);
  const call = async (method: "GET" | "POST" | "PUT", url: string, extra: { headers?: Record<string, string>; payload?: Buffer | Record<string, string> } = {}) =>
    (await app.inject({ method, url, headers: { ...auth(token), ...extra.headers }, payload: extra.payload })).statusCode;
  return {
    checkIn: await call("POST", `${base}/check-in`, { payload: { code: ticket.code } }),
    attendees: await call("GET", `${base}/attendees`),
    export: await call("GET", `${base}/attendees.csv`),
    import: await call("POST", `${base}/attendees/import`, { headers: { "content-type": csv.contentType }, payload: csv.payload }),
    cover: await call("PUT", `${base}/cover`, { headers: { "content-type": cover.contentType }, payload: cover.payload }),
  };
}

const ALL_OK = { checkIn: 200, attendees: 200, export: 200, import: 200, cover: 200 };
const ALL_404 = { checkIn: 404, attendees: 404, export: 404, import: 404, cover: 404 };

test("staff in a team get 404 on every door route of an event outside their teams, and nothing changes", async () => {
  const s = await scene();
  assert.deepEqual(await everyDoorRoute(s, s.hidden, s.memberToken), ALL_404);
  const tickets = await one<{ n: number; checked: number }>(
    db,
    "SELECT count(*)::int AS n, count(*) FILTER (WHERE status = 'checked_in')::int AS checked FROM tickets WHERE event_id = $1",
    [s.hidden.event.id],
  );
  assert.deepEqual(tickets, { n: 1, checked: 0 });
  const cover = await one<{ cover_content_type: string | null }>(db, "SELECT cover_content_type FROM events WHERE id = $1", [s.hidden.event.id]);
  assert.equal(cover?.cover_content_type, null);
});

test("staff in a team use every door route on events of their team's subtree and on events with no team", async () => {
  const s = await scene();
  assert.deepEqual(await everyDoorRoute(s, s.covered, s.memberToken), ALL_OK);
  assert.deepEqual(await everyDoorRoute(s, s.teamless, s.memberToken), ALL_OK);
});

test("staff in no team and the owner use every door route on any event of the org", async () => {
  const s = await scene();
  assert.deepEqual(await everyDoorRoute(s, s.hidden, s.looseToken), ALL_OK);
  assert.deepEqual(await everyDoorRoute(s, s.hidden, s.ownerToken), ALL_OK);
});
