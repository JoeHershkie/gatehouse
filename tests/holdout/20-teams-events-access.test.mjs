import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addMember,
  addTeamMember,
  api,
  assertError,
  createEvent,
  createOrder,
  createOrg,
  createTeam,
  createTicketType,
  makeFormFile,
  makeMinimalPng,
  payOrder,
  publishEvent,
  registerUser,
  uniqueKey,
  VALID_CARD,
} from './lib/client.mjs';

/**
 * Shared org hierarchy fixture for read-heavy permission tests:
 *   Toronto (root)
 *     ├── Music (child)
 *     │     └── Jazz (grandchild)
 *     └── Sports (child)
 *   Montreal (root)
 *
 * Users:
 *   owner       - org owner
 *   staffNone   - staff in no team
 *   musicMember - staff, member of Toronto > Music
 *   musicLead   - staff, lead of Toronto > Music
 *   torontoLead - staff, lead of Toronto
 *   sportsMember- staff, member of Toronto > Sports
 *   buyer       - external buyer (non-member)
 */
let sharedFx = null;
async function getSharedTree() {
  if (!sharedFx) {
    const owner = await registerUser();
    const staffNone = await registerUser();
    const musicMember = await registerUser();
    const musicLead = await registerUser();
    const torontoLead = await registerUser();
    const sportsMember = await registerUser();
    const buyer = await registerUser();

    const { org } = await createOrg(owner.token);
    for (const u of [staffNone, musicMember, musicLead, torontoLead, sportsMember]) {
      await addMember(owner.token, org.id, u.email, 'staff');
    }

    const { team: toronto } = await createTeam(owner.token, org.id, { name: 'Toronto' });
    const { team: music } = await createTeam(owner.token, org.id, { name: 'Music', parent_team_id: toronto.id });
    const { team: jazz } = await createTeam(owner.token, org.id, { name: 'Jazz', parent_team_id: music.id });
    const { team: sports } = await createTeam(owner.token, org.id, { name: 'Sports', parent_team_id: toronto.id });
    const { team: montreal } = await createTeam(owner.token, org.id, { name: 'Montreal' });

    await addTeamMember(owner.token, org.id, music.id, musicMember.user.id, 'member');
    await addTeamMember(owner.token, org.id, music.id, musicLead.user.id, 'lead');
    await addTeamMember(owner.token, org.id, toronto.id, torontoLead.user.id, 'lead');
    await addTeamMember(owner.token, org.id, sports.id, sportsMember.user.id, 'member');

    async function mkPublished(title, teamId, price = 1000) {
      const { event: ev } = await createEvent(owner.token, org.id, { title, team_id: teamId });
      const { ticket_type: tt } = await createTicketType(owner.token, org.id, ev.id, {
        name: 'GA',
        price_cents: price,
        quantity: 50,
      });
      const { event: pub } = await publishEvent(owner.token, org.id, ev.id);
      const { order } = await createOrder(buyer.token, pub.id, [{ ticket_type_id: tt.id, quantity: 2 }]);
      const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);
      const { order: pendingOrder } = await createOrder(buyer.token, pub.id, [{ ticket_type_id: tt.id, quantity: 1 }]);
      return { event: pub, tt, order, tickets, pendingOrder };
    }

    const evNone = await mkPublished('NoTeam Ev', null, 1100);
    const evToronto = await mkPublished('Toronto Ev', toronto.id, 1200);
    const evMusic = await mkPublished('Music Ev', music.id, 1300);
    const evJazz = await mkPublished('Jazz Ev', jazz.id, 1400);
    const evSports = await mkPublished('Sports Ev', sports.id, 1500);
    const evMontreal = await mkPublished('Montreal Ev', montreal.id, 1600);

    sharedFx = {
      owner,
      staffNone,
      musicMember,
      musicLead,
      torontoLead,
      sportsMember,
      buyer,
      org,
      teams: { toronto, music, jazz, sports, montreal },
      events: { evNone, evToronto, evMusic, evJazz, evSports, evMontreal },
    };
  }
  return sharedFx;
}

// --- Event team_id field (C-587 .. C-590) ---

test('C-587: event team_id is settable on create', async () => {
  const owner = await registerUser();
  const { org } = await createOrg(owner.token);
  const { team } = await createTeam(owner.token, org.id, { name: 'Alpha' });
  const { event } = await createEvent(owner.token, org.id, { title: 'Team Ev', team_id: team.id });
  assert.equal(event.team_id, team.id);
});

test('C-588: event team_id is settable on update including setting to null', async () => {
  const owner = await registerUser();
  const { org } = await createOrg(owner.token);
  const { team: t1 } = await createTeam(owner.token, org.id, { name: 'T1' });
  const { team: t2 } = await createTeam(owner.token, org.id, { name: 'T2' });
  const { event } = await createEvent(owner.token, org.id, { title: 'Movable' });
  assert.equal(event.team_id, null);

  const p1 = await api('PATCH', `/api/orgs/${org.id}/events/${event.id}`, {
    token: owner.token,
    body: { team_id: t1.id },
  });
  assert.equal(p1.status, 200);
  assert.equal(p1.json.event.team_id, t1.id);

  const p2 = await api('PATCH', `/api/orgs/${org.id}/events/${event.id}`, {
    token: owner.token,
    body: { team_id: t2.id },
  });
  assert.equal(p2.status, 200);
  assert.equal(p2.json.event.team_id, t2.id);

  const p3 = await api('PATCH', `/api/orgs/${org.id}/events/${event.id}`, {
    token: owner.token,
    body: { team_id: null },
  });
  assert.equal(p3.status, 200);
  assert.equal(p3.json.event.team_id, null);
});

test('C-589: team_id is returned on every event object across org and public routes', async () => {
  const owner = await registerUser();
  const { org } = await createOrg(owner.token);
  const { team } = await createTeam(owner.token, org.id, { name: 'Echo' });
  const { event } = await createEvent(owner.token, org.id, { title: 'Visible Team', team_id: team.id });
  await createTicketType(owner.token, org.id, event.id, { quantity: 10 });

  assert.equal(event.team_id, team.id);

  const getOrg = await api('GET', `/api/orgs/${org.id}/events/${event.id}`, { token: owner.token });
  assert.equal(getOrg.status, 200);
  assert.equal(getOrg.json.event.team_id, team.id);

  const listOrg = await api('GET', `/api/orgs/${org.id}/events`, { token: owner.token });
  assert.equal(listOrg.status, 200);
  assert.equal(listOrg.json.items.find((e) => e.id === event.id).team_id, team.id);

  const pub = await publishEvent(owner.token, org.id, event.id);
  assert.equal(pub.event.team_id, team.id);

  const pubDetail = await api('GET', `/api/events/${event.id}`);
  assert.equal(pubDetail.status, 200);
  assert.equal(pubDetail.json.event.team_id, team.id);

  const pubList = await api('GET', `/api/events?org=${org.slug}`);
  assert.equal(pubList.status, 200);
  assert.equal(pubList.json.items.find((e) => e.id === event.id).team_id, team.id);

  const cancel = await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
  assert.equal(cancel.status, 200);
  assert.equal(cancel.json.event.team_id, team.id);
});

