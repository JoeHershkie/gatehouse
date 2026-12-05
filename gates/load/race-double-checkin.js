// Race gate: two scanners, one code, exactly one 200.
// Each round buys two tickets, then an owner and a staff member submit each code many times at once.
// Invariants: exactly one 200 per code, every other reply 409 already_checked_in, the ticket ends
// checked_in with a checked_in_at, and the attendee list shows both tickets checked in once.
import {
  raceThresholds, round, invariants, noServerErrors, register, createOrg, addMember, publishedEvent,
  orderReq, payReq, rq, send, must, batch, json, errorCode, listAll, shuffle, SetupError,
} from './lib/api.js';

const SCANS = 12;
const ROUNDS = 12;

export const options = {
  batch: SCANS * 2, batchPerHost: SCANS * 2,
  setupTimeout: '120s',
  scenarios: { rounds: { executor: 'shared-iterations', vus: 3, iterations: ROUNDS, maxDuration: '180s' } },
  thresholds: raceThresholds(ROUNDS),
};

export function setup() {
  return { owner: register('door-owner'), staff: register('door-staff'), buyer: register('door-buyer') };
}

export default function (ctx) {
  round('double-checkin', () => {
    const { owner, staff, buyer } = ctx;
    const org = createOrg(owner);
    addMember(owner, org.id, staff, 'staff');
    const { event, types } = publishedEvent(owner, org.id, [{ price_cents: 2000, quantity: 20, max_per_order: 10 }]);
    const order = must(send(orderReq(buyer, event.id, [{ ticket_type_id: types[0].id, quantity: 2 }])), 201, 'create order').order;
    const tickets = must(send(payReq(buyer, order.id)), 200, 'pay').tickets || [];
    if (tickets.length !== 2 || tickets.some((t) => !t.code)) throw new SetupError(`pay returned ${tickets.length} tickets, codes ${tickets.map((t) => !!t.code)}`);

    const scans = [];
    for (const t of tickets) {
      for (let i = 0; i < SCANS; i++) {
        const scanner = i % 2 ? staff : owner;
        scans.push({ ticket: t.id, r: rq('POST', `/orgs/${org.id}/events/${event.id}/check-in`, { code: t.code }, scanner.token, { name: 'check-in' }) });
      }
    }
    shuffle(scans);
    const replies = batch(scans.map((s) => s.r));
    noServerErrors(replies);

    const wins = {};
    let wrong = 0;
    replies.forEach((r, i) => {
      if (r.status === 200) {
        const tk = json(r).ticket;
        if (!tk || tk.id !== scans[i].ticket || tk.status !== 'checked_in' || !tk.checked_in_at) wrong++;
        wins[scans[i].ticket] = (wins[scans[i].ticket] || 0) + 1;
      } else if (r.status !== 409 || errorCode(r) !== 'already_checked_in') wrong++;
    });

    const listed = listAll(owner.token, `/orgs/${org.id}/events/${event.id}/attendees`, 'attendees').items;
    const checkedIn = listed.filter((t) => t.status === 'checked_in' && t.checked_in_at).length;

    invariants('double-checkin', {
      'exactly one 200 per code': tickets.every((t) => wins[t.id] === 1),
      'every other scan is 409 already_checked_in': wrong === 0,
      'attendee list shows each ticket checked in': listed.length === 2 && checkedIn === 2,
    });
  });
}
