// Race gate: transfers racing check-ins, refunds and other transfers of the same ticket (SPEC.md
// Addendum B "Races"). Each round a buyer pays for three tickets, then one batch fires, all at once:
//   ticket 0: a transfer to R0 and CHECKINS check-ins with the old code;
//   ticket 1: a transfer to R0 and an owner refund of that ticket;
//   ticket 2: one transfer to each of the TRANSFERS recipients.
// Invariants: exactly one action wins each race and the losers fail as if it had already happened
// (transfer 409 ticket_checked_in or check-ins 404; transfer 409 ticket_void or transferred then
// refunded; one transfer 200 and the rest 404), never a 5xx. The final state agrees: holder,
// status and transfer_count on the owner's order view (and the attendee list's holder and status), a new code for the new holder that checks in, the
// old code answering 404, refunded_cents = price_paid + tax, the void ticket's holder refused with 409
// ticket_void, and each holder's /me/tickets.
import {
  raceThresholds, round, invariants, noServerErrors, register, createOrg, publishedEvent, orderReq,
  payReq, rq, send, must, batch, json, errorCode, listAll, shuffle, refundReq, checkInReq, transferReq, SetupError,
} from './lib/api.js';
import { priceTicket, refundOf } from './lib/money.js';
import { Counter } from 'k6/metrics';

// Which side won each race, so a run shows both outcomes happen.
const transferBeatCheckin = new Counter('transfer_won_vs_checkin');
const transferBeatRefund = new Counter('transfer_won_vs_refund');

const PRICE = 1500;
const FEE = 120;
const BPS = 1300;
const CHECKINS = 4;
const TRANSFERS = 6;
const ROUNDS = 10;

export const options = {
  batch: 2 + CHECKINS + TRANSFERS + 1, batchPerHost: 2 + CHECKINS + TRANSFERS + 1,
  setupTimeout: '120s',
  scenarios: { rounds: { executor: 'shared-iterations', vus: 3, iterations: ROUNDS, maxDuration: '240s' } },
  thresholds: raceThresholds(ROUNDS),
};

export function setup() {
  const recipients = [];
  for (let i = 0; i < TRANSFERS; i++) recipients.push(register(`xfer-to${i}`));
  return { owner: register('xfer-owner'), recipients };
}

function is(r, status, code) {
  return r.status === status && (code === undefined || errorCode(r) === code);
}

function myTicketIds(user, eventId) {
  return new Set(listAll(user.token, '/me/tickets', 'my tickets').items.filter((t) => t.event_id === eventId).map((t) => t.id));
}

