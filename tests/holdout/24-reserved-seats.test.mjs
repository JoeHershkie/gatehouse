import test from 'node:test';
import assert from 'node:assert/strict';
import {
  api,
  assertError,
  CAN_RUN_EXPIRY,
  createOrder,
  createTicketType,
  ENV,
  getSeatMap,
  makeFormFile,
  parseCsv,
  payOrder,
  registerUser,
  setupPublishedEvent,
  sleep,
  transferTicket,
  uniqueKey,
  VALID_CARD,
} from './lib/client.mjs';

// ============================================================================
// Seated Ticket Types (C-782 .. C-795)
// ============================================================================

test('C-782: ticket type can be created with seats instead of quantity', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const { res, ticket_type } = await createTicketType(owner.token, org.id, event.id, {
    name: 'Orchestra',
    price_cents: 5000,
    seats: ['A1', 'A2', 'BAL-3'],
  });
  assert.equal(res.status, 201);
  assert.equal(ticket_type.seated, true);
  assert.equal(ticket_type.quantity, 3);
  assert.equal(ticket_type.remaining, 3);
});

test('C-783: seated ticket type requires 1 to 5,000 labels (empty or 5,001 returns 400; 1 and 5,000 succeed)', async () => {
  const { owner, org, event } = await setupPublishedEvent();

  // Empty -> 400
  assertError(
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/ticket-types`, {
      token: owner.token,
      body: { name: 'EmptySeats', price_cents: 1000, seats: [] },
    }),
    400,
    'validation_error',
  );

  // 5,001 seats -> 400
  const tooMany = Array.from({ length: 5001 }, (_, i) => `S${i + 1}`);
  assertError(
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/ticket-types`, {
      token: owner.token,
      body: { name: 'TooMany', price_cents: 1000, seats: tooMany },
    }),
    400,
    'validation_error',
  );

  // 1 seat -> 201
  const { ticket_type: one } = await createTicketType(owner.token, org.id, event.id, {
    name: 'SingleSeat',
    seats: ['X1'],
  });
  assert.equal(one.quantity, 1);

  // 5,000 seats -> 201
  const maxSeats = Array.from({ length: 5000 }, (_, i) => `M${i + 1}`);
  const { ticket_type: maxTt } = await createTicketType(owner.token, org.id, event.id, {
    name: 'FullHall',
    seats: maxSeats,
  });
  assert.equal(maxTt.quantity, 5000);
  assert.equal(maxTt.remaining, 5000);
});

test('C-784: seated ticket type quantity equals the number of seats', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const seats = ['R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7'];
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, { seats });
  assert.equal(ticket_type.quantity, 7);
});

test('C-785: seat labels must be 1 to 10 characters (0 and 11 return 400; 1 and 10 succeed)', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  for (const bad of ['', 'A1234567890']) {
    assertError(
      await api('POST', `/api/orgs/${org.id}/events/${event.id}/ticket-types`, {
        token: owner.token,
        body: { name: 'BadLen', price_cents: 1000, seats: [bad] },
      }),
      400,
      'validation_error',
    );
  }
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, {
    seats: ['A', 'BAL-123456'],
  });
  assert.equal(ticket_type.quantity, 2);
});

test('C-786: seat labels allow only letters, digits, and hyphens (other chars return 400)', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  for (const bad of ['A 1', 'A_1', 'A.1', 'A/1', 'A!1', 'A@1']) {
    assertError(
      await api('POST', `/api/orgs/${org.id}/events/${event.id}/ticket-types`, {
        token: owner.token,
        body: { name: 'BadChar', price_cents: 1000, seats: [bad] },
      }),
      400,
      'validation_error',
    );
  }
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, {
    seats: ['A-1', 'bal-99'],
  });
  assert.equal(ticket_type.seated, true);
  assert.equal(ticket_type.quantity, 2);
});

test('C-787: duplicate seat labels (ignoring case) on create return 400', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  assertError(
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/ticket-types`, {
      token: owner.token,
      body: { name: 'DupExact', price_cents: 1000, seats: ['A1', 'A1'] },
    }),
    400,
    'validation_error',
  );
  assertError(
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/ticket-types`, {
      token: owner.token,
      body: { name: 'DupCase', price_cents: 1000, seats: ['Bal-1', 'bal-1'] },
    }),
    400,
    'validation_error',
  );
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, {
    seats: ['A1', 'A2'],
  });
  assert.equal(ticket_type.seated, true);
});

