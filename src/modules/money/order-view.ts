import { many, type Queryable } from "../../shared/db.ts";
import { ORDER_ITEM_COLUMNS, serializeOrder, type OrderItemRow, type OrderRow } from "../../shared/serialize.ts";

export const ORDER_COLUMNS = `id, user_id, event_id, org_id, status, subtotal_cents, discount_cents, fees_cents, tax_cents, total_cents,
  promo_code_id, promo_code, expires_at, card_last4, created_at, updated_at, paid_at`;

type ItemWithOrder = OrderItemRow & { order_id: string };

/** Serialized orders with their items, in one query for the items whatever the number of orders. */
export async function serializeOrders(db: Queryable, orders: readonly OrderRow[]): Promise<Map<string, ReturnType<typeof serializeOrder>>> {
  const items = await many<ItemWithOrder>(
    db,
    `SELECT order_id, ${ORDER_ITEM_COLUMNS} FROM order_items
      WHERE order_id = ANY($1::text[]) ORDER BY order_id, ticket_type_id`,
    [orders.map((o) => o.id)],
  );
  const byOrder = new Map<string, OrderItemRow[]>();
  for (const i of items) {
    const list = byOrder.get(i.order_id) ?? [];
    list.push({
      ticket_type_id: i.ticket_type_id,
      quantity: i.quantity,
      unit_price_cents: i.unit_price_cents,
      unit_discount_cents: i.unit_discount_cents,
      unit_fee_cents: i.unit_fee_cents,
      unit_tax_cents: i.unit_tax_cents,
      seats: i.seats,
    });
    byOrder.set(i.order_id, list);
  }
  return new Map(orders.map((o) => [o.id, serializeOrder(o, byOrder.get(o.id) ?? [])]));
}
