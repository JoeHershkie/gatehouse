import type { Static, TSchema } from "typebox";
import { Compile } from "typebox/compile";
import { ApiError, invalid } from "./errors.ts";

/** Marker bodies set by the JSON content-type parser, so a bad body is reported as 400 only when the
 * handler validates it, after the 401/404/403 checks (the spec's precedence: 401, 404, 403, 400, 409). */
export const INVALID_JSON = Symbol("invalid-json");
export const UNSUPPORTED_BODY = Symbol("unsupported-body");

/** For routes that take no body: a body that is not valid JSON is still 400. Call it after access checks. */
export function noBody(value: unknown): void {
  if (value === INVALID_JSON) throw invalid("Body is not valid JSON");
}

const cache = new WeakMap<TSchema, ReturnType<typeof Compile>>();

function compiled(schema: TSchema): ReturnType<typeof Compile> {
  let c = cache.get(schema);
  if (!c) {
    c = Compile(schema);
    cache.set(schema, c);
  }
  return c;
}

/** Validate a request body (or any value) against a TypeBox schema; 400 validation_error on failure.
 * Unknown fields are allowed and ignored. Call it after access checks. */
export function parse<T extends TSchema>(schema: T, value: unknown): Static<T> {
  if (value === INVALID_JSON) throw invalid("Body is not valid JSON");
  if (value === UNSUPPORTED_BODY) throw invalid("Body must be application/json");
  const v = value === undefined ? {} : value;
  const c = compiled(schema);
  if (c.Check(v)) return v as Static<T>;
  const first = [...c.Errors(v)][0];
  const where = first?.instancePath ? first.instancePath.slice(1).replace(/\//g, ".") : "body";
  throw new ApiError("validation_error", first ? `${where}: ${first.message}` : "Invalid input");
}
