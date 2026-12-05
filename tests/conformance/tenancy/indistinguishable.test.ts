import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Reply } from "./http.ts";
import { call, phantom } from "./routes.ts";
import { ROUTES } from "./routes.ts";
import { world } from "./world.ts";

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

function shape(r: Reply): string {
  const e = (r.json as { error?: { code?: unknown; message?: unknown } } | null)?.error;
  return JSON.stringify([r.status, e?.code, typeof e?.message === "string" ? e.message.replace(UUID, "<id>") : e?.message]);
}

describe("tenancy: refusals reveal nothing", { concurrency: 2 }, () => {
  test("C-049 C-050 C-045 C-044 on every org route, another org's real ids and ids that do not exist get the same status, code and message", async () => {
    const w = await world();
    const ghost = phantom(w.a);
    for (const r of ROUTES.filter((x) => x.access === "team" || x.access === "owner")) {
      for (const p of [w.b.owner, w.stranger]) {
        const real = await call(r, p.token, w.a, w.a, w);
        const none = await call(r, p.token, ghost, ghost, w);
        assert.equal(real.status, 404, `${r.key} for another org's ids: ${real.text}`);
        assert.equal(shape(real), shape(none), `${r.key}: another org's ids answer ${real.text}, unknown ids answer ${none.text}`);
      }
      if (r.nested) {
        const real = await call(r, w.a.owner.token, w.a, w.b, w);
        const none = await call(r, w.a.owner.token, w.a, { ...ghost, org: w.a.org }, w);
        assert.equal(shape(real), shape(none), `${r.key} under the caller's own org: org B's ids answer ${real.text}, unknown ids answer ${none.text}`);
      }
    }
  });

  test("C-049 C-147 C-045 C-044 on order routes, someone else's order and an order that does not exist get the same status, code and message", async () => {
    const w = await world();
    const ghost = phantom(w.a);
    for (const r of ROUTES.filter((x) => x.access === "buyer" || x.access === "reader")) {
      for (const p of [w.b.owner, w.b.buyer, w.stranger]) {
        const real = await call(r, p.token, w.a, w.a, w);
        const none = await call(r, p.token, ghost, ghost, w);
        assert.equal(real.status, 404, `${r.key} for someone else's order: ${real.text}`);
        assert.equal(shape(real), shape(none), `${r.key}: someone else's order answers ${real.text}, an unknown one answers ${none.text}`);
      }
    }
  });
});
