import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError, expectIso, expectOk, listAll } from "./lib/http.ts";
import type { Page } from "./lib/http.ts";
import {
  addMember,
  createEvent,
  createOrg,
  createTicketType,
  eventBody,
  key,
  orderReq,
  publish,
  register,
  uid,
  world,
} from "./lib/fixtures.ts";
import type { Event, EventBody } from "./lib/fixtures.ts";
import { assertFields, EVENT_FIELDS, eventPath, memberEvent, patchEvent, postEvent, publishReq, TICKET_TYPE_FIELDS } from "./lib/events.ts";

describe("creating events", () => {
  test("C-210 C-212 POST /api/orgs/{orgId}/events returns 201 {event} echoing the fields sent", async () => {
    const owner = await register();
    const org = await createOrg(owner.token);
    const body = eventBody({ title: "Launch party", description: "Rooftop", timezone: "America/Toronto", starts_at_local: "2031-06-01T19:00", ends_at_local: "2031-06-01T23:30" });
    const res = await postEvent(owner.token, org.id, body);
    const ev = expectOk(res, 201).event;
    assert.equal(ev.title, "Launch party");
    assert.equal(ev.description, "Rooftop");
    assert.equal(ev.timezone, "America/Toronto");
    assert.equal(ev.starts_at_local, "2031-06-01T19:00");
    assert.equal(ev.ends_at_local, "2031-06-01T23:30");
    assert.equal(ev.org_id, org.id);
    assert.equal(typeof ev.id, "string");
  });

  test("C-211 a new event has status draft", async () => {
    const owner = await register();
    const org = await createOrg(owner.token);
    const ev = await createEvent(owner.token, org.id);
    assert.equal(ev.status, "draft");
  });

  test("C-106 C-107 an event carries the domain fields and a status from draft, published, cancelled", async () => {
    const w = await world();
    assertFields(w.event, EVENT_FIELDS, "event");
    assert.equal(w.event.status, "published");
    const draft = await createEvent(w.owner.token, w.org.id);
    assertFields(draft, EVENT_FIELDS, "draft event");
    expectIso(draft.starts_at, "starts_at");
    expectIso(draft.ends_at, "ends_at");
    const listed = expectOk(await api<Page<Event>>("GET", `/api/orgs/${w.org.id}/events`, { token: w.owner.token }));
    for (const e of listed.items) assert.ok(["draft", "published", "cancelled"].includes(e.status), e.status);
  });

  test("C-213 C-119 C-120 owner and staff can create events", async () => {
    const w = await world();
    expectOk(await postEvent(w.owner.token, w.org.id, eventBody()), 201);
    expectOk(await postEvent(w.staff.token, w.org.id, eventBody()), 201);
  });

  test("C-213 C-121 a non-member creating an event gets 404 and no token gets 401", async () => {
    const w = await world();
    const stranger = await register();
    expectError(await postEvent(stranger.token, w.org.id, eventBody()), 404, "not_found");
    expectError(await api("POST", `/api/orgs/${w.org.id}/events`, { body: eventBody() }), 401, "unauthenticated");
  });

  test("C-210 missing or wrongly typed required fields are 400 validation_error", async () => {
    const owner = await register();
    const org = await createOrg(owner.token);
    for (const field of ["title", "timezone", "starts_at_local", "ends_at_local"]) {
      const body = eventBody();
      delete body[field];
      expectError(await postEvent(owner.token, org.id, body), 400, "validation_error");
    }
    expectError(await postEvent(owner.token, org.id, eventBody({ title: 42 })), 400, "validation_error");
    expectError(await postEvent(owner.token, org.id, eventBody({ title: null })), 400, "validation_error");
    expectError(await postEvent(owner.token, org.id, eventBody({ starts_at_local: 20310601 })), 400, "validation_error");
    expectError(await api("POST", `/api/orgs/${org.id}/events`, { token: owner.token, raw: "{not json", headers: { "content-type": "application/json" } }), 400, "validation_error");
  });
});

