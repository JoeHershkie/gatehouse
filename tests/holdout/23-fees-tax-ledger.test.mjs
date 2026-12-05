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
  createPromoCode,
  createTeam,
  createTicketType,
  makeFormFile,
  payOrder,
  publishEvent,
  registerUser,
  setupPublishedEvent,
  uniqueKey,
  VALID_CARD,
} from './lib/client.mjs';

// ============================================================================
// Fees and Tax: New Fields (C-744 .. C-751)
// ============================================================================

test('C-744: ticket type fee_cents range is 0 to 100,000,000 (outside or non-integer returns 400)', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  for (const bad of [-1, 100_000_001, 12.5, '100']) {
    assertError(
      await api('POST', `/api/orgs/${org.id}/events/${event.id}/ticket-types`, {
        token: owner.token,
        body: { name: 'BadFee', price_cents: 1000, quantity: 5, fee_cents: bad },
      }),
      400,
      'validation_error',
    );
  }
  const { ticket_type: tMin } = await createTicketType(owner.token, org.id, event.id, { fee_cents: 0 });
  const { ticket_type: tMax } = await createTicketType(owner.token, org.id, event.id, { fee_cents: 100_000_000 });
  assert.equal(tMin.fee_cents, 0);
  assert.equal(tMax.fee_cents, 100_000_000);

  // Also validated on PATCH
  assertError(
    await api('PATCH', `/api/orgs/${org.id}/events/${event.id}/ticket-types/${tMin.id}`, {
      token: owner.token,
      body: { fee_cents: -1 },
    }),
    400,
    'validation_error',
  );
  assertError(
    await api('PATCH', `/api/orgs/${org.id}/events/${event.id}/ticket-types/${tMin.id}`, {
      token: owner.token,
      body: { fee_cents: 100_000_001 },
    }),
    400,
    'validation_error',
  );
});

test('C-745: ticket type fee_cents defaults to 0 when omitted', async () => {
  const { ticket_type } = await setupPublishedEvent();
  assert.equal(ticket_type.fee_cents, 0);
});

test('C-746: ticket type fee_cents is settable on create', async () => {
  const { ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 2000, fee_cents: 350 } });
  assert.equal(ticket_type.fee_cents, 350);
});

test('C-747: ticket type fee_cents is settable on PATCH', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { fee_cents: 100 } });
  const r = await api('PATCH', `/api/orgs/${org.id}/events/${event.id}/ticket-types/${ticket_type.id}`, {
    token: owner.token,
    body: { fee_cents: 475 },
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.ticket_type.fee_cents, 475);
});

test('C-748: event tax_rate_bps range is 0 to 2,500 (outside or non-integer returns 400)', async () => {
  const owner = await registerUser();
  const { org } = await createOrg(owner.token);
  for (const bad of [-1, 2501, 13.5, '1300']) {
    assertError(
      await api('POST', `/api/orgs/${org.id}/events`, {
        token: owner.token,
        body: {
          title: 'BadTax',
          timezone: 'America/Toronto',
          starts_at_local: '2028-06-15T18:00',
          ends_at_local: '2028-06-15T22:00',
          tax_rate_bps: bad,
        },
      }),
      400,
      'validation_error',
    );
  }
  const { event: eMin } = await createEvent(owner.token, org.id, { tax_rate_bps: 0 });
  const { event: eMax } = await createEvent(owner.token, org.id, { tax_rate_bps: 2500 });
  assert.equal(eMin.tax_rate_bps, 0);
  assert.equal(eMax.tax_rate_bps, 2500);

  // Also validated on PATCH
  assertError(
    await api('PATCH', `/api/orgs/${org.id}/events/${eMin.id}`, { token: owner.token, body: { tax_rate_bps: -1 } }),
    400,
    'validation_error',
  );
  assertError(
    await api('PATCH', `/api/orgs/${org.id}/events/${eMin.id}`, { token: owner.token, body: { tax_rate_bps: 2501 } }),
    400,
    'validation_error',
  );
});

test('C-749: event tax_rate_bps defaults to 0 when omitted', async () => {
  const { event } = await setupPublishedEvent();
  assert.equal(event.tax_rate_bps, 0);
});

test('C-750: event tax_rate_bps is settable on create', async () => {
  const { event } = await setupPublishedEvent({ event: { tax_rate_bps: 1300 } });
  assert.equal(event.tax_rate_bps, 1300);
});

