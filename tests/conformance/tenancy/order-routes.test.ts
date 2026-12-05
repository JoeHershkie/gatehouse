import { describe } from "node:test";
import { orderActor, orderReader } from "./matrix.ts";
import { ROUTES } from "./routes.ts";

describe("tenancy: order routes", { concurrency: 4 }, () => {
  for (const r of ROUTES.filter((x) => x.access === "buyer")) orderActor(r);
  for (const r of ROUTES.filter((x) => x.access === "reader")) orderReader(r);
});
