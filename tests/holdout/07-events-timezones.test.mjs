import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addMember,
  api,
  assertError,
  assertIsoUtcZ,
  createEvent,
  createOrder,
  createOrg,
  createTicketType,
  payOrder,
  publishEvent,
  registerUser,
  setupPublishedEvent,
  uniqueSlug,
  VALID_CARD,
} from './lib/client.mjs';

let shared = null;
async function getShared() {
  if (!shared) {
    const owner = await registerUser();
    const staff = await registerUser();
    const outsider = await registerUser();
    const { org } = await createOrg(owner.token);
    await addMember(owner.token, org.id, staff.email, 'staff');
    shared = { owner, staff, outsider, org };
  }
  return shared;
}

test('C-106: Event entity includes required fields', async () => {
  const { owner, org } = await getShared();
  const { event } = await createEvent(owner.token, org.id, {
    title: 'Conf 2028',
    description: 'Annual conference',
    timezone: 'America/Toronto',
    starts_at_local: '2028-06-15T10:00',
    ends_at_local: '2028-06-15T18:00',
  });
  assert.equal(event.title, 'Conf 2028');
  assert.equal(event.description, 'Annual conference');
  assert.equal(event.timezone, 'America/Toronto');
  assertIsoUtcZ(event.starts_at, 'starts_at');
  assertIsoUtcZ(event.ends_at, 'ends_at');
  assert.equal(event.status, 'draft');
  assert.equal(event.cover_url, null);
});

test('C-107: Event status values are draft, published, cancelled', async () => {
  const { owner, org } = await getShared();
  const { event } = await createEvent(owner.token, org.id);
  assert.equal(event.status, 'draft');
  await createTicketType(owner.token, org.id, event.id);
  const { event: pub } = await publishEvent(owner.token, org.id, event.id);
  assert.equal(pub.status, 'published');
  const cancel = await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
  assert.equal(cancel.status, 200);
  assert.equal(cancel.json.event.status, 'cancelled');
});

test('C-108: Ticket type entity includes id, name, price_cents, quantity, max_per_order, sales_start, sales_end, remaining', async () => {
  const { owner, org } = await getShared();
  const { event } = await createEvent(owner.token, org.id);
  const { ticket_type: tt } = await createTicketType(owner.token, org.id, event.id, {
    name: 'VIP',
    price_cents: 5000,
    quantity: 40,
    max_per_order: 4,
    sales_start: '2026-01-01T00:00:00Z',
    sales_end: '2028-06-01T00:00:00Z',
  });
  assert.equal(tt.name, 'VIP');
  assert.equal(tt.price_cents, 5000);
  assert.equal(tt.quantity, 40);
  assert.equal(tt.max_per_order, 4);
  assertIsoUtcZ(tt.sales_start, 'sales_start');
  assertIsoUtcZ(tt.sales_end, 'sales_end');
  assert.equal(tt.remaining, 40);
});

test('C-210: POST /api/orgs/{orgId}/events returns 201 {event}', async () => {
  const { owner, org } = await getShared();
  const { res, event } = await createEvent(owner.token, org.id);
  assert.equal(res.status, 201);
  assert.ok(event && event.id);
});

test('C-211: newly created event starts with status draft', async () => {
  const { owner, org } = await getShared();
  const { event } = await createEvent(owner.token, org.id);
  assert.equal(event.status, 'draft');
});

test('C-212: POST /api/orgs/{orgId}/events validates required body fields', async () => {
  const { owner, org } = await getShared();
  const r = await api('POST', `/api/orgs/${org.id}/events`, {
    token: owner.token,
    body: { title: 'Missing fields' },
  });
  assertError(r, 400, 'validation_error');
});

test('C-213: POST /api/orgs/{orgId}/events allows owner and staff, rejects non-member with 404', async () => {
  const { staff, outsider, org } = await getShared();
  const { res } = await createEvent(staff.token, org.id);
  assert.equal(res.status, 201);
  const bad = await api('POST', `/api/orgs/${org.id}/events`, {
    token: outsider.token,
    body: {
      title: 'No',
      description: 'No',
      timezone: 'UTC',
      starts_at_local: '2028-06-01T10:00',
      ends_at_local: '2028-06-01T12:00',
    },
  });
  assertError(bad, 404, 'not_found');
});

test('C-214: GET /api/orgs/{orgId}/events returns 200 paginated list', async () => {
  const { owner, org } = await getShared();
  const r = await api('GET', `/api/orgs/${org.id}/events`, { token: owner.token });
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.json.items));
  assert.ok('next_cursor' in r.json);
});