test('C-751: event tax_rate_bps is settable on PATCH', async () => {
  const { owner, org, event } = await setupPublishedEvent({ event: { tax_rate_bps: 500 } });
  const r = await api('PATCH', `/api/orgs/${org.id}/events/${event.id}`, {
    token: owner.token,
    body: { tax_rate_bps: 1498 },
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.event.tax_rate_bps, 1498);
});

// ============================================================================
// What a Ticket Costs (C-752 .. C-771)
// ============================================================================

test('C-752: issued tickets carry price_paid_cents, fee_cents, and tax_cents frozen from order creation', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({
    event: { tax_rate_bps: 1000 },
    ticketType: { price_cents: 2000, fee_cents: 300, quantity: 10 },
  });
  const buyer = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);

  // Mutate event tax and ticket type price/fee BEFORE payment
  await api('PATCH', `/api/orgs/${org.id}/events/${event.id}`, { token: owner.token, body: { tax_rate_bps: 2000 } });
  await api('PATCH', `/api/orgs/${org.id}/events/${event.id}/ticket-types/${ticket_type.id}`, {
    token: owner.token,
    body: { price_cents: 9999, fee_cents: 999 },
  });

  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);
  assert.equal(tickets.length, 1);
  assert.equal(tickets[0].price_paid_cents, 2000);
  assert.equal(tickets[0].fee_cents, 300);
  assert.equal(tickets[0].tax_cents, 230); // (2000+300)*10% = 230
});

test('C-753: ticket price_paid_cents equals ticket_type price_cents minus promo discount', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({
    ticketType: { price_cents: 2500, fee_cents: 100, quantity: 10 },
  });
  await createPromoCode(owner.token, org.id, event.id, {
    code: 'OFF-400',
    discount_type: 'amount',
    discount_value: 400,
  });
  const buyer = await registerUser();
  const { order } = await createOrder(
    buyer.token,
    event.id,
    [{ ticket_type_id: ticket_type.id, quantity: 1 }],
    uniqueKey('pp'),
    { promo_code: 'OFF-400' },
  );
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);
  assert.equal(tickets[0].price_paid_cents, 2100);
  assert.equal(tickets[0].price_cents, 2500);
});

test('C-754: ticket fee_cents equals ticket_type fee_cents', async () => {
  const { event, ticket_type } = await setupPublishedEvent({
    ticketType: { price_cents: 1500, fee_cents: 275, quantity: 10 },
  });
  const buyer = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);
  for (const t of tickets) {
    assert.equal(t.fee_cents, 275);
  }
});

test('C-755: promo codes never discount fees (even 100% percent or huge amount promo)', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({
    event: { tax_rate_bps: 1000 },
    ticketType: { price_cents: 1000, fee_cents: 250, quantity: 10 },
  });
  await createPromoCode(owner.token, org.id, event.id, {
    code: 'FULL-100',
    discount_type: 'percent',
    discount_value: 100,
  });
  await createPromoCode(owner.token, org.id, event.id, {
    code: 'HUGE-AMT',
    discount_type: 'amount',
    discount_value: 50000,
  });

  for (const code of ['FULL-100', 'HUGE-AMT']) {
    const buyer = await registerUser();
    const { res, order } = await createOrder(
      buyer.token,
      event.id,
      [{ ticket_type_id: ticket_type.id, quantity: 1 }],
      uniqueKey(code),
      { promo_code: code },
    );
    assert.equal(res.status, 201);
    assert.equal(order.status, 'pending');
    assert.equal(order.subtotal_cents, 1000);
    assert.equal(order.discount_cents, 1000);
    assert.equal(order.fees_cents, 250);
    assert.equal(order.tax_cents, 25); // (0 + 250) * 1000 / 10000 = 25
    assert.equal(order.total_cents, 275);
  }
});

test('C-756: tax_cents per ticket is (price_paid_cents + fee_cents) * tax_rate_bps / 10,000 rounded per ticket', async () => {
  // Per-ticket rounding vs order-level rounding:
  // price=100, fee=0, bps=40 -> 0.4 per ticket -> 0 per ticket (2 tickets = 0, NOT 1)
  const { event: e1, ticket_type: tt1 } = await setupPublishedEvent({
    event: { tax_rate_bps: 40 },
    ticketType: { price_cents: 100, fee_cents: 0, quantity: 10 },
  });
  const b1 = await registerUser();
  const { order: o1 } = await createOrder(b1.token, e1.id, [{ ticket_type_id: tt1.id, quantity: 2 }]);
  assert.equal(o1.tax_cents, 0);

  // price=100, fee=0, bps=60 -> 0.6 per ticket -> 1 per ticket (2 tickets = 2, NOT 1)
  const { event: e2, ticket_type: tt2 } = await setupPublishedEvent({
    event: { tax_rate_bps: 60 },
    ticketType: { price_cents: 100, fee_cents: 0, quantity: 10 },
  });
  const { order: o2 } = await createOrder(b1.token, e2.id, [{ ticket_type_id: tt2.id, quantity: 2 }]);
  assert.equal(o2.tax_cents, 2);

  // With discount + fee: price=1000, discount=200 -> price_paid=800, fee=150 -> base=950, bps=1300 -> 123.5 -> 124
  const { owner, org, event: e3, ticket_type: tt3 } = await setupPublishedEvent({
    event: { tax_rate_bps: 1300 },
    ticketType: { price_cents: 1000, fee_cents: 150, quantity: 10 },
  });
  await createPromoCode(owner.token, org.id, e3.id, { code: 'TAX-200', discount_type: 'amount', discount_value: 200 });
  const { order: o3 } = await createOrder(b1.token, e3.id, [{ ticket_type_id: tt3.id, quantity: 1 }], uniqueKey('tx3'), {
    promo_code: 'TAX-200',
  });
  assert.equal(o3.tax_cents, 124);
  const { tickets } = await payOrder(b1.token, o3.id, VALID_CARD);
  assert.equal(tickets[0].tax_cents, 124);
});

