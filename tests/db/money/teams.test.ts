import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";
import { issueToken } from "../../../src/shared/auth.ts";
import { addMember, addTeamMember, buildEvent, buildTeam, buildTicketType, buildUser, setEventTeam } from "../../../src/shared/builders.ts";
import { one } from "../../../src/shared/db.ts";
import type { Role, TeamRole } from "../../../src/shared/types.ts";
import type { EventRow, TeamRow, TicketTypeRow } from "../../../src/shared/serialize.ts";
import { testPool } from "../helpers.ts";
import { bearer, buildPaidOrder, buildWorld, buyAndPay, startApp, type PaidOrder, type World } from "./fixtures.ts";

const db = testPool();
let app: FastifyInstance;
before(async () => {
  app = await startApp(db);
});
after(async () => {
  await app.close();
  await db.end();
});

interface Scene {
  w: World;
  toronto: TeamRow;
  music: TeamRow;
  sports: TeamRow;
  empty: TeamRow;
  musicEvent: { event: EventRow; tt: TicketTypeRow };
  sportsEvent: { event: EventRow; tt: TicketTypeRow };
  noTeamEvent: { event: EventRow; tt: TicketTypeRow };
  tokens: Record<"leadMusic" | "leadToronto" | "leadSports" | "leadEmpty" | "memberToronto" | "ownerInMusic", string>;
}

async function teamUser(w: World, role: Role, teams: [TeamRow, TeamRole][]): Promise<string> {
  const user = await buildUser(db);
  await addMember(db, w.org.id, user.id, role);
  for (const [team, teamRole] of teams) await addTeamMember(db, team, user.id, teamRole);
  return issueToken(db, user.id);
}

async function eventIn(w: World, team: TeamRow | null, priceCents: number): Promise<{ event: EventRow; tt: TicketTypeRow }> {
  const event = await buildEvent(db, w.org.id);
  await setEventTeam(db, event.id, team?.id ?? null);
  return { event, tt: await buildTicketType(db, event.id, { priceCents }) };
}

/** Toronto > Music, Toronto > Sports and an empty root team, one event in Music, one in Sports and one in no team. */
async function buildScene(): Promise<Scene> {
  const w = await buildWorld(db);
  const toronto = await buildTeam(db, w.org.id, null, "Toronto");
  const music = await buildTeam(db, w.org.id, toronto, "Music");
  const sports = await buildTeam(db, w.org.id, toronto, "Sports");
  const empty = await buildTeam(db, w.org.id, null, "Empty");
  return {
    w,
    toronto,
    music,
    sports,
    empty,
    musicEvent: await eventIn(w, music, 1000),
    sportsEvent: await eventIn(w, sports, 2000),
    noTeamEvent: await eventIn(w, null, 4000),
    tokens: {
      leadMusic: await teamUser(w, "staff", [[music, "lead"]]),
      leadToronto: await teamUser(w, "staff", [[toronto, "lead"]]),
      leadSports: await teamUser(w, "staff", [[sports, "lead"]]),
      leadEmpty: await teamUser(w, "staff", [[empty, "lead"]]),
      memberToronto: await teamUser(w, "staff", [[toronto, "member"]]),
      ownerInMusic: await teamUser(w, "owner", [[music, "member"]]),
    },
  };
}

const paid = (s: Scene, e: { event: EventRow; tt: TicketTypeRow }, quantity: number): Promise<PaidOrder> =>
  buildPaidOrder(db, { org: s.w.org, buyer: s.w.buyer, ...e }, quantity);

let keySeq = 0;
function refund(s: Scene, token: string, order: PaidOrder, ticketIds: unknown = order.ticketIds.slice(0, 1)) {
  return app.inject({
    method: "POST",
    url: `/api/orgs/${s.w.org.id}/orders/${order.id}/refunds`,
    headers: { ...bearer(token), "idempotency-key": `teams-${Date.now()}-${++keySeq}` },
    payload: { ticket_ids: ticketIds },
  });
}

const errorCode = (res: { json: () => unknown }) => (res.json() as { error: { code: string } }).error.code;