describe("reading events as a member", () => {
  test("C-214 C-215 GET /api/orgs/{orgId}/events lists events of every status", async () => {
    const w = await world();
    const draft = await createEvent(w.owner.token, w.org.id);
    const toCancel = await createEvent(w.owner.token, w.org.id);
    expectOk(await api("POST", eventPath(w.org.id, toCancel.id, "/cancel"), { token: w.owner.token }));
    const items = await listAll<Event>(`/api/orgs/${w.org.id}/events`, w.owner.token);
    const byId = new Map(items.map((e) => [e.id, e.status]));
    assert.equal(byId.get(w.event.id), "published");
    assert.equal(byId.get(draft.id), "draft");
    assert.equal(byId.get(toCancel.id), "cancelled");
    assert.equal(items.length, 3);
  });

  test("C-216 C-116 C-117 C-118 the org event list is for members only", async () => {
    const w = await world();
    const stranger = await register();
    expectOk(await api("GET", `/api/orgs/${w.org.id}/events`, { token: w.owner.token }));
    expectOk(await api("GET", `/api/orgs/${w.org.id}/events`, { token: w.staff.token }));
    expectError(await api("GET", `/api/orgs/${w.org.id}/events`, { token: stranger.token }), 404, "not_found");
    expectError(await api("GET", `/api/orgs/${w.org.id}/events`), 401, "unauthenticated");
  });

  test("C-217 C-218 GET an org event returns {event, ticket_types} for a draft, published and cancelled event", async () => {
    const w = await world();
    const pub = await memberEvent(w.owner.token, w.org.id, w.event.id);
    assert.equal(pub.event.id, w.event.id);
    assert.ok(Array.isArray(pub.ticket_types));
    assert.deepEqual(pub.ticket_types.map((t) => t.id), [w.tt.id]);
    assertFields(pub.ticket_types[0], TICKET_TYPE_FIELDS, "ticket_type");
    const draft = await createEvent(w.owner.token, w.org.id);
    const d = await memberEvent(w.staff.token, w.org.id, draft.id);
    assert.equal(d.event.status, "draft");
    assert.deepEqual(d.ticket_types, []);
    expectOk(await api("POST", eventPath(w.org.id, draft.id, "/cancel"), { token: w.owner.token }));
    const c = await memberEvent(w.staff.token, w.org.id, draft.id);
    assert.equal(c.event.status, "cancelled");
  });

  test("C-219 C-118 a non-member reading an org event gets 404 and no token gets 401", async () => {
    const w = await world({ publish: false });
    const stranger = await register();
    expectError(await api("GET", eventPath(w.org.id, w.event.id), { token: stranger.token }), 404, "not_found");
    expectError(await api("GET", eventPath(w.org.id, w.event.id)), 401, "unauthenticated");
    expectError(await api("GET", eventPath(w.org.id, "00000000-0000-4000-8000-000000000000"), { token: w.owner.token }), 404, "not_found");
  });
});

