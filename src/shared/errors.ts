export const ERROR_STATUS = {
  validation_error: 400,
  invalid_local_time: 400,
  invalid_card: 400,
  max_per_order_exceeded: 400,
  unsupported_media_type: 400,
  team_too_deep: 400,
  team_cycle: 400,
  invalid_promo_code: 400,
  unauthenticated: 401,
  payment_declined: 402,
  forbidden: 403,
  not_found: 404,
  email_taken: 409,
  slug_taken: 409,
  already_member: 409,
  last_owner: 409,
  no_ticket_types: 409,
  event_cancelled: 409,
  quantity_below_sold: 409,
  sold_out: 409,
  sales_closed: 409,
  idempotency_conflict: 409,
  invalid_order_state: 409,
  already_refunded: 409,
  ticket_checked_in: 409,
  not_sold_out: 409,
  already_on_waitlist: 409,
  already_checked_in: 409,
  ticket_void: 409,
  team_not_empty: 409,
  promo_code_taken: 409,
  promo_code_exhausted: 409,
  promo_code_already_used: 409,
  max_redemptions_below_used: 409,
  seat_unavailable: 409,
  transfer_closed: 409,
  transfer_limit_reached: 409,
  payload_too_large: 413,
  rate_limited: 429,
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;

const DEFAULT_MESSAGE: Partial<Record<ErrorCode, string>> = {
  unauthenticated: "Authentication required",
  forbidden: "You are not allowed to perform this action",
  not_found: "Not found",
  validation_error: "Invalid input",
  payload_too_large: "Request too large",
  rate_limited: "Too many requests",
};

export class ApiError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message?: string) {
    super(message ?? DEFAULT_MESSAGE[code] ?? code);
    this.code = code;
    this.status = ERROR_STATUS[code];
  }
}

export const notFound = (message?: string): ApiError => new ApiError("not_found", message);
export const forbidden = (message?: string): ApiError => new ApiError("forbidden", message);
export const invalid = (message?: string): ApiError => new ApiError("validation_error", message);

export function errorBody(code: ErrorCode, message: string): { error: { code: ErrorCode; message: string } } {
  return { error: { code, message } };
}
