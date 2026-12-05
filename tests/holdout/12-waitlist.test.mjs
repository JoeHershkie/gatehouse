import test from 'node:test';
import assert from 'node:assert/strict';
import {
  api,
  assertError,
  assertIsoUtcZ,
  createEvent,
  createOrder,
  createOrg,
  createTicketType,
  ENV,
  payOrder,
  registerUser,
  setupPublishedEvent,
  uniqueKey,
  VALID_CARD,
} from './lib/client.mjs';

test('C-112: Waitlist entry tracks ticket type, user, and FIFO ordering by created_at', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 1, price_cents: 1000 } });
  await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const u1 = await registerUser();
  const u2 = await registerUser();
  const r1 = await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: u1.token });
  const r2 = await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: u2.token });
  assert.equal(r1.status, 201);
  assert.equal(r2.status, 201);
  assert.equal(r1.json.position, 1);
  assert.equal(r2.json.position, 2);
});

test('C-370: POST waitlist returns 201 {position}', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 1 } });
  await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const w = await registerUser();
  const r = await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: w.token });
  assert.equal(r.status, 201);
  assert.equal(r.json.position, 1);
});

test('C-371: POST waitlist requires authentication', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 1 } });
  await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  assertError(
    await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`),
    401,
    'unauthenticated',
  );
});

test('C-372: DELETE waitlist removes caller and returns 204', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 1 } });
  await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const w = await registerUser();
  await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: w.token });
  const del = await api('DELETE', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: w.token });
  assert.equal(del.status, 204);
  assert.equal(del.text, '');
});

test('C-373: DELETE waitlist requires authentication', async () => {
  const { event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 1 } });
  assertError(
    await api('DELETE', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`),
    401,
    'unauthenticated',
  );
});

test('C-374: GET waitlist/me returns 200 {position}', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 1 } });
  await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const w = await registerUser();
  await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: w.token });
  const r = await api('GET', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist/me`, { token: w.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.position, 1);
});

test('C-375: GET waitlist/me returns 404 if caller is not on the waitlist', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 1 } });
  await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const w = await registerUser();
  assertError(
    await api('GET', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist/me`, { token: w.token }),
    404,
    'not_found',
  );
});

test('C-376: GET waitlist/me requires authentication', async () => {
  const { event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 1 } });
  assertError(
    await api('GET', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist/me`),
    401,
    'unauthenticated',
  );
});

test('C-403: joining waitlist on draft, cancelled, or unknown event returns 404 not_found', async () => {
  const owner = await registerUser();
  const { org } = await createOrg(owner.token);
  const { event: draft } = await createEvent(owner.token, org.id);
  const { ticket_type: ttDraft } = await createTicketType(owner.token, org.id, draft.id, { quantity: 1 });
  assertError(
    await api('POST', `/api/events/${draft.id}/ticket-types/${ttDraft.id}/waitlist`, { token: owner.token }),
    404,
    'not_found',
  );

  const { owner: o2, org: org2, event: pub, ticket_type: ttPub } = await setupPublishedEvent({ ticketType: { quantity: 1 } });
  await api('POST', `/api/orgs/${org2.id}/events/${pub.id}/cancel`, { token: o2.token });
  assertError(
    await api('POST', `/api/events/${pub.id}/ticket-types/${ttPub.id}/waitlist`, { token: o2.token }),
    404,
    'not_found',
  );
});

test('C-404: joining waitlist on a started event returns 409 sales_closed', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 1 } });
  // Sell out while in future, then patch start/end into the past
  await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const patch = await api('PATCH', `/api/orgs/${org.id}/events/${event.id}`, {
    token: owner.token,
    body: { timezone: 'UTC', starts_at_local: '2025-01-01T10:00', ends_at_local: '2025-01-01T12:00' },
  });
  assert.equal(patch.status, 200);
  const w = await registerUser();
  const r = await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: w.token });
  assertError(r, 409, 'sales_closed');
});

test('C-405: joining waitlist when remaining > 0 returns 409 not_sold_out', async () => {
  const { event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 2 } });
  const w = await registerUser();
  const r = await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: w.token });
  assertError(r, 409, 'not_sold_out');
});

test('C-406: joining waitlist twice returns 409 already_on_waitlist', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 1 } });
  await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const w = await registerUser();
  assert.equal(
    (await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: w.token })).status,
    201,
  );
  assertError(
    await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: w.token }),
    409,
    'already_on_waitlist',
  );
});

test('C-407: waitlist positions start at 1', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 1 } });
  await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const w = await registerUser();
  const r = await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: w.token });
  assert.equal(r.json.position, 1);
});

test('C-408: waitlist positions are assigned first come, first served', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 1 } });
  await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const users = [await registerUser(), await registerUser(), await registerUser()];
  for (let i = 0; i < users.length; i++) {
    const r = await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: users[i].token });
    assert.equal(r.status, 201);
    assert.equal(r.json.position, i + 1);
  }
});

test('C-409: when someone leaves the waitlist, everyone behind them moves up', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 1 } });
  await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const [u1, u2, u3] = [await registerUser(), await registerUser(), await registerUser()];
  for (const u of [u1, u2, u3]) {
    await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: u.token });
  }
  // u1 leaves -> u2 becomes 1, u3 becomes 2
  assert.equal(
    (await api('DELETE', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: u1.token })).status,
    204,
  );
  assert.equal(
    (await api('GET', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist/me`, { token: u2.token })).json.position,
    1,
  );
  assert.equal(
    (await api('GET', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist/me`, { token: u3.token })).json.position,
    2,
  );
});

test('C-410: when someone is promoted from waitlist, everyone behind them moves up', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 1, price_cents: 1000 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const [u1, u2, u3] = [await registerUser(), await registerUser(), await registerUser()];
  for (const u of [u1, u2, u3]) {
    await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: u.token });
  }
  await api('POST', `/api/orders/${order.id}/cancel`, { token: owner.token });
  assertError(
    await api('GET', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist/me`, { token: u1.token }),
    404,
    'not_found',
  );
  assert.equal(
    (await api('GET', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist/me`, { token: u2.token })).json.position,
    1,
  );
  assert.equal(
    (await api('GET', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist/me`, { token: u3.token })).json.position,
    2,
  );
});

