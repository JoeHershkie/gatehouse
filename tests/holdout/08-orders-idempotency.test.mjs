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
  ENV,
  holderEmailOf,
  payOrder,
  publishEvent,
  registerUser,
  setupPublishedEvent,
  uniqueKey,
  VALID_CARD,
} from './lib/client.mjs';

test('C-109: Order entity includes id, user, event, items, total_cents, status, expires_at', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1250, quantity: 10 } });
  const { res, order, tickets } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
  assert.equal(res.status, 201);
  assert.ok(order.id);
  assert.equal(order.user_id ?? order.user?.id, owner.user.id);
  assert.equal(order.event_id ?? order.event?.id, event.id);
  assert.ok(Array.isArray(order.items));
  assert.equal(order.total_cents, 2500);
  assert.equal(order.status, 'pending');
  assertIsoUtcZ(order.expires_at, 'expires_at');
  assert.deepEqual(tickets, []);
});

test('C-110: Ticket entity includes id, order, ticket_type, holder_email, code, status', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 10 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
  assert.equal(tickets.length, 1);
  const t = tickets[0];
  assert.ok(t.id);
  assert.equal(t.order_id ?? t.order?.id, order.id);
  assert.equal(t.ticket_type_id ?? t.ticket_type?.id, ticket_type.id);
  assert.equal(holderEmailOf(t).toLowerCase(), owner.email.toLowerCase());
  assert.equal(typeof t.code, 'string');
  assert.equal(t.status, 'valid');
});

test('C-111: Ticket status values transition across valid, checked_in, and void', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 10 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
  assert.equal(tickets[0].status, 'valid');
  assert.equal(tickets[1].status, 'valid');
  const ci = await api('POST', `/api/orgs/${org.id}/events/${event.id}/check-in`, {
    token: owner.token,
    body: { code: tickets[0].code },
  });
  assert.equal(ci.status, 200);
  assert.equal(ci.json.ticket.status, 'checked_in');
  const rf = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('rf') },
    body: { ticket_ids: [tickets[1].id] },
  });
  assert.equal(rf.status, 201);
  const after = await api('GET', `/api/orders/${order.id}`, { token: owner.token });
  const statuses = new Map(after.json.tickets.map((x) => [x.id, x.status]));
  assert.equal(statuses.get(tickets[0].id), 'checked_in');
  assert.equal(statuses.get(tickets[1].id), 'void');
});

test('C-287: POST /api/events/{eventId}/orders returns 201 {order, tickets}', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent();
  const { res, order, tickets } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  assert.equal(res.status, 201);
  assert.ok(order && order.id);
  assert.ok(Array.isArray(tickets));
});

test('C-288: POST /api/events/{eventId}/orders validates items [{ticket_type_id, quantity}] shape', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent();
  assertError((await createOrder(owner.token, event.id, [])).res, 400, 'validation_error');
  assertError((await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 0 }])).res, 400, 'validation_error');
  assertError((await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: -1 }])).res, 400, 'validation_error');
});

test('C-289: POST /api/events/{eventId}/orders accepts Idempotency-Key header', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent();
  const key = uniqueKey('hdr');
  const r = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }], key);
  assert.equal(r.res.status, 201);
});

test('C-290: POST /api/events/{eventId}/orders requires authentication', async () => {
  const { event, ticket_type } = await setupPublishedEvent();
  const r = await api('POST', `/api/events/${event.id}/orders`, {
    headers: { 'Idempotency-Key': uniqueKey('noauth') },
    body: { items: [{ ticket_type_id: ticket_type.id, quantity: 1 }] },
  });
  assertError(r, 401, 'unauthenticated');
});

test('C-291: POST /api/orders/{orderId}/pay returns 200 {order, tickets}', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent();
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
  const { res, order: paid, tickets } = await payOrder(owner.token, order.id, VALID_CARD);
  assert.equal(res.status, 200);
  assert.equal(paid.status, 'paid');
  assert.equal(tickets.length, 2);
});

test('C-292: POST /api/orders/{orderId}/pay requires card_number field', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent();
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const r = await api('POST', `/api/orders/${order.id}/pay`, { token: owner.token, body: {} });
  assert.equal(r.status, 400);
  assertError(r, 400);
});

