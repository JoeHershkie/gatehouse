import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addMember,
  api,
  assertError,
  createEvent,
  createOrder,
  createOrg,
  createTicketType,
  makeFormFile,
  makeMinimalPng,
  payOrder,
  publishEvent,
  registerUser,
  uniqueKey,
  VALID_CARD,
} from './lib/client.mjs';

let fx = null;
async function getFx() {
  if (!fx) {
    const owner = await registerUser();
    const staff = await registerUser();
    const attendee = await registerUser();
    const otherAttendee = await registerUser();
    const { org } = await createOrg(owner.token);
    await addMember(owner.token, org.id, staff.email, 'staff');

    const { event: draftEv } = await createEvent(owner.token, org.id, { title: 'Draft Perm' });
    const { event: pubEv } = await createEvent(owner.token, org.id, { title: 'Pub Perm' });
    const { ticket_type: tt } = await createTicketType(owner.token, org.id, pubEv.id, {
      name: 'General',
      price_cents: 1000,
      quantity: 50,
    });
    const { event: published } = await publishEvent(owner.token, org.id, pubEv.id);

    fx = {
      owner,
      staff,
      attendee,
      otherAttendee,
      org,
      draftEv,
      pubEv: published,
      tt,
    };
  }
  return fx;
}

let orderFx = null;
async function getOrderFx() {
  if (!orderFx) {
    const base = await getFx();
    const { res: r1, order: buyerOrder } = await createOrder(base.attendee.token, base.pubEv.id, [
      { ticket_type_id: base.tt.id, quantity: 2 },
    ]);
    assert.equal(r1.status, 201, `createOrder failed (${r1.status}): ${r1.text}`);
    const { res: rp, tickets: buyerTickets } = await payOrder(base.attendee.token, buyerOrder.id, VALID_CARD);
    assert.equal(rp.status, 200, `payOrder failed (${rp.status}): ${rp.text}`);
    const { res: r2, order: pendingOrder } = await createOrder(base.attendee.token, base.pubEv.id, [
      { ticket_type_id: base.tt.id, quantity: 1 },
    ]);
    assert.equal(r2.status, 201, `createOrder failed (${r2.status}): ${r2.text}`);
    orderFx = { ...base, buyerOrder, buyerTickets, pendingOrder };
  }
  return orderFx;
}

test('C-116: owner can view org, its events (including drafts), and orders', async () => {
  const { owner, org, draftEv } = await getFx();
  assert.equal((await api('GET', `/api/orgs/${org.id}`, { token: owner.token })).status, 200);
  assert.equal((await api('GET', `/api/orgs/${org.id}/events`, { token: owner.token })).status, 200);
  assert.equal((await api('GET', `/api/orgs/${org.id}/events/${draftEv.id}`, { token: owner.token })).status, 200);
  assert.equal((await api('GET', `/api/orgs/${org.id}/orders`, { token: owner.token })).status, 200);
});

test('C-117: staff can view org, its events (including drafts), and orders', async () => {
  const { staff, org, draftEv } = await getFx();
  assert.equal((await api('GET', `/api/orgs/${org.id}`, { token: staff.token })).status, 200);
  assert.equal((await api('GET', `/api/orgs/${org.id}/events`, { token: staff.token })).status, 200);
  assert.equal((await api('GET', `/api/orgs/${org.id}/events/${draftEv.id}`, { token: staff.token })).status, 200);
  assert.equal((await api('GET', `/api/orgs/${org.id}/orders`, { token: staff.token })).status, 200);
});

test('C-118: attendee (non-member) gets 404 viewing org, org events, and org orders', async () => {
  const { attendee, org, draftEv } = await getFx();
  assertError(await api('GET', `/api/orgs/${org.id}`, { token: attendee.token }), 404, 'not_found');
  assertError(await api('GET', `/api/orgs/${org.id}/events`, { token: attendee.token }), 404, 'not_found');
  assertError(await api('GET', `/api/orgs/${org.id}/events/${draftEv.id}`, { token: attendee.token }), 404, 'not_found');
  assertError(await api('GET', `/api/orgs/${org.id}/orders`, { token: attendee.token }), 404, 'not_found');
});

test('C-119: owner can create, edit, and publish events and ticket types', async () => {
  const { owner, org } = await getFx();
  const { event } = await createEvent(owner.token, org.id);
  const p = await api('PATCH', `/api/orgs/${org.id}/events/${event.id}`, {
    token: owner.token,
    body: { title: 'Owner Edited' },
  });
  assert.equal(p.status, 200);
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id);
  const pt = await api('PATCH', `/api/orgs/${org.id}/events/${event.id}/ticket-types/${ticket_type.id}`, {
    token: owner.token,
    body: { name: 'Owner Edited TT' },
  });
  assert.equal(pt.status, 200);
  await publishEvent(owner.token, org.id, event.id);
});

