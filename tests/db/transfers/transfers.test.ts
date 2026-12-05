import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";
import { buildApp, loadModules } from "../../../src/app.ts";
import { issueToken } from "../../../src/shared/auth.ts";
import { addMember, buildEvent, buildOrg, buildTicketType, buildUser, buildWebhook } from "../../../src/shared/builders.ts";
import { loadConfig } from "../../../src/shared/config.ts";
import { many, one } from "../../../src/shared/db.ts";
import { newId } from "../../../src/shared/ids.ts";
import { setCursorKey } from "../../../src/shared/pagination.ts";
import type { EventRow, OrgRow, TicketTypeRow, UserRow } from "../../../src/shared/serialize.ts";
import { testPool } from "../helpers.ts";

const db = testPool();
let app: FastifyInstance;

before(async () => {
  const key = await one<{ value: string }>(db, "SELECT value FROM app_config WHERE key = 'cursor_key'");
  setCursorKey(key?.value ?? "");
  app = await buildApp({ db, config: { ...loadConfig(), logLevel: "silent" } }, await loadModules());
});
after(async () => {
  await app.close();
  await db.end();
});

interface Ticket {
  id: string;
  order_id: string;
  ticket_type_id: string;
  event_id: string;
  holder_email: string;
  holder_name: string;
  status: string;
  seat: string | null;
  price_cents: number;
  price_paid_cents: number;
  fee_cents: number;
  tax_cents: number;
  refunded_cents: number;
  transfer_count: number;
  code?: string;
}
interface Person {
  user: UserRow;
  token: string;
}
interface World {
  owner: Person;
  staff: Person;
  buyer: Person;
  org: OrgRow;
  event: EventRow;
  tt: TicketTypeRow;
}

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const errorCode = (res: { json: () => unknown }) => (res.json() as { error: { code: string } }).error.code;
const tag = () => newId().slice(0, 8);

async function person(email?: string): Promise<Person> {
  const user = await buildUser(db, email ? { email } : {});
  return { user, token: await issueToken(db, user.id) };
}

async function world(): Promise<World> {
  const owner = await person();
  const staff = await person();
  const buyer = await person(`Buyer-${tag()}@Example.test`);
  const org = await buildOrg(db, owner.user);
  await addMember(db, org.id, staff.user.id, "staff");
  const event = await buildEvent(db, org.id);
  const tt = await buildTicketType(db, event.id, { priceCents: 2500, quantity: 100 });
  return { owner, staff, buyer, org, event, tt };
}

async function buy(w: World, quantity = 1): Promise<{ orderId: string; tickets: Ticket[] }> {
  const created = await app.inject({
    method: "POST",
    url: `/api/events/${w.event.id}/orders`,
    headers: { ...bearer(w.buyer.token), "idempotency-key": `buy-${tag()}` },
    payload: { items: [{ ticket_type_id: w.tt.id, quantity }] },
  });
  assert.equal(created.statusCode, 201, created.body);
  const orderId = created.json<{ order: { id: string } }>().order.id;
  const paid = await app.inject({
    method: "POST",
    url: `/api/orders/${orderId}/pay`,
    headers: bearer(w.buyer.token),
    payload: { card_number: "4242424242424242" },
  });
  assert.equal(paid.statusCode, 200, paid.body);
  return { orderId, tickets: paid.json<{ tickets: Ticket[] }>().tickets };
}

const transfer = (token: string, ticketId: string, payload: unknown) =>
  app.inject({ method: "POST", url: `/api/tickets/${ticketId}/transfer`, headers: bearer(token), payload: payload as Record<string, unknown> });
const read = (token: string, ticketId: string) => app.inject({ method: "GET", url: `/api/tickets/${ticketId}`, headers: bearer(token) });
const checkIn = (w: World, code: string) =>
  app.inject({ method: "POST", url: `/api/orgs/${w.org.id}/events/${w.event.id}/check-in`, headers: bearer(w.staff.token), payload: { code } });
const refund = (w: World, orderId: string, ticketIds: string[]) =>
  app.inject({
    method: "POST",
    url: `/api/orgs/${w.org.id}/orders/${orderId}/refunds`,
    headers: { ...bearer(w.owner.token), "idempotency-key": `refund-${tag()}` },
    payload: { ticket_ids: ticketIds },
  });
const myTickets = async (token: string) =>
  (await app.inject({ method: "GET", url: "/api/me/tickets?limit=100", headers: bearer(token) })).json<{ items: Ticket[] }>().items;

