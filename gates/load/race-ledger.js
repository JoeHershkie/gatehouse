// Race gate: concurrent refunds and purchases keep the ledger balanced.
// Each round, on a fresh org: buyers buy and pay some orders; then, all at once, the owner refunds
// tickets (each refund sent three times: twice with one key, once with another) while buyers create
// new orders; then, all at once, the new orders are paid while the owner refunds more tickets,
// including refunds that name an already-void ticket and must refund nothing.
// The ticket type has a fee, the event a tax rate (chosen so one price rounds a half cent up), and each
// buyer's first order uses a percent promo code, so tickets differ in what they cost.
// A refund that loses to one which refunded the whole order gets 409 invalid_order_state (only paid or
// partially refunded orders can be refunded); one that names a ticket already void gets already_refunded.
// Invariants: summary gross equals the total of every order whose payment succeeded, refunded equals
// price_paid + tax of every ticket a successful refund voided, net = gross - refunded, fees_cents is the
// fee of every paid ticket (refunds keep fees), tax_cents the tax of every paid ticket not refunded, the
// summary equals the sums of the ledger items, one payment entry per paid order, no ticket refunded
// twice, every order's money fields and every ticket's price_paid, fee, tax and refunded_cents equal the
// prices computed here, order statuses follow their void tickets, and remaining = quantity - live
// tickets - pending holds.
import {
  raceThresholds, round, invariants, noServerErrors, register, createOrg, publishedEvent, orderReq,
  payReq, rq, send, must, batch, json, errorCode, remainingByType, listAll, uid, shuffle, randInt, SetupError,
  refundReq, createPromo,
} from './lib/api.js';
import { priceTicket, refundOf, sum } from './lib/money.js';

const PRICE = 899;
const FEE = 105;
const BPS = 1250;
const PROMO = { discount_type: 'percent', discount_value: 10 };
const QTY = 60;
const FIRST = 8;
const SECOND = 10;
const ROUNDS = 10;

export const options = {
  batch: 50, batchPerHost: 50,
  setupTimeout: '120s',
  scenarios: { rounds: { executor: 'shared-iterations', vus: 3, iterations: ROUNDS, maxDuration: '240s' } },
  thresholds: raceThresholds(ROUNDS),
};

export function setup() {
  const buyers = [];
  for (let i = 0; i < 4; i++) buyers.push(register(`ledger-buyer${i}`));
  return { owner: register('ledger-owner'), buyers };
}

