import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";
import { issueToken } from "../../../src/shared/auth.ts";
import { addMember, addTeamMember, buildCompTicket, buildEvent, buildTeam, buildTicketType, buildUser, setEventTeam } from "../../../src/shared/builders.ts";
import { many, one, type Queryable } from "../../../src/shared/db.ts";
import type { EventRow, TicketTypeRow } from "../../../src/shared/serialize.ts";
import { newId } from "../../../src/shared/ids.ts";
import { testPool } from "../helpers.ts";
import { bearer, buildPaidOrder, buildPendingOrder, buildWorld, buyAndPay, counters, startApp, type World } from "./fixtures.ts";

const db = testPool();
let app: FastifyInstance;
before(async () => {
  app = await startApp(db);
});
after(async () => {
  await app.close();
  await db.end();
});

interface Summary {
  gross_cents: number;
  refunded_cents: number;
  net_cents: number;
  fees_cents: number;
  tax_cents: number;
}

const PRICE = 2500;
const FEE = 300;
const TAX_BPS = 1300;
const TAX = 364;
const REFUND = PRICE + TAX;
const CANCEL = PRICE + FEE + TAX;
const TOTAL = PRICE + FEE + TAX;

let keySeq = 0;
async function refund(w: World, orderId: string, ticketIds: string[]): Promise<{ amount_cents: number }> {
  const res = await app.inject({
    method: "POST",
    url: `/api/orgs/${w.org.id}/orders/${orderId}/refunds`,
    headers: { ...bearer(w.ownerToken), "idempotency-key": `identity-${Date.now()}-${++keySeq}` },
    payload: { ticket_ids: ticketIds },
  });
  assert.equal(res.statusCode, 201, res.body);
  return res.json<{ refund: { amount_cents: number } }>().refund;
}

async function summary(w: World, token: string): Promise<Summary> {
  const res = await app.inject({ method: "GET", url: `/api/orgs/${w.org.id}/ledger?limit=1`, headers: bearer(token) });
  assert.equal(res.statusCode, 200, res.body);
  return res.json<{ summary: Summary }>().summary;
}

async function secondEvent(w: World): Promise<World> {
  const built = await buildEvent(db, w.org.id);
  const event = await one<EventRow>(db, "UPDATE events SET tax_rate_bps = $2 WHERE id = $1 RETURNING *", [built.id, TAX_BPS]);
  const plain = await buildTicketType(db, built.id, { priceCents: PRICE, quantity: 100 });
  const tt = await one<TicketTypeRow>(db, "UPDATE ticket_types SET fee_cents = $2 WHERE id = $1 RETURNING *", [plain.id, FEE]);
  if (!event || !tt) throw new Error("second event");
  return { ...w, event, tt };
}

/** ADR 0006 and SPEC Addendum B "Ledger": the identity, checked in SQL over the org's rows. */
async function assertIdentity(q: Queryable, orgId: string): Promise<void> {
  const row = await one<{
    payments: number;
    ever_paid: number;
    refund_entries: number;
    ticket_refunds: number;
    refund_rows: number;
    refunds_off: number;
    tickets_off: number;
  }>(
    q,
    `SELECT
       (SELECT coalesce(sum(amount_cents), 0)::bigint FROM ledger_entries WHERE org_id = $1 AND type = 'payment') AS payments,
       (SELECT coalesce(sum(total_cents), 0)::bigint FROM orders WHERE org_id = $1 AND paid_at IS NOT NULL) AS ever_paid,
       (SELECT coalesce(sum(amount_cents), 0)::bigint FROM ledger_entries WHERE org_id = $1 AND type = 'refund') AS refund_entries,
       (SELECT coalesce(sum(refunded_cents), 0)::bigint FROM tickets WHERE org_id = $1) AS ticket_refunds,
       (SELECT coalesce(sum(amount_cents), 0)::bigint FROM refunds WHERE org_id = $1) AS refund_rows,
       (SELECT count(*)::int FROM refunds r WHERE r.org_id = $1 AND r.amount_cents <>
          (SELECT coalesce(sum(t.refunded_cents), 0) FROM refund_tickets rt JOIN tickets t ON t.id = rt.ticket_id WHERE rt.refund_id = r.id)) AS refunds_off,
       (SELECT count(*)::int FROM tickets t JOIN refund_tickets rt ON rt.ticket_id = t.id JOIN refunds r ON r.id = rt.refund_id
         WHERE t.org_id = $1 AND t.refunded_cents <> t.price_paid_cents + t.tax_cents
                                  + CASE WHEN r.reason = 'event_cancelled' THEN t.fee_cents ELSE 0 END) AS tickets_off`,
    [orgId],
  );
  assert.ok(row);
  assert.equal(row.payments, row.ever_paid, "payment entries = total_cents of every order ever paid");
  assert.equal(row.refund_entries, row.ticket_refunds, "refund entries = refunded_cents over the tickets");
  assert.equal(row.refund_entries, row.refund_rows, "refund entries = refunds");
  assert.equal(row.refunds_off, 0, "each refund's amount is its tickets' refunded_cents");
  assert.equal(row.tickets_off, 0, "a refund pays price_paid + tax; an event cancel pays price_paid + fee + tax");
}