test('C-757: tax_cents rounds exact halves UP (including even halves like 0.5 -> 1 and 2.5 -> 3)', async () => {
  // Test both 0.5 -> 1 and 2.5 -> 3 (catches banker's rounding!) and 0.49 -> 0
  const cases = [
    { price: 100, fee: 0, bps: 50, expectedTax: 1 },   // 0.5 -> 1
    { price: 100, fee: 0, bps: 250, expectedTax: 3 },  // 2.5 -> 3 (banker's rounding would give 2)
    { price: 100, fee: 100, bps: 125, expectedTax: 3 }, // 2.5 -> 3
    { price: 100, fee: 0, bps: 49, expectedTax: 0 },   // 0.49 -> 0
  ];
  const buyer = await registerUser();
  for (const c of cases) {
    const { event, ticket_type } = await setupPublishedEvent({
      event: { tax_rate_bps: c.bps },
      ticketType: { price_cents: c.price, fee_cents: c.fee, quantity: 5 },
    });
    const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
    assert.equal(
      order.tax_cents,
      c.expectedTax,
      `Failed half-up tax for price=${c.price} fee=${c.fee} bps=${c.bps}: got ${order.tax_cents}, want ${c.expectedTax}`,
    );
  }
});

test('C-758: percent promo discount rounds DOWN per ticket (floor(price_cents * discount_value / 100))', async () => {
  // price=333, 10% -> floor(33.3) = 33 -> 3 tickets = 99 (order-level would be floor(99.9)=99, so also test 999 * 15% = 149.85 -> 149, 2 tickets = 298 vs order-level 299)
  const { owner, org, event, ticket_type } = await setupPublishedEvent({
    ticketType: { price_cents: 999, fee_cents: 0, quantity: 10 },
  });
  await createPromoCode(owner.token, org.id, event.id, {
    code: 'FLOOR-15',
    discount_type: 'percent',
    discount_value: 15,
  });
  const buyer = await registerUser();
  const { order } = await createOrder(
    buyer.token,
    event.id,
    [{ ticket_type_id: ticket_type.id, quantity: 2 }],
    uniqueKey('fl15'),
    { promo_code: 'FLOOR-15' },
  );
  assert.equal(order.discount_cents, 298); // 2 * floor(149.85) = 2 * 149 = 298
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);
  for (const t of tickets) {
    assert.equal(t.price_paid_cents, 850); // 999 - 149
  }
});

test('C-759: amount promo discount is capped at price_cents per ticket', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({
    ticketType: { price_cents: 500, fee_cents: 0, quantity: 10 },
  });
  await createPromoCode(owner.token, org.id, event.id, {
    code: 'CAP-1000',
    discount_type: 'amount',
    discount_value: 1000,
  });
  const buyer = await registerUser();
  const { order, tickets } = await createOrder(
    buyer.token,
    event.id,
    [{ ticket_type_id: ticket_type.id, quantity: 2 }],
    uniqueKey('cap'),
    { promo_code: 'CAP-1000' },
  );
  assert.equal(order.subtotal_cents, 1000);
  assert.equal(order.discount_cents, 1000); // capped at 500 per ticket, never 2000
  assert.equal(order.total_cents, 0);
  assert.equal(tickets[0].price_paid_cents, 0);
});

