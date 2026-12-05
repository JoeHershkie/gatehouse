import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addMember,
  addTeamMember,
  api,
  assertError,
  CAN_RUN_WEBHOOK_DELIVERY,
  createEvent,
  createOrder,
  createOrg,
  createTeam,
  createTicketType,
  ENV,
  getTicket,
  holderEmailOf,
  makeFormFile,
  parseCsv,
  payOrder,
  publishEvent,
  registerUser,
  setupPublishedEvent,
  transferTicket,
  uniqueEmail,
  uniqueKey,
  VALID_CARD,
} from './lib/client.mjs';
import { startWebhookReceiver, verifyWebhookSignature } from './lib/webhook-receiver.mjs';

const validHookUrl = ENV.WEBHOOK_RECEIVER_HOST
  ? `http://${ENV.WEBHOOK_RECEIVER_HOST}:65432/hook`
  : 'https://example.com/hook';

// ============================================================================
// Ticket Transfers: Endpoints & Holder Auth (C-828 .. C-835)
// ============================================================================

test('C-828: POST /api/tickets/{ticketId}/transfer returns 200 {ticket}', async () => {
  const { event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 5 } });
  const buyer = await registerUser();
  const recipient = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);

  const { res, ticket } = await transferTicket(buyer.token, tickets[0].id, recipient.email);
  assert.equal(res.status, 200);
  assert.ok(ticket);
  assert.equal(ticket.id, tickets[0].id);
  assert.equal(holderEmailOf(ticket).toLowerCase(), recipient.email.toLowerCase());
  assert.equal(ticket.transfer_count, 1);
});

test('C-829: POST /api/tickets/{ticketId}/transfer requires authentication (401 without token)', async () => {
  const { event, ticket_type } = await setupPublishedEvent();
  const buyer = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);

  assertError(
    await api('POST', `/api/tickets/${tickets[0].id}/transfer`, { body: { to_email: uniqueEmail('r') } }),
    401,
    'unauthenticated',
  );
});

test('C-830: GET /api/tickets/{ticketId} returns 200 {ticket} with code for the current holder', async () => {
  const { event, ticket_type } = await setupPublishedEvent();
  const buyer = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);

  const { res, ticket } = await getTicket(buyer.token, tickets[0].id);
  assert.equal(res.status, 200);
  assert.equal(ticket.id, tickets[0].id);
  assert.equal(ticket.code, tickets[0].code);
});

test('C-831: GET /api/tickets/{ticketId} requires authentication (401 without token)', async () => {
  const { event, ticket_type } = await setupPublishedEvent();
  const buyer = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);

  assertError(await api('GET', `/api/tickets/${tickets[0].id}`), 401, 'unauthenticated');
});

test('C-832: current holder is matched by holder_email ignoring case', async () => {
  const { event, ticket_type } = await setupPublishedEvent();
  const buyer = await registerUser();
  const lowerEmail = uniqueEmail('casehold').toLowerCase();
  const recipient = await registerUser({ email: lowerEmail });
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);

  // Transfer using UPPER-CASED recipient email
  const upperEmail = lowerEmail.toUpperCase();
  const tr1 = await transferTicket(buyer.token, tickets[0].id, upperEmail);
  assert.equal(tr1.res.status, 200);

  // Recipient (registered lowercase) can GET and transfer it onward
  const got = await getTicket(recipient.token, tickets[0].id);
  assert.equal(got.res.status, 200);
  assert.ok(got.ticket.code);

  const third = await registerUser();
  const tr2 = await transferTicket(recipient.token, tickets[0].id, third.email);
  assert.equal(tr2.res.status, 200);
});

test('C-833: non-holder (including org owner and staff) gets 404 on POST /api/tickets/{ticketId}/transfer', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent();
  const staff = await registerUser();
  const outsider = await registerUser();
  const buyer = await registerUser();
  await addMember(owner.token, org.id, staff.email, 'staff');

  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);

  for (const caller of [owner, staff, outsider]) {
    assertError((await transferTicket(caller.token, tickets[0].id, uniqueEmail('x'))).res, 404, 'not_found');
  }
  // Confirm actual holder succeeds (not a missing route)
  const ok = await transferTicket(buyer.token, tickets[0].id, uniqueEmail('holder-ok'));
  assert.equal(ok.res.status, 200);
});

