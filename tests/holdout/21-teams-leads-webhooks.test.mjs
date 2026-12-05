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
  payOrder,
  publishEvent,
  registerUser,
  removeTeamMember,
  sleep,
  uniqueKey,
  VALID_CARD,
} from './lib/client.mjs';
import { startWebhookReceiver, verifyWebhookSignature } from './lib/webhook-receiver.mjs';

const skipDelivery = CAN_RUN_WEBHOOK_DELIVERY
  ? false
  : 'WEBHOOK_RECEIVER_HOST is not set; skipping live lead/owner webhook delivery tests';

async function withReceiver(fn) {
  const rx = await startWebhookReceiver();
  try {
    return await fn(rx);
  } finally {
    await rx.close();
  }
}

async function registerHook(token, orgId, url, events) {
  const r = await api('POST', `/api/orgs/${orgId}/webhooks`, {
    token,
    body: { url, events },
  });
  assert.equal(r.status, 201, `registerHook failed (${r.status}): ${r.text}`);
  return { webhook: r.json.webhook, secret: r.json.secret };
}

// --- Lead permissions (C-602 .. C-605) & Leads section (C-648 .. C-657) ---

test('C-602: team lead can issue refunds for led events and descendant events', async () => {
  const owner = await registerUser();
  const lead = await registerUser();
  const buyer = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, lead.email, 'staff');

  const { team: root } = await createTeam(owner.token, org.id, { name: 'Root' });
  const { team: sub } = await createTeam(owner.token, org.id, { name: 'Sub', parent_team_id: root.id });
  await addTeamMember(owner.token, org.id, root.id, lead.user.id, 'lead');

  const { event } = await createEvent(owner.token, org.id, { title: 'Sub Ev', team_id: sub.id });
  const { ticket_type: tt } = await createTicketType(owner.token, org.id, event.id, { price_cents: 1200, quantity: 5 });
  await publishEvent(owner.token, org.id, event.id);
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: tt.id, quantity: 1 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);

  const rf = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: lead.token,
    headers: { 'Idempotency-Key': uniqueKey('c602') },
    body: { ticket_ids: [tickets[0].id] },
  });
  assert.equal(rf.status, 201);
  assert.equal(rf.json.refund.amount_cents, 1200);
  assert.equal(rf.json.order.status, 'refunded');
});

test('C-603: team lead can view the ledger scoped to events they lead', async () => {
  const owner = await registerUser();
  const lead = await registerUser();
  const buyer = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, lead.email, 'staff');

  const { team: tA } = await createTeam(owner.token, org.id, { name: 'A' });
  const { team: tB } = await createTeam(owner.token, org.id, { name: 'B' });
  await addTeamMember(owner.token, org.id, tA.id, lead.user.id, 'lead');

  // Empty ledger initially -> zeros
  const led0 = await api('GET', `/api/orgs/${org.id}/ledger`, { token: lead.token });
  assert.equal(led0.status, 200);
  assert.deepEqual(led0.json.items, []);
  assert.deepEqual(led0.json.summary, { gross_cents: 0, refunded_cents: 0, net_cents: 0, fees_cents: 0, tax_cents: 0 });

  // Orders in tA and tB
  const { event: eA } = await createEvent(owner.token, org.id, { title: 'EA', team_id: tA.id });
  const { ticket_type: ttA } = await createTicketType(owner.token, org.id, eA.id, { price_cents: 1000, quantity: 5 });
  await publishEvent(owner.token, org.id, eA.id);
  const { order: oA } = await createOrder(buyer.token, eA.id, [{ ticket_type_id: ttA.id, quantity: 2 }]);
  await payOrder(buyer.token, oA.id, VALID_CARD);

  const { event: eB } = await createEvent(owner.token, org.id, { title: 'EB', team_id: tB.id });
  const { ticket_type: ttB } = await createTicketType(owner.token, org.id, eB.id, { price_cents: 5000, quantity: 5 });
  await publishEvent(owner.token, org.id, eB.id);
  const { order: oB } = await createOrder(buyer.token, eB.id, [{ ticket_type_id: ttB.id, quantity: 1 }]);
  await payOrder(buyer.token, oB.id, VALID_CARD);

  const led = await api('GET', `/api/orgs/${org.id}/ledger`, { token: lead.token });
  assert.equal(led.status, 200);
  assert.deepEqual(led.json.items.map((i) => i.order_id), [oA.id]);
  assert.deepEqual(led.json.summary, { gross_cents: 2000, refunded_cents: 0, net_cents: 2000, fees_cents: 0, tax_cents: 0 });
});

test('C-604: team lead can manage their own webhooks', async () => {
  const owner = await registerUser();
  const lead = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, lead.email, 'staff');
  const { team } = await createTeam(owner.token, org.id, { name: 'T' });
  await addTeamMember(owner.token, org.id, team.id, lead.user.id, 'lead');

  const c = await api('POST', `/api/orgs/${org.id}/webhooks`, {
    token: lead.token,
    body: { url: 'https://example.com/c604', events: ['order.paid'] },
  });
  assert.equal(c.status, 201);
  assert.ok(c.json.secret && c.json.webhook.id);

  const l = await api('GET', `/api/orgs/${org.id}/webhooks`, { token: lead.token });
  assert.equal(l.status, 200);
  assert.deepEqual(l.json.items.map((w) => w.id), [c.json.webhook.id]);

  const d = await api('GET', `/api/orgs/${org.id}/webhooks/${c.json.webhook.id}/deliveries`, { token: lead.token });
  assert.equal(d.status, 200);

  const del = await api('DELETE', `/api/orgs/${org.id}/webhooks/${c.json.webhook.id}`, { token: lead.token });
  assert.equal(del.status, 204);
});

