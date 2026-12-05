import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { api, expectError, expectOk, listAll } from "./lib/http.ts";
import type { Res } from "./lib/http.ts";
import { createTicketType, email, ledger, order, paidOrder, payReq, register } from "./lib/fixtures.ts";
import type { Account, Order, OrderBody, Ticket } from "./lib/fixtures.ts";
import { csvText, form, importCsv, png, uploadCover } from "./lib/files.ts";
import { COVERS, EVENT_KEYS, LEADS, PERSON_KEYS, addTeamMember, placedEvent, removeTeamMemberReq, teamWorld } from "./lib/teams.ts";
import type { EventKey, PersonKey, TeamEvent, TeamWorld } from "./lib/teams.ts";

function covers(p: PersonKey, e: EventKey): boolean {
  return COVERS[p].includes(e);
}

function leads(p: PersonKey, e: EventKey): boolean {
  return LEADS[p].includes(e);
}

function seenOr404<T>(res: Res<T>, seen: boolean, ok: number, who: string): void {
  if (seen) assert.equal(res.status, ok, `${who}: ${res.req} expected ${ok}, got ${res.status} ${res.text.slice(0, 200)}`);
  else expectError(res, 404, "not_found");
}

function evPath(tw: TeamWorld, e: EventKey, rest = ""): string {
  return `/api/orgs/${tw.org.id}/events/${tw.events[e].event.id}${rest}`;
}

async function ownerEvent(tw: TeamWorld, e: EventKey): Promise<{ event: TeamEvent; ticket_types: { id: string }[] }> {
  return expectOk(await api<{ event: TeamEvent; ticket_types: { id: string }[] }>("GET", evPath(tw, e), { token: tw.owner.token }));
}

async function attendeesAsOwner(tw: TeamWorld, e: EventKey): Promise<Ticket[]> {
  return listAll<Ticket>(evPath(tw, e, "/attendees"), tw.owner.token);
}

