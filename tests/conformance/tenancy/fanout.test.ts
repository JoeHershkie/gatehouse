import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { idem, ok, send, tag } from "./http.ts";
import { HOOKS_SKIP, inbox } from "./receiver.ts";
import type { Inbox } from "./receiver.ts";
import { placedEvent } from "./teams.ts";
import { join, makeOrg, order, pay, person, placeIn, team } from "./world.ts";
import type { Person } from "./world.ts";

const TYPES = ["order.paid", "order.refunded", "ticket.checked_in", "ticket.transferred", "event.cancelled"];

async function hook(p: Person, orgId: string, url: string): Promise<void> {
  ok(await send("POST", `/api/orgs/${orgId}/webhooks`, { token: p.token, body: { url, events: TYPES } }), 201, "create webhook");
}

async function until(what: string, check: () => boolean, ms = 30_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

const types = (rx: Inbox, url: string) => rx.at(url).map((h) => h.type).sort();

describe("tenancy: webhooks only carry what their owner may see", { concurrency: 1 }, () => {
  test("C-652 C-655 C-851 C-853 C-049 transfers, check-ins, payments, refunds and a cancel reach the org owner's webhook and the event's lead, never a sibling team's lead or another org, and no payload carries a code", { skip: HOOKS_SKIP }, async () => {
    const rx = await inbox();
    try {
      const [owner, near, far, buyer, stranger, foreign] = await Promise.all([person("fowner"), person("fnear"), person("ffar"), person("fbuyer"), person("frecv"), person("fforeign")]);
      const org = await makeOrg(owner);
      const otherOrg = await makeOrg(foreign);
      for (const p of [near, far]) await join(owner, org.id, p, "staff");
      const [teamNear, teamFar] = await Promise.all([team(owner, org.id), team(owner, org.id)]);
      await placeIn(owner, org.id, teamNear, near.id, "lead");
      await placeIn(owner, org.id, teamFar, far.id, "lead");
      const urls = { owner: rx.url("owner"), near: rx.url("near"), far: rx.url("far"), foreign: rx.url("foreign") };
      await hook(owner, org.id, urls.owner);
      await hook(near, org.id, urls.near);
      await hook(far, org.id, urls.far);
      await hook(foreign, otherOrg.id, urls.foreign);
      const e = await placedEvent({ org, owner }, teamNear, true);
      const bought = await pay(buyer, (await order(buyer, e.eventId, e.ttId, 3)).id);
      const [moved, entered, refunded] = bought.tickets;
      assert.ok(moved?.code && entered?.code && refunded?.code);
      ok(await send("POST", `/api/tickets/${moved.id}/transfer`, { token: buyer.token, body: { to_email: stranger.email } }), 200, "transfer");
      const fresh = ok<{ ticket: { code?: string } }>(await send("GET", `/api/tickets/${moved.id}`, { token: stranger.token }), 200, "new holder reads the ticket").ticket.code;
      assert.ok(fresh);
      ok(await send("POST", `/api/orgs/${org.id}/events/${e.eventId}/check-in`, { token: near.token, body: { code: entered.code } }), 200, "check-in by the lead");
      ok(await send("POST", `/api/orgs/${org.id}/orders/${bought.order.id}/refunds`, { token: near.token, idem: idem(), body: { ticket_ids: [refunded.id] } }), 201, "refund by the lead");
      ok(await send("POST", `/api/orgs/${org.id}/events/${e.eventId}/cancel`, { token: owner.token }), 200, "owner cancels the event");
      const want = ["event.cancelled", "order.paid", "order.refunded", "order.refunded", "ticket.checked_in", "ticket.transferred"];
      await until("the owner's webhook to receive every event", () => types(rx, urls.owner).length >= want.length);
      await until("the lead's webhook to receive every event", () => types(rx, urls.near).length >= want.length);
      await new Promise((r) => setTimeout(r, 3_000));
      assert.deepEqual(types(rx, urls.owner), want);
      assert.deepEqual(types(rx, urls.near), want);
      assert.deepEqual(types(rx, urls.far), [], "a sibling team's lead receives nothing for an event they do not lead");
      assert.deepEqual(types(rx, urls.foreign), [], "another org receives nothing");
      const codes: string[] = [moved.code, entered.code, refunded.code, fresh];
      for (const h of rx.hits) {
        for (const c of codes) assert.ok(!h.raw.includes(c), `a ${h.type} payload carries a ticket code`);
      }
    } finally {
      await rx.close();
    }
  });

  test("C-652 C-851 a ticket.transferred of an event in no team reaches only org-wide webhooks", { skip: HOOKS_SKIP }, async () => {
    const rx = await inbox();
    try {
      const [owner, lead, buyer] = await Promise.all([person("gowner"), person("glead"), person("gbuyer")]);
      const org = await makeOrg(owner);
      await join(owner, org.id, lead, "staff");
      const t = await team(owner, org.id);
      await placeIn(owner, org.id, t, lead.id, "lead");
      const urls = { owner: rx.url("owner"), lead: rx.url("lead") };
      await hook(owner, org.id, urls.owner);
      await hook(lead, org.id, urls.lead);
      const e = await placedEvent({ org, owner }, null, true);
      const bought = await pay(buyer, (await order(buyer, e.eventId, e.ttId)).id);
      const ticket = bought.tickets[0];
      assert.ok(ticket);
      ok(await send("POST", `/api/tickets/${ticket.id}/transfer`, { token: buyer.token, body: { to_email: `n-${tag()}@example.com` } }), 200, "transfer");
      await until("the owner's webhook", () => types(rx, urls.owner).includes("ticket.transferred"));
      await new Promise((r) => setTimeout(r, 3_000));
      assert.deepEqual(types(rx, urls.lead), []);
    } finally {
      await rx.close();
    }
  });
});