test('C-605: refund of an order for an event a lead covers (as member or no-team) but does not lead returns 403', async () => {
  const owner = await registerUser();
  const lead = await registerUser();
  const buyer = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, lead.email, 'staff');

  const { team: tLed } = await createTeam(owner.token, org.id, { name: 'Led' });
  const { team: tMem } = await createTeam(owner.token, org.id, { name: 'Mem' });
  await addTeamMember(owner.token, org.id, tLed.id, lead.user.id, 'lead');
  await addTeamMember(owner.token, org.id, tMem.id, lead.user.id, 'member');

  // Event in tMem (covered by lead as member, NOT led)
  const { event: evMem } = await createEvent(owner.token, org.id, { title: 'Mem Ev', team_id: tMem.id });
  const { ticket_type: ttMem } = await createTicketType(owner.token, org.id, evMem.id, { price_cents: 1000, quantity: 5 });
  await publishEvent(owner.token, org.id, evMem.id);
  const { order: oMem } = await createOrder(buyer.token, evMem.id, [{ ticket_type_id: ttMem.id, quantity: 1 }]);
  const { tickets: tksMem } = await payOrder(buyer.token, oMem.id, VALID_CARD);

  assertError(
    await api('POST', `/api/orgs/${org.id}/orders/${oMem.id}/refunds`, {
      token: lead.token,
      headers: { 'Idempotency-Key': uniqueKey('c605a') },
      body: { ticket_ids: [tksMem[0].id] },
    }),
    403,
    'forbidden',
  );

  // Event with no team (covered by lead, NOT led)
  const { event: evNone } = await createEvent(owner.token, org.id, { title: 'None Ev', team_id: null });
  const { ticket_type: ttNone } = await createTicketType(owner.token, org.id, evNone.id, { price_cents: 1000, quantity: 5 });
  await publishEvent(owner.token, org.id, evNone.id);
  const { order: oNone } = await createOrder(buyer.token, evNone.id, [{ ticket_type_id: ttNone.id, quantity: 1 }]);
  const { tickets: tksNone } = await payOrder(buyer.token, oNone.id, VALID_CARD);

  assertError(
    await api('POST', `/api/orgs/${org.id}/orders/${oNone.id}/refunds`, {
      token: lead.token,
      headers: { 'Idempotency-Key': uniqueKey('c605b') },
      body: { ticket_ids: [tksNone[0].id] },
    }),
    403,
    'forbidden',
  );
});

test('C-648: lead refund of an order for a led event returns 201 {refund, order} and appends ledger entry', async () => {
  const owner = await registerUser();
  const lead = await registerUser();
  const buyer = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, lead.email, 'staff');
  const { team } = await createTeam(owner.token, org.id, { name: 'T' });
  await addTeamMember(owner.token, org.id, team.id, lead.user.id, 'lead');

  const { event } = await createEvent(owner.token, org.id, { title: 'Ev', team_id: team.id });
  const { ticket_type: tt } = await createTicketType(owner.token, org.id, event.id, { price_cents: 900, quantity: 5 });
  await publishEvent(owner.token, org.id, event.id);
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: tt.id, quantity: 2 }]);
  const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);

  const rf = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
    token: lead.token,
    headers: { 'Idempotency-Key': uniqueKey('c648') },
    body: { ticket_ids: [tickets[0].id] },
  });
  assert.equal(rf.status, 201);
  assert.equal(rf.json.refund.amount_cents, 900);
  assert.equal(rf.json.order.status, 'partially_refunded');

  const led = await api('GET', `/api/orgs/${org.id}/ledger`, { token: lead.token });
  assert.deepEqual(led.json.summary, { gross_cents: 1800, refunded_cents: 900, net_cents: 900, fees_cents: 0, tax_cents: 0 });
});

