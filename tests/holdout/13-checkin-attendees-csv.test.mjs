import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addMember,
  api,
  assertError,
  assertIsoUtcZ,
  createOrder,
  createTicketType,
  holderEmailOf,
  holderNameOf,
  makeFormFile,
  parseCsv,
  payOrder,
  registerUser,
  setupPublishedEvent,
  uniqueKey,
  VALID_CARD,
} from './lib/client.mjs';

// Check-in (C-424..C-426, C-442..C-444, C-446..C-448)
test('C-424: POST check-in returns 200 {ticket}', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent();
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
  const r = await api('POST', `/api/orgs/${org.id}/events/${event.id}/check-in`, {
    token: owner.token,
    body: { code: tickets[0].code },
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.ticket.id, tickets[0].id);
});

test('C-425: POST check-in validates required code body field', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const r = await api('POST', `/api/orgs/${org.id}/events/${event.id}/check-in`, {
    token: owner.token,
    body: {},
  });
  assertError(r, 400, 'validation_error');
});

test('C-426: POST check-in allows owner and staff, rejects non-member with 404', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 5 } });
  const staff = await registerUser();
  const outsider = await registerUser();
  await addMember(owner.token, org.id, staff.email, 'staff');
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);

  assertError(
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/check-in`, {
      token: outsider.token,
      body: { code: tickets[0].code },
    }),
    404,
    'not_found',
  );
  const r = await api('POST', `/api/orgs/${org.id}/events/${event.id}/check-in`, {
    token: staff.token,
    body: { code: tickets[0].code },
  });
  assert.equal(r.status, 200);
});

test('C-442: check-in transitions a valid ticket to checked_in', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent();
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
  const r = await api('POST', `/api/orgs/${org.id}/events/${event.id}/check-in`, {
    token: owner.token,
    body: { code: tickets[0].code },
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.ticket.status, 'checked_in');
});

test('C-443: check-in records checked_in_at UTC ISO Z timestamp', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent();
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
  const r = await api('POST', `/api/orgs/${org.id}/events/${event.id}/check-in`, {
    token: owner.token,
    body: { code: tickets[0].code },
  });
  assert.equal(r.status, 200);
  assertIsoUtcZ(r.json.ticket.checked_in_at, 'checked_in_at');
});

test('C-444: checking in an already checked-in ticket returns 409 already_checked_in', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent();
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
  assert.equal(
    (await api('POST', `/api/orgs/${org.id}/events/${event.id}/check-in`, {
      token: owner.token,
      body: { code: tickets[0].code },
    })).status,
    200,
  );
  assertError(
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/check-in`, {
      token: owner.token,
      body: { code: tickets[0].code },
    }),
    409,
    'already_checked_in',
  );
});

test('C-446: checking in a void ticket returns 409 ticket_void', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent();
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
  await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('void') },
    body: { ticket_ids: [tickets[0].id] },
  });
  assertError(
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/check-in`, {
      token: owner.token,
      body: { code: tickets[0].code },
    }),
    409,
    'ticket_void',
  );
});

test('C-447: check-in with an unknown code returns 404 not_found', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  assertError(
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/check-in`, {
      token: owner.token,
      body: { code: 'nonexistent-code-000000000000000000000000' },
    }),
    404,
    'not_found',
  );
});