test('C-120: staff can create, edit, and publish events and ticket types', async () => {
  const { staff, org } = await getFx();
  const { event } = await createEvent(staff.token, org.id);
  const p = await api('PATCH', `/api/orgs/${org.id}/events/${event.id}`, {
    token: staff.token,
    body: { title: 'Staff Edited' },
  });
  assert.equal(p.status, 200);
  const { ticket_type } = await createTicketType(staff.token, org.id, event.id);
  const pt = await api('PATCH', `/api/orgs/${org.id}/events/${event.id}/ticket-types/${ticket_type.id}`, {
    token: staff.token,
    body: { name: 'Staff Edited TT' },
  });
  assert.equal(pt.status, 200);
  await publishEvent(staff.token, org.id, event.id);
});

test('C-121: attendee (non-member) gets 404 creating, editing, or publishing events and ticket types', async () => {
  const { attendee, org, pubEv, tt } = await getFx();
  assertError(
    await api('POST', `/api/orgs/${org.id}/events`, {
      token: attendee.token,
      body: {
        title: 'Hack',
        description: 'No',
        timezone: 'UTC',
        starts_at_local: '2028-06-01T10:00',
        ends_at_local: '2028-06-01T12:00',
      },
    }),
    404,
    'not_found',
  );
  assertError(
    await api('PATCH', `/api/orgs/${org.id}/events/${pubEv.id}`, { token: attendee.token, body: { title: 'Hack' } }),
    404,
    'not_found',
  );
  assertError(
    await api('POST', `/api/orgs/${org.id}/events/${pubEv.id}/publish`, { token: attendee.token }),
    404,
    'not_found',
  );
  assertError(
    await api('POST', `/api/orgs/${org.id}/events/${pubEv.id}/ticket-types`, {
      token: attendee.token,
      body: { name: 'Hack', price_cents: 0, quantity: 10 },
    }),
    404,
    'not_found',
  );
  assertError(
    await api('PATCH', `/api/orgs/${org.id}/events/${pubEv.id}/ticket-types/${tt.id}`, {
      token: attendee.token,
      body: { price_cents: 0 },
    }),
    404,
    'not_found',
  );
});

test('C-122: owner can cancel events', async () => {
  const { owner, org } = await getFx();
  const { event } = await createEvent(owner.token, org.id);
  const r = await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.event.status, 'cancelled');
});

test('C-123: staff cannot cancel events (403 forbidden)', async () => {
  const { owner, staff, org } = await getFx();
  const { event } = await createEvent(owner.token, org.id);
  const r = await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: staff.token });
  assertError(r, 403, 'forbidden');
});

test('C-124: attendee cannot cancel events (404 not_found)', async () => {
  const { attendee, org, pubEv } = await getFx();
  const r = await api('POST', `/api/orgs/${org.id}/events/${pubEv.id}/cancel`, { token: attendee.token });
  assertError(r, 404, 'not_found');
});

test('C-125: owner can check in, view attendees, import/export CSV, and upload covers', async () => {
  const { owner, org, pubEv, buyerTickets } = await getOrderFx();
  assert.equal(
    (await api('POST', `/api/orgs/${org.id}/events/${pubEv.id}/check-in`, {
      token: owner.token,
      body: { code: buyerTickets[0].code },
    })).status,
    200,
  );
  assert.equal((await api('GET', `/api/orgs/${org.id}/events/${pubEv.id}/attendees`, { token: owner.token })).status, 200);
  assert.equal((await api('GET', `/api/orgs/${org.id}/events/${pubEv.id}/attendees.csv`, { token: owner.token })).status, 200);
  const csvFd = makeFormFile('file', 'a.csv', Buffer.from('email,name,ticket_type\now@t.test,Ow,General\n'), 'text/csv');
  assert.equal(
    (await api('POST', `/api/orgs/${org.id}/events/${pubEv.id}/attendees/import`, { token: owner.token, formData: csvFd })).status,
    200,
  );
  const imgFd = makeFormFile('file', 'c.png', makeMinimalPng(), 'image/png');
  assert.equal(
    (await api('PUT', `/api/orgs/${org.id}/events/${pubEv.id}/cover`, { token: owner.token, formData: imgFd })).status,
    200,
  );
});

