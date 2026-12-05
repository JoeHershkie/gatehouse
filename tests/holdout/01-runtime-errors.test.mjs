import test from 'node:test';
import assert from 'node:assert/strict';
import {
  api,
  assertError,
  assertIsoUtcZ,
  assertJsonContentType,
  assertOpaqueId,
  createEvent,
  createOrder,
  createOrg,
  createTicketType,
  DECLINED_CARD,
  addMember,
  makeFormFile,
  payOrder,
  publishEvent,
  registerUser,
  setupPublishedEvent,
  uniqueEmail,
  uniqueKey,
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
    const { event } = await createEvent(owner.token, org.id);
    const { ticket_type } = await createTicketType(owner.token, org.id, event.id, {
      price_cents: 1500,
      quantity: 20,
      max_per_order: 2,
    });
    const { event: published } = await publishEvent(owner.token, org.id, event.id);
    shared = { owner, staff, outsider, org, event: published, ticket_type };
  }
  return shared;
}

test('C-012: API routes are served under /api prefix', async () => {
  const res = await api('GET', '/api/health');
  assert.equal(res.status, 200);
  const nonApi = await api('GET', '/health');
  assert.notEqual(nonApi.status, 200, 'health should live under /api/health, not /health');
});

test('C-013: GET /api/health returns HTTP 200', async () => {
  const res = await api('GET', '/api/health');
  assert.equal(res.status, 200);
});

test('C-014: GET /api/health returns body {"status":"ok"}', async () => {
  const res = await api('GET', '/api/health');
  assert.equal(res.status, 200);
  assertJsonContentType(res, 'health');
  assert.deepEqual(res.json, { status: 'ok' });
});

test('C-019: API accepts application/json request bodies', async () => {
  const email = uniqueEmail('json');
  const res = await api('POST', '/api/auth/register', {
    body: { email, password: 'ValidPassword123!', name: 'JSON User' },
  });
  assert.equal(res.status, 201);
});

test('C-020: API responses have application/json Content-Type', async () => {
  const { owner, org, event } = await getShared();
  const r1 = await api('GET', '/api/me', { token: owner.token });
  assert.equal(r1.status, 200);
  assertJsonContentType(r1, '/api/me');
  const r2 = await api('GET', `/api/events/${event.id}`);
  assert.equal(r2.status, 200);
  assertJsonContentType(r2, '/api/events/{id}');
  const r3 = await api('GET', `/api/orgs/${org.id}`, { token: owner.token });
  assert.equal(r3.status, 200);
  assertJsonContentType(r3, '/api/orgs/{id}');
});

test('C-021: all monetary values are integer cents', async () => {
  const { owner, org, event, ticket_type } = await getShared();
  assert.ok(Number.isInteger(ticket_type.price_cents), 'price_cents must be integer');
  const { res: ordRes, order } = await createOrder(
    owner.token,
    event.id,
    [{ ticket_type_id: ticket_type.id, quantity: 2 }],
  );
  assert.equal(ordRes.status, 201);
  assert.ok(Number.isInteger(order.total_cents), 'order.total_cents must be integer');
  assert.equal(order.total_cents, 3000);
  const { res: payRes } = await payOrder(owner.token, order.id);
  assert.equal(payRes.status, 200);
  const ledRes = await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token });
  assert.equal(ledRes.status, 200);
  assert.ok(Number.isInteger(ledRes.json.summary.gross_cents));
  assert.ok(Number.isInteger(ledRes.json.summary.refunded_cents));
  assert.ok(Number.isInteger(ledRes.json.summary.net_cents));
  for (const item of ledRes.json.items) {
    assert.ok(Number.isInteger(item.amount_cents));
  }
});

test('C-022: response timestamps are ISO 8601 format', async () => {
  const { owner, event, ticket_type } = await getShared();
  assertIsoUtcZ(event.starts_at, 'event.starts_at');
  assertIsoUtcZ(event.ends_at, 'event.ends_at');
  const { res: ordRes, order } = await createOrder(
    owner.token,
    event.id,
    [{ ticket_type_id: ticket_type.id, quantity: 1 }],
  );
  assert.equal(ordRes.status, 201);
  assertIsoUtcZ(order.expires_at, 'order.expires_at');
});