test('C-834: non-holder (including org owner and staff) gets 404 on GET /api/tickets/{ticketId}', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent();
  const staff = await registerUser();
  const outsider = await registerUser();
  const buyer = await registerUser();
  await addMember(owner.token, org.id, staff.email, 'staff');

  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);

  for (const caller of [owner, staff, outsider]) {
    assertError((await getTicket(caller.token, tickets[0].id)).res, 404, 'not_found');
  }
  // Confirm actual holder succeeds (not a missing route)
  const ok = await getTicket(buyer.token, tickets[0].id);
  assert.equal(ok.res.status, 200);
});

test('C-835: original buyer gets 404 on both GET and POST transfer once the ticket is passed on', async () => {
  const { event, ticket_type } = await setupPublishedEvent();
  const buyer = await registerUser();
  const recipient = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);

  assert.equal((await transferTicket(buyer.token, tickets[0].id, recipient.email)).res.status, 200);

  assertError((await getTicket(buyer.token, tickets[0].id)).res, 404, 'not_found');
  assertError((await transferTicket(buyer.token, tickets[0].id, uniqueEmail('again'))).res, 404, 'not_found');
});

// ============================================================================
// Ticket Transfers: Rules (C-836 .. C-853)
// ============================================================================

test('C-836: transferring a void ticket returns 409 ticket_void', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent();
  const buyer = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);

  await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('voidtr') },
    body: { ticket_ids: [tickets[0].id] },
  });

  assertError((await transferTicket(buyer.token, tickets[0].id, uniqueEmail('r'))).res, 409, 'ticket_void');
});

test('C-837: transferring a checked-in ticket returns 409 ticket_checked_in', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent();
  const buyer = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);

  const ci = await api('POST', `/api/orgs/${org.id}/events/${event.id}/check-in`, {
    token: owner.token,
    body: { code: tickets[0].code },
  });
  assert.equal(ci.status, 200);

  assertError((await transferTicket(buyer.token, tickets[0].id, uniqueEmail('r'))).res, 409, 'ticket_checked_in');
});

test('C-838: transferring a ticket after the event has started returns 409 transfer_closed', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent();
  const buyer = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);

  // Move event start into the past
  const pa = await api('PATCH', `/api/orgs/${org.id}/events/${event.id}`, {
    token: owner.token,
    body: { starts_at_local: '2020-01-01T10:00', ends_at_local: '2029-01-01T10:00' },
  });
  assert.equal(pa.status, 200);

  assertError((await transferTicket(buyer.token, tickets[0].id, uniqueEmail('r'))).res, 409, 'transfer_closed');
});

test('C-839: transferring a ticket on a non-published event returns 409 transfer_closed (draft valid ticket; cancelled event voids ticket)', async () => {
  // Draft event with a valid CSV-imported ticket -> strictly tests non-published + valid ticket => 409 transfer_closed
  const owner = await registerUser();
  const holder = await registerUser();
  const { org } = await createOrg(owner.token);
  const { event: draftEv } = await createEvent(owner.token, org.id);
  await createTicketType(owner.token, org.id, draftEv.id, { name: 'DraftGA', quantity: 5 });

  const csv = `email,name,ticket_type\n${holder.email},Draft Holder,DraftGA\n`;
  const imp = await api('POST', `/api/orgs/${org.id}/events/${draftEv.id}/attendees/import`, {
    token: owner.token,
    formData: makeFormFile('file', 'draft.csv', Buffer.from(csv), 'text/csv'),
  });
  assert.equal(imp.status, 200);
  const myTix = (await api('GET', '/api/me/tickets', { token: holder.token })).json.items;
  assert.equal(myTix.length, 1);
  assert.equal(myTix[0].status, 'valid');

  assertError((await transferTicket(holder.token, myTix[0].id, uniqueEmail('r'))).res, 409, 'transfer_closed');

  // Cancelled event: ticket is voided on cancel, so transfer is rejected with 409 (ticket_void per D5 or transfer_closed)
  const { owner: o2, org: org2, event: canEv, ticket_type: tt2 } = await setupPublishedEvent();
  const buyer = await registerUser();
  const { order } = await createOrder(buyer.token, canEv.id, [{ ticket_type_id: tt2.id, quantity: 1 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);
  await api('POST', `/api/orgs/${org2.id}/events/${canEv.id}/cancel`, { token: o2.token });
  const trCan = await transferTicket(buyer.token, tickets[0].id, uniqueEmail('r2'));
  assert.equal(trCan.res.status, 409);
  assert.ok(
    trCan.res.json?.error?.code === 'ticket_void' || trCan.res.json?.error?.code === 'transfer_closed',
    `Expected ticket_void or transfer_closed on cancelled event, got ${trCan.res.text}`,
  );
});

test('C-840: invalid to_email returns 400 validation_error', async () => {
  const { event, ticket_type } = await setupPublishedEvent();
  const buyer = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);

  for (const bad of ['', 'not-an-email', 'a@', '@b.com', 123, null]) {
    assertError((await transferTicket(buyer.token, tickets[0].id, bad)).res, 400, 'validation_error');
  }
  assertError(
    await api('POST', `/api/tickets/${tickets[0].id}/transfer`, { token: buyer.token, body: {} }),
    400,
    'validation_error',
  );
});

test('C-841: transferring to the current holder own email (ignoring case) returns 400 validation_error', async () => {
  const { event, ticket_type } = await setupPublishedEvent();
  const buyer = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);

  assertError((await transferTicket(buyer.token, tickets[0].id, buyer.email)).res, 400, 'validation_error');
  assertError((await transferTicket(buyer.token, tickets[0].id, buyer.email.toUpperCase())).res, 400, 'validation_error');
});

