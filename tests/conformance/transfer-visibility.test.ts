import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectOk } from "./lib/http.ts";
import type { Order, OrderBody, Ticket } from "./lib/fixtures.ts";
import { absent, attendees, checkInReq, exportRows, held, noCode, recipient, sameEmail, sold, transfer } from "./lib/transfers.ts";

describe("who sees a ticket code after a transfer", () => {
  test("C-856 C-857 C-858 the buyer's order detail still lists every ticket; the transferred one has no code and shows the new holder_email", async () => {
    const s = await sold(2);
    const [t, kept] = s.tickets;
    assert.ok(t && kept);
    const to = await recipient();
    await transfer(s.buyer.token, t.id, to.email);
    const fresh = (await held(to.token, t.id)).code;
    const res = await api<OrderBody>("GET", `/api/orders/${s.paid.order.id}`, { token: s.buyer.token });
    const body = expectOk(res);
    assert.deepEqual(body.tickets.map((x) => x.id).sort(), [t.id, kept.id].sort(), "the buyer still sees every ticket of the order");
    const moved = body.tickets.find((x) => x.id === t.id);
    noCode(moved, "the transferred ticket in the buyer's order detail");
    sameEmail(moved?.holder_email, to.email, "holder_email of the transferred ticket in the buyer's order detail");
    absent(res.text, fresh, "the buyer's order detail");
    absent(res.text, t.code, "the buyer's order detail (old code)");
    const mine = body.tickets.find((x) => x.id === kept.id);
    assert.equal(mine?.code, kept.code, "the ticket the buyer still holds keeps its code in their order detail");
  });

  test("C-856 C-857 the buyer's GET /api/me/orders never carries the new code of a ticket someone else now holds", async () => {
    const s = await sold(2);
    const t = s.tickets[0];
    assert.ok(t);
    const to = await recipient();
    await transfer(s.buyer.token, t.id, to.email);
    const fresh = (await held(to.token, t.id)).code;
    const res = await api<{ items: (Order & { tickets?: Ticket[] })[] }>("GET", "/api/me/orders?limit=100", { token: s.buyer.token });
    const page = expectOk(res);
    assert.ok(page.items.some((o) => o.id === s.paid.order.id), "the buyer still lists the order");
    absent(res.text, fresh, "the buyer's GET /api/me/orders");
    const listed = page.items.find((o) => o.id === s.paid.order.id)?.tickets?.find((x) => x.id === t.id);
    if (listed) {
      noCode(listed, "the transferred ticket in GET /api/me/orders");
      sameEmail(listed.holder_email, to.email, "holder_email in GET /api/me/orders");
    }
  });

  test("C-854 C-855 the new holder sees the new code; the previous holder sees it nowhere (order detail, my tickets, my orders, the transfer response)", async () => {
    const s = await sold();
    const t = s.tickets[0];
    assert.ok(t);
    const to = await recipient();
    const out = await api("POST", `/api/tickets/${t.id}/transfer`, { token: s.buyer.token, body: { to_email: to.email } });
    expectOk(out);
    const fresh = (await held(to.token, t.id)).code;
    assert.ok(fresh);
    absent(out.text, fresh, "the transfer response");
    for (const path of [`/api/orders/${s.paid.order.id}`, "/api/me/tickets?limit=100", "/api/me/orders?limit=100"]) {
      const r = await api("GET", path, { token: s.buyer.token });
      expectOk(r);
      absent(r.text, fresh, `GET ${path} as the previous holder`);
    }
    const theirs = expectOk(await api<{ items: Ticket[] }>("GET", "/api/me/tickets?limit=100", { token: to.token })).items.find((x) => x.id === t.id);
    assert.equal(theirs?.code, fresh, "the new holder's GET /api/me/tickets carries the new code");
  });

  test("C-854 C-855 the org's staff check the new holder in with the new code; a later holder's code is hidden from the earlier one", async () => {
    const s = await sold();
    const t = s.tickets[0];
    assert.ok(t);
    const a = await recipient("A");
    const b = await recipient("B");
    await transfer(s.buyer.token, t.id, a.email);
    await transfer(a.token, t.id, b.email);
    const fresh = (await held(b.token, t.id)).code;
    for (const token of [s.buyer.token, a.token]) {
      const r = await api("GET", "/api/me/tickets?limit=100", { token });
      absent(r.text, fresh, "an earlier holder's GET /api/me/tickets");
    }
    const done = expectOk(await checkInReq(s, s.staff.token, fresh));
    assert.equal(done.ticket.id, t.id);
    sameEmail(done.ticket.holder_email, b.email, "holder_email in the check-in response");
  });

  test("C-859 C-860 C-854 the attendee list and the CSV export show the current holder and no code", async () => {
    const s = await sold(2);
    const [t, kept] = s.tickets;
    assert.ok(t && kept);
    const to = await recipient("New Holder");
    await transfer(s.buyer.token, t.id, to.email);
    const fresh = (await held(to.token, t.id)).code;
    const list = await attendees(s);
    sameEmail(list.find((x) => x.id === t.id)?.holder_email, to.email, "attendee list holder_email of the transferred ticket");
    sameEmail(list.find((x) => x.id === kept.id)?.holder_email, s.buyer.email, "attendee list holder_email of the kept ticket");
    const raw = await api("GET", `/api/orgs/${s.org.id}/events/${s.event.id}/attendees?limit=100`, { token: s.staff.token });
    absent(raw.text, fresh, "the attendee list");
    const csv = await exportRows(s);
    sameEmail(csv.rows.find((r) => r.ticket_id === t.id)?.email, to.email, "CSV email of the transferred ticket");
    sameEmail(csv.rows.find((r) => r.ticket_id === kept.id)?.email, s.buyer.email, "CSV email of the kept ticket");
    absent(csv.raw, fresh, "the CSV export");
  });
});
