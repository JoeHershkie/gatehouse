import test from 'node:test';
import assert from 'node:assert/strict';
import {
  api,
  assertError,
  CAN_RUN_EXPIRY,
  createOrder,
  ENV,
  payOrder,
  registerUser,
  setupPublishedEvent,
  sleep,
  VALID_CARD,
} from './lib/client.mjs';

const skipReason = CAN_RUN_EXPIRY
  ? false
  : `ORDER_HOLD_SECONDS (${process.env.ORDER_HOLD_SECONDS ?? 'unset'}) must be set and <= 30 to run expiry tests`;

const waitAfterHoldMs = () => (ENV.ORDER_HOLD_SECONDS + 3) * 1000;

test('C-028: app honours ORDER_HOLD_SECONDS environment variable for order holds', { skip: skipReason }, async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 5 } });
  const t0 = Date.now();
  const { res, order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  assert.equal(res.status, 201);
  const holdActual = (Date.parse(order.expires_at) - t0) / 1000;
  assert.ok(
    Math.abs(holdActual - ENV.ORDER_HOLD_SECONDS) <= 3,
    `Expected hold ~${ENV.ORDER_HOLD_SECONDS}s, got ${holdActual.toFixed(2)}s`,
  );
});

test('C-352: unpaid pending order becomes expired past expires_at', { skip: skipReason }, async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 5 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
  assert.equal(order.status, 'pending');
  await sleep(waitAfterHoldMs());
  const after = await api('GET', `/api/orders/${order.id}`, { token: owner.token });
  assert.equal(after.status, 200);
  assert.equal(after.json.order.status, 'expired');
});

test('C-353: expired order releases its held inventory', { skip: skipReason }, async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 3 } });
  await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 3 }]);
  assert.equal((await api('GET', `/api/events/${event.id}`)).json.ticket_types[0].remaining, 0);
  await sleep(waitAfterHoldMs());
  const pub = await api('GET', `/api/events/${event.id}`);
  assert.equal(pub.json.ticket_types[0].remaining, 3);
  // Another buyer can now purchase the released tickets
  const buyer2 = await registerUser();
  const buy2 = await createOrder(buyer2.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 3 }]);
  assert.equal(buy2.res.status, 201);
});

test('C-354: paying an order past expires_at returns 409 invalid_order_state', { skip: skipReason }, async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 5 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  // Wait right past expires_at (even if sweeper hasn't run yet)
  const waitMs = Math.max(500, Date.parse(order.expires_at) - Date.now() + 1000);
  await sleep(waitMs);
  const pay = await payOrder(owner.token, order.id, VALID_CARD);
  assertError(pay.res, 409, 'invalid_order_state');
});

test('C-355: cancelling an order past expires_at returns 409 invalid_order_state', { skip: skipReason }, async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 5 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const waitMs = Math.max(500, Date.parse(order.expires_at) - Date.now() + 1000);
  await sleep(waitMs);
  const can = await api('POST', `/api/orders/${order.id}/cancel`, { token: owner.token });
  assertError(can, 409, 'invalid_order_state');
});

test('C-413: when a pending order expires, the first person on the waitlist is promoted', { skip: skipReason }, async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 1, price_cents: 1000 } });
  const w1 = await registerUser();
  const w2 = await registerUser();
  await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  assert.equal(
    (await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: w1.token })).status,
    201,
  );
  assert.equal(
    (await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: w2.token })).status,
    201,
  );

  await sleep(waitAfterHoldMs());

  // w1 promoted to pending 1-ticket order, removed from waitlist, w2 moves up to pos 1
  const w1Orders = await api('GET', '/api/me/orders', { token: w1.token });
  assert.equal(w1Orders.json.items.length, 1);
  assert.equal(w1Orders.json.items[0].status, 'pending');
  assertError(
    await api('GET', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist/me`, { token: w1.token }),
    404,
    'not_found',
  );
  const w2Pos = await api('GET', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist/me`, { token: w2.token });
  assert.equal(w2Pos.status, 200);
  assert.equal(w2Pos.json.position, 1);
});

test('C-421: when a promoted order expires, the next person on the waitlist is promoted', { skip: skipReason }, async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 1, price_cents: 1000 } });
  const w1 = await registerUser();
  const w2 = await registerUser();
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: w1.token });
  await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: w2.token });

  // Cancel initial order to immediately promote w1
  assert.equal((await api('POST', `/api/orders/${order.id}/cancel`, { token: owner.token })).status, 200);
  const w1Orders = await api('GET', '/api/me/orders', { token: w1.token });
  assert.equal(w1Orders.json.items.length, 1);
  assert.equal(w1Orders.json.items[0].status, 'pending');

  // Let w1's promoted order expire -> w2 must be promoted!
  await sleep(waitAfterHoldMs());
  const w1After = await api('GET', `/api/orders/${w1Orders.json.items[0].id}`, { token: w1.token });
  assert.equal(w1After.json.order.status, 'expired');

  const w2Orders = await api('GET', '/api/me/orders', { token: w2.token });
  assert.equal(w2Orders.json.items.length, 1);
  assert.equal(w2Orders.json.items[0].status, 'pending');
  assertError(
    await api('GET', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist/me`, { token: w2.token }),
    404,
    'not_found',
  );
});