test('C-842: recipient does not need an existing account (and sees the ticket once they register)', async () => {
  const { event, ticket_type } = await setupPublishedEvent();
  const buyer = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);

  const futureEmail = uniqueEmail('unreg');
  const tr = await transferTicket(buyer.token, tickets[0].id, futureEmail);
  assert.equal(tr.res.status, 200);

  // Now the recipient registers with that email
  const newUser = await registerUser({ email: futureEmail });
  const myTix = await api('GET', '/api/me/tickets', { token: newUser.token });
  assert.equal(myTix.status, 200);
  assert.equal(myTix.json.items.length, 1);
  assert.equal(myTix.json.items[0].id, tickets[0].id);
  assert.ok(myTix.json.items[0].code);
});

test('C-843: a ticket can be transferred at most 3 times; the 4th attempt returns 409 transfer_limit_reached', async () => {
  const { event, ticket_type } = await setupPublishedEvent();
  const u1 = await registerUser();
  const u2 = await registerUser();
  const u3 = await registerUser();
  const { order } = await createOrder(u1.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(u1.token, order.id, VALID_CARD);

  // Transfer 1: u1 -> u2
  const t1 = await transferTicket(u1.token, tickets[0].id, u2.email);
  assert.equal(t1.res.status, 200);
  assert.equal(t1.ticket.transfer_count, 1);

  // Transfer 2: u2 -> u3
  const t2 = await transferTicket(u2.token, tickets[0].id, u3.email);
  assert.equal(t2.res.status, 200);
  assert.equal(t2.ticket.transfer_count, 2);

  // Transfer 3: u3 -> u1 (back to an earlier holder is allowed and counts)
  const t3 = await transferTicket(u3.token, tickets[0].id, u1.email);
  assert.equal(t3.res.status, 200);
  assert.equal(t3.ticket.transfer_count, 3);

  // Transfer 4: u1 -> u2 -> 409 transfer_limit_reached
  const t4 = await transferTicket(u1.token, tickets[0].id, u2.email);
  assertError(t4.res, 409, 'transfer_limit_reached');
});

test('C-844: transfer updates holder_email to to_email', async () => {
  const { event, ticket_type } = await setupPublishedEvent();
  const buyer = await registerUser();
  const rec = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);

  const tr = await transferTicket(buyer.token, tickets[0].id, rec.email);
  assert.equal(tr.res.status, 200);
  assert.equal(holderEmailOf(tr.ticket), rec.email);
});

test('C-845: transfer issues a brand-new ticket code distinct from the old code', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent();
  const buyer = await registerUser();
  const rec = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);
  const oldCode = tickets[0].code;

  await transferTicket(buyer.token, tickets[0].id, rec.email);

  const got = await getTicket(rec.token, tickets[0].id);
  assert.equal(got.res.status, 200);
  assert.ok(got.ticket.code && got.ticket.code.length >= 16);
  assert.notEqual(got.ticket.code, oldCode);

  // New code works for check-in
  const ci = await api('POST', `/api/orgs/${org.id}/events/${event.id}/check-in`, {
    token: owner.token,
    body: { code: got.ticket.code },
  });
  assert.equal(ci.status, 200);
  assert.equal(ci.json.ticket.id, tickets[0].id);
});

