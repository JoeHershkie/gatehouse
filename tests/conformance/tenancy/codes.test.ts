import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { deny, ok, send, tag } from "./http.ts";
import type { Reply } from "./http.ts";
import { placedEvent } from "./teams.ts";
import { join, makeOrg, order, pay, person, placeIn, team, PASSWORD } from "./world.ts";
import type { Person, Ticket } from "./world.ts";

type Caller = "holder" | "previous" | "buyer" | "owner" | "loose" | "covering" | "uncovering" | "foreign" | "outsider";

const LABEL: Record<Caller, string> = {
  holder: "the new holder",
  previous: "the previous holder",
  buyer: "the buyer",
  owner: "the org owner",
  loose: "staff in no team",
  covering: "staff in a team covering the event",
  uncovering: "staff in a team not covering the event",
  foreign: "another org's owner",
  outsider: "a user outside the org",
};

const CALLERS = Object.keys(LABEL) as Caller[];
const ORG_SIDE: Caller[] = ["owner", "loose", "covering"];

interface Scene {
  org: { id: string };
  eventId: string;
  orderId: string;
  people: Record<Caller, Person>;
  moved: string;
  kept: string;
  codes: { original: string; middle: string; current: string; kept: string };
  holderEmail: string;
}

function mixed(email: string): string {
  return email.replace(/[a-z]/g, (ch, i: number) => (i % 2 === 0 ? ch.toUpperCase() : ch));
}

async function register(label: string, email: string): Promise<Person> {
  const name = `Code ${label} ${tag()}`;
  const body = ok<{ user: { id: string }; token: string }>(await send("POST", "/api/auth/register", { body: { email, password: PASSWORD, name } }), 201, "register");
  return { id: body.user.id, email, name, token: body.token };
}

async function holderView(p: Person, ticketId: string): Promise<Ticket & { code: string }> {
  const t = ok<{ ticket: Ticket }>(await send("GET", `/api/tickets/${ticketId}`, { token: p.token }), 200, `GET /api/tickets as ${p.email}`).ticket;
  assert.equal(typeof t.code, "string", "the holder's GET /api/tickets/{id} carries the code");
  return { ...t, code: String(t.code) };
}

async function transfer(p: Person, ticketId: string, to: string): Promise<Reply> {
  return send("POST", `/api/tickets/${ticketId}/transfer`, { token: p.token, body: { to_email: to } });
}

async function build(): Promise<Scene> {
  const [owner, loose, covering, uncovering, buyer, foreign, outsider] = await Promise.all([
    person("cowner"),
    person("cloose"),
    person("ccover"),
    person("cuncover"),
    person("cbuyer"),
    person("cforeign"),
    person("coutsider"),
  ]);
  const previous = await register("previous", `prev-${tag()}@example.com`);
  const holder = await register("holder", mixed(`next-${tag()}@example.com`));
  const org = await makeOrg(owner);
  await makeOrg(foreign);
  for (const p of [loose, covering, uncovering]) await join(owner, org.id, p, "staff");
  const root = await team(owner, org.id);
  const [near, far] = await Promise.all([team(owner, org.id, root), team(owner, org.id, root)]);
  await placeIn(owner, org.id, root, covering.id, "member");
  await placeIn(owner, org.id, far, uncovering.id, "lead");
  const ev = await placedEvent({ org, owner }, near, true);
  const bought = await pay(buyer, (await order(buyer, ev.eventId, ev.ttId, 2)).id);
  const [moved, kept] = bought.tickets;
  assert.ok(moved?.code && kept?.code, "the buyer's paid order carries both codes");
  ok(await transfer(buyer, moved.id, previous.email.toUpperCase()), 200, "the buyer passes the ticket on, the address in upper case");
  const middle = (await holderView(previous, moved.id)).code;
  ok(await transfer(previous, moved.id, holder.email.toLowerCase()), 200, "the first recipient passes it on, the address in lower case");
  const current = (await holderView(holder, moved.id)).code;
  assert.notEqual(current, middle, "each transfer issues a new code");
  assert.notEqual(middle, moved.code, "each transfer issues a new code");
  return {
    org,
    eventId: ev.eventId,
    orderId: bought.order.id,
    people: { holder, previous, buyer, owner, loose, covering, uncovering, foreign, outsider },
    moved: moved.id,
    kept: kept.id,
    codes: { original: moved.code, middle, current, kept: kept.code },
    holderEmail: holder.email,
  };
}