test('C-293: POST /api/orders/{orderId}/pay only allows the order buyer', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent();
  const buyer = await registerUser();
  const stranger = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  assertError((await payOrder(owner.token, order.id, VALID_CARD)).res, 403, 'forbidden');
  assertError((await payOrder(stranger.token, order.id, VALID_CARD)).res, 404, 'not_found');
  assert.equal((await payOrder(buyer.token, order.id, VALID_CARD)).res.status, 200);
});

test('C-294: POST /api/orders/{orderId}/cancel returns 200 {order}', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent();
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const r = await api('POST', `/api/orders/${order.id}/cancel`, { token: owner.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.order.status, 'cancelled');
});

test('C-295: POST /api/orders/{orderId}/cancel only allows the order buyer', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent();
  const buyer = await registerUser();
  const stranger = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  assertError(await api('POST', `/api/orders/${order.id}/cancel`, { token: owner.token }), 403, 'forbidden');
  assertError(await api('POST', `/api/orders/${order.id}/cancel`, { token: stranger.token }), 404, 'not_found');
  assert.equal((await api('POST', `/api/orders/${order.id}/cancel`, { token: buyer.token })).status, 200);
});

test('C-296: GET /api/orders/{orderId} returns 200 {order, tickets}', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent();
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
  await payOrder(owner.token, order.id, VALID_CARD);
  const r = await api('GET', `/api/orders/${order.id}`, { token: owner.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.order.id, order.id);
  assert.equal(r.json.tickets.length, 2);
});

test('C-297: GET /api/orders/{orderId} allows buyer and rejects unrelated user with 404', async () => {
  const { event, ticket_type } = await setupPublishedEvent();
  const buyer = await registerUser();
  const other = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  assert.equal((await api('GET', `/api/orders/${order.id}`, { token: buyer.token })).status, 200);
  assertError(await api('GET', `/api/orders/${order.id}`, { token: other.token }), 404, 'not_found');
});

test('C-298: GET /api/orders/{orderId} allows owner and staff of event org', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent();
  const staff = await registerUser();
  await addMember(owner.token, org.id, staff.email, 'staff');
  const buyer = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  assert.equal((await api('GET', `/api/orders/${order.id}`, { token: owner.token })).status, 200);
  assert.equal((await api('GET', `/api/orders/${order.id}`, { token: staff.token })).status, 200);
});

test('C-299: GET /api/me/orders returns 200 paginated list of caller orders', async () => {
  const { event, ticket_type } = await setupPublishedEvent();
  const buyer = await registerUser();
  const { order: o1 } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { order: o2 } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const r = await api('GET', '/api/me/orders', { token: buyer.token });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.items.map((o) => o.id), [o1.id, o2.id]);
});

test('C-300: GET /api/me/orders returns only caller orders', async () => {
  const { event, ticket_type } = await setupPublishedEvent();
  const b1 = await registerUser();
  const b2 = await registerUser();
  const { order: o1 } = await createOrder(b1.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  await createOrder(b2.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const r = await api('GET', '/api/me/orders', { token: b1.token });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.items.map((o) => o.id), [o1.id]);
});

test('C-301: GET /api/me/orders requires authentication', async () => {
  assertError(await api('GET', '/api/me/orders'), 401, 'unauthenticated');
});

test('C-302: GET /api/me/tickets returns 200 paginated list', async () => {
  const { event, ticket_type } = await setupPublishedEvent();
  const buyer = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
  await payOrder(buyer.token, order.id, VALID_CARD);
  const r = await api('GET', '/api/me/tickets', { token: buyer.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.items.length, 2);
});

test('C-303: GET /api/me/tickets returns tickets matching holder_email (case-insensitive, including CSV-imported)', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { name: 'Comp', quantity: 10 } });
  const holder = await registerUser();
  // Import ticket with UPPERCASE version of holder email
  const csv = `email,name,ticket_type\n${holder.email.toUpperCase()},Holder Name,Comp\n`;
  const fd = new FormData();
  fd.append('file', new Blob([csv], { type: 'text/csv' }), 'imp.csv');
  const imp = await api('POST', `/api/orgs/${org.id}/events/${event.id}/attendees/import`, {
    token: owner.token,
    formData: fd,
  });
  assert.equal(imp.status, 200);
  assert.equal(imp.json.imported, 1);

  const r = await api('GET', '/api/me/tickets', { token: holder.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.items.length, 1);
  assert.equal(holderEmailOf(r.json.items[0]).toLowerCase(), holder.email.toLowerCase());
});

