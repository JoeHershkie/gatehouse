// Race gate: no oversell. Each round publishes a fresh event with two small ticket types and fires
// many single- and multi-line orders from several buyers at once (one http.batch, so they overlap).
// Then it pays every winner at once and counts tickets and holds.
// Invariants (any interleaving): units held by winners never exceed quantity; remaining equals
// quantity minus what the winners hold (so a refused order held nothing: all-or-nothing); every
// refusal is 409 sold_out and asked for more than was left; after payment the attendee list has
// exactly one ticket per unit won and remaining has not moved.
import {
  raceThresholds, round, invariants, noServerErrors, register, createOrg, publishedEvent, orderReq,
  payReq, batch, json, errorCode, remainingByType, listAll, randInt,
} from './lib/api.js';

const ORDERS = 60;
const QTY = [10, 7];
const ROUNDS = 12;

export const options = {
  batch: ORDERS, batchPerHost: ORDERS,
  setupTimeout: '120s',
  scenarios: { rounds: { executor: 'shared-iterations', vus: 3, iterations: ROUNDS, maxDuration: '180s' } },
  thresholds: raceThresholds(ROUNDS),
};

export function setup() {
  const owner = register('oversell-owner');
  const buyers = [];
  for (let i = 0; i < 6; i++) buyers.push(register(`oversell-buyer${i}`));
  return { owner, buyers };
}

export default function (ctx) {
  round('oversell', () => {
    const { owner, buyers } = ctx;
    const org = createOrg(owner);
    const { event, types } = publishedEvent(owner, org.id, QTY.map((q) => ({ price_cents: 1250, quantity: q, max_per_order: 10 })));
    const [A, B] = types;

    const wants = [];
    for (let i = 0; i < ORDERS; i++) {
      const shape = i % 3;
      const items = [];
      if (shape !== 1) items.push({ ticket_type_id: A.id, quantity: randInt(1, 3) });
      if (shape !== 0) items.push({ ticket_type_id: B.id, quantity: randInt(1, 3) });
      wants.push({ buyer: buyers[i % buyers.length], items });
    }
    const replies = batch(wants.map((w) => orderReq(w.buyer, event.id, w.items)));
    noServerErrors(replies);

    const held = { [A.id]: 0, [B.id]: 0 };
    const winners = [];
    let badStatus = 0;
    let badCode = 0;
    replies.forEach((r, i) => {
      if (r.status === 201) {
        const b = json(r);
        winners.push({ buyer: wants[i].buyer, order: b.order });
        for (const it of wants[i].items) held[it.ticket_type_id] += it.quantity;
      } else if (r.status === 409) {
        if (errorCode(r) !== 'sold_out') badCode++;
      } else badStatus++;
    });

    const remaining = remainingByType(owner, org.id, event.id);
    // remaining only falls during the burst, so a refused order must want more than is left at the end.
    const falseSoldOut = replies.filter((r, i) => r.status === 409 && errorCode(r) === 'sold_out'
      && wants[i].items.every((it) => it.quantity <= remaining[it.ticket_type_id])).length;

    const payReplies = batch(winners.map((w) => payReq(w.buyer, w.order.id)));
    noServerErrors(payReplies);
    const paidOk = payReplies.filter((r) => r.status === 200).length;
    const ticketsFromPay = payReplies.reduce((n, r) => n + (r.status === 200 ? (json(r).tickets || []).length : 0), 0);

    const attendees = listAll(owner.token, `/orgs/${org.id}/events/${event.id}/attendees`, 'attendees').items;
    const perType = { [A.id]: 0, [B.id]: 0 };
    for (const t of attendees) perType[t.ticket_type_id] = (perType[t.ticket_type_id] || 0) + 1;
    const after = remainingByType(owner, org.id, event.id);

    invariants('oversell', {
      'every reply is 201 or 409': badStatus === 0,
      'every refusal is sold_out': badCode === 0,
      'held never exceeds quantity': held[A.id] <= QTY[0] && held[B.id] <= QTY[1],
      'remaining = quantity - held (refusals hold nothing)': remaining[A.id] === QTY[0] - held[A.id] && remaining[B.id] === QTY[1] - held[B.id],
      'no sold_out while enough was left': falseSoldOut === 0,
      'every winner could pay': paidOk === winners.length,
      'tickets issued = units won': ticketsFromPay === held[A.id] + held[B.id],
      'attendee list = units won, per type': perType[A.id] === held[A.id] && perType[B.id] === held[B.id] && attendees.length === held[A.id] + held[B.id],
      'remaining unchanged by payment': after[A.id] === remaining[A.id] && after[B.id] === remaining[B.id],
    });
  });
}
