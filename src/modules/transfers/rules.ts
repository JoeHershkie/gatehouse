import { Type } from "typebox";
import { ApiError, invalid, type ErrorCode } from "../../shared/errors.ts";
import type { TicketStatus } from "../../shared/types.ts";
import { parse } from "../../shared/validate.ts";
import { EMAIL_MAX, EMAIL_PATTERN } from "../identity/schemas.ts";

export const MAX_TRANSFERS = 3;

export const TransferBody = Type.Object({
  to_email: Type.String({ minLength: 3, maxLength: EMAIL_MAX, pattern: EMAIL_PATTERN }),
});

export type TransferRefusal = Extract<ErrorCode, "ticket_void" | "ticket_checked_in" | "transfer_closed" | "transfer_limit_reached">;

export interface TransferState {
  status: TicketStatus;
  transferCount: number;
  eventOpen: boolean;
}

const MESSAGES: Record<TransferRefusal, string> = {
  ticket_void: "This ticket is void",
  ticket_checked_in: "This ticket is already checked in",
  transfer_closed: "Transfers are closed for this event",
  transfer_limit_reached: "This ticket has already been transferred the maximum number of times",
};

export function transferRefusal(s: TransferState): TransferRefusal | null {
  if (s.status === "void") return "ticket_void";
  if (s.status === "checked_in") return "ticket_checked_in";
  if (!s.eventOpen) return "transfer_closed";
  if (s.transferCount >= MAX_TRANSFERS) return "transfer_limit_reached";
  return null;
}

export function refusalError(code: TransferRefusal): ApiError {
  return new ApiError(code, MESSAGES[code]);
}

export function parseRecipient(body: unknown, holderEmail: string): string {
  const { to_email: toEmail } = parse(TransferBody, body);
  if (toEmail.includes("\u0000")) throw invalid("to_email: must be a valid email");
  if (toEmail.toLowerCase() === holderEmail.toLowerCase()) throw invalid("to_email: must differ from the current holder's email");
  return toEmail;
}
