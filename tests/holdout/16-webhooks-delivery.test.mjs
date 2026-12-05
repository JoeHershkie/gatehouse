import test from 'node:test';
import assert from 'node:assert/strict';
import {
  api,
  assertIsoUtcZ,
  CAN_RUN_WEBHOOK_DELIVERY,
  createOrder,
  ENV,
  payOrder,
  registerUser,
  setupPublishedEvent,
  sleep,
  uniqueKey,
  VALID_CARD,
} from './lib/client.mjs';
import { startWebhookReceiver, verifyWebhookSignature } from './lib/webhook-receiver.mjs';

const skipReason = CAN_RUN_WEBHOOK_DELIVERY
  ? false
  : 'WEBHOOK_RECEIVER_HOST is not set; skipping live webhook delivery tests';

const skipAllFiveRetries =
  skipReason ||
  (ENV.WEBHOOK_RETRY_BASE_SECONDS > 2
    ? `WEBHOOK_RETRY_BASE_SECONDS=${ENV.WEBHOOK_RETRY_BASE_SECONDS} > 2; skipping 5-attempt full backoff test`
    : false);

async function withReceiver(fn) {
  const rx = await startWebhookReceiver();
  try {
    return await fn(rx);
  } finally {
    await rx.close();
  }
}

async function registerHook(ownerToken, orgId, url, events) {
  const r = await api('POST', `/api/orgs/${orgId}/webhooks`, {
    token: ownerToken,
    body: { url, events },
  });
  assert.equal(r.status, 201, `registerHook failed (${r.status}): ${r.text}`);
  return { webhook: r.json.webhook, secret: r.json.secret };
}

test('C-498: order.paid webhook fires on payment (and on free order)', { skip: skipReason }, async () => {
  await withReceiver(async (rx) => {
    const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 10 } });
    const { secret } = await registerHook(owner.token, org.id, rx.url('/paid'), ['order.paid']);
    const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
    await payOrder(owner.token, order.id, VALID_CARD);

    const hits = await rx.waitFor((r) => r.path === '/paid' && r.json?.type === 'order.paid', 10000);
    assert.equal(hits.length, 1);
    assert.equal(verifyWebhookSignature(hits[0], secret).ok, true);
  });
});

test('C-499: order.refunded webhook fires on refund', { skip: skipReason }, async () => {
  await withReceiver(async (rx) => {
    const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 10 } });
    await registerHook(owner.token, org.id, rx.url('/ref'), ['order.refunded']);
    const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
    const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
    await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
      token: owner.token,
      headers: { 'Idempotency-Key': uniqueKey('whrf') },
      body: { ticket_ids: [tickets[0].id] },
    });
    const hits = await rx.waitFor((r) => r.path === '/ref' && r.json?.type === 'order.refunded', 10000);
    assert.equal(hits.length, 1);
  });
});

test('C-391: issuing a refund fires order.refunded webhook', { skip: skipReason }, async () => {
  await withReceiver(async (rx) => {
    const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1500, quantity: 5 } });
    await registerHook(owner.token, org.id, rx.url('/c391'), ['order.refunded']);
    const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
    const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
    const rf = await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
      token: owner.token,
      headers: { 'Idempotency-Key': uniqueKey('c391') },
      body: { ticket_ids: [tickets[0].id] },
    });
    assert.equal(rf.status, 201);
    const hits = await rx.waitFor((r) => r.path === '/c391' && r.json?.type === 'order.refunded', 10000);
    assert.equal(hits.length, 1);
    assert.equal(hits[0].json.data.order.id, order.id);
  });
});