test('C-649: lead ledger holds only entries of events they currently lead (and follows event team changes)', async () => {
  const owner = await registerUser();
  const leadA = await registerUser();
  const leadB = await registerUser();
  const buyer = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, leadA.email, 'staff');
  await addMember(owner.token, org.id, leadB.email, 'staff');

  const { team: tA } = await createTeam(owner.token, org.id, { name: 'A' });
  const { team: tB } = await createTeam(owner.token, org.id, { name: 'B' });
  await addTeamMember(owner.token, org.id, tA.id, leadA.user.id, 'lead');
  await addTeamMember(owner.token, org.id, tB.id, leadB.user.id, 'lead');

  const { event } = await createEvent(owner.token, org.id, { title: 'Movable', team_id: tA.id });
  const { ticket_type: tt } = await createTicketType(owner.token, org.id, event.id, { price_cents: 2500, quantity: 5 });
  await publishEvent(owner.token, org.id, event.id);
  const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: tt.id, quantity: 1 }]);
  await payOrder(buyer.token, order.id, VALID_CARD);

  // Initially in leadA's ledger, NOT leadB's
  assert.equal((await api('GET', `/api/orgs/${org.id}/ledger`, { token: leadA.token })).json.items.length, 1);
  assert.equal((await api('GET', `/api/orgs/${org.id}/ledger`, { token: leadB.token })).json.items.length, 0);

  // Owner moves event from tA to tB -> reading B5: entries follow event's current team
  assert.equal(
    (await api('PATCH', `/api/orgs/${org.id}/events/${event.id}`, { token: owner.token, body: { team_id: tB.id } })).status,
    200,
  );
  const ledA = await api('GET', `/api/orgs/${org.id}/ledger`, { token: leadA.token });
  const ledB = await api('GET', `/api/orgs/${org.id}/ledger`, { token: leadB.token });
  assert.equal(ledA.json.items.length, 0);
  assert.deepEqual(ledA.json.summary, { gross_cents: 0, refunded_cents: 0, net_cents: 0, fees_cents: 0, tax_cents: 0 });
  assert.equal(ledB.json.items.length, 1);
  assert.deepEqual(ledB.json.summary, { gross_cents: 2500, refunded_cents: 0, net_cents: 2500, fees_cents: 0, tax_cents: 0 });
});

test('C-650: lead ledger summary totals only led events entries across pages', async () => {
  const owner = await registerUser();
  const lead = await registerUser();
  const buyer = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, lead.email, 'staff');

  const { team: tA } = await createTeam(owner.token, org.id, { name: 'A' });
  const { team: tB } = await createTeam(owner.token, org.id, { name: 'B' });
  await addTeamMember(owner.token, org.id, tA.id, lead.user.id, 'lead');

  const { event: eA } = await createEvent(owner.token, org.id, { title: 'EA', team_id: tA.id });
  const { ticket_type: ttA } = await createTicketType(owner.token, org.id, eA.id, { price_cents: 1000, quantity: 10 });
  await publishEvent(owner.token, org.id, eA.id);

  const { event: eB } = await createEvent(owner.token, org.id, { title: 'EB', team_id: tB.id });
  const { ticket_type: ttB } = await createTicketType(owner.token, org.id, eB.id, { price_cents: 9000, quantity: 10 });
  await publishEvent(owner.token, org.id, eB.id);

  // 3 paid orders in A (3000) + 1 refund in A (1000) => lead summary {3000, 1000, 2000}
  // 1 paid order in B (9000) => owner summary {12000, 1000, 11000}
  for (let i = 0; i < 3; i++) {
    const { order } = await createOrder(buyer.token, eA.id, [{ ticket_type_id: ttA.id, quantity: 1 }]);
    const { tickets } = await payOrder(buyer.token, order.id, VALID_CARD);
    if (i === 0) {
      await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
        token: lead.token,
        headers: { 'Idempotency-Key': uniqueKey('s650') },
        body: { ticket_ids: [tickets[0].id] },
      });
    }
  }
  const { order: oB } = await createOrder(buyer.token, eB.id, [{ ticket_type_id: ttB.id, quantity: 1 }]);
  await payOrder(buyer.token, oB.id, VALID_CARD);

  const p1 = await api('GET', `/api/orgs/${org.id}/ledger?limit=2`, { token: lead.token });
  assert.equal(p1.status, 200);
  assert.equal(p1.json.items.length, 2);
  assert.deepEqual(p1.json.summary, { gross_cents: 3000, refunded_cents: 1000, net_cents: 2000, fees_cents: 0, tax_cents: 0 });
  assert.ok(p1.json.next_cursor);

  const p2 = await api('GET', `/api/orgs/${org.id}/ledger?limit=2&cursor=${encodeURIComponent(p1.json.next_cursor)}`, {
    token: lead.token,
  });
  assert.equal(p2.status, 200);
  assert.equal(p2.json.items.length, 2);
  assert.equal(p2.json.next_cursor, null);
  assert.deepEqual(p2.json.summary, { gross_cents: 3000, refunded_cents: 1000, net_cents: 2000, fees_cents: 0, tax_cents: 0 });
});

test('C-651: lead creates, lists, and deletes their own webhooks (201, 200, 204)', async () => {
  const owner = await registerUser();
  const lead = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, lead.email, 'staff');
  const { team } = await createTeam(owner.token, org.id, { name: 'T' });
  await addTeamMember(owner.token, org.id, team.id, lead.user.id, 'lead');

  const c = await api('POST', `/api/orgs/${org.id}/webhooks`, {
    token: lead.token,
    body: { url: 'https://example.com/c651', events: ['order.paid', 'order.refunded'] },
  });
  assert.equal(c.status, 201);
  const id = c.json.webhook.id;

  const list = await api('GET', `/api/orgs/${org.id}/webhooks`, { token: lead.token });
  assert.equal(list.status, 200);
  assert.equal(list.json.items.length, 1);
  assert.equal(list.json.items[0].id, id);

  const del = await api('DELETE', `/api/orgs/${org.id}/webhooks/${id}`, { token: lead.token });
  assert.equal(del.status, 204);
  const listAfter = await api('GET', `/api/orgs/${org.id}/webhooks`, { token: lead.token });
  assert.equal(listAfter.json.items.length, 0);
});

