import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addMember,
  addTeamMember,
  api,
  assertError,
  assertIsoUtcZ,
  assertOpaqueId,
  CAN_RUN_EXPIRY,
  createEvent,
  createOrder,
  createOrg,
  createPromoCode,
  createTeam,
  createTicketType,
  ENV,
  patchPromoCode,
  payOrder,
  publishEvent,
  registerUser,
  setupPublishedEvent,
  sleep,
  uniqueKey,
  VALID_CARD,
} from './lib/client.mjs';

// ============================================================================
// Promo Codes: Endpoints & Team Access (C-684 .. C-692)
// ============================================================================

test('C-684: promo-code routes return 404 for staff in teams on events they do not cover', async () => {
  const owner = await registerUser();
  const staff = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, staff.email, 'staff');

  const { team: teamA } = await createTeam(owner.token, org.id, { name: 'Team A' });
  const { team: teamB } = await createTeam(owner.token, org.id, { name: 'Team B' });
  await addTeamMember(owner.token, org.id, teamA.id, staff.user.id, 'lead');

  const { event: evB } = await createEvent(owner.token, org.id, { title: 'B Event', team_id: teamB.id });
  const { promo_code } = await createPromoCode(owner.token, org.id, evB.id, { code: 'TEAMB10' });

  // POST on uncovered event -> 404 (even with invalid body: 404 > 400)
  assertError(
    await api('POST', `/api/orgs/${org.id}/events/${evB.id}/promo-codes`, {
      token: staff.token,
      body: { code: 'X' },
    }),
    404,
    'not_found',
  );
  // GET on uncovered event -> 404
  assertError(
    await api('GET', `/api/orgs/${org.id}/events/${evB.id}/promo-codes`, { token: staff.token }),
    404,
    'not_found',
  );
  // PATCH on uncovered event -> 404
  assertError(
    await api('PATCH', `/api/orgs/${org.id}/events/${evB.id}/promo-codes/${promo_code.id}`, {
      token: staff.token,
      body: { active: false },
    }),
    404,
    'not_found',
  );
});

test('C-685: promo-code routes allow staff in teams on covered events (own team, child team, no-team)', async () => {
  const owner = await registerUser();
  const staff = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, staff.email, 'staff');

  const { team: parent } = await createTeam(owner.token, org.id, { name: 'Parent' });
  const { team: child } = await createTeam(owner.token, org.id, { name: 'Child', parent_team_id: parent.id });
  await addTeamMember(owner.token, org.id, parent.id, staff.user.id, 'member');

  const { event: evChild } = await createEvent(owner.token, org.id, { title: 'Child Ev', team_id: child.id });
  const { event: evNone } = await createEvent(owner.token, org.id, { title: 'No Team Ev', team_id: null });

  for (const ev of [evChild, evNone]) {
    const cr = await api('POST', `/api/orgs/${org.id}/events/${ev.id}/promo-codes`, {
      token: staff.token,
      body: { code: 'COVER-10', discount_type: 'percent', discount_value: 10 },
    });
    assert.equal(cr.status, 201);
    const list = await api('GET', `/api/orgs/${org.id}/events/${ev.id}/promo-codes`, { token: staff.token });
    assert.equal(list.status, 200);
    assert.equal(list.json.items.length, 1);
    const pa = await api('PATCH', `/api/orgs/${org.id}/events/${ev.id}/promo-codes/${cr.json.promo_code.id}`, {
      token: staff.token,
      body: { active: false },
    });
    assert.equal(pa.status, 200);
    assert.equal(pa.json.promo_code.active, false);
  }
});

test('C-686: POST /api/orgs/{orgId}/events/{eventId}/promo-codes returns 201 {promo_code}', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const r = await api('POST', `/api/orgs/${org.id}/events/${event.id}/promo-codes`, {
    token: owner.token,
    body: { code: 'WELCOME-15', discount_type: 'percent', discount_value: 15 },
  });
  assert.equal(r.status, 201);
  assert.ok(r.json && r.json.promo_code);
  assertOpaqueId(r.json.promo_code.id, 'promo_code.id');
  assert.equal(r.json.promo_code.code, 'WELCOME-15');
  assert.equal(r.json.promo_code.discount_type, 'percent');
  assert.equal(r.json.promo_code.discount_value, 15);
});

test('C-687: POST promo-codes allows owner and staff, rejects non-member with 404 and unauthenticated with 401', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const staff = await registerUser();
  const outsider = await registerUser();
  await addMember(owner.token, org.id, staff.email, 'staff');

  assertError(
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/promo-codes`, {
      body: { code: 'UNAUTH', discount_type: 'percent', discount_value: 10 },
    }),
    401,
    'unauthenticated',
  );
  assertError(
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/promo-codes`, {
      token: outsider.token,
      body: { code: 'OUTSIDER', discount_type: 'percent', discount_value: 10 },
    }),
    404,
    'not_found',
  );
  const stRes = await api('POST', `/api/orgs/${org.id}/events/${event.id}/promo-codes`, {
    token: staff.token,
    body: { code: 'STAFF-OK', discount_type: 'amount', discount_value: 500 },
  });
  assert.equal(stRes.status, 201);
});

test('C-688: GET /api/orgs/{orgId}/events/{eventId}/promo-codes returns 200 paginated list oldest first', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const created = [];
  for (const code of ['FIRST-1', 'SECOND-2', 'THIRD-3', 'FOURTH-4']) {
    const { promo_code } = await createPromoCode(owner.token, org.id, event.id, { code });
    created.push(promo_code.id);
  }
  const p1 = await api('GET', `/api/orgs/${org.id}/events/${event.id}/promo-codes?limit=2`, { token: owner.token });
  assert.equal(p1.status, 200);
  assert.equal(p1.json.items.length, 2);
  assert.ok(p1.json.next_cursor);

  const p2 = await api(
    'GET',
    `/api/orgs/${org.id}/events/${event.id}/promo-codes?limit=2&cursor=${encodeURIComponent(p1.json.next_cursor)}`,
    { token: owner.token },
  );
  assert.equal(p2.status, 200);
  assert.equal(p2.json.items.length, 2);
  assert.equal(p2.json.next_cursor, null);
  assert.deepEqual(
    [...p1.json.items, ...p2.json.items].map((p) => p.id),
    created,
  );
  // Tampered cursor -> 400
  assertError(
    await api('GET', `/api/orgs/${org.id}/events/${event.id}/promo-codes?cursor=tampered-invalid`, {
      token: owner.token,
    }),
    400,
    'validation_error',
  );
});

test('C-689: GET promo-codes allows owner and staff, rejects non-member with 404 and unauthenticated with 401', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const staff = await registerUser();
  const outsider = await registerUser();
  await addMember(owner.token, org.id, staff.email, 'staff');

  assertError(await api('GET', `/api/orgs/${org.id}/events/${event.id}/promo-codes`), 401, 'unauthenticated');
  assertError(
    await api('GET', `/api/orgs/${org.id}/events/${event.id}/promo-codes`, { token: outsider.token }),
    404,
    'not_found',
  );
  assert.equal(
    (await api('GET', `/api/orgs/${org.id}/events/${event.id}/promo-codes`, { token: staff.token })).status,
    200,
  );
});