test('C-500: ticket.checked_in webhook fires on check-in', { skip: skipReason }, async () => {
  await withReceiver(async (rx) => {
    const { owner, org, event, ticket_type } = await setupPublishedEvent();
    await registerHook(owner.token, org.id, rx.url('/ci'), ['ticket.checked_in']);
    const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
    const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/check-in`, {
      token: owner.token,
      body: { code: tickets[0].code },
    });
    const hits = await rx.waitFor((r) => r.path === '/ci' && r.json?.type === 'ticket.checked_in', 10000);
    assert.equal(hits.length, 1);
    assert.ok(!hits[0].rawBody.includes(tickets[0].code), 'ticket.checked_in webhook must NEVER include ticket code');
  });
});

test('C-501: waitlist.promoted webhook fires when a waitlister is promoted', { skip: skipReason }, async () => {
  await withReceiver(async (rx) => {
    const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 1, price_cents: 1000 } });
    await registerHook(owner.token, org.id, rx.url('/wl'), ['waitlist.promoted']);
    const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
    const w = await registerUser();
    await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: w.token });
    await api('POST', `/api/orders/${order.id}/cancel`, { token: owner.token });
    const hits = await rx.waitFor((r) => r.path === '/wl' && r.json?.type === 'waitlist.promoted', 10000);
    assert.equal(hits.length, 1);
  });
});

test('C-418: waitlist promotion fires waitlist.promoted webhook', { skip: skipReason }, async () => {
  await withReceiver(async (rx) => {
    const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 1, price_cents: 1000 } });
    await registerHook(owner.token, org.id, rx.url('/c418'), ['waitlist.promoted']);
    const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
    const w = await registerUser();
    await api('POST', `/api/events/${event.id}/ticket-types/${ticket_type.id}/waitlist`, { token: w.token });
    await api('POST', `/api/orders/${order.id}/cancel`, { token: owner.token });
    const hits = await rx.waitFor((r) => r.path === '/c418' && r.json?.type === 'waitlist.promoted', 10000);
    assert.equal(hits.length, 1);
    assert.equal(hits[0].json.type, 'waitlist.promoted');
  });
});

test('C-502: event.cancelled webhook fires when an event is cancelled', { skip: skipReason }, async () => {
  await withReceiver(async (rx) => {
    const { owner, org, event } = await setupPublishedEvent();
    await registerHook(owner.token, org.id, rx.url('/ec'), ['event.cancelled']);
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
    const hits = await rx.waitFor((r) => r.path === '/ec' && r.json?.type === 'event.cancelled', 10000);
    assert.equal(hits.length, 1);
  });
});

test('C-279: cancelling an event fires order.refunded webhook per affected paid order', { skip: skipReason }, async () => {
  await withReceiver(async (rx) => {
    const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 10, price_cents: 1000 } });
    await registerHook(owner.token, org.id, rx.url('/canref'), ['order.refunded', 'event.cancelled']);
    const { order: o1 } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
    await payOrder(owner.token, o1.id, VALID_CARD);
    const { order: o2 } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
    await payOrder(owner.token, o2.id, VALID_CARD);

    await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
    const refHits = await rx.waitForCount((r) => r.path === '/canref' && r.json?.type === 'order.refunded', 2, 10000);
    assert.equal(refHits.length, 2);
  });
});

test('C-282: cancelling an event fires event.cancelled webhook with event data', { skip: skipReason }, async () => {
  await withReceiver(async (rx) => {
    const { owner, org, event } = await setupPublishedEvent();
    await registerHook(owner.token, org.id, rx.url('/c282'), ['event.cancelled']);
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
    const hits = await rx.waitFor((r) => r.path === '/c282' && r.json?.type === 'event.cancelled', 10000);
    assert.equal(hits.length, 1);
    assert.equal(hits[0].json.data.event.id, event.id);
    assert.equal(hits[0].json.data.event.status, 'cancelled');
  });
});

test('C-503: webhook is delivered via HTTP POST', { skip: skipReason }, async () => {
  await withReceiver(async (rx) => {
    const { owner, org, event } = await setupPublishedEvent();
    await registerHook(owner.token, org.id, rx.url('/post'), ['event.cancelled']);
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
    const hits = await rx.waitFor((r) => r.path === '/post', 10000);
    assert.equal(hits.length, 1);
    assert.equal(hits[0].method, 'POST');
  });
});

test('C-504: webhook JSON body has id, type, created_at (UTC ISO Z), and data', { skip: skipReason }, async () => {
  await withReceiver(async (rx) => {
    const { owner, org, event } = await setupPublishedEvent();
    await registerHook(owner.token, org.id, rx.url('/env'), ['event.cancelled']);
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
    const hits = await rx.waitFor((r) => r.path === '/env', 10000);
    assert.equal(hits.length, 1);
    const b = hits[0].json;
    assert.equal(typeof b.id, 'string');
    assert.ok(b.id.length > 0);
    assert.equal(b.type, 'event.cancelled');
    assertIsoUtcZ(b.created_at, 'webhook.created_at');
    assert.ok(b.data && typeof b.data === 'object');
  });
});

test('C-505: webhook event id is unique per distinct triggering event', { skip: skipReason }, async () => {
  await withReceiver(async (rx) => {
    const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { quantity: 10, price_cents: 1000 } });
    await registerHook(owner.token, org.id, rx.url('/uniq'), ['order.paid']);
    const { order: o1 } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
    await payOrder(owner.token, o1.id, VALID_CARD);
    const { order: o2 } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
    await payOrder(owner.token, o2.id, VALID_CARD);
    const hits = await rx.waitForCount((r) => r.path === '/uniq', 2, 10000);
    assert.equal(hits.length, 2);
    assert.notEqual(hits[0].json.id, hits[1].json.id);
  });
});

test('C-507: webhook data holds resource objects matching API shapes', { skip: skipReason }, async () => {
  await withReceiver(async (rx) => {
    const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1200, quantity: 5 } });
    await registerHook(owner.token, org.id, rx.url('/data'), ['order.paid']);
    const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
    await payOrder(owner.token, order.id, VALID_CARD);
    const hits = await rx.waitFor((r) => r.path === '/data', 10000);
    assert.equal(hits.length, 1);
    const ordData = hits[0].json.data.order;
    assert.ok(ordData);
    assert.equal(ordData.id, order.id);
    assert.equal(ordData.total_cents, 2400);
    assert.equal(ordData.status, 'paid');
  });
});

test('C-508: ticket codes are NEVER sent in any webhook payload', { skip: skipReason }, async () => {
  await withReceiver(async (rx) => {
    const { owner, org, event, ticket_type } = await setupPublishedEvent({ ticketType: { price_cents: 1000, quantity: 5 } });
    await registerHook(owner.token, org.id, rx.url('/nocode'), [
      'order.paid',
      'ticket.checked_in',
      'order.refunded',
      'event.cancelled',
    ]);
    const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 2 }]);
    const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/check-in`, {
      token: owner.token,
      body: { code: tickets[0].code },
    });
    await api('POST', `/api/orgs/${org.id}/orders/${order.id}/refunds`, {
      token: owner.token,
      headers: { 'Idempotency-Key': uniqueKey('nc') },
      body: { ticket_ids: [tickets[1].id] },
    });
    const hits = await rx.waitForCount((r) => r.path === '/nocode', 3, 10000);
    assert.ok(hits.length >= 3);
    for (const h of hits) {
      for (const t of tickets) {
        assert.ok(!h.rawBody.includes(t.code), `Webhook ${h.json.type} leaked ticket code!`);
      }
      if (h.json?.data?.ticket) {
        assert.equal('code' in h.json.data.ticket, false, 'ticket object in webhook must not have code property');
      }
    }
  });
});

