import { Type } from "typebox";
import type { AppModule } from "../../shared/route.ts";
import { CreateOrderBody, createOrder } from "./create.ts";
import { expirySweeper } from "./expiry.ts";
import { PayBody, cancelOrder, payOrder } from "./payment.ts";
import { getOrder, listMyOrders, listMyTickets, listOrgOrders } from "./reads.ts";
import { joinWaitlist, leaveWaitlist, myWaitlistPosition } from "./waitlist.ts";

const id = Type.String();
const page = Type.Object({ limit: Type.Optional(Type.Integer()), cursor: Type.Optional(Type.String()) });
const waitlistParams = Type.Object({ eventId: id, ttId: id });

export const module: AppModule = {
  routes: [
    {
      method: "POST",
      url: "/api/events/:eventId/orders",
      auth: "user",
      schema: {
        tags: ["orders"],
        summary: "Create an order (holds inventory; free orders are paid at once)",
        params: Type.Object({ eventId: id }),
        headers: Type.Object({ "idempotency-key": Type.String({ minLength: 1, maxLength: 255 }) }),
        body: CreateOrderBody,
      },
      handler: createOrder,
    },
    {
      method: "POST",
      url: "/api/orders/:orderId/pay",
      auth: "user",
      schema: { tags: ["orders"], summary: "Pay for a pending order (buyer only)", params: Type.Object({ orderId: id }), body: PayBody },
      handler: payOrder,
    },
    {
      method: "POST",
      url: "/api/orders/:orderId/cancel",
      auth: "user",
      schema: { tags: ["orders"], summary: "Cancel a pending order (buyer only)", params: Type.Object({ orderId: id }) },
      handler: cancelOrder,
    },
    {
      method: "GET",
      url: "/api/orders/:orderId",
      auth: "user",
      schema: { tags: ["orders"], summary: "Order detail (buyer, or owner or staff of the event's org)", params: Type.Object({ orderId: id }) },
      handler: getOrder,
    },
    {
      method: "GET",
      url: "/api/me/orders",
      auth: "user",
      schema: { tags: ["orders"], summary: "The caller's orders", querystring: page },
      handler: listMyOrders,
    },
    {
      method: "GET",
      url: "/api/me/tickets",
      auth: "user",
      schema: { tags: ["orders"], summary: "Tickets held by the caller's email", querystring: page },
      handler: listMyTickets,
    },
    {
      method: "GET",
      url: "/api/orgs/:orgId/orders",
      auth: "user",
      schema: { tags: ["orders"], summary: "Orders for the org's events (owner, staff)", params: Type.Object({ orgId: id }), querystring: page },
      handler: listOrgOrders,
    },
    {
      method: "POST",
      url: "/api/events/:eventId/ticket-types/:ttId/waitlist",
      auth: "user",
      schema: { tags: ["waitlist"], summary: "Join the waitlist of a sold-out ticket type", params: waitlistParams },
      handler: joinWaitlist,
    },
    {
      method: "DELETE",
      url: "/api/events/:eventId/ticket-types/:ttId/waitlist",
      auth: "user",
      schema: { tags: ["waitlist"], summary: "Leave the waitlist", params: waitlistParams },
      handler: leaveWaitlist,
    },
    {
      method: "GET",
      url: "/api/events/:eventId/ticket-types/:ttId/waitlist/me",
      auth: "user",
      schema: { tags: ["waitlist"], summary: "The caller's waitlist position", params: waitlistParams },
      handler: myWaitlistPosition,
    },
  ],
  workers: (ctx) => [expirySweeper(ctx.db, ctx.config.orderHoldSeconds)],
};
