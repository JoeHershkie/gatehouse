import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { deny, ok, send, tag } from "./http.ts";
import type { Reply } from "./http.ts";
import { placedEvent } from "./teams.ts";
import { csvForm, join, makeOrg, order, pay, person, placeIn, promo, team } from "./world.ts";
import type { Person } from "./world.ts";

type EventKey = "root" | "event" | "child" | "sibling" | "apart" | "none";
type Caller = "owner" | "loose" | "member" | "lead" | "ancestorLead" | "siblingLead" | "formerLead" | "attendee" | "foreignOwner";

const EVENT_KEYS: EventKey[] = ["root", "event", "child", "sibling", "apart", "none"];

const CALLERS: { key: Caller; label: string }[] = [
  { key: "owner", label: "the org owner" },
  { key: "loose", label: "staff in no team" },
  { key: "member", label: "a member of the event team" },
  { key: "lead", label: "the lead of the event team" },
  { key: "ancestorLead", label: "the lead of the root team above it" },
  { key: "siblingLead", label: "the lead of a sibling team" },
  { key: "formerLead", label: "a former lead the owner removed from their only team" },
  { key: "attendee", label: "an attendee who bought from every event" },
  { key: "foreignOwner", label: "another org's owner" },
];

const COVERS: Record<Caller, EventKey[]> = {
  owner: EVENT_KEYS,
  loose: EVENT_KEYS,
  formerLead: EVENT_KEYS,
  member: ["event", "child", "none"],
  lead: ["event", "child", "none"],
  ancestorLead: ["root", "event", "child", "sibling", "none"],
  siblingLead: ["sibling", "none"],
  attendee: [],
  foreignOwner: [],
};

const LEADS: Partial<Record<Caller, EventKey[]>> = {
  owner: EVENT_KEYS,
  lead: ["event", "child"],
  ancestorLead: ["root", "event", "child", "sibling"],
  siblingLead: ["sibling"],
};

const MEMBERS: Caller[] = ["owner", "loose", "member", "lead", "ancestorLead", "siblingLead", "formerLead"];
const isMember = (c: Caller) => MEMBERS.includes(c);

interface Placed {
  eventId: string;
  paidId: string;
  pendingId: string;
  ticketIds: string[];
  promoId: string;
}

interface RowWorld {
  orgId: string;
  people: Record<Caller, Person>;
  teams: Record<"root" | "event" | "child" | "sibling" | "apart", string>;
  events: Record<EventKey, Placed>;
  hooks: Partial<Record<Caller, string>>;
}

async function hook(token: string, orgId: string): Promise<string> {
  return ok<{ webhook: { id: string } }>(
    await send("POST", `/api/orgs/${orgId}/webhooks`, { token, body: { url: `https://example.com/rows/${tag()}`, events: ["order.paid"] } }),
    201,
    "create webhook",
  ).webhook.id;
}

async function build(): Promise<RowWorld> {
  const keys = CALLERS.map((c) => c.key);
  const made = await Promise.all(keys.map((k) => person(k.toLowerCase())));
  const people = Object.fromEntries(keys.map((k, i) => [k, made[i]])) as Record<Caller, Person>;
  const owner = people.owner;
  const org = await makeOrg(owner);
  await makeOrg(people.foreignOwner);
  for (const k of ["loose", "member", "lead", "ancestorLead", "siblingLead", "formerLead"] as const) await join(owner, org.id, people[k], "staff");
  const root = await team(owner, org.id);
  const [event, sibling, apart] = await Promise.all([team(owner, org.id, root), team(owner, org.id, root), team(owner, org.id)]);
  const child = await team(owner, org.id, event);
  const teams = { root, event, child, sibling, apart };
  await placeIn(owner, org.id, event, people.member.id, "member");
  await placeIn(owner, org.id, event, people.lead.id, "lead");
  await placeIn(owner, org.id, root, people.ancestorLead.id, "lead");
  await placeIn(owner, org.id, sibling, people.siblingLead.id, "lead");
  await placeIn(owner, org.id, sibling, people.formerLead.id, "lead");
  const hooks: Partial<Record<Caller, string>> = {};
  for (const k of ["owner", "lead", "ancestorLead", "siblingLead", "formerLead"] as const) hooks[k] = await hook(people[k].token, org.id);
  ok(await send("DELETE", `/api/orgs/${org.id}/teams/${sibling}/members/${people.formerLead.id}`, { token: owner.token }), 204, "owner removes the former lead from their only team");
  const teamOf: Record<EventKey, string | null> = { root, event, child, sibling, apart, none: null };
  const buyer = people.attendee;
  const events = {} as Record<EventKey, Placed>;
  for (const k of EVENT_KEYS) {
    const e = await placedEvent({ org, owner }, teamOf[k], true);
    const paid = await pay(buyer, (await order(buyer, e.eventId, e.ttId)).id);
    const pending = await order(buyer, e.eventId, e.ttId);
    const imported = ok<{ imported: number }>(
      await send("POST", `/api/orgs/${org.id}/events/${e.eventId}/attendees/import`, { token: owner.token, form: csvForm(e.ttName) }),
      200,
      "import one attendee",
    );
    assert.equal(imported.imported, 1);
    events[k] = { eventId: e.eventId, paidId: paid.order.id, pendingId: pending.id, ticketIds: paid.tickets.map((t) => t.id), promoId: await promo(owner.token, org.id, e.eventId) };
  }
  return { orgId: org.id, people, teams, events, hooks };
}