test('C-590: omitting team_id on event create yields team_id null', async () => {
  const owner = await registerUser();
  const { org } = await createOrg(owner.token);
  const { event } = await createEvent(owner.token, org.id, { title: 'Default Null' });
  assert.ok('team_id' in event, 'event must include team_id key');
  assert.equal(event.team_id, null);
});

// --- Definitions: subtree, covers, leads (C-591 .. C-595) ---

test('C-591: a member of a team covers events of its descendants at any depth up to 5', async () => {
  const owner = await registerUser();
  const rootMember = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, rootMember.email, 'staff');

  const levels = [];
  let parentId = null;
  for (let i = 1; i <= 5; i++) {
    const { team } = await createTeam(owner.token, org.id, { name: `Lvl${i}`, parent_team_id: parentId });
    levels.push(team);
    parentId = team.id;
  }
  await addTeamMember(owner.token, org.id, levels[0].id, rootMember.user.id, 'member');

  for (const t of levels) {
    const { event } = await createEvent(owner.token, org.id, { title: `Ev ${t.name}`, team_id: t.id });
    const r = await api('GET', `/api/orgs/${org.id}/events/${event.id}`, { token: rootMember.token });
    assert.equal(r.status, 200, `root member should cover event at ${t.name}`);
  }
});

test('C-592: staff in a team cover every event with no team (team_id null)', async () => {
  const { org, musicMember, events } = await getSharedTree();
  const r = await api('GET', `/api/orgs/${org.id}/events/${events.evNone.event.id}`, { token: musicMember.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.event.team_id, null);

  // Can also edit a no-team event
  const p = await api('PATCH', `/api/orgs/${org.id}/events/${events.evNone.event.id}`, {
    token: musicMember.token,
    body: { description: 'Updated by musicMember' },
  });
  assert.equal(p.status, 200);
});

test('C-593: user in multiple teams covers events in the union of all their teams subtrees', async () => {
  const owner = await registerUser();
  const multi = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, multi.email, 'staff');

  const { team: tA } = await createTeam(owner.token, org.id, { name: 'A' });
  const { team: tA1 } = await createTeam(owner.token, org.id, { name: 'A1', parent_team_id: tA.id });
  const { team: tB } = await createTeam(owner.token, org.id, { name: 'B' });
  const { team: tC } = await createTeam(owner.token, org.id, { name: 'C' });

  await addTeamMember(owner.token, org.id, tA.id, multi.user.id, 'member');
  await addTeamMember(owner.token, org.id, tC.id, multi.user.id, 'lead');

  const { event: eA1 } = await createEvent(owner.token, org.id, { title: 'EA1', team_id: tA1.id });
  const { event: eB } = await createEvent(owner.token, org.id, { title: 'EB', team_id: tB.id });
  const { event: eC } = await createEvent(owner.token, org.id, { title: 'EC', team_id: tC.id });

  assert.equal((await api('GET', `/api/orgs/${org.id}/events/${eA1.id}`, { token: multi.token })).status, 200);
  assert.equal((await api('GET', `/api/orgs/${org.id}/events/${eC.id}`, { token: multi.token })).status, 200);
  assertError(await api('GET', `/api/orgs/${org.id}/events/${eB.id}`, { token: multi.token }), 404, 'not_found');
});

test('C-594: lead of an ancestor leads events of descendant teams', async () => {
  const owner = await registerUser();
  const ancestorLead = await registerUser();
  const buyer = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, ancestorLead.email, 'staff');

  const { team: root } = await createTeam(owner.token, org.id, { name: 'Root' });
  const { team: mid } = await createTeam(owner.token, org.id, { name: 'Mid', parent_team_id: root.id });
  const { team: leaf } = await createTeam(owner.token, org.id, { name: 'Leaf', parent_team_id: mid.id });
  await addTeamMember(owner.token, org.id, root.id, ancestorLead.user.id, 'lead');

  const { event } = await createEvent(owner.token, org.id, { title: 'Deep Ev', team_id: leaf.id });
  const { ticket_type: tt } = await createTicketType(owner.token, org.id, event.id, { price_cents: 1500, quantity: 10 });
  await publishEvent(owner.token, org.id, event.id);
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: tt.id, quantity: 1 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);

  // Ancestor lead can refund descendant event's order
  const rf = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: ancestorLead.token,
    headers: { 'Idempotency-Key': uniqueKey('ancrf') },
    body: { ticket_ids: [tickets[0].id] },
  });
  assert.equal(rf.status, 201);

  // Ancestor lead sees both payment and refund in ledger
  const led = await api('GET', `/api/orgs/${org.id}/ledger`, { token: ancestorLead.token });
  assert.equal(led.status, 200);
  assert.equal(led.json.items.length, 2);
  assert.deepEqual(led.json.summary, { gross_cents: 1500, refunded_cents: 1500, net_cents: 0, fees_cents: 0, tax_cents: 0 });
});

test('C-595: nobody leads an event with no team; lead refund on no-team event returns 403 forbidden', async () => {
  const { org, torontoLead, events } = await getSharedTree();
  const { order, tickets } = events.evNone;

  // torontoLead covers evNone (rule: no-team events are covered), so they see it (not 404) but do NOT lead it -> 403
  const rf = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: torontoLead.token,
    headers: { 'Idempotency-Key': uniqueKey('noteamrf') },
    body: { ticket_ids: [tickets[0].id] },
  });
  assertError(rf, 403, 'forbidden');

  // And evNone's order does NOT appear in torontoLead's ledger
  const led = await api('GET', `/api/orgs/${org.id}/ledger`, { token: torontoLead.token });
  assert.equal(led.status, 200);
  assert.equal(led.json.items.some((e) => e.order_id === order.id), false);
});

// --- Permission rules (C-597 .. C-601, C-606 .. C-620) ---

test('C-597: owner sees and manages every event, team, and order of the org', async () => {
  const { org, owner, events } = await getSharedTree();
  const listEv = await api('GET', `/api/orgs/${org.id}/events`, { token: owner.token });
  assert.equal(listEv.status, 200);
  const evIds = new Set(listEv.json.items.map((e) => e.id));
  for (const k of Object.keys(events)) {
    assert.ok(evIds.has(events[k].event.id), `owner missing event ${k}`);
  }
  const listOrd = await api('GET', `/api/orgs/${org.id}/orders`, { token: owner.token });
  assert.equal(listOrd.status, 200);
  const ordIds = new Set(listOrd.json.items.map((o) => o.id));
  for (const k of Object.keys(events)) {
    assert.ok(ordIds.has(events[k].order.id), `owner missing order for ${k}`);
  }
});

