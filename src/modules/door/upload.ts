import type { FastifyRequest } from "fastify";
import { ApiError, invalid } from "../../shared/errors.ts";

export const UPLOAD_FIELD = "file";

function isTooLarge(err: unknown): boolean {
  return typeof err === "object" && err !== null && "statusCode" in err && err.statusCode === 413;
}

export async function readUpload(req: FastifyRequest, maxBytes: number): Promise<Buffer> {
  if (!req.isMultipart()) throw invalid(`The body must be multipart/form-data with a "${UPLOAD_FIELD}" field`);
  try {
    const part = await req.file({ limits: { fileSize: maxBytes, files: 1 } });
    if (!part || part.fieldname !== UPLOAD_FIELD) throw invalid(`The body must have a "${UPLOAD_FIELD}" file field`);
    return await part.toBuffer();
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if (isTooLarge(err)) throw new ApiError("payload_too_large", `The file is larger than ${maxBytes} bytes`);
    throw invalid("The multipart body could not be read");
  }
}