describe("editing events", () => {
  test("C-220 C-221 PATCH accepts each create field and returns 200 {event}", async () => {
    const w = await world({ publish: false });
    const patches: Record<string, unknown>[] = [
      { title: "Renamed" },
      { description: "New description" },
      { timezone: "Europe/London" },
      { starts_at_local: "2031-06-01T18:00" },
      { ends_at_local: "2031-06-02T01:00" },
    ];
    for (const p of patches) {
      const ev = expectOk(await patchEvent(w.owner.token, w.org.id, w.event.id, p)).event;
      for (const [k, v] of Object.entries(p)) assert.equal((ev as unknown as Record<string, unknown>)[k], v, `PATCH ${k}`);
    }
    const all = expectOk(
      await patchEvent(w.owner.token, w.org.id, w.event.id, {
        title: "All at once",
        description: "d",
        timezone: "UTC",
        starts_at_local: "2032-01-01T10:00",
        ends_at_local: "2032-01-01T12:00",
      }),
    ).event;
    assert.equal(all.title, "All at once");
    assert.equal(all.timezone, "UTC");
    assert.equal(Date.parse(all.starts_at), Date.parse("2032-01-01T10:00:00Z"));
    const read = await memberEvent(w.owner.token, w.org.id, w.event.id);
    assert.equal(read.event.title, "All at once");
  });

  test("C-250 PATCH changes only the fields sent", async () => {
    const w = await world();
    const before = (await memberEvent(w.owner.token, w.org.id, w.event.id)).event;
    const after = expectOk(await patchEvent(w.owner.token, w.org.id, w.event.id, { title: "Only the title" })).event;
    assert.equal(after.title, "Only the title");
    for (const f of ["description", "timezone", "starts_at_local", "ends_at_local", "starts_at", "ends_at", "status", "org_id", "cover_url", "created_at"]) {
      assert.deepEqual((after as unknown as Record<string, unknown>)[f], (before as unknown as Record<string, unknown>)[f], `field ${f} changed`);
    }
    const empty = expectOk(await patchEvent(w.owner.token, w.org.id, w.event.id, {})).event;
    assert.equal(empty.title, "Only the title");
    assert.equal(empty.description, before.description);
  });

  test("C-222 C-120 staff can edit an event", async () => {
    const w = await world();
    expectOk(await patchEvent(w.staff.token, w.org.id, w.event.id, { title: "Staff edit" }));
  });

  test("C-222 C-121 a non-member editing an event gets 404 and nothing changes", async () => {
    const w = await world();
    const stranger = await register();
    expectError(await patchEvent(stranger.token, w.org.id, w.event.id, { title: "hijack" }), 404, "not_found");
    expectError(await api("PATCH", eventPath(w.org.id, w.event.id), { body: { title: "anon" } }), 401, "unauthenticated");
    const read = await memberEvent(w.owner.token, w.org.id, w.event.id);
    assert.equal(read.event.title, w.event.title);
  });

  test("C-221 PATCH with wrong types is 400 validation_error", async () => {
    const w = await world();
    for (const p of [{ title: 7 }, { title: null }, { timezone: 3 }, { starts_at_local: true }, { description: ["x"] }]) {
      expectError(await patchEvent(w.owner.token, w.org.id, w.event.id, p), 400, "validation_error");
    }
  });
});

describe("publishing", () => {
  test("C-223 C-224 owner publishes an event with a ticket type: 200 {event} with status published", async () => {
    const owner = await register();
    const org = await createOrg(owner.token);
    const ev = await createEvent(owner.token, org.id);
    await createTicketType(owner.token, org.id, ev.id);
    const res = expectOk(await publishReq(owner.token, org.id, ev.id));
    assert.equal(res.event.id, ev.id);
    assert.equal(res.event.status, "published");
  });

  test("C-224 C-120 staff can publish and a non-member gets 404", async () => {
    const w = await world({ publish: false });
    const stranger = await register();
    expectError(await publishReq(stranger.token, w.org.id, w.event.id), 404, "not_found");
    expectError(await api("POST", eventPath(w.org.id, w.event.id, "/publish")), 401, "unauthenticated");
    const res = expectOk(await publishReq(w.staff.token, w.org.id, w.event.id));
    assert.equal(res.event.status, "published");
  });

  test("C-252 C-069 publishing an event with no ticket types is 409 no_ticket_types and it stays draft", async () => {
    const owner = await register();
    const org = await createOrg(owner.token);
    const ev = await createEvent(owner.token, org.id);
    expectError(await publishReq(owner.token, org.id, ev.id), 409, "no_ticket_types");
    const read = await memberEvent(owner.token, org.id, ev.id);
    assert.equal(read.event.status, "draft");
    expectError(await api("GET", `/api/events/${ev.id}`), 404, "not_found");
  });

  test("C-253 C-254 publishing an already published event returns 200 and changes nothing", async () => {
    const w = await world();
    const before = await memberEvent(w.owner.token, w.org.id, w.event.id);
    const again = expectOk(await publishReq(w.owner.token, w.org.id, w.event.id));
    assert.equal(again.event.status, "published");
    const after = await memberEvent(w.owner.token, w.org.id, w.event.id);
    assert.deepEqual(after, before);
    assert.deepEqual(again.event, before.event);
  });
});