test("the holder reads the ticket with its code; a transfer moves it to the recipient with a new code", async () => {
  const w = await world();
  const { orderId, tickets } = await buy(w);
  const before = tickets[0];
  assert.ok(before?.code);

  const own = await read(w.buyer.token, before.id);
  assert.equal(own.statusCode, 200);
  assert.deepEqual(own.json<{ ticket: Ticket }>().ticket, before);

  const friend = await person(`friend-${tag()}@example.test`);
  const sentTo = friend.user.email.toUpperCase();
  const moved = await transfer(w.buyer.token, before.id, { to_email: sentTo });
  assert.equal(moved.statusCode, 200, moved.body);
  const shown = moved.json<{ ticket: Ticket }>().ticket;
  assert.equal("code" in shown, false);
  assert.equal(shown.holder_email, sentTo);
  assert.equal(shown.transfer_count, 1);
  const oldCode = before.code;
  const unchanged = (t: Ticket) => ({ ...t, code: undefined, holder_email: undefined, transfer_count: undefined });
  assert.deepEqual(unchanged(shown), unchanged(before));
  assert.equal(shown.order_id, orderId);

  const theirs = await read(friend.token, before.id);
  assert.equal(theirs.statusCode, 200);
  const newCode = theirs.json<{ ticket: Ticket }>().ticket.code;
  assert.ok(newCode);
  assert.notEqual(newCode, oldCode);

  assert.equal((await read(w.buyer.token, before.id)).statusCode, 404);
  const again = await transfer(w.buyer.token, before.id, { to_email: `x-${tag()}@example.test` });
  assert.equal(again.statusCode, 404);
  assert.equal(errorCode(again), "not_found");

  assert.equal((await myTickets(w.buyer.token)).some((t) => t.id === before.id), false);
  assert.equal((await myTickets(friend.token)).some((t) => t.id === before.id), true);

  const stale = await checkIn(w, oldCode ?? "");
  assert.equal(stale.statusCode, 404);
  const admitted = await checkIn(w, newCode);
  assert.equal(admitted.statusCode, 200);
});

test("the recipient needs no account, and nobody but the holder reads or transfers the ticket", async () => {
  const w = await world();
  const { tickets } = await buy(w);
  const id = tickets[0]?.id ?? "";
  const outsider = await person();
  for (const token of [outsider.token, w.owner.token, w.staff.token]) {
    assert.equal((await read(token, id)).statusCode, 404);
    const res = await transfer(token, id, { to_email: "not an email" });
    assert.equal(res.statusCode, 404);
  }
  assert.equal((await app.inject({ method: "GET", url: `/api/tickets/${id}` })).statusCode, 401);
  assert.equal((await app.inject({ method: "POST", url: `/api/tickets/${id}/transfer`, payload: { to_email: "a@b.co" } })).statusCode, 401);
  assert.equal((await read(w.buyer.token, newId())).statusCode, 404);
  assert.equal((await read(w.buyer.token, "%00")).statusCode, 404);

  const nobody = `nobody-${tag()}@example.test`;
  const res = await transfer(w.buyer.token, id, { to_email: nobody });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json<{ ticket: Ticket }>().ticket.holder_email, nobody);
});

test("bad to_email is 400 after the holder check and before every 409", async () => {
  const w = await world();
  const { tickets } = await buy(w);
  const id = tickets[0]?.id ?? "";
  await db.query("UPDATE tickets SET status = 'void' WHERE id = $1", [id]);
  for (const payload of [{}, { to_email: "nope" }, { to_email: 5 }, { to_email: w.buyer.user.email.toLowerCase() }]) {
    const res = await transfer(w.buyer.token, id, payload);
    assert.equal(res.statusCode, 400, JSON.stringify(payload));
    assert.equal(errorCode(res), "validation_error");
  }
  const bad = await app.inject({
    method: "POST",
    url: `/api/tickets/${id}/transfer`,
    headers: { ...bearer(w.buyer.token), "content-type": "application/json" },
    payload: "{not json",
  });
  assert.equal(bad.statusCode, 400);
});