let shared: Promise<Scene> | undefined;
const scene = (): Promise<Scene> => (shared ??= build());

function leaks(text: string, s: Scene): string[] {
  return (Object.entries(s.codes) as [keyof Scene["codes"], string][]).filter(([, c]) => text.includes(c)).map(([k]) => k);
}

interface Row {
  title: string;
  call: (s: Scene, p: Person) => Promise<Reply>;
  status: (c: Caller) => number;
  shows: (c: Caller) => (keyof Scene["codes"])[];
  check?: (s: Scene, c: Caller, r: Reply) => void;
}

const holderOnly = (c: Caller) => (c === "holder" ? 200 : 404);
const orgRead = (c: Caller) => (c === "buyer" || ORG_SIDE.includes(c) ? 200 : 404);
const orgOnly = (c: Caller) => (ORG_SIDE.includes(c) ? 200 : 404);

function ticketIn(list: unknown, id: string): Record<string, unknown> | undefined {
  return Array.isArray(list) ? (list as Record<string, unknown>[]).find((t) => t.id === id) : undefined;
}

const ROWS: Row[] = [
  {
    title: "C-830 C-831 C-832 C-833 C-835 C-854 GET /api/tickets/{ticketId} of the transferred ticket",
    call: (s, p) => send("GET", `/api/tickets/${s.moved}`, { token: p.token }),
    status: holderOnly,
    shows: (c) => (c === "holder" ? ["current"] : []),
  },
  {
    title: "C-830 C-831 C-833 C-854 GET /api/tickets/{ticketId} of the ticket the buyer kept",
    call: (s, p) => send("GET", `/api/tickets/${s.kept}`, { token: p.token }),
    status: (c) => (c === "buyer" ? 200 : 404),
    shows: (c) => (c === "buyer" ? ["kept"] : []),
  },
  {
    title: "C-828 C-829 C-833 C-835 C-863 POST /api/tickets/{ticketId}/transfer of the transferred ticket by anyone but its holder",
    call: (s, p) => transfer(p, s.moved, `thief-${tag()}@example.com`),
    status: (c) => (c === "holder" ? 0 : 404),
    shows: () => [],
  },
  {
    title: "C-856 C-857 C-858 C-854 C-855 C-297 GET /api/orders/{orderId}",
    call: (s, p) => send("GET", `/api/orders/${s.orderId}`, { token: p.token }),
    status: orgRead,
    shows: (c) => (c === "buyer" ? ["kept"] : []),
    check: (s, c, r) => {
      if (r.status !== 200) return;
      const tickets = (r.json as { tickets?: unknown }).tickets;
      const t = ticketIn(tickets, s.moved);
      assert.ok(t, `${LABEL[c]} sees every ticket of the order`);
      assert.ok(t.code === undefined || t.code === null, `${LABEL[c]}: the transferred ticket has no code`);
      assert.equal(String(t.holder_email).toLowerCase(), s.holderEmail.toLowerCase(), `${LABEL[c]}: holder_email is the new holder`);
    },
  },
  {
    title: "C-856 C-857 C-854 C-855 C-301 GET /api/me/orders",
    call: (_s, p) => send("GET", "/api/me/orders?limit=100", { token: p.token }),
    status: () => 200,
    shows: (c) => (c === "buyer" ? ["kept"] : []),
    check: (s, c, r) => {
      const ids = ((r.json as { items?: { id: string }[] }).items ?? []).map((o) => o.id);
      assert.equal(ids.includes(s.orderId), c === "buyer", `${LABEL[c]}: the order is listed exactly for its buyer`);
    },
  },
  {
    title: "C-849 C-850 C-854 C-855 C-303 C-304 GET /api/me/tickets",
    call: (_s, p) => send("GET", "/api/me/tickets?limit=100", { token: p.token }),
    status: () => 200,
    shows: (c) => (c === "holder" ? ["current"] : c === "buyer" ? ["kept"] : []),
    check: (s, c, r) => {
      const items = (r.json as { items?: unknown }).items;
      assert.equal(ticketIn(items, s.moved) !== undefined, c === "holder", `${LABEL[c]}: the transferred ticket is listed exactly for its holder`);
      assert.equal(ticketIn(items, s.kept) !== undefined, c === "buyer", `${LABEL[c]}: the kept ticket is listed exactly for the buyer`);
    },
  },
  {
    title: "C-859 C-854 C-855 C-612 C-430 GET /api/orgs/{orgId}/events/{eventId}/attendees",
    call: (s, p) => send("GET", `/api/orgs/${s.org.id}/events/${s.eventId}/attendees?limit=100`, { token: p.token }),
    status: orgOnly,
    shows: () => [],
    check: (s, c, r) => {
      if (r.status !== 200) return;
      const t = ticketIn((r.json as { items?: unknown }).items, s.moved);
      assert.ok(t, `${LABEL[c]}: the transferred ticket is in the attendee list`);
      assert.equal(String(t.holder_email).toLowerCase(), s.holderEmail.toLowerCase(), `${LABEL[c]}: the attendee list shows the current holder`);
    },
  },
  {
    title: "C-860 C-854 C-855 C-613 C-435 GET /api/orgs/{orgId}/events/{eventId}/attendees.csv",
    call: (s, p) => send("GET", `/api/orgs/${s.org.id}/events/${s.eventId}/attendees.csv`, { token: p.token }),
    status: orgOnly,
    shows: () => [],
    check: (s, c, r) => {
      if (r.status !== 200) return;
      const line = r.text.split(/\r?\n/).find((l) => l.includes(s.moved));
      assert.ok(line, `${LABEL[c]}: the transferred ticket is in the export`);
      assert.ok(line.toLowerCase().includes(s.holderEmail.toLowerCase()), `${LABEL[c]}: the export shows the current holder: ${line}`);
    },
  },
];