test('C-509: webhook includes X-Gatehouse-Timestamp header in Unix seconds', { skip: skipReason }, async () => {
  await withReceiver(async (rx) => {
    const { owner, org, event } = await setupPublishedEvent();
    await registerHook(owner.token, org.id, rx.url('/ts'), ['event.cancelled']);
    const nowSec = Math.floor(Date.now() / 1000);
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
    const hits = await rx.waitFor((r) => r.path === '/ts', 10000);
    assert.equal(hits.length, 1);
    const ts = hits[0].headers['x-gatehouse-timestamp'];
    assert.match(String(ts), /^\d{10}$/, `Expected Unix seconds timestamp, got: ${ts}`);
    assert.ok(Math.abs(Number(ts) - nowSec) <= 30, `Timestamp skew too large: ${ts} vs ${nowSec}`);
  });
});

test('C-510: webhook includes X-Gatehouse-Signature in sha256=<64-hex> format', { skip: skipReason }, async () => {
  await withReceiver(async (rx) => {
    const { owner, org, event } = await setupPublishedEvent();
    await registerHook(owner.token, org.id, rx.url('/sigfmt'), ['event.cancelled']);
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
    const hits = await rx.waitFor((r) => r.path === '/sigfmt', 10000);
    assert.equal(hits.length, 1);
    assert.match(String(hits[0].headers['x-gatehouse-signature']), /^sha256=[0-9a-f]{64}$/);
  });
});

