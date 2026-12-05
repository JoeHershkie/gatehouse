// Race gate: paying twice never charges twice or issues tickets twice.
// Even rounds fire many pays for one pending order at once; odd rounds race pays against cancels.
// Invariants: at most one pay and at most one cancel succeed and never both; every loser is
// 409 invalid_order_state; the final order status matches the winner; a paid order has exactly one
// payment ledger entry for its total and one ticket per unit, a cancelled one has neither and its
// hold is released.
import {
  raceThresholds, round, invariants, noServerErrors, register, createOrg, publishedEvent, orderReq,
  payReq, rq, send, must, batch, json, errorCode, remainingByType, listAll, shuffle,
} from './lib/api.js';

const PAYS = 20;
const PRICE = 1500;
const UNITS = 3;
const QTY = 50;
const ROUNDS = 12;

export const options = {
  batch: PAYS, batchPerHost: PAYS,
  setupTimeout: '120s',
  scenarios: { rounds: { executor: 'shared-iterations', vus: 3, iterations: ROUNDS, maxDuration: '180s' } },
  thresholds: raceThresholds(ROUNDS),
};

export function setup() {
  return { owner: register('pay-owner'), buyer: register('pay-buyer') };
}

export default function (ctx) {
  round('double-pay', () => {
    const { owner, buyer } = ctx;
    const org = createOrg(owner);
    const { event, types } = publishedEvent(owner, org.id, [{ price_cents: PRICE, quantity: QTY, max_per_order: 10 }]);
    const tt = types[0];
    const order = must(send(orderReq(buyer, event.id, [{ ticket_type_id: tt.id, quantity: UNITS }])), 201, 'create order').order;

    const withCancels = __ITER % 2 === 1;
    const reqs = [];
    for (let i = 0; i < PAYS; i++) {
      const cancel = withCancels && i % 2 === 1;
      reqs.push({ cancel, r: cancel ? rq('POST', `/orders/${order.id}/cancel`, null, buyer.token, { name: 'cancel order' }) : payReq(buyer, order.id) });
    }
    shuffle(reqs);
    const replies = batch(reqs.map((x) => x.r));
    noServerErrors(replies);

    let paid = 0;
    let cancelled = 0;
    let wrong = 0;
    let ticketsInPay = 0;
    replies.forEach((r, i) => {
      if (r.status === 200) {
        if (reqs[i].cancel) cancelled++;
        else { paid++; ticketsInPay = (json(r).tickets || []).length; }
      } else if (r.status !== 409 || errorCode(r) !== 'invalid_order_state') wrong++;
    });

    const after = must(send(rq('GET', `/orders/${order.id}`, null, buyer.token, { name: 'order detail' })), 200, 'order detail');
    const ledger = listAll(owner.token, `/orgs/${org.id}/ledger`, 'ledger');
    const payments = ledger.items.filter((e) => e.order_id === order.id && e.type === 'payment');
    const summary = ledger.last.summary || {};
    const remaining = remainingByType(owner, org.id, event.id)[tt.id];
    const total = PRICE * UNITS;

    invariants('double-pay', {
      'exactly one winner (pay or cancel)': paid + cancelled === 1,
      'every loser is 409 invalid_order_state': wrong === 0,
      'final status matches the winner': paid === 1 ? after.order.status === 'paid' : after.order.status === 'cancelled',
      'one payment ledger entry iff paid': payments.length === paid && (paid === 0 || payments[0].amount_cents === total),
      'ledger gross equals what was charged': summary.gross_cents === paid * total && summary.net_cents === paid * total,
      'tickets issued once': (after.tickets || []).length === paid * UNITS && (paid === 0 || ticketsInPay === UNITS),
      'inventory: sold stays out, cancelled comes back': remaining === (paid ? QTY - UNITS : QTY),
    });
  });
}
