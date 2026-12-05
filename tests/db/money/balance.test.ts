import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";
import { one, type Queryable } from "../../../src/shared/db.ts";
import { testPool } from "../helpers.ts";
import { bearer, buyAndPay, buildWorld, counters, startApp, type PaidOrder, type World } from "./fixtures.ts";

const db = testPool();
let app: FastifyInstance;
before(async () => {
  app = await startApp(db);
});
after(async () => {
  await app.close();
  await db.end();
});

let keySeq = 0;
const refund = (w: World, orderId: string, ticketIds: string[]) =>
  app.inject({
    method: "POST",
    url: `/api/orgs/${w.org.id}/orders/${orderId}/refunds`,
    headers: { ...bearer(w.ownerToken), "idempotency-key": `balance-${++keySeq}` },
    payload: { ticket_ids: ticketIds },
  });

/** SPEC "Ledger": gross is every order ever paid, refunded is every ticket voided by a refund or an event
 * cancellation, net is the difference; each refund entry matches its refund and its tickets. */
async function assertBalanced(w: World, q: Queryable): Promise<{ gross_cents: number; refunded_cents: number; net_cents: number }> {
  const res = await app.inject({ method: "GET", url: `/api/orgs/${w.org.id}/ledger`, headers: bearer(w.ownerToken) });
  assert.equal(res.statusCode, 200);
  const summary = res.json<{ summary: { gross_cents: number; refunded_cents: number; net_cents: number } }>().summary;
  const truth = await one<{ paid: number; voided: number; refund_rows: number; refund_ticket_prices: number; mismatched: number }>(
    q,
    `SELECT
       (SELECT coalesce(sum(total_cents), 0)::bigint FROM orders WHERE org_id = $1 AND paid_at IS NOT NULL) AS paid,
       (SELECT coalesce(sum(t.price_cents), 0)::bigint FROM tickets t JOIN refund_tickets rt ON rt.ticket_id = t.id WHERE t.org_id = $1) AS voided,
       (SELECT coalesce(sum(amount_cents), 0)::bigint FROM refunds WHERE org_id = $1) AS refund_rows,
       (SELECT coalesce(sum(t.price_cents), 0)::bigint FROM tickets t WHERE t.org_id = $1 AND t.status = 'void' AND t.order_id IS NOT NULL) AS refund_ticket_prices,
       (SELECT count(*)::int FROM refunds r
          WHERE r.org_id = $1
            AND r.amount_cents <> (SELECT coalesce(sum(t.price_cents), 0) FROM refund_tickets rt JOIN tickets t ON t.id = rt.ticket_id WHERE rt.refund_id = r.id)) AS mismatched`,
    [w.org.id],
  );
  assert.ok(truth);
  assert.equal(summary.gross_cents, truth.paid, "gross equals every order ever paid");
  assert.equal(summary.refunded_cents, truth.voided, "refunded equals every ticket voided by a refund");
  assert.equal(summary.refunded_cents, truth.refund_rows);
  assert.equal(summary.refunded_cents, truth.refund_ticket_prices, "every void paid ticket was refunded once");
  assert.equal(summary.net_cents, summary.gross_cents - summary.refunded_cents);
  assert.equal(truth.mismatched, 0);
  const live = await one<{ n: number }>(q, "SELECT count(*)::int AS n FROM tickets WHERE ticket_type_id = $1 AND status <> 'void'", [w.tt.id]);
  assert.equal((await counters(q, w.tt.id)).issued, live?.n, "issued counts the tickets that are not void");
  return summary;
}

const pick = <T>(xs: readonly T[], i: number): T => {
  const x = xs[i % xs.length];
  if (x === undefined) throw new Error("empty");
  return x;
};

test("concurrent payments and refunds on one org keep the ledger balanced", async () => {
  const w = await buildWorld(db, { priceCents: 1234, quantity: 1000 });
  const existing: PaidOrder[] = [];
  for (let i = 0; i < 20; i++) existing.push(await buyAndPay(app, w, 3));

  const work: Promise<unknown>[] = [];
  for (let i = 0; i < 40; i++) {
    work.push(buyAndPay(app, w, 1 + (i % 4)));
    const order = pick(existing, i);
    const ticket = pick(order.ticketIds, i);
    work.push(refund(w, order.id, [ticket]));
    work.push(refund(w, order.id, [ticket]));
    if (i % 5 === 0) work.push(refund(w, order.id, order.ticketIds));
  }
  const results = await Promise.all(work);
  const statuses = results.flatMap((r) => (r && typeof r === "object" && "statusCode" in r ? [r.statusCode] : []));
  assert.ok(statuses.every((s) => s === 201 || s === 409), `unexpected statuses ${JSON.stringify(statuses)}`);
  assert.ok(statuses.includes(201));

  const summary = await assertBalanced(w, db);
  assert.ok(summary.refunded_cents > 0 && summary.gross_cents > summary.refunded_cents);
});

test("an event cancelled while refunds and payments race still balances, with every paid ticket refunded", async () => {
  const w = await buildWorld(db, { priceCents: 999, quantity: 1000 });
  const existing: PaidOrder[] = [];
  for (let i = 0; i < 15; i++) existing.push(await buyAndPay(app, w, 2));

  const work: Promise<unknown>[] = [];
  for (let i = 0; i < 15; i++) {
    const order = pick(existing, i);
    work.push(refund(w, order.id, [pick(order.ticketIds, i)]));
    work.push(buyAndPay(app, w, 1).catch(() => null));
    if (i === 7) work.push(app.inject({ method: "POST", url: `/api/orgs/${w.org.id}/events/${w.event.id}/cancel`, headers: bearer(w.ownerToken) }));
  }
  await Promise.all(work);
  const summary = await assertBalanced(w, db);
  assert.ok(summary.refunded_cents > 0);
  assert.equal(summary.net_cents, 0, "nothing paid on a cancelled event is kept");
  const live = await one<{ n: number }>(db, "SELECT count(*)::int AS n FROM orders WHERE event_id = $1 AND status IN ('pending', 'paid', 'partially_refunded')", [w.event.id]);
  assert.equal(live?.n, 0);
  assert.deepEqual(await counters(db, w.tt.id), { reserved: 0, issued: 0 });
});