test('C-511: X-Gatehouse-Signature matches HMAC-SHA256(secret, timestamp + "." + raw_body)', { skip: skipReason }, async () => {
  await withReceiver(async (rx) => {
    const { owner, org, event } = await setupPublishedEvent();
    const { secret } = await registerHook(owner.token, org.id, rx.url('/hmac'), ['event.cancelled']);
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
    const hits = await rx.waitFor((r) => r.path === '/hmac', 10000);
    assert.equal(hits.length, 1);
    const v = verifyWebhookSignature(hits[0], secret);
    assert.equal(v.ok, true, `HMAC mismatch: expected ${v.expected}, got ${v.actual}`);
  });
});

test('C-512: webhook delivery is asynchronous (slow/failing receiver does not block API)', { skip: skipReason }, async () => {
  await withReceiver(async (rx) => {
    rx.on('/slow', (_rec, _req, res) => {
      setTimeout(() => {
        try {
          res.statusCode = 200;
          res.end('ok');
        } catch {}
      }, 4000);
    });
    const { owner, org, event } = await setupPublishedEvent();
    await registerHook(owner.token, org.id, rx.url('/slow'), ['event.cancelled']);
    const r = await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
    assert.equal(r.status, 200);
    assert.ok(r.ms < 2500, `API call took ${r.ms.toFixed(0)}ms; webhook delivery appears synchronous`);
  });
});

test('C-513: slow webhook receiver never slows the triggering API request', { skip: skipReason }, async () => {
  await withReceiver(async (rx) => {
    rx.on('/hang-fast-api', () => {
      // Never reply -> forces webhook timeout
    });
    const { owner, org, event, ticket_type } = await setupPublishedEvent();
    await registerHook(owner.token, org.id, rx.url('/hang-fast-api'), ['order.paid']);
    const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
    const pay = await payOrder(owner.token, order.id, VALID_CARD);
    assert.equal(pay.res.status, 200);
    assert.ok(pay.res.ms < 2500, `payOrder took ${pay.res.ms.toFixed(0)}ms with hanging webhook`);
  });
});

test('C-514: failing webhook receiver never fails the triggering API request', { skip: skipReason }, async () => {
  await withReceiver(async (rx) => {
    rx.on('/always500', (_rec, _req, res) => {
      res.statusCode = 500;
      res.end('boom');
    });
    const { owner, org, event, ticket_type } = await setupPublishedEvent();
    await registerHook(owner.token, org.id, rx.url('/always500'), ['order.paid']);
    const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
    const pay = await payOrder(owner.token, order.id, VALID_CARD);
    assert.equal(pay.res.status, 200);
  });
});

