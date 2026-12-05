// Race gate: overlapping seat requests on a seated ticket type (SPEC.md Addendum B "Buying seats").
// Each round, on a fresh seated type of SEATS labels:
//   phase 1, one batch: REQUESTS orders for 1 to 3 random seats each (heavy overlap, labels in random
//     case and order, so two orders can ask for the same seats in opposite orders);
//   pay the first third of the winners;
//   phase 2, one batch: each paid order gets one ticket refunded, the second third cancel, the last
//     third pay, while REQUESTS new overlapping orders run.
// Invariants: every order reply is 201 or 409 seat_unavailable within LIMIT_MS, never a 5xx or a timeout;
// a 201 holds exactly the seats it asked for (labels as created); no seat is in two live claims at once;
// at the end the public seat map says sold for exactly the seats of valid tickets, held for exactly the
// seats of pending orders, available for the rest, and remaining = available seats.
import {
  raceThresholds, round, invariants, noServerErrors, register, createOrg, publishedEvent, orderReq,
  payReq, rq, send, must, batch, json, errorCode, listAll, uid, shuffle, randInt, refundReq,
  remainingByType, SetupError,
} from './lib/api.js';

const SEATS = 18;
const REQUESTS = 24;
const LIMIT_MS = 10000;
const ROUNDS = 10;

export const options = {
  batch: REQUESTS * 2, batchPerHost: REQUESTS * 2,
  setupTimeout: '120s',
  scenarios: { rounds: { executor: 'shared-iterations', vus: 3, iterations: ROUNDS, maxDuration: '240s' } },
  thresholds: raceThresholds(ROUNDS),
};

export function setup() {
  const buyers = [];
  for (let i = 0; i < 4; i++) buyers.push(register(`seat-buyer${i}`));
  return { owner: register('seat-owner'), buyers };
}

function labels() {
  const out = [];
  for (let i = 1; i <= SEATS; i++) out.push(i % 3 === 0 ? `Bal-${i}` : `A${i}`);
  return out;
}

function pick(all) {
  return shuffle(all.slice()).slice(0, randInt(1, 3)).map((l) => (Math.random() < 0.5 ? l.toLowerCase() : l.toUpperCase()));
}

function is(r, status, code) {
  return r.status === status && (code === undefined || errorCode(r) === code);
}

function seatsOf(order) {
  return order.items.reduce((a, it) => a.concat(it.seats || []), []);
}

function sameSet(a, b) {
  const x = new Set(a.map((l) => l.toLowerCase()));
  return x.size === a.length && x.size === b.length && b.every((l) => x.has(l.toLowerCase()));
}

