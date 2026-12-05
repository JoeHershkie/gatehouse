import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { addTeamMember, buildEvent, buildTeam, buildTicketType, setEventTeam } from "../../../src/shared/builders.ts";
import type { EventRow, TeamRow, TicketTypeRow } from "../../../src/shared/serialize.ts";
import { actor, buy, call, errorCode, member, shop, startHarness, type Actor, type Harness, type OrderBody, type Shop } from "./fixture.ts";

let h: Harness;
before(async () => {
  h = await startHarness();
});
after(() => h.close());

interface ListBody<T> {
  items: T[];
  next_cursor: string | null;
}

interface TeamOrg {
  s: Shop;
  toronto: TeamRow;
  music: TeamRow;
  sports: TeamRow;
  events: { none: EventRow; toronto: EventRow; music: EventRow; sports: EventRow };
}

async function teamOrg(): Promise<TeamOrg> {
  const s = await shop(h.db);
  const toronto = await buildTeam(h.db, s.org.id, null, "Toronto");
  const music = await buildTeam(h.db, s.org.id, toronto, "Music");
  const sports = await buildTeam(h.db, s.org.id, toronto, "Sports");
  const inTeam = async (team: TeamRow) => {
    const e = await buildEvent(h.db, s.org.id);
    await setEventTeam(h.db, e.id, team.id);
    return e;
  };
  return { s, toronto, music, sports, events: { none: s.event, toronto: await inTeam(toronto), music: await inTeam(music), sports: await inTeam(sports) } };
}

async function typeOf(event: EventRow): Promise<TicketTypeRow> {
  return buildTicketType(h.db, event.id, { quantity: 50 });
}

async function pendingOrder(event: EventRow, buyer?: Actor): Promise<{ id: string; buyer: Actor }> {
  const b = buyer ?? (await actor(h.db));
  const tt = await typeOf(event);
  const res = await buy(h.app, b, event.id, [{ ticket_type_id: tt.id, quantity: 1 }]);
  assert.equal(res.statusCode, 201);
  return { id: res.json<OrderBody>().order.id, buyer: b };
}

async function staffIn(org: TeamOrg, team: TeamRow, role: "lead" | "member" = "member"): Promise<Actor> {
  const a = await member(h.db, org.s.org.id, "staff");
  await addTeamMember(h.db, team, a.user.id, role);
  return a;
}

test("staff in a team read orders only for events they cover; others are 404 on read, pay and cancel", async () => {
  const t = await teamOrg();
  const musicStaff = await staffIn(t, t.music);
  const seen = [t.events.none, t.events.music];
  const unseen = [t.events.toronto, t.events.sports];
  for (const e of seen) {
    const o = await pendingOrder(e);
    const read = await call(h.app, musicStaff, "GET", `/api/orders/${o.id}`);
    assert.equal(read.statusCode, 200, `covered event ${e.id}`);
    assert.equal(read.json<OrderBody>().order.id, o.id);
    for (const action of ["pay", "cancel"]) {
      const res = await call(h.app, musicStaff, "POST", `/api/orders/${o.id}/${action}`, action === "pay" ? { card_number: "4242424242424242" } : undefined);
      assert.equal(res.statusCode, 403, `${action} on a covered event`);
      assert.equal(errorCode(res), "forbidden");
    }
  }
  for (const e of unseen) {
    const o = await pendingOrder(e);
    const read = await call(h.app, musicStaff, "GET", `/api/orders/${o.id}`);
    assert.equal(read.statusCode, 404, `unseen event ${e.id}`);
    assert.equal(errorCode(read), "not_found");
    for (const action of ["pay", "cancel"]) {
      const res = await call(h.app, musicStaff, "POST", `/api/orders/${o.id}/${action}`, action === "pay" ? { card_number: "4242424242424242" } : undefined);
      assert.equal(res.statusCode, 404, `${action} on an unseen event`);
      assert.equal(errorCode(res), "not_found");
    }
    assert.equal((await call(h.app, o.buyer, "GET", `/api/orders/${o.id}`)).json<OrderBody>().order.status, "pending");
  }
});

test("a parent team's member covers child team events; a lead's access to orders is the same as a member's", async () => {
  const t = await teamOrg();
  const torontoMember = await staffIn(t, t.toronto);
  const musicLead = await staffIn(t, t.music, "lead");
  for (const e of [t.events.toronto, t.events.music, t.events.sports, t.events.none]) {
    const o = await pendingOrder(e);
    assert.equal((await call(h.app, torontoMember, "GET", `/api/orders/${o.id}`)).statusCode, 200);
  }
  for (const [e, code] of [
    [t.events.music, 200],
    [t.events.none, 200],
    [t.events.toronto, 404],
    [t.events.sports, 404],
  ] as const) {
    const o = await pendingOrder(e);
    assert.equal((await call(h.app, musicLead, "GET", `/api/orders/${o.id}`)).statusCode, code);
  }
});