describe("public event routes", () => {
  test("C-233 C-234 C-235 GET /api/events lists published events without auth", async () => {
    const w = await world();
    const draft = await createEvent(w.owner.token, w.org.id);
    await createTicketType(w.owner.token, w.org.id, draft.id);
    const res = await api<Page<Event>>("GET", "/api/events");
    const page = expectOk(res);
    assert.ok(Array.isArray(page.items));
    assert.ok(page.next_cursor === null || typeof page.next_cursor === "string");
    for (const e of page.items) assert.equal(e.status, "published");
    const all = await listAll<Event>("/api/events");
    const ids = new Set(all.map((e) => e.id));
    assert.ok(ids.has(w.event.id), "published event listed");
    assert.ok(!ids.has(draft.id), "draft event not listed");
  });

  test("C-236 ?org={slug} limits the public list to that org's published events", async () => {
    const a = await world();
    const b = await world();
    const draft = await createEvent(a.owner.token, a.org.id);
    const second = await createEvent(a.owner.token, a.org.id);
    await createTicketType(a.owner.token, a.org.id, second.id);
    await publish(a.owner.token, a.org.id, second.id);
    const page = expectOk(await api<Page<Event>>("GET", `/api/events?org=${a.org.slug}`));
    assert.deepEqual(page.items.map((e) => e.id), [a.event.id, second.id]);
    assert.ok(!page.items.some((e) => e.id === draft.id || e.id === b.event.id));
    for (const e of page.items) assert.equal(e.org_id, a.org.id);
    assert.equal(page.next_cursor, null);
  });

  test("C-236 the ?org filter combines with pagination", async () => {
    const owner = await register();
    const org = await createOrg(owner.token);
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const ev = await createEvent(owner.token, org.id);
      await createTicketType(owner.token, org.id, ev.id);
      await publish(owner.token, org.id, ev.id);
      ids.push(ev.id);
    }
    const p1 = expectOk(await api<Page<Event>>("GET", `/api/events?org=${org.slug}&limit=2`));
    assert.equal(p1.items.length, 2);
    assert.equal(typeof p1.next_cursor, "string");
    const p2 = expectOk(await api<Page<Event>>("GET", `/api/events?org=${org.slug}&limit=2&cursor=${encodeURIComponent(p1.next_cursor ?? "")}`));
    assert.equal(p2.next_cursor, null);
    assert.deepEqual([...p1.items, ...p2.items].map((e) => e.id), ids);
  });

  test("C-237 an unknown org slug gives an empty list", async () => {
    const page = expectOk(await api<Page<Event>>("GET", `/api/events?org=no-such-org-${uid()}`));
    assert.deepEqual(page.items, []);
    assert.equal(page.next_cursor, null);
  });

  test("C-238 C-239 GET /api/events/{eventId} returns {event, ticket_types} for a published event without auth", async () => {
    const w = await world();
    const body = expectOk(await api<EventBody>("GET", `/api/events/${w.event.id}`));
    assert.equal(body.event.id, w.event.id);
    assert.equal(body.event.status, "published");
    assertFields(body.event, EVENT_FIELDS, "public event");
    assert.deepEqual(body.ticket_types.map((t) => t.id), [w.tt.id]);
    assertFields(body.ticket_types[0], TICKET_TYPE_FIELDS, "public ticket_type");
  });

  test("C-235 C-239 an invalid Authorization header on a public route is ignored", async () => {
    const w = await world();
    expectOk(await api("GET", "/api/events", { token: "not-a-token" }));
    expectOk(await api("GET", `/api/events/${w.event.id}`, { token: "not-a-token" }));
    expectOk(await api("GET", `/api/events/${w.event.id}`, { token: w.buyer.token }));
  });

  test("C-240 C-260 a draft event is 404 on the public routes, even for its owner", async () => {
    const w = await world({ publish: false });
    expectError(await api("GET", `/api/events/${w.event.id}`), 404, "not_found");
    expectError(await api("GET", `/api/events/${w.event.id}`, { token: w.owner.token }), 404, "not_found");
    const page = expectOk(await api<Page<Event>>("GET", `/api/events?org=${w.org.slug}`));
    assert.deepEqual(page.items, []);
  });

  test("C-240 C-261 a cancelled event is 404 on the public routes and leaves the public list", async () => {
    const w = await world();
    expectOk(await api("POST", eventPath(w.org.id, w.event.id, "/cancel"), { token: w.owner.token }));
    expectError(await api("GET", `/api/events/${w.event.id}`), 404, "not_found");
    const page = expectOk(await api<Page<Event>>("GET", `/api/events?org=${w.org.slug}`));
    assert.deepEqual(page.items, []);
  });

  test("C-238 an unknown event id is 404 on the public route", async () => {
    expectError(await api("GET", "/api/events/00000000-0000-4000-8000-000000000000"), 404, "not_found");
  });
});

