import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectOk, listAll } from "../lib/http.ts";
import type { Res } from "../lib/http.ts";
import { addMember, createOrg, email, register, PASSWORD } from "../lib/fixtures.ts";
import type { Account, Member, Org } from "../lib/fixtures.ts";

const ROUNDS = 10;

async function twoOwners(): Promise<{ a: Account; b: Account; org: Org }> {
  const [a, b] = await Promise.all([register(), register()]);
  const org = await createOrg(a.token);
  await addMember(a.token, org.id, b.email, "owner");
  return { a, b, org };
}

async function owners(token: string, orgId: string): Promise<string[]> {
  const list = await listAll<Member>(`/api/orgs/${orgId}/members`, token);
  return list.filter((m) => m.role === "owner").map((m) => m.user.id);
}

function loser(res: Res<unknown>): boolean {
  return (res.status === 409 && res.err?.code === "last_owner") || (res.status === 403 && res.err?.code === "forbidden");
}

describe("members under concurrency", () => {
  test("C-207 C-204 two owners demoting each other at the same moment leave exactly one owner", async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const { a, b, org } = await twoOwners();
      const [ra, rb] = await Promise.all([
        api("PATCH", `/api/orgs/${org.id}/members/${b.user.id}`, { token: a.token, body: { role: "staff" } }),
        api("PATCH", `/api/orgs/${org.id}/members/${a.user.id}`, { token: b.token, body: { role: "staff" } }),
      ]);
      const ok = [ra, rb].filter((r) => r.status === 200);
      assert.equal(ok.length, 1, `round ${i}: expected exactly one 200, got ${ra.status} ${ra.text} / ${rb.status} ${rb.text}`);
      const other = ra.status === 200 ? rb : ra;
      assert.ok(other.status === 409 && other.err?.code === "last_owner", `round ${i}: the losing request must be 409 last_owner, got ${other.status} ${other.text}`);
      const survivor = ra.status === 200 ? a : b;
      assert.equal((await owners(survivor.token, org.id)).length, 1, `round ${i}: org must keep exactly one owner`);
    }
  });

  test("C-207 C-205 two owners removing each other at the same moment leave exactly one owner", async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const { a, b, org } = await twoOwners();
      const [ra, rb] = await Promise.all([
        api("DELETE", `/api/orgs/${org.id}/members/${b.user.id}`, { token: a.token }),
        api("DELETE", `/api/orgs/${org.id}/members/${a.user.id}`, { token: b.token }),
      ]);
      const ok = [ra, rb].filter((r) => r.status === 204);
      assert.equal(ok.length, 1, `round ${i}: expected exactly one 204, got ${ra.status} ${ra.text} / ${rb.status} ${rb.text}`);
      const other = ra.status === 204 ? rb : ra;
      assert.ok(
        loser(other) || (other.status === 404 && other.err?.code === "not_found"),
        `round ${i}: the losing request must be refused, got ${other.status} ${other.text}`,
      );
      const survivor = ra.status === 204 ? a : b;
      assert.equal((await owners(survivor.token, org.id)).length, 1, `round ${i}: org must keep exactly one owner`);
    }
  });

  test("C-207 C-206 every owner demoting themselves at once leaves at least one owner", async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const accounts = await Promise.all([register(), register(), register()]);
      const [first] = accounts;
      if (!first) throw new Error("no accounts");
      const org = await createOrg(first.token);
      for (const acc of accounts.slice(1)) await addMember(first.token, org.id, acc.email, "owner");
      const results = await Promise.all(
        accounts.map((acc) => api("PATCH", `/api/orgs/${org.id}/members/${acc.user.id}`, { token: acc.token, body: { role: "staff" } })),
      );
      for (const r of results) assert.ok(r.status === 200 || loser(r), `round ${i}: unexpected ${r.status} ${r.text}`);
      assert.ok(results.some((r) => r.status === 409 && r.err?.code === "last_owner"), `round ${i}: one demotion must be refused with last_owner`);
      const remaining = results.map((r, j) => (r.status === 200 ? null : accounts[j])).find(Boolean);
      assert.ok(remaining, `round ${i}: nobody kept the owner role`);
      assert.equal((await owners(remaining.token, org.id)).length, 1, `round ${i}: org must keep exactly one owner`);
    }
  });

  test("C-101 C-181 concurrent registrations with the same email create exactly one user", async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const e = email("race");
      const results = await Promise.all(
        Array.from({ length: 8 }, (_, j) => api("POST", "/api/auth/register", { body: { email: j % 2 ? e.toUpperCase() : e, password: PASSWORD, name: `Racer ${j}` } })),
      );
      const created = results.filter((r) => r.status === 201);
      assert.equal(created.length, 1, `round ${i}: expected one 201, got ${results.map((r) => r.status).join(",")}`);
      for (const r of results.filter((x) => x.status !== 201)) {
        assert.equal(r.status, 409, `round ${i}: ${r.text}`);
        assert.equal(r.err?.code, "email_taken");
      }
      expectOk(await api("POST", "/api/auth/login", { body: { email: e, password: PASSWORD } }));
    }
  });

  test("C-198 C-199 concurrent org creation with the same slug creates exactly one org", async () => {
    const accounts = await Promise.all(Array.from({ length: 6 }, () => register()));
    for (let i = 0; i < ROUNDS; i++) {
      const s = `race-${Date.now().toString(36)}-${i}-${Math.random().toString(36).slice(2, 8)}`;
      const results = await Promise.all(accounts.map((acc) => api("POST", "/api/orgs", { token: acc.token, body: { name: "Race", slug: s } })));
      assert.equal(results.filter((r) => r.status === 201).length, 1, `round ${i}: ${results.map((r) => r.status).join(",")}`);
      for (const r of results.filter((x) => x.status !== 201)) assert.equal(r.err?.code, "slug_taken", r.text);
    }
  });
});
