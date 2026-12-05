import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addMember,
  api,
  assertError,
  createOrder,
  createOrg,
  createTicketType,
  payOrder,
  registerUser,
  setupPublishedEvent,
  uniqueKey,
  VALID_CARD,
} from './lib/client.mjs';

test('C-286: 40 concurrent orders on small quantity never oversell (remaining >= 0, losers get 409 sold_out)', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({
    ticketType: { price_cents: 1000, quantity: 5, max_per_order: 5 },
  });
  const buyers = await Promise.all(Array.from({ length: 8 }, () => registerUser()));

  // Fire 40 concurrent orders: mix of qty 1 and qty 2
  const requests = Array.from({ length: 40 }, (_, i) => {
    const buyer = buyers[i % buyers.length];
    const qty = i % 3 === 0 ? 2 : 1;
    return createOrder(buyer.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: qty }], uniqueKey(`ov-${i}`)).then(
      (r) => ({ ...r, qty }),
    );
  });
  const results = await Promise.all(requests);

  const winners = results.filter((r) => r.res.status === 201);
  const losers = results.filter((r) => r.res.status !== 201);

  const totalHeld = winners.reduce((acc, w) => acc + w.qty, 0);
  assert.ok(totalHeld <= 5, `OVERSELL DETECTED: held ${totalHeld} tickets out of 5!`);
  assert.equal(totalHeld, 5, `Expected all 5 tickets to be sold/held, got ${totalHeld}`);

  for (const l of losers) {
    assertError(l.res, 409, 'sold_out');
  }

  const pub = await api('GET', `/api/events/${event.id}`);
  assert.equal(pub.status, 200);
  assert.equal(pub.json.ticket_types[0].remaining, 0, 'remaining must be 0 and never negative');
});

test('C-315: 35 concurrent multi-line orders are strictly all-or-nothing under contention (no leaked holds)', async () => {
  const { owner, org, event, ticket_type: ttA } = await setupPublishedEvent({
    ticketType: { name: 'PlentyA', price_cents: 500, quantity: 100, max_per_order: 10 },
  });
  const { ticket_type: ttB } = await createTicketType(owner.token, org.id, event.id, {
    name: 'ScarceB',
    price_cents: 1000,
    quantity: 3,
    max_per_order: 5,
  });

  const results = await Promise.all(
    Array.from({ length: 35 }, (_, i) =>
      createOrder(
        owner.token,
        event.id,
        [
          { ticket_type_id: ttA.id, quantity: 2 },
          { ticket_type_id: ttB.id, quantity: 1 },
        ],
        uniqueKey(`aon-${i}`),
      ),
    ),
  );

  const wins = results.filter((r) => r.res.status === 201);
  const fails = results.filter((r) => r.res.status !== 201);
  assert.equal(wins.length, 3, `Expected exactly 3 winning orders, got ${wins.length}`);
  assert.equal(fails.length, 32);
  for (const f of fails) {
    assertError(f.res, 409, 'sold_out');
  }

  const pub = await api('GET', `/api/events/${event.id}`);
  const byId = new Map(pub.json.ticket_types.map((t) => [t.id, t.remaining]));
  assert.equal(byId.get(ttB.id), 0);
  assert.equal(byId.get(ttA.id), 94, `Leaked inventory on ttA: expected 94 remaining, got ${byId.get(ttA.id)}`);
});

test('C-339: 30 concurrent order requests with the same Idempotency-Key produce exactly one order', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({
    ticketType: { price_cents: 1000, quantity: 50 },
  });
  const sharedKey = uniqueKey('idem-race');
  const results = await Promise.all(
    Array.from({ length: 30 }, () =>
      createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }], sharedKey),
    ),
  );

  for (const r of results) {
    assert.equal(r.res.status, 201, `Expected 201 for concurrent idempotent replay, got ${r.res.status}: ${r.res.text}`);
  }
  const uniqueOrderIds = new Set(results.map((r) => r.order.id));
  assert.equal(uniqueOrderIds.size, 1, `Expected 1 order ID across 30 concurrent replays, got ${uniqueOrderIds.size}`);

  const pub = await api('GET', `/api/events/${event.id}`);
  assert.equal(pub.json.ticket_types[0].remaining, 48, 'inventory must be decremented only once');
  const myOrders = await api('GET', '/api/me/orders', { token: owner.token });
  assert.equal(myOrders.json.items.length, 1);
});

test('C-345: 35 concurrent payment requests on the same order charge exactly once (one 200, one ledger entry)', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({
    ticketType: { price_cents: 2000, quantity: 10 },
  });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
  const results = await Promise.all(
    Array.from({ length: 35 }, () => payOrder(owner.token, order.id, VALID_CARD)),
  );

  const ok = results.filter((r) => r.res.status === 200);
  const bad = results.filter((r) => r.res.status !== 200);
  assert.equal(ok.length, 1, `Expected exactly 1 winning payment, got ${ok.length}`);
  assert.equal(bad.length, 34);
  for (const b of bad) {
    assertError(b.res, 409, 'invalid_order_state');
  }

  const led = await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token });
  assert.equal(led.json.items.length, 1, `Expected 1 ledger entry, got ${led.json.items.length}`);
  assert.equal(led.json.summary.gross_cents, 4000);
});