test('C-788: orders match seat labels ignoring case', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, {
    price_cents: 1000,
    seats: ['Bal-1', 'Bal-2'],
  });
  const buyer = await registerUser();
  const { res, order } = await createOrder(buyer.token, event.id, [
    { ticket_type_id: ticket_type.id, seats: ['bAl-1'] },
  ]);
  assert.equal(res.status, 201);
  assert.equal(order.total_cents, 1000);
});

test('C-789: responses return seat labels in the exact casing as created', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, {
    price_cents: 1000,
    seats: ['Bal-1a', 'Orch-9B'],
  });
  const buyer = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [
    { ticket_type_id: ticket_type.id, seats: ['bal-1a'] },
  ]);
  assert.deepEqual(order.items[0].seats, ['Bal-1a']);

  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);
  assert.equal(tickets[0].seat, 'Bal-1a');

  const sm = await getSeatMap(event.id, ticket_type.id);
  assert.deepEqual(
    sm.json.items.map((s) => s.label),
    ['Bal-1a', 'Orch-9B'],
  );
});

test('C-790: creating a ticket type with both seats and quantity returns 400', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  assertError(
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/ticket-types`, {
      token: owner.token,
      body: { name: 'Both', price_cents: 1000, quantity: 2, seats: ['A1', 'A2'] },
    }),
    400,
    'validation_error',
  );
});

test('C-791: creating a ticket type with neither seats nor quantity returns 400', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  assertError(
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/ticket-types`, {
      token: owner.token,
      body: { name: 'Neither', price_cents: 1000 },
    }),
    400,
    'validation_error',
  );
});

test('C-792: PATCH seats on a seated ticket type returns 400', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, { seats: ['A1', 'A2'] });
  assertError(
    await api('PATCH', `/api/orgs/${org.id}/events/${event.id}/ticket-types/${ticket_type.id}`, {
      token: owner.token,
      body: { seats: ['A1', 'A2', 'A3'] },
    }),
    400,
    'validation_error',
  );
  // Even unchanged seats returns 400
  assertError(
    await api('PATCH', `/api/orgs/${org.id}/events/${event.id}/ticket-types/${ticket_type.id}`, {
      token: owner.token,
      body: { seats: ['A1', 'A2'] },
    }),
    400,
    'validation_error',
  );
});

test('C-793: PATCH quantity on a seated ticket type returns 400 (even if unchanged)', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, { seats: ['A1', 'A2'] });
  for (const qty of [2, 5]) {
    assertError(
      await api('PATCH', `/api/orgs/${org.id}/events/${event.id}/ticket-types/${ticket_type.id}`, {
        token: owner.token,
        body: { quantity: qty },
      }),
      400,
      'validation_error',
    );
  }
  // Other fields like name, price_cents, fee_cents still PATCH cleanly
  const ok = await api('PATCH', `/api/orgs/${org.id}/events/${event.id}/ticket-types/${ticket_type.id}`, {
    token: owner.token,
    body: { name: 'Renamed Seated', price_cents: 3000, fee_cents: 200 },
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.ticket_type.name, 'Renamed Seated');
});

test('C-794: ticket type responses include seated: true for seated types and seated: false for unseated types', async () => {
  const { owner, org, event, ticket_type: unseated } = await setupPublishedEvent();
  const { ticket_type: seated } = await createTicketType(owner.token, org.id, event.id, { seats: ['S1'] });
  assert.equal(unseated.seated, false);
  assert.equal(seated.seated, true);

  const pub = await api('GET', `/api/events/${event.id}`);
  const pUn = pub.json.ticket_types.find((t) => t.id === unseated.id);
  const pSe = pub.json.ticket_types.find((t) => t.id === seated.id);
  assert.equal(pUn.seated, false);
  assert.equal(pSe.seated, true);
});

