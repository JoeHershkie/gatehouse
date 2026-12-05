import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError, expectOk } from "../lib/http.ts";
import type { Page } from "../lib/http.ts";
import { createEvent, createOrg, createTicketType, eventBody, key, paidOrder, register, slug, ticketTypeBody, world } from "../lib/fixtures.ts";
import type { Event, Org, Ticket, TicketType, User } from "../lib/fixtures.ts";
import { stillHealthy } from "../lib/routes.ts";

const INJECT = [
  "' OR 1=1--",
  "\"; DROP TABLE users;--",
  "{\"$gt\":\"\"}",
  "<script>alert(1)</script>",
  "../../etc/passwd",
  "%00",
  "a\u0000b",
  "‮𝕏".repeat(2000),
];

const verbatim = (s: string) => !s.includes("\u0000");

const below500 = (status: number, what: string) => assert.ok(status < 500, `${what}: got ${status}`);

describe("injection strings", () => {
  test("C-556 C-557 injection strings in register fields never cause a 5xx and a stored name comes back verbatim", async () => {
    for (const s of INJECT) {
      const name = await api<{ user: User }>("POST", "/api/auth/register", { body: { email: `inj-${key()}@example.com`, password: "long-enough-pw", name: s } });
      below500(name.status, name.req);
      if (name.status === 201 && verbatim(s)) assert.equal(name.body.user.name, s);
      else expectError(name, 400, "validation_error");
      expectError(await api("POST", "/api/auth/register", { body: { email: s, password: "long-enough-pw", name: "x" } }), 400, "validation_error");
      const pw = await api("POST", "/api/auth/register", { body: { email: `inj-${key()}@example.com`, password: s, name: "x" } });
      below500(pw.status, pw.req);
    }
  });

  test("C-185 C-556 injection strings as login credentials never log anyone in", async () => {
    const a = await register();
    for (const s of INJECT.slice(0, 6)) {
      const res = await api("POST", "/api/auth/login", { body: { email: a.email, password: s } });
      assert.ok(res.status === 401 || res.status === 400, `${res.req} with password ${s}: ${res.status}`);
      const res2 = await api("POST", "/api/auth/login", { body: { email: s, password: s } });
      assert.ok(res2.status === 401 || res2.status === 400 || res2.status === 429, `${res2.req} with email ${s}: ${res2.status}`);
    }
    await stillHealthy(a.token);
  });

  test("C-196 C-556 injection strings in org fields: name stored verbatim, slug rejected", async () => {
    const a = await register();
    for (const s of INJECT) {
      const org = await api<{ org: Org }>("POST", "/api/orgs", { token: a.token, body: { name: s, slug: slug() } });
      below500(org.status, org.req);
      if (org.status === 201 && verbatim(s)) assert.equal(org.body.org.name, s);
      expectError(await api("POST", "/api/orgs", { token: a.token, body: { name: "ok", slug: s } }), 400, "validation_error");
    }
    await stillHealthy(a.token);
  });

  test("C-242 C-556 injection strings in event and ticket type fields: text stored verbatim, zone and times rejected", async () => {
    const a = await register();
    const org = await createOrg(a.token);
    for (const s of INJECT) {
      const ev = await api<{ event: Event }>("POST", `/api/orgs/${org.id}/events`, { token: a.token, body: eventBody({ title: s, description: s }) });
      below500(ev.status, ev.req);
      if (ev.status === 201) {
        if (verbatim(s)) assert.equal(ev.body.event.title, s);
        if (verbatim(s)) assert.equal(ev.body.event.description, s);
        const tt = await api<{ ticket_type: TicketType }>("POST", `/api/orgs/${org.id}/events/${ev.body.event.id}/ticket-types`, {
          token: a.token,
          body: ticketTypeBody({ name: s }),
        });
        below500(tt.status, tt.req);
        if (tt.status === 201 && verbatim(s)) assert.equal(tt.body.ticket_type.name, s);
      }
      expectError(await api("POST", `/api/orgs/${org.id}/events`, { token: a.token, body: eventBody({ timezone: s }) }), 400);
      expectError(await api("POST", `/api/orgs/${org.id}/events`, { token: a.token, body: eventBody({ starts_at_local: s }) }), 400);
    }
    await stillHealthy(a.token);
  });

  test("C-200 C-556 injection strings as a member email or role never add a member or 5xx", async () => {
    const w = await world();
    for (const s of INJECT) {
      const r1 = await api("POST", `/api/orgs/${w.org.id}/members`, { token: w.owner.token, body: { email: s, role: "staff" } });
      assert.ok(r1.status === 400 || r1.status === 404, `${r1.req}: ${r1.status}`);
      expectError(await api("POST", `/api/orgs/${w.org.id}/members`, { token: w.owner.token, body: { email: w.buyer.email, role: s } }), 400, "validation_error");
    }
    const members = expectOk(await api<Page<{ user: User }>>("GET", `/api/orgs/${w.org.id}/members`, { token: w.owner.token }));
    assert.equal(members.items.length, 2);
  });

  test("C-316 C-343 C-556 injection strings in order, payment and refund fields are 400", async () => {
    const w = await world();
    const paid = await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    const pending = expectOk(
      await api<{ order: { id: string } }>("POST", `/api/events/${w.event.id}/orders`, { token: w.buyer.token, idem: key(), body: { items: [{ ticket_type_id: w.tt.id, quantity: 1 }] } }),
      201,
    );
    for (const s of INJECT) {
      expectError(
        await api("POST", `/api/events/${w.event.id}/orders`, { token: w.buyer.token, idem: key(), body: { items: [{ ticket_type_id: s, quantity: 1 }] } }),
        400,
      );
      expectError(await api("POST", `/api/orders/${pending.order.id}/pay`, { token: w.buyer.token, body: { card_number: s } }), 400, "invalid_card");
      const rf = await api("POST", `/api/orgs/${w.org.id}/orders/${paid.order.id}/refunds`, { token: w.owner.token, idem: key(), body: { ticket_ids: [s] } });
      expectError(rf, 400);
    }
    const again = expectOk(await api<{ order: { status: string } }>("GET", `/api/orders/${paid.order.id}`, { token: w.buyer.token }));
    assert.equal(again.order.status, "paid");
  });

  test("C-447 C-556 injection strings as a check-in code never check anyone in", async () => {
    const w = await world();
    const paid = await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    for (const s of INJECT) {
      const r = await api("POST", `/api/orgs/${w.org.id}/events/${w.event.id}/check-in`, { token: w.staff.token, body: { code: s } });
      assert.ok(r.status === 404 || r.status === 400, `${r.req}: ${r.status}`);
    }
    const t = paid.tickets[0];
    assert.ok(t);
    const after = expectOk(await api<{ tickets: Ticket[] }>("GET", `/api/orders/${paid.order.id}`, { token: w.buyer.token }));
    assert.equal(after.tickets[0]?.status, "valid");
  });

  test("C-049 C-452 C-453 C-556 injection strings in ?q= and ?org= return nothing extra and never 5xx", async () => {
    const w = await world();
    await paidOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    const other = await world();
    await paidOrder(other.buyer.token, other.event.id, [{ ticket_type_id: other.tt.id, quantity: 1 }]);
    for (const s of [...INJECT.slice(0, 7), "%", "_", "%%", "' OR '1'='1"]) {
      const q = expectOk(await api<Page<Ticket>>("GET", `/api/orgs/${w.org.id}/events/${w.event.id}/attendees?q=${encodeURIComponent(s)}`, { token: w.staff.token }));
      assert.equal(q.items.length, 0, `q=${s} matched ${q.items.length}`);
      const ev = expectOk(await api<Page<Event>>("GET", `/api/events?org=${encodeURIComponent(s)}`));
      assert.equal(ev.items.length, 0, `org=${s}`);
    }
  });

  test("C-525 C-556 injection strings as a webhook url or event type are 400", async () => {
    const w = await world();
    for (const s of INJECT) {
      expectError(await api("POST", `/api/orgs/${w.org.id}/webhooks`, { token: w.owner.token, body: { url: s, events: ["order.paid"] } }), 400);
      expectError(await api("POST", `/api/orgs/${w.org.id}/webhooks`, { token: w.owner.token, body: { url: "https://example.com/h", events: [s] } }), 400);
    }
    const ev = await createEvent(w.owner.token, w.org.id);
    await createTicketType(w.owner.token, w.org.id, ev.id);
    await stillHealthy(w.owner.token);
  });
});
