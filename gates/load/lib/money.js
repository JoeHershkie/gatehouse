// The price of one ticket, computed here from SPEC.md Addendum B "What a ticket costs", independently of the
// app, so the race scripts check the server's arithmetic instead of copying it.
// promo: { discount_type: 'percent'|'amount', discount_value } or null.
export function priceTicket(priceCents, feeCents, taxRateBps, promo) {
  let discount = 0;
  if (promo) discount = promo.discount_type === 'percent' ? Math.floor((priceCents * promo.discount_value) / 100) : Math.min(promo.discount_value, priceCents);
  const pricePaid = priceCents - discount;
  const tax = Math.floor(((pricePaid + feeCents) * taxRateBps + 5000) / 10000);
  return { price_cents: priceCents, discount_cents: discount, price_paid_cents: pricePaid, fee_cents: feeCents, tax_cents: tax, total_cents: pricePaid + feeCents + tax };
}

// Refund pays price_paid + tax per ticket; fees are kept.
export function refundOf(ticket) {
  return ticket.price_paid_cents + ticket.tax_cents;
}

export function sum(list, f) {
  return list.reduce((n, x) => n + f(x), 0);
}
