import assert from "node:assert/strict";
import { test } from "node:test";
import { deny, ok } from "./http.ts";
import { call, phantom } from "./routes.ts";
import type { Route } from "./routes.ts";
import { freshHold, join, person, unchanged, world } from "./world.ts";
import type { Person, World } from "./world.ts";


async function allowed(r: Route, w: World): Promise<void> {
  if (!r.allowed) return;
  const s = r.allowed.as === "buyer" ? await freshHold(w.a) : w.a;
  ok(await call(r, s[r.allowed.as].token, s, s, w), r.allowed.status, `${r.key} as the org's ${r.allowed.as}`);
}

function role(r: Route): string {
  if (!r.perm || !r.allowed) return "";
  return r.allowed.as === "owner" ? r.perm[0] : r.allowed.as === "staff" ? r.perm[1] : r.perm[2];
}

export function unauthenticated(r: Route): void {
  test(`C-039 C-040 C-051 C-189 ${r.who} ${r.key} answers 401 unauthenticated to no token, a forged token, a logged-out token and a non-Bearer scheme, also for ids that do not exist, and changes nothing`, async () => {
    const w = await world();
    const ghost = phantom(w.a);
    await unchanged([w.a], async () => {
      const forged = `${w.a.owner.token}x`;
      for (const [o, s] of [[w.a, w.a], [ghost, ghost]] as const) {
        for (const [label, token] of [["no token", undefined], ["garbage token", "not-a-token"], ["forged token", forged], ["logged-out token", w.loggedOut]] as const) {
          deny(await call(r, token, o, s, w), 401, "unauthenticated", `${r.key} with ${label}`);
        }
        const basic = `Basic ${Buffer.from(`${w.a.owner.email}:password`).toString("base64")}`;
        deny(await call(r, undefined, o, s, w, { headers: { authorization: basic } }), 401, "unauthenticated", `${r.key} with Basic auth`);
        deny(await call(r, undefined, o, s, w, { headers: { authorization: w.a.owner.token } }), 401, "unauthenticated", `${r.key} with a bare token and no Bearer scheme`);
      }
    }, "requests that were all refused");
    if (r.access === "auth") await allowed(r, w);
  });
}

export function outsiders(r: Route): void {
  const perm = r.perm;
  assert.ok(perm, `${r.key} needs permission clauses`);
  test(`C-045 C-049 C-050 C-144 ${perm[2]} ${role(r)} ${r.who} ${r.key}: owner and staff of another org, an attendee who bought from this org and a stranger get 404 not_found and nothing changes; the org's ${r.allowed?.as ?? "member"} succeeds`, async () => {
    const w = await world();
    await unchanged([w.a], async () => {
      const callers: [string, Person][] = [["another org's owner", w.b.owner], ["another org's staff", w.b.staff], ["an attendee of this org", w.a.buyer], ["a stranger", w.stranger]];
      for (const [label, p] of callers) deny(await call(r, p.token, w.a, w.a, w), 404, "not_found", `${r.key} as ${label}`);
    }, "requests that were all refused");
    await allowed(r, w);
  });
}

export function staffForbidden(r: Route): void {
  const perm = r.perm;
  assert.ok(perm, `${r.key} needs permission clauses`);
  test(`C-043 C-674 ${perm[1]} ${r.who} ${r.key}: staff of the org get 403 forbidden and nothing changes`, async () => {
    const w = await world();
    await unchanged([w.a], async () => {
      deny(await call(r, w.a.staff.token, w.a, w.a, w), 403, "forbidden", `${r.key} as staff`);
      deny(await call(r, w.a.staff2.token, w.a, w.a, w), 403, "forbidden", `${r.key} as other staff`);
    }, "requests that were all refused");
    await allowed(r, w);
  });
}