test('C-760: promo discount applies only to tickets of eligible ticket types in a mixed order', async () => {
  const { owner, org, event, ticket_type: ttA } = await setupPublishedEvent({
    event: { tax_rate_bps: 1000 },
    ticketType: { name: 'Elig', price_cents: 1000, fee_cents: 100, quantity: 10 },
  });
  const { ticket_type: ttB } = await createTicketType(owner.token, org.id, event.id, {
    name: 'Inelig',
    price_cents: 2000,
    fee_cents: 200,
    quantity: 10,
  });
  await createPromoCode(owner.token, org.id, event.id, {
    code: 'ONLY-ELIG',
    discount_type: 'amount',
    discount_value: 500,
    ticket_type_ids: [ttA.id],
  });
  const buyer = await registerUser();
  const { order } = await createOrder(
    buyer.token,
    event.id,
    [
      { ticket_type_id: ttA.id, quantity: 1 },
      { ticket_type_id: ttB.id, quantity: 1 },
    ],
    uniqueKey('mix'),
    { promo_code: 'ONLY-ELIG' },
  );
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);
  const tA = tickets.find((t) => t.ticket_type_id === ttA.id);
  const tB = tickets.find((t) => t.ticket_type_id === ttB.id);
  assert.equal(tA.price_paid_cents, 500);
  assert.equal(tA.tax_cents, 60); // (500+100)*10%
  assert.equal(tB.price_paid_cents, 2000);
  assert.equal(tB.tax_cents, 220); // (2000+200)*10%
});

test('C-761: orders return subtotal_cents, discount_cents, fees_cents, tax_cents, and total_cents', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({
    event: { tax_rate_bps: 1300 },
    ticketType: { price_cents: 3000, fee_cents: 200, quantity: 10 },
  });
  await createPromoCode(owner.token, org.id, event.id, { code: 'F761', discount_type: 'amount', discount_value: 500 });
  const buyer = await registerUser();
  const { order } = await createOrder(
    buyer.token,
    event.id,
    [{ ticket_type_id: ticket_type.id, quantity: 2 }],
    uniqueKey('f761'),
    { promo_code: 'F761' },
  );
  for (const k of ['subtotal_cents', 'discount_cents', 'fees_cents', 'tax_cents', 'total_cents']) {
    assert.ok(Number.isInteger(order[k]), `order.${k} must be an integer, got ${order[k]}`);
  }
  assert.equal(order.subtotal_cents, 6000);
  assert.equal(order.discount_cents, 1000);
  assert.equal(order.fees_cents, 400);
  // per ticket: (2500+200)*1300/10000 = 351 -> 2 tickets = 702
  assert.equal(order.tax_cents, 702);
  assert.equal(order.total_cents, 6102);
});

test('C-762: order total_cents equals subtotal_cents - discount_cents + fees_cents + tax_cents', async () => {
  const { owner, org, event, ticket_type: tt1 } = await setupPublishedEvent({
    event: { tax_rate_bps: 825 },
    ticketType: { price_cents: 1750, fee_cents: 125, quantity: 10 },
  });
  const { ticket_type: tt2 } = await createTicketType(owner.token, org.id, event.id, {
    price_cents: 4200,
    fee_cents: 300,
    quantity: 10,
  });
  await createPromoCode(owner.token, org.id, event.id, { code: 'ID-762', discount_type: 'percent', discount_value: 12 });
  const buyer = await registerUser();
  const { order } = await createOrder(
    buyer.token,
    event.id,
    [
      { ticket_type_id: tt1.id, quantity: 3 },
      { ticket_type_id: tt2.id, quantity: 2 },
    ],
    uniqueKey('i762'),
    { promo_code: 'ID-762' },
  );
  assert.equal(
    order.total_cents,
    order.subtotal_cents - order.discount_cents + order.fees_cents + order.tax_cents,
  );
});

test('C-763: each order money field equals the sum over the order tickets', async () => {
  const { owner, org, event, ticket_type: tt1 } = await setupPublishedEvent({
    event: { tax_rate_bps: 775 },
    ticketType: { price_cents: 1333, fee_cents: 99, quantity: 10 },
  });
  const { ticket_type: tt2 } = await createTicketType(owner.token, org.id, event.id, {
    price_cents: 2777,
    fee_cents: 155,
    quantity: 10,
  });
  await createPromoCode(owner.token, org.id, event.id, { code: 'SUM-763', discount_type: 'percent', discount_value: 17 });
  const buyer = await registerUser();
  const { order } = await createOrder(
    buyer.token,
    event.id,
    [
      { ticket_type_id: tt1.id, quantity: 2 },
      { ticket_type_id: tt2.id, quantity: 3 },
    ],
    uniqueKey('s763'),
    { promo_code: 'SUM-763' },
  );
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);
  const sumSubtotal = tickets.reduce((s, t) => s + t.price_cents, 0);
  const sumPaid = tickets.reduce((s, t) => s + t.price_paid_cents, 0);
  const sumFees = tickets.reduce((s, t) => s + t.fee_cents, 0);
  const sumTax = tickets.reduce((s, t) => s + t.tax_cents, 0);

  assert.equal(order.subtotal_cents, sumSubtotal);
  assert.equal(order.subtotal_cents - order.discount_cents, sumPaid);
  assert.equal(order.fees_cents, sumFees);
  assert.equal(order.tax_cents, sumTax);
  assert.equal(order.total_cents, sumPaid + sumFees + sumTax);
});

