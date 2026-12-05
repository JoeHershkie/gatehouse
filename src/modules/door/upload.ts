import type { IncomingMessage } from "node:http";
import type { FastifyRequest } from "fastify";
import { ApiError, invalid } from "../../shared/errors.ts";
import type { Handler } from "../../shared/route.ts";

export const UPLOAD_FIELD = "file";
const DRAIN_MAX_BYTES = 64 * 1_048_576;
const DRAIN_MAX_MS = 10_000;

function isTooLarge(err: unknown): boolean {
  return typeof err === "object" && err !== null && "statusCode" in err && err.statusCode === 413;
}

function drain(raw: IncomingMessage): Promise<boolean> {
  if (raw.complete || raw.readableEnded || raw.destroyed) return Promise.resolve(true);
  return new Promise((resolve) => {
    let seen = 0;
    const finish = (drained: boolean) => {
      clearTimeout(timer);
      raw.off("data", onData);
      raw.off("end", onEnd);
      raw.off("close", onEnd);
      raw.off("error", onEnd);
      resolve(drained);
    };
    const onData = (chunk: Buffer) => {
      seen += chunk.length;
      if (seen > DRAIN_MAX_BYTES) finish(false);
    };
    const onEnd = () => finish(raw.complete);
    const timer = setTimeout(() => finish(false), DRAIN_MAX_MS);
    raw.on("data", onData);
    raw.on("end", onEnd);
    raw.on("close", onEnd);
    raw.on("error", onEnd);
    raw.resume();
  });
}

export function drainingOnError(handler: Handler): Handler {
  return async (req, reply, ctx) => {
    try {
      return await handler(req, reply, ctx);
    } catch (err) {
      if (!(await drain(req.raw))) reply.header("connection", "close");
      throw err;
    }
  };
}

export async function readUpload(req: FastifyRequest, maxBytes: number): Promise<Buffer> {
  if (!req.isMultipart()) throw invalid(`The body must be multipart/form-data with a "${UPLOAD_FIELD}" field`);
  let part;
  try {
    part = await req.file({ limits: { fileSize: maxBytes, files: 1 } });
  } catch {
    throw invalid("The multipart body could not be read");
  }
  if (!part || part.fieldname !== UPLOAD_FIELD) throw invalid(`The body must have a "${UPLOAD_FIELD}" file field`);
  const tooLarge = () => new ApiError("payload_too_large", `The file is larger than ${maxBytes} bytes`);
  let bytes: Buffer;
  try {
    bytes = await part.toBuffer();
  } catch (err) {
    if (isTooLarge(err)) throw tooLarge();
    throw invalid("The multipart body could not be read");
  }
  if (part.file.truncated || bytes.length > maxBytes) throw tooLarge();
  return bytes;
}
