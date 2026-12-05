import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError, expectIso, expectOk } from "./lib/http.ts";
import type { Page } from "./lib/http.ts";
import { CARD_DECLINED, createTicketType, key, ledger, paidOrder, refundReq, register, world } from "./lib/fixtures.ts";
import type { LedgerEntry, Summary, World } from "./lib/fixtures.ts";
import { boughtWorld, checkIn } from "./lib/money.ts";
import { moneyTotals } from "./lib/pricing.ts";

type LedgerPage = Page<LedgerEntry> & { summary: Summary };

async function allPages(w: World, limit: number): Promise<LedgerPage[]> {
  const pages: LedgerPage[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < 100; i++) {
    const q: string = `?limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const page: LedgerPage = expectOk(await api<LedgerPage>("GET", `/api/orgs/${w.org.id}/ledger${q}`, { token: w.owner.token }));
    pages.push(page);
    cursor = page.next_cursor;
    if (!cursor) break;
  }
  return pages;
}

async function activity(): Promise<{ w: World; refunded: number; gross: number }> {
  const w = await world({ tt: { price_cents: 2500 } });
  const a = await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }]);
  const other = await register();
  await paidOrder(other.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
  const t0 = a.tickets[0];
  assert.ok(t0);
  expectOk(await refundReq(w.owner.token, w.org.id, a.order.id, [t0.id]), 201);
  return { w, gross: 7500, refunded: 2500 };
}

describe("ledger", () => {
  test("C-368 C-392 C-113 C-114 the ledger returns 200 {items, next_cursor, summary} with entry fields and payment/refund types", async () => {
    const { w } = await activity();
    const body = expectOk(await api<LedgerPage>("GET", `/api/orgs/${w.org.id}/ledger`, { token: w.owner.token }));
    assert.ok(Array.isArray(body.items));
    assert.equal(body.next_cursor, null);
    assert.ok(body.summary && typeof body.summary === "object");
    assert.equal(body.items.length, 3);
    for (const e of body.items) {
      assert.equal(typeof e.id, "string");
      assert.equal(e.org_id, w.org.id);
      assert.equal(typeof e.order_id, "string");
      assert.ok(["payment", "refund"].includes(e.type), e.type);
      assert.ok(Number.isInteger(e.amount_cents));
      expectIso(e.created_at, "ledger entry created_at");
    }
    assert.deepEqual(body.items.map((e) => e.type), ["payment", "payment", "refund"]);
  });

  test("C-392 ledger entries are paginated oldest first", async () => {
    const { w } = await activity();
    const pages = await allPages(w, 1);
    assert.equal(pages.length, 3);
    for (const p of pages.slice(0, -1)) assert.equal(typeof p.next_cursor, "string");
    assert.equal(pages.at(-1)?.next_cursor, null);
    const items = pages.flatMap((p) => p.items);
    assert.equal(items.length, 3);
    assert.equal(new Set(items.map((e) => e.id)).size, 3);
    const times = items.map((e) => Date.parse(e.created_at));
    assert.deepEqual([...times].sort((x, y) => x - y), times);
    assert.equal(items.at(-1)?.type, "refund");
  });

  test("C-679 the summary covers the whole org on every page", async () => {
    const { w, gross, refunded } = await activity();
    const pages = await allPages(w, 1);
    for (const p of pages) assert.deepEqual(moneyTotals(p.summary), { gross_cents: gross, refunded_cents: refunded, net_cents: gross - refunded });
    const two = await allPages(w, 2);
    for (const p of two) assert.deepEqual(p.summary, pages[0]?.summary);
  });

  test("C-778 C-397 C-398 C-399 summary is {gross_cents, refunded_cents, net_cents, fees_cents, tax_cents}, its totals summed from the entries", async () => {
    const { w, gross, refunded } = await activity();
    const l = await ledger(w.owner.token, w.org.id);
    assert.deepEqual(Object.keys(l.summary).sort(), ["fees_cents", "gross_cents", "net_cents", "refunded_cents", "tax_cents"]);
    const sum = (t: string) => l.items.filter((e) => e.type === t).reduce((s, e) => s + e.amount_cents, 0);
    assert.equal(l.summary.gross_cents, sum("payment"));
    assert.equal(l.summary.refunded_cents, sum("refund"));
    assert.equal(l.summary.net_cents, l.summary.gross_cents - l.summary.refunded_cents);
    assert.equal(l.summary.gross_cents, gross);
    assert.equal(l.summary.refunded_cents, refunded);
    assert.equal(l.summary.net_cents, gross - refunded);
  });

  test("C-778 an org with no activity has an empty ledger and a zero summary", async () => {
    const w = await world();
    const l = await ledger(w.owner.token, w.org.id);
    assert.deepEqual(l.items, []);
    assert.equal(l.next_cursor, null);
    assert.deepEqual(l.summary, { gross_cents: 0, refunded_cents: 0, net_cents: 0, fees_cents: 0, tax_cents: 0 });
  });

  test("C-394 C-395 entries are append-only: earlier entries never change", async () => {
    const w = await world({ tt: { price_cents: 1000 } });
    const a = await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 2 }]);
    const before = await ledger(w.owner.token, w.org.id);
    assert.equal(before.items.length, 1);
    const [t0, t1] = a.tickets;
    assert.ok(t0 && t1);
    expectOk(await refundReq(w.owner.token, w.org.id, a.order.id, [t0.id]), 201);
    expectOk(await refundReq(w.owner.token, w.org.id, a.order.id, [t1.id]), 201);
    expectOk(await api("POST", `/api/orgs/${w.org.id}/events/${w.event.id}/cancel`, { token: w.owner.token }));
    const after = await ledger(w.owner.token, w.org.id);
    assert.deepEqual(after.items[0], before.items[0]);
    assert.equal(after.items.length, 3);
    const routes = [
      ["DELETE", `/api/orgs/${w.org.id}/ledger/${before.items[0]?.id ?? ""}`],
      ["PATCH", `/api/orgs/${w.org.id}/ledger/${before.items[0]?.id ?? ""}`],
      ["DELETE", `/api/orgs/${w.org.id}/ledger`],
    ] as const;
    for (const [m, p] of routes) {
      const res = await api(m, p, { token: w.owner.token, body: { amount_cents: 0 } });
      assert.ok(res.status >= 400 && res.status < 500, `${res.req} must not succeed: ${res.status}`);
    }
    assert.deepEqual((await ledger(w.owner.token, w.org.id)).items, after.items);
  });

  test("C-400 gross_cents equals the total of every order ever paid, whatever its status now", async () => {
    const w = await world({ tt: { price_cents: 1500 } });
    const vip = await createTicketType(w.owner.token, w.org.id, w.event.id, { price_cents: 4000 });
    const a = await paidOrder(w.buyer.token, w.event.id, [
      { ticket_type_id: w.tt.id, quantity: 2 },
      { ticket_type_id: vip.id, quantity: 1 },
    ]);
    const b = await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    assert.equal(a.order.total_cents, 7000);
    expectOk(await refundReq(w.owner.token, w.org.id, a.order.id, a.tickets.map((t) => t.id)), 201);
    const l = await ledger(w.owner.token, w.org.id);
    assert.equal(l.summary.gross_cents, a.order.total_cents + b.order.total_cents);
    assert.equal(l.summary.refunded_cents, 7000);
    assert.equal(l.summary.net_cents, 1500);
  });

  test("C-400 pending, declined and cancelled orders add nothing to gross_cents", async () => {
    const w = await world({ tt: { price_cents: 1500 } });
    const pending = expectOk(await api<{ order: { id: string } }>("POST", `/api/events/${w.event.id}/orders`, {
      token: w.buyer.token,
      idem: key(),
      body: { items: [{ ticket_type_id: w.tt.id, quantity: 1 }] },
    }), 201);
    expectError(await api("POST", `/api/orders/${pending.order.id}/pay`, { token: w.buyer.token, body: { card_number: CARD_DECLINED } }), 402, "payment_declined");
    expectOk(await api("POST", `/api/orders/${pending.order.id}/cancel`, { token: w.buyer.token }));
    const l = await ledger(w.owner.token, w.org.id);
    assert.deepEqual(l.items, []);
    assert.deepEqual(moneyTotals(l.summary), { gross_cents: 0, refunded_cents: 0, net_cents: 0 });
  });

  test("C-781 refunded_cents includes every ticket voided by an event cancellation, checked-in tickets included", async () => {
    const w = await world({ tt: { price_cents: 2000 } });
    const a = await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 3 }]);
    const other = await register();
    const b = await paidOrder(other.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    const t0 = a.tickets[0];
    const t1 = a.tickets[1];
    assert.ok(t0?.code && t1);
    expectOk(await checkIn(w.staff.token, w.org.id, w.event.id, t0.code));
    expectOk(await refundReq(w.owner.token, w.org.id, a.order.id, [t1.id]), 201);
    expectOk(await api("POST", `/api/orgs/${w.org.id}/events/${w.event.id}/cancel`, { token: w.owner.token }));
    const l = await ledger(w.owner.token, w.org.id);
    assert.equal(l.summary.gross_cents, a.order.total_cents + b.order.total_cents);
    assert.equal(l.summary.refunded_cents, 8000);
    assert.equal(l.summary.net_cents, 0);
    const refunds = l.items.filter((e) => e.type === "refund");
    assert.equal(refunds.reduce((s, e) => s + e.amount_cents, 0), 8000);
  });

  test("C-781 refunded_cents counts the price each ticket was bought at", async () => {
    const w = await boughtWorld(2, { tt: { price_cents: 3000 } });
    expectOk(await api("PATCH", `/api/orgs/${w.org.id}/events/${w.event.id}/ticket-types/${w.tt.id}`, { token: w.owner.token, body: { price_cents: 100 } }));
    const t0 = w.paid.tickets[0];
    assert.ok(t0);
    const r = expectOk(await refundReq(w.owner.token, w.org.id, w.paid.order.id, [t0.id]), 201);
    assert.equal(r.refund.amount_cents, 3000);
    assert.equal((await ledger(w.owner.token, w.org.id)).summary.refunded_cents, 3000);
  });

  test("C-392 the ledger only holds the org's own entries", async () => {
    const a = await boughtWorld(1, { tt: { price_cents: 700 } });
    const b = await boughtWorld(2, { tt: { price_cents: 900 } });
    const la = await ledger(a.owner.token, a.org.id);
    const lb = await ledger(b.owner.token, b.org.id);
    assert.deepEqual(la.items.map((e) => e.order_id), [a.paid.order.id]);
    assert.deepEqual(lb.items.map((e) => e.order_id), [b.paid.order.id]);
    assert.equal(la.summary.gross_cents, 700);
    assert.equal(lb.summary.gross_cents, 1800);
  });

  test("C-678 C-671 C-674 staff reading the ledger is 403 forbidden", async () => {
    const w = await boughtWorld(1);
    expectError(await api("GET", `/api/orgs/${w.org.id}/ledger`, { token: w.staff.token }), 403, "forbidden");
  });

  test("C-678 C-130 a buyer or stranger reading the ledger is 404, without a token 401", async () => {
    const w = await boughtWorld(1);
    const stranger = await register();
    expectError(await api("GET", `/api/orgs/${w.org.id}/ledger`, { token: w.buyer.token }), 404, "not_found");
    expectError(await api("GET", `/api/orgs/${w.org.id}/ledger`, { token: stranger.token }), 404, "not_found");
    const other = await world();
    expectError(await api("GET", `/api/orgs/${w.org.id}/ledger`, { token: other.owner.token }), 404, "not_found");
    expectError(await api("GET", `/api/orgs/${w.org.id}/ledger`), 401, "unauthenticated");
  });

  test("C-128 C-368 an owner reads the ledger with the default limit", async () => {
    const w = await boughtWorld(1);
    const res = await api<LedgerPage>("GET", `/api/orgs/${w.org.id}/ledger`, { token: w.owner.token });
    const body = expectOk(res);
    assert.equal(body.items.length, 1);
    assert.equal(body.items[0]?.type, "payment");
    assert.equal(body.items[0]?.amount_cents, w.paid.order.total_cents);
  });
});