test('C-795: for seated ticket types, remaining equals the number of available seats', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, {
    price_cents: 1000,
    seats: ['A1', 'A2', 'A3'],
  });
  const buyer = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [
    { ticket_type_id: ticket_type.id, seats: ['A1', 'A2'] },
  ]);

  let pub = await api('GET', `/api/events/${event.id}`);
  assert.equal(pub.json.ticket_types.find((t) => t.id === ticket_type.id).remaining, 1);

  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);
  pub = await api('GET', `/api/events/${event.id}`);
  assert.equal(pub.json.ticket_types.find((t) => t.id === ticket_type.id).remaining, 1);

  // Refund 1 ticket -> remaining becomes 2
  await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('rem') },
    body: { ticket_ids: [tickets[0].id] },
  });
  pub = await api('GET', `/api/events/${event.id}`);
  assert.equal(pub.json.ticket_types.find((t) => t.id === ticket_type.id).remaining, 2);
});

// ============================================================================
// Seat Map (C-796 .. C-806)
// ============================================================================

test('C-796: GET /api/events/{eventId}/ticket-types/{ttId}/seats returns 200 paginated list of {label, status}', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, {
    seats: ['S1', 'S2', 'S3', 'S4', 'S5'],
  });
  const p1 = await getSeatMap(event.id, ticket_type.id, { query: 'limit=2' });
  assert.equal(p1.status, 200);
  assert.equal(p1.json.items.length, 2);
  assert.ok(p1.json.next_cursor);
  assert.deepEqual(p1.json.items[0], { label: 'S1', status: 'available' });

  const all = [...p1.json.items];
  let cursor = p1.json.next_cursor;
  while (cursor) {
    const p = await getSeatMap(event.id, ticket_type.id, { query: `limit=2&cursor=${encodeURIComponent(cursor)}` });
    assert.equal(p.status, 200);
    all.push(...p.json.items);
    cursor = p.json.next_cursor;
  }
  assert.equal(all.length, 5);
  assert.deepEqual(
    all.map((s) => s.label),
    ['S1', 'S2', 'S3', 'S4', 'S5'],
  );
  // Tampered cursor -> 400
  assertError(await getSeatMap(event.id, ticket_type.id, { query: 'cursor=bad-cursor' }), 400, 'validation_error');
});

test('C-797: seat map returns seats in exact creation order (not alphabetical)', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const order = ['Z9', 'A1', 'M5', 'B2', 'K10'];
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, { seats: order });
  const sm = await getSeatMap(event.id, ticket_type.id);
  assert.equal(sm.status, 200);
  assert.deepEqual(
    sm.json.items.map((s) => s.label),
    order,
  );
});

test('C-798: seat map is public (works with no token and ignores invalid Authorization header)', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, { seats: ['P1', 'P2'] });
  const r1 = await getSeatMap(event.id, ticket_type.id);
  assert.equal(r1.status, 200);
  const r2 = await getSeatMap(event.id, ticket_type.id, { headers: { Authorization: 'Bearer not-a-valid-token' } });
  assert.equal(r2.status, 200);
});

test('C-799: seat map returns 404 for draft/cancelled events, unknown ids, and unseated ticket types', async () => {
  const { owner, org, event: pubEv, ticket_type: unseatedTt } = await setupPublishedEvent();
  // Unseated ticket type -> 404 (D3)
  assertError(await getSeatMap(pubEv.id, unseatedTt.id), 404, 'not_found');

  // Draft event with seated ticket type -> 404
  const draftRes = await api('POST', `/api/orgs/${org.id}/events`, {
    token: owner.token,
    body: {
      title: 'Draft Seated',
      timezone: 'America/Toronto',
      starts_at_local: '2028-06-15T18:00',
      ends_at_local: '2028-06-15T22:00',
    },
  });
  const draftEv = draftRes.json.event;
  const { ticket_type: draftTt } = await createTicketType(owner.token, org.id, draftEv.id, { seats: ['D1'] });
  assertError(await getSeatMap(draftEv.id, draftTt.id), 404, 'not_found');

  // Cancelled event -> 404
  const { owner: o2, org: org2, event: canEv } = await setupPublishedEvent();
  const { ticket_type: canTt } = await createTicketType(o2.token, org2.id, canEv.id, { seats: ['C1'] });
  await api('POST', `/api/orgs/${org2.id}/events/${canEv.id}/cancel`, { token: o2.token });
  assertError(await getSeatMap(canEv.id, canTt.id), 404, 'not_found');

  // Mismatched event/ticketType -> 404
  assertError(await getSeatMap(pubEv.id, draftTt.id), 404, 'not_found');
});