test('C-598: owner who belongs to a team as member keeps full access to every event, refunds, ledger, webhooks', async () => {
  const owner = await registerUser();
  const buyer = await registerUser();
  const { org } = await createOrg(owner.token);
  const { team: tA } = await createTeam(owner.token, org.id, { name: 'A' });
  const { team: tB } = await createTeam(owner.token, org.id, { name: 'B' });

  // Add owner as a plain `member` of tA
  await addTeamMember(owner.token, org.id, tA.id, owner.user.id, 'member');

  const { event: evB } = await createEvent(owner.token, org.id, { title: 'B Ev', team_id: tB.id });
  const { ticket_type: ttB } = await createTicketType(owner.token, org.id, evB.id, { price_cents: 2000, quantity: 5 });
  await publishEvent(owner.token, org.id, evB.id);
  const { order } = await createOrder(buyer.token, evB.id, [{ ticket_type_id: ttB.id, quantity: 1 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);

  // Owner still sees evB, can refund it, sees ledger, creates webhooks, and can cancel evB
  assert.equal((await api('GET', `/api/orgs/${org.id}/events/${evB.id}`, { token: owner.token })).status, 200);
  const rf = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('ownmem') },
    body: { ticket_ids: [tickets[0].id] },
  });
  assert.equal(rf.status, 201);
  const led = await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token });
  assert.equal(led.status, 200);
  assert.equal(led.json.items.length, 2);
  const wh = await api('POST', `/api/orgs/${org.id}/webhooks`, {
    token: owner.token,
    body: { url: 'https://example.com/hook', events: ['order.paid'] },
  });
  assert.equal(wh.status, 201);
  assert.equal((await api('POST', `/api/orgs/${org.id}/events/${evB.id}/cancel`, { token: owner.token })).status, 200);
});

test('C-599: staff in no team see and manage every event regardless of team_id', async () => {
  const { org, staffNone, events } = await getSharedTree();
  const list = await api('GET', `/api/orgs/${org.id}/events`, { token: staffNone.token });
  assert.equal(list.status, 200);
  const ids = new Set(list.json.items.map((e) => e.id));
  for (const k of Object.keys(events)) {
    assert.ok(ids.has(events[k].event.id), `staffNone should see ${k}`);
  }
  const p = await api('PATCH', `/api/orgs/${org.id}/events/${events.evMontreal.event.id}`, {
    token: staffNone.token,
    body: { description: 'Edited by ungrouped staff' },
  });
  assert.equal(p.status, 200);
});

test('C-600: staff in at least one team get 404 for events they do not cover', async () => {
  const { org, musicMember, events } = await getSharedTree();
  assertError(await api('GET', `/api/orgs/${org.id}/events/${events.evMontreal.event.id}`, { token: musicMember.token }), 404, 'not_found');
  assertError(await api('GET', `/api/orgs/${org.id}/events/${events.evToronto.event.id}`, { token: musicMember.token }), 404, 'not_found');
  assertError(await api('GET', `/api/orgs/${org.id}/events/${events.evSports.event.id}`, { token: musicMember.token }), 404, 'not_found');
});

test('C-601: staff in a team can manage covered events (edit, publish, ticket types, check-in, CSV, cover)', async () => {
  const owner = await registerUser();
  const staff = await registerUser();
  const buyer = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, staff.email, 'staff');
  const { team: root } = await createTeam(owner.token, org.id, { name: 'Root' });
  const { team: sub } = await createTeam(owner.token, org.id, { name: 'Sub', parent_team_id: root.id });
  await addTeamMember(owner.token, org.id, root.id, staff.user.id, 'member');

  // Event in descendant team `sub`
  const { event } = await createEvent(owner.token, org.id, { title: 'Sub Ev', team_id: sub.id });

  // Edit
  assert.equal(
    (await api('PATCH', `/api/orgs/${org.id}/events/${event.id}`, { token: staff.token, body: { title: 'Sub Ev 2' } })).status,
    200,
  );
  // Create & patch ticket type
  const { ticket_type: tt } = await createTicketType(staff.token, org.id, event.id, { name: 'Pass', price_cents: 500, quantity: 20 });
  assert.equal(
    (await api('PATCH', `/api/orgs/${org.id}/events/${event.id}/ticket-types/${tt.id}`, {
      token: staff.token,
      body: { name: 'Pass' },
    })).status,
    200,
  );
  // Publish
  await publishEvent(staff.token, org.id, event.id);

  // Buyer buys a ticket
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: tt.id, quantity: 1 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);

  // Check-in, attendees, CSV export, CSV import, cover upload
  assert.equal(
    (await api('POST', `/api/orgs/${org.id}/events/${event.id}/check-in`, {
      token: staff.token,
      body: { code: tickets[0].code },
    })).status,
    200,
  );
  assert.equal((await api('GET', `/api/orgs/${org.id}/events/${event.id}/attendees`, { token: staff.token })).status, 200);
  assert.equal((await api('GET', `/api/orgs/${org.id}/events/${event.id}/attendees.csv`, { token: staff.token })).status, 200);
  const csvFd = makeFormFile('file', 'i.csv', Buffer.from('email,name,ticket_type\na@b.test,Alice,Pass\n'), 'text/csv');
  assert.equal(
    (await api('POST', `/api/orgs/${org.id}/events/${event.id}/attendees/import`, { token: staff.token, formData: csvFd })).status,
    200,
  );
  const imgFd = makeFormFile('file', 'c.png', makeMinimalPng(), 'image/png');
  assert.equal(
    (await api('PUT', `/api/orgs/${org.id}/events/${event.id}/cover`, { token: staff.token, formData: imgFd })).status,
    200,
  );
});

test('C-606: team member (non-lead) still gets 403 on refunds, ledger, and webhooks', async () => {
  const { org, musicMember, events } = await getSharedTree();
  const { order, tickets } = events.evMusic;

  assertError(
    await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
      token: musicMember.token,
      headers: { 'Idempotency-Key': uniqueKey('memrf') },
      body: { ticket_ids: [tickets[0].id] },
    }),
    403,
    'forbidden',
  );
  assertError(await api('GET', `/api/orgs/${org.id}/ledger`, { token: musicMember.token }), 403, 'forbidden');
  assertError(await api('GET', `/api/orgs/${org.id}/webhooks`, { token: musicMember.token }), 403, 'forbidden');
  assertError(
    await api('POST', `/api/orgs/${org.id}/webhooks`, {
      token: musicMember.token,
      body: { url: 'https://example.com/hook', events: ['order.paid'] },
    }),
    403,
    'forbidden',
  );
});

test('C-607: access never flows up (child team member/lead gets 404 on parent team event)', async () => {
  const { org, musicMember, musicLead, events } = await getSharedTree();
  for (const caller of [musicMember, musicLead]) {
    assertError(
      await api('GET', `/api/orgs/${org.id}/events/${events.evToronto.event.id}`, { token: caller.token }),
      404,
      'not_found',
    );
  }
});