test('C-652: lead webhook receives deliveries only for led events when the event fires (and event.cancelled includes team_id)', { skip: skipDelivery }, async () => {
  await withReceiver(async (rx) => {
    const owner = await registerUser();
    const leadA = await registerUser();
    const buyer = await registerUser();
    const { org } = await createOrg(owner.token);
    await addMember(owner.token, org.id, leadA.email, 'staff');

    const { team: tA } = await createTeam(owner.token, org.id, { name: 'A' });
    const { team: tA1 } = await createTeam(owner.token, org.id, { name: 'A1', parent_team_id: tA.id });
    const { team: tB } = await createTeam(owner.token, org.id, { name: 'B' });
    await addTeamMember(owner.token, org.id, tA.id, leadA.user.id, 'lead');

    const { secret: leadSecret } = await registerHook(leadA.token, org.id, rx.url('/leadA'), [
      'order.paid',
      'event.cancelled',
    ]);

    // Create 3 events: in tA1 (descendant -> led), in tB (not led), and no team (not led)
    const { event: eA1 } = await createEvent(owner.token, org.id, { title: 'EA1', team_id: tA1.id });
    const { ticket_type: ttA1 } = await createTicketType(owner.token, org.id, eA1.id, { price_cents: 1000, quantity: 5 });
    await publishEvent(owner.token, org.id, eA1.id);

    const { event: eB } = await createEvent(owner.token, org.id, { title: 'EB', team_id: tB.id });
    const { ticket_type: ttB } = await createTicketType(owner.token, org.id, eB.id, { price_cents: 1000, quantity: 5 });
    await publishEvent(owner.token, org.id, eB.id);

    const { event: eNone } = await createEvent(owner.token, org.id, { title: 'ENone', team_id: null });
    const { ticket_type: ttNone } = await createTicketType(owner.token, org.id, eNone.id, { price_cents: 1000, quantity: 5 });
    await publishEvent(owner.token, org.id, eNone.id);

    // Trigger orders on non-led events FIRST, then on led event
    const { order: oB } = await createOrder(buyer.token, eB.id, [{ ticket_type_id: ttB.id, quantity: 1 }]);
    await payOrder(buyer.token, oB.id, VALID_CARD);

    const { order: oNone } = await createOrder(buyer.token, eNone.id, [{ ticket_type_id: ttNone.id, quantity: 1 }]);
    await payOrder(buyer.token, oNone.id, VALID_CARD);

    const { order: oA1 } = await createOrder(buyer.token, eA1.id, [{ ticket_type_id: ttA1.id, quantity: 1 }]);
    await payOrder(buyer.token, oA1.id, VALID_CARD);

    // Also cancel eA1 so we verify C-589 (team_id in webhook event payload)
    await api('POST', `/api/orgs/${org.id}/events/${eA1.id}/cancel`, { token: owner.token });

    const paidHits = await rx.waitFor((r) => r.path === '/leadA' && r.json?.type === 'order.paid', 10000);
    const cancelHits = await rx.waitFor((r) => r.path === '/leadA' && r.json?.type === 'event.cancelled', 10000);
    await sleep(1000);

    const allPaid = rx.received.filter((r) => r.path === '/leadA' && r.json?.type === 'order.paid');
    assert.equal(allPaid.length, 1, `Expected only 1 order.paid for led event, got ${allPaid.length}`);
    assert.equal(allPaid[0].json.data.order.id, oA1.id);
    assert.equal(verifyWebhookSignature(allPaid[0], leadSecret).ok, true);

    assert.equal(cancelHits.length, 1);
    assert.equal(cancelHits[0].json.data.event.id, eA1.id);
    assert.equal(cancelHits[0].json.data.event.team_id, tA1.id);
  });
});

test('C-653: lead webhook list shows only the lead own webhooks', async () => {
  const owner = await registerUser();
  const lead1 = await registerUser();
  const lead2 = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, lead1.email, 'staff');
  await addMember(owner.token, org.id, lead2.email, 'staff');

  const { team: t1 } = await createTeam(owner.token, org.id, { name: 'T1' });
  const { team: t2 } = await createTeam(owner.token, org.id, { name: 'T2' });
  await addTeamMember(owner.token, org.id, t1.id, lead1.user.id, 'lead');
  await addTeamMember(owner.token, org.id, t2.id, lead2.user.id, 'lead');

  const wOwn = await registerHook(owner.token, org.id, 'https://example.com/own', ['order.paid']);
  const wL1 = await registerHook(lead1.token, org.id, 'https://example.com/l1', ['order.paid']);
  const wL2 = await registerHook(lead2.token, org.id, 'https://example.com/l2', ['order.paid']);

  const list1 = await api('GET', `/api/orgs/${org.id}/webhooks`, { token: lead1.token });
  assert.deepEqual(list1.json.items.map((w) => w.id), [wL1.webhook.id]);

  const list2 = await api('GET', `/api/orgs/${org.id}/webhooks`, { token: lead2.token });
  assert.deepEqual(list2.json.items.map((w) => w.id), [wL2.webhook.id]);

  // Owner sees all three
  const listOwner = await api('GET', `/api/orgs/${org.id}/webhooks`, { token: owner.token });
  const ownerIds = new Set(listOwner.json.items.map((w) => w.id));
  assert.ok(ownerIds.has(wOwn.webhook.id) && ownerIds.has(wL1.webhook.id) && ownerIds.has(wL2.webhook.id));
});

