import { test } from "node:test";
import assert from "node:assert/strict";
import { loadModules } from "../../../src/app.ts";

const MULTIPART = new Set(["PUT /api/orgs/:orgId/events/:eventId/cover", "POST /api/orgs/:orgId/events/:eventId/attendees/import"]);

test("every POST, PUT, PATCH or DELETE route with no body schema rejects a malformed JSON body through noBody", async () => {
  const missing: string[] = [];
  for (const mod of await loadModules()) {
    for (const r of mod.routes) {
      const id = `${r.method} ${r.url}`;
      if (r.method === "GET" || MULTIPART.has(id)) continue;
      const schema = r.schema as { body?: unknown } | undefined;
      if (schema?.body) continue;
      if (!r.handler.toString().includes("noBody(")) missing.push(id);
    }
  }
  assert.deepEqual(missing, [], `call noBody(req.body) after the access checks in: ${missing.join(", ")}`);
});