test('C-023: response timestamps are UTC with Z suffix', async () => {
  const { owner, org, event, ticket_type } = await getShared();
  const { res: oRes, order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  assert.equal(oRes.status, 201, `createOrder failed (${oRes.status}): ${oRes.text}`);
  const { res: pRes, tickets } = await payOrder(owner.token, order.id);
  assert.equal(pRes.status, 200, `payOrder failed (${pRes.status}): ${pRes.text}`);
  const ci = await api('POST', `/api/orgs/${org.id}/events/${event.id}/check-in`, {
    token: owner.token,
    body: { code: tickets[0].code },
  });
  assert.equal(ci.status, 200);
  assertIsoUtcZ(ci.json.ticket.checked_in_at, 'checked_in_at');
  assert.ok(ci.json.ticket.checked_in_at.endsWith('Z'));
  const led = await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token });
  assert.equal(led.status, 200);
  for (const entry of led.json.items) {
    assertIsoUtcZ(entry.created_at, 'ledger.created_at');
  }
});

test('C-024: resource IDs are opaque strings', async () => {
  const { owner, org, event, ticket_type } = await getShared();
  assertOpaqueId(owner.user.id, 'user.id');
  assertOpaqueId(org.id, 'org.id');
  assertOpaqueId(event.id, 'event.id');
  assertOpaqueId(ticket_type.id, 'ticket_type.id');
  const { res: oRes, order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  assert.equal(oRes.status, 201, `createOrder failed (${oRes.status}): ${oRes.text}`);
  const { res: pRes, tickets } = await payOrder(owner.token, order.id);
  assert.equal(pRes.status, 200, `payOrder failed (${pRes.status}): ${pRes.text}`);
  assertOpaqueId(order.id, 'order.id');
  assertOpaqueId(tickets[0].id, 'ticket.id');
});

test('C-025: resource IDs are not sequential or guessable', async () => {
  const u1 = await registerUser();
  const u2 = await registerUser();
  const o1 = await createOrg(u1.token);
  const o2 = await createOrg(u1.token);
  assert.notEqual(u1.user.id, u2.user.id);
  assert.notEqual(o1.org.id, o2.org.id);
  // Check they are not sequential integers or monotonically incremented strings differing only by last char
  assert.ok(!/^\d+$/.test(u1.user.id) && !/^\d+$/.test(u2.user.id));
  assert.ok(!/^\d+$/.test(o1.org.id) && !/^\d+$/.test(o2.org.id));
  assert.notEqual(o1.org.id.slice(0, -2), o2.org.id.slice(0, -2), 'org IDs appear sequential');
  assert.notEqual(u1.user.id.slice(0, -2), u2.user.id.slice(0, -2), 'user IDs appear sequential');
});

test('C-026: authenticated requests use Authorization: Bearer <token>', async () => {
  const { owner } = await getShared();
  const ok = await api('GET', '/api/me', { token: owner.token });
  assert.equal(ok.status, 200);
  const wrongScheme = await api('GET', '/api/me', { headers: { Authorization: `Basic ${owner.token}` } });
  assertError(wrongScheme, 401, 'unauthenticated');
});

test('C-035: every non-2xx response has standard error envelope', async () => {
  const r401 = await api('GET', '/api/me');
  assertError(r401, 401, 'unauthenticated');
  const r404 = await api('GET', '/api/events/00000000-0000-0000-0000-000000000000');
  assertError(r404, 404, 'not_found');
  const r400 = await api('POST', '/api/auth/register', { body: { email: 'bad', password: '123', name: '' } });
  assertError(r400, 400, 'validation_error');
});

test('C-036: error.code is a non-empty string on non-2xx responses', async () => {
  const res = await api('GET', '/api/me');
  assertError(res, 401, 'unauthenticated');
  assert.equal(typeof res.json.error.code, 'string');
});

test('C-037: error.message is a non-empty human-readable string on non-2xx responses', async () => {
  const res = await api('GET', '/api/me');
  assertError(res, 401, 'unauthenticated');
  assert.equal(typeof res.json.error.message, 'string');
  assert.ok(res.json.error.message.trim().length > 0);
});

test('C-038: invalid input returns HTTP 400', async () => {
  const res = await api('POST', '/api/auth/register', {
    body: { email: uniqueEmail('shortpw'), password: 'short', name: 'Test' },
  });
  assertError(res, 400, 'validation_error');
});

test('C-039: missing Authorization token returns 401 unauthenticated', async () => {
  const res = await api('GET', '/api/me');
  assertError(res, 401, 'unauthenticated');
});

test('C-040: invalid Authorization token returns 401 unauthenticated', async () => {
  const res = await api('GET', '/api/me', { token: 'not-a-valid-token-at-all' });
  assertError(res, 401, 'unauthenticated');
});

test('C-042: declined payment returns 402 payment_declined', async () => {
  const { owner, event, ticket_type } = await getShared();
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { res } = await payOrder(owner.token, order.id, DECLINED_CARD);
  assertError(res, 402, 'payment_declined');
});

test('C-043: authenticated member forbidden from action returns 403 forbidden', async () => {
  const { staff, outsider, org } = await getShared();
  const res = await api('POST', `/api/orgs/${org.id}/members`, {
    token: staff.token,
    body: { email: outsider.email, role: 'staff' },
  });
  assertError(res, 403, 'forbidden');
});

test('C-044: unknown resource returns 404 not_found', async () => {
  const { owner } = await getShared();
  const res = await api('GET', '/api/orgs/00000000-0000-4000-8000-000000000099', { token: owner.token });
  assertError(res, 404, 'not_found');
});

test('C-045: resource caller is not allowed to see returns 404 not_found', async () => {
  const { outsider, org } = await getShared();
  const res = await api('GET', `/api/orgs/${org.id}`, { token: outsider.token });
  assertError(res, 404, 'not_found');
});

test('C-046: state conflict returns 409', async () => {
  const { owner } = await getShared();
  const res = await api('POST', '/api/auth/register', {
    body: { email: owner.email, password: 'ValidPassword123!', name: 'Dup' },
  });
  assertError(res, 409, 'email_taken');
});

test('C-047: oversized upload returns 413 payload_too_large', async () => {
  const { owner, org, event } = await getShared();
  const bigCsv = 'email,name,ticket_type\n' + 'a@b.test,Name,GA\n'.repeat(70000);
  assert.ok(Buffer.byteLength(bigCsv) > 1048576);
  const fd = makeFormFile('file', 'big.csv', Buffer.from(bigCsv), 'text/csv');
  const res = await api('POST', `/api/orgs/${org.id}/events/${event.id}/attendees/import`, {
    token: owner.token,
    formData: fd,
  });
  assertError(res, 413, 'payload_too_large');
});

test('C-048: login rate limit returns 429 rate_limited', async () => {
  const email = uniqueEmail('rl48');
  for (let i = 0; i < 10; i++) {
    const r = await api('POST', '/api/auth/login', { body: { email, password: 'WrongPassword123!' } });
    assertError(r, 401, 'unauthenticated');
  }
  const r11 = await api('POST', '/api/auth/login', { body: { email, password: 'WrongPassword123!' } });
  assertError(r11, 429, 'rate_limited');
});

test('C-049: cross-tenant access never reveals existence of another tenant resource', async () => {
  const { outsider, org, event } = await getShared();
  const realOrg = await api('GET', `/api/orgs/${org.id}`, { token: outsider.token });
  const fakeOrg = await api('GET', '/api/orgs/00000000-0000-4000-8000-000000000123', { token: outsider.token });
  assertError(realOrg, 404, 'not_found');
  assertError(fakeOrg, 404, 'not_found');
  const realEv = await api('GET', `/api/orgs/${org.id}/events/${event.id}`, { token: outsider.token });
  assertError(realEv, 404, 'not_found');
});

test('C-050: cross-tenant action always returns 404, never 403', async () => {
  const { outsider, org, event } = await getShared();
  const routes = [
    ['POST', `/api/orgs/${org.id}/members`, { email: outsider.email, role: 'owner' }],
    ['GET', `/api/orgs/${org.id}/ledger`, undefined],
    ['POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, undefined],
    ['POST', `/api/orgs/${org.id}/webhooks`, { url: 'https://example.com/hook', events: ['order.paid'] }],
  ];
  for (const [m, p, b] of routes) {
    const res = await api(m, p, { token: outsider.token, body: b });
    assertError(res, 404, 'not_found');
  }
});

test('C-051: error precedence returns 401 before 404', async () => {
  const r1 = await api('GET', '/api/orgs/00000000-0000-4000-8000-000000000404', { token: 'invalid-token' });
  assertError(r1, 401, 'unauthenticated');
  const r2 = await api('POST', '/api/orgs/00000000-0000-4000-8000-000000000404/events', {
    token: 'invalid-token',
    body: { title: '' },
  });
  assertError(r2, 401, 'unauthenticated');
});

test('C-052: error precedence returns 404 before 403 and 400', async () => {
  const { outsider, org } = await getShared();
  // Non-member calling owner-only route with invalid body -> 404, not 403 or 400
  const r1 = await api('POST', `/api/orgs/${org.id}/members`, {
    token: outsider.token,
    body: { email: 'not-email', role: 'superadmin' },
  });
  assertError(r1, 404, 'not_found');
  // Non-member creating event with invalid body -> 404, not 400
  const r2 = await api('POST', `/api/orgs/${org.id}/events`, {
    token: outsider.token,
    body: { timezone: 'Invalid/Zone' },
  });
  assertError(r2, 404, 'not_found');
});

test('C-053: error precedence returns 403 before 400', async () => {
  const { staff, owner, org, event, ticket_type } = await getShared();
  // Staff calling owner-only route with invalid body -> 403, not 400
  const r1 = await api('POST', `/api/orgs/${org.id}/members`, {
    token: staff.token,
    body: { email: 'not-valid', role: 'invalid-role' },
  });
  assertError(r1, 403, 'forbidden');
  const r2 = await api('POST', `/api/orgs/${org.id}/webhooks`, {
    token: staff.token,
    body: { url: 'ftp://bad', events: [] },
  });
  assertError(r2, 403, 'forbidden');
  // Owner paying staff's order with invalid card -> 403, not 400 invalid_card
  const { order } = await createOrder(staff.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const r3 = await api('POST', `/api/orders/${order.id}/pay`, {
    token: owner.token,
    body: { card_number: '1234' },
  });
  assertError(r3, 403, 'forbidden');
});

test('C-054: error precedence returns 400 before 409', async () => {
  const { owner, org } = await setupPublishedEvent({ ticketType: { quantity: 1, max_per_order: 2 } });
  const { event: ev2, ticket_type: tt2 } = await setupPublishedEvent({ owner, org, ticketType: { quantity: 1, max_per_order: 1 } });
  // Sell out ev2
  const { res: buyRes, order: paidOrd } = await createOrder(owner.token, ev2.id, [{ ticket_type_id: tt2.id, quantity: 1 }]);
  assert.equal(buyRes.status, 201);
  await payOrder(owner.token, paidOrd.id, VALID_CARD);

  // Paying an already-paid order with an invalid card -> 400 invalid_card before 409 invalid_order_state
  const payBad = await payOrder(owner.token, paidOrd.id, '0000000000000000');
  assertError(payBad.res, 400, 'invalid_card');

  // Ordering more than max_per_order on a sold-out ticket type -> 400 max_per_order_exceeded before 409 sold_out
  const overMax = await createOrder(owner.token, ev2.id, [{ ticket_type_id: tt2.id, quantity: 2 }]);
  assertError(overMax.res, 400, 'max_per_order_exceeded');

  // Missing Idempotency-Key on a sold-out ticket type -> 400 validation_error before 409 sold_out
  const noKey = await createOrder(owner.token, ev2.id, [{ ticket_type_id: tt2.id, quantity: 1 }], null);
  assertError(noKey.res, 400, 'validation_error');

  // Registering with duplicate email AND too-short password -> 400 validation_error before 409 email_taken
  const dupBadPw = await api('POST', '/api/auth/register', {
    body: { email: owner.email, password: 'short', name: 'Bad' },
  });
  assertError(dupBadPw, 400, 'validation_error');
});

// Explicit error-code contract checks (C-055 .. C-084)
test('C-055: error codes match exact spec vocabulary', async () => {
  const r = await api('GET', '/api/me');
  assertError(r, 401, 'unauthenticated');
});

test('C-056: 400 uses validation_error code', async () => {
  const r = await api('POST', '/api/auth/register', { body: { email: 'not-an-email', password: 'short', name: '' } });
  assertError(r, 400, 'validation_error');
});

test('C-057: 400 DST gap uses invalid_local_time code', async () => {
  const { owner, org } = await getShared();
  const r = await api('POST', `/api/orgs/${org.id}/events`, {
    token: owner.token,
    body: {
      title: 'DST Gap',
      description: 'Test',
      timezone: 'America/Toronto',
      starts_at_local: '2027-03-14T02:30',
      ends_at_local: '2027-03-14T04:00',
    },
  });
  assertError(r, 400, 'invalid_local_time');
});

test('C-058: 400 unknown card uses invalid_card code', async () => {
  const { owner, event, ticket_type } = await getShared();
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { res } = await payOrder(owner.token, order.id, '4111111111111111');
  assertError(res, 400, 'invalid_card');
});

test('C-059: 400 exceeding max_per_order uses max_per_order_exceeded code', async () => {
  const { owner, event, ticket_type } = await getShared();
  const { res } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 3 }]);
  assertError(res, 400, 'max_per_order_exceeded');
});