// Retry, backoff, same id on retry, deliveries endpoint (C-030, C-493, C-494, C-496, C-506, C-515, C-520)
test('C-515: non-2xx webhook response counts as failure and triggers retries with same event id and backoff', { skip: skipReason }, async () => {
  await withReceiver(async (rx) => {
    let count = 0;
    rx.on('/retry3', (_rec, _req, res) => {
      count += 1;
      res.statusCode = count < 3 ? 500 : 200;
      res.end(count < 3 ? 'fail' : 'ok');
    });
    const { owner, org, event } = await setupPublishedEvent();
    const { webhook } = await registerHook(owner.token, org.id, rx.url('/retry3'), ['event.cancelled']);
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });

    const baseMs = ENV.WEBHOOK_RETRY_BASE_SECONDS * 1000;
    const waitBudget = Math.max(12000, baseMs * 5 + 6000);
    const hits = await rx.waitForCount((r) => r.path === '/retry3', 3, waitBudget);
    assert.equal(hits.length, 3, `Expected 3 attempts (500, 500, 200), got ${hits.length}`);
    // All 3 retries carry the same id
    assert.equal(hits[1].json.id, hits[0].json.id);
    assert.equal(hits[2].json.id, hits[0].json.id);

    // Check deliveries list records attempts with status_code and created_at
    const deliv = await api('GET', `/api/orgs/${org.id}/webhooks/${webhook.id}/deliveries`, { token: owner.token });
    assert.equal(deliv.status, 200);
    assert.equal(deliv.json.items.length, 3);
    assert.deepEqual(deliv.json.items.map((d) => d.status_code), [500, 500, 200]);
    for (const d of deliv.json.items) {
      assertIsoUtcZ(d.created_at, 'delivery.created_at');
    }
  });
});

test('C-506: retried webhook deliveries reuse the exact same payload id', { skip: skipReason }, async () => {
  await withReceiver(async (rx) => {
    let n = 0;
    rx.on('/sameid', (_rec, _req, res) => {
      n += 1;
      res.statusCode = n === 1 ? 503 : 200;
      res.end();
    });
    const { owner, org, event } = await setupPublishedEvent();
    await registerHook(owner.token, org.id, rx.url('/sameid'), ['event.cancelled']);
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
    const hits = await rx.waitForCount((r) => r.path === '/sameid', 2, Math.max(10000, ENV.WEBHOOK_RETRY_BASE_SECONDS * 3000 + 5000));
    assert.equal(hits.length, 2);
    assert.equal(hits[0].json.id, hits[1].json.id);
  });
});

test('C-030: retry spacing honours WEBHOOK_RETRY_BASE_SECONDS', { skip: skipReason }, async () => {
  await withReceiver(async (rx) => {
    let n = 0;
    rx.on('/base', (_rec, _req, res) => {
      n += 1;
      res.statusCode = n < 3 ? 500 : 200;
      res.end();
    });
    const { owner, org, event } = await setupPublishedEvent();
    await registerHook(owner.token, org.id, rx.url('/base'), ['event.cancelled']);
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
    const baseMs = ENV.WEBHOOK_RETRY_BASE_SECONDS * 1000;
    const hits = await rx.waitForCount((r) => r.path === '/base', 3, Math.max(12000, baseMs * 5 + 6000));
    assert.equal(hits.length, 3);
    const gap1 = hits[1].receivedAt - hits[0].receivedAt;
    const gap2 = hits[2].receivedAt - hits[1].receivedAt;
    assert.ok(gap1 >= baseMs * 0.6, `gap1 (${gap1}ms) too short for base=${baseMs}ms`);
    assert.ok(gap2 >= baseMs * 1.4, `gap2 (${gap2}ms) too short for 2*base=${2 * baseMs}ms`);
  });
});