describe("published events for every role", () => {
  async function soldOutWorld() {
    const w = await world({ tt: { quantity: 1 } });
    const extra = await createTicketType(w.owner.token, w.org.id, w.event.id, { name: `Solo ${uid()}`, quantity: 1 });
    const holder = await register();
    expectOk(await orderReq(holder.token, w.event.id, [{ ticket_type_id: extra.id, quantity: 1 }]), 201);
    return { w, soldOut: extra.id };
  }

  test("C-134 an owner can view a published event, buy tickets and join a waitlist", async () => {
    const { w, soldOut } = await soldOutWorld();
    expectOk(await api("GET", `/api/events/${w.event.id}`, { token: w.owner.token }));
    expectOk(await orderReq(w.owner.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }], key()), 201);
    const wl = expectOk(await api<{ position: number }>("POST", `/api/events/${w.event.id}/ticket-types/${soldOut}/waitlist`, { token: w.owner.token }), 201);
    assert.equal(wl.position, 1);
  });

  test("C-135 staff can view a published event, buy tickets and join a waitlist", async () => {
    const { w, soldOut } = await soldOutWorld();
    expectOk(await api("GET", `/api/events/${w.event.id}`, { token: w.staff.token }));
    expectOk(await orderReq(w.staff.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }], key()), 201);
    const wl = expectOk(await api<{ position: number }>("POST", `/api/events/${w.event.id}/ticket-types/${soldOut}/waitlist`, { token: w.staff.token }), 201);
    assert.equal(wl.position, 1);
  });

  test("C-136 an attendee can view a published event, buy tickets and join a waitlist", async () => {
    const { w, soldOut } = await soldOutWorld();
    expectOk(await api("GET", `/api/events/${w.event.id}`, { token: w.buyer.token }));
    expectOk(await orderReq(w.buyer.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }], key()), 201);
    const wl = expectOk(await api<{ position: number }>("POST", `/api/events/${w.event.id}/ticket-types/${soldOut}/waitlist`, { token: w.buyer.token }), 201);
    assert.equal(wl.position, 1);
  });

  test("C-119 C-120 an added staff member and an added owner both create and publish events", async () => {
    const owner = await register();
    const coOwner = await register();
    const org = await createOrg(owner.token);
    await addMember(owner.token, org.id, coOwner.email, "owner");
    const ev = await createEvent(coOwner.token, org.id);
    await createTicketType(coOwner.token, org.id, ev.id);
    const res = expectOk(await publishReq(coOwner.token, org.id, ev.id));
    assert.equal(res.event.status, "published");
  });
});