test('C-411: leaving waitlist when not on it returns 404 not_found', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 1 } });
  await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const u = await registerUser();
  assertError(
    await api('DELETE', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: u.token }),
    404,
    'not_found',
  );
});

test('C-412: releasing inventory via order cancel promotes first person on waitlist', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 1, price_cents: 1500 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const w = await registerUser();
  await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: w.token });
  await api('POST', `/api/orders/${order.id}/cancel`, { token: owner.token });
  const wOrders = await api('GET', '/api/me/orders', { token: w.token });
  assert.equal(wOrders.json.items.length, 1);
  assert.equal(wOrders.json.items[0].status, 'pending');
  assert.equal(wOrders.json.items[0].total_cents, 1500);
});

test('C-414: releasing inventory via refund promotes first person on waitlist', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 1, price_cents: 2000 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
  const w = await registerUser();
  await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: w.token });

  const rf = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('rfwl') },
    body: { ticket_ids: [tickets[0].id] },
  });
  assert.equal(rf.status, 201);
  const wOrders = await api('GET', '/api/me/orders', { token: w.token });
  assert.equal(wOrders.json.items.length, 1);
  assert.equal(wOrders.json.items[0].status, 'pending');
  assert.equal(wOrders.json.items[0].total_cents, 2000);
});

test('C-415: waitlist promotion creates a pending 1-ticket order for first in line only', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 1, price_cents: 1000 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const w1 = await registerUser();
  const w2 = await registerUser();
  await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: w1.token });
  await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: w2.token });
  await api('POST', `/api/orders/${order.id}/cancel`, { token: owner.token });

  const w1Ords = (await api('GET', '/api/me/orders', { token: w1.token })).json.items;
  const w2Ords = (await api('GET', '/api/me/orders', { token: w2.token })).json.items;
  assert.equal(w1Ords.length, 1);
  assert.equal(w1Ords[0].status, 'pending');
  assert.equal(w1Ords[0].total_cents, 1000);
  assert.equal(w2Ords.length, 0);
  // Paying w1's promoted order issues exactly 1 ticket
  const pay = await payOrder(w1.token, w1Ords[0].id, VALID_CARD);
  assert.equal(pay.res.status, 200);
  assert.equal(pay.tickets.length, 1);
});

test('C-416: promoted pending order holds inventory for ORDER_HOLD_SECONDS', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 1, price_cents: 1000 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const w = await registerUser();
  await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: w.token });
  const t0 = Date.now();
  await api('POST', `/api/orders/${order.id}/cancel`, { token: owner.token });
  const wOrd = (await api('GET', '/api/me/orders', { token: w.token })).json.items[0];
  assertIsoUtcZ(wOrd.expires_at, 'promoted.expires_at');
  const diffSec = (Date.parse(wOrd.expires_at) - t0) / 1000;
  const expected = ENV.EFFECTIVE_ORDER_HOLD_SECONDS;
  assert.ok(
    diffSec >= expected - 15 && diffSec <= expected + 15,
    `Expected promoted hold ~${expected}s, got ${diffSec.toFixed(1)}s`,
  );
});