test('C-608: access never flows sideways (sibling team member/lead gets 404 on sibling team event)', async () => {
  const { org, musicMember, musicLead, sportsMember, events } = await getSharedTree();
  for (const caller of [musicMember, musicLead]) {
    assertError(
      await api('GET', `/api/orgs/${org.id}/events/${events.evSports.event.id}`, { token: caller.token }),
      404,
      'not_found',
    );
  }
  assertError(
    await api('GET', `/api/orgs/${org.id}/events/${events.evMusic.event.id}`, { token: sportsMember.token }),
    404,
    'not_found',
  );
});

test('C-609: uncovered event returns 404 (never 403) on GET, PATCH, publish, cancel, and ticket-type routes', async () => {
  const { org, musicLead, events } = await getSharedTree();
  const { event: unseen, tt } = events.evSports;

  assertError(await api('GET', `/api/orgs/${org.id}/events/${unseen.id}`, { token: musicLead.token }), 404, 'not_found');
  assertError(
    await api('PATCH', `/api/orgs/${org.id}/events/${unseen.id}`, { token: musicLead.token, body: { title: 'No' } }),
    404,
    'not_found',
  );
  assertError(await api('POST', `/api/orgs/${org.id}/events/${unseen.id}/publish`, { token: musicLead.token }), 404, 'not_found');
  // Cancel is owner-only, but on an uncovered event it MUST be 404, NOT 403!
  assertError(await api('POST', `/api/orgs/${org.id}/events/${unseen.id}/cancel`, { token: musicLead.token }), 404, 'not_found');
  assertError(
    await api('POST', `/api/orgs/${org.id}/events/${unseen.id}/ticket-types`, {
      token: musicLead.token,
      body: { name: 'VIP', price_cents: 100, quantity: 5 },
    }),
    404,
    'not_found',
  );
  assertError(
    await api('PATCH', `/api/orgs/${org.id}/events/${unseen.id}/ticket-types/${tt.id}`, {
      token: musicLead.token,
      body: { name: 'VIP' },
    }),
    404,
    'not_found',
  );
});

test('C-610: uncovered event returns 404 (never 403) on order GET, pay, cancel, and refund routes', async () => {
  const { org, musicLead, events } = await getSharedTree();
  const { order, tickets, pendingOrder } = events.evSports;

  assertError(await api('GET', `/api/orders/${order.id}`, { token: musicLead.token }), 404, 'not_found');
  assertError((await payOrder(musicLead.token, pendingOrder.id, VALID_CARD)).res, 404, 'not_found');
  assertError(await api('POST', `/api/orders/${pendingOrder.id}/cancel`, { token: musicLead.token }), 404, 'not_found');
  assertError(
    await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
      token: musicLead.token,
      headers: { 'Idempotency-Key': uniqueKey('uncovrf') },
      body: { ticket_ids: [tickets[0].id] },
    }),
    404,
    'not_found',
  );
});

test('C-611: uncovered event returns 404 on check-in', async () => {
  const { org, musicLead, events } = await getSharedTree();
  assertError(
    await api('POST', `/api/orgs/${org.id}/events/${events.evSports.event.id}/check-in`, {
      token: musicLead.token,
      body: { code: events.evSports.tickets[0].code },
    }),
    404,
    'not_found',
  );
});

test('C-612: uncovered event returns 404 on attendee list', async () => {
  const { org, musicMember, events } = await getSharedTree();
  assertError(
    await api('GET', `/api/orgs/${org.id}/events/${events.evSports.event.id}/attendees`, { token: musicMember.token }),
    404,
    'not_found',
  );
});

test('C-613: uncovered event returns 404 on CSV import and export', async () => {
  const { org, musicMember, events } = await getSharedTree();
  const evId = events.evSports.event.id;
  assertError(
    await api('GET', `/api/orgs/${org.id}/events/${evId}/attendees.csv`, { token: musicMember.token }),
    404,
    'not_found',
  );
  const fd = makeFormFile('file', 'a.csv', Buffer.from('email,name,ticket_type\nx@y.test,X,GA\n'), 'text/csv');
  assertError(
    await api('POST', `/api/orgs/${org.id}/events/${evId}/attendees/import`, { token: musicMember.token, formData: fd }),
    404,
    'not_found',
  );
});

test('C-614: uncovered event returns 404 on cover upload', async () => {
  const { org, musicMember, events } = await getSharedTree();
  const fd = makeFormFile('file', 'c.png', makeMinimalPng(), 'image/png');
  assertError(
    await api('PUT', `/api/orgs/${org.id}/events/${events.evSports.event.id}/cover`, {
      token: musicMember.token,
      formData: fd,
    }),
    404,
    'not_found',
  );
});

test('C-615: GET /api/orgs/{orgId}/events is filtered to covered events for team-scoped staff including pagination', async () => {
  const { org, musicMember, events } = await getSharedTree();
  // musicMember covers: evNone, evMusic, evJazz (3 events), NOT evToronto, evSports, evMontreal
  const collected = [];
  let cursor = null;
  while (true) {
    const q = cursor ? `?limit=2&cursor=${encodeURIComponent(cursor)}` : '?limit=2';
    const r = await api('GET', `/api/orgs/${org.id}/events${q}`, { token: musicMember.token });
    assert.equal(r.status, 200);
    collected.push(...r.json.items);
    if (r.json.next_cursor === null) break;
    cursor = r.json.next_cursor;
  }
  const expectedIds = [events.evNone.event.id, events.evMusic.event.id, events.evJazz.event.id];
  assert.deepEqual(collected.map((e) => e.id), expectedIds);
});

test('C-616: GET /api/orgs/{orgId}/orders is filtered to covered events for team-scoped staff including pagination', async () => {
  const { org, musicMember, events } = await getSharedTree();
  const collected = [];
  let cursor = null;
  while (true) {
    const q = cursor ? `?limit=2&cursor=${encodeURIComponent(cursor)}` : '?limit=2';
    const r = await api('GET', `/api/orgs/${org.id}/orders${q}`, { token: musicMember.token });
    assert.equal(r.status, 200);
    collected.push(...r.json.items);
    if (r.json.next_cursor === null) break;
    cursor = r.json.next_cursor;
  }
  const allowedEvents = new Set([events.evNone.event.id, events.evMusic.event.id, events.evJazz.event.id]);
  const forbiddenEvents = new Set([events.evToronto.event.id, events.evSports.event.id, events.evMontreal.event.id]);
  assert.ok(collected.length >= 6, 'should include paid and pending orders of the 3 covered events');
  for (const ord of collected) {
    assert.ok(allowedEvents.has(ord.event_id), `unexpected order for event ${ord.event_id}`);
    assert.ok(!forbiddenEvents.has(ord.event_id), `leaked uncovered event order ${ord.event_id}`);
  }
});