test('C-800: seat map reports status available for unreserved seats', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, { seats: ['AV1'] });
  const sm = await getSeatMap(event.id, ticket_type.id);
  assert.equal(sm.json.items[0].status, 'available');
});

test('C-801: seat map reports status held while seat is in a pending order', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, {
    price_cents: 1000,
    seats: ['H1', 'H2'],
  });
  const buyer = await registerUser();
  const { res } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, seats: ['H1'] }]);
  assert.equal(res.status, 201);

  const sm = await getSeatMap(event.id, ticket_type.id);
  assert.deepEqual(sm.json.items, [
    { label: 'H1', status: 'held' },
    { label: 'H2', status: 'available' },
  ]);
});

test('C-802: seat map reports status sold after payment', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, {
    price_cents: 1000,
    seats: ['SO1', 'SO2'],
  });
  const buyer = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, seats: ['SO1'] }]);
  await payOrder(buyer.token, order.id, VALID_CARD);

  const sm = await getSeatMap(event.id, ticket_type.id);
  assert.deepEqual(sm.json.items, [
    { label: 'SO1', status: 'sold' },
    { label: 'SO2', status: 'available' },
  ]);
});

test('C-803: seat freed by a refund becomes available again (and can be bought again)', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, {
    price_cents: 1000,
    seats: ['RF1'],
  });
  const b1 = await registerUser();
  const { order } = await createOrder(b1.token, event.id, [{ ticket_type_id: ticket_type.id, seats: ['RF1'] }]);
  const { tickets } = await payOrder(b1.token, order.id, VALID_CARD);

  await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('srf') },
    body: { ticket_ids: [tickets[0].id] },
  });

  const sm = await getSeatMap(event.id, ticket_type.id);
  assert.equal(sm.json.items[0].status, 'available');

  // Another buyer can now buy RF1
  const b2 = await registerUser();
  const { res, order: o2 } = await createOrder(b2.token, event.id, [{ ticket_type_id: ticket_type.id, seats: ['RF1'] }]);
  assert.equal(res.status, 201);
  const paid2 = await payOrder(b2.token, o2.id, VALID_CARD);
  assert.equal(paid2.res.status, 200);
  assert.equal(paid2.tickets[0].seat, 'RF1');
});

test('C-804: seat freed by order expiry becomes available again', async (t) => {
  if (!CAN_RUN_EXPIRY) {
    t.skip(`ORDER_HOLD_SECONDS=${ENV.ORDER_HOLD_SECONDS ?? 'unset'} (> 30 or unset); skipping expiry test`);
    return;
  }
  const { owner, org, event } = await setupPublishedEvent();
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, {
    price_cents: 1000,
    seats: ['EX1'],
  });
  const buyer = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, seats: ['EX1'] }]);
  assert.equal((await getSeatMap(event.id, ticket_type.id)).json.items[0].status, 'held');

  await sleep((ENV.ORDER_HOLD_SECONDS + 3) * 1000);
  // Confirm expired
  assert.equal((await api('GET', `/api/orders/${order.id}`, { token: buyer.token })).json.order.status, 'expired');
  assert.equal((await getSeatMap(event.id, ticket_type.id)).json.items[0].status, 'available');
});

test('C-805: seat freed by buyer cancelling pending order becomes available again', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, {
    price_cents: 1000,
    seats: ['CN1'],
  });
  const buyer = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, seats: ['CN1'] }]);
  assert.equal((await getSeatMap(event.id, ticket_type.id)).json.items[0].status, 'held');

  assert.equal((await api('POST', `/api/orders/${order.id}/cancel`, { token: buyer.token })).status, 200);
  assert.equal((await getSeatMap(event.id, ticket_type.id)).json.items[0].status, 'available');
});

test('C-806: waitlist takes a freed seat before it returns to public sale (seat stays held, remaining stays 0)', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, {
    price_cents: 1000,
    seats: ['WL1'],
  });
  const b1 = await registerUser();
  const w1 = await registerUser();
  const late = await registerUser();

  const { order } = await createOrder(b1.token, event.id, [{ ticket_type_id: ticket_type.id, seats: ['WL1'] }]);
  assert.equal(
    (await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: w1.token })).status,
    201,
  );

  // Cancel b1's order -> w1 immediately gets WL1 as held
  assert.equal((await api('POST', `/api/orders/${order.id}/cancel`, { token: b1.token })).status, 200);

  const sm = await getSeatMap(event.id, ticket_type.id);
  assert.equal(sm.json.items[0].status, 'held');

  // Public buyer cannot grab WL1
  const { res: grab } = await createOrder(late.token, event.id, [{ ticket_type_id: ticket_type.id, seats: ['WL1'] }]);
  assertError(grab, 409, 'seat_unavailable');
});