export default function (ctx) {
  round('ledger', () => {
    const { owner, buyers } = ctx;
    const org = createOrg(owner);
    const { event, types } = publishedEvent(owner, org.id, [{ price_cents: PRICE, fee_cents: FEE, quantity: QTY, max_per_order: 10 }], { tax_rate_bps: BPS });
    const tt = types[0];
    const promo = createPromo(owner, org.id, event.id, Object.assign({ code: `LDG-${uid().slice(-8)}` }, PROMO));
    const plain = priceTicket(PRICE, FEE, BPS, null);
    const discounted = priceTicket(PRICE, FEE, BPS, PROMO);
    const unitOf = {};
    const ticketOrder = {};
    const buyerOf = {};
    const paidTotals = {};

    // Phase 1: paid orders to refund later.
    const firstWants = Array.from({ length: FIRST }, (_, i) => ({ buyer: buyers[i % buyers.length], q: randInt(1, 3), promo: i < buyers.length }));
    const created = batch(firstWants.map((w) => orderReq(w.buyer, event.id, [{ ticket_type_id: tt.id, quantity: w.q }], undefined, w.promo ? promo.code : undefined)));
    const first = created.map((r, i) => {
      const o = must(r, 201, 'phase 1 order').order;
      buyerOf[o.id] = firstWants[i].buyer;
      unitOf[o.id] = firstWants[i].promo ? discounted : plain;
      return o;
    });
    const paid1 = batch(first.map((o) => payReq(buyerOf[o.id], o.id)));
    const ticketsOf = {};
    paid1.forEach((r, i) => {
      const b = must(r, 200, 'phase 1 pay');
      ticketsOf[first[i].id] = (b.tickets || []).map((t) => t.id);
      for (const t of b.tickets || []) ticketOrder[t.id] = first[i].id;
      paidTotals[first[i].id] = b.order.total_cents;
      if (ticketsOf[first[i].id].length !== firstWants[i].q) throw new SetupError(`phase 1 pay issued ${ticketsOf[first[i].id].length} tickets for ${firstWants[i].q} units`);
    });

    // Phase 2: refunds of a subset of each of the first half, racing new purchases.
    const refundSends = [];
    const subsetOf = {};
    first.slice(0, FIRST / 2).forEach((o) => {
      const all = ticketsOf[o.id];
      const subset = shuffle(all.slice()).slice(0, randInt(1, all.length));
      subsetOf[o.id] = subset;
      const k1 = `rf-${uid()}`;
      const k2 = `rf-${uid()}`;
      for (const key of [k1, k1, k2]) refundSends.push({ kind: 'refund', order: o.id, ids: subset, r: refundReq(owner, org.id, o.id, subset, key) });
    });
    const secondWants = Array.from({ length: SECOND }, (_, i) => ({ buyer: buyers[i % buyers.length], q: randInt(1, 3) }));
    const phase2 = shuffle(refundSends.concat(secondWants.map((w) => ({
      kind: 'order', w, r: orderReq(w.buyer, event.id, [{ ticket_type_id: tt.id, quantity: w.q }]),
    }))));
    const replies2 = batch(phase2.map((s) => s.r));
    noServerErrors(replies2);

    // Phase 3: pay the new orders while refunding all tickets of the second half (clean) and all
    // tickets of the first half (each names a ticket voided in phase 2, so must refund nothing).
    const second = [];
    replies2.forEach((r, i) => {
      if (phase2[i].kind === 'order' && r.status === 201) {
        const o = json(r).order;
        buyerOf[o.id] = phase2[i].w.buyer;
        unitOf[o.id] = plain;
        second.push(o);
      }
    });
    const phase3 = shuffle(
      second.map((o) => ({ kind: 'pay', order: o.id, r: payReq(buyerOf[o.id], o.id) }))
        .concat(first.map((o) => ({ kind: 'refund', order: o.id, ids: ticketsOf[o.id], r: refundReq(owner, org.id, o.id, ticketsOf[o.id], `rf-${uid()}`) }))),
    );
    const replies3 = batch(phase3.map((s) => s.r));
    noServerErrors(replies3);

    // What the replies say happened.
    let wrongStatus = 0;
    const refunds = {};
    const stateRefused = [];
    const allSends = phase2.concat(phase3);
    const allReplies = replies2.concat(replies3);
    allReplies.forEach((r, i) => {
      const s = allSends[i];
      if (s.kind === 'refund') {
        if (r.status === 201) {
          const rf = json(r).refund;
          refunds[rf.id] = { order: s.order, ids: rf.ticket_ids || [], amount: rf.amount_cents, asked: s.ids };
        } else if (r.status === 409 && errorCode(r) === 'invalid_order_state') stateRefused.push(s.order);
        else if (r.status !== 409 || errorCode(r) !== 'already_refunded') wrongStatus++;
      } else if (s.kind === 'pay') {
        if (r.status === 200) paidTotals[s.order] = json(r).order.total_cents;
        else wrongStatus++;
      } else if (s.kind === 'order' && r.status !== 201 && !(r.status === 409 && errorCode(r) === 'sold_out')) wrongStatus++;
    });
    const refundList = Object.values(refunds);
    const voidedByRefund = {};
    let doubleVoid = 0;
    let badAmount = 0;
    let badSet = 0;
    for (const rf of refundList) {
      if (rf.amount !== sum(rf.ids, (id) => (ticketOrder[id] ? refundOf(unitOf[ticketOrder[id]]) : NaN))) badAmount++;
      if (rf.ids.length !== rf.asked.length || rf.asked.some((id) => !rf.ids.includes(id))) badSet++;
      for (const id of rf.ids) {
        if (voidedByRefund[id]) doubleVoid++;
        voidedByRefund[id] = true;
      }
    }
    const refundsPerFirstHalf = first.slice(0, FIRST / 2).map((o) => refundList.filter((rf) => rf.order === o.id).length);
    const firstHalfFullRefunds = first.slice(0, FIRST / 2).filter((o) => refundList.some((rf) => rf.order === o.id && rf.ids.length === ticketsOf[o.id].length && rf.ids.length !== subsetOf[o.id].length)).length;
    const secondHalfRefunded = first.slice(FIRST / 2).every((o) => refundList.filter((rf) => rf.order === o.id).length === 1);

    // What the server says now.
    const ledger = listAll(owner.token, `/orgs/${org.id}/ledger`, 'ledger');
    const summary = ledger.last.summary || {};
    const sumOf = (type) => ledger.items.filter((e) => e.type === type).reduce((n, e) => n + e.amount_cents, 0);
    const paymentsPerOrder = {};
    for (const e of ledger.items) if (e.type === 'payment') paymentsPerOrder[e.order_id] = (paymentsPerOrder[e.order_id] || 0) + 1;
    const expectedGross = Object.values(paidTotals).reduce((n, v) => n + v, 0);
    const expectedRefunded = refundList.reduce((n, rf) => n + rf.amount, 0);
    const voidedIds = Object.keys(voidedByRefund);
    const refundedByTickets = sum(voidedIds, (id) => refundOf(unitOf[ticketOrder[id]]));

    let statusMismatch = 0;
    let liveTickets = 0;
    let pendingHeld = 0;
    let badMoney = 0;
    let paidFees = 0;
    let paidTax = 0;
    for (const o of first.concat(second)) {
      const b = must(send(rq('GET', `/orders/${o.id}`, null, owner.token, { name: 'order detail (owner)' })), 200, 'order detail');
      const ts = b.tickets || [];
      const u = unitOf[o.id];
      const units = sum(b.order.items, (it) => it.quantity);
      const od = b.order;
      if (!(od.subtotal_cents === u.price_cents * units && od.discount_cents === u.discount_cents * units && od.fees_cents === u.fee_cents * units
        && od.tax_cents === u.tax_cents * units && od.total_cents === u.total_cents * units
        && od.total_cents === od.subtotal_cents - od.discount_cents + od.fees_cents + od.tax_cents)) {
        if (++badMoney === 1) console.error(`[ledger] order ${o.id} money ${JSON.stringify({ s: od.subtotal_cents, d: od.discount_cents, f: od.fees_cents, t: od.tax_cents, total: od.total_cents })}, expected per unit ${JSON.stringify(u)} x ${units}`);
      }
      for (const t of ts) {
        const refunded = t.status === 'void' ? refundOf(u) : 0;
        if (t.price_cents !== u.price_cents || t.price_paid_cents !== u.price_paid_cents || t.fee_cents !== u.fee_cents || t.tax_cents !== u.tax_cents || t.refunded_cents !== refunded) {
          if (++badMoney === 1) console.error(`[ledger] ticket ${t.id} (${t.status}) money ${JSON.stringify({ p: t.price_cents, pp: t.price_paid_cents, f: t.fee_cents, t: t.tax_cents, r: t.refunded_cents })}, expected ${JSON.stringify(u)} refunded ${refunded}`);
        }
        paidFees += t.fee_cents;
        paidTax += t.status === 'void' ? 0 : t.tax_cents;
      }
      const voids = ts.filter((t) => t.status === 'void').length;
      liveTickets += ts.length - voids;
      if (b.order.status === 'pending') pendingHeld += b.order.items.reduce((n, it) => n + it.quantity, 0);
      const want = !paidTotals[o.id] ? 'pending' : voids === 0 ? 'paid' : voids === ts.length ? 'refunded' : 'partially_refunded';
      if (b.order.status !== want) statusMismatch++;
      if (stateRefused.includes(o.id) && b.order.status !== 'refunded') wrongStatus++;
      if (ts.some((t) => (t.status === 'void') !== !!voidedByRefund[t.id])) statusMismatch++;
    }
    const remaining = remainingByType(owner, org.id, event.id)[tt.id];

    invariants('ledger', {
      'every reply is an expected status/code': wrongStatus === 0,
      'gross = total of every successfully paid order': summary.gross_cents === expectedGross,
      'refunded = price_paid + tax of every ticket a refund voided': summary.refunded_cents === expectedRefunded && expectedRefunded === refundedByTickets,
      'net = gross - refunded': summary.net_cents === summary.gross_cents - summary.refunded_cents,
      'fees_cents = fee of every paid ticket (refunds keep fees)': summary.fees_cents === paidFees && paidFees === FEE * sum(Object.keys(paidTotals), (id) => sum(first.concat(second).filter((o) => o.id === id)[0].items, (it) => it.quantity)),
      'tax_cents = tax of every paid ticket not refunded': summary.tax_cents === paidTax,
      'order and ticket money = prices computed here': badMoney === 0,
      'summary equals the sums of ledger items': sumOf('payment') === summary.gross_cents && sumOf('refund') === summary.refunded_cents,
      'one payment entry per paid order': Object.keys(paidTotals).every((id) => paymentsPerOrder[id] === 1) && Object.keys(paymentsPerOrder).length === Object.keys(paidTotals).length,
      'one refund entry per successful refund': ledger.items.filter((e) => e.type === 'refund').length === refundList.length,
      'no ticket refunded twice': doubleVoid === 0,
      'refund amount = sum of its tickets': badAmount === 0 && badSet === 0,
      'racing duplicate refunds refund once': refundsPerFirstHalf.every((n) => n === 1),
      'a refund naming a void ticket refunds nothing': firstHalfFullRefunds === 0,
      'clean full refunds all succeed': secondHalfRefunded,
      'order and ticket statuses follow the refunds': statusMismatch === 0,
      'remaining = quantity - live tickets - pending holds': remaining === QTY - liveTickets - pendingHeld,
    });
  });
}
