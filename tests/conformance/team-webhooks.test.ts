import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError, expectOk, expectStatus, listAll } from "./lib/http.ts";
import type { Res } from "./lib/http.ts";
import { order, payReq } from "./lib/fixtures.ts";
import type { Account, Delivery, Order, OrderBody, Webhook } from "./lib/fixtures.ts";
import { EVENT_TYPES, at, createHook, hookReq, noCodes, quiet, waitAt } from "./lib/hooks.ts";
import { addTeamMember, removeTeamMemberReq, teamWorld } from "./lib/teams.ts";
import type { EventKey, TeamEvent, TeamWorld } from "./lib/teams.ts";
import { ALLOWED_HOSTS, WEBHOOKS_SKIP, pathOf, startReceiver } from "./lib/webhooks.ts";
import type { Receiver } from "./lib/webhooks.ts";

const skip = WEBHOOKS_SKIP;
const SETTLE_MS = 2_000;

function quietUrl(): string {
  const host = ALLOWED_HOSTS[0];
  return host ? `http://${host}:9/hook-${Math.random().toString(36).slice(2)}` : `https://hooks.gatehouse-test.example/${Math.random().toString(36).slice(2)}`;
}

function listHooksReq(token: string, orgId: string): Promise<Res<{ items: Webhook[]; next_cursor: string | null }>> {
  return api<{ items: Webhook[]; next_cursor: string | null }>("GET", `/api/orgs/${orgId}/webhooks`, { token });
}

function listHooks(token: string, orgId: string): Promise<Webhook[]> {
  return listAll<Webhook>(`/api/orgs/${orgId}/webhooks`, token);
}

function deleteHookReq(token: string, orgId: string, hookId: string): Promise<Res<unknown>> {
  return api("DELETE", `/api/orgs/${orgId}/webhooks/${hookId}`, { token });
}

function deliveriesReq(token: string, orgId: string, hookId: string): Promise<Res<{ items: Delivery[]; next_cursor: string | null }>> {
  return api<{ items: Delivery[]; next_cursor: string | null }>("GET", `/api/orgs/${orgId}/webhooks/${hookId}/deliveries`, { token });
}

async function hookOf(tw: TeamWorld, who: Account, url = quietUrl(), events: string[] = EVENT_TYPES): Promise<Webhook> {
  return (await createHook(who.token, tw.org.id, url, events)).webhook;
}

function moveEvent(tw: TeamWorld, eventId: string, teamId: string | null): Promise<Res<{ event: TeamEvent }>> {
  return api<{ event: TeamEvent }>("PATCH", `/api/orgs/${tw.org.id}/events/${eventId}`, { token: tw.owner.token, body: { team_id: teamId } });
}

async function pay(tw: TeamWorld, key: EventKey): Promise<OrderBody> {
  const p = tw.events[key];
  const o = await order(tw.buyer.token, p.event.id, [{ ticket_type_id: p.tt.id, quantity: 1 }]);
  return expectOk(await payReq(tw.buyer.token, o.order.id));
}

function paidIds(rx: Receiver, path: string): string[] {
  return at(rx, path, "order.paid").map((d) => String((d.body.data as { order?: Order }).order?.id));
}

interface Rig {
  tw: TeamWorld;
  rx: Receiver;
  ownerPath: string;
}

async function withRig(fn: (r: Rig) => Promise<void>): Promise<void> {
  const tw = await teamWorld();
  const rx = await startReceiver();
  try {
    const url = rx.url();
    await createHook(tw.owner.token, tw.org.id, url);
    await fn({ tw, rx, ownerPath: pathOf(url) });
  } finally {
    await rx.close();
  }
}

async function leadHook(r: Rig, who: Account, events: string[] = EVENT_TYPES): Promise<{ path: string; hook: Webhook }> {
  const url = r.rx.url();
  const hook = await hookOf(r.tw, who, url, events);
  return { path: pathOf(url), hook };
}