test('C-215: GET /api/orgs/{orgId}/events includes draft, published, and cancelled events', async () => {
  const owner = await registerUser();
  const { org } = await createOrg(owner.token);
  const { event: eDraft } = await createEvent(owner.token, org.id, { title: 'D' });
  const { event: ePub } = await createEvent(owner.token, org.id, { title: 'P' });
  await createTicketType(owner.token, org.id, ePub.id);
  await publishEvent(owner.token, org.id, ePub.id);
  const { event: eCan } = await createEvent(owner.token, org.id, { title: 'C' });
  await api('POST', `/api/orgs/${org.id}/events/${eCan.id}/cancel`, { token: owner.token });

  const r = await api('GET', `/api/orgs/${org.id}/events`, { token: owner.token });
  assert.equal(r.status, 200);
  const byId = new Map(r.json.items.map((e) => [e.id, e.status]));
  assert.equal(byId.get(eDraft.id), 'draft');
  assert.equal(byId.get(ePub.id), 'published');
  assert.equal(byId.get(eCan.id), 'cancelled');
});

test('C-216: GET /api/orgs/{orgId}/events requires org membership', async () => {
  const { staff, outsider, org } = await getShared();
  assert.equal((await api('GET', `/api/orgs/${org.id}/events`, { token: staff.token })).status, 200);
  assertError(await api('GET', `/api/orgs/${org.id}/events`, { token: outsider.token }), 404, 'not_found');
});

test('C-217: GET /api/orgs/{orgId}/events/{eventId} returns 200 {event, ticket_types}', async () => {
  const { owner, org } = await getShared();
  const { event } = await createEvent(owner.token, org.id);
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id);
  const r = await api('GET', `/api/orgs/${org.id}/events/${event.id}`, { token: owner.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.event.id, event.id);
  assert.equal(r.json.ticket_types.length, 1);
  assert.equal(r.json.ticket_types[0].id, ticket_type.id);
});