test('C-764: replaces C-419: promoted waitlist order is paid at once only when total_cents is 0 (price 0 with fee is pending)', async () => {
  // Price 0 + fee 200 -> NOT free -> promoted waitlist order MUST be pending!
  const { owner, org, event, ticket_type } = await setupPublishedEvent({
    event: { tax_rate_bps: 1000 },
    ticketType: { price_cents: 0, fee_cents: 200, quantity: 1 },
  });
  const b1 = await registerUser();
  const w1 = await registerUser();
  const { order: o1 } = await createOrder(b1.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  assert.equal(o1.status, 'pending');
  assert.equal(o1.total_cents, 220);

  assert.equal(
    (await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: w1.token })).status,
    201,
  );
  assert.equal((await api('POST', `/api/orders/${o1.id}/cancel`, { token: b1.token })).status, 200);

  const wOrds = (await api('GET', '/api/me/orders', { token: w1.token })).json.items;
  assert.equal(wOrds.length, 1);
  assert.equal(wOrds[0].status, 'pending');
  assert.equal(wOrds[0].fees_cents, 200);
  assert.equal(wOrds[0].tax_cents, 20);
  assert.equal(wOrds[0].total_cents, 220);
});

test('C-765: replaces C-571: free promoted waitlist order (total_cents 0) is paid immediately with ticket and no payment ledger entry', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({
    event: { tax_rate_bps: 1300 },
    ticketType: { price_cents: 0, fee_cents: 0, quantity: 1 },
  });
  const b1 = await registerUser();
  const w1 = await registerUser();
  const { order: o1, tickets } = await createOrder(b1.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  assert.equal(o1.status, 'paid');

  assert.equal(
    (await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: w1.token })).status,
    201,
  );
  const rf = await api('POST', `/api/orgs/${org.id}/orders/${o1.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('c765') },
    body: { ticket_ids: [tickets[0].id] },
  });
  assert.equal(rf.status, 201);

  const wOrds = (await api('GET', '/api/me/orders', { token: w1.token })).json.items;
  assert.equal(wOrds.length, 1);
  assert.equal(wOrds[0].status, 'paid');
  assert.equal(wOrds[0].total_cents, 0);
  const wTix = (await api('GET', '/api/me/tickets', { token: w1.token })).json.items;
  assert.equal(wTix.length, 1);
  assert.ok(wTix[0].code);

  const led = await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token });
  assert.equal(led.json.items.filter((e) => e.type === 'payment').length, 0);
});

test('C-766: order discounted to total_cents 0 by promo code is created paid immediately with tickets and no ledger entry', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({
    event: { tax_rate_bps: 1300 },
    ticketType: { price_cents: 2500, fee_cents: 0, quantity: 10 },
  });
  await createPromoCode(owner.token, org.id, event.id, {
    code: 'FREE-100',
    discount_type: 'percent',
    discount_value: 100,
  });
  const buyer = await registerUser();
  const { res, order, tickets } = await createOrder(
    buyer.token,
    event.id,
    [{ ticket_type_id: ticket_type.id, quantity: 2 }],
    uniqueKey('free100'),
    { promo_code: 'FREE-100' },
  );
  assert.equal(res.status, 201);
  assert.equal(order.status, 'paid');
  assert.equal(order.total_cents, 0);
  assert.equal(order.expires_at, null);
  assert.equal(tickets.length, 2);
  assert.ok(tickets[0].code);

  const led = await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token });
  assert.equal(led.json.items.length, 0);
});

test('C-767: ticket with price_cents 0 but fee_cents > 0 creates a pending order (not free)', async () => {
  const { event, ticket_type } = await setupPublishedEvent({
    ticketType: { price_cents: 0, fee_cents: 150, quantity: 10 },
  });
  const buyer = await registerUser();
  const { res, order, tickets } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  assert.equal(res.status, 201);
  assert.equal(order.status, 'pending');
  assert.equal(order.subtotal_cents, 0);
  assert.equal(order.fees_cents, 150);
  assert.equal(order.total_cents, 150);
  assert.deepEqual(tickets, []);
  assert.ok(order.expires_at);
});

test('C-768: changing ticket type price or fee, or event tax rate, never changes existing orders', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({
    event: { tax_rate_bps: 1000 },
    ticketType: { price_cents: 2000, fee_cents: 200, quantity: 10 },
  });
  const buyer = await registerUser();
  const { order: pending } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { order: paid } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  await payOrder(buyer.token, paid.id, VALID_CARD);

  await api('PATCH', `/api/orgs/${org.id}/events/${event.id}`, { token: owner.token, body: { tax_rate_bps: 2500 } });
  await api('PATCH', `/api/orgs/${org.id}/events/${event.id}/ticket-types/${ticket_type.id}`, {
    token: owner.token,
    body: { price_cents: 8000, fee_cents: 900 },
  });

  const pAfter = (await api('GET', `/api/orders/${pending.id}`, { token: buyer.token })).json.order;
  const dAfter = (await api('GET', `/api/orders/${paid.id}`, { token: buyer.token })).json.order;
  for (const o of [pAfter, dAfter]) {
    assert.equal(o.subtotal_cents, 2000);
    assert.equal(o.fees_cents, 200);
    assert.equal(o.tax_cents, 220);
    assert.equal(o.total_cents, 2420);
  }
});

test('C-769: public event detail includes fee_cents on ticket_types', async () => {
  const { event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1200, fee_cents: 175 } });
  const pub = await api('GET', `/api/events/${event.id}`);
  assert.equal(pub.status, 200);
  const tt = pub.json.ticket_types.find((x) => x.id === ticket_type.id);
  assert.ok(tt);
  assert.equal(tt.fee_cents, 175);
});

test('C-770: public event list and detail include tax_rate_bps', async () => {
  const { event } = await setupPublishedEvent({ event: { tax_rate_bps: 1300 } });
  const detail = await api('GET', `/api/events/${event.id}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.json.event.tax_rate_bps, 1300);

  const list = await api('GET', `/api/events?limit=100`);
  assert.equal(list.status, 200);
  for (const ev of list.json.items) {
    assert.ok(Number.isInteger(ev.tax_rate_bps), 'public list event must have integer tax_rate_bps');
  }
});