test('C-060: 400 invalid cover image uses unsupported_media_type code', async () => {
  const { owner, org, event } = await getShared();
  const fd = makeFormFile('file', 'fake.png', Buffer.from('not an image'), 'image/png');
  const res = await api('PUT', `/api/orgs/${org.id}/events/${event.id}/cover`, {
    token: owner.token,
    formData: fd,
  });
  assertError(res, 400, 'unsupported_media_type');
});

test('C-061: 401 uses unauthenticated code', async () => {
  assertError(await api('GET', '/api/me'), 401, 'unauthenticated');
});

test('C-062: 402 uses payment_declined code', async () => {
  const { owner, event, ticket_type } = await getShared();
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { res } = await payOrder(owner.token, order.id, DECLINED_CARD);
  assertError(res, 402, 'payment_declined');
});

test('C-063: 403 uses forbidden code', async () => {
  const { staff, outsider, org } = await getShared();
  assertError(
    await api('POST', `/api/orgs/${org.id}/members`, {
      token: staff.token,
      body: { email: outsider.email, role: 'staff' },
    }),
    403,
    'forbidden',
  );
});

test('C-064: 404 uses not_found code', async () => {
  assertError(await api('GET', '/api/events/00000000-0000-4000-8000-000000000001'), 404, 'not_found');
});