test('C-304: GET /api/me/tickets requires authentication', async () => {
  assertError(await api('GET', '/api/me/tickets'), 401, 'unauthenticated');
});

test('C-305: GET /api/orgs/{orgId}/orders returns 200 paginated list', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent();
  const buyer = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const r = await api('GET', `/api/orgs/${org.id}/orders`, { token: owner.token });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.items.map((o) => o.id), [order.id]);
});

test('C-306: GET /api/orgs/{orgId}/orders returns orders for org events only', async () => {
  const f1 = await setupPublishedEvent();
  const f2 = await setupPublishedEvent();
  const buyer = await registerUser();
  const { order: o1 } = await createOrder(buyer.token, f1.event.id, [{ ticket_type_id: f1.ticket_type.id, quantity: 1 }]);
  const { order: o2 } = await createOrder(buyer.token, f2.event.id, [{ ticket_type_id: f2.ticket_type.id, quantity: 1 }]);
  const r = await api('GET', `/api/orgs/${f1.org.id}/orders`, { token: f1.owner.token });
  assert.equal(r.status, 200);
  const ids = r.json.items.map((o) => o.id);
  assert.ok(ids.includes(o1.id));
  assert.ok(!ids.includes(o2.id));
});

test('C-307: GET /api/orgs/{orgId}/orders allows owner and staff, rejects outsider with 404', async () => {
  const { owner, org } = await setupPublishedEvent();
  const staff = await registerUser();
  const outsider = await registerUser();
  await addMember(owner.token, org.id, staff.email, 'staff');
  assert.equal((await api('GET', `/api/orgs/${org.id}/orders`, { token: staff.token })).status, 200);
  assertError(await api('GET', `/api/orgs/${org.id}/orders`, { token: outsider.token }), 404, 'not_found');
});

test('C-308: order statuses include pending, paid, cancelled, partially_refunded, refunded', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 10, price_cents: 1000 } });
  const { order: o1 } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  assert.equal(o1.status, 'pending');
  const c1 = await api('POST', `/api/orders/${o1.id}/cancel`, { token: owner.token });
  assert.equal(c1.json.order.status, 'cancelled');

  const { order: o2 } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
  const { order: paid, tickets } = await payOrder(owner.token, o2.id, VALID_CARD);
  assert.equal(paid.status, 'paid');

  const rf1 = await api('POST', `/api/orgs/${org.id}/orders/${o2.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('p') },
    body: { ticket_ids: [tickets[0].id] },
  });
  assert.equal(rf1.json.order.status, 'partially_refunded');

  const rf2 = await api('POST', `/api/orgs/${org.id}/orders/${o2.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('f') },
    body: { ticket_ids: [tickets[1].id] },
  });
  assert.equal(rf2.json.order.status, 'refunded');
});

test('C-309: orders are allowed on published events', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent();
  const { res } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  assert.equal(res.status, 201);
});

test('C-310: ordering on a draft event returns 404 not_found', async () => {
  const owner = await registerUser();
  const { org } = await createOrg(owner.token);
  const { event } = await createEvent(owner.token, org.id);
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id);
  const r = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  assertError(r.res, 404, 'not_found');
});

test('C-311: ordering on a cancelled event returns 404 not_found', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent();
  await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
  const r = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  assertError(r.res, 404, 'not_found');
});

test('C-312: ordering on an unknown event returns 404 not_found', async () => {
  const u = await registerUser();
  const r = await createOrder(u.token, '00000000-0000-4000-8000-000000000999', [
    { ticket_type_id: '00000000-0000-4000-8000-000000000888', quantity: 1 },
  ]);
  assertError(r.res, 404, 'not_found');
});

