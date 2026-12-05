import { describe, test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { api, eventually, expectOk, sleep } from "../../lib/http.ts";
import type { Res } from "../../lib/http.ts";
import { key, payReq, register, ticketType, world } from "../../lib/fixtures.ts";
import type { Account, Order, OrderBody, World } from "../../lib/fixtures.ts";
import { cancelReq, entriesFor } from "../../lib/orders.ts";
import { join, myPosition, ordersFor } from "../../lib/money.ts";
import { createPromo, readPromo } from "../../lib/promos.ts";
import { createSeated, statuses } from "../../lib/seats.ts";

const MAX_HOLD = 30;
const OFFSETS = [-60, -20, 0, 20, 60];

function post(token: string, eventId: string, body: unknown): Promise<Res<OrderBody>> {
  return api<OrderBody>("POST", `/api/events/${eventId}/orders`, { token, idem: key(), body });
}

function deadlineOf(t: TestContext, o: Order): number | null {
  const expiresAt = Date.parse(o.expires_at ?? "");
  const hold = (expiresAt - Date.parse(o.created_at)) / 1000;
  assert.ok(Number.isFinite(hold), `order has no usable expires_at: ${String(o.expires_at)}`);
  if (hold > MAX_HOLD) {
    t.skip(`ORDER_HOLD_SECONDS is ${Math.round(hold)}s; start the stack with ORDER_HOLD_SECONDS<=${MAX_HOLD} (e.g. 5) to run expiry tests`);
    return null;
  }
  return expiresAt;
}

async function until(ms: number): Promise<void> {
  const wait = ms - Date.now();
  if (wait > 0) await sleep(wait);
}

function bad5xx(results: Res<unknown>[]): string[] {
  return results.filter((r) => r.status >= 500).map((r) => `${r.req} -> ${r.status} ${r.text.slice(0, 150)}`);
}

interface PayRace {
  offset: number;
  pay: Res<OrderBody>;
  rivalWon: Res<OrderBody> | undefined;
  w: World;
  orderId: string;
  all: Res<unknown>[];
}

async function payAtDeadline(t: TestContext, offset: number): Promise<PayRace | null> {
  const w = await world({ tt: { quantity: 1, price_cents: 1500 } });
  const rival = await register();
  const held = expectOk(await post(w.buyer.token, w.event.id, { items: [{ ticket_type_id: w.tt.id, quantity: 1 }] }), 201);
  const deadline = deadlineOf(t, held.order);
  if (deadline === null) return null;
  await until(deadline - 300);
  const all: Res<unknown>[] = [];
  let rivalWon: Res<OrderBody> | undefined;
  const rivalLoop = (async () => {
    const stop = deadline + 1500;
    while (Date.now() < stop && !rivalWon) {
      const r = await post(rival.token, w.event.id, { items: [{ ticket_type_id: w.tt.id, quantity: 1 }] });
      all.push(r);
      if (r.status === 201) rivalWon = r;
      await sleep(15);
    }
  })();
  await until(deadline + offset);
  const pay = await payReq(w.buyer.token, held.order.id);
  all.push(pay);
  await rivalLoop;
  return { offset, pay, rivalWon, w, orderId: held.order.id, all };
}

interface CancelRace {
  w: World;
  seated: string;
  promoId: string;
  code: string;
  cancel: Res<unknown>;
}

async function cancelAtDeadline(t: TestContext, offset: number): Promise<CancelRace | null> {
  const w = await world({ tt: { quantity: 2, price_cents: 1000 }, publish: false });
  const seated = await createSeated(w.owner.token, w.org.id, w.event.id, ["D1", "D2"]);
  expectOk(await api("POST", `/api/orgs/${w.org.id}/events/${w.event.id}/publish`, { token: w.owner.token }));
  const p = await createPromo(w.owner.token, w.org.id, w.event.id, { max_redemptions: 1 });
  const held = expectOk(
    await post(w.buyer.token, w.event.id, {
      items: [
        { ticket_type_id: w.tt.id, quantity: 2 },
        { ticket_type_id: seated.id, seats: ["D1"] },
      ],
      promo_code: p.code,
    }),
    201,
  );
  const deadline = deadlineOf(t, held.order);
  if (deadline === null) return null;
  await until(deadline + offset);
  const cancel = await cancelReq(w.buyer.token, held.order.id);
  return { w, seated: seated.id, promoId: p.id, code: p.code, cancel };
}

describe("races at the expiry deadline (edge)", { concurrency: true }, () => {
  test("C-354 C-286 C-353 C-345 a payment at the moment of expiry and a rival buying the freed unit never both win", async (t) => {
    const races = await Promise.all(OFFSETS.map((o) => payAtDeadline(t, o)));
    if (races.some((r) => r === null)) return;
    const problems: string[] = [];
    for (const r of races as PayRace[]) {
      problems.push(...bad5xx(r.all));
      const paid = r.pay.status === 200;
      if (!paid && r.pay.status !== 409) problems.push(`offset ${r.offset}: pay gave ${r.pay.status} ${r.pay.text.slice(0, 150)}`);
      if (!paid && r.pay.err?.code !== "invalid_order_state") problems.push(`offset ${r.offset}: a refused pay must be 409 invalid_order_state, got ${r.pay.text.slice(0, 150)}`);
      if (paid && r.rivalWon) problems.push(`offset ${r.offset}: the buyer paid AND the rival got 201 for the only unit (oversold)`);
      const order = expectOk(await api<OrderBody>("GET", `/api/orders/${r.orderId}`, { token: r.w.buyer.token }));
      if (paid !== (order.order.status === "paid")) problems.push(`offset ${r.offset}: pay ${r.pay.status} but the order is ${order.order.status}`);
      const entries = await entriesFor(r.w, r.orderId);
      if (entries.length !== (paid ? 1 : 0)) problems.push(`offset ${r.offset}: pay ${r.pay.status} wrote ${entries.length} ledger entries`);
      const tt = await ticketType(r.w.owner.token, r.w.org.id, r.w.event.id, r.w.tt.id);
      if (tt.remaining < 0) problems.push(`offset ${r.offset}: remaining ${tt.remaining}`);
    }
    assert.deepEqual(problems, []);
  });

  test("C-356 C-353 C-733 C-734 C-805 a cancel at the moment of expiry releases units, seat and redemption once, never twice", async (t) => {
    const races = await Promise.all(OFFSETS.map((o) => cancelAtDeadline(t, o)));
    if (races.some((r) => r === null)) return;
    const problems: string[] = [];
    for (const [i, r] of (races as CancelRace[]).entries()) {
      const tag = `offset ${OFFSETS[i]}`;
      if (r.cancel.status !== 200 && r.cancel.status !== 409) problems.push(`${tag}: cancel gave ${r.cancel.status} ${r.cancel.text.slice(0, 150)}`);
    }
    await sleep(1500);
    for (const [i, r] of (races as CancelRace[]).entries()) {
      const tag = `offset ${OFFSETS[i]}`;
      const { w } = r;
      const tt = await ticketType(w.owner.token, w.org.id, w.event.id, w.tt.id);
      if (tt.remaining !== 2) problems.push(`${tag}: remaining is ${tt.remaining}, expected exactly the quantity 2`);
      const promo = await readPromo(w.owner.token, w.org.id, w.event.id, r.promoId);
      if (promo.redemptions !== 0) problems.push(`${tag}: redemptions is ${promo.redemptions}, expected 0`);
      const seats = await statuses(w.event.id, r.seated);
      if (seats.D1 !== "available") problems.push(`${tag}: seat D1 is ${String(seats.D1)}`);
      const [a, b, c] = [await register(), await register(), await register()];
      const take = await post(a.token, w.event.id, { items: [{ ticket_type_id: w.tt.id, quantity: 2 }], promo_code: r.code });
      if (take.status !== 201) problems.push(`${tag}: buying the 2 freed units with the code gave ${take.status} ${take.text.slice(0, 150)}`);
      const over = await post(b.token, w.event.id, { items: [{ ticket_type_id: w.tt.id, quantity: 1 }] });
      if (over.status !== 409) problems.push(`${tag}: a third unit was sold (${over.status}): released twice`);
      const code = await post(c.token, w.event.id, { items: [{ ticket_type_id: r.seated, seats: ["D2"] }], promo_code: r.code });
      if (code.status !== 409 || code.err?.code !== "promo_code_exhausted") problems.push(`${tag}: a second redemption of a max-1 code gave ${code.status} ${code.text.slice(0, 150)}`);
    }
    assert.deepEqual(problems, []);
  });

  test("C-412 C-413 C-420 a cancel at the moment of expiry promotes one waiter for the one released unit, not two", async (t) => {
    const runs = await Promise.all(
      OFFSETS.map(async (offset) => {
        const w = await world({ tt: { quantity: 1 } });
        const held = expectOk(await post(w.buyer.token, w.event.id, { items: [{ ticket_type_id: w.tt.id, quantity: 1 }] }), 201);
        const deadline = deadlineOf(t, held.order);
        if (deadline === null) return null;
        const waiters = [await register(), await register()];
        for (const a of waiters) expectOk(await join(a.token, w.event.id, w.tt.id), 201);
        await until(deadline + offset);
        const cancel = await cancelReq(w.buyer.token, held.order.id);
        return { w, waiters, cancel, offset };
      }),
    );
    if (runs.some((r) => r === null)) return;
    const problems: string[] = [];
    for (const r of runs) {
      if (!r) continue;
      const [firstIn, second] = r.waiters as [Account, Account];
      const promoted = await eventually(`offset ${r.offset}: the first waiter is promoted`, async () => (await ordersFor(firstIn.token, r.w.event.id))[0], 10_000);
      if (promoted.status !== "pending") problems.push(`offset ${r.offset}: the promoted order is ${promoted.status}`);
      await sleep(500);
      const secondOrders = await ordersFor(second.token, r.w.event.id);
      if (secondOrders.length) problems.push(`offset ${r.offset}: the second waiter was promoted too (one unit released twice)`);
      const pos = await myPosition(second.token, r.w.event.id, r.w.tt.id);
      if (pos.status !== 200 || pos.body.position !== 1) problems.push(`offset ${r.offset}: the second waiter should be first in line now, got ${pos.status} ${pos.text.slice(0, 100)}`);
    }
    assert.deepEqual(problems, []);
  });
});