test('C-520: retry backoff follows exponential schedule base * 2^(attempt - 1)', { skip: skipReason }, async () => {
  await withReceiver(async (rx) => {
    let n = 0;
    rx.on('/exp', (_rec, _req, res) => {
      n += 1;
      res.statusCode = n < 3 ? 502 : 200;
      res.end();
    });
    const { owner, org, event } = await setupPublishedEvent();
    await registerHook(owner.token, org.id, rx.url('/exp'), ['event.cancelled']);
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
    const baseMs = ENV.WEBHOOK_RETRY_BASE_SECONDS * 1000;
    const hits = await rx.waitForCount((r) => r.path === '/exp', 3, Math.max(12000, baseMs * 5 + 6000));
    assert.equal(hits.length, 3);
    const gap1 = hits[1].receivedAt - hits[0].receivedAt;
    const gap2 = hits[2].receivedAt - hits[1].receivedAt;
    assert.ok(gap2 > gap1 * 1.2, `Expected exponential backoff gap2 (${gap2}ms) > gap1 (${gap1}ms)`);
  });
});

test('C-519: webhook retries at most 5 attempts in total and then stops', { skip: skipAllFiveRetries }, async () => {
  await withReceiver(async (rx) => {
    rx.on('/fail5', (_rec, _req, res) => {
      res.statusCode = 500;
      res.end('fail');
    });
    const { owner, org, event } = await setupPublishedEvent();
    const { webhook } = await registerHook(owner.token, org.id, rx.url('/fail5'), ['event.cancelled']);
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });

    const baseMs = ENV.WEBHOOK_RETRY_BASE_SECONDS * 1000;
    // 5 attempts => waits 1+2+4+8 = 15 * baseMs
    const hits = await rx.waitForCount((r) => r.path === '/fail5', 5, baseMs * 15 + 10000);
    assert.equal(hits.length, 5);
    // Wait an extra 2*base + 1s to confirm NO 6th attempt happens
    await sleep(baseMs * 2 + 1500);
    assert.equal(rx.forPath('/fail5').length, 5, 'must not exceed 5 total attempts');
    const deliv = await api('GET', `/api/orgs/${org.id}/webhooks/${webhook.id}/deliveries`, { token: owner.token });
    assert.equal(deliv.json.items.length, 5);
  });
});

test('C-516: HTTP 3xx redirect counts as a webhook delivery failure', { skip: skipReason }, async () => {
  await withReceiver(async (rx) => {
    let n = 0;
    rx.on('/redir', (_rec, _req, res) => {
      n += 1;
      if (n === 1) {
        res.statusCode = 302;
        res.setHeader('Location', rx.url('/redir-target'));
        res.end();
      } else {
        res.statusCode = 200;
        res.end('ok');
      }
    });
    const { owner, org, event } = await setupPublishedEvent();
    const { webhook } = await registerHook(owner.token, org.id, rx.url('/redir'), ['event.cancelled']);
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
    const hits = await rx.waitForCount((r) => r.path === '/redir', 2, Math.max(10000, ENV.WEBHOOK_RETRY_BASE_SECONDS * 3000 + 5000));
    assert.equal(hits.length, 2, 'redirect must be treated as failure and retried');
    const deliv = await api('GET', `/api/orgs/${org.id}/webhooks/${webhook.id}/deliveries`, { token: owner.token });
    assert.equal(deliv.json.items[0].status_code, 302);
  });
});

test('C-518: webhook delivery NEVER follows HTTP redirects', { skip: skipReason }, async () => {
  await withReceiver(async (rx) => {
    let n = 0;
    rx.on('/nofollow', (_rec, _req, res) => {
      n += 1;
      if (n === 1) {
        res.statusCode = 302;
        res.setHeader('Location', rx.url('/secret-target'));
        res.end();
      } else {
        res.statusCode = 200;
        res.end('ok');
      }
    });
    const { owner, org, event } = await setupPublishedEvent();
    await registerHook(owner.token, org.id, rx.url('/nofollow'), ['event.cancelled']);
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
    await rx.waitForCount((r) => r.path === '/nofollow', 2, Math.max(10000, ENV.WEBHOOK_RETRY_BASE_SECONDS * 3000 + 5000));
    assert.equal(rx.forPath('/secret-target').length, 0, 'webhook client followed a 302 redirect!');
  });
});

