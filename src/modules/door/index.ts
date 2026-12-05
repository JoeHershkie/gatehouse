import type { AppModule } from "../../shared/route.ts";
import { attendeesRoute } from "./attendees.ts";
import { checkInRoute } from "./checkin.ts";
import { uploadCoverRoute, serveCoverRoute } from "./cover.ts";
import { exportRoute } from "./export.ts";
import { importRoute } from "./import.ts";

export const module: AppModule = {
  routes: [checkInRoute, attendeesRoute, importRoute, exportRoute, uploadCoverRoute, serveCoverRoute],
};
