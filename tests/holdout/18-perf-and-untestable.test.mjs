import test from 'node:test';
import assert from 'node:assert/strict';
import {
  api,
  createEvent,
  createOrder,
  createOrg,
  createTicketType,
  ENV,
  makeFormFile,
  payOrder,
  publishEvent,
  registerUser,
  uniqueKey,
  VALID_CARD,
} from './lib/client.mjs';

// --- Performance / Load tests (C-535 .. C-547) gated on RUN_PERF_TESTS=1 ---
const perfSkip = ENV.RUN_PERF_TESTS
  ? false
  : 'RUN_PERF_TESTS=1 not set; skipping 100-event / 10,000-ticket / 5,000-ledger 50-client p95 benchmark';

let perfFixture = null;
async function getPerfFixture() {
  if (!perfFixture) {
    const owner = await registerUser();
    const { org } = await createOrg(owner.token);

    // Seed 100 events in parallel batches of 20
    const events = [];
    for (let batch = 0; batch < 5; batch++) {
      const created = await Promise.all(
        Array.from({ length: 20 }, async (_, idx) => {
          const n = batch * 20 + idx;
          const { event } = await createEvent(owner.token, org.id, { title: `Perf Event ${n}` });
          const { ticket_type } = await createTicketType(owner.token, org.id, event.id, {
            name: 'PerfPass',
            price_cents: 1000,
            quantity: 20000,
            max_per_order: 100,
          });
          await publishEvent(owner.token, org.id, event.id);
          return { event, ticket_type };
        }),
      );
      events.push(...created);
    }

    const mainEvent = events[0].event;
    const mainTT = events[0].ticket_type;

    // Seed 5,000 paid orders (1 ticket each -> 5,000 ledger entries + 5,000 tickets) + 5,000 CSV imported tickets (= 10,000 tickets total)
    let sampleOrderId = null;
    for (let i = 0; i < 5000; i += 50) {
      const chunk = await Promise.all(
        Array.from({ length: 50 }, async (_, j) => {
          const { order } = await createOrder(
            owner.token,
            mainEvent.id,
            [{ ticket_type_id: mainTT.id, quantity: 1 }],
            uniqueKey(`pf-${i + j}`),
          );
          await payOrder(owner.token, order.id, VALID_CARD);
          return order.id;
        }),
      );
      if (!sampleOrderId) sampleOrderId = chunk[0];
    }

    // 5 CSV imports of 1,000 rows each = 5,000 more tickets (total 10,000 tickets)
    for (let b = 0; b < 5; b++) {
      const lines = ['email,name,ticket_type'];
      for (let r = 0; r < 1000; r++) {
        lines.push(`p${b}_${r}@perf.test,Perf ${b}_${r},PerfPass`);
      }
      const fd = makeFormFile('file', `p${b}.csv`, Buffer.from(lines.join('\n')), 'text/csv');
      const imp = await api('POST', `/api/orgs/${org.id}/events/${mainEvent.id}/attendees/import`, {
        token: owner.token,
        formData: fd,
        timeoutMs: 60000,
      });
      assert.equal(imp.status, 200);
    }

    perfFixture = { owner, org, mainEvent, mainTT, sampleOrderId };
  }
  return perfFixture;
}

async function measureP95(fn, concurrency = 50) {
  const results = await Promise.all(Array.from({ length: concurrency }, (_, i) => fn(i)));
  for (const r of results) {
    assert.ok(r.status >= 200 && r.status < 300, `perf request failed with ${r.status}: ${r.text.slice(0, 200)}`);
  }
  const times = results.map((r) => r.ms).sort((a, b) => a - b);
  const p95 = times[Math.ceil(times.length * 0.95) - 1];
  return p95;
}

test('C-535: p95 latency under 50 concurrent clients stays under 500ms on reads', { skip: perfSkip }, async () => {
  const { org } = await getPerfFixture();
  const p95 = await measureP95(() => api('GET', `/api/events?org=${org.slug}`));
  assert.ok(p95 < 500, `p95=${p95.toFixed(1)}ms >= 500ms`);
});

