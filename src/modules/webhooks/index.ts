import type { AppModule } from "../../shared/route.ts";
import { webhookRoutes } from "./routes.ts";
import { systemResolver } from "./target.ts";
import { deliveryOptions, startDeliveryWorker } from "./worker.ts";

export const module: AppModule = {
  routes: webhookRoutes(systemResolver),
  workers: (ctx) => [startDeliveryWorker(ctx.db, { ...deliveryOptions(ctx), concurrency: 16, pollMs: 200 })],
};