test('C-771: tickets issued by CSV import have price, price_paid, fee, and tax all 0', async () => {
  const { owner, org, event } = await setupPublishedEvent({
    event: { tax_rate_bps: 1500 },
    ticketType: { name: 'CompType', price_cents: 5000, fee_cents: 500, quantity: 10 },
  });
  const holder = await registerUser();
  const csv = `email,name,ticket_type\n${holder.email},Comp Guest,CompType\n`;
  const imp = await api('POST', `/api/orgs/${org.id}/events/${event.id}/attendees/import`, {
    token: owner.token,
    formData: makeFormFile('file', 'comp.csv', Buffer.from(csv), 'text/csv'),
  });
  assert.equal(imp.status, 200);
  assert.equal(imp.json.imported, 1);

  const myTix = await api('GET', '/api/me/tickets', { token: holder.token });
  assert.equal(myTix.json.items.length, 1);
  const t = myTix.json.items[0];
  assert.equal(t.price_cents, 0);
  assert.equal(t.price_paid_cents, 0);
  assert.equal(t.fee_cents, 0);
  assert.equal(t.tax_cents, 0);
  assert.equal(t.refunded_cents, 0);
});

// ============================================================================
// Refunds & Event Cancel with Fees/Tax (C-772 .. C-776)
// ============================================================================

test('C-772: normal refund returns price_paid_cents + tax_cents per ticket', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({
    event: { tax_rate_bps: 1000 },
    ticketType: { price_cents: 2000, fee_cents: 300, quantity: 10 },
  });
  await createPromoCode(owner.token, org.id, event.id, { code: 'RF-200', discount_type: 'amount', discount_value: 200 });
  const buyer = await registerUser();
  const { order } = await createOrder(
    buyer.token,
    event.id,
    [{ ticket_type_id: ticket_type.id, quantity: 2 }],
    uniqueKey('rf772'),
    { promo_code: 'RF-200' },
  );
  // per ticket: price_paid=1800, fee=300, tax=(1800+300)*10%=210, total=2310
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);

  const rf = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('rf772r') },
    body: { ticket_ids: [tickets[0].id] },
  });
  assert.equal(rf.status, 201);
  // Refund returns price_paid (1800) + tax (210) = 2010 (fee 300 NOT refunded)
  assert.equal(rf.json.refund.amount_cents, 2010);
});

test('C-773: normal refund does NOT refund fees', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({
    event: { tax_rate_bps: 0 },
    ticketType: { price_cents: 1000, fee_cents: 400, quantity: 10 },
  });
  const buyer = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);
  assert.equal(order.total_cents, 1400);

  const rf = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('rf773') },
    body: { ticket_ids: [tickets[0].id] },
  });
  assert.equal(rf.status, 201);
  assert.equal(rf.json.refund.amount_cents, 1000);
});