test('C-690: PATCH /api/orgs/{orgId}/events/{eventId}/promo-codes/{promoId} returns 200 {promo_code}', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const { promo_code } = await createPromoCode(owner.token, org.id, event.id, { code: 'PATCH-ME', max_redemptions: 5 });
  const r = await api('PATCH', `/api/orgs/${org.id}/events/${event.id}/promo-codes/${promo_code.id}`, {
    token: owner.token,
    body: { max_redemptions: 10, active: false },
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.promo_code.id, promo_code.id);
  assert.equal(r.json.promo_code.max_redemptions, 10);
  assert.equal(r.json.promo_code.active, false);
});

test('C-691: PATCH promo code of another event or another org returns 404', async () => {
  const { owner, org, event: ev1 } = await setupPublishedEvent();
  const { event: ev2 } = await createEvent(owner.token, org.id);
  const { promo_code: p1 } = await createPromoCode(owner.token, org.id, ev1.id, { code: 'EV1-CODE' });

  // Same org, different event -> 404
  assertError(
    await api('PATCH', `/api/orgs/${org.id}/events/${ev2.id}/promo-codes/${p1.id}`, {
      token: owner.token,
      body: { active: false },
    }),
    404,
    'not_found',
  );

  // Another org's owner -> 404
  const other = await registerUser();
  const { org: org2 } = await createOrg(other.token);
  const { event: otherEv } = await createEvent(other.token, org2.id);
  assertError(
    await api('PATCH', `/api/orgs/${org2.id}/events/${otherEv.id}/promo-codes/${p1.id}`, {
      token: other.token,
      body: { active: false },
    }),
    404,
    'not_found',
  );
});

test('C-692: PATCH promo-codes allows owner and staff, rejects non-member with 404 and unauthenticated with 401', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const staff = await registerUser();
  const outsider = await registerUser();
  await addMember(owner.token, org.id, staff.email, 'staff');
  const { promo_code } = await createPromoCode(owner.token, org.id, event.id, { code: 'PATCH-AUTH' });

  assertError(
    await api('PATCH', `/api/orgs/${org.id}/events/${event.id}/promo-codes/${promo_code.id}`, {
      body: { active: false },
    }),
    401,
    'unauthenticated',
  );
  assertError(
    await api('PATCH', `/api/orgs/${org.id}/events/${event.id}/promo-codes/${promo_code.id}`, {
      token: outsider.token,
      body: { active: false },
    }),
    404,
    'not_found',
  );
  const stRes = await api('PATCH', `/api/orgs/${org.id}/events/${event.id}/promo-codes/${promo_code.id}`, {
    token: staff.token,
    body: { active: false },
  });
  assert.equal(stRes.status, 200);
});

// ============================================================================
// Promo Codes: Fields & Validation (C-693 .. C-712)
// ============================================================================

test('C-693: promo code requires code field (missing returns 400)', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  assertError(
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/promo-codes`, {
      token: owner.token,
      body: { discount_type: 'percent', discount_value: 10 },
    }),
    400,
    'validation_error',
  );
});

test('C-694: promo code length must be 4 to 32 characters (3 and 33 return 400, 4 and 32 succeed)', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  assertError(
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/promo-codes`, {
      token: owner.token,
      body: { code: 'ABC', discount_type: 'percent', discount_value: 10 },
    }),
    400,
    'validation_error',
  );
  assertError(
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/promo-codes`, {
      token: owner.token,
      body: { code: 'A'.repeat(33), discount_type: 'percent', discount_value: 10 },
    }),
    400,
    'validation_error',
  );
  const r4 = await api('POST', `/api/orgs/${org.id}/events/${event.id}/promo-codes`, {
    token: owner.token,
    body: { code: 'ABCD', discount_type: 'percent', discount_value: 10 },
  });
  assert.equal(r4.status, 201);
  const r32 = await api('POST', `/api/orgs/${org.id}/events/${event.id}/promo-codes`, {
    token: owner.token,
    body: { code: 'B'.repeat(32), discount_type: 'percent', discount_value: 10 },
  });
  assert.equal(r32.status, 201);
});

test('C-695: promo code allows only letters, digits and hyphens (other characters return 400)', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  for (const bad of ['SAVE_10', 'SAVE 10', 'SAVE!10', 'SAVE.10', 'SAVE$10', 'SAVE/10']) {
    assertError(
      await api('POST', `/api/orgs/${org.id}/events/${event.id}/promo-codes`, {
        token: owner.token,
        body: { code: bad, discount_type: 'percent', discount_value: 10 },
      }),
      400,
      'validation_error',
    );
  }
  const ok = await api('POST', `/api/orgs/${org.id}/events/${event.id}/promo-codes`, {
    token: owner.token,
    body: { code: 'Abc-123-XYZ', discount_type: 'percent', discount_value: 10 },
  });
  assert.equal(ok.status, 201);
});

test('C-696: orders match promo code ignoring case', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 2000, quantity: 10 } });
  await createPromoCode(owner.token, org.id, event.id, { code: 'Summer-20', discount_type: 'percent', discount_value: 20 });
  const buyer = await registerUser();
  const { res, order } = await createOrder(
    buyer.token,
    event.id,
    [{ ticket_type_id: ticket_type.id, quantity: 1 }],
    uniqueKey('ci'),
    { promo_code: 'sUmMeR-20' },
  );
  assert.equal(res.status, 201);
  assert.equal(order.discount_cents, 400);
  assert.equal(order.total_cents, 1600);
});

test('C-697: promo code is returned in upper case in create, list, patch, and order responses', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 10 } });
  const { promo_code } = await createPromoCode(owner.token, org.id, event.id, {
    code: 'lower-case-99',
    discount_type: 'amount',
    discount_value: 100,
  });
  assert.equal(promo_code.code, 'LOWER-CASE-99');

  const list = await api('GET', `/api/orgs/${org.id}/events/${event.id}/promo-codes`, { token: owner.token });
  assert.equal(list.json.items[0].code, 'LOWER-CASE-99');

  const { promo_code: patched } = await patchPromoCode(owner.token, org.id, event.id, promo_code.id, { max_redemptions: 50 });
  assert.equal(patched.code, 'LOWER-CASE-99');

  const buyer = await registerUser();
  const { order } = await createOrder(
    buyer.token,
    event.id,
    [{ ticket_type_id: ticket_type.id, quantity: 1 }],
    uniqueKey('uc'),
    { promo_code: 'lower-case-99' },
  );
  assert.equal(order.promo_code, 'LOWER-CASE-99');
});

test('C-698: duplicate promo code in the same event (any case) returns 409 promo_code_taken', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  await createPromoCode(owner.token, org.id, event.id, { code: 'EarlyBird' });
  assertError(
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/promo-codes`, {
      token: owner.token,
      body: { code: 'earlybird', discount_type: 'percent', discount_value: 5 },
    }),
    409,
    'promo_code_taken',
  );
});

