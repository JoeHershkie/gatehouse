import type { FastifyRequest } from "fastify";
import { notFound } from "../../shared/errors.ts";
import { pathParams } from "../../shared/route.ts";

export function pathId(req: FastifyRequest, name: string): string {
  const value = pathParams(req)[name] ?? "";
  if (value === "" || value.includes("\u0000")) throw notFound();
  return value;
}