test('C-218: GET /api/orgs/{orgId}/events/{eventId} works for draft, published, and cancelled events', async () => {
  const { owner, org } = await getShared();
  const { event } = await createEvent(owner.token, org.id);
  assert.equal((await api('GET', `/api/orgs/${org.id}/events/${event.id}`, { token: owner.token })).status, 200);
  await createTicketType(owner.token, org.id, event.id);
  await publishEvent(owner.token, org.id, event.id);
  assert.equal((await api('GET', `/api/orgs/${org.id}/events/${event.id}`, { token: owner.token })).status, 200);
  await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
  const r = await api('GET', `/api/orgs/${org.id}/events/${event.id}`, { token: owner.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.event.status, 'cancelled');
});

test('C-219: GET /api/orgs/{orgId}/events/{eventId} requires org membership', async () => {
  const { owner, staff, outsider, org } = await getShared();
  const { event } = await createEvent(owner.token, org.id);
  assert.equal((await api('GET', `/api/orgs/${org.id}/events/${event.id}`, { token: staff.token })).status, 200);
  assertError(await api('GET', `/api/orgs/${org.id}/events/${event.id}`, { token: outsider.token }), 404, 'not_found');
});

test('C-220: PATCH /api/orgs/{orgId}/events/{eventId} returns 200 {event}', async () => {
  const { owner, org } = await getShared();
  const { event } = await createEvent(owner.token, org.id);
  const r = await api('PATCH', `/api/orgs/${org.id}/events/${event.id}`, {
    token: owner.token,
    body: { title: 'Updated Title' },
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.event.title, 'Updated Title');
});

test('C-221: PATCH /api/orgs/{orgId}/events/{eventId} accepts any create field', async () => {
  const { owner, org } = await getShared();
  const { event } = await createEvent(owner.token, org.id);
  const r = await api('PATCH', `/api/orgs/${org.id}/events/${event.id}`, {
    token: owner.token,
    body: {
      title: 'New T',
      description: 'New D',
      timezone: 'Europe/London',
      starts_at_local: '2028-07-01T10:00',
      ends_at_local: '2028-07-01T14:00',
    },
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.event.timezone, 'Europe/London');
  assert.equal(Date.parse(r.json.event.starts_at), Date.parse('2028-07-01T09:00:00Z')); // BST = UTC+1
});

test('C-222: PATCH /api/orgs/{orgId}/events/{eventId} allows owner and staff only', async () => {
  const { owner, staff, outsider, org } = await getShared();
  const { event } = await createEvent(owner.token, org.id);
  assert.equal(
    (await api('PATCH', `/api/orgs/${org.id}/events/${event.id}`, { token: staff.token, body: { title: 'S' } })).status,
    200,
  );
  assertError(
    await api('PATCH', `/api/orgs/${org.id}/events/${event.id}`, { token: outsider.token, body: { title: 'X' } }),
    404,
    'not_found',
  );
});

test('C-223: POST /api/orgs/{orgId}/events/{eventId}/publish returns 200 {event}', async () => {
  const { owner, org } = await getShared();
  const { event } = await createEvent(owner.token, org.id);
  await createTicketType(owner.token, org.id, event.id);
  const r = await api('POST', `/api/orgs/${org.id}/events/${event.id}/publish`, { token: owner.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.event.status, 'published');
});

test('C-224: publish allows owner and staff, rejects non-member', async () => {
  const { staff, outsider, org } = await getShared();
  const { event } = await createEvent(staff.token, org.id);
  await createTicketType(staff.token, org.id, event.id);
  assertError(
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/publish`, { token: outsider.token }),
    404,
    'not_found',
  );
  const r = await api('POST', `/api/orgs/${org.id}/events/${event.id}/publish`, { token: staff.token });
  assert.equal(r.status, 200);
});

test('C-225: POST /api/orgs/{orgId}/events/{eventId}/cancel returns 200 {event}', async () => {
  const { owner, org } = await getShared();
  const { event } = await createEvent(owner.token, org.id);
  const r = await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.event.status, 'cancelled');
});

test('C-226: cancel is owner-only (staff 403, outsider 404)', async () => {
  const { owner, staff, outsider, org } = await getShared();
  const { event } = await createEvent(owner.token, org.id);
  assertError(
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: staff.token }),
    403,
    'forbidden',
  );
  assertError(
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: outsider.token }),
    404,
    'not_found',
  );
});

test('C-227: POST ticket-types returns 201 {ticket_type}', async () => {
  const { owner, org } = await getShared();
  const { event } = await createEvent(owner.token, org.id);
  const { res, ticket_type } = await createTicketType(owner.token, org.id, event.id);
  assert.equal(res.status, 201);
  assert.ok(ticket_type.id);
});

test('C-228: POST ticket-types accepts name, price_cents, quantity, max_per_order, sales_start, sales_end', async () => {
  const { owner, org } = await getShared();
  const { event } = await createEvent(owner.token, org.id);
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, {
    name: 'Early Bird',
    price_cents: 1200,
    quantity: 25,
    max_per_order: 3,
    sales_start: '2026-01-01T00:00:00Z',
    sales_end: '2028-01-01T00:00:00Z',
  });
  assert.equal(ticket_type.name, 'Early Bird');
  assert.equal(ticket_type.price_cents, 1200);
  assert.equal(ticket_type.quantity, 25);
  assert.equal(ticket_type.max_per_order, 3);
});

test('C-229: POST ticket-types allows owner and staff only', async () => {
  const { owner, staff, outsider, org } = await getShared();
  const { event } = await createEvent(owner.token, org.id);
  assert.equal((await createTicketType(staff.token, org.id, event.id)).res.status, 201);
  assertError(
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/ticket-types`, {
      token: outsider.token,
      body: { name: 'Bad', price_cents: 100, quantity: 5 },
    }),
    404,
    'not_found',
  );
});

test('C-230: PATCH ticket-types returns 200 {ticket_type}', async () => {
  const { owner, org } = await getShared();
  const { event } = await createEvent(owner.token, org.id);
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, { price_cents: 1000, quantity: 10 });
  const r = await api('PATCH', `/api/orgs/${org.id}/events/${event.id}/ticket-types/${ticket_type.id}`, {
    token: owner.token,
    body: { price_cents: 2000 },
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.ticket_type.price_cents, 2000);
});

test('C-231: PATCH ticket-types accepts any create field', async () => {
  const { owner, org } = await getShared();
  const { event } = await createEvent(owner.token, org.id);
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id);
  const r = await api('PATCH', `/api/orgs/${org.id}/events/${event.id}/ticket-types/${ticket_type.id}`, {
    token: owner.token,
    body: {
      name: 'Renamed',
      price_cents: 3300,
      quantity: 55,
      max_per_order: 6,
      sales_start: '2026-02-01T00:00:00Z',
      sales_end: '2028-02-01T00:00:00Z',
    },
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.ticket_type.name, 'Renamed');
  assert.equal(r.json.ticket_type.price_cents, 3300);
  assert.equal(r.json.ticket_type.quantity, 55);
  assert.equal(r.json.ticket_type.max_per_order, 6);
});

test('C-232: PATCH ticket-types allows owner and staff only', async () => {
  const { owner, staff, outsider, org } = await getShared();
  const { event } = await createEvent(owner.token, org.id);
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id);
  const rStaff = await api('PATCH', `/api/orgs/${org.id}/events/${event.id}/ticket-types/${ticket_type.id}`, {
    token: staff.token,
    body: { name: 'StaffTT' },
  });
  assert.equal(rStaff.status, 200);
  const rOut = await api('PATCH', `/api/orgs/${org.id}/events/${event.id}/ticket-types/${ticket_type.id}`, {
    token: outsider.token,
    body: { name: 'OutTT' },
  });
  assertError(rOut, 404, 'not_found');
});

test('C-233: GET /api/events returns 200 paginated list', async () => {
  const r = await api('GET', '/api/events');
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.json.items));
  assert.ok('next_cursor' in r.json);
});

test('C-234: GET /api/events includes published events only (excludes draft and cancelled)', async () => {
  const owner = await registerUser();
  const { org } = await createOrg(owner.token);
  const { event: eDraft } = await createEvent(owner.token, org.id);
  const { event: ePub } = await createEvent(owner.token, org.id);
  await createTicketType(owner.token, org.id, ePub.id);
  await publishEvent(owner.token, org.id, ePub.id);
  const { event: eCan } = await createEvent(owner.token, org.id);
  await createTicketType(owner.token, org.id, eCan.id);
  await publishEvent(owner.token, org.id, eCan.id);
  await api('POST', `/api/orgs/${org.id}/events/${eCan.id}/cancel`, { token: owner.token });

  const r = await api('GET', `/api/events?org=${org.slug}`);
  assert.equal(r.status, 200);
  const ids = r.json.items.map((e) => e.id);
  assert.deepEqual(ids, [ePub.id]);
  assert.ok(!ids.includes(eDraft.id));
  assert.ok(!ids.includes(eCan.id));
});