test('C-699: the same promo code may exist in another event', async () => {
  const { owner, org, event: ev1 } = await setupPublishedEvent();
  const { event: ev2 } = await createEvent(owner.token, org.id);
  const { promo_code: p1 } = await createPromoCode(owner.token, org.id, ev1.id, { code: 'SHARED-CODE' });
  const { promo_code: p2 } = await createPromoCode(owner.token, org.id, ev2.id, { code: 'shared-code' });
  assert.equal(p1.code, 'SHARED-CODE');
  assert.equal(p2.code, 'SHARED-CODE');
  assert.notEqual(p1.id, p2.id);
});

test('C-700: discount_type is required and must be percent or amount (anything else returns 400)', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  for (const body of [
    { code: 'BADTYPE1', discount_value: 10 },
    { code: 'BADTYPE2', discount_type: 'fixed', discount_value: 10 },
    { code: 'BADTYPE3', discount_type: 'PERCENT', discount_value: 10 },
    { code: 'BADTYPE4', discount_type: null, discount_value: 10 },
  ]) {
    assertError(
      await api('POST', `/api/orgs/${org.id}/events/${event.id}/promo-codes`, { token: owner.token, body }),
      400,
      'validation_error',
    );
  }
});

test('C-701: percent discount_value must be 1 to 100 (0 and 101 return 400, 1 and 100 succeed)', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  for (const bad of [-5, 0, 101]) {
    assertError(
      await api('POST', `/api/orgs/${org.id}/events/${event.id}/promo-codes`, {
        token: owner.token,
        body: { code: `PCT-BAD-${Math.abs(bad)}`, discount_type: 'percent', discount_value: bad },
      }),
      400,
      'validation_error',
    );
  }
  const { promo_code: p1 } = await createPromoCode(owner.token, org.id, event.id, {
    code: 'PCT-ONE',
    discount_type: 'percent',
    discount_value: 1,
  });
  const { promo_code: p100 } = await createPromoCode(owner.token, org.id, event.id, {
    code: 'PCT-HUNDRED',
    discount_type: 'percent',
    discount_value: 100,
  });
  assert.equal(p1.discount_value, 1);
  assert.equal(p100.discount_value, 100);
});

test('C-702: amount discount_value must be at least 1 (0 and negative return 400)', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  for (const bad of [-10, 0]) {
    assertError(
      await api('POST', `/api/orgs/${org.id}/events/${event.id}/promo-codes`, {
        token: owner.token,
        body: { code: `AMT-BAD-${Math.abs(bad)}`, discount_type: 'amount', discount_value: bad },
      }),
      400,
      'validation_error',
    );
  }
  const { promo_code } = await createPromoCode(owner.token, org.id, event.id, {
    code: 'AMT-ONE',
    discount_type: 'amount',
    discount_value: 1,
  });
  assert.equal(promo_code.discount_value, 1);
});

test('C-703: discount_value must be a required integer (missing, float, string return 400)', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  for (const body of [
    { code: 'VAL-MISS', discount_type: 'percent' },
    { code: 'VAL-FLT', discount_type: 'percent', discount_value: 10.5 },
    { code: 'VAL-STR', discount_type: 'percent', discount_value: '10' },
    { code: 'VAL-BOOL', discount_type: 'amount', discount_value: true },
  ]) {
    assertError(
      await api('POST', `/api/orgs/${org.id}/events/${event.id}/promo-codes`, { token: owner.token, body }),
      400,
      'validation_error',
    );
  }
});

test('C-704: max_redemptions must be an integer >= 1 (0, negative, non-integer return 400)', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  for (const bad of [0, -1, 1.5, '5']) {
    assertError(
      await api('POST', `/api/orgs/${org.id}/events/${event.id}/promo-codes`, {
        token: owner.token,
        body: { code: 'MAX-BAD', discount_type: 'percent', discount_value: 10, max_redemptions: bad },
      }),
      400,
      'validation_error',
    );
  }
});

test('C-705: omitted or null max_redemptions means unlimited', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 20 } });
  const { promo_code: pOmit } = await createPromoCode(owner.token, org.id, event.id, { code: 'UNLIM-OMIT' });
  const { promo_code: pNull } = await createPromoCode(owner.token, org.id, event.id, {
    code: 'UNLIM-NULL',
    max_redemptions: null,
  });
  assert.equal(pOmit.max_redemptions, null);
  assert.equal(pNull.max_redemptions, null);

  for (let i = 0; i < 4; i++) {
    const u = await registerUser();
    const { res } = await createOrder(
      u.token,
      event.id,
      [{ ticket_type_id: ticket_type.id, quantity: 1 }],
      uniqueKey(`unlim-${i}`),
      { promo_code: 'UNLIM-NULL' },
    );
    assert.equal(res.status, 201);
  }
});

test('C-706: ticket_type_ids restricts promo discount only to listed ticket types', async () => {
  const { owner, org, event, ticket_type: tt1 } = await setupPublishedEvent({
    ticketType: { name: 'VIP', price_cents: 2000, quantity: 10 },
  });
  const { ticket_type: tt2 } = await createTicketType(owner.token, org.id, event.id, {
    name: 'GA',
    price_cents: 1000,
    quantity: 10,
  });
  await createPromoCode(owner.token, org.id, event.id, {
    code: 'VIP-ONLY',
    discount_type: 'percent',
    discount_value: 50,
    ticket_type_ids: [tt1.id],
  });

  const buyer = await registerUser();
  // Order with 1 VIP (2000 -> 1000 off) + 1 GA (1000 -> 0 off)
  const { res, order } = await createOrder(
    buyer.token,
    event.id,
    [
      { ticket_type_id: tt1.id, quantity: 1 },
      { ticket_type_id: tt2.id, quantity: 1 },
    ],
    uniqueKey('vip'),
    { promo_code: 'VIP-ONLY' },
  );
  assert.equal(res.status, 201);
  assert.equal(order.subtotal_cents, 3000);
  assert.equal(order.discount_cents, 1000);
  assert.equal(order.total_cents, 2000);
});

test('C-707: omitted or empty ticket_type_ids discounts every ticket type of the event', async () => {
  const { owner, org, event, ticket_type: tt1 } = await setupPublishedEvent({
    ticketType: { name: 'T1', price_cents: 2000, quantity: 10 },
  });
  const { ticket_type: tt2 } = await createTicketType(owner.token, org.id, event.id, {
    name: 'T2',
    price_cents: 1000,
    quantity: 10,
  });
  await createPromoCode(owner.token, org.id, event.id, {
    code: 'ALL-OMIT',
    discount_type: 'percent',
    discount_value: 10,
  });
  await createPromoCode(owner.token, org.id, event.id, {
    code: 'ALL-EMPTY',
    discount_type: 'percent',
    discount_value: 10,
    ticket_type_ids: [],
  });

  for (const code of ['ALL-OMIT', 'ALL-EMPTY']) {
    const buyer = await registerUser();
    const { res, order } = await createOrder(
      buyer.token,
      event.id,
      [
        { ticket_type_id: tt1.id, quantity: 1 },
        { ticket_type_id: tt2.id, quantity: 1 },
      ],
      uniqueKey(code),
      { promo_code: code },
    );
    assert.equal(res.status, 201);
    assert.equal(order.discount_cents, 300);
    assert.equal(order.total_cents, 2700);
  }
});