test('C-617: GET /api/orgs/{orgId}/ledger items and summary are filtered to events led by the caller', async () => {
  const { org, musicLead, events } = await getSharedTree();
  // musicLead leads Music (evMusic: 2*1300=2600) and Jazz (evJazz: 2*1400=2800) => gross 5400
  // Does NOT lead evNone, evToronto, evSports, evMontreal
  const led = await api('GET', `/api/orgs/${org.id}/ledger`, { token: musicLead.token });
  assert.equal(led.status, 200);
  const expectedOrderIds = new Set([events.evMusic.order.id, events.evJazz.order.id]);
  const actualOrderIds = new Set(led.json.items.map((i) => i.order_id));
  assert.deepEqual(actualOrderIds, expectedOrderIds);
  assert.deepEqual(led.json.summary, { gross_cents: 5400, refunded_cents: 0, net_cents: 5400, fees_cents: 0, tax_cents: 0 });
});

test('C-618: public event list, detail, and cover show published events of every team', async () => {
  const { owner, org, musicMember, events } = await getSharedTree();
  // Upload cover on Sports event (uncovered by musicMember)
  const imgFd = makeFormFile('file', 'sp.png', makeMinimalPng(), 'image/png');
  const up = await api('PUT', `/api/orgs/${org.id}/events/${events.evSports.event.id}/cover`, {
    token: owner.token,
    formData: imgFd,
  });
  assert.equal(up.status, 200);

  // Public list shows all 6 events, even when sending musicMember's token
  const pubList = await api('GET', `/api/events?org=${org.slug}`, { token: musicMember.token });
  assert.equal(pubList.status, 200);
  const pubIds = new Set(pubList.json.items.map((e) => e.id));
  for (const k of Object.keys(events)) {
    assert.ok(pubIds.has(events[k].event.id), `public list missing ${k}`);
  }

  // Public detail and cover for evSports work both anonymously and with musicMember's token
  assert.equal((await api('GET', `/api/events/${events.evSports.event.id}`)).status, 200);
  assert.equal((await api('GET', `/api/events/${events.evSports.event.id}`, { token: musicMember.token })).status, 200);
  assert.equal((await api('GET', `/api/events/${events.evSports.event.id}/cover`)).status, 200);
  assert.equal((await api('GET', `/api/events/${events.evSports.event.id}/cover`, { token: musicMember.token })).status, 200);
});

test('C-619: a buyer in a team can still read, pay, and cancel their own order for an uncovered event', async () => {
  const owner = await registerUser();
  const staffA = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, staffA.email, 'staff');
  const { team: tA } = await createTeam(owner.token, org.id, { name: 'A' });
  const { team: tB } = await createTeam(owner.token, org.id, { name: 'B' });
  await addTeamMember(owner.token, org.id, tA.id, staffA.user.id, 'member');

  const { event: sportsEv } = await createEvent(owner.token, org.id, { title: 'B Ev', team_id: tB.id });
  const { ticket_type: sportsTt } = await createTicketType(owner.token, org.id, sportsEv.id, { price_cents: 1000, quantity: 10 });
  await publishEvent(owner.token, org.id, sportsEv.id);

  // staffA does NOT cover sportsEv, but buys tickets as a buyer
  const o1 = await createOrder(staffA.token, sportsEv.id, [{ ticket_type_id: sportsTt.id, quantity: 1 }]);
  assert.equal(o1.res.status, 201);
  assert.equal((await api('GET', `/api/orders/${o1.order.id}`, { token: staffA.token })).status, 200);
  const paid = await payOrder(staffA.token, o1.order.id, VALID_CARD);
  assert.equal(paid.res.status, 200);

  // Second order to test cancel
  const o2 = await createOrder(staffA.token, sportsEv.id, [{ ticket_type_id: sportsTt.id, quantity: 1 }]);
  assert.equal(o2.res.status, 201);
  const can = await api('POST', `/api/orders/${o2.order.id}/cancel`, { token: staffA.token });
  assert.equal(can.status, 200);
  assert.equal(can.json.order.status, 'cancelled');
});

test('C-620: GET /api/me/orders and /api/me/tickets are unchanged for team members buying uncovered events', async () => {
  const owner = await registerUser();
  const staff = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, staff.email, 'staff');
  const { team: tA } = await createTeam(owner.token, org.id, { name: 'A' });
  const { team: tB } = await createTeam(owner.token, org.id, { name: 'B' });
  await addTeamMember(owner.token, org.id, tA.id, staff.user.id, 'member');

  const { event: evB } = await createEvent(owner.token, org.id, { title: 'B', team_id: tB.id });
  const { ticket_type: ttB } = await createTicketType(owner.token, org.id, evB.id, { price_cents: 500, quantity: 10 });
  await publishEvent(owner.token, org.id, evB.id);

  const { order } = await createOrder(staff.token, evB.id, [{ ticket_type_id: ttB.id, quantity: 1 }]);
  const { tickets } = await payOrder(staff.token, order.id, VALID_CARD);

  const myOrders = await api('GET', '/api/me/orders', { token: staff.token });
  assert.equal(myOrders.status, 200);
  assert.ok(myOrders.json.items.some((o) => o.id === order.id));

  const myTickets = await api('GET', '/api/me/tickets', { token: staff.token });
  assert.equal(myTickets.status, 200);
  assert.ok(myTickets.json.items.some((t) => t.id === tickets[0].id && t.code === tickets[0].code));
});

// --- Events and teams creation / team_id change rules (C-638 .. C-647) ---

test('C-638: team_id on event create and update must be a team of the same org, otherwise 404', async () => {
  const owner = await registerUser();
  const { org: org1 } = await createOrg(owner.token);
  const { org: org2 } = await createOrg(owner.token);
  const { team: otherTeam } = await createTeam(owner.token, org2.id, { name: 'OtherOrg' });
  const { event } = await createEvent(owner.token, org1.id, { title: 'Base' });

  for (const badTeamId of [otherTeam.id, '00000000-0000-4000-8000-000000000404', 'not-a-uuid']) {
    const c = await api('POST', `/api/orgs/${org1.id}/events`, {
      token: owner.token,
      body: {
        title: 'Bad',
        description: '',
        timezone: 'UTC',
        starts_at_local: '2028-06-15T10:00',
        ends_at_local: '2028-06-15T12:00',
        team_id: badTeamId,
      },
    });
    assertError(c, 404, 'not_found');

    const u = await api('PATCH', `/api/orgs/${org1.id}/events/${event.id}`, {
      token: owner.token,
      body: { team_id: badTeamId },
    });
    assertError(u, 404, 'not_found');
  }
});