// ============================================================================
// Buying Seats (C-807 .. C-821)
// ============================================================================

test('C-807: order line for a seated ticket type sends seats array instead of quantity', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, {
    price_cents: 1500,
    seats: ['A1', 'A2', 'A3'],
  });
  const buyer = await registerUser();
  const { res, order } = await createOrder(buyer.token, event.id, [
    { ticket_type_id: ticket_type.id, seats: ['A1', 'A3'] },
  ]);
  assert.equal(res.status, 201);
  assert.deepEqual(order.items[0].seats, ['A1', 'A3']);
  assert.equal(order.total_cents, 3000);
});

test('C-808: seated order line quantity equals the number of requested seats', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, {
    price_cents: 1200,
    seats: ['B1', 'B2', 'B3'],
  });
  const buyer = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [
    { ticket_type_id: ticket_type.id, seats: ['B1', 'B2', 'B3'] },
  ]);
  assert.equal(order.items[0].quantity, 3);
  assert.equal(order.total_cents, 3600);
});

test('C-809: sending quantity for a seated ticket type returns 400 validation_error', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, { seats: ['Q1', 'Q2'] });
  const buyer = await registerUser();
  const { res } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  assertError(res, 400, 'validation_error');
});

test('C-810: sending seats for an unseated ticket type returns 400 validation_error', async () => {
  const { event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 10 } });
  const buyer = await registerUser();
  const { res } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, seats: ['A1'] }]);
  assertError(res, 400, 'validation_error');
  const ok = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  assert.equal(ok.res.status, 201);
});

test('C-811: requesting an unknown seat label returns 400 validation_error', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, { seats: ['A1', 'A2'] });
  const buyer = await registerUser();
  const { res } = await createOrder(buyer.token, event.id, [
    { ticket_type_id: ticket_type.id, seats: ['A1', 'NO-SUCH'] },
  ]);
  assertError(res, 400, 'validation_error');
});

test('C-812: requesting the same seat twice in one order (same line or split lines, any case) returns 400 validation_error', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, { seats: ['A1', 'A2'] });
  const buyer = await registerUser();

  // Same line, different case
  assertError(
    (await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, seats: ['A1', 'a1'] }])).res,
    400,
    'validation_error',
  );
  // Split lines, same seat
  assertError(
    (
      await createOrder(buyer.token, event.id, [
        { ticket_type_id: ticket_type.id, seats: ['A1'] },
        { ticket_type_id: ticket_type.id, seats: ['a1'] },
      ])
    ).res,
    400,
    'validation_error',
  );
});

test('C-813: requesting an already held or sold seat returns 409 seat_unavailable', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, {
    price_cents: 1000,
    seats: ['U1', 'U2'],
  });
  const b1 = await registerUser();
  const b2 = await registerUser();
  const { order } = await createOrder(b1.token, event.id, [{ ticket_type_id: ticket_type.id, seats: ['U1'] }]);

  // Held -> 409 seat_unavailable
  assertError(
    (await createOrder(b2.token, event.id, [{ ticket_type_id: ticket_type.id, seats: ['U1'] }])).res,
    409,
    'seat_unavailable',
  );

  // Paid (sold) -> still 409 seat_unavailable
  await payOrder(b1.token, order.id, VALID_CARD);
  assertError(
    (await createOrder(b2.token, event.id, [{ ticket_type_id: ticket_type.id, seats: ['U1'] }])).res,
    409,
    'seat_unavailable',
  );
});