test('C-708: ticket_type_ids containing another event ticket type returns 400', async () => {
  const { owner, org, event: ev1 } = await setupPublishedEvent();
  const { event: ev2 } = await createEvent(owner.token, org.id);
  const { ticket_type: otherTt } = await createTicketType(owner.token, org.id, ev2.id, { price_cents: 1000, quantity: 5 });

  assertError(
    await api('POST', `/api/orgs/${org.id}/events/${ev1.id}/promo-codes`, {
      token: owner.token,
      body: {
        code: 'WRONG-TT',
        discount_type: 'percent',
        discount_value: 10,
        ticket_type_ids: [otherTt.id],
      },
    }),
    400,
    'validation_error',
  );
});

test('C-709: promo code works inside starts_at..ends_at UTC window and returns timestamps in Z format', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 10 } });
  const starts_at = new Date(Date.now() - 60_000).toISOString();
  const ends_at = new Date(Date.now() + 3_600_000).toISOString();
  const { promo_code } = await createPromoCode(owner.token, org.id, event.id, {
    code: 'IN-WINDOW',
    discount_type: 'amount',
    discount_value: 200,
    starts_at,
    ends_at,
  });
  assertIsoUtcZ(promo_code.starts_at, 'promo.starts_at');
  assertIsoUtcZ(promo_code.ends_at, 'promo.ends_at');

  const buyer = await registerUser();
  const { res, order } = await createOrder(
    buyer.token,
    event.id,
    [{ ticket_type_id: ticket_type.id, quantity: 1 }],
    uniqueKey('win'),
    { promo_code: 'IN-WINDOW' },
  );
  assert.equal(res.status, 201);
  assert.equal(order.discount_cents, 200);
});

test('C-710: promo code with ends_at not after starts_at returns 400 (create and PATCH)', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const t1 = '2027-06-01T12:00:00.000Z';
  const t0 = '2027-06-01T11:00:00.000Z';

  // Equal
  assertError(
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/promo-codes`, {
      token: owner.token,
      body: { code: 'EQ-TIME', discount_type: 'percent', discount_value: 10, starts_at: t1, ends_at: t1 },
    }),
    400,
    'validation_error',
  );
  // Before
  assertError(
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/promo-codes`, {
      token: owner.token,
      body: { code: 'BEF-TIME', discount_type: 'percent', discount_value: 10, starts_at: t1, ends_at: t0 },
    }),
    400,
    'validation_error',
  );
  // PATCH ends_at <= stored starts_at
  const { promo_code } = await createPromoCode(owner.token, org.id, event.id, {
    code: 'PATCH-WIN',
    starts_at: t1,
    ends_at: '2027-06-02T12:00:00.000Z',
  });
  assertError(
    (await patchPromoCode(owner.token, org.id, event.id, promo_code.id, { ends_at: t1 })).res,
    400,
    'validation_error',
  );
});

test('C-711: promo code active field defaults to true', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const { promo_code } = await createPromoCode(owner.token, org.id, event.id, { code: 'DEF-ACT' });
  assert.equal(promo_code.active, true);
});

test('C-712: promo code response includes id, redemptions, and created_at', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const { promo_code } = await createPromoCode(owner.token, org.id, event.id, { code: 'FIELDS-1' });
  assertOpaqueId(promo_code.id, 'promo.id');
  assert.equal(promo_code.event_id, event.id);
  assert.equal(promo_code.redemptions, 0);
  assertIsoUtcZ(promo_code.created_at, 'promo.created_at');
  assert.ok(Array.isArray(promo_code.ticket_type_ids));
});

// ============================================================================
// Promo Codes: Editing (C-713 .. C-716)
// ============================================================================

test('C-713: PATCH promo code can update max_redemptions, ends_at, and active (including nulling limits)', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  const { promo_code } = await createPromoCode(owner.token, org.id, event.id, {
    code: 'EDIT-OK',
    max_redemptions: 5,
    ends_at: '2028-01-01T00:00:00.000Z',
  });
  const r1 = await patchPromoCode(owner.token, org.id, event.id, promo_code.id, {
    max_redemptions: 20,
    ends_at: '2028-05-01T00:00:00.000Z',
    active: false,
  });
  assert.equal(r1.res.status, 200);
  assert.equal(r1.promo_code.max_redemptions, 20);
  assert.equal(r1.promo_code.ends_at, '2028-05-01T00:00:00.000Z');
  assert.equal(r1.promo_code.active, false);

  const r2 = await patchPromoCode(owner.token, org.id, event.id, promo_code.id, {
    max_redemptions: null,
    ends_at: null,
    active: true,
  });
  assert.equal(r2.res.status, 200);
  assert.equal(r2.promo_code.max_redemptions, null);
  assert.equal(r2.promo_code.ends_at, null);
  assert.equal(r2.promo_code.active, true);
});

test('C-714: PATCH promo code with code, discount_type, discount_value, ticket_type_ids, or starts_at returns 400', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent();
  const { promo_code } = await createPromoCode(owner.token, org.id, event.id, { code: 'IMMUTABLE' });

  for (const body of [
    { code: 'NEW-CODE' },
    { discount_type: 'amount' },
    { discount_value: 25 },
    { ticket_type_ids: [ticket_type.id] },
    { starts_at: '2027-01-01T00:00:00.000Z' },
    { active: false, code: 'MIXED' },
  ]) {
    assertError(
      (await patchPromoCode(owner.token, org.id, event.id, promo_code.id, body)).res,
      400,
      'validation_error',
    );
  }
});

test('C-715: lowering max_redemptions below current redemptions returns 409 max_redemptions_below_used (equal is allowed)', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 10 } });
  const { promo_code } = await createPromoCode(owner.token, org.id, event.id, {
    code: 'LOWER-LIM',
    max_redemptions: 5,
  });
  for (let i = 0; i < 2; i++) {
    const u = await registerUser();
    const { res } = await createOrder(
      u.token,
      event.id,
      [{ ticket_type_id: ticket_type.id, quantity: 1 }],
      uniqueKey(`ll-${i}`),
      { promo_code: 'LOWER-LIM' },
    );
    assert.equal(res.status, 201);
  }
  // Below 2 -> 409 max_redemptions_below_used
  assertError(
    (await patchPromoCode(owner.token, org.id, event.id, promo_code.id, { max_redemptions: 1 })).res,
    409,
    'max_redemptions_below_used',
  );
  // Equal to 2 -> 200 OK
  const eq = await patchPromoCode(owner.token, org.id, event.id, promo_code.id, { max_redemptions: 2 });
  assert.equal(eq.res.status, 200);
  assert.equal(eq.promo_code.max_redemptions, 2);
});

test('C-716: promo codes cannot be deleted; setting active to false disables the code', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 10 } });
  const { promo_code } = await createPromoCode(owner.token, org.id, event.id, { code: 'NO-DELETE' });

  const del = await api('DELETE', `/api/orgs/${org.id}/events/${event.id}/promo-codes/${promo_code.id}`, {
    token: owner.token,
  });
  assert.ok(del.status === 404 || del.status === 405, `Expected 404 or 405 on DELETE promo code, got ${del.status}`);

  // Disable via active: false
  const pa = await patchPromoCode(owner.token, org.id, event.id, promo_code.id, { active: false });
  assert.equal(pa.res.status, 200);

  const buyer = await registerUser();
  const { res } = await createOrder(
    buyer.token,
    event.id,
    [{ ticket_type_id: ticket_type.id, quantity: 1 }],
    uniqueKey('dis'),
    { promo_code: 'NO-DELETE' },
  );
  assertError(res, 400, 'invalid_promo_code');
});

