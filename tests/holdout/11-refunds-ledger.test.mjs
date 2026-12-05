import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addMember,
  api,
  assertError,
  assertIsoUtcZ,
  createOrder,
  createTicketType,
  payOrder,
  registerUser,
  setupPublishedEvent,
  uniqueKey,
  VALID_CARD,
} from './lib/client.mjs';

test('C-113: Ledger entry includes org, order, type, amount_cents, created_at', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1900, quantity: 10 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  await payOrder(owner.token, order.id, VALID_CARD);
  const led = await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token });
  assert.equal(led.status, 200);
  const e = led.json.items[0];
  assert.equal(e.org_id ?? e.org, org.id);
  assert.equal(e.order_id ?? e.order, order.id);
  assert.equal(e.type, 'payment');
  assert.equal(e.amount_cents, 1900);
  assertIsoUtcZ(e.created_at, 'ledger.created_at');
});

test('C-114: Ledger entry type values are payment and refund', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 10 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
  await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('rf114') },
    body: { ticket_ids: [tickets[0].id] },
  });
  const led = await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token });
  assert.deepEqual(led.json.items.map((x) => x.type), ['payment', 'refund']);
});

test('C-364: POST /api/orgs/{orgId}/orders/{orderId}/refunds returns 201 {refund, order}', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 2200, quantity: 10 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
  const r = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('rf364') },
    body: { ticket_ids: [tickets[0].id] },
  });
  assert.equal(r.status, 201);
  assert.ok(r.json.refund && typeof r.json.refund === 'object');
  assert.ok(r.json.order && r.json.order.id === order.id);
});

test('C-365: refund route validates ticket_ids array body', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent();
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  await payOrder(owner.token, order.id, VALID_CARD);
  const rEmpty = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('empty') },
    body: { ticket_ids: [] },
  });
  assertError(rEmpty, 400, 'validation_error');
  const rMissing = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('miss') },
    body: {},
  });
  assertError(rMissing, 400, 'validation_error');
});

test('C-366: refund route accepts Idempotency-Key header', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent();
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
  const r = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('rf366') },
    body: { ticket_ids: [tickets[0].id] },
  });
  assert.equal(r.status, 201);
});

test('C-367: refund route is owner-only (staff 403, outsider 404)', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent();
  const staff = await registerUser();
  const outsider = await registerUser();
  await addMember(owner.token, org.id, staff.email, 'staff');
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);

  assertError(
    await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
      token: staff.token,
      headers: { 'Idempotency-Key': uniqueKey('st') },
      body: { ticket_ids: [tickets[0].id] },
    }),
    403,
    'forbidden',
  );
  assertError(
    await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
      token: outsider.token,
      headers: { 'Idempotency-Key': uniqueKey('out') },
      body: { ticket_ids: [tickets[0].id] },
    }),
    404,
    'not_found',
  );
});

test('C-368: GET /api/orgs/{orgId}/ledger returns 200 {items, next_cursor, summary}', async () => {
  const { owner, org } = await setupPublishedEvent();
  const r = await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token });
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.json.items));
  assert.equal(r.json.next_cursor, null);
  assert.deepEqual(r.json.summary, { gross_cents: 0, refunded_cents: 0, net_cents: 0, fees_cents: 0, tax_cents: 0 });
});

test('C-369: GET /api/orgs/{orgId}/ledger is owner-only (staff 403, outsider 404)', async () => {
  const { owner, org } = await setupPublishedEvent();
  const staff = await registerUser();
  const outsider = await registerUser();
  await addMember(owner.token, org.id, staff.email, 'staff');
  assertError(await api('GET', `/api/orgs/${org.id}/ledger`, { token: staff.token }), 403, 'forbidden');
  assertError(await api('GET', `/api/orgs/${org.id}/ledger`, { token: outsider.token }), 404, 'not_found');
});

