import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { buildTicketType } from "../../../src/shared/builders.ts";
import { many, one, withTx } from "../../../src/shared/db.ts";
import { releaseUnits } from "../../../src/modules/orders/inventory.ts";
import { sweepExpiredOnce } from "../../../src/modules/orders/expiry.ts";
import {
  HOLD_SECONDS,
  actor,
  backdate,
  buy,
  call,
  counters,
  errorCode,
  shop,
  startHarness,
  type Actor,
  type Harness,
  type OrderBody,
  type Shop,
} from "./fixture.ts";

let h: Harness;
before(async () => {
  h = await startHarness();
});
after(() => h.close());

const wl = (s: Shop, ttId = s.tt.id) => `/api/events/${s.event.id}/ticket-types/${ttId}/waitlist`;

async function soldOut(priceCents = 1000) {
  const s = await shop(h.db, { quantity: 1, priceCents });
  const holder = await actor(h.db);
  const res = await buy(h.app, holder, s.event.id, [{ ticket_type_id: s.tt.id, quantity: 1 }]);
  return { ...s, holder, holdId: res.json<OrderBody>().order.id };
}

async function ordersOf(a: Actor) {
  return many<{ id: string; status: string; expires_at: Date | null; source: string }>(
    h.db,
    "SELECT id, status, expires_at, source FROM orders WHERE user_id = $1 ORDER BY seq",
    [a.user.id],
  );
}

test("joining a sold-out type gives first-come positions that move up", async () => {
  const s = await soldOut();
  const [a, b, c] = await Promise.all([actor(h.db), actor(h.db), actor(h.db)]);
  for (const [who, pos] of [[a, 1], [b, 2], [c, 3]] as const) {
    const res = await call(h.app, who, "POST", wl(s));
    assert.equal(res.statusCode, 201);
    assert.deepEqual(res.json(), { position: pos });
  }
  const twice = await call(h.app, a, "POST", wl(s));
  assert.equal(twice.statusCode, 409);
  assert.equal(errorCode(twice), "already_on_waitlist");
  assert.equal((await call(h.app, a, "DELETE", wl(s))).statusCode, 204);
  assert.deepEqual((await call(h.app, c, "GET", `${wl(s)}/me`)).json(), { position: 2 });
  assert.equal((await call(h.app, a, "GET", `${wl(s)}/me`)).statusCode, 404);
  assert.equal((await call(h.app, a, "DELETE", wl(s))).statusCode, 404);
});

test("joining needs a published, unstarted event and a sold-out type", async () => {
  const open = await shop(h.db);
  const notSoldOut = await call(h.app, await actor(h.db), "POST", wl(open));
  assert.equal(notSoldOut.statusCode, 409);
  assert.equal(errorCode(notSoldOut), "not_sold_out");
  const draft = await shop(h.db, { status: "draft" });
  assert.equal((await call(h.app, await actor(h.db), "POST", wl(draft))).statusCode, 404);
  const started = await shop(h.db, { startsAt: new Date(Date.now() - 60_000) });
  const late = await call(h.app, await actor(h.db), "POST", wl(started));
  assert.equal(late.statusCode, 409);
  assert.equal(errorCode(late), "sales_closed");
  const other = await shop(h.db);
  assert.equal((await call(h.app, await actor(h.db), "POST", wl(open, other.tt.id))).statusCode, 404);
});

test("a cancelled hold promotes the first in line to a pending 1-ticket order", async () => {
  const s = await soldOut();
  await h.db.query(
    "INSERT INTO webhooks (id, org_id, url, event_types, secret) VALUES (gen_random_uuid()::text, $1, 'https://hooks.example.test/x', $2, 's')",
    [s.org.id, ["waitlist.promoted"]],
  );
  const [a, b] = [await actor(h.db), await actor(h.db)];
  await call(h.app, a, "POST", wl(s));
  await call(h.app, b, "POST", wl(s));
  assert.equal((await call(h.app, s.holder, "POST", `/api/orders/${s.holdId}/cancel`)).statusCode, 200);
  const promoted = await ordersOf(a);
  assert.equal(promoted.length, 1);
  assert.equal(promoted[0]?.status, "pending");
  assert.equal(promoted[0]?.source, "waitlist");
  assert.ok(promoted[0]?.expires_at && promoted[0].expires_at.getTime() > Date.now() + (HOLD_SECONDS - 30) * 1000);
  assert.equal((await call(h.app, a, "GET", `${wl(s)}/me`)).statusCode, 404);
  assert.deepEqual((await call(h.app, b, "GET", `${wl(s)}/me`)).json(), { position: 1 });
  assert.deepEqual(await counters(h.db, s.tt.id), { reserved: 1, issued: 0 });
  const hooks = await many<{ type: string }>(h.db, "SELECT type FROM webhook_deliveries WHERE org_id = $1", [s.org.id]);
  assert.deepEqual(
    hooks.map((x) => x.type),
    ["waitlist.promoted"],
  );
  const order = await call(h.app, a, "GET", `/api/orders/${promoted[0]?.id}`);
  assert.equal(order.json<OrderBody>().order.total_cents, 1000);
  assert.equal((await call(h.app, a, "POST", `/api/orders/${promoted[0]?.id}/pay`, { card_number: "4242424242424242" })).statusCode, 200);
});