describe("team leads: webhook management", () => {
  test("C-604 C-651 C-680 a lead creates a webhook: 201 {webhook, secret}", async () => {
    const tw = await teamWorld();
    for (const lead of [tw.people.leadMusic, tw.people.leadToronto, tw.people.leadSports]) {
      const res = expectOk(await hookReq(lead.token, tw.org.id, quietUrl(), ["order.paid"]), 201);
      assert.equal(typeof res.webhook.id, "string");
      assert.equal(typeof res.secret, "string");
      assert.ok(res.secret.length > 0);
      assert.deepEqual(res.webhook.events, ["order.paid"]);
    }
  });

  test("C-651 C-653 C-681 a lead's list shows only their own webhooks", async () => {
    const tw = await teamWorld();
    const ownerHook = await hookOf(tw, tw.owner);
    const music = await hookOf(tw, tw.people.leadMusic);
    const music2 = await hookOf(tw, tw.people.leadMusic);
    const toronto = await hookOf(tw, tw.people.leadToronto);
    const sports = await hookOf(tw, tw.people.leadSports);
    assert.deepEqual((await listHooks(tw.people.leadMusic.token, tw.org.id)).map((h) => h.id).sort(), [music.id, music2.id].sort());
    assert.deepEqual((await listHooks(tw.people.leadToronto.token, tw.org.id)).map((h) => h.id), [toronto.id]);
    assert.deepEqual((await listHooks(tw.people.leadSports.token, tw.org.id)).map((h) => h.id), [sports.id]);
    const ownerSees = (await listHooks(tw.owner.token, tw.org.id)).map((h) => h.id);
    for (const id of [ownerHook.id, music.id, music2.id, toronto.id, sports.id]) assert.ok(ownerSees.includes(id), `the owner's list includes ${id}`);
  });

  test("C-651 C-682 a lead deletes their own webhook: 204, then it is gone from their list and the owner's", async () => {
    const tw = await teamWorld();
    const hook = await hookOf(tw, tw.people.leadMusic);
    expectStatus(await deleteHookReq(tw.people.leadMusic.token, tw.org.id, hook.id), 204);
    assert.ok(!(await listHooks(tw.people.leadMusic.token, tw.org.id)).some((h) => h.id === hook.id));
    assert.ok(!(await listHooks(tw.owner.token, tw.org.id)).some((h) => h.id === hook.id));
    expectError(await deleteHookReq(tw.people.leadMusic.token, tw.org.id, hook.id), 404, "not_found");
  });

  test("C-654 C-682 a lead deleting another user's webhook gets 404 and the webhook stays", async () => {
    const tw = await teamWorld();
    const ownerHook = await hookOf(tw, tw.owner);
    const torontoHook = await hookOf(tw, tw.people.leadToronto);
    const sportsHook = await hookOf(tw, tw.people.leadSports);
    for (const id of [ownerHook.id, torontoHook.id, sportsHook.id]) {
      expectError(await deleteHookReq(tw.people.leadMusic.token, tw.org.id, id), 404, "not_found");
    }
    expectError(await deleteHookReq(tw.people.leadToronto.token, tw.org.id, sportsHook.id), 404, "not_found");
    const ownerSees = (await listHooks(tw.owner.token, tw.org.id)).map((h) => h.id);
    for (const id of [ownerHook.id, torontoHook.id, sportsHook.id]) assert.ok(ownerSees.includes(id));
  });

  test("C-683 C-654 a lead reads the deliveries of their own webhook; another user's is 404", async () => {
    const tw = await teamWorld();
    const own = await hookOf(tw, tw.people.leadMusic);
    const other = await hookOf(tw, tw.people.leadSports);
    const ownerHook = await hookOf(tw, tw.owner);
    const page = expectOk(await deliveriesReq(tw.people.leadMusic.token, tw.org.id, own.id));
    assert.ok(Array.isArray(page.items));
    assert.ok("next_cursor" in page);
    expectError(await deliveriesReq(tw.people.leadMusic.token, tw.org.id, other.id), 404, "not_found");
    expectError(await deliveriesReq(tw.people.leadMusic.token, tw.org.id, ownerHook.id), 404, "not_found");
  });

  test("C-597 C-681 C-682 C-683 the owner lists leads' webhooks, reads their deliveries and deletes them", async () => {
    const tw = await teamWorld();
    const hook = await hookOf(tw, tw.people.leadMusic);
    assert.ok((await listHooks(tw.owner.token, tw.org.id)).some((h) => h.id === hook.id));
    expectOk(await deliveriesReq(tw.owner.token, tw.org.id, hook.id));
    expectStatus(await deleteHookReq(tw.owner.token, tw.org.id, hook.id), 204);
    assert.ok(!(await listHooks(tw.people.leadMusic.token, tw.org.id)).some((h) => h.id === hook.id));
  });

  test("C-606 C-672 C-680 C-681 C-682 C-683 team members and staff in no team get 403 on every webhook route", async () => {
    const tw = await teamWorld();
    const ownerHook = await hookOf(tw, tw.owner);
    const leadHookRow = await hookOf(tw, tw.people.leadMusic);
    for (const who of [tw.people.memberMusic, tw.people.memberToronto, tw.people.memberJazz, tw.people.plain]) {
      expectError(await hookReq(who.token, tw.org.id, quietUrl(), ["order.paid"]), 403, "forbidden");
      expectError(await listHooksReq(who.token, tw.org.id), 403, "forbidden");
      for (const id of [ownerHook.id, leadHookRow.id]) {
        expectError(await deliveriesReq(who.token, tw.org.id, id), 403, "forbidden");
        expectError(await deleteHookReq(who.token, tw.org.id, id), 403, "forbidden");
      }
    }
    const ownerSees = (await listHooks(tw.owner.token, tw.org.id)).map((h) => h.id);
    assert.ok(ownerSees.includes(ownerHook.id) && ownerSees.includes(leadHookRow.id));
  });

  test("C-656 C-672 C-680 C-681 a former lead keeps their webhook, which the owner still sees, but gets 403 on the webhook routes", async () => {
    const tw = await teamWorld();
    const hook = await hookOf(tw, tw.people.leadSports);
    expectStatus(await removeTeamMemberReq(tw.owner.token, tw.org.id, tw.teams.sports.id, tw.people.leadSports.user.id), 204);
    expectError(await hookReq(tw.people.leadSports.token, tw.org.id, quietUrl(), ["order.paid"]), 403, "forbidden");
    expectError(await listHooksReq(tw.people.leadSports.token, tw.org.id), 403, "forbidden");
    expectError(await deliveriesReq(tw.people.leadSports.token, tw.org.id, hook.id), 403, "forbidden");
    expectError(await deleteHookReq(tw.people.leadSports.token, tw.org.id, hook.id), 403, "forbidden");
    assert.ok((await listHooks(tw.owner.token, tw.org.id)).some((h) => h.id === hook.id), "the former lead's webhook remains");
  });
});

