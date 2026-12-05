import type { Client } from "../../shared/db.ts";

/**
 * Seam owned by the orders lane, called by every path that frees inventory (order cancel, expiry,
 * refund). Contract: call it inside the transaction, while holding the ticket type row lock
 * (SELECT ... FOR NO KEY UPDATE), after you have already decremented `reserved` or `issued` for the
 * freed units. It offers each unit to the waitlist first: the first person in line gets a pending
 * order for 1 ticket (or a paid one if the price is 0), leaves the list, and waitlist.promoted fires.
 * Units nobody on the waitlist takes simply stay available.
 * Event cancellation does not call it: the event is closed and its waitlist cleared.
 */
export async function releaseUnits(_client: Client, _ticketTypeId: string, _units: number): Promise<void> {
  // Contract stub: with no waitlist promotion yet, freed units go straight back on sale.
}