test('C-654: lead deleting another user webhook returns 404 not_found', async () => {
  const owner = await registerUser();
  const lead1 = await registerUser();
  const lead2 = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, lead1.email, 'staff');
  await addMember(owner.token, org.id, lead2.email, 'staff');
  const { team } = await createTeam(owner.token, org.id, { name: 'T' });
  await addTeamMember(owner.token, org.id, team.id, lead1.user.id, 'lead');
  await addTeamMember(owner.token, org.id, team.id, lead2.user.id, 'lead');

  const wOwn = await registerHook(owner.token, org.id, 'https://example.com/own', ['order.paid']);
  const wL2 = await registerHook(lead2.token, org.id, 'https://example.com/l2', ['order.paid']);

  // lead1 cannot delete owner's or lead2's webhook -> 404
  assertError(await api('DELETE', `/api/orgs/${org.id}/webhooks/${wOwn.webhook.id}`, { token: lead1.token }), 404, 'not_found');
  assertError(await api('DELETE', `/api/orgs/${org.id}/webhooks/${wL2.webhook.id}`, { token: lead1.token }), 404, 'not_found');
});

test('C-655: owner webhook receives events of every team and no-team events', { skip: skipDelivery }, async () => {
  await withReceiver(async (rx) => {
    const owner = await registerUser();
    const buyer = await registerUser();
    const { org } = await createOrg(owner.token);
    const { team: tA } = await createTeam(owner.token, org.id, { name: 'A' });
    const { team: tB } = await createTeam(owner.token, org.id, { name: 'B', parent_team_id: tA.id });

    await registerHook(owner.token, org.id, rx.url('/ownerAll'), ['order.paid']);

    const orderIds = [];
    for (const [title, teamId] of [
      ['NoTeam', null],
      ['TeamA', tA.id],
      ['TeamB', tB.id],
    ]) {
      const { event } = await createEvent(owner.token, org.id, { title, team_id: teamId });
      const { ticket_type: tt } = await createTicketType(owner.token, org.id, event.id, { price_cents: 500, quantity: 5 });
      await publishEvent(owner.token, org.id, event.id);
      const { order } = await createOrder(buyer.token, event.id, [{ ticket_type_id: tt.id, quantity: 1 }]);
      await payOrder(buyer.token, order.id, VALID_CARD);
      orderIds.push(order.id);
    }

    const hits = await rx.waitForCount((r) => r.path === '/ownerAll' && r.json?.type === 'order.paid', 3, 10000);
    const got = new Set(hits.map((h) => h.json.data.order.id));
    for (const oid of orderIds) {
      assert.ok(got.has(oid), `owner webhook missed order ${oid}`);
    }
  });
});

test('C-656: lead whose team membership is removed keeps their webhooks (visible to owner; former lead gets 403)', async () => {
  const owner = await registerUser();
  const lead = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, lead.email, 'staff');
  const { team } = await createTeam(owner.token, org.id, { name: 'T' });
  await addTeamMember(owner.token, org.id, team.id, lead.user.id, 'lead');

  const { webhook } = await registerHook(lead.token, org.id, 'https://example.com/keep', ['order.paid']);

  // Owner removes lead from the team
  assert.equal((await removeTeamMember(owner.token, org.id, team.id, lead.user.id)).status, 204);

  // Webhook still exists in owner's list
  const ownerList = await api('GET', `/api/orgs/${org.id}/webhooks`, { token: owner.token });
  assert.equal(ownerList.status, 200);
  assert.ok(ownerList.json.items.some((w) => w.id === webhook.id), 'former lead webhook must still exist');

  // Reading B3: former lead is no longer a lead -> 403 on webhook routes
  assertError(await api('GET', `/api/orgs/${org.id}/webhooks`, { token: lead.token }), 403, 'forbidden');
  assertError(await api('DELETE', `/api/orgs/${org.id}/webhooks/${webhook.id}`, { token: lead.token }), 403, 'forbidden');

  // Re-adding as lead lets them see their kept webhook again!
  await addTeamMember(owner.token, org.id, team.id, lead.user.id, 'lead');
  const leadListAfter = await api('GET', `/api/orgs/${org.id}/webhooks`, { token: lead.token });
  assert.equal(leadListAfter.status, 200);
  assert.ok(leadListAfter.json.items.some((w) => w.id === webhook.id));
});

