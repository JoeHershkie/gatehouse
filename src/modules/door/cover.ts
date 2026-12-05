import { Type } from "typebox";
import { one, withTx } from "../../shared/db.ts";
import { ApiError, notFound } from "../../shared/errors.ts";
import { caller, pathParams, type RouteDef } from "../../shared/route.ts";
import { coverUrl } from "../../shared/serialize.ts";
import { COVER_MAX_BYTES, sniffImage, type CoverContentType } from "./image.ts";
import { staffEvent } from "./scope.ts";
import { drainingOnError, readUpload } from "./upload.ts";

export const uploadCoverRoute: RouteDef = {
  method: "PUT",
  url: "/api/orgs/:orgId/events/:eventId/cover",
  auth: "user",
  schema: {
    tags: ["covers"],
    summary: "Upload or replace the event cover (owner or staff); PNG or JPEG detected from the bytes, at most 5,242,880 bytes",
    consumes: ["multipart/form-data"],
    params: Type.Object({ orgId: Type.String(), eventId: Type.String() }),
  },
  handler: drainingOnError(async (req, _reply, ctx) => {
    const { orgId = "", eventId = "" } = pathParams(req);
    const event = await staffEvent(ctx.db, orgId, eventId, caller(req).id);
    const bytes = await readUpload(req, COVER_MAX_BYTES);
    const contentType = sniffImage(bytes);
    if (!contentType) throw new ApiError("unsupported_media_type", "The cover must be a PNG or JPEG image");
    await withTx(ctx.db, async (tx) => {
      const updated = await one<{ status: string }>(
        tx,
        `UPDATE events SET cover_content_type = $3, updated_at = now() WHERE id = $1 AND org_id = $2 AND status <> 'cancelled' RETURNING status`,
        [event.id, event.orgId, contentType],
      );
      if (!updated) throw new ApiError("event_cancelled", "The event is cancelled");
      await tx.query(
        `INSERT INTO event_covers (event_id, content_type, bytes, updated_at) VALUES ($1, $2, $3, now())
         ON CONFLICT (event_id) DO UPDATE SET content_type = EXCLUDED.content_type, bytes = EXCLUDED.bytes, updated_at = now()`,
        [event.id, contentType, bytes],
      );
    });
    return { cover_url: coverUrl(event.id) };
  }),
};

export const serveCoverRoute: RouteDef = {
  method: "GET",
  url: "/api/events/:eventId/cover",
  auth: "public",
  schema: {
    tags: ["covers"],
    summary: "The cover image of a published event, with its stored Content-Type",
    security: [],
    params: Type.Object({ eventId: Type.String() }),
  },
  handler: async (req, reply, ctx) => {
    const { eventId = "" } = pathParams(req);
    const cover = await one<{ content_type: CoverContentType; bytes: Buffer }>(
      ctx.db,
      `SELECT c.content_type, c.bytes FROM event_covers c JOIN events e ON e.id = c.event_id
        WHERE e.id = $1 AND e.status = 'published' AND e.cover_content_type IS NOT NULL`,
      [eventId],
    );
    if (!cover) throw notFound();
    return reply
      .header("content-type", cover.content_type)
      .header("x-content-type-options", "nosniff")
      .header("content-security-policy", "default-src 'none'")
      .header("cache-control", "no-cache")
      .send(cover.bytes);
  },
};