export function crossPath(r: Route): void {
  test(`C-045 C-049 C-050 ${r.who} ${r.key}: ids from one org under the other org's path get 404 not_found for that org's owner, both ways, and for an owner of both orgs, and nothing changes`, async () => {
    const w = await world();
    const both = await person("both");
    await join(w.a.owner, w.a.org.id, both, "owner");
    await join(w.b.owner, w.b.org.id, both, "owner");
    await unchanged([w.a, w.b], async () => {
      deny(await call(r, w.b.owner.token, w.b, w.a, w), 404, "not_found", `${r.key} as org B's owner with org A's ids under org B`);
      deny(await call(r, w.a.owner.token, w.a, w.b, w), 404, "not_found", `${r.key} as org A's owner with org B's ids under org A`);
      deny(await call(r, both.token, w.a, w.b, w), 404, "not_found", `${r.key} as an owner of both orgs with org B's ids under org A`);
      deny(await call(r, both.token, w.b, w.a, w), 404, "not_found", `${r.key} as an owner of both orgs with org A's ids under org B`);
    }, "requests that were all refused");
  });
}

export function orderActor(r: Route): void {
  const perm = r.perm;
  assert.ok(perm, `${r.key} needs permission clauses`);
  const own = r.key.endsWith("/pay") ? "C-675" : "C-676 C-569";
  test(`C-147 ${own} ${perm[0]} ${perm[1]} ${perm[2]} ${r.who} ${r.key}: the org's owner and staff get 403 forbidden, another org's owner and staff, another buyer and a stranger get 404 not_found, nothing changes, and the buyer succeeds`, async () => {
    const w = await world();
    await unchanged([w.a], async () => {
      deny(await call(r, w.a.owner.token, w.a, w.a, w), 403, "forbidden", `${r.key} as the event org's owner`);
      deny(await call(r, w.a.staff.token, w.a, w.a, w), 403, "forbidden", `${r.key} as the event org's staff`);
      const callers: [string, Person][] = [["another org's owner", w.b.owner], ["another org's staff", w.b.staff], ["another buyer", w.b.buyer], ["a stranger", w.stranger]];
      for (const [label, p] of callers) deny(await call(r, p.token, w.a, w.a, w), 404, "not_found", `${r.key} as ${label}`);
    }, "requests that were all refused");
    await allowed(r, w);
  });
}

export function orderReader(r: Route): void {
  const perm = r.perm;
  assert.ok(perm, `${r.key} needs permission clauses`);
  test(`C-045 C-147 ${perm[0]} ${perm[1]} ${perm[2]} ${r.who} ${r.key}: another org's owner and staff, another buyer and a stranger get 404 not_found; the buyer and the org's owner and staff read it`, async () => {
    const w = await world();
    const callers: [string, Person][] = [["another org's owner", w.b.owner], ["another org's staff", w.b.staff], ["another buyer", w.b.buyer], ["a stranger", w.stranger]];
    for (const [label, p] of callers) deny(await call(r, p.token, w.a, w.a, w), 404, "not_found", `${r.key} as ${label}`);
    for (const p of [w.a.buyer, w.a.owner, w.a.staff]) {
      const body = ok<{ order: { id: string } }>(await call(r, p.token, w.a, w.a, w), 200, `${r.key} as ${p.email}`);
      assert.equal(body.order.id, w.a.paid.id);
    }
  });
}

export function holderOnly(r: Route): void {
  test(`C-833 C-834 C-832 ${r.who} ${r.key}: the event org's owner and staff, another org's owner, another buyer and a stranger get 404 not_found and nothing changes; the holder succeeds`, async () => {
    const w = await world();
    await unchanged([w.a], async () => {
      const callers: [string, Person][] = [
        ["the event org's owner", w.a.owner],
        ["the event org's staff", w.a.staff],
        ["the event org's staff in a team", w.a.staff2],
        ["another org's owner", w.b.owner],
        ["another buyer", w.b.buyer],
        ["a stranger", w.stranger],
      ];
      for (const [label, p] of callers) deny(await call(r, p.token, w.a, w.a, w), 404, "not_found", `${r.key} as ${label}`);
    }, "requests that were all refused");
    await allowed(r, w);
  });
}