test('C-065: 409 duplicate email uses email_taken code', async () => {
  const { owner } = await getShared();
  const r = await api('POST', '/api/auth/register', {
    body: { email: owner.email.toUpperCase(), password: 'ValidPassword123!', name: 'Dup' },
  });
  assertError(r, 409, 'email_taken');
});

test('C-066: 409 duplicate slug uses slug_taken code', async () => {
  const { owner, org } = await getShared();
  const r = await api('POST', '/api/orgs', { token: owner.token, body: { name: 'Other', slug: org.slug } });
  assertError(r, 409, 'slug_taken');
});

test('C-067: 409 duplicate member uses already_member code', async () => {
  const { owner, staff, org } = await getShared();
  const r = await api('POST', `/api/orgs/${org.id}/members`, {
    token: owner.token,
    body: { email: staff.email, role: 'owner' },
  });
  assertError(r, 409, 'already_member');
});

test('C-068: 409 removing last owner uses last_owner code', async () => {
  const { owner, org } = await getShared();
  const r = await api('DELETE', `/api/orgs/${org.id}/members/${owner.user.id}`, { token: owner.token });
  assertError(r, 409, 'last_owner');
});

test('C-069: 409 publishing event with no ticket types uses no_ticket_types code', async () => {
  const { owner, org } = await getShared();
  const { event } = await createEvent(owner.token, org.id);
  const r = await api('POST', `/api/orgs/${org.id}/events/${event.id}/publish`, { token: owner.token });
  assertError(r, 409, 'no_ticket_types');
});

