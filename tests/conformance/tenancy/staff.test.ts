import { describe } from "node:test";
import { staffForbidden } from "./matrix.ts";
import { ROUTES } from "./routes.ts";

describe("tenancy: staff on owner-only routes", { concurrency: 4 }, () => {
  for (const r of ROUTES.filter((x) => x.access === "owner")) staffForbidden(r);
});