describe("team event access (rules 3, 4, 7, 8)", () => {
  test("C-600 C-609 C-668 C-599 C-591 C-592 C-593 C-607 C-608 GET of an org event is 200 for the owner, staff in no team and staff covering it, and 404 otherwise", async () => {
    const tw = await teamWorld();
    for (const e of EVENT_KEYS) {
      const res = await api<{ event: TeamEvent }>("GET", evPath(tw, e), { token: tw.owner.token });
      assert.equal(res.status, 200, `owner on ${e}: ${res.status}`);
    }
    for (const p of PERSON_KEYS) {
      for (const e of EVENT_KEYS) {
        const res = await api<{ event: TeamEvent }>("GET", evPath(tw, e), { token: tw.people[p].token });
        seenOr404(res, covers(p, e), 200, `${p} on ${e}`);
        if (res.status === 200) assert.equal(res.body.event.id, tw.events[e].event.id);
      }
    }
  });

  test("C-607 a member of Toronto > Music cannot see events of Toronto or of Toronto > Sports", async () => {
    const tw = await teamWorld();
    const t = tw.people.memberMusic.token;
    expectError(await api("GET", evPath(tw, "toronto"), { token: t }), 404, "not_found");
    expectError(await api("GET", evPath(tw, "sports"), { token: t }), 404, "not_found");
    expectOk(await api("GET", evPath(tw, "music"), { token: t }));
    expectOk(await api("GET", evPath(tw, "jazz"), { token: t }));
  });

  test("C-608 access never flows sideways: a lead of Sports gets 404 on Music and Jazz events", async () => {
    const tw = await teamWorld();
    const t = tw.people.leadSports.token;
    for (const e of ["music", "jazz", "toronto"] as EventKey[]) {
      expectError(await api("GET", evPath(tw, e), { token: t }), 404, "not_found");
      expectError(await api("PATCH", evPath(tw, e), { token: t, body: { title: "Sideways" } }), 404, "not_found");
    }
  });

  test("C-601 C-609 C-669 editing an event and adding or editing its ticket types work on covered events and are 404 on the others", async () => {
    const tw = await teamWorld();
    for (const p of PERSON_KEYS) {
      for (const e of EVENT_KEYS) {
        const who = `${p} on ${e}`;
        const token = tw.people[p].token;
        seenOr404(await api("PATCH", evPath(tw, e), { token, body: { description: `edited by ${p}` } }), covers(p, e), 200, who);
        seenOr404(await api("POST", evPath(tw, e, "/ticket-types"), { token, body: { name: `TT ${p}`, price_cents: 100, quantity: 5 } }), covers(p, e), 201, who);
        seenOr404(await api("PATCH", evPath(tw, e, `/ticket-types/${tw.events[e].tt.id}`), { token, body: { name: `Renamed by ${p}` } }), covers(p, e), 200, who);
      }
    }
    for (const e of EVENT_KEYS) {
      const body = await ownerEvent(tw, e);
      const coveringPeople = PERSON_KEYS.filter((p) => covers(p, e)).length;
      assert.equal(body.ticket_types.length, 1 + coveringPeople, `ticket types on ${e}: only covering staff added one`);
    }
  });

  test("C-601 C-609 C-669 publishing a draft works on covered events and is 404 on the others, leaving the draft a draft", async () => {
    const tw = await teamWorld();
    const teamOf: Record<EventKey, string | null> = { none: null, toronto: tw.teams.toronto.id, music: tw.teams.music.id, sports: tw.teams.sports.id, jazz: tw.teams.jazz.id };
    for (const p of ["memberMusic", "leadSports", "memberJazz", "plain"] as PersonKey[]) {
      for (const e of EVENT_KEYS) {
        const draft = await placedEvent(tw.owner.token, tw.org.id, teamOf[e], { publish: false });
        const path = `/api/orgs/${tw.org.id}/events/${draft.event.id}`;
        const res = await api<{ event: TeamEvent }>("POST", `${path}/publish`, { token: tw.people[p].token });
        seenOr404(res, covers(p, e), 200, `${p} publishing on ${e}`);
        const after = expectOk(await api<{ event: TeamEvent }>("GET", path, { token: tw.owner.token }));
        assert.equal(after.event.status, covers(p, e) ? "published" : "draft", `${p} on ${e}`);
      }
    }
  });

  test("C-609 C-674 cancelling an event is 404 for staff who cannot see it and 403 for staff who can, and the event stays published", async () => {
    const tw = await teamWorld();
    for (const p of PERSON_KEYS) {
      for (const e of EVENT_KEYS) {
        const res = await api("POST", evPath(tw, e, "/cancel"), { token: tw.people[p].token });
        if (covers(p, e)) expectError(res, 403, "forbidden");
        else expectError(res, 404, "not_found");
      }
    }
    for (const e of EVENT_KEYS) assert.equal((await ownerEvent(tw, e)).event.status, "published");
  });

  test("C-611 C-612 C-613 C-614 C-670 check-in, attendees, CSV import and export and cover upload follow the event: 200 when covered, 404 otherwise", async () => {
    const tw = await teamWorld();
    const tickets: Record<EventKey, Ticket[]> = { none: [], toronto: [], music: [], sports: [], jazz: [] };
    for (const e of EVENT_KEYS) tickets[e] = (await paidOrder(tw.buyer.token, tw.events[e].event.id, [{ ticket_type_id: tw.events[e].tt.id, quantity: PERSON_KEYS.length }])).tickets;
    for (const [i, p] of PERSON_KEYS.entries()) {
      const token = tw.people[p].token;
      for (const e of EVENT_KEYS) {
        const who = `${p} on ${e}`;
        const seen = covers(p, e);
        const code = tickets[e][i]?.code ?? "";
        seenOr404(await api("POST", evPath(tw, e, "/check-in"), { token, body: { code } }), seen, 200, `${who} check-in`);
        seenOr404(await api("GET", evPath(tw, e, "/attendees"), { token }), seen, 200, `${who} attendees`);
        const csv = await api("GET", evPath(tw, e, "/attendees.csv"), { token });
        seenOr404(csv, seen, 200, `${who} csv export`);
        if (!seen) assert.ok(!csv.text.includes(tw.buyer.email), `${who}: a 404 export leaks no attendee`);
        seenOr404(await importCsv(token, tw.org.id, tw.events[e].event.id, csvText([[email("imp"), `Imported by ${p}`, tw.events[e].tt.name]])), seen, 200, `${who} csv import`);
        seenOr404(await uploadCover(token, tw.org.id, tw.events[e].event.id, png(i)), seen, 200, `${who} cover`);
      }
    }
    for (const e of EVENT_KEYS) {
      const list = await attendeesAsOwner(tw, e);
      const coveringPeople = PERSON_KEYS.filter((p) => covers(p, e)).length;
      assert.equal(list.filter((t) => t.status === "checked_in").length, coveringPeople, `${e}: only covering staff checked tickets in`);
      assert.equal(list.filter((t) => t.holder_name.startsWith("Imported by")).length, coveringPeople, `${e}: only covering staff imported`);
      const cover = (await ownerEvent(tw, e)).event.cover_url;
      assert.equal(cover !== null, coveringPeople > 0, `${e}: cover set only by covering staff`);
    }
  });

  test("C-613 a 404 CSV import of an unseen event imports nothing", async () => {
    const tw = await teamWorld();
    const before = (await attendeesAsOwner(tw, "sports")).length;
    const fd = form("file", csvText([[email("x"), "Nobody", tw.events.sports.tt.name]]), "a.csv", "text/csv");
    expectError(await api("POST", evPath(tw, "sports", "/attendees/import"), { token: tw.people.memberMusic.token, raw: fd }), 404, "not_found");
    assert.equal((await attendeesAsOwner(tw, "sports")).length, before);
  });
});