export default function (ctx) {
  round('transfer', () => {
    const { owner, recipients } = ctx;
    const buyer = register('xfer-buyer');
    const org = createOrg(owner);
    const { event, types } = publishedEvent(owner, org.id, [{ price_cents: PRICE, fee_cents: FEE, quantity: 50, max_per_order: 10 }], { tax_rate_bps: BPS });
    const order = must(send(orderReq(buyer, event.id, [{ ticket_type_id: types[0].id, quantity: 3 }])), 201, 'create order').order;
    const tickets = must(send(payReq(buyer, order.id)), 200, 'pay').tickets || [];
    if (tickets.length !== 3 || tickets.some((t) => !t.code)) throw new SetupError(`pay returned ${tickets.length} tickets, codes ${tickets.map((t) => !!t.code)}`);
    const [t0, t1, t2] = tickets;
    const R0 = recipients[0];

    const sends = [{ race: 'checkin', kind: 'transfer', to: R0, r: transferReq(buyer, t0.id, R0.email) }];
    for (let i = 0; i < CHECKINS; i++) sends.push({ race: 'checkin', kind: 'checkin', r: checkInReq(owner, org.id, event.id, t0.code) });
    sends.push({ race: 'refund', kind: 'transfer', to: R0, r: transferReq(buyer, t1.id, R0.email) });
    sends.push({ race: 'refund', kind: 'refund', r: refundReq(owner, org.id, order.id, [t1.id]) });
    for (const to of recipients) sends.push({ race: 'double', kind: 'transfer', to, r: transferReq(buyer, t2.id, to.email) });
    shuffle(sends);
    const replies = batch(sends.map((s) => s.r));
    noServerErrors(replies);
    const of = (race, kind) => sends.map((s, i) => ({ s, r: replies[i] })).filter((x) => x.s.race === race && x.s.kind === kind);

    // Ticket 0: transfer against check-in with the old code.
    const x0 = of('checkin', 'transfer')[0].r;
    const scans = of('checkin', 'checkin').map((x) => x.r);
    const scanWins = scans.filter((r) => r.status === 200).length;
    const t0Transferred = x0.status === 200;
    const race0 = t0Transferred
      ? scans.every((r) => is(r, 404))
      : is(x0, 409, 'ticket_checked_in') && scanWins === 1 && scans.every((r) => r.status === 200 || is(r, 409, 'already_checked_in'));

    // Ticket 1: transfer against refund. The refund always succeeds (before the transfer, or after it).
    const x1 = of('refund', 'transfer')[0].r;
    const rf = of('refund', 'refund')[0].r;
    const t1Transferred = x1.status === 200;
    transferBeatCheckin.add(t0Transferred ? 1 : 0);
    transferBeatRefund.add(t1Transferred ? 1 : 0);
    const race1 = is(rf, 201) && (t1Transferred || is(x1, 409, 'ticket_void'));
    const refund = rf.status === 201 ? json(rf).refund : null;

    // Ticket 2: transfers to TRANSFERS recipients at once.
    const doubles = of('double', 'transfer');
    const winners2 = doubles.filter((x) => x.r.status === 200);
    const race2 = winners2.length === 1 && doubles.every((x) => x.r.status === 200 || is(x.r, 404));
    const to2 = winners2.length === 1 ? winners2[0].s.to : null;

    // Winning transfer replies carry the ticket without its code, held by the recipient.
    const okReplies = sends.map((s, i) => ({ s, r: replies[i] })).filter((x) => x.s.kind === 'transfer' && x.r.status === 200);
    const replyShape = okReplies.every((x) => {
      const t = json(x.r).ticket;
      return t && t.code === undefined && t.holder_email.toLowerCase() === x.s.to.email.toLowerCase() && t.transfer_count === 1;
    });

    // The server's state now: the owner's view of the order, and the attendee list's holder and status.
    const listed = {};
    for (const t of must(send(rq('GET', `/orders/${order.id}`, null, owner.token, { name: 'order detail (owner)' })), 200, 'order detail').tickets || []) listed[t.id] = t;
    const attendees = listAll(owner.token, `/orgs/${org.id}/events/${event.id}/attendees`, 'attendees').items;
    const attendeesAgree = attendees.length === 3 && attendees.every((a) => listed[a.id] && a.holder_email === listed[a.id].holder_email && a.status === listed[a.id].status);
    const holderOf = (id) => (listed[id] ? listed[id].holder_email.toLowerCase() : null);
    const unit = priceTicket(PRICE, FEE, BPS, null);
    const final0 = t0Transferred
      ? listed[t0.id].status === 'valid' && holderOf(t0.id) === R0.email.toLowerCase() && listed[t0.id].transfer_count === 1
      : listed[t0.id].status === 'checked_in' && holderOf(t0.id) === buyer.email.toLowerCase() && listed[t0.id].transfer_count === 0;
    const final1 = listed[t1.id].status === 'void'
      && holderOf(t1.id) === (t1Transferred ? R0 : buyer).email.toLowerCase()
      && listed[t1.id].transfer_count === (t1Transferred ? 1 : 0)
      && listed[t1.id].refunded_cents === refundOf(unit)
      && !!refund && refund.amount_cents === refundOf(unit);
    const final2 = !!to2 && holderOf(t2.id) === to2.email.toLowerCase() && listed[t2.id].transfer_count === 1 && listed[t2.id].status === 'valid';

    // Each transferred, still valid ticket: the new holder reads a new code, the old code is unknown, the new one checks in.
    const after = [];
    if (t0Transferred) after.push({ t: t0, to: R0 });
    if (to2) after.push({ t: t2, to: to2 });
    let codesOk = true;
    for (const a of after) {
      const mine = must(send(rq('GET', `/tickets/${a.t.id}`, null, a.to.token, { name: 'ticket (holder)' })), 200, 'ticket as new holder').ticket;
      const notBuyer = send(rq('GET', `/tickets/${a.t.id}`, null, buyer.token, { name: 'ticket (old holder)' }));
      const old = send(checkInReq(owner, org.id, event.id, a.t.code));
      const fresh = mine && mine.code && mine.code !== a.t.code ? send(checkInReq(owner, org.id, event.id, mine.code)) : null;
      noServerErrors([notBuyer, old].concat(fresh ? [fresh] : []));
      if (!(is(notBuyer, 404) && is(old, 404) && fresh && fresh.status === 200)) {
        codesOk = false;
        console.error(`[transfer] after transfer of ${a.t.id}: old holder ${notBuyer.status}, old code ${old.status}, new code ${fresh ? fresh.status : 'missing or unchanged'}`);
      }
    }

    // Whoever holds the void ticket now cannot pass it on: a void ticket is never transferable, whichever side won.
    const voidHolder = t1Transferred ? R0 : buyer;
    const again = send(transferReq(voidHolder, t1.id, recipients[1].email));
    noServerErrors([again]);
    const voidStays = is(again, 409, 'ticket_void');

    // /me/tickets follows the holder.
    const buyerSees = myTicketIds(buyer, event.id);
    const wantBuyer = tickets.filter((t) => holderOf(t.id) === buyer.email.toLowerCase()).map((t) => t.id);
    const seesOk = recipients.every((u) => {
      const sees = myTicketIds(u, event.id);
      const want = tickets.filter((t) => holderOf(t.id) === u.email.toLowerCase());
      return sees.size === want.length && want.every((t) => sees.has(t.id));
    }) && buyerSees.size === wantBuyer.length && wantBuyer.every((id) => buyerSees.has(id));

    invariants('transfer', {
      'transfer vs check-in: one winner, the loser fails as if it came second': race0,
      'transfer vs refund: refund 201, transfer 200 or 409 ticket_void': race1,
      'transfer vs transfer: exactly one 200, the rest 404': race2,
      'a winning transfer returns the ticket without its code': replyShape,
      'final state after transfer vs check-in': final0,
      'final state after transfer vs refund (refunded_cents = price_paid + tax)': final1,
      'the refunded ticket\'s holder then gets 409 ticket_void': voidStays,
      'final state after transfer vs transfer': final2,
      'attendee list shows the current holder and status': attendeesAgree,
      'new code works, old code 404, old holder 404': codesOk,
      '/me/tickets shows exactly the tickets each user holds': seesOk,
    });
  });
}