// ============================================================================
// Promo Codes: Using a Code (C-717 .. C-743)
// ============================================================================

test('C-717: POST /api/events/{eventId}/orders with promo_code applies discount', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 2500, quantity: 10 } });
  await createPromoCode(owner.token, org.id, event.id, {
    code: 'SAVE-500',
    discount_type: 'amount',
    discount_value: 500,
  });
  const buyer = await registerUser();
  const { res, order } = await createOrder(
    buyer.token,
    event.id,
    [{ ticket_type_id: ticket_type.id, quantity: 2 }],
    uniqueKey('use'),
    { promo_code: 'SAVE-500' },
  );
  assert.equal(res.status, 201);
  assert.equal(order.subtotal_cents, 5000);
  assert.equal(order.discount_cents, 1000);
  assert.equal(order.total_cents, 4000);
  assert.equal(order.promo_code, 'SAVE-500');
});

test('C-718: promo_code is optional on POST /api/events/{eventId}/orders (omitted or null)', async () => {
  const { event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1500, quantity: 10 } });
  const buyer = await registerUser();
  const r1 = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  assert.equal(r1.res.status, 201);
  assert.equal(r1.order.discount_cents, 0);
  assert.equal(r1.order.promo_code, null);

  const r2 = await createOrder(
    buyer.token,
    event.id,
    [{ ticket_type_id: ticket_type.id, quantity: 1 }],
    uniqueKey('nullpromo'),
    { promo_code: null },
  );
  assert.equal(r2.res.status, 201);
  assert.equal(r2.order.discount_cents, 0);
  assert.equal(r2.order.promo_code, null);
});

test('C-719: non-string or list promo_code on order creation returns 400 validation_error', async () => {
  const { event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 10 } });
  const buyer = await registerUser();
  for (const bad of [['CODE1', 'CODE2'], ['CODE1'], 1234, { code: 'CODE1' }, true]) {
    const { res } = await createOrder(
      buyer.token,
      event.id,
      [{ ticket_type_id: ticket_type.id, quantity: 1 }],
      uniqueKey('badp'),
      { promo_code: bad },
    );
    assertError(res, 400, 'validation_error');
  }
});

test('C-720: unknown promo code on order returns 400 invalid_promo_code', async () => {
  const { event, ticket_type } = await setupPublishedEvent();
  const buyer = await registerUser();
  const { res } = await createOrder(
    buyer.token,
    event.id,
    [{ ticket_type_id: ticket_type.id, quantity: 1 }],
    uniqueKey('unk'),
    { promo_code: 'DOES-NOT-EXIST' },
  );
  assertError(res, 400, 'invalid_promo_code');
});

test('C-721: promo code from another event returns 400 invalid_promo_code', async () => {
  const { owner, org, event: ev1, ticket_type: tt1 } = await setupPublishedEvent();
  const { event: ev2 } = await createEvent(owner.token, org.id);
  await createPromoCode(owner.token, org.id, ev2.id, { code: 'OTHER-EV' });

  const buyer = await registerUser();
  const { res } = await createOrder(
    buyer.token,
    ev1.id,
    [{ ticket_type_id: tt1.id, quantity: 1 }],
    uniqueKey('oth'),
    { promo_code: 'OTHER-EV' },
  );
  assertError(res, 400, 'invalid_promo_code');
});

test('C-722: inactive promo code returns 400 invalid_promo_code (existing pending order can still be paid)', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 2000, quantity: 10 } });
  const { promo_code } = await createPromoCode(owner.token, org.id, event.id, { code: 'DEACT-ME', active: true });
  const b1 = await registerUser();
  const { res: o1Res, order: o1 } = await createOrder(
    b1.token,
    event.id,
    [{ ticket_type_id: ticket_type.id, quantity: 1 }],
    uniqueKey('p1'),
    { promo_code: 'DEACT-ME' },
  );
  assert.equal(o1Res.status, 201);

  await patchPromoCode(owner.token, org.id, event.id, promo_code.id, { active: false });

  // New order fails with 400 invalid_promo_code
  const b2 = await registerUser();
  const { res: o2Res } = await createOrder(
    b2.token,
    event.id,
    [{ ticket_type_id: ticket_type.id, quantity: 1 }],
    uniqueKey('p2'),
    { promo_code: 'DEACT-ME' },
  );
  assertError(o2Res, 400, 'invalid_promo_code');

  // Existing pending order still pays at discounted total (D7)
  const paid = await payOrder(b1.token, o1.id, VALID_CARD);
  assert.equal(paid.res.status, 200);
  assert.equal(paid.order.total_cents, o1.total_cents);
});

test('C-723: promo code before starts_at returns 400 invalid_promo_code', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent();
  await createPromoCode(owner.token, org.id, event.id, {
    code: 'FUTURE-CODE',
    starts_at: new Date(Date.now() + 3_600_000).toISOString(),
  });
  const buyer = await registerUser();
  const { res } = await createOrder(
    buyer.token,
    event.id,
    [{ ticket_type_id: ticket_type.id, quantity: 1 }],
    uniqueKey('fut'),
    { promo_code: 'FUTURE-CODE' },
  );
  assertError(res, 400, 'invalid_promo_code');
});

test('C-724: promo code after ends_at returns 400 invalid_promo_code', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent();
  await createPromoCode(owner.token, org.id, event.id, {
    code: 'PAST-CODE',
    starts_at: '2020-01-01T00:00:00.000Z',
    ends_at: '2020-02-01T00:00:00.000Z',
  });
  const buyer = await registerUser();
  const { res } = await createOrder(
    buyer.token,
    event.id,
    [{ ticket_type_id: ticket_type.id, quantity: 1 }],
    uniqueKey('past'),
    { promo_code: 'PAST-CODE' },
  );
  assertError(res, 400, 'invalid_promo_code');
});

test('C-725: promo code that applies to no ticket type in the order returns 400 invalid_promo_code', async () => {
  const { owner, org, event, ticket_type: tt1 } = await setupPublishedEvent({ ticketType: { name: 'A' } });
  const { ticket_type: tt2 } = await createTicketType(owner.token, org.id, event.id, { name: 'B', price_cents: 1000, quantity: 10 });
  await createPromoCode(owner.token, org.id, event.id, {
    code: 'ONLY-A',
    ticket_type_ids: [tt1.id],
  });
  const buyer = await registerUser();
  const { res } = await createOrder(
    buyer.token,
    event.id,
    [{ ticket_type_id: tt2.id, quantity: 1 }],
    uniqueKey('notype'),
    { promo_code: 'ONLY-A' },
  );
  assertError(res, 400, 'invalid_promo_code');
});

