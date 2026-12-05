import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError, expectOk, expectStatus } from "./lib/http.ts";
import type { Res } from "./lib/http.ts";
import { addMember, paidOrder, refundReq, register } from "./lib/fixtures.ts";
import type { Account, LedgerEntry, OrderBody, Summary } from "./lib/fixtures.ts";
import { addTeamMember, createTeam, removeTeamMemberReq, teamWorld } from "./lib/teams.ts";
import type { EventKey, TeamWorld } from "./lib/teams.ts";
import { getOrder } from "./lib/money.ts";

interface LedgerPage {
  items: LedgerEntry[];
  next_cursor: string | null;
  summary: Summary;
}

function ledgerReq(token: string, orgId: string, query = ""): Promise<Res<LedgerPage>> {
  return api<LedgerPage>("GET", `/api/orgs/${orgId}/ledger${query}`, { token });
}

async function ledgerWalk(token: string, orgId: string, limit = 100): Promise<{ entries: LedgerEntry[]; summaries: Summary[] }> {
  const entries: LedgerEntry[] = [];
  const summaries: Summary[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < 500; i++) {
    const q: string = `?limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const page = expectOk(await ledgerReq(token, orgId, q));
    entries.push(...page.items);
    summaries.push(page.summary);
    cursor = page.next_cursor;
    if (!cursor) return { entries, summaries };
  }
  return assert.fail("ledger: more than 500 pages");
}

function totals(entries: LedgerEntry[]): Summary {
  const gross = entries.filter((e) => e.type === "payment").reduce((s, e) => s + e.amount_cents, 0);
  const refunded = entries.filter((e) => e.type === "refund").reduce((s, e) => s + e.amount_cents, 0);
  return { gross_cents: gross, refunded_cents: refunded, net_cents: gross - refunded };
}

function summaryOf(s: Summary): Summary {
  return { gross_cents: s.gross_cents, refunded_cents: s.refunded_cents, net_cents: s.net_cents };
}

function buy(tw: TeamWorld, key: EventKey, quantity = 1): Promise<OrderBody> {
  const p = tw.events[key];
  return paidOrder(tw.buyer.token, p.event.id, [{ ticket_type_id: p.tt.id, quantity }]);
}

async function buyAll(tw: TeamWorld): Promise<Record<EventKey, OrderBody>> {
  const [none, toronto, music, sports, jazz] = await Promise.all([buy(tw, "none", 1), buy(tw, "toronto", 2), buy(tw, "music", 3), buy(tw, "sports", 4), buy(tw, "jazz", 5)]);
  return { none, toronto, music, sports, jazz };
}

function orderIds(entries: LedgerEntry[]): string[] {
  return [...new Set(entries.map((e) => e.order_id))].sort();
}

function idsOf(orders: Record<EventKey, OrderBody>, keys: EventKey[]): string[] {
  return keys.map((k) => orders[k].order.id).sort();
}

function moveEvent(token: string, orgId: string, eventId: string, teamId: string | null): Promise<Res<unknown>> {
  return api("PATCH", `/api/orgs/${orgId}/events/${eventId}`, { token, body: { team_id: teamId } });
}

async function freshStaff(tw: TeamWorld): Promise<Account> {
  const a = await register();
  await addMember(tw.owner.token, tw.org.id, a.email, "staff");
  return a;
}

describe("team leads: refunds", () => {
  test("C-602 C-648 C-677 C-671 a lead refunds an order of an event of their team: 201, partially_refunded then refunded", async () => {
    const tw = await teamWorld();
    const o = await buy(tw, "music", 2);
    const [t0, t1] = o.tickets;
    assert.ok(t0 && t1);
    const first = expectOk(await refundReq(tw.people.leadMusic.token, tw.org.id, o.order.id, [t0.id]), 201);
    assert.equal(first.order.status, "partially_refunded");
    assert.equal(first.refund.amount_cents, t0.price_cents);
    const second = expectOk(await refundReq(tw.people.leadMusic.token, tw.org.id, o.order.id, [t1.id]), 201);
    assert.equal(second.order.status, "refunded");
    const read = await getOrder(tw.buyer.token, o.order.id);
    assert.equal(read.order.status, "refunded");
    assert.ok(read.tickets.every((t) => t.status === "void"));
  });

  test("C-594 C-648 C-677 a lead of an ancestor team refunds orders of every descendant team's event", async () => {
    const tw = await teamWorld();
    for (const key of ["toronto", "music", "sports", "jazz"] as EventKey[]) {
      const o = await buy(tw, key);
      const res = expectOk(await refundReq(tw.people.leadToronto.token, tw.org.id, o.order.id, o.tickets.map((t) => t.id)), 201);
      assert.equal(res.order.status, "refunded", `refund of the ${key} order`);
    }
    const jazz = await buy(tw, "jazz");
    expectOk(await refundReq(tw.people.leadMusic.token, tw.org.id, jazz.order.id, jazz.tickets.map((t) => t.id)), 201);
  });

  test("C-605 C-671 a lead refunding an order of an event they cover but do not lead is 403 and nothing is refunded", async () => {
    const tw = await teamWorld();
    await addTeamMember(tw.owner.token, tw.org.id, tw.teams.music.id, tw.people.leadSports.user.id, "member");
    const o = await buy(tw, "music");
    expectError(await refundReq(tw.people.leadSports.token, tw.org.id, o.order.id, o.tickets.map((t) => t.id)), 403, "forbidden");
    const read = await getOrder(tw.buyer.token, o.order.id);
    assert.equal(read.order.status, "paid");
    assert.ok(read.tickets.every((t) => t.status === "valid"));
  });

  test("C-595 C-605 nobody leads an event with no team: a lead's refund there is 403", async () => {
    const tw = await teamWorld();
    const o = await buy(tw, "none");
    for (const lead of [tw.people.leadToronto, tw.people.leadMusic, tw.people.leadSports]) {
      expectError(await refundReq(lead.token, tw.org.id, o.order.id, o.tickets.map((t) => t.id)), 403, "forbidden");
    }
    assert.equal((await getOrder(tw.buyer.token, o.order.id)).order.status, "paid");
  });

  test("C-600 C-610 C-674 a lead refunding an order of an event they do not cover is 404, never 403", async () => {
    const tw = await teamWorld();
    const cases: [Account, EventKey][] = [
      [tw.people.leadMusic, "sports"],
      [tw.people.leadMusic, "toronto"],
      [tw.people.leadSports, "music"],
      [tw.people.leadSports, "jazz"],
      [tw.people.leadSports, "toronto"],
    ];
    for (const [lead, key] of cases) {
      const o = await buy(tw, key);
      expectError(await refundReq(lead.token, tw.org.id, o.order.id, o.tickets.map((t) => t.id)), 404, "not_found");
      assert.equal((await getOrder(tw.buyer.token, o.order.id)).order.status, "paid");
    }
  });

  test("C-606 C-671 C-677 team members and staff in no team get 403 on refunds of events they see", async () => {
    const tw = await teamWorld();
    const cases: [Account, EventKey][] = [
      [tw.people.memberMusic, "music"],
      [tw.people.memberMusic, "jazz"],
      [tw.people.memberToronto, "jazz"],
      [tw.people.memberJazz, "jazz"],
      [tw.people.memberJazz, "none"],
      [tw.people.plain, "music"],
      [tw.people.plain, "none"],
    ];
    for (const [who, key] of cases) {
      const o = await buy(tw, key);
      expectError(await refundReq(who.token, tw.org.id, o.order.id, o.tickets.map((t) => t.id)), 403, "forbidden");
      assert.equal((await getOrder(tw.buyer.token, o.order.id)).order.status, "paid");
    }
  });

  test("C-598 C-597 C-677 an owner who is also a team member still refunds orders of every team and of no team", async () => {
    const tw = await teamWorld();
    await addTeamMember(tw.owner.token, tw.org.id, tw.teams.sports.id, tw.owner.user.id, "member");
    for (const key of ["none", "music", "toronto", "sports"] as EventKey[]) {
      const o = await buy(tw, key);
      expectOk(await refundReq(tw.owner.token, tw.org.id, o.order.id, o.tickets.map((t) => t.id)), 201);
    }
  });

  test("C-648 C-605 a lead whose lead membership was removed can no longer refund that team's orders", async () => {
    const tw = await teamWorld();
    const o = await buy(tw, "sports");
    expectStatus(await removeTeamMemberReq(tw.owner.token, tw.org.id, tw.teams.sports.id, tw.people.leadSports.user.id), 204);
    expectError(await refundReq(tw.people.leadSports.token, tw.org.id, o.order.id, o.tickets.map((t) => t.id)), 403, "forbidden");
    await addTeamMember(tw.owner.token, tw.org.id, tw.teams.sports.id, tw.people.leadSports.user.id, "lead");
    expectOk(await refundReq(tw.people.leadSports.token, tw.org.id, o.order.id, o.tickets.map((t) => t.id)), 201);
  });
});

describe("team leads: ledger", () => {
  test("C-603 C-649 C-678 a lead's ledger holds only the payment and refund entries of events they lead", async () => {
    const tw = await teamWorld();
    const orders = await buyAll(tw);
    expectOk(await refundReq(tw.owner.token, tw.org.id, orders.music.order.id, [orders.music.tickets[0]?.id ?? ""]), 201);
    expectOk(await refundReq(tw.owner.token, tw.org.id, orders.none.order.id, [orders.none.tickets[0]?.id ?? ""]), 201);
    const expect: [Account, EventKey[]][] = [
      [tw.people.leadMusic, ["music", "jazz"]],
      [tw.people.leadSports, ["sports"]],
      [tw.people.leadToronto, ["toronto", "music", "sports", "jazz"]],
    ];
    for (const [lead, keys] of expect) {
      const { entries } = await ledgerWalk(lead.token, tw.org.id);
      assert.deepEqual(orderIds(entries), idsOf(orders, keys), `ledger orders for a lead of ${keys.join(",")}`);
      for (const k of keys) {
        assert.ok(entries.some((e) => e.order_id === orders[k].order.id && e.type === "payment"), `payment entry of the ${k} order`);
      }
      assert.equal(entries.some((e) => e.type === "refund" && e.order_id === orders.music.order.id), keys.includes("music"));
    }
  });

  test("C-597 C-678 C-679 the owner's ledger still covers every event of the org", async () => {
    const tw = await teamWorld();
    const orders = await buyAll(tw);
    const { entries, summaries } = await ledgerWalk(tw.owner.token, tw.org.id);
    assert.deepEqual(orderIds(entries), idsOf(orders, ["none", "toronto", "music", "sports", "jazz"]));
    assert.deepEqual(summaryOf(summaries[0] as Summary), totals(entries));
  });

  test("C-650 C-679 a lead's summary covers exactly their entries, the same on every page", async () => {
    const tw = await teamWorld();
    const orders = await buyAll(tw);
    expectOk(await refundReq(tw.owner.token, tw.org.id, orders.jazz.order.id, [orders.jazz.tickets[0]?.id ?? "", orders.jazz.tickets[1]?.id ?? ""]), 201);
    expectOk(await refundReq(tw.owner.token, tw.org.id, orders.sports.order.id, [orders.sports.tickets[0]?.id ?? ""]), 201);
    const { entries, summaries } = await ledgerWalk(tw.people.leadMusic.token, tw.org.id, 1);
    assert.ok(summaries.length >= 3, `expected one page per entry, got ${summaries.length} pages`);
    const want = totals(entries);
    assert.equal(want.gross_cents, orders.music.order.total_cents + orders.jazz.order.total_cents);
    assert.equal(want.refunded_cents, (orders.jazz.tickets[0]?.price_cents ?? 0) + (orders.jazz.tickets[1]?.price_cents ?? 0));
    for (const s of summaries) assert.deepEqual(summaryOf(s), want);
    const owner = await ledgerWalk(tw.owner.token, tw.org.id);
    assert.ok((owner.summaries[0]?.gross_cents ?? 0) > want.gross_cents, "the owner's summary covers more than the lead's");
  });

  test("C-649 C-650 C-679 a lead of a team with no events gets an empty ledger and a zero summary", async () => {
    const tw = await teamWorld();
    await buyAll(tw);
    const empty = await createTeam(tw.owner.token, tw.org.id, tw.teams.toronto.id, "Empty");
    const lead = await freshStaff(tw);
    await addTeamMember(tw.owner.token, tw.org.id, empty.id, lead.user.id, "lead");
    const page = expectOk(await ledgerReq(lead.token, tw.org.id));
    assert.deepEqual(page.items, []);
    assert.equal(page.next_cursor, null);
    assert.deepEqual(summaryOf(page.summary), { gross_cents: 0, refunded_cents: 0, net_cents: 0 });
  });

  test("C-606 C-671 C-678 team members and staff in no team get 403 on the ledger", async () => {
    const tw = await teamWorld();
    await buy(tw, "music");
    for (const who of [tw.people.memberMusic, tw.people.memberToronto, tw.people.memberJazz, tw.people.memberSports, tw.people.plain]) {
      expectError(await ledgerReq(who.token, tw.org.id), 403, "forbidden");
    }
  });

  test("C-678 C-671 a former lead, removed from their team by the owner, gets 403 on the ledger", async () => {
    const tw = await teamWorld();
    await buy(tw, "sports");
    expectOk(await ledgerReq(tw.people.leadSports.token, tw.org.id));
    expectStatus(await removeTeamMemberReq(tw.owner.token, tw.org.id, tw.teams.sports.id, tw.people.leadSports.user.id), 204);
    expectError(await ledgerReq(tw.people.leadSports.token, tw.org.id), 403, "forbidden");
  });

  test("C-649 C-650 C-617 moving an event to another lead's team moves its entries into that lead's ledger", async () => {
    const tw = await teamWorld();
    const o = await buy(tw, "sports", 2);
    const before = await ledgerWalk(tw.people.leadMusic.token, tw.org.id);
    assert.ok(!before.entries.some((e) => e.order_id === o.order.id));
    expectOk(await moveEvent(tw.owner.token, tw.org.id, tw.events.sports.event.id, tw.teams.music.id));
    const music = await ledgerWalk(tw.people.leadMusic.token, tw.org.id);
    assert.ok(music.entries.some((e) => e.order_id === o.order.id && e.type === "payment"), "the moved event's payment is in the new lead's ledger");
    assert.equal(music.summaries[0]?.gross_cents, before.summaries[0] ? before.summaries[0].gross_cents + o.order.total_cents : o.order.total_cents);
    const sports = await ledgerWalk(tw.people.leadSports.token, tw.org.id);
    assert.ok(!sports.entries.some((e) => e.order_id === o.order.id), "the old lead no longer sees it");
    assert.deepEqual(summaryOf(sports.summaries[0] as Summary), totals(sports.entries));
  });
});