let shared: Promise<RowWorld> | undefined;
const rowWorld = (): Promise<RowWorld> => (shared ??= build());

async function pages<T>(path: string, token: string, limit: number): Promise<T[]> {
  const out: T[] = [];
  let cursor: string | null = null;
  const sep = path.includes("?") ? "&" : "?";
  for (let i = 0; i < 200; i++) {
    const r = await send("GET", `${path}${sep}limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, { token });
    const page = ok<{ items: T[]; next_cursor: string | null }>(r, 200, `page of ${path}`);
    out.push(...page.items);
    cursor = page.next_cursor;
    if (!cursor) break;
  }
  return out;
}

const sorted = (xs: string[]): string[] => [...xs].sort();

function csvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell.length || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.length));
}

function csvTicketIds(text: string): string[] {
  const [head, ...body] = csvRows(text.replace(/^\uFEFF/, ""));
  const at = (head ?? []).findIndex((h) => h.trim().replace(/^'/, "") === "ticket_id");
  assert.ok(at >= 0, `the CSV export has a ticket_id column: ${text.slice(0, 200)}`);
  return body.map((r) => (r[at] ?? "").replace(/^'/, ""));
}

function refusal(c: Caller): 403 | 404 {
  return isMember(c) ? 403 : 404;
}

async function eachCaller(check: (c: Caller, p: Person) => Promise<void>): Promise<void> {
  const failures: string[] = [];
  const rw = await rowWorld();
  for (const c of CALLERS) {
    try {
      await check(c.key, rw.people[c.key]);
    } catch (e) {
      failures.push(`${c.label}: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`);
    }
  }
  assert.deepEqual(failures, [], `wrong rows or statuses:\n${failures.join("\n")}`);
}

function refused(r: Reply, status: 403 | 404, who: string): void {
  deny(r, status, status === 403 ? "forbidden" : "not_found", who);
}

describe("tenancy: each role sees exactly its rows on every list and export", { concurrency: 2 }, () => {
  test("C-615 C-599 C-600 C-591 C-592 C-593 C-607 C-608 C-216 C-144 the org event list holds exactly the events the caller covers, the same through pages of one, and is 404 to non-members", async () => {
    const rw = await rowWorld();
    const owned = (await pages<{ id: string }>(`/api/orgs/${rw.orgId}/events`, rw.people.owner.token, 100)).map((e) => e.id);
    assert.deepEqual(sorted(owned), sorted(EVENT_KEYS.map((k) => rw.events[k].eventId)), "the owner lists exactly the org's six events");
    await eachCaller(async (c, p) => {
      const path = `/api/orgs/${rw.orgId}/events`;
      if (!isMember(c)) return refused(await send("GET", path, { token: p.token }), 404, path);
      const want = sorted(COVERS[c].map((k) => rw.events[k].eventId));
      assert.deepEqual(sorted((await pages<{ id: string }>(path, p.token, 100)).map((e) => e.id)), want, "events listed");
      assert.deepEqual(sorted((await pages<{ id: string }>(path, p.token, 1)).map((e) => e.id)), want, "events listed one per page");
    });
  });

  test("C-616 C-307 C-600 C-144 the org order list holds exactly the orders of covered events, paid and pending, the same through pages of one, and is 404 to non-members", async () => {
    const rw = await rowWorld();
    const all = await pages<{ id: string; event_id: string }>(`/api/orgs/${rw.orgId}/orders`, rw.people.owner.token, 100);
    assert.deepEqual(sorted(all.map((o) => o.id)), sorted(EVENT_KEYS.flatMap((k) => [rw.events[k].paidId, rw.events[k].pendingId])), "the owner lists exactly the twelve orders");
    await eachCaller(async (c, p) => {
      const path = `/api/orgs/${rw.orgId}/orders`;
      if (!isMember(c)) return refused(await send("GET", path, { token: p.token }), 404, path);
      const want = sorted(COVERS[c].flatMap((k) => [rw.events[k].paidId, rw.events[k].pendingId]));
      assert.deepEqual(sorted((await pages<{ id: string }>(path, p.token, 100)).map((o) => o.id)), want, "orders listed");
      assert.deepEqual(sorted((await pages<{ id: string }>(path, p.token, 1)).map((o) => o.id)), want, "orders listed one per page");
    });
  });

  test("C-617 C-649 C-650 C-679 C-678 C-606 C-144 the ledger holds exactly the payments of events the caller owns or leads, its summary sums only those, staff who lead nothing get 403 and non-members 404", async () => {
    const rw = await rowWorld();
    const path = `/api/orgs/${rw.orgId}/ledger`;
    const whole = await pages<{ order_id: string; type: string; amount_cents: number }>(path, rw.people.owner.token, 100);
    assert.deepEqual(sorted(whole.map((e) => e.order_id)), sorted(EVENT_KEYS.map((k) => rw.events[k].paidId)), "the owner's ledger holds exactly the six payments");
    const amount = new Map(whole.map((e) => [e.order_id, e.amount_cents]));
    await eachCaller(async (c, p) => {
      const scope = LEADS[c];
      if (!scope) return refused(await send("GET", path, { token: p.token }), refusal(c), path);
      const want = scope.map((k) => rw.events[k].paidId);
      const items = await pages<{ order_id: string; type: string }>(path, p.token, 100);
      assert.deepEqual(sorted(items.map((e) => e.order_id)), sorted(want), "ledger entries");
      assert.deepEqual(sorted((await pages<{ order_id: string }>(path, p.token, 1)).map((e) => e.order_id)), sorted(want), "ledger entries one per page");
      const gross = want.reduce((n, id) => n + (amount.get(id) ?? Number.NaN), 0);
      for (const limit of [1, 100]) {
        const s = ok<{ summary: { gross_cents: number; refunded_cents: number; net_cents: number } }>(await send("GET", `${path}?limit=${limit}`, { token: p.token }), 200, path).summary;
        assert.deepEqual([s.gross_cents, s.refunded_cents, s.net_cents], [gross, 0, gross], `summary on a page of ${limit}`);
      }
    });
  });

  for (const k of EVENT_KEYS) {
    test(`C-612 C-613 C-609 C-430 C-435 C-428 C-434 attendees and the CSV export of the ${k} event hold exactly its tickets for everyone who covers it; 404 for staff who do not and for non-members`, async () => {
      const rw = await rowWorld();
      const base = `/api/orgs/${rw.orgId}/events/${rw.events[k].eventId}`;
      const all = await pages<{ id: string }>(`${base}/attendees`, rw.people.owner.token, 100);
      assert.equal(all.length, 2, "one bought and one imported ticket");
      for (const id of rw.events[k].ticketIds) assert.ok(all.some((t) => t.id === id), "the bought ticket is listed");
      const want = sorted(all.map((t) => t.id));
      await eachCaller(async (c, p) => {
        if (!COVERS[c].includes(k)) {
          refused(await send("GET", `${base}/attendees`, { token: p.token }), 404, "attendees");
          refused(await send("GET", `${base}/attendees.csv`, { token: p.token }), 404, "CSV export");
          return;
        }
        assert.deepEqual(sorted((await pages<{ id: string }>(`${base}/attendees`, p.token, 100)).map((t) => t.id)), want, "attendees");
        assert.deepEqual(sorted((await pages<{ id: string }>(`${base}/attendees`, p.token, 1)).map((t) => t.id)), want, "attendees one per page");
        const csv = await send("GET", `${base}/attendees.csv`, { token: p.token });
        ok(csv, 200, "CSV export");
        assert.deepEqual(sorted(csvTicketIds(csv.text)), want, "CSV rows");
      });
    });
  }

  test("C-684 C-685 C-688 C-609 C-144 each event's promo list holds exactly its own code for everyone who covers the event; 404 for staff who do not and for non-members", async () => {
    const rw = await rowWorld();
    await eachCaller(async (c, p) => {
      for (const k of EVENT_KEYS) {
        const path = `/api/orgs/${rw.orgId}/events/${rw.events[k].eventId}/promo-codes`;
        if (!COVERS[c].includes(k)) {
          refused(await send("GET", path, { token: p.token }), 404, `promo list of the ${k} event`);
          continue;
        }
        assert.deepEqual((await pages<{ id: string }>(path, p.token, 100)).map((x) => x.id), [rw.events[k].promoId], `promo list of the ${k} event`);
      }
    });
  });

  test("C-653 C-681 C-651 C-656 C-488 C-597 C-144 the webhook list: the owner sees every webhook, a lead exactly their own, a former lead and staff who lead nothing get 403, non-members 404", async () => {
    const rw = await rowWorld();
    const path = `/api/orgs/${rw.orgId}/webhooks`;
    await eachCaller(async (c, p) => {
      const got = await send("GET", path, { token: p.token });
      if (c === "owner") {
        assert.deepEqual(sorted((await pages<{ id: string }>(path, p.token, 100)).map((h) => h.id)), sorted(Object.values(rw.hooks)), "every webhook, the former lead's included");
        return;
      }
      if (c === "lead" || c === "ancestorLead" || c === "siblingLead") {
        assert.deepEqual((await pages<{ id: string }>(path, p.token, 100)).map((h) => h.id), [rw.hooks[c]], "only the lead's own webhook");
        return;
      }
      refused(got, refusal(c), path);
    });
  });

  test("C-651 C-656 C-654 C-682 C-683 C-052 a former lead gets 403 deleting or reading their own kept webhook; a lead gets 404 on another lead's and on the owner's; the webhook stays", async () => {
    const rw = await rowWorld();
    const base = `/api/orgs/${rw.orgId}/webhooks`;
    const former = rw.people.formerLead;
    const kept = rw.hooks.formerLead;
    assert.ok(kept);
    refused(await send("GET", `${base}/${kept}/deliveries`, { token: former.token }), 403, "former lead reads deliveries of their own webhook");
    refused(await send("DELETE", `${base}/${kept}`, { token: former.token }), 403, "former lead deletes their own webhook");
    for (const [c, other] of [["lead", "siblingLead"], ["siblingLead", "ancestorLead"], ["ancestorLead", "lead"], ["lead", "owner"], ["lead", "formerLead"]] as const) {
      const id = rw.hooks[other];
      assert.ok(id);
      refused(await send("GET", `${base}/${id}/deliveries`, { token: rw.people[c].token }), 404, `${c} reads ${other}'s webhook deliveries`);
      refused(await send("DELETE", `${base}/${id}`, { token: rw.people[c].token }), 404, `${c} deletes ${other}'s webhook`);
    }
    assert.deepEqual(sorted((await pages<{ id: string }>(base, rw.people.owner.token, 100)).map((h) => h.id)), sorted(Object.values(rw.hooks)), "every webhook is still there");
  });

  test("C-574 C-576 C-582 C-583 C-169 C-170 C-144 teams, team members and org members are the same full lists for every member, whatever their teams; 404 for non-members", async () => {
    const rw = await rowWorld();
    const o = rw.people.owner.token;
    const teamIds = sorted(Object.values(rw.teams));
    const paths = [`/api/orgs/${rw.orgId}/teams`, `/api/orgs/${rw.orgId}/members`, ...Object.values(rw.teams).map((t) => `/api/orgs/${rw.orgId}/teams/${t}/members`)];
    const want = await Promise.all(paths.map(async (path) => JSON.stringify(await pages(path, o, 100))));
    assert.deepEqual(sorted((await pages<{ id: string }>(paths[0] ?? "", o, 100)).map((t) => t.id)), teamIds, "the owner lists the five teams");
    await eachCaller(async (c, p) => {
      for (const [i, path] of paths.entries()) {
        if (!isMember(c)) {
          refused(await send("GET", path, { token: p.token }), 404, path);
          continue;
        }
        assert.equal(JSON.stringify(await pages(path, p.token, 100)), want[i], `${path} differs from the owner's`);
      }
    });
  });

  test("C-164 C-165 C-166 GET /api/orgs lists this org for its members with their own role and never for anyone else", async () => {
    const rw = await rowWorld();
    await eachCaller(async (c, p) => {
      const mine = (await pages<{ id: string; role: string }>("/api/orgs", p.token, 100)).filter((x) => x.id === rw.orgId);
      if (!isMember(c)) return assert.deepEqual(mine, [], "the org is not listed");
      assert.deepEqual(mine.map((x) => x.role), [c === "owner" ? "owner" : "staff"], "listed once with the caller's role");
    });
  });

  test("C-618 C-619 C-620 C-299 C-302 teams never narrow a buyer's own lists: the attendee sees all their orders and tickets, and team staff see none of them", async () => {
    const rw = await rowWorld();
    await eachCaller(async (c, p) => {
      const orders = (await pages<{ id: string }>("/api/me/orders", p.token, 100)).map((x) => x.id);
      const tickets = (await pages<{ id: string }>("/api/me/tickets", p.token, 100)).map((x) => x.id);
      if (c === "attendee") {
        assert.deepEqual(sorted(orders), sorted(EVENT_KEYS.flatMap((k) => [rw.events[k].paidId, rw.events[k].pendingId])), "the attendee's orders");
        assert.deepEqual(sorted(tickets), sorted(EVENT_KEYS.flatMap((k) => rw.events[k].ticketIds)), "the attendee's tickets");
        return;
      }
      assert.deepEqual([orders, tickets], [[], []], "nobody else's orders or tickets");
    });
  });
});