test('C-126: staff can check in, view attendees, import/export CSV, and upload covers', async () => {
  const { staff, org, pubEv, buyerTickets } = await getOrderFx();
  assert.equal(
    (await api('POST', `/api/orgs/${org.id}/events/${pubEv.id}/check-in`, {
      token: staff.token,
      body: { code: buyerTickets[1].code },
    })).status,
    200,
  );
  assert.equal((await api('GET', `/api/orgs/${org.id}/events/${pubEv.id}/attendees`, { token: staff.token })).status, 200);
  assert.equal((await api('GET', `/api/orgs/${org.id}/events/${pubEv.id}/attendees.csv`, { token: staff.token })).status, 200);
  const csvFd = makeFormFile('file', 's.csv', Buffer.from('email,name,ticket_type\nst@t.test,St,General\n'), 'text/csv');
  assert.equal(
    (await api('POST', `/api/orgs/${org.id}/events/${pubEv.id}/attendees/import`, { token: staff.token, formData: csvFd })).status,
    200,
  );
  const imgFd = makeFormFile('file', 'c2.png', makeMinimalPng(), 'image/png');
  assert.equal(
    (await api('PUT', `/api/orgs/${org.id}/events/${pubEv.id}/cover`, { token: staff.token, formData: imgFd })).status,
    200,
  );
});

test('C-127: attendee gets 404 on check-in, attendees, CSV import/export, and cover upload', async () => {
  const { attendee, org, pubEv } = await getFx();
  assertError(
    await api('POST', `/api/orgs/${org.id}/events/${pubEv.id}/check-in`, {
      token: attendee.token,
      body: { code: 'some-ticket-code-0000000000000000' },
    }),
    404,
    'not_found',
  );
  assertError(await api('GET', `/api/orgs/${org.id}/events/${pubEv.id}/attendees`, { token: attendee.token }), 404, 'not_found');
  assertError(await api('GET', `/api/orgs/${org.id}/events/${pubEv.id}/attendees.csv`, { token: attendee.token }), 404, 'not_found');
  const csvFd = makeFormFile('file', 'a.csv', Buffer.from('email,name,ticket_type\n'), 'text/csv');
  assertError(
    await api('POST', `/api/orgs/${org.id}/events/${pubEv.id}/attendees/import`, { token: attendee.token, formData: csvFd }),
    404,
    'not_found',
  );
  const imgFd = makeFormFile('file', 'c.png', makeMinimalPng(), 'image/png');
  assertError(
    await api('PUT', `/api/orgs/${org.id}/events/${pubEv.id}/cover`, { token: attendee.token, formData: imgFd }),
    404,
    'not_found',
  );
});

test('C-128: owner can issue refunds and view the ledger', async () => {
  const { owner, org, pubEv, tt } = await getFx();
  const { order } = await createOrder(owner.token, pubEv.id, [{ ticket_type_id: tt.id, quantity: 1 }]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
  const rf = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('rf128') },
    body: { ticket_ids: [tickets[0].id] },
  });
  assert.equal(rf.status, 201);
  const led = await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token });
  assert.equal(led.status, 200);
});

test('C-129: staff cannot issue refunds or view the ledger (403 forbidden)', async () => {
  const { staff, org, buyerOrder, buyerTickets } = await getOrderFx();
  assertError(await api('GET', `/api/orgs/${org.id}/ledger`, { token: staff.token }), 403, 'forbidden');
  assertError(
    await api('POST', `/api/orgs/${org.id}/orders/${buyerOrder.id}/refunds`, {
      token: staff.token,
      headers: { 'Idempotency-Key': uniqueKey('rf129') },
      body: { ticket_ids: [buyerTickets[0].id] },
    }),
    403,
    'forbidden',
  );
});

test('C-130: attendee cannot issue refunds or view the ledger (404 not_found)', async () => {
  const { attendee, org, buyerOrder, buyerTickets } = await getOrderFx();
  assertError(await api('GET', `/api/orgs/${org.id}/ledger`, { token: attendee.token }), 404, 'not_found');
  assertError(
    await api('POST', `/api/orgs/${org.id}/orders/${buyerOrder.id}/refunds`, {
      token: attendee.token,
      headers: { 'Idempotency-Key': uniqueKey('rf130') },
      body: { ticket_ids: [buyerTickets[0].id] },
    }),
    404,
    'not_found',
  );
});