export default function (ctx) {
  round('seats', () => {
    const { owner, buyers } = ctx;
    const org = createOrg(owner);
    const all = labels();
    const { event, types } = publishedEvent(owner, org.id, [{ price_cents: 1800, fee_cents: 90, seats: all, max_per_order: 4 }], { tax_rate_bps: 500 });
    const tt = types[0];
    if (!tt.seated || tt.quantity !== SEATS || tt.remaining !== SEATS) throw new SetupError(`seated type created as ${JSON.stringify(tt)}`);
    const buyerOf = {};
    let wrong = 0;
    let slow = 0;
    let badHold = 0;

    function orderBatch(n) {
      return Array.from({ length: n }, (_, i) => {
        const buyer = buyers[i % buyers.length];
        const want = pick(all);
        return { kind: 'order', buyer, want, r: orderReq(buyer, event.id, [{ ticket_type_id: tt.id, seats: want }], `st-${uid()}`) };
      });
    }
    function readOrders(sends, replies) {
      const won = [];
      replies.forEach((r, i) => {
        const s = sends[i];
        if (r.timings.duration > LIMIT_MS && ++slow === 1) console.error(`[seats] slow reply: ${s.kind} ${r.status} ${errorCode(r) || ''} after ${Math.round(r.timings.duration)} ms`);
        if (s.kind !== 'order') return;
        if (r.status === 201) {
          const o = json(r).order;
          buyerOf[o.id] = s.buyer;
          const got = seatsOf(o);
          if (!sameSet(s.want, got) || got.some((l) => !all.includes(l))) badHold++;
          won.push(o);
        } else if (!is(r, 409, 'seat_unavailable')) wrong++;
      });
      return won;
    }

    // Phase 1.
    const sends1 = orderBatch(REQUESTS);
    const replies1 = batch(sends1.map((s) => s.r));
    noServerErrors(replies1);
    const won1 = readOrders(sends1, replies1);
    const claimed1 = won1.reduce((a, o) => a.concat(seatsOf(o)), []);
    const disjoint1 = new Set(claimed1.map((l) => l.toLowerCase())).size === claimed1.length;
    if (won1.length < 3) throw new SetupError(`only ${won1.length} orders won seats in phase 1`);

    // Pay the first third.
    const third = Math.floor(won1.length / 3);
    const paidFirst = won1.slice(0, third);
    const ticketsOf = {};
    batch(paidFirst.map((o) => payReq(buyerOf[o.id], o.id))).forEach((r, i) => {
      ticketsOf[paidFirst[i].id] = must(r, 200, 'pay').tickets || [];
    });

    // Phase 2.
    const sends2 = orderBatch(REQUESTS);
    for (const o of paidFirst) sends2.push({ kind: 'refund', r: refundReq(owner, org.id, o.id, [ticketsOf[o.id][0].id]) });
    for (const o of won1.slice(third, 2 * third)) sends2.push({ kind: 'cancel', r: rq('POST', `/orders/${o.id}/cancel`, null, buyerOf[o.id].token, { name: 'cancel order' }) });
    for (const o of won1.slice(2 * third)) sends2.push({ kind: 'pay', r: payReq(buyerOf[o.id], o.id) });
    shuffle(sends2);
    const replies2 = batch(sends2.map((s) => s.r));
    noServerErrors(replies2);
    const won2 = readOrders(sends2, replies2);
    replies2.forEach((r, i) => {
      const k = sends2[i].kind;
      if ((k === 'refund' && r.status !== 201) || ((k === 'cancel' || k === 'pay') && r.status !== 200)) wrong++;
    });

    // The server's state now: every order's status and tickets, and the public seat map.
    const sold = [];
    const held = [];
    for (const o of won1.concat(won2)) {
      const b = must(send(rq('GET', `/orders/${o.id}`, null, owner.token, { name: 'order detail (owner)' })), 200, 'order detail');
      if (b.order.status === 'pending') held.push(...seatsOf(b.order));
      for (const t of b.tickets || []) {
        if (!t.seat) badHold++;
        else if (t.status !== 'void') sold.push(t.seat);
      }
    }
    const map = listAll(null, `/events/${event.id}/ticket-types/${tt.id}/seats`, 'seat map').items;
    const mapOf = (status) => map.filter((s) => s.status === status).map((s) => s.label);
    const free = all.filter((l) => !sold.includes(l) && !held.includes(l));
    const remaining = remainingByType(owner, org.id, event.id)[tt.id];

    invariants('seats', {
      'every order reply is 201 or 409 seat_unavailable, other replies succeed': wrong === 0,
      'every reply within the time limit': slow === 0,
      'a 201 holds exactly the seats asked for, labels as created; every ticket has a seat': badHold === 0,
      'phase 1: no seat held twice': disjoint1,
      'no seat both sold and held, none sold twice': new Set(sold.concat(held)).size === sold.length + held.length,
      'seat map lists every seat once in creation order': map.length === SEATS && map.every((s, i) => s.label === all[i]),
      'seat map sold = seats of valid tickets': sameSet(mapOf('sold'), sold),
      'seat map held = seats of pending orders': sameSet(mapOf('held'), held),
      'seat map available = the rest': sameSet(mapOf('available'), free),
      'remaining = available seats': remaining === free.length,
    });
  });
}