test('C-774: cancelling an event refunds price_paid_cents + fee_cents + tax_cents for every still-valid ticket', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({
    event: { tax_rate_bps: 1000 },
    ticketType: { price_cents: 1000, fee_cents: 200, quantity: 10 },
  });
  const buyer = await registerUser();
  // 2 tickets: each price_paid=1000, fee=200, tax=120 -> 1320 each, order total=2640
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);

  // Refund ticket[0] normally first (refunds 1120; keeps fee 200) -> D1
  const rf = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('rf774') },
    body: { ticket_ids: [tickets[0].id] },
  });
  assert.equal(rf.status, 201);
  assert.equal(rf.json.refund.amount_cents, 1120);

  // Now cancel event -> ticket[1] refunded with fee included (1320)
  const can = await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
  assert.equal(can.status, 200);

  const det = await api('GET', `/api/orders/${order.id}`, { token: buyer.token });
  const t0 = det.json.tickets.find((t) => t.id === tickets[0].id);
  const t1 = det.json.tickets.find((t) => t.id === tickets[1].id);
  assert.equal(t0.status, 'void');
  assert.equal(t0.refunded_cents, 1120);
  assert.equal(t1.status, 'void');
  assert.equal(t1.refunded_cents, 1320);
});

test('C-775: each void ticket records refunded_cents (and non-void tickets have refunded_cents 0)', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({
    event: { tax_rate_bps: 1000 },
    ticketType: { price_cents: 1000, fee_cents: 200, quantity: 10 },
  });
  const buyer = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);
  assert.equal(tickets[0].refunded_cents, 0);
  assert.equal(tickets[1].refunded_cents, 0);

  await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('rf775') },
    body: { ticket_ids: [tickets[0].id] },
  });

  const det = await api('GET', `/api/orders/${order.id}`, { token: buyer.token });
  const t0 = det.json.tickets.find((t) => t.id === tickets[0].id);
  const t1 = det.json.tickets.find((t) => t.id === tickets[1].id);
  assert.equal(t0.status, 'void');
  assert.equal(t0.refunded_cents, 1120);
  assert.equal(t1.status, 'valid');
  assert.equal(t1.refunded_cents, 0);
});

test('C-776: replaces C-380: refund amount_cents equals the sum of its tickets refunded_cents', async () => {
  const { owner, org, event, ticket_type: tt1 } = await setupPublishedEvent({
    event: { tax_rate_bps: 1000 },
    ticketType: { price_cents: 1000, fee_cents: 100, quantity: 10 },
  });
  const { ticket_type: tt2 } = await createTicketType(owner.token, org.id, event.id, {
    price_cents: 2000,
    fee_cents: 300,
    quantity: 10,
  });
  const buyer = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [
    { ticket_type_id: tt1.id, quantity: 1 },
    { ticket_type_id: tt2.id, quantity: 1 },
  ]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);

  const rf = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('rf776') },
    body: { ticket_ids: tickets.map((t) => t.id) },
  });
  assert.equal(rf.status, 201);

  const det = await api('GET', `/api/orders/${order.id}`, { token: buyer.token });
  const sumRefunded = det.json.tickets.reduce((s, t) => s + t.refunded_cents, 0);
  // tt1: 1000 + 110 = 1110; tt2: 2000 + 230 = 2230 => sum = 3340
  assert.equal(sumRefunded, 3340);
  assert.equal(rf.json.refund.amount_cents, sumRefunded);
});

// ============================================================================
// Ledger with Fees & Tax (C-777 .. C-781)
// ============================================================================

test('C-777: ledger payment entry amount_cents equals the order total_cents (including fees and tax)', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({
    event: { tax_rate_bps: 1300 },
    ticketType: { price_cents: 2000, fee_cents: 250, quantity: 10 },
  });
  const buyer = await registerUser();
  // per ticket: price=2000, fee=250, tax=round((2250*1300)/10000 = 292.5 -> 293) => 2543; 2 tickets => 5086
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
  assert.equal(order.total_cents, 5086);
  await payOrder(buyer.token, order.id, VALID_CARD);

  const led = await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token });
  assert.equal(led.status, 200);
  assert.equal(led.json.items.length, 1);
  assert.equal(led.json.items[0].type, 'payment');
  assert.equal(led.json.items[0].amount_cents, 5086);
});

test('C-778: replaces C-396: ledger summary includes gross_cents, refunded_cents, net_cents, fees_cents, and tax_cents', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({
    event: { tax_rate_bps: 1000 },
    ticketType: { price_cents: 1000, fee_cents: 200, quantity: 10 },
  });
  const buyer = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  await payOrder(buyer.token, order.id, VALID_CARD);

  const led = await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token });
  assert.equal(led.status, 200);
  assert.deepEqual(led.json.summary, {
    gross_cents: 1320,
    refunded_cents: 0,
    net_cents: 1320,
    fees_cents: 200,
    tax_cents: 120,
  });
});