test('C-377: paid and partially_refunded orders can be refunded', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 10 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);

  const r1 = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('p1') },
    body: { ticket_ids: [tickets[0].id] },
  });
  assert.equal(r1.status, 201);
  assert.equal(r1.json.order.status, 'partially_refunded');

  const r2 = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('p2') },
    body: { ticket_ids: [tickets[1].id] },
  });
  assert.equal(r2.status, 201);
  assert.equal(r2.json.order.status, 'refunded');
});

test('C-378: refunding pending, cancelled, or fully refunded orders returns 409 invalid_order_state', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 10 } });
  // Pending order
  const { order: oPend } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const rPend = await api('POST', `/api/orgs/${org.id}/orders/${oPend.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('rp') },
    body: { ticket_ids: ['00000000-0000-4000-8000-000000000001'] },
  });
  assertError(rPend, 409, 'invalid_order_state');

  // Cancelled order
  await api('POST', `/api/orders/${oPend.id}/cancel`, { token: owner.token });
  const rCan = await api('POST', `/api/orgs/${org.id}/orders/${oPend.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('rc') },
    body: { ticket_ids: ['00000000-0000-4000-8000-000000000001'] },
  });
  assertError(rCan, 409, 'invalid_order_state');

  // Already fully refunded order
  const { order: oFull } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(owner.token, oFull.id, VALID_CARD);
  await api('POST', `/api/orgs/${org.id}/orders/${oFull.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('rf1') },
    body: { ticket_ids: [tickets[0].id] },
  });
  const rFull = await api('POST', `/api/orgs/${org.id}/orders/${oFull.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('rf2') },
    body: { ticket_ids: [tickets[0].id] },
  });
  assertError(rFull, 409, 'invalid_order_state');
});

test('C-379: refund covers only the specified ticket_ids', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 10 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 3 }]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
  const r = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('spec') },
    body: { ticket_ids: [tickets[1].id] },
  });
  assert.equal(r.status, 201);
  const ord = await api('GET', `/api/orders/${order.id}`, { token: owner.token });
  const byId = new Map(ord.json.tickets.map((t) => [t.id, t.status]));
  assert.equal(byId.get(tickets[0].id), 'valid');
  assert.equal(byId.get(tickets[1].id), 'void');
  assert.equal(byId.get(tickets[2].id), 'valid');
});

test('C-380: refund amount is the sum of bought prices of the refunded tickets (even if ticket_type price later changed)', async () => {
  const { owner, org, event, ticket_type: tt1 } = await setupPublishedEvent({ ticketType: { name: 'A', price_cents: 1200, quantity: 10 } });
  const { ticket_type: tt2 } = await createTicketType(owner.token, org.id, event.id, { name: 'B', price_cents: 3300, quantity: 10 });
  const { order } = await createOrder(owner.token, event.id, [
    { ticket_type_id: tt1.id, quantity: 1 },
    { ticket_type_id: tt2.id, quantity: 1 },
  ]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
  // Change ticket type price AFTER purchase -> refund must still use purchase price (1200 + 3300 = 4500)
  await api('PATCH', `/api/orgs/${org.id}/events/${event.id}/ticket-types/${tt1.id}`, {
    token: owner.token,
    body: { price_cents: 9999 },
  });
  const r = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('amt') },
    body: { ticket_ids: tickets.map((t) => t.id) },
  });
  assert.equal(r.status, 201);
  if (r.json.refund.amount_cents !== undefined) {
    assert.equal(r.json.refund.amount_cents, 4500);
  }
  const led = await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token });
  assert.equal(led.json.summary.refunded_cents, 4500);
  assert.equal(led.json.summary.net_cents, 0);
});

test('C-381: refunded tickets become void', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 5 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
  await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('v') },
    body: { ticket_ids: [tickets[0].id] },
  });
  const ord = await api('GET', `/api/orders/${order.id}`, { token: owner.token });
  assert.equal(ord.json.tickets[0].status, 'void');
});