test('C-417: promoted user is removed from the waitlist', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 1, price_cents: 1000 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const w = await registerUser();
  await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: w.token });
  await api('POST', `/api/orders/${order.id}/cancel`, { token: owner.token });
  assertError(
    await api('GET', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist/me`, { token: w.token }),
    404,
    'not_found',
  );
});

test('C-419: waitlist promotion for a free ticket type creates order directly as paid', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 1, price_cents: 0 } });
  const { order, tickets } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  assert.equal(order.status, 'paid');
  const w = await registerUser();
  assert.equal(
    (await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: w.token })).status,
    201,
  );
  // Refund the free ticket to release 1 unit -> promotes w as paid!
  const rf = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('freewl') },
    body: { ticket_ids: [tickets[0].id] },
  });
  assert.equal(rf.status, 201);
  const wOrds = (await api('GET', '/api/me/orders', { token: w.token })).json.items;
  assert.equal(wOrds.length, 1);
  assert.equal(wOrds[0].status, 'paid');
});

test('C-571: free promoted order issues its ticket immediately and writes no payment ledger entry', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 1, price_cents: 0 } });
  const { order, tickets } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const w = await registerUser();
  await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: w.token });
  await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('free571') },
    body: { ticket_ids: [tickets[0].id] },
  });
  const wTix = (await api('GET', '/api/me/tickets', { token: w.token })).json.items;
  assert.equal(wTix.length, 1);
  assert.equal(wTix[0].status, 'valid');
  assert.ok(wTix[0].code);
  const led = await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token });
  const payEntries = led.json.items.filter((e) => e.type === 'payment');
  assert.equal(payEntries.length, 0);
});

test('C-420: releasing multiple units promotes one person per released unit', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 3, price_cents: 1000 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 3 }]);
  const [w1, w2, w3] = [await registerUser(), await registerUser(), await registerUser()];
  for (const w of [w1, w2, w3]) {
    await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: w.token });
  }
  // Cancel 3-ticket order -> all 3 waitlisters promoted, 1 ticket each
  await api('POST', `/api/orders/${order.id}/cancel`, { token: owner.token });
  for (const w of [w1, w2, w3]) {
    const ords = (await api('GET', '/api/me/orders', { token: w.token })).json.items;
    assert.equal(ords.length, 1);
    assert.equal(ords[0].status, 'pending');
    assert.equal(ords[0].total_cents, 1000);
  }
  assert.equal((await api('GET', `/api/events/${event.id}`)).json.ticket_types[0].remaining, 0);
});

test('C-422: cancelling a promoted order promotes the next person on the waitlist', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 1, price_cents: 1000 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const w1 = await registerUser();
  const w2 = await registerUser();
  await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: w1.token });
  await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: w2.token });

  await api('POST', `/api/orders/${order.id}/cancel`, { token: owner.token });
  const w1Ord = (await api('GET', '/api/me/orders', { token: w1.token })).json.items[0];
  assert.equal(w1Ord.status, 'pending');

  // w1 cancels -> w2 must be promoted!
  assert.equal((await api('POST', `/api/orders/${w1Ord.id}/cancel`, { token: w1.token })).status, 200);
  const w2Ords = (await api('GET', '/api/me/orders', { token: w2.token })).json.items;
  assert.equal(w2Ords.length, 1);
  assert.equal(w2Ords[0].status, 'pending');
  assert.equal((await api('GET', `/api/events/${event.id}`)).json.ticket_types[0].remaining, 0);
});

test('C-423: released inventory goes back on public sale only when waitlist is empty', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 2, price_cents: 1000 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
  const w1 = await registerUser();
  const publicBuyer = await registerUser();
  await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: w1.token });

  // Cancel 2-ticket order: 1 goes to w1, 1 goes back to public sale (remaining = 1)
  await api('POST', `/api/orders/${order.id}/cancel`, { token: owner.token });
  assert.equal((await api('GET', `/api/events/${event.id}`)).json.ticket_types[0].remaining, 1);

  // Public buyer can buy the 1 remaining, cannot buy 2
  assertError(
    (await createOrder(publicBuyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }])).res,
    409,
    'sold_out',
  );
  assert.equal(
    (await createOrder(publicBuyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }])).res.status,
    201,
  );
});