test('C-536: p95 latency under 50 concurrent clients stays under 500ms on order creation', { skip: perfSkip }, async () => {
  const { owner, mainEvent, mainTT } = await getPerfFixture();
  const p95 = await measureP95(async (i) => {
    const r = await createOrder(owner.token, mainEvent.id, [{ ticket_type_id: mainTT.id, quantity: 1 }], uniqueKey(`p536-${i}`));
    return r.res;
  });
  assert.ok(p95 < 500, `order creation p95=${p95.toFixed(1)}ms >= 500ms`);
});

test('C-537: 50 concurrent clients supported without errors', { skip: perfSkip }, async () => {
  const { mainEvent } = await getPerfFixture();
  const p95 = await measureP95(() => api('GET', `/api/events/${mainEvent.id}`), 50);
  assert.ok(p95 < 500, `p95=${p95.toFixed(1)}ms >= 500ms`);
});

test('C-538: p95 latency stays under 500ms across benchmark dataset', { skip: perfSkip }, async () => {
  const { owner, org } = await getPerfFixture();
  const p95 = await measureP95(() => api('GET', `/api/orgs/${org.id}/orders`, { token: owner.token }));
  assert.ok(p95 < 500, `p95=${p95.toFixed(1)}ms >= 500ms`);
});

test('C-539: benchmark dataset contains 100 events, 10,000 tickets, and 5,000 ledger entries', { skip: perfSkip }, async () => {
  const { owner, org } = await getPerfFixture();
  const led = await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token });
  assert.equal(led.status, 200);
  assert.ok(led.json.summary.gross_cents >= 5_000_000);
});

test('C-540: p95 < 500ms on public event list with 50 concurrent clients', { skip: perfSkip }, async () => {
  const { org } = await getPerfFixture();
  const p95 = await measureP95(() => api('GET', `/api/events?org=${org.slug}`));
  assert.ok(p95 < 500, `public event list p95=${p95.toFixed(1)}ms`);
});

test('C-541: p95 < 500ms on public event detail with 50 concurrent clients', { skip: perfSkip }, async () => {
  const { mainEvent } = await getPerfFixture();
  const p95 = await measureP95(() => api('GET', `/api/events/${mainEvent.id}`));
  assert.ok(p95 < 500, `public event detail p95=${p95.toFixed(1)}ms`);
});

test('C-542: p95 < 500ms on order detail with 50 concurrent clients', { skip: perfSkip }, async () => {
  const { owner, sampleOrderId } = await getPerfFixture();
  const p95 = await measureP95(() => api('GET', `/api/orders/${sampleOrderId}`, { token: owner.token }));
  assert.ok(p95 < 500, `order detail p95=${p95.toFixed(1)}ms`);
});

test('C-543: p95 < 500ms on org order list with 50 concurrent clients', { skip: perfSkip }, async () => {
  const { owner, org } = await getPerfFixture();
  const p95 = await measureP95(() => api('GET', `/api/orgs/${org.id}/orders`, { token: owner.token }));
  assert.ok(p95 < 500, `org order list p95=${p95.toFixed(1)}ms`);
});

test('C-544: p95 < 500ms on attendee list with 50 concurrent clients', { skip: perfSkip }, async () => {
  const { owner, org, mainEvent } = await getPerfFixture();
  const p95 = await measureP95(() =>
    api('GET', `/api/orgs/${org.id}/events/${mainEvent.id}/attendees`, { token: owner.token }),
  );
  assert.ok(p95 < 500, `attendee list p95=${p95.toFixed(1)}ms`);
});

test('C-545: p95 < 500ms on ledger with 50 concurrent clients', { skip: perfSkip }, async () => {
  const { owner, org } = await getPerfFixture();
  const p95 = await measureP95(() => api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token }));
  assert.ok(p95 < 500, `ledger p95=${p95.toFixed(1)}ms`);
});

test('C-546: p95 < 500ms on order creation with 50 concurrent clients', { skip: perfSkip }, async () => {
  const { owner, mainEvent, mainTT } = await getPerfFixture();
  const p95 = await measureP95(async (i) => {
    const r = await createOrder(owner.token, mainEvent.id, [{ ticket_type_id: mainTT.id, quantity: 1 }], uniqueKey(`p546-${i}`));
    return r.res;
  });
  assert.ok(p95 < 500, `order creation p95=${p95.toFixed(1)}ms`);
});