test("identity after payments, refunds and an event cancel; fees kept on refunds, paid back on cancel; lead scope", async () => {
  const a = await buildWorld(db, { priceCents: PRICE, feeCents: FEE, taxRateBps: TAX_BPS });
  const b = await secondEvent(a);
  const team = await buildTeam(db, a.org.id, null, "B team");
  await setEventTeam(db, b.event.id, team.id);
  const lead = await buildUser(db);
  await addMember(db, a.org.id, lead.id, "staff");
  await addTeamMember(db, team, lead.id, "lead");
  const leadToken = await issueToken(db, lead.id);

  const a1 = await buyAndPay(app, a, 2);
  const a2 = await buyAndPay(app, a, 2);
  await buyAndPay(app, a, 2);
  assert.equal(a1.totalCents, 2 * TOTAL, "order creation charges price, fee and tax");
  const b1 = await buyAndPay(app, b, 2);
  await buyAndPay(app, b, 2);
  await buildPendingOrder(db, b, 3);
  const comp = await buildCompTicket(db, b.tt, a.org.id);

  assert.equal((await refund(a, a1.id, [a1.ticketIds[0] ?? ""])).amount_cents, REFUND, "fees are not refunded");
  assert.equal((await refund(a, a2.id, a2.ticketIds)).amount_cents, 2 * REFUND);
  assert.equal((await refund(b, b1.id, [b1.ticketIds[0] ?? ""])).amount_cents, REFUND);
  const refunded = await many<{ refunded_cents: number; status: string }>(db, "SELECT refunded_cents, status FROM tickets WHERE id = ANY($1::text[])", [a2.ticketIds]);
  assert.deepEqual(refunded, [
    { refunded_cents: REFUND, status: "void" },
    { refunded_cents: REFUND, status: "void" },
  ]);
  await assertIdentity(db, a.org.id);

  const cancel = await app.inject({ method: "POST", url: `/api/orgs/${a.org.id}/events/${b.event.id}/cancel`, headers: bearer(a.ownerToken) });
  assert.equal(cancel.statusCode, 200, cancel.body);
  await assertIdentity(db, a.org.id);

  const cancelRefunds = await many<{ order_id: string; amount_cents: number }>(
    db,
    "SELECT order_id, amount_cents FROM refunds WHERE org_id = $1 AND reason = 'event_cancelled' ORDER BY amount_cents",
    [a.org.id],
  );
  assert.deepEqual(cancelRefunds.map((r) => r.amount_cents), [CANCEL, 2 * CANCEL], "D1: a ticket refunded earlier is not paid again");
  const b1Tickets = await many<{ refunded_cents: number }>(db, "SELECT refunded_cents FROM tickets WHERE order_id = $1 ORDER BY refunded_cents", [b1.id]);
  assert.deepEqual(b1Tickets.map((t) => t.refunded_cents), [REFUND, CANCEL]);
  const compRow = await one<{ status: string; refunded_cents: number }>(db, "SELECT status, refunded_cents FROM tickets WHERE id = $1", [comp.id]);
  assert.deepEqual(compRow, { status: "void", refunded_cents: 0 });
  assert.deepEqual(await counters(db, b.tt.id), { reserved: 0, issued: 0 });

  const gross = 10 * TOTAL;
  const refundedTotal = 4 * REFUND + 3 * CANCEL;
  assert.deepEqual(await summary(a, a.ownerToken), {
    gross_cents: gross,
    refunded_cents: refundedTotal,
    net_cents: gross - refundedTotal,
    fees_cents: 10 * FEE - 3 * FEE,
    tax_cents: 10 * TAX - 7 * TAX,
  });
  assert.deepEqual(await summary(a, leadToken), {
    gross_cents: 4 * TOTAL,
    refunded_cents: REFUND + 3 * CANCEL,
    net_cents: 4 * TOTAL - REFUND - 3 * CANCEL,
    fees_cents: FEE,
    tax_cents: 0,
  });
});

test("C-778: a new org's summary has every field at zero", async () => {
  const w = await buildWorld(db);
  assert.deepEqual(await summary(w, w.ownerToken), { gross_cents: 0, refunded_cents: 0, net_cents: 0, fees_cents: 0, tax_cents: 0 });
});