test('C-517: webhook delivery times out after 5 seconds and treats timeout as failure', { skip: skipReason }, async () => {
  await withReceiver(async (rx) => {
    let n = 0;
    rx.on('/timeout5', (_rec, _req, res) => {
      n += 1;
      if (n === 1) {
        // Hold without replying for 10s so 5s client timeout fires
        setTimeout(() => {
          try {
            res.statusCode = 200;
            res.end('too late');
          } catch {}
        }, 10000);
      } else {
        res.statusCode = 200;
        res.end('ok');
      }
    });
    const { owner, org, event } = await setupPublishedEvent();
    const { webhook } = await registerHook(owner.token, org.id, rx.url('/timeout5'), ['event.cancelled']);
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
    const waitBudget = 5000 + ENV.WEBHOOK_RETRY_BASE_SECONDS * 1000 + 8000;
    const hits = await rx.waitForCount((r) => r.path === '/timeout5', 2, waitBudget);
    assert.equal(hits.length, 2, 'timed-out delivery should retry');
    const deliv = await api('GET', `/api/orgs/${org.id}/webhooks/${webhook.id}/deliveries`, { token: owner.token });
    assert.equal(deliv.json.items[0].status_code, null);
  });
});

test('C-493: GET deliveries returns 200 paginated list of attempts', { skip: skipReason }, async () => {
  await withReceiver(async (rx) => {
    const { owner, org, event } = await setupPublishedEvent();
    const { webhook } = await registerHook(owner.token, org.id, rx.url('/d493'), ['event.cancelled']);
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
    await rx.waitFor((r) => r.path === '/d493', 10000);
    await sleep(300);
    const deliv = await api('GET', `/api/orgs/${org.id}/webhooks/${webhook.id}/deliveries`, { token: owner.token });
    assert.equal(deliv.status, 200);
    assert.ok(Array.isArray(deliv.json.items));
    assert.equal(deliv.json.items.length, 1);
    assert.equal(deliv.json.next_cursor, null);
  });
});

test('C-494: delivery attempts include HTTP status_code', { skip: skipReason }, async () => {
  await withReceiver(async (rx) => {
    const { owner, org, event } = await setupPublishedEvent();
    const { webhook } = await registerHook(owner.token, org.id, rx.url('/d494'), ['event.cancelled']);
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
    await rx.waitFor((r) => r.path === '/d494', 10000);
    await sleep(300);
    const deliv = await api('GET', `/api/orgs/${org.id}/webhooks/${webhook.id}/deliveries`, { token: owner.token });
    assert.equal(deliv.json.items[0].status_code, 200);
  });
});

test('C-495: delivery attempt has status_code null when receiver gave no response', { skip: skipReason }, async () => {
  await withReceiver(async (rx) => {
    rx.on('/drop', (_rec, req) => {
      req.socket.destroy();
    });
    const { owner, org, event } = await setupPublishedEvent();
    const { webhook } = await registerHook(owner.token, org.id, rx.url('/drop'), ['event.cancelled']);
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
    await rx.waitFor((r) => r.path === '/drop', 10000);
    await sleep(500);
    const deliv = await api('GET', `/api/orgs/${org.id}/webhooks/${webhook.id}/deliveries`, { token: owner.token });
    assert.ok(deliv.json.items.length >= 1);
    assert.equal(deliv.json.items[0].status_code, null);
  });
});

