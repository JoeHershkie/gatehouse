import type { AppModule } from "../../shared/route.ts";
import { authRoutes } from "./auth-routes.ts";
import { loginFailurePruner } from "./lockout.ts";
import { memberRoutes } from "./member-routes.ts";
import { orgRoutes } from "./org-routes.ts";

export const module: AppModule = {
  routes: [...authRoutes, ...orgRoutes, ...memberRoutes],
  workers: (ctx) => [loginFailurePruner(ctx.db)],
};