test('C-657: former lead webhook receives no deliveries while removed, and resumes when they lead again', { skip: skipDelivery }, async () => {
  await withReceiver(async (rx) => {
    const owner = await registerUser();
    const lead = await registerUser();
    const buyer = await registerUser();
    const { org } = await createOrg(owner.token);
    await addMember(owner.token, org.id, lead.email, 'staff');
    const { team } = await createTeam(owner.token, org.id, { name: 'T' });
    await addTeamMember(owner.token, org.id, team.id, lead.user.id, 'lead');

    await registerHook(lead.token, org.id, rx.url('/former'), ['order.paid']);

    const { event } = await createEvent(owner.token, org.id, { title: 'Ev', team_id: team.id });
    const { ticket_type: tt } = await createTicketType(owner.token, org.id, event.id, { price_cents: 500, quantity: 10 });
    await publishEvent(owner.token, org.id, event.id);

    // Remove lead from team
    assert.equal((await removeTeamMember(owner.token, org.id, team.id, lead.user.id)).status, 204);

    // Order paid while not a lead -> must NOT fire to /former
    const { order: oWhileGone } = await createOrder(buyer.token, event.id, [{ ticket_type_id: tt.id, quantity: 1 }]);
    await payOrder(buyer.token, oWhileGone.id, VALID_CARD);
    await sleep(1200);
    assert.equal(
      rx.received.filter((r) => r.path === '/former').length,
      0,
      'former lead webhook must not receive deliveries while not leading',
    );

    // Re-add as lead -> next order DOES fire to /former
    await addTeamMember(owner.token, org.id, team.id, lead.user.id, 'lead');
    const { order: oBack } = await createOrder(buyer.token, event.id, [{ ticket_type_id: tt.id, quantity: 1 }]);
    await payOrder(buyer.token, oBack.id, VALID_CARD);

    const hits = await rx.waitFor((r) => r.path === '/former' && r.json?.data?.order?.id === oBack.id, 10000);
    assert.equal(hits.length, 1);
    assert.equal(
      rx.received.filter((r) => r.path === '/former' && r.json?.data?.order?.id === oWhileGone.id).length,
      0,
    );
  });
});

// --- Superseded v1 lead replacement clauses (C-677 .. C-683) ---

test('C-677: replaces C-367: refunds caller is owner or lead of order event (member 403, uncovered 404, outsider 404)', async () => {
  const owner = await registerUser();
  const leadA = await registerUser();
  const memberA = await registerUser();
  const leadB = await registerUser();
  const outsider = await registerUser();
  const { org } = await createOrg(owner.token);
  for (const u of [leadA, memberA, leadB]) await addMember(owner.token, org.id, u.email, 'staff');

  const { team: tA } = await createTeam(owner.token, org.id, { name: 'A' });
  const { team: tB } = await createTeam(owner.token, org.id, { name: 'B' });
  await addTeamMember(owner.token, org.id, tA.id, leadA.user.id, 'lead');
  await addTeamMember(owner.token, org.id, tA.id, memberA.user.id, 'member');
  await addTeamMember(owner.token, org.id, tB.id, leadB.user.id, 'lead');

  const { event: eA } = await createEvent(owner.token, org.id, { title: 'EA', team_id: tA.id });
  const { ticket_type: ttA } = await createTicketType(owner.token, org.id, eA.id, { price_cents: 1000, quantity: 10 });
  await publishEvent(owner.token, org.id, eA.id);
  const { order } = await createOrder(outsider.token, eA.id, [{ ticket_type_id: ttA.id, quantity: 2 }]);
  const { tickets } = await payOrder(outsider.token, order.id, VALID_CARD);

  // memberA covers eA but does not lead -> 403
  assertError(
    await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
      token: memberA.token,
      headers: { 'Idempotency-Key': uniqueKey('r677m') },
      body: { ticket_ids: [tickets[0].id] },
    }),
    403,
    'forbidden',
  );
  // leadB does not cover eA -> 404
  assertError(
    await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
      token: leadB.token,
      headers: { 'Idempotency-Key': uniqueKey('r677b') },
      body: { ticket_ids: [tickets[0].id] },
    }),
    404,
    'not_found',
  );
  // outsider -> 404
  assertError(
    await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
      token: outsider.token,
      headers: { 'Idempotency-Key': uniqueKey('r677o') },
      body: { ticket_ids: [tickets[0].id] },
    }),
    404,
    'not_found',
  );
  // leadA succeeds -> 201; owner succeeds on 2nd ticket -> 201
  assert.equal(
    (await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
      token: leadA.token,
      headers: { 'Idempotency-Key': uniqueKey('r677la') },
      body: { ticket_ids: [tickets[0].id] },
    })).status,
    201,
  );
  assert.equal(
    (await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
      token: owner.token,
      headers: { 'Idempotency-Key': uniqueKey('r677ow') },
      body: { ticket_ids: [tickets[1].id] },
    })).status,
    201,
  );
});

test('C-678: replaces C-369: ledger caller is owner or lead; member/no-team staff 403; outsider 404', async () => {
  const owner = await registerUser();
  const lead = await registerUser();
  const member = await registerUser();
  const staffNone = await registerUser();
  const outsider = await registerUser();
  const { org } = await createOrg(owner.token);
  for (const u of [lead, member, staffNone]) await addMember(owner.token, org.id, u.email, 'staff');
  const { team } = await createTeam(owner.token, org.id, { name: 'T' });
  await addTeamMember(owner.token, org.id, team.id, lead.user.id, 'lead');
  await addTeamMember(owner.token, org.id, team.id, member.user.id, 'member');

  assert.equal((await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token })).status, 200);
  assert.equal((await api('GET', `/api/orgs/${org.id}/ledger`, { token: lead.token })).status, 200);
  assertError(await api('GET', `/api/orgs/${org.id}/ledger`, { token: member.token }), 403, 'forbidden');
  assertError(await api('GET', `/api/orgs/${org.id}/ledger`, { token: staffNone.token }), 403, 'forbidden');
  assertError(await api('GET', `/api/orgs/${org.id}/ledger`, { token: outsider.token }), 404, 'not_found');
});