test('C-496: delivery attempts include created_at UTC ISO Z timestamp', { skip: skipReason }, async () => {
  await withReceiver(async (rx) => {
    const { owner, org, event } = await setupPublishedEvent();
    const { webhook } = await registerHook(owner.token, org.id, rx.url('/d496'), ['event.cancelled']);
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
    await rx.waitFor((r) => r.path === '/d496', 10000);
    await sleep(300);
    const deliv = await api('GET', `/api/orgs/${org.id}/webhooks/${webhook.id}/deliveries`, { token: owner.token });
    assertIsoUtcZ(deliv.json.items[0].created_at, 'delivery.created_at');
  });
});

test('C-521: triggering action produces exactly one logical delivery per subscribed webhook', { skip: skipReason }, async () => {
  await withReceiver(async (rx) => {
    const { owner, org, event } = await setupPublishedEvent();
    await registerHook(owner.token, org.id, rx.url('/oneA'), ['event.cancelled']);
    await registerHook(owner.token, org.id, rx.url('/oneB'), ['event.cancelled']);
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
    await rx.waitFor((r) => r.path === '/oneA', 10000);
    await rx.waitFor((r) => r.path === '/oneB', 10000);
    await sleep(800);
    assert.equal(rx.forPath('/oneA').length, 1);
    assert.equal(rx.forPath('/oneB').length, 1);
  });
});

test('C-522: unsubscribed webhooks do not receive events they did not subscribe to', { skip: skipReason }, async () => {
  await withReceiver(async (rx) => {
    const { owner, org, event, ticket_type } = await setupPublishedEvent();
    await registerHook(owner.token, org.id, rx.url('/only-paid'), ['order.paid']);
    await registerHook(owner.token, org.id, rx.url('/only-ci'), ['ticket.checked_in']);
    const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
    const { tickets } = await payOrder(owner.token, order.id, VALID_CARD);
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/check-in`, {
      token: owner.token,
      body: { code: tickets[0].code },
    });
    await rx.waitFor((r) => r.path === '/only-paid', 10000);
    await rx.waitFor((r) => r.path === '/only-ci', 10000);
    await sleep(600);
    assert.equal(rx.forPath('/only-paid').length, 1);
    assert.equal(rx.forPath('/only-paid')[0].json.type, 'order.paid');
    assert.equal(rx.forPath('/only-ci').length, 1);
    assert.equal(rx.forPath('/only-ci')[0].json.type, 'ticket.checked_in');
  });
});

test('C-523: concurrent duplicate pay/check-in requests produce exactly one webhook delivery', { skip: skipReason }, async () => {
  await withReceiver(async (rx) => {
    const { owner, org, event, ticket_type } = await setupPublishedEvent();
    await registerHook(owner.token, org.id, rx.url('/conc'), ['order.paid', 'ticket.checked_in']);
    const { order } = await createOrder(owner.token, event.id, [{ ticket_type_id: ticket_type.id, quantity: 1 }]);
    const payResults = await Promise.all(
      Array.from({ length: 20 }, () => payOrder(owner.token, order.id, VALID_CARD)),
    );
    const paidWinner = payResults.find((r) => r.res.status === 200);
    assert.ok(paidWinner);

    await Promise.all(
      Array.from({ length: 20 }, () =>
        api('POST', `/api/orgs/${org.id}/events/${event.id}/check-in`, {
          token: owner.token,
          body: { code: paidWinner.tickets[0].code },
        }),
      ),
    );

    await rx.waitFor((r) => r.path === '/conc' && r.json?.type === 'ticket.checked_in', 10000);
    await sleep(1000);
    const paidHits = rx.received.filter((r) => r.path === '/conc' && r.json?.type === 'order.paid');
    const ciHits = rx.received.filter((r) => r.path === '/conc' && r.json?.type === 'ticket.checked_in');
    assert.equal(paidHits.length, 1, `Expected exactly 1 order.paid delivery, got ${paidHits.length}`);
    assert.equal(ciHits.length, 1, `Expected exactly 1 ticket.checked_in delivery, got ${ciHits.length}`);
  });
});