describe("team order access (rule 8 for orders)", () => {
  async function pendingOrders(tw: TeamWorld): Promise<Record<EventKey, OrderBody>> {
    const out: Partial<Record<EventKey, OrderBody>> = {};
    for (const e of EVENT_KEYS) out[e] = await order(tw.buyer.token, tw.events[e].event.id, [{ ticket_type_id: tw.events[e].tt.id, quantity: 1 }]);
    return out as Record<EventKey, OrderBody>;
  }

  test("C-610 C-673 reading a buyer's order is 200 for staff who see its event and 404 for staff who do not", async () => {
    const tw = await teamWorld();
    const orders = await pendingOrders(tw);
    for (const p of PERSON_KEYS) {
      for (const e of EVENT_KEYS) {
        const res = await api<OrderBody>("GET", `/api/orders/${orders[e].order.id}`, { token: tw.people[p].token });
        seenOr404(res, covers(p, e), 200, `${p} reading the ${e} order`);
        if (res.status === 200) assert.equal(res.body.order.id, orders[e].order.id);
      }
    }
  });

  test("C-610 C-675 C-676 C-674 paying or cancelling a buyer's order is 403 for staff who see its event and 404 for staff who do not; nothing changes", async () => {
    const tw = await teamWorld();
    const orders = await pendingOrders(tw);
    for (const p of PERSON_KEYS) {
      for (const e of EVENT_KEYS) {
        const token = tw.people[p].token;
        const pay = await payReq(token, orders[e].order.id);
        const cancel = await api("POST", `/api/orders/${orders[e].order.id}/cancel`, { token });
        for (const res of [pay, cancel]) {
          if (covers(p, e)) expectError(res, 403, "forbidden");
          else expectError(res, 404, "not_found");
        }
      }
    }
    for (const e of EVENT_KEYS) {
      const read = expectOk(await api<OrderBody>("GET", `/api/orders/${orders[e].order.id}`, { token: tw.buyer.token }));
      assert.ok(read.order.status === "pending" || read.order.status === "expired", `${e} order is ${read.order.status}`);
    }
  });

  test("C-610 C-606 C-674 refunding an order is 404 for staff who cannot see its event and 403 for staff who see it but do not lead it", async () => {
    const tw = await teamWorld();
    const paid: Partial<Record<EventKey, OrderBody>> = {};
    for (const e of EVENT_KEYS) paid[e] = await paidOrder(tw.buyer.token, tw.events[e].event.id, [{ ticket_type_id: tw.events[e].tt.id, quantity: 1 }]);
    for (const p of PERSON_KEYS) {
      for (const e of EVENT_KEYS) {
        if (leads(p, e)) continue;
        const o = paid[e] as OrderBody;
        const res = await api("POST", `/api/orgs/${tw.org.id}/orders/${o.order.id}/refunds`, { token: tw.people[p].token, idem: `k-${p}-${e}-${o.order.id}`, body: { ticket_ids: o.tickets.map((t) => t.id) } });
        if (covers(p, e)) expectError(res, 403, "forbidden");
        else expectError(res, 404, "not_found");
      }
    }
    for (const e of EVENT_KEYS) {
      const read = expectOk(await api<OrderBody>("GET", `/api/orders/${(paid[e] as OrderBody).order.id}`, { token: tw.buyer.token }));
      assert.equal(read.order.status, "paid");
    }
  });

  test("C-606 a team member's ledger and webhook routes stay 403", async () => {
    const tw = await teamWorld();
    for (const p of ["memberToronto", "memberMusic", "memberJazz", "memberSports", "plain"] as PersonKey[]) {
      const token = tw.people[p].token;
      expectError(await api("GET", `/api/orgs/${tw.org.id}/ledger`, { token }), 403, "forbidden");
      expectError(await api("GET", `/api/orgs/${tw.org.id}/webhooks`, { token }), 403, "forbidden");
      expectError(await api("POST", `/api/orgs/${tw.org.id}/webhooks`, { token, body: { url: "https://example.com/hook", events: ["order.paid"] } }), 403, "forbidden");
    }
  });

  test("C-594 C-595 a lead of an ancestor team leads the events of descendant teams; nobody leads an event with no team", async () => {
    const tw = await teamWorld();
    const refund = async (who: Account, e: EventKey) => {
      const o = await paidOrder(tw.buyer.token, tw.events[e].event.id, [{ ticket_type_id: tw.events[e].tt.id, quantity: 1 }]);
      return api("POST", `/api/orgs/${tw.org.id}/orders/${o.order.id}/refunds`, { token: who.token, idem: `k-${o.order.id}`, body: { ticket_ids: o.tickets.map((t) => t.id) } });
    };
    expectOk(await refund(tw.people.leadToronto, "jazz"), 201);
    expectOk(await refund(tw.people.leadToronto, "sports"), 201);
    expectOk(await refund(tw.people.leadMusic, "jazz"), 201);
    expectError(await refund(tw.people.leadMusic, "toronto"), 404, "not_found");
    expectError(await refund(tw.people.leadToronto, "none"), 403, "forbidden");
    expectError(await refund(tw.people.leadMusic, "none"), 403, "forbidden");
  });
});