test('C-639: staff in teams can create an event with no team (omitted or null)', async () => {
  const owner = await registerUser();
  const staff = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, staff.email, 'staff');
  const { team } = await createTeam(owner.token, org.id, { name: 'Music' });
  await addTeamMember(owner.token, org.id, team.id, staff.user.id, 'member');

  const { event: e1 } = await createEvent(staff.token, org.id, { title: 'NoTeam Omitted' });
  assert.equal(e1.team_id, null);
  const { event: e2 } = await createEvent(staff.token, org.id, { title: 'NoTeam Null', team_id: null });
  assert.equal(e2.team_id, null);
});

test('C-640: staff in teams can create an event in their own team or any descendant team', async () => {
  const owner = await registerUser();
  const staff = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, staff.email, 'staff');
  const { team: music } = await createTeam(owner.token, org.id, { name: 'Music' });
  const { team: jazz } = await createTeam(owner.token, org.id, { name: 'Jazz', parent_team_id: music.id });
  await addTeamMember(owner.token, org.id, music.id, staff.user.id, 'member');

  const { event: e1 } = await createEvent(staff.token, org.id, { title: 'In Music', team_id: music.id });
  assert.equal(e1.team_id, music.id);
  const { event: e2 } = await createEvent(staff.token, org.id, { title: 'In Jazz', team_id: jazz.id });
  assert.equal(e2.team_id, jazz.id);
});

test('C-641: staff in teams creating an event in an uncovered team of the same org gets 403 forbidden', async () => {
  const { org, musicMember, musicLead, teams } = await getSharedTree();
  for (const [caller, targetTeam] of [
    [musicMember, teams.toronto],
    [musicMember, teams.sports],
    [musicLead, teams.montreal],
  ]) {
    const r = await api('POST', `/api/orgs/${org.id}/events`, {
      token: caller.token,
      body: {
        title: 'Forbidden Team',
        description: '',
        timezone: 'UTC',
        starts_at_local: '2028-06-15T10:00',
        ends_at_local: '2028-06-15T12:00',
        team_id: targetTeam.id,
      },
    });
    assertError(r, 403, 'forbidden');
  }
});

test('C-642: staff in no team can create an event in any team of the org', async () => {
  const owner = await registerUser();
  const staffNone = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, staffNone.email, 'staff');
  const { team: root } = await createTeam(owner.token, org.id, { name: 'Root' });
  const { team: leaf } = await createTeam(owner.token, org.id, { name: 'Leaf', parent_team_id: root.id });

  const { event: e1 } = await createEvent(staffNone.token, org.id, { title: 'StaffNone Leaf', team_id: leaf.id });
  assert.equal(e1.team_id, leaf.id);
  const { event: e2 } = await createEvent(staffNone.token, org.id, { title: 'StaffNone Root', team_id: root.id });
  assert.equal(e2.team_id, root.id);
});

test('C-643: org owner can change event team_id to any team or null; resending unchanged team_id needs only edit rights', async () => {
  const owner = await registerUser();
  const staff = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, staff.email, 'staff');
  const { team: t1 } = await createTeam(owner.token, org.id, { name: 'T1' });
  const { team: t2 } = await createTeam(owner.token, org.id, { name: 'T2' });
  await addTeamMember(owner.token, org.id, t1.id, staff.user.id, 'member');

  const { event } = await createEvent(owner.token, org.id, { title: 'Move', team_id: t1.id });

  // Reading B4: member resending the SAME team_id does not count as changing it -> 200
  const same = await api('PATCH', `/api/orgs/${org.id}/events/${event.id}`, {
    token: staff.token,
    body: { title: 'Move Edited', team_id: t1.id },
  });
  assert.equal(same.status, 200);
  assert.equal(same.json.event.team_id, t1.id);

  // Owner moves to t2 and to null
  const m1 = await api('PATCH', `/api/orgs/${org.id}/events/${event.id}`, { token: owner.token, body: { team_id: t2.id } });
  assert.equal(m1.status, 200);
  assert.equal(m1.json.event.team_id, t2.id);

  const m2 = await api('PATCH', `/api/orgs/${org.id}/events/${event.id}`, { token: owner.token, body: { team_id: null } });
  assert.equal(m2.status, 200);
  assert.equal(m2.json.event.team_id, null);
});

test('C-644: lead of both current team and new team can change event team_id', async () => {
  const owner = await registerUser();
  const lead = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, lead.email, 'staff');

  const { team: root } = await createTeam(owner.token, org.id, { name: 'Root' });
  const { team: c1 } = await createTeam(owner.token, org.id, { name: 'C1', parent_team_id: root.id });
  const { team: c2 } = await createTeam(owner.token, org.id, { name: 'C2', parent_team_id: root.id });
  const { team: other } = await createTeam(owner.token, org.id, { name: 'Other' });
  await addTeamMember(owner.token, org.id, root.id, lead.user.id, 'lead');
  await addTeamMember(owner.token, org.id, other.id, lead.user.id, 'lead');

  const { event } = await createEvent(owner.token, org.id, { title: 'LeadMove', team_id: c1.id });

  // Move within subtree (c1 -> c2)
  const r1 = await api('PATCH', `/api/orgs/${org.id}/events/${event.id}`, { token: lead.token, body: { team_id: c2.id } });
  assert.equal(r1.status, 200);
  assert.equal(r1.json.event.team_id, c2.id);

  // Move across two separate teams both led by `lead` (c2 -> other)
  const r2 = await api('PATCH', `/api/orgs/${org.id}/events/${event.id}`, { token: lead.token, body: { team_id: other.id } });
  assert.equal(r2.status, 200);
  assert.equal(r2.json.event.team_id, other.id);
});

test('C-645: lead of only current team or only new team gets 403 changing event team_id', async () => {
  const owner = await registerUser();
  const lead = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, lead.email, 'staff');

  const { team: tLed } = await createTeam(owner.token, org.id, { name: 'Led' });
  const { team: tMem } = await createTeam(owner.token, org.id, { name: 'MemOnly' });
  const { team: tOther } = await createTeam(owner.token, org.id, { name: 'Other' });
  await addTeamMember(owner.token, org.id, tLed.id, lead.user.id, 'lead');
  await addTeamMember(owner.token, org.id, tMem.id, lead.user.id, 'member');

  const { event: evLed } = await createEvent(owner.token, org.id, { title: 'EvLed', team_id: tLed.id });
  const { event: evMem } = await createEvent(owner.token, org.id, { title: 'EvMem', team_id: tMem.id });
  const { event: evNull } = await createEvent(owner.token, org.id, { title: 'EvNull', team_id: null });

  // Leads current (tLed), only member of new (tMem) -> 403
  assertError(
    await api('PATCH', `/api/orgs/${org.id}/events/${evLed.id}`, { token: lead.token, body: { team_id: tMem.id } }),
    403,
    'forbidden',
  );
  // Leads current (tLed), not in new (tOther) -> 403
  assertError(
    await api('PATCH', `/api/orgs/${org.id}/events/${evLed.id}`, { token: lead.token, body: { team_id: tOther.id } }),
    403,
    'forbidden',
  );
  // Member of current (tMem), leads new (tLed) -> 403
  assertError(
    await api('PATCH', `/api/orgs/${org.id}/events/${evMem.id}`, { token: lead.token, body: { team_id: tLed.id } }),
    403,
    'forbidden',
  );
  // Current is null (nobody leads null), leads new (tLed) -> 403
  assertError(
    await api('PATCH', `/api/orgs/${org.id}/events/${evNull.id}`, { token: lead.token, body: { team_id: tLed.id } }),
    403,
    'forbidden',
  );
});

