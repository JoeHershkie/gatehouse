import { describe } from "node:test";
import { outsiders } from "./matrix.ts";
import { ROUTES } from "./routes.ts";

describe("tenancy: callers outside the org", { concurrency: 4 }, () => {
  for (const r of ROUTES.filter((x) => x.access === "team" || x.access === "owner")) outsiders(r);
});
