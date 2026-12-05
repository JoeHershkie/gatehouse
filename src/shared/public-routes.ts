/** The only routes reachable without a bearer token. Every other route authenticates first. */
export const PUBLIC_ROUTES: ReadonlySet<string> = new Set([
  "GET /api/health",
  "GET /openapi.json",
  "POST /api/auth/register",
  "POST /api/auth/login",
  "GET /api/events",
  "GET /api/events/:eventId",
  "GET /api/events/:eventId/cover",
  "GET /api/events/:eventId/ticket-types/:ttId/seats",
]);