test('C-235: GET /api/events requires no auth', async () => {
  const r = await api('GET', '/api/events');
  assert.equal(r.status, 200);
});

test('C-236: GET /api/events?org={slug} filters to one org', async () => {
  const u = await registerUser();
  const { org: o1 } = await createOrg(u.token);
  const { org: o2 } = await createOrg(u.token);
  const { event: e1 } = await setupPublishedEvent({ owner: u, org: o1 });
  const { event: e2 } = await setupPublishedEvent({ owner: u, org: o2 });
  const r = await api('GET', `/api/events?org=${o1.slug}`);
  assert.equal(r.status, 200);
  const ids = r.json.items.map((e) => e.id);
  assert.deepEqual(ids, [e1.id]);
  assert.ok(!ids.includes(e2.id));
});

test('C-237: GET /api/events?org={unknown} returns 200 empty list', async () => {
  const r = await api('GET', `/api/events?org=${uniqueSlug('noexist')}`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.items, []);
  assert.equal(r.json.next_cursor, null);
});

test('C-238: GET /api/events/{eventId} returns 200 {event, ticket_types}', async () => {
  const { event, ticket_type } = await setupPublishedEvent();
  const r = await api('GET', `/api/events/${event.id}`);
  assert.equal(r.status, 200);
  assert.equal(r.json.event.id, event.id);
  assert.equal(r.json.ticket_types.length, 1);
  assert.equal(r.json.ticket_types[0].id, ticket_type.id);
});

test('C-239: GET /api/events/{eventId} requires no auth', async () => {
  const { event } = await setupPublishedEvent();
  const r = await api('GET', `/api/events/${event.id}`);
  assert.equal(r.status, 200);
});

test('C-240: GET /api/events/{eventId} serves published events only', async () => {
  const { owner, org } = await getShared();
  const { event: draft } = await createEvent(owner.token, org.id);
  assertError(await api('GET', `/api/events/${draft.id}`), 404, 'not_found');
});

// Timezones (C-241 .. C-249, C-566)
test('C-241: accepts valid IANA timezones such as America/Toronto and Asia/Tokyo', async () => {
  const { owner, org } = await getShared();
  const { event: e1 } = await createEvent(owner.token, org.id, {
    timezone: 'America/Toronto',
    starts_at_local: '2027-03-14T10:00',
    ends_at_local: '2027-03-14T12:00',
  });
  // 2027-03-14 10:00 EDT = 14:00Z
  assert.equal(Date.parse(e1.starts_at), Date.parse('2027-03-14T14:00:00Z'));

  const { event: e2 } = await createEvent(owner.token, org.id, {
    timezone: 'Asia/Tokyo',
    starts_at_local: '2027-06-01T19:00',
    ends_at_local: '2027-06-01T21:00',
  });
  assert.equal(Date.parse(e2.starts_at), Date.parse('2027-06-01T10:00:00Z'));
});

test('C-242: unknown IANA timezone returns 400 validation_error', async () => {
  const { owner, org } = await getShared();
  for (const tz of ['Mars/Olympus', 'EST+5', 'Not/AZone', '']) {
    const r = await api('POST', `/api/orgs/${org.id}/events`, {
      token: owner.token,
      body: {
        title: 'Bad TZ',
        description: 'x',
        timezone: tz,
        starts_at_local: '2028-06-01T10:00',
        ends_at_local: '2028-06-01T12:00',
      },
    });
    assertError(r, 400, 'validation_error');
  }
});

test('C-243: starts_at_local and ends_at_local must be wall-clock times without offset', async () => {
  const { owner, org } = await getShared();
  for (const bad of ['2028-06-01T10:00:00Z', '2028-06-01T10:00-04:00', '2028-06-01', 'not-a-date']) {
    const r = await api('POST', `/api/orgs/${org.id}/events`, {
      token: owner.token,
      body: {
        title: 'Bad local',
        description: 'x',
        timezone: 'America/Toronto',
        starts_at_local: bad,
        ends_at_local: '2028-06-01T12:00',
      },
    });
    assertError(r, 400, 'validation_error');
  }
});

test('C-244: event responses include starts_at_local and ends_at_local', async () => {
  const { owner, org } = await getShared();
  const { event } = await createEvent(owner.token, org.id, {
    timezone: 'America/Toronto',
    starts_at_local: '2027-03-14T10:00',
    ends_at_local: '2027-03-14T12:00',
  });
  assert.ok(String(event.starts_at_local).startsWith('2027-03-14T10:00'));
  assert.ok(String(event.ends_at_local).startsWith('2027-03-14T12:00'));
  assert.ok(!String(event.starts_at_local).endsWith('Z'));
});