test('C-726: all four invalid_promo_code cases return the exact same error.message', async () => {
  const { owner, org, event, ticket_type: tt1 } = await setupPublishedEvent({ ticketType: { name: 'One' } });
  const { ticket_type: tt2 } = await createTicketType(owner.token, org.id, event.id, { name: 'Two', price_cents: 1000, quantity: 10 });
  await createPromoCode(owner.token, org.id, event.id, { code: 'INACTIVE-X', active: false });
  await createPromoCode(owner.token, org.id, event.id, {
    code: 'EXPIRED-X',
    ends_at: '2020-01-01T00:00:00.000Z',
  });
  await createPromoCode(owner.token, org.id, event.id, {
    code: 'WRONGTT-X',
    ticket_type_ids: [tt1.id],
  });

  const buyer = await registerUser();
  const rUnknown = (
    await createOrder(buyer.token, event.id, [{ ticket_type_id: tt2.id, quantity: 1 }], uniqueKey('m1'), {
      promo_code: 'NONEXISTENT',
    })
  ).res;
  const rInactive = (
    await createOrder(buyer.token, event.id, [{ ticket_type_id: tt2.id, quantity: 1 }], uniqueKey('m2'), {
      promo_code: 'INACTIVE-X',
    })
  ).res;
  const rWindow = (
    await createOrder(buyer.token, event.id, [{ ticket_type_id: tt2.id, quantity: 1 }], uniqueKey('m3'), {
      promo_code: 'EXPIRED-X',
    })
  ).res;
  const rWrongTt = (
    await createOrder(buyer.token, event.id, [{ ticket_type_id: tt2.id, quantity: 1 }], uniqueKey('m4'), {
      promo_code: 'WRONGTT-X',
    })
  ).res;

  for (const r of [rUnknown, rInactive, rWindow, rWrongTt]) {
    assertError(r, 400, 'invalid_promo_code');
  }
  const msg = rUnknown.json.error.message;
  assert.equal(rInactive.json.error.message, msg, 'inactive message must match unknown');
  assert.equal(rWindow.json.error.message, msg, 'outside-window message must match unknown');
  assert.equal(rWrongTt.json.error.message, msg, 'ineligible ticket-type message must match unknown');
});

test('C-727: promo code at max_redemptions returns 409 promo_code_exhausted', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 10 } });
  await createPromoCode(owner.token, org.id, event.id, { code: 'LIM-ONE', max_redemptions: 1 });

  const b1 = await registerUser();
  const b2 = await registerUser();
  assert.equal(
    (
      await createOrder(b1.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }], uniqueKey('ex1'), {
        promo_code: 'LIM-ONE',
      })
    ).res.status,
    201,
  );
  const { res } = await createOrder(
    b2.token,
    event.id,
    [{ ticket_type_id: ticket_type.id, quantity: 1 }],
    uniqueKey('ex2'),
    { promo_code: 'LIM-ONE' },
  );
  assertError(res, 409, 'promo_code_exhausted');
});

test('C-728: each user can redeem a given promo code only once (different users can each redeem)', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 10 } });
  await createPromoCode(owner.token, org.id, event.id, { code: 'ONCE-EACH', max_redemptions: 5 });
  const b1 = await registerUser();
  const b2 = await registerUser();

  assert.equal(
    (
      await createOrder(b1.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }], uniqueKey('o1'), {
        promo_code: 'ONCE-EACH',
      })
    ).res.status,
    201,
  );
  // Different user succeeds
  assert.equal(
    (
      await createOrder(b2.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }], uniqueKey('o2'), {
        promo_code: 'ONCE-EACH',
      })
    ).res.status,
    201,
  );
  // First user again fails
  assertError(
    (
      await createOrder(b1.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }], uniqueKey('o3'), {
        promo_code: 'ONCE-EACH',
      })
    ).res,
    409,
    'promo_code_already_used',
  );
});

test('C-729: second order by same user with same code while first is pending returns 409 promo_code_already_used', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 10 } });
  await createPromoCode(owner.token, org.id, event.id, { code: 'PEND-DUP', max_redemptions: 1 });
  const buyer = await registerUser();
  const o1 = await createOrder(
    buyer.token,
    event.id,
    [{ ticket_type_id: ticket_type.id, quantity: 1 }],
    uniqueKey('pd1'),
    { promo_code: 'PEND-DUP' },
  );
  assert.equal(o1.res.status, 201);
  assert.equal(o1.order.status, 'pending');

  // Even when max_redemptions=1 is also reached, user-specific promo_code_already_used takes precedence (D5)
  const o2 = await createOrder(
    buyer.token,
    event.id,
    [{ ticket_type_id: ticket_type.id, quantity: 1 }],
    uniqueKey('pd2'),
    { promo_code: 'PEND-DUP' },
  );
  assertError(o2.res, 409, 'promo_code_already_used');
});

test('C-730: second order by same user with same code after payment (and after refund) returns 409 promo_code_already_used', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 10 } });
  await createPromoCode(owner.token, org.id, event.id, { code: 'PAID-DUP', max_redemptions: 10 });
  const buyer = await registerUser();
  const { order } = await createOrder(
    buyer.token,
    event.id,
    [{ ticket_type_id: ticket_type.id, quantity: 1 }],
    uniqueKey('pa1'),
    { promo_code: 'PAID-DUP' },
  );
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);

  assertError(
    (
      await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }], uniqueKey('pa2'), {
        promo_code: 'PAID-DUP',
      })
    ).res,
    409,
    'promo_code_already_used',
  );

  // Refund the order -> STILL promo_code_already_used
  const rf = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('rf-p') },
    body: { ticket_ids: [tickets[0].id] },
  });
  assert.equal(rf.status, 201);
  assertError(
    (
      await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }], uniqueKey('pa3'), {
        promo_code: 'PAID-DUP',
      })
    ).res,
    409,
    'promo_code_already_used',
  );
});

test('C-731: an order with multiple tickets counts as exactly 1 redemption', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 10 } });
  const { promo_code } = await createPromoCode(owner.token, org.id, event.id, { code: 'MULTI-TIX', max_redemptions: 2 });
  const buyer = await registerUser();
  const { res } = await createOrder(
    buyer.token,
    event.id,
    [{ ticket_type_id: ticket_type.id, quantity: 4 }],
    uniqueKey('mt'),
    { promo_code: 'MULTI-TIX' },
  );
  assert.equal(res.status, 201);

  const list = await api('GET', `/api/orgs/${org.id}/events/${event.id}/promo-codes`, { token: owner.token });
  const found = list.json.items.find((p) => p.id === promo_code.id);
  assert.equal(found.redemptions, 1);
});

test('C-732: promo redemption counts immediately when the pending order is created', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 10 } });
  const { promo_code } = await createPromoCode(owner.token, org.id, event.id, { code: 'IMM-CNT' });
  const buyer = await registerUser();
  const { order } = await createOrder(
    buyer.token,
    event.id,
    [{ ticket_type_id: ticket_type.id, quantity: 1 }],
    uniqueKey('imm'),
    { promo_code: 'IMM-CNT' },
  );
  assert.equal(order.status, 'pending');
  const list = await api('GET', `/api/orgs/${org.id}/events/${event.id}/promo-codes`, { token: owner.token });
  assert.equal(list.json.items.find((p) => p.id === promo_code.id).redemptions, 1);
});