describe("filtered lists (rule 8)", () => {
  test("C-615 C-668 the org event list holds exactly the events the caller covers", async () => {
    const tw = await teamWorld();
    const all = EVENT_KEYS.map((e) => tw.events[e].event.id).sort();
    const ownerIds = (await listAll<TeamEvent>(`/api/orgs/${tw.org.id}/events`, tw.owner.token)).map((x) => x.id).sort();
    assert.deepEqual(ownerIds, all);
    for (const p of PERSON_KEYS) {
      const ids = (await listAll<TeamEvent>(`/api/orgs/${tw.org.id}/events`, tw.people[p].token)).map((x) => x.id).sort();
      assert.deepEqual(ids, COVERS[p].map((e) => tw.events[e].event.id).sort(), `${p}'s event list`);
    }
  });

  test("C-616 C-668 C-673 the org order list holds exactly the orders of events the caller covers", async () => {
    const tw = await teamWorld();
    const ids: Record<EventKey, string> = { none: "", toronto: "", music: "", sports: "", jazz: "" };
    for (const e of EVENT_KEYS) ids[e] = (await order(tw.buyer.token, tw.events[e].event.id, [{ ticket_type_id: tw.events[e].tt.id, quantity: 1 }])).order.id;
    const ownerList = (await listAll<Order>(`/api/orgs/${tw.org.id}/orders`, tw.owner.token)).map((o) => o.id).sort();
    assert.deepEqual(ownerList, Object.values(ids).sort());
    for (const p of PERSON_KEYS) {
      const list = (await listAll<Order>(`/api/orgs/${tw.org.id}/orders`, tw.people[p].token)).map((o) => o.id).sort();
      assert.deepEqual(list, COVERS[p].map((e) => ids[e]).sort(), `${p}'s order list`);
    }
  });

  test("C-615 C-616 pagination walks the filtered lists: limit=1 pages give the same items as one page, and next_cursor ends null", async () => {
    const tw = await teamWorld();
    for (const e of EVENT_KEYS) await order(tw.buyer.token, tw.events[e].event.id, [{ ticket_type_id: tw.events[e].tt.id, quantity: 1 }]);
    for (const p of ["memberMusic", "leadSports", "memberJazz"] as PersonKey[]) {
      const token = tw.people[p].token;
      for (const path of [`/api/orgs/${tw.org.id}/events`, `/api/orgs/${tw.org.id}/orders`]) {
        const one = await listAll<{ id: string }>(path, token, 100);
        const paged = await listAll<{ id: string }>(path, token, 1);
        assert.deepEqual(paged.map((x) => x.id), one.map((x) => x.id), `${p} ${path}`);
        assert.equal(one.length, COVERS[p].length, `${p} ${path} count`);
        const first = expectOk(await api<{ items: unknown[]; next_cursor: string | null }>("GET", `${path}?limit=${COVERS[p].length}`, { token }));
        assert.equal(first.items.length, COVERS[p].length);
      }
    }
  });

  test("C-617 a lead's ledger holds only entries of events they lead and its summary totals those entries", async () => {
    const tw = await teamWorld();
    const paid: Record<EventKey, string> = { none: "", toronto: "", music: "", sports: "", jazz: "" };
    for (const e of EVENT_KEYS) paid[e] = (await paidOrder(tw.buyer.token, tw.events[e].event.id, [{ ticket_type_id: tw.events[e].tt.id, quantity: 1 }])).order.id;
    const price = tw.events.music.tt.price_cents;
    for (const p of ["leadMusic", "leadToronto", "leadSports"] as PersonKey[]) {
      const body = await ledger(tw.people[p].token, tw.org.id, "?limit=100");
      assert.deepEqual(body.items.map((x) => x.order_id).sort(), LEADS[p].map((e) => paid[e]).sort(), `${p}'s ledger`);
      assert.equal(body.summary.gross_cents, LEADS[p].length * price, `${p}'s gross`);
      assert.equal(body.summary.refunded_cents, 0);
      assert.equal(body.summary.net_cents, LEADS[p].length * price);
    }
    const owner = await ledger(tw.owner.token, tw.org.id, "?limit=100");
    assert.equal(owner.summary.gross_cents, EVENT_KEYS.length * price);
  });
});