test('C-245: event responses include starts_at and ends_at in UTC ISO Z', async () => {
  const { owner, org } = await getShared();
  const { event } = await createEvent(owner.token, org.id, {
    timezone: 'America/Toronto',
    starts_at_local: '2027-03-14T10:00',
    ends_at_local: '2027-03-14T12:00',
  });
  assertIsoUtcZ(event.starts_at, 'starts_at');
  assertIsoUtcZ(event.ends_at, 'ends_at');
  assert.equal(Date.parse(event.starts_at), Date.parse('2027-03-14T14:00:00Z'));
  assert.equal(Date.parse(event.ends_at), Date.parse('2027-03-14T16:00:00Z'));
});

test('C-246: nonexistent local time in DST spring-forward gap returns 400 invalid_local_time', async () => {
  const { owner, org } = await getShared();
  // Europe/London 2027-03-28 springs from 01:00 to 02:00
  const r = await api('POST', `/api/orgs/${org.id}/events`, {
    token: owner.token,
    body: {
      title: 'UK DST Gap',
      description: 'x',
      timezone: 'Europe/London',
      starts_at_local: '2027-03-28T00:30',
      ends_at_local: '2027-03-28T01:30',
    },
  });
  assertError(r, 400, 'invalid_local_time');
});

test('C-247: 2027-03-14T02:30 in America/Toronto returns 400 invalid_local_time', async () => {
  const { owner, org } = await getShared();
  const r = await api('POST', `/api/orgs/${org.id}/events`, {
    token: owner.token,
    body: {
      title: 'Toronto DST Gap',
      description: 'x',
      timezone: 'America/Toronto',
      starts_at_local: '2027-03-14T02:30',
      ends_at_local: '2027-03-14T04:00',
    },
  });
  assertError(r, 400, 'invalid_local_time');
});

test('C-248: ambiguous DST fall-back local time resolves to the earlier occurrence', async () => {
  const { owner, org } = await getShared();
  // 2027-11-07T01:30 in America/Toronto occurs at 05:30Z (EDT, UTC-4) and 06:30Z (EST, UTC-5) -> must be 05:30Z
  const { event } = await createEvent(owner.token, org.id, {
    timezone: 'America/Toronto',
    starts_at_local: '2027-11-07T01:30',
    ends_at_local: '2027-11-07T03:00',
  });
  assertIsoUtcZ(event.starts_at, 'starts_at');
  assert.equal(Date.parse(event.starts_at), Date.parse('2027-11-07T05:30:00Z'));
  assert.equal(Date.parse(event.ends_at), Date.parse('2027-11-07T08:00:00Z'));
});

test('C-249: ends_at equal to or before starts_at returns 400 validation_error', async () => {
  const { owner, org } = await getShared();
  const rEqual = await api('POST', `/api/orgs/${org.id}/events`, {
    token: owner.token,
    body: {
      title: 'Equal',
      description: 'x',
      timezone: 'UTC',
      starts_at_local: '2028-06-01T10:00',
      ends_at_local: '2028-06-01T10:00',
    },
  });
  assertError(rEqual, 400, 'validation_error');
  const rBefore = await api('POST', `/api/orgs/${org.id}/events`, {
    token: owner.token,
    body: {
      title: 'Before',
      description: 'x',
      timezone: 'UTC',
      starts_at_local: '2028-06-01T12:00',
      ends_at_local: '2028-06-01T10:00',
    },
  });
  assertError(rBefore, 400, 'validation_error');
});

test('C-566: PATCH event that makes ends_at not after starts_at returns 400 validation_error', async () => {
  const { owner, org } = await getShared();
  const { event } = await createEvent(owner.token, org.id, {
    timezone: 'UTC',
    starts_at_local: '2028-06-01T10:00',
    ends_at_local: '2028-06-01T12:00',
  });
  const r1 = await api('PATCH', `/api/orgs/${org.id}/events/${event.id}`, {
    token: owner.token,
    body: { starts_at_local: '2028-06-01T12:00' },
  });
  assertError(r1, 400, 'validation_error');
  const r2 = await api('PATCH', `/api/orgs/${org.id}/events/${event.id}`, {
    token: owner.token,
    body: { ends_at_local: '2028-06-01T09:00' },
  });
  assertError(r2, 400, 'validation_error');
});