test("409s: void, then checked in, then transfer_closed, then transfer_limit_reached", async () => {
  const w = await world();
  const { tickets } = await buy(w, 4);
  const [voided, checked, closed, limited] = tickets.map((t) => t.id);
  const to = () => ({ to_email: `to-${tag()}@example.test` });

  await db.query("UPDATE tickets SET status = 'void', transfer_count = 3 WHERE id = $1", [voided]);
  const v = await transfer(w.buyer.token, voided ?? "", to());
  assert.equal(v.statusCode, 409);
  assert.equal(errorCode(v), "ticket_void");

  assert.equal((await checkIn(w, tickets[1]?.code ?? "")).statusCode, 200);
  const c = await transfer(w.buyer.token, checked ?? "", to());
  assert.equal(c.statusCode, 409);
  assert.equal(errorCode(c), "ticket_checked_in");

  await db.query("UPDATE tickets SET transfer_count = 3 WHERE id = $1", [closed]);
  await db.query("UPDATE events SET starts_at = now() - interval '1 hour', ends_at = now() + interval '1 hour' WHERE id = $1", [w.event.id]);
  const s = await transfer(w.buyer.token, closed ?? "", to());
  assert.equal(s.statusCode, 409);
  assert.equal(errorCode(s), "transfer_closed");
  await db.query("UPDATE events SET starts_at = now() + interval '1 day', ends_at = now() + interval '2 days', status = 'cancelled' WHERE id = $1", [
    w.event.id,
  ]);
  const x = await transfer(w.buyer.token, closed ?? "", to());
  assert.equal(x.statusCode, 409);
  assert.equal(errorCode(x), "transfer_closed");
  await db.query("UPDATE events SET status = 'published' WHERE id = $1", [w.event.id]);

  const holders = [w.buyer, await person(), await person(), await person()];
  for (let i = 0; i < 3; i++) {
    const res = await transfer(holders[i]?.token ?? "", limited ?? "", { to_email: holders[i + 1]?.user.email });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json<{ ticket: Ticket }>().ticket.transfer_count, i + 1);
  }
  const fourth = await transfer(holders[3]?.token ?? "", limited ?? "", { to_email: w.buyer.user.email });
  assert.equal(fourth.statusCode, 409);
  assert.equal(errorCode(fourth), "transfer_limit_reached");
});

test("a transfer enqueues ticket.transferred with the ticket without its code, from_email and to_email", async () => {
  const w = await world();
  await buildWebhook(db, w.org.id, { events: ["ticket.transferred"] });
  const { tickets } = await buy(w);
  const id = tickets[0]?.id ?? "";
  const to = `to-${tag()}@example.test`;
  const res = await transfer(w.buyer.token, id, { to_email: to });
  assert.equal(res.statusCode, 200);
  const rows = await many<{ type: string; payload: { type: string; data: { ticket: Ticket; from_email: string; to_email: string } } }>(
    db,
    "SELECT type, payload FROM webhook_deliveries WHERE org_id = $1 AND type = 'ticket.transferred'",
    [w.org.id],
  );
  assert.equal(rows.length, 1);
  const data = rows[0]?.payload.data;
  assert.equal(rows[0]?.payload.type, "ticket.transferred");
  assert.deepEqual(data?.ticket, res.json<{ ticket: Ticket }>().ticket);
  assert.equal("code" in (data?.ticket ?? {}), false);
  assert.equal(data?.from_email, w.buyer.user.email);
  assert.equal(data?.to_email, to);

  const refused = await transfer(w.buyer.token, id, { to_email: to });
  assert.equal(refused.statusCode, 404);
  const count = await one<{ n: number }>(db, "SELECT count(*)::int AS n FROM webhook_deliveries WHERE org_id = $1 AND type = 'ticket.transferred'", [w.org.id]);
  assert.equal(count?.n, 1);
});

test("the holder's name moves with the ticket: a registered recipient's name, or empty for an email with no account", async () => {
  const w = await world();
  const { tickets } = await buy(w);
  const id = tickets[0]?.id ?? "";
  const named = await buildUser(db, { email: `Named-${tag()}@Example.test`, name: `Ada Recipient ${tag()}` });
  const moved = await transfer(w.buyer.token, id, { to_email: named.email.toLowerCase() });
  assert.equal(moved.statusCode, 200, moved.body);
  assert.equal(moved.json<{ ticket: Ticket }>().ticket.holder_name, named.name);
  const attendees = async (q: string) =>
    (
      await app.inject({
        method: "GET",
        url: `/api/orgs/${w.org.id}/events/${w.event.id}/attendees?q=${encodeURIComponent(q)}`,
        headers: bearer(w.owner.token),
      })
    ).json<{ items: Ticket[] }>().items;
  const byName = await attendees(named.name);
  assert.deepEqual(
    byName.map((t) => [t.id, t.holder_name]),
    [[id, named.name]],
  );

  const namedToken = await issueToken(db, named.id);
  const nobody = `nobody-${tag()}@example.test`;
  const again = await transfer(namedToken, id, { to_email: nobody });
  assert.equal(again.statusCode, 200, again.body);
  assert.equal(again.json<{ ticket: Ticket }>().ticket.holder_name, "");
  assert.deepEqual(await attendees(named.name), []);
  const byEmail = await attendees(nobody);
  assert.deepEqual(
    byEmail.map((t) => [t.id, t.holder_name, t.holder_email]),
    [[id, "", nobody]],
  );
});

