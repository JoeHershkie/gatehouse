import type { FastifyRequest } from "fastify";
import { requireMember, requireOwner } from "../../shared/access.ts";
import { many, one } from "../../shared/db.ts";
import { parsePage, toPage, type Page } from "../../shared/pagination.ts";
import { caller, pathParams, type AppContext } from "../../shared/route.ts";
import { serializeLedgerEntry, type LedgerRow } from "../../shared/serialize.ts";
import { ledgerSummary, type LedgerSummary } from "./rules.ts";

type LedgerPage = Page<ReturnType<typeof serializeLedgerEntry>> & { summary: LedgerSummary };

/** GET /api/orgs/:orgId/ledger. The page is oldest first; the summary always covers the whole org and
 * is one aggregate over the org's entries, so it costs the same on every page. */
export async function ledgerHandler(req: FastifyRequest, _reply: unknown, ctx: AppContext): Promise<LedgerPage> {
  const user = caller(req);
  const { orgId = "" } = pathParams(req);
  requireOwner(await requireMember(ctx.db, orgId, user.id));
  const scope = `ledger:${orgId}`;
  const page = parsePage(req.query, scope);

  const [rows, totals] = await Promise.all([
    many<LedgerRow & { seq: number }>(
      ctx.db,
      `SELECT id, seq, org_id, order_id, type, amount_cents, created_at FROM ledger_entries
        WHERE org_id = $1 AND seq > $2 ORDER BY seq LIMIT $3`,
      [orgId, page.afterSeq, page.limit + 1],
    ),
    one<{ gross: number; refunded: number }>(
      ctx.db,
      `SELECT coalesce(sum(amount_cents) FILTER (WHERE type = 'payment'), 0)::bigint AS gross,
              coalesce(sum(amount_cents) FILTER (WHERE type = 'refund'), 0)::bigint AS refunded
         FROM ledger_entries WHERE org_id = $1`,
      [orgId],
    ),
  ]);
  return { ...toPage(rows, page, scope, serializeLedgerEntry), summary: ledgerSummary(totals?.gross ?? 0, totals?.refunded ?? 0) };
}