// Event & Ticket Type Rules (C-250 .. C-285, C-565, C-567, C-568)
test('C-250: PATCH event changes only fields sent', async () => {
  const { owner, org } = await getShared();
  const { event } = await createEvent(owner.token, org.id, {
    title: 'Orig Title',
    description: 'Orig Desc',
    timezone: 'America/Toronto',
  });
  const r = await api('PATCH', `/api/orgs/${org.id}/events/${event.id}`, {
    token: owner.token,
    body: { title: 'New Title' },
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.event.title, 'New Title');
  assert.equal(r.json.event.description, 'Orig Desc');
  assert.equal(r.json.event.timezone, 'America/Toronto');
});

test('C-251: PATCH ticket type changes only fields sent', async () => {
  const { owner, org } = await getShared();
  const { event } = await createEvent(owner.token, org.id);
  const { ticket_type: tt } = await createTicketType(owner.token, org.id, event.id, {
    name: 'Orig TT',
    price_cents: 1500,
    quantity: 30,
    max_per_order: 5,
  });
  const r = await api('PATCH', `/api/orgs/${org.id}/events/${event.id}/ticket-types/${tt.id}`, {
    token: owner.token,
    body: { name: 'Patched TT' },
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.ticket_type.name, 'Patched TT');
  assert.equal(r.json.ticket_type.price_cents, 1500);
  assert.equal(r.json.ticket_type.quantity, 30);
  assert.equal(r.json.ticket_type.max_per_order, 5);
});

test('C-252: publishing event without ticket types returns 409 no_ticket_types', async () => {
  const { owner, org } = await getShared();
  const { event } = await createEvent(owner.token, org.id);
  const r = await api('POST', `/api/orgs/${org.id}/events/${event.id}/publish`, { token: owner.token });
  assertError(r, 409, 'no_ticket_types');
});

test('C-253: publishing an already published event returns 200', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const r = await api('POST', `/api/orgs/${org.id}/events/${event.id}/publish`, { token: owner.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.event.status, 'published');
});

test('C-254: publishing an already published event changes nothing', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const r = await api('POST', `/api/orgs/${org.id}/events/${event.id}/publish`, { token: owner.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.event.id, event.id);
  assert.equal(r.json.event.title, event.title);
  assert.equal(r.json.event.status, 'published');
});

test('C-255: editing a cancelled event returns 409 event_cancelled', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
  const r = await api('PATCH', `/api/orgs/${org.id}/events/${event.id}`, {
    token: owner.token,
    body: { title: 'Edit After Cancel' },
  });
  assertError(r, 409, 'event_cancelled');
});

test('C-256: publishing a cancelled event returns 409 event_cancelled', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
  const r = await api('POST', `/api/orgs/${org.id}/events/${event.id}/publish`, { token: owner.token });
  assertError(r, 409, 'event_cancelled');
});

test('C-257: cancelling an already cancelled event returns 409 event_cancelled', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  assert.equal((await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token })).status, 200);
  const r = await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
  assertError(r, 409, 'event_cancelled');
});

test('C-258: adding a ticket type to a cancelled event returns 409 event_cancelled', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
  const r = await api('POST', `/api/orgs/${org.id}/events/${event.id}/ticket-types`, {
    token: owner.token,
    body: { name: 'Late', price_cents: 100, quantity: 10 },
  });
  assertError(r, 409, 'event_cancelled');
});

test('C-259: editing a ticket type on a cancelled event returns 409 event_cancelled', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent();
  await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
  const r = await api('PATCH', `/api/orgs/${org.id}/events/${event.id}/ticket-types/${ticket_type.id}`, {
    token: owner.token,
    body: { price_cents: 999 },
  });
  assertError(r, 409, 'event_cancelled');
});

test('C-260: draft event returns 404 on public event detail route', async () => {
  const { owner, org } = await getShared();
  const { event } = await createEvent(owner.token, org.id);
  assertError(await api('GET', `/api/events/${event.id}`), 404, 'not_found');
});

test('C-261: cancelled event returns 404 on public event detail route', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
  assertError(await api('GET', `/api/events/${event.id}`), 404, 'not_found');
});

test('C-262: price_cents must be an integer (floats and strings rejected with 400)', async () => {
  const { owner, org } = await getShared();
  const { event } = await createEvent(owner.token, org.id);
  for (const bad of [12.5, '100', null, true]) {
    const r = await api('POST', `/api/orgs/${org.id}/events/${event.id}/ticket-types`, {
      token: owner.token,
      body: { name: 'Bad', price_cents: bad, quantity: 10 },
    });
    assertError(r, 400, 'validation_error');
  }
});

test('C-263: price_cents range is 0 to 100,000,000', async () => {
  const { owner, org } = await getShared();
  const { event } = await createEvent(owner.token, org.id);
  assertError(
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/ticket-types`, {
      token: owner.token,
      body: { name: 'Neg', price_cents: -1, quantity: 10 },
    }),
    400,
    'validation_error',
  );
  assertError(
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/ticket-types`, {
      token: owner.token,
      body: { name: 'Over', price_cents: 100_000_001, quantity: 10 },
    }),
    400,
    'validation_error',
  );
  assert.equal((await createTicketType(owner.token, org.id, event.id, { price_cents: 0 })).res.status, 201);
  assert.equal((await createTicketType(owner.token, org.id, event.id, { price_cents: 100_000_000 })).res.status, 201);
});

test('C-264: quantity range is 1 to 1,000,000', async () => {
  const { owner, org } = await getShared();
  const { event } = await createEvent(owner.token, org.id);
  for (const bad of [0, -5, 1_000_001, 1.5]) {
    const r = await api('POST', `/api/orgs/${org.id}/events/${event.id}/ticket-types`, {
      token: owner.token,
      body: { name: 'BadQ', price_cents: 100, quantity: bad },
    });
    assertError(r, 400, 'validation_error');
  }
  assert.equal((await createTicketType(owner.token, org.id, event.id, { quantity: 1 })).res.status, 201);
  assert.equal((await createTicketType(owner.token, org.id, event.id, { quantity: 1_000_000 })).res.status, 201);
});

