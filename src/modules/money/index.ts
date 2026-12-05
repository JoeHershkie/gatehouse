import type { AppModule } from "../../shared/route.ts";
import { cancelEventHandler } from "./cancel.ts";
import { ledgerHandler } from "./ledger.ts";
import { RefundBody, refundHandler } from "./refunds.ts";

const orgParam = { orgId: { type: "string" } };

export const module: AppModule = {
  routes: [
    {
      method: "POST",
      url: "/api/orgs/:orgId/orders/:orderId/refunds",
      auth: "user",
      schema: {
        summary: "Refund tickets of a paid order (owner, or a lead of the order's event)",
        tags: ["refunds"],
        params: { type: "object", properties: { ...orgParam, orderId: { type: "string" } } },
        headers: { type: "object", properties: { "idempotency-key": { type: "string", minLength: 1, maxLength: 255 } }, required: ["idempotency-key"] },
        body: RefundBody,
      },
      handler: refundHandler,
    },
    {
      method: "GET",
      url: "/api/orgs/:orgId/ledger",
      auth: "user",
      schema: {
        summary: "Ledger entries and their summary: the whole org for an owner, events they lead for a lead",
        tags: ["ledger"],
        params: { type: "object", properties: orgParam },
        querystring: { type: "object", properties: { limit: { type: "integer", minimum: 1 }, cursor: { type: "string" } } },
      },
      handler: ledgerHandler,
    },
    {
      method: "POST",
      url: "/api/orgs/:orgId/events/:eventId/cancel",
      auth: "user",
      schema: {
        summary: "Cancel an event: void its tickets, refund paid orders, cancel pending ones (owner)",
        tags: ["events"],
        params: { type: "object", properties: { ...orgParam, eventId: { type: "string" } } },
      },
      handler: cancelEventHandler,
    },
  ],
};
