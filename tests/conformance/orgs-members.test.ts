import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError, expectOk, expectStatus, listAll } from "./lib/http.ts";
import type { Page } from "./lib/http.ts";
import { addMember, createEvent, createOrg, register, slug, uid } from "./lib/fixtures.ts";
import type { Account, Member, Org } from "./lib/fixtures.ts";

const GHOST = "00000000-0000-4000-8000-000000000000";

function orgReq(token: string | undefined, body: unknown) {
  return api<{ org: Org }>("POST", "/api/orgs", { token, body });
}

async function team(): Promise<{ owner: Account; staff: Account; outsider: Account; org: Org }> {
  const [owner, staff, outsider] = await Promise.all([register(), register(), register()]);
  const org = await createOrg(owner.token);
  await addMember(owner.token, org.id, staff.email, "staff");
  return { owner, staff, outsider, org };
}

async function members(token: string, orgId: string): Promise<Member[]> {
  return listAll<Member>(`/api/orgs/${orgId}/members`, token);
}

function roleOf(list: Member[], userId: string): string | undefined {
  return list.find((m) => m.user.id === userId)?.role;
}

function assertNoSecrets(u: unknown, where: string): void {
  assert.ok(u && typeof u === "object", `${where}: user object missing`);
  for (const k of Object.keys(u)) assert.ok(!/pass|hash|token|secret|salt/i.test(k), `${where}: user object has field ${k}`);
}

describe("create org", () => {
  test("C-159 C-103 POST /api/orgs returns 201 {org} with id, name and slug", async () => {
    const a = await register();
    const s = slug();
    const body = expectOk(await orgReq(a.token, { name: "Acme Events", slug: s }), 201);
    assert.equal(typeof body.org.id, "string");
    assert.ok(body.org.id.length > 0);
    assert.equal(body.org.name, "Acme Events");
    assert.equal(body.org.slug, s);
  });

  test("C-161 the creator becomes owner", async () => {
    const a = await register();
    const org = await createOrg(a.token);
    const list = await members(a.token, org.id);
    assert.equal(list.length, 1);
    assert.equal(list[0]?.user.id, a.user.id);
    assert.equal(list[0]?.role, "owner");
    const mine = await listAll<Org>("/api/orgs", a.token);
    assert.equal(mine.find((o) => o.id === org.id)?.role, "owner");
  });

  test("C-162 creating an org without a valid token is 401", async () => {
    expectError(await orgReq(undefined, { name: "x", slug: slug() }), 401, "unauthenticated");
    expectError(await orgReq("bad-token", { name: "x", slug: slug() }), 401, "unauthenticated");
  });

  test("C-160 a missing, null or wrongly typed name or slug is 400", async () => {
    const a = await register();
    const bad: unknown[] = [
      { slug: slug() },
      { name: "x" },
      { name: null, slug: slug() },
      { name: "x", slug: null },
      { name: 5, slug: slug() },
      { name: "x", slug: 12345 },
      { name: ["x"], slug: slug() },
      {},
    ];
    for (const body of bad) expectError(await orgReq(a.token, body), 400, "validation_error");
  });

  test("C-196 slugs of lowercase letters, digits and hyphens are accepted", async () => {
    const a = await register();
    for (const s of [`abc-${uid()}`, `${uid()}`, `a-b-c-${uid()}-9`]) expectStatus(await orgReq(a.token, { name: "ok", slug: s }), 201);
  });

  test("C-196 slugs with uppercase, underscore, space or other characters are 400", async () => {
    const a = await register();
    const u = uid();
    for (const s of [`Abc-${u}`, `ABC${u}`, `abc_${u}`, `abc ${u}`, `abc.${u}`, `abc/${u}`, `äbc-${u}`, `abc-${u}!`, `abc%${u}`]) {
      expectError(await orgReq(a.token, { name: "bad", slug: s }), 400, "validation_error");
    }
  });

  test("C-197 slug length boundaries: 2 is 400, 3 and 40 are accepted, 41 is 400", async () => {
    const a = await register();
    const base = uid() + uid() + uid() + uid();
    expectError(await orgReq(a.token, { name: "s2", slug: base.slice(0, 2) }), 400, "validation_error");
    expectError(await orgReq(a.token, { name: "s0", slug: "" }), 400, "validation_error");
    expectStatus(await orgReq(a.token, { name: "s40", slug: base.slice(0, 40) }), 201);
    expectError(await orgReq(a.token, { name: "s41", slug: `${base.slice(0, 40)}a` }), 400, "validation_error");
    expectError(await orgReq(a.token, { name: "s1000", slug: "a".repeat(1000) }), 400, "validation_error");
  });

  test("C-197 a 3-character slug is accepted", async () => {
    const a = await register();
    const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
    let created = false;
    for (let i = 0; i < 40 && !created; i++) {
      const s = Array.from({ length: 3 }, () => chars[Math.floor(Math.random() * chars.length)]).join("");
      const res = await orgReq(a.token, { name: "s3", slug: s });
      if (res.status === 409) continue;
      expectStatus(res, 201);
      created = true;
    }
    assert.ok(created, "every random 3-character slug tried was taken");
  });

  test("C-104 C-198 C-199 C-066 a duplicate slug returns 409 slug_taken", async () => {
    const a = await register();
    const b = await register();
    const s = slug();
    expectStatus(await orgReq(a.token, { name: "first", slug: s }), 201);
    expectError(await orgReq(a.token, { name: "second", slug: s }), 409, "slug_taken");
    expectError(await orgReq(b.token, { name: "other user", slug: s }), 409, "slug_taken");
  });

  test("C-096 the same user can create several orgs", async () => {
    const a = await register();
    const o1 = await createOrg(a.token);
    const o2 = await createOrg(a.token);
    assert.notEqual(o1.id, o2.id);
  });
});