test('C-313: multi-line orders are all-or-nothing when any line lacks inventory', async () => {
  const { owner, org, event, ticket_type: ttA } = await setupPublishedEvent({ ticketType: { name: 'A', quantity: 10 } });
  const { ticket_type: ttB } = await createTicketType(owner.token, org.id, event.id, { name: 'B', quantity: 1 });
  const r = await createOrder(owner.token, event.id, [
    { ticket_type_id: ttA.id, quantity: 3 },
    { ticket_type_id: ttB.id, quantity: 2 },
  ]);
  assertError(r.res, 409, 'sold_out');
  const pub = await api('GET', `/api/events/${event.id}`);
  const byId = new Map(pub.json.ticket_types.map((t) => [t.id, t.remaining]));
  assert.equal(byId.get(ttA.id), 10, 'ttA must not have any held tickets after failed order');
  assert.equal(byId.get(ttB.id), 1, 'ttB must remain at 1');
});

test('C-314: insufficient inventory returns 409 sold_out', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 2 } });
  const r = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 3 }]);
  assertError(r.res, 409, 'sold_out');
});

test('C-316: ticket type belonging to another event returns 400 validation_error', async () => {
  const { owner, org, event: ev1 } = await setupPublishedEvent();
  const { ticket_type: tt2 } = await setupPublishedEvent({ owner, org });
  const r = await createOrder(owner.token, ev1.id, [{ ticket_type_id: tt2.id, quantity: 1 }]);
  assertError(r.res, 400, 'validation_error');
});

test('C-317: split lines for the same ticket type are added together', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({
    ticketType: { price_cents: 1000, quantity: 10, max_per_order: 5 },
  });
  const r = await createOrder(owner.token, event.id, [
    { ticket_type_id: ticket_type.id, quantity: 2 },
    { ticket_type_id: ticket_type.id, quantity: 2 },
  ]);
  assert.equal(r.res.status, 201);
  assert.equal(r.order.total_cents, 4000);
  const pub = await api('GET', `/api/events/${event.id}`);
  assert.equal(pub.json.ticket_types[0].remaining, 6);
});

test('C-570: summed duplicate lines for the same ticket type are checked against remaining (409 sold_out)', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({
    ticketType: { quantity: 2, max_per_order: 5 },
  });
  const r = await createOrder(owner.token, event.id, [
    { ticket_type_id: ticket_type.id, quantity: 2 },
    { ticket_type_id: ticket_type.id, quantity: 1 },
  ]);
  assertError(r.res, 409, 'sold_out');
  const pub = await api('GET', `/api/events/${event.id}`);
  assert.equal(pub.json.ticket_types[0].remaining, 2);
});

test('C-318: split lines whose sum exceeds max_per_order return 400 max_per_order_exceeded', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({
    ticketType: { quantity: 20, max_per_order: 3 },
  });
  const r = await createOrder(owner.token, event.id, [
    { ticket_type_id: ticket_type.id, quantity: 2 },
    { ticket_type_id: ticket_type.id, quantity: 2 },
  ]);
  assertError(r.res, 400, 'max_per_order_exceeded');
});

test('C-319: ordering before sales_start returns 409 sales_closed', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({
    ticketType: { sales_start: '2028-01-01T00:00:00Z' },
  });
  const r = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  assertError(r.res, 409, 'sales_closed');
});

test('C-320: ordering after sales_end returns 409 sales_closed', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({
    ticketType: { sales_start: '2024-01-01T00:00:00Z', sales_end: '2025-01-01T00:00:00Z' },
  });
  const r = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  assertError(r.res, 409, 'sales_closed');
});

test('C-321: ordering after the event has started returns 409 sales_closed', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({
    event: { timezone: 'UTC', starts_at_local: '2025-01-01T10:00', ends_at_local: '2025-01-01T12:00' },
  });
  const r = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  assertError(r.res, 409, 'sales_closed');
});