test("an expired promoted order promotes the next in line; an empty line returns the unit to sale", async () => {
  const s = await soldOut();
  const [a, b] = [await actor(h.db), await actor(h.db)];
  await call(h.app, a, "POST", wl(s));
  await call(h.app, b, "POST", wl(s));
  await backdate(h.db, s.holdId);
  await sweepExpiredOnce(h.db, HOLD_SECONDS);
  const aOrder = (await ordersOf(a))[0];
  assert.ok(aOrder);
  await backdate(h.db, aOrder.id);
  await sweepExpiredOnce(h.db, HOLD_SECONDS);
  assert.equal((await ordersOf(a))[0]?.status, "expired");
  const bOrder = (await ordersOf(b))[0];
  assert.equal(bOrder?.status, "pending");
  assert.ok(bOrder);
  assert.equal((await call(h.app, b, "POST", `/api/orders/${bOrder.id}/cancel`)).statusCode, 200);
  assert.deepEqual(await counters(h.db, s.tt.id), { reserved: 0, issued: 0 });
  assert.equal((await buy(h.app, await actor(h.db), s.event.id, [{ ticket_type_id: s.tt.id, quantity: 1 }])).statusCode, 201);
});

test("a free ticket type promotes straight to a paid order with a ticket", async () => {
  const s = await shop(h.db, { quantity: 1, priceCents: 0 });
  const holder = await actor(h.db);
  await buy(h.app, holder, s.event.id, [{ ticket_type_id: s.tt.id, quantity: 1 }]);
  const a = await actor(h.db);
  assert.equal((await call(h.app, a, "POST", wl(s))).statusCode, 201);
  await withTx(h.db, async (c) => {
    await c.query("SELECT id FROM ticket_types WHERE id = $1 FOR NO KEY UPDATE", [s.tt.id]);
    await c.query("UPDATE tickets SET status = 'void' WHERE ticket_type_id = $1", [s.tt.id]);
    await c.query("UPDATE ticket_types SET issued = issued - 1 WHERE id = $1", [s.tt.id]);
    await releaseUnits(c, s.tt.id, 1);
  });
  const promoted = (await ordersOf(a))[0];
  assert.equal(promoted?.status, "paid");
  assert.equal(promoted?.expires_at, null);
  const ticket = await one<{ holder_email: string }>(h.db, "SELECT holder_email FROM tickets WHERE order_id = $1", [promoted?.id]);
  assert.equal(ticket?.holder_email, a.user.email);
  assert.deepEqual(await counters(h.db, s.tt.id), { reserved: 0, issued: 1 });
});

test("each released unit promotes one person, and leftovers go back on sale", async () => {
  const s = await shop(h.db, { quantity: 3 });
  const holder = await actor(h.db);
  const hold = await buy(h.app, holder, s.event.id, [{ ticket_type_id: s.tt.id, quantity: 3 }]);
  const a = await actor(h.db);
  await call(h.app, a, "POST", wl(s));
  await call(h.app, holder, "POST", `/api/orders/${hold.json<OrderBody>().order.id}/cancel`);
  assert.equal((await ordersOf(a)).length, 1);
  assert.deepEqual(await counters(h.db, s.tt.id), { reserved: 1, issued: 0 });
});

test("waitlist routes 404 for a ticket type of another event", async () => {
  const s = await soldOut();
  const other = await buildTicketType(h.db, (await shop(h.db)).event.id);
  const a = await actor(h.db);
  assert.equal((await call(h.app, a, "GET", `${wl(s, other.id)}/me`)).statusCode, 404);
  assert.equal((await call(h.app, a, "DELETE", wl(s, other.id))).statusCode, 404);
});

test("joining reclaims a hold that is due but not yet swept, so the type is not sold out", async () => {
  const s = await soldOut();
  await backdate(h.db, s.holdId);
  const res = await call(h.app, await actor(h.db), "POST", wl(s));
  assert.equal(res.statusCode, 409);
  assert.equal(errorCode(res), "not_sold_out");
  const hold = await one<{ status: string }>(h.db, "SELECT status FROM orders WHERE id = $1", [s.holdId]);
  assert.equal(hold?.status, "expired");
  assert.deepEqual(await counters(h.db, s.tt.id), { reserved: 0, issued: 0 });
});

test("a due hold reclaimed by a join goes to the people already waiting first", async () => {
  const s = await soldOut();
  const first = await actor(h.db);
  assert.equal((await call(h.app, first, "POST", wl(s))).statusCode, 201);
  await backdate(h.db, s.holdId);
  const res = await call(h.app, await actor(h.db), "POST", wl(s));
  assert.equal(res.statusCode, 201);
  assert.deepEqual(res.json(), { position: 1 });
  const promoted = await ordersOf(first);
  assert.equal(promoted.length, 1);
  assert.equal(promoted[0]?.status, "pending");
});

test("waitlist/me answers a ticket type of a draft or cancelled event exactly like an unknown one", async () => {
  const a = await actor(h.db);
  const unknown = await call(h.app, a, "GET", `/api/events/${(await shop(h.db)).event.id}/ticket-types/nope/waitlist/me`);
  assert.equal(unknown.statusCode, 404);
  for (const status of ["draft", "cancelled"] as const) {
    const s = await shop(h.db, { status });
    const res = await call(h.app, a, "GET", `${wl(s)}/me`);
    assert.equal(res.statusCode, 404, status);
    assert.deepEqual(res.json(), unknown.json(), status);
  }
  const open = await shop(h.db);
  const notOnList = await call(h.app, a, "GET", `${wl(open)}/me`);
  assert.equal(notOnList.statusCode, 404);
  assert.deepEqual(notOnList.json(), unknown.json());
});