test('C-646: lead cannot move an event to no team (team_id null returns 403)', async () => {
  const owner = await registerUser();
  const lead = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, lead.email, 'staff');
  const { team } = await createTeam(owner.token, org.id, { name: 'Led' });
  await addTeamMember(owner.token, org.id, team.id, lead.user.id, 'lead');
  const { event } = await createEvent(owner.token, org.id, { title: 'Ev', team_id: team.id });

  assertError(
    await api('PATCH', `/api/orgs/${org.id}/events/${event.id}`, { token: lead.token, body: { team_id: null } }),
    403,
    'forbidden',
  );
});

test('C-647: staff in no team or team member gets 403 changing event team_id when they can see the event', async () => {
  const owner = await registerUser();
  const staffNone = await registerUser();
  const teamMember = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, staffNone.email, 'staff');
  await addMember(owner.token, org.id, teamMember.email, 'staff');

  const { team: t1 } = await createTeam(owner.token, org.id, { name: 'T1' });
  const { team: t2 } = await createTeam(owner.token, org.id, { name: 'T2', parent_team_id: t1.id });
  await addTeamMember(owner.token, org.id, t1.id, teamMember.user.id, 'member');

  const { event } = await createEvent(owner.token, org.id, { title: 'Ev', team_id: t1.id });

  assertError(
    await api('PATCH', `/api/orgs/${org.id}/events/${event.id}`, { token: staffNone.token, body: { team_id: t2.id } }),
    403,
    'forbidden',
  );
  assertError(
    await api('PATCH', `/api/orgs/${org.id}/events/${event.id}`, { token: staffNone.token, body: { team_id: null } }),
    403,
    'forbidden',
  );
  assertError(
    await api('PATCH', `/api/orgs/${org.id}/events/${event.id}`, { token: teamMember.token, body: { team_id: t2.id } }),
    403,
    'forbidden',
  );
});

// --- Superseded v1 permission replacement clauses (C-668 .. C-676) ---

test('C-668: replaces C-117: staff view org events and orders; in a team, only covered events and their orders', async () => {
  const { org, staffNone, musicMember, events } = await getSharedTree();
  // Staff in no team sees all events and orders
  assert.equal((await api('GET', `/api/orgs/${org.id}/events/${events.evSports.event.id}`, { token: staffNone.token })).status, 200);
  // Staff in Music sees Music/Jazz/None events & orders, not Sports
  assert.equal((await api('GET', `/api/orgs/${org.id}/events/${events.evMusic.event.id}`, { token: musicMember.token })).status, 200);
  assertError(await api('GET', `/api/orgs/${org.id}/events/${events.evSports.event.id}`, { token: musicMember.token }), 404, 'not_found');
  const ords = await api('GET', `/api/orgs/${org.id}/orders`, { token: musicMember.token });
  assert.equal(ords.status, 200);
  assert.equal(ords.json.items.some((o) => o.id === events.evMusic.order.id), true);
  assert.equal(ords.json.items.some((o) => o.id === events.evSports.order.id), false);
});

test('C-669: replaces C-120: staff create, edit, publish events and ticket types; in a team, only covered events', async () => {
  const owner = await registerUser();
  const musicMember = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, musicMember.email, 'staff');
  const { team: music } = await createTeam(owner.token, org.id, { name: 'Music' });
  const { team: jazz } = await createTeam(owner.token, org.id, { name: 'Jazz', parent_team_id: music.id });
  const { team: sports } = await createTeam(owner.token, org.id, { name: 'Sports' });
  await addTeamMember(owner.token, org.id, music.id, musicMember.user.id, 'member');
  const { event: evSports } = await createEvent(owner.token, org.id, { title: 'Sports', team_id: sports.id });

  // Covered create/edit/ticket-type/publish succeeds
  const { event } = await createEvent(musicMember.token, org.id, { title: 'Covered Create', team_id: jazz.id });
  assert.equal(
    (await api('PATCH', `/api/orgs/${org.id}/events/${event.id}`, { token: musicMember.token, body: { title: 'Edited' } })).status,
    200,
  );
  await createTicketType(musicMember.token, org.id, event.id, { quantity: 5 });
  await publishEvent(musicMember.token, org.id, event.id);

  // Uncovered edit/ticket-type/publish returns 404; uncovered create returns 403
  assertError(
    await api('PATCH', `/api/orgs/${org.id}/events/${evSports.id}`, {
      token: musicMember.token,
      body: { title: 'No' },
    }),
    404,
    'not_found',
  );
  assertError(
    await api('POST', `/api/orgs/${org.id}/events`, {
      token: musicMember.token,
      body: {
        title: 'No',
        description: '',
        timezone: 'UTC',
        starts_at_local: '2028-06-15T10:00',
        ends_at_local: '2028-06-15T12:00',
        team_id: sports.id,
      },
    }),
    403,
    'forbidden',
  );
});

test('C-670: replaces C-126: staff check in, view attendees, CSV import/export, cover upload; in a team, only covered events', async () => {
  const { org, musicMember, events } = await getSharedTree();
  // Covered succeeds
  assert.equal(
    (await api('GET', `/api/orgs/${org.id}/events/${events.evMusic.event.id}/attendees`, { token: musicMember.token })).status,
    200,
  );
  assert.equal(
    (await api('GET', `/api/orgs/${org.id}/events/${events.evMusic.event.id}/attendees.csv`, { token: musicMember.token })).status,
    200,
  );
  // Uncovered returns 404
  assertError(
    await api('GET', `/api/orgs/${org.id}/events/${events.evSports.event.id}/attendees`, { token: musicMember.token }),
    404,
    'not_found',
  );
  assertError(
    await api('GET', `/api/orgs/${org.id}/events/${events.evSports.event.id}/attendees.csv`, { token: musicMember.token }),
    404,
    'not_found',
  );
});