describe("list and read orgs", () => {
  test("C-163 C-164 GET /api/orgs lists only the orgs the caller belongs to", async () => {
    const a = await register();
    const b = await register();
    const mine = await createOrg(a.token);
    const theirs = await createOrg(b.token);
    const page = expectOk(await api<Page<Org>>("GET", "/api/orgs", { token: a.token }));
    assert.ok(Array.isArray(page.items));
    assert.ok(page.next_cursor === null || typeof page.next_cursor === "string");
    const ids = page.items.map((o) => o.id);
    assert.ok(ids.includes(mine.id));
    assert.ok(!ids.includes(theirs.id), "another user's org is listed");
  });

  test("C-163 a new user has an empty org list", async () => {
    const a = await register();
    const page = expectOk(await api<Page<Org>>("GET", "/api/orgs", { token: a.token }));
    assert.deepEqual(page.items, []);
    assert.equal(page.next_cursor, null);
  });

  test("C-165 each listed org carries the caller's role", async () => {
    const a = await register();
    const b = await register();
    const own = await createOrg(a.token);
    const other = await createOrg(b.token);
    await addMember(b.token, other.id, a.email, "staff");
    const list = await listAll<Org>("/api/orgs", a.token);
    assert.equal(list.find((o) => o.id === own.id)?.role, "owner");
    assert.equal(list.find((o) => o.id === other.id)?.role, "staff");
    const theirs = await listAll<Org>("/api/orgs", b.token);
    assert.equal(theirs.find((o) => o.id === other.id)?.role, "owner");
    assert.equal(theirs.find((o) => o.id === own.id), undefined);
  });

  test("C-166 GET /api/orgs without a valid token is 401", async () => {
    expectError(await api("GET", "/api/orgs"), 401, "unauthenticated");
    expectError(await api("GET", "/api/orgs", { token: "x" }), 401, "unauthenticated");
  });

  test("C-167 C-103 a member reads the org with 200 {org}", async () => {
    const t = await team();
    for (const who of [t.owner, t.staff]) {
      const body = expectOk(await api<{ org: Org }>("GET", `/api/orgs/${t.org.id}`, { token: who.token }));
      assert.equal(body.org.id, t.org.id);
      assert.equal(body.org.name, t.org.name);
      assert.equal(body.org.slug, t.org.slug);
    }
  });

  test("C-168 a non-member reading the org gets 404, no token gets 401", async () => {
    const t = await team();
    expectError(await api("GET", `/api/orgs/${t.org.id}`, { token: t.outsider.token }), 404, "not_found");
    expectError(await api("GET", `/api/orgs/${t.org.id}`), 401, "unauthenticated");
    expectError(await api("GET", `/api/orgs/${GHOST}`, { token: t.owner.token }), 404, "not_found");
  });
});