test('C-814: seat_unavailable is all-or-nothing (no other requested seats are held)', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, {
    price_cents: 1000,
    seats: ['N1', 'N2', 'N3'],
  });
  const b1 = await registerUser();
  const b2 = await registerUser();
  await createOrder(b1.token, event.id, [{ ticket_type_id: ticket_type.id, seats: ['N2'] }]);

  // b2 asks for N1, N2, N3 -> fails on N2, so N1 and N3 MUST remain available
  assertError(
    (await createOrder(b2.token, event.id, [{ ticket_type_id: ticket_type.id, seats: ['N1', 'N2', 'N3'] }])).res,
    409,
    'seat_unavailable',
  );
  const sm = await getSeatMap(event.id, ticket_type.id);
  assert.deepEqual(sm.json.items, [
    { label: 'N1', status: 'available' },
    { label: 'N2', status: 'held' },
    { label: 'N3', status: 'available' },
  ]);
});

test('C-815: max_per_order counts seats (including across split lines)', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, {
    price_cents: 1000,
    max_per_order: 2,
    seats: ['M1', 'M2', 'M3', 'M4'],
  });
  const buyer = await registerUser();
  assertError(
    (await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, seats: ['M1', 'M2', 'M3'] }])).res,
    400,
    'max_per_order_exceeded',
  );
  assertError(
    (
      await createOrder(buyer.token, event.id, [
        { ticket_type_id: ticket_type.id, seats: ['M1', 'M2'] },
        { ticket_type_id: ticket_type.id, seats: ['M3'] },
      ])
    ).res,
    400,
    'max_per_order_exceeded',
  );
  const ok = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, seats: ['M1', 'M2'] }]);
  assert.equal(ok.res.status, 201);
});

test('C-816: idempotency treats seat order (and case) in a line as the same body; different seats conflict', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, {
    price_cents: 1000,
    seats: ['I1', 'I2', 'I3'],
  });
  const buyer = await registerUser();
  const key = uniqueKey('seat-idem');

  const r1 = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, seats: ['I1', 'I2'] }], key);
  assert.equal(r1.res.status, 201);

  // Reordered & different case -> identical replay
  const r2 = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, seats: ['i2', 'I1'] }], key);
  assert.equal(r2.res.status, 201);
  assert.deepEqual(r2.res.json, r1.res.json);

  // Different seat set -> 409 idempotency_conflict
  const r3 = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, seats: ['I1', 'I3'] }], key);
  assertError(r3.res, 409, 'idempotency_conflict');
});

test('C-817: issued tickets of a seated ticket type carry their seat label', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, {
    price_cents: 1000,
    seats: ['T1', 'T2'],
  });
  const buyer = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, seats: ['T1', 'T2'] }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);
  assert.deepEqual(tickets.map((t) => t.seat).sort(), ['T1', 'T2']);
});

test('C-818: issued tickets of an unseated ticket type have seat: null', async () => {
  const { event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 5 } });
  const buyer = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);
  assert.equal(tickets[0].seat, null);
});

test('C-819: a seat is never held or sold twice under heavy concurrent demand for the same seat', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, {
    price_cents: 1000,
    seats: ['HOT1'],
  });
  const buyers = await Promise.all(Array.from({ length: 30 }, () => registerUser()));
  const results = await Promise.all(
    buyers.map((b) => createOrder(b.token, event.id, [{ ticket_type_id: ticket_type.id, seats: ['HOT1'] }])),
  );
  const wins = results.filter((r) => r.res.status === 201);
  const loses = results.filter((r) => r.res.status === 409 && r.res.json?.error?.code === 'seat_unavailable');
  assert.equal(wins.length, 1, `Expected 1 winner for HOT1, got ${wins.length}`);
  assert.equal(loses.length, 29, `Expected 29 seat_unavailable, got ${loses.length}`);
});

