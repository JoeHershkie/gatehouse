import { after, before, test } from "node:test";
import assert from "node:assert/strict";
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
let app: FastifyInstance;
let base: string;
const WAVE = 50;

before(async () => {
  const key = await one<{ value: string }>(db, "SELECT value FROM app_config WHERE key = 'cursor_key'");
  setCursorKey(key?.value ?? "");
  app = await buildApp({ db, config }, await loadModules());
  await app.listen({ host: "127.0.0.1", port: 0 });
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});
after(async () => {
  await app.close();
  await db.end();
});

async function statuses(url: string, method: string, token: string, file: Buffer, n: number): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  const send = async () => {
      const form = new FormData();
      form.append("file", new Blob([new Uint8Array(file)]), "upload.bin");
      let key: string;
      try {
        const res = await fetch(url, { method, headers: { authorization: `Bearer ${token}` }, body: form });
        const body = (await res.json()) as { error?: { code?: string } };
        key = `${res.status} ${body.error?.code ?? ""}`;
      } catch (err) {
        key = `network error ${String(err)} ${String((err as { cause?: unknown }).cause)}`;
      }
      counts[key] = (counts[key] ?? 0) + 1;
  };
  for (let sent = 0; sent < n; sent += WAVE) await Promise.all(Array.from({ length: Math.min(WAVE, n - sent) }, send));
  return counts;
}

test("oversized uploads over real sockets always get the 413 error body, even many at once", async () => {
  const owner = await buildUser(db);
  const org = await buildOrg(db, owner);
  const event = await buildEvent(db, org.id);
  const token = await issueToken(db, owner.id);
  const csv = Buffer.alloc(1_048_577, 0x61);
  csv.write("email,name,ticket_type\n");
  const n = 300;
  assert.deepEqual(await statuses(`${base}/api/orgs/${org.id}/events/${event.id}/attendees/import`, "POST", token, csv, n), {
    "413 payload_too_large": n,
  });
  const png = Buffer.alloc(5_242_881, 0);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png);
  assert.deepEqual(await statuses(`${base}/api/orgs/${org.id}/events/${event.id}/cover`, "PUT", token, png, 60), { "413 payload_too_large": 60 });
});