describe("view permissions", () => {
  test("C-116 an owner views the org, its events including drafts, and its orders", async () => {
    const t = await team();
    const draft = await createEvent(t.owner.token, t.org.id);
    expectOk(await api("GET", `/api/orgs/${t.org.id}`, { token: t.owner.token }));
    const events = expectOk(await api<Page<{ id: string; status: string }>>("GET", `/api/orgs/${t.org.id}/events`, { token: t.owner.token }));
    assert.ok(events.items.some((e) => e.id === draft.id && e.status === "draft"));
    expectOk(await api("GET", `/api/orgs/${t.org.id}/events/${draft.id}`, { token: t.owner.token }));
    expectOk(await api("GET", `/api/orgs/${t.org.id}/orders`, { token: t.owner.token }));
  });

  test("C-668 staff view the org, its events including drafts, and its orders", async () => {
    const t = await team();
    const draft = await createEvent(t.owner.token, t.org.id);
    expectOk(await api("GET", `/api/orgs/${t.org.id}`, { token: t.staff.token }));
    const events = expectOk(await api<Page<{ id: string; status: string }>>("GET", `/api/orgs/${t.org.id}/events`, { token: t.staff.token }));
    assert.ok(events.items.some((e) => e.id === draft.id && e.status === "draft"));
    expectOk(await api("GET", `/api/orgs/${t.org.id}/events/${draft.id}`, { token: t.staff.token }));
    expectOk(await api("GET", `/api/orgs/${t.org.id}/orders`, { token: t.staff.token }));
  });

  test("C-118 an attendee gets 404 for the org, its events and its orders", async () => {
    const t = await team();
    const draft = await createEvent(t.owner.token, t.org.id);
    expectError(await api("GET", `/api/orgs/${t.org.id}`, { token: t.outsider.token }), 404, "not_found");
    expectError(await api("GET", `/api/orgs/${t.org.id}/events`, { token: t.outsider.token }), 404, "not_found");
    expectError(await api("GET", `/api/orgs/${t.org.id}/events/${draft.id}`, { token: t.outsider.token }), 404, "not_found");
    expectError(await api("GET", `/api/orgs/${t.org.id}/orders`, { token: t.outsider.token }), 404, "not_found");
    expectError(await api("GET", `/api/orgs/${t.org.id}/members`, { token: t.outsider.token }), 404, "not_found");
  });
});