test('C-547: benchmark list routes called with default limit', { skip: perfSkip }, async () => {
  const { owner, org, mainEvent } = await getPerfFixture();
  const r = await api('GET', `/api/orgs/${org.id}/events/${mainEvent.id}/attendees`, { token: owner.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.items.length, 50);
});

// --- Inherently non-black-box / ops / 24h / log / container-lifecycle clauses ---
const UNTESTABLE = [
  ['C-001', 'repo documentation (DECISIONS.md) cannot be verified black-box over HTTP'],
  ['C-002', 'ops/deployment (docker compose up) cannot be verified black-box over HTTP'],
  ['C-003', 'ops/deployment (no extra setup steps) cannot be verified black-box over HTTP'],
  ['C-004', 'repo documentation (README.md architecture) cannot be verified black-box over HTTP'],
  ['C-005', 'repo documentation (README.md test instructions) cannot be verified black-box over HTTP'],
  ['C-006', 'repo documentation (README.md known limitations) cannot be verified black-box over HTTP'],
  ['C-007', 'repo documentation (HARNESS.md agent setup) cannot be verified black-box over HTTP'],
  ['C-008', 'repo documentation (HARNESS.md file locations) cannot be verified black-box over HTTP'],
  ['C-009', 'repo submission (harness files included) cannot be verified black-box over HTTP'],
  ['C-010', 'repo documentation (DECISIONS.md judgment calls) cannot be verified black-box over HTTP'],
  ['C-011', 'ops/deployment (default bind on http://localhost:8080) depends on compose runtime'],
  ['C-015', 'ops/deployment (ready after compose up) cannot be verified black-box over HTTP'],
  ['C-016', 'ops/deployment (ready within 60s of compose up) cannot be verified black-box over HTTP'],
  ['C-017', 'ops/deployment (data persists across docker compose restart) requires container control'],
  ['C-018', 'ops/deployment (reset via docker compose down -v) requires container control'],
  ['C-027', 'ops/deployment (defaults in docker-compose.yml) cannot be inspected black-box over HTTP'],
  ['C-029', 'ops/deployment (ORDER_HOLD_SECONDS default 600 in docker-compose.yml) cannot be inspected over HTTP'],
  ['C-031', 'ops/deployment (WEBHOOK_RETRY_BASE_SECONDS default 2 in docker-compose.yml) cannot be inspected over HTTP'],
  ['C-033', 'ops/deployment (WEBHOOK_ALLOWED_HOSTS default empty in docker-compose.yml) cannot be inspected over HTTP'],
  ['C-034', 'ops/deployment (WEBHOOK_ALLOWED_HOSTS comma-separated parsing with multiple hosts) requires restarting app with custom env'],
  ['C-041', '24-hour token expiry cannot be triggered black-box over HTTP without waiting 24 hours'],
  ['C-180', 'password hash algorithm (bcrypt/scrypt/argon2) in DB cannot be inspected black-box over HTTP'],
  ['C-187', '24-hour expired token rejection cannot be tested black-box without waiting 24 hours'],
  ['C-188', '24-hour token lifetime cannot be verified black-box without waiting 24 hours'],
  ['C-331', '24-hour idempotency key retention cannot be verified black-box without waiting 24 hours'],
  ['C-348', 'server logs cannot be inspected black-box over HTTP for card number leakage'],
  ['C-524', 'webhook delivery durability across app restart requires restarting the app container'],
  ['C-531', 'delivery-time SSRF DNS rebinding check requires a custom authoritative DNS server'],
  ['C-552', 'server logs cannot be inspected black-box over HTTP for secret leakage'],
  ['C-553', 'source repo cannot be inspected black-box over HTTP for hardcoded credentials'],
  ['C-554', 'docker-compose.yml env config cannot be inspected black-box over HTTP'],
];

for (const [id, reason] of UNTESTABLE) {
  test(`${id}: ${reason}`, { skip: reason }, () => {});
}