test('C-679: replaces C-393: ledger summary covers caller whole scope (org for owner, led events for lead) on every page', async () => {
  const owner = await registerUser();
  const lead = await registerUser();
  const buyer = await registerUser();
  const { org } = await createOrg(owner.token);
  await addMember(owner.token, org.id, lead.email, 'staff');
  const { team: tA } = await createTeam(owner.token, org.id, { name: 'A' });
  const { team: tB } = await createTeam(owner.token, org.id, { name: 'B' });
  await addTeamMember(owner.token, org.id, tA.id, lead.user.id, 'lead');

  const { event: eA } = await createEvent(owner.token, org.id, { title: 'EA', team_id: tA.id });
  const { ticket_type: ttA } = await createTicketType(owner.token, org.id, eA.id, { price_cents: 500, quantity: 10 });
  await publishEvent(owner.token, org.id, eA.id);

  const { event: eB } = await createEvent(owner.token, org.id, { title: 'EB', team_id: tB.id });
  const { ticket_type: ttB } = await createTicketType(owner.token, org.id, eB.id, { price_cents: 2000, quantity: 10 });
  await publishEvent(owner.token, org.id, eB.id);

  for (let i = 0; i < 3; i++) {
    const { order } = await createOrder(buyer.token, eA.id, [{ ticket_type_id: ttA.id, quantity: 1 }]);
    await payOrder(buyer.token, order.id, VALID_CARD);
  }
  const { order: oB } = await createOrder(buyer.token, eB.id, [{ ticket_type_id: ttB.id, quantity: 1 }]);
  await payOrder(buyer.token, oB.id, VALID_CARD);

  // Owner sees whole org (3500) on every page
  const op1 = await api('GET', `/api/orgs/${org.id}/ledger?limit=2`, { token: owner.token });
  const op2 = await api('GET', `/api/orgs/${org.id}/ledger?limit=2&cursor=${encodeURIComponent(op1.json.next_cursor)}`, {
    token: owner.token,
  });
  assert.deepEqual(op1.json.summary, { gross_cents: 3500, refunded_cents: 0, net_cents: 3500, fees_cents: 0, tax_cents: 0 });
  assert.deepEqual(op2.json.summary, { gross_cents: 3500, refunded_cents: 0, net_cents: 3500, fees_cents: 0, tax_cents: 0 });

  // Lead sees only tA (1500) on every page
  const lp1 = await api('GET', `/api/orgs/${org.id}/ledger?limit=1`, { token: lead.token });
  const lp2 = await api('GET', `/api/orgs/${org.id}/ledger?limit=1&cursor=${encodeURIComponent(lp1.json.next_cursor)}`, {
    token: lead.token,
  });
  assert.deepEqual(lp1.json.summary, { gross_cents: 1500, refunded_cents: 0, net_cents: 1500, fees_cents: 0, tax_cents: 0 });
  assert.deepEqual(lp2.json.summary, { gross_cents: 1500, refunded_cents: 0, net_cents: 1500, fees_cents: 0, tax_cents: 0 });
});

test('C-680: replaces C-487: webhook create caller is owner or lead (member/no-team staff 403, outsider 404)', async () => {
  const owner = await registerUser();
  const lead = await registerUser();
  const member = await registerUser();
  const staffNone = await registerUser();
  const outsider = await registerUser();
  const { org } = await createOrg(owner.token);
  for (const u of [lead, member, staffNone]) await addMember(owner.token, org.id, u.email, 'staff');
  const { team } = await createTeam(owner.token, org.id, { name: 'T' });
  await addTeamMember(owner.token, org.id, team.id, lead.user.id, 'lead');
  await addTeamMember(owner.token, org.id, team.id, member.user.id, 'member');

  const body = { url: 'https://example.com/c680', events: ['order.paid'] };
  assert.equal((await api('POST', `/api/orgs/${org.id}/webhooks`, { token: owner.token, body })).status, 201);
  assert.equal((await api('POST', `/api/orgs/${org.id}/webhooks`, { token: lead.token, body })).status, 201);
  assertError(await api('POST', `/api/orgs/${org.id}/webhooks`, { token: member.token, body }), 403, 'forbidden');
  assertError(await api('POST', `/api/orgs/${org.id}/webhooks`, { token: staffNone.token, body }), 403, 'forbidden');
  assertError(await api('POST', `/api/orgs/${org.id}/webhooks`, { token: outsider.token, body }), 404, 'not_found');
});