test('C-846: transfer increments transfer_count by 1 from 0', async () => {
  const { event, ticket_type } = await setupPublishedEvent();
  const buyer = await registerUser();
  const rec = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);
  assert.equal(tickets[0].transfer_count, 0);

  const tr = await transferTicket(buyer.token, tickets[0].id, rec.email);
  assert.equal(tr.res.status, 200);
  assert.equal(tr.ticket.transfer_count, 1);
  const got = await getTicket(rec.token, tickets[0].id);
  assert.equal(got.res.status, 200);
  assert.equal(got.ticket.transfer_count, 1);
});

test('C-847: transferred ticket keeps its id, order_id, seat, price_paid_cents, fee_cents, and tax_cents', async () => {
  const { owner, org, event } = await setupPublishedEvent({ event: { tax_rate_bps: 1000 } });
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, {
    price_cents: 2000,
    fee_cents: 300,
    seats: ['KEEP-1'],
  });
  const buyer = await registerUser();
  const rec = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, seats: ['KEEP-1'] }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);
  const orig = tickets[0];

  assert.equal((await transferTicket(buyer.token, orig.id, rec.email)).res.status, 200);
  const got = await getTicket(rec.token, orig.id);
  assert.equal(got.res.status, 200);
  const after = got.ticket;
  assert.equal(after.id, orig.id);
  assert.equal(after.order_id, orig.order_id);
  assert.equal(after.seat, 'KEEP-1');
  assert.equal(after.price_cents, orig.price_cents);
  assert.equal(after.price_paid_cents, orig.price_paid_cents);
  assert.equal(after.fee_cents, orig.fee_cents);
  assert.equal(after.tax_cents, orig.tax_cents);
});