test('C-733: expiring a pending order releases its promo redemption and allows reuse', async (t) => {
  if (!CAN_RUN_EXPIRY) {
    t.skip(`ORDER_HOLD_SECONDS=${ENV.ORDER_HOLD_SECONDS ?? 'unset'} (> 30 or unset); skipping expiry test`);
    return;
  }
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 10 } });
  const { promo_code } = await createPromoCode(owner.token, org.id, event.id, { code: 'EXP-REL', max_redemptions: 1 });
  const buyer = await registerUser();
  const { res, order } = await createOrder(
    buyer.token,
    event.id,
    [{ ticket_type_id: ticket_type.id, quantity: 1 }],
    uniqueKey('exp1'),
    { promo_code: 'EXP-REL' },
  );
  assert.equal(res.status, 201);

  await sleep((ENV.ORDER_HOLD_SECONDS + 3) * 1000);

  // Trigger read/confirm expired
  const g = await api('GET', `/api/orders/${order.id}`, { token: buyer.token });
  assert.equal(g.json.order.status, 'expired');

  const list = await api('GET', `/api/orgs/${org.id}/events/${event.id}/promo-codes`, { token: owner.token });
  assert.equal(list.json.items.find((p) => p.id === promo_code.id).redemptions, 0);

  // Same user can redeem again
  const retry = await createOrder(
    buyer.token,
    event.id,
    [{ ticket_type_id: ticket_type.id, quantity: 1 }],
    uniqueKey('exp2'),
    { promo_code: 'EXP-REL' },
  );
  assert.equal(retry.res.status, 201);
});

test('C-734: cancelling a pending order releases its promo redemption (redemptions decrements by 1)', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 10 } });
  const { promo_code } = await createPromoCode(owner.token, org.id, event.id, { code: 'CAN-REL', max_redemptions: 1 });
  const buyer = await registerUser();
  const { order } = await createOrder(
    buyer.token,
    event.id,
    [{ ticket_type_id: ticket_type.id, quantity: 1 }],
    uniqueKey('cr1'),
    { promo_code: 'CAN-REL' },
  );
  const cancel = await api('POST', `/api/orders/${order.id}/cancel`, { token: buyer.token });
  assert.equal(cancel.status, 200);

  const list = await api('GET', `/api/orgs/${org.id}/events/${event.id}/promo-codes`, { token: owner.token });
  assert.equal(list.json.items.find((p) => p.id === promo_code.id).redemptions, 0);
});

test('C-735: after cancelling a pending order, the same user can use the promo code again', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 10 } });
  await createPromoCode(owner.token, org.id, event.id, { code: 'REUSE-OK', max_redemptions: 1 });
  const buyer = await registerUser();
  const { order: o1 } = await createOrder(
    buyer.token,
    event.id,
    [{ ticket_type_id: ticket_type.id, quantity: 1 }],
    uniqueKey('ru1'),
    { promo_code: 'REUSE-OK' },
  );
  assert.equal((await api('POST', `/api/orders/${o1.id}/cancel`, { token: buyer.token })).status, 200);

  const o2 = await createOrder(
    buyer.token,
    event.id,
    [{ ticket_type_id: ticket_type.id, quantity: 1 }],
    uniqueKey('ru2'),
    { promo_code: 'REUSE-OK' },
  );
  assert.equal(o2.res.status, 201);
  assert.equal(o2.order.discount_cents, 100);
});

test('C-736: refunds never release a promo redemption', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 10 } });
  const { promo_code } = await createPromoCode(owner.token, org.id, event.id, { code: 'NO-REL-RF', max_redemptions: 1 });
  const buyer = await registerUser();
  const { order } = await createOrder(
    buyer.token,
    event.id,
    [{ ticket_type_id: ticket_type.id, quantity: 1 }],
    uniqueKey('nrf1'),
    { promo_code: 'NO-REL-RF' },
  );
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);
  const rf = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: owner.token,
    headers: { 'Idempotency-Key': uniqueKey('nrf2') },
    body: { ticket_ids: [tickets[0].id] },
  });
  assert.equal(rf.status, 201);

  const list = await api('GET', `/api/orgs/${org.id}/events/${event.id}/promo-codes`, { token: owner.token });
  assert.equal(list.json.items.find((p) => p.id === promo_code.id).redemptions, 1);

  const other = await registerUser();
  assertError(
    (
      await createOrder(other.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }], uniqueKey('nrf3'), {
        promo_code: 'NO-REL-RF',
      })
    ).res,
    409,
    'promo_code_exhausted',
  );
});

test('C-737: max_redemptions is never exceeded under concurrent orders from many users', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 100 } });
  const { promo_code } = await createPromoCode(owner.token, org.id, event.id, {
    code: 'RACE-MAX',
    max_redemptions: 5,
  });

  const buyers = await Promise.all(Array.from({ length: 30 }, () => registerUser()));
  const results = await Promise.all(
    buyers.map((b, i) =>
      createOrder(b.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }], uniqueKey(`rm-${i}`), {
        promo_code: 'RACE-MAX',
      }),
    ),
  );

  const wins = results.filter((r) => r.res.status === 201);
  const exhausted = results.filter((r) => r.res.status === 409 && r.res.json?.error?.code === 'promo_code_exhausted');
  const unexpected = results.filter(
    (r) => !(r.res.status === 201 || (r.res.status === 409 && r.res.json?.error?.code === 'promo_code_exhausted')),
  );
  assert.equal(unexpected.length, 0, `Unexpected responses: ${unexpected.map((u) => `${u.res.status}:${u.res.text}`)}`);
  assert.equal(wins.length, 5);
  assert.equal(exhausted.length, 25);

  const list = await api('GET', `/api/orgs/${org.id}/events/${event.id}/promo-codes`, { token: owner.token });
  assert.equal(list.json.items.find((p) => p.id === promo_code.id).redemptions, 5);
});

test('C-738: a single user never redeems a promo code twice under concurrent orders', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 100 } });
  const { promo_code } = await createPromoCode(owner.token, org.id, event.id, {
    code: 'RACE-USR',
    max_redemptions: 50,
  });
  const buyer = await registerUser();

  const results = await Promise.all(
    Array.from({ length: 25 }, (_, i) =>
      createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }], uniqueKey(`ru-${i}`), {
        promo_code: 'RACE-USR',
      }),
    ),
  );

  const wins = results.filter((r) => r.res.status === 201);
  const dupes = results.filter((r) => r.res.status === 409 && r.res.json?.error?.code === 'promo_code_already_used');
  const unexpected = results.filter(
    (r) => !(r.res.status === 201 || (r.res.status === 409 && r.res.json?.error?.code === 'promo_code_already_used')),
  );
  assert.equal(unexpected.length, 0, `Unexpected responses: ${unexpected.map((u) => `${u.res.status}:${u.res.text}`)}`);
  assert.equal(wins.length, 1);
  assert.equal(dupes.length, 24);

  const list = await api('GET', `/api/orgs/${org.id}/events/${event.id}/promo-codes`, { token: owner.token });
  assert.equal(list.json.items.find((p) => p.id === promo_code.id).redemptions, 1);
});