test('C-346: 35 concurrent payment requests on the same order issue tickets exactly once', async () => {
  const { owner, event, ticket_type } = await setupPublishedEvent({
    ticketType: { price_cents: 1500, quantity: 10 },
  });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 3 }]);
  const results = await Promise.all(
    Array.from({ length: 35 }, () => payOrder(owner.token, order.id, VALID_CARD)),
  );
  assert.equal(results.filter((r) => r.res.status === 200).length, 1);
  const ord = await api('GET', `/api/orders/${order.id}`, { token: owner.token });
  assert.equal(ord.json.tickets.length, 3, `Expected exactly 3 tickets, got ${ord.json.tickets.length}`);
  const myTix = await api('GET', '/api/me/tickets', { token: owner.token });
  assert.equal(myTix.json.items.length, 3);
});

test('C-445: 35 concurrent check-in requests for the same ticket code allow exactly one 200', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent();
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);

  const results = await Promise.all(
    Array.from({ length: 35 }, () =>
      api('POST', `/api/orgs/${org.id}/events/${event.id}/check-in`, {
        token: owner.token,
        body: { code: tickets[0].code },
      }),
    ),
  );

  const ok = results.filter((r) => r.status === 200);
  const bad = results.filter((r) => r.status !== 200);
  assert.equal(ok.length, 1, `Expected exactly 1 check-in 200, got ${ok.length}`);
  assert.equal(bad.length, 34);
  for (const b of bad) {
    assertError(b, 409, 'already_checked_in');
  }
});

test('C-207: two owners demoting each other concurrently leaves at least one owner (one 200, one 409 last_owner)', async () => {
  const o1 = await registerUser();
  const o2 = await registerUser();
  // Repeat 5 rounds on fresh orgs to catch timing windows
  for (let round = 0; round < 5; round++) {
    const { org } = await createOrg(o1.token);
    await addMember(o1.token, org.id, o2.email, 'owner');
    const [r1, r2] = await Promise.all([
      api('PATCH', `/api/orgs/${org.id}/members/${o2.user.id}`, { token: o1.token, body: { role: 'staff' } }),
      api('PATCH', `/api/orgs/${org.id}/members/${o1.user.id}`, { token: o2.token, body: { role: 'staff' } }),
    ]);
    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 409], `Round ${round}: expected [200, 409], got ${JSON.stringify(statuses)}`);
    const loser = r1.status === 409 ? r1 : r2;
    assertError(loser, 409, 'last_owner');

    const members = await api('GET', `/api/orgs/${org.id}/members`, { token: o1.token });
    const ownersLeft = members.json.items.filter((m) => m.role === 'owner');
    assert.equal(ownersLeft.length, 1, `Round ${round}: org ended up with ${ownersLeft.length} owners!`);
  }
});

test('C-563: 25 concurrent refund requests with the same Idempotency-Key produce exactly one refund', async () => {
  const { owner, org, event, ticket_type } = await setupPublishedEvent({
    ticketType: { price_cents: 1200, quantity: 10 },
  });
  const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
  const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);

  const key = uniqueKey('rf-conc');
  const results = await Promise.all(
    Array.from({ length: 25 }, () =>
      api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
        token: owner.token,
        headers: { 'Idempotency-Key': key },
        body: { ticket_ids: [tickets[0].id] },
      }),
    ),
  );

  for (const r of results) {
    assert.equal(r.status, 201, `Expected 201 for concurrent idempotent refund, got ${r.status}: ${r.text}`);
  }
  const refundIds = new Set(results.map((r) => r.json.refund.id));
  assert.equal(refundIds.size, 1);

  const led = await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token });
  assert.equal(led.json.items.filter((x) => x.type === 'refund').length, 1);
  assert.equal(led.json.summary.refunded_cents, 1200);
});