test("staff in no team and an owner in a team see every order of the org", async () => {
  const t = await teamOrg();
  const loose = await member(h.db, t.s.org.id, "staff");
  await addTeamMember(h.db, t.music, t.s.owner.user.id, "member");
  for (const e of [t.events.toronto, t.events.sports, t.events.music, t.events.none]) {
    const o = await pendingOrder(e);
    assert.equal((await call(h.app, loose, "GET", `/api/orders/${o.id}`)).statusCode, 200);
    assert.equal((await call(h.app, t.s.owner, "GET", `/api/orders/${o.id}`)).statusCode, 200);
  }
});

test("the org order list keeps only orders for events the caller covers, and pages over that filter", async () => {
  const t = await teamOrg();
  const none = await pendingOrder(t.events.none);
  const toronto = await pendingOrder(t.events.toronto);
  const music1 = await pendingOrder(t.events.music);
  const sports = await pendingOrder(t.events.sports);
  const music2 = await pendingOrder(t.events.music);
  const ids = async (who: Actor, query = ""): Promise<ListBody<{ id: string }>> => {
    const res = await call(h.app, who, "GET", `/api/orgs/${t.s.org.id}/orders${query}`);
    assert.equal(res.statusCode, 200);
    return res.json<ListBody<{ id: string }>>();
  };
  const musicStaff = await staffIn(t, t.music);
  assert.deepEqual(
    (await ids(musicStaff)).items.map((o) => o.id),
    [none.id, music1.id, music2.id],
  );
  const first = await ids(musicStaff, "?limit=2");
  assert.deepEqual(
    first.items.map((o) => o.id),
    [none.id, music1.id],
  );
  assert.ok(first.next_cursor);
  const second = await ids(musicStaff, `?limit=2&cursor=${encodeURIComponent(first.next_cursor)}`);
  assert.deepEqual(
    second.items.map((o) => o.id),
    [music2.id],
  );
  assert.equal(second.next_cursor, null);
  const torontoStaff = await staffIn(t, t.toronto);
  const all = [none.id, toronto.id, music1.id, sports.id, music2.id];
  assert.deepEqual(
    (await ids(torontoStaff)).items.map((o) => o.id),
    all,
  );
  assert.deepEqual(
    (await ids(await member(h.db, t.s.org.id, "staff"))).items.map((o) => o.id),
    all,
  );
  assert.deepEqual(
    (await ids(t.s.owner)).items.map((o) => o.id),
    all,
  );
});

test("a buyer in a team reads, pays and cancels their own orders for events they do not cover, and lists them", async () => {
  const t = await teamOrg();
  const buyer = await staffIn(t, t.music);
  const paid = await pendingOrder(t.events.sports, buyer);
  const read = await call(h.app, buyer, "GET", `/api/orders/${paid.id}`);
  assert.equal(read.statusCode, 200);
  const pay = await call(h.app, buyer, "POST", `/api/orders/${paid.id}/pay`, { card_number: "4242424242424242" });
  assert.equal(pay.statusCode, 200);
  assert.ok(pay.json<OrderBody>().tickets[0]?.code);
  const afterPay = await call(h.app, buyer, "GET", `/api/orders/${paid.id}`);
  assert.equal(afterPay.json<OrderBody>().order.status, "paid");
  assert.ok(afterPay.json<OrderBody>().tickets[0]?.code);
  const cancelled = await pendingOrder(t.events.toronto, buyer);
  const cancel = await call(h.app, buyer, "POST", `/api/orders/${cancelled.id}/cancel`);
  assert.equal(cancel.statusCode, 200);
  assert.equal(cancel.json<OrderBody>().order.status, "cancelled");
  const mine = (await call(h.app, buyer, "GET", "/api/me/orders")).json<ListBody<{ id: string }>>();
  assert.deepEqual(
    mine.items.map((o) => o.id),
    [paid.id, cancelled.id],
  );
  const tickets = (await call(h.app, buyer, "GET", "/api/me/tickets")).json<ListBody<{ order_id: string }>>();
  assert.deepEqual(
    tickets.items.map((x) => x.order_id),
    [paid.id],
  );
  const orgList = (await call(h.app, buyer, "GET", `/api/orgs/${t.s.org.id}/orders`)).json<ListBody<{ id: string }>>();
  assert.deepEqual(orgList.items, []);
});