test('C-779: ledger summary.fees_cents equals fees charged minus fees refunded (kept on normal refund, returned on cancel)', async () => {
  const owner = await registerUser();
  const lead = await registerUser();
  const buyer = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, lead.email, 'staff');
  const { team } = await createTeam(owner.token, org.id, { name: 'FeesTeam' });
  await addTeamMember(owner.token, org.id, team.id, lead.user.id, 'lead');

  const { event } = await createEvent(owner.token, org.id, { tax_rate_bps: 1000, team_id: team.id });
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, {
    price_cents: 1000,
    fee_cents: 200,
    quantity: 10,
  });
  await publishEvent(owner.token, org.id, event.id);

  // Buy 2 tickets: total fees = 400
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);

  // Normal refund 1 ticket -> fee NOT refunded -> fees_cents stays 400
  await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: lead.token,
    headers: { 'Idempotency-Key': uniqueKey('f779') },
    body: { ticket_ids: [tickets[0].id] },
  });
  let ledOwner = (await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token })).json.summary;
  let ledLead = (await api('GET', `/api/orgs/${org.id}/ledger`, { token: lead.token })).json.summary;
  assert.equal(ledOwner.fees_cents, 400);
  assert.equal(ledLead.fees_cents, 400);

  // Cancel event -> refunds remaining ticket INCLUDING its 200 fee -> fees_cents drops to 200 (from the earlier normal refund)
  await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
  ledOwner = (await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token })).json.summary;
  ledLead = (await api('GET', `/api/orgs/${org.id}/ledger`, { token: lead.token })).json.summary;
  assert.equal(ledOwner.fees_cents, 200);
  assert.equal(ledLead.fees_cents, 200);
});

test('C-780: ledger summary.tax_cents equals tax charged minus tax refunded', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({
    event: { tax_rate_bps: 1000 },
    ticketType: { price_cents: 1000, fee_cents: 200, quantity: 10 },
  });
  const buyer = await registerUser();
  // 2 tickets: each tax=120 -> total tax=240
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);

  assert.equal((await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token })).json.summary.tax_cents, 240);

  // Normal refund 1 ticket -> refunds its 120 tax -> tax_cents drops to 120
  await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('t780') },
    body: { ticket_ids: [tickets[0].id] },
  });
  assert.equal((await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token })).json.summary.tax_cents, 120);

  // Cancel event -> refunds 2nd ticket's 120 tax -> tax_cents drops to 0
  await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
  assert.equal((await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token })).json.summary.tax_cents, 0);
});

test('C-781: replaces C-401: ledger summary refunded_cents equals sum of refunded_cents over void tickets and net = gross - refunded', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({
    event: { tax_rate_bps: 1000 },
    ticketType: { price_cents: 1000, fee_cents: 200, quantity: 10 },
  });
  const buyer = await registerUser();
  // Order 1: 2 tickets (2640 total)
  const { order: o1 } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
  const { tickets: t1 } = await payOrder(buyer.token, o1.id, VALID_CARD);
  // Order 2: 1 ticket (1320 total)
  const { order: o2 } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  await payOrder(buyer.token, o2.id, VALID_CARD);

  // Normal refund 1 ticket of o1 (refunded_cents = 1120)
  await api('POST', `/api/orgs/${org.id}/orders/${o1.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('r781') },
    body: { ticket_ids: [t1[0].id] },
  });
  // Cancel event -> voids remaining 2 tickets (refunded_cents = 1320 each = 2640)
  await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });

  const det1 = (await api('GET', `/api/orders/${o1.id}`, { token: buyer.token })).json.tickets;
  const det2 = (await api('GET', `/api/orders/${o2.id}`, { token: buyer.token })).json.tickets;
  const sumVoidRefunded = [...det1, ...det2].reduce((s, t) => s + t.refunded_cents, 0);

  const led = await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token });
  assert.equal(sumVoidRefunded, 1120 + 1320 + 1320); // 3760
  assert.equal(led.json.summary.gross_cents, 2640 + 1320); // 3960
  assert.equal(led.json.summary.refunded_cents, sumVoidRefunded);
  assert.equal(led.json.summary.net_cents, led.json.summary.gross_cents - led.json.summary.refunded_cents);
  assert.equal(led.json.summary.net_cents, 200);
  assert.equal(led.json.summary.fees_cents, 200);
  assert.equal(led.json.summary.tax_cents, 0);
});
