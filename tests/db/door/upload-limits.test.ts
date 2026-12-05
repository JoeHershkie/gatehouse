import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { buildApp, loadModules } from "../../../src/app.ts";
import { issueToken } from "../../../src/shared/auth.ts";
import { buildEvent, buildOrg, buildUser } from "../../../src/shared/builders.ts";
import { loadConfig } from "../../../src/shared/config.ts";
import { one } from "../../../src/shared/db.ts";
import { setCursorKey } from "../../../src/shared/pagination.ts";
import { testPool } from "../helpers.ts";

const db = testPool();
const config = { ...loadConfig(), logLevel: "silent" };
const ID_HEADER = "x-upload-id";
const WAVE = 50;
const COMPLETED = "413 payload_too_large";
const RESET_WHILE_SENDING = "reset while the client was still sending, after a 413";

type ServerSide = { status: number | null; bodyReadBeforeReply: boolean };
const served = new Map<string, Promise<ServerSide>>();
let app: FastifyInstance;
let base: string;
let nextId = 0;

function watch(req: IncomingMessage, res: ServerResponse): void {
  const id = req.headers[ID_HEADER];
  if (typeof id !== "string") return;
  let finished: ServerSide = { status: null, bodyReadBeforeReply: false };
  res.once("finish", () => {
    finished = { status: res.statusCode, bodyReadBeforeReply: req.complete };
  });
  served.set(id, new Promise((resolve) => res.once("close", () => resolve(finished))));
}

before(async () => {
  const key = await one<{ value: string }>(db, "SELECT value FROM app_config WHERE key = 'cursor_key'");
  setCursorKey(key?.value ?? "");
  app = await buildApp({ db, config }, await loadModules());
  app.server.on("request", watch);
  await app.listen({ host: "127.0.0.1", port: 0 });
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});
after(async () => {
  await app.close();
  await db.end();
});

async function outcomes(url: string, method: string, token: string, file: Buffer, n: number): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  const send = async () => {
    const id = String(nextId++);
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(file)]), "upload.bin");
    let client: string;
    let failure: unknown = null;
    try {
      const res = await fetch(url, { method, headers: { authorization: `Bearer ${token}`, [ID_HEADER]: id }, body: form });
      const body = (await res.json()) as { error?: { code?: string } };
      client = `${res.status} ${body.error?.code ?? ""}`;
    } catch (err) {
      failure = err;
      client = `network error ${String(err)} ${String((err as { cause?: unknown }).cause)}`;
    }
    const server = served.get(id);
    assert.ok(server, `the server never saw upload ${id} (client: ${client})`);
    const side = await server;
    assert.equal(side.status, 413, `upload ${id}: the server answered ${String(side.status)} (client: ${client})`);
    if (failure !== null && !side.bodyReadBeforeReply) client = RESET_WHILE_SENDING;
    counts[client] = (counts[client] ?? 0) + 1;
  };
  for (let sent = 0; sent < n; sent += WAVE) await Promise.all(Array.from({ length: Math.min(WAVE, n - sent) }, send));
  return counts;
}

function assertEveryReplyIs413(counts: Record<string, number>, n: number): void {
  const { [COMPLETED]: completed = 0, [RESET_WHILE_SENDING]: resets = 0, ...other } = counts;
  assert.deepEqual(other, {}, "every completed reply is the 413 error body, and a client error is only a reset while still sending");
  assert.equal(completed + resets, n);
  assert.ok(completed >= n * 0.9, `only ${completed} of ${n} uploads read the 413 body; ${resets} were reset while sending`);
}

test("oversized uploads over real sockets always get the 413 error body, even many at once", async () => {
  const owner = await buildUser(db);
  const org = await buildOrg(db, owner);
  const event = await buildEvent(db, org.id);
  const token = await issueToken(db, owner.id);
  const csv = Buffer.alloc(1_048_577, 0x61);
  csv.write("email,name,ticket_type\n");
  assertEveryReplyIs413(await outcomes(`${base}/api/orgs/${org.id}/events/${event.id}/attendees/import`, "POST", token, csv, 300), 300);
  const png = Buffer.alloc(5_242_881, 0);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png);
  assertEveryReplyIs413(await outcomes(`${base}/api/orgs/${org.id}/events/${event.id}/cover`, "PUT", token, png, 60), 60);
});
