import test from 'node:test';
import assert from 'node:assert/strict';
import {
  api,
  assertError,
  createOrder,
  DECLINED_CARD,
  holderEmailOf,
  payOrder,
  registerUser,
  setupPublishedEvent,
  VALID_CARD,
} from './lib/client.mjs';

test('C-340: card 4242424242424242 succeeds payment', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 2500, quantity: 10 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { res, order: paid } = await payOrder(owner.token, order.id, VALID_CARD);
  assert.equal(res.status, 200);
  assert.equal(paid.status, 'paid');
});

test('C-341: card 4000000000000002 returns 402 payment_declined', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent();
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { res } = await payOrder(owner.token, order.id, DECLINED_CARD);
  assertError(res, 402, 'payment_declined');
});

test('C-342: declined payment leaves order pending so it can be paid afterwards', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent();
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const dec = await payOrder(owner.token, order.id, DECLINED_CARD);
  assertError(dec.res, 402, 'payment_declined');
  const getAfter = await api('GET', `/api/orders/${order.id}`, { token: owner.token });
  assert.equal(getAfter.json.order.status, 'pending');
  assert.equal(getAfter.json.tickets.length, 0);
  // Can now pay with valid card
  const ok = await payOrder(owner.token, order.id, VALID_CARD);
  assert.equal(ok.res.status, 200);
  assert.equal(ok.order.status, 'paid');
});

test('C-343: any card number other than 4242... and 4000...0002 returns 400 invalid_card', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent();
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  for (const bad of ['4111111111111111', '4242', '', '4242-4242-4242-4242', 'notacard']) {
    const r = await payOrder(owner.token, order.id, bad);
    assertError(r.res, 400, 'invalid_card');
  }
});

test('C-344: paying a non-pending order (paid or cancelled) returns 409 invalid_order_state', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 10 } });
  const { order: oPaid } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  assert.equal((await payOrder(owner.token, oPaid.id, VALID_CARD)).res.status, 200);
  assertError((await payOrder(owner.token, oPaid.id, VALID_CARD)).res, 409, 'invalid_order_state');

  const { order: oCan } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  await api('POST', `/api/orders/${oCan.id}/cancel`, { token: owner.token });
  assertError((await payOrder(owner.token, oCan.id, VALID_CARD)).res, 409, 'invalid_order_state');
});

test('C-347: full card number is never stored or returned in any order response', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent();
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const pay = await payOrder(owner.token, order.id, VALID_CARD);
  assert.equal(pay.res.status, 200);
  assert.ok(!pay.res.text.includes(VALID_CARD), 'pay response leaked full card number');
  const getOrd = await api('GET', `/api/orders/${order.id}`, { token: owner.token });
  assert.ok(!getOrd.text.includes(VALID_CARD), 'GET order leaked full card number');
  const myOrds = await api('GET', '/api/me/orders', { token: owner.token });
  assert.ok(!myOrds.text.includes(VALID_CARD), 'GET /me/orders leaked full card number');
  const orgOrds = await api('GET', `/api/orgs/${org.id}/orders`, { token: owner.token });
  assert.ok(!orgOrds.text.includes(VALID_CARD), 'GET /orgs/{id}/orders leaked full card number');
});

test('C-349: order exposes at most card_last4 (4242) and never full card number', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent();
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { order: paid } = await payOrder(owner.token, order.id, VALID_CARD);
  if (paid.card_last4 !== undefined && paid.card_last4 !== null) {
    assert.equal(paid.card_last4, '4242');
  }
  assert.ok(!JSON.stringify(paid).includes(VALID_CARD));
});

test('C-551: full card numbers never appear in API responses (including declined card errors)', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent();
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const dec = await payOrder(owner.token, order.id, DECLINED_CARD);
  assertError(dec.res, 402, 'payment_declined');
  assert.ok(!dec.res.text.includes(DECLINED_CARD), 'error response leaked declined card number');
  const bad = await payOrder(owner.token, order.id, '4111222233334444');
  assertError(bad.res, 400, 'invalid_card');
  assert.ok(!bad.res.text.includes('4111222233334444'), 'error response leaked invalid card number');
});

test('C-350: successful payment writes exactly one payment ledger entry for the order total', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1750, quantity: 10 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 3 }]);
  const { res } = await payOrder(owner.token, order.id, VALID_CARD);
  assert.equal(res.status, 200);
  const led = await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token });
  assert.equal(led.status, 200);
  assert.equal(led.json.items.length, 1);
  assert.equal(led.json.items[0].type, 'payment');
  assert.equal(led.json.items[0].amount_cents, 5250);
  assert.equal(led.json.items[0].order_id ?? led.json.items[0].order, order.id);
});

