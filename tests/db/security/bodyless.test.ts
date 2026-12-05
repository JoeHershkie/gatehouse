import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";
import { buildApp, loadModules } from "../../../src/app.ts";
import { issueToken } from "../../../src/shared/auth.ts";
import { addMember, buildEvent, buildOrg, buildTicketType, buildUser, buildWebhook } from "../../../src/shared/builders.ts";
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

const GHOST = "00000000-0000-4000-8000-0000000000ff";

function send(method: "POST" | "DELETE", url: string, token: string) {
  return app.inject({ method, url, payload: "{not json", headers: { "content-type": "application/json", authorization: `Bearer ${token}` } });
}

function post(url: string, token: string) {
  return send("POST", url, token);
}

async function owner() {
  const user = await buildUser(db);
  const org = await buildOrg(db, user);
  return { user, org, token: await issueToken(db, user.id) };
}

test("logout with a malformed JSON body is 400 and the token stays valid", async () => {
  const { token } = await owner();
  const res = await post("/api/auth/logout", token);
  assert.equal(res.statusCode, 400);
  assert.equal(res.json<{ error: { code: string } }>().error.code, "validation_error");
  const me = await app.inject({ method: "GET", url: "/api/me", headers: { authorization: `Bearer ${token}` } });
  assert.equal(me.statusCode, 200);
});

test("publish with a malformed JSON body is 400 and the event stays a draft; a missing event is still 404 first", async () => {
  const { org, token } = await owner();
  const event = await buildEvent(db, org.id, { status: "draft" });
  await buildTicketType(db, event.id);
  const res = await post(`/api/orgs/${org.id}/events/${event.id}/publish`, token);
  assert.equal(res.statusCode, 400);
  const row = await one<{ status: string }>(db, "SELECT status FROM events WHERE id = $1", [event.id]);
  assert.equal(row?.status, "draft");
  assert.equal((await post(`/api/orgs/${org.id}/events/${GHOST}/publish`, token)).statusCode, 404);
});

test("event cancel with a malformed JSON body is 400 and the event is not cancelled; a missing event is still 404 first", async () => {
  const { org, token } = await owner();
  const event = await buildEvent(db, org.id);
  const res = await post(`/api/orgs/${org.id}/events/${event.id}/cancel`, token);
  assert.equal(res.statusCode, 400);
  const row = await one<{ status: string }>(db, "SELECT status FROM events WHERE id = $1", [event.id]);
  assert.notEqual(row?.status, "cancelled");
  assert.equal((await post(`/api/orgs/${org.id}/events/${GHOST}/cancel`, token)).statusCode, 404);
});

test("order cancel with a malformed JSON body on a missing order is still 404 first", async () => {
  const { token } = await owner();
  assert.equal((await post(`/api/orders/${GHOST}/cancel`, token)).statusCode, 404);
});

test("member removal with a malformed JSON body is 400 and the member stays; a non-member is still 404 first", async () => {
  const { org, token } = await owner();
  const staff = await buildUser(db);
  await addMember(db, org.id, staff.id, "staff");
  assert.equal((await send("DELETE", `/api/orgs/${org.id}/members/${staff.id}`, token)).statusCode, 400);
  assert.ok(await one(db, "SELECT 1 FROM memberships WHERE org_id = $1 AND user_id = $2", [org.id, staff.id]));
  assert.equal((await send("DELETE", `/api/orgs/${org.id}/members/${GHOST}`, token)).statusCode, 404);
});

test("webhook delete with a malformed JSON body is 400 and the webhook stays; a missing webhook is still 404 first", async () => {
  const { org, token } = await owner();
  const hook = await buildWebhook(db, org.id);
  assert.equal((await send("DELETE", `/api/orgs/${org.id}/webhooks/${hook.id}`, token)).statusCode, 400);
  assert.ok(await one(db, "SELECT 1 FROM webhooks WHERE id = $1", [hook.id]));
  assert.equal((await send("DELETE", `/api/orgs/${org.id}/webhooks/${GHOST}`, token)).statusCode, 404);
});

test("waitlist join and leave with a malformed JSON body are 400 and change nothing; a missing ticket type or entry is still 404 first", async () => {
  const { org, user, token } = await owner();
  const event = await buildEvent(db, org.id);
  const tt = await buildTicketType(db, event.id, { quantity: 1 });
  await db.query("UPDATE ticket_types SET issued = 1 WHERE id = $1", [tt.id]);
  const url = `/api/events/${event.id}/ticket-types/${tt.id}/waitlist`;
  assert.equal((await send("POST", url, token)).statusCode, 400);
  assert.equal(await one(db, "SELECT 1 FROM waitlist_entries WHERE ticket_type_id = $1", [tt.id]), undefined);
  assert.equal((await send("POST", `/api/events/${event.id}/ticket-types/${GHOST}/waitlist`, token)).statusCode, 404);
  assert.equal((await send("DELETE", url, token)).statusCode, 404);
  await db.query("INSERT INTO waitlist_entries (ticket_type_id, user_id) VALUES ($1, $2)", [tt.id, user.id]);
  assert.equal((await send("DELETE", url, token)).statusCode, 400);
  assert.ok(await one(db, "SELECT 1 FROM waitlist_entries WHERE ticket_type_id = $1 AND user_id = $2", [tt.id, user.id]));
});