test('C-848: old ticket code stops working immediately after transfer (check-in returns 404)', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent();
  const buyer = await registerUser();
  const rec = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);
  const oldCode = tickets[0].code;

  assert.equal((await transferTicket(buyer.token, tickets[0].id, rec.email)).res.status, 200);

  assertError(
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/check-in`, {
      token: owner.token,
      body: { code: oldCode },
    }),
    404,
    'not_found',
  );
});

test('C-849: new holder sees the transferred ticket in GET /api/me/tickets', async () => {
  const { event, ticket_type } = await setupPublishedEvent();
  const buyer = await registerUser();
  const rec = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);

  await transferTicket(buyer.token, tickets[0].id, rec.email);

  const list = await api('GET', '/api/me/tickets', { token: rec.token });
  assert.equal(list.status, 200);
  assert.ok(list.json.items.some((t) => t.id === tickets[0].id && typeof t.code === 'string'));
});

test('C-850: previous holder no longer sees the transferred ticket in GET /api/me/tickets', async () => {
  const { event, ticket_type } = await setupPublishedEvent();
  const buyer = await registerUser();
  const rec = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);

  await transferTicket(buyer.token, tickets[0].id, rec.email);

  const list = await api('GET', '/api/me/tickets', { token: buyer.token });
  assert.equal(list.status, 200);
  assert.equal(list.json.items.some((t) => t.id === tickets[0].id), false);
});

test('C-851: ticket transfer fires a ticket.transferred webhook (respecting Addendum A lead scoping)', async (t) => {
  if (!CAN_RUN_WEBHOOK_DELIVERY) {
    t.skip('WEBHOOK_RECEIVER_HOST not set; skipping live webhook delivery test');
    return;
  }
  const rx = await startWebhookReceiver();
  try {
    const owner = await registerUser();
    const leadA = await registerUser();
    const leadB = await registerUser();
    const buyer = await registerUser();
    const rec = await registerUser();
    const { org } = await createOrg(owner.token);
    await addMember(owner.token, org.id, leadA.email, 'staff');
    await addMember(owner.token, org.id, leadB.email, 'staff');

    const { team: tA } = await createTeam(owner.token, org.id, { name: 'TeamA' });
    const { team: tB } = await createTeam(owner.token, org.id, { name: 'TeamB' });
    await addTeamMember(owner.token, org.id, tA.id, leadA.user.id, 'lead');
    await addTeamMember(owner.token, org.id, tB.id, leadB.user.id, 'lead');

    const { event } = await createEvent(owner.token, org.id, { team_id: tA.id });
    const { ticket_type } = await createTicketType(owner.token, org.id, event.id, { price_cents: 1000, quantity: 5 });
    await publishEvent(owner.token, org.id, event.id);

    const wOwner = await api('POST', `/api/orgs/${org.id}/webhooks`, {
      token: owner.token,
      body: { url: rx.url('/owner-tr'), events: ['ticket.transferred'] },
    });
    const wLeadA = await api('POST', `/api/orgs/${org.id}/webhooks`, {
      token: leadA.token,
      body: { url: rx.url('/leada-tr'), events: ['ticket.transferred'] },
    });
    const wLeadB = await api('POST', `/api/orgs/${org.id}/webhooks`, {
      token: leadB.token,
      body: { url: rx.url('/leadb-tr'), events: ['ticket.transferred'] },
    });
    assert.equal(wOwner.status, 201);
    assert.equal(wLeadA.status, 201);
    assert.equal(wLeadB.status, 201);

    const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
    const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);
    assert.equal((await transferTicket(buyer.token, tickets[0].id, rec.email)).res.status, 200);

    const ownerHits = await rx.waitFor((r) => r.path === '/owner-tr' && r.json?.type === 'ticket.transferred');
    const leadAHits = await rx.waitFor((r) => r.path === '/leada-tr' && r.json?.type === 'ticket.transferred');
    assert.equal(ownerHits.length, 1);
    assert.equal(leadAHits.length, 1);
    assert.equal(verifyWebhookSignature(ownerHits[0], wOwner.json.secret).ok, true);
    assert.equal(verifyWebhookSignature(leadAHits[0], wLeadA.json.secret).ok, true);

    // Lead B (does not lead event) must NOT receive it
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(rx.forPath('/leadb-tr').length, 0);
  } finally {
    await rx.close();
  }
});

test('C-852: ticket.transferred webhook payload never includes old or new ticket code', async (t) => {
  if (!CAN_RUN_WEBHOOK_DELIVERY) {
    t.skip('WEBHOOK_RECEIVER_HOST not set; skipping live webhook delivery test');
    return;
  }
  const rx = await startWebhookReceiver();
  try {
    const { owner, org, event, ticket_type } = await setupPublishedEvent();
    const buyer = await registerUser();
    const rec = await registerUser();
    await api('POST', `/api/orgs/${org.id}/webhooks`, {
      token: owner.token,
      body: { url: rx.url('/nocode-tr'), events: ['ticket.transferred'] },
    });

    const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
    const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);
    const oldCode = tickets[0].code;
    assert.equal((await transferTicket(buyer.token, tickets[0].id, rec.email)).res.status, 200);
    const got = await getTicket(rec.token, tickets[0].id);
    assert.equal(got.res.status, 200);
    const newCode = got.ticket.code;

    const hits = await rx.waitFor((r) => r.path === '/nocode-tr' && r.json?.type === 'ticket.transferred');
    assert.equal(hits.length, 1);
    assert.ok(!hits[0].rawBody.includes(oldCode), 'webhook leaked old ticket code');
    assert.ok(!hits[0].rawBody.includes(newCode), 'webhook leaked new ticket code');
    const tObj = hits[0].json.data?.ticket ?? hits[0].json.data;
    assert.equal('code' in tObj, false, 'webhook ticket object must not have code property');
  } finally {
    await rx.close();
  }
});

test('C-853: ticket.transferred webhook data includes ticket, from_email, and to_email', async (t) => {
  if (!CAN_RUN_WEBHOOK_DELIVERY) {
    t.skip('WEBHOOK_RECEIVER_HOST not set; skipping live webhook delivery test');
    return;
  }
  const rx = await startWebhookReceiver();
  try {
    const { owner, org, event, ticket_type } = await setupPublishedEvent();
    const buyer = await registerUser();
    const rec = await registerUser();
    await api('POST', `/api/orgs/${org.id}/webhooks`, {
      token: owner.token,
      body: { url: rx.url('/emails-tr'), events: ['ticket.transferred'] },
    });

    const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
    const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);
    await transferTicket(buyer.token, tickets[0].id, rec.email);

    const hits = await rx.waitFor((r) => r.path === '/emails-tr' && r.json?.type === 'ticket.transferred');
    assert.equal(hits.length, 1);
    const data = hits[0].json.data;
    assert.equal(data.from_email.toLowerCase(), buyer.email.toLowerCase());
    assert.equal(data.to_email.toLowerCase(), rec.email.toLowerCase());
    assert.ok(data.ticket && data.ticket.id === tickets[0].id);
  } finally {
    await rx.close();
  }
});

// ============================================================================
// Who Sees the Code (C-854 .. C-860)
// ============================================================================

test('C-854: after transfer, the new holder sees the new code in GET /api/tickets/{id} and GET /api/me/tickets', async () => {
  const { event, ticket_type } = await setupPublishedEvent();
  const buyer = await registerUser();
  const rec = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);

  assert.equal((await transferTicket(buyer.token, tickets[0].id, rec.email)).res.status, 200);

  const byId = await getTicket(rec.token, tickets[0].id);
  assert.equal(byId.res.status, 200);
  const myList = await api('GET', '/api/me/tickets', { token: rec.token });
  assert.equal(typeof byId.ticket.code, 'string');
  assert.ok(byId.ticket.code.length >= 16);
  assert.equal(myList.json.items[0].code, byId.ticket.code);
});

test('C-855: transfer response, buyer, and previous holder never see the new ticket code', async () => {
  const { event, ticket_type } = await setupPublishedEvent();
  const buyer = await registerUser();
  const holder2 = await registerUser();
  const holder3 = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);

  const tr1 = await transferTicket(buyer.token, tickets[0].id, holder2.email);
  assert.equal(tr1.res.status, 200);
  assert.equal('code' in tr1.ticket, false, 'transfer response must not include code');
  const code2 = (await getTicket(holder2.token, tickets[0].id)).ticket.code;
  assert.ok(!tr1.res.text.includes(code2), 'transfer response text leaked new code');

  const tr2 = await transferTicket(holder2.token, tickets[0].id, holder3.email);
  assert.equal(tr2.res.status, 200);
  assert.equal('code' in tr2.ticket, false);
  const code3 = (await getTicket(holder3.token, tickets[0].id)).ticket.code;
  assert.ok(!tr2.res.text.includes(code3));

  // Buyer checking order detail and me/orders does not see code3
  const det = await api('GET', `/api/orders/${order.id}`, { token: buyer.token });
  assert.ok(!det.text.includes(code3));
  const myOrds = await api('GET', '/api/me/orders', { token: buyer.token });
  assert.ok(!myOrds.text.includes(code3));
});

test('C-856: GET /api/orders/{orderId} shows buyer all tickets, omitting code for transferred tickets while keeping code for held ones', async () => {
  const { event, ticket_type } = await setupPublishedEvent();
  const buyer = await registerUser();
  const rec = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);

  await transferTicket(buyer.token, tickets[0].id, rec.email);

  const det = await api('GET', `/api/orders/${order.id}`, { token: buyer.token });
  assert.equal(det.status, 200);
  assert.equal(det.json.tickets.length, 2);
  const transferred = det.json.tickets.find((t) => t.id === tickets[0].id);
  const kept = det.json.tickets.find((t) => t.id === tickets[1].id);
  assert.equal('code' in transferred, false, 'transferred ticket in order detail must omit code');
  assert.equal(kept.code, tickets[1].code);
});

test('C-857: GET /api/me/orders shows buyer order without leaking code of transferred tickets', async () => {
  const { event, ticket_type } = await setupPublishedEvent();
  const buyer = await registerUser();
  const rec = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);

  assert.equal((await transferTicket(buyer.token, tickets[0].id, rec.email)).res.status, 200);
  const got = await getTicket(rec.token, tickets[0].id);
  assert.equal(got.res.status, 200);
  const newCode = got.ticket.code;

  const myOrds = await api('GET', '/api/me/orders', { token: buyer.token });
  assert.equal(myOrds.status, 200);
  assert.ok(!myOrds.text.includes(newCode), 'GET /api/me/orders leaked new code of transferred ticket');
  const found = myOrds.json.items.find((o) => o.id === order.id);
  assert.ok(found);
  if (Array.isArray(found.tickets)) {
    const trTix = found.tickets.find((t) => t.id === tickets[0].id);
    if (trTix) {
      assert.equal('code' in trTix, false, 'transferred ticket in /me/orders must omit code');
      assert.equal(holderEmailOf(trTix).toLowerCase(), rec.email.toLowerCase());
    }
  }
});

test('C-858: GET /api/orders/{orderId} shows updated holder_email for transferred tickets', async () => {
  const { event, ticket_type } = await setupPublishedEvent();
  const buyer = await registerUser();
  const rec = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);

  await transferTicket(buyer.token, tickets[0].id, rec.email);

  const det = await api('GET', `/api/orders/${order.id}`, { token: buyer.token });
  assert.equal(holderEmailOf(det.json.tickets[0]).toLowerCase(), rec.email.toLowerCase());
});

test('C-859: attendee list shows the current holder after a transfer (and never exposes code)', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent();
  const buyer = await registerUser();
  const rec = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);

  assert.equal((await transferTicket(buyer.token, tickets[0].id, rec.email)).res.status, 200);
  const got = await getTicket(rec.token, tickets[0].id);
  assert.equal(got.res.status, 200);
  const newCode = got.ticket.code;

  const att = await api('GET', `/api/orgs/${org.id}/events/${event.id}/attendees`, { token: owner.token });
  assert.equal(att.status, 200);
  const row = att.json.items.find((t) => t.id === tickets[0].id);
  assert.ok(row);
  assert.equal(holderEmailOf(row).toLowerCase(), rec.email.toLowerCase());
  assert.ok(!att.text.includes(newCode));
});

test('C-860: CSV export shows the current holder email after a transfer', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent();
  const buyer = await registerUser();
  const rec = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);

  await transferTicket(buyer.token, tickets[0].id, rec.email);

  const exp = await api('GET', `/api/orgs/${org.id}/events/${event.id}/attendees.csv`, { token: owner.token });
  assert.equal(exp.status, 200);
  const rows = parseCsv(exp.text);
  const row = rows.slice(1).find((r) => r[0] === tickets[0].id);
  assert.ok(row);
  assert.equal(row[1].toLowerCase(), rec.email.toLowerCase());
});

// ============================================================================
// Races (C-861 .. C-863)
// ============================================================================

test('C-861: concurrent transfer and check-in with old code yields exactly one valid outcome (no 5xx, consistent state)', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 20 } });
  const buyer = await registerUser();
  const rec = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 10 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);

  for (const t of tickets) {
    const [tr, ci] = await Promise.all([
      transferTicket(buyer.token, t.id, rec.email),
      api('POST', `/api/orgs/${org.id}/events/${event.id}/check-in`, {
        token: owner.token,
        body: { code: t.code },
      }),
    ]);

    if (tr.res.status === 200) {
      // Transfer won -> check-in with old code must have failed with 404
      assertError(ci, 404, 'not_found');
      const cur = (await getTicket(rec.token, t.id)).ticket;
      assert.equal(cur.status, 'valid');
      assert.equal(cur.transfer_count, 1);
    } else if (ci.status === 200) {
      // Check-in won -> transfer must have failed with 409 ticket_checked_in
      assertError(tr.res, 409, 'ticket_checked_in');
      const cur = (await getTicket(buyer.token, t.id)).ticket;
      assert.equal(cur.status, 'checked_in');
      assert.equal(cur.transfer_count, 0);
    } else {
      assert.fail(`Unexpected race result: transfer=${tr.res.status} (${tr.res.text}), checkin=${ci.status} (${ci.text})`);
    }
  }
});

test('C-862: concurrent transfer and refund yields a consistent outcome (either void->409 or transferred+voided)', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 20 } });
  const buyer = await registerUser();
  const rec = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 10 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);

  for (const t of tickets) {
    const [tr, rf] = await Promise.all([
      transferTicket(buyer.token, t.id, rec.email),
      api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
        token: owner.token,
        headers: { 'Idempotency-Key': uniqueKey('rf-race') },
        body: { ticket_ids: [t.id] },
      }),
    ]);

    assert.equal(rf.status, 201, `Refund should always succeed, got ${rf.status}: ${rf.text}`);
    if (tr.res.status === 200) {
      // Transfer succeeded before refund -> new holder sees void ticket
      const cur = (await getTicket(rec.token, t.id)).ticket;
      assert.equal(cur.status, 'void');
      assert.equal(cur.transfer_count, 1);
    } else {
      // Refund won -> transfer got 409 ticket_void
      assertError(tr.res, 409, 'ticket_void');
      const cur = (await getTicket(buyer.token, t.id)).ticket;
      assert.equal(cur.status, 'void');
      assert.equal(cur.transfer_count, 0);
    }
  }
});

test('C-863: concurrent transfers of the same ticket allow exactly one winner; all others get 404', async () => {
  const { event, ticket_type } = await setupPublishedEvent();
  const buyer = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);

  const recipients = await Promise.all(Array.from({ length: 15 }, () => registerUser()));
  const results = await Promise.all(
    recipients.map((r) => transferTicket(buyer.token, tickets[0].id, r.email)),
  );

  const wins = results.filter((r) => r.res.status === 200);
  const misses = results.filter((r) => r.res.status === 404 && r.res.json?.error?.code === 'not_found');
  assert.equal(wins.length, 1, `Expected exactly 1 winning transfer, got ${wins.length}`);
  assert.equal(misses.length, 14, `Expected 14 404 responses, got ${misses.length}`);
  assert.equal(wins[0].ticket.transfer_count, 1);

  const winnerEmail = holderEmailOf(wins[0].ticket).toLowerCase();
  const winnerUser = recipients.find((r) => r.email.toLowerCase() === winnerEmail);
  assert.ok(winnerUser);
  const cur = (await getTicket(winnerUser.token, tickets[0].id)).ticket;
  assert.equal(cur.transfer_count, 1);
});

// ============================================================================
// Refunds of Transferred Tickets (C-864 .. C-865)
// ============================================================================

test('C-864: refunds of transferred tickets still apply to the buyer order and work as before', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({
    event: { tax_rate_bps: 1000 },
    ticketType: { price_cents: 2000, fee_cents: 200, quantity: 5 },
  });
  const buyer = await registerUser();
  const rec = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);

  await transferTicket(buyer.token, tickets[0].id, rec.email);

  const rf = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('rf-tr') },
    body: { ticket_ids: [tickets[0].id] },
  });
  assert.equal(rf.status, 201);
  assert.equal(rf.json.refund.order_id, order.id);
  assert.equal(rf.json.refund.amount_cents, 2220); // 2000 + 10% of 2200 = 2220
  assert.equal(rf.json.order.status, 'refunded');
});

test('C-865: a transferred ticket that is refunded becomes void for its new holder (and check-in returns 409 ticket_void)', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent();
  const buyer = await registerUser();
  const rec = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);

  assert.equal((await transferTicket(buyer.token, tickets[0].id, rec.email)).res.status, 200);
  const got = await getTicket(rec.token, tickets[0].id);
  assert.equal(got.res.status, 200);
  const newCode = got.ticket.code;

  await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('rf-trv') },
    body: { ticket_ids: [tickets[0].id] },
  });

  const recView = await getTicket(rec.token, tickets[0].id);
  assert.equal(recView.res.status, 200);
  assert.equal(recView.ticket.status, 'void');

  assertError(
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/check-in`, {
      token: owner.token,
      body: { code: newCode },
    }),
    409,
    'ticket_void',
  );
});