test('C-448: check-in with a valid ticket code from another event (same org) returns 404 not_found', async () => {
  const { owner, org, event: ev1 } = await setupPublishedEvent();
  const { event: ev2, ticket_type: tt2 } = await setupPublishedEvent({ owner, org });
  const { order } = await createOrder(owner.token, ev2.id, [{ ticket_type_id: tt2.id, quantity: 1 }]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
  assertError(
    await api('POST', `/api/orgs/${org.id}/events/${ev1.id}/check-in`, {
      token: owner.token,
      body: { code: tickets[0].code },
    }),
    404,
    'not_found',
  );
});

// Attendees & Search (C-427..C-430, C-449..C-453)
let attFx = null;
async function getAttFx() {
  if (!attFx) {
    const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { name: 'Standard', quantity: 20 } });
    const staff = await registerUser();
    const outsider = await registerUser();
    await addMember(owner.token, org.id, staff.email, 'staff');
    const csv = [
      'email,name,ticket_type',
      'pct.user@example.test,Alice 100% Real,Standard',
      'und.user@example.test,Bob_Smith,Standard',
      'norm.user@example.test,BobXSmith 1000 Real,Standard',
      'camel.CASE@Special.test,Zelda Nightingale,Standard',
    ].join('\n');
    const fd = makeFormFile('file', 'att.csv', Buffer.from(csv), 'text/csv');
    const imp = await api('POST', `/api/orgs/${org.id}/events/${event.id}/attendees/import`, {
      token: owner.token,
      formData: fd,
    });
    assert.equal(imp.status, 200);
    assert.equal(imp.json.imported, 4);
    attFx = { owner, staff, outsider, org, event, ticket_type };
  }
  return attFx;
}