test('C-131: owner can manage members and webhooks', async () => {
  const { owner, org } = await getFx();
  const extra = await registerUser();
  const add = await api('POST', `/api/orgs/${org.id}/members`, {
    token: owner.token,
    body: { email: extra.email, role: 'staff' },
  });
  assert.equal(add.status, 201);
  const del = await api('DELETE', `/api/orgs/${org.id}/members/${extra.user.id}`, { token: owner.token });
  assert.equal(del.status, 204);
  const wh = await api('GET', `/api/orgs/${org.id}/webhooks`, { token: owner.token });
  assert.equal(wh.status, 200);
});

test('C-132: staff cannot manage members or webhooks (403 forbidden)', async () => {
  const { staff, otherAttendee, org } = await getFx();
  assertError(
    await api('POST', `/api/orgs/${org.id}/members`, {
      token: staff.token,
      body: { email: otherAttendee.email, role: 'staff' },
    }),
    403,
    'forbidden',
  );
  assertError(await api('GET', `/api/orgs/${org.id}/webhooks`, { token: staff.token }), 403, 'forbidden');
  assertError(
    await api('POST', `/api/orgs/${org.id}/webhooks`, {
      token: staff.token,
      body: { url: 'https://example.com/hook', events: ['order.paid'] },
    }),
    403,
    'forbidden',
  );
});

test('C-133: attendee cannot manage members or webhooks (404 not_found)', async () => {
  const { attendee, otherAttendee, org } = await getFx();
  assertError(
    await api('POST', `/api/orgs/${org.id}/members`, {
      token: attendee.token,
      body: { email: otherAttendee.email, role: 'staff' },
    }),
    404,
    'not_found',
  );
  assertError(await api('GET', `/api/orgs/${org.id}/webhooks`, { token: attendee.token }), 404, 'not_found');
});

test('C-134: owner can view published events, buy tickets, and join waitlists', async () => {
  const { owner, org } = await getFx();
  const { event } = await createEvent(owner.token, org.id);
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, { quantity: 1 });
  await publishEvent(owner.token, org.id, event.id);
  assert.equal((await api('GET', `/api/events/${event.id}`, { token: owner.token })).status, 200);
  const buy = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  assert.equal(buy.res.status, 201);
  const wl = await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: owner.token });
  assert.equal(wl.status, 201);
});

test('C-135: staff can view published events, buy tickets, and join waitlists', async () => {
  const { owner, staff, org } = await getFx();
  const { event } = await createEvent(owner.token, org.id);
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, { quantity: 1 });
  await publishEvent(owner.token, org.id, event.id);
  assert.equal((await api('GET', `/api/events/${event.id}`, { token: staff.token })).status, 200);
  const buy = await createOrder(staff.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  assert.equal(buy.res.status, 201);
  const wl = await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: staff.token });
  assert.equal(wl.status, 201);
});

test('C-136: attendee can view published events, buy tickets, and join waitlists', async () => {
  const { owner, attendee, org } = await getFx();
  const { event } = await createEvent(owner.token, org.id);
  const { ticket_type } = await createTicketType(owner.token, org.id, event.id, { quantity: 1 });
  await publishEvent(owner.token, org.id, event.id);
  assert.equal((await api('GET', `/api/events/${event.id}`)).status, 200);
  const buy = await createOrder(attendee.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  assert.equal(buy.res.status, 201);
  const wl = await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: attendee.token });
  assert.equal(wl.status, 201);
});

test('C-137: owner can view their own order and all orders for org events', async () => {
  const { owner, buyerOrder, pubEv, tt } = await getOrderFx();
  assert.equal((await api('GET', `/api/orders/${buyerOrder.id}`, { token: owner.token })).status, 200);
  const { order: ownOrder } = await createOrder(owner.token, pubEv.id, [{ ticket_type_id: tt.id, quantity: 1 }]);
  assert.equal((await api('GET', `/api/orders/${ownOrder.id}`, { token: owner.token })).status, 200);
});

test('C-138: staff can view their own order and all orders for org events', async () => {
  const { staff, buyerOrder, pubEv, tt } = await getOrderFx();
  assert.equal((await api('GET', `/api/orders/${buyerOrder.id}`, { token: staff.token })).status, 200);
  const { order: ownOrder } = await createOrder(staff.token, pubEv.id, [{ ticket_type_id: tt.id, quantity: 1 }]);
  assert.equal((await api('GET', `/api/orders/${ownOrder.id}`, { token: staff.token })).status, 200);
});

test('C-139: attendee can view only their own orders (404 for another user order)', async () => {
  const { attendee, otherAttendee, buyerOrder } = await getOrderFx();
  assert.equal((await api('GET', `/api/orders/${buyerOrder.id}`, { token: attendee.token })).status, 200);
  assertError(await api('GET', `/api/orders/${buyerOrder.id}`, { token: otherAttendee.token }), 404, 'not_found');
});

