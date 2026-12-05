import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, listAll } from "../lib/http.ts";
import type { Res } from "../lib/http.ts";
import { ledger, refundReq, register } from "../lib/fixtures.ts";
import type { Account, LedgerEntry, OrderBody, Ticket, World } from "../lib/fixtures.ts";
import { getOrder } from "../lib/money.ts";
import { buy, pricedWorld, promo, summaryMoney, ticketMoney } from "../lib/pricing.ts";

function no5xx(all: Pick<Res<unknown>, "status" | "req" | "text">[]): void {
  for (const r of all) assert.ok(r.status < 500, `${r.req}: ${r.status} ${r.text.slice(0, 200)}`);
}

interface Bought {
  who: Account;
  o: OrderBody;
}

async function tickets(bought: Bought[]): Promise<{ orders: OrderBody[]; all: Ticket[] }> {
  const orders = await Promise.all(bought.map((b) => getOrder(b.who.token, b.o.order.id)));
  return { orders, all: orders.flatMap((o) => o.tickets) };
}

async function identity(w: World, bought: Bought[]): Promise<{ all: Ticket[]; entries: LedgerEntry[] }> {
  const { orders, all } = await tickets(bought);
  const l = await ledger(w.owner.token, w.org.id);
  const entries = await listAll<LedgerEntry>(`/api/orgs/${w.org.id}/ledger`, w.owner.token);
  const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);
  const payments = entries.filter((e) => e.type === "payment");
  const refunds = entries.filter((e) => e.type === "refund");
  assert.equal(payments.length, orders.length, "one payment entry per paid order");
  assert.equal(l.summary.gross_cents, sum(payments.map((e) => e.amount_cents)), "gross = sum of payment entries");
  assert.equal(l.summary.gross_cents, sum(orders.map((o) => o.order.total_cents)), "gross = sum of the totals of every paid order");
  const voided = all.filter((t) => t.status === "void");
  assert.equal(l.summary.refunded_cents, sum(refunds.map((e) => e.amount_cents)), "refunded = sum of refund entries");
  assert.equal(l.summary.refunded_cents, sum(voided.map((t) => ticketMoney(t).refunded)), "refunded = sum of refunded_cents over void tickets");
  assert.equal(l.summary.net_cents, l.summary.gross_cents - l.summary.refunded_cents);
  for (const t of all.filter((x) => x.status !== "void")) assert.equal(ticketMoney(t).refunded, 0, `valid ticket ${t.id} has refunded_cents 0`);
  const feesBack = sum(voided.map((t) => {
    const m = ticketMoney(t);
    return m.refunded - m.paid - m.tax;
  }));
  const s = summaryMoney(l.summary);
  assert.equal(s.fees, sum(all.map((t) => ticketMoney(t).fee)) - feesBack, "fees_cents = fees charged minus fees paid back");
  assert.equal(s.tax, sum(all.filter((t) => t.status !== "void").map((t) => ticketMoney(t).tax)), "tax_cents = tax of tickets not refunded");
  return { all, entries };
}

describe("money with fees and tax under concurrency", () => {
  test("C-781 C-779 C-780 C-777 C-772 C-773 concurrent purchases (some with a code) and refunds keep gross, refunded, fees and tax equal to the orders and tickets", async () => {
    const w = await pricedWorld({ price: 1999, fee: 150, bps: 1300, quantity: 500 });
    const p = await promo(w, { discount_type: "percent", discount_value: 10 });
    const buyers = await Promise.all(Array.from({ length: 20 }, () => register()));
    const first: Bought[] = await Promise.all(
      buyers.map(async (who, i) => ({ who, o: await buy(who.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }], i % 2 === 0 ? p.code : undefined) })),
    );
    const late = await Promise.all(Array.from({ length: 10 }, () => register()));
    const [refunds, more] = await Promise.all([
      Promise.all(first.slice(0, 10).map((b) => refundReq(w.owner.token, w.org.id, b.o.order.id, [b.o.tickets[0]?.id ?? ""]))),
      Promise.all(late.map(async (who) => ({ who, o: await buy(who.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]) }))),
    ]);
    no5xx(refunds);
    for (const r of refunds) assert.equal(r.status, 201, `${r.req}: ${r.text}`);
    const { all } = await identity(w, [...first, ...more]);
    const voided = all.filter((t) => t.status === "void");
    assert.equal(voided.length, 10);
    for (const t of voided) {
      const m = ticketMoney(t);
      assert.equal(m.refunded, m.paid + m.tax, `refund of ${t.id} keeps the fee`);
    }
  });

  test("C-781 C-774 C-779 C-780 refunds racing an event cancel: every ticket is paid back once, fees only by the cancel", async () => {
    const w = await pricedWorld({ price: 1300, fee: 200, bps: 825, quantity: 200 });
    const buyers = await Promise.all(Array.from({ length: 8 }, () => register()));
    const bought: Bought[] = await Promise.all(buyers.map(async (who) => ({ who, o: await buy(who.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }]) })));
    const [refunds, cancel] = await Promise.all([
      Promise.all(bought.map((b) => refundReq(w.owner.token, w.org.id, b.o.order.id, [b.o.tickets[0]?.id ?? ""]))),
      api("POST", `/api/orgs/${w.org.id}/events/${w.event.id}/cancel`, { token: w.owner.token }),
    ]);
    no5xx([...refunds, cancel]);
    assert.equal(cancel.status, 200, `${cancel.req}: ${cancel.text}`);
    const { all } = await identity(w, bought);
    for (const t of all) {
      assert.equal(t.status, "void");
      const m = ticketMoney(t);
      assert.ok([m.paid + m.tax, m.paid + m.fee + m.tax].includes(m.refunded), `ticket ${t.id} refunded ${m.refunded}`);
    }
    const s = summaryMoney((await ledger(w.owner.token, w.org.id)).summary);
    assert.equal(s.tax, 0);
  });
});