describe("tenancy: who sees a ticket code after a transfer", { concurrency: 1 }, () => {
  for (const row of ROWS) {
    test(`${row.title}: ${CALLERS.map((c) => `${LABEL[c]} ${row.status(c) || "not called"}${row.shows(c).length ? ` with the ${row.shows(c).join(" and ")} code` : ""}`).join(", ")}; nobody else sees a code`, async () => {
      const s = await scene();
      const failures: string[] = [];
      for (const c of CALLERS) {
        const want = row.status(c);
        if (want === 0) continue;
        try {
          const r = await row.call(s, s.people[c]);
          if (want === 200) ok(r, 200, `${row.title} as ${LABEL[c]}`);
          else deny(r, 404, "not_found", `${row.title} as ${LABEL[c]}`);
          assert.deepEqual(leaks(r.text, s).sort(), [...row.shows(c)].sort(), `${LABEL[c]}: codes in the response`);
          row.check?.(s, c, r);
        } catch (e) {
          failures.push(`${LABEL[c]}: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`);
        }
      }
      assert.deepEqual(failures, [], `wrong cells:\n${failures.join("\n")}`);
    });
  }

  test("C-832 C-830 C-849 the holder is matched by email ignoring case: a recipient named in another case reads the ticket and lists it", async () => {
    const s = await scene();
    const t = await holderView(s.people.holder, s.moved);
    assert.equal(String(t.holder_email).toLowerCase(), s.holderEmail.toLowerCase());
    const mine = ok<{ items: { id: string }[] }>(await send("GET", "/api/me/tickets?limit=100", { token: s.people.holder.token }), 200, "my tickets");
    assert.ok(mine.items.some((x) => x.id === s.moved));
  });

  test("C-848 C-854 C-855 C-611 check-in: old codes are 404 for the org, outsiders and uncovering staff get 404 with the current code, then the org's staff check the holder in with it", async () => {
    const s = await scene();
    const path = `/api/orgs/${s.org.id}/events/${s.eventId}/check-in`;
    for (const old of [s.codes.original, s.codes.middle]) deny(await send("POST", path, { token: s.people.owner.token, body: { code: old } }), 404, "not_found", "check-in with a replaced code");
    for (const c of ["holder", "previous", "buyer", "uncovering", "foreign", "outsider"] as Caller[]) {
      deny(await send("POST", path, { token: s.people[c].token, body: { code: s.codes.current } }), 404, "not_found", `check-in as ${LABEL[c]}`);
    }
    const t = await holderView(s.people.holder, s.moved);
    assert.equal(t.status, "valid", "refused check-ins leave the ticket valid");
    const reply = await send("POST", path, { token: s.people.covering.token, body: { code: s.codes.current } });
    const done = ok<{ ticket: { id: string; status: string } }>(reply, 200, "check-in by covering staff");
    assert.equal(done.ticket.id, s.moved);
    assert.equal(done.ticket.status, "checked_in");
    assert.deepEqual(leaks(reply.text, s).filter((k) => k !== "current"), [], "the check-in response carries no other code");
  });
});
