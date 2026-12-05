import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { LightMyRequestResponse } from "fastify";
import { many, type Pool } from "../../../src/shared/db.ts";
import { addMember, call, createOrg, errorCode, register, startHarness, type Account, type Harness } from "./harness.ts";

const ROLE_READ = "SELECT role FROM memberships WHERE org_id = $1 AND user_id = $2";

interface Gate {
  armed: { orgId: string; userId: string } | null;
  reached: () => void;
  release: Promise<void>;
}

const gate: Gate = { armed: null, reached: () => undefined, release: Promise.resolve() };

function holdRoleRead(db: Pool): Pool {
  return new Proxy(db, {
    get(target, prop, receiver) {
      if (prop !== "query") return Reflect.get(target, prop, receiver) as unknown;
      return async (sql: unknown, params?: unknown[]) => {
        const armed = gate.armed;
        if (armed && sql === ROLE_READ && params?.[0] === armed.orgId && params[1] === armed.userId) {
          gate.armed = null;
          gate.reached();
          await gate.release;
        }
        return target.query(sql as string, params);
      };
    },
  });
}

async function lateRequest(orgId: string, callerId: string, send: () => Promise<LightMyRequestResponse>, meanwhile: () => Promise<void>): Promise<LightMyRequestResponse> {
  let release = (): void => undefined;
  const reached = new Promise<void>((resolve) => {
    gate.reached = resolve;
  });
  gate.release = new Promise<void>((resolve) => {
    release = resolve;
  });
  gate.armed = { orgId, userId: callerId };
  const pending = send();
  await reached;
  await meanwhile();
  release();
  return pending;
}

let h: Harness;
before(async () => {
  h = await startHarness(holdRoleRead);
});
after(async () => {
  await h.close();
});

async function ownerIds(orgId: string): Promise<string[]> {
  const rows = await many<{ user_id: string }>(h.db, "SELECT user_id FROM memberships WHERE org_id = $1 AND role = 'owner'", [orgId]);
  return rows.map((r) => r.user_id);
}

async function twoOwners(): Promise<{ a: Account; b: Account; org: string }> {
  const a = await register(h.app);
  const b = await register(h.app);
  const org = await createOrg(h.app, a);
  await addMember(h.app, org, a, b, "owner");
  return { a, b, org };
}

test("an owner's demotion that arrived before the other owner demoted them is 409 last_owner, not 403", async () => {
  const { a, b, org } = await twoOwners();
  const late = await lateRequest(
    org,
    b.id,
    () => call(h.app, "PATCH", `/api/orgs/${org}/members/${a.id}`, { token: b.token, body: { role: "staff" } }),
    async () => {
      assert.equal((await call(h.app, "PATCH", `/api/orgs/${org}/members/${b.id}`, { token: a.token, body: { role: "staff" } })).statusCode, 200);
    },
  );
  assert.equal(late.statusCode, 409);
  assert.equal(errorCode(late), "last_owner");
  assert.deepEqual(await ownerIds(org), [a.id]);
});

test("an owner's removal that arrived before the other owner removed them is 409 last_owner, not 404", async () => {
  const { a, b, org } = await twoOwners();
  const late = await lateRequest(
    org,
    b.id,
    () => call(h.app, "DELETE", `/api/orgs/${org}/members/${a.id}`, { token: b.token }),
    async () => {
      assert.equal((await call(h.app, "DELETE", `/api/orgs/${org}/members/${b.id}`, { token: a.token })).statusCode, 204);
    },
  );
  assert.equal(late.statusCode, 409);
  assert.equal(errorCode(late), "last_owner");
  assert.deepEqual(await ownerIds(org), [a.id]);
});

test("a former owner never changes anything: with other owners left, the late request is 403 and nothing moves", async () => {
  const { a, b, org } = await twoOwners();
  const c = await register(h.app);
  await addMember(h.app, org, a, c, "owner");
  const late = await lateRequest(
    org,
    b.id,
    () => call(h.app, "PATCH", `/api/orgs/${org}/members/${c.id}`, { token: b.token, body: { role: "staff" } }),
    async () => {
      assert.equal((await call(h.app, "PATCH", `/api/orgs/${org}/members/${b.id}`, { token: a.token, body: { role: "staff" } })).statusCode, 200);
    },
  );
  assert.equal(late.statusCode, 403);
  assert.equal(errorCode(late), "forbidden");
  assert.deepEqual((await ownerIds(org)).sort(), [a.id, c.id].sort());
});

test("a request that arrives after the demotion committed is judged on the role the caller holds now", async () => {
  const { a, b, org } = await twoOwners();
  assert.equal((await call(h.app, "PATCH", `/api/orgs/${org}/members/${b.id}`, { token: a.token, body: { role: "staff" } })).statusCode, 200);
  const after = await call(h.app, "PATCH", `/api/orgs/${org}/members/${a.id}`, { token: b.token, body: { role: "staff" } });
  assert.equal(after.statusCode, 403);
  assert.equal(errorCode(after), "forbidden");
  const removed = await twoOwners();
  assert.equal((await call(h.app, "DELETE", `/api/orgs/${removed.org}/members/${removed.b.id}`, { token: removed.a.token })).statusCode, 204);
  const gone = await call(h.app, "DELETE", `/api/orgs/${removed.org}/members/${removed.a.id}`, { token: removed.b.token });
  assert.equal(gone.statusCode, 404);
});
