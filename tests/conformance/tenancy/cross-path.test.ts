import { describe } from "node:test";
import { crossPath } from "./matrix.ts";
import { ROUTES } from "./routes.ts";

describe("tenancy: one org's ids under another org's path", { concurrency: 4 }, () => {
  for (const r of ROUTES.filter((x) => x.nested)) crossPath(r);
});
