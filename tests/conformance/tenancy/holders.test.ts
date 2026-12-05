import { describe } from "node:test";
import { holderOnly } from "./matrix.ts";
import { ROUTES } from "./routes.ts";

describe("tenancy: ticket routes only the holder may use", { concurrency: 4 }, () => {
  for (const r of ROUTES.filter((x) => x.access === "holder")) holderOnly(r);
});
