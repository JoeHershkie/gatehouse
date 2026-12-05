import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";
import { buildApp, loadModules } from "../../../src/app.ts";
import { issueToken } from "../../../src/shared/auth.ts";
import { buildEvent, buildOrg, buildTicketType, buildUser } from "../../../src/shared/builders.ts";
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

function post(url: string, token: string) {
  return app.inject({ method: "POST", url, payload: "{not json", headers: { "content-type": "application/json", authorization: `Bearer ${token}` } });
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
