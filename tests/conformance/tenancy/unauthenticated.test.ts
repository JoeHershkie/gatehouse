import { describe } from "node:test";
import { unauthenticated } from "./matrix.ts";
import { ROUTES } from "./routes.ts";

describe("tenancy: callers without a valid token", { concurrency: 4 }, () => {
  for (const r of ROUTES) unauthenticated(r);
});