test('C-671: replaces C-129: staff refunds and ledger are 403 unless they lead (scoped to led events)', async () => {
  const owner = await registerUser();
  const lead = await registerUser();
  const member = await registerUser();
  const buyer = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, lead.email, 'staff');
  await addMember(owner.token, org.id, member.email, 'staff');
  const { team } = await createTeam(owner.token, org.id, { name: 'T' });
  await addTeamMember(owner.token, org.id, team.id, lead.user.id, 'lead');
  await addTeamMember(owner.token, org.id, team.id, member.user.id, 'member');

  const { event } = await createEvent(owner.token, org.id, { title: 'Ev', team_id: team.id });
  const { ticket_type: tt } = await createTicketType(owner.token, org.id, event.id, { price_cents: 1000, quantity: 10 });
  await publishEvent(owner.token, org.id, event.id);
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: tt.id, quantity: 1 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);

  // Member -> 403
  assertError(await api('GET', `/api/orgs/${org.id}/ledger`, { token: member.token }), 403, 'forbidden');
  assertError(
    await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
      token: member.token,
      headers: { 'Idempotency-Key': uniqueKey('m671') },
      body: { ticket_ids: [tickets[0].id] },
    }),
    403,
    'forbidden',
  );

  // Lead -> 200 ledger and 201 refund
  assert.equal((await api('GET', `/api/orgs/${org.id}/ledger`, { token: lead.token })).status, 200);
  assert.equal(
    (await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
      token: lead.token,
      headers: { 'Idempotency-Key': uniqueKey('l671') },
      body: { ticket_ids: [tickets[0].id] },
    })).status,
    201,
  );
});

test('C-672: replaces C-132: staff managing org members is 403 (even for leads); webhooks only as lead', async () => {
  const { org, musicLead, musicMember, buyer } = await getSharedTree();
  // Even a lead cannot add/remove org members -> 403
  assertError(
    await api('POST', `/api/orgs/${org.id}/members`, {
      token: musicLead.token,
      body: { email: buyer.email, role: 'staff' },
    }),
    403,
    'forbidden',
  );
  // Lead CAN manage own webhooks; member gets 403
  const wh = await api('POST', `/api/orgs/${org.id}/webhooks`, {
    token: musicLead.token,
    body: { url: 'https://example.com/lead-hook', events: ['order.paid'] },
  });
  assert.equal(wh.status, 201);
  assert.equal((await api('DELETE', `/api/orgs/${org.id}/webhooks/${wh.json.webhook.id}`, { token: musicLead.token })).status, 204);
  assertError(
    await api('POST', `/api/orgs/${org.id}/webhooks`, {
      token: musicMember.token,
      body: { url: 'https://example.com/mem-hook', events: ['order.paid'] },
    }),
    403,
    'forbidden',
  );
});

test('C-673: replaces C-138: staff view an order of an org event; in a team, only for covered events', async () => {
  const { musicMember, events } = await getSharedTree();
  assert.equal((await api('GET', `/api/orders/${events.evMusic.order.id}`, { token: musicMember.token })).status, 200);
  assert.equal((await api('GET', `/api/orders/${events.evJazz.order.id}`, { token: musicMember.token })).status, 200);
  assert.equal((await api('GET', `/api/orders/${events.evNone.order.id}`, { token: musicMember.token })).status, 200);
  assertError(await api('GET', `/api/orders/${events.evSports.order.id}`, { token: musicMember.token }), 404, 'not_found');
  assertError(await api('GET', `/api/orders/${events.evToronto.order.id}`, { token: musicMember.token }), 404, 'not_found');
});

test('C-674: replaces C-143: forbidden action returns 403 when caller sees event, 404 when caller cannot see event', async () => {
  const { org, musicMember, events } = await getSharedTree();
  // Cancel covered event -> 403; cancel uncovered event -> 404
  assertError(
    await api('POST', `/api/orgs/${org.id}/events/${events.evMusic.event.id}/cancel`, { token: musicMember.token }),
    403,
    'forbidden',
  );
  assertError(
    await api('POST', `/api/orgs/${org.id}/events/${events.evSports.event.id}/cancel`, { token: musicMember.token }),
    404,
    'not_found',
  );
  // Refund covered event (member is not lead) -> 403; refund uncovered event -> 404
  assertError(
    await api('POST', `/api/orgs/${org.id}/orders/${events.evMusic.order.id}/refunds`, {
      token: musicMember.token,
      headers: { 'Idempotency-Key': uniqueKey('c674a') },
      body: { ticket_ids: [events.evMusic.tickets[0].id] },
    }),
    403,
    'forbidden',
  );
  assertError(
    await api('POST', `/api/orgs/${org.id}/orders/${events.evSports.order.id}/refunds`, {
      token: musicMember.token,
      headers: { 'Idempotency-Key': uniqueKey('c674b') },
      body: { ticket_ids: [events.evSports.tickets[0].id] },
    }),
    404,
    'not_found',
  );
});

test('C-675: replaces C-145: paying another buyer order in own org is 403 if caller sees its event, else 404', async () => {
  const { musicMember, events } = await getSharedTree();
  assertError((await payOrder(musicMember.token, events.evMusic.pendingOrder.id, VALID_CARD)).res, 403, 'forbidden');
  assertError((await payOrder(musicMember.token, events.evSports.pendingOrder.id, VALID_CARD)).res, 404, 'not_found');
});

test('C-676: replaces C-146: cancelling another buyer order in own org is 403 if caller sees its event, else 404', async () => {
  const { musicMember, events } = await getSharedTree();
  assertError(
    await api('POST', `/api/orders/${events.evMusic.pendingOrder.id}/cancel`, { token: musicMember.token }),
    403,
    'forbidden',
  );
  assertError(
    await api('POST', `/api/orders/${events.evSports.pendingOrder.id}/cancel`, { token: musicMember.token }),
    404,
    'not_found',
  );
});

test('C-598: demoting an owner who belongs to a team immediately scopes them; promoting restores full access', async () => {
  const owner1 = await registerUser();
  const owner2 = await registerUser();
  const { org } = await createOrg(owner1.token);
  await addMember(owner1.token, org.id, owner2.email, 'owner');

  const { team: tA } = await createTeam(owner1.token, org.id, { name: 'A' });
  const { team: tB } = await createTeam(owner1.token, org.id, { name: 'B' });
  await addTeamMember(owner1.token, org.id, tA.id, owner2.user.id, 'member');
  const { event: evB } = await createEvent(owner1.token, org.id, { title: 'B', team_id: tB.id });

  // As owner, owner2 sees evB
  assert.equal((await api('GET', `/api/orgs/${org.id}/events/${evB.id}`, { token: owner2.token })).status, 200);

  // Demote owner2 to staff -> team membership in tA now scopes them -> evB becomes 404
  const demote = await api('PATCH', `/api/orgs/${org.id}/members/${owner2.user.id}`, {
    token: owner1.token,
    body: { role: 'staff' },
  });
  assert.equal(demote.status, 200);
  assertError(await api('GET', `/api/orgs/${org.id}/events/${evB.id}`, { token: owner2.token }), 404, 'not_found');

  // Promote back to owner -> immediately sees evB again
  const promote = await api('PATCH', `/api/orgs/${org.id}/members/${owner2.user.id}`, {
    token: owner1.token,
    body: { role: 'owner' },
  });
  assert.equal(promote.status, 200);
  assert.equal((await api('GET', `/api/orgs/${org.id}/events/${evB.id}`, { token: owner2.token })).status, 200);
});