test("refunds: a lead of the event's team or an ancestor gets 201; covered but not led is 403; not covered is 404", async () => {
  const s = await buildScene();
  const music = await paid(s, s.musicEvent, 4);
  const sports = await paid(s, s.sportsEvent, 2);
  const noTeam = await paid(s, s.noTeamEvent, 2);

  assert.equal((await refund(s, s.tokens.leadMusic, music, [music.ticketIds[0]])).statusCode, 201);
  assert.equal((await refund(s, s.tokens.leadToronto, music, [music.ticketIds[1]])).statusCode, 201);
  assert.equal((await refund(s, s.tokens.leadToronto, sports, [sports.ticketIds[0]])).statusCode, 201);
  assert.equal((await refund(s, s.tokens.ownerInMusic, sports, [sports.ticketIds[1]])).statusCode, 201);

  for (const [token, order, status] of [
    [s.tokens.leadMusic, sports, 404],
    [s.tokens.leadEmpty, music, 404],
    [s.tokens.leadMusic, noTeam, 403],
    [s.tokens.leadToronto, noTeam, 403],
    [s.tokens.memberToronto, music, 403],
    [s.w.staffToken, music, 403],
  ] as const) {
    const res = await refund(s, token, order, [order.ticketIds.at(-1)]);
    assert.equal(res.statusCode, status);
    assert.equal(errorCode(res), status === 404 ? "not_found" : "forbidden");
  }
  const live = await one<{ n: number }>(db, "SELECT count(*)::int AS n FROM tickets WHERE order_id = ANY($1::text[]) AND status = 'valid'", [
    [music.id, noTeam.id],
  ]);
  assert.equal(live?.n, 4);
});

test("refunds: a hidden order is 404 and a covered one 403 before the body is read; a lead's 400 comes after access", async () => {
  const s = await buildScene();
  const sports = await paid(s, s.sportsEvent, 1);
  const noTeam = await paid(s, s.noTeamEvent, 1);
  const music = await paid(s, s.musicEvent, 1);
  assert.equal((await refund(s, s.tokens.leadMusic, sports, "not a list")).statusCode, 404);
  assert.equal((await refund(s, s.tokens.leadMusic, noTeam, "not a list")).statusCode, 403);
  assert.equal((await refund(s, s.tokens.leadMusic, music, "not a list")).statusCode, 400);
  assert.equal((await refund(s, s.tokens.leadMusic, music, [])).statusCode, 400);
});

test("refunds follow the event's current team: moving the event moves the right to refund", async () => {
  const s = await buildScene();
  const order = await paid(s, s.musicEvent, 2);
  await setEventTeam(db, s.musicEvent.event.id, s.sports.id);
  assert.equal((await refund(s, s.tokens.leadMusic, order)).statusCode, 404);
  assert.equal((await refund(s, s.tokens.leadSports, order)).statusCode, 201);
});

interface LedgerBody {
  items: { order_id: string; type: string; amount_cents: number }[];
  next_cursor: string | null;
  summary: { gross_cents: number; refunded_cents: number; net_cents: number; fees_cents: number; tax_cents: number };
}