test('C-739: idempotent replay with same promo code (ignoring case) returns identical response with discount fields', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 2000, quantity: 10 } });
  await createPromoCode(owner.token, org.id, event.id, {
    code: 'IDEM-SAVE',
    discount_type: 'percent',
    discount_value: 25,
  });
  const buyer = await registerUser();
  const key = uniqueKey('idem-p');
  const r1 = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }], key, {
    promo_code: 'idem-save',
  });
  assert.equal(r1.res.status, 201);
  const r2 = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }], key, {
    promo_code: 'IDEM-SAVE',
  });
  assert.equal(r2.res.status, 201);
  assert.deepEqual(r2.res.json, r1.res.json);
  assert.equal(r2.order.discount_cents, 500);
});

test('C-740: same Idempotency-Key with a different promo code returns 409 idempotency_conflict', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 2000, quantity: 10 } });
  await createPromoCode(owner.token, org.id, event.id, { code: 'CODE-AAA', discount_value: 10 });
  await createPromoCode(owner.token, org.id, event.id, { code: 'CODE-BBB', discount_value: 20 });
  const buyer = await registerUser();
  const key = uniqueKey('idem-diff');
  const r1 = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }], key, {
    promo_code: 'CODE-AAA',
  });
  assert.equal(r1.res.status, 201);
  const r2 = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }], key, {
    promo_code: 'CODE-BBB',
  });
  assertError(r2.res, 409, 'idempotency_conflict');
});

test('C-741: same Idempotency-Key adding or removing promo_code returns 409 idempotency_conflict', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 2000, quantity: 10 } });
  await createPromoCode(owner.token, org.id, event.id, { code: 'ADDED-CODE', discount_value: 10 });
  const buyer = await registerUser();

  // First without code, second with code
  const key1 = uniqueKey('idem-add');
  assert.equal(
    (await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }], key1)).res.status,
    201,
  );
  assertError(
    (
      await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }], key1, {
        promo_code: 'ADDED-CODE',
      })
    ).res,
    409,
    'idempotency_conflict',
  );

  // First with code, second without code
  const key2 = uniqueKey('idem-rem');
  assert.equal(
    (
      await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }], key2, {
        promo_code: 'ADDED-CODE',
      })
    ).res.status,
    201,
  );
  assertError(
    (await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }], key2)).res,
    409,
    'idempotency_conflict',
  );
});

test('C-742: idempotent replay does not count as another redemption', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 10 } });
  const { promo_code } = await createPromoCode(owner.token, org.id, event.id, { code: 'NO-DOUBLE', max_redemptions: 2 });
  const buyer = await registerUser();
  const key = uniqueKey('idem-cnt');
  for (let i = 0; i < 3; i++) {
    const r = await createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }], key, {
      promo_code: 'NO-DOUBLE',
    });
    assert.equal(r.res.status, 201);
  }
  const list = await api('GET', `/api/orgs/${org.id}/events/${event.id}/promo-codes`, { token: owner.token });
  assert.equal(list.json.items.find((p) => p.id === promo_code.id).redemptions, 1);
});

test('C-743: waitlist promotions never use promo codes', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 2000, quantity: 1 } });
  await createPromoCode(owner.token, org.id, event.id, { code: 'WL-PROMO', discount_type: 'percent', discount_value: 50 });

  const b1 = await registerUser();
  const w1 = await registerUser();
  const { order: o1 } = await createOrder(
    b1.token,
    event.id,
    [{ ticket_type_id: ticket_type.id, quantity: 1 }],
    uniqueKey('wlb1'),
    { promo_code: 'WL-PROMO' },
  );
  assert.equal(
    (await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: w1.token })).status,
    201,
  );
  // Cancel b1's order -> promotes w1 without promo code
  assert.equal((await api('POST', `/api/orders/${o1.id}/cancel`, { token: b1.token })).status, 200);

  const wOrds = (await api('GET', '/api/me/orders', { token: w1.token })).json.items;
  assert.equal(wOrds.length, 1);
  assert.equal(wOrds[0].promo_code, null);
  assert.equal(wOrds[0].discount_cents, 0);
  assert.equal(wOrds[0].total_cents, 2000);
});

// ============================================================================
// Promo Error Codes Table Verification (C-867 .. C-871)
// ============================================================================

test('C-867: error code invalid_promo_code returns HTTP 400 with standard error shape', async () => {
  const { event, ticket_type } = await setupPublishedEvent();
  const buyer = await registerUser();
  const { res } = await createOrder(
    buyer.token,
    event.id,
    [{ ticket_type_id: ticket_type.id, quantity: 1 }],
    uniqueKey('e867'),
    { promo_code: 'NOPE-867' },
  );
  assertError(res, 400, 'invalid_promo_code');
});

test('C-868: error code promo_code_taken returns HTTP 409 with standard error shape', async () => {
  const { owner, org, event } = await setupPublishedEvent();
  await createPromoCode(owner.token, org.id, event.id, { code: 'TAKEN-868' });
  const r = await api('POST', `/api/orgs/${org.id}/events/${event.id}/promo-codes`, {
    token: owner.token,
    body: { code: 'TAKEN-868', discount_type: 'percent', discount_value: 10 },
  });
  assertError(r, 409, 'promo_code_taken');
});

test('C-869: error code promo_code_exhausted returns HTTP 409 with standard error shape', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 10 } });
  await createPromoCode(owner.token, org.id, event.id, { code: 'EXH-869', max_redemptions: 1 });
  const b1 = await registerUser();
  const b2 = await registerUser();
  await createOrder(b1.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }], uniqueKey('e869a'), {
    promo_code: 'EXH-869',
  });
  const { res } = await createOrder(
    b2.token,
    event.id,
    [{ ticket_type_id: ticket_type.id, quantity: 1 }],
    uniqueKey('e869b'),
    { promo_code: 'EXH-869' },
  );
  assertError(res, 409, 'promo_code_exhausted');
});

test('C-870: error code promo_code_already_used returns HTTP 409 with standard error shape', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 10 } });
  await createPromoCode(owner.token, org.id, event.id, { code: 'USED-870' });
  const b = await registerUser();
  await createOrder(b.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }], uniqueKey('e870a'), {
    promo_code: 'USED-870',
  });
  const { res } = await createOrder(
    b.token,
    event.id,
    [{ ticket_type_id: ticket_type.id, quantity: 1 }],
    uniqueKey('e870b'),
    { promo_code: 'USED-870' },
  );
  assertError(res, 409, 'promo_code_already_used');
});

test('C-871: error code max_redemptions_below_used returns HTTP 409 with standard error shape', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 10 } });
  const { promo_code } = await createPromoCode(owner.token, org.id, event.id, { code: 'BELOW-871', max_redemptions: 5 });
  const b1 = await registerUser();
  const b2 = await registerUser();
  await createOrder(b1.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }], uniqueKey('e871a'), {
    promo_code: 'BELOW-871',
  });
  await createOrder(b2.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }], uniqueKey('e871b'), {
    promo_code: 'BELOW-871',
  });
  const { res } = await patchPromoCode(owner.token, org.id, event.id, promo_code.id, { max_redemptions: 1 });
  assertError(res, 409, 'max_redemptions_below_used');
});