test('C-820: concurrent orders asking for overlapping seat pairs assign each seat to at most one winner', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const seats = ['P1', 'P2', 'P3', 'P4', 'P5', 'P6'];
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, {
    price_cents: 1000,
    seats,
  });

  // 36 concurrent buyers requesting overlapping adjacent & reversed pairs (tests deadlock freedom too!)
  const pairs = [
    ['P1', 'P2'], ['P2', 'P1'], ['P2', 'P3'], ['P3', 'P2'],
    ['P3', 'P4'], ['P4', 'P3'], ['P4', 'P5'], ['P5', 'P4'],
    ['P5', 'P6'], ['P6', 'P5'], ['P6', 'P1'], ['P1', 'P6'],
  ];
  const buyers = await Promise.all(Array.from({ length: 36 }, () => registerUser()));
  const results = await Promise.all(
    buyers.map((b, i) =>
      createOrder(b.token, event.id, [{ ticket_type_id: ticket_type.id, seats: pairs[i % pairs.length] }]),
    ),
  );

  const seenSeats = new Set();
  for (const r of results) {
    assert.ok(
      r.res.status === 201 || (r.res.status === 409 && r.res.json?.error?.code === 'seat_unavailable'),
      `Unexpected status ${r.res.status}: ${r.res.text}`,
    );
    if (r.res.status === 201) {
      for (const s of r.order.items[0].seats) {
        assert.ok(!seenSeats.has(s), `Seat ${s} was held by more than one winning order!`);
        seenSeats.add(s);
      }
    }
  }
  assert.ok(seenSeats.size >= 2, 'At least one pair must succeed');

  const sm = await getSeatMap(event.id, ticket_type.id);
  const heldCount = sm.json.items.filter((x) => x.status === 'held').length;
  assert.equal(heldCount, seenSeats.size);
});

test('C-821: concurrent overlapping seat orders never return 500 or time out', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, {
    price_cents: 1000,
    seats: ['D1', 'D2', 'D3', 'D4'],
  });
  const buyers = await Promise.all(Array.from({ length: 30 }, () => registerUser()));
  const requests = buyers.map((b, i) => {
    const reqSeats = i % 2 === 0 ? ['D1', 'D2', 'D3'] : ['D3', 'D2', 'D4'];
    return createOrder(b.token, event.id, [{ ticket_type_id: ticket_type.id, seats: reqSeats }]);
  });
  const results = await Promise.all(requests);
  for (const r of results) {
    assert.ok(r.res.status < 500, `Expected non-5xx under seat deadlock stress, got ${r.res.status}: ${r.res.text}`);
    assert.ok(r.res.status === 201 || r.res.status === 409, `Unexpected status ${r.res.status}`);
  }
});

// ============================================================================
// Seats and Other Features (C-822 .. C-827)
// ============================================================================

test('C-822: waitlist promotion for a seated ticket type creates a pending order for that freed seat', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, {
    price_cents: 1500,
    seats: ['W1', 'W2'],
  });
  const b1 = await registerUser();
  const w1 = await registerUser();
  const { order } = await createOrder(b1.token, event.id, [{ ticket_type_id: ticket_type.id, seats: ['W1', 'W2'] }]);
  const { tickets } = await payOrder(b1.token, order.id, VALID_CARD);

  assert.equal(
    (await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: w1.token })).status,
    201,
  );

  // Refund ticket for seat W2 -> w1 gets a pending order for W2
  const tW2 = tickets.find((t) => t.seat === 'W2');
  const rf = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('wl-seat') },
    body: { ticket_ids: [tW2.id] },
  });
  assert.equal(rf.status, 201);

  const wOrds = (await api('GET', '/api/me/orders', { token: w1.token })).json.items;
  assert.equal(wOrds.length, 1);
  assert.equal(wOrds[0].status, 'pending');
  assert.deepEqual(wOrds[0].items[0].seats, ['W2']);

  // Paying w1's promoted order issues ticket with seat W2
  const paid = await payOrder(w1.token, wOrds[0].id, VALID_CARD);
  assert.equal(paid.res.status, 200);
  assert.equal(paid.tickets[0].seat, 'W2');
});

test('C-823: CSV import rows for a seated ticket type are invalid and reported in errors', async () => {
  const { owner, org, event } = await setupPublishedEvent({ ticketType: { name: 'UnseatedGA', quantity: 5 } });
  await createTicketType(owner.token, org.id, event.id, { name: 'SeatedVIP', seats: ['V1', 'V2'] });

  const csv = [
    'email,name,ticket_type',
    'ok@example.test,Good Guest,UnseatedGA',
    'seated@example.test,Seated Guest,SeatedVIP',
  ].join('\n');

  const imp = await api('POST', `/api/orgs/${org.id}/events/${event.id}/attendees/import`, {
    token: owner.token,
    formData: makeFormFile('file', 'seated.csv', Buffer.from(csv), 'text/csv'),
  });
  assert.equal(imp.status, 200);
  assert.equal(imp.json.imported, 1);
  assert.equal(imp.json.errors.length, 1);
  assert.equal(imp.json.errors[0].row, 2);
});