describe("members", () => {
  test("C-169 C-105 a member lists members as a paginated list of {user, role}", async () => {
    const t = await team();
    for (const who of [t.owner, t.staff]) {
      const page = expectOk(await api<Page<Member>>("GET", `/api/orgs/${t.org.id}/members`, { token: who.token }));
      assert.ok(Array.isArray(page.items));
      assert.ok(page.next_cursor === null || typeof page.next_cursor === "string");
      assert.equal(page.items.length, 2);
      assert.equal(roleOf(page.items, t.owner.user.id), "owner");
      assert.equal(roleOf(page.items, t.staff.user.id), "staff");
      for (const m of page.items) {
        assert.equal(typeof m.user.id, "string");
        assert.equal(typeof m.user.email, "string");
        assert.equal(typeof m.user.name, "string");
      }
    }
  });

  test("C-170 a non-member listing members gets 404, no token gets 401", async () => {
    const t = await team();
    expectError(await api("GET", `/api/orgs/${t.org.id}/members`, { token: t.outsider.token }), 404, "not_found");
    expectError(await api("GET", `/api/orgs/${t.org.id}/members`), 401, "unauthenticated");
  });

  test("C-208 C-209 member list users carry no password hash or token", async () => {
    const t = await team();
    const list = await members(t.owner.token, t.org.id);
    const text = JSON.stringify(list);
    for (const a of [t.owner, t.staff]) {
      assert.ok(!text.includes(a.token), "a token appears in the member list");
      assert.ok(!text.includes(a.password), "a password appears in the member list");
    }
    for (const m of list) assertNoSecrets(m.user, "member list");
  });

  test("C-171 C-172 an owner adds a member by email with 201 {user, role}", async () => {
    const t = await team();
    const n = await register();
    const res = await api<Member>("POST", `/api/orgs/${t.org.id}/members`, { token: t.owner.token, body: { email: n.email, role: "staff" } });
    const body = expectOk(res, 201);
    assert.equal(body.user.id, n.user.id);
    assert.equal(body.role, "staff");
    assertNoSecrets(body.user, "add member");
    const n2 = await register();
    const body2 = expectOk(await api<Member>("POST", `/api/orgs/${t.org.id}/members`, { token: t.owner.token, body: { email: n2.email, role: "owner" } }), 201);
    assert.equal(body2.role, "owner");
    const list = await members(t.owner.token, t.org.id);
    assert.equal(roleOf(list, n.user.id), "staff");
    assert.equal(roleOf(list, n2.user.id), "owner");
  });

  test("C-172 adding a member with a missing, null, wrongly typed or unknown role or email is 400", async () => {
    const t = await team();
    const n = await register();
    const bad: unknown[] = [
      { email: n.email },
      { role: "staff" },
      { email: n.email, role: null },
      { email: null, role: "staff" },
      { email: n.email, role: "admin" },
      { email: n.email, role: "Owner" },
      { email: n.email, role: "attendee" },
      { email: n.email, role: 1 },
      { email: 7, role: "staff" },
      {},
    ];
    for (const body of bad) expectError(await api("POST", `/api/orgs/${t.org.id}/members`, { token: t.owner.token, body }), 400, "validation_error");
  });

  test("C-182 adding a member finds the user by email whatever its case", async () => {
    const t = await team();
    const n = await register({ email: `member-${uid()}@example.com` });
    const body = expectOk(
      await api<Member>("POST", `/api/orgs/${t.org.id}/members`, { token: t.owner.token, body: { email: n.email.toUpperCase(), role: "staff" } }),
      201,
    );
    assert.equal(body.user.id, n.user.id);
  });

  test("C-200 adding an email with no user returns 404", async () => {
    const t = await team();
    expectError(
      await api("POST", `/api/orgs/${t.org.id}/members`, { token: t.owner.token, body: { email: `nobody-${uid()}@example.com`, role: "staff" } }),
      404,
      "not_found",
    );
  });

  test("C-201 C-067 adding an existing member returns 409 already_member whatever the role", async () => {
    const t = await team();
    for (const role of ["staff", "owner"]) {
      expectError(await api("POST", `/api/orgs/${t.org.id}/members`, { token: t.owner.token, body: { email: t.staff.email, role } }), 409, "already_member");
      expectError(await api("POST", `/api/orgs/${t.org.id}/members`, { token: t.owner.token, body: { email: t.owner.email, role } }), 409, "already_member");
    }
    expectError(
      await api("POST", `/api/orgs/${t.org.id}/members`, { token: t.owner.token, body: { email: t.staff.email.toUpperCase(), role: "staff" } }),
      409,
      "already_member",
    );
    assert.equal(roleOf(await members(t.owner.token, t.org.id), t.staff.user.id), "staff");
  });

  test("C-173 C-672 staff adding a member gets 403, a non-member gets 404", async () => {
    const t = await team();
    const n = await register();
    expectError(await api("POST", `/api/orgs/${t.org.id}/members`, { token: t.staff.token, body: { email: n.email, role: "staff" } }), 403, "forbidden");
    expectError(await api("POST", `/api/orgs/${t.org.id}/members`, { token: t.outsider.token, body: { email: n.email, role: "staff" } }), 404, "not_found");
    expectError(await api("POST", `/api/orgs/${t.org.id}/members`, { body: { email: n.email, role: "staff" } }), 401, "unauthenticated");
    assert.equal(roleOf(await members(t.owner.token, t.org.id), n.user.id), undefined);
  });

  test("C-174 an owner changes a member's role with 200 {user, role}", async () => {
    const t = await team();
    const body = expectOk(await api<Member>("PATCH", `/api/orgs/${t.org.id}/members/${t.staff.user.id}`, { token: t.owner.token, body: { role: "owner" } }));
    assert.equal(body.user.id, t.staff.user.id);
    assert.equal(body.role, "owner");
    assert.equal(roleOf(await members(t.owner.token, t.org.id), t.staff.user.id), "owner");
    const back = expectOk(await api<Member>("PATCH", `/api/orgs/${t.org.id}/members/${t.staff.user.id}`, { token: t.owner.token, body: { role: "staff" } }));
    assert.equal(back.role, "staff");
    assert.equal(roleOf(await members(t.staff.token, t.org.id), t.staff.user.id), "staff");
  });

  test("C-174 setting the same role again returns 200 and keeps it", async () => {
    const t = await team();
    const body = expectOk(await api<Member>("PATCH", `/api/orgs/${t.org.id}/members/${t.staff.user.id}`, { token: t.owner.token, body: { role: "staff" } }));
    assert.equal(body.role, "staff");
  });

  test("C-174 a missing, null or unknown role on PATCH is 400", async () => {
    const t = await team();
    for (const body of [{}, { role: null }, { role: "admin" }, { role: 3 }, { role: "" }]) {
      expectError(await api("PATCH", `/api/orgs/${t.org.id}/members/${t.staff.user.id}`, { token: t.owner.token, body }), 400, "validation_error");
    }
  });

  test("C-175 staff changing a role gets 403, a non-member gets 404", async () => {
    const t = await team();
    expectError(await api("PATCH", `/api/orgs/${t.org.id}/members/${t.owner.user.id}`, { token: t.staff.token, body: { role: "staff" } }), 403, "forbidden");
    expectError(await api("PATCH", `/api/orgs/${t.org.id}/members/${t.staff.user.id}`, { token: t.staff.token, body: { role: "owner" } }), 403, "forbidden");
    expectError(await api("PATCH", `/api/orgs/${t.org.id}/members/${t.staff.user.id}`, { token: t.outsider.token, body: { role: "owner" } }), 404, "not_found");
    expectError(await api("PATCH", `/api/orgs/${t.org.id}/members/${t.staff.user.id}`, { body: { role: "owner" } }), 401, "unauthenticated");
    assert.equal(roleOf(await members(t.owner.token, t.org.id), t.staff.user.id), "staff");
  });

  test("C-053 C-175 staff sending an invalid role on PATCH gets 403 before 400", async () => {
    const t = await team();
    expectError(await api("PATCH", `/api/orgs/${t.org.id}/members/${t.owner.user.id}`, { token: t.staff.token, body: { role: "emperor" } }), 403, "forbidden");
  });

  test("C-202 PATCH for a user who is not a member returns 404", async () => {
    const t = await team();
    expectError(await api("PATCH", `/api/orgs/${t.org.id}/members/${t.outsider.user.id}`, { token: t.owner.token, body: { role: "staff" } }), 404, "not_found");
    expectError(await api("PATCH", `/api/orgs/${t.org.id}/members/${GHOST}`, { token: t.owner.token, body: { role: "staff" } }), 404, "not_found");
  });

  test("C-176 an owner removes a member with 204, and the member loses access", async () => {
    const t = await team();
    const res = await api("DELETE", `/api/orgs/${t.org.id}/members/${t.staff.user.id}`, { token: t.owner.token });
    expectStatus(res, 204);
    assert.equal(res.text, "");
    assert.equal(roleOf(await members(t.owner.token, t.org.id), t.staff.user.id), undefined);
    expectError(await api("GET", `/api/orgs/${t.org.id}`, { token: t.staff.token }), 404, "not_found");
    const list = await listAll<Org>("/api/orgs", t.staff.token);
    assert.equal(list.find((o) => o.id === t.org.id), undefined);
  });

  test("C-176 a removed member can be added again", async () => {
    const t = await team();
    expectStatus(await api("DELETE", `/api/orgs/${t.org.id}/members/${t.staff.user.id}`, { token: t.owner.token }), 204);
    const back = await addMember(t.owner.token, t.org.id, t.staff.email, "owner");
    assert.equal(back.role, "owner");
  });

  test("C-177 C-672 staff removing a member gets 403, a non-member gets 404", async () => {
    const t = await team();
    expectError(await api("DELETE", `/api/orgs/${t.org.id}/members/${t.owner.user.id}`, { token: t.staff.token }), 403, "forbidden");
    expectError(await api("DELETE", `/api/orgs/${t.org.id}/members/${t.staff.user.id}`, { token: t.staff.token }), 403, "forbidden");
    expectError(await api("DELETE", `/api/orgs/${t.org.id}/members/${t.staff.user.id}`, { token: t.outsider.token }), 404, "not_found");
    expectError(await api("DELETE", `/api/orgs/${t.org.id}/members/${t.staff.user.id}`), 401, "unauthenticated");
    assert.equal(roleOf(await members(t.owner.token, t.org.id), t.staff.user.id), "staff");
  });

  test("C-203 DELETE for a user who is not a member returns 404", async () => {
    const t = await team();
    expectError(await api("DELETE", `/api/orgs/${t.org.id}/members/${t.outsider.user.id}`, { token: t.owner.token }), 404, "not_found");
    expectError(await api("DELETE", `/api/orgs/${t.org.id}/members/${GHOST}`, { token: t.owner.token }), 404, "not_found");
    expectStatus(await api("DELETE", `/api/orgs/${t.org.id}/members/${t.staff.user.id}`, { token: t.owner.token }), 204);
    expectError(await api("DELETE", `/api/orgs/${t.org.id}/members/${t.staff.user.id}`, { token: t.owner.token }), 404, "not_found");
  });

  test("C-131 an owner manages members and webhooks", async () => {
    const t = await team();
    const n = await register();
    await addMember(t.owner.token, t.org.id, n.email, "staff");
    expectOk(await api("PATCH", `/api/orgs/${t.org.id}/members/${n.user.id}`, { token: t.owner.token, body: { role: "owner" } }));
    expectStatus(await api("DELETE", `/api/orgs/${t.org.id}/members/${n.user.id}`, { token: t.owner.token }), 204);
    expectOk(await api("GET", `/api/orgs/${t.org.id}/webhooks`, { token: t.owner.token }));
  });

  test("C-672 staff managing webhooks get 403", async () => {
    const t = await team();
    expectError(await api("GET", `/api/orgs/${t.org.id}/webhooks`, { token: t.staff.token }), 403, "forbidden");
    expectError(
      await api("POST", `/api/orgs/${t.org.id}/webhooks`, { token: t.staff.token, body: { url: "https://example.com/hook", events: ["order.paid"] } }),
      403,
      "forbidden",
    );
    expectError(await api("DELETE", `/api/orgs/${t.org.id}/webhooks/${GHOST}`, { token: t.staff.token }), 404, "not_found");
  });

  test("C-133 an attendee managing members or webhooks gets 404", async () => {
    const t = await team();
    const n = await register();
    expectError(await api("POST", `/api/orgs/${t.org.id}/members`, { token: t.outsider.token, body: { email: n.email, role: "staff" } }), 404, "not_found");
    expectError(await api("PATCH", `/api/orgs/${t.org.id}/members/${t.staff.user.id}`, { token: t.outsider.token, body: { role: "owner" } }), 404, "not_found");
    expectError(await api("DELETE", `/api/orgs/${t.org.id}/members/${t.staff.user.id}`, { token: t.outsider.token }), 404, "not_found");
    expectError(await api("GET", `/api/orgs/${t.org.id}/webhooks`, { token: t.outsider.token }), 404, "not_found");
    expectError(
      await api("POST", `/api/orgs/${t.org.id}/webhooks`, { token: t.outsider.token, body: { url: "https://example.com/hook", events: ["order.paid"] } }),
      404,
      "not_found",
    );
  });

  test("C-174 C-131 a member demoted to staff can no longer manage members", async () => {
    const t = await team();
    const second = await register();
    await addMember(t.owner.token, t.org.id, second.email, "owner");
    expectOk(await api("PATCH", `/api/orgs/${t.org.id}/members/${second.user.id}`, { token: t.owner.token, body: { role: "staff" } }));
    const n = await register();
    expectError(await api("POST", `/api/orgs/${t.org.id}/members`, { token: second.token, body: { email: n.email, role: "staff" } }), 403, "forbidden");
  });

  test("C-174 C-131 a member promoted to owner can manage members", async () => {
    const t = await team();
    expectOk(await api("PATCH", `/api/orgs/${t.org.id}/members/${t.staff.user.id}`, { token: t.owner.token, body: { role: "owner" } }));
    const n = await register();
    await addMember(t.staff.token, t.org.id, n.email, "staff");
  });
});