describe("team leads: webhook delivery", { concurrency: true }, () => {
  test("C-652 C-655 C-595 C-602 a lead's webhook gets order.paid only for events they lead; the owner's gets every event", { skip }, async () => {
    await withRig(async (r) => {
      const { tw, rx } = r;
      const lead = await leadHook(r, tw.people.leadMusic, ["order.paid"]);
      const unled = [await pay(tw, "none"), await pay(tw, "toronto"), await pay(tw, "sports")];
      const led = [await pay(tw, "music"), await pay(tw, "jazz")];
      await waitAt(rx, r.ownerPath, 5, "order.paid");
      await waitAt(rx, lead.path, 2, "order.paid");
      await quiet(SETTLE_MS);
      assert.deepEqual(paidIds(rx, lead.path).sort(), led.map((o) => o.order.id).sort());
      const ownerIds = paidIds(rx, r.ownerPath);
      for (const o of [...unled, ...led]) assert.ok(ownerIds.includes(o.order.id), `the owner's webhook got order.paid for ${o.order.id}`);
    });
  });

  test("C-652 C-594 a lead of an ancestor team gets order.paid for events of every descendant team", { skip }, async () => {
    await withRig(async (r) => {
      const { tw, rx } = r;
      const lead = await leadHook(r, tw.people.leadToronto, ["order.paid"]);
      const none = await pay(tw, "none");
      const led = [await pay(tw, "toronto"), await pay(tw, "music"), await pay(tw, "sports"), await pay(tw, "jazz")];
      await waitAt(rx, lead.path, 4, "order.paid");
      await waitAt(rx, r.ownerPath, 5, "order.paid");
      await quiet(SETTLE_MS);
      const got = paidIds(rx, lead.path);
      assert.deepEqual(got.sort(), led.map((o) => o.order.id).sort());
      assert.ok(!got.includes(none.order.id));
    });
  });

  test("C-652 fan-out is decided when the event fires: moved out then paid sends nothing, moved back then paid sends", { skip }, async () => {
    await withRig(async (r) => {
      const { tw, rx } = r;
      const music = await leadHook(r, tw.people.leadMusic, ["order.paid"]);
      const sports = await leadHook(r, tw.people.leadSports, ["order.paid"]);
      const p = tw.events.music;
      const before = await order(tw.buyer.token, p.event.id, [{ ticket_type_id: p.tt.id, quantity: 1 }]);
      expectOk(await moveEvent(tw, p.event.id, tw.teams.sports.id));
      const moved = expectOk(await payReq(tw.buyer.token, before.order.id));
      await waitAt(rx, sports.path, 1, "order.paid");
      expectOk(await moveEvent(tw, p.event.id, tw.teams.music.id));
      const back = await pay(tw, "music");
      await waitAt(rx, music.path, 1, "order.paid");
      await waitAt(rx, r.ownerPath, 2, "order.paid");
      await quiet(SETTLE_MS);
      assert.deepEqual(paidIds(rx, sports.path), [moved.order.id]);
      assert.deepEqual(paidIds(rx, music.path), [back.order.id]);
    });
  });

  test("C-656 C-657 a former lead's webhook receives nothing until they lead again", { skip }, async () => {
    await withRig(async (r) => {
      const { tw, rx } = r;
      const lead = await leadHook(r, tw.people.leadSports, ["order.paid"]);
      expectStatus(await removeTeamMemberReq(tw.owner.token, tw.org.id, tw.teams.sports.id, tw.people.leadSports.user.id), 204);
      const silent = await pay(tw, "sports");
      await waitAt(rx, r.ownerPath, 1, "order.paid");
      await quiet(SETTLE_MS);
      assert.deepEqual(paidIds(rx, lead.path), []);
      await addTeamMember(tw.owner.token, tw.org.id, tw.teams.sports.id, tw.people.leadSports.user.id, "lead");
      const heard = await pay(tw, "sports");
      await waitAt(rx, lead.path, 1, "order.paid");
      await waitAt(rx, r.ownerPath, 2, "order.paid");
      await quiet(SETTLE_MS);
      const got = paidIds(rx, lead.path);
      assert.deepEqual(got, [heard.order.id]);
      assert.ok(!got.includes(silent.order.id));
    });
  });

  test("C-652 C-605 a lead's webhook gets nothing for an event they cover as a member but do not lead", { skip }, async () => {
    await withRig(async (r) => {
      const { tw, rx } = r;
      await addTeamMember(tw.owner.token, tw.org.id, tw.teams.music.id, tw.people.leadSports.user.id, "member");
      const lead = await leadHook(r, tw.people.leadSports, ["order.paid"]);
      const covered = await pay(tw, "music");
      const led = await pay(tw, "sports");
      await waitAt(rx, lead.path, 1, "order.paid");
      await waitAt(rx, r.ownerPath, 2, "order.paid");
      await quiet(SETTLE_MS);
      const got = paidIds(rx, lead.path);
      assert.deepEqual(got, [led.order.id]);
      assert.ok(!got.includes(covered.order.id));
    });
  });

  test("C-589 C-652 C-655 event.cancelled carries the event's team_id; a lead gets it only for a led event", { skip }, async () => {
    await withRig(async (r) => {
      const { tw, rx } = r;
      const lead = await leadHook(r, tw.people.leadMusic, ["event.cancelled"]);
      expectOk(await api("POST", `/api/orgs/${tw.org.id}/events/${tw.events.none.event.id}/cancel`, { token: tw.owner.token }));
      expectOk(await api("POST", `/api/orgs/${tw.org.id}/events/${tw.events.jazz.event.id}/cancel`, { token: tw.owner.token }));
      await waitAt(rx, r.ownerPath, 2, "event.cancelled");
      await waitAt(rx, lead.path, 1, "event.cancelled");
      await quiet(SETTLE_MS);
      const events = (path: string) => at(rx, path, "event.cancelled").map((d) => (d.body.data as { event?: TeamEvent }).event);
      const ownerEvents = events(r.ownerPath);
      const none = ownerEvents.find((e) => e?.id === tw.events.none.event.id);
      const jazz = ownerEvents.find((e) => e?.id === tw.events.jazz.event.id);
      assert.ok(none && jazz, "the owner's webhook got both cancellations");
      assert.ok("team_id" in none, "event payload carries team_id");
      assert.equal(none.team_id, null);
      assert.equal(jazz.team_id, tw.teams.jazz.id);
      const leadEvents = events(lead.path);
      assert.equal(leadEvents.length, 1);
      assert.equal(leadEvents[0]?.id, tw.events.jazz.event.id);
      assert.equal(leadEvents[0]?.team_id, tw.teams.jazz.id);
    });
  });

  test("C-652 C-602 C-508 a lead's webhook gets order.refunded for a led event and never ticket codes", { skip }, async () => {
    await withRig(async (r) => {
      const { tw, rx } = r;
      const lead = await leadHook(r, tw.people.leadMusic, ["order.paid", "order.refunded"]);
      const o = await pay(tw, "music");
      expectOk(await api("POST", `/api/orgs/${tw.org.id}/orders/${o.order.id}/refunds`, { token: tw.people.leadMusic.token, idem: `lead-refund-${o.order.id}`, body: { ticket_ids: o.tickets.map((t) => t.id) } }), 201);
      await waitAt(rx, lead.path, 1, "order.paid");
      const refunded = await waitAt(rx, lead.path, 1, "order.refunded");
      assert.equal((refunded[0]?.body.data as { order?: Order }).order?.id, o.order.id);
      for (const d of at(rx, lead.path)) noCodes(d.raw, o.tickets.map((t) => t.code));
    });
  });
});