describe("owners, multiple teams and leaving the last team", () => {
  test("C-597 C-598 an owner who also belongs to a team still sees and manages every event and keeps ledger and webhooks", async () => {
    const tw = await teamWorld();
    await addTeamMember(tw.owner.token, tw.org.id, tw.teams.jazz.id, tw.owner.user.id, "member");
    for (const e of EVENT_KEYS) {
      expectOk(await api("GET", evPath(tw, e), { token: tw.owner.token }));
      expectOk(await api("PATCH", evPath(tw, e), { token: tw.owner.token, body: { description: "owner edit" } }));
    }
    expectOk(await api("GET", `/api/orgs/${tw.org.id}/ledger`, { token: tw.owner.token }));
    expectOk(await api("GET", `/api/orgs/${tw.org.id}/webhooks`, { token: tw.owner.token }));
    const ids = (await listAll<TeamEvent>(`/api/orgs/${tw.org.id}/events`, tw.owner.token)).map((x) => x.id);
    assert.equal(ids.length, EVENT_KEYS.length);
    const o = await paidOrder(tw.buyer.token, tw.events.sports.event.id, [{ ticket_type_id: tw.events.sports.tt.id, quantity: 1 }]);
    expectOk(await api("POST", `/api/orgs/${tw.org.id}/orders/${o.order.id}/refunds`, { token: tw.owner.token, idem: `k-${o.order.id}`, body: { ticket_ids: o.tickets.map((t) => t.id) } }), 201);
    expectOk(await api("POST", evPath(tw, "music", "/cancel"), { token: tw.owner.token }));
  });

  test("C-593 C-630 staff in two teams cover the events of both subtrees and nothing else", async () => {
    const tw = await teamWorld();
    const s = tw.people.memberJazz;
    await addTeamMember(tw.owner.token, tw.org.id, tw.teams.sports.id, s.user.id, "member");
    for (const e of EVENT_KEYS) {
      const res = await api("GET", evPath(tw, e), { token: s.token });
      seenOr404(res, ["none", "jazz", "sports"].includes(e), 200, `jazz+sports member on ${e}`);
    }
    const ids = (await listAll<TeamEvent>(`/api/orgs/${tw.org.id}/events`, s.token)).map((x) => x.id).sort();
    assert.deepEqual(ids, [tw.events.none.event.id, tw.events.jazz.event.id, tw.events.sports.event.id].sort());
  });

  test("C-635 C-599 when the owner removes a staff member's last team they see every event of the org again", async () => {
    const tw = await teamWorld();
    const s = tw.people.memberJazz;
    expectError(await api("GET", evPath(tw, "sports"), { token: s.token }), 404, "not_found");
    const res = await removeTeamMemberReq(tw.owner.token, tw.org.id, tw.teams.jazz.id, s.user.id);
    assert.equal(res.status, 204, `${res.req} -> ${res.status} ${res.text.slice(0, 200)}`);
    for (const e of EVENT_KEYS) expectOk(await api("GET", evPath(tw, e), { token: s.token }));
    const ids = (await listAll<TeamEvent>(`/api/orgs/${tw.org.id}/events`, s.token)).map((x) => x.id);
    assert.equal(ids.length, EVENT_KEYS.length);
  });

  test("C-600 C-635 a staff member removed from one of two teams still covers only the other team's subtree", async () => {
    const tw = await teamWorld();
    const s = tw.people.memberJazz;
    await addTeamMember(tw.owner.token, tw.org.id, tw.teams.sports.id, s.user.id, "member");
    const res = await removeTeamMemberReq(tw.owner.token, tw.org.id, tw.teams.jazz.id, s.user.id);
    assert.equal(res.status, 204, `${res.req} -> ${res.status}`);
    expectError(await api("GET", evPath(tw, "jazz"), { token: s.token }), 404, "not_found");
    expectOk(await api("GET", evPath(tw, "sports"), { token: s.token }));
  });

  test("C-600 C-669 an event a team member creates in their team is visible to them and to their team's lead, not to a sibling team", async () => {
    const tw = await teamWorld();
    const created = expectOk(await api<{ event: TeamEvent }>("POST", `/api/orgs/${tw.org.id}/events`, {
      token: tw.people.memberJazz.token,
      body: { title: "Jazz night", description: "d", timezone: "America/Toronto", starts_at_local: "2031-06-01T19:00", ends_at_local: "2031-06-01T23:00", team_id: tw.teams.jazz.id },
    }), 201).event;
    const path = `/api/orgs/${tw.org.id}/events/${created.id}`;
    await createTicketType(tw.people.memberJazz.token, tw.org.id, created.id);
    expectOk(await api("GET", path, { token: tw.people.leadMusic.token }));
    expectOk(await api("GET", path, { token: tw.people.leadToronto.token }));
    expectError(await api("GET", path, { token: tw.people.leadSports.token }), 404, "not_found");
  });
});