test('C-427: GET attendees returns 200 paginated list', async () => {
  const { owner, org, event } = await getAttFx();
  const r = await api('GET', `/api/orgs/${org.id}/events/${event.id}/attendees`, { token: owner.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.items.length, 4);
  assert.equal(r.json.next_cursor, null);
});

test('C-428: attendee items include holder details and ticket status', async () => {
  const { owner, org, event } = await getAttFx();
  const r = await api('GET', `/api/orgs/${org.id}/events/${event.id}/attendees`, { token: owner.token });
  for (const t of r.json.items) {
    assert.ok(holderEmailOf(t));
    assert.ok(holderNameOf(t));
    assert.equal(t.status, 'valid');
  }
});

test('C-429: GET attendees supports ?q= search parameter', async () => {
  const { owner, org, event } = await getAttFx();
  const r = await api('GET', `/api/orgs/${org.id}/events/${event.id}/attendees?q=Nightingale`, { token: owner.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.items.length, 1);
  assert.equal(holderNameOf(r.json.items[0]), 'Zelda Nightingale');
});

test('C-430: GET attendees allows owner and staff, rejects non-member with 404', async () => {
  const { staff, outsider, org, event } = await getAttFx();
  assert.equal((await api('GET', `/api/orgs/${org.id}/events/${event.id}/attendees`, { token: staff.token })).status, 200);
  assertError(
    await api('GET', `/api/orgs/${org.id}/events/${event.id}/attendees`, { token: outsider.token }),
    404,
    'not_found',
  );
});

test('C-449: attendees ?q= matches substring of holder name', async () => {
  const { owner, org, event } = await getAttFx();
  const r = await api('GET', `/api/orgs/${org.id}/events/${event.id}/attendees?q=hting`, { token: owner.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.items.length, 1);
  assert.equal(holderNameOf(r.json.items[0]), 'Zelda Nightingale');
});

test('C-450: attendees ?q= matches substring of holder email', async () => {
  const { owner, org, event } = await getAttFx();
  const r = await api('GET', `/api/orgs/${org.id}/events/${event.id}/attendees?q=special.test`, { token: owner.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.items.length, 1);
  assert.equal(holderEmailOf(r.json.items[0]).toLowerCase(), 'camel.case@special.test');
});

test('C-451: attendees ?q= search is case-insensitive', async () => {
  const { owner, org, event } = await getAttFx();
  const r = await api('GET', `/api/orgs/${org.id}/events/${event.id}/attendees?q=zElDa`, { token: owner.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.items.length, 1);
});

test('C-452: attendees ?q= treats % literally rather than as SQL wildcard', async () => {
  const { owner, org, event } = await getAttFx();
  const r1 = await api('GET', `/api/orgs/${org.id}/events/${event.id}/attendees?q=${encodeURIComponent('%')}`, {
    token: owner.token,
  });
  assert.equal(r1.status, 200);
  assert.equal(r1.json.items.length, 1, `Expected only 1 match for literal %, got ${r1.json.items.length}`);
  assert.equal(holderNameOf(r1.json.items[0]), 'Alice 100% Real');

  const r2 = await api('GET', `/api/orgs/${org.id}/events/${event.id}/attendees?q=${encodeURIComponent('100%')}`, {
    token: owner.token,
  });
  assert.equal(r2.json.items.length, 1);
  assert.equal(holderNameOf(r2.json.items[0]), 'Alice 100% Real');
});

test('C-453: attendees ?q= treats _ literally rather than as SQL single-char wildcard', async () => {
  const { owner, org, event } = await getAttFx();
  const r1 = await api('GET', `/api/orgs/${org.id}/events/${event.id}/attendees?q=${encodeURIComponent('Bob_Smith')}`, {
    token: owner.token,
  });
  assert.equal(r1.status, 200);
  assert.equal(r1.json.items.length, 1, `Expected only Bob_Smith, not BobXSmith; got ${r1.json.items.length}`);
  assert.equal(holderNameOf(r1.json.items[0]), 'Bob_Smith');

  const r2 = await api('GET', `/api/orgs/${org.id}/events/${event.id}/attendees?q=_`, { token: owner.token });
  assert.equal(r2.json.items.length, 1);
  assert.equal(holderNameOf(r2.json.items[0]), 'Bob_Smith');
});

// CSV Import (C-431..C-433, C-454..C-470)
test('C-431: POST attendees/import returns 200 {imported, errors}', async () => {
  const { owner, org, event } = await setupPublishedEvent({ ticketType: { name: 'GA', quantity: 10 } });
  const fd = makeFormFile('file', 'i.csv', Buffer.from('email,name,ticket_type\na@b.test,Alice,GA\n'), 'text/csv');
  const r = await api('POST', `/api/orgs/${org.id}/events/${event.id}/attendees/import`, {
    token: owner.token,
    formData: fd,
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.imported, 1);
  assert.deepEqual(r.json.errors, []);
});

test('C-432: POST attendees/import requires multipart/form-data file field', async () => {
  const { owner, org, event } = await setupPublishedEvent({ ticketType: { name: 'GA', quantity: 10 } });
  const r = await api('POST', `/api/orgs/${org.id}/events/${event.id}/attendees/import`, {
    token: owner.token,
    body: { csv: 'email,name,ticket_type\n' },
  });
  assertError(r, 400, 'validation_error');
});

test('C-433: POST attendees/import allows owner and staff, rejects non-member with 404', async () => {
  const { owner, org, event } = await setupPublishedEvent({ ticketType: { name: 'GA', quantity: 10 } });
  const staff = await registerUser();
  const outsider = await registerUser();
  await addMember(owner.token, org.id, staff.email, 'staff');
  const mk = () => makeFormFile('file', 'i.csv', Buffer.from('email,name,ticket_type\ns@b.test,StaffImp,GA\n'), 'text/csv');
  assert.equal(
    (await api('POST', `/api/orgs/${org.id}/events/${event.id}/attendees/import`, { token: staff.token, formData: mk() })).status,
    200,
  );
  assertError(
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/attendees/import`, { token: outsider.token, formData: mk() }),
    404,
    'not_found',
  );
});

test('C-454: CSV import expects columns email, name, ticket_type', async () => {
  const { owner, org, event } = await setupPublishedEvent({ ticketType: { name: 'GA', quantity: 10 } });
  const bad = makeFormFile('file', 'bad.csv', Buffer.from('mail,fullname,tier\na@b.test,Alice,GA\n'), 'text/csv');
  const r = await api('POST', `/api/orgs/${org.id}/events/${event.id}/attendees/import`, {
    token: owner.token,
    formData: bad,
  });
  assertError(r, 400, 'validation_error');
});

test('C-455: CSV import requires a header row', async () => {
  const { owner, org, event } = await setupPublishedEvent({ ticketType: { name: 'GA', quantity: 10 } });
  const noHdr = makeFormFile('file', 'nohdr.csv', Buffer.from('a@b.test,Alice,GA\n'), 'text/csv');
  const r = await api('POST', `/api/orgs/${org.id}/events/${event.id}/attendees/import`, {
    token: owner.token,
    formData: noHdr,
  });
  assertError(r, 400, 'validation_error');
});

test('C-456: CSV import resolves ticket_type by name for this event and rejects unknown names as row error', async () => {
  const { owner, org, event } = await setupPublishedEvent({ ticketType: { name: 'GoldPass', quantity: 10 } });
  const csv = 'email,name,ticket_type\nok@b.test,Ok User,GoldPass\nbad@b.test,Bad User,SilverPass\n';
  const r = await api('POST', `/api/orgs/${org.id}/events/${event.id}/attendees/import`, {
    token: owner.token,
    formData: makeFormFile('file', 't.csv', Buffer.from(csv), 'text/csv'),
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.imported, 1);
  assert.equal(r.json.errors.length, 1);
  assert.equal(r.json.errors[0].row, 2);
});

test('C-457: CSV import handles UTF-8 names cleanly', async () => {
  const { owner, org, event } = await setupPublishedEvent({ ticketType: { name: 'GA', quantity: 10 } });
  const csv = 'email,name,ticket_type\nutf8@b.test,Renée Müller-田中,GA\n';
  const r = await api('POST', `/api/orgs/${org.id}/events/${event.id}/attendees/import`, {
    token: owner.token,
    formData: makeFormFile('file', 'u.csv', Buffer.from(csv, 'utf8'), 'text/csv'),
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.imported, 1);
  const att = await api('GET', `/api/orgs/${org.id}/events/${event.id}/attendees`, { token: owner.token });
  assert.equal(holderNameOf(att.json.items[0]), 'Renée Müller-田中');
});

test('C-458: CSV import issues one complimentary ticket per valid row and decrements remaining', async () => {
  const { owner, org, event } = await setupPublishedEvent({ ticketType: { name: 'GA', price_cents: 5000, quantity: 10 } });
  const csv = 'email,name,ticket_type\na@b.test,A,GA\nb@b.test,B,GA\n';
  const r = await api('POST', `/api/orgs/${org.id}/events/${event.id}/attendees/import`, {
    token: owner.token,
    formData: makeFormFile('file', 'c.csv', Buffer.from(csv), 'text/csv'),
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.imported, 2);
  assert.equal((await api('GET', `/api/events/${event.id}`)).json.ticket_types[0].remaining, 8);
});

test('C-459: CSV-imported complimentary tickets have price 0 (refunding/cancelling event refunds 0 for them)', async () => {
  const { owner, org, event } = await setupPublishedEvent({ ticketType: { name: 'GA', price_cents: 5000, quantity: 10 } });
  const csv = 'email,name,ticket_type\ncomp@b.test,Comp,GA\n';
  await api('POST', `/api/orgs/${org.id}/events/${event.id}/attendees/import`, {
    token: owner.token,
    formData: makeFormFile('file', 'c.csv', Buffer.from(csv), 'text/csv'),
  });
  // Cancel event -> comp ticket is voided, refunded_cents stays 0
  await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
  const led = await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token });
  assert.equal(led.json.summary.refunded_cents, 0);
});

test('C-460: CSV import creates no orders', async () => {
  const { owner, org, event } = await setupPublishedEvent({ ticketType: { name: 'GA', price_cents: 5000, quantity: 10 } });
  const csv = 'email,name,ticket_type\ncomp@b.test,Comp,GA\n';
  await api('POST', `/api/orgs/${org.id}/events/${event.id}/attendees/import`, {
    token: owner.token,
    formData: makeFormFile('file', 'c.csv', Buffer.from(csv), 'text/csv'),
  });
  const ords = await api('GET', `/api/orgs/${org.id}/orders`, { token: owner.token });
  assert.equal(ords.json.items.length, 0);
});

test('C-461: CSV import writes no ledger entries', async () => {
  const { owner, org, event } = await setupPublishedEvent({ ticketType: { name: 'GA', price_cents: 5000, quantity: 10 } });
  const csv = 'email,name,ticket_type\ncomp@b.test,Comp,GA\n';
  await api('POST', `/api/orgs/${org.id}/events/${event.id}/attendees/import`, {
    token: owner.token,
    formData: makeFormFile('file', 'c.csv', Buffer.from(csv), 'text/csv'),
  });
  const led = await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token });
  assert.equal(led.json.items.length, 0);
});

test('C-462: CSV import sets ticket holder email and name from the row', async () => {
  const { owner, org, event } = await setupPublishedEvent({ ticketType: { name: 'GA', quantity: 10 } });
  const holder = await registerUser();
  const csv = `email,name,ticket_type\n${holder.email},Row Holder,GA\n`;
  await api('POST', `/api/orgs/${org.id}/events/${event.id}/attendees/import`, {
    token: owner.token,
    formData: makeFormFile('file', 'c.csv', Buffer.from(csv), 'text/csv'),
  });
  const att = await api('GET', `/api/orgs/${org.id}/events/${event.id}/attendees`, { token: owner.token });
  assert.equal(holderEmailOf(att.json.items[0]).toLowerCase(), holder.email.toLowerCase());
  assert.equal(holderNameOf(att.json.items[0]), 'Row Holder');
  // Holder also sees it in GET /api/me/tickets
  const myTix = await api('GET', '/api/me/tickets', { token: holder.token });
  assert.equal(myTix.json.items.length, 1);
});

test('C-463: CSV import skips invalid rows without aborting valid rows', async () => {
  const { owner, org, event } = await setupPublishedEvent({ ticketType: { name: 'GA', quantity: 10 } });
  const csv = [
    'email,name,ticket_type',
    'v1@b.test,Valid One,GA',
    'not-an-email,Bad Email,GA',
    'v2@b.test,Valid Two,GA',
    'v3@b.test,,GA',
    'v4@b.test,Unknown Tier,NOPE',
  ].join('\n');
  const r = await api('POST', `/api/orgs/${org.id}/events/${event.id}/attendees/import`, {
    token: owner.token,
    formData: makeFormFile('file', 'mix.csv', Buffer.from(csv), 'text/csv'),
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.imported, 2);
  assert.equal(r.json.errors.length, 3);
});

test('C-464: CSV import errors have {row, reason} shape', async () => {
  const { owner, org, event } = await setupPublishedEvent({ ticketType: { name: 'GA', quantity: 10 } });
  const csv = 'email,name,ticket_type\nbademail,Name,GA\n';
  const r = await api('POST', `/api/orgs/${org.id}/events/${event.id}/attendees/import`, {
    token: owner.token,
    formData: makeFormFile('file', 'err.csv', Buffer.from(csv), 'text/csv'),
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.errors.length, 1);
  assert.equal(typeof r.json.errors[0].row, 'number');
  assert.equal(typeof r.json.errors[0].reason, 'string');
  assert.ok(r.json.errors[0].reason.length > 0);
});

test('C-465: CSV import error row numbers count data rows from 1 (header excluded)', async () => {
  const { owner, org, event } = await setupPublishedEvent({ ticketType: { name: 'GA', quantity: 10 } });
  const csv = [
    'email,name,ticket_type',
    'ok1@b.test,Good1,GA',
    'bad-email,BadRow2,GA',
    'ok3@b.test,Good3,GA',
    'ok4@b.test,BadRow4,UnknownType',
  ].join('\n');
  const r = await api('POST', `/api/orgs/${org.id}/events/${event.id}/attendees/import`, {
    token: owner.token,
    formData: makeFormFile('file', 'rows.csv', Buffer.from(csv), 'text/csv'),
  });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.errors.map((e) => e.row).sort((a, b) => a - b), [2, 4]);
});

test('C-466: valid rows in a CSV with errors are still imported', async () => {
  const { owner, org, event } = await setupPublishedEvent({ ticketType: { name: 'GA', quantity: 10 } });
  const csv = 'email,name,ticket_type\nok@b.test,Kept,GA\nbad,Dropped,GA\n';
  const r = await api('POST', `/api/orgs/${org.id}/events/${event.id}/attendees/import`, {
    token: owner.token,
    formData: makeFormFile('file', 'keep.csv', Buffer.from(csv), 'text/csv'),
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.imported, 1);
  const att = await api('GET', `/api/orgs/${org.id}/events/${event.id}/attendees`, { token: owner.token });
  assert.equal(att.json.items.length, 1);
  assert.equal(holderNameOf(att.json.items[0]), 'Kept');
});

test('C-467: CSV import requiring more tickets than remaining returns 409 sold_out', async () => {
  const { owner, org, event } = await setupPublishedEvent({ ticketType: { name: 'Scarce', quantity: 2 } });
  const csv = 'email,name,ticket_type\na@b.test,A,Scarce\nb@b.test,B,Scarce\nc@b.test,C,Scarce\n';
  const r = await api('POST', `/api/orgs/${org.id}/events/${event.id}/attendees/import`, {
    token: owner.token,
    formData: makeFormFile('file', 'short.csv', Buffer.from(csv), 'text/csv'),
  });
  assertError(r, 409, 'sold_out');
});

test('C-468: rejected CSV import on sold_out creates nothing (including for other ticket types in the file)', async () => {
  const { owner, org, event, ticket_type: ttPlenty } = await setupPublishedEvent({
    ticketType: { name: 'Plenty', quantity: 10 },
  });
  const { ticket_type: ttScarce } = await createTicketType(owner.token, org.id, event.id, {
    name: 'Scarce',
    price_cents: 0,
    quantity: 1,
  });
  const csv = [
    'email,name,ticket_type',
    'p1@b.test,P1,Plenty',
    's1@b.test,S1,Scarce',
    's2@b.test,S2,Scarce',
  ].join('\n');
  const r = await api('POST', `/api/orgs/${org.id}/events/${event.id}/attendees/import`, {
    token: owner.token,
    formData: makeFormFile('file', 'aon.csv', Buffer.from(csv), 'text/csv'),
  });
  assertError(r, 409, 'sold_out');
  const att = await api('GET', `/api/orgs/${org.id}/events/${event.id}/attendees`, { token: owner.token });
  assert.equal(att.json.items.length, 0);
  const pub = await api('GET', `/api/events/${event.id}`);
  const byId = new Map(pub.json.ticket_types.map((t) => [t.id, t.remaining]));
  assert.equal(byId.get(ttPlenty.id), 10);
  assert.equal(byId.get(ttScarce.id), 1);
});

test('C-469: CSV import over 1,048,576 bytes returns 413 payload_too_large', async () => {
  const { owner, org, event } = await setupPublishedEvent({ ticketType: { name: 'GA', quantity: 100 } });
  const header = 'email,name,ticket_type\n';
  // Single long line or many rows exceeding 1,048,576 bytes with <= 1000 rows
  const pad = 'x'.repeat(2000);
  const lines = [header.trim()];
  while (Buffer.byteLength(lines.join('\n')) <= 1_048_576) {
    lines.push(`u${lines.length}@b.test,${pad},GA`);
  }
  assert.ok(lines.length - 1 <= 1000, 'keep row count <= 1000 so size limit triggers');
  const buf = Buffer.from(lines.join('\n'));
  assert.ok(buf.length > 1_048_576);
  const r = await api('POST', `/api/orgs/${org.id}/events/${event.id}/attendees/import`, {
    token: owner.token,
    formData: makeFormFile('file', 'big.csv', buf, 'text/csv'),
  });
  assertError(r, 413, 'payload_too_large');
});

test('C-470: CSV import with more than 1,000 data rows returns 413 payload_too_large', async () => {
  const { owner, org, event } = await setupPublishedEvent({ ticketType: { name: 'GA', quantity: 2000 } });
  const lines = ['email,name,ticket_type'];
  for (let i = 1; i <= 1001; i++) {
    lines.push(`u${i}@b.test,N${i},GA`);
  }
  const buf = Buffer.from(lines.join('\n'));
  assert.ok(buf.length < 1_048_576, 'keep file size under 1 MB so row limit triggers');
  const r = await api('POST', `/api/orgs/${org.id}/events/${event.id}/attendees/import`, {
    token: owner.token,
    formData: makeFormFile('file', 'many.csv', buf, 'text/csv'),
  });
  assertError(r, 413, 'payload_too_large');
});

// CSV Export (C-434, C-435, C-471..C-473)
test('C-434: GET attendees.csv returns 200 with Content-Type text/csv', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const r = await api('GET', `/api/orgs/${org.id}/events/${event.id}/attendees.csv`, { token: owner.token });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type') || '', /text\/csv/i);
});

test('C-435: GET attendees.csv allows owner and staff, rejects non-member with 404', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const staff = await registerUser();
  const outsider = await registerUser();
  await addMember(owner.token, org.id, staff.email, 'staff');
  assert.equal((await api('GET', `/api/orgs/${org.id}/events/${event.id}/attendees.csv`, { token: staff.token })).status, 200);
  assertError(
    await api('GET', `/api/orgs/${org.id}/events/${event.id}/attendees.csv`, { token: outsider.token }),
    404,
    'not_found',
  );
});

test('C-471: CSV export columns are ticket_id, email, name, ticket_type, seat, status, checked_in_at (updated by Addendum B C-827)', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const r = await api('GET', `/api/orgs/${org.id}/events/${event.id}/attendees.csv`, { token: owner.token });
  assert.equal(r.status, 200);
  const rows = parseCsv(r.text);
  assert.deepEqual(rows[0], ['ticket_id', 'email', 'name', 'ticket_type', 'seat', 'status', 'checked_in_at']);
});

test('C-472: CSV export includes every ticket of the event in every status (valid, checked_in, void)', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { name: 'AllStat', quantity: 10 } });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 3 }]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
  // Check in ticket 0, refund ticket 1, leave ticket 2 valid
  await api('POST', `/api/orgs/${org.id}/events/${event.id}/check-in`, {
    token: owner.token,
    body: { code: tickets[0].code },
  });
  await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('exp') },
    body: { ticket_ids: [tickets[1].id] },
  });

  const r = await api('GET', `/api/orgs/${org.id}/events/${event.id}/attendees.csv`, { token: owner.token });
  assert.equal(r.status, 200);
  const rows = parseCsv(r.text);
  assert.equal(rows.length, 4); // header + 3 tickets
  const byId = new Map(rows.slice(1).map((row) => [row[0], row]));
  assert.equal(byId.get(tickets[0].id)[4], '');
  assert.equal(byId.get(tickets[0].id)[5], 'checked_in');
  assertIsoUtcZ(byId.get(tickets[0].id)[6], 'csv checked_in_at');
  assert.equal(byId.get(tickets[1].id)[5], 'void');
  assert.equal(byId.get(tickets[2].id)[5], 'valid');
});

test('C-473: CSV export neutralises formula injection cells starting with =, +, -, @, tab, or CR', async () => {
  const { owner, org, event } = await setupPublishedEvent({ ticketType: { name: 'Inj', quantity: 20 } });
  const payloads = [
    ['f1@b.test', '=CMD("calc")'],
    ['f2@b.test', '+1+1'],
    ['f3@b.test', '-2+3'],
    ['f4@b.test', '@SUM(A1:A2)'],
    ['f5@b.test', '\t=1+1'],
    ['f6@b.test', '\r=1+1'],
  ];
  const csvQuote = (s) => `"${s.replace(/"/g, '""')}"`;
  const csv = [
    'email,name,ticket_type',
    ...payloads.map(([email, name]) => `${email},${csvQuote(name)},Inj`),
  ].join('\n');
  const imp = await api('POST', `/api/orgs/${org.id}/events/${event.id}/attendees/import`, {
    token: owner.token,
    formData: makeFormFile('file', 'inj.csv', Buffer.from(csv), 'text/csv'),
  });
  assert.equal(imp.status, 200);
  assert.equal(imp.json.imported, payloads.length);
  const r = await api('GET', `/api/orgs/${org.id}/events/${event.id}/attendees.csv`, { token: owner.token });
  assert.equal(r.status, 200);
  const rows = parseCsv(r.text);
  assert.equal(rows.length, payloads.length + 1);
  for (const row of rows.slice(1)) {
    const nameCell = row[2];
    assert.ok(
      !/^[=+\-@\t\r]/.test(nameCell),
      `CSV formula cell was NOT neutralised: ${JSON.stringify(nameCell)}`,
    );
  }
});