test('C-070: 409 mutating cancelled event uses event_cancelled code', async () => {
  const { owner, org } = await getShared();
  const { event } = await createEvent(owner.token, org.id);
  const c = await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
  assert.equal(c.status, 200);
  const r = await api('PATCH', `/api/orgs/${org.id}/events/${event.id}`, {
    token: owner.token,
    body: { title: 'Nope' },
  });
  assertError(r, 409, 'event_cancelled');
});

test('C-071: 409 lowering quantity below sold+held uses quantity_below_sold code', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 5 } });
  await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 3 }]);
  const r = await api('PATCH', `/api/orgs/${org.id}/events/${event.id}/ticket-types/${ticket_type.id}`, {
    token: owner.token,
    body: { quantity: 2 },
  });
  assertError(r, 409, 'quantity_below_sold');
});

test('C-072: 409 insufficient inventory uses sold_out code', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 1 } });
  const r1 = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  assert.equal(r1.res.status, 201);
  const r2 = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  assertError(r2.res, 409, 'sold_out');
});

test('C-073: 409 ordering outside sales window uses sales_closed code', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({
    ticketType: { sales_start: '2028-01-01T00:00:00Z' },
  });
  const r = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  assertError(r.res, 409, 'sales_closed');
});

test('C-074: 409 mismatched idempotency body uses idempotency_conflict code', async () => {
  const { owner, event, ticket_type } = await getShared();
  const key = uniqueKey('c074');
  const r1 = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }], key);
  assert.equal(r1.res.status, 201);
  const r2 = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }], key);
  assertError(r2.res, 409, 'idempotency_conflict');
});