test('C-382: refunded tickets release their inventory', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 3 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 3 }]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
  assert.equal((await api('GET', `/api/events/${event.id}`)).json.ticket_types[0].remaining, 0);
  await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('rel') },
    body: { ticket_ids: [tickets[0].id, tickets[1].id] },
  });
  assert.equal((await api('GET', `/api/events/${event.id}`)).json.ticket_types[0].remaining, 2);
});

test('C-383: order becomes refunded when all its tickets are void', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 5 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
  const r = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('all') },
    body: { ticket_ids: tickets.map((t) => t.id) },
  });
  assert.equal(r.status, 201);
  assert.equal(r.json.order.status, 'refunded');
});

test('C-384: order becomes partially_refunded when some tickets remain non-void', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 5 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
  const r = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('part') },
    body: { ticket_ids: [tickets[0].id] },
  });
  assert.equal(r.status, 201);
  assert.equal(r.json.order.status, 'partially_refunded');
});

test('C-385: refunding a ticket belonging to another order returns 400 validation_error', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 5 } });
  const { order: o1 } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  await payOrder(owner.token, o1.id, VALID_CARD);
  const { order: o2 } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets: t2 } = await payOrder(owner.token, o2.id, VALID_CARD);
  const r = await api('POST', `/api/orgs/${org.id}/orders/${o1.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('wrongord') },
    body: { ticket_ids: [t2[0].id] },
  });
  assertError(r, 400, 'validation_error');
});

test('C-386: refunding an already void ticket returns 409 already_refunded', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 5 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
  assert.equal(
    (await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
      token: owner.token,
      headers: { 'Idempotency-Key': uniqueKey('a1') },
      body: { ticket_ids: [tickets[0].id] },
    })).status,
    201,
  );
  const r2 = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('a2') },
    body: { ticket_ids: [tickets[0].id] },
  });
  assertError(r2, 409, 'already_refunded');
});

test('C-387: refunding a checked-in ticket returns 409 ticket_checked_in', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 5 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
  assert.equal(
    (await api('POST', `/api/orgs/${org.id}/events/${event.id}/check-in`, {
      token: owner.token,
      body: { code: tickets[0].code },
    })).status,
    200,
  );
  const r = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('ci') },
    body: { ticket_ids: [tickets[0].id] },
  });
  assertError(r, 409, 'ticket_checked_in');
});

test('C-388: refund is all-or-nothing (if one ticket fails, no ticket is voided and no ledger entry written)', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 5 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
  await api('POST', `/api/orgs/${org.id}/events/${event.id}/check-in`, {
    token: owner.token,
    body: { code: tickets[1].code },
  });
  const r = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('aon') },
    body: { ticket_ids: [tickets[0].id, tickets[1].id] },
  });
  assertError(r, 409, 'ticket_checked_in');
  // tickets[0] MUST still be valid, order still paid, ledger refunded_cents === 0
  const ord = await api('GET', `/api/orders/${order.id}`, { token: owner.token });
  assert.equal(ord.json.order.status, 'paid');
  assert.equal(ord.json.tickets.find((t) => t.id === tickets[0].id).status, 'valid');
  const led = await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token });
  assert.equal(led.json.summary.refunded_cents, 0);
});

test('C-389: refund with the same Idempotency-Key never refunds twice', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1500, quantity: 5 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
  const key = uniqueKey('rfidem');
  const r1 = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': key },
    body: { ticket_ids: [tickets[0].id] },
  });
  const r2 = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': key },
    body: { ticket_ids: [tickets[0].id] },
  });
  assert.equal(r1.status, 201);
  assert.equal(r2.status, 201);
  const led = await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token });
  assert.equal(led.json.items.filter((x) => x.type === 'refund').length, 1);
  assert.equal(led.json.summary.refunded_cents, 1500);
});

test('C-559: refund idempotency replay returns original response and status', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1500, quantity: 5 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
  const key = uniqueKey('rf559');
  const r1 = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': key },
    body: { ticket_ids: [tickets[0].id, tickets[1].id] },
  });
  // Replay with reversed ticket_ids order should also match or exact same order must return identical response
  const r2 = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': key },
    body: { ticket_ids: [tickets[0].id, tickets[1].id] },
  });
  assert.equal(r1.status, 201);
  assert.equal(r2.status, 201);
  assert.deepEqual(r2.json, r1.json);
});

test('C-560: refund idempotency same key with different body returns 409 idempotency_conflict', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1500, quantity: 5 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
  const key = uniqueKey('rf560');
  const r1 = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': key },
    body: { ticket_ids: [tickets[0].id] },
  });
  assert.equal(r1.status, 201);
  const r2 = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': key },
    body: { ticket_ids: [tickets[1].id] },
  });
  assertError(r2, 409, 'idempotency_conflict');
});

test('C-561: refund idempotency missing or malformed Idempotency-Key returns 400 validation_error', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent();
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
  assertError(
    await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
      token: owner.token,
      body: { ticket_ids: [tickets[0].id] },
    }),
    400,
    'validation_error',
  );
  assertError(
    await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
      token: owner.token,
      headers: { 'Idempotency-Key': '' },
      body: { ticket_ids: [tickets[0].id] },
    }),
    400,
    'validation_error',
  );
  assertError(
    await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
      token: owner.token,
      headers: { 'Idempotency-Key': 'x'.repeat(256) },
      body: { ticket_ids: [tickets[0].id] },
    }),
    400,
    'validation_error',
  );
});

test('C-562: failed refund does not consume its Idempotency-Key', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 5 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
  await api('POST', `/api/orgs/${org.id}/events/${event.id}/check-in`, {
    token: owner.token,
    body: { code: tickets[0].code },
  });
  const key = uniqueKey('rf562');
  const fail = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': key },
    body: { ticket_ids: [tickets[0].id] },
  });
  assertError(fail, 409, 'ticket_checked_in');
  // Retry with SAME key for the unchecked-in ticket -> must succeed
  const ok = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': key },
    body: { ticket_ids: [tickets[1].id] },
  });
  assert.equal(ok.status, 201);
});

test('C-564: refund Idempotency-Key is scoped per user', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 5 } });
  const owner2 = await registerUser();
  await addMember(owner.token, org.id, owner2.email, 'owner');
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
  const sharedKey = uniqueKey('rf564');

  const r1 = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': sharedKey },
    body: { ticket_ids: [tickets[0].id] },
  });
  assert.equal(r1.status, 201);
  // Second owner uses same key for second ticket -> must succeed, not conflict!
  const r2 = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner2.token,
    headers: { 'Idempotency-Key': sharedKey },
    body: { ticket_ids: [tickets[1].id] },
  });
  assert.equal(r2.status, 201);
});

test('C-390: each refund writes one refund ledger entry (including zero-amount refund of free order)', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 0, quantity: 5 } });
  const { order, tickets } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  assert.equal(order.status, 'paid');
  const rf = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('zero') },
    body: { ticket_ids: [tickets[0].id] },
  });
  assert.equal(rf.status, 201);
  const led = await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token });
  assert.equal(led.json.items.length, 1);
  assert.equal(led.json.items[0].type, 'refund');
  assert.equal(led.json.items[0].amount_cents, 0);
  assert.deepEqual(led.json.summary, { gross_cents: 0, refunded_cents: 0, net_cents: 0, fees_cents: 0, tax_cents: 0 });
});

// Ledger rules (C-392 .. C-399)
test('C-392: ledger returns paginated list of entries oldest first', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 10 } });
  for (let i = 0; i < 4; i++) {
    const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
    await payOrder(owner.token, order.id, VALID_CARD);
  }
  const p1 = await api('GET', `/api/orgs/${org.id}/ledger?limit=2`, { token: owner.token });
  assert.equal(p1.status, 200);
  assert.equal(p1.json.items.length, 2);
  assert.ok(p1.json.next_cursor);
  const p2 = await api('GET', `/api/orgs/${org.id}/ledger?limit=2&cursor=${encodeURIComponent(p1.json.next_cursor)}`, {
    token: owner.token,
  });
  assert.equal(p2.status, 200);
  assert.equal(p2.json.items.length, 2);
  assert.equal(p2.json.next_cursor, null);
});

test('C-393: ledger summary covers the whole org identically on every page', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 10 } });
  for (let i = 0; i < 3; i++) {
    const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
    const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
    if (i === 0) {
      await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
        token: owner.token,
        headers: { 'Idempotency-Key': uniqueKey('l') },
        body: { ticket_ids: [tickets[0].id] },
      });
    }
  }
  const expected = { gross_cents: 3000, refunded_cents: 1000, net_cents: 2000, fees_cents: 0, tax_cents: 0 };
  const p1 = await api('GET', `/api/orgs/${org.id}/ledger?limit=1`, { token: owner.token });
  assert.deepEqual(p1.json.summary, expected);
  const p2 = await api('GET', `/api/orgs/${org.id}/ledger?limit=1&cursor=${encodeURIComponent(p1.json.next_cursor)}`, {
    token: owner.token,
  });
  assert.deepEqual(p2.json.summary, expected);
});

test('C-394: ledger entries are append-only (refund appends new entry without altering payment entry)', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 5 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
  const before = (await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token })).json.items;
  assert.equal(before.length, 1);
  await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('app') },
    body: { ticket_ids: [tickets[0].id] },
  });
  const after = (await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token })).json.items;
  assert.equal(after.length, 2);
  assert.deepEqual(after[0], before[0]);
});

test('C-395: nothing updates or deletes existing ledger entries (no PUT/PATCH/DELETE on ledger)', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 5 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  await payOrder(owner.token, order.id, VALID_CARD);
  const before = (await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token })).json.items;
  const del = await api('DELETE', `/api/orgs/${org.id}/ledger/${before[0].id}`, { token: owner.token });
  assert.ok(del.status === 404 || del.status === 405);
  const after = (await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token })).json.items;
  assert.deepEqual(after, before);
});

test('C-396: ledger summary has gross_cents, refunded_cents, and net_cents', async () => {
  const { owner, org } = await setupPublishedEvent();
  const r = await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token });
  assert.ok('gross_cents' in r.json.summary);
  assert.ok('refunded_cents' in r.json.summary);
  assert.ok('net_cents' in r.json.summary);
});

test('C-397: summary.gross_cents equals sum of all payment entries', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1350, quantity: 10 } });
  const { order: o1 } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
  await payOrder(owner.token, o1.id, VALID_CARD);
  const { order: o2 } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  await payOrder(owner.token, o2.id, VALID_CARD);
  const led = await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token });
  const sumPay = led.json.items.filter((x) => x.type === 'payment').reduce((a, b) => a + b.amount_cents, 0);
  assert.equal(led.json.summary.gross_cents, 4050);
  assert.equal(led.json.summary.gross_cents, sumPay);
});

test('C-398: summary.refunded_cents equals sum of all refund entries', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1350, quantity: 10 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 3 }]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
  await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('r1') },
    body: { ticket_ids: [tickets[0].id] },
  });
  await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('r2') },
    body: { ticket_ids: [tickets[1].id] },
  });
  const led = await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token });
  const sumRef = led.json.items.filter((x) => x.type === 'refund').reduce((a, b) => a + b.amount_cents, 0);
  assert.equal(led.json.summary.refunded_cents, 2700);
  assert.equal(led.json.summary.refunded_cents, sumRef);
});

test('C-399: summary.net_cents equals gross_cents minus refunded_cents', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 2500, quantity: 10 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 3 }]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
  await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('net') },
    body: { ticket_ids: [tickets[0].id] },
  });
  const s = (await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token })).json.summary;
  assert.equal(s.gross_cents, 7500);
  assert.equal(s.refunded_cents, 2500);
  assert.equal(s.net_cents, s.gross_cents - s.refunded_cents);
});