test('C-322: pending order holds inventory for approximately ORDER_HOLD_SECONDS', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 10 } });
  const before = Date.now();
  const { res, order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
  assert.equal(res.status, 201);
  assertIsoUtcZ(order.expires_at, 'expires_at');
  const diffSec = (Date.parse(order.expires_at) - before) / 1000;
  const expected = ENV.EFFECTIVE_ORDER_HOLD_SECONDS;
  assert.ok(
    diffSec >= expected - 15 && diffSec <= expected + 15,
    `Expected expires_at ~${expected}s from now, got ${diffSec.toFixed(1)}s`,
  );
  const pub = await api('GET', `/api/events/${event.id}`);
  assert.equal(pub.json.ticket_types[0].remaining, 8);
});

test('C-323: pending order returns expires_at timestamp in UTC ISO Z', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent();
  const { res, order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  assert.equal(res.status, 201);
  assertIsoUtcZ(order.expires_at, 'order.expires_at');
});

test('C-324: free order (total 0) is created directly as paid', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 0, quantity: 10 } });
  const { res, order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
  assert.equal(res.status, 201);
  assert.equal(order.total_cents, 0);
  assert.equal(order.status, 'paid');
});

test('C-325: free order issues tickets immediately on creation', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 0, quantity: 10 } });
  const { res, tickets } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 3 }]);
  assert.equal(res.status, 201);
  assert.equal(tickets.length, 3);
  for (const t of tickets) {
    assert.equal(t.status, 'valid');
    assert.ok(t.code && t.code.length >= 16);
  }
});

test('C-326: free order writes no ledger entry', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 0, quantity: 10 } });
  const { res } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
  assert.equal(res.status, 201);
  const led = await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token });
  assert.equal(led.status, 200);
  assert.equal(led.json.items.length, 0);
  assert.equal(led.json.summary.gross_cents, 0);
});

// Idempotency (C-327 .. C-338)
test('C-327: missing Idempotency-Key header on order creation returns 400 validation_error', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent();
  const r = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }], null);
  assertError(r.res, 400, 'validation_error');
});

test('C-328: Idempotency-Key length must be 1 to 255 characters (empty and 256 rejected, 1 and 255 accepted)', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 10 } });
  assertError(
    (await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }], '')).res,
    400,
    'validation_error',
  );
  assertError(
    (await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }], 'k'.repeat(256))).res,
    400,
    'validation_error',
  );
  assert.equal(
    (await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }], 'x')).res.status,
    201,
  );
  assert.equal(
    (await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }], 'k'.repeat(255))).res.status,
    201,
  );
});

test('C-329: non-printable or non-ASCII Idempotency-Key returns 400 validation_error', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent();
  // Non-ASCII latin1 character (\u00e9) sent via fetch
  const rNonAscii = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }], 'caf\u00e9');
  assertError(rNonAscii.res, 400, 'validation_error');

  // Non-printable ASCII (\x7f DEL) sent over raw HTTP (Node's fetch rejects CTLs client-side before sending)
  const net = await import('node:net');
  const url = new URL(`/api/events/${event.id}/orders`, process.env.BASE_URL || process.env.CONFORMANCE_BASE_URL || 'http://localhost:8080');
  const payload = JSON.stringify({ items: [{ ticket_type_id: ticket_type.id, quantity: 1 }] });
  const rawRes = await new Promise((resolve, reject) => {
    const sock = net.createConnection({ host: url.hostname, port: Number(url.port) || 80 }, () => {
      const req =
        `POST ${url.pathname} HTTP/1.1\r\n` +
        `Host: ${url.host}\r\n` +
        `Authorization: Bearer ${owner.token}\r\n` +
        `Idempotency-Key: bad\x7fkey\r\n` +
        `Content-Type: application/json\r\n` +
        `Content-Length: ${Buffer.byteLength(payload)}\r\n` +
        `Connection: close\r\n\r\n` +
        payload;
      sock.write(req, 'latin1');
    });
    const chunks = [];
    sock.on('data', (c) => chunks.push(c));
    sock.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    sock.on('error', reject);
  });
  const statusLine = rawRes.split('\r\n')[0] || '';
  assert.match(statusLine, /^HTTP\/1\.[01] 400\b/, `Expected HTTP 400 for non-printable Idempotency-Key, got: ${statusLine}`);
});