// ============================================================================
// New Webhook Event Type & Transfer Error Codes (C-866, C-873, C-874)
// ============================================================================

test('C-866: webhooks can subscribe to ticket.transferred', async () => {
  const owner = await registerUser();
  const { org } = await createOrg(owner.token);
  const r = await api('POST', `/api/orgs/${org.id}/webhooks`, {
    token: owner.token,
    body: { url: validHookUrl, events: ['ticket.transferred'] },
  });
  assert.equal(r.status, 201);
  assert.deepEqual(r.json.webhook.events, ['ticket.transferred']);
  await api('DELETE', `/api/orgs/${org.id}/webhooks/${r.json.webhook.id}`, { token: owner.token });
});

test('C-873: error code transfer_closed returns HTTP 409 with standard error shape', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent();
  const buyer = await registerUser();
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);
  await api('PATCH', `/api/orgs/${org.id}/events/${event.id}`, {
    token: owner.token,
    body: { starts_at_local: '2020-01-01T10:00', ends_at_local: '2029-01-01T10:00' },
  });
  const tr = await transferTicket(buyer.token, tickets[0].id, uniqueEmail('e873'));
  assertError(tr.res, 409, 'transfer_closed');
});

test('C-874: error code transfer_limit_reached returns HTTP 409 with standard error shape', async () => {
  const { event, ticket_type } = await setupPublishedEvent();
  const u1 = await registerUser();
  const u2 = await registerUser();
  const { order } = await createOrder(u1.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(u1.token, order.id, VALID_CARD);

  assert.equal((await transferTicket(u1.token, tickets[0].id, u2.email)).res.status, 200);
  assert.equal((await transferTicket(u2.token, tickets[0].id, u1.email)).res.status, 200);
  assert.equal((await transferTicket(u1.token, tickets[0].id, u2.email)).res.status, 200);
  const fourth = await transferTicket(u2.token, tickets[0].id, u1.email);
  assertError(fourth.res, 409, 'transfer_limit_reached');
});
