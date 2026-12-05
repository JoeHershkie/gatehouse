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

type Summary = { gross_cents: number; refunded_cents: number; net_cents: number; fees_cents: number; tax_cents: number };

/** SPEC "Ledger" as Addendum B restates it: gross is every order ever paid, refunded is the refunded_cents
 * of every void ticket, net is the difference; fees and tax are what was charged and not paid back. */
async function assertBalanced(w: World, q: Queryable): Promise<Summary> {
  const res = await app.inject({ method: "GET", url: `/api/orgs/${w.org.id}/ledger`, headers: bearer(w.ownerToken) });
  assert.equal(res.statusCode, 200);
  const summary = res.json<{ summary: Summary }>().summary;
  const truth = await one<{ paid: number; voided: number; refund_rows: number; fees: number; tax: number; mismatched: number; wrong_ticket: number }>(
    q,
    `SELECT
       (SELECT coalesce(sum(total_cents), 0)::bigint FROM orders WHERE org_id = $1 AND paid_at IS NOT NULL) AS paid,
       (SELECT coalesce(sum(refunded_cents), 0)::bigint FROM tickets WHERE org_id = $1 AND status = 'void') AS voided,
       (SELECT coalesce(sum(amount_cents), 0)::bigint FROM refunds WHERE org_id = $1) AS refund_rows,
       (SELECT coalesce(sum(fees_cents), 0)::bigint FROM orders WHERE org_id = $1 AND paid_at IS NOT NULL)
         - (SELECT coalesce(sum(t.fee_cents), 0)::bigint FROM tickets t JOIN refund_tickets rt ON rt.ticket_id = t.id
              JOIN refunds r ON r.id = rt.refund_id WHERE t.org_id = $1 AND r.reason = 'event_cancelled') AS fees,
       (SELECT coalesce(sum(tax_cents), 0)::bigint FROM orders WHERE org_id = $1 AND paid_at IS NOT NULL)
         - (SELECT coalesce(sum(t.tax_cents), 0)::bigint FROM tickets t JOIN refund_tickets rt ON rt.ticket_id = t.id WHERE t.org_id = $1) AS tax,
       (SELECT count(*)::int FROM refunds r
          WHERE r.org_id = $1
            AND r.amount_cents <> (SELECT coalesce(sum(t.refunded_cents), 0) FROM refund_tickets rt JOIN tickets t ON t.id = rt.ticket_id WHERE rt.refund_id = r.id)) AS mismatched,
       (SELECT count(*)::int FROM tickets t WHERE t.org_id = $1 AND t.order_id IS NOT NULL AND t.status = 'void'
            AND NOT EXISTS (SELECT 1 FROM refund_tickets rt WHERE rt.ticket_id = t.id)) AS wrong_ticket`,
    [w.org.id],
  );
  assert.ok(truth);
  assert.equal(summary.gross_cents, truth.paid, "gross equals every order ever paid");
  assert.equal(summary.refunded_cents, truth.voided, "refunded equals refunded_cents over every void ticket");
  assert.equal(summary.refunded_cents, truth.refund_rows);
  assert.equal(summary.net_cents, summary.gross_cents - summary.refunded_cents);
  assert.equal(summary.fees_cents, truth.fees, "fees charged and not paid back");
  assert.equal(summary.tax_cents, truth.tax, "tax charged and not paid back");
  assert.equal(truth.mismatched, 0, "each refund's amount is its tickets' refunded_cents");
  assert.equal(truth.wrong_ticket, 0, "every void paid ticket was refunded once");
  const entries = await one<{ bad_payment: number; unpaid_order: number; bad_refund: number }>(
    q,
    `SELECT
       (SELECT count(*)::int FROM orders o WHERE o.org_id = $1 AND o.paid_at IS NOT NULL AND o.total_cents > 0
           AND (SELECT count(*) FROM ledger_entries l WHERE l.order_id = o.id AND l.type = 'payment') <> 1) AS unpaid_order,
       (SELECT count(*)::int FROM ledger_entries l JOIN orders o ON o.id = l.order_id
         WHERE l.org_id = $1 AND l.type = 'payment' AND (o.paid_at IS NULL OR l.amount_cents <> o.total_cents)) AS bad_payment,
       (SELECT count(*)::int FROM orders o WHERE o.org_id = $1
           AND (SELECT coalesce(array_agg(l.amount_cents ORDER BY l.amount_cents), '{}') FROM ledger_entries l WHERE l.order_id = o.id AND l.type = 'refund')
            <> (SELECT coalesce(array_agg(r.amount_cents ORDER BY r.amount_cents), '{}') FROM refunds r WHERE r.order_id = o.id)) AS bad_refund`,
    [w.org.id],
  );
  assert.deepEqual(entries, { bad_payment: 0, unpaid_order: 0, bad_refund: 0 }, "one payment entry per paid order at its total; one refund entry per refund at its amount");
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
  const w = await buildWorld(db, { priceCents: 1234, quantity: 1000, feeCents: 99, taxRateBps: 875 });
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
  const w = await buildWorld(db, { priceCents: 999, quantity: 1000, feeCents: 150, taxRateBps: 1300 });
  const existing: PaidOrder[] = [];
  for (let i = 0; i < 15; i++) existing.push(await buyAndPay(app, w, 2));
  const early = await buyAndPay(app, w, 2);
  assert.equal((await refund(w, early.id, [pick(early.ticketIds, 0)])).statusCode, 201);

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
  assert.equal(summary.tax_cents, 0, "every ticket is void, so all tax was paid back");
  const kept = await one<{ fees: number }>(
    db,
    `SELECT coalesce(sum(t.fee_cents), 0)::bigint AS fees FROM tickets t JOIN refund_tickets rt ON rt.ticket_id = t.id
       JOIN refunds r ON r.id = rt.refund_id WHERE t.org_id = $1 AND r.reason = 'refund'`,
    [w.org.id],
  );
  assert.equal(summary.fees_cents, kept?.fees, "fees of tickets refunded before the cancel stay charged (D1)");
  assert.equal(summary.net_cents, summary.fees_cents, "only those fees are kept on a cancelled event");
  const live = await one<{ n: number }>(db, "SELECT count(*)::int AS n FROM orders WHERE event_id = $1 AND status IN ('pending', 'paid', 'partially_refunded')", [w.event.id]);
  assert.equal(live?.n, 0);
  assert.deepEqual(await counters(db, w.tt.id), { reserved: 0, issued: 0 });
});