test('C-330: Idempotency-Key is scoped per user', async () => {
  const { event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 10 } });
  const u1 = await registerUser();
  const u2 = await registerUser();
  const sharedKey = uniqueKey('peruser');
  const r1 = await createOrder(u1.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }], sharedKey);
  const r2 = await createOrder(u2.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }], sharedKey);
  assert.equal(r1.res.status, 201);
  assert.equal(r2.res.status, 201);
  assert.notEqual(r1.order.id, r2.order.id);
});

test('C-332: replaying same Idempotency-Key with same body returns original response body', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 10 } });
  const key = uniqueKey('rep');
  const r1 = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }], key);
  assert.equal(r1.res.status, 201);
  const r2 = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }], key);
  assert.deepEqual(r2.res.json, r1.res.json);
});

test('C-333: replaying same Idempotency-Key returns original status code (201)', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 10 } });
  const key = uniqueKey('repst');
  const r1 = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }], key);
  const r2 = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }], key);
  assert.equal(r1.res.status, 201);
  assert.equal(r2.res.status, 201);
});

test('C-334: replaying same Idempotency-Key creates nothing new and holds no extra inventory', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 5 } });
  const key = uniqueKey('nonew');
  await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }], key);
  await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }], key);
  const pub = await api('GET', `/api/events/${event.id}`);
  assert.equal(pub.json.ticket_types[0].remaining, 3);
  const myOrders = await api('GET', '/api/me/orders', { token: owner.token });
  assert.equal(myOrders.json.items.length, 1);
});

test('C-335: reordered lines with same Idempotency-Key are treated as the same body', async () => {
  const { owner, org, event, ticket_type: tt1 } = await setupPublishedEvent({ ticketType: { name: 'T1', quantity: 10 } });
  const { ticket_type: tt2 } = await createTicketType(owner.token, org.id, event.id, { name: 'T2', quantity: 10 });
  const key = uniqueKey('reord');
  const r1 = await createOrder(
    owner.token,
    event.id,
    [
      { ticket_type_id: tt1.id, quantity: 1 },
      { ticket_type_id: tt2.id, quantity: 2 },
    ],
    key,
  );
  assert.equal(r1.res.status, 201);
  const r2 = await createOrder(
    owner.token,
    event.id,
    [
      { ticket_type_id: tt2.id, quantity: 2 },
      { ticket_type_id: tt1.id, quantity: 1 },
    ],
    key,
  );
  assert.equal(r2.res.status, 201);
  assert.equal(r2.order.id, r1.order.id);
});

test('C-336: split vs merged lines with same total and Idempotency-Key are treated as the same body', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 10 } });
  const key = uniqueKey('split');
  const r1 = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 3 }], key);
  assert.equal(r1.res.status, 201);
  const r2 = await createOrder(
    owner.token,
    event.id,
    [
      { ticket_type_id: ticket_type.id, quantity: 1 },
      { ticket_type_id: ticket_type.id, quantity: 2 },
    ],
    key,
  );
  assert.equal(r2.res.status, 201);
  assert.equal(r2.order.id, r1.order.id);
});

test('C-337: same Idempotency-Key with different body returns 409 idempotency_conflict', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 10 } });
  const { event: ev2, ticket_type: tt2 } = await setupPublishedEvent({ owner, org, ticketType: { quantity: 10 } });
  const key = uniqueKey('conf');
  const r1 = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }], key);
  assert.equal(r1.res.status, 201);
  const rDiffQty = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }], key);
  assertError(rDiffQty.res, 409, 'idempotency_conflict');
  const rDiffEvent = await createOrder(owner.token, ev2.id, [{ ticket_type_id: tt2.id, quantity: 1 }], key);
  assertError(rDiffEvent.res, 409, 'idempotency_conflict');
});

test('C-338: a failed order request does not consume its Idempotency-Key', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({
    ticketType: { quantity: 2, max_per_order: 5 },
  });
  const key = uniqueKey('failretry');
  // Fails with 409 sold_out (asking for 3 when only 2 exist)
  const fail1 = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 3 }], key);
  assertError(fail1.res, 409, 'sold_out');
  // Now retry with SAME key and valid quantity 2 -> must succeed!
  const ok = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }], key);
  assert.equal(ok.res.status, 201);
});