test('C-265: max_per_order range is 1 to 1,000', async () => {
  const { owner, org } = await getShared();
  const { event } = await createEvent(owner.token, org.id);
  for (const bad of [0, -1, 1001, 2.5]) {
    const r = await api('POST', `/api/orgs/${org.id}/events/${event.id}/ticket-types`, {
      token: owner.token,
      body: { name: 'BadM', price_cents: 100, quantity: 10, max_per_order: bad },
    });
    assertError(r, 400, 'validation_error');
  }
  assert.equal((await createTicketType(owner.token, org.id, event.id, { max_per_order: 1 })).res.status, 201);
  assert.equal((await createTicketType(owner.token, org.id, event.id, { max_per_order: 1000 })).res.status, 201);
});

test('C-266: max_per_order defaults to 10 when omitted', async () => {
  const { owner, org } = await getShared();
  const { event } = await createEvent(owner.token, org.id);
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, { quantity: 50 });
  assert.equal(ticket_type.max_per_order, 10);
});

test('C-267: sales_start and sales_end are UTC timestamps', async () => {
  const { owner, org } = await getShared();
  const { event } = await createEvent(owner.token, org.id);
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, {
    sales_start: '2026-01-01T00:00:00Z',
    sales_end: '2028-01-01T00:00:00Z',
  });
  assertIsoUtcZ(ticket_type.sales_start, 'sales_start');
  assertIsoUtcZ(ticket_type.sales_end, 'sales_end');
});

test('C-268: both sales_start and sales_end can be omitted', async () => {
  const { owner, org } = await getShared();
  const { event } = await createEvent(owner.token, org.id);
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id);
  assert.equal(ticket_type.sales_start ?? null, null);
  assert.equal(ticket_type.sales_end ?? null, null);
});

test('C-567: sales_start can be omitted while sales_end is provided', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({
    ticketType: { sales_end: '2028-06-01T00:00:00Z' },
  });
  assert.equal(ticket_type.sales_start ?? null, null);
  assertIsoUtcZ(ticket_type.sales_end, 'sales_end');
  const buy = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  assert.equal(buy.res.status, 201);
});

test('C-568: sales_end can be omitted while sales_start is provided', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({
    ticketType: { sales_start: '2026-01-01T00:00:00Z' },
  });
  assertIsoUtcZ(ticket_type.sales_start, 'sales_start');
  assert.equal(ticket_type.sales_end ?? null, null);
  const buy = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  assert.equal(buy.res.status, 201);
});

test('C-269: without sales_end, sales stay open until the event starts', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({
    event: { timezone: 'UTC', starts_at_local: '2028-06-15T18:00', ends_at_local: '2028-06-15T20:00' },
  });
  const buy = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  assert.equal(buy.res.status, 201);
});

test('C-270: sales always close when the event starts, even if sales_end is later', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({
    event: { timezone: 'UTC', starts_at_local: '2025-01-01T10:00', ends_at_local: '2025-01-01T12:00' },
    ticketType: { sales_end: '2029-01-01T00:00:00Z' },
  });
  const buy = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  assertError(buy.res, 409, 'sales_closed');
});

test('C-271: ticket type responses include remaining field', async () => {
  const { event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 15 } });
  assert.equal(ticket_type.remaining, 15);
  const pub = await api('GET', `/api/events/${event.id}`);
  assert.equal(pub.json.ticket_types[0].remaining, 15);
});

test('C-272: remaining subtracts sold tickets', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 10 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 3 }]);
  await payOrder(owner.token, order.id, VALID_CARD);
  const pub = await api('GET', `/api/events/${event.id}`);
  assert.equal(pub.json.ticket_types[0].remaining, 7);
});

test('C-273: remaining subtracts tickets held by pending orders', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 10 } });
  const r = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 4 }]);
  assert.equal(r.res.status, 201);
  const pub = await api('GET', `/api/events/${event.id}`);
  assert.equal(pub.json.ticket_types[0].remaining, 6);
});

test('C-274: lowering quantity below sold returns 409 quantity_below_sold', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 10 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 4 }]);
  await payOrder(owner.token, order.id, VALID_CARD);
  // Lowering to 4 (equal to sold) succeeds
  const ok = await api('PATCH', `/api/orgs/${org.id}/events/${event.id}/ticket-types/${ticket_type.id}`, {
    token: owner.token,
    body: { quantity: 4 },
  });
  assert.equal(ok.status, 200);
  // Lowering to 3 (below sold) fails
  const fail = await api('PATCH', `/api/orgs/${org.id}/events/${event.id}/ticket-types/${ticket_type.id}`, {
    token: owner.token,
    body: { quantity: 3 },
  });
  assertError(fail, 409, 'quantity_below_sold');
});