test("C-864 C-865: a transferred ticket is refunded to the order as before and is void for its new holder", async () => {
  const w = await buildWorld(db, { priceCents: PRICE, feeCents: FEE, taxRateBps: TAX_BPS });
  const order = await buyAndPay(app, w, 2);
  const [moved] = order.ticketIds;
  await db.query("UPDATE tickets SET holder_email = 'friend@example.test', holder_name = 'Friend', transfer_count = 1 WHERE id = $1", [moved]);
  assert.equal((await refund(w, order.id, [moved ?? ""])).amount_cents, REFUND);
  const row = await one<{ status: string; holder_email: string; refunded_cents: number }>(
    db,
    "SELECT status, holder_email, refunded_cents FROM tickets WHERE id = $1",
    [moved],
  );
  assert.deepEqual(row, { status: "void", holder_email: "friend@example.test", refunded_cents: REFUND });
  await assertIdentity(db, w.org.id);
});

async function seatOrder(w: World, label: string, kind: "paid" | "pending"): Promise<{ id: string; ticketIds: string[] }> {
  const order = kind === "paid" ? await buildPaidOrder(db, w, 1) : { id: await buildPendingOrder(db, w, 1), ticketIds: [] };
  await db.query("UPDATE seats SET status = $3, order_id = $2 WHERE ticket_type_id = $1 AND label = $4", [w.tt.id, order.id, kind === "paid" ? "sold" : "held", label]);
  await db.query("UPDATE order_items SET seats = ARRAY[$2] WHERE order_id = $1", [order.id, label]);
  await db.query("UPDATE tickets SET seat = $2 WHERE order_id = $1", [order.id, label]);
  return order;
}

const seatStatus = async (w: World) =>
  Object.fromEntries((await many<{ label: string; status: string }>(db, "SELECT label, status FROM seats WHERE ticket_type_id = $1", [w.tt.id])).map((s) => [s.label, s.status]));

test("a refunded seat is available again; an event cancel frees sold and held seats", async () => {
  const w = await buildWorld(db, { priceCents: PRICE });
  await db.query("UPDATE ticket_types SET seated = true WHERE id = $1", [w.tt.id]);
  await db.query("INSERT INTO seats (ticket_type_id, label) VALUES ($1, 'A1'), ($1, 'A2'), ($1, 'A3')", [w.tt.id]);
  const refunded = await seatOrder(w, "A1", "paid");
  await seatOrder(w, "A2", "paid");
  await seatOrder(w, "A3", "pending");
  await refund(w, refunded.id, refunded.ticketIds);
  assert.deepEqual(await seatStatus(w), { A1: "available", A2: "sold", A3: "held" });

  const cancel = await app.inject({ method: "POST", url: `/api/orgs/${w.org.id}/events/${w.event.id}/cancel`, headers: bearer(w.ownerToken) });
  assert.equal(cancel.statusCode, 200, cancel.body);
  assert.deepEqual(await seatStatus(w), { A1: "available", A2: "available", A3: "available" });
  assert.deepEqual(await counters(db, w.tt.id), { reserved: 0, issued: 0 });
});

test("an event cancel releases a pending order's promo redemption and never promotes the waitlist", async () => {
  const w = await buildWorld(db, { priceCents: PRICE, quantity: 1 });
  const pending = await buildPendingOrder(db, w, 1);
  const promo = newId();
  await db.query(
    "INSERT INTO promo_codes (id, event_id, org_id, code, discount_type, discount_value, redeemed) VALUES ($1, $2, $3, 'SAVE-10', 'percent', 10, 1)",
    [promo, w.event.id, w.org.id],
  );
  await db.query("INSERT INTO promo_redemptions (promo_code_id, user_id, order_id) VALUES ($1, $2, $3)", [promo, w.buyer.id, pending]);
  const waiter = await buildUser(db);
  await db.query("INSERT INTO waitlist_entries (ticket_type_id, user_id) VALUES ($1, $2)", [w.tt.id, waiter.id]);

  const cancel = await app.inject({ method: "POST", url: `/api/orgs/${w.org.id}/events/${w.event.id}/cancel`, headers: bearer(w.ownerToken) });
  assert.equal(cancel.statusCode, 200, cancel.body);
  assert.equal((await one<{ redeemed: number }>(db, "SELECT redeemed FROM promo_codes WHERE id = $1", [promo]))?.redeemed, 0);
  assert.equal((await many(db, "SELECT 1 FROM promo_redemptions WHERE promo_code_id = $1", [promo])).length, 0);
  assert.equal((await many(db, "SELECT 1 FROM orders WHERE user_id = $1", [waiter.id])).length, 0, "no waitlist promotion");
  assert.equal((await many(db, "SELECT 1 FROM waitlist_entries WHERE ticket_type_id = $1", [w.tt.id])).length, 0);
  assert.deepEqual(await counters(db, w.tt.id), { reserved: 0, issued: 0 });
});