async function readLedger(s: Scene, token: string, limit = 100): Promise<{ status: number; pages: LedgerBody[] }> {
  const pages: LedgerBody[] = [];
  let cursor: string | null = null;
  do {
    const url: string = `/api/orgs/${s.w.org.id}/ledger?limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const res = await app.inject({ method: "GET", url, headers: bearer(token) });
    if (res.statusCode !== 200) return { status: res.statusCode, pages };
    const body: LedgerBody = res.json<LedgerBody>();
    pages.push(body);
    cursor = body.next_cursor;
  } while (cursor);
  return { status: 200, pages };
}

test("ledger: an owner sees the whole org; a lead only entries of events they lead, with the summary over the same entries on every page", async () => {
  const s = await buildScene();
  const music = await paid(s, s.musicEvent, 3);
  const sports = await paid(s, s.sportsEvent, 1);
  const noTeam = await paid(s, s.noTeamEvent, 1);
  assert.equal((await refund(s, s.w.ownerToken, music)).statusCode, 201);
  assert.equal((await refund(s, s.w.ownerToken, noTeam)).statusCode, 201);

  const cases: [string, string, [string, string, number][], LedgerBody["summary"]][] = [
    [
      "owner",
      s.w.ownerToken,
      [
        [music.id, "payment", 3000],
        [sports.id, "payment", 2000],
        [noTeam.id, "payment", 4000],
        [music.id, "refund", 1000],
        [noTeam.id, "refund", 4000],
      ],
      { gross_cents: 9000, refunded_cents: 5000, net_cents: 4000, fees_cents: 0, tax_cents: 0 },
    ],
    ["owner in a team", s.tokens.ownerInMusic, [], { gross_cents: 9000, refunded_cents: 5000, net_cents: 4000, fees_cents: 0, tax_cents: 0 }],
    [
      "lead of Music",
      s.tokens.leadMusic,
      [
        [music.id, "payment", 3000],
        [music.id, "refund", 1000],
      ],
      { gross_cents: 3000, refunded_cents: 1000, net_cents: 2000, fees_cents: 0, tax_cents: 0 },
    ],
    [
      "lead of Toronto",
      s.tokens.leadToronto,
      [
        [music.id, "payment", 3000],
        [sports.id, "payment", 2000],
        [music.id, "refund", 1000],
      ],
      { gross_cents: 5000, refunded_cents: 1000, net_cents: 4000, fees_cents: 0, tax_cents: 0 },
    ],
    ["lead of an empty team", s.tokens.leadEmpty, [], { gross_cents: 0, refunded_cents: 0, net_cents: 0, fees_cents: 0, tax_cents: 0 }],
  ];
  for (const [who, token, entries, summary] of cases) {
    const { status, pages } = await readLedger(s, token, 1);
    assert.equal(status, 200, who);
    for (const page of pages) assert.deepEqual(page.summary, summary, who);
    if (who === "owner in a team") continue;
    assert.deepEqual(
      pages.flatMap((p) => p.items.map((e) => [e.order_id, e.type, e.amount_cents])),
      entries,
      who,
    );
  }
});

test("ledger: staff who lead no team get 403 whether or not they are in a team, before the query is read", async () => {
  const s = await buildScene();
  for (const token of [s.tokens.memberToronto, s.w.staffToken]) {
    const res = await app.inject({ method: "GET", url: `/api/orgs/${s.w.org.id}/ledger?limit=0`, headers: bearer(token) });
    assert.equal(res.statusCode, 403);
    assert.equal(errorCode(res), "forbidden");
  }
  const lead = await app.inject({ method: "GET", url: `/api/orgs/${s.w.org.id}/ledger?limit=0`, headers: bearer(s.tokens.leadMusic) });
  assert.equal(lead.statusCode, 400);
});

test("ledger: moving an event moves its entries into the new lead's ledger", async () => {
  const s = await buildScene();
  const music = await paid(s, s.musicEvent, 2);
  await setEventTeam(db, s.musicEvent.event.id, s.sports.id);
  const before = await readLedger(s, s.tokens.leadMusic);
  assert.deepEqual(before.pages[0]?.items, []);
  const after = await readLedger(s, s.tokens.leadSports);
  assert.deepEqual(
    after.pages[0]?.items.map((e) => e.order_id),
    [music.id],
  );
  assert.deepEqual(after.pages[0]?.summary, { gross_cents: 2000, refunded_cents: 0, net_cents: 2000, fees_cents: 0, tax_cents: 0 });
});

const cancel = (s: Scene, token: string, eventId: string) =>
  app.inject({ method: "POST", url: `/api/orgs/${s.w.org.id}/events/${eventId}/cancel`, headers: bearer(token) });

test("cancel: an uncovered event is 404 even for a lead; a covered one is 403 for anyone but an owner; an owner in a team cancels any event", async () => {
  const s = await buildScene();
  for (const [token, eventId, status] of [
    [s.tokens.leadMusic, s.sportsEvent.event.id, 404],
    [s.tokens.leadEmpty, s.musicEvent.event.id, 404],
    [s.tokens.leadMusic, s.musicEvent.event.id, 403],
    [s.tokens.leadToronto, s.sportsEvent.event.id, 403],
    [s.tokens.leadMusic, s.noTeamEvent.event.id, 403],
    [s.tokens.memberToronto, s.musicEvent.event.id, 403],
    [s.w.staffToken, s.sportsEvent.event.id, 403],
  ] as const) {
    const res = await cancel(s, token, eventId);
    assert.equal(res.statusCode, status);
    assert.equal(errorCode(res), status === 404 ? "not_found" : "forbidden");
  }
  const statuses = await one<{ n: number }>(db, "SELECT count(*)::int AS n FROM events WHERE org_id = $1 AND status = 'cancelled'", [s.w.org.id]);
  assert.equal(statuses?.n, 0);
  const res = await cancel(s, s.tokens.ownerInMusic, s.sportsEvent.event.id);
  assert.equal(res.statusCode, 200);
  assert.equal(res.json<{ event: { status: string; team_id: string | null } }>().event.status, "cancelled");
  assert.equal(res.json<{ event: { status: string; team_id: string | null } }>().event.team_id, s.sports.id);
});

test("cancel: a malformed body from a lead on an uncovered event is still 404", async () => {
  const s = await buildScene();
  const res = await app.inject({
    method: "POST",
    url: `/api/orgs/${s.w.org.id}/events/${s.sportsEvent.event.id}/cancel`,
    headers: { ...bearer(s.tokens.leadMusic), "content-type": "application/json" },
    payload: "{not json",
  });
  assert.equal(res.statusCode, 404);
});

test("concurrent refunds by two leads and the owner, racing payments: every scoped ledger balances and the leads' ledgers add up", async () => {
  const s = await buildScene();
  const scopes = [
    { e: s.musicEvent, token: s.tokens.leadMusic },
    { e: s.sportsEvent, token: s.tokens.leadSports },
    { e: s.noTeamEvent, token: s.w.ownerToken },
  ];
  const orders = await Promise.all(scopes.map(async (sc) => Promise.all(Array.from({ length: 6 }, () => paid(s, sc.e, 2)))));
  const results = await Promise.all([
    ...scopes.flatMap((sc, i) => (orders[i] ?? []).map((o) => refund(s, sc.token, o, [o.ticketIds[0]]))),
    ...scopes.flatMap((sc) => Array.from({ length: 3 }, () => buyAndPay(app, { ...s.w, event: sc.e.event, tt: sc.e.tt }, 1))),
  ]);
  assert.ok(results.slice(0, 18).every((r) => "statusCode" in r && r.statusCode === 201));

  const summary = async (token: string) => {
    const { status, pages } = await readLedger(s, token, 7);
    assert.equal(status, 200);
    const items = pages.flatMap((p) => p.items);
    const gross = items.filter((e) => e.type === "payment").reduce((n, e) => n + e.amount_cents, 0);
    const refunded = items.filter((e) => e.type === "refund").reduce((n, e) => n + e.amount_cents, 0);
    for (const p of pages) assert.deepEqual(p.summary, { gross_cents: gross, refunded_cents: refunded, net_cents: gross - refunded, fees_cents: 0, tax_cents: 0 });
    return { gross, refunded };
  };
  const music = await summary(s.tokens.leadMusic);
  const sports = await summary(s.tokens.leadSports);
  const toronto = await summary(s.tokens.leadToronto);
  const owner = await summary(s.w.ownerToken);
  assert.deepEqual(music, { gross: 6 * 2000 + 3 * 1000, refunded: 6 * 1000 });
  assert.deepEqual(sports, { gross: 6 * 4000 + 3 * 2000, refunded: 6 * 2000 });
  assert.deepEqual(toronto, { gross: music.gross + sports.gross, refunded: music.refunded + sports.refunded });
  assert.deepEqual(owner, { gross: toronto.gross + 6 * 8000 + 3 * 4000, refunded: toronto.refunded + 6 * 4000 });
});