test('C-824: transferring a seated ticket preserves its seat label', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, {
    price_cents: 1000,
    seats: ['TR-9'],
  });
  const b1 = await registerUser();
  const b2 = await registerUser();
  const { order } = await createOrder(b1.token, event.id, [{ ticket_type_id: ticket_type.id, seats: ['TR-9'] }]);
  const { tickets } = await payOrder(b1.token, order.id, VALID_CARD);

  const tr = await transferTicket(b1.token, tickets[0].id, b2.email);
  assert.equal(tr.res.status, 200);
  assert.equal(tr.ticket.seat, 'TR-9');

  const b2Tix = (await api('GET', '/api/me/tickets', { token: b2.token })).json.items;
  assert.equal(b2Tix[0].seat, 'TR-9');
});

test('C-825: check-in response includes the ticket seat label', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, {
    price_cents: 1000,
    seats: ['CK-4'],
  });
  const buyer = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, seats: ['CK-4'] }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);

  const ci = await api('POST', `/api/orgs/${org.id}/events/${event.id}/check-in`, {
    token: owner.token,
    body: { code: tickets[0].code },
  });
  assert.equal(ci.status, 200);
  assert.equal(ci.json.ticket.seat, 'CK-4');
});

test('C-826: attendee list includes each ticket seat (label for seated, null for unseated)', async () => {
  const { owner, org, event, ticket_type: unseated } = await setupPublishedEvent({
    ticketType: { name: 'GA', price_cents: 1000, quantity: 5 },
  });
  const { ticket_type: seated } = await createTicketType(owner.token, org.id, event.id, {
    name: 'Box',
    price_cents: 2000,
    seats: ['BX-1'],
  });
  const buyer = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [
    { ticket_type_id: unseated.id, quantity: 1 },
    { ticket_type_id: seated.id, seats: ['BX-1'] },
  ]);
  await payOrder(buyer.token, order.id, VALID_CARD);

  const att = await api('GET', `/api/orgs/${org.id}/events/${event.id}/attendees`, { token: owner.token });
  assert.equal(att.status, 200);
  const tUn = att.json.items.find((t) => t.ticket_type_id === unseated.id);
  const tSe = att.json.items.find((t) => t.ticket_type_id === seated.id);
  assert.equal(tUn.seat, null);
  assert.equal(tSe.seat, 'BX-1');
});

test('C-827: replaces C-471: CSV export columns are ticket_id, email, name, ticket_type, seat, status, checked_in_at', async () => {
  const { owner, org, event, ticket_type: unseated } = await setupPublishedEvent({
    ticketType: { name: 'GA', price_cents: 1000, quantity: 5 },
  });
  const { ticket_type: seated } = await createTicketType(owner.token, org.id, event.id, {
    name: 'Balcony',
    price_cents: 2000,
    seats: ['BAL-7'],
  });
  const buyer = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [
    { ticket_type_id: unseated.id, quantity: 1 },
    { ticket_type_id: seated.id, seats: ['BAL-7'] },
  ]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);

  const exp = await api('GET', `/api/orgs/${org.id}/events/${event.id}/attendees.csv`, { token: owner.token });
  assert.equal(exp.status, 200);
  const rows = parseCsv(exp.text);
  assert.deepEqual(rows[0], ['ticket_id', 'email', 'name', 'ticket_type', 'seat', 'status', 'checked_in_at']);

  const byId = new Map(rows.slice(1).map((r) => [r[0], r]));
  const tUn = tickets.find((t) => t.ticket_type_id === unseated.id);
  const tSe = tickets.find((t) => t.ticket_type_id === seated.id);
  assert.equal(byId.get(tUn.id)[4], '');
  assert.equal(byId.get(tUn.id)[5], 'valid');
  assert.equal(byId.get(tSe.id)[4], 'BAL-7');
  assert.equal(byId.get(tSe.id)[5], 'valid');
});

test('C-872: error code seat_unavailable returns HTTP 409 with standard error shape', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, { seats: ['E872'] });
  const b1 = await registerUser();
  const b2 = await registerUser();
  await createOrder(b1.token, event.id, [{ ticket_type_id: ticket_type.id, seats: ['E872'] }]);
  const { res } = await createOrder(b2.token, event.id, [{ ticket_type_id: ticket_type.id, seats: ['E872'] }]);
  assertError(res, 409, 'seat_unavailable');
});