test('C-075: 409 paying non-pending order uses invalid_order_state code', async () => {
  const { owner, event, ticket_type } = await getShared();
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  await api('POST', `/api/orders/${order.id}/cancel`, { token: owner.token });
  const { res } = await payOrder(owner.token, order.id, VALID_CARD);
  assertError(res, 409, 'invalid_order_state');
});

test('C-076: 409 refunding already void ticket uses already_refunded code', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 5 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
  const { tickets } = await payOrder(owner.token, order.id);
  const rf1 = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('rf1') },
    body: { ticket_ids: [tickets[0].id] },
  });
  assert.equal(rf1.status, 201);
  const rf2 = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('rf2') },
    body: { ticket_ids: [tickets[0].id] },
  });
  assertError(rf2, 409, 'already_refunded');
});

test('C-077: 409 refunding checked-in ticket uses ticket_checked_in code', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 5 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(owner.token, order.id);
  const ci = await api('POST', `/api/orgs/${org.id}/events/${event.id}/check-in`, {
    token: owner.token,
    body: { code: tickets[0].code },
  });
  assert.equal(ci.status, 200);
  const rf = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('rf') },
    body: { ticket_ids: [tickets[0].id] },
  });
  assertError(rf, 409, 'ticket_checked_in');
});

test('C-078: 409 joining waitlist when remaining > 0 uses not_sold_out code', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 5 } });
  const r = await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, {
    token: owner.token,
  });
  assertError(r, 409, 'not_sold_out');
});

test('C-079: 409 joining waitlist twice uses already_on_waitlist code', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 1 } });
  await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const w = await registerUser();
  const j1 = await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: w.token });
  assert.equal(j1.status, 201);
  const j2 = await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: w.token });
  assertError(j2, 409, 'already_on_waitlist');
});

test('C-080: 409 duplicate check-in uses already_checked_in code', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 5 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(owner.token, order.id);
  const ci1 = await api('POST', `/api/orgs/${org.id}/events/${event.id}/check-in`, {
    token: owner.token,
    body: { code: tickets[0].code },
  });
  assert.equal(ci1.status, 200);
  const ci2 = await api('POST', `/api/orgs/${org.id}/events/${event.id}/check-in`, {
    token: owner.token,
    body: { code: tickets[0].code },
  });
  assertError(ci2, 409, 'already_checked_in');
});

test('C-081: 409 checking in void ticket uses ticket_void code', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 5 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(owner.token, order.id);
  await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('rf') },
    body: { ticket_ids: [tickets[0].id] },
  });
  const ci = await api('POST', `/api/orgs/${org.id}/events/${event.id}/check-in`, {
    token: owner.token,
    body: { code: tickets[0].code },
  });
  assertError(ci, 409, 'ticket_void');
});

