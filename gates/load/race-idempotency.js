// Race gate: one Idempotency-Key, many concurrent requests, exactly one order.
// Even rounds send the same body many times at once, in different but equal shapes (lines split
// and reordered), and expect every reply to be the same 201 order. Odd rounds race two different
// bodies under one key and expect one order, 201 for every copy of the winning body and
// 409 idempotency_conflict for every copy of the other.
// Either way the event's org has exactly one order and remaining fell by that order's units only.
import {
  raceThresholds, round, invariants, noServerErrors, register, createOrg, publishedEvent, orderReq,
  batch, json, errorCode, remainingByType, listAll, uid, shuffle,
} from './lib/api.js';

const COPIES = 24;
const QTY = 100;
const ROUNDS = 12;

export const options = {
  batch: COPIES, batchPerHost: COPIES,
  setupTimeout: '120s',
  scenarios: { rounds: { executor: 'shared-iterations', vus: 3, iterations: ROUNDS, maxDuration: '180s' } },
  thresholds: raceThresholds(ROUNDS),
};

export function setup() {
  return { owner: register('idem-owner'), buyer: register('idem-buyer') };
}

function units(items) {
  return items.reduce((n, it) => n + it.quantity, 0);
}

export default function (ctx) {
  round('idempotency', () => {
    const { owner, buyer } = ctx;
    const org = createOrg(owner);
    const { event, types } = publishedEvent(owner, org.id, [
      { price_cents: 900, quantity: QTY, max_per_order: 10 },
      { price_cents: 400, quantity: QTY, max_per_order: 10 },
    ]);
    const [A, B] = types;
    const key = `idem-${uid()}`;
    // Equal bodies: 3 of A and 2 of B, split and ordered differently.
    const shapesX = [
      [{ ticket_type_id: A.id, quantity: 3 }, { ticket_type_id: B.id, quantity: 2 }],
      [{ ticket_type_id: B.id, quantity: 2 }, { ticket_type_id: A.id, quantity: 3 }],
      [{ ticket_type_id: A.id, quantity: 1 }, { ticket_type_id: B.id, quantity: 1 }, { ticket_type_id: A.id, quantity: 2 }, { ticket_type_id: B.id, quantity: 1 }],
    ];
    const bodyY = [{ ticket_type_id: A.id, quantity: 1 }];
    const conflictRound = __ITER % 2 === 1;

    const sends = [];
    for (let i = 0; i < COPIES; i++) {
      const isY = conflictRound && i % 2 === 1;
      sends.push({ isY, items: isY ? bodyY : shapesX[i % shapesX.length] });
    }
    shuffle(sends);
    const replies = batch(sends.map((s) => orderReq(buyer, event.id, s.items, key)));
    noServerErrors(replies);

    const ids = new Set();
    replies.forEach((r) => { if (r.status === 201) ids.add(json(r).order.id); });
    const winnerIsY = replies.some((r, i) => r.status === 201 && sends[i].isY);
    const winnerUnits = winnerIsY ? units(bodyY) : units(shapesX[0]);
    const expected = (s) => (s.isY === winnerIsY ? 201 : 409);
    const wrongReplies = replies.filter((r, i) => r.status !== expected(sends[i])
      || (r.status === 409 && errorCode(r) !== 'idempotency_conflict')).length;

    const orders = listAll(owner.token, `/orgs/${org.id}/orders`, 'org orders').items.filter((o) => o.event_id === event.id);
    const remaining = remainingByType(owner, org.id, event.id);
    const heldNow = (QTY - remaining[A.id]) + (QTY - remaining[B.id]);

    invariants('idempotency', {
      'exactly one order id across all 201 replies': ids.size === 1,
      'exactly one order exists': orders.length === 1 && ids.has(orders[0].id),
      'winning body gets 201, other body 409 idempotency_conflict': wrongReplies === 0,
      'inventory held once': heldNow === winnerUnits,
    });
  });
}