describe("public routes and buyers are not affected by teams (rule 9)", () => {
  test("C-618 the public list, detail and cover show published events of every team and of no team", async () => {
    const tw = await teamWorld();
    expectOk(await uploadCover(tw.owner.token, tw.org.id, tw.events.jazz.event.id, png(7)));
    const listed = (await listAll<TeamEvent>(`/api/events?org=${tw.org.slug}`)).map((x) => x.id).sort();
    assert.deepEqual(listed, EVENT_KEYS.map((e) => tw.events[e].event.id).sort());
    const asMember = (await listAll<TeamEvent>(`/api/events?org=${tw.org.slug}`, tw.people.memberJazz.token)).map((x) => x.id).sort();
    assert.deepEqual(asMember, listed);
    for (const e of EVENT_KEYS) {
      expectOk(await api("GET", `/api/events/${tw.events[e].event.id}`));
      expectOk(await api("GET", `/api/events/${tw.events[e].event.id}`, { token: tw.people.memberSports.token }));
    }
    const cover = await api("GET", `/api/events/${tw.events.jazz.event.id}/cover`, { token: tw.people.memberSports.token });
    assert.equal(cover.status, 200);
  });

  test("C-619 a buyer who is staff in a team reads, pays and cancels their own orders for an event they do not cover", async () => {
    const tw = await teamWorld();
    const s = tw.people.memberJazz;
    expectError(await api("GET", evPath(tw, "sports"), { token: s.token }), 404, "not_found");
    const items = [{ ticket_type_id: tw.events.sports.tt.id, quantity: 1 }];
    const a = await order(s.token, tw.events.sports.event.id, items);
    const b = await order(s.token, tw.events.sports.event.id, items);
    assert.equal(expectOk(await api<OrderBody>("GET", `/api/orders/${a.order.id}`, { token: s.token })).order.id, a.order.id);
    const paid = expectOk(await payReq(s.token, a.order.id));
    assert.equal(paid.order.status, "paid");
    assert.equal(paid.tickets.length, 1);
    const cancelled = expectOk(await api<{ order: Order }>("POST", `/api/orders/${b.order.id}/cancel`, { token: s.token }));
    assert.equal(cancelled.order.status, "cancelled");
  });

  test("C-620 /api/me/orders and /api/me/tickets of a team member list their own orders and tickets for every team's events", async () => {
    const tw = await teamWorld();
    const s = tw.people.memberMusic;
    const mine: string[] = [];
    for (const e of EVENT_KEYS) mine.push((await paidOrder(s.token, tw.events[e].event.id, [{ ticket_type_id: tw.events[e].tt.id, quantity: 1 }])).order.id);
    const orders = (await listAll<Order>("/api/me/orders", s.token)).map((o) => o.id).sort();
    assert.deepEqual(orders, mine.sort());
    const tickets = await listAll<Ticket>("/api/me/tickets", s.token);
    assert.deepEqual(tickets.map((t) => t.event_id).sort(), EVENT_KEYS.map((e) => tw.events[e].event.id).sort());
  });

  test("C-619 C-610 a staff member's own order is theirs to read even when the event is moved out of their teams", async () => {
    const tw = await teamWorld();
    const s = tw.people.memberMusic;
    const o = await paidOrder(s.token, tw.events.music.event.id, [{ ticket_type_id: tw.events.music.tt.id, quantity: 1 }]);
    expectOk(await api("PATCH", evPath(tw, "music"), { token: tw.owner.token, body: { team_id: tw.teams.sports.id } }));
    expectError(await api("GET", evPath(tw, "music"), { token: s.token }), 404, "not_found");
    expectOk(await api("GET", `/api/orders/${o.order.id}`, { token: s.token }));
    const other = await register();
    expectError(await api("GET", `/api/orders/${o.order.id}`, { token: other.token }), 404, "not_found");
  });
});
