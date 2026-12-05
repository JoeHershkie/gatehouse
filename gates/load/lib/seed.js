// Seeds the dataset SPEC.md measures latency on, through the public API only:
// one org with 100 published events, 10,000 tickets (5,000 bought and paid one unit at a time,
// 5,000 imported by CSV) and 5,000 ledger entries (one payment per paid order).
// A fresh org with throwaway users every run, so no credential is committed and reruns on the same
// stack never depend on earlier data.
import http from 'k6/http';
import {
  API, register, createOrg, rq, must, batch, orderReq, payReq, FUTURE_START, FUTURE_END, uid, SetupError,
} from './api.js';

export const SEED = { events: 100, paidOrders: 5000, importedTickets: 5000, price: 1000, buyers: 5, csvRows: 1000 };
const CHUNK = 100;
const TYPE_NAME = 'General admission';

function inChunks(n, fn) {
  for (let start = 0; start < n; start += CHUNK) fn(start, Math.min(n, start + CHUNK));
}

export function seed() {
  const owner = register('seed-owner');
  const buyers = [];
  for (let i = 0; i < SEED.buyers; i++) buyers.push(register(`seed-buyer${i}`));
  const org = createOrg(owner);

  const events = batch(Array.from({ length: SEED.events }, (_, i) => rq('POST', `/orgs/${org.id}/events`, {
    title: `Seed event ${i} ${uid()}`,
    description: 'Seeded for the latency gate',
    timezone: 'America/Toronto',
    starts_at_local: FUTURE_START,
    ends_at_local: FUTURE_END,
  }, owner.token, { name: 'seed create event' }))).map((r) => must(r, 201, 'seed create event').event);
  const types = batch(events.map((ev) => rq('POST', `/orgs/${org.id}/events/${ev.id}/ticket-types`, {
    name: TYPE_NAME, price_cents: SEED.price, quantity: 1000000, max_per_order: 10,
  }, owner.token, { name: 'seed create ticket type' }))).map((r) => must(r, 201, 'seed create ticket type').ticket_type);
  batch(events.map((ev) => rq('POST', `/orgs/${org.id}/events/${ev.id}/publish`, null, owner.token, { name: 'seed publish' })))
    .forEach((r) => must(r, 200, 'seed publish'));

  const orders = [];
  inChunks(SEED.paidOrders, (from, to) => {
    const wants = [];
    for (let i = from; i < to; i++) wants.push({ b: i % SEED.buyers, e: i % SEED.events });
    const created = batch(wants.map((w) => orderReq(buyers[w.b], events[w.e].id, [{ ticket_type_id: types[w.e].id, quantity: 1 }])))
      .map((r, j) => ({ b: wants[j].b, e: wants[j].e, id: must(r, 201, 'seed order').order.id }));
    batch(created.map((o) => payReq(buyers[o.b], o.id))).forEach((r) => must(r, 200, 'seed pay'));
    orders.push(...created);
  });

  const imports = SEED.importedTickets / SEED.csvRows;
  for (let n = 0; n < imports; n++) {
    const e = n % SEED.events;
    let csv = 'email,name,ticket_type\n';
    for (let i = 0; i < SEED.csvRows; i++) csv += `guest-${n}-${i}-${uid()}@example.com,Guest ${n}-${i},${TYPE_NAME}\n`;
    const res = http.post(`${API}/orgs/${org.id}/events/${events[e].id}/attendees/import`,
      { file: http.file(csv, 'attendees.csv', 'text/csv') },
      { headers: { Authorization: `Bearer ${owner.token}` }, tags: { name: 'seed csv import' }, responseCallback: http.expectedStatuses(200) });
    const body = must(res, 200, 'seed csv import');
    if (body.imported !== SEED.csvRows) throw new SetupError(`seed csv import: imported ${body.imported} of ${SEED.csvRows}: ${res.body.slice(0, 300)}`);
  }

  return {
    owner,
    buyers,
    orgId: org.id,
    events: events.map((ev, i) => ({ id: ev.id, tt: types[i].id })),
    importedEvents: imports,
    orders: orders.filter((_, i) => i % 10 === 0),
  };
}