test('C-565: lowering quantity below sold plus held by pending orders returns 409 quantity_below_sold', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 10 } });
  // 2 paid + 3 pending = 5 committed
  const { order: o1 } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
  await payOrder(owner.token, o1.id, VALID_CARD);
  const o2 = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 3 }]);
  assert.equal(o2.res.status, 201);

  const fail = await api('PATCH', `/api/orgs/${org.id}/events/${event.id}/ticket-types/${ticket_type.id}`, {
    token: owner.token,
    body: { quantity: 4 },
  });
  assertError(fail, 409, 'quantity_below_sold');
  const ok = await api('PATCH', `/api/orgs/${org.id}/events/${event.id}/ticket-types/${ticket_type.id}`, {
    token: owner.token,
    body: { quantity: 5 },
  });
  assert.equal(ok.status, 200);
});

// Event Cancellation Cascade (C-275 .. C-285; webhooks C-279 & C-282 in 16-webhooks-delivery.test.mjs)
test('C-275: cancelling an event voids all valid tickets', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 5, price_cents: 1000 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
  await payOrder(owner.token, order.id, VALID_CARD);
  await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
  const ordAfter = await api('GET', `/api/orders/${order.id}`, { token: owner.token });
  assert.equal(ordAfter.status, 200);
  for (const t of ordAfter.json.tickets) {
    assert.equal(t.status, 'void');
  }
});

test('C-276: cancelling an event voids already checked-in tickets too', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 5, price_cents: 1200 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
  // Check in one of the two tickets
  const ci = await api('POST', `/api/orgs/${org.id}/events/${event.id}/check-in`, {
    token: owner.token,
    body: { code: tickets[0].code },
  });
  assert.equal(ci.status, 200);
  const cancel = await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
  assert.equal(cancel.status, 200);
  const ordAfter = await api('GET', `/api/orders/${order.id}`, { token: owner.token });
  assert.equal(ordAfter.json.order.status, 'refunded');
  for (const t of ordAfter.json.tickets) {
    assert.equal(t.status, 'void');
  }
});

test('C-277: cancelling an event refunds every paid ticket (including checked-in) and marks orders refunded', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 5, price_cents: 2000 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
  await api('POST', `/api/orgs/${org.id}/events/${event.id}/check-in`, {
    token: owner.token,
    body: { code: tickets[0].code },
  });
  await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
  const ordAfter = await api('GET', `/api/orders/${order.id}`, { token: owner.token });
  assert.equal(ordAfter.json.order.status, 'refunded');
  const led = await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token });
  assert.equal(led.json.summary.gross_cents, 4000);
  assert.equal(led.json.summary.refunded_cents, 4000);
  assert.equal(led.json.summary.net_cents, 0);
});

test('C-278: cancelling an event writes refund ledger entries for paid orders (one per affected paid order)', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 10, price_cents: 1500 } });
  const { order: o1 } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
  await payOrder(owner.token, o1.id, VALID_CARD);
  const { order: o2 } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  await payOrder(owner.token, o2.id, VALID_CARD);

  await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
  const led = await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token });
  assert.equal(led.status, 200);
  const refunds = led.json.items.filter((x) => x.type === 'refund');
  assert.equal(refunds.length, 2, 'expected one refund ledger entry per affected paid order');
  assert.equal(led.json.summary.gross_cents, 4500);
  assert.equal(led.json.summary.refunded_cents, 4500);
  assert.equal(led.json.summary.net_cents, 0);
});

test('C-280: cancelling an event cancels all pending orders', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 5, price_cents: 1000 } });
  const { order: pending } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
  assert.equal(pending.status, 'pending');
  await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
  const after = await api('GET', `/api/orders/${pending.id}`, { token: owner.token });
  assert.equal(after.json.order.status, 'cancelled');
});

test('C-281: cancelling an event clears the waitlist without promoting anyone', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 1, price_cents: 1000 } });
  const w = await registerUser();
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  await payOrder(owner.token, order.id, VALID_CARD);
  const j = await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: w.token });
  assert.equal(j.status, 201);

  await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
  // Waitlist cleared (404 on waitlist/me) AND waitlister did NOT receive a promoted order
  assertError(
    await api('GET', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist/me`, { token: w.token }),
    404,
    'not_found',
  );
  const wOrders = await api('GET', '/api/me/orders', { token: w.token });
  assert.equal(wOrders.json.items.length, 0);
});

test('C-283: draft events can be cancelled', async () => {
  const { owner, org } = await getShared();
  const { event } = await createEvent(owner.token, org.id);
  assert.equal(event.status, 'draft');
  const r = await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.event.status, 'cancelled');
});

test('C-284: events that have already started can be cancelled', async () => {
  const { owner, org, event } = await setupPublishedEvent({
    event: { timezone: 'UTC', starts_at_local: '2025-01-01T10:00', ends_at_local: '2025-01-01T12:00' },
  });
  const r = await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.event.status, 'cancelled');
});

test('C-285: cancelling an event is permanent (cannot re-publish or edit)', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
  assertError(await api('POST', `/api/orgs/${org.id}/events/${event.id}/publish`, { token: owner.token }), 409, 'event_cancelled');
  assertError(
    await api('PATCH', `/api/orgs/${org.id}/events/${event.id}`, { token: owner.token, body: { title: 'Revive' } }),
    409,
    'event_cancelled',
  );
});