test('C-681: replaces C-490: webhook list caller is owner (all) or lead (own only); member 403, outsider 404', async () => {
  const owner = await registerUser();
  const lead = await registerUser();
  const member = await registerUser();
  const outsider = await registerUser();
  const { org } = await createOrg(owner.token);
  for (const u of [lead, member]) await addMember(owner.token, org.id, u.email, 'staff');
  const { team } = await createTeam(owner.token, org.id, { name: 'T' });
  await addTeamMember(owner.token, org.id, team.id, lead.user.id, 'lead');
  await addTeamMember(owner.token, org.id, team.id, member.user.id, 'member');

  const wOwn = await registerHook(owner.token, org.id, 'https://example.com/o', ['order.paid']);
  const wLead = await registerHook(lead.token, org.id, 'https://example.com/l', ['order.paid']);

  const rOwn = await api('GET', `/api/orgs/${org.id}/webhooks`, { token: owner.token });
  assert.equal(rOwn.status, 200);
  assert.equal(rOwn.json.items.length, 2);

  const rLead = await api('GET', `/api/orgs/${org.id}/webhooks`, { token: lead.token });
  assert.equal(rLead.status, 200);
  assert.deepEqual(rLead.json.items.map((w) => w.id), [wLead.webhook.id]);
  assert.ok(!rLead.json.items.some((w) => w.id === wOwn.webhook.id));

  assertError(await api('GET', `/api/orgs/${org.id}/webhooks`, { token: member.token }), 403, 'forbidden');
  assertError(await api('GET', `/api/orgs/${org.id}/webhooks`, { token: outsider.token }), 404, 'not_found');
});

test('C-682: replaces C-492: webhook delete caller is owner (any) or lead (own only, another 404); member 403', async () => {
  const owner = await registerUser();
  const lead = await registerUser();
  const member = await registerUser();
  const outsider = await registerUser();
  const { org } = await createOrg(owner.token);
  for (const u of [lead, member]) await addMember(owner.token, org.id, u.email, 'staff');
  const { team } = await createTeam(owner.token, org.id, { name: 'T' });
  await addTeamMember(owner.token, org.id, team.id, lead.user.id, 'lead');
  await addTeamMember(owner.token, org.id, team.id, member.user.id, 'member');

  const wOwn = await registerHook(owner.token, org.id, 'https://example.com/o', ['order.paid']);
  const wLead1 = await registerHook(lead.token, org.id, 'https://example.com/l1', ['order.paid']);
  const wLead2 = await registerHook(lead.token, org.id, 'https://example.com/l2', ['order.paid']);

  // Member -> 403; outsider -> 404
  assertError(await api('DELETE', `/api/orgs/${org.id}/webhooks/${wOwn.webhook.id}`, { token: member.token }), 403, 'forbidden');
  assertError(await api('DELETE', `/api/orgs/${org.id}/webhooks/${wOwn.webhook.id}`, { token: outsider.token }), 404, 'not_found');

  // Lead deleting owner's -> 404; lead deleting own -> 204
  assertError(await api('DELETE', `/api/orgs/${org.id}/webhooks/${wOwn.webhook.id}`, { token: lead.token }), 404, 'not_found');
  assert.equal((await api('DELETE', `/api/orgs/${org.id}/webhooks/${wLead1.webhook.id}`, { token: lead.token })).status, 204);

  // Owner deleting lead's webhook -> 204
  assert.equal((await api('DELETE', `/api/orgs/${org.id}/webhooks/${wLead2.webhook.id}`, { token: owner.token })).status, 204);
});

test('C-683: replaces C-497: deliveries caller is owner (any) or lead (own webhook 200, another 404); member 403', async () => {
  const owner = await registerUser();
  const lead = await registerUser();
  const member = await registerUser();
  const outsider = await registerUser();
  const { org } = await createOrg(owner.token);
  for (const u of [lead, member]) await addMember(owner.token, org.id, u.email, 'staff');
  const { team } = await createTeam(owner.token, org.id, { name: 'T' });
  await addTeamMember(owner.token, org.id, team.id, lead.user.id, 'lead');
  await addTeamMember(owner.token, org.id, team.id, member.user.id, 'member');

  const wOwn = await registerHook(owner.token, org.id, 'https://example.com/o', ['order.paid']);
  const wLead = await registerHook(lead.token, org.id, 'https://example.com/l', ['order.paid']);

  // Owner reads deliveries of both own and lead's webhook
  assert.equal((await api('GET', `/api/orgs/${org.id}/webhooks/${wOwn.webhook.id}/deliveries`, { token: owner.token })).status, 200);
  assert.equal((await api('GET', `/api/orgs/${org.id}/webhooks/${wLead.webhook.id}/deliveries`, { token: owner.token })).status, 200);

  // Lead reads deliveries of own webhook (200), gets 404 for owner's webhook (reading B1)
  assert.equal((await api('GET', `/api/orgs/${org.id}/webhooks/${wLead.webhook.id}/deliveries`, { token: lead.token })).status, 200);
  assertError(
    await api('GET', `/api/orgs/${org.id}/webhooks/${wOwn.webhook.id}/deliveries`, { token: lead.token }),
    404,
    'not_found',
  );

  // Member -> 403; outsider -> 404
  assertError(
    await api('GET', `/api/orgs/${org.id}/webhooks/${wOwn.webhook.id}/deliveries`, { token: member.token }),
    403,
    'forbidden',
  );
  assertError(
    await api('GET', `/api/orgs/${org.id}/webhooks/${wOwn.webhook.id}/deliveries`, { token: outsider.token }),
    404,
    'not_found',
  );
});