test('C-082: 413 uses payload_too_large code', async () => {
  const { owner, org, event } = await getShared();
  const big = Buffer.alloc(5242881, 0x41);
  const fd = makeFormFile('file', 'big.png', big, 'image/png');
  const r = await api('PUT', `/api/orgs/${org.id}/events/${event.id}/cover`, {
    token: owner.token,
    formData: fd,
  });
  assertError(r, 413, 'payload_too_large');
});

test('C-083: 429 uses rate_limited code', async () => {
  const email = uniqueEmail('rl83');
  for (let i = 0; i < 10; i++) {
    await api('POST', '/api/auth/login', { body: { email, password: 'WrongPassword123!' } });
  }
  const r = await api('POST', '/api/auth/login', { body: { email, password: 'WrongPassword123!' } });
  assertError(r, 429, 'rate_limited');
});

test('C-084: generic 400 defaults to validation_error code', async () => {
  const { owner } = await getShared();
  const r = await api('POST', '/api/orgs', { token: owner.token, body: { name: 'Bad', slug: 'X' } });
  assertError(r, 400, 'validation_error');
});

// Malformed input robustness (C-555 .. C-558)
test('C-555: malformed JSON returns 4xx with standard error shape, never 5xx', async () => {
  const { owner, org } = await getShared();
  const r1 = await api('POST', '/api/auth/register', {
    rawBody: '{"email": "a@b.test", bad json',
    contentType: 'application/json',
  });
  assertError(r1, 400, 'validation_error');
  const r2 = await api('POST', `/api/orgs/${org.id}/events`, {
    token: owner.token,
    rawBody: 'not-json-at-all',
    contentType: 'application/json',
  });
  assertError(r2, 400, 'validation_error');
});

test('C-556: wrong field types return 400 validation_error, never 5xx', async () => {
  const { owner, org, event } = await getShared();
  const r1 = await api('POST', '/api/auth/register', {
    body: { email: 12345, password: ['a', 'b'], name: { nested: true } },
  });
  assertError(r1, 400, 'validation_error');
  const r2 = await api('POST', `/api/orgs/${org.id}/events/${event.id}/ticket-types`, {
    token: owner.token,
    body: { name: 'Bad Types', price_cents: '1000', quantity: '10', max_per_order: true },
  });
  assertError(r2, 400, 'validation_error');
  const r3 = await api('POST', `/api/events/${event.id}/orders`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('wt') },
    body: { items: 'not-an-array' },
  });
  assertError(r3, 400, 'validation_error');
});

test('C-557: huge strings return 4xx (400 or 413), never 5xx', async () => {
  const { owner } = await getShared();
  const huge = 'a'.repeat(1_100_000);
  const r1 = await api('POST', '/api/orgs', {
    token: owner.token,
    body: { name: huge, slug: uniqueSlug('huge') },
  });
  assert.ok(r1.status === 400 || r1.status === 413, `Expected 400 or 413, got ${r1.status}`);
  assertError(r1, r1.status, r1.status === 413 ? 'payload_too_large' : 'validation_error');

  const largeField = 'b'.repeat(200_000);
  const r2 = await api('POST', '/api/auth/register', {
    body: { email: uniqueEmail('huge'), password: 'ValidPassword123!', name: largeField },
  });
  assert.ok(r2.status >= 400 && r2.status < 500, `Expected 4xx for huge name, got ${r2.status}`);
  assertError(r2, r2.status);
});

test('C-558: unexpected extra fields are tolerated or rejected with 4xx, never 5xx', async () => {
  const { owner, org } = await getShared();
  const r = await api('POST', `/api/orgs/${org.id}/events`, {
    token: owner.token,
    body: {
      title: 'Extra Fields Event',
      description: 'Desc',
      timezone: 'UTC',
      starts_at_local: '2028-07-01T10:00',
      ends_at_local: '2028-07-01T12:00',
      unexpected_admin_flag: true,
      status: 'published',
      __proto__: { polluted: true },
    },
  });
  assert.ok(r.status === 201 || (r.status >= 400 && r.status < 500), `Unexpected status ${r.status}`);
  if (r.status === 201) {
    assert.equal(r.json.event.status, 'draft', 'unknown status field must not override draft status');
  }
});