// Concurrent buys + refunds ledger invariant (C-400, C-401, C-402)
let ledgerStressResult = null;
async function runLedgerStress() {
  if (!ledgerStressResult) {
    const { owner, org, event, ticket_type } = await setupPublishedEvent({
      ticketType: { price_cents: 1300, quantity: 40, max_per_order: 4 },
    });
    const buyers = await Promise.all(Array.from({ length: 6 }, () => registerUser()));

    // 30 concurrent orders (mix of 1 and 2 tickets)
    const ordResults = await Promise.all(
      Array.from({ length: 30 }, (_, i) => {
        const b = buyers[i % buyers.length];
        const qty = i % 2 === 0 ? 2 : 1;
        return createOrder(b.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: qty }], uniqueKey(`ls-${i}`)).then(
          (r) => ({ ...r, buyer: b, qty }),
        );
      }),
    );
    const created = ordResults.filter((r) => r.res.status === 201);

    // Concurrently pay every created order (firing 2 racing pays for each order!)
    const payCalls = [];
    for (const c of created) {
      payCalls.push(payOrder(c.buyer.token, c.order.id, VALID_CARD).then((r) => ({ ...r, c })));
      payCalls.push(payOrder(c.buyer.token, c.order.id, VALID_CARD).then((r) => ({ ...r, c })));
    }
    const payResults = await Promise.all(payCalls);
    const paidOrders = payResults.filter((r) => r.res.status === 200);
    // Deduplicate paid orders by id (must already be unique!)
    assert.equal(new Set(paidOrders.map((p) => p.order.id)).size, paidOrders.length, 'an order was paid twice!');
    assert.equal(paidOrders.length, created.length);

    // Concurrently refund tickets: some single-ticket partial refunds, some full refunds, some racing duplicates with distinct keys!
    const refundCalls = [];
    for (let i = 0; i < paidOrders.length; i++) {
      const p = paidOrders[i];
      if (i % 3 === 0) {
        // Race two different keys trying to refund the same ticket -> only one should succeed!
        refundCalls.push(
          api('POST', `/api/orgs/${org.id}/orders/${p.order.id}/refunds`, {
            token: owner.token,
            headers: { 'Idempotency-Key': uniqueKey(`rA-${i}`) },
            body: { ticket_ids: [p.tickets[0].id] },
          }),
        );
        refundCalls.push(
          api('POST', `/api/orgs/${org.id}/orders/${p.order.id}/refunds`, {
            token: owner.token,
            headers: { 'Idempotency-Key': uniqueKey(`rB-${i}`) },
            body: { ticket_ids: [p.tickets[0].id] },
          }),
        );
      } else if (i % 3 === 1) {
        // Refund all tickets of this order
        refundCalls.push(
          api('POST', `/api/orgs/${org.id}/orders/${p.order.id}/refunds`, {
            token: owner.token,
            headers: { 'Idempotency-Key': uniqueKey(`rFull-${i}`) },
            body: { ticket_ids: p.tickets.map((t) => t.id) },
          }),
        );
      }
    }
    await Promise.all(refundCalls);

    // Compute ground truth by reading back every order and its tickets
    let expectedGross = 0;
    let expectedRefunded = 0;
    for (const p of paidOrders) {
      expectedGross += p.order.total_cents;
      const fresh = await api('GET', `/api/orders/${p.order.id}`, { token: owner.token });
      assert.equal(fresh.status, 200);
      for (const t of fresh.json.tickets) {
        if (t.status === 'void') {
          expectedRefunded += 1300;
        }
      }
    }

    // Traverse EVERY page of the ledger with limit=5 and verify summary + entry sums
    const entries = [];
    const summaries = [];
    let cursor = null;
    while (true) {
      const qs = cursor ? `?limit=5&cursor=${encodeURIComponent(cursor)}` : '?limit=5';
      const page = await api('GET', `/api/orgs/${org.id}/ledger${qs}`, { token: owner.token });
      assert.equal(page.status, 200);
      entries.push(...page.json.items);
      summaries.push(page.json.summary);
      if (page.json.next_cursor === null) break;
      cursor = page.json.next_cursor;
    }

    ledgerStressResult = { expectedGross, expectedRefunded, entries, summaries };
  }
  return ledgerStressResult;
}

test('C-400: gross_cents equals total of every order ever paid, whatever its current status', async () => {
  const { expectedGross, entries, summaries } = await runLedgerStress();
  assert.ok(expectedGross > 0);
  const sumPayEntries = entries.filter((e) => e.type === 'payment').reduce((a, b) => a + b.amount_cents, 0);
  assert.equal(summaries[0].gross_cents, expectedGross);
  assert.equal(sumPayEntries, expectedGross);
});

test('C-401: refunded_cents equals total price of every voided ticket after concurrent refunds', async () => {
  const { expectedRefunded, entries, summaries } = await runLedgerStress();
  assert.ok(expectedRefunded > 0);
  const sumRefEntries = entries.filter((e) => e.type === 'refund').reduce((a, b) => a + b.amount_cents, 0);
  assert.equal(summaries[0].refunded_cents, expectedRefunded);
  assert.equal(sumRefEntries, expectedRefunded);
});

test('C-402: ledger summary and entries remain balanced and identical on every page after concurrent buys and refunds', async () => {
  const { expectedGross, expectedRefunded, summaries } = await runLedgerStress();
  assert.ok(summaries.length >= 2, 'expected multiple ledger pages');
  const expected = {
    gross_cents: expectedGross,
    refunded_cents: expectedRefunded,
    net_cents: expectedGross - expectedRefunded,
  };
  for (const s of summaries) {
    assert.deepEqual(s, expected);
  }
});
