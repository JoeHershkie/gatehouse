// Latency gate (SPEC.md "Non-functional requirements"): with 50 concurrent clients, p95 stays under
// 500 ms on each listed route, measured on an org with 100 events, 10,000 tickets and 5,000 ledger
// entries (seeded in setup through the public API, see lib/seed.js). List routes use their default
// limit. Every reply is checked by body, not only by status.
// Routes: public event list and detail, order detail, the org's order list, the attendee list,
// the ledger, and order creation (all clients on one ticket type, the contended case).
import { check } from 'k6';
import { rq, send, json, randInt } from './lib/api.js';
import { seed, SEED } from './lib/seed.js';

const VUS = Number(__ENV.LOAD_VUS || 50);
const DURATION = __ENV.LOAD_DURATION || '45s';
const ROUTES = ['events_list', 'event_detail', 'order_detail', 'org_orders', 'attendees', 'ledger', 'order_create'];

const thresholds = {
  'http_req_duration{phase:load}': ['p(95)<500'],
  'http_req_failed{phase:load}': ['rate==0'],
  'checks{phase:load}': ['rate==1'],
  'iterations{scenario:clients}': [`count>=${VUS * 10}`],
};
for (const r of ROUTES) {
  thresholds[`http_req_duration{route:${r}}`] = ['p(95)<500'];
  thresholds[`checks{route:${r}}`] = ['rate==1'];
}

export const options = {
  batch: 50, batchPerHost: 50,
  setupTimeout: __ENV.SEED_TIMEOUT || '900s',
  scenarios: { clients: { executor: 'constant-vus', vus: VUS, duration: DURATION } },
  thresholds,
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

export function setup() {
  return seed();
}

function pick(a) {
  return a[randInt(0, a.length - 1)];
}

function get(path, token, route) {
  return send(rq('GET', path, null, token, { name: route, tags: { route, phase: 'load' }, expect: [200] }));
}

function ok(res, route, conds) {
  const named = { [`${route} status`]: () => conds.status };
  for (const k of Object.keys(conds)) if (k !== 'status') named[`${route} ${k}`] = () => conds[k];
  if (!check(res, named, { route, phase: 'load' })) console.error(`${route}: ${res.status} ${String(res.body).slice(0, 200)}`);
}

const full = (b) => !!b && Array.isArray(b.items) && b.items.length === 50 && typeof b.next_cursor === 'string';

export default function (d) {
  const route = ROUTES[(__VU + __ITER) % ROUTES.length];
  const ev = pick(d.events);
  if (route === 'events_list') {
    const res = get('/events', null, route);
    const b = json(res);
    ok(res, route, { status: res.status === 200, 'default page of 50': full(b) });
  } else if (route === 'event_detail') {
    const res = get(`/events/${ev.id}`, null, route);
    const b = json(res);
    ok(res, route, { status: res.status === 200, 'event and ticket types': !!b && b.event && b.event.id === ev.id && Array.isArray(b.ticket_types) && b.ticket_types.length === 1 });
  } else if (route === 'order_detail') {
    const o = pick(d.orders);
    const res = get(`/orders/${o.id}`, d.buyers[o.b].token, route);
    const b = json(res);
    ok(res, route, { status: res.status === 200, 'paid order with its ticket': !!b && b.order && b.order.id === o.id && b.order.status === 'paid' && Array.isArray(b.tickets) && b.tickets.length === 1 });
  } else if (route === 'org_orders') {
    const res = get(`/orgs/${d.orgId}/orders`, d.owner.token, route);
    ok(res, route, { status: res.status === 200, 'default page of 50': full(json(res)) });
  } else if (route === 'attendees') {
    // Half the calls hit an event with 1,050 tickets, half one with 50.
    const big = __ITER % 2 === 0;
    const target = big ? d.events[randInt(0, d.importedEvents - 1)] : d.events[randInt(d.importedEvents, d.events.length - 1)];
    const res = get(`/orgs/${d.orgId}/events/${target.id}/attendees`, d.owner.token, route);
    const b = json(res);
    ok(res, route, { status: res.status === 200, 'default page of 50': !!b && Array.isArray(b.items) && b.items.length === 50 && (!big || typeof b.next_cursor === 'string') });
  } else if (route === 'ledger') {
    const res = get(`/orgs/${d.orgId}/ledger`, d.owner.token, route);
    const b = json(res);
    const gross = SEED.paidOrders * SEED.price;
    ok(res, route, { status: res.status === 200, 'default page of 50': full(b), 'summary covers all 5,000 entries': !!b && !!b.summary && b.summary.gross_cents === gross && b.summary.net_cents === gross && b.summary.refunded_cents === 0 });
  } else {
    // Every client buys from the same ticket type, so creation contends on one inventory row:
    // the worst case for p95, and what a grader hammering one event does.
    const hot = d.events[d.events.length - 1];
    const bi = randInt(0, d.buyers.length - 1);
    const res = send(rq('POST', `/events/${hot.id}/orders`, { items: [{ ticket_type_id: hot.tt, quantity: randInt(1, 3) }] }, d.buyers[bi].token, {
      name: route, tags: { route, phase: 'load' }, expect: [201], headers: { 'Idempotency-Key': `lat-${__VU}-${__ITER}-${Date.now()}` },
    }));
    const b = json(res);
    ok(res, route, { status: res.status === 201, 'pending order with a hold': !!b && b.order && b.order.status === 'pending' && typeof b.order.expires_at === 'string' });
  }
}