test('C-351: successful payment issues one ticket per unit bought', async () => {
  const { owner, org, event, ticket_type: tt1 } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 10 } });
  const { ticket_type: tt2 } = await api('POST', `/api/orgs/${org.id}/events/${event.id}/ticket-types`, {
    token: owner.token,
    body: { name: 'VIP', price_cents: 3000, quantity: 10 },
  }).then((r) => r.json);
  const { order } = await createOrder(owner.token, event.id, [
    { ticket_type_id: tt1.id, quantity: 2 },
    { ticket_type_id: tt2.id, quantity: 3 },
  ]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
  assert.equal(tickets.length, 5);
  assert.equal(new Set(tickets.map((t) => t.id)).size, 5);
  assert.equal(new Set(tickets.map((t) => t.code)).size, 5);
});

test('C-356: cancelling a pending order releases its inventory immediately', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 5 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 3 }]);
  assert.equal((await api('GET', `/api/events/${event.id}`)).json.ticket_types[0].remaining, 2);
  const c = await api('POST', `/api/orders/${order.id}/cancel`, { token: owner.token });
  assert.equal(c.status, 200);
  assert.equal(c.json.order.status, 'cancelled');
  assert.equal((await api('GET', `/api/events/${event.id}`)).json.ticket_types[0].remaining, 5);
});

test('C-357: cancelling an order that is not pending returns 409 invalid_order_state', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 10 } });
  const { order: o1 } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  await payOrder(owner.token, o1.id, VALID_CARD);
  assertError(await api('POST', `/api/orders/${o1.id}/cancel`, { token: owner.token }), 409, 'invalid_order_state');

  const { order: o2 } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  assert.equal((await api('POST', `/api/orders/${o2.id}/cancel`, { token: owner.token })).status, 200);
  assertError(await api('POST', `/api/orders/${o2.id}/cancel`, { token: owner.token }), 409, 'invalid_order_state');
});

test('C-358: inventory released by order cancellation goes to the waitlist first', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 1, price_cents: 1000 } });
  const waitlister = await registerUser();
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const j = await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: waitlister.token });
  assert.equal(j.status, 201);
  await api('POST', `/api/orders/${order.id}/cancel`, { token: owner.token });
  // Inventory went to waitlister, so remaining is still 0 and waitlister has a pending order
  assert.equal((await api('GET', `/api/events/${event.id}`)).json.ticket_types[0].remaining, 0);
  const wOrders = await api('GET', '/api/me/orders', { token: waitlister.token });
  assert.equal(wOrders.json.items.length, 1);
  assert.equal(wOrders.json.items[0].status, 'pending');
});

// Ticket code entropy & holder_email (C-359 .. C-363)
function estimateCodeBits(code) {
  // Strip hyphens/underscores/prefixes only if clearly UUID-like; estimate bits per char by alphabet
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(code)) {
    return 122; // UUIDv4 has 122 random bits — note spec says >= 128 bits!
  }
  const s = code.replace(/[-_]/g, '');
  if (/^[0-9a-f]+$/i.test(s)) return s.length * 4;
  if (/^[0-9A-Za-z+/=]+$/.test(code)) return Math.floor(code.replace(/=+$/, '').length * 6);
  return s.length * 5;
}

test('C-359: each issued ticket has a non-empty code field', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent();
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
  for (const t of tickets) {
    assert.equal(typeof t.code, 'string');
    assert.ok(t.code.length > 0);
  }
});

test('C-360: ticket codes have at least 128 bits of randomness', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 10 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 5 }]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
  for (const t of tickets) {
    const bits = estimateCodeBits(t.code);
    assert.ok(
      bits >= 128,
      `Ticket code "${t.code}" appears to have only ~${bits} bits of entropy (spec requires >= 128 bits)`,
    );
  }
});

test('C-361: ticket codes are not guessable (distinct, high character diversity)', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 10 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 6 }]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
  const codes = tickets.map((t) => t.code);
  assert.equal(new Set(codes).size, 6);
  for (const c of codes) {
    assert.ok(!c.includes(order.id), 'ticket code must not derive directly from order id');
    assert.ok(!c.includes(event.id), 'ticket code must not derive directly from event id');
    assert.ok(new Set(c).size >= 6, `ticket code "${c}" has suspiciously low character diversity`);
  }
});

test('C-362: ticket codes are not sequential', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 10 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 5 }]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
  const codes = tickets.map((t) => t.code);
  for (let i = 1; i < codes.length; i++) {
    assert.ok(!/^\d+$/.test(codes[i]), 'ticket code must not be numeric');
    // Must not share a long constant prefix leaving only a tiny suffix
    const prefixLen = Math.floor(codes[i].length * 0.75);
    assert.notEqual(
      codes[i - 1].slice(0, prefixLen),
      codes[i].slice(0, prefixLen),
      `ticket codes appear sequential: ${codes[i - 1]} vs ${codes[i]}`,
    );
  }
});

test('C-363: ticket holder_email defaults to the buyer email', async () => {
  const { event, ticket_type } = await setupPublishedEvent();
  const buyer = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);
  for (const t of tickets) {
    assert.equal(holderEmailOf(t).toLowerCase(), buyer.email.toLowerCase());
  }
});