test('C-140: owner can pay/cancel own order only, not another buyer order', async () => {
  const { owner, pubEv, tt, pendingOrder } = await getOrderFx();
  const { order: ownOrder } = await createOrder(owner.token, pubEv.id, [{ ticket_type_id: tt.id, quantity: 1 }]);
  assert.equal((await api('POST', `/api/orders/${ownOrder.id}/cancel`, { token: owner.token })).status, 200);
  assertError((await payOrder(owner.token, pendingOrder.id, VALID_CARD)).res, 403, 'forbidden');
  assertError(await api('POST', `/api/orders/${pendingOrder.id}/cancel`, { token: owner.token }), 403, 'forbidden');
});

test('C-141: staff can pay/cancel own order only, not another buyer order', async () => {
  const { staff, pubEv, tt, pendingOrder } = await getOrderFx();
  const { order: ownOrder } = await createOrder(staff.token, pubEv.id, [{ ticket_type_id: tt.id, quantity: 1 }]);
  assert.equal((await api('POST', `/api/orders/${ownOrder.id}/cancel`, { token: staff.token })).status, 200);
  assertError((await payOrder(staff.token, pendingOrder.id, VALID_CARD)).res, 403, 'forbidden');
  assertError(await api('POST', `/api/orders/${pendingOrder.id}/cancel`, { token: staff.token }), 403, 'forbidden');
});

test('C-142: attendee can pay/cancel own order only, not another user order', async () => {
  const { otherAttendee, pendingOrder } = await getOrderFx();
  assertError((await payOrder(otherAttendee.token, pendingOrder.id, VALID_CARD)).res, 404, 'not_found');
  assertError(await api('POST', `/api/orders/${pendingOrder.id}/cancel`, { token: otherAttendee.token }), 404, 'not_found');
});

test('C-143: member forbidden from an action in their own org gets 403 forbidden', async () => {
  const { staff, otherAttendee, org } = await getFx();
  assertError(
    await api('POST', `/api/orgs/${org.id}/members`, {
      token: staff.token,
      body: { email: otherAttendee.email, role: 'staff' },
    }),
    403,
    'forbidden',
  );
});

test('C-144: non-member gets 404 not_found for anything inside an org', async () => {
  const { attendee, org, pubEv } = await getFx();
  assertError(await api('GET', `/api/orgs/${org.id}/members`, { token: attendee.token }), 404, 'not_found');
  assertError(await api('GET', `/api/orgs/${org.id}/events/${pubEv.id}`, { token: attendee.token }), 404, 'not_found');
});

test('C-145: owner or staff paying another buyer order in own org returns 403 forbidden', async () => {
  const { owner, staff, pendingOrder } = await getOrderFx();
  assertError((await payOrder(owner.token, pendingOrder.id, VALID_CARD)).res, 403, 'forbidden');
  assertError((await payOrder(staff.token, pendingOrder.id, VALID_CARD)).res, 403, 'forbidden');
});

test('C-146: owner or staff cancelling another buyer order in own org returns 403 forbidden', async () => {
  const { owner, staff, pendingOrder } = await getOrderFx();
  assertError(await api('POST', `/api/orders/${pendingOrder.id}/cancel`, { token: owner.token }), 403, 'forbidden');
  assertError(await api('POST', `/api/orders/${pendingOrder.id}/cancel`, { token: staff.token }), 403, 'forbidden');
});

test('C-147: non-member non-buyer paying another user order returns 404 not_found', async () => {
  const { otherAttendee, pendingOrder } = await getOrderFx();
  assertError((await payOrder(otherAttendee.token, pendingOrder.id, VALID_CARD)).res, 404, 'not_found');
});

test('C-569: non-member non-buyer cancelling another user order returns 404 not_found', async () => {
  const { otherAttendee, pendingOrder } = await getOrderFx();
  assertError(await api('POST', `/api/orders/${pendingOrder.id}/cancel`, { token: otherAttendee.token }), 404, 'not_found');
});

test('C-148: there is no DELETE endpoint to delete an event', async () => {
  const { owner, org, pubEv } = await getFx();
  const r = await api('DELETE', `/api/orgs/${org.id}/events/${pubEv.id}`, { token: owner.token });
  assert.ok(r.status === 404 || r.status === 405, `DELETE event must not succeed, got ${r.status}`);
  // Event still exists
  const check = await api('GET', `/api/orgs/${org.id}/events/${pubEv.id}`, { token: owner.token });
  assert.equal(check.status, 200);
});