test("a refunded transferred ticket is void for its new holder", async () => {
  const w = await world();
  const { orderId, tickets } = await buy(w);
  const id = tickets[0]?.id ?? "";
  const friend = await person();
  assert.equal((await transfer(w.buyer.token, id, { to_email: friend.user.email })).statusCode, 200);
  const r = await refund(w, orderId, [id]);
  assert.equal(r.statusCode, 201, r.body);
  const seen = await read(friend.token, id);
  assert.equal(seen.statusCode, 200);
  assert.equal(seen.json<{ ticket: Ticket }>().ticket.status, "void");
});

const ROUNDS = 8;

test("race: transfer and check-in with the old code, exactly one wins", async () => {
  for (let i = 0; i < ROUNDS; i++) {
    const w = await world();
    const t = (await buy(w)).tickets[0];
    const [moved, admitted] = await Promise.all([transfer(w.buyer.token, t?.id ?? "", { to_email: `r-${tag()}@example.test` }), checkIn(w, t?.code ?? "")]);
    const row = await one<{ status: string; transfer_count: number }>(db, "SELECT status, transfer_count FROM tickets WHERE id = $1", [t?.id]);
    if (moved.statusCode === 200) {
      assert.equal(admitted.statusCode, 404);
      assert.deepEqual(row, { status: "valid", transfer_count: 1 });
    } else {
      assert.equal(moved.statusCode, 409);
      assert.equal(errorCode(moved), "ticket_checked_in");
      assert.equal(admitted.statusCode, 200);
      assert.deepEqual(row, { status: "checked_in", transfer_count: 0 });
    }
  }
});

test("race: transfer and refund, either void and ticket_void or transferred then refunded", async () => {
  for (let i = 0; i < ROUNDS; i++) {
    const w = await world();
    const { orderId, tickets } = await buy(w);
    const id = tickets[0]?.id ?? "";
    const to = `r-${tag()}@example.test`;
    const [moved, refunded] = await Promise.all([transfer(w.buyer.token, id, { to_email: to }), refund(w, orderId, [id])]);
    assert.equal(refunded.statusCode, 201, refunded.body);
    const row = await one<{ status: string; holder_email: string; transfer_count: number }>(
      db,
      "SELECT status, holder_email, transfer_count FROM tickets WHERE id = $1",
      [id],
    );
    if (moved.statusCode === 200) {
      assert.deepEqual(row, { status: "void", holder_email: to, transfer_count: 1 });
    } else {
      assert.equal(moved.statusCode, 409);
      assert.equal(errorCode(moved), "ticket_void");
      assert.deepEqual(row, { status: "void", holder_email: w.buyer.user.email, transfer_count: 0 });
    }
  }
});

test("race: two transfers of one ticket, exactly one succeeds and the other is 404", async () => {
  for (let i = 0; i < ROUNDS; i++) {
    const w = await world();
    const id = (await buy(w)).tickets[0]?.id ?? "";
    const targets = [`a-${tag()}@example.test`, `b-${tag()}@example.test`, `c-${tag()}@example.test`];
    const results = await Promise.all(targets.map((to) => transfer(w.buyer.token, id, { to_email: to })));
    const winners = results.filter((r) => r.statusCode === 200);
    assert.equal(winners.length, 1);
    for (const r of results.filter((x) => x.statusCode !== 200)) {
      assert.equal(r.statusCode, 404);
      assert.equal(errorCode(r), "not_found");
    }
    const row = await one<{ holder_email: string; transfer_count: number }>(db, "SELECT holder_email, transfer_count FROM tickets WHERE id = $1", [id]);
    assert.equal(row?.transfer_count, 1);
    assert.equal(row?.holder_email, winners[0]?.json<{ ticket: Ticket }>().ticket.holder_email);
    const hooks = await one<{ n: number }>(db, "SELECT count(*)::int AS n FROM webhook_deliveries WHERE org_id = $1 AND type = 'ticket.transferred'", [w.org.id]);
    assert.equal(hooks?.n, 0);
  }
});
