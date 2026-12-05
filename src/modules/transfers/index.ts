import { Type } from "typebox";
import type { AppModule } from "../../shared/route.ts";
import { TransferBody } from "./rules.ts";
import { getTicket, transferTicket } from "./transfer.ts";

const params = Type.Object({ ticketId: Type.String() });

export const module: AppModule = {
  routes: [
    {
      method: "POST",
      url: "/api/tickets/:ticketId/transfer",
      auth: "user",
      schema: {
        tags: ["tickets"],
        summary: "Transfer a ticket to another email (current holder only); issues a new code, at most 3 transfers",
        params,
        body: TransferBody,
      },
      handler: transferTicket,
    },
    {
      method: "GET",
      url: "/api/tickets/:ticketId",
      auth: "user",
      schema: { tags: ["tickets"], summary: "A ticket, with its code (current holder only)", params },
      handler: getTicket,
    },
  ],
};