describe("last owner", () => {
  test("C-205 C-068 removing the last owner returns 409 last_owner", async () => {
    const t = await team();
    expectError(await api("DELETE", `/api/orgs/${t.org.id}/members/${t.owner.user.id}`, { token: t.owner.token }), 409, "last_owner");
    assert.equal(roleOf(await members(t.owner.token, t.org.id), t.owner.user.id), "owner");
  });

  test("C-206 C-068 demoting the last owner returns 409 last_owner", async () => {
    const t = await team();
    expectError(await api("PATCH", `/api/orgs/${t.org.id}/members/${t.owner.user.id}`, { token: t.owner.token, body: { role: "staff" } }), 409, "last_owner");
    assert.equal(roleOf(await members(t.owner.token, t.org.id), t.owner.user.id), "owner");
  });

  test("C-204 C-205 C-206 with two owners one can be demoted, then the other is the last", async () => {
    const t = await team();
    const second = await register();
    await addMember(t.owner.token, t.org.id, second.email, "owner");
    expectOk(await api("PATCH", `/api/orgs/${t.org.id}/members/${second.user.id}`, { token: t.owner.token, body: { role: "staff" } }));
    expectError(await api("PATCH", `/api/orgs/${t.org.id}/members/${t.owner.user.id}`, { token: t.owner.token, body: { role: "staff" } }), 409, "last_owner");
    expectError(await api("DELETE", `/api/orgs/${t.org.id}/members/${t.owner.user.id}`, { token: t.owner.token }), 409, "last_owner");
    const owners = (await members(t.owner.token, t.org.id)).filter((m) => m.role === "owner");
    assert.equal(owners.length, 1);
  });

  test("C-204 C-205 an owner may remove themselves while another owner remains", async () => {
    const t = await team();
    const second = await register();
    await addMember(t.owner.token, t.org.id, second.email, "owner");
    expectStatus(await api("DELETE", `/api/orgs/${t.org.id}/members/${t.owner.user.id}`, { token: t.owner.token }), 204);
    expectError(await api("GET", `/api/orgs/${t.org.id}`, { token: t.owner.token }), 404, "not_found");
    expectError(await api("DELETE", `/api/orgs/${t.org.id}/members/${second.user.id}`, { token: second.token }), 409, "last_owner");
    const list = await members(second.token, t.org.id);
    assert.deepEqual(list.filter((m) => m.role === "owner").map((m) => m.user.id), [second.user.id]);
  });

  test("C-204 C-206 an owner may demote themselves while another owner remains", async () => {
    const t = await team();
    const second = await register();
    await addMember(t.owner.token, t.org.id, second.email, "owner");
    const body = expectOk(await api<Member>("PATCH", `/api/orgs/${t.org.id}/members/${t.owner.user.id}`, { token: t.owner.token, body: { role: "staff" } }));
    assert.equal(body.role, "staff");
    expectError(await api("PATCH", `/api/orgs/${t.org.id}/members/${second.user.id}`, { token: t.owner.token, body: { role: "staff" } }), 403, "forbidden");
  });

  test("C-204 C-205 removing a staff member never trips the last-owner rule", async () => {
    const t = await team();
    expectStatus(await api("DELETE", `/api/orgs/${t.org.id}/members/${t.staff.user.id}`, { token: t.owner.token }), 204);
    const list = await members(t.owner.token, t.org.id);
    assert.deepEqual(list.map((m) => m.role), ["owner"]);
  });
});
